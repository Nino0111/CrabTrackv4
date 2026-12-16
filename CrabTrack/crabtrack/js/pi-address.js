// ══════════════════════════════════════════════════════════
// pi-address.js — one place that knows how to reach the Raspberry Pi
// ══════════════════════════════════════════════════════════
// Why this exists: the top-bar "LIVE" badge only means the dashboard is receiving data from
// Firebase (cloud). The Raspberry Pi is a separate server on the farm network. On another Wi-Fi
// the farm names (crabtrackpi.local / the farm IP) do not resolve, so the Pi looks "not reachable".
// Through Tailscale the Pi is reachable as  http://crabtrack:3000  or  http://100.x.y.z:3000.
//
// CTPi keeps ONE address, saves it under both storage keys the pages use, and can search a list of
// likely addresses (farm name, Tailscale name, saved Tailscale IP, last known address) automatically.
(function () {
  'use strict';
  const K_MAIN = 'pi_api_url', K_ALT = 'crabtrack_api_url', K_TS = 'pi_tailscale_url', K_LAST = 'pi_last_ok_url';
  const DEFAULT_LOCAL = 'http://crabtrackpi.local:3000';
  const MAGIC = 'http://crabtrack:3000';          // Tailscale MagicDNS name of the Pi (docs/REMOTE_ACCESS.md)
  const strip = u => String(u || '').trim().replace(/\/+$/, '');
  const read = k => { try { return localStorage.getItem(k) || ''; } catch (_) { return ''; } };
  const write = (k, v) => { try { localStorage.setItem(k, v); } catch (_) {} };

  // Accept "100.64.1.2", "crabtrack", "crabtrack:3000" or a full URL and turn it into http://host:3000.
  function normalize(input) {
    let u = strip(input);
    if (!u) return '';
    if (!/^https?:\/\//i.test(u)) u = 'http://' + u;
    try {
      const x = new URL(u);
      if (!x.port && x.protocol === 'http:') x.port = '3000';
      return strip(x.origin);
    } catch (_) { return ''; }
  }
  const isTailscaleHost = h => /\.ts\.net$/i.test(h) || /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(h);

  function pageOrigin() {
    // When the dashboard is served BY the Pi (http://crabtrack:3000/, http://192.168.x.x:3000/ …) that origin is the Pi.
    if (!/^https?:$/.test(location.protocol)) return '';
    if (location.port === '3000' || isTailscaleHost(location.hostname) || /\.local$/i.test(location.hostname)) return strip(location.origin);
    return '';
  }

  function get() { return strip(read(K_MAIN) || read(K_ALT) || pageOrigin() || DEFAULT_LOCAL); }
  function set(url) {
    const u = normalize(url);
    if (!u) return '';
    write(K_MAIN, u); write(K_ALT, u);
    try { if (window.cfg) window.cfg.piApi = u; } catch (_) {}
    return u;
  }
  function getTailscale() { return read(K_TS); }
  function setTailscale(v) { const u = normalize(v); write(K_TS, u); return u; }

  function candidates() {
    const list = [get(), pageOrigin(), DEFAULT_LOCAL, MAGIC, getTailscale(), read(K_LAST)];
    const seen = new Set(), out = [];
    list.forEach(x => { const u = normalize(x); if (u && !seen.has(u)) { seen.add(u); out.push(u); } });
    return out;
  }

  // Does this address answer /api/health like a CrabTrack Pi?
  async function probe(base, ms) {
    const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), ms || 3500);
    try {
      const r = await fetch(base + '/api/health', { cache: 'no-store', signal: ctl.signal });
      const j = await r.json();
      if (j && !j.offline && (j.uptime_seconds != null || j.database != null)) return { ok: true, base, health: j };
      return { ok: false, base, why: 'Not a CrabTrack server' };
    } catch (e) {
      return { ok: false, base, why: e && e.name === 'AbortError' ? 'No answer (timed out)' : 'Blocked or unreachable' };
    } finally { clearTimeout(t); }
  }

  // Try every candidate in parallel; keep the first working one in priority order and remember it.
  async function find(extra) {
    const list = candidates();
    (extra ? [].concat(extra) : []).forEach(x => { const u = normalize(x); if (u && !list.includes(u)) list.unshift(u); });
    const results = await Promise.all(list.map(b => probe(b)));
    const hit = results.find(r => r.ok);
    if (hit) { set(hit.base); write(K_LAST, hit.base); }
    return { found: hit || null, tried: results };
  }

  // Plain-words explanation for the status page.
  function advice() {
    const h = location.hostname;
    const onFile = location.protocol === 'file:';
    const tips = [];
    tips.push('The “LIVE” badge at the top is the cloud (Firebase). It stays live even when the Raspberry Pi cannot be reached.');
    tips.push('You are not on the farm Wi-Fi, so crabtrackpi.local and the farm IP will not work. Turn Tailscale ON on this device (and on the Pi), then press “Find the Pi”, or type the Pi’s Tailscale address (http://crabtrack:3000 or http://100.x.y.z:3000) in ⚙ Config.');
    if (onFile) tips.push('This page is opened from a file on this computer. That is fine once the Pi server has been updated with the latest server.js (it now allows this page). For the most reliable setup, open the dashboard from the Pi instead: http://crabtrack:3000');
    return tips;
  }

  window.CTPi = { get, set, normalize, candidates, probe, find, getTailscale, setTailscale, advice, DEFAULT_LOCAL, MAGIC };

  // Keep both storage keys in step so every page (dashboard, admin, nodes) uses the same address.
  const cur = read(K_MAIN) || read(K_ALT);
  if (cur) { write(K_MAIN, strip(cur)); write(K_ALT, strip(cur)); }
  else if (pageOrigin()) set(pageOrigin());
})();
