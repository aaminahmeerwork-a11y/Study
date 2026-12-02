/* Study: Aaminah's OU study app. Plain JS, no build step. Everything personal stays in this browser. */
"use strict";
const P = window.Planner, PLAN = window.PLAN;
const KEY = "study.v1", KEYKEY = "study.apikey";
const $ = s => document.querySelector(s);
const $$ = s => Array.from(document.querySelectorAll(s));
const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" }[c]));
const todayISO = () => P.toISO(new Date());
const nice = (iso, o) => P.fromISO(iso).toLocaleDateString("en-GB", o || { weekday: "short", day: "numeric", month: "short" });
const clockFmt = ms => { const s = Math.max(0, Math.floor(ms / 1000)); const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), x = s % 60; return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(x).padStart(2, "0")}`; };
const ownTime = ms => { const m = Math.round(ms / 60000); const h = Math.floor(m / 60); return h ? `${h}h ${m % 60}m` : `${m}m`; }; // only ever used for time she has actually done
const MODS = P.MODULES;
const MODNAME = { MST374: "Computational applied mathematics", M348: "Applied statistical modelling", M248: "Analysing data" };
const DEFAULT_FACTOR = { read: 1, computer: 2.2, tma: 1.4 };
const DEFAULT_MINMODE = { "M348|TMA 02": 40, "M348|TMA 03": 40, "M348|TMA 04": 40, "M348|TMA 05": 40, "M348|TMA 06": 40, "M248|TMA 02": 40, "M248|TMA 03": 40, "M248|TMA 04": 40, "M248|TMA 05": 40 };

/* ---------------- state ---------------- */
function blank() {
  return {
    v: 1, progress: {}, lastStudied: {}, log: [], today: null, checks: {},
    settings: JSON.parse(JSON.stringify(P.DEFAULT_SETTINGS)),
    samples: { read: [], computer: [], tma: [] },
    timer: { mode: "idle", since: 0, sinceTick: 0, breakEnd: 0, pomo: null, breakMin: 10 },
    pomo: { work: 25, brk: 5 },
    daylog: {}, scores: { "M248|TMA 01": 49 }, deadlines: {}, extensions: [], minMode: Object.assign({}, DEFAULT_MINMODE),
    blocks: null, skip: [], badges: {}, lastBackup: 0, night: false, model: "claude-sonnet-5-5", chat: [], preDone: false,
    skippedTMAs: { "M348|TMA 01": true }
  };
}
let S = blank();
function load() { try { const raw = localStorage.getItem(KEY); if (raw) S = Object.assign(blank(), JSON.parse(raw)); } catch (e) { /* storage unavailable */ } }
function save() { try { localStorage.setItem(KEY, JSON.stringify(S)); } catch (e) { toast("Couldn't save. Back up from Settings."); } }
const apiKey = () => { try { return localStorage.getItem(KEYKEY) || ""; } catch (e) { return ""; } };

/* ---------------- items with your overrides ---------------- */
let ITEMS = [], BYID = {};
function rebuildItems() {
  ITEMS = PLAN.items.map(it => Object.assign({}, it));
  const dl = {}; for (const d of PLAN.deadlines) dl[d.module + "|" + d.tma] = Object.assign({}, d, S.deadlines[d.module + "|" + d.tma] || {});
  for (const it of ITEMS) {
    const o = it.finish && dl[it.module + "|" + it.tma];
    if (o) { if (o.cutoff) it.cutoff = o.cutoff; if (o.target) it.target = o.target; }
    else if (it.target && dl[it.module + "|" + it.tma]) it.target = dl[it.module + "|" + it.tma].target;
  }
  BYID = Object.fromEntries(ITEMS.map(i => [i.id, i]));
}
function deadlines() {
  return PLAN.deadlines.map(d => Object.assign({}, d, S.deadlines[d.module + "|" + d.tma] || {})).sort((a, b) => a.cutoff < b.cutoff ? -1 : a.cutoff > b.cutoff ? 1 : 0);
}
const blocks = () => S.blocks || PLAN.blocks;
const isDone = id => (S.progress[id] || 0) >= 0.999;
const hasScore = key => S.scores[key] != null && S.scores[key] !== "";
const submitted = key => { if (hasScore(key)) return true; const [m, t] = key.split("|"); return ITEMS.some(i => i.module === m && i.tma === t && i.finish && isDone(i.id)); };

// marks-first: for TMAs where you only need 30, keep just enough of the best-value questions
function minModeSkips() {
  const out = new Set();
  for (const [key, pct] of Object.entries(S.minMode || {})) {
    if (!pct) continue;
    const [m, t] = key.split("|");
    const qs = ITEMS.filter(i => i.module === m && i.tma === t && i.type === "tma" && !i.finish && i.marks);
    if (!qs.length) continue;
    const total = qs.reduce((a, i) => a + i.marks, 0);
    let got = qs.filter(i => isDone(i.id)).reduce((a, i) => a + i.marks, 0);
    const rest = qs.filter(i => !isDone(i.id)).sort((a, b) => (b.marks / b.minutes) - (a.marks / a.minutes));
    for (const q of rest) { if (got >= total * pct / 100) out.add(q.id); else got += q.marks; }
  }
  return out;
}
function skipList() {
  const s = new Set(S.skip || []);
  for (const id of minModeSkips()) s.add(id);
  for (const key of Object.keys(S.scores || {})) if (hasScore(key)) { const [m, t] = key.split("|"); ITEMS.filter(i => i.module === m && i.tma === t && i.type === "tma").forEach(i => s.add(i.id)); }
  for (const key of Object.keys(S.skippedTMAs || {})) if (S.skippedTMAs[key]) { const [m, t] = key.split("|"); ITEMS.filter(i => i.module === m && i.tma === t && i.type === "tma").forEach(i => s.add(i.id)); }
  return Array.from(s);
}
function factors() {
  const f = Object.assign({}, DEFAULT_FACTOR);
  for (const k of Object.keys(f)) {
    const xs = (S.samples[k] || []).slice(-20).sort((a, b) => a - b);
    if (xs.length >= 5) f[k] = Math.min(4, Math.max(0.5, xs[Math.floor(xs.length / 2)]));
  }
  return f;
}
function engineState(extra) { return Object.assign({ progress: S.progress, factor: factors(), lastStudied: S.lastStudied, skip: skipList() }, extra || {}); }
function projectedState() {
  const st = engineState(); const prog = Object.assign({}, S.progress);
  if (S.today) for (const e of S.today.entries) if (!e.done) P.applyEntry(prog, ITEMS, e, st.factor[BYID[e.id].type] || 1);
  const last = Object.assign({}, S.lastStudied); if (S.today && S.today.module && S.today.entries.length) last[S.today.module] = S.today.date;
  return Object.assign(st, { progress: prog, lastStudied: last });
}
function planOpts(extra) { return Object.assign({ settings: S.settings, blocks: blocks() }, extra || {}); }
let _future = null;
function futurePlan() { if (!_future) _future = P.plan(ITEMS, projectedState(), P.addDays(todayISO(), 1), planOpts({ end: "2027-07-31" })); return _future; }
function invalidate() { _future = null; }
function finishDates(days) {
  const out = {};
  const all = [{ date: todayISO(), entries: S.today ? S.today.entries : [] }].concat(days);
  for (const d of all) for (const e of d.entries || []) { const it = BYID[e.id]; if (it && it.finish && (e.part === "all" || e.part === "rest")) out[it.module + "|" + it.tma] = d.date; }
  return out;
}

/* ---------------- today ---------------- */
function ensureToday() {
  const t = todayISO();
  if (S.today && S.today.date === t) return;
  const day = P.plan(ITEMS, engineState(), t, planOpts({ maxDays: 1 }))[0];
  S.today = { date: t, module: day ? day.module || null : null, kind: !day ? "done" : day.off ? "off" : day.free ? "free" : "work",
    entries: day && day.entries ? day.entries.map(e => Object.assign(e, { done: false })) : [] };
  invalidate(); save();
}
function setDayLength(kind) {
  const t = todayISO(), base = P.cap(t, Object.assign({}, S.settings, { dayMins: {} })) || 420;
  const mins = kind === "light" ? Math.round(base * 0.45) : kind === "full" ? Math.round(base * 1.2) : base;
  S.settings.dayMins = Object.assign({}, S.settings.dayMins, { [t]: mins });
  const done = S.today.entries.filter(e => e.done), doneMins = done.reduce((a, e) => a + e.mins, 0);
  const st = engineState();
  const tmp = Object.assign({}, S.settings, { dayMins: Object.assign({}, S.settings.dayMins, { [t]: Math.max(30, mins - doneMins) }), offDays: [], skipDates: [] });
  const day = P.plan(ITEMS, st, t, planOpts({ maxDays: 1, settings: tmp }))[0];
  const fresh = (day && day.entries || []).map(e => Object.assign(e, { done: false }));
  S.today.entries = done.concat(fresh); S.today.dayKind = kind;
  if (day && day.module) { S.today.module = day.module; S.today.kind = "work"; }
  invalidate(); save(); render();
  toast(kind === "light" ? "Light day. The rest moves forward." : kind === "full" ? "Full day. Added a bit more." : "Normal day.");
}
function entryLabel(e) {
  const it = BYID[e.id]; let t = it.title;
  if (it.type === "read" && e.pFrom) { const name = t.split(",")[0]; t = e.pFrom === e.pTo ? `${name}, page ${e.pFrom}` : `${name}, pages ${e.pFrom}–${e.pTo}`; }
  else if (e.part === "start") t += " (first part)";
  else if (e.part === "continue") t += " (next part)";
  else if (e.part === "rest" && it.type !== "read") t += " (finish it)";
  return t;
}
function tick(idx) {
  const e = S.today.entries[idx]; if (!e || e.done) return;
  const it = BYID[e.id], f = factors();
  e.before = P.applyEntry(S.progress, ITEMS, e, f[it.type] || 1) || 0;
  e.done = true; e.doneAt = Date.now();
  // learn your pace for this type of work from the stopwatch
  const studied = timerStudySinceTick();
  const base = e.mins / (f[it.type] || 1);
  if (studied > 5 * 60000 && base >= 10) {
    const ratio = (studied / 60000) / base;
    if (ratio > 0.3 && ratio < 6) { const k = it.type in DEFAULT_FACTOR ? it.type : "read"; S.samples[k] = (S.samples[k] || []).concat(ratio).slice(-30); }
  }
  resetTickClock();
  S.lastStudied[it.module] = todayISO();
  S.log.push({ id: e.id, t: Date.now(), d: todayISO(), m: it.module }); S.log = S.log.slice(-4000);
  checkBadges(); invalidate(); save(); render();
  const left = S.today.entries.filter(x => !x.done).length;
  toast(left ? `Nice. ${left} to go.` : "Today's list is done. Well done!");
}
function untick(idx) {
  const e = S.today.entries[idx]; if (!e || !e.done) return;
  if (e.before != null && e.before > 0) S.progress[e.id] = e.before; else delete S.progress[e.id];
  e.done = false; const i = S.log.map(x => x.id).lastIndexOf(e.id); if (i >= 0) S.log.splice(i, 1);
  invalidate(); save(); render();
}
function doNext() {
  const T = S.today; const m = T.module || pickModule();
  const e = P.nextEntry(ITEMS, engineState(), m, T.entries.filter(x => !x.done));
  if (!e) { toast("Nothing left in this module."); return; }
  if (T.entries.some(x => x.id === e.id && x.pFrom === e.pFrom && !x.done)) { toast("That's already on today's list."); return; }
  T.module = m; T.kind = "work"; T.entries.push(Object.assign(e, { done: false })); invalidate(); save(); render();
}
function pickModule() {
  const d = P.plan(ITEMS, engineState(), todayISO(), planOpts({ maxDays: 1, settings: Object.assign({}, S.settings, { offDays: [], extraOff: [], skipDates: [] }) }))[0];
  return (d && d.module) || "MST374";
}

/* ---------------- stopwatch & pomodoro ---------------- */
function dayLog(d) { return S.daylog[d] = S.daylog[d] || { study: 0, brk: 0, breaks: 0 }; }
function closeSegment() {
  const T = S.timer, now = Date.now();
  if (T.mode === "study") { dayLog(P.toISO(new Date(T.since))).study += now - T.since; T.sinceTick += now - T.since; }
  if (T.mode === "break") dayLog(P.toISO(new Date(T.since))).brk += now - T.since;
  T.since = now;
}
function timerStudySinceTick() { const T = S.timer; return T.sinceTick + (T.mode === "study" ? Date.now() - T.since : 0); }
function resetTickClock() { const T = S.timer; if (T.mode === "study") { closeSegment(); } T.sinceTick = 0; }
function startStudy() { closeSegment(); S.timer.mode = "study"; S.timer.since = Date.now(); S.timer.breakEnd = 0; save(); render(); }
function startBreak() { closeSegment(); S.timer.mode = "break"; S.timer.since = Date.now(); S.timer.breakEnd = Date.now() + (S.timer.breakMin || 10) * 60000; dayLog(todayISO()).breaks++; S.timer.pomo = null; save(); render(); }
function stopTimer() { closeSegment(); S.timer.mode = "idle"; S.timer.breakEnd = 0; S.timer.pomo = null; save(); render(); }
function startPomodoro() { closeSegment(); S.timer.mode = "study"; S.timer.since = Date.now(); S.timer.pomo = { phase: "work", end: Date.now() + S.pomo.work * 60000, len: S.pomo.work * 60000 }; save(); render(); }
function todayStudied() { const l = dayLog(todayISO()); return l.study + (S.timer.mode === "study" && P.toISO(new Date(S.timer.since)) === todayISO() ? Date.now() - S.timer.since : 0); }
function todayBreaks() { const l = dayLog(todayISO()); return l.brk + (S.timer.mode === "break" ? Date.now() - S.timer.since : 0); }
let audioCtx = null;
function chime() {
  try {
    audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
    [660, 880, 990].forEach((f, i) => { const o = audioCtx.createOscillator(), g = audioCtx.createGain(); o.frequency.value = f; o.type = "sine";
      g.gain.setValueAtTime(0.0001, audioCtx.currentTime + i * 0.25); g.gain.exponentialRampToValueAtTime(0.25, audioCtx.currentTime + i * 0.25 + 0.03); g.gain.exponentialRampToValueAtTime(0.0001, audioCtx.currentTime + i * 0.25 + 0.6);
      o.connect(g).connect(audioCtx.destination); o.start(audioCtx.currentTime + i * 0.25); o.stop(audioCtx.currentTime + i * 0.25 + 0.7); });
  } catch (e) { /* no sound */ }
}
function timerLoop() {
  const T = S.timer, now = Date.now();
  if (T.pomo && T.pomo.phase === "work" && now >= T.pomo.end) {
    closeSegment(); T.mode = "break"; T.since = now; dayLog(todayISO()).breaks++;
    T.pomo = { phase: "break", end: now + S.pomo.brk * 60000, len: S.pomo.brk * 60000 }; save(); if (tab === "timer" || tab === "today") render();
  } else if (T.mode === "break" && ((T.pomo && now >= T.pomo.end) || (!T.pomo && T.breakEnd && now >= T.breakEnd))) {
    chime(); T.breakEnd = 0;
    if (T.pomo) { closeSegment(); T.mode = "idle"; T.pomo = null; }
    save(); toast("Break's over. Back to it when you're ready."); if (tab === "timer" || tab === "today") render();
  }
  const c = $("#clock"); if (c) c.textContent = clockFmt(T.mode === "idle" ? 0 : now - T.since);
  const st = $("#studied"); if (st) st.textContent = ownTime(todayStudied());
  const bk = $("#breaks"); if (bk) bk.textContent = ownTime(todayBreaks());
  const pr = $("#pomoRing"); if (pr && T.pomo) { const left = Math.max(0, T.pomo.end - now); pr.setAttribute("stroke-dasharray", `${(left / T.pomo.len * 471).toFixed(1)} 471`); const pt = $("#pomoTime"); if (pt) pt.textContent = clockFmt(left).slice(3); }
}

/* ---------------- streaks, badges ---------------- */
function studiedOn(d) { return S.log.some(x => x.d === d) || (S.daylog[d] && S.daylog[d].study >= 10 * 60000); }
function streak() {
  let d = todayISO(), n = 0, guard = 0;
  if (!studiedOn(d)) d = P.addDays(d, -1);
  while (guard++ < 800) {
    if (studiedOn(d)) n++;
    else if (P.cap(d, S.settings) !== 0) break;
    d = P.addDays(d, -1);
  }
  return n;
}
function bestStreak() {
  const days = Array.from(new Set(S.log.map(x => x.d).concat(Object.keys(S.daylog).filter(k => S.daylog[k].study >= 600000)))).sort();
  if (!days.length) return 0;
  let best = 0, cur = 0, d = days[0], end = todayISO(), g = 0;
  while (d <= end && g++ < 1500) { if (studiedOn(d)) { cur++; best = Math.max(best, cur); } else if (P.cap(d, S.settings) !== 0) cur = 0; d = P.addDays(d, 1); }
  return best;
}
const totalStudyMs = () => Object.values(S.daylog).reduce((a, x) => a + x.study, 0) + (S.timer.mode === "study" ? Date.now() - S.timer.since : 0);
const BADGES = [
  { id: "first", name: "First tick", why: "Ticked your first item", test: () => S.log.length >= 1, col: "var(--mint)" },
  { id: "s3", name: "3-day streak", why: "Studied 3 days running", test: () => bestStreak() >= 3, col: "var(--butter)" },
  { id: "s7", name: "7-day streak", why: "A full week of showing up", test: () => bestStreak() >= 7, col: "var(--apricot)" },
  { id: "s14", name: "14-day streak", why: "Two weeks without a miss", test: () => bestStreak() >= 14, col: "var(--sky)" },
  { id: "s30", name: "30-day streak", why: "A month of consistency", test: () => bestStreak() >= 30, col: "var(--rose)" },
  { id: "i10", name: "10 items", why: "Ticked 10 items", test: () => S.log.length >= 10, col: "var(--mint)" },
  { id: "i50", name: "50 items", why: "Ticked 50 items", test: () => S.log.length >= 50, col: "var(--butter)" },
  { id: "i100", name: "100 items", why: "Ticked 100 items", test: () => S.log.length >= 100, col: "var(--sky)" },
  { id: "i250", name: "250 items", why: "Ticked 250 items", test: () => S.log.length >= 250, col: "var(--apricot)" },
  { id: "h10", name: "10 hours", why: "10 hours on the stopwatch", test: () => totalStudyMs() >= 36e6, col: "var(--mint)" },
  { id: "h50", name: "50 hours", why: "50 hours on the stopwatch", test: () => totalStudyMs() >= 18e7, col: "var(--butter)" },
  { id: "h100", name: "100 hours", why: "100 hours on the stopwatch", test: () => totalStudyMs() >= 36e7, col: "var(--rose)" },
  { id: "full", name: "Full list", why: "Finished a whole day's list", test: () => S.today && S.today.entries.length > 0 && S.today.entries.every(e => e.done), col: "var(--sky)" },
  { id: "tma1", name: "First TMA in", why: "Submitted a TMA", test: () => deadlines().some(d => submitted(d.module + "|" + d.tma)), col: "var(--apricot)" },
  { id: "tma5", name: "Five TMAs in", why: "Submitted five TMAs", test: () => deadlines().filter(d => submitted(d.module + "|" + d.tma)).length >= 5, col: "var(--mint)" }
];
function checkBadges() {
  for (const b of BADGES) if (!S.badges[b.id] && b.test()) { S.badges[b.id] = todayISO(); setTimeout(() => toast(`New badge: ${b.name}`), 900); }
}

/* ---------------- progress maths (minutes are used inside, never shown) ---------------- */
function pctOf(list) {
  const skip = new Set(skipList());
  const xs = list.filter(i => i.type !== "marker" && !skip.has(i.id));
  const tot = xs.reduce((a, i) => a + (i.minutes || 0), 0), dn = xs.reduce((a, i) => a + (i.minutes || 0) * Math.min(1, S.progress[i.id] || 0), 0);
  return tot ? Math.round(dn / tot * 100) : 0;
}
const modPct = m => pctOf(ITEMS.filter(i => i.module === m));
function nextTMA(m) {
  const list = ITEMS.filter(i => i.module === m);
  return list.find(i => i.finish && !submitted(m + "|" + i.tma) && !(S.skippedTMAs || {})[m + "|" + i.tma]);
}
function tmaSegment(m, tma) {
  const list = ITEMS.filter(i => i.module === m); let prev = -1, end = -1;
  for (let i = 0; i < list.length; i++) if (list[i].finish) { if (list[i].tma === tma) { end = i; break; } prev = i; }
  return end < 0 ? [] : list.slice(prev + 1, end + 1);
}

/* ---------------- grades (Route 1) ---------------- */
const FIXED = [
  { code: "MST368", level: 3, credits: 30, grade: 3 }, { code: "MST326", level: 3, credits: 30, grade: 4 },
  { code: "MST224", level: 2, credits: 30, grade: 1 }, { code: "M208", level: 2, credits: 60, grade: 3 }
];
const gradeOf = s => s == null || isNaN(s) ? null : s >= 85 ? 1 : s >= 70 ? 2 : s >= 55 ? 3 : s >= 40 ? 4 : 0;
const GNAME = { 1: "Distinction", 2: "Grade 2", 3: "Grade 3", 4: "Grade 4", 0: "Fail" };
function classify(gMST, gM348, gM248) {
  if (!gMST || !gM348 || !gM248) return { cls: "Not passed yet", pts: null };
  const pts = FIXED.reduce((a, m) => a + m.credits * m.grade * (m.level === 3 ? 2 : 1), 0) + 60 * gMST + 60 * gM348 + 30 * gM248;
  const l3 = [3, 4, gMST, gM348];
  const l3at = g => l3.filter(x => x <= g).length * 30;
  let cls;
  if (pts <= 630) cls = "First";
  else if (pts <= 690 && l3at(1) >= 60) cls = "First";
  else if (pts <= 900) cls = "2:1";
  else if (pts <= 960 && l3at(2) >= 60) cls = "2:1";
  else if (pts <= 1170) cls = "2:2";
  else if (pts <= 1230 && l3at(3) >= 60) cls = "2:2";
  else cls = "Third";
  return { cls, pts };
}
const sc = k => { const v = S.scores[k]; return v === "" || v == null ? null : +v; };
function mstOS(fill) { const w = { "TMA 01": 15, "TMA 02": 25, "TMA 03": 30, "TMA 04": 30 }; let tot = 0; for (const t in w) { const v = sc("MST374|" + t); tot += w[t] * (v == null ? fill : v) / 100; } return tot; }
function mstNeed(target) {
  const w = { "TMA 01": 15, "TMA 02": 25, "TMA 03": 30, "TMA 04": 30 }; let got = 0, rem = 0;
  for (const t in w) { const v = sc("MST374|" + t); if (v == null) rem += w[t]; else got += w[t] * v / 100; }
  return rem ? Math.max(0, (target - got) / rem * 100) : null;
}
function m248OS(fillT6, fillEx) { const t6 = sc("M248|TMA 06"), ex = sc("M248|Exam"); return 0.2 * (t6 == null ? fillT6 : t6) + 0.8 * (ex == null ? fillEx : ex); }
function thirtyCount(m, tmas) { return tmas.filter(t => (sc(m + "|" + t) || 0) >= 30).length; }

/* ---------------- icons ---------------- */
const ICON = {
  today: '<path d="M3 12l9-8 9 8"/><path d="M5 10v10h14V10"/>', timer: '<circle cx="12" cy="13" r="8"/><path d="M12 9v4l2.5 2.5"/><path d="M9 2h6"/>',
  progress: '<path d="M4 20V10"/><path d="M10 20V4"/><path d="M16 20v-7"/><path d="M22 20H2"/>', calendar: '<rect x="3" y="5" width="18" height="16" rx="3"/><path d="M3 10h18M8 3v4M16 3v4"/>',
  deadlines: '<path d="M12 22a9 9 0 1 0 0-18 9 9 0 0 0 0 18z"/><path d="M12 8v5l3 2"/><path d="M5 3L2 6M19 3l3 3"/>', grades: '<path d="M2 9l10-5 10 5-10 5-10-5z"/><path d="M6 11v5c0 1.5 3 3 6 3s6-1.5 6-3v-5"/>',
  planner: '<path d="M12 3l2.2 5.3L20 9l-4.4 3.8L17 19l-5-3-5 3 1.4-6.2L4 9l5.8-.7z"/>', resources: '<path d="M4 4h6a2 2 0 0 1 2 2v14a2 2 0 0 0-2-2H4z"/><path d="M20 4h-6a2 2 0 0 0-2 2v14a2 2 0 0 1 2-2h6z"/>',
  review: '<path d="M4 19h16"/><path d="M6 15l4-4 3 3 5-6"/>', badges: '<circle cx="12" cy="9" r="6"/><path d="M8.5 14l-1.5 8 5-3 5 3-1.5-8"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M4.9 19.1L7 17M17 7l2.1-2.1"/>',
  flame: '<path d="M12 3c1 3 5 5 5 10a5 5 0 0 1-10 0c0-3 2-4 2-7 1.5 1 2.5 2 3 3 .5-2 0-4 0-6z"/>', play: '<path d="M7 4l13 8-13 8z"/>', pause: '<path d="M7 4h3v16H7zM14 4h3v16h-3z"/>',
  coffee: '<path d="M4 8h13v6a5 5 0 0 1-5 5H9a5 5 0 0 1-5-5z"/><path d="M17 10h2a2 2 0 0 1 0 4h-2"/><path d="M8 2v3M12 2v3"/>', check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  spark: '<path d="M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5L18 18M6 18l2.5-2.5M15.5 8.5L18 6"/>', book: '<path d="M4 4h6a2 2 0 0 1 2 2v14a2 2 0 0 0-2-2H4z"/><path d="M20 4h-6a2 2 0 0 0-2 2v14a2 2 0 0 1 2-2h6z"/>',
  code: '<path d="M8 8l-4 4 4 4M16 8l4 4-4 4M14 4l-4 16"/>', pen: '<path d="M4 20l4-1 11-11-3-3L5 16z"/>', target: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1"/>',
  folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>', link: '<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>',
  moon: '<path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z"/>', sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>'
};
const ic = (n, s = 18, col = "currentColor", w = 2) => `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="${col}" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON[n] || ""}</svg>`;
function ring(pct, size, stroke, col, label, inner) {
  const r = (size - stroke) / 2, c = 2 * Math.PI * r, d = c * Math.max(0, Math.min(100, pct)) / 100;
  return `<svg width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" role="img" aria-label="${esc(label)}"><circle cx="${size / 2}" cy="${size / 2}" r="${r}" fill="none" stroke="var(--line)" stroke-width="${stroke}"/><circle cx="${size / 2}" cy="${size / 2}" r="${r}" fill="none" stroke="${col}" stroke-width="${stroke}" stroke-linecap="round" stroke-dasharray="${d.toFixed(1)} ${c.toFixed(1)}" transform="rotate(-90 ${size / 2} ${size / 2})"/><text x="50%" y="50%" dy=".35em" text-anchor="middle" font-size="${Math.round(size / 4.6)}" font-weight="800" fill="var(--ink)" font-family="Manrope">${inner == null ? pct + "%" : esc(inner)}</text></svg>`;
}
const bar = (pct, col) => `<div class="bar" role="progressbar" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100"><span style="width:${pct}%;background:${col || "var(--acc)"}"></span></div>`;
const typeIcon = it => it.type === "read" ? "book" : it.type === "computer" ? "code" : it.finish ? "target" : "pen";

/* ---------------- shell ---------------- */
const TABS = [["today", "Today"], ["timer", "Timer"], ["progress", "Progress"], ["calendar", "Calendar"], ["deadlines", "Deadlines"], ["grades", "Grades"], ["planner", "Ask the planner"], ["resources", "Resources"], ["review", "Weekly review"], ["badges", "Badges"], ["settings", "Settings"]];
let tab = "today";
function renderSide() {
  $("#side").innerHTML = `<div class="brand"><span class="logo">${ic("book", 20, "#fff")}</span>Study</div>
    ${TABS.map(([k, l]) => `<button type="button" class="nav" data-tab="${k}" aria-current="${tab === k ? "page" : "false"}">${ic(k === "calendar" ? "calendar" : k, 18)}${l}</button>`).join("")}
    <div class="mods"><div class="lbl">Modules</div>${MODS.map(m => { const p = modPct(m); return `<div style="display:flex;flex-direction:column;gap:6px"><div class="row small" style="justify-content:space-between"><strong>${m}</strong><span class="muted">${p}%</span></div>${bar(p, `var(--${m})`)}</div>`; }).join("")}</div>`;
  $$("#side [data-tab]").forEach(b => b.addEventListener("click", () => go(b.dataset.tab)));
}
function go(t) { tab = t; render(); window.scrollTo(0, 0); }
function render() {
  document.documentElement.dataset.theme = S.night ? "night" : "light";
  $("#night").setAttribute("aria-pressed", S.night); $("#night").innerHTML = S.night ? `${ic("sun", 16)}Day mode` : `${ic("moon", 16)}Night mode`;
  renderSide();
  ({ today: renderToday, timer: renderTimer, progress: renderProgress, calendar: renderCalendar, deadlines: renderDeadlines, grades: renderGrades, planner: renderPlanner, resources: renderResources, review: renderReview, badges: renderBadges, settings: renderSettings })[tab]();
  timerLoop();
}
let toastT = 0;
function toast(msg) { const t = $("#toast"); t.textContent = msg; t.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => { t.hidden = true; }, 2600); }
const quoteFor = iso => PLAN.quotes[Math.abs(P.daysBetween("2026-01-01", iso)) % PLAN.quotes.length];

/* ---------------- Today ---------------- */
function renderToday() {
  ensureToday();
  const T = S.today, v = $("#view"), fut = futurePlan(), fin = finishDates(fut);
  const done = T.entries.filter(e => e.done).length, tot = T.entries.length;
  const minsTot = T.entries.reduce((a, e) => a + e.mins, 0), minsDone = T.entries.filter(e => e.done).reduce((a, e) => a + e.mins, 0);
  const pct = minsTot ? Math.round(minsDone / minsTot * 100) : 0;
  const next = deadlines().filter(d => !submitted(d.module + "|" + d.tma) && d.cutoff >= todayISO())[0];
  const nextPct = next ? pctOf(tmaSegment(next.module, next.tma)) : 0;
  const daysTo = next ? P.daysBetween(todayISO(), next.cutoff) : 0;
  const q = quoteFor(T.date), st = streak();
  const dots = Array.from({ length: 7 }, (_, i) => { const d = P.addDays(todayISO(), i - 6); const off = P.cap(d, S.settings) === 0 && !studiedOn(d); return `<span title="${nice(d)}" style="width:14px;height:14px;border-radius:5px;background:${studiedOn(d) ? "var(--warn)" : off ? "transparent" : "var(--card)"};${off ? "border:1.5px dashed var(--muted)" : ""}"></span>`; }).join("");
  const r1 = [["MST374", "70+", Math.min(100, Math.round(modPct("MST374")))], ["M348", "70+", modPct("M348")], ["M248", "55+", modPct("M248")]];
  const backupDue = !S.lastBackup || Date.now() - S.lastBackup > 7 * 864e5;
  const sunday = new Date().getDay() === 0;
  let html = `<div class="row" style="justify-content:space-between;align-items:flex-end">
      <div style="display:flex;flex-direction:column;gap:8px"><h1>${nice(T.date, { weekday: "long", day: "numeric", month: "long" })}</h1>
      <div class="chips">${T.module ? `<span class="chip ${T.module}">${T.module} day</span>` : `<span class="chip">${T.kind === "off" ? "Day off" : T.kind === "free" ? "Free day" : "All done"}</span>`}<span class="chip">${done} of ${tot} ticked</span></div></div>
      <div class="row"><button class="btn" data-go="planner">${ic("planner", 16)}Ask the planner</button><button class="btn pri" id="t-timer">${ic(S.timer.mode === "study" ? "pause" : "play", 14)}${S.timer.mode === "study" ? "Stopwatch running" : "Start stopwatch"}</button></div></div>`;
  if (backupDue) html += `<div class="banner"><span><strong>Weekly backup.</strong> Save a copy of your progress so nothing gets lost.</span><button class="btn pri" id="t-backup">Back up now</button></div>`;
  if (sunday) html += `<div class="banner" style="background:var(--sky)"><span><strong>It's Sunday.</strong> Your weekly review is ready.</span><button class="btn pri" data-go="review">See this week</button></div>`;
  html += `<div class="grid g4">
    <section class="tile" style="background:var(--mint)">${ring(pct, 76, 9, "var(--pri)", `Today ${pct}% done`)}<div><div class="small muted">Today</div><div class="big">${done} / ${tot}</div><div class="small muted">items ticked</div></div></section>
    <section class="tile" style="background:var(--apricot)"><span style="width:50px;height:50px;border-radius:16px;background:var(--card);display:flex;align-items:center;justify-content:center">${ic("flame", 26, "var(--warn)")}</span><div style="display:flex;flex-direction:column;gap:6px"><div class="small muted">Study streak</div><div class="big">${st} day${st === 1 ? "" : "s"}</div><div style="display:flex;gap:4px">${dots}</div></div></section>
    <section class="tile" style="background:var(--butter)"><div style="display:flex;flex-direction:column;gap:5px;width:100%">${next ? `<div class="small muted">Next deadline · ${next.module} ${esc(next.tma)}</div><div class="big">${daysTo === 0 ? "Today" : daysTo + " day" + (daysTo === 1 ? "" : "s")}</div>${bar(nextPct, "var(--ink)")}<div class="small muted">${nice(next.cutoff)} · ${nextPct}% done</div>` : `<div class="big">No deadlines</div>`}</div></section>
    <section class="tile" style="background:var(--sky)"><div style="display:flex;flex-direction:column;gap:6px;width:100%"><div class="row small" style="justify-content:space-between"><span class="muted">2:1 · Route 1</span><button class="btn line" style="min-height:30px;padding:4px 10px;font-size:12px" data-go="grades">Grades</button></div>${r1.map(([m, need, p]) => `<div class="row small" style="gap:8px;flex-wrap:nowrap"><strong style="width:54px">${m}</strong><div style="flex:1">${bar(p, `var(--${m})`)}</div><span class="muted" style="width:30px;text-align:right">${need}</span></div>`).join("")}</div></section>
  </div>`;
  // today list
  let list = "";
  if (T.entries.length) {
    list = slotLists(T.entries);
  } else {
    list = `<div class="big" style="font-size:20px">${T.kind === "off" ? "Rest today. It's part of the plan." : T.kind === "free" ? "Nothing due today." : "Everything planned is finished."}</div>`;
  }
  const dk = T.dayKind || "normal";
  html += `<div class="grid g2"><section class="card"><div class="row" style="justify-content:space-between"><h2>Today's work</h2>
      <div class="seg" role="group" aria-label="How much time today?">${[["light", "Light day"], ["normal", "Normal"], ["full", "Full day"]].map(([k, l]) => `<button type="button" data-day="${k}" aria-pressed="${dk === k}">${l}</button>`).join("")}</div></div>
      ${list}
      <div class="row"><button class="btn line" id="t-next">Do the next one</button>${T.kind !== "work" && !T.entries.length ? `<button class="btn" id="t-anyway">Study anyway</button>` : ""}</div></section>
    <div style="display:flex;flex-direction:column;gap:14px">${timerCard(true)}
      <section class="card" style="background:var(--butter)"><div class="lbl" style="display:flex;gap:8px;align-items:center">${ic("spark", 16, "var(--acc)")}Today's quote</div><blockquote style="margin:0;font-size:20px;line-height:1.4;font-weight:700">“${esc(q.q)}”</blockquote><div class="small muted">${esc(q.s)}</div></section></div></div>`;
  // module rings + deadlines
  html += `<div class="grid g3">${MODS.map(m => { const n = nextTMA(m); const seg = n ? tmaSegment(m, n.tma) : []; const p2 = pctOf(seg); const f = n && fin[m + "|" + n.tma];
      const status = !n ? `<span class="ok">All done</span>` : !f ? `<span class="warnc">Not in the plan yet</span>` : f <= n.target ? `<span class="ok">On track</span>` : f <= n.cutoff ? `<span class="warnc">Tight</span>` : `<span class="badc">At risk: ask for an extension</span>`;
      return `<section class="card"><div class="row" style="justify-content:space-between"><span class="chip ${m}">${m}</span><span class="small">${status}</span></div><div class="row" style="gap:16px;flex-wrap:nowrap">${ring(modPct(m), 84, 10, `var(--${m})`, `${m} ${modPct(m)}% of the module`)}<div style="flex:1;display:flex;flex-direction:column;gap:6px"><div class="small muted">Whole module</div>${n ? `<div class="small"><strong>${esc(n.tma)}</strong> · ${p2}%</div>${bar(p2, `var(--${m})`)}<div class="small muted">Cut-off ${nice(n.cutoff)}</div>` : ""}</div></div></section>`; }).join("")}</div>`;
  v.innerHTML = html;
  bindToday();
}
function slotLists(entries) {
  const tot = entries.reduce((a, e) => a + e.mins, 0);
  const rows = (a, b) => `<ul class="items">${entries.slice(a, b).map((e, k) => itemRow(e, a + k)).join("")}</ul>`;
  if (tot < 300 || entries.length < 2) return rows(0, entries.length);
  let run = 0, cut = entries.length - 1;
  for (let i = 0; i < entries.length; i++) { const before = run; run += entries[i].mins; if (run >= tot / 2) { cut = (run - tot / 2 <= tot / 2 - before || i === 0) ? i + 1 : i; break; } }
  cut = Math.min(Math.max(cut, 1), entries.length - 1);
  const head = (n, a, b) => { const es = entries.slice(a, b), d = es.filter(e => e.done).length; return `<div class="row" style="justify-content:space-between"><span class="lbl">Slot ${n}</span><span class="small muted">${d === es.length ? "Done ✓" : `${d} of ${es.length}`}</span></div>`; };
  return head(1, 0, cut) + rows(0, cut) + head(2, cut, entries.length) + rows(cut, entries.length);
}
function itemRow(e, i) {
  const it = BYID[e.id]; const tags = [];
  if (it.type === "tma" && !it.finish && it.marks) tags.push(`<span class="tag">${it.marks} marks</span>`);
  if (it.revision) tags.push(`<span class="tag sky">revision</span>`);
  if (it.placeholder) tags.push(`<span class="tag rose">not released yet</span>`);
  if (e.extra) tags.push(`<span class="tag mint">extra</span>`);
  let sub = it.detail || (it.type === "computer" ? (it.module === "M248" ? "Computer activity" : "Open it in Jupyter") : it.type === "read" ? "Reading" : "");
  if (it.finish) sub = `Cut-off ${nice(it.cutoff)}`;
  return `<li class="${e.done ? "done" : ""}"><button type="button" class="tick" data-tick="${i}" aria-pressed="${!!e.done}" aria-label="${e.done ? "Untick" : "Tick"} ${esc(entryLabel(e))}">${ic("check", 18, "currentColor", 3)}</button>
    <button type="button" class="item-main" data-open="${i}"><span class="item-title">${esc(entryLabel(e))}${tags.join("")}</span><span class="item-sub">${esc(sub)}</span></button>
    <span style="color:var(--muted)">${ic(typeIcon(it), 18)}</span></li>`;
}
function bindToday() {
  $$("[data-tick]").forEach(b => b.addEventListener("click", () => { const i = +b.dataset.tick; S.today.entries[i].done ? untick(i) : tick(i); }));
  $$("[data-open]").forEach(b => b.addEventListener("click", () => openEntry(S.today.entries[+b.dataset.open], +b.dataset.open)));
  $$("[data-day]").forEach(b => b.addEventListener("click", () => setDayLength(b.dataset.day)));
  $$("[data-go]").forEach(b => b.addEventListener("click", () => go(b.dataset.go)));
  const n = $("#t-next"); if (n) n.addEventListener("click", doNext);
  const a = $("#t-anyway"); if (a) a.addEventListener("click", () => { S.today.module = pickModule(); S.today.kind = "work"; doNext(); });
  const bk = $("#t-backup"); if (bk) bk.addEventListener("click", backup);
  const tt = $("#t-timer"); if (tt) tt.addEventListener("click", () => S.timer.mode === "study" ? go("timer") : startStudy());
  bindTimerButtons();
}

/* ---------------- Timer ---------------- */
function timerCard(compact) {
  const T = S.timer;
  const label = T.pomo ? (T.pomo.phase === "work" ? "Pomodoro · focus" : "Pomodoro · break") : T.mode === "study" ? "Stopwatch · studying" : T.mode === "break" ? "Stopwatch · on a break" : "Stopwatch";
  const btns = T.mode === "idle" ? `<button class="btn" style="background:var(--card);color:var(--ink)" data-tm="study">${ic("play", 14)}Start</button><button class="btn line" style="color:#fff;border-color:rgba(255,255,255,.45)" data-tm="pomo">${ic("timer", 16, "#fff")}Pomodoro</button>`
    : T.mode === "study" ? `<button class="btn" style="background:var(--card);color:var(--ink)" data-tm="stop">${ic("pause", 14)}Stop</button><button class="btn line" style="color:#fff;border-color:rgba(255,255,255,.45)" data-tm="break">${ic("coffee", 16, "#fff")}Take a break</button>`
    : `<button class="btn" style="background:var(--card);color:var(--ink)" data-tm="study">${ic("play", 14)}Back to work</button><button class="btn line" style="color:#fff;border-color:rgba(255,255,255,.45)" data-tm="stop">Stop</button>`;
  return `<section class="card" style="background:var(--timerbg);color:#fff">
    <div class="row" style="justify-content:space-between"><span class="small" style="font-weight:700">${label}</span>${ic("timer", 18, "#fff")}</div>
    <div class="clock" id="clock" style="${compact ? "font-size:48px" : ""}">00:00:00</div>
    <div class="grid" style="grid-template-columns:repeat(2,minmax(0,1fr));gap:10px"><div style="padding:10px 12px;border-radius:14px;background:rgba(255,255,255,.14)"><div class="small" style="opacity:.85">Studied today</div><div style="font-size:18px;font-weight:800" id="studied">0m</div></div><div style="padding:10px 12px;border-radius:14px;background:rgba(255,255,255,.14)"><div class="small" style="opacity:.85">Breaks · ${dayLog(todayISO()).breaks}</div><div style="font-size:18px;font-weight:800" id="breaks">0m</div></div></div>
    <div class="row">${btns}</div></section>`;
}
function bindTimerButtons() {
  $$("[data-tm]").forEach(b => b.addEventListener("click", () => {
    const k = b.dataset.tm; if (audioCtx == null) { try { audioCtx = new (window.AudioContext || window.webkitAudioContext)(); } catch (e) { /* */ } }
    if (k === "study") startStudy(); else if (k === "stop") stopTimer(); else if (k === "break") startBreak(); else if (k === "pomo") startPomodoro();
  }));
}
function renderTimer() {
  const T = S.timer, wk = weekDays();
  const weekMs = wk.map(d => (S.daylog[d] ? S.daylog[d].study : 0) + (d === todayISO() && S.timer.mode === "study" ? Date.now() - S.timer.since : 0));
  const maxMs = Math.max(1, ...weekMs);
  $("#view").innerHTML = `<h1>Timer</h1>
  <div class="grid g2">${timerCard(false)}
    <section class="card"><h2>Pomodoro</h2>
      <div class="row" style="gap:20px;flex-wrap:nowrap"><svg width="170" height="170" viewBox="0 0 170 170" role="img" aria-label="Pomodoro ring"><circle cx="85" cy="85" r="75" fill="none" stroke="var(--line)" stroke-width="12"/><circle id="pomoRing" cx="85" cy="85" r="75" fill="none" stroke="${T.pomo && T.pomo.phase === "break" ? "var(--warn)" : "var(--acc)"}" stroke-width="12" stroke-linecap="round" stroke-dasharray="${T.pomo ? 471 : 0} 471" transform="rotate(-90 85 85)"/><text id="pomoTime" x="85" y="85" dy=".35em" text-anchor="middle" font-size="30" font-weight="800" fill="var(--ink)" font-family="Manrope">${T.pomo ? "" : String(S.pomo.work).padStart(2, "0") + ":00"}</text></svg>
      <div style="display:flex;flex-direction:column;gap:10px"><div class="small muted">${T.pomo ? (T.pomo.phase === "work" ? "Focus. The break starts by itself." : "Break. A chime plays when it ends.") : "Focus, then a short break. A chime plays when the break ends."}</div>
        <div class="row"><label class="f">Focus (min)<input class="in" type="number" min="5" max="90" id="p-work" value="${S.pomo.work}" style="width:90px"></label><label class="f">Break (min)<input class="in" type="number" min="1" max="30" id="p-brk" value="${S.pomo.brk}" style="width:90px"></label></div>
        <div class="row">${T.pomo ? `<button class="btn" data-tm="stop">Stop</button>` : `<button class="btn acc" data-tm="pomo">${ic("play", 14, "currentColor")}Start Pomodoro</button>`}</div></div></div>
      <label class="f">Stopwatch break chime after (min)<input class="in" type="number" min="1" max="60" id="p-bm" value="${S.timer.breakMin || 10}" style="width:110px"></label>
    </section></div>
  <section class="card"><div class="row" style="justify-content:space-between"><h2>Your study this week</h2><span class="small muted">From the stopwatch</span></div>
    <div style="display:flex;gap:10px;align-items:flex-end;height:180px">${wk.map((d, i) => `<div style="flex:1;display:flex;flex-direction:column;align-items:center;gap:6px;height:100%;justify-content:flex-end"><span class="small" style="font-weight:700">${weekMs[i] ? ownTime(weekMs[i]) : ""}</span><div style="width:100%;max-width:48px;height:${Math.max(4, weekMs[i] / maxMs * 120)}px;border-radius:12px;background:${d === todayISO() ? "var(--acc)" : "var(--sky)"}"></div><span class="small muted">${nice(d, { weekday: "short" })}</span></div>`).join("")}</div></section>`;
  bindTimerButtons();
  $("#p-work").addEventListener("change", e => { S.pomo.work = Math.max(5, Math.min(90, +e.target.value || 25)); save(); });
  $("#p-brk").addEventListener("change", e => { S.pomo.brk = Math.max(1, Math.min(30, +e.target.value || 5)); save(); });
  $("#p-bm").addEventListener("change", e => { S.timer.breakMin = Math.max(1, Math.min(60, +e.target.value || 10)); save(); });
}
function weekDays(offset) { const t = P.addDays(todayISO(), (offset || 0) * 7); const wd = (P.fromISO(t).getDay() + 6) % 7; const mon = P.addDays(t, -wd); return Array.from({ length: 7 }, (_, i) => P.addDays(mon, i)); }

/* ---------------- Progress ---------------- */
function renderProgress() {
  const unitsOf = m => { const u = []; ITEMS.filter(i => i.module === m && i.unit && i.type !== "marker").forEach(i => { if (!u.includes(i.unit)) u.push(i.unit); }); return u; };
  const weeks = 16, end = todayISO(), endWd = (P.fromISO(end).getDay() + 6) % 7, start = P.addDays(end, -(weeks * 7 - 1) + (6 - endWd));
  const cells = []; for (let d = start, k = 0; k < weeks * 7; k++, d = P.addDays(d, 1)) {
    const ms = S.daylog[d] ? S.daylog[d].study : 0, ticks = S.log.filter(x => x.d === d).length;
    const lvl = d > end ? -1 : ms >= 4 * 36e5 || ticks >= 8 ? 3 : ms >= 2 * 36e5 || ticks >= 4 ? 2 : ms > 0 || ticks > 0 ? 1 : 0;
    cells.push(`<span title="${nice(d)}${ms ? " · " + ownTime(ms) : ""}${ticks ? " · " + ticks + " ticked" : ""}" style="background:${["var(--line)", "var(--mint)", "color-mix(in srgb, var(--acc) 55%, var(--mint))", "var(--acc)"][Math.max(0, lvl)]};${lvl < 0 ? "opacity:0" : ""}"></span>`);
  }
  const wk = weekDays(), weekTicks = S.log.filter(x => wk.includes(x.d)).length, daysStudied = wk.filter(studiedOn).length;
  const T = S.today || { entries: [] }; const tp = T.entries.length ? Math.round(T.entries.filter(e => e.done).length / T.entries.length * 100) : 0;
  $("#view").innerHTML = `<h1>Progress</h1>
  <div class="grid g4">
    <section class="tile" style="background:var(--mint)">${ring(tp, 76, 9, "var(--pri)", `Today ${tp}%`)}<div><div class="small muted">Today</div><div class="big">${tp}%</div></div></section>
    <section class="tile" style="background:var(--butter)">${ring(Math.round(daysStudied / 6 * 100), 76, 9, "var(--warn)", "Days studied this week", `${daysStudied}/6`)}<div><div class="small muted">This week</div><div class="big">${weekTicks}</div><div class="small muted">items ticked</div></div></section>
    <section class="tile" style="background:var(--apricot)"><span style="width:50px;height:50px;border-radius:16px;background:var(--card);display:flex;align-items:center;justify-content:center">${ic("flame", 26, "var(--warn)")}</span><div><div class="small muted">Streak · best ${bestStreak()}</div><div class="big">${streak()} days</div></div></section>
    <section class="tile" style="background:var(--sky)"><span style="width:50px;height:50px;border-radius:16px;background:var(--card);display:flex;align-items:center;justify-content:center">${ic("check", 26, "var(--acc)", 3)}</span><div><div class="small muted">Ticked so far</div><div class="big">${S.log.length}</div><div class="small muted">items</div></div></section>
  </div>
  <section class="card"><div class="row" style="justify-content:space-between"><h2>Study heatmap</h2><span class="small muted">Last ${weeks} weeks</span></div><div class="heat" style="grid-template-columns:repeat(${weeks},minmax(0,1fr))">${cells.join("")}</div>
    <div class="row small muted" style="justify-content:flex-end;gap:6px">Less <span style="width:12px;height:12px;border-radius:3px;background:var(--line)"></span><span style="width:12px;height:12px;border-radius:3px;background:var(--mint)"></span><span style="width:12px;height:12px;border-radius:3px;background:color-mix(in srgb, var(--acc) 55%, var(--mint))"></span><span style="width:12px;height:12px;border-radius:3px;background:var(--acc)"></span> More</div></section>
  ${MODS.map(m => {
    const units = unitsOf(m), tmas = deadlines().filter(d => d.module === m);
    const comp = ITEMS.filter(i => i.module === m && i.type === "computer"), compDone = comp.filter(i => isDone(i.id)).length;
    const read = ITEMS.filter(i => i.module === m && i.type === "read");
    return `<section class="card"><div class="row" style="justify-content:space-between"><div class="row"><span class="chip ${m}">${m}</span><h2>${MODNAME[m]}</h2></div><strong>${modPct(m)}%</strong></div>
      <div class="grid" style="grid-template-columns:repeat(auto-fit,minmax(130px,1fr));text-align:center">
        <div style="display:flex;flex-direction:column;align-items:center;gap:6px">${ring(modPct(m), 92, 10, `var(--${m})`, "Whole module")}<span class="small muted">Whole module</span></div>
        <div style="display:flex;flex-direction:column;align-items:center;gap:6px">${ring(pctOf(read), 92, 10, "var(--acc)", "Reading")}<span class="small muted">Reading</span></div>
        <div style="display:flex;flex-direction:column;align-items:center;gap:6px">${ring(comp.length ? Math.round(compDone / comp.length * 100) : 0, 92, 10, "var(--warn)", "Computer work", `${compDone}/${comp.length}`)}<span class="small muted">${m === "M248" ? "Computer book activities" : m === "M348" ? "Notebook activities" : "Computer sessions"}</span></div>
        ${tmas.map(d => { const seg = tmaSegment(m, d.tma); const p = submitted(m + "|" + d.tma) ? 100 : pctOf(seg); return `<div style="display:flex;flex-direction:column;align-items:center;gap:6px">${ring(p, 72, 8, p >= 100 ? "var(--acc)" : `var(--${m})`, d.tma)}<span class="small muted">${esc(d.tma)}${S.skippedTMAs[m + "|" + d.tma] ? " (skipped)" : ""}</span></div>`; }).join("")}
      </div>
      <div class="lbl">By unit</div>
      <div style="display:flex;gap:8px;align-items:flex-end;overflow-x:auto;padding-bottom:4px">${units.map(u => { const p = pctOf(ITEMS.filter(i => i.module === m && i.unit === u)); return `<div style="flex:1;min-width:38px;display:flex;flex-direction:column;align-items:center;gap:6px"><div style="width:100%;max-width:44px;height:110px;border-radius:12px;background:var(--line);display:flex;align-items:flex-end"><div style="width:100%;height:${Math.max(p, 3)}%;border-radius:12px;background:var(--${m})"></div></div><span class="small muted">${/^\d+$/.test(u) ? "U" + u : esc(u)}</span><span class="small" style="font-weight:800">${p}%</span></div>`; }).join("")}</div></section>`;
  }).join("")}`;
}

/* ---------------- Calendar ---------------- */
let calMonth = null;
function renderCalendar() {
  const t = todayISO(); calMonth = calMonth || t.slice(0, 7);
  const [y, mo] = calMonth.split("-").map(Number);
  const first = `${calMonth}-01`, wd = (P.fromISO(first).getDay() + 6) % 7, start = P.addDays(first, -wd);
  const fut = futurePlan(), byDate = Object.fromEntries(fut.map(d => [d.date, d]));
  const dls = deadlines();
  let cells = "";
  for (let k = 0; k < 42; k++) {
    const d = P.addDays(start, k), inMonth = d.slice(0, 7) === calMonth;
    let mod = null, note = "";
    if (d === t && S.today) { mod = S.today.module; note = S.today.kind === "off" ? "Day off" : ""; }
    else if (d > t) { const p = byDate[d]; if (p) { mod = p.module || null; note = p.off ? "Day off" : ""; } }
    else { const ms = Array.from(new Set(S.log.filter(x => x.d === d).map(x => x.m))); mod = ms[0] || null; note = ms.length ? "" : (P.cap(d, S.settings) === 0 ? "Day off" : ""); }
    const dd = dls.filter(x => x.cutoff === d).map(x => `<span class="dl">${x.module} ${esc(x.tma)}</span>`).join("");
    cells += `<div class="d ${d === t ? "today" : ""} ${inMonth ? "" : "out"}"><strong>${+d.slice(8)}</strong>${mod ? `<span class="chip ${mod}" style="font-size:11px;padding:2px 8px">${mod}</span>` : note ? `<span class="muted">${note}</span>` : ""}${dd}</div>`;
  }
  const label = new Date(y, mo - 1, 1).toLocaleDateString("en-GB", { month: "long", year: "numeric" });
  $("#view").innerHTML = `<div class="row" style="justify-content:space-between"><h1>${label}</h1><div class="row"><button class="btn" id="c-prev" aria-label="Previous month">‹</button><button class="btn" id="c-today">This month</button><button class="btn" id="c-next" aria-label="Next month">›</button></div></div>
  <section class="card"><div class="cal">${["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map(x => `<div class="lbl" style="text-align:center">${x}</div>`).join("")}${cells}</div>
  <div class="row small"><span class="chip MST374">MST374</span><span class="chip M348">M348</span><span class="chip M248">M248</span><span class="dl" style="padding:3px 8px;border-radius:8px;background:var(--rose);font-weight:700">Cut-off</span></div></section>`;
  const shift = n => { const d = new Date(y, mo - 1 + n, 1); calMonth = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`; renderCalendar(); };
  $("#c-prev").addEventListener("click", () => shift(-1)); $("#c-next").addEventListener("click", () => shift(1)); $("#c-today").addEventListener("click", () => { calMonth = null; renderCalendar(); });
}

/* ---------------- Deadlines & extensions ---------------- */
function renderDeadlines() {
  const fin = finishDates(futurePlan()), t = todayISO();
  const rows = deadlines().map(d => {
    const key = d.module + "|" + d.tma, sub = submitted(key), f = fin[key], left = P.daysBetween(t, d.cutoff);
    const skipped = S.skippedTMAs[key];
    const st = sub ? `<span class="ok">Submitted ✓</span>` : skipped ? `<span class="muted">Skipped</span>` : !f ? `<span class="warnc">Not planned</span>` : f <= d.target ? `<span class="ok">On track</span>` : f <= d.cutoff ? `<span class="warnc">Tight</span>` : `<span class="badc">At risk</span>`;
    const canMin = DEFAULT_MINMODE[key] != null;
    return `<tr><td><span class="chip ${d.module}">${d.module}</span></td><td><strong>${esc(d.tma)}</strong>${S.deadlines[key] ? ` <span class="tag mint">extended</span>` : ""}</td><td>${nice(d.cutoff)}</td><td>${sub || skipped ? "" : left < 0 ? "Passed" : left === 0 ? "Today" : left + " days"}</td><td>${st}</td>
      <td>${canMin ? `<label class="small" style="display:flex;gap:6px;align-items:center"><input type="checkbox" data-min="${esc(key)}" ${S.minMode[key] ? "checked" : ""}> Aim for 30% only</label>` : ""}</td>
      <td><button class="btn line" style="min-height:36px;padding:6px 12px" data-ext="${esc(key)}">Extension</button></td></tr>`;
  }).join("");
  const exts = S.extensions.slice().reverse();
  $("#view").innerHTML = `<h1>Deadlines</h1>
  <section class="card"><div class="tbox"><table><thead><tr><th>Module</th><th>Assignment</th><th>Cut-off</th><th>Left</th><th>Status</th><th>Effort</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>
  <p class="small muted" style="margin:0">"Aim for 30% only" is for TMAs that count 0% but need 30+ (all M348 TMAs, and M248 TMAs 02 to 05). The plan then picks the best-value questions to get you safely past 30 and saves the rest of the time for your EMA and exam.</p></section>
  <section class="card" id="extForm" hidden></section>
  <section class="card"><h2>Extension tracker</h2>${exts.length ? `<div class="tbox"><table><thead><tr><th>Assignment</th><th>Asked</th><th>Status</th><th>New cut-off</th><th>Note</th><th></th></tr></thead><tbody>${exts.map((x, i) => `<tr><td>${esc(x.key.replace("|", " "))}</td><td>${x.asked ? nice(x.asked) : ""}</td><td>${x.status === "granted" ? `<span class="ok">Granted</span>` : x.status === "refused" ? `<span class="badc">Refused</span>` : `<span class="warnc">Waiting</span>`}</td><td>${x.newDate ? nice(x.newDate) : ""}</td><td>${esc(x.note || "")}</td><td><button class="btn line" style="min-height:34px;padding:4px 10px" data-exedit="${S.extensions.length - 1 - i}">Edit</button></td></tr>`).join("")}</tbody></table></div>` : `<p class="muted" style="margin:0">No extensions logged yet. Use the Extension button next to any assignment.</p>`}</section>`;
  $$("[data-min]").forEach(c => c.addEventListener("change", () => { S.minMode[c.dataset.min] = c.checked ? 40 : 0; invalidate(); save(); renderDeadlines(); toast(c.checked ? "Plan trimmed to the best-value questions." : "Plan includes every question again."); }));
  $$("[data-ext]").forEach(b => b.addEventListener("click", () => extForm(b.dataset.ext)));
  $$("[data-exedit]").forEach(b => b.addEventListener("click", () => extForm(S.extensions[+b.dataset.exedit].key, +b.dataset.exedit)));
}
function extForm(key, idx) {
  const x = idx != null ? S.extensions[idx] : { key, asked: todayISO(), status: "waiting", newDate: "", note: "" };
  const d = deadlines().find(z => z.module + "|" + z.tma === key);
  const f = $("#extForm"); f.hidden = false;
  f.innerHTML = `<h2>Extension: ${esc(key.replace("|", " "))}</h2><div class="small muted">Current cut-off ${nice(d.cutoff)}${S.deadlines[key] ? ` · original ${nice(PLAN.deadlines.find(z => z.module + "|" + z.tma === key).cutoff)}` : ""}</div>
    <div class="row"><label class="f">Date asked<input class="in" type="date" id="x-asked" value="${x.asked || ""}"></label>
    <label class="f">Status<select class="in" id="x-status"><option value="waiting">Waiting</option><option value="granted">Granted</option><option value="refused">Refused</option></select></label>
    <label class="f">New cut-off<input class="in" type="date" id="x-date" value="${x.newDate || ""}"></label></div>
    <label class="f">Note<input class="in" id="x-note" value="${esc(x.note || "")}" placeholder="e.g. emailed tutor"></label>
    <div class="row"><button class="btn pri" id="x-save">Save</button><button class="btn" id="x-cancel">Cancel</button>${S.deadlines[key] ? `<button class="btn line" id="x-reset">Back to original date</button>` : ""}</div>
    <p class="small muted" style="margin:0">When the status is Granted, the new cut-off is used everywhere and the plan reshuffles.</p>`;
  $("#x-status").value = x.status || "waiting";
  f.scrollIntoView({ behavior: "smooth" });
  $("#x-cancel").addEventListener("click", () => { f.hidden = true; });
  const rs = $("#x-reset"); if (rs) rs.addEventListener("click", () => { delete S.deadlines[key]; rebuildItems(); invalidate(); save(); renderDeadlines(); toast("Back to the original cut-off."); });
  $("#x-save").addEventListener("click", () => {
    const rec = { key, asked: $("#x-asked").value, status: $("#x-status").value, newDate: $("#x-date").value, note: $("#x-note").value.trim() };
    if (idx != null) S.extensions[idx] = rec; else S.extensions.push(rec);
    if (rec.status === "granted" && rec.newDate) { S.deadlines[key] = { cutoff: rec.newDate, target: P.addDays(rec.newDate, -2) }; rebuildItems(); }
    invalidate(); save(); renderDeadlines(); toast(rec.status === "granted" && rec.newDate ? "Extension added. The plan has updated." : "Saved.");
  });
}

/* ---------------- Grades ---------------- */
function scoreInput(key, label, extra) { const v = S.scores[key]; return `<label class="f">${esc(label)}<input class="in" type="number" min="0" max="100" inputmode="numeric" data-score="${esc(key)}" value="${v == null ? "" : v}" placeholder="–" style="width:100px" ${extra || ""}></label>`; }
function renderGrades() {
  const wi = S.whatIf || (S.whatIf = { mst: 72, ema: 72, m248: 60 });
  const mNeed = mstNeed(70), mNeedD = mstNeed(85);
  const m348T = ["TMA 01", "TMA 02", "TMA 03", "TMA 04", "TMA 05", "TMA 06"], m248T = ["TMA 01", "TMA 02", "TMA 03", "TMA 04", "TMA 05"];
  const c348 = thirtyCount("M348", m348T), c248 = thirtyCount("M248", m248T);
  const t6 = sc("M248|TMA 06"), exNeed = t6 == null ? 55 : Math.max(0, (55 - 0.2 * t6) / 0.8);
  // predicted from what you've entered, with the what-if values filling the gaps
  const predMST = mstOS(wi.mst), predEMA = sc("M348|EMA") == null ? wi.ema : sc("M348|EMA"), pred248 = m248OS(wi.m248, wi.m248);
  const res = classify(gradeOf(predMST), gradeOf(predEMA), gradeOf(pred248));
  const clsCol = res.cls === "First" || res.cls === "2:1" ? "var(--acc)" : "var(--warn)";
  const needTxt = (n, label) => n == null ? `<span class="ok">All ${label} entered</span>` : n > 100 ? `<span class="badc">Out of reach from TMAs alone</span>` : `<strong>${Math.ceil(n)}+</strong> on average`;
  $("#view").innerHTML = `<h1>Grades</h1>
  <div class="grid g4">
    <section class="tile" style="background:var(--mint)">${ring(Math.max(0, Math.min(100, res.pts ? Math.round((1440 - res.pts) / (1440 - 360) * 100) : 0)), 80, 10, clsCol, "Predicted class", res.cls)}<div><div class="small muted">Predicted class</div><div class="big">${res.cls}</div><div class="small muted">${res.pts ? res.pts + " points (2:1 is 900 or less)" : ""}</div></div></section>
    <section class="tile" style="background:var(--sky)"><div style="display:flex;flex-direction:column;gap:4px"><div class="small muted">MST374 · need 70+ overall</div><div class="big">${mNeed == null ? Math.round(mstOS(0)) : Math.ceil(Math.min(100, mNeed)) + "+"}</div><div class="small muted">${mNeed == null ? "Final score" : "average on the TMAs left"}</div></div></section>
    <section class="tile" style="background:var(--butter)"><div style="display:flex;flex-direction:column;gap:4px"><div class="small muted">M348 · EMA is 100%</div><div class="big">70+</div><div class="small muted">on the EMA · TMAs at 30+: ${c348} of 4</div></div></section>
    <section class="tile" style="background:var(--apricot)"><div style="display:flex;flex-direction:column;gap:4px"><div class="small muted">M248 · need 55+ overall</div><div class="big">${Math.ceil(exNeed)}+</div><div class="small muted">on the exam${t6 == null ? " (and TMA 06)" : ""} · TMAs at 30+: ${c248} of 4</div></div></section>
  </div>
  <section class="card"><div class="row" style="justify-content:space-between"><div class="row"><span class="chip MST374">MST374</span><h2>Your TMAs are your whole result</h2></div><span class="small muted">TMA 01 15% · TMA 02 25% · TMA 03 30% · TMA 04 30%</span></div>
    <div class="row">${["TMA 01", "TMA 02", "TMA 03", "TMA 04"].map(t => scoreInput("MST374|" + t, t)).join("")}</div>
    <div class="small">For grade 2 (70+): ${needTxt(mNeed, "scores")} on what's left. For a distinction (85+): ${needTxt(mNeedD, "scores")}.</div></section>
  <section class="card"><div class="row" style="justify-content:space-between"><div class="row"><span class="chip M348">M348</span><h2>TMAs count 0%, EMA counts 100%</h2></div><span class="small muted">Need 30+ on four of the six TMAs</span></div>
    <div class="row">${m348T.map(t => scoreInput("M348|" + t, t + (S.skippedTMAs["M348|" + t] ? " (skipped)" : ""))).join("")}${scoreInput("M348|EMA", "EMA")}</div>
    <div class="small">${c348 >= 4 ? `<span class="ok">TMA rule met.</span>` : `You need <strong>${4 - c348} more</strong> TMA${4 - c348 === 1 ? "" : "s"} at 30+ (${m348T.filter(t => !S.skippedTMAs["M348|" + t] && sc("M348|" + t) == null).length} left to submit).`} For Route 1 you need <strong>70+ on the EMA</strong>.</div></section>
  <section class="card"><div class="row" style="justify-content:space-between"><div class="row"><span class="chip M248">M248</span><h2>TMA 06 20%, exam 80%</h2></div><span class="small muted">Need 30+ on four of TMAs 01 to 05</span></div>
    <div class="row">${m248T.map(t => scoreInput("M248|" + t, t)).join("")}${scoreInput("M248|TMA 06", "TMA 06")}${scoreInput("M248|Exam", "Exam")}</div>
    <div class="small">${c248 >= 4 ? `<span class="ok">TMA rule met.</span>` : `You need <strong>${4 - c248} more</strong> of TMAs 01 to 05 at 30+.`} For Route 1 you need 55+ overall: ${t6 == null ? "about <strong>55+ on both TMA 06 and the exam</strong>" : `<strong>${Math.ceil(exNeed)}+ on the exam</strong>`}.</div></section>
  <section class="card"><h2>What if?</h2><p class="small muted" style="margin:0">Slide to try scores for anything not entered yet. Entered scores are kept as they are.</p>
    ${[["mst", "MST374 TMAs not yet marked"], ["ema", "M348 EMA"], ["m248", "M248 TMA 06 and exam"]].map(([k, l]) => `<label class="f">${l}: <span style="color:var(--ink);font-size:16px" id="wv-${k}">${wi[k]}</span><input type="range" min="40" max="100" value="${wi[k]}" data-wi="${k}"></label>`).join("")}
    <div class="tbox"><table><thead><tr><th>Module</th><th>Level</th><th>Credits</th><th>Grade</th><th>Points</th></tr></thead><tbody>
      ${FIXED.map(m => `<tr><td>${m.code}</td><td>${m.level}</td><td>${m.credits}</td><td>${GNAME[m.grade]}</td><td>${m.credits * m.grade * (m.level === 3 ? 2 : 1)}</td></tr>`).join("")}
      ${[["MST374", 3, predMST], ["M348", 3, predEMA], ["M248", 2, pred248]].map(([c, l, s]) => { const g = gradeOf(s); return `<tr><td><strong>${c}</strong></td><td>${l}</td><td>30</td><td>${g ? GNAME[g] : "Fail"} <span class="muted small">(${Math.round(s)})</span></td><td>${g ? 30 * g * (l === 3 ? 2 : 1) : "–"}</td></tr>`; }).join("")}
      <tr><td colspan="4"><strong>Total</strong> (First ≤ 630, 2:1 ≤ 900, 2:2 ≤ 1170)</td><td><strong>${res.pts || "–"}</strong></td></tr></tbody></table></div>
    <p class="small muted" style="margin:0">Uses the OU's standard grade bands (85, 70, 55, 40) and the class of honours rules, including the borderline test. The Module Result Panel makes the final decision.</p></section>`;
  $$("[data-score]").forEach(i => i.addEventListener("change", () => { const v = i.value.trim(); if (v === "") delete S.scores[i.dataset.score]; else S.scores[i.dataset.score] = Math.max(0, Math.min(100, +v)); S.today = null; invalidate(); save(); renderGrades(); }));
  $$("[data-wi]").forEach(r => { r.addEventListener("input", () => { $("#wv-" + r.dataset.wi).textContent = r.value; }); r.addEventListener("change", () => { S.whatIf[r.dataset.wi] = +r.value; save(); renderGrades(); }); });
}

/* ---------------- Ask the planner (AI) ---------------- */
let pending = null;
function plannerContext() {
  const fin = finishDates(futurePlan());
  return {
    today: todayISO(), weekday: nice(todayISO(), { weekday: "long" }),
    settings: { weekdayMins: S.settings.weekdayMins, weekendMins: S.settings.weekendMins, offDays: S.settings.offDays, periods: S.settings.periods, holidays: S.settings.holidays, skipDates: S.settings.skipDates, dayMins: S.settings.dayMins },
    blocks: blocks(),
    deadlines: deadlines().map(d => { const k = d.module + "|" + d.tma; return { key: k, cutoff: d.cutoff, target: d.target, plannedFinish: fin[k] || null, submitted: submitted(k), skipped: !!S.skippedTMAs[k], aimFor30Only: !!S.minMode[k] }; }),
    modulePercentDone: Object.fromEntries(MODS.map(m => [m, modPct(m)])),
    nextItems: Object.fromEntries(MODS.map(m => { const st = engineState(); const e = P.nextEntry(ITEMS, st, m, []); return [m, e ? BYID[e.id].title : null]; })),
    goal: "Route 1 to a 2:1: MST374 70+ overall (TMAs 15/25/30/30), M348 EMA 70+ (TMAs 0% but need 30+ on 4 of 6), M248 55+ overall (TMA06 20%, exam 80%; 30+ on 4 of TMAs 01-05)."
  };
}
const PLANNER_SYSTEM = `You are the planner inside Aaminah's OU study app. She tells you in plain words what she wants to change (she is behind, wants a day off, got an extension, wants a TMA done by a date, wants to change module order, etc.). You reply with ONE JSON object and nothing else:
{"reply": "short, warm, plain-English explanation of what you changed and why (2-4 sentences). NEVER mention hours, minutes or how long anything takes; she finds timings stressful. Dates are fine.",
 "changes": {
   "settings": {optional partial: "weekdayMins","weekendMins" (numbers), "offDays" (array of weekday numbers 0=Sun..6=Sat), "periods" (array of {from,to,mins}), "holidays" (array of {from,to,mins}), "skipDates" (FULL replacement array of YYYY-MM-DD days off), "dayMins" (object of YYYY-MM-DD -> minutes to MERGE; use 0 for a day off)},
   "deadlines": [optional {"key":"MODULE|TMA xx","cutoff":"YYYY-MM-DD","target":"YYYY-MM-DD"} for extensions or personal targets],
   "blocks": optional FULL replacement array of module blocks, same shape as the current ones: {"from","to","module"} for a date range on one module, {"from","to","off":true} for days off, {"from","until":"MODULE|TMA xx","module"} to stay on a module until that TMA is submitted, optional "stopAtFinish":true,
   "aimFor30Only": optional object "MODULE|TMA xx" -> true/false,
   "skipTMA": optional object "MODULE|TMA xx" -> true/false (true = she will not submit it)
 }}
Only include what needs changing. Keep her goal in mind and protect deadlines. If something she asks would miss a cut-off, say so kindly in the reply and suggest asking for an extension. If you need information, ask in "reply" and leave "changes" empty.`;
async function askPlanner(text) {
  const key = apiKey();
  if (!key) { toast("Add your API key in Settings first."); go("settings"); return; }
  S.chat.push({ role: "user", text }); save(); renderPlanner(true);
  try {
    const msgs = S.chat.slice(-8).map(m => ({ role: m.role === "user" ? "user" : "assistant", content: m.role === "user" ? m.text : JSON.stringify({ reply: m.text }) }));
    msgs[msgs.length - 1].content = `Current state:\n${JSON.stringify(plannerContext())}\n\nHer message: ${text}`;
    const r = await fetch("https://api.anthropic.com/v1/messages", { method: "POST", headers: { "content-type": "application/json", "x-api-key": key, "anthropic-version": "2023-06-01", "anthropic-dangerous-direct-browser-access": "true" },
      body: JSON.stringify({ model: S.model || "claude-sonnet-5-5", max_tokens: 2500, system: PLANNER_SYSTEM, messages: msgs }) });
    const j = await r.json();
    if (!r.ok) throw new Error(j && j.error ? j.error.message : "Request failed");
    const raw = (j.content || []).map(c => c.text || "").join("");
    const m = raw.match(/\{[\s\S]*\}/); const out = JSON.parse(m ? m[0] : raw);
    S.chat.push({ role: "planner", text: out.reply || "Done." });
    const ch = out.changes || {};
    pending = Object.keys(ch).length ? ch : null;
    save(); renderPlanner();
  } catch (e) {
    S.chat.push({ role: "planner", text: "I couldn't reach the planner: " + e.message + ". Check your internet and API key in Settings." }); pending = null; save(); renderPlanner();
  }
}
function applyChanges(ch, target) {
  const T = target || S;
  if (ch.settings) { const s = Object.assign({}, ch.settings); if (s.dayMins) s.dayMins = Object.assign({}, T.settings.dayMins, s.dayMins); T.settings = Object.assign({}, T.settings, s); }
  if (ch.deadlines) for (const d of ch.deadlines) if (d.key) T.deadlines[d.key] = { cutoff: d.cutoff, target: d.target || (d.cutoff ? P.addDays(d.cutoff, -2) : undefined) };
  if (Array.isArray(ch.blocks)) T.blocks = ch.blocks;
  if (ch.aimFor30Only) for (const [k, v] of Object.entries(ch.aimFor30Only)) T.minMode[k] = v ? 40 : 0;
  if (ch.skipTMA) for (const [k, v] of Object.entries(ch.skipTMA)) T.skippedTMAs[k] = !!v;
}
function previewChanges(ch) {
  const before = finishDates(futurePlan());
  const saved = JSON.stringify(S); const copy = JSON.parse(saved);
  applyChanges(ch, copy);
  const keep = S; S = copy; rebuildItems(); invalidate(); S.today = null; ensureToday();
  const after = finishDates(futurePlan());
  S = keep; rebuildItems(); invalidate();
  return deadlines().filter(d => !submitted(d.module + "|" + d.tma)).map(d => { const k = d.module + "|" + d.tma; const nd = (ch.deadlines || []).find(x => x.key === k); return { k, cutoff: nd ? nd.cutoff : d.cutoff, before: before[k], after: after[k] }; }).filter(r => r.before !== r.after || (ch.deadlines || []).some(x => x.key === r.k));
}
function renderPlanner(busy) {
  const hasKey = !!apiKey();
  let diff = "";
  if (pending && !busy) {
    const rows = previewChanges(pending);
    diff = `<section class="card" style="background:var(--butter)"><h2>Proposed change</h2>${rows.length ? `<div class="tbox"><table class="diff"><thead><tr><th>Assignment</th><th>Cut-off</th><th>Finish before</th><th>Finish after</th></tr></thead><tbody>${rows.map(r => `<tr><td>${esc(r.k.replace("|", " "))}</td><td>${nice(r.cutoff)}</td><td>${r.before ? nice(r.before) : "–"}</td><td class="new ${r.after && r.after > r.cutoff ? "badc" : ""}">${r.after ? nice(r.after) : "–"}</td></tr>`).join("")}</tbody></table></div>` : `<p class="muted" style="margin:0">No finish dates move. Your days and settings change as described.</p>`}
      <div class="row"><button class="btn pri" id="pl-apply">Apply</button><button class="btn" id="pl-discard">Discard</button></div></section>`;
  }
  $("#view").innerHTML = `<h1>Ask the planner</h1>
  ${hasKey ? "" : `<div class="banner"><span>Add your Claude API key in Settings to use the planner. It stays in this browser only.</span><button class="btn pri" data-go="settings">Settings</button></div>`}
  <section class="card"><div style="display:flex;flex-direction:column;gap:10px;max-height:460px;overflow:auto" id="chatbox">${S.chat.length ? S.chat.slice(-20).map(m => `<div class="bubble ${m.role === "user" ? "me" : ""}">${esc(m.text)}</div>`).join("") : `<div class="muted">Tell me what's changed and I'll rework your plan. For example:<br>"I'm behind on M348, push everything back but keep TMA 02 on time"<br>"I got an extension for M248 TMA 03 to 2 February"<br>"Day off this Thursday"<br>"I want MST374 TMA 02 finished by 5 January"</div>`}${busy ? `<div class="bubble muted">Thinking…</div>` : ""}</div>
    <form id="pl-form" class="row" style="flex-wrap:nowrap"><label class="sr" for="pl-in">Your message</label><textarea class="in" id="pl-in" rows="2" style="flex:1;resize:vertical" placeholder="What do you want to change?" ${busy ? "disabled" : ""}></textarea><button class="btn pri" ${busy ? "disabled" : ""}>Send</button></form>
    ${S.chat.length ? `<button class="btn line" id="pl-clear" style="align-self:flex-start">Clear chat</button>` : ""}</section>${diff}`;
  const cb = $("#chatbox"); cb.scrollTop = cb.scrollHeight;
  $$("[data-go]").forEach(b => b.addEventListener("click", () => go(b.dataset.go)));
  $("#pl-form").addEventListener("submit", ev => { ev.preventDefault(); const t = $("#pl-in").value.trim(); if (t) askPlanner(t); });
  $("#pl-in").addEventListener("keydown", ev => { if (ev.key === "Enter" && !ev.shiftKey) { ev.preventDefault(); $("#pl-form").requestSubmit(); } });
  const cl = $("#pl-clear"); if (cl) cl.addEventListener("click", () => { S.chat = []; pending = null; save(); renderPlanner(); });
  const ap = $("#pl-apply"); if (ap) ap.addEventListener("click", () => { applyChanges(pending); pending = null; rebuildItems(); S.today = null; invalidate(); save(); toast("Plan updated."); renderPlanner(); });
  const ds = $("#pl-discard"); if (ds) ds.addEventListener("click", () => { pending = null; renderPlanner(); });
}

/* ---------------- Resources (files stay on your laptop) ---------------- */
const IDB = { db: null,
  open() { return new Promise((res, rej) => { if (this.db) return res(this.db); const r = indexedDB.open("study-files", 1); r.onupgradeneeded = () => r.result.createObjectStore("kv"); r.onsuccess = () => { this.db = r.result; res(this.db); }; r.onerror = () => rej(r.error); }); },
  async get(k) { const db = await this.open(); return new Promise(res => { const t = db.transaction("kv").objectStore("kv").get(k); t.onsuccess = () => res(t.result); t.onerror = () => res(null); }); },
  async set(k, v) { const db = await this.open(); return new Promise(res => { const t = db.transaction("kv", "readwrite").objectStore("kv").put(v, k); t.onsuccess = () => res(); t.onerror = () => res(); }); }
};
let dirHandle = null, fileIndex = null, folderState = "none";
async function initFolder() {
  try { dirHandle = await IDB.get("dir"); } catch (e) { dirHandle = null; }
  if (!dirHandle) { folderState = "none"; return; }
  try { const p = await dirHandle.queryPermission({ mode: "read" }); folderState = p === "granted" ? "ok" : "ask"; } catch (e) { folderState = "ask"; }
}
async function connectFolder() {
  if (!window.showDirectoryPicker) { toast("Use Chrome or Edge to open files from your laptop."); return; }
  try { dirHandle = await window.showDirectoryPicker({ id: "ou-study", mode: "read" }); await IDB.set("dir", dirHandle); folderState = "ok"; fileIndex = null; toast("Folder connected."); render(); } catch (e) { /* cancelled */ }
}
async function reconnect() { try { const p = await dirHandle.requestPermission({ mode: "read" }); folderState = p === "granted" ? "ok" : "ask"; render(); } catch (e) { toast("Couldn't reconnect. Connect the folder again."); } }
async function indexFiles() {
  if (fileIndex) return fileIndex;
  const out = [];
  async function walk(h, path, depth) { for await (const [name, e] of h.entries()) { if (e.kind === "directory" && depth < 3) await walk(e, path + name + "/", depth + 1); else if (e.kind === "file" && /\.(pdf|ipynb|csv|xlsx|mwx|txt|py)$/i.test(name)) out.push({ path: path + name, name, handle: e }); } }
  await walk(dirHandle, "", 0); fileIndex = out; return out;
}
async function fileByPath(p) {
  if (folderState !== "ok") return null;
  try { let h = dirHandle; const parts = p.split("/"); for (let i = 0; i < parts.length - 1; i++) h = await h.getDirectoryHandle(parts[i]); return await h.getFileHandle(parts[parts.length - 1]); } catch (e) { return null; }
}
async function openFile(fh, page) {
  const f = await fh.getFile(); const url = URL.createObjectURL(f.type ? f : new Blob([f], { type: /\.pdf$/i.test(f.name) ? "application/pdf" : "application/octet-stream" }));
  if (/\.pdf$/i.test(f.name)) window.open(url + (page ? "#page=" + page : ""), "_blank"); else { const a = document.createElement("a"); a.href = url; a.download = f.name; a.click(); }
}
const OU_LINKS = [
  ["StudentHome", "https://msds.open.ac.uk/students/", "Your modules, scores and assessment calculators"],
  ["Help Centre", "https://help.open.ac.uk/", "Study skills, policies and support"],
  ["OU Library", "https://www.open.ac.uk/library/", "Books, journals and research guides"],
  ["Open SU", "https://www.oustudents.com/", "Your students' association and peer support"],
  ["Student Hub Live", "https://studenthublive.open.ac.uk/", "Live and recorded sessions with OU tutors"],
  ["OU community and past exam papers", "https://community.open.ac.uk/", "Links to the OU Student Shop, where past exam papers are sold"],
  ["Extensions and special circumstances", "https://help.open.ac.uk/assignment-extensions", "How to ask for more time"]
];
async function renderResources() {
  const v = $("#view");
  let filesHtml = "";
  if (folderState === "ok") {
    const files = await indexFiles(); const q = (S.resQ || "").toLowerCase();
    const groups = { MST374: [], M348: [], M248: [], Other: [] };
    for (const f of files) { if (q && !f.path.toLowerCase().includes(q)) continue; const n = f.path.toLowerCase(); (n.includes("mst374") ? groups.MST374 : n.includes("m348") ? groups.M348 : n.includes("m248") ? groups.M248 : groups.Other).push(f); }
    const kind = p => p.startsWith("tmas/") ? "TMA" : p.startsWith("sessions/") ? "Computer" : p.startsWith("data/") ? "Data" : /\.pdf$/i.test(p) ? "Book" : "File";
    filesHtml = `<div class="row"><label class="sr" for="res-q">Filter files</label><input class="in" id="res-q" placeholder="Filter, e.g. book2 or tma03" value="${esc(S.resQ || "")}" style="flex:1;max-width:360px"><span class="small muted">${files.length} files</span></div>
      <div class="grid g3">${Object.entries(groups).filter(([, xs]) => xs.length).map(([g, xs]) => `<section class="card"><div class="row" style="justify-content:space-between"><span class="chip ${g}">${g}</span><span class="small muted">${xs.length}</span></div><ul class="items" style="max-height:420px;overflow:auto">${xs.sort((a, b) => a.path.localeCompare(b.path)).map(f => `<li><span style="color:var(--muted)">${ic(kind(f.path) === "Computer" ? "code" : kind(f.path) === "TMA" ? "pen" : "book", 18)}</span><button class="item-main" data-file="${esc(f.path)}"><span class="item-title" style="font-size:13px">${esc(f.name.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " "))}</span><span class="item-sub">${kind(f.path)} · ${esc(f.path.split("/").slice(0, -1).join("/") || "main folder")}</span></button></li>`).join("")}</ul></section>`).join("")}</div>`;
  } else if (folderState === "ask") {
    filesHtml = `<section class="card"><h2>Reconnect your study folder</h2><p class="muted" style="margin:0">Your browser asks again each time for safety.</p><div class="row"><button class="btn pri" id="r-re">Allow access</button><button class="btn" id="r-con">Choose a different folder</button></div></section>`;
  } else {
    filesHtml = `<section class="card"><h2>Connect your study folder</h2><p class="muted" style="margin:0">Pick your <strong>OU Study App</strong> folder (in Documents). Your files stay on your laptop and are never uploaded.</p><div class="row"><button class="btn pri" id="r-con">${ic("folder", 16)}Choose folder</button></div></section>`;
  }
  v.innerHTML = `<h1>Resources</h1>${filesHtml}
  <section class="card"><h2>OU links</h2><div class="grid g3">${OU_LINKS.map(([n, u, d]) => `<a href="${u}" target="_blank" rel="noopener" style="display:flex;gap:12px;align-items:flex-start;padding:14px;border-radius:16px;background:var(--soft);text-decoration:none;color:var(--ink)"><span style="color:var(--acc)">${ic("link", 18)}</span><span><strong>${esc(n)}</strong><br><span class="small muted">${esc(d)}</span></span></a>`).join("")}</div></section>`;
  const c = $("#r-con"); if (c) c.addEventListener("click", connectFolder);
  const r = $("#r-re"); if (r) r.addEventListener("click", reconnect);
  const rq = $("#res-q"); if (rq) rq.addEventListener("input", () => { S.resQ = rq.value; clearTimeout(rq._t); rq._t = setTimeout(() => { renderResources().then(() => { const x = $("#res-q"); x.focus(); x.setSelectionRange(x.value.length, x.value.length); }); }, 250); });
  $$("[data-file]").forEach(b => b.addEventListener("click", async () => { const f = fileIndex.find(x => x.path === b.dataset.file); if (f) openFile(f.handle); }));
}

/* ---------------- open an item ---------------- */
async function openEntry(e, idx, it0) {
  const it = it0 || BYID[e.id]; const m = $("#modal");
  $("#m-title").textContent = e ? entryLabel(e) : it.title;
  $("#m-sub").textContent = `${it.module}${it.detail ? " · " + it.detail : ""}`;
  const acts = [];
  if (idx != null && S.today && S.today.entries[idx] && !S.today.entries[idx].done) acts.push(`<button class="btn acc" id="m-done">${ic("check", 16, "currentColor", 3)}Done, tick it</button>`);
  acts.push(`<button class="btn" id="m-close">Close</button>`);
  $("#m-actions").innerHTML = acts.join("");
  let body = "";
  const refs = PLAN.refs.filter(r => r.module === it.module);
  const checklist = it.finish ? (PLAN.checklists[it.module] || []) : [];
  if (checklist.length) body += `<div style="padding:18px;display:flex;flex-direction:column;gap:8px"><h3>Before you submit</h3>${checklist.map((c, i) => { const k = it.id + ":" + i; return `<label style="display:flex;gap:10px;align-items:flex-start"><input type="checkbox" data-chk="${esc(k)}" ${S.checks[k] ? "checked" : ""} style="width:20px;height:20px;margin-top:2px"> <span>${esc(c)}</span></label>`; }).join("")}</div>`;
  if (it.type === "computer" && it.nb) body += `<div style="padding:18px 18px 0" class="small">Notebook: <strong>${esc(it.nb.split("/").pop())}</strong>. Open it in Jupyter, then work through the session.</div>`;
  if (refs.length) body += `<div class="row" style="padding:12px 18px"><span class="small muted">Look up:</span>${refs.map(r => `<button class="btn line" style="min-height:34px;padding:4px 12px" data-ref="${esc(r.file)}">${esc(r.title)}</button>`).join("")}</div>`;
  if (it.file) {
    if (folderState === "ok") body += `<div style="padding:0 18px 18px" class="row"><button class="btn pri" id="m-pdf">${ic("book", 16)}Open the PDF</button><span class="small muted">Opens in a new tab at the right page.</span></div>`;
    else body += `<div style="padding:18px" class="row"><span>To open the PDF here, connect your study folder once.</span><button class="btn pri" id="m-con">${folderState === "ask" ? "Allow access" : "Connect folder"}</button></div>`;
  }
  if (!body) body = `<div style="padding:18px" class="muted">Nothing to open for this one. Tick it when it's done.</div>`;
  $("#m-body").innerHTML = body;
  m.hidden = false; $("#m-close").focus();
  const close = () => { m.hidden = true; };
  $("#m-close").addEventListener("click", close);
  m.onclick = ev => { if (ev.target === m) close(); };
  document.onkeydown = ev => { if (ev.key === "Escape" && !m.hidden) close(); };
  const d = $("#m-done"); if (d) d.addEventListener("click", () => { close(); tick(idx); });
  $$("[data-chk]").forEach(c => c.addEventListener("change", () => { S.checks[c.dataset.chk] = c.checked; save(); }));
  const page = e && it.type === "read" && e.pFrom && it.pdf_from ? it.pdf_from + (e.pFrom - it.p_from) : it.pdf_from || 1;
  const pb = $("#m-pdf"); if (pb) pb.addEventListener("click", async () => { const fh = await fileByPath(it.file); if (fh) openFile(fh, page); else toast("Couldn't find " + it.file + " in your folder."); });
  const mc = $("#m-con"); if (mc) mc.addEventListener("click", async () => { if (folderState === "ask") await reconnect(); else await connectFolder(); openEntry(e, idx, it0); });
  $$("[data-ref]").forEach(b => b.addEventListener("click", async () => { const fh = await fileByPath(b.dataset.ref); if (fh) openFile(fh); else toast(folderState === "ok" ? "Couldn't find that file." : "Connect your study folder first."); }));
}

/* ---------------- Weekly review ---------------- */
function renderReview() {
  const wk = weekDays(), last = weekDays(-1), nxt = weekDays(1);
  const ticks = S.log.filter(x => wk.includes(x.d)), lastTicks = S.log.filter(x => last.includes(x.d));
  const ms = wk.reduce((a, d) => a + (S.daylog[d] ? S.daylog[d].study : 0), 0);
  const perMod = MODS.map(m => [m, ticks.filter(x => x.m === m).length]);
  const fut = futurePlan(), fin = finishDates(fut);
  const nextWeek = nxt.map(d => fut.find(x => x.date === d) || { date: d });
  const tmaStatus = deadlines().filter(d => !submitted(d.module + "|" + d.tma) && !S.skippedTMAs[d.module + "|" + d.tma]).slice(0, 5).map(d => { const f = fin[d.module + "|" + d.tma]; return { d, s: !f ? ["warnc", "Not planned"] : f <= d.target ? ["ok", "On track"] : f <= d.cutoff ? ["warnc", "Tight"] : ["badc", "At risk"] }; });
  const maxT = Math.max(1, ...wk.map(d => S.log.filter(x => x.d === d).length));
  $("#view").innerHTML = `<h1>Weekly review</h1><div class="muted">${nice(wk[0], { day: "numeric", month: "long" })} to ${nice(wk[6], { day: "numeric", month: "long" })}</div>
  <div class="grid g4">
    <section class="tile" style="background:var(--mint)"><div><div class="small muted">Items ticked</div><div class="big">${ticks.length}</div><div class="small muted">${lastTicks.length ? (ticks.length >= lastTicks.length ? "▲ " : "▼ ") + Math.abs(ticks.length - lastTicks.length) + " on last week" : ""}</div></div></section>
    <section class="tile" style="background:var(--butter)"><div><div class="small muted">Days studied</div><div class="big">${wk.filter(studiedOn).length}</div></div></section>
    <section class="tile" style="background:var(--sky)"><div><div class="small muted">On the stopwatch</div><div class="big">${ownTime(ms)}</div></div></section>
    <section class="tile" style="background:var(--apricot)"><div><div class="small muted">Streak</div><div class="big">${streak()} days</div></div></section>
  </div>
  <div class="grid g2">
    <section class="card"><h2>Ticks by day</h2><div style="display:flex;gap:10px;align-items:flex-end;height:150px">${wk.map(d => { const n = S.log.filter(x => x.d === d).length; return `<div style="flex:1;display:flex;flex-direction:column;align-items:center;gap:6px;justify-content:flex-end;height:100%"><span class="small" style="font-weight:800">${n || ""}</span><div style="width:100%;max-width:44px;height:${Math.max(4, n / maxT * 100)}px;border-radius:12px;background:var(--acc)"></div><span class="small muted">${nice(d, { weekday: "short" })}</span></div>`; }).join("")}</div>
      <div class="row">${perMod.map(([m, n]) => `<span class="chip ${m}">${m}: ${n}</span>`).join("")}</div></section>
    <section class="card"><h2>Assignments</h2><ul class="items">${tmaStatus.map(({ d, s }) => `<li><span class="chip ${d.module}">${d.module}</span><div class="item-main" style="cursor:default"><span class="item-title">${esc(d.tma)}</span><span class="item-sub">Cut-off ${nice(d.cutoff)}</span></div><span class="${s[0]} small">${s[1]}</span></li>`).join("")}</ul></section>
  </div>
  <section class="card"><h2>Next week</h2><div class="grid" style="grid-template-columns:repeat(auto-fit,minmax(120px,1fr))">${nextWeek.map(d => `<div style="padding:12px;border-radius:16px;background:var(--soft);display:flex;flex-direction:column;gap:6px"><strong>${nice(d.date, { weekday: "short", day: "numeric" })}</strong>${d.module ? `<span class="chip ${d.module}">${d.module}</span><span class="small muted">${(d.entries || []).length} items</span>` : `<span class="muted small">${d.off ? "Day off" : "Free"}</span>`}</div>`).join("")}</div></section>`;
}

/* ---------------- Badges ---------------- */
function renderBadges() {
  checkBadges(); save();
  $("#view").innerHTML = `<h1>Badges</h1><section class="card"><div class="grid" style="grid-template-columns:repeat(auto-fill,minmax(160px,1fr))">${BADGES.map(b => { const got = S.badges[b.id]; return `<div class="badge ${got ? "" : "locked"}"><span class="medal" style="background:${b.col}">${ic(b.id.startsWith("s") ? "flame" : b.id.startsWith("h") ? "timer" : b.id.startsWith("tma") ? "target" : b.id === "full" ? "check" : "badges", 30, "var(--ink)")}</span><strong>${esc(b.name)}</strong><span class="small muted">${got ? "Earned " + nice(got) : esc(b.why)}</span></div>`; }).join("")}</div></section>`;
}

/* ---------------- Settings ---------------- */
function renderSettings() {
  const st = S.settings, f = factors();
  const per = (st.periods || [])[0] || { from: "2026-12-01", to: "2027-02-07", mins: 420 };
  $("#view").innerHTML = `<h1>Settings</h1>
  <section class="card"><h2>Planner (AI)</h2>
    <label class="f">Claude API key<input class="in" type="password" id="s-key" value="${esc(apiKey())}" placeholder="sk-ant-…" autocomplete="off"></label>
    <label class="f">Model<input class="in" id="s-model" value="${esc(S.model || "claude-sonnet-5-5")}"></label>
    <p class="small muted" style="margin:0">Your key is saved in this browser only. It is never in your GitHub files.</p>
    <div class="row"><button class="btn pri" id="s-savekey">Save</button>${apiKey() ? `<button class="btn line" id="s-delkey">Remove key</button>` : ""}</div></section>
  <section class="card"><h2>Study days</h2>
    <div class="row"><label class="f">From<input class="in" type="date" id="s-pf" value="${per.from}"></label><label class="f">To<input class="in" type="date" id="s-pt" value="${per.to}"></label>
    <label class="f">Hours each study day<input class="in" type="number" min="1" max="12" step="0.5" id="s-ph" value="${per.mins / 60}" style="width:110px"></label></div>
    <div class="row"><label class="f">Weekday hours (outside that range)<input class="in" type="number" min="0" max="12" step="0.5" id="s-wd" value="${st.weekdayMins / 60}" style="width:110px"></label><label class="f">Weekend hours<input class="in" type="number" min="0" max="12" step="0.5" id="s-we" value="${st.weekendMins / 60}" style="width:110px"></label></div>
    <div class="f">Weekly days off<div class="row">${["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((d, i) => `<label class="small" style="display:flex;gap:6px;align-items:center;color:var(--ink)"><input type="checkbox" data-off="${i}" ${st.offDays.includes(i) ? "checked" : ""}>${d}</label>`).join("")}</div></div>
    <div class="row"><label class="f">Days off from<input class="in" type="date" id="s-sf"></label><label class="f">to<input class="in" type="date" id="s-st"></label><button class="btn" id="s-addoff">Add days off</button></div>
    ${(st.skipDates || []).length ? `<div class="chips">${st.skipDates.slice().sort().map(d => `<button class="chip" data-unskip="${d}" style="border:none;cursor:pointer">${nice(d)} ✕</button>`).join("")}</div>` : ""}
    <div class="row"><button class="btn pri" id="s-savedays">Save study days</button></div></section>
  <section class="card"><h2>Your pace</h2><p class="small muted" style="margin:0">Learned from the stopwatch as you tick things off. The planner uses this quietly so your dates are realistic.</p>
    <div class="row">${[["read", "Reading"], ["computer", "Computer work"], ["tma", "TMA questions"]].map(([k, l]) => `<span class="chip">${l}: ${(S.samples[k] || []).length >= 5 ? "learned" : "learning"}</span>`).join("")}</div></section>
  <section class="card"><h2>Your study folder</h2><p class="small muted" style="margin:0">${folderState === "ok" ? "Connected. PDFs open from your laptop." : "Not connected. Connect it on the Resources page."}</p><div class="row"><button class="btn" id="s-folder">${folderState === "ok" ? "Change folder" : "Connect folder"}</button></div></section>
  <section class="card"><h2>Backup</h2><p class="small muted" style="margin:0">Last backup: ${S.lastBackup ? new Date(S.lastBackup).toLocaleDateString("en-GB") : "never"}. You can also restore a backup from your old study app.</p>
    <div class="row"><button class="btn pri" id="s-backup">Back up now</button><label class="btn" for="s-restore">Restore a backup</label><input type="file" id="s-restore" accept=".json,application/json" class="sr"></div></section>
  <section class="card"><h2>Start again</h2><p class="small muted" style="margin:0">Clears every tick, score and setting in this browser. Back up first.</p><div class="row"><button class="btn line" id="s-reset" style="color:var(--bad)">Clear everything</button></div></section>`;
  $("#s-savekey").addEventListener("click", () => { try { localStorage.setItem(KEYKEY, $("#s-key").value.trim()); } catch (e) { /* */ } S.model = $("#s-model").value.trim() || "claude-sonnet-5-5"; save(); toast("Saved."); renderSettings(); });
  const dk = $("#s-delkey"); if (dk) dk.addEventListener("click", () => { try { localStorage.removeItem(KEYKEY); } catch (e) { /* */ } toast("Key removed."); renderSettings(); });
  $("#s-addoff").addEventListener("click", () => { const a = $("#s-sf").value, b = $("#s-st").value || a; if (!a) return; const set = new Set(st.skipDates || []); for (let d = a, g = 0; d <= b && g < 200; d = P.addDays(d, 1), g++) set.add(d); st.skipDates = Array.from(set); S.today = null; invalidate(); save(); renderSettings(); toast("Days off added."); });
  $$("[data-unskip]").forEach(b => b.addEventListener("click", () => { st.skipDates = st.skipDates.filter(d => d !== b.dataset.unskip); S.today = null; invalidate(); save(); renderSettings(); }));
  $("#s-savedays").addEventListener("click", () => {
    st.periods = [{ from: $("#s-pf").value, to: $("#s-pt").value, mins: Math.round(+$("#s-ph").value * 60) }];
    st.weekdayMins = Math.round(+$("#s-wd").value * 60); st.weekendMins = Math.round(+$("#s-we").value * 60);
    st.offDays = $$("[data-off]").filter(c => c.checked).map(c => +c.dataset.off);
    S.today = null; invalidate(); save(); toast("Study days saved. The plan has updated.");
  });
  $("#s-folder").addEventListener("click", connectFolder);
  $("#s-backup").addEventListener("click", backup);
  $("#s-restore").addEventListener("change", ev => restore(ev.target.files[0]));
  $("#s-reset").addEventListener("click", () => { if (confirm("Clear everything in this browser?")) { S = blank(); applyPreDone(); rebuildItems(); invalidate(); save(); go("today"); } });
}
function backup() {
  const blob = new Blob([JSON.stringify(Object.assign({ app: "study" }, S), null, 1)], { type: "application/json" });
  const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = `study-backup-${todayISO()}.json`; a.click();
  S.lastBackup = Date.now(); save(); toast("Backup saved to your Downloads."); if (tab === "today") render();
}
function restore(file) {
  if (!file) return;
  const r = new FileReader();
  r.onload = () => {
    try {
      const x = JSON.parse(r.result); if (!x.progress) throw 0;
      if (x.app === "study") { S = Object.assign(blank(), x); }
      else { // backup from the old laptop app
        const n = blank();
        n.progress = x.progress || {}; n.lastStudied = x.lastStudied || {}; n.checks = x.checks || {};
        n.log = (x.log || []).map(l => { const it = PLAN.items.find(i => i.id === l.id); return { id: l.id, t: l.t, d: P.toISO(new Date(l.t)), m: it ? it.module : "" }; });
        if (x.settings) { n.settings = Object.assign(n.settings, x.settings, { dayMins: {} }); }
        n.preDone = true; S = n;
      }
      S.today = null; rebuildItems(); invalidate(); save(); toast("Restored."); go("today");
    } catch (e) { toast("That file isn't a study backup."); }
  };
  r.readAsText(file);
}
function applyPreDone() { if (!S.preDone) { for (const id of PLAN.preDone || []) S.progress[id] = 1; S.preDone = true; } }

/* ---------------- search ---------------- */
function setupSearch() {
  const q = $("#q"), out = $("#results");
  const norm = s => s.toLowerCase().replace(/computer session/g, "cs").replace(/question/g, "q").replace(/[^a-z0-9.]+/g, " ");
  q.addEventListener("input", () => {
    const t = norm(q.value.trim()); if (!t) { out.hidden = true; return; }
    const words = t.split(" ").filter(Boolean);
    const hits = ITEMS.filter(i => i.type !== "marker" && words.every(w => norm(i.module + " " + i.title + " " + (i.detail || "") + " " + (i.tma || "")).includes(w))).slice(0, 12);
    const fut = futurePlan();
    out.innerHTML = hits.length ? hits.map(i => { const when = isDone(i.id) ? "Done ✓" : (fut.find(d => (d.entries || []).some(e => e.id === i.id)) || {}).date; return `<button type="button" data-hit="${i.id}"><span class="chip ${i.module}">${i.module}</span><span style="flex:1;min-width:0"><strong style="font-size:14px">${esc(i.title)}</strong><br><span class="small muted">${when === "Done ✓" ? when : when ? "Planned " + nice(when) : ""}</span></span></button>`; }).join("") : `<div class="muted" style="padding:10px">Nothing found.</div>`;
    out.hidden = false;
    $$("[data-hit]").forEach(b => b.addEventListener("click", () => { out.hidden = true; q.value = ""; openEntry(null, null, BYID[b.dataset.hit]); }));
  });
  document.addEventListener("click", ev => { if (!ev.target.closest(".search")) out.hidden = true; });
  q.addEventListener("keydown", ev => { if (ev.key === "Escape") { out.hidden = true; q.blur(); } });
}

/* ---------------- weather chip (Madinah) ---------------- */
async function weather() {
  try {
    const r = await fetch("https://api.open-meteo.com/v1/forecast?latitude=24.4672&longitude=39.6111&current=temperature_2m,weather_code&timezone=auto");
    const j = await r.json(); const c = j.current; const code = c.weather_code;
    const lab = code === 0 ? "clear" : code <= 3 ? "partly cloudy" : code <= 48 ? "foggy" : code <= 67 ? "rain" : code <= 77 ? "snow" : code <= 82 ? "showers" : "storms";
    const w = $("#wx"); w.innerHTML = `${ic("sun", 14, "var(--warn)")} Madinah · ${Math.round(c.temperature_2m)}° · ${lab}`; w.style.display = "inline-flex"; w.style.gap = "6px"; w.style.alignItems = "center"; w.hidden = false;
  } catch (e) { /* offline */ }
}

/* ---------------- start ---------------- */
load(); applyPreDone(); rebuildItems();
$("#night").addEventListener("click", () => { S.night = !S.night; save(); render(); });
setupSearch();
initFolder().then(render);
render();
setInterval(timerLoop, 1000);
document.addEventListener("visibilitychange", () => { if (!document.hidden && S.today && S.today.date !== todayISO()) { invalidate(); render(); } });
weather();
if ("serviceWorker" in navigator && location.protocol === "https:") navigator.serviceWorker.register("sw.js").catch(() => { /* offline support unavailable */ });
