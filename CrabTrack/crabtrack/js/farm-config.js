// ══════════════════════════════════════════════════════════
// farm-config.js — how big is the farm? (compartments + extra sensors)
// ══════════════════════════════════════════════════════════
// One source of truth for "how many compartments" and "which extra sensors" so the dashboard,
// weight monitor, schedules and admin pages no longer assume exactly C01–C10 + pH/salinity/temperature.
//   • Stored in this browser (localStorage) and mirrored to the Raspberry Pi (/api/farm) when it is
//     reachable, so a phone and a laptop agree.
//   • Changing the number of compartments reloads the page once (every screen rebuilds from the new count).
(function () {
  'use strict';
  const K = 'crabtrack_farm_v1';
  const MAX_COMPARTMENTS = 99;           // IDs are C01…C99
  const DEFAULT = { count: 10, sensors: [], updatedAt: 0 };

  const pad = n => String(n).padStart(2, '0');
  const slug = s => String(s || '').toLowerCase().replace(/[^a-z0-9_]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 24);

  function clean(raw) {
    const f = { ...DEFAULT, ...(raw && typeof raw === 'object' ? raw : {}) };
    f.count = Math.min(MAX_COMPARTMENTS, Math.max(1, parseInt(f.count, 10) || DEFAULT.count));
    const seen = new Set(['ph', 'salinity', 'temperature']);
    f.sensors = (Array.isArray(f.sensors) ? f.sensors : []).map(s => {
      const key = slug(s && s.key);
      const num = v => (v === '' || v === null || v === undefined || !Number.isFinite(Number(v))) ? null : Number(v);
      return key ? {
        key, label: String(s.label || key).slice(0, 30), unit: String(s.unit || '').slice(0, 10),
        min: num(s.min), max: num(s.max), okMin: num(s.okMin), okMax: num(s.okMax),
        decimals: Math.min(4, Math.max(0, parseInt(s.decimals, 10) || 1)),
      } : null;
    }).filter(s => s && !seen.has(s.key) && seen.add(s.key));
    f.updatedAt = Number(f.updatedAt) || 0;
    return f;
  }

  let farm;
  try { farm = clean(JSON.parse(localStorage.getItem(K) || 'null')); } catch (_) { farm = clean(null); }
  const persist = () => { try { localStorage.setItem(K, JSON.stringify(farm)); } catch (_) {} };

  const api = () => { try { return window.CTPi ? window.CTPi.get() : ''; } catch (_) { return ''; } };
  const token = () => { try { return sessionStorage.getItem('crabtrack_admin_token') || ''; } catch (_) { return ''; } };

  const CTFarm = {
    MAX: MAX_COMPARTMENTS,
    get count() { return farm.count; },
    get sensors() { return farm.sensors.slice(); },
    id: i => 'C' + pad(i + 1),                       // 0-based index → "C01"
    ids: () => Array.from({ length: farm.count }, (_, i) => 'C' + pad(i + 1)),
    isId: s => { const m = /^C(\d{2})$/.exec(String(s || '')); return !!m && +m[1] >= 1 && +m[1] <= farm.count; },
    index: s => { const m = /^C(\d{2})$/.exec(String(s || '')); return m ? +m[1] - 1 : -1; },
    color: i => (window.COLORS && window.COLORS[i]) || `hsl(${(i * 37) % 360},70%,55%)`,
    slug,

    // Save locally, tell the Pi (best effort), and reload when the compartment count changed.
    async save(next) {
      const before = farm.count;
      farm = clean({ ...farm, ...next, updatedAt: Date.now() });
      persist();
      let pi = 'skipped';
      try {
        const base = api();
        if (base) {
          const r = await fetch(base + '/api/farm', {
            method: 'POST', cache: 'no-store', signal: AbortSignal.timeout(5000),
            headers: { 'Content-Type': 'application/json', ...(token() ? { Authorization: 'Bearer ' + token() } : {}) },
            body: JSON.stringify({ count: farm.count, sensors: farm.sensors, updatedAt: farm.updatedAt }),
          });
          pi = r.ok ? 'saved' : (r.status === 401 || r.status === 403 ? 'needs-admin' : 'error');
        }
      } catch (_) { pi = 'unreachable'; }
      return { changedCount: before !== farm.count, pi };
    },

    // Adopt the Pi's setup if it is newer than ours (so every device agrees). Returns true if the count changed.
    async pull() {
      try {
        const base = api(); if (!base) return false;
        const r = await fetch(base + '/api/farm', { cache: 'no-store', signal: AbortSignal.timeout(4000) });
        if (!r.ok) return false;
        const j = await r.json(); const p = j && (j.farm || j);
        if (!p || !(Number(p.updatedAt) > farm.updatedAt)) return false;
        const before = farm.count;
        farm = clean(p); persist();
        return before !== farm.count;
      } catch (_) { return false; }
    },
  };
  window.CTFarm = CTFarm;
})();
