// admin-audit.js — Audit log viewer + on-demand backup for the Admin > Maintenance page.
// Separate file so admin.js stays untouched (ISO/IEC 25010 Modularity / Modifiability).
// Uses apiBase() and authHeaders() from admin.js.
(function () {
  'use strict';
  const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  async function loadAuditLog() {
    const box = document.getElementById('auditBody'); if (!box) return;
    box.innerHTML = '<p class="small">Loading…</p>';
    try {
      const r = await fetch(apiBase() + '/api/admin/audit?limit=100', { headers: authHeaders(), cache: 'no-store' });
      if (r.status === 401) { box.innerHTML = '<p class="small">Sign in again to view the audit log.</p>'; return; }
      const rows = await r.json();
      if (!Array.isArray(rows) || !rows.length) { box.innerHTML = '<p class="small">No admin activity recorded yet.</p>'; return; }
      box.innerHTML = `<table style="width:100%;border-collapse:collapse;font-size:12px;min-width:560px">
        <thead><tr style="text-align:left;color:var(--text3,#71839B)"><th>When</th><th>Who</th><th>Action</th><th>Details</th><th>Result</th><th>From</th></tr></thead>
        <tbody>${rows.map(a => `<tr style="border-top:1px solid rgba(148,170,200,.15)">
          <td style="white-space:nowrap;padding:5px 8px 5px 0">${esc(new Date(a.ts).toLocaleString())}</td>
          <td>${esc(a.actor)}</td><td>${esc(a.action)}</td>
          <td style="max-width:260px;overflow-wrap:anywhere">${esc(a.detail)}</td>
          <td>${a.status != null && a.status >= 400 ? '❌ ' : '✓ '}${esc(a.status ?? '')}</td><td>${esc(a.ip)}</td></tr>`).join('')}</tbody></table>`;
    } catch (e) { box.innerHTML = '<p class="small">Could not reach the Raspberry Pi.</p>'; }
  }

  async function backupNow() {
    const out = document.getElementById('backupMsg'); if (out) out.textContent = 'Backing up…';
    try {
      const r = await fetch(apiBase() + '/api/maintenance/backup', { method: 'POST', headers: authHeaders({ 'Content-Type': 'application/json' }), body: '{}' });
      const j = await r.json();
      if (out) out.textContent = r.ok && j.ok ? `Backup saved on the Raspberry Pi: ${j.backup.file}` : `Backup failed: ${j.error || r.status}`;
      loadAuditLog();
    } catch (e) { if (out) out.textContent = 'Could not reach the Raspberry Pi.'; }
  }

  window.loadAuditLog = loadAuditLog; window.backupNow = backupNow;

  const orig = window.showAdminPage;
  if (typeof orig === 'function') {
    window.showAdminPage = function (page) { const r = orig.apply(this, arguments); if (page === 'maintenance') loadAuditLog(); return r; };
  }
})();
