// PostureGuard weekly history log (history.html).
// Browse any week (Monday to Sunday), see how each day went, and open a day's full activity log.
// Requires sign-in unless in demo mode (?demo=1), which shows simulated weeks.
//
// URL: history.html?device=pg-001&week=YYYY-MM-DD&day=YYYY-MM-DD
//   device  which device (default: the device linked to the account, users/{uid}/deviceId)
//   week    any date in the week to show (default: this week)
//   day     the selected day (default: today, or the last day with data)
//
// Reads (all under devices/{id}):
//   events   only the shown week and the week before it (orderByChild("at"))
//   history  { "YYYY-MM-DD": { goodSeconds, wornSeconds } } daily snapshots -> "Good posture" per day
//   today    live totals for today; also saved into history/{today} (see saveDaySnapshot)

import { initTheme } from "./theme.js";
import {
  fmtTime, fmtHours, clock, dayKey, parseDay, addDays, weekStart, eventText,
  summarizeEvents, dayTotals, goodPct, verdict, saveDaySnapshot
} from "./history-data.js";

const SDK = "https://www.gstatic.com/firebasejs/13.3.0/";
const params = new URLSearchParams(location.search);
const clean = (s) => String(s || "").replace(/[^A-Za-z0-9_-]/g, "");
const $ = (id) => document.getElementById(id);

// Demo mode lasts for the whole visit: ?demo=1 turns it on, "Exit demo" (or the login page) turns it off.
const isDemo = (() => {
  const fromUrl = params.get("demo") === "1";
  try {
    if (fromUrl) sessionStorage.setItem("pg_demo", "1");
    return fromUrl || sessionStorage.getItem("pg_demo") === "1";
  } catch { return fromUrl; }
})();
function exitDemo() {
  try {
    sessionStorage.removeItem("pg_demo");
    sessionStorage.removeItem("pg_demo_theme");
  } catch {}
  (window.pgGo ? window.pgGo("index.html", true) : location.replace("index.html"));
}

const view = {
  deviceId: "",
  week: weekStart(parseDay(params.get("week")) || new Date()),   // Monday of the shown week
  selected: params.get("day") || "",
  events: [],          // events of the shown week and the week before
  loading: true,
  history: {},
  today: null
};
let src = null;
let stopEvents = null;
let chart = null;

/* ---------------- Sign-in ---------------- */

// Returns { user, fb } for a signed-in user, or null if nobody is signed in.
async function requireUser() {
  const fb = await import("./firebase.js");
  const { onAuthStateChanged, signOut } = await import(SDK + "firebase-auth.js");
  const user = await new Promise((resolve) => {
    const stop = onAuthStateChanged(fb.auth, (u) => { stop(); resolve(u); });
  });
  if (!user) return null;
  $("userEmail").textContent = user.email;
  $("signOutBtn").addEventListener("click", async () => {
    await signOut(fb.auth);
    (window.pgGo ? window.pgGo("index.html", true) : location.replace("index.html"));
  });
  return { user, fb };
}

/* ---------------- Data sources ---------------- */

async function firebaseSource(rtdb, deviceId) {
  const db = await import(SDK + "firebase-database.js");
  const path = (p) => db.ref(rtdb, `devices/${deviceId}/${p}`);
  return {
    // Events with fromMs <= at < toMs; calls cb(list) now and on every change. Returns unsubscribe.
    events(fromMs, toMs, cb, onError) {
      const q = db.query(path("events"), db.orderByChild("at"), db.startAt(fromMs), db.endAt(toMs - 1));
      return db.onValue(q, (s) => {
        const list = [];
        s.forEach((c) => { const e = c.val(); if (e && typeof e.at === "number") list.push(e); });
        cb(list);
      }, onError);
    },
    onHistory: (cb, onError) => db.onValue(path("history"), (s) => cb(s.val() || {}), onError),
    onToday: (cb) => db.onValue(path("today"), (s) => cb(s.val())),
    saveSnapshot: (today) => saveDaySnapshot(rtdb, deviceId, today)
  };
}

// Simulated history for the demo: about 8 weeks of workdays, getting slowly better over time.
function demoSource() {
  const cache = {};
  const DEMO_WEEKS = 8;

  // Small seeded random generator, so each day looks the same on every visit
  function rng(seed) {
    let h = 2166136261;
    for (let i = 0; i < seed.length; i++) h = Math.imul(h ^ seed.charCodeAt(i), 16777619);
    return () => {
      h = (h + 0x6D2B79F5) | 0;
      let t = Math.imul(h ^ (h >>> 15), 1 | h);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function day(date) {
    const key = dayKey(date);
    if (key in cache) return cache[key];
    const now = Date.now();
    const r = rng("pg-demo-" + key);
    const ageDays = (now - date.getTime()) / 864e5;
    let out = null;
    const skip = ageDays > DEMO_WEEKS * 7 || date.getTime() > now
      || (date.getDay() === 0 && r() < 0.7) || (date.getDay() === 6 && r() < 0.4) || r() < 0.05;

    if (!skip) {
      const start = date.getTime() + (7.5 + r() * 2) * 3600e3;
      const end = Math.min(start + (3 + r() * 5) * 3600e3, now);
      if (end > start + 10 * 60e3) {
        // Older weeks slouch more, so the demo shows progress
        const goodFrac = Math.max(0.45, Math.min(0.95, 0.9 - ageDays * 0.006 + (r() - 0.5) * 0.18));
        const events = [{ type: "calibrated", at: start }];
        let t = start, sat = start;
        while (true) {
          t += (6 + goodFrac * 30 + r() * 20) * 60e3;
          if (t >= end) break;
          if (t - sat > (50 + r() * 30) * 60e3) {
            // Sat too long: reminder, then a break
            if (r() < 0.6) events.push({ type: "sit_reminder", at: t });
            t += (1 + r() * 4) * 60e3;
            if (t >= end) break;
            events.push({ type: "break", at: t });
            t += (3 + r() * 8) * 60e3;
            sat = t;
            continue;
          }
          events.push({ type: "bad_start", at: t });
          if (r() < 1.3 - goodFrac) {
            // Slouched long enough to get buzzed
            const alertAt = t + (2 + r() * 3) * 60e3;
            if (alertAt >= end) break;
            let level = 1;
            events.push({ type: "alert", level, at: alertAt });
            while (level < 3 && r() < 0.35) { level++; events.push({ type: "alert", level, at: alertAt + (level - 1) * 60e3 }); }
            const fixedAt = alertAt + (level - 1) * 60e3 + (5 + r() * 50) * 1000;
            if (fixedAt >= end) break;
            events.push({ type: "corrected", responseSec: Math.round((fixedAt - alertAt) / 1000), at: fixedAt });
            t = fixedAt;
          } else {
            t += (0.5 + r() * 2) * 60e3;   // fixed it before the alert
          }
        }
        const worn = Math.round((end - start) / 1000);
        out = { totals: { goodSeconds: Math.round(worn * goodFrac), wornSeconds: worn, day: key }, events };
      }
    }
    cache[key] = out;
    return out;
  }

  const todayKey = dayKey(new Date());
  return {
    events(fromMs, toMs, cb) {
      const list = [];
      for (let d = new Date(fromMs); d.getTime() < toMs; d = addDays(d, 1)) {
        const x = day(d);
        if (x) list.push(...x.events.filter((e) => e.at >= fromMs && e.at < toMs));
      }
      setTimeout(() => cb(list), 0);
      return () => {};
    },
    onHistory(cb) {
      const history = {};
      const today = parseDay(todayKey);
      for (let i = 1; i <= DEMO_WEEKS * 7 + 7; i++) {
        const date = addDays(today, -i);
        const x = day(date);
        if (x) history[dayKey(date)] = x.totals;
      }
      cb(history);
    },
    onToday(cb) {
      const x = day(parseDay(todayKey));
      cb(x ? x.totals : { goodSeconds: 0, wornSeconds: 0, day: todayKey });
    },
    saveSnapshot: async () => {}
  };
}

/* ---------------- Numbers for a week ---------------- */

function buildWeek(monday) {
  const now = new Date();
  const todayKey = dayKey(now);
  const days = [];
  for (let i = 0; i < 7; i++) {
    const date = addDays(monday, i);
    const key = dayKey(date);
    days.push({ key, date, isToday: key === todayKey, isFuture: date > now && key !== todayKey, list: [] });
  }
  const byKey = Object.fromEntries(days.map((d) => [d.key, d]));
  for (const e of view.events) {
    const d = byKey[dayKey(e.at)];
    if (d) d.list.push(e);
  }
  return days.map((d) => {
    d.list.sort((a, b) => a.at - b.at);
    const totals = dayTotals(d.key, view.history, view.today);
    return { ...d, ...summarizeEvents(d.list), totals, pct: goodPct(totals) };
  });
}

function weekTotals(days) {
  const t = { good: 0, worn: 0, slouches: 0, alerts: 0, breaks: 0, responses: [], activeDays: 0 };
  for (const d of days) {
    if (d.totals) { t.good += d.totals.goodSeconds || 0; t.worn += d.totals.wornSeconds || 0; }
    t.slouches += d.slouches; t.alerts += d.alerts; t.breaks += d.breaks;
    t.responses.push(...d.responses);
    if (d.events || (d.totals && d.totals.wornSeconds > 0)) t.activeDays++;
  }
  t.pct = t.worn > 0 ? Math.round((t.good / t.worn) * 100) : null;
  t.avgResponse = t.responses.length ? t.responses.reduce((a, v) => a + v, 0) / t.responses.length : null;
  return t;
}

/* ---------------- Rendering ---------------- */

const fmtDay = (date, opts) => date.toLocaleDateString([], opts);

function weekLabel(monday) {
  const sunday = addDays(monday, 6);
  const sameYear = monday.getFullYear() === sunday.getFullYear();
  const a = fmtDay(monday, sameYear ? { month: "short", day: "numeric" } : { month: "short", day: "numeric", year: "numeric" });
  const b = fmtDay(sunday, { month: "short", day: "numeric", year: "numeric" });
  return `${a} – ${b}`;
}

// "▲ 6 pts vs last week". better: which direction is good ("up" or "down")
let deltaSuffix = "vs last week";
function setDelta(id, now, before, { better = "up", unit = "", fmt = (v) => v } = {}) {
  const el = $(id);
  el.className = "delta";
  if (now == null || before == null) { el.textContent = ""; return; }
  const diff = now - before;
  if (Math.abs(diff) < 0.5) { el.textContent = "Same " + deltaSuffix; return; }
  const up = diff > 0;
  el.textContent = `${up ? "▲" : "▼"} ${fmt(Math.abs(diff))}${unit} ${deltaSuffix}`;
  el.classList.add((up === (better === "up")) ? "up" : "down");
}

function render() {
  const days = buildWeek(view.week);
  const thisMonday = weekStart(new Date());
  // A week still in progress is compared with the same days of last week (Mon to today), not all 7
  const elapsed = days.filter((d) => !d.isFuture).length;
  const partial = elapsed < 7;
  const prev = buildWeek(addDays(view.week, -7)).slice(0, elapsed);
  deltaSuffix = partial ? "vs same days last week" : "vs last week";
  const wk = weekTotals(days);
  const pw = weekTotals(prev);
  const hasPrev = pw.activeDays > 0;

  // Week picker
  $("weekLabel").textContent = weekLabel(view.week) + (view.week.getTime() === thisMonday.getTime() ? " (this week)" : "");
  $("nextWeek").disabled = view.week >= thisMonday;
  $("thisWeek").disabled = view.week.getTime() === thisMonday.getTime();
  $("jumpDate").max = dayKey(new Date());

  // Week summary
  const dash = view.loading ? "…" : "–";
  const empty = !view.loading && wk.activeDays === 0;
  $("wkGood").textContent = wk.pct == null ? dash : wk.pct + "%";
  $("wkWorn").textContent = wk.worn > 0 ? fmtHours(wk.worn) : dash;
  $("wkSlouches").textContent = view.loading ? dash : wk.slouches;
  $("wkAlerts").textContent = view.loading ? dash : wk.alerts;
  $("wkBreaks").textContent = view.loading ? dash : wk.breaks;
  $("wkResponse").textContent = wk.avgResponse == null ? dash : fmtTime(wk.avgResponse);
  const show = hasPrev && !empty && !view.loading;
  setDelta("wkGoodDelta", show ? wk.pct : null, pw.pct, { unit: " pts" });
  setDelta("wkWornDelta", show && wk.worn ? wk.worn / 3600 : null, pw.worn ? pw.worn / 3600 : null,
    { unit: "h", fmt: (v) => v.toFixed(1) });
  setDelta("wkSlouchesDelta", show ? wk.slouches : null, pw.slouches, { better: "down" });
  setDelta("wkAlertsDelta", show ? wk.alerts : null, pw.alerts, { better: "down" });
  setDelta("wkBreaksDelta", show ? wk.breaks : null, pw.breaks);
  setDelta("wkResponseDelta", show ? wk.avgResponse : null, pw.avgResponse, { better: "down", unit: "s", fmt: Math.round });

  const scored = days.filter((d) => d.pct != null);
  const best = scored.reduce((b, d) => (!b || d.pct > b.pct ? d : b), null);
  $("weekNote").textContent = view.loading ? "Loading this week…"
    : empty ? "No posture data recorded this week."
    : `Worn on ${wk.activeDays} day${wk.activeDays === 1 ? "" : "s"} this week.`
      + (best && scored.length > 1 ? ` Best day: ${fmtDay(best.date, { weekday: "long" })} (${best.pct}% good posture).` : "");

  renderChart(days);
  renderStrip(days);
  renderDay(days);
}

function renderStrip(days) {
  // Pick a day if none is selected (or the selected one isn't in this week)
  if (!days.some((d) => d.key === view.selected && !d.isFuture)) {
    const today = days.find((d) => d.isToday);
    const withData = days.filter((d) => !d.isFuture && (d.events || d.pct != null));
    view.selected = (today || withData[withData.length - 1] || days[0]).key;
  }
  syncUrl();

  const strip = $("dayStrip");
  strip.innerHTML = "";
  for (const d of days) {
    const v = verdict(d.pct);
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "day-btn tone-" + (d.isFuture ? "none" : v.tone) + (d.key === view.selected ? " is-selected" : "");
    btn.disabled = d.isFuture;
    btn.setAttribute("aria-pressed", String(d.key === view.selected));
    const status = d.isFuture ? "Upcoming"
      : d.pct != null ? v.label
      : d.events ? "Events only"
      : view.loading ? "…" : "No data";
    const sub = d.isFuture || (!d.events && d.pct == null) ? ""
      : `${d.slouches} slouch${d.slouches === 1 ? "" : "es"} · ${d.alerts} alert${d.alerts === 1 ? "" : "s"}`;
    btn.innerHTML = `<span class="day-name"></span><span class="day-date"></span>
      <span class="day-pct"></span><span class="day-status"></span><span class="day-sub"></span>`;
    btn.querySelector(".day-name").textContent = d.isToday ? "Today" : fmtDay(d.date, { weekday: "short" });
    btn.querySelector(".day-date").textContent = fmtDay(d.date, { month: "short", day: "numeric" });
    btn.querySelector(".day-pct").textContent = d.pct == null ? "–" : d.pct + "%";
    btn.querySelector(".day-status").textContent = status;
    btn.querySelector(".day-sub").textContent = sub;
    btn.setAttribute("aria-label", `${fmtDay(d.date, { weekday: "long", month: "long", day: "numeric" })}: `
      + (d.pct == null ? status : `${d.pct}% good posture, ${v.label}`));
    btn.addEventListener("click", () => {
      view.selected = d.key;
      render();
      if (window.matchMedia("(max-width: 960px)").matches) $("dayCard").scrollIntoView({ behavior: "smooth", block: "start" });
    });
    strip.appendChild(btn);
  }
}

function renderDay(days) {
  const d = days.find((x) => x.key === view.selected) || days[0];
  const v = verdict(d.pct);
  const dash = view.loading ? "…" : "–";

  $("dayTitle").textContent = fmtDay(d.date, { weekday: "long", month: "short", day: "numeric" }) + (d.isToday ? " (today)" : "");
  const pill = $("dayVerdict");
  pill.className = "pill " + ({ good: "good", warn: "lvl1", bad: "lvl2" }[v.tone] || "neutral");
  pill.textContent = d.pct != null ? v.label : d.events ? "No score" : "No data";

  const none = !view.loading && !d.events && d.pct == null;
  $("dGood").textContent = d.pct == null ? dash : d.pct + "%";
  $("dWorn").textContent = d.totals && d.totals.wornSeconds > 0 ? fmtHours(d.totals.wornSeconds) : dash;
  $("dSlouches").textContent = view.loading || none ? dash : d.slouches;
  $("dAlerts").textContent = view.loading || none ? dash : d.alerts;
  $("dBreaks").textContent = view.loading || none ? dash : d.breaks;
  $("dResponse").textContent = d.avgResponse == null ? dash : fmtTime(d.avgResponse);
  $("dLevel").textContent = d.maxLevel ? "Level " + d.maxLevel : view.loading || none ? dash : "None";

  $("dayNote").textContent = view.loading ? ""
    : none ? "The device didn't record anything on this day."
    : d.pct == null ? "No good-posture score saved for this day. Scores are saved while the dashboard is open, so days before this feature only show events."
    : d.isToday ? "Today is still going. These numbers update live."
    : "";

  // Activity log, in order through the day
  const log = $("dayLog");
  log.innerHTML = "";
  $("dayLogCount").textContent = d.events ? `${d.events} event${d.events === 1 ? "" : "s"}` : "";
  if (view.loading || !d.list.length) {
    log.innerHTML = `<li class="empty">${view.loading ? "Loading…" : "No events on this day."}</li>`;
    return;
  }
  for (const e of d.list) {
    const [text, tone] = eventText(e);
    const li = document.createElement("li");
    li.className = tone;
    li.innerHTML = `<time></time><span class="ev-dot"></span><span class="ev-text"></span>`;
    li.querySelector(".ev-text").textContent = text;
    const t = li.querySelector("time");
    t.textContent = clock(e.at);
    t.dateTime = new Date(e.at).toISOString();
    log.appendChild(li);
  }
}

/* ---------------- Chart ---------------- */

function colors() {
  const css = getComputedStyle(document.documentElement);
  const v = (n) => css.getPropertyValue(n).trim();
  return { good: v("--good"), warn: v("--warn"), bad: v("--bad"), grid: v("--line"), ink: v("--muted") };
}

function initChart() {
  if (!window.Chart || !$("weekChart")) return;
  const c = colors();
  chart = new Chart($("weekChart"), {
    type: "bar",
    data: { labels: [], datasets: [
      { type: "line", label: "Good posture %", data: [], yAxisID: "pct", borderColor: c.good, backgroundColor: c.good,
        tension: 0.3, borderWidth: 2.5, pointRadius: 4, spanGaps: true, order: 0 },
      { type: "bar", label: "Slouches", data: [], yAxisID: "count", backgroundColor: c.warn, borderRadius: 6, maxBarThickness: 26, order: 1 },
      { type: "bar", label: "Alerts", data: [], yAxisID: "count", backgroundColor: c.bad, borderRadius: 6, maxBarThickness: 26, order: 1 }
    ]},
    options: {
      animation: false, responsive: true, maintainAspectRatio: false,
      interaction: { intersect: false, mode: "index" },
      plugins: {
        legend: { labels: { color: c.ink, boxWidth: 10, usePointStyle: true } },
        tooltip: { callbacks: { label: (i) => `${i.dataset.label}: ${i.raw == null ? "–" : i.raw}${i.dataset.yAxisID === "pct" ? "%" : ""}` } }
      },
      scales: {
        x: { grid: { display: false }, ticks: { color: c.ink } },
        count: { position: "left", beginAtZero: true, grid: { color: c.grid }, ticks: { color: c.ink, precision: 0 },
                 title: { display: true, text: "Count", color: c.ink } },
        pct: { position: "right", min: 0, max: 100, grid: { display: false }, ticks: { color: c.ink, callback: (v) => v + "%" } }
      }
    }
  });
}

function updateChartTheme() {
  if (!chart) return;
  const c = colors();
  const [line, slouch, alert] = chart.data.datasets;
  line.borderColor = line.backgroundColor = c.good;
  slouch.backgroundColor = c.warn;
  alert.backgroundColor = c.bad;
  chart.options.plugins.legend.labels.color = c.ink;
  for (const s of Object.values(chart.options.scales)) {
    s.ticks.color = c.ink;
    if (s.grid.color) s.grid.color = c.grid;
    if (s.title) s.title.color = c.ink;
  }
  chart.update("none");
}

function renderChart(days) {
  if (!chart) return;
  chart.data.labels = days.map((d) => (d.isToday ? "Today" : fmtDay(d.date, { weekday: "short", day: "numeric" })));
  const hide = (d) => d.isFuture || view.loading;
  chart.data.datasets[0].data = days.map((d) => (hide(d) ? null : d.pct));
  chart.data.datasets[1].data = days.map((d) => (hide(d) ? null : d.slouches));
  chart.data.datasets[2].data = days.map((d) => (hide(d) ? null : d.alerts));
  chart.update("none");
}

/* ---------------- Navigation ---------------- */

function syncUrl() {
  const q = new URLSearchParams();
  if (view.deviceId && !isDemo) q.set("device", view.deviceId);
  q.set("week", dayKey(view.week));
  if (view.selected) q.set("day", view.selected);
  history.replaceState(null, "", location.pathname + "?" + q.toString());
}

function loadWeek() {
  if (stopEvents) stopEvents();
  view.loading = true;
  view.events = [];
  render();
  const from = addDays(view.week, -7).getTime();   // include last week for the comparison
  const to = addDays(view.week, 7).getTime();
  stopEvents = src.events(from, to, (list) => {
    view.events = list;
    view.loading = false;
    render();
  }, (err) => showNote("Couldn't load this device's events: " + err.message));
}

function goToWeek(date, selectDay) {
  view.week = weekStart(date);
  view.selected = selectDay || "";
  loadWeek();
}

function setBackLink() {
  const q = new URLSearchParams();
  if (isDemo) q.set("demo", "1");
  if (view.deviceId && !isDemo) q.set("device", view.deviceId);
  $("backLink").href = "dashboard.html" + (q.toString() ? "?" + q.toString() : "");
}

function showNote(text) {
  $("pageNoteText").textContent = text;
  $("pageNote").hidden = false;
  document.querySelectorAll(".log-part").forEach((el) => { el.hidden = true; });
}

/* ---------------- Start ---------------- */

(async function start() {
  let session = null;
  if (isDemo) {
    $("userEmail").textContent = "Demo";
    $("signOutBtn").textContent = "Exit demo";
    $("signOutBtn").addEventListener("click", exitDemo);
  } else {
    try {
      session = await requireUser();
    } catch (err) {
      console.error("Weekly log: couldn't load sign-in", err);
      await initTheme({ session: null, isDemo: true });
      document.body.classList.remove("is-loading");
      showNote("Couldn't load sign-in. Check your connection and reload the page.");
      return;
    }
    if (!session) { location.replace("index.html"); return; }
  }

  await initTheme({ session, isDemo, onChange: updateChartTheme });
  document.body.classList.remove("is-loading");
  setBackLink();

  if (isDemo) {
    view.deviceId = "demo";
    $("deviceLabel").textContent = "demo";
    $("footNote").textContent = "Demo mode: simulated history.";
    src = demoSource();
  } else {
    if (!session.fb.db) {
      showNote("Add databaseURL in assets/js/firebase-config.js to see your history.");
      return;
    }
    // Device: ?device= in the URL, else the one linked to this account
    view.deviceId = clean(params.get("device"));
    if (!view.deviceId) {
      try {
        const db = await import(SDK + "firebase-database.js");
        const snap = await db.get(db.ref(session.fb.db, `users/${session.user.uid}/deviceId`));
        view.deviceId = snap.exists() ? clean(snap.val()) : "";
      } catch (err) { console.warn("Couldn't read linked device", err); }
    }
    setBackLink();
    if (!view.deviceId) {
      showNote("No device linked to this account yet. On the dashboard, click Change (beside the device name) and enter your device ID.");
      return;
    }
    $("deviceLabel").textContent = view.deviceId;
    src = await firebaseSource(session.fb.db, view.deviceId);
  }

  initChart();
  updateChartTheme();

  // Week picker
  $("prevWeek").addEventListener("click", () => goToWeek(addDays(view.week, -7)));
  $("nextWeek").addEventListener("click", () => goToWeek(addDays(view.week, 7)));
  $("thisWeek").addEventListener("click", () => goToWeek(new Date()));
  $("jumpDate").addEventListener("change", (e) => {
    const date = parseDay(e.target.value);
    if (!date || date > new Date()) return;
    goToWeek(date, e.target.value);
    e.target.value = "";
  });
  // Arrow keys move between weeks (when not typing in the date box)
  document.addEventListener("keydown", (e) => {
    if (e.target.closest && e.target.closest("input")) return;
    if (e.key === "ArrowLeft") $("prevWeek").click();
    else if (e.key === "ArrowRight" && !$("nextWeek").disabled) $("nextWeek").click();
  });

  // Saved daily scores, plus today's live totals (also saved, so today is kept for tomorrow)
  src.onHistory((h) => { view.history = h; render(); },
    (err) => console.warn("Couldn't read saved daily scores", err));
  let lastSnapshot = 0;
  let redrawTimer = null;
  src.onToday((t) => {
    view.today = t;
    // "today" changes every few seconds: redraw at most every 5 s, and only if today is on screen
    const showingToday = weekStart(new Date()).getTime() === view.week.getTime();
    if (showingToday && !view.loading && !redrawTimer) {
      redrawTimer = setTimeout(() => { redrawTimer = null; render(); }, 5000);
    }
    if (Date.now() - lastSnapshot < 60 * 1000) return;
    lastSnapshot = Date.now();
    src.saveSnapshot(t).catch((err) => console.warn("Couldn't save today's history", err));
  });

  loadWeek();
})();
