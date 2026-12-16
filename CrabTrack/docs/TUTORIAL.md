# CrabTrack tutorial

Same content as **Help & Status → Tutorial** inside the app.

## 1. First look
1. Open the dashboard and sign in.
2. The top badge **LIVE** = data arriving from Firebase (cloud). The Raspberry Pi is checked separately in **Help & Status**.
3. **Overview**: one card per compartment. **Weight view** switches *Captured* (saved after each drain) / *Live*.
4. **Capture date**: pick a day to see the weights captured that day. **Latest** returns to the newest. “--” = no capture that day.

## 2. Working away from the farm (Tailscale)
1. Install Tailscale on the phone/laptop and the Pi, same account, turned ON.
2. **⚙ Config → 🔍 Find the Pi automatically**, or type `http://crabtrack:3000` / `http://100.x.y.z:3000` in *Remote (Tailscale) address* (`tailscale ip -4` on the Pi shows the number).
3. Details: `docs/REMOTE_ACCESS.md`.

## 3. Add a compartment (scalability)
**Software:** ⚙ Config → *Farm setup* → **＋ Add compartment**. Works up to C99. The page reloads; analytics, weight monitor, schedules, feeding filters and the Pi (drain-cycle capture, feeding reminders) all follow the new count. The setting is saved in the browser and, when you are signed in as admin, on the Pi (`/api/farm`, file `farm-config.json` next to the database), so other devices pick it up.

**Hardware:** build another weight node, open `firmware/crabtrack_weight_compartment`, set `#define COMP_NUM 11` (11 = C11), flash. Then set its capture time on *Capture schedule settings*.

**Remove:** ⚙ Config → *Remove last compartment*. History stays stored; the card is just hidden.

## 4. Add a sensor
**Software:** ⚙ Config → *Farm setup* → *Add a sensor*: name, key, unit, gauge min/max, OK range. It shows in the sidebar and raises an alert outside the OK range.

**Hardware:** send the value under the same key.
```bash
curl -X POST http://crabtrack:3000/api/ingest -H "Content-Type: application/json" \
  -d '{"node_id":"node7","dissolved_oxygen":6.4}'
```
ESP32: `doc["dissolved_oxygen"] = value;` in `buildPayload()` of `firmware/crabtrack_node` (give it a new `NODE_ID`). Firebase works too: write the key into `/crab_monitor/<any node>/`.
The Pi returns the latest value of each added sensor in `GET /api/data` under `extras`.

Limits: extra sensors show their current value and alerts; the existing history charts still cover pH, salinity and temperature. Raw readings of every node are stored on the Pi (`node_readings`) and can be charted later.

## 5. Add any other node
`docs/ADD_A_NODE.md`: copy `firmware/crabtrack_node`, set a unique `NODE_ID`, flash. It appears on *Nodes & Feeding* by itself.

## 6. Daily routine
Morning: sidebar all green, check Alerts. Log feeding. Weekly: export Excel from Reports and review Analytics.

## After updating
Copy `pi-server/` (server.js, db.js, **farm-config.js**) to the Pi and restart. Reload the dashboard once online so it refreshes its saved copy.
