# PostureGuard Dashboard

Web dashboard for PostureGuard, a wearable posture monitor (ESP32 + flex sensor + MPU-6050 + vibration motor).

- `index.html` is the login page (email and password, sign up, password reset).
- `dashboard.html` shows live posture, the sitting timer, today's stats, a live deviation chart and an activity log, and sends settings and a calibrate command back to the device. It sends anyone not signed in back to the login page.
- `history.html` is the **weekly history log**. Pick any week (Monday to Sunday) with the arrows or a date, and see that week's totals compared with the week before, a chart, and one card per day (good-posture %, rated Great / Fair / Needs work). Click a day to see its stats and its full activity log. Open it from **Weekly log** in the dashboard header or **Open weekly log** on the history card.
- After a user's first sign-in, the dashboard shows a one-time guided tour with a Skip option. The **?** button in the header replays it.

## Run it

Plain HTML, no server code. Open the folder in VS Code and use the **Live Server** extension (right-click `index.html` > Open with Live Server). Opening the file by double-clicking won't work, because browsers block the JavaScript modules on `file://`.

`dashboard.html?demo=1` (the "Try the demo" link on the login page) skips sign-in and shows simulated data at 10x speed. In demo mode the weekly log shows about 8 weeks of simulated history. Add `&tour=1` to force the tour to show.

## Connect Firebase

The web config for `postureguardesp32` is already in `assets/js/firebase-config.js`.

**Turn on sign-in:** Firebase console > Build > **Authentication** > Get started > Sign-in method > enable **Email/Password**.

**Add the database** (the one value still missing):

1. Firebase console > Build > **Realtime Database** > Create database (pick Singapore, `asia-southeast1`), start in test mode.
2. Copy the database link shown at the top of the Data tab (like `https://postureguardesp32-default-rtdb.asia-southeast1.firebasedatabase.app`).
3. Paste it as `databaseURL` in `assets/js/firebase-config.js`.

Test mode lets anyone read and write for 30 days. Before the defense, replace the rules with these so only signed-in users can use the data:

```json
{
  "rules": {
    "devices": {
      ".read": "auth != null", ".write": "auth != null",
      "$deviceId": { "events": { ".indexOn": ["at"] } }
    },
    "users": { "$uid": { ".read": "auth.uid === $uid", ".write": "auth.uid === $uid" } }
  }
}
```

The `.indexOn` line lets the weekly log download only the week it shows. Without it the log still works, but the browser downloads every event and the console shows an index warning.

The ESP32 then needs to sign in too (the Firebase ESP Client library supports email/password).

Use `?device=pg-001` in the URL to pick a device (default `pg-001`).

## Data the ESP32 sends and reads

Everything lives under `devices/{deviceId}/`.

| Path | Written by | Contents |
|---|---|---|
| `live` | ESP32, every 1–2 s | `posture` ("good"/"bad"), `deviation` (slouch score 0–30; 15 = bad-posture line), `tilt` (° forward from upright), `badSeconds`, `sittingSeconds`, `moving` (walking, bool), `standing` (bool), `alertLevel` (0–3), `alertType` ("none"/"posture"/"sitting"), `updatedAt` (ms timestamp) |
| `today` | ESP32 | `goodSeconds`, `wornSeconds`, `day` (YYYY-MM-DD) |
| `history/{YYYY-MM-DD}` | Dashboard (and optionally ESP32) | `goodSeconds`, `wornSeconds`, `savedAt`: a daily copy of `today`, so a day's good-posture % is kept after `today` resets. The dashboard and weekly log save it about once a minute while open, and keep whichever copy has more worn time. If the device has no `day` field, the day of `live.updatedAt` is used. |
| `events/{pushId}` | ESP32 | `type` (bad_start, alert, corrected, sit_reminder, break, calibrated, stood_up, sat_down), optional `level` / `responseSec`, `at` (ms timestamp) |
| `settings` | Dashboard | `alertDelayMin`, `sitLimitMin`, `maxVibration` (%), `quietMode`. The bad-posture threshold is **fixed on the device**, not a setting: 15% flex deviation or a 20° forward bend from calibrated upright (20° = RULA neutral trunk limit). |
| `commands/calibrate` | Dashboard | timestamp; ESP32 recalibrates, then deletes it |
| `users/{uid}/tutorialDone` | Dashboard | `{ at, skipped }`, so the tour only shows once per account |

Event types: `bad_start`, `alert`, `corrected`, `sit_reminder`, `break`, `calibrated`, `snooze`.

The dashboard marks the device offline if `live.updatedAt` is older than 10 seconds, so the ESP32 needs a correct clock (sync with NTP).

## Files

- `index.html` – login page
- `dashboard.html` – dashboard page
- `assets/css/style.css` – styles for both pages
- `assets/logo-mark.png`, `assets/logo-mark-white.png` – the spine symbol from `project logo.jpg`, used in the headers and browser tab
- `assets/icons/*.svg` – user-state icons shown on the Posture card (upright, slouching, slouch-alert, corrected, leaning-back, sitting-too-long, on-break, calibrating). The CSS colors them with a mask, so each takes the card's state color.
- `assets/js/firebase-config.js` – your Firebase keys
- `assets/js/firebase.js` – starts Firebase (shared by both pages)
- `assets/js/login.js` – sign in, sign up, password reset
- `assets/js/dashboard.js` – sign-in check, live updates, chart, settings, calibration, demo simulator
- `history.html` – weekly history log page
- `assets/js/history.js` – the dashboard's "Your history" card (last 7 days), the device link, and the daily `history` snapshot
- `assets/js/weekly.js` – the weekly history log page, and its demo history
- `assets/js/history-data.js` – shared day/week helpers, per-day counts, event wording, and the daily snapshot
- `assets/js/tutorial.js` – the guided tour and its steps (edit `DASHBOARD_TOUR` to change the text)

## Still to do

- CSV export
- Posture score and streaks
