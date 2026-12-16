// ══════════════════════════════════════════════════════════
// feeding-sync.js — feeding reminders: Firebase is primary, the Pi is the worker
// ══════════════════════════════════════════════════════════
// Firebase Realtime Database (path FEEDING_FIREBASE_ROOT, default crab_monitor/feeding):
//   schedules/<key>   {label,time,days,compIds,graceMinutes,enabled}   ← edited from Admin → Feeding
//   alerts            {updatedAt,source,items:[{compId,level,msg,...}]}  ← written here every 30 s
//   requests/<key>    {body,channel,status:'queued'}                     ← "send test notification"
//   channels, outbox  what the Pi can send through + recent messages
//
// The Pi mirrors Firebase schedules into SQLite, so reminders still fire if the internet drops
// (it simply keeps using the last schedules it received). Notifications themselves (Telegram /
// webhook / log) are sent by the existing 5-minute feeding job in server.js through notify.js.
//
// Uses the same .env values as cloud-sync.js: FIREBASE_DB_URL and (optional) FIREBASE_SECRET.

const store  = require('./db');
const notify = require('./notify');

const DB_URL = (process.env.FIREBASE_DB_URL || '').replace(/\/$/, '');
const SECRET = process.env.FIREBASE_SECRET || '';
const ROOT   = (process.env.FEEDING_FIREBASE_ROOT || 'crab_monitor/feeding').replace(/^\/|\/$/g, '');
const PERIOD = (parseInt(process.env.FEEDING_SYNC_SECONDS, 10) || 30) * 1000;

let opts = { compIds: [], warnHours: 24, alertHours: 48 };
let lastSig = null, lastOk = null, lastError = null;

async function fb(method, pathStr, body) {
  const auth = SECRET ? `?auth=${encodeURIComponent(SECRET)}` : '';
  const res = await fetch(`${DB_URL}/${ROOT}/${pathStr}.json${auth}`, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(12000),
  });
  if (!res.ok) throw new Error(`Firebase ${method} ${pathStr}: HTTP ${res.status} ${(await res.text()).slice(0, 120)}`);
  return res.json();
}

// ── 1. schedules: Firebase → SQLite ──────────────────────────
async function pullSchedules() {
  const remote = await fb('GET', 'schedules');
  const seeded = await fb('GET', 'meta/seeded');
  const local = store.listSchedules();

  if (!remote) {
    if (!seeded && local.length) {                     // first run: publish what the Pi already had
      for (const s of local) {
        await fb('POST', 'schedules', { label: s.label, time: s.time, days: s.days, compIds: s.compIds, graceMinutes: s.graceMinutes, enabled: !!s.enabled, updatedAt: Date.now(), updatedBy: 'pi-seed' });
      }
      console.log(`[feeding-sync] seeded Firebase with ${local.length} existing schedule(s)`);
    } else if (seeded && local.length) {               // user deleted them in Firebase → follow
      local.forEach(s => store.deleteSchedule(s.id));
      lastSig = null;
    }
    if (!seeded) await fb('PUT', 'meta/seeded', true);
    return;
  }
  if (!seeded) await fb('PUT', 'meta/seeded', true);

  const sig = JSON.stringify(Object.values(remote).map(r => [r.label, r.time, r.days, r.compIds, r.graceMinutes, r.enabled]));
  if (sig === lastSig) return;
  local.forEach(s => store.deleteSchedule(s.id));
  for (const r of Object.values(remote)) {
    if (!r || !/^\d{2}:\d{2}$/.test(r.time || '')) continue;
    try {
      const id = store.addSchedule({ label: r.label || 'Feeding reminder', time: r.time, days: r.days || 'daily', compIds: r.compIds || 'all', graceMinutes: r.graceMinutes ?? 60 });
      if (r.enabled === false) store.updateSchedule(id, { enabled: false });
    } catch (e) { console.warn('[feeding-sync] skipped a schedule:', e.message); }
  }
  lastSig = sig;
  console.log(`[feeding-sync] applied ${Object.keys(remote).length} schedule(s) from Firebase`);
}

// ── 2. alerts: Pi → Firebase ────────────────────────────────
async function pushAlerts() {
  const scheduled = store.checkScheduledFeedings({ allCompIds: opts.compIds });
  const interval  = store.checkFeedingAlerts({ compIds: opts.compIds, warnHours: opts.warnHours, alertHours: opts.alertHours });
  await fb('PUT', 'alerts', { updatedAt: Date.now(), source: 'raspberry-pi', items: [...scheduled, ...interval] });
}

// ── 3. "send test notification" requests: Firebase → notify ──
async function processRequests() {
  const reqs = await fb('GET', 'requests');
  if (!reqs) return;
  for (const [key, r] of Object.entries(reqs)) {
    if (!r || r.status !== 'queued') continue;
    try {
      const body = String(r.body || '').trim().slice(0, 2000);
      if (!body) throw new Error('empty message');
      const sent = notify.send(body, { channel: r.channel });
      await fb('PATCH', `requests/${key}`, { status: 'handed-to-pi', messageId: sent.id, channel: sent.channel, processedAt: Date.now() });
    } catch (e) {
      await fb('PATCH', `requests/${key}`, { status: 'failed', error: e.message, processedAt: Date.now() });
    }
  }
}

// ── 4. channels + recent outbox: Pi → Firebase ──────────────
async function pushChannels() {
  await fb('PUT', 'channels', { list: notify.availableChannels(), default: notify.defaultChannel(), updatedAt: Date.now() });
  await fb('PUT', 'outbox', store.getOutbox(12));
}

async function tick() {
  try {
    await pullSchedules();
    await processRequests();
    await pushAlerts();
    await pushChannels();
    lastOk = new Date().toISOString(); lastError = null;
  } catch (e) {
    lastError = e.message;
    console.warn('[feeding-sync] failed (Pi keeps its last schedules):', e.message);
  }
}

function start(options = {}) {
  opts = { ...opts, ...options };
  if (!DB_URL) { console.log('[feeding-sync] FIREBASE_DB_URL not set — feeding reminders run from the Pi only.'); return; }
  console.log(`[feeding-sync] Firebase is primary for feeding reminders (${DB_URL}/${ROOT}), every ${PERIOD / 1000}s`);
  tick();
  setInterval(tick, PERIOD).unref?.();
}

function status() { return { enabled: !!DB_URL, root: ROOT, lastSuccess: lastOk, lastError }; }

module.exports = { start, tick, status };
