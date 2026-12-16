// ══════════════════════════════════════════════════════════
// farm-ui.js — "Farm setup" (add compartments / add sensors) + display of extra sensors
// ══════════════════════════════════════════════════════════
// Needs farm-config.js (CTFarm). Hooks used by dashboard.js:
//   ctExtrasIngest(obj…)   read extra-sensor values out of any payload
//   ctExtrasSidebarHTML()  sensor blocks for the left sidebar
//   ctExtrasAlerts()       out-of-range extra sensors, for the Alerts page
// ⚙ Config → "FARM SETUP" calls renderFarmSetup(), addCompartment(), removeCompartment(), addExtraSensor(), removeExtraSensor().
(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const VKEY = 'crabtrack_extra_vals';
  let vals = {}; try { vals = JSON.parse(localStorage.getItem(VKEY) || '{}') || {}; } catch (_) {}
  const say = (m, t) => { try { showToast(m, t || 'ok'); } catch (_) { /* toast not ready */ } };

  // ── reading values ──
  window.ctExtrasIngest = function () {
    if (!window.CTFarm) return;
    const objs = Array.from(arguments).filter(o => o && typeof o === 'object');
    let changed = false;
    CTFarm.sensors.forEach(s => {
      for (const o of objs) {
        const v = o[s.key];
        if (v !== undefined && v !== null && v !== '' && Number.isFinite(Number(v))) { vals[s.key] = { v: Number(v), at: Date.now() }; changed = true; break; }
      }
    });
    if (changed) { try { localStorage.setItem(VKEY, JSON.stringify(vals)); } catch (_) {} }
  };
  const cur = s => { const r = vals[s.key]; return r && Number.isFinite(r.v) ? r.v : null; };
  function status(s) {
    const v = cur(s); if (v === null) return 'warn';
    if (s.okMin !== null && v < s.okMin) return 'err';
    if (s.okMax !== null && v > s.okMax) return 'err';
    return 'ok';
  }

  // ── sidebar blocks ──
  window.ctExtrasSidebarHTML = function () {
    if (!window.CTFarm || typeof sensorBlock !== 'function') return '';
    return CTFarm.sensors.map(s => {
      const v = cur(s);
      const lo = s.min ?? 0, hi = s.max ?? (s.okMax !== null ? s.okMax * 1.5 : 100);
      const pct = v === null || hi === lo ? 0 : ((v - lo) / (hi - lo) * 100).toFixed(0);
      return sensorBlock('sx', esc(s.label.toUpperCase()), v === null ? '--' : v.toFixed(s.decimals), esc(s.unit), pct, '#A855F7', String(lo), String(hi), status(s));
    }).join('');
  };
  window.ctExtrasAlerts = function () {
    if (!window.CTFarm) return [];
    return CTFarm.sensors.filter(s => status(s) === 'err').map(s => ({
      sensor: s.label, val: cur(s).toFixed(s.decimals) + (s.unit ? ' ' + s.unit : ''),
      th: `${s.okMin ?? '…'}–${s.okMax ?? '…'}`, level: 'alert',
    }));
  };

  // ── Config → Farm setup ──
  function sensorRows() {
    const list = CTFarm.sensors;
    if (!list.length) return '<div class="mf-hint">No extra sensors yet. pH, salinity and temperature are built in.</div>';
    return list.map(s => `<div style="display:flex;align-items:center;gap:8px;justify-content:space-between;padding:6px 0;border-bottom:1px solid var(--border)">
      <div style="min-width:0"><b>${esc(s.label)}</b> <span class="mf-hint" style="display:inline">key <code>${esc(s.key)}</code>${s.unit ? ' · ' + esc(s.unit) : ''}${(s.okMin !== null || s.okMax !== null) ? ' · OK ' + (s.okMin ?? '…') + '–' + (s.okMax ?? '…') : ''}</span></div>
      <button type="button" class="btn-s" onclick="removeExtraSensor('${esc(s.key)}')" aria-label="Remove ${esc(s.label)}">Remove</button></div>`).join('');
  }
  window.renderFarmSetup = function () {
    const box = $('farmSetupBody'); if (!box || !window.CTFarm) return;
    const n = CTFarm.count, ids = CTFarm.ids();
    box.innerHTML = `
      <div class="mf"><label>COMPARTMENTS</label>
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
          <b style="font-size:15px">${n}</b><span class="mf-hint" style="display:inline">${ids[0]} – ${ids[n - 1]}</span>
          <button type="button" class="btn-p" onclick="addCompartment()" ${n >= CTFarm.MAX ? 'disabled' : ''}>＋ Add compartment (${'C' + String(n + 1).padStart(2, '0')})</button>
          <button type="button" class="btn-s" onclick="removeCompartment()" ${n <= 1 ? 'disabled' : ''}>− Remove ${ids[n - 1]}</button>
        </div>
        <div class="mf-hint">Adding only updates the software. Then flash one more weight ESP32 with <code>COMPARTMENT_ID "${'C' + String(n + 1).padStart(2, '0')}"</code> (see Help → Tutorial).</div>
      </div>
      <div class="mf"><label>EXTRA SENSORS</label><div id="farmSensorList">${sensorRows()}</div></div>
      <div class="mf"><label>ADD A SENSOR</label>
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(120px,1fr));gap:8px">
          <input id="fsLabel" placeholder="Name (e.g. Dissolved oxygen)" aria-label="Sensor name">
          <input id="fsKey" placeholder="Key (e.g. do_mgl)" aria-label="Sensor key sent by the ESP32">
          <input id="fsUnit" placeholder="Unit (mg/L)" aria-label="Unit">
          <input id="fsMin" type="number" step="any" placeholder="Gauge min" aria-label="Gauge minimum">
          <input id="fsMax" type="number" step="any" placeholder="Gauge max" aria-label="Gauge maximum">
          <input id="fsOkMin" type="number" step="any" placeholder="OK from" aria-label="Healthy range from">
          <input id="fsOkMax" type="number" step="any" placeholder="OK to" aria-label="Healthy range to">
        </div>
        <div style="margin-top:8px"><button type="button" class="btn-p" onclick="addExtraSensor()">＋ Add sensor</button></div>
        <div class="mf-hint" id="farmSensorHint">Outside the OK range the sensor turns red and raises an alert. Your ESP32 sends it as <code>{"key": value}</code> to the Pi (<code>/api/ingest</code>) or Firebase.</div>
      </div>
      <div id="farmMsg" role="status" aria-live="polite" class="mf-hint"></div>`;
    const lab = $('fsLabel'), key = $('fsKey');
    if (lab && key) lab.addEventListener('input', () => { if (!key.dataset.touched) key.value = CTFarm.slug(lab.value); });
    if (key) key.addEventListener('input', () => { key.dataset.touched = '1'; });
  };
  const msg = (t, bad) => { const m = $('farmMsg'); if (m) { m.textContent = t; m.style.color = bad ? 'var(--amber)' : 'var(--teal)'; } };
  const piNote = pi => pi === 'saved' ? ' Saved on the Raspberry Pi too.' : pi === 'needs-admin' ? ' (Sign in as admin to also save it on the Pi.)' : pi === 'unreachable' ? ' (Pi not reachable — saved on this device only.)' : '';

  window.addCompartment = async function () {
    const n = CTFarm.count; if (n >= CTFarm.MAX) return;
    const r = await CTFarm.save({ count: n + 1 });
    msg(`Added C${String(n + 1).padStart(2, '0')}. Reloading…${piNote(r.pi)}`);
    setTimeout(() => location.reload(), 900);
  };
  window.removeCompartment = async function () {
    const n = CTFarm.count; if (n <= 1) return;
    const id = 'C' + String(n).padStart(2, '0');
    if (!confirm(`Remove ${id} from the dashboard?\n\nIts saved history stays in Firebase / the Pi, but it will no longer be shown here.`)) return;
    const r = await CTFarm.save({ count: n - 1 });
    msg(`Removed ${id}. Reloading…${piNote(r.pi)}`);
    setTimeout(() => location.reload(), 900);
  };
  window.addExtraSensor = async function () {
    const label = $('fsLabel').value.trim(), key = CTFarm.slug($('fsKey').value || label);
    const num = id => { const v = $(id).value.trim(); return v === '' ? null : Number(v); };
    const [min, max, okMin, okMax] = ['fsMin', 'fsMax', 'fsOkMin', 'fsOkMax'].map(num);
    if (!label) return msg('Give the sensor a name.', true);
    if (!key) return msg('The key may only use letters, numbers and _.', true);
    if (['ph', 'salinity', 'temperature'].includes(key) || CTFarm.sensors.some(s => s.key === key)) return msg(`The key “${key}” is already used.`, true);
    if ([min, max, okMin, okMax].some(v => v !== null && !Number.isFinite(v))) return msg('Ranges must be numbers.', true);
    if (min !== null && max !== null && min >= max) return msg('Gauge min must be below gauge max.', true);
    if (okMin !== null && okMax !== null && okMin > okMax) return msg('“OK from” must not be above “OK to”.', true);
    const r = await CTFarm.save({ sensors: CTFarm.sensors.concat([{ key, label, unit: $('fsUnit').value.trim(), min, max, okMin, okMax, decimals: 1 }]) });
    renderFarmSetup();
    try { renderSidebar(); } catch (_) {}
    msg(`Added “${label}”. Make your ESP32 send {"${key}": value}.${piNote(r.pi)}`);
  };
  window.removeExtraSensor = async function (key) {
    const s = CTFarm.sensors.find(x => x.key === key); if (!s) return;
    if (!confirm(`Remove the sensor “${s.label}” from the dashboard?`)) return;
    const r = await CTFarm.save({ sensors: CTFarm.sensors.filter(x => x.key !== key) });
    delete vals[key]; try { localStorage.setItem(VKEY, JSON.stringify(vals)); } catch (_) {}
    renderFarmSetup();
    try { renderSidebar(); } catch (_) {}
    msg(`Removed “${s.label}”.${piNote(r.pi)}`);
  };

  // Pick up a newer setup saved from another device (via the Pi).
  window.addEventListener('load', () => { if (window.CTFarm) CTFarm.pull().then(ch => { if (ch) location.reload(); else { try { renderSidebar(); } catch (_) {} } }); });
})();

// Compartment drop-downs that used to be typed out C01…C10 in the HTML are rebuilt from the farm size.
(function () {
  function fill() {
    if (!window.CTFarm) return;
    const ids = CTFarm.ids();
    const focus = document.getElementById('analyticsFocusComp');
    if (focus) { const keep = focus.value; focus.innerHTML = ids.map(c => `<option value="${c}">${c}</option>`).join(''); if (ids.includes(keep)) focus.value = keep; }
    const feed = document.getElementById('feedFilterComp');
    if (feed) { const keep = feed.value; feed.innerHTML = '<option value="">All compartments</option>' + ids.map(c => `<option>${c}</option>`).join(''); feed.value = ids.includes(keep) ? keep : ''; }
  }
  fill();
  document.addEventListener('DOMContentLoaded', fill);
})();
