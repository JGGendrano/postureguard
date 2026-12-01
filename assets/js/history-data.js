// Shared history helpers: day keys, per-day summaries, event wording, and the daily snapshot.
// Used by the dashboard (dashboard.js, history.js) and the weekly log page (weekly.js).
// No Firebase import at the top, so the demo still works when the SDK can't load.

const SDK = "https://www.gstatic.com/firebasejs/13.3.0/";
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

/* ---------------- Formatting ---------------- */

// 75 -> "1:15", 3725 -> "1:02:05"
export const fmtTime = (sec) => {
  sec = Math.max(0, Math.floor(sec || 0));
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  return h ? `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}` : `${m}:${String(s).padStart(2, "0")}`;
};

// 3725 -> "1h 2m", 300 -> "5m"
export const fmtHours = (sec) => {
  const m = Math.round(Math.max(0, sec || 0) / 60);
  const h = Math.floor(m / 60);
  return h ? `${h}h ${m % 60}m` : `${m}m`;
};

export const clock = (ms) => new Date(ms).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

/* ---------------- Days and weeks (local time) ---------------- */

// ms timestamp or Date -> "YYYY-MM-DD"
export const dayKey = (t) => {
  const d = new Date(t);
  return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
};

// "YYYY-MM-DD" -> Date at local midnight, or null
export const parseDay = (key) => {
  if (!DAY_RE.test(key || "")) return null;
  const [y, m, d] = key.split("-").map(Number);
  const date = new Date(y, m - 1, d);
  return isNaN(date) ? null : date;
};

export const addDays = (date, n) => new Date(date.getFullYear(), date.getMonth(), date.getDate() + n);

// Weeks run Monday to Sunday
export const weekStart = (date) => addDays(date, -((date.getDay() + 6) % 7));

/* ---------------- Events ---------------- */

// Activity log wording: [text, tone]
export const EVENT_TEXT = {
  bad_start: () => ["Slouching detected", "warn"],
  alert: (e) => [`Posture alert, level ${e.level}`, "bad"],
  corrected: (e) => [`Posture corrected after ${fmtTime(e.responseSec)}`, "good"],
  sit_reminder: () => ["Sitting limit reached, stand up reminder", "bad"],
  break: () => ["Break taken, sitting timer reset", "good"],
  calibrated: () => ["Posture calibrated", "info"],
  stood_up: () => ["Stood up", "info"],
  sat_down: () => ["Sat down", "info"],
  snooze: () => ["Alerts snoozed", "info"]
};
export const eventText = (e) => (EVENT_TEXT[e.type] || (() => [e.type, "info"]))(e);

// Same counting rules as the dashboard's "Today" card:
// an alert counts once (its first level), plus each stand-up reminder.
export const isAlert = (e) => (e.type === "alert" && e.level === 1) || e.type === "sit_reminder";

// Counts for one day's events
export function summarizeEvents(events) {
  const s = { slouches: 0, alerts: 0, breaks: 0, responses: [], maxLevel: 0, events: events.length };
  for (const e of events) {
    if (e.type === "bad_start") s.slouches++;
    else if (e.type === "break") s.breaks++;
    else if (e.type === "corrected" && e.responseSec != null) s.responses.push(e.responseSec);
    if (isAlert(e)) s.alerts++;
    if (e.type === "alert" && e.level > s.maxLevel) s.maxLevel = e.level;
  }
  s.avgResponse = s.responses.length ? s.responses.reduce((a, v) => a + v, 0) / s.responses.length : null;
  return s;
}

/* ---------------- Good posture % ---------------- */

export const goodPct = (g) => (g && g.wornSeconds > 0 ? Math.round((g.goodSeconds / g.wornSeconds) * 100) : null);

// The device's "today" node belongs to today only if its day field says so
// (or it has no day field, in which case we trust it as today's).
export const todayMatches = (today, key) => Boolean(today) && (!DAY_RE.test(today.day || "") || today.day === key);

// Best totals for one day: the saved snapshot, or the live "today" node if it has more worn time.
export function dayTotals(key, history, today) {
  const saved = history && history[key];
  const live = todayMatches(today, key) ? today : null;
  if (saved && live) return (live.wornSeconds || 0) > (saved.wornSeconds || 0) ? live : saved;
  return saved || live || null;
}

// How the day went, from its good-posture %
export function verdict(pct) {
  if (pct == null) return { label: "No score", tone: "none" };
  if (pct >= 80) return { label: "Great", tone: "good" };
  if (pct >= 60) return { label: "Fair", tone: "warn" };
  return { label: "Needs work", tone: "bad" };
}

/* ---------------- Daily snapshot ---------------- */

// devices/{id}/today is overwritten every day, so copy its totals to
// devices/{id}/history/{YYYY-MM-DD}. Keeps whichever copy has more worn time,
// so it never replaces a fuller record (for example one written by the device).
export async function saveDaySnapshot(rtdb, deviceId, today) {
  if (!rtdb || !deviceId || !today || !(today.wornSeconds > 0)) return;
  const db = await import(SDK + "firebase-database.js");

  let key = DAY_RE.test(today.day || "") ? today.day : "";
  if (!key) {
    // No day field: use the day of the device's last update, so yesterday's totals aren't saved as today's
    const snap = await db.get(db.ref(rtdb, `devices/${deviceId}/live/updatedAt`));
    if (!snap.exists()) return;
    key = dayKey(Math.min(Number(snap.val()) || 0, Date.now()));
  }

  const worn = Math.round(today.wornSeconds);
  const good = Math.round(Math.min(today.goodSeconds || 0, today.wornSeconds));
  await db.runTransaction(db.ref(rtdb, `devices/${deviceId}/history/${key}`), (cur) => {
    if (cur && (cur.wornSeconds || 0) >= worn) return;   // abort: saved copy is already as full
    return { goodSeconds: good, wornSeconds: worn, savedAt: Date.now() };
  });
}
