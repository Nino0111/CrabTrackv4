# Firmware (ESP32)

The Arduino IDE needs every sketch inside a folder with the **same name** as the `.ino` file,
so each sketch has its own folder. Open the `.ino` inside it.

| Folder | What it is | Guide |
|---|---|---|
| `crabtrack_node/` | Template for a new sensor node (copy it and change `NODE_ID`) | [`docs/ADD_A_NODE.md`](../docs/ADD_A_NODE.md) |
| `crabtrack_weight_compartment/` | Weight node for C01–C10 over Firebase — change only `COMP_NUM` | [`docs/FIREBASE_ONLINE_SCALES.md`](../docs/FIREBASE_ONLINE_SCALES.md), [`docs/WEIGHT_MONITORING.md`](../docs/WEIGHT_MONITORING.md) |
| `crabtrack_node4_weight/` | HX711 weight node that talks to the Pi (tare/calibrate from the website) | [`docs/ADMIN_AND_SCALES.md`](../docs/ADMIN_AND_SCALES.md) |
| `crabtrack_node5_solenoids/` | 4-channel solenoid controller that asks the Pi what to open | [`docs/SOLENOID_AUTOMATION.md`](../docs/SOLENOID_AUTOMATION.md) |
| `crabtrack_node6_pump/` | Pump controller that asks the Pi (separate board) | [`docs/PUMP_DRAIN_CYCLE.md`](../docs/PUMP_DRAIN_CYCLE.md) |
| `CrabTrack_Firebase_Solenoid_Controller/` | Solenoid controller that takes commands through Firebase | [`docs/FIREBASE_SOLENOID_SETUP.md`](../docs/FIREBASE_SOLENOID_SETUP.md) |
| `CrabTrack_Firebase_Pump_Controller/` | Pump controller that takes commands through Firebase | [`docs/FIREBASE_PUMP_SETUP.md`](../docs/FIREBASE_PUMP_SETUP.md) |

The pump and valves each exist in two versions: **Pi-polling** (`node5`, `node6`) and **Firebase** (the two `CrabTrack_Firebase_*` sketches).
Flash only the one that matches how you control them. Wi-Fi names, passwords and Firebase device logins are set at the top of each sketch.
