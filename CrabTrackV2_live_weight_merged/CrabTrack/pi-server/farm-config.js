// farm-config.js — farm size (compartment count) and extra sensors, kept in a small JSON file next to the DB.
// Lets you add a compartment or a sensor from the dashboard without editing code or .env.
// COMP_COUNT in .env is only the starting default; the saved file wins once you change it in the dashboard.
const fs = require('fs');
const path = require('path');

const FILE = process.env.CRABTRACK_FARM || path.join(path.dirname(process.env.CRABTRACK_DB || path.join(__dirname, 'crabtrack.db')), 'farm-config.json');
const MAX = 99;
const BUILTIN = new Set(['ph', 'salinity', 'temperature']);
const slug = s => String(s || '').toLowerCase().replace(/[^a-z0-9_]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 24);
const num = v => (v === '' || v === null || v === undefined || !Number.isFinite(Number(v))) ? null : Number(v);

function clean(raw) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const count = Math.min(MAX, Math.max(1, parseInt(r.count, 10) || parseInt(process.env.COMP_COUNT, 10) || 10));
  const seen = new Set(BUILTIN);
  const sensors = (Array.isArray(r.sensors) ? r.sensors : []).map(s => {
    const key = slug(s && s.key);
    return key ? { key, label: String(s.label || key).slice(0, 30), unit: String(s.unit || '').slice(0, 10),
      min: num(s.min), max: num(s.max), okMin: num(s.okMin), okMax: num(s.okMax),
      decimals: Math.min(4, Math.max(0, parseInt(s.decimals, 10) || 1)) } : null;
  }).filter(s => s && !seen.has(s.key) && seen.add(s.key));
  return { count, sensors, updatedAt: Number(r.updatedAt) || 0 };
}

let state;
try { state = clean(JSON.parse(fs.readFileSync(FILE, 'utf8'))); } catch (_) { state = clean(null); }

const ids = () => Array.from({ length: state.count }, (_, i) => 'C' + String(i + 1).padStart(2, '0'));
function save(next) {
  state = clean({ ...state, ...next, updatedAt: Date.now() });
  const tmp = FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2));
  fs.renameSync(tmp, FILE);
  return state;
}
module.exports = { get: () => state, count: () => state.count, ids, sensors: () => state.sensors, save, FILE, MAX };
