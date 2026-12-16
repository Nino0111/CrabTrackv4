// ══════════════════════════════════════════════════════════
// validate.js - plausibility checks for incoming sensor data
// ══════════════════════════════════════════════════════════
// ISO/IEC 25010: Faultlessness, Integrity, Fail safe, Risk identification.
// A bad sensor (unplugged probe, brown-out glitch, wiring fault) must never
// become a "real" reading that drives alerts, charts or automatic dosing.
// This file has no dependencies so it can be unit-tested on its own.

// Hard physical limits. Anything outside is a sensor/wiring fault, not water.
const LIMITS = {
  ph:          { min: 0,  max: 14,  label: 'pH' },
  salinity:    { min: 0,  max: 100, label: 'Salinity' },       // mS/cm
  temperature: { min: -5, max: 60,  label: 'Temperature' },    // °C
  battery_pct: { min: 0,  max: 100, label: 'Battery %' },
  battery_v:   { min: 0,  max: 30,  label: 'Battery V' },
};

// Field aliases the firmware may use, in priority order.
const ALIASES = {
  ph:          ['ph', 'pH'],
  salinity:    ['salinity', 'ec', 'EC'],
  temperature: ['temperature', 'Temp', 'temp'],
  battery_pct: ['battery_pct', 'battery_percent', 'batt_pct'],
  battery_v:   ['battery_v', 'battery_volts', 'batt_v'],
};

// DS18B20 returns exactly -127 when disconnected and 85 right after power-up.
const DS18B20_FAULT_VALUES = [-127, 85];

/**
 * Returns { clean, rejected }.
 *  clean    - shallow copy of the payload with invalid sensor fields removed
 *  rejected - [{ field, value, reason }] for the audit/alert trail
 * Non-sensor fields (node_id, weights, channels...) are passed through untouched.
 */
function sanitizeReading(data) {
  const clean = { ...(data || {}) };
  const rejected = [];
  for (const [key, names] of Object.entries(ALIASES)) {
    const lim = LIMITS[key];
    for (const name of names) {
      if (!(name in clean)) continue;
      const v = clean[name];
      if (v === null || v === undefined) continue;              // "not measured" is fine
      let reason = null;
      if (typeof v !== 'number' || !Number.isFinite(v)) reason = 'not a valid number';
      else if (key === 'temperature' && DS18B20_FAULT_VALUES.includes(v)) reason = 'temperature probe fault value';
      else if (v < lim.min || v > lim.max) reason = `outside ${lim.min}..${lim.max}`;
      if (reason) {
        rejected.push({ field: lim.label, value: v, reason });
        delete clean[name];
      }
    }
  }
  return { clean, rejected };
}

/** Pull battery info from a (sanitised) payload. Returns null if none reported. */
function batteryFrom(data) {
  const pick = names => { for (const n of names) if (typeof data[n] === 'number' && Number.isFinite(data[n])) return data[n]; return null; };
  const pct = pick(ALIASES.battery_pct);
  const volts = pick(ALIASES.battery_v);
  if (pct === null && volts === null) return null;
  return { pct, volts };
}

// Battery thresholds used for alerts and the dashboard.
const BATTERY_WARN_PCT = 30;
const BATTERY_CRIT_PCT = 15;

function batteryLevel(pct) {
  if (pct === null || pct === undefined) return 'unknown';
  if (pct <= BATTERY_CRIT_PCT) return 'critical';
  if (pct <= BATTERY_WARN_PCT) return 'low';
  return 'ok';
}

module.exports = { LIMITS, sanitizeReading, batteryFrom, batteryLevel, BATTERY_WARN_PCT, BATTERY_CRIT_PCT };
