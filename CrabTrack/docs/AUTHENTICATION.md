# Dashboard sign-in (on demand)

The dashboard is **open to view**. You are only asked to sign in (or sign up) when you change something important:
alert thresholds, connection settings, deleting records, or starting fresh data. Sign in **once** — the session is kept
on this device, so changing pH, then salinity, then temperature never asks again (until you press Sign out).
The top-bar button shows **Sign in / Sign up**, or **Sign out (name)** when signed in.

Accounts: through Firebase only (`username@crabtrack.admin` for the admin, `username@crabtrack.user` for Sign up). Create the admin account once on `admin.html`.

**Lock the database too:** the screen only controls the page. To stop people reading/writing the database directly,
set Firebase rules that require a non-anonymous login for writes.

# Feeding alarm
`crabtrack/js/feeding-alarm.js` rings a looping bell when a scheduled feeding is due (checked every 20 s from the Pi, the
Firebase alerts, and the Firebase schedules). Browsers need one tap on the page before they allow sound — a
small banner asks for it. Buttons: **Mark all fed / Fed**, **Snooze 5 min**, **Silence**. Alerts page → **Test feeding alarm**
and a Ringtone choice (Bell / Alarm). The alarm stops by itself after 5 minutes. Keep the dashboard tab open
(or the installed app) for sound; the Pi's Telegram/webhook messages cover the case where it is closed.

# Sign up (username + password only)
The sign-in screen has a **Sign up** tab. It asks for just a **username** and a **password** (6+ characters) - no profile, no survey form.

* The account is saved on Firebase (`username@crabtrack.user`, plus `/crab_monitor/users/<uid>` = `{username, createdAt}`). Sign-up does not touch the Pi.
* If only one of them is reachable (no internet, or Pi off) the account is still created there and the screen says which one saved it.
* Sign in and sign up use Firebase only.
* Sign-up accounts can view the dashboard but **cannot open the Admin tools** (Pi member tokens are not admin tokens; only `@crabtrack.admin` / the Pi admin account can).
* Username: 3-32 characters, letters, numbers `. _ -`. The name `admin` is reserved.
* Enable it once: Firebase console -> Authentication -> Sign-in method -> **Email/Password**.
* Suggested rules so people can only read/write their own profile:
```json
"crab_monitor": { "users": { "$uid": { ".read": "auth.uid === $uid", ".write": "auth.uid === $uid" } } }
```
