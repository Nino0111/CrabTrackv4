// Run with:  npm test      (Node 18+, no extra packages)
const test = require('node:test');
const assert = require('node:assert');
const { sanitizeReading, batteryFrom, batteryLevel } = require('../validate');

test('valid readings pass through unchanged', () => {
  const { clean, rejected } = sanitizeReading({ node_id: 'n1', ph: 7.9, salinity: 15, temperature: 28.4 });
  assert.deepStrictEqual(rejected, []);
  assert.strictEqual(clean.ph, 7.9);
});
test('impossible pH is rejected', () => {
  const { clean, rejected } = sanitizeReading({ ph: 15 });
  assert.strictEqual('ph' in clean, false);
  assert.strictEqual(rejected[0].field, 'pH');
});
test('DS18B20 disconnected (-127) and power-up (85) values are rejected', () => {
  assert.strictEqual(sanitizeReading({ temperature: -127 }).rejected.length, 1);
  assert.strictEqual(sanitizeReading({ temperature: 85 }).rejected.length, 1);
});
test('non-numeric and NaN values are rejected; null means "not measured"', () => {
  assert.strictEqual(sanitizeReading({ salinity: 'abc' }).rejected.length, 1);
  assert.strictEqual(sanitizeReading({ salinity: NaN }).rejected.length, 1);
  assert.strictEqual(sanitizeReading({ salinity: null }).rejected.length, 0);
});
test('field aliases (EC, Temp, pH) are validated too', () => {
  assert.strictEqual(sanitizeReading({ EC: 500, Temp: 28, pH: 7 }).rejected.length, 1);
});
test('battery parsing and levels', () => {
  assert.deepStrictEqual(batteryFrom({ battery_pct: 40 }), { pct: 40, volts: null });
  assert.strictEqual(batteryFrom({ ph: 7 }), null);
  assert.strictEqual(batteryLevel(80), 'ok');
  assert.strictEqual(batteryLevel(25), 'low');
  assert.strictEqual(batteryLevel(10), 'critical');
});
