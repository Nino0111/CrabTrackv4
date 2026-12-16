# CrabTrack — SMART CRAB CONDO monitoring system

Web dashboard, Raspberry Pi server and ESP32 firmware for the
*SMART CRAB CONDO: A Low-Cost Solar-Powered IoT-Based Mud Crab Fattening System*.

```
ESP32 nodes ── Wi-Fi / MQTT ──► Raspberry Pi (SQLite + API) ──► Web dashboard / installable app
      ▲                              │
      └── pump & valve commands ◄────┴──► Firebase Realtime Database (cloud copy + remote control)
```

## Folder layout

```
CrabTrack/
├── README.md                  ← you are here
├── crabtrack/                 the website / installable app (served by the Pi)
│   ├── index.html             main dashboard
│   ├── admin.html             Admin (pump, valves, Raspberry Pi, feeding, maintenance)
│   ├── nodes.html             add/edit nodes and feeding times
│   ├── node-status.html       live ONLINE/OFFLINE cards for every node
│   ├── scheduled-weight-capture.html   daily weight-capture times + history
│   ├── calibration_bare.html  tare / calibrate a scale
│   ├── manifest.json, sw.js   app install + offline support (must stay in this folder)
│   ├── css/                   style.css, pro-theme.css, admin-theme.css, device-scale.css, it-eval.css
│   ├── js/                    dashboard.js, admin.js, auth-gate.js, weight-monitor.js,
│   │                          feeding-alarm.js, it-eval.js (Help & Status), app-info.js (developer contact), …
│   └── icons/                 app icons and favicon
├── pi-server/                 Raspberry Pi backend (Node.js): server.js, db.js, mqtt-bridge.js, tests/
├── firmware/                  one folder per Arduino sketch — see firmware/README.md
└── docs/                      setup guides and how-tos — start with docs/SETUP.md
```

## Quick start

1. **Raspberry Pi:** follow [`docs/SETUP.md`](docs/SETUP.md) (`cd pi-server && cp .env.example .env && npm install && npm start`).
2. **Open the app:** `http://<pi-ip>:3000/` on any device on the same Wi-Fi.
3. **Flash the ESP32s:** see [`firmware/README.md`](firmware/README.md) and [`docs/ADD_A_NODE.md`](docs/ADD_A_NODE.md).

## Documentation

| Topic | File |
|---|---|
| Full setup | [`docs/SETUP.md`](docs/SETUP.md) |
| Add a sensor node | [`docs/ADD_A_NODE.md`](docs/ADD_A_NODE.md) |
| Admin page and scales | [`docs/ADMIN_AND_SCALES.md`](docs/ADMIN_AND_SCALES.md), [`docs/FIREBASE_ONLINE_SCALES.md`](docs/FIREBASE_ONLINE_SCALES.md) |
| Weight monitoring | [`docs/WEIGHT_MONITORING.md`](docs/WEIGHT_MONITORING.md) |
| Feeding alerts | [`docs/FEEDING_ALERTS.md`](docs/FEEDING_ALERTS.md) |
| Pump and valves | [`docs/FIREBASE_PUMP_SETUP.md`](docs/FIREBASE_PUMP_SETUP.md), [`docs/FIREBASE_SOLENOID_SETUP.md`](docs/FIREBASE_SOLENOID_SETUP.md), [`docs/SOLENOID_AUTOMATION.md`](docs/SOLENOID_AUTOMATION.md), [`docs/PUMP_DRAIN_CYCLE.md`](docs/PUMP_DRAIN_CYCLE.md) |
| Node status and water automation | [`docs/NODE_STATUS_AND_WATER_AUTOMATION.md`](docs/NODE_STATUS_AND_WATER_AUTOMATION.md) |
| Sign-in | [`docs/AUTHENTICATION.md`](docs/AUTHENTICATION.md) |
| Online access | [`docs/ONLINE_ACCESS.md`](docs/ONLINE_ACCESS.md) |
| Remote access with Tailscale | [`docs/REMOTE_ACCESS.md`](docs/REMOTE_ACCESS.md) |
| Troubleshooting | [`docs/TROUBLESHOOTING.md`](docs/TROUBLESHOOTING.md) |
| IT expert evaluation (ISO/IEC 25010) | [`docs/IT_EXPERT_EVALUATION_READINESS.md`](docs/IT_EXPERT_EVALUATION_READINESS.md) |
| Website file notes | [`docs/WEB_APP_NOTES.md`](docs/WEB_APP_NOTES.md) |

## Developer contact

Shown on the app's **Help & Status** page. Edit `crabtrack/js/app-info.js` to set the name, email, phone and other details.
