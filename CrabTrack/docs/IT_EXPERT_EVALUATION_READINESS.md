# CrabTrack — IT Expert Evaluation Readiness

This build includes software-side improvements mapped to the SMART CRAB CONDO IT Expert questionnaire (ISO/IEC 25010:2023 categories).

## Changes included in this revision

- **Security:** removed wildcard browser CORS; added response security headers; disabled the Express technology banner; reduced JSON request body limit; added a basic per-IP API request guard; protected node configuration, feeding schedule changes, notification sending/outbox access, actuator configuration/history, and scale administration endpoints with the Pi admin session.
- **Interaction capability / error protection:** AI assistant responses are rendered as text, not injected HTML, preventing untrusted response text from being interpreted as markup.
- **Reliability / recoverability:** retained SQLite WAL storage and the existing offline queue/service-worker behavior; incremented the service-worker cache version so clients request the revised app shell.
- **Performance / maintainability:** kept the existing SQLite indexes, modular API structure, and static frontend delivery.

## Important architecture notes

- ESP32 device endpoints remain available without browser admin login for firmware compatibility: `/api/ingest`, `/api/actuators/state`, `/api/scale/pending`, and `/api/scale/result`. These must remain on a trusted LAN or be separately protected at the network layer before remote exposure.
- The admin session is held in server memory and expires after 12 hours. A server restart invalidates active sessions; users must sign in again.
- Browser localStorage is a local cache/queue, not the authoritative multi-device database. Raspberry Pi SQLite is the primary durable store in Pi mode.
- The API request guard is an operational safeguard, not a full intrusion-prevention system. Use HTTPS/VPN for remote access and restrict the Pi firewall to trusted devices.
- Do not claim that the software has passed an expert evaluation until the evaluator has run the questionnaire and recorded the results.

## Suggested IT expert test procedure

1. **Functional suitability:** verify pH, EC/salinity, temperature, and all ten compartment weights update from real devices; create and export a date-range report; verify feeding reminders.
2. **Performance efficiency:** keep the dashboard open while nodes publish continuously; observe update delay, browser responsiveness, and Pi CPU/RAM usage.
3. **Compatibility:** test current Chrome and Edge on Windows, and Chrome on an Android 8+ device where available.
4. **Interaction capability:** test all navigation, date filters, controls, calibration forms, validation messages, graph labels, and empty/offline states.
5. **Reliability:** interrupt Wi-Fi/internet, restore it, and verify readings recover and queued records sync without duplicate entries.
6. **Security:** confirm admin-only routes reject requests without a valid Bearer token; confirm ESP32 device routes still work; verify the app is not exposed to arbitrary cross-origin browser requests.
7. **Maintainability/flexibility:** add/edit a node using the admin page, inspect logs, and verify a component/node can be replaced without changing unrelated modules.
8. **Safety:** with actuators disconnected or in a safe test setup, simulate missing/invalid sensor data and confirm no dosing/actuator rule is triggered from invalid readings. Verify hardware interlocks independently.

## Deployment warning

This ZIP contains a Node.js backend. Your previously used Raspberry Pi setup was a Python Flask server on port 3000. Do not overwrite or run both on the same port. Back up `~/crab-monitor`, its SQLite database, and the current web folder before deployment. Test this package on a separate copy/port first, then migrate deliberately.

---

# Revision 2 — questionnaire-to-feature map

Every item of the SMART CRAB CONDO **IT Expert** questionnaire (ISO/IEC 25010:2023) and where the system answers it. "NEW" = added in this revision; the rest existed before and is listed so you know what to show the evaluator.

| Category / item | What the system does | Where to demonstrate |
|---|---|---|
| **Functional completeness** | Live temperature, pH, salinity, 10 compartment weights, alerts, feeding reminders, reports; NEW battery chip | Overview, Weight Monitoring, Alerts, Feeding Log |
| **Functional appropriateness** | Every page maps to a crab-fattening task; NEW plain-language page guide | **Help & Status** → Page guide |
| **Time behaviour** | Dashboard polls the Pi; NEW "last sensor reading: LIVE / DELAYED / STALE" with age | Help & Status → System status |
| **Resource utilization** | SQLite WAL, indexes, no-store API caching, request guard, NEW retention job trims old rows | `GET /api/health` (DB size, rows) |
| **Capacity (15–30 day logging)** | NEW retention keeps 120 days by default (`CRABTRACK_RETENTION_DAYS`); weights/feeding/notes are never deleted | System status → "kept 120 days" |
| **Interoperability** | ESP32 → Pi (`/api/ingest`) → SQLite → web app; Firebase for weight captures; NEW `/api/health` reports what is connected | Admin → Raspberry Pi; Help & Status |
| **Co-existence** | Runs in a normal browser tab/PWA, no special drivers. *Not specifically stress-tested.* | — |
| **Appropriateness recognizability** | NEW "What is CrabTrack?" card | Help & Status |
| **Learnability** | NEW Quick start, troubleshooting, Filipino quick guide | Help & Status |
| **Operability** | NEW sidebar is keyboard-operable (Tab / Enter / Space), visible focus, skip link | Press Tab on any page |
| **User error protection** | NEW: weight (0–3000 g), feed (0–2000 g), no future dates, note length, Pi URL format, **confirmation before deleting** records; existing threshold min<max checks; NEW impossible sensor values rejected server-side | Try logging −5 g or deleting an entry |
| **User engagement** | Colour-coded cards, charts, labelled axes; NEW high-contrast mode | Top bar ◐ |
| **Inclusivity** | NEW text size (100/115/130 %), high contrast, keyboard use, screen-reader labels/announcements, Filipino guide | Top bar **Aa** / ◐ |
| **User assistance** | NEW Help page, toasts with the exact problem, troubleshooting list | Help & Status |
| **Self-descriptiveness** | NEW colour legend (OPTIMAL / WAITING / ALERT / OFFLINE) and current safe limits | Help & Status |
| **Faultlessness** | NEW server ignores impossible readings (pH outside 0–14, DS18B20 −127 / 85, NaN) and raises a warning, so a faulty probe cannot corrupt data | `npm test`, Alerts |
| **Availability** | NEW `GET /api/health`; System status panel | Help & Status |
| **Fault tolerance** | Offline queue + "N PENDING" badge; service worker caches the app; NEW CDN libraries (Chart.js, SheetJS, Firebase SDK) cached after first online visit; NEW friendly message if they were never cached | Turn off internet, reload |
| **Recoverability** | SQLite WAL; offline queue re-syncs; NEW nightly automatic backup (keeps 7) + "Back up now" button | Admin → Maintenance |
| **Confidentiality / Authenticity** | Admin login (scrypt hash, 5-try lockout, 12 h sessions); admin routes need a Bearer token | Admin page |
| **Integrity** | Admin-only writes; NEW input range checks | — |
| **Accountability** | NEW audit log: sign-in/out, failed logins, password change and every admin change with user, time, result and IP (passwords never logged) | Admin → Maintenance → Audit log |
| **Resistance** | No wildcard CORS, security headers, request limit, login lockout | Previous revision |
| **Modularity / Reusability** | Sensing (firmware) · API (`server.js`) · storage (`db.js`) · validation (`validate.js`) · dashboard add-ons (`crabtrack/js/it-eval.js`, `crabtrack/js/admin-audit.js`) are separate files | — |
| **Analysability** | NEW `/api/health`, audit log, `[battery]`, `[backup]`, `[retention]` console lines, alerts for rejected readings | — |
| **Modifiability / Testability** | NEW `npm test` (13 automated tests) | `cd pi-server && npm test` |
| **Adaptability / Scalability** | API URL configurable; new nodes auto-register; thresholds editable | Admin → Nodes |
| **Installability** | PWA install button; `docs/SETUP.md` | — |
| **Replaceability** | Replace an ESP32 by giving the new one the same node ID | Admin → Nodes |
| **Operational constraint** | Actuator rules have thresholds, cooldown and a hard safety cap | Admin → Solenoids |
| **Risk identification** | Abnormal-reading alerts; NEW low-battery alerts (30 % warn, 15 % critical) + top-bar chip | Top bar, Alerts |
| **Fail safe** | Dosing rules already switch OFF when their sensor goes quiet; NEW invalid sensor values are ignored instead of used | `db.js` rule loop |
| **Hazard warning** | Alerts page, bell dot, phone notifications; NEW screen-reader announcement and battery chip | — |
| **Safe integration** | Hardware interlocks must be verified on the real rig (see warning below) | — |

## Battery reporting needs one hardware step

The software is ready, but **no firmware in this package reads the battery**. Until a node sends `battery_pct` (and/or `battery_v`) in its normal POST, the dashboard shows **"NOT REPORTED"** and the questionnaire's "low battery" example can only be partly demonstrated. Example for the ESP32 that sits near the battery (verify the divider and the voltage-to-percent table with a multimeter; lead-acid percent from resting voltage is only approximate):

```cpp
// 12 V battery → 100 kΩ → GPIO34 → 22 kΩ → GND   (14.4 V becomes about 2.6 V at the pin)
const float BATT_DIV_RATIO = (100.0 + 22.0) / 22.0;
float readBatteryVolts() {
  uint32_t mv = 0;
  for (int i = 0; i < 16; i++) mv += analogReadMilliVolts(34);
  return (mv / 16.0f / 1000.0f) * BATT_DIV_RATIO;
}
int batteryPct(float v) {            // approximate resting voltage of a 12 V lead-acid battery
  if (v >= 12.7) return 100; if (v >= 12.4) return 75; if (v >= 12.2) return 50;
  if (v >= 12.0) return 25;  if (v >= 11.8) return 10; return 0;
}
// then add to the JSON you already POST to /api/ingest:
//   "battery_v": readBatteryVolts(), "battery_pct": batteryPct(readBatteryVolts())
```

## Things deliberately NOT changed (decide before the evaluation)

- **Viewing the dashboard needs no login** (only Admin does). That is why phones and ESP32s work without credentials, but an evaluator may score *Confidentiality* / *Authenticity* lower for the read-only dashboard. Adding a viewer login is possible but changes how farm staff open the app.
- ESP32 device routes (`/api/ingest`, `/api/actuators/state`, `/api/scale/*`) stay open for firmware compatibility — keep the Pi on the farm LAN/VPN.
- The Admin page itself says "automatic salinity dosing is disabled" and "this firmware does not provide a pump interlock". Make sure what you tell the evaluator matches what is actually running on the rig.

## What was and was not tested for this revision

- Tested here: input-validation logic, database behaviour (invalid readings, battery, audit, health, retention, backup — 13 automated tests), and the dashboard in a real Chromium browser with no internet (Help & Status page, battery chip, keyboard navigation, high contrast, text size, validators, library fallbacks; no script errors).
- **Not** tested here: the running Express server end-to-end (its packages could not be installed in the sandbox; `server.js` was syntax-checked only), real ESP32 hardware, Firebase, phone notifications. Run `npm install && npm test`, start the server, and open `/api/health` and Help & Status on the Pi before the evaluation.
- Deploy as before: back up first, test on a spare port, hard-refresh browsers (service-worker cache is now `crabtrack-v14-it-eval-addon`).


---

# Revision 6 — tidy-up and expanded Help & Status

Reference: the *SMART CRAB CONDO — Evaluation for IT Experts* questionnaire (ISO/IEC 25010:2023, 6.0 Evaluation Questionnaire).

- **Structure:** web files are grouped into `crabtrack/css/`, `crabtrack/js/` and `crabtrack/icons/`; the dashboard script that was inline in `index.html` is now `crabtrack/js/dashboard.js`; each firmware sketch has its own folder; guides are all in `docs/`. The unused `script.js` and a stray `all-inline.js` were removed. Service-worker cache is now `crabtrack-v19-remote-access-help`.
- **Help & Status page** (Help & Status in the sidebar) now also covers: how the parts fit together, the readings explained, accounts and privacy, offline use and installing, feeding reminders, weight records, pump/valve safety, a longer troubleshooting list, device requirements from questionnaire section 4, a glossary, a Filipino quick guide, an evaluator guide mapped to the nine ISO 25010 characteristics, and a **Developer & Support** card.
- **System status** now also shows: per-node ONLINE/OFFLINE list, Firebase link freshness, Pi → Firebase copy state, phone-message channels, this device's network/browser/offline-ready/installed state, and a **Copy diagnostic report** button (and a **Report a problem by email** button when a developer email is set).
- **Developer contact** is edited in one place: `crabtrack/js/app-info.js`. Fields left empty are not displayed.

| Questionnaire item | Where it is now |
|---|---|
| Appropriateness recognizability | Help & Status → What is CrabTrack?, About this app |
| Learnability | Quick start, Page guide, Filipino quick guide, Glossary |
| User assistance | Troubleshooting (two cards), Copy diagnostic report, Developer & Support |
| Self-descriptiveness | Colour legend, Readings explained, Current safe limits |
| Availability / Time behaviour | System status: Pi online, last sensor reading age, node list |
| Fault tolerance / Recoverability | Working offline & installing, PENDING badge, last backup row |
| Hazard warning / Risk identification | Battery row, Pump, valves & safety |
| Accountability / Authenticity | Accounts & privacy (audit log, sign-in) |

Not verified in this revision: the running server and real devices (see the earlier "What was and was not tested" notes). The new status rows rely on `/api/health`, `/api/status` and `/api/nodes`; if the Pi is unreachable they show OFFLINE or "Checking…" rather than guessed values.
