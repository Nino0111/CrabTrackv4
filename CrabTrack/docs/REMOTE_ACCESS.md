# Remote access (Tailscale)

One Raspberry Pi, one CrabTrack server, one SQLite database. Tailscale only adds a **second, private entrance**; it does not copy or replace anything.

| Entrance | Address | When |
|---|---|---|
| Local | `crabtrackpi.local:3000` (or the Pi's farm-network address) | on the farm Wi-Fi |
| Remote | `crabtrack:3000` (MagicDNS) or the `https://…ts.net` address printed by `tailscale serve` | any internet connection |

Records, sensor readings and weight history are shared because both addresses reach the same server.

## Setup (once)
1. **Pi:** `curl -fsSL https://tailscale.com/install.sh | sh`, then `sudo tailscale up --hostname=crabtrack` and open the login link.
2. **Laptop / phone:** install Tailscale and sign in with the same account.
3. Open `http://crabtrack:3000/` (MagicDNS must be on; it is by default).
4. Optional HTTPS (needed for **Install App** / offline mode): enable HTTPS certificates in the Tailscale admin console, then run `sudo tailscale serve --bg 3000`. Use the address Tailscale prints. Do **not** use `tailscale funnel` (public).
5. In the dashboard ⚙ Config, set the Raspberry Pi API address to the address you opened, once.

## Notes
- **Key expiry** is on by default. Disabling it for an unattended Pi avoids a lockout but weakens security; decide deliberately and use Tailscale access controls.
- **MQTT (1883):** keep it on the farm network; the ESP32s do not use Tailscale. Do not port-forward it. From a laptop on the tailnet you may reach it as `crabtrack:1883` for debugging.
- **ESP32 and `.local`:** mDNS lookup of `crabtrackpi.local` may fail on the ESP32s. Give the Pi a DHCP reservation on the farm router and use that address in the firmware if needed.
- **Port 3000:** run only one server on it. Check what is actually running on the Pi before changing anything.
- The status page row **Connected via** shows which entrance you are using.

## "Raspberry Pi not reachable" but the top badge says LIVE
- **LIVE** = data is arriving from Firebase (cloud). It does not test the Pi. On another Wi-Fi, `crabtrackpi.local` and the farm IP cannot work.
- Turn Tailscale ON (device and Pi), then open **⚙ Config → 🔍 Find the Pi automatically**, or **Help & Status → 🔍 Find the Pi**. It tries the farm name, `crabtrack:3000`, your saved Tailscale address and the last working address, and saves the one that answers.
- If none answer, type the Pi's Tailscale address (`http://crabtrack:3000` or `http://100.x.y.z:3000`; run `tailscale ip -4` on the Pi) into **Remote (Tailscale) address**.
- Copy the new `pi-server/server.js` to the Pi and restart it (`sudo systemctl restart crabtrack` or `node server.js`). It now allows the dashboard to call it from a downloaded file, Tailscale and farm addresses (private origins only; extra ones via `ALLOWED_ORIGINS` in `.env`).
