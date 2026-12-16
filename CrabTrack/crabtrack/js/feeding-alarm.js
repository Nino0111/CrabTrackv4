// ══════════════════════════════════════════════════════════
// feeding-alarm.js — rings a looping ringtone when a feeding is due
// ══════════════════════════════════════════════════════════
// Sources of "feeding due" (any of them rings the alarm, each due-slot rings once):
//   1. Pi   GET /api/feeding-alerts           (scheduled + interval)   every 20 s
//   2. Firebase /crab_monitor/feeding/alerts  (written by the Pi)       live listener
//   3. Firebase /crab_monitor/feeding/schedules evaluated locally      every 20 s
//      (so the alarm still rings when the Pi is off but the internet is up)
//
// Browsers only allow sound after the user has touched the page once, so the first tap/click
// "unlocks" audio. A banner reminds the user until that happens.
//
// Public API:  CTAlarm.test()  CTAlarm.stop()  CTAlarm.snooze(min)  CTAlarm.setSound(on)
(function () {
  'use strict';
  const POLL_MS = 20000;
  const SNOOZE_MIN = 5;
  const MAX_RING_MS = 5 * 60 * 1000;         // stop ringing by itself after 5 min
  const LS_SOUND = 'ct_alarm_sound';          // 'on' | 'off'
  const LS_DONE = 'ct_alarm_done';            // slots already acknowledged
  const LS_TONE = 'ct_alarm_tone';

  const $ = id => document.getElementById(id);
  // Top-level let/const in index.html are NOT window properties, so read them by bare name.
  const G = {
    cfg: () => (typeof cfg !== 'undefined' ? cfg : null),
    comps: () => (typeof compartments !== 'undefined' ? compartments : []),
    db: () => (typeof firebaseDb !== 'undefined' ? firebaseDb : null),
  };
  const api = () => ((G.cfg() && G.cfg().piApi) || localStorage.getItem('pi_api_url') || '').replace(/\/+$/, '');
  const soundOn = () => localStorage.getItem(LS_SOUND) !== 'off';

  // ── audio engine ────────────────────────────────────────
  let ctx = null, unlocked = false, ringTimer = null, ringStop = null, ringing = false;

  function getCtx() {
    if (!ctx) { const AC = window.AudioContext || window.webkitAudioContext; if (!AC) return null; ctx = new AC(); }
    return ctx;
  }
  function unlock() {
    const c = getCtx(); if (!c) return;
    const done = () => { unlocked = c.state === 'running'; paintBanner(); if (unlocked && pending.length && !ringing) startRinging(); };
    if (c.state === 'suspended') c.resume().then(done).catch(done); else done();
  }
  ['pointerdown', 'keydown', 'touchstart'].forEach(ev => window.addEventListener(ev, unlock, { passive: true }));

  // One phrase of the ringtone: a classic two-note "ding-dong" repeated, easy to hear over a pump.
  const TONES = {
    bell:  [[988, 0.00, 0.22], [784, 0.24, 0.22], [988, 0.60, 0.22], [784, 0.84, 0.22]],
    alarm: [[880, 0.00, 0.15], [880, 0.25, 0.15], [880, 0.50, 0.15], [1175, 0.75, 0.30]],
  };
  function phrase() {
    const c = getCtx(); if (!c || c.state !== 'running') return;
    const notes = TONES[localStorage.getItem(LS_TONE)] || TONES.bell;
    const t0 = c.currentTime + 0.02;
    notes.forEach(([f, at, len]) => {
      [1, 2].forEach((mult, k) => {           // fundamental + soft overtone = bell-like timbre
        const o = c.createOscillator(), g = c.createGain();
        o.type = k ? 'sine' : 'triangle'; o.frequency.value = f * mult;
        const peak = k ? 0.08 : 0.32;
        g.gain.setValueAtTime(0.0001, t0 + at);
        g.gain.exponentialRampToValueAtTime(peak, t0 + at + 0.015);
        g.gain.exponentialRampToValueAtTime(0.0001, t0 + at + len + 0.25);
        o.connect(g); g.connect(c.destination);
        o.start(t0 + at); o.stop(t0 + at + len + 0.3);
      });
    });
    if (navigator.vibrate) try { navigator.vibrate([250, 120, 250]); } catch (_) {}
  }
  function startRinging() {
    if (ringing || !soundOn()) return;
    ringing = true;
    phrase();
    ringTimer = setInterval(phrase, 2200);
    ringStop = setTimeout(() => { stopRinging(); }, MAX_RING_MS);
    paintBanner();
  }
  function stopRinging() {
    ringing = false;
    clearInterval(ringTimer); clearTimeout(ringStop); ringTimer = ringStop = null;
    paintBanner();
  }

  // ── due items & acknowledgement ─────────────────────────
  let pending = [];                           // [{key, compId, level, msg}]
  let snoozeUntil = 0;
  let done = new Set(JSON.parse(localStorage.getItem(LS_DONE) || '[]'));
  const remember = () => localStorage.setItem(LS_DONE, JSON.stringify([...done].slice(-300)));

  const dayKey = d => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  // a slot is identified by compartment + the schedule time it belongs to (so it rings once per slot, per day)
  function slotKey(a) {
    if (a.dueAt) return a.compId + '|' + String(a.dueAt).slice(0, 16);
    return a.compId + '|interval|' + dayKey(new Date());
  }

  function ingest(list) {
    const fresh = [];
    const seen = new Set();
    list.forEach(a => {
      if (!a || !a.compId) return;
      const key = slotKey(a);
      if (seen.has(key)) return; seen.add(key);
      if (done.has(key)) return;
      fresh.push({ key, compId: a.compId, level: a.level || 'warn', msg: a.msg || ('Time to feed ' + a.compId), minutesLate: a.minutesLate });
    });
    const known = new Set(pending.map(p => p.key));
    const hasNew = fresh.some(f => !known.has(f.key));
    pending = fresh;
    if (!fresh.length) { stopRinging(); hideModal(); return; }
    showModal();
    if (hasNew) {
      logToAlerts(fresh.filter(f => !known.has(f.key)));
      notifyOS(fresh.filter(f => !known.has(f.key)));
    }
    if (hasNew || (!ringing && Date.now() > snoozeUntil && snoozeUntil !== 0)) {
      snoozeUntil = 0;
      if (unlocked) startRinging();
    }
  }

  // Sources are polled independently; merge them so one source going quiet doesn't clear the other.
  const sources = { pi: [], fbAlerts: [], local: [] };
  function merge() { ingest([...sources.pi, ...sources.fbAlerts, ...sources.local]); }

  async function pollPi() {
    const base = api(); if (!base) { sources.pi = []; return; }
    try {
      const res = await fetch(base + '/api/feeding-alerts', { cache: 'no-store', signal: AbortSignal.timeout(6000) });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const d = await res.json();
      const body = d.data || d;
      // The interval rule ("not fed in 24 h") is a long-running reminder, not a feeding time: only
      // scheduled slots ring. Interval reminders still show in notifications / Alerts page.
      sources.pi = [...(body.scheduled || [])];
      sources.piOk = true;
    } catch (_) { sources.pi = []; sources.piOk = false; }
  }

  // Firebase: alerts the Pi mirrored + schedules (evaluated here against today's feed log)
  let fbSchedules = {}, fbBound = false;
  function bindFirebase() {
    const fdb = G.db(); if (fbBound || !fdb) return;
    fbBound = true;
    try {
      fdb.ref('/crab_monitor/feeding/alerts').on('value', s => {
        const v = s.val() || {}; const items = Array.isArray(v.items) ? v.items : Object.values(v.items || {});
        // only scheduled ones (have dueAt) ring
        sources.fbAlerts = items.filter(a => a && a.dueAt);
        merge();
      }, () => {});
      fdb.ref('/crab_monitor/feeding/schedules').on('value', s => { fbSchedules = s.val() || {}; evalLocal(); merge(); }, () => {});
    } catch (_) { fbBound = false; }
  }

  function lastFedMs(compId) {
    const c = G.comps().find(x => x.id === compId);
    let best = 0;
    ((c && c.feedLog) || []).forEach(f => {
      const rawDate = String(f.date || '').trim();
      const rawTime = String(f.time || '12:00:00').trim();
      let t = Date.parse(rawDate && rawTime ? rawDate + 'T' + rawTime : '');
      if (!Number.isFinite(t) && f.timestamp) t = Number(f.timestamp);
      if (Number.isFinite(t) && t > best) best = t;
    });
    return best;
  }
  function evalLocal() {
    const out = [];
    const now = new Date();
    const all = G.comps().map(c => c.id);
    Object.values(fbSchedules || {}).forEach(s => {
      if (!s || s.enabled === false || !/^\d{2}:\d{2}$/.test(s.time || '')) return;
      if (s.days && s.days !== 'daily') {
        const ok = String(s.days).split(',').map(x => parseInt(x, 10));
        if (!ok.includes(now.getDay())) return;
      }
      const [hh, mm] = s.time.split(':').map(Number);
      const due = new Date(now); due.setHours(hh, mm, 0, 0);
      if (now < due) return;
      const late = Math.round((now - due) / 60000);
      const graceValue = Number(s.graceMinutes);
      const grace = Number.isFinite(graceValue) && graceValue >= 0 ? graceValue : 60;
      const comps = (!s.compIds || s.compIds === 'all') ? all : String(s.compIds).split(',').map(x => x.trim().toUpperCase()).filter(x => all.includes(x));
      comps.forEach(compId => {
        if (lastFedMs(compId) >= due.getTime()) return;
        const level = late >= grace ? 'alert' : 'warn';
        out.push({ compId, dueAt: due.toISOString(), minutesLate: late, level,
          msg: (level === 'alert' ? '🚨 Feeding overdue — ' : '🍤 Time to feed — ') + compId + ' (' + s.time + (s.label ? ' · ' + s.label : '') + ')' });
      });
    });
    sources.local = out;
  }

  async function tick() {
    bindFirebase();
    await pollPi();
    evalLocal();
    merge();
  }

  // ── logging / OS notification ───────────────────────────
  function logToAlerts(items) {
    try {
      const log = JSON.parse(localStorage.getItem('alertLog') || '[]');
      items.forEach(a => log.unshift({ sensor: a.compId + ' Feeding', val: a.minutesLate != null ? a.minutesLate + 'm late' : 'due', th: 'scheduled', level: a.level, time: new Date().toLocaleString('en-PH'), msg: a.msg }));
      localStorage.setItem('alertLog', JSON.stringify(log.slice(0, 50)));
      if (typeof alertLog !== 'undefined') alertLog = log.slice(0, 50);
      $('bellDot') && $('bellDot').classList.add('show');
    } catch (_) {}
  }
  function notifyOS(items) {
    if (!('Notification' in window) || Notification.permission !== 'granted') return;
    const title = items.some(i => i.level === 'alert') ? '🚨 Feeding overdue' : '🍤 Time to feed';
    const body = items.map(i => i.compId).join(', ') + ' — tap to open CrabTrack';
    try {
      navigator.serviceWorker && navigator.serviceWorker.getRegistration().then(reg => {
        if (reg && reg.active) reg.active.postMessage({ type: 'NOTIFY', title, body, tag: 'feed-due' });
        else new Notification(title, { body, tag: 'feed-due' });
      });
    } catch (_) {}
  }

  // ── UI: modal + unlock banner ───────────────────────────
  function css() {
    if ($('ctAlarmCss')) return;
    const s = document.createElement('style'); s.id = 'ctAlarmCss';
    s.textContent = `
#ctAlarmModal{position:fixed;inset:0;z-index:9998;display:none;align-items:center;justify-content:center;background:rgba(3,10,22,.72);backdrop-filter:blur(3px);padding:16px}
#ctAlarmModal.show{display:flex}
#ctAlarmModal .box{width:min(440px,100%);background:#0F1E38;border:1px solid rgba(245,158,11,.55);border-radius:14px;padding:20px;color:#E8F4F1;box-shadow:0 20px 60px rgba(0,0,0,.6);font-family:inherit}
#ctAlarmModal.urgent .box{border-color:rgba(239,68,68,.7)}
#ctAlarmModal .bell{font-size:38px;display:inline-block;transform-origin:50% 8px;animation:ctRing .6s ease-in-out infinite}
#ctAlarmModal.silent .bell{animation:none}
@keyframes ctRing{0%,100%{transform:rotate(0)}20%{transform:rotate(18deg)}40%{transform:rotate(-16deg)}60%{transform:rotate(10deg)}80%{transform:rotate(-8deg)}}
#ctAlarmModal h2{margin:6px 0 4px;font-size:18px}
#ctAlarmModal ul{list-style:none;margin:10px 0;padding:0;max-height:190px;overflow:auto}
#ctAlarmModal li{display:flex;justify-content:space-between;gap:10px;align-items:center;padding:7px 10px;margin-bottom:5px;background:rgba(255,255,255,.05);border-radius:8px;font-size:13px}
#ctAlarmModal li small{color:#8BAFC4;display:block}
#ctAlarmModal .row{display:flex;gap:8px;flex-wrap:wrap;margin-top:12px}
#ctAlarmModal button{flex:1;min-width:110px;padding:10px 12px;border-radius:8px;border:1px solid rgba(255,255,255,.18);background:rgba(255,255,255,.06);color:#E8F4F1;font:600 13px inherit;cursor:pointer}
#ctAlarmModal button.pri{background:#00D4AA;border-color:#00D4AA;color:#04231C}
#ctAlarmModal li button{flex:0 0 auto;min-width:0;padding:5px 10px;font-size:12px}
#ctAlarmBanner{position:fixed;left:50%;bottom:14px;transform:translateX(-50%);z-index:9997;display:none;background:#0F1E38;border:1px solid #F59E0B;color:#F8E7C2;padding:9px 14px;border-radius:999px;font-size:12px;cursor:pointer;box-shadow:0 6px 24px rgba(0,0,0,.5)}
#ctAlarmBanner.show{display:block}`;
    document.head.appendChild(s);
  }
  function build() {
    css();
    if ($('ctAlarmModal')) return;
    const m = document.createElement('div'); m.id = 'ctAlarmModal';
    m.innerHTML = '<div class="box" role="alertdialog" aria-live="assertive" aria-label="Feeding time">' +
      '<div class="bell">🔔</div><h2 id="ctAlarmTitle">Time to feed</h2><div id="ctAlarmSub" style="font-size:12px;color:#8BAFC4"></div>' +
      '<ul id="ctAlarmList"></ul>' +
      '<div class="row"><button class="pri" id="ctAlarmFedAll">✓ Mark all fed</button><button id="ctAlarmSnooze">💤 Snooze ' + SNOOZE_MIN + ' min</button><button id="ctAlarmSilence">🔇 Silence</button></div></div>';
    document.body.appendChild(m);
    const b = document.createElement('div'); b.id = 'ctAlarmBanner'; b.textContent = '🔔 Tap anywhere to enable the feeding alarm sound';
    b.onclick = unlock; document.body.appendChild(b);
    $('ctAlarmSilence').onclick = () => { stopRinging(); paintModal(); };
    $('ctAlarmSnooze').onclick = () => snooze(SNOOZE_MIN);
    $('ctAlarmFedAll').onclick = () => pending.slice().forEach(p => markFed(p.key));
    $('ctAlarmList').addEventListener('click', e => { const k = e.target.getAttribute && e.target.getAttribute('data-fed'); if (k) markFed(k); });
  }
  function paintModal() {
    const m = $('ctAlarmModal'); if (!m) return;
    m.classList.toggle('urgent', pending.some(p => p.level === 'alert'));
    m.classList.toggle('silent', !ringing);
    $('ctAlarmTitle').textContent = pending.some(p => p.level === 'alert') ? 'Feeding overdue!' : 'Time to feed';
    $('ctAlarmSub').textContent = pending.length + ' compartment' + (pending.length === 1 ? '' : 's') + ' waiting' + (!soundOn() ? ' · sound is off in Alerts settings' : '');
    $('ctAlarmList').innerHTML = pending.map(p => '<li><span>' + p.compId + '<small>' + (p.minutesLate ? p.minutesLate + ' min late' : 'due now') + '</small></span><button data-fed="' + p.key + '">Fed</button></li>').join('');
  }
  function showModal() { build(); paintModal(); $('ctAlarmModal').classList.add('show'); paintBanner(); }
  function hideModal() { const m = $('ctAlarmModal'); if (m) m.classList.remove('show'); paintBanner(); }
  function paintBanner() {
    const b = $('ctAlarmBanner'); if (!b) return;
    b.classList.toggle('show', !unlocked && soundOn() && pending.length > 0);
    paintModal();
  }

  // ── actions ─────────────────────────────────────────────
  function markFed(key) {
    const item = pending.find(p => p.key === key); if (!item) return;
    done.add(key); remember();
    // record a feeding so the Pi/Firebase stop reporting it as due
    try {
      const c = G.comps().find(x => x.id === item.compId);
      if (c) {
        const now = new Date();
        const date = dayKey(now), time = now.toLocaleTimeString('en-GB', { hour12: false });
        c.feedLog = c.feedLog || [];
        c.feedLog.push({ date, time, type: 'Scheduled', amount: 0, note: 'Marked fed from feeding alarm', source: 'alarm' });
        if (typeof saveComps === 'function') saveComps();
        if (typeof queueSync === 'function') queueSync('feed', { compId: c.id, type: 'Scheduled', amount: 0, note: 'Marked fed from feeding alarm', date, time, source: 'alarm' });
        if (typeof renderFeedingPage === 'function') renderFeedingPage();
      }
    } catch (_) {}
    pending = pending.filter(p => p.key !== key);
    if (!pending.length) { stopRinging(); hideModal(); } else paintModal();
  }
  function snooze(min) {
    stopRinging(); snoozeUntil = Date.now() + (min || SNOOZE_MIN) * 60000;
    $('ctAlarmModal') && $('ctAlarmModal').classList.remove('show');
    setTimeout(() => { if (pending.length) { showModal(); if (unlocked) startRinging(); } }, (min || SNOOZE_MIN) * 60000);
    if (window.showToast) showToast('Snoozed for ' + (min || SNOOZE_MIN) + ' min', 'warn');
  }
  function test() {
    unlock();
    pending = [{ key: 'test|' + Date.now(), compId: 'TEST', level: 'warn', msg: 'Test alarm', minutesLate: 0 }];
    showModal();
    setTimeout(() => { if (unlocked) startRinging(); else if (window.showToast) showToast('Tap once more to allow sound', 'warn'); }, 150);
  }
  function setSound(on) { localStorage.setItem(LS_SOUND, on ? 'on' : 'off'); if (!on) stopRinging(); paintBanner(); }

  function boot() {
    build();
    tick();
    setInterval(tick, POLL_MS);
    // follow the existing "Sound alerts" checkbox on the Alerts page
    const cb = $('soundAlerts');
    if (cb) {
      cb.checked = soundOn();
      cb.addEventListener('change', () => setSound(cb.checked));
    }
    const sel = $('alarmTone');
    if (sel) { sel.value = localStorage.getItem(LS_TONE) || 'bell'; sel.addEventListener('change', () => localStorage.setItem(LS_TONE, sel.value)); }
  }

  window.CTAlarm = { test, stop: stopRinging, snooze, setSound, refresh: tick };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
})();
