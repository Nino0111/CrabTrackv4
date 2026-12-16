// ══════════════════════════════════════════════════════════
// auth.js - admin account + login for the CrabTrack Pi server
// ══════════════════════════════════════════════════════════
// The admin account is created FROM THE ADMIN PAGE (first-run screen) - there is
// nothing to edit on the Pi. The password is stored only as a salted scrypt hash.
//
//   POST /api/admin/setup    {username,password}   first run only (409 afterwards)
//   POST /api/admin/login    {username,password}   -> { token }
//   POST /api/admin/password {oldPassword,newPassword}   (logged in)
//   GET  /api/admin/session  -> { configured, loggedIn, admin }
//   POST /api/member/signup  {username,password}   dashboard Sign up (username + password only) -> { token }
//        Members sign in through /api/admin/login too, but their token is NOT an admin token.
//
// Protected routes need   Authorization: Bearer <token>
// The ESP32 boards do NOT log in; they only use the open "device" routes.

const crypto = require('crypto');
const store = require('./db');

const SESSION_HOURS = 12;
const MAX_FAILS = 5;
const LOCK_MS = 5 * 60 * 1000;
const SIGNUP_MAX = 20;                 // sign-ups allowed per IP per hour
const SIGNUP_WINDOW_MS = 60 * 60 * 1000;

const sessions = new Map();          // token -> { exp (ms), user, role: 'admin' | 'member' }
const signups = new Map();          // ip -> { n, start }
const fails = new Map();             // ip -> { n, until }

const sha = s => crypto.createHash('sha256').update(String(s)).digest();
const safeEq = (a, b) => crypto.timingSafeEqual(sha(a), sha(b));
const hashPw = (pw, salt) => crypto.scryptSync(String(pw), salt, 64);

const configured = () => !!store.getAdminAccount();
const NOT_SET_UP = 'No admin account yet. Open admin.html and create it on the first-run screen.';

function validNew(username, password) {
  if (!/^[a-z0-9._-]{3,32}$/.test(username || '')) return 'Username: 3-32 characters, letters/numbers . _ - only';
  if (typeof password !== 'string' || password.length < 8) return 'Password must be at least 8 characters';
  if (password.length > 200) return 'Password is too long';
  return null;
}

function verify(username, password) {
  const acc = store.getAdminAccount();
  if (!acc) return false;
  const userOk = safeEq(String(username || '').toLowerCase(), acc.username);
  const passOk = crypto.timingSafeEqual(hashPw(password || '', acc.salt), Buffer.from(acc.hash, 'hex'));
  return userOk && passOk;               // both are always evaluated
}

// Sign-up accounts: just a username and a password (6+ characters, same minimum Firebase uses).
function validMember(username, password) {
  if (!/^[a-z0-9._-]{3,32}$/.test(username || '')) return 'Username: 3-32 characters, letters/numbers . _ - only';
  if (typeof password !== 'string' || password.length < 6) return 'Password must be at least 6 characters';
  if (password.length > 200) return 'Password is too long';
  return null;
}
const DUMMY_SALT = 'crabtrack-dummy-salt';
function verifyMember(username, password) {
  const m = store.getMember(String(username || '').toLowerCase());
  const h = hashPw(password || '', m ? m.salt : DUMMY_SALT);   // always hash, so timing does not reveal if the name exists
  return !!m && crypto.timingSafeEqual(h, Buffer.from(m.hash, 'hex'));
}

function saveAccount(username, password) {
  const salt = crypto.randomBytes(16).toString('hex');
  store.setAdminAccount(username, salt, hashPw(password, salt).toString('hex'));
}

function sweep() {
  const now = Date.now();
  for (const [t, s] of sessions) if (s.exp < now) sessions.delete(t);
}
function tokenFrom(req) {
  const h = req.headers.authorization || '';
  return h.startsWith('Bearer ') ? h.slice(7).trim() : '';
}
function isValid(token) {
  if (!token) return false;
  sweep();
  const s = sessions.get(token);
  return !!s && s.exp > Date.now();
}
function newSession(user, role) {
  const token = crypto.randomBytes(32).toString('hex');
  sessions.set(token, { exp: Date.now() + SESSION_HOURS * 3600 * 1000, user: user || 'admin', role: role || 'admin' });
  return token;
}
const isAdminToken = token => isValid(token) && sessions.get(token).role === 'admin';
// Username behind a valid token, or null. Used by the audit trail (Accountability).
function actorFrom(req) {
  const t = tokenFrom(req);
  return isValid(t) ? sessions.get(t).user : null;
}
const audit = (req, actor, action, detail, status) =>
  store.recordAudit({ actor, action, detail, status, ip: req.ip || (req.socket && req.socket.remoteAddress) });

function requireAdmin(req, res, next) {
  if (!configured()) return res.status(503).json({ ok: false, error: NOT_SET_UP });
  if (!isAdminToken(tokenFrom(req))) return res.status(401).json({ ok: false, error: 'Admin login required' });
  next();
}

// First run: create the account. Refused forever once one exists.
function setup(req, res) {
  if (configured()) return res.status(409).json({ ok: false, error: 'An admin account already exists' });
  const username = String((req.body || {}).username || '').toLowerCase();
  const password = (req.body || {}).password;
  const bad = validNew(username, password);
  if (bad) return res.status(400).json({ ok: false, error: bad });
  saveAccount(username, password);
  audit(req, username, 'setup', 'admin account created', 200);
  res.json({ ok: true, token: newSession(username) });
}

function login(req, res) {
  if (!configured() && store.countMembers() === 0) return res.status(503).json({ ok: false, error: NOT_SET_UP });
  const ip = req.ip || 'unknown';
  const f = fails.get(ip);
  if (f && f.until > Date.now()) {
    const mins = Math.ceil((f.until - Date.now()) / 60000);
    return res.status(429).json({ ok: false, error: `Too many wrong attempts. Try again in ${mins} min.` });
  }
  const { username, password } = req.body || {};
  const isAdmin = verify(username, password);
  const isMember = !isAdmin && verifyMember(username, password);
  if (!isAdmin && !isMember) {
    const lockExpired = f && f.until > 0 && f.until <= Date.now();
    const n = (f && !lockExpired ? f.n : 0) + 1;
    fails.set(ip, n >= MAX_FAILS ? { n: 0, until: Date.now() + LOCK_MS } : { n, until: 0 });
    audit(req, '-', 'login-failed', `username tried: ${String(username || '').slice(0, 32)}`, 401);
    return res.status(401).json({ ok: false, error: 'Wrong username or password' });
  }
  fails.delete(ip);
  const who = String(username || '').toLowerCase();
  audit(req, who, 'login', isAdmin ? 'signed in' : 'signed in (member)', 200);
  res.json({ ok: true, token: newSession(who, isAdmin ? 'admin' : 'member'), admin: isAdmin, expiresInHours: SESSION_HOURS });
}

// Dashboard Sign up: username + password only. Creates a MEMBER (can view the dashboard, cannot open Admin).
function signup(req, res) {
  const ip = req.ip || 'unknown', now = Date.now();
  let g = signups.get(ip);
  if (!g || now - g.start > SIGNUP_WINDOW_MS) g = { n: 0, start: now };
  if (g.n >= SIGNUP_MAX) return res.status(429).json({ ok: false, error: 'Too many sign-ups from this device. Try again later.' });
  const username = String((req.body || {}).username || '').trim().toLowerCase();
  const password = (req.body || {}).password;
  const bad = validMember(username, password);
  if (bad) return res.status(400).json({ ok: false, error: bad });
  const acc = store.getAdminAccount();
  if (username === 'admin' || (acc && acc.username === username) || store.getMember(username))
    return res.status(409).json({ ok: false, error: 'That username is taken — choose another.' });
  g.n += 1; signups.set(ip, g);
  const salt = crypto.randomBytes(16).toString('hex');
  store.addMember(username, salt, hashPw(password, salt).toString('hex'));
  audit(req, username, 'signup', 'member account created', 200);
  res.json({ ok: true, token: newSession(username, 'member') });
}

function changePassword(req, res) {
  const { oldPassword, newPassword } = req.body || {};
  const acc = store.getAdminAccount();
  if (!verify(acc.username, oldPassword)) return res.status(403).json({ ok: false, error: 'Current password is wrong' });
  const bad = validNew(acc.username, newPassword);
  if (bad) return res.status(400).json({ ok: false, error: bad });
  saveAccount(acc.username, newPassword);
  audit(req, acc.username, 'change-password', 'password changed; other sessions signed out', 200);
  const keep = tokenFrom(req);
  for (const t of sessions.keys()) if (t !== keep) sessions.delete(t);   // sign out every other session
  res.json({ ok: true });
}

function logout(req, res) {
  const who = actorFrom(req);
  if (who) audit(req, who, 'logout', 'signed out', 200);
  sessions.delete(tokenFrom(req));
  res.json({ ok: true });
}
function session(req, res) {
  const t = tokenFrom(req);
  res.json({ ok: true, configured: configured(), loggedIn: isValid(t), admin: isAdminToken(t) });
}

module.exports = { requireAdmin, setup, login, signup, logout, session, changePassword, configured, actorFrom };
