// PostureGuard: "Your history" card (last 7 days) + "Change" device link.
//
// Each account is linked to its own device in users/{uid}/deviceId.
// There is no default device: an account with no linked device shows no history.
// ?device=pg-002 in the URL is used by the page; the "Change" button saves the link.
//
// Reads (all under devices/{id}):
//   events   last 1000 events, grouped per day (slouches, alerts, breaks, avg response)
//   today    { goodSeconds, wornSeconds }          -> today's "Good posture"
//   history  { "YYYY-MM-DD": { goodSeconds, wornSeconds } }: daily snapshots of "today",
//            saved by this page (see saveDaySnapshot) and/or by the device
//
// The full week-by-week view is history.html (weekly.js).

import { auth, db } from "./firebase.js";
import { fmtTime, dayKey, summarizeEvents, dayTotals, goodPct, saveDaySnapshot } from "./history-data.js";
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/13.3.0/firebase-auth.js";
import { ref, get, set, onValue, query, limitToLast }
  from "https://www.gstatic.com/firebasejs/13.3.0/firebase-database.js";

const $ = (id) => document.getElementById(id);
const clean = (s) => String(s || "").replace(/[^A-Za-z0-9_-]/g, "");
const params = new URLSearchParams(location.search);
const isDemo = /[?&]demo=1/.test(location.search) || (() => {
  try { return sessionStorage.getItem("pg_demo") === "1"; } catch { return false; }
})();

const HISTORY_DAYS = 7;
const SNAPSHOT_EVERY_MS = 60 * 1000;   // save today's totals to history/{day} at most once a minute
const state = { events: [], daily: {}, today: null };
let deviceId = clean(params.get("device"));   // walang default: dapat naka-link ang account
let chart = null;
let redrawTimer = null;

/* ---------------- Helpers ---------------- */

function showNote(text) {
  const note = $("historyEmpty");
  note.textContent = text;
  note.hidden = false;
  const content = $("historyContent");
  if (content) content.hidden = true;
}

/* ---------------- Per-day numbers ---------------- */

// Counts events per day for the last 7 days (oldest first, today last).
function buildHistory() {
  const now = new Date();
  const days = [];
  for (let i = HISTORY_DAYS - 1; i >= 0; i--) {
    const date = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i);
    days.push({ key: dayKey(date), date, list: [] });
  }
  const byKey = Object.fromEntries(days.map((d) => [d.key, d]));
  for (const e of state.events) {
    const day = byKey[dayKey(e.at)];
    if (day) day.list.push(e);
  }
  return days.map((d) => ({ ...d, ...summarizeEvents(d.list) }));
}

function render() {
  const body = $("historyBody");
  if (!body) return;
  const days = buildHistory();
  const todayKey = days[days.length - 1].key;

  body.innerHTML = "";
  for (const d of days.slice().reverse()) {
    // Good posture %: the day's saved snapshot (devices/{id}/history), or today's live total
    const pct = goodPct(dayTotals(d.key, state.daily, state.today));
    const good = pct == null ? "–" : pct + "%";
    const avg = d.avgResponse == null ? "–" : fmtTime(d.avgResponse);
    const label = d.date.toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" })
      + (d.key === todayKey ? " (today)" : "");

    const tr = document.createElement("tr");
    for (const text of [label, good, d.slouches, d.alerts, avg, d.breaks]) {
      const td = document.createElement("td");
      td.textContent = text;
      tr.appendChild(td);
    }
    body.appendChild(tr);
  }

  const any = days.some((d) => d.slouches || d.alerts || d.breaks || d.responses.length);
  $("historyEmpty").textContent = "No events recorded for this device in the last 7 days.";
  $("historyEmpty").hidden = any;

  if (chart) {
    chart.data.labels = days.map((d) => d.date.toLocaleDateString([], { weekday: "short", day: "numeric" }));
    chart.data.datasets[0].data = days.map((d) => d.slouches);
    chart.data.datasets[1].data = days.map((d) => d.alerts);
    chart.update("none");
  }
}

// "today" changes every few seconds, so don't redraw the table each time
function scheduleRender() {
  if (redrawTimer) return;
  redrawTimer = setTimeout(() => { redrawTimer = null; render(); }, 3000);
}

/* ---------------- Chart ---------------- */

function colors() {
  const css = getComputedStyle(document.documentElement);
  const v = (n) => css.getPropertyValue(n).trim();
  return { warn: v("--warn"), bad: v("--bad"), grid: v("--line"), ink: v("--muted") };
}

function initChart() {
  if (!window.Chart || !$("historyChart")) return;
  const c = colors();
  chart = new Chart($("historyChart"), {
    type: "bar",
    data: { labels: [], datasets: [
      { label: "Slouches", data: [], backgroundColor: c.warn, borderRadius: 6, maxBarThickness: 28 },
      { label: "Alerts", data: [], backgroundColor: c.bad, borderRadius: 6, maxBarThickness: 28 }
    ]},
    options: {
      animation: false, responsive: true, maintainAspectRatio: false,
      plugins: {
        legend: { labels: { color: c.ink, boxWidth: 10, usePointStyle: true } },
        tooltip: { intersect: false, mode: "index" }
      },
      scales: {
        x: { grid: { display: false }, ticks: { color: c.ink } },
        y: { beginAtZero: true, grid: { color: c.grid }, ticks: { color: c.ink, precision: 0 } }
      }
    }
  });

  // Keep the chart colours in step when the theme is switched (light/dark)
  new MutationObserver(() => setTimeout(() => {
    const n = colors();
    chart.data.datasets[0].backgroundColor = n.warn;
    chart.data.datasets[1].backgroundColor = n.bad;
    chart.options.plugins.legend.labels.color = n.ink;
    chart.options.scales.x.ticks.color = n.ink;
    chart.options.scales.y.ticks.color = n.ink;
    chart.options.scales.y.grid.color = n.grid;
    chart.update("none");
  }, 60)).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
}

/* ---------------- Start ---------------- */

// "Weekly log" links open history.html for the same device
function setWeeklyLinks() {
  const q = new URLSearchParams();
  if (deviceId) q.set("device", deviceId);
  const href = "history.html" + (q.toString() ? "?" + q.toString() : "");
  document.querySelectorAll(".weekly-link").forEach((a) => { a.href = href; });
}

(async function start() {
  if (!$("historyCard")) return;
  setWeeklyLinks();

  if (isDemo) {
    const btn = $("deviceBtn");
    if (btn) btn.hidden = true;
    showNote("The demo has no saved history here. Open the weekly log to see sample weeks.");
    return;
  }
  if (!db) {
    showNote("Add databaseURL in assets/js/firebase-config.js to see your history.");
    return;
  }

  // dashboard.js sends visitors who aren't signed in to the login page, so just wait for the user here
  const user = await new Promise((resolve) => {
    const stop = onAuthStateChanged(auth, (u) => { stop(); resolve(u); });
  });
  if (!user) return;

  // The device linked to this account (users/{uid}/deviceId)
  let linked = "";
  try {
    const snap = await get(ref(db, `users/${user.uid}/deviceId`));
    linked = snap.exists() ? clean(snap.val()) : "";
  } catch (err) { console.warn("Couldn't read linked device", err); }

  // No ?device= in the URL but the account is linked: open the linked device.
  if (!params.get("device") && linked) {
    const q = new URLSearchParams(location.search);
    q.set("device", linked);
    location.replace(location.pathname + "?" + q.toString());
    return;
  }

  // "Change" button: link this account to a device
  const btn = $("deviceBtn");
  if (btn) {
    btn.addEventListener("click", async () => {
      const input = prompt("Enter the ID of your device (example: pg-001):", deviceId || "");
      if (input === null) return;
      const id = clean(input.trim());
      if (!id) return;
      try {
        await set(ref(db, `users/${user.uid}/deviceId`), id);
      } catch (err) { alert("Couldn't save: " + err.message); return; }
      const q = new URLSearchParams(location.search);
      q.set("device", id);
      location.replace(location.pathname + "?" + q.toString());
    });
  }

  // Account has no device yet: show nothing from any device
  if (!deviceId) {
    $("historyDevice").textContent = "none";
    showNote("No device linked to this account yet. Click Change (beside the device name at the top) and enter your device ID.");
    return;
  }

  $("historyDevice").textContent = deviceId;
  initChart();

  const path = (p) => ref(db, `devices/${deviceId}/${p}`);
  onValue(query(path("events"), limitToLast(1000)), (s) => {
    const list = [];
    s.forEach((c) => { list.push(c.val()); });
    state.events = list;
    render();
  });
  onValue(path("history"), (s) => { state.daily = s.val() || {}; render(); });
  let lastSnapshot = 0;
  onValue(path("today"), (s) => {
    state.today = s.val();
    scheduleRender();
    // Keep a copy of today's totals so the weekly log still has them tomorrow
    if (Date.now() - lastSnapshot < SNAPSHOT_EVERY_MS) return;
    lastSnapshot = Date.now();
    saveDaySnapshot(db, deviceId, state.today).catch((err) => console.warn("Couldn't save today's history", err));
  });
  render();
})();