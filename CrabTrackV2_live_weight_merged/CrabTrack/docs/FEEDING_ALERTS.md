# Feeding alerts — Firebase primary, Raspberry Pi worker

Feeding reminders are **not** shown on the main dashboard. They live in two places:

| Where | What |
|---|---|
| **Firebase** `/crab_monitor/feeding` (primary) | `schedules/*` (edited in Admin → Feeding & Notifications), `alerts` (current due feedings), `requests/*` (test notifications), `channels`, `outbox` |
| **Raspberry Pi** (`pi-server/feeding-sync.js`) | Every 30 s: pulls schedules from Firebase into SQLite, works out which compartments are overdue, writes them to `/alerts`, delivers queued notification requests. The existing 5-minute job in `server.js` records the alert and sends Telegram/webhook messages. |

If the internet drops, the Pi keeps using the last schedules it received. If Firebase isn't signed in on the Admin page, the page talks to the Pi API directly instead.

## Setup
1. In `pi-server/.env` set `FIREBASE_DB_URL` (and `FIREBASE_SECRET` if your rules need it), plus `TELEGRAM_TOKEN` / `TELEGRAM_CHAT_ID` for phone messages.
2. Restart the Pi server. The log shows `[feeding-sync] Firebase is primary for feeding reminders`.
3. Open **Admin → Feeding & Notifications**, add a reminder. The Pi applies it within ~30 s.

## Suggested database rules for this path
```json
"crab_monitor": { "feeding": { ".read": "auth != null", ".write": "auth != null" } }
```
The Pi writes with `FIREBASE_SECRET`/an ID token, so keep the path closed to anonymous users.

## Adjusting reminders (Admin → Feeding & Notifications)
Every reminder in the **Schedules** list is editable: label, time, compartments, grace minutes and the days it repeats
(Sun–Sat). Press **Save changes**; the Pi applies it within ~30 s. Pause/Enable and Delete are beside it. The add form
also lets you choose the repeat days.
