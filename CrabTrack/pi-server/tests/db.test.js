// Database behaviour tests. Uses a throw-away database in the OS temp folder.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crabtrack-test-'));
process.env.CRABTRACK_DB = path.join(dir, 'test.db');
process.env.CRABTRACK_BACKUP_DIR = path.join(dir, 'backups');
const store = require('../db');

test('invalid sensor values never replace the last good reading and raise a warning', () => {
  store.ingestReading({ node_id: 'node1', ph: 7.9, salinity: 15, temperature: 28.4 });
  store.ingestReading({ node_id: 'node1', ph: 99, temperature: -127 });
  const d = store.getLatestData();
  assert.strictEqual(d.ph, 7.9);
  assert.strictEqual(d.temperature, 28.4);
  assert(store.getAlerts(20).some(a => /Invalid pH/.test(a.msg)));
});
test('repeated invalid readings do not flood the alert list', () => {
  const before = store.getAlerts(100).length;
  store.ingestReading({ node_id: 'node1', ph: 99 });
  assert.strictEqual(store.getAlerts(100).length, before);
});
test('low battery is stored, exposed on /api/data and produces an alert candidate', () => {
  store.ingestReading({ node_id: 'node1', battery_pct: 12, battery_v: 11.6 });
  assert.strictEqual(store.getLatestData().battery.lowest.level, 'critical');
  const a = store.checkBatteryAlerts();
  assert.strictEqual(a.length, 1);
  assert(/CRITICAL/.test(a[0].msg));
});
test('audit trail records who did what', () => {
  store.recordAudit({ actor: 'admin', action: 'POST /api/nodes', detail: '{}', status: 200, ip: '::1' });
  assert.strictEqual(store.getAudit(1)[0].actor, 'admin');
});
test('health summary reports database, nodes and freshness', () => {
  const h = store.getHealth();
  assert.strictEqual(h.ok, true);
  assert(h.database.readings >= 1);
  assert(h.last_reading_age_seconds !== null);
});
test('retention removes only old high-volume rows', () => {
  store.db.prepare(`INSERT INTO readings (ts, ph) VALUES ('2000-01-01T00:00:00.000Z', 7)`).run();
  const before = store.getHealth().database.readings;
  const r = store.pruneOldData();
  assert(r.readings >= 1);
  assert.strictEqual(store.getHealth().database.readings, before - r.readings);
});
test('backup creates a restorable copy', async () => {
  const b = await store.backupDatabase();
  assert(fs.existsSync(path.join(process.env.CRABTRACK_BACKUP_DIR, b.file)));
});
