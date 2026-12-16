// ══════════════════════════════════════════════════════════
// auth-gate.js — sign-in screen for the CrabTrack dashboard
// ══════════════════════════════════════════════════════════
// Uses the SAME account as the Admin page (create it once on admin.html's first-run screen):
//   ONLINE  : Firebase email+password  (username@crabtrack.admin)
// Sign up = just a username + password, saved on Firebase.
//
// The dashboard is OPEN to look at. Sign-in is only asked for when you change something important
// (thresholds, configuration, deleting records, starting fresh data): CTAuth.require(fn) runs fn right away if
// you are already signed in, otherwise it opens the Sign in / Sign up window and runs fn after you sign in.
// Sign in once: the session is kept on this device (untick "Keep me signed in" to end it when the tab closes).
//
// NOTE: this screen controls who can USE the dashboard. To also stop strangers reading the
// database directly, set Firebase rules to require a non-anonymous login (docs/AUTHENTICATION.md).
(function () {
  'use strict';
  const TOKEN_KEY = 'crabtrack_admin_token';        // sessionStorage – shared with admin.html
  const KEEP_KEY = 'crabtrack_admin_token_keep';    // localStorage   – only when "keep me signed in"
  const USER_KEY = 'crabtrack_user';
  const $ = id => document.getElementById(id);

    
  const normUser = u => String(u || '').trim().toLowerCase();
  const userEmail = u => normUser(u) + '@crabtrack.admin';        // admin account (created on admin.html)
const memberEmail = u => normUser(u) + '@crabtrack.user';       // accounts made with Sign up (cannot open Admin)

  let authed = false, who = '', fbAuth = null;
  const waiters = [];
  let readyResolve; const ready = new Promise(r => (readyResolve = r));

  function fbConfig() {
    return {
      apiKey: localStorage.getItem('api_key') || 'AIzaSyBBwmx81dJMxA8EBFDAGCiAwRbKjpebp5w',
      databaseURL: (localStorage.getItem('fb_url') || 'https://crabtrack-1e256-default-rtdb.asia-southeast1.firebasedatabase.app').replace(/\/+$/, ''),
      projectId: 'crabtrack-1e256',
    };
  }
  function initFb() {
    if (fbAuth) return fbAuth;
    try {
      if (!window.firebase || !firebase.auth) return null;
      if (!firebase.apps.length) firebase.initializeApp(fbConfig());
      fbAuth = firebase.auth();
    } catch (_) { fbAuth = null; }
    return fbAuth;
  }
  function fbErrorText(e) {
    const c = (e && e.code) || '';
    if (/wrong-password|user-not-found|invalid-credential|invalid-email/.test(c)) return 'Wrong username or password';
    if (c.includes('too-many-requests')) return 'Too many attempts — wait a few minutes';
    if (c.includes('network')) return 'No internet connection';
    return (e && e.message) || 'Sign-in failed';
  }
  const timeout = (ms, msg) => new Promise((_, rej) => setTimeout(() => rej(new Error(msg)), ms));

  // ── session restore ─────────────────────────────────────
  async function restore() {
    const a = initFb();
    if (a) {
      const user = await new Promise(res => {
        const off = a.onAuthStateChanged(u => { off(); res(u); });
        setTimeout(() => res(null), 3000);
      });
      if (user && !user.isAnonymous) return (user.email || '').replace(/@crabtrack\.(admin|user)$/, '') || 'admin';
    }
    return '';
  }

  let mode = 'login';
  function setMode(m) {
    mode = m; const su = m === 'signup';
    $('ctGateLogin').style.display = su ? 'none' : '';
    $('ctGateSignup').style.display = su ? '' : 'none';
    $('ctTabIn').classList.toggle('on', !su); $('ctTabUp').classList.toggle('on', su);
    $('ctGateSub').textContent = su ? 'Create an account — just a username and password.' : 'Sign in to continue.';
    $('ctGateErr').textContent = '';
    if (su) setTimeout(() => $('ctSuUser') && $('ctSuUser').focus(), 50);
    $('ctGate').scrollTop = 0;
  }

  // ── UI ──────────────────────────────────────────────────
  function buildUI() {
    if ($('ctGate')) return;
    const st = document.createElement('style');
    st.textContent = `
#ctGate{position:fixed;inset:0;z-index:10000;display:none;align-items:center;justify-content:center;padding:16px;background:rgba(3,10,22,.78);backdrop-filter:blur(3px)}
#ctGate .x{position:absolute;right:12px;top:8px;background:none;border:0;color:#8BAFC4;font-size:22px;cursor:pointer;line-height:1}
#ctGate .gbox{position:relative}
#ctGate.show{display:flex}
#ctGate .gbox{width:min(380px,100%);background:#0F1E38;border:1px solid rgba(0,212,170,.35);border-radius:16px;padding:26px 22px;color:#E8F4F1;box-shadow:0 24px 70px rgba(0,0,0,.65)}
#ctGate h1{margin:0 0 4px;font-size:20px;letter-spacing:.04em}
#ctGate p{margin:0 0 16px;font-size:12px;color:#8BAFC4;line-height:1.5}
#ctGate input[type=text],#ctGate input[type=password]{width:100%;box-sizing:border-box;margin-bottom:10px;padding:11px 12px;background:#0A1426;border:1px solid rgba(255,255,255,.16);border-radius:8px;color:#E8F4F1;font:14px inherit}
#ctGate input:focus{outline:none;border-color:#00D4AA}
#ctGate label.keep{display:flex;align-items:center;gap:8px;font-size:12px;color:#8BAFC4;margin:2px 0 12px;cursor:pointer}
#ctGate button.go{width:100%;padding:12px;border:0;border-radius:8px;background:#00D4AA;color:#04231C;font:700 14px inherit;cursor:pointer}
#ctGate button.go:disabled{opacity:.6;cursor:wait}
#ctGate .err{min-height:18px;margin:0 0 10px;font-size:12px;color:#FF8A8A}
#ctGate .alt{margin-top:14px;font-size:11px;color:#8BAFC4;text-align:center}
#ctGate .alt a{color:#00D4AA}
#ctGate{overflow:auto}
#ctGate .tabs{display:flex;gap:6px;margin-bottom:14px}
#ctGate .tabs button{flex:1;padding:8px;border:1px solid rgba(255,255,255,.16);background:transparent;color:#8BAFC4;border-radius:8px;font:600 13px inherit;cursor:pointer}
#ctGate .tabs button.on{background:rgba(0,212,170,.15);border-color:#00D4AA;color:#E8F4F1}
#ctGate label.fl{display:block;font-size:11px;color:#8BAFC4;margin:2px 0 4px}
#ctGate select{width:100%;box-sizing:border-box;margin-bottom:10px;padding:11px 12px;background:#0A1426;border:1px solid rgba(255,255,255,.16);border-radius:8px;color:#E8F4F1;font:14px inherit}
#ctGate input[type=number]{width:100%;box-sizing:border-box;margin-bottom:10px;padding:11px 12px;background:#0A1426;border:1px solid rgba(255,255,255,.16);border-radius:8px;color:#E8F4F1;font:14px inherit}
#ctGate .gbox{max-height:calc(100vh - 32px);overflow:auto}
#ctGate .pw{position:relative}
#ctGate .pw button{position:absolute;right:6px;top:6px;background:none;border:0;color:#8BAFC4;cursor:pointer;font-size:12px;padding:6px}`;
    document.head.appendChild(st);
    const d = document.createElement('div'); d.id = 'ctGate';
    d.innerHTML = `<form class="gbox" id="ctGateForm" autocomplete="on" novalidate>
      <button type="button" class="x" id="ctGateX" aria-label="Close">×</button><h1>🦀 CRABTRACK</h1><p id="ctGateSub">Sign in to continue.</p>
      <div class="tabs"><button type="button" id="ctTabIn" class="on">Sign in</button><button type="button" id="ctTabUp">Sign up</button></div>
      <div id="ctGateLogin">
        <input type="text" id="ctGateUser" placeholder="Username" autocomplete="username" autocapitalize="none" spellcheck="false">
        <div class="pw"><input type="password" id="ctGatePass" placeholder="Password" autocomplete="current-password"><button type="button" id="ctGateEye" tabindex="-1">show</button></div>
        <label class="keep"><input type="checkbox" id="ctGateKeep" checked> Keep me signed in on this device</label>
      </div>
      <div id="ctGateSignup" style="display:none">
        <input type="text" id="ctSuUser" placeholder="Choose a username" autocomplete="username" autocapitalize="none" spellcheck="false">
        <input type="password" id="ctSuPass" placeholder="Choose a password (6+ characters)" autocomplete="new-password">
      </div>
      <div class="err" id="ctGateErr" role="alert"></div>
      <button class="go" id="ctGateBtn" type="submit">Sign in</button>
      <div class="alt" id="ctGateWhy"></div><div class="alt">Farm administrator? Create the admin account on the <a href="admin.html">Admin page</a>.</div></form>`;
    document.body.appendChild(d);
    $('ctGateForm').addEventListener('submit', e => { e.preventDefault(); mode === 'signup' ? signUp() : signIn(); });
    $('ctGateX').onclick = cancel;
    d.addEventListener('mousedown', e => { if (e.target === d) cancel(); });
    document.addEventListener('keydown', e => { if (e.key === 'Escape' && $('ctGate').classList.contains('show')) cancel(); });
    $('ctTabIn').onclick = () => { setMode('login'); $('ctGateBtn').textContent = 'Sign in'; };
    $('ctTabUp').onclick = () => { setMode('signup'); $('ctGateBtn').textContent = 'Create account'; };
    $('ctGateEye').onclick = () => { const p = $('ctGatePass'); const show = p.type === 'password'; p.type = show ? 'text' : 'password'; $('ctGateEye').textContent = show ? 'hide' : 'show'; };
  }
  function showGate(msg) {
    buildUI(); $('ctGate').classList.add('show'); $('ctGateErr').textContent = msg || '';
    setTimeout(() => $('ctGateUser') && $('ctGateUser').focus(), 50);
  }
  function hideGate() { const g = $('ctGate'); if (g) g.classList.remove('show'); }

  // ── sign in (Firebase) ──────────────────────────────────
  async function signIn() {
    const username = normUser($('ctGateUser').value), password = $('ctGatePass').value, keep = $('ctGateKeep').checked;
    const err = $('ctGateErr'), btn = $('ctGateBtn');
    if (!username || !password) { err.textContent = 'Enter your username and password.'; return; }
    err.textContent = ''; btn.disabled = true; btn.textContent = 'Signing in…';
    try {
      const a = initFb(); if (!a) throw new Error('Firebase not available — check your internet');
      try { await a.setPersistence(keep ? firebase.auth.Auth.Persistence.LOCAL : firebase.auth.Auth.Persistence.SESSION); } catch (_) {}
      const attempt = em => Promise.race([a.signInWithEmailAndPassword(em, password), timeout(9000, 'Firebase timed out — check your internet')]);
      try { await attempt(userEmail(username)); }
      catch (e1) { if (!/invalid-credential|user-not-found|wrong-password/.test((e1 && e1.code) || '')) throw e1; await attempt(memberEmail(username)); }
      if (keep) localStorage.setItem(USER_KEY, username); else localStorage.removeItem(USER_KEY);
      $('ctGatePass').value = '';
      grant(username);
    } catch (e) {
      err.textContent = e && e.code ? fbErrorText(e) : ((e && e.message) || 'Sign-in failed');
    } finally { btn.disabled = false; btn.textContent = 'Sign in'; }
  }

  // ── sign up: username + password only, saved on Firebase ──
  async function signUp() {
    const err = $('ctGateErr'), btn = $('ctGateBtn');
    const username = normUser($('ctSuUser').value), password = $('ctSuPass').value;
    if (!/^[a-z0-9._-]{3,32}$/.test(username)) { err.textContent = 'Username: 3-32 characters, letters/numbers . _ - only'; return; }
    if (username === 'admin') { err.textContent = 'That username is reserved — choose another.'; return; }
    if (password.length < 6) { err.textContent = 'Password must be at least 6 characters.'; return; }
    err.textContent = ''; btn.disabled = true; btn.textContent = 'Creating account…';
    try {
      const a = initFb(); if (!a) throw new Error('Sign up needs an internet connection (Firebase not reachable).');
      try { await a.setPersistence(firebase.auth.Auth.Persistence.LOCAL); } catch (_) {}
      const cred = await Promise.race([a.createUserWithEmailAndPassword(memberEmail(username), password), timeout(12000, 'Firebase timed out — check your internet')]);
      try { await firebase.database().ref('/crab_monitor/users/' + cred.user.uid).set({ username, createdAt: Date.now() }); }
      catch (e) { console.warn('[auth] Firebase profile not saved:', e.message); }
      localStorage.setItem(USER_KEY, username);
      $('ctSuPass').value = '';
      grant(username, true);
      if (window.showToast) showToast('Account created and saved on Firebase');
    } catch (e) {
      const c = (e && e.code) || '';
      err.textContent = /email-already-in-use/.test(c) ? 'That username is taken — choose another.'
        : /weak-password/.test(c) ? 'Password is too weak — use at least 6 characters.'
        : /operation-not-allowed/.test(c) ? 'Email/password sign-in is not enabled in your Firebase project (Authentication → Sign-in method).'
        : (c ? fbErrorText(e) : ((e && e.message) || 'Sign up failed'));
    } finally { btn.disabled = false; btn.textContent = mode === 'signup' ? 'Create account' : 'Sign in'; }
  }

  function grant(user, silent) {
    authed = true; who = user || 'admin';
    hideGate(); paintUser();
    readyResolve(who);
    const todo = waiters.splice(0);
    todo.forEach(fn => { try { fn(); } catch (e) { console.error(e); } });
    if (!silent && window.showToast) showToast('Signed in as ' + who);
  }

  function cancel() { waiters.length = 0; hideGate(); }
  function require(fn, why) {
    if (authed) return fn();
    if (typeof fn === 'function') waiters.push(fn);
    showGate(''); const w = $('ctGateWhy'); if (w) w.textContent = why || 'Sign in is needed to change settings.';
  }

  function paintUser() {
    const b = $('ctSignOut'); if (!b) return;
    b.style.display = '';
    b.textContent = authed ? '⎋ Sign out (' + who + ')' : '👤 Sign in / Sign up';
    b.title = authed ? 'Signed in as ' + who : 'Sign in to change thresholds and settings';
  }

  async function logout() {
    sessionStorage.removeItem(TOKEN_KEY); localStorage.removeItem(KEEP_KEY); localStorage.removeItem(USER_KEY);
    try { const a = initFb(); if (a) await a.signOut(); } catch (_) {}
    authed = false; who = ''; paintUser();
    if (window.showToast) showToast('Signed out', 'warn');
  }

  async function start() {
    buildUI(); paintUser();                 // dashboard stays open; button shows "Sign in / Sign up"
    const user = await restore();           // silently pick up a saved session
    if (user) grant(user, true);
  }

  window.CTAuth = {
    ready, logout, require,
    isAuthed: () => authed, user: () => who,
    whenReady(fn) { if (authed) fn(); else waiters.push(fn); },
    // Headers for Pi routes that need the admin token
    headers() { const t = sessionStorage.getItem(TOKEN_KEY); return t ? { Authorization: 'Bearer ' + t } : {}; },
  };

  const go = () => { start(); const b = $('ctSignOut'); if (b) b.onclick = () => (authed ? logout() : require(null, 'Sign in or create an account.')); };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', go); else go();
})();
