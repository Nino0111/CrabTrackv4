// ══════════════════════════════════════════════════════════
// it-eval.js — IT-expert-evaluation add-on for the dashboard
// ══════════════════════════════════════════════════════════
// Kept in its own file on purpose (ISO/IEC 25010 Modularity): it plugs into the
// existing dashboard without rewriting it.  It provides:
//   • Help & System Status page        (User assistance, Self-descriptiveness,
//                                       Appropriateness recognizability, Availability)
//                                       incl. developer contact (details live in app-info.js)
//   • Battery chip in the top bar      (Risk identification, Hazard warning)
//   • Keyboard / screen-reader support, text size, high contrast (Inclusivity)
//   • Input validation helpers         (User error protection)
//   • Graceful fallback when CDN libraries can't load offline (Fault tolerance)
(function () {
  'use strict';

  const $ = (s, r = document) => r.querySelector(s);
  const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const apiBase = () => {
    try { if (window.CTPi) return window.CTPi.get(); } catch (_) {}
    try { if (typeof CT_API === 'function') return CT_API(); } catch (_) {}
    return (localStorage.getItem('crabtrack_api_url') || location.origin).replace(/\/$/, '');
  };
  const toast = (m, t) => { try { showToast(m, t || 'warn'); } catch (_) {} };

  // ───────────────────────── Fault tolerance: libraries that failed to load ─────────────────────────
  // Chart.js / SheetJS come from a CDN. The service worker now caches them after the first online visit,
  // but on a brand-new device with no internet they can't load. Instead of the page crashing, say so.
  let libBanner = '';
  if (typeof window.Chart === 'undefined') {
    window.Chart = class { constructor() {} update() {} destroy() {} resize() {} };
    libBanner = 'Charts could not load (the chart library is missing and there is no internet). Readings, tables and alerts still work. Open the app once while online and charts will then work offline.';
  }
  if (typeof window.XLSX === 'undefined') {
    window.XLSX = new Proxy({}, { get() {
      toast('Excel export needs the SheetJS library. Connect to the internet once, then try again.', 'warn');
      throw new Error('XLSX library unavailable');
    } });
  }

  // ───────────────────────── User error protection: shared validators ─────────────────────────
  const todayStr = () => new Date().toISOString().slice(0, 10);
  const LIM = { weightMax: 3000, feedMax: 2000 };
  function checkDate(d) {
    if (!d) return 'Please choose a date.';
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || Number.isNaN(new Date(d).getTime())) return 'The date is not valid.';
    if (d > todayStr()) return 'The date cannot be in the future.';
    return null;
  }
  window.CTValidate = {
    weight(w, d) {
      if (!Number.isFinite(w) || w <= 0) return 'Weight must be a number greater than 0 g.';
      if (w > LIM.weightMax) return `Weight looks too high (maximum ${LIM.weightMax} g). Check the number.`;
      return checkDate(d);
    },
    feed(a, d) {
      if (!Number.isFinite(a) || a <= 0) return 'Feed amount must be a number greater than 0 g.';
      if (a > LIM.feedMax) return `Feed amount looks too high (maximum ${LIM.feedMax} g). Check the number.`;
      return checkDate(d);
    },
    date: checkDate,
    url(u) { try { const x = new URL(u); return /^https?:$/.test(x.protocol) ? null : 'Use an http:// or https:// address.'; } catch (_) { return 'That is not a valid web address.'; } },
  };

  // ───────────────────────── Display preferences (text size / contrast) ─────────────────────────
  const PREF_KEY = 'crabtrack_a11y';
  let pref = { size: 0, hc: false };
  try { pref = { ...pref, ...JSON.parse(localStorage.getItem(PREF_KEY) || '{}') }; } catch (_) {}
  const ZOOMS = [1, 1.15, 1.3], ZOOM_LABEL = ['100%', '115%', '130%'];
  function applyPrefs() {
    document.body.style.zoom = ZOOMS[pref.size] || 1;
    document.documentElement.classList.toggle('hc', !!pref.hc);
    const b = $('#a11yContrast'); if (b) b.setAttribute('aria-pressed', String(!!pref.hc));
    const s = $('#a11ySize'); if (s) s.title = `Text size: ${ZOOM_LABEL[pref.size]} (click to change)`;
    try { localStorage.setItem(PREF_KEY, JSON.stringify(pref)); } catch (_) {}
  }
  const cycleSize = () => { pref.size = (pref.size + 1) % ZOOMS.length; applyPrefs(); announce(`Text size ${ZOOM_LABEL[pref.size]}`); };
  const toggleContrast = () => { pref.hc = !pref.hc; applyPrefs(); announce(pref.hc ? 'High contrast on' : 'High contrast off'); };

  // Screen-reader announcements
  let live;
  function announce(msg) { if (live) { live.textContent = ''; setTimeout(() => { live.textContent = msg; }, 30); } }

  // ───────────────────────── Health polling + battery chip ─────────────────────────
  let health = null, healthErr = null, lastAutoFind = 0;
  window.ctRecheckHealth = () => { lastAutoFind = 0; fetchHealth(); };
  async function fetchHealth() {
    const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 6000);
    try {
      const r = await fetch(apiBase() + '/api/health', { signal: ctl.signal, cache: 'no-store' });
      const j = await r.json();
      // The service worker answers 503 {offline:true} when the Pi cannot be reached: that is "not reachable", not a server fault.
      if (!j || j.offline || (j.uptime_seconds == null && j.database == null)) { health = null; healthErr = 'Raspberry Pi not reachable'; }
      else { health = j; healthErr = r.ok ? null : 'Server reported a problem'; }
    } catch (e) { healthErr = 'Raspberry Pi not reachable'; }
    clearTimeout(t);
    // Not reachable at the saved address (e.g. you changed Wi-Fi): quietly search the other known addresses, at most once a minute.
    if (!health && window.CTPi && Date.now() - lastAutoFind > 60000) {
      lastAutoFind = Date.now();
      try {
        const r = await window.CTPi.find();
        if (r.found) { health = r.found.health; healthErr = null; try { cfg.piApi = r.found.base; } catch (_) {} }
      } catch (_) {}
    }
    updateBatteryChip();
    if ($('#pageHelp.active')) { renderStatus(); fetchExtras(); }
  }
  function updateBatteryChip() {
    const chip = $('#battBadge'); if (!chip) return;
    const b = health && health.battery && health.battery.lowest;
    if (!b || b.pct == null || b.level === 'ok') { chip.style.display = 'none'; return; }
    const prev = chip.dataset.level;
    chip.className = 'conn-badge ct-batt ' + b.level;
    chip.textContent = `🔋 ${Math.round(b.pct)}%`;
    chip.title = `${b.level === 'critical' ? 'CRITICAL' : 'Low'} battery on ${b.nodeId}. Click for details.`;
    chip.style.display = '';
    if (prev !== b.level) announce(`${b.level === 'critical' ? 'Critical' : 'Low'} battery: ${Math.round(b.pct)} percent on ${b.nodeId}`);
    chip.dataset.level = b.level;
  }

  // ───────────────────────── Help & Status page ─────────────────────────
  const fmtAge = s => s == null ? '—' : s < 90 ? `${s}s ago` : s < 5400 ? `${Math.round(s / 60)} min ago` : s < 172800 ? `${Math.round(s / 3600)} h ago` : `${Math.round(s / 86400)} days ago`;
  const fmtBytes = n => n == null ? '—' : n < 1048576 ? `${(n / 1024).toFixed(0)} KB` : `${(n / 1048576).toFixed(1)} MB`;
  const fmtUp = s => s == null ? '—' : s < 3600 ? `${Math.round(s / 60)} min` : s < 86400 ? `${(s / 3600).toFixed(1)} h` : `${(s / 86400).toFixed(1)} days`;
  const badge = (txt, cls) => `<span class="ct-badge ${cls}">${esc(txt)}</span>`;
  const info = () => window.CT_APP_INFO || {};
  // Contact values come from app-info.js; validate before they become links.
  const safeUrl = u => /^https:\/\/[^\s"'<>]+$/i.test(u || '') ? u : '';
  const safeMail = e => /^[^\s@<>"']+@[^\s@<>"']+\.[^\s@<>"']+$/.test(e || '') ? e : '';
  const safeTel = p => String(p || '').replace(/[^\d+]/g, '');
  const ageFrom = v => { const t = v ? new Date(v).getTime() : NaN; return Number.isFinite(t) ? Math.max(0, Math.round((Date.now() - t) / 1000)) : null; };

  // Extra status details (per-node list, Firebase mirror, notification channels). Only fetched while the Help page is open.
  let extras = { status: null, nodes: null };
  async function getJSON(path) {
    const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 6000);
    try { const r = await fetch(apiBase() + path, { signal: ctl.signal, cache: 'no-store' }); return r.ok ? await r.json() : null; }
    catch (_) { return null; } finally { clearTimeout(t); }
  }
  async function fetchExtras() {
    const [s, n] = await Promise.all([getJSON('/api/status'), getJSON('/api/nodes')]);
    extras = { status: s, nodes: Array.isArray(n) ? n : null };
    if ($('#pageHelp.active')) renderStatus();
  }

  function browserInfo() {
    const ua = navigator.userAgent || '';
    const m = /Edg\/([\d.]+)/.exec(ua) || /Chrome\/([\d.]+)/.exec(ua) || /Firefox\/([\d.]+)/.exec(ua) || /Version\/([\d.]+).*Safari/.exec(ua);
    const name = /Edg\//.test(ua) ? 'Edge' : /Chrome\//.test(ua) ? 'Chrome' : /Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : 'Unknown browser';
    const os = /Android ([\d.]+)/.exec(ua) ? 'Android ' + /Android ([\d.]+)/.exec(ua)[1] : /Windows NT 10/.test(ua) ? 'Windows 10/11' : /Windows/.test(ua) ? 'Windows' : /iPhone|iPad/.test(ua) ? 'iOS' : /Mac OS X/.test(ua) ? 'macOS' : /Linux/.test(ua) ? 'Linux' : 'Unknown OS';
    return `${name}${m ? ' ' + m[1].split('.')[0] : ''} · ${os}`;
  }
  function fbLine() {
    let on = false, age = null;
    try { on = !!(cfg && cfg.fbUrl); } catch (_) {}
    try { if (lastFbData) age = ageFrom(lastFbData); } catch (_) {}
    if (!on) return { html: `${badge('NOT SET UP', 'na')} <span class="ct-note">No Firebase address in ⚙ Config.</span>`, text: 'not configured' };
    if (age == null) return { html: `${badge('NO DATA YET', 'warn')} <span class="ct-note">Nothing received from Firebase since this page opened.</span>`, text: 'no data yet' };
    const b = age < 120 ? badge('LIVE', 'ok') : age < 600 ? badge('DELAYED', 'warn') : badge('STALE', 'bad');
    return { html: `${b} last data ${fmtAge(age)}`, text: `last data ${fmtAge(age)}` };
  }
  function dataSource() { const b = $('#connBadge'); return b ? b.textContent.replace('⬤', '').trim() : '—'; }

  const row = (k, v) => `<tr><th>${k}</th><td>${v}</td></tr>`;
  const grp = t => `<tr class="ct-grp"><th colspan="2">${t}</th></tr>`;

  // How is this page being reached? (local farm Wi-Fi, Tailscale, or another route)
  function accessRoute() {
    const h = location.hostname;
    if (/\.ts\.net$/i.test(h) || /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(h)) return { label: 'REMOTE · TAILSCALE', cls: 'ok', text: 'remote (Tailscale)' };
    if (/\.local$/i.test(h) || /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(h)) return { label: 'LOCAL · FARM WI-FI', cls: 'ok', text: 'local network' };
    if (h === 'localhost' || h === '127.0.0.1') return { label: 'THIS COMPUTER', cls: 'na', text: 'this computer' };
    if (/^[a-z0-9-]+$/i.test(h)) return { label: 'PRIVATE NAME (TAILSCALE?)', cls: 'ok', text: 'private name ' + h };
    return { label: 'OTHER ADDRESS', cls: 'na', text: 'other address ' + h };
  }

  function deviceRows() {
    const sw = !('serviceWorker' in navigator) ? `${badge('NOT SUPPORTED', 'na')} <span class="ct-note">This browser cannot save the app for offline use.</span>`
      : navigator.serviceWorker.controller ? `${badge('READY', 'ok')} <span class="ct-note">App files are saved on this device.</span>`
      : `${badge('NOT YET', 'warn')} <span class="ct-note">Reload once while online to finish saving the app.</span>`;
    const standalone = (window.matchMedia && matchMedia('(display-mode: standalone)').matches) || navigator.standalone;
    return grp('THIS DEVICE')
      + row('INTERNET / NETWORK', navigator.onLine ? badge('ONLINE', 'ok') : badge('OFFLINE', 'bad'))
      + row('BROWSER · SYSTEM', esc(browserInfo()) + ' <span class="ct-note">(Chrome or Edge recommended)</span>')
      + row('OFFLINE-READY', sw)
      + row('INSTALLED AS APP', standalone ? badge('YES', 'ok') : badge('NO — RUNNING IN BROWSER', 'na'))
      + row('CONNECTED VIA', `${badge(accessRoute().label, accessRoute().cls)} <code>${esc(location.host)}</code>`)
      + row('PI ADDRESS IN USE', `<code>${esc(apiBase())}</code>`);
  }

  function nodeList() {
    const list = extras.nodes; if (!list || !list.length) return '';
    const rows = list.map(n => {
      const s = !n.enabled ? badge('DISABLED', 'na') : n.online ? badge('ONLINE', 'ok') : badge('OFFLINE', 'bad');
      return `<tr><td><b>${esc(n.nodeId)}</b>${n.label && n.label !== n.nodeId ? ` <span class="ct-note">${esc(n.label)}</span>` : ''}</td><td>${s}</td><td>${n.secondsSinceSeen == null ? 'never' : fmtAge(n.secondsSinceSeen)}</td></tr>`;
    }).join('');
    return `<details class="ct-nodes"><summary>All registered nodes (${list.length})</summary>
      <div class="ct-scroll"><table class="ct-table ct-mini" aria-label="Registered nodes"><tr><th>NODE</th><th>STATUS</th><th>LAST SEEN</th></tr>${rows}</table></div>
      <p class="ct-note">A node is marked OFFLINE when it has not reported for longer than its own “offline after” time (set on the <a href="nodes.html">Nodes &amp; Feeding</a> page).</p></details>`;
  }

  function renderStatus() {
    const el = $('#ctStatusBody'); if (!el) return;
    const fb = fbLine();
    if (!health) {
      el.innerHTML = `<table class="ct-table" aria-label="System status">
        ${grp('RASPBERRY PI')}
        ${row('RASPBERRY PI SERVER', `${badge('OFFLINE', 'bad')} ${esc(healthErr || 'Checking…')}`)}
        ${row('WHY?', '<ul class="ct-note" style="margin:0;padding-left:18px">' + (window.CTPi ? window.CTPi.advice() : []).map(t => '<li>' + esc(t) + '</li>').join('') + '</ul>')}
        ${grp('CLOUD')}
        ${row('FIREBASE (DASHBOARD)', fb.html)}
        ${deviceRows()}
      </table>
      <p class="ct-note">The dashboard keeps showing the last known readings. Anything you log is saved on this device and sent to the Raspberry Pi automatically when it is reachable again (see the “PENDING” badge at the top).</p>`;
      return;
    }
    const h = health, age = h.last_reading_age_seconds;
    const fresh = age == null ? badge('NO DATA', 'na') : age < 120 ? badge('LIVE', 'ok') : age < 600 ? badge('DELAYED', 'warn') : badge('STALE', 'bad');
    const n = h.nodes || {}, db = h.database || {}, b = h.battery && h.battery.lowest, bk = h.backup && h.backup.last;
    const battRow = !h.battery ? `${badge('NOT REPORTED', 'na')} <span class="ct-note">No node is sending battery data.</span>`
      : b && b.pct != null ? `${badge(b.level === 'ok' ? 'OK' : b.level === 'low' ? 'LOW' : 'CRITICAL', b.level === 'ok' ? 'ok' : b.level === 'low' ? 'warn' : 'bad')} ${Math.round(b.pct)}% (${esc(b.nodeId)})`
      : `${badge('REPORTED', 'ok')} ${esc(h.battery.items.map(i => i.nodeId + ' ' + (i.volts != null ? i.volts.toFixed(1) + ' V' : '')).join(', '))}`;

    const st = extras.status, cloud = st && st.cloud;
    let mirror = `<span class="ct-note">Checking…</span>`;
    if (st) {
      if (!cloud || !cloud.enabled) mirror = `${badge('OFF', 'na')} <span class="ct-note">The Pi is not copying data to Firebase (not set up on the Pi).</span>`;
      else if (cloud.lastError) mirror = `${badge('PROBLEM', 'bad')} ${esc(String(cloud.lastError).slice(0, 120))}`;
      else { const a = ageFrom(cloud.lastSuccess); mirror = a == null ? `${badge('WAITING', 'warn')} <span class="ct-note">No copy sent yet.</span>` : `${badge('OK', 'ok')} last copy ${fmtAge(a)}`; }
    }
    let notif = `<span class="ct-note">Checking…</span>`;
    if (st && Array.isArray(st.notify_channels)) {
      const phone = st.notify_channels.filter(c => c !== 'log');
      notif = (phone.length ? `${badge('ON', 'ok')} ${esc(phone.join(', '))}` : `${badge('LOG ONLY', 'warn')} <span class="ct-note">No phone channel (Telegram / webhook) set up.</span>`)
        + (st.pending_outbox ? ` · ${st.pending_outbox} waiting to send` : '');
    }

    el.innerHTML = `<table class="ct-table" aria-label="System status">
      ${grp('RASPBERRY PI')}
      ${row('RASPBERRY PI SERVER', `${badge(h.ok ? 'ONLINE' : 'PROBLEM', h.ok ? 'ok' : 'bad')} up ${fmtUp(h.uptime_seconds)}`)}
      ${row('DATABASE', `${fmtBytes(db.size_bytes)} · ${db.readings ?? '—'} readings · kept ${db.retention_days ?? '—'} days`)}
      ${row('LAST BACKUP', bk ? fmtAge(ageFrom(bk.ts)) : 'none since last server start (runs nightly)')}
      ${grp('SENSORS &amp; POWER')}
      ${row('LAST SENSOR READING', `${fresh} ${fmtAge(age)}`)}
      ${row('SENSOR NODES', `${n.online ?? 0} of ${n.enabled ?? 0} online${n.offline && n.offline.length ? ` — offline: ${esc(n.offline.join(', '))}` : ''}`)}
      ${row('BATTERY (LOWEST)', battRow)}
      ${grp('CLOUD &amp; MESSAGES')}
      ${row('FIREBASE (DASHBOARD)', fb.html)}
      ${row('PI → FIREBASE COPY', mirror)}
      ${row('PHONE MESSAGES', notif)}
      ${row('DASHBOARD DATA SOURCE', esc(dataSource()))}
      ${deviceRows()}
    </table>${nodeList()}
    <p class="ct-note">Updated ${new Date().toLocaleTimeString()} · refreshes every 30 s while this page is open. Times are your device’s local time.</p>`;
  }

  function diagText() {
    const i = info(), h = health, L = [];
    L.push(`${i.name || 'CrabTrack'} diagnostic report`);
    L.push(`Created: ${new Date().toString()}`);
    L.push(`App: v${i.version || '?'} (build ${i.build || '?'})`);
    L.push(`Page: ${location.origin}${location.pathname}`);
    L.push(`Pi address: ${apiBase()}`);
    L.push(`Connected via: ${accessRoute().text} (${location.host})`);
    L.push(`Device: ${browserInfo()}`);
    L.push(`Network: ${navigator.onLine ? 'online' : 'offline'}`);
    L.push(`Data source badge: ${dataSource()}`);
    if (h) {
      const nn = h.nodes || {};
      L.push(`Raspberry Pi: ${h.ok ? 'online' : 'PROBLEM'}, up ${fmtUp(h.uptime_seconds)}`);
      L.push(`Last sensor reading: ${fmtAge(h.last_reading_age_seconds)}`);
      L.push(`Nodes online: ${nn.online ?? 0}/${nn.enabled ?? 0}; offline: ${(nn.offline || []).join(', ') || 'none'}`);
      L.push(`Battery: ${h.battery && h.battery.lowest && h.battery.lowest.pct != null ? Math.round(h.battery.lowest.pct) + '% (' + h.battery.lowest.nodeId + ')' : 'not reported'}`);
    } else L.push(`Raspberry Pi: not reachable (${healthErr || 'unknown'})`);
    L.push(`Firebase: ${fbLine().text}`);
    return L.join('\n');
  }
  async function copyText(txt) {
    try { await navigator.clipboard.writeText(txt); return true; } catch (_) {}
    try { const t = document.createElement('textarea'); t.value = txt; t.style.cssText = 'position:fixed;opacity:0'; document.body.appendChild(t); t.select(); const ok = document.execCommand('copy'); t.remove(); return ok; } catch (_) { return false; }
  }

  function limitsText() {
    try {
      return `pH ${thresholds.phMin}–${thresholds.phMax} · Salinity ${thresholds.salMin}–${thresholds.salMax} mS/cm · Temperature ${thresholds.tmpMin}–${thresholds.tmpMax} °C`;
    } catch (_) { return 'pH 7.0–8.5 · Salinity 10–25 mS/cm · Temperature 24–30 °C'; }
  }

  function devCard() {
    const i = info(), d = i.developer || {}, r = [];
    if (d.name) r.push(['Developer', esc(d.name) + (d.role ? ` <span class="ct-note">${esc(d.role)}</span>` : '')]);
    else if (d.role) r.push(['Role', esc(d.role)]);
    if (d.institution) r.push(['School / institution', esc(d.institution)]);
    if (d.adviser) r.push(['Adviser', esc(d.adviser)]);
    const em = safeMail(d.email); if (em) r.push(['Email', `<a href="mailto:${esc(em)}">${esc(em)}</a>`]);
    const tel = safeTel(d.phone); if (tel) r.push(['Phone / SMS', `<a href="tel:${esc(tel)}">${esc(d.phone)}</a>`]);
    const fb = safeUrl(d.facebook); if (fb) r.push(['Online', `<a href="${esc(fb)}" target="_blank" rel="noopener noreferrer">${esc(fb.replace(/^https:\/\//, ''))}</a>`]);
    if (d.hours) r.push(['Available', esc(d.hours)]);
    if (d.location) r.push(['Location', esc(d.location)]);
    return {
      hasMail: !!em,
      html: r.length
        ? `<table class="ct-table" aria-label="Developer contact">${r.map(x => `<tr><th>${x[0].toUpperCase()}</th><td>${x[1]}</td></tr>`).join('')}</table>`
        : '<p class="ct-note">Developer contact details have not been added yet. The developer can add them in <code>crabtrack/js/app-info.js</code>.</p>',
    };
  }

  function renderHelp() {
    const root = $('#pageHelp'); if (!root) return;
    if (!root.dataset.built) {
      root.dataset.built = '1';
      const i = info(), dev = devCard();
      root.innerHTML = `<div class="ct-help">
      <div class="pg-head"><h1>Help &amp; System Status</h1><p>How to use CrabTrack, what the colours mean, whether the system is healthy, and who to contact</p></div>

      <nav class="ct-toc" aria-label="On this page">
        <button class="tbtn" data-go="ctSecStatus">System status</button>
        <button class="tbtn" data-go="ctSecTutorial">Tutorial</button>
        <button class="tbtn" data-go="ctSecUse">Using the app</button>
        <button class="tbtn" data-go="ctSecFarm">Farm operations</button>
        <button class="tbtn" data-go="ctSecFix">Troubleshooting</button>
        <button class="tbtn" data-go="ctSecAbout">About &amp; contact</button>
      </nav>

      <div class="ct-grid" id="ctSecStatus">
        <section class="ct-card ct-wide" aria-labelledby="ctH2"><h2 id="ctH2">SYSTEM STATUS</h2><div id="ctStatusBody"><p>Checking…</p></div>
          <div class="ct-ctl"><button class="tbtn" id="ctRefresh">↻ Refresh now</button><button class="tbtn" id="ctFindPi">🔍 Find the Pi</button><button class="tbtn" id="ctCopyDiag">⧉ Copy diagnostic report</button></div>
          <p class="ct-note" id="ctCopyMsg" role="status" aria-live="polite"></p></section>

        <section class="ct-card" aria-labelledby="ctH1"><h2 id="ctH1">WHAT IS CRABTRACK?</h2>
          <p>CrabTrack is the web dashboard of the <b>SMART CRAB CONDO</b>. It shows the water quality (temperature, pH, salinity), the weight of the crab in each compartment (C01, C02, …), feeding records and alerts, so you can look after the crabs from any phone or computer.</p>
          <p><b>How the parts fit together</b></p>
          <ol><li><b>ESP32 sensor nodes</b> read temperature, pH, salinity (electrical conductivity) and, for each compartment, the weight from a load cell.</li>
          <li>Readings travel over Wi-Fi to the <b>Raspberry Pi 4</b>, which stores them in a local database, raises alerts and sends feeding reminders.</li>
          <li><b>Firebase</b> (cloud) keeps weight captures, schedules and control commands so the app also works away from the farm.</li>
          <li>Separate ESP32 boards run the <b>pump</b> and the <b>four solenoid valves</b> when told to by the Admin page or a schedule.</li>
          <li>A <b>solar panel and battery</b> keep the rig running; the battery level appears here only when a node reports it.</li></ol></section>
      </div>

      <h2 class="ct-sec" id="ctSecTutorial">TUTORIAL — STEP BY STEP</h2>
      <div class="ct-grid">
        <section class="ct-card ct-wide" aria-labelledby="ctTutH"><h2 id="ctTutH">START HERE</h2>
          <p>Open a step to see exactly what to click. Each one takes a few minutes.</p>
          <details open><summary>1 · First look: connect and read the dashboard</summary>
            <ol><li>Open the dashboard and sign in (top right).</li>
            <li>Check the badge at the top: <b>LIVE</b> means data is coming from the cloud. The Raspberry Pi has its own line in <b>Help &amp; Status</b>.</li>
            <li>On <b>Overview</b>, each card is one compartment. Use <b>Weight view</b> to switch between <i>Captured</i> (weight saved after each drain) and <i>Live</i>.</li>
            <li>To see an earlier day, choose a <b>Capture date</b>. Compartments with no capture that day show “--”. Press <b>Latest</b> to go back.</li></ol></details>
          <details><summary>2 · Working away from the farm (Tailscale)</summary>
            <ol><li>Install Tailscale on your phone or laptop and sign in with the same account as the Pi. Turn it <b>ON</b>.</li>
            <li>Open <b>⚙ Config</b> and press <b>🔍 Find the Pi automatically</b>.</li>
            <li>If it cannot find it, type <code>http://crabtrack:3000</code> (or the Pi’s <code>100.x.y.z</code> address) in <b>Remote (Tailscale) address</b>.</li>
            <li>Check <b>Help &amp; Status → System status</b>: the Raspberry Pi row should say ONLINE.</li></ol></details>
          <details><summary>3 · Add a compartment (C11, C12, …)</summary>
            <p><b>Software (30 seconds)</b></p>
            <ol><li>Open <b>⚙ Config → Farm setup</b>.</li>
            <li>Press <b>＋ Add compartment</b>. The page reloads and the new card appears (up to C99).</li></ol>
            <p><b>Hardware</b></p>
            <ol><li>Build the new weight node the same way as the others (ESP32 + HX711 + load cell).</li>
            <li>Open <code>firmware/crabtrack_weight_compartment</code> and change the only line that differs: <code>#define COMP_NUM 11</code> (11 = C11).</li>
            <li>Flash it. It reports to <code>/crab_monitor/weights/C11</code> and to the Pi by itself.</li>
            <li>Set its capture time on <b>Capture schedule settings</b> (it lists every compartment). The new card shows “--” until its first reading.</li></ol>
            <p class="ct-note">Tip: do the software step first, then power on the node. Removing the last compartment hides it on the dashboard; saved history stays in the database.</p></details>
          <details><summary>4 · Add a sensor (dissolved oxygen, ammonia, water level …)</summary>
            <p><b>Software</b></p>
            <ol><li><b>⚙ Config → Farm setup → Add a sensor</b>.</li>
            <li>Fill in <b>Name</b> (for example <i>Dissolved oxygen</i>); the <b>Key</b> fills itself (<code>dissolved_oxygen</code>) — your ESP32 must use exactly this key.</li>
            <li>Enter the <b>Unit</b>, the <b>Gauge min/max</b> (the bar’s scale) and the <b>OK from/to</b> range. Outside OK the sensor turns red and raises an alert.</li>
            <li>Press <b>＋ Add sensor</b>. It appears in the left sidebar under pH, salinity and temperature.</li></ol>
            <p><b>Hardware</b> — send the value with the key you chose, to the Pi:</p>
            <pre class="ct-note" style="white-space:pre-wrap;overflow:auto">curl -X POST http://crabtrack:3000/api/ingest \
  -H "Content-Type: application/json" \
  -d '{"node_id":"node7","dissolved_oxygen":6.4}'</pre>
            <p class="ct-note">On an ESP32 add <code>doc["dissolved_oxygen"] = value;</code> inside <code>buildPayload()</code> of <code>firmware/crabtrack_node</code> and give the node its own <code>NODE_ID</code> (<code>"node7"</code>). New nodes appear on the Nodes page automatically.</p></details>
          <details><summary>5 · Add any other node (pump, valve, extra board)</summary>
            <ol><li>Copy <code>firmware/crabtrack_node</code>, change <code>NODE_ID</code> to something unique (<code>"node8"</code>), flash it.</li>
            <li>It registers itself on the <b>Nodes &amp; Feeding</b> page within one reporting cycle. Rename it there, and set “offline after” to a little more than twice its reporting interval.</li></ol></details>
          <details><summary>6 · Daily routine</summary>
            <ol><li>Morning: look at the sidebar (all green = OPTIMAL) and the Alerts bell.</li>
            <li>Log feeding on <b>Feeding Log</b>; reminders arrive on your phone if Telegram is set up on the Pi.</li>
            <li>Weekly: <b>Reports</b> → export Excel; <b>Analytics</b> → look at growth per compartment.</li></ol></details>
          <p class="ct-note">Full written version with screenshots-free steps: <code>docs/TUTORIAL.md</code>.</p>
        </section>
      </div>

      <h2 class="ct-sec" id="ctSecUse">USING THE APP</h2>
      <div class="ct-grid">
        <section class="ct-card" aria-labelledby="ctH3"><h2 id="ctH3">QUICK START</h2>
          <ol><li>Open <b>Overview</b> — the top cards show the latest temperature, pH and salinity.</li>
          <li>Tap a compartment (C01, C02, …) to see its weight, history and notes.</li>
          <li>After feeding, open <b>Feeding Log</b> (or the compartment) and record the feed and amount.</li>
          <li>Check <b>Alerts</b> daily. Act on anything marked <b>ALERT</b> first.</li>
          <li>Use <b>Reports</b> to print or export an Excel/PDF summary.</li>
          <li>Open this page (<b>Help &amp; Status</b>) any time something looks wrong.</li></ol></section>

        <section class="ct-card" aria-labelledby="ctH4"><h2 id="ctH4">WHAT THE COLOURS MEAN</h2>
          <p>${badge('OPTIMAL', 'ok')} inside the safe range — nothing to do.</p>
          <p>${badge('WAITING', 'warn')} waiting for a reading, or close to a limit — keep watching.</p>
          <p>${badge('ALERT', 'bad')} outside the safe range — check the water/crabs now.</p>
          <p>${badge('OFFLINE', 'na')} a sensor node stopped reporting — check its power and Wi-Fi.</p>
          <p class="ct-note"><b>Current safe limits:</b> ${esc(limitsText())}. You can change them on the Alerts page (sign-in required).</p></section>

        <section class="ct-card" aria-labelledby="ctH5"><h2 id="ctH5">PAGE GUIDE</h2>
          <ul><li><b>Overview</b> – live readings and compartment cards</li>
          <li><b>Analytics</b> – charts of water quality and growth for the dates you choose</li>
          <li><b>Weight Monitoring</b> – live and saved daily weight captures, by date and compartment</li>
          <li><b>Feeding Log</b> – record and review feeding</li>
          <li><b>Alerts</b> – active warnings, safe limits and the feeding alarm sound</li>
          <li><b>Reports</b> – export or print records</li>
          <li><b>Top bar:</b> <b>⚙ Config</b> (connection addresses), <b>🛠 Admin</b>, <b>Sign in / Sign up</b>, <b>Install App</b>, <b>Aa</b> text size, <b>◐</b> high contrast</li>
          <li><b>Admin</b> (sign-in required) – Overview, Pump, Solenoids, Raspberry Pi, Feeding &amp; Notifications, Maintenance (backup, audit log), plus <a href="node-status.html">Node Status</a> and <a href="calibration_bare.html">Bare Calibration</a></li>
          <li><a href="nodes.html">Nodes &amp; Feeding</a> – add or edit sensor nodes and feeding times</li>
          <li><a href="scheduled-weight-capture.html">Scheduled weight capture</a> – daily capture time per compartment and saved history</li></ul></section>

        <section class="ct-card" aria-labelledby="ctH6"><h2 id="ctH6">THE READINGS EXPLAINED</h2>
          <ul><li><b>Temperature</b> – water temperature in °C from the probe in the water.</li>
          <li><b>pH</b> – how acidic or alkaline the water is (0–14). The probe needs calibration to be accurate.</li>
          <li><b>Salinity</b> – measured as electrical conductivity and shown in <b>mS/cm</b>. Do not read it as ppt unless it has been calibrated for that.</li>
          <li><b>Weight</b> – grams per compartment from a load cell. It includes anything resting on the scale, so tare (zero) the scale with the compartment empty.</li>
          <li>An impossible value (for example a disconnected probe) is ignored and flagged, so it cannot trigger alerts or automatic actions.</li></ul></section>

        <section class="ct-card" aria-labelledby="ctH7"><h2 id="ctH7">ACCOUNTS &amp; PRIVACY</h2>
          <ul><li>Anyone can <b>view</b> the dashboard. You are asked to sign in only to change something important (limits, connection settings, deleting records) or to open Admin.</li>
          <li><b>Sign in</b> once; this device remembers you until you press <b>Sign out</b>.</li>
          <li><b>Sign up</b> is for farmers and evaluators who answer the survey; sign-up accounts can view but cannot use Admin. Sign-up needs internet.</li>
          <li>Admin changes (sign-ins, valves, schedules, nodes) are recorded with the user and time in <b>Admin → Maintenance → Audit log</b>. Passwords are never recorded.</li>
          <li>Taking part is voluntary. Do not enter personal information you do not want to share.</li></ul></section>

        <section class="ct-card" aria-labelledby="ctH8"><h2 id="ctH8">WORKING OFFLINE &amp; INSTALLING</h2>
          <ul><li>On the farm Wi-Fi the dashboard works through the Raspberry Pi even with <b>no internet</b>.</li>
          <li>The last known readings stay on screen when the Pi cannot be reached. Entries you log wait on this device (“PENDING”) and upload by themselves later.</li>
          <li>Charts and Excel export use libraries saved the first time you open the app online.</li>
          <li><b>Install App</b> (top bar, or the browser menu → “Add to Home screen”) puts CrabTrack on your phone or computer like a normal app.</li></ul>
          <p class="ct-note">After an update, close and reopen the app once so the new version loads.</p></section>
      </div>

      <h2 class="ct-sec" id="ctSecFarm">FARM OPERATIONS</h2>
      <div class="ct-grid">
        <section class="ct-card ct-wide" aria-labelledby="ctH21"><h2 id="ctH21">REMOTE ACCESS — TWO ENTRANCES, ONE SYSTEM</h2>
          <p>You can open CrabTrack on the farm Wi-Fi or from anywhere else. Both addresses lead to the <b>same Raspberry Pi</b>, so there is <b>one server, one database and one set of records</b>.</p>
          <table class="ct-table" aria-label="Ways to reach CrabTrack">
            <tr><th>LOCAL ACCESS</th><td>On the farm Wi-Fi · <code>crabtrackpi.local:3000</code> <span class="ct-note">(or the Pi’s address on the farm network)</span></td></tr>
            <tr><th>REMOTE ACCESS</th><td>Any internet connection, through Tailscale · <code>crabtrack:3000</code> <span class="ct-note">(or the secure <code>https://…ts.net</code> address Tailscale prints)</span></td></tr></table>
          <ul><li>Records entered on the farm Wi-Fi are visible remotely, and records entered remotely are saved to the same Raspberry Pi database.</li>
          <li>Sensor readings, alerts, feeding records and weight history are shared. No second database is created and nothing needs to be synchronized between two dashboards.</li>
          <li>See which entrance you are using in <b>System status → Connected via</b>.</li>
          <li>Remote access is <b>private</b>: only devices signed in to your Tailscale account can reach the Pi. Nothing is opened on the router and nothing is public.</li>
          <li>The ESP32 nodes keep sending to the Pi on the farm network. Keep the MQTT port (1883) on the farm network and do not forward it on the router.</li></ul>
          <p class="ct-note"><b>Needs:</b> Tailscale installed and signed in on the Raspberry Pi and on the phone or laptop. <code>.local</code> names do not work on every phone or network; if one does not open, use the Pi’s address on the farm network. Entries logged while the Pi cannot be reached wait on the device (“PENDING”) and upload when it can. Full steps: <code>docs/REMOTE_ACCESS.md</code>.</p></section>
        <section class="ct-card" aria-labelledby="ctH9"><h2 id="ctH9">FEEDING REMINDERS &amp; ALERTS</h2>
          <ul><li>Feeding times are set in <b>Admin → Feeding &amp; Notifications</b> (or <a href="nodes.html">Nodes &amp; Feeding</a>) — label, time, compartments, grace minutes and repeat days.</li>
          <li>The Raspberry Pi checks the schedule. A due feeding shows in Alerts and rings the <b>feeding alarm</b> while the app is open. After the grace period the reminder becomes urgent.</li>
          <li>Tap <b>Fed</b> (or <b>Mark all fed</b>) to log it and stop the alarm. <b>Snooze 5 min</b> and <b>Silence</b> are also available. The alarm stops by itself after 5 minutes.</li>
          <li>Browsers allow sound only after one tap on the page — a small banner asks for it. Alerts → <b>Test feeding alarm</b> checks your sound.</li>
          <li>Phone messages (Telegram or webhook) work when the Pi has them set up and has internet. See “Phone messages” in System status.</li></ul></section>

        <section class="ct-card" aria-labelledby="ctH10"><h2 id="ctH10">CRAB WEIGHT RECORDS</h2>
          <ul><li>Each compartment is weighed once a day at its scheduled capture time (default <b>06:00</b>) and the result is saved to the cloud history.</li>
          <li><b>Live weight</b> appears only while the compartment’s node has reported in the last 30 seconds; otherwise it shows OFFLINE.</li>
          <li>“<b>—</b>” or “<b>No saved capture</b>” means nothing was recorded for that day. The app never fills gaps with estimates or sample numbers.</li>
          <li>Growth rate needs at least two captures on different days.</li>
          <li>To zero (tare) or calibrate a scale use <b>Admin → Bare Calibration</b> (sign-in required). It needs the matching calibration firmware on the compartment’s ESP32.</li></ul></section>

        <section class="ct-card" aria-labelledby="ctH11"><h2 id="ctH11">PUMP, VALVES &amp; SAFETY</h2>
          <ul><li>The pump and the four solenoid valves are controlled only from <b>Admin</b> (sign-in required): manual ON/OFF, schedules and rules. The page waits for the ESP32 to confirm each command.</li>
          <li><b>ALL VALVES OFF</b> (Admin → Solenoids) closes every valve at once.</li>
          <li>A daily drain-and-weigh cycle runs on the Pi (pump off → drain valves open → close → weigh → pump back on). Valves 1 and 2 are the drain valves.</li>
          <li>Automatic rules have thresholds, a cooldown and a safety cap, and turn <b>off</b> when their sensor stops reporting.</li>
          <li>Automatic salinity dosing rules are provided <b>switched off</b>; enable them only after the salinity calibration has been checked.</li>
          <li><b>Safety:</b> the software cannot replace physical protection. Check fuses, wiring and valve direction on the real rig, and do not leave valves or pump running unattended while testing.</li></ul></section>

        <section class="ct-card" aria-labelledby="ctH12"><h2 id="ctH12">MABILIS NA GABAY (FILIPINO)</h2>
          <ul lang="tl"><li><b>Overview</b> – tingnan ang pH, alat (salinity), temperatura at timbang ng bawat kompartimento.</li>
          <li><b>Alerts</b> – lalabas dito ang babala kapag lumabas sa ligtas na antas ang mga sukat.</li>
          <li><b>Feeding Log</b> – itala ang pagpapakain at tingnan ang paalala. Pindutin ang <b>Fed</b> kapag napakain na.</li>
          <li><b>Weight Monitoring</b> – timbang ng alimango at kasaysayan ng paglaki.</li>
          <li><b>System Status</b> – tingnan kung gumagana ang Raspberry Pi, mga sensor node at baterya. Kung OFFLINE ang node, suriin ang kuryente at Wi-Fi nito.</li>
          <li><b>Admin</b> – kailangang mag-sign in; dito kinokontrol ang bomba at mga balbula.</li>
          <li>Kapag walang koneksyon, makikita pa rin ang huling sukat; ipapadala ang mga naitala kapag bumalik ang koneksyon.</li>
          <li>Para sa tulong, tingnan ang <b>Developer &amp; Support</b> sa ibaba.</li></ul></section>
      </div>

      <h2 class="ct-sec" id="ctSecFix">TROUBLESHOOTING</h2>
      <div class="ct-grid">
        <section class="ct-card" aria-labelledby="ctH13"><h2 id="ctH13">DATA PROBLEMS</h2>
          <details><summary>The top badge says DEMO or the numbers do not change</summary><p>The app cannot reach the Raspberry Pi or Firebase. Check that the phone/PC is on the same Wi-Fi, then open ⚙ Config and confirm the Raspberry Pi API address. Compare with “Pi address in use” in System status.</p></details>
          <details><summary>A sensor shows OFFLINE</summary><p>Check the ESP32 node’s power and Wi-Fi. It reconnects by itself; the dashboard updates within a few seconds after it reports again. The node list in System status shows when it was last seen.</p></details>
          <details><summary>Values look old</summary><p>Look at “Last sensor reading” in System status. DELAYED or STALE means the sensors stopped sending, even if the dashboard still shows numbers. Check the nodes, the Pi and the Wi-Fi router.</p></details>
          <details><summary>I saw “Invalid reading ignored”</summary><p>A sensor sent an impossible value (for example a disconnected temperature probe). The system ignored it so it cannot affect alerts or automatic dosing. Check the probe and its wiring.</p></details>
          <details><summary>Weight shows “—” or OFFLINE</summary><p>“—” means no capture was saved for that day. OFFLINE means the compartment’s node has not reported in the last 30 seconds: check its power and Wi-Fi, then use Scheduled weight capture to confirm a capture time is set.</p></details>
          <details><summary>Entries show “PENDING”</summary><p>They are saved on this device and will upload automatically when the Pi is reachable. Tap the badge to try again now.</p></details>
          <details><summary>Charts or Excel export do not work</summary><p>These libraries are saved the first time the app is opened with internet. Connect once, reload, and try again.</p></details></section>

        <section class="ct-card" aria-labelledby="ctH14"><h2 id="ctH14">ACCESS &amp; ALERT PROBLEMS</h2>
          <details><summary>I cannot sign in</summary><p>Type the username only (not an email). The admin account is created once on the Admin page. Sign-up accounts need internet and cannot open Admin. After 5 wrong tries the Pi locks sign-in for a while.</p></details>
          <details><summary>No feeding alarm sound</summary><p>Tap anywhere on the page once (browsers block sound until then), keep the tab or installed app open, check the phone is not on silent, and try Alerts → Test feeding alarm.</p></details>
          <details><summary>No phone messages</summary><p>System status → “Phone messages” must show ON. Otherwise Telegram or a webhook is not set up on the Pi, or the Pi has no internet.</p></details>
          <details><summary>A pump or valve command does not react</summary><p>Check Admin → Pump or Solenoids: the ESP32 connection must show online. Commands are confirmed by the ESP32; no confirmation means it did not receive them.</p></details>
          <details><summary>Low battery warning</summary><p>The backup battery is running low. Check the solar panel, charge controller and connections. Critical means backup power may stop soon.</p></details>
          <details><summary>I have no internet</summary><p>The dashboard still works on the farm Wi-Fi through the Raspberry Pi. Cloud features (Firebase weights, sign-up, remote access) wait until internet returns.</p></details>
          <p class="ct-note">Still stuck? Press <b>Copy diagnostic report</b> in System status and send it with a short description (see Developer &amp; Support).</p></section>

        <section class="ct-card" aria-labelledby="ctH15"><h2 id="ctH15">DISPLAY &amp; ACCESSIBILITY</h2>
          <p>Make the app easier to read. Your choice is remembered on this device.</p>
          <div class="ct-ctl"><button class="tbtn" id="ctSize">Text size: <span id="ctSizeLbl"></span></button>
          <button class="tbtn" id="ctHC" aria-pressed="false">High contrast</button></div>
          <p class="ct-note">Keyboard: press <b>Tab</b> to move, <b>Enter</b> or <b>Space</b> to open a menu item. The first Tab stop is “Skip to main content”.</p></section>
      </div>

      <h2 class="ct-sec" id="ctSecAbout">ABOUT &amp; CONTACT</h2>
      <div class="ct-grid">
        <section class="ct-card" aria-labelledby="ctH16"><h2 id="ctH16">DEVELOPER &amp; SUPPORT</h2>
          ${dev.html}
          <div class="ct-ctl">${dev.hasMail ? '<button class="tbtn" id="ctReport">✉ Report a problem by email</button>' : ''}<button class="tbtn" id="ctCopyDiag2">⧉ Copy diagnostic report</button></div>
          <p class="ct-note"><b>When you report a problem, please include:</b> what you were doing, what you expected, what happened instead, the page and time, the compartment or node involved, and the diagnostic report.</p></section>

        <section class="ct-card" aria-labelledby="ctH17"><h2 id="ctH17">ABOUT THIS APP</h2>
          <table class="ct-table" aria-label="About">
            <tr><th>APP</th><td>${esc(i.name || 'CrabTrack')} · version ${esc(i.version || '—')}</td></tr>
            <tr><th>BUILD DATE</th><td>${esc(i.build || '—')}</td></tr>
            <tr><th>PROJECT</th><td>${esc(i.project || '')}</td></tr>
            <tr><th>PURPOSE</th><td>Improve the survival, water quality and manageability of mud crab (<i>Scylla serrata</i>) fattening for small-scale raisers.</td></tr></table>
          <p class="ct-note">Water-quality limits and automatic actions are aids for the raiser, not a guarantee of crab survival. Keep checking the crabs yourself.</p></section>

        <section class="ct-card" aria-labelledby="ctH18"><h2 id="ctH18">DEVICE REQUIREMENTS</h2>
          <table class="ct-table" aria-label="Requirements">
            <tr><th>PROCESSOR</th><td>Dual-core 2.0 GHz or higher</td></tr>
            <tr><th>MEMORY</th><td>4 GB RAM or more</td></tr>
            <tr><th>COMPUTER</th><td>Windows 10 or higher</td></tr>
            <tr><th>BROWSER</th><td>Latest Google Chrome or Microsoft Edge</td></tr>
            <tr><th>PHONE</th><td>Android 8.0 (Oreo) or higher with a web browser</td></tr>
            <tr><th>NETWORK</th><td>Stable Wi-Fi (the farm Wi-Fi is enough for Pi mode)</td></tr></table>
          <p class="ct-note">These are the conditions set for the system evaluation. Other modern browsers usually work but were not the test target.</p></section>

        <section class="ct-card" aria-labelledby="ctH19"><h2 id="ctH19">WORDS USED IN THIS APP</h2>
          <details><summary>RAS (Recirculating Aquaculture System)</summary><p>Water is filtered and pumped around again instead of being thrown away.</p></details>
          <details><summary>EC / salinity</summary><p>Electrical conductivity: salty water conducts more. The app uses it to show salinity in mS/cm.</p></details>
          <details><summary>ESP32 / node</summary><p>A small Wi-Fi circuit board. A “node” is one board with its sensors or actuators.</p></details>
          <details><summary>Raspberry Pi</summary><p>The small computer on the farm that stores readings and runs alerts and schedules.</p></details>
          <details><summary>Firebase</summary><p>Online database that lets the app reach weights, schedules and controls from anywhere with internet.</p></details>
          <details><summary>Load cell / HX711</summary><p>The weight sensor under each compartment and its amplifier chip.</p></details>
          <details><summary>Solenoid valve</summary><p>An electric valve that opens or closes a water line.</p></details>
          <details><summary>Compartment (C01, C02, …)</summary><p>One crab cell in the condominium rack. Each holds one crab.</p></details>
          <details><summary>PWA / Install App</summary><p>A website that can be installed and opened like an app, even offline.</p></details></section>

        <section class="ct-card" aria-labelledby="ctH20"><h2 id="ctH20">FOR EVALUATORS: WHERE TO LOOK</h2>
          <p class="ct-note" style="margin-top:0">Quality characteristics of ISO/IEC 25010 used in the IT expert questionnaire, and where each can be tried:</p>
          <ul><li><b>Functional suitability</b> – Overview, Weight Monitoring, Alerts, Feeding Log</li>
          <li><b>Performance efficiency</b> – “Last sensor reading” and database size in System status</li>
          <li><b>Compatibility</b> – ESP32 → Pi → Firebase → app rows in System status</li>
          <li><b>Interaction capability</b> – this page, validation messages when logging a weight, Aa / ◐ buttons</li>
          <li><b>Reliability</b> – switch off the internet, reload, watch PENDING entries sync later</li>
          <li><b>Security</b> – sign-in, Admin-only controls, Audit log</li>
          <li><b>Maintainability &amp; flexibility</b> – Nodes &amp; Feeding page (add or replace a node), node list in System status</li>
          <li><b>Safety</b> – battery chip, invalid-reading alerts, ALL VALVES OFF, rules that switch off on sensor loss</li></ul>
          <p class="ct-note">Write any incident you meet in the <b>Remarks</b> column of the questionnaire. Use <b>Copy diagnostic report</b> to capture the system state at that moment.</p></section>
      </div></div>`;

      root.querySelectorAll('[data-go]').forEach(b => b.onclick = () => {
        const t = document.getElementById(b.dataset.go);
        if (t) { t.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' }); announce('Jumped to ' + b.textContent); }
      });
      const doCopy = async () => {
        const ok = await copyText(diagText());
        const m = $('#ctCopyMsg'); if (m) m.textContent = ok ? 'Diagnostic report copied. Paste it into your message.' : 'Could not copy automatically. Please select and copy the status table instead.';
        toast(ok ? 'Diagnostic report copied' : 'Could not copy the report', ok ? 'ok' : 'warn');
      };
      $('#ctCopyDiag').onclick = doCopy; $('#ctCopyDiag2').onclick = doCopy;
      const rep = $('#ctReport');
      if (rep) rep.onclick = () => {
        const d = info().developer || {}, em = safeMail(d.email); if (!em) return;
        const subject = `${info().name || 'CrabTrack'} problem report`;
        const body = `Describe the problem here:\n\n\n--- Diagnostic report ---\n${diagText()}`;
        location.href = `mailto:${em}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body.slice(0, 1800))}`;
      };
      $('#ctFindPi').onclick = () => { $('#ctStatusBody').innerHTML = '<p>Looking for the Pi on the farm network and Tailscale…</p>'; window.ctRecheckHealth(); };
      $('#ctRefresh').onclick = () => { $('#ctStatusBody').innerHTML = '<p>Checking…</p>'; fetchHealth(); };
      $('#ctSize').onclick = () => { cycleSize(); $('#ctSizeLbl').textContent = ZOOM_LABEL[pref.size]; };
      $('#ctHC').onclick = () => { toggleContrast(); $('#ctHC').setAttribute('aria-pressed', String(pref.hc)); };
    }
    $('#ctSizeLbl').textContent = ZOOM_LABEL[pref.size];
    $('#ctHC').setAttribute('aria-pressed', String(pref.hc));
    renderStatus(); fetchHealth();
  }
  window.renderHelp = renderHelp;

  // ───────────────────────── Accessibility enhancement pass ─────────────────────────
  function enhanceA11y() {
    document.querySelectorAll('.sb-nav-item').forEach(n => {
      if (n.dataset.a11y) return; n.dataset.a11y = '1';
      n.setAttribute('role', 'button'); n.tabIndex = 0;
      n.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); n.click(); } });
    });
    document.querySelectorAll('input,select,textarea').forEach(f => {
      if (f.type === 'hidden' || f.getAttribute('aria-label') || f.getAttribute('aria-labelledby')) return;
      if (f.id && document.querySelector(`label[for="${CSS.escape(f.id)}"]`)) return;
      if (f.closest('label')) return;
      const prevLabel = f.previousElementSibling && /^(LABEL|SPAN|DIV)$/.test(f.previousElementSibling.tagName) ? f.previousElementSibling.textContent.trim() : '';
      const txt = f.getAttribute('placeholder') || f.title || prevLabel || (f.parentElement && f.parentElement.querySelector('label') ? f.parentElement.querySelector('label').textContent.trim() : '') || f.id || f.name;
      if (txt) f.setAttribute('aria-label', txt.slice(0, 80));
    });
    document.querySelectorAll('.sb-nav-item').forEach(n => n.classList.contains('active') ? n.setAttribute('aria-current', 'page') : n.removeAttribute('aria-current'));
  }

  // ───────────────────────── Boot ─────────────────────────
  function boot() {
    // skip link + landmarks + live region
    if (!$('.skip-link')) document.body.insertAdjacentHTML('afterbegin', '<a class="skip-link" href="#mainContent">Skip to main content</a>');
    const aside = $('aside.sidebar'); if (aside) { aside.setAttribute('aria-label', 'Main navigation'); aside.setAttribute('role', 'navigation'); }
    const main = $('main.main'); if (main) { main.id = 'mainContent'; main.tabIndex = -1; }
    live = document.createElement('div'); live.className = 'sr-only'; live.setAttribute('role', 'status'); live.setAttribute('aria-live', 'polite'); document.body.appendChild(live);
    ['connBadge', 'syncBadge', 'fbBadge'].forEach(id => { const e = document.getElementById(id); if (e) { e.setAttribute('role', 'status'); e.setAttribute('aria-live', 'polite'); } });

    // top-bar controls
    const ib = $('#installBtn');
    if (ib && !$('#a11ySize')) {
      ib.insertAdjacentHTML('beforebegin',
        '<button class="tbtn" id="a11ySize" aria-label="Change text size">Aa</button>' +
        '<button class="tbtn" id="a11yContrast" aria-label="Toggle high contrast" aria-pressed="false">◐</button>');
      $('#a11ySize').onclick = cycleSize; $('#a11yContrast').onclick = toggleContrast;
    }
    const sb = $('#syncBadge');
    if (sb && !$('#battBadge')) {
      sb.insertAdjacentHTML('afterend', '<span class="conn-badge ct-batt" id="battBadge" role="status" aria-live="polite" style="display:none" tabindex="0"></span>');
      $('#battBadge').onclick = () => showPage('help');
    }

    // chart-library banner
    if (libBanner && main) main.insertAdjacentHTML('afterbegin', `<div class="ct-banner" role="alert">⚠ ${esc(libBanner)}</div>`);

    // announce page changes + keep aria-current in sync
    const orig = window.showPage;
    if (typeof orig === 'function') {
      window.showPage = function (name) {
        const r = orig.apply(this, arguments);
        enhanceA11y();
        const h = $('.page.active h1, .page.active .pg-head h1');
        announce(`Showing ${h ? h.textContent : name}`);
        return r;
      };
    }
    applyPrefs(); enhanceA11y();
    setTimeout(enhanceA11y, 1500);                       // late-rendered forms/modals
    fetchHealth(); setInterval(() => { if (!document.hidden) fetchHealth(); }, 30000);
    window.addEventListener('online', fetchHealth);
    window.addEventListener('offline', () => { healthErr = 'No network connection'; health = null; renderStatus(); });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
})();
