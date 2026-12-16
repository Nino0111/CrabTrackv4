// Sign-up / login behaviour. Uses an in-memory stand-in for ./db so it runs without the SQLite module.
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');

const members = new Map();
let admin = null;
const fakeDb = {
  getAdminAccount: () => admin,
  setAdminAccount: (username, salt, hash) => { admin = { username, salt, hash }; },
  getMember: u => members.get(u) || null,
  addMember: (username, salt, hash) => members.set(username, { username, salt, hash }),
  countMembers: () => members.size,
  recordAudit: () => {},
};
const dbPath = require.resolve('../db');
require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: fakeDb };
const auth = require('../auth');

const call = (fn, body, headers = {}) => {
  const out = { status: 200, body: null };
  const res = { status(c) { out.status = c; return this; }, json(b) { out.body = b; return this; } };
  fn({ body, headers, ip: '1.2.3.4', socket: {} }, res, () => { out.next = true; });
  return out;
};

test('sign up needs only a username and a password', () => {
  const r = call(auth.signup, { username: 'Mr.Crabs', password: 'abc123' });
  assert.strictEqual(r.status, 200);
  assert(r.body.token);
  assert(members.has('mr.crabs'));
});
test('sign up rejects a taken name, "admin", short passwords and bad names', () => {
  assert.strictEqual(call(auth.signup, { username: 'mr.crabs', password: 'zzzzzz' }).status, 409);
  assert.strictEqual(call(auth.signup, { username: 'admin', password: 'zzzzzz' }).status, 409);
  assert.strictEqual(call(auth.signup, { username: 'newone', password: '123' }).status, 400);
  assert.strictEqual(call(auth.signup, { username: 'a b', password: 'zzzzzz' }).status, 400);
});
test('a member can sign in on the Pi but the token is NOT an admin token', () => {
  const r = call(auth.login, { username: 'mr.crabs', password: 'abc123' });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.body.admin, false);
  const h = { authorization: 'Bearer ' + r.body.token };
  assert.strictEqual(call(auth.session, {}, h).body.loggedIn, true);
  assert.strictEqual(call(auth.session, {}, h).body.admin, false);
  admin = { username: 'boss', salt: 's', hash: '00'.repeat(64) };           // admin now exists
  const blocked = call(auth.requireAdmin, {}, h);
  assert.strictEqual(blocked.status, 401);
  assert(!blocked.next);
});
test('wrong member password is refused', () => {
  assert.strictEqual(call(auth.login, { username: 'mr.crabs', password: 'nope!!' }).status, 401);
});
