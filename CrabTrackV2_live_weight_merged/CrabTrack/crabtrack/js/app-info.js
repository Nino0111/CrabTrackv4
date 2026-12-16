// ══════════════════════════════════════════════════════════
// app-info.js — ONE place for the app's identity and the developer's contact details.
// ══════════════════════════════════════════════════════════
// The Help & System Status page (it-eval.js) reads this object.
// Fill in the `developer` block below. Any field left as '' is simply not shown,
// so you only publish what you want people to see.
//
//   email     → shows a "Report a problem" button that opens the user's mail app
//               with a ready-made diagnostic summary.
//   phone     → shown as a tap-to-call link (include the country code, e.g. +63 9xx xxx xxxx)
//   facebook  → full link, e.g. https://facebook.com/your.page  (must start with https://)
//   hours     → e.g. "Mon–Fri, 8:00 AM–5:00 PM (PH time)"
//
// Edit this file, then reload the page. If the app is installed, close and reopen it once
// (the service worker cache version in sw.js was bumped so updates are picked up).
window.CT_APP_INFO = {
  name: 'CrabTrack',
  version: '2.1.0',
  build: '2026-11-21',
  project: 'SMART CRAB CONDO: A Low-Cost Solar-Powered IoT-Based Mud Crab Fattening System',
  developer: {
    name: '',          // e.g. 'Juan Dela Cruz'
    role: '',          // e.g. 'System developer / Researcher'
    institution: '',   // e.g. school / university / HEI
    adviser: '',       // optional: thesis adviser
    email: '',
    phone: '',
    facebook: '',
    hours: '',
    location: '',      // e.g. 'Province / City'
  },
};
