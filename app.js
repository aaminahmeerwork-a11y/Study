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
    blocks: null, skip: [], later: {}, badges: {}, lastBackup: 0, night: false, model: "claude-sonnet-5-5", chat: [], preDone: false,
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
  if (S.settings && S.settings.rules) { newPlanItems(dl); BYID = Object.fromEntries(ITEMS.map(i => [i.id, i])); return; }
  // M248: reading and computer work waits until after Ramadan, then is done properly before TMA 06; TMA 03 and 04 get two days at most
  const M248_STUDY_FROM = "2027-03-09";
  for (const it of ITEMS) if (it.module === "M248" && (it.type === "read" || it.type === "computer" || (it.type === "tma" && it.tma === "TMA 06")) && !(it.not_before && it.not_before > M248_STUDY_FROM)) it.not_before = M248_STUDY_FROM;
  const exd = dl["M248|Exam"];
  if (exd && exd.cutoff) for (const it of ITEMS) {
    if (/^M248-EXREV/.test(it.id)) it.not_before = P.addDays(exd.cutoff, -8);
    if (it.id === "M248-EXAM") it.not_before = P.addDays(exd.cutoff, -1);
  }
  BYID = Object.fromEntries(ITEMS.map(i => [i.id, i]));
  if (S.progress) {
    const skip = new Set(minModeSkips()), two = 2 * tickPace();
    for (const t of ["TMA 03", "TMA 04"]) {
      const qs = ITEMS.filter(i => i.module === "M248" && i.tma === t && i.type === "tma" && !skip.has(i.id));
      const tot = qs.reduce((a, i) => a + (i.minutes || 0), 0);
      if (tot > two) qs.forEach(i => { i.minutes = Math.round(i.minutes * two / tot); });
    }
  }
}
/* ---------- the plan from 17 Dec 2026 ----------
   One module a day; 2 days off a week; M248 only for its TMAs (2 days each, TMA 06 1 day) and past papers at the end;
   M348 finished before its EMA window and MST374 before its emTMA window; a buffer that grows to 10 study days by Ramadan;
   the hours a day are worked out as the least that meets all of this (Ramadan half, or less when ahead). */
const NP_FROM = "2026-12-17", RAM_FROM = "2027-02-08", RAM_TO = "2027-03-08", PP_FROM = "2027-05-11";
const FLIGHTS = ["2027-01-04", "2027-01-05", "2027-01-06", "2027-02-05", "2027-02-06", "2027-02-07"];
const PLAN_CUT = { "MST374|TMA 03": "2027-04-09", "M348|EMA": "2027-04-25", "MST374|TMA 04": "2027-05-10" };
const WINDOW_FROM = { "M348|EMA": "2027-03-11", "MST374|TMA 04": "2027-04-10" };
// aimed at the cut-off itself (27 Dec 2026: MST374 TMA 02, after the switch to M348 until 3 Jan)
const NO_BUFFER = ["MST374|TMA 02"];
// "finish and submit" is only the submitting (each question is done as it comes in the units)
const SUBMIT_ONLY = ["M348|TMA 03"];
const M248_DAYS = { "TMA 03": 2, "TMA 04": 2, "TMA 05": 2, "TMA 06": 1 };
const fmtH = m => { m = Math.round((m || 0) / 5) * 5; const h = Math.floor(m / 60), r = m % 60; return h + "h" + (r ? " " + r + "m" : ""); };
function stWith(H, R) { const st = Object.assign({}, P.DEFAULT_SETTINGS, S.settings); st.rules = Object.assign({}, st.rules, { H, R }); return st; }
function isStudyDay(d) { return P.cap(d, stWith(300, 150)) > 0; }
function studyDaysBack(d, n) { let x = d, k = 0, g = 0; while (k < n && g < 200) { x = P.addDays(x, -1); g++; if (isStudyDay(x)) k++; } return x; }
function bufferAt(d) { const a = P.daysBetween(NP_FROM, d), b = P.daysBetween(NP_FROM, RAM_FROM); return Math.round(10 * Math.max(0, Math.min(1, a / b))); }
function newPlanItems(dl) {
  for (const it of ITEMS) {
    const k = it.module + "|" + it.tma;
    if (it.finish && it.module !== "M248" && dl[k]) {
      let cut = dl[k].cutoff; if (PLAN_CUT[k] && PLAN_CUT[k] < cut) cut = PLAN_CUT[k];
      const b = NO_BUFFER.includes(k) ? 0 : bufferAt(cut); it.target = b ? studyDaysBack(cut, b) : cut;
      const own = (S.deadlines || {})[k]; if (own && own.target && own.target < it.target) it.target = own.target;
    }
    if (WINDOW_FROM[k] && it.type === "tma") it.not_before = WINDOW_FROM[k];
    if (it.finish && SUBMIT_ONLY.includes(k)) it.minutes = 15;
  }
  // all unit work done before each EMA window (with the buffer)
  const CONTENT_BY = { M348: "2027-03-05", MST374: "2027-04-09" };
  for (const m of Object.keys(CONTENT_BY)) { const by = (S.settings.rules || {}).contentNoBuffer ? CONTENT_BY[m] : studyDaysBack(CONTENT_BY[m], bufferAt(CONTENT_BY[m])); for (const it of ITEMS) if (it.module === m && it.type !== "tma" && it.type !== "marker" && it.tma !== "UNIT10") it.aimBy = by; }
  // each M248 TMA can only be worked on from its own first day
  for (const t of Object.keys(M248_DAYS)) {
    const d = dl["M248|" + t]; if (!d) continue;
    let x = d.cutoff; for (let k = 0; k < M248_DAYS[t]; k++) x = studyDaysBack(x, 1);
    const own = ((S.settings.rules || {}).m248Dates || {})[t]; if (own && own.length) x = own[0];
    for (const it of ITEMS) if (it.module === "M248" && it.tma === t && it.type === "tma") { it.not_before = x; it.ownDay = true; }
  }
  // M248 exam: past papers only, from when the other two modules are done
  const exi = ITEMS.findIndex(i => i.id === "M248-EXAM");
  ITEMS = ITEMS.filter(i => !/^M248-EXREV/.test(i.id));
  const exCut = (dl["M248|Exam"] || {}).cutoff || "2027-06-04";
  const pp = []; let n = 0; const ppId = () => "M248-PP-" + String(++n).padStart(2, "0");
  // 1) revision by unit, using the past-paper questions sorted by unit
  M248_UNITS.forEach(([u, t, q]) => pp.push({ id: ppId(), module: "M248", type: "tma", tma: "Exam", minutes: 180, title: "Unit " + u + " revision: past-paper questions", sub: t + " (" + q + " questions from past papers; do as many as you can in the time)", file: "materials/m248-past-papers/by-unit/Unit_" + String(u).padStart(2, "0") + "_all_papers.pdf", extras: n === 0 ? [{ title: "Question list by unit (spreadsheet)", file: "materials/m248-past-papers/M248_master_breakdown.xlsx" }] : undefined, not_after: P.addDays(exCut, -2) }));
  // 2) full past papers, newest first; 3) a second go at each paper, newest first
  M248_PAPERS.forEach(([f, lab]) => pp.push({ id: ppId(), module: "M248", type: "tma", tma: "Exam", minutes: 180, title: "Past paper: " + lab, sub: "Do the full paper under exam timing, then mark it", file: "materials/m248-past-papers/" + f, not_after: P.addDays(exCut, -2) }));
  M248_PAPERS.forEach(([f, lab]) => pp.push({ id: ppId(), module: "M248", type: "tma", tma: "Exam", minutes: 180, title: "Second go: " + lab + " paper", sub: "Redo it without looking at your first attempt, then mark it", file: "materials/m248-past-papers/" + f, not_after: P.addDays(exCut, -2) }));
  const ei = ITEMS.findIndex(i => i.id === "M248-EXAM"); if (ei >= 0) { ITEMS.splice(ei, 0, ...pp); ITEMS[ei + pp.length].not_before = P.addDays((dl["M248|Exam"] || {}).cutoff || "2027-06-04", -1); }
}
const M248_UNITS = [[1, "Exploring and interpreting data", 65], [2, "Modelling variation", 46], [3, "Models for discrete data", 26], [4, "Population means and variances", 16], [5, "Events occurring at random and population quantiles", 32], [6, "Normal distributions", 29], [7, "Point estimation", 30], [8, "Interval estimation", 59], [9, "Testing hypotheses", 58], [10, "Nonparametric and goodness-of-fit tests", 21], [11, "Regression", 38], [12, "Transformations and the modelling process", 22]];
const M248_PAPERS = [["M248-202506.pdf", "June 2025"], ["M248-202406.pdf", "June 2024"], ["M248-202306.pdf", "June 2023"], ["M248-202206.pdf", "June 2022"], ["M248-202106.pdf", "June 2021"], ["M248-202006.pdf", "June 2020"], ["M248-201906.pdf", "June 2019"], ["M248-201806.pdf", "June 2018"], ["M248-201706.pdf", "June 2017"], ["M248-201606.pdf", "June 2016"], ["M248-201506.pdf", "June 2015"], ["M248-201406.pdf", "June 2014"], ["M248-201306.pdf", "June 2013"], ["M248-201210.pdf", "Oct 2012"], ["M248-201110.pdf", "Oct 2011"], ["M248-201010.pdf", "Oct 2010"], ["M248-200910.pdf", "Oct 2009"], ["M248-200810.pdf", "Oct 2008"], ["M248-200710.pdf", "Oct 2007"], ["M248-200610.pdf", "Oct 2006"], ["M248-200510.pdf", "Oct 2005"], ["M248-200410.pdf", "Oct 2004"], ["M248-200310.pdf", "Oct 2003"]];
// the days given to M248 TMAs: the study days just before each cut-off
function m248Days() {
  const out = {};
  for (const t of Object.keys(M248_DAYS)) {
    const d = deadlines().find(x => x.module === "M248" && x.tma === t); if (!d || submitted("M248|" + t)) continue;
    const own = ((S.settings.rules || {}).m248Dates || {})[t];
    if (own && own.length) { for (const x of own) out[x] = "M248"; continue; }
    let x = d.cutoff; for (let k = 0; k < M248_DAYS[t]; k++) { x = studyDaysBack(x, 1); out[x] = "M248"; }
  }
  return out;
}
// one module only from a date until one of its TMAs is finished (e.g. M348 only until TMA 03 is in)
function holdOpt() { const h = (S.settings.rules || {}).hold; if (!h) return null; const f = ITEMS.find(i => i.finish && i.module + "|" + i.tma === h.until); return f ? { module: h.module, from: h.from, finishId: f.id } : null; }
function npOpts(H, R, extra) {
  const md = m248Days();
  // alternating modules: blocks of `len` study days, M348 and MST374 taking turns (M248 days stay as they are)
  const alt = (S.settings.rules || {}).alternate;
  if (alt) {
    // phases: [{from, len}] — len study days per module turn (0 = no alternating, plan picks freely)
    const phases = alt.phases || [{ from: alt.from, len: alt.len }];
    let i = 0, cur = 0; const st = stWith(H, R);
    for (let d = phases[0].from; d <= "2027-06-04"; d = P.addDays(d, 1)) {
      const ph = phases.filter(p => p.from <= d).pop(); if (!ph || !ph.len) continue;
      if (P.cap(d, st) <= 0 || md[d]) continue;
      const ov = (alt.dayModule || {})[d]; if (ov && alt.order.includes(ov)) { cur = alt.order.indexOf(ov); i = 0; }
      md[d] = alt.order[cur]; if (++i >= ph.len) { i = 0; cur = 1 - cur; }
    }
  }
  // days you've given to one module (e.g. M348 only until 3 Jan)
  if (!alt) for (const b of S.blocks || []) {
    if (!b.module || b.off) continue;
    let to = b.to; if (!to && b.until) { const it = ITEMS.find(i => i.finish && i.module + "|" + i.tma === b.until); to = it ? (it.target || it.cutoff) : null; }
    if (!to || !b.from) continue;
    for (let d = b.from; d <= to; d = P.addDays(d, 1)) if (!md[d]) md[d] = b.module;
  }
  return Object.assign({ evenDates: (S.settings.rules || {}).evenDates || [], settings: stWith(H, R), blocks: blocks(), paceRatio: paceRatio(), fixed: true, oneModule: true, unitStop: true, moduleDays: md,
    lastModule: "M248", hold: holdOpt() }, extra || {});
}
function npFeasible(H, R, start, state, usedToday) {
  const o = npOpts(H, R, { end: "2027-06-04" });
  // today only has what's left after the work already ticked today
  if (usedToday) { const st = o.settings; const c = P.cap(start, st); if (c > 0) st.dayMins = Object.assign({}, st.dayMins, { [start]: Math.max(0, Math.round(c - usedToday)) }); }
  const days = P.plan(ITEMS, state, start, o);
  const f = finishDates(days);
  // unit work must be done by its aimBy date
  const lastDay = {}; for (const d of days) for (const e of d.entries || []) { const it = BYID[e.id]; if (it && it.aimBy) lastDay[it.module] = d.date; }
  for (const it of ITEMS) if (it.aimBy && lastDay[it.module] && lastDay[it.module] > it.aimBy) return false;
  // M248 TMAs must still be in by their cut-offs
  for (const it of ITEMS) if (it.finish && it.module === "M248" && it.ownDay !== undefined) {}
  for (const d of deadlines()) {
    if (d.module !== "M248" || !M248_DAYS[d.tma]) continue; const k = "M248|" + d.tma;
    if (submitted(k)) continue; if (!f[k] || f[k] > d.cutoff) return false;
  }
  for (const it of ITEMS) {
    if (!it.finish || it.module === "M248" || !it.target) continue;
    const k = it.module + "|" + it.tma; if (submitted(k) || (S.skippedTMAs || {})[k]) continue;
    if (!f[k] || f[k] > it.target) return false;
  }
  return true;
}
// the least hours a day that meet every aim; Ramadan gets half, or less if you're ahead (more only if you're behind)
function solveHours() {
  const t = todayISO(), r = S.settings.rules;
  const key = t + "|" + JSON.stringify(S.settings.skipDates) + "|" + JSON.stringify(r.workDates || []) + "|" + JSON.stringify(S.skip) + "|" + JSON.stringify(S.deadlines);
  if (r.key === key) return false;
  const fresh = !(S.today && S.today.date === t);
  const start = fresh ? t : P.addDays(t, 1), state = fresh ? engineState() : projectedState();
  const used = fresh ? (S.log || []).filter(l => l.d === t).reduce((a, l) => a + (l.b || 0), 0) / Math.max(0.2, paceRatio()) : 0;
  let lo = 60, hi = 720;
  if (!npFeasible(hi, Math.round(hi / 2), start, state, used)) lo = hi;
  else while (hi - lo > 5) { const mid = Math.round((lo + hi) / 2 / 5) * 5; if (npFeasible(mid, Math.round(mid / 2), start, state, used)) hi = mid; else lo = mid; }
  let H = lo === 720 ? 720 : hi;
  if (!S.hoursLock) S.hoursLock = H;
  H = Math.max(H, S.hoursLock);
  let rl = 15, rh = H;
  if (!npFeasible(H, rh, start, state, used)) rl = rh;
  else while (rh - rl > 5) { const mid = Math.round((rl + rh) / 2 / 5) * 5; if (npFeasible(H, mid, start, state, used)) rh = mid; else rl = mid; }
  const R = Math.max(rh, 15);
  const changed = r.H !== H || r.R !== R;
  Object.assign(r, { H, R, key }); save();
  return changed;
}
function deadlines() {
  return PLAN.deadlines.map(d => Object.assign({}, d, S.deadlines[d.module + "|" + d.tma] || {})).sort((a, b) => a.cutoff < b.cutoff ? -1 : a.cutoff > b.cutoff ? 1 : 0);
}
const blocks = () => (S.blocks || PLAN.blocks).filter(b => b.off);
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
  if (S.settings && S.settings.rules) for (const it of ITEMS) if (it.module === "M248" && (it.type === "read" || it.type === "computer")) s.add(it.id);
  for (const key of Object.keys(S.scores || {})) if (hasScore(key)) { const [m, t] = key.split("|"); ITEMS.filter(i => i.module === m && i.tma === t && i.type === "tma").forEach(i => s.add(i.id)); }
  for (const key of Object.keys(S.skippedTMAs || {})) if (S.skippedTMAs[key]) { const [m, t] = key.split("|"); ITEMS.filter(i => i.module === m && i.tma === t && i.type === "tma").forEach(i => s.add(i.id)); }
  return Array.from(s);
}
// the plan works in "planned minutes"; how much of it you get through on a normal day is learned from your ticks
function factors() { return { read: 1, computer: 1, tma: 1 }; }
function normalCap() { const st = Object.assign({}, P.DEFAULT_SETTINGS, S.settings, { dayMins: {} }); const xs = []; for (let i = 0, d = todayISO(); i < 28; i++, d = P.addDays(d, 1)) { const c = P.cap(d, st); if (c) xs.push(c); } xs.sort((a, b) => a - b); return xs.length ? xs[Math.floor(xs.length / 2)] : 420; }
function tickPace() {
  const by = {}, t = todayISO();
  for (const l of S.log || []) { if (l.d >= t) continue; const it = BYID[l.id]; const b = l.b != null ? l.b : it ? it.minutes || 0 : 0; by[l.d] = (by[l.d] || 0) + b; }
  const nc = normalCap();
  const days = Object.keys(by).sort().filter(d => by[d] >= 60 && by[d] <= nc * 1.5).slice(-10).map(d => by[d]).sort((a, b) => a - b);
  if (days.length < 3) return 240;
  return Math.max(60, days[Math.floor(days.length / 2)]);
}
// how much planned work you get through per hour you set for a day, learned from your recent days
function paceRatio() {
  const by = {}, t = todayISO(), st = Object.assign({}, P.DEFAULT_SETTINGS, S.settings);
  for (const l of S.log || []) { if (l.d >= t) continue; const it = BYID[l.id]; by[l.d] = (by[l.d] || 0) + (l.b != null ? l.b : it ? it.minutes || 0 : 0); }
  const rs = Object.keys(by).sort().map(d => { const c = P.cap(d, st); return c >= 120 && c <= 600 && by[d] >= 60 && by[d] <= c * 1.5 ? by[d] / c : null; }).filter(x => x != null).slice(-10).sort((a, b) => a - b);
  if (rs.length < 3) return tickPace() / normalCap();
  return rs[Math.floor(rs.length / 2)];
}
function engineState(extra) { return Object.assign({ progress: S.progress, factor: factors(), lastStudied: S.lastStudied, skip: skipList(), later: S.later || {}, moved: S.moved || {}, pins: S.pins || {} }, extra || {}); }
function projectedState() {
  const st = engineState(); const prog = Object.assign({}, S.progress);
  if (S.today) for (const e of S.today.entries) if (!e.done && !e.stretch) P.applyEntry(prog, ITEMS, e, st.factor[BYID[e.id].type] || 1);
  const last = Object.assign({}, S.lastStudied); if (S.today && S.today.module && S.today.entries.length) last[S.today.module] = S.today.date;
  return Object.assign(st, { progress: prog, lastStudied: last });
}
// each day gets what the aim dates need (+15%), at least 3 hours and at most 5 hours of planned work;
// the last week before the M248 exam is M248 revision only
const DAY_FLOOR = 180, DAY_CAP = 300, RAMADAN_END = "2027-03-09";
// after Ramadan a day can use all the hours you set for it; before then it stops at 5 hours of planned work
const dayCapOf = (d, c0) => d > RAMADAN_END ? c0 : Math.min(DAY_CAP, c0);
function m248Week() { const ex = deadlines().find(d => d.module === "M248" && d.tma === "Exam"); if (!ex) return null; return { from: P.addDays(ex.cutoff, -8), to: P.addDays(ex.cutoff, -1), module: "M248" }; }
function planOpts(extra) { if (S.settings.rules) return npOpts(S.settings.rules.H, S.settings.rules.R, extra); return Object.assign({ settings: S.settings, blocks: blocks(), paceRatio: paceRatio(), spreadOff: (S.settings.skipDates || []).slice(), spread: true, floor: DAY_FLOOR, capMaxOf: dayCapOf, margin: 1.15, exclusive: m248Week() }, extra || {}); }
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
const planSig = () => JSON.stringify([S.deadlines, S.settings, S.minMode, S.skip, S.skippedTMAs, S.scores]);
function ensureToday() {
  const t = todayISO();
  if (S.settings.rules) solveHours();
  // put back anything ticked today that has gone missing from today's list
  if (S.today && S.today.date === t) {
    const have = new Set(S.today.entries.filter(e => e.done).map(e => e.id + "|" + (e.pFrom || "")));
    const seen = new Set(S.today.entries.map(e => e.id));
    const back = (S.log || []).filter(l => l.d === t && BYID[l.id] && !seen.has(l.id)).map(l => ({ id: l.id, mins: l.b != null ? l.b : BYID[l.id].minutes || 0, part: "all", done: true, doneAt: l.t, fromLog: true }));
    if (back.length) { S.today.entries = back.concat(S.today.entries); if (S.today.kind !== "work") S.today.kind = "work"; save(); }
  }
  if (S.today && S.today.date === t && (S.today.sig === planSig() || S.today.entries.some(e => e.done) || S.today.sig === undefined)) { if (S.today.sig === undefined) { S.today.sig = planSig(); save(); } addPinned(); return; }
  // anything already ticked today always stays on today's list, even when the list is rebuilt
  const kept = S.today && S.today.date === t ? S.today.entries.filter(e => e.done || e.pinned)
    : (S.log || []).filter(l => l.d === t && BYID[l.id]).map(l => ({ id: l.id, mins: l.b != null ? l.b : BYID[l.id].minutes || 0, part: "all", done: true, doneAt: l.t, fromLog: true }));
  const day = P.plan(ITEMS, engineState(), t, planOpts({ maxDays: 1 }))[0];
  const keptIds = new Set(kept.map(e => e.id));
  let fresh = day && day.entries ? day.entries.filter(e => !keptIds.has(e.id)).map(e => Object.assign(e, { done: false })) : [];
  if (kept.length && day && day.cap) { let room = day.cap - kept.filter(e => e.done).reduce((a, e) => a + (e.mins || 0), 0); fresh = fresh.filter(e => { if (e.moved) return true; if (room <= 0) return false; room -= e.mins; return true; }); }
  S.today = { date: t, module: day ? day.module || null : kept.length ? BYID[kept[0].id].module : null, kind: !day ? (kept.length ? "work" : "done") : day.off && !kept.length ? "off" : day.free && !kept.length ? "free" : "work",
    entries: kept.concat(fresh), sig: planSig() };
  // if today's work is already done, don't hand out tomorrow's items as extras
  if (!kept.some(e => e.done) || fresh.length) addStretch();
  if (S.settings.rules && FLIGHTS.includes(t) && !S.today.entries.length) {
    const skip = new Set(skipList());
    const cs = ITEMS.filter(i => i.module === "MST374" && i.type === "computer" && (S.progress[i.id] || 0) < 0.999 && !skip.has(i.id)).slice(0, 2);
    if (cs.length) { S.today.kind = "work"; S.today.module = "MST374"; S.today.entries = cs.map(i => ({ id: i.id, mins: i.minutes || 0, part: "all", done: false, extra: true, stretch: true, offline: true })); }
  }
  addPinned();
  invalidate(); save();
}
// work added to one particular day on top of the plan (e.g. redoing MST374 Unit 1); it stays on that day's list even if the list is rebuilt
function addPinned() {
  const t = todayISO();
  if (!S.today || S.today.date !== t) return;
  const have = new Set(S.today.entries.map(e => e.id)); let added = false;
  const pin = S.pinToday;
  if (pin && pin.date === t) for (const id of pin.ids) if (BYID[id] && !have.has(id) && (S.progress[id] || 0) < 0.999) { S.today.entries.push({ id, mins: BYID[id].minutes || 0, part: "all", done: false, extra: true, pinned: true }); added = true; }
  // extras set out for particular days (e.g. a unit a day, 14–19 Dec 2026): added once, on top of the normal plan,
  // and the plan doesn't count on them; anything left just goes back into normal order
  const pd = (S.pinDays || {})[t];
  if (pd && !(S.pinDaysDone || {})[t]) {
    for (const id of pd) if (BYID[id] && !have.has(id) && (S.progress[id] || 0) < 0.999) { S.today.entries.push({ id, mins: BYID[id].minutes || 0, part: "all", done: false, extra: true, stretch: true }); have.add(id); added = true; }
    S.pinDaysDone = S.pinDaysDone || {}; S.pinDaysDone[t] = true; added = true;
  }
  if (added) { if (S.today.kind !== "work") S.today.kind = "work"; save(); }
}
// until Ramadan, two extra items go on the end of each study day; the plan never counts on them, so missing them never piles up
const STRETCH_UNTIL = "2027-06-04";
function addStretch() {
  const T = S.today; if (!T || T.date > STRETCH_UNTIL || T.kind !== "work" || !T.entries.length) return;
  if (T.entries.some(e => { const it = BYID[e.id]; return it && it.finish && /^TMA/.test(it.tma || ""); })) return;
  const st = engineState(); const own = T.entries.filter(x => !(S.moved || {})[x.id]); let m = BYID[(own.length ? own : T.entries)[(own.length ? own : T.entries).length - 1].id].module;
  for (let k = 0; k < 2; k++) {
    let e = P.nextEntry(ITEMS, st, m, T.entries, T.date);
    if (!e && !S.settings.rules) for (const m2 of MODS) { if (m2 === m) continue; e = P.nextEntry(ITEMS, st, m2, T.entries, T.date); if (e) { m = m2; break; } }
    if (!e) break;
    if (S.settings.rules) {
      // never start a new unit as an extra
      const lastU = T.entries.map(x => BYID[x.id]).filter(x => x && x.type !== "tma" && x.unit).map(x => x.unit).pop(), it = BYID[e.id];
      if (it.type !== "tma" && lastU && it.unit && it.unit !== lastU) break;
      if (it.module === "M248" && !m248Days()[T.date] && !/^M248-PP/.test(it.id)) break;
    }
    T.entries.push(Object.assign(e, { done: false, extra: true, stretch: true }));
  }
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
  S.log.push({ id: e.id, t: Date.now(), d: todayISO(), m: it.module, timed: studied > 5 * 60000, b: Math.round(base), ty: it.type in DEFAULT_FACTOR ? it.type : "read" }); S.log = S.log.slice(-4000);
  // finishing a TMA ends the day: whatever is left moves to the next days
  let cleared = false;
  if (it.finish && /^TMA/.test(it.tma || "")) { const rest = S.today.entries.filter(x => !x.done); if (rest.length) { e.cleared = rest; S.today.entries = S.today.entries.filter(x => x.done); cleared = true; } }
  checkBadges(); invalidate(); save(); render();
  if (cleared || (it.finish && /^TMA/.test(it.tma || ""))) { toast(`${it.module} ${it.tma} done. That's it for today.`); return; }
  const left = S.today.entries.filter(x => !x.done).length;
  toast(left ? `Nice. ${left} to go.` : "Today's list is done. Well done!");
}
function untick(idx) {
  const e = S.today.entries[idx]; if (!e || !e.done) return;
  if (e.before != null && e.before > 0) S.progress[e.id] = e.before; else delete S.progress[e.id];
  e.done = false; const i = S.log.map(x => x.id).lastIndexOf(e.id); if (i >= 0) S.log.splice(i, 1);
  if (e.cleared) { S.today.entries = S.today.entries.concat(e.cleared); delete e.cleared; }
  invalidate(); save(); render();
}
function doNext() {
  const T = S.today; const m = T.module || pickModule();
  const e = P.nextEntry(ITEMS, engineState(), m, T.entries.filter(x => !x.done), todayISO());
  if (!e) { toast("Nothing left in this module."); return; }
  // the next piece is the rest of an item whose first part is already on the list: make that one the whole item
  const half = T.entries.find(x => x.id === e.id && !x.done && x.part === "start" && e.part === "rest");
  if (half) { half.mins += e.mins; half.part = "all"; invalidate(); save(); render(); toast(`Added the rest of ${entryLabel(half)}.`); return; }
  if (T.entries.some(x => x.id === e.id && x.pFrom === e.pFrom && !x.done)) { toast("That's already on today's list."); return; }
  T.module = m; T.kind = "work"; T.entries.push(Object.assign(e, { done: false })); invalidate(); save(); render();
}
// ↷ later: off today's list; comes back first on the next day that module is studied (after the TMA it was skipped for)
// ↷ move: pick a date; the item goes on that date's list (whatever the module) and stops holding up the rest of its module until then
function dueFor(id) {
  const it = BYID[id], ix = PLAN.items.findIndex(x => x.id === id);
  for (let j = ix; j < PLAN.items.length; j++) { const x = PLAN.items[j]; if (x.module === it.module && x.finish) { const k = x.module + "|" + x.tma; const d = deadlines().find(z => z.module + "|" + z.tma === k); if (submitted(k)) continue; return d || null; } }
  return null;
}
function putOff(idx) {
  const e = S.today.entries[idx]; if (!e || e.done) return;
  const due = dueFor(e.id), tmr = P.addDays(todayISO(), 1);
  const m = $("#modal"); m.classList.add("compact");
  $("#m-title").textContent = "Move to another day"; $("#m-sub").textContent = entryLabel(e);
  $("#m-body").innerHTML = `<div style="padding:18px;display:flex;flex-direction:column;gap:10px"><label class="f">Do it on<input class="in" type="date" id="mv-d" min="${tmr}" value="${tmr}"></label><div class="small" id="mv-w" style="color:var(--rose-ink,#b4234a)" hidden></div></div>`;
  $("#m-actions").innerHTML = `<button class="btn" id="m-close">Cancel</button><button class="btn pri" id="mv-go">Move</button>`;
  m.hidden = false;
  const inp = $("#mv-d"), w = $("#mv-w");
  const check = () => { const v = inp.value; if (due && v > due.cutoff) { w.textContent = `That's after the ${due.module} ${due.tma} cut-off (${nice(due.cutoff)}).`; w.hidden = false; } else w.hidden = true; };
  inp.addEventListener("input", check); check();
  const close = () => { m.hidden = true; m.classList.remove("compact"); };
  $("#m-close").addEventListener("click", close); m.onclick = ev => { if (ev.target === m) close(); };
  $("#mv-go").addEventListener("click", () => {
    const v = inp.value; if (!v || v <= todayISO()) return;
    S.moved = S.moved || {}; S.moved[e.id] = v;
    const pos = S.today.entries.indexOf(e); if (pos >= 0) S.today.entries.splice(pos, 1);
    close(); invalidate(); save(); render();
    toast(`Moved to ${nice(v, { weekday: "short", day: "numeric", month: "short" })}.`, () => { delete S.moved[e.id]; S.today.entries.splice(Math.min(pos, S.today.entries.length), 0, e); invalidate(); save(); render(); });
  });
}
// ⊘ never: dropped for good (bring it back from Resources)
function dropForGood(idx) {
  const e = S.today.entries[idx]; if (!e || e.done) return;
  S.skip = Array.from(new Set((S.skip || []).concat(e.id))); if (S.later) delete S.later[e.id];
  S.today.entries.splice(idx, 1); S.today.sig = planSig(); invalidate(); save(); render();
  toast("Dropped for good.", () => { S.skip = S.skip.filter(x => x !== e.id); S.today.entries.splice(idx, 0, e); S.today.sig = planSig(); invalidate(); save(); render(); });
}
function removeExtra(idx) {
  const e = S.today.entries[idx]; if (!e || e.done || !e.extra) return;
  S.today.entries.splice(idx, 1); invalidate(); save(); render();
}
function pickModule() {
  const d = P.plan(ITEMS, engineState(), todayISO(), planOpts({ maxDays: 1, settings: Object.assign({}, S.settings, { offDays: [], extraOff: [], skipDates: [] }) }))[0];
  return (d && d.module) || "MST374";
}

/* ---------------- stopwatch & pomodoro ---------------- */
function dayLog(d) { return S.daylog[d] = S.daylog[d] || { study: 0, brk: 0, breaks: 0 }; }
function closeSegment() {
  const T = S.timer, now = Date.now();
  if (T.mode === "study") { dayLog(P.toISO(new Date(T.since))).study += now - T.since; T.sinceTick += now - T.since; T.session = (T.session || 0) + (now - T.since); }
  if (T.mode === "break") dayLog(P.toISO(new Date(T.since))).brk += now - T.since;
  T.since = now;
}
function timerStudySinceTick() { const T = S.timer; return T.sinceTick + (T.mode === "study" ? Date.now() - T.since : 0); }
function resetTickClock() { const T = S.timer; if (T.mode === "study") { closeSegment(); } T.sinceTick = 0; }
function startStudy() { closeSegment(); S.timer.mode = "study"; S.timer.since = Date.now(); S.timer.breakEnd = 0; save(); render(); }
function startBreak() { closeSegment(); S.timer.mode = "break"; S.timer.since = Date.now(); S.timer.breakEnd = Date.now() + (S.timer.breakMin || 10) * 60000; dayLog(todayISO()).breaks++; S.timer.pomo = null; save(); render(); }
function stopTimer() { closeSegment(); S.timer.mode = "idle"; S.timer.breakEnd = 0; S.timer.pomo = null; save(); render(); }
function resetTimer() { closeSegment(); S.timer.mode = "idle"; S.timer.session = 0; S.timer.breakEnd = 0; S.timer.pomo = null; save(); render(); }
const sessionMs = () => (S.timer.session || 0) + (S.timer.mode === "study" ? Date.now() - S.timer.since : 0);
function startPomodoro() { closeSegment(); S.timer.mode = "study"; S.timer.since = Date.now(); S.timer.pomo = { phase: "work", end: Date.now() + S.pomo.work * 60000, len: S.pomo.work * 60000 }; save(); render(); }
function todayStudied() { const l = dayLog(todayISO()); return l.study + (S.timer.mode === "study" && P.toISO(new Date(S.timer.since)) === todayISO() ? Date.now() - S.timer.since : 0); }
function todayBreaks() { const l = dayLog(todayISO()); return l.brk + (S.timer.mode === "break" ? Date.now() - S.timer.since : 0); }
let audioCtx = null;
function addManual(d, ms) {
  dayLog(d).study += ms;
  const rec = { d, ms, t: Date.now(), samples: [] };
  const logs = S.log.filter(x => x.d === d && x.timed === false && x.b >= 10);
  const sumB = logs.reduce((a, x) => a + x.b, 0);
  if (sumB > 0) { const ratio = (ms / 60000) / sumB; if (ratio > 0.3 && ratio < 6) { for (const ty of new Set(logs.map(x => x.ty))) { S.samples[ty] = (S.samples[ty] || []).concat(ratio).slice(-30); rec.samples.push([ty, ratio]); } } }
  S.manual = (S.manual || []).concat(rec).slice(-200); invalidate(); save();
}
function undoManual() {
  const rec = (S.manual || []).pop(); if (!rec) return;
  const l = dayLog(rec.d); l.study = Math.max(0, l.study - rec.ms);
  for (const [ty, r] of rec.samples || []) { const a = S.samples[ty] || []; const i = a.lastIndexOf(r); if (i >= 0) a.splice(i, 1); }
  invalidate(); save();
}
function openAddTime() {
  const m = $("#modal"); m.classList.remove("wide"); m.classList.add("compact"); $("#m-title").textContent = "Add time"; $("#m-sub").textContent = "";
  const last = (S.manual || [])[(S.manual || []).length - 1];
  $("#m-body").innerHTML = `<div style="padding:18px;display:flex;flex-direction:column;gap:14px">
    <div class="row"><label class="f">Day<input class="in" type="date" id="at-d" value="${todayISO()}" max="${todayISO()}"></label>
    <label class="f">Hours<input class="in" type="number" min="0" max="16" step="1" id="at-h" value="0" style="width:90px"></label>
    <label class="f">Minutes<input class="in" type="number" min="0" max="59" step="5" id="at-m" value="0" style="width:90px"></label></div>
    ${last ? `<div class="row"><span class="small muted">Last added: ${ownTime(last.ms)} on ${nice(last.d)}</span><button class="btn line" id="at-undo">Undo</button></div>` : ""}</div>`;
  $("#m-actions").innerHTML = `<button class="btn pri" id="at-add">Add</button><button class="btn" id="m-close">Close</button>`;
  m.hidden = false; $("#at-h").focus();
  const close = () => { m.hidden = true; };
  $("#m-close").addEventListener("click", close); m.onclick = ev => { if (ev.target === m) close(); };
  $("#at-add").addEventListener("click", () => {
    const d = $("#at-d").value || todayISO(), ms = (Math.max(0, +$("#at-h").value || 0) * 60 + Math.max(0, +$("#at-m").value || 0)) * 60000;
    if (!ms) { toast("Enter some time first."); return; } if (d > todayISO()) { toast("Pick today or an earlier day."); return; }
    addManual(d, ms); close(); toast(`Added ${ownTime(ms)}.`); render();
  });
  const u = $("#at-undo"); if (u) u.addEventListener("click", () => { undoManual(); close(); toast("Undone."); render(); });
}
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
    T.pomo = { phase: "break", end: now + S.pomo.brk * 60000, len: S.pomo.brk * 60000 }; save(); if (tab === "today") render();
  } else if (T.mode === "break" && ((T.pomo && now >= T.pomo.end) || (!T.pomo && T.breakEnd && now >= T.breakEnd))) {
    chime(); T.breakEnd = 0;
    if (T.pomo) { closeSegment(); T.mode = "idle"; T.pomo = null; }
    save(); toast("Break's over."); if (tab === "today") render();
  }
  const c = $("#clock"); if (c) c.textContent = clockFmt(sessionMs());
  const bc = $("#breakClock"); if (bc) bc.textContent = T.mode === "break" ? clockFmt(now - T.since).slice(3) : "";
  const st = $("#studied"); if (st) st.textContent = ownTime(todayStudied());
  const bk = $("#breaks"); if (bk) bk.textContent = ownTime(todayBreaks());
  const pr = $("#pomoRing"); if (pr && T.pomo) { const left = Math.max(0, T.pomo.end - now); pr.setAttribute("stroke-dasharray", `${(left / T.pomo.len * 163.4).toFixed(1)} 163.4`); const pt = $("#pomoTime"); if (pt) pt.textContent = clockFmt(left).slice(3); }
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
  plan: '<rect x="3" y="4" width="18" height="17" rx="3"/><path d="M3 9h18M8 2v4M16 2v4M7 13h4M7 17h7"/>',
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
const statusHtml = (f, target, cutoff) => !f ? `<span class="muted">Not in the plan yet</span>` : f <= target ? `<span class="ok">On track</span>` : f <= cutoff ? `<span class="warnc">A bit close</span>` : `<span class="warnc">Request an extension</span>`;
const typeIcon = it => it.type === "read" ? "book" : it.type === "computer" ? "code" : it.finish ? "target" : "pen";

/* ---------------- shell ---------------- */
const TABS = [["today", "Today"], ["calendar", "Calendar"], ["deadlines", "Deadlines"], ["grades", "Grades"], ["resources", "Resources"], ["settings", "Settings"]];
let tab = "today";
function renderSide() {
  $("#side").innerHTML = `<div class="brand"><span class="logo">${ic("book", 20, "var(--ink)")}</span>Study</div>
    ${TABS.map(([k, l]) => `<button type="button" class="nav" data-tab="${k}" aria-current="${tab === k ? "page" : "false"}">${ic(k === "quotes" ? "spark" : k, 18)}${l}</button>`).join("")}
`;
  $$("#side [data-tab]").forEach(b => b.addEventListener("click", () => go(b.dataset.tab)));
}
function go(t) { tab = t; render(); window.scrollTo(0, 0); }
function render() {
  document.documentElement.dataset.theme = S.night ? "night" : "light"; applyTexture();
  $("#night").setAttribute("aria-pressed", S.night); $("#night").innerHTML = S.night ? `${ic("sun", 16)}Day mode` : `${ic("moon", 16)}Night mode`;
  renderSide();
  ({ today: renderToday, progress: renderProgress, calendar: renderCalendar, deadlines: renderDeadlines, grades: renderGrades, resources: renderResources, settings: renderSettings, plan: renderDailyPlan })[tab]();
  timerLoop();
}
let toastT = 0;
function toast(msg, undo) {
  const t = $("#toast"); t.textContent = msg; t.hidden = false; clearTimeout(toastT);
  if (undo) { const b = document.createElement("button"); b.type = "button"; b.className = "tundo"; b.textContent = "Undo"; b.addEventListener("click", () => { t.hidden = true; undo(); }); t.append(" ", b); }
  toastT = setTimeout(() => { t.hidden = true; }, undo ? 6000 : 2600);
}
const allQuotes = () => PLAN.quotes.filter(q => !/Qur'an|Bukhari|Muslim/.test(q.s)).concat(S.quotes || []).filter(q => !(S.quoteHidden || []).includes(q.q));
let sessionQuote = null;
const quoteFor = () => {
  const Q = allQuotes(); if (!Q.length) return { q: "", s: "" };
  if (sessionQuote && Q.some(x => x.q === sessionQuote.q)) return sessionQuote;
  let last = null; try { last = localStorage.getItem("study.lastQuote"); } catch (e) {}
  const pool = Q.length > 1 ? Q.filter(x => x.q !== last) : Q;
  sessionQuote = pool[Math.floor(Math.random() * pool.length)];
  try { localStorage.setItem("study.lastQuote", sessionQuote.q); } catch (e) {}
  return sessionQuote;
};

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
  const dots = Array.from({ length: 7 }, (_, i) => { const d = P.addDays(todayISO(), i - 6); const off = P.cap(d, S.settings) === 0 && !studiedOn(d); return `<span title="${nice(d)}" style="width:14px;height:14px;border-radius:5px;background:${studiedOn(d) ? "#E89AAE" : off ? "transparent" : "var(--card)"};${off ? "border:1.5px dashed var(--muted)" : ""}"></span>`; }).join("");
  const r1 = [["MST374", "70+", Math.min(100, Math.round(modPct("MST374")))], ["M348", "70+", modPct("M348")], ["M248", "55+", modPct("M248")]];
  const backupDue = !S.lastBackup || Date.now() - S.lastBackup > 7 * 864e5;
  const sunday = new Date().getDay() === 0;
  let html = `<div class="row" style="justify-content:space-between;align-items:flex-end">
      <div style="display:flex;flex-direction:column;gap:8px"><h1>${nice(T.date, { weekday: "long", day: "numeric", month: "long" })}</h1>
      <div class="chips">${T.module ? `<span class="chip ${T.module}">${T.module} day</span>` : `<span class="chip">${T.kind === "off" ? "Day off" : T.kind === "free" ? "Free day" : "All done"}</span>`}</div></div>
      </div>`;
  html += `<div class="grid g4">
    <section class="tile" style="background:var(--lilac)">${ring(pct, 76, 9, "#B9A5EA", `Today ${pct}% done`)}<div class="big">${done} / ${tot}</div></section>
    <section class="tile" style="background:var(--rose)"><span style="width:50px;height:50px;border-radius:16px;background:var(--card);display:flex;align-items:center;justify-content:center">${ic("flame", 26, "var(--warn)")}</span><div style="display:flex;flex-direction:column;gap:6px"><div class="big">${st} day${st === 1 ? "" : "s"}</div><div style="display:flex;gap:4px">${dots}</div></div></section>
    <section class="tile" style="background:var(--butter)"><div style="display:flex;flex-direction:column;gap:5px;width:100%">${next ? `<div class="small muted">${next.module} ${esc(next.tma)}</div><div class="big">${daysTo === 0 ? "Today" : daysTo + " day" + (daysTo === 1 ? "" : "s")}</div>${bar(nextPct, "var(--M248)")}<div class="small muted">${nice(next.cutoff)} · ${nextPct}% done</div>` : `<div class="big">No deadlines</div>`}</div></section>
  </div>`;
  // today list
  let list = "";
  if (T.entries.length) {
    list = slotLists(T.entries);
  } else {
    list = `<div class="big" style="font-size:20px">${T.kind === "off" ? "Rest today. It's part of the plan." : T.kind === "free" ? "Nothing due today." : "Everything planned is finished."}</div>`;
  }
  const dk = T.dayKind || "normal";
  html += `<div class="grid g2"><section class="card">${list}
      <div class="row"><button class="btn line" id="t-next">Do the next one</button>${T.kind !== "work" && !T.entries.length ? `<button class="btn" id="t-anyway">Study anyway</button>` : ""}</div></section>
    <div style="display:flex;flex-direction:column;gap:14px">${timerCard()}
      <section class="card" id="t-quote" role="button" tabindex="0" title="Open the morning screen" style="background:var(--apricot);cursor:pointer"><blockquote style="margin:0;font-size:20px;line-height:1.4;font-weight:700">“${esc(q.q)}”</blockquote><div class="small muted">${esc(q.s)}</div></section></div></div>`;
  // module rings + deadlines
  html += `<div class="grid g3">${MODS.map(m => { const n = nextTMA(m); const seg = n ? tmaSegment(m, n.tma) : []; const p2 = pctOf(seg); const f = n && fin[m + "|" + n.tma];
      const status = !n ? `<span class="ok">All done</span>` : statusHtml(f, n.target, n.cutoff);
      return `<section class="card"><div class="row" style="justify-content:space-between"><span class="chip ${m}">${m}</span><span class="small">${status}</span></div><div class="row" style="gap:16px;flex-wrap:nowrap">${ring(modPct(m), 84, 10, `var(--${m})`, `${m} ${modPct(m)}% of the module`)}<div style="flex:1;display:flex;flex-direction:column;gap:6px">${n ? `<div class="small"><strong>${esc(n.tma)}</strong> · ${p2}%</div>${bar(p2, `var(--${m})`)}<div class="small muted">Cut-off ${nice(n.cutoff)}</div>` : ""}</div></div></section>`; }).join("")}</div>`;
  v.innerHTML = html;
  bindToday();
}
function slotLists(entries) {
  return `<ul class="items">${entries.map((e, k) => itemRow(e, k)).join("")}</ul>`;
}
function slotListsOld(entries) {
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
    ${!e.done ? `<span class="acts">${e.extra ? `<button type="button" class="xbtn" data-unextra="${i}" title="Take it off today" aria-label="Take ${esc(entryLabel(e))} off today's list">×</button>` : ""}<button type="button" class="xbtn" data-later="${i}" title="Move to another day" aria-label="Move ${esc(entryLabel(e))} to another day">↷</button><button type="button" class="xbtn" data-never="${i}" title="Never: drop it for good" aria-label="Drop ${esc(entryLabel(e))} for good">⊘</button></span>` : `<span style="color:var(--muted)">${ic(typeIcon(it), 18)}</span>`}</li>`;
}
function bindToday() {
  $$("[data-tick]").forEach(b => b.addEventListener("click", () => { const i = +b.dataset.tick; S.today.entries[i].done ? untick(i) : tick(i); }));
  $$("[data-open]").forEach(b => b.addEventListener("click", () => openEntry(S.today.entries[+b.dataset.open], +b.dataset.open)));
  $$("[data-day]").forEach(b => b.addEventListener("click", () => setDayLength(b.dataset.day)));
  $$("[data-go]").forEach(b => b.addEventListener("click", () => go(b.dataset.go)));
  const n = $("#t-next"); if (n) n.addEventListener("click", doNext);
  const tq = $("#t-quote"); if (tq) { tq.addEventListener("click", () => showMorning(false)); tq.addEventListener("keydown", ev => { if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); showMorning(false); } }); }
  $$("[data-later]").forEach(b => b.addEventListener("click", () => putOff(+b.dataset.later)));
  $$("[data-unextra]").forEach(b => b.addEventListener("click", () => removeExtra(+b.dataset.unextra)));
  $$("[data-never]").forEach(b => b.addEventListener("click", () => dropForGood(+b.dataset.never)));
  const a = $("#t-anyway"); if (a) a.addEventListener("click", () => { S.today.module = pickModule(); S.today.kind = "work"; doNext(); });
  const bk = $("#t-backup"); if (bk) bk.addEventListener("click", backup);
  const tt = $("#t-timer"); if (tt) tt.addEventListener("click", () => { if (S.timer.mode !== "study") startStudy(); });
  bindTimerButtons();
}

/* ---------------- Timer ---------------- */
function timerCard() {
  const T = S.timer, running = T.mode === "study", hasTime = sessionMs() > 0;
  const btns = T.mode === "break"
    ? `<button class="btn" style="background:var(--card)" data-tm="study">${ic("play", 14)}Back to work</button>`
    : running ? `<button class="btn" style="background:var(--card)" data-tm="stop">${ic("pause", 14)}Stop</button><button class="btn line" style="border-color:var(--ink)" data-tm="break">${ic("coffee", 16)}Break</button>`
    : `<button class="btn" style="background:var(--card)" data-tm="study">${ic("play", 14)}Start</button><button class="btn line" style="border-color:var(--ink)" data-tm="pomo">${ic("timer", 16)}Pomodoro</button>${hasTime ? `<button class="btn line" style="border-color:var(--ink)" data-tm="reset">Reset</button>` : ""}`;
  const pomo = T.pomo ? `<div class="row" style="gap:12px;flex-wrap:nowrap"><svg width="64" height="64" viewBox="0 0 64 64" role="img" aria-label="Pomodoro"><circle cx="32" cy="32" r="26" fill="none" stroke="rgba(255,255,255,.7)" stroke-width="7"/><circle id="pomoRing" cx="32" cy="32" r="26" fill="none" stroke="${T.pomo.phase === "work" ? "#B9A5EA" : "#E89AAE"}" stroke-width="7" stroke-linecap="round" stroke-dasharray="163.4 163.4" transform="rotate(-90 32 32)"/></svg><div><div class="small" style="font-weight:700">${T.pomo.phase === "work" ? "Pomodoro" : "Pomodoro break"}</div><div style="font-size:22px;font-weight:800" id="pomoTime"></div></div></div>` : "";
  return `<section class="card" style="background:var(--timerbg);color:var(--timerink)">
    ${pomo}
    <div class="clock" id="clock" style="font-size:52px">00:00:00</div>
    ${T.mode === "break" && !T.pomo ? `<div class="small" style="font-weight:700">On a break · <span id="breakClock"></span></div>` : ""}
    <div class="grid" style="grid-template-columns:repeat(2,minmax(0,1fr));gap:10px"><div style="padding:10px 12px;border-radius:14px;background:rgba(255,255,255,.6)"><div style="display:flex;gap:8px;align-items:center;font-size:18px;font-weight:800">${ic("book", 18)}<span id="studied">0m</span></div></div><div style="padding:10px 12px;border-radius:14px;background:rgba(255,255,255,.6)"><div style="display:flex;gap:8px;align-items:center;font-size:18px;font-weight:800">${ic("coffee", 18)}<span id="breaks">0m</span></div></div></div>
    <div class="row">${btns}<button class="btn line" style="border-color:var(--ink)" data-tm="add">Add time</button></div></section>`;
}
function bindTimerButtons() {
  $$("[data-tm]").forEach(b => b.addEventListener("click", () => {
    const k = b.dataset.tm; if (audioCtx == null) { try { audioCtx = new (window.AudioContext || window.webkitAudioContext)(); } catch (e) { /* */ } }
    if (k === "study") startStudy(); else if (k === "reset") resetTimer(); else if (k === "stop") stopTimer(); else if (k === "break") startBreak(); else if (k === "pomo") startPomodoro(); else if (k === "add") openAddTime();
  }));
}
function weekChart() {
  const wk = weekDays(), weekMs = wk.map(d => (S.daylog[d] ? S.daylog[d].study : 0) + (d === todayISO() && S.timer.mode === "study" ? Date.now() - S.timer.since : 0)), maxMs = Math.max(1, ...weekMs);
  return `<section class="card"><h2>Your study this week</h2><div style="display:flex;gap:10px;align-items:flex-end;height:170px">${wk.map((d, i) => `<div style="flex:1;display:flex;flex-direction:column;align-items:center;gap:6px;height:100%;justify-content:flex-end"><span class="small" style="font-weight:700">${weekMs[i] >= 60000 ? ownTime(weekMs[i]) : ""}</span><div style="width:100%;max-width:48px;height:${Math.max(4, weekMs[i] / maxMs * 110)}px;border-radius:12px;background:${d === todayISO() ? "#B9A5EA" : "var(--sky)"}"></div><span class="small muted">${nice(d, { weekday: "short" })}</span></div>`).join("")}</div></section>`;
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
    <section class="tile" style="background:var(--apricot)"><span style="width:50px;height:50px;border-radius:16px;background:var(--card);display:flex;align-items:center;justify-content:center">${ic("flame", 26, "var(--warn)")}</span><div><div class="small muted">Streak · best ${bestStreak()}</div><div class="big">${streak()} day${streak() === 1 ? "" : "s"}</div></div></section>
    <section class="tile" style="background:var(--sky)"><span style="width:50px;height:50px;border-radius:16px;background:var(--card);display:flex;align-items:center;justify-content:center">${ic("check", 26, "var(--acc)", 3)}</span><div><div class="small muted">Ticked so far</div><div class="big">${S.log.length}</div><div class="small muted">items</div></div></section>
  </div>
  ${weekChart()}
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
  $("#view").insertAdjacentHTML("beforeend", `<details class="card fold"><summary><h2>Weekly review</h2></summary><div style="display:flex;flex-direction:column;gap:18px">${reviewHtml()}</div></details>`);
}

/* ---------------- Daily plan ---------------- */
function renderDailyPlan() {
  ensureToday();
  const t = todayISO(), fut = futurePlan();
  const all = [{ date: t, entries: S.today.entries, module: S.today.module, off: S.today.kind === "off" && !S.today.entries.length, today: true }].concat(fut);
  const dls = deadlines(), aimOn = {}, cutOn = {};
  for (const d of dls) { const k = d.module + "|" + d.tma; if (submitted(k) || (S.skippedTMAs || {})[k]) continue; (cutOn[d.cutoff] = cutOn[d.cutoff] || []).push(d); if (d.target && d.target !== d.cutoff) (aimOn[d.target] = aimOn[d.target] || []).push(d); }
  const last = P.addDays(t, 120);
  let html = `<h1>Daily plan</h1>`, wk = null;
  for (const d of all) {
    if (d.date > last) break;
    const w = P.addDays(d.date, -((P.fromISO(d.date).getDay() + 6) % 7));
    if (w !== wk) { if (wk) html += `</div></section>`; wk = w; html += `<section class="card"><h2>Week of ${nice(w, { day: "numeric", month: "long" })}</h2><div class="dp-list">`; }
    const tags = (cutOn[d.date] || []).map(x => `<span class="tag" style="background:var(--rose)">${esc(x.module + " " + x.tma)} cut-off</span>`).concat((aimOn[d.date] || []).map(x => `<span class="tag" style="background:var(--lilac)">aim: ${esc(x.module + " " + x.tma)}</span>`)).join(" ");
    const mods = [...new Set((d.entries || []).map(e => BYID[e.id] && BYID[e.id].module).filter(Boolean))];
    const lines = d.off ? [] : todaySummary((d.entries || []).filter(e => !e.stretch));
    const plus = !d.today && !d.off && (d.entries || []).length && d.date <= STRETCH_UNTIL ? `<span class="tag" style="background:var(--mint)">+2 extra</span>` : "";
    html += `<details class="dp-day${d.today ? " dp-today" : ""}"${d.today ? " open" : ""}><summary>
      <span class="dp-date"><strong>${nice(d.date, { weekday: "short" })}</strong><span class="small muted">${nice(d.date, { day: "numeric", month: "short" })}</span></span>
      <span class="dp-main">${d.off ? `<span class="muted">Day off</span>` : !lines.length ? `<span class="muted">Free</span>` : `${mods.map(m => `<span class="chip ${m}">${m}</span>`).join(" ")} <span>${esc(lines.join(" · "))}</span> ${plus}`}${tags ? `<span class="dp-tags">${tags}</span>` : ""}</span>
    </summary>${(d.entries || []).length ? `<ul class="dp-items">${d.entries.map(e => `<li${e.done ? ' class="muted" style="text-decoration:line-through"' : ""}>${esc(BYID[e.id].module)} · ${esc(entryLabel(e))}${e.stretch ? ` <span class="tag" style="background:var(--mint)">extra</span>` : ""}</li>`).join("")}</ul>` : ""}</details>`;
  }
  if (wk) html += `</div></section>`;
  $("#view").innerHTML = html;
}

/* ---------------- Calendar ---------------- */
let calMonth = null;
let calSel = null;
function calDayHtml(d) {
  const t = todayISO();
  let entries = [], off = false, past = false;
  if (d === t) { ensureToday(); entries = S.today.entries; off = S.today.kind === "off" && !entries.length; }
  else if (d > t) { const p = futurePlan().find(x => x.date === d); if (p) { entries = p.entries || []; off = !!p.off; } else off = !P.cap(d, Object.assign({}, P.DEFAULT_SETTINGS, S.settings)); }
  else { past = true; entries = S.log.filter(x => x.d === d).map(x => ({ id: x.id, part: "all", done: true })).filter(e => BYID[e.id]); off = !entries.length && !P.cap(d, Object.assign({}, P.DEFAULT_SETTINGS, S.settings)); }
  const dls = deadlines(), tags = dls.filter(x => x.cutoff === d).map(x => `<span class="tag" style="background:var(--rose)">${esc(x.module + " " + x.tma)} cut-off</span>`).concat(dls.filter(x => x.target && x.target !== x.cutoff && x.target === d && !submitted(x.module + "|" + x.tma)).map(x => `<span class="tag" style="background:var(--lilac)">aim: ${esc(x.module + " " + x.tma)}</span>`)).join(" ");
  const main = entries.filter(e => !e.stretch), extra = entries.filter(e => e.stretch);
  const showExtra = !past && d !== t && !off && main.length && d <= STRETCH_UNTIL;
  const lines = todaySummary(main);
  return `<h2>${nice(d, { weekday: "long", day: "numeric", month: "long" })}</h2>${tags ? `<div class="row" style="gap:6px">${tags}</div>` : ""}
    ${off ? `<p class="muted" style="margin:0">Day off</p>` : !entries.length ? `<p class="muted" style="margin:0">${past ? "Nothing ticked off" : "Nothing planned"}</p>` : `
    ${past ? `<div class="small muted">What you ticked off</div>` : ""}<div class="cal-sum">${lines.map(l => `<div>${esc(l)}</div>`).join("")}</div>
    <ul class="cal-list">${main.map(e => `<li${e.done ? ' class="muted" style="text-decoration:line-through"' : ""}>${esc(BYID[e.id].module)} · ${esc(past ? BYID[e.id].title : entryLabel(e))}</li>`).join("")}${extra.map(e => `<li${e.done ? ' class="muted" style="text-decoration:line-through"' : ""}>${esc(BYID[e.id].module)} · ${esc(entryLabel(e))} <span class="tag" style="background:var(--mint)">extra</span></li>`).join("")}</ul>
    ${showExtra ? `<div class="small"><span class="tag" style="background:var(--mint)">+2 extra</span> added on the day</div>` : ""}`}`;
}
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
    const dd = dls.filter(x => x.cutoff === d).map(x => `<span class="dl">${x.module} ${esc(x.tma)}</span>`).join("") + dls.filter(x => x.target && x.target !== x.cutoff && x.target === d && !submitted(x.module + "|" + x.tma)).map(x => `<span class="dl" style="background:var(--lilac)">aim ${x.module} ${esc(x.tma)}</span>`).join("");
    cells += `<div class="d ${d === t ? "today" : ""} ${inMonth ? "" : "out"} ${d === calSel ? "sel" : ""}" data-day="${d}" role="button" tabindex="0" aria-label="${nice(d)}"><strong>${+d.slice(8)}</strong>${mod ? `<span class="chip ${mod}" style="font-size:11px;padding:2px 8px">${mod}</span>` : note ? `<span class="muted">${note}</span>` : ""}${dd}</div>`;
  }
  const label = new Date(y, mo - 1, 1).toLocaleDateString("en-GB", { month: "long", year: "numeric" });
  $("#view").innerHTML = `<div class="row" style="justify-content:space-between"><h1>${label}</h1><div class="row"><button class="btn" id="c-prev" aria-label="Previous month">‹</button><button class="btn" id="c-today">This month</button><button class="btn" id="c-next" aria-label="Next month">›</button></div></div>
  <div class="calwrap"><section class="card"><div class="cal">${["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map(x => `<div class="lbl" style="text-align:center">${x}</div>`).join("")}${cells}</div>
  <div class="row small"><span class="chip MST374">MST374</span><span class="chip M348">M348</span><span class="chip M248">M248</span><span class="dl" style="padding:3px 8px;border-radius:8px;background:var(--rose);font-weight:700">Cut-off</span><span class="dl" style="padding:3px 8px;border-radius:8px;background:var(--lilac);font-weight:700">Aim</span></div></section>
  <section class="card calday" id="calday">${calDayHtml(calSel || t)}</section></div>`;
  $$("#view [data-day]").forEach(el => { const pick = () => { calSel = el.dataset.day; $$("#view [data-day]").forEach(x => x.classList.toggle("sel", x === el)); $("#calday").innerHTML = calDayHtml(calSel); }; el.addEventListener("click", pick); el.addEventListener("keydown", ev => { if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); pick(); } }); });
  const shift = n => { const d = new Date(y, mo - 1 + n, 1); calMonth = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`; renderCalendar(); };
  $("#c-prev").addEventListener("click", () => shift(-1)); $("#c-next").addEventListener("click", () => shift(1)); $("#c-today").addEventListener("click", () => { calMonth = null; renderCalendar(); });
}

/* ---------------- Deadlines & extensions ---------------- */
function renderDeadlines() {
  const fin = finishDates(futurePlan()), t = todayISO();
  const rows = deadlines().map(d => {
    const key = d.module + "|" + d.tma, sub = submitted(key), f = fin[key], left = P.daysBetween(t, d.cutoff);
    const skipped = S.skippedTMAs[key];
    const st = sub ? `<span class="ok">Submitted ✓</span>` : skipped ? `<span class="muted">Skipped</span>` : statusHtml(f, d.target, d.cutoff);
    const canMin = DEFAULT_MINMODE[key] != null;
    return `<tr><td><span class="chip ${d.module}">${d.module}</span></td><td><strong>${esc(d.tma)}</strong>${S.deadlines[key] ? ` <span class="tag mint">extended</span>` : ""}</td><td>${nice(d.cutoff)}${S.deadlines[key] && S.deadlines[key].target && S.deadlines[key].target < d.cutoff && !sub ? `<div class="small muted">aim ${nice(d.target, { day: "numeric", month: "short" })}</div>` : ""}</td><td>${sub || skipped ? "" : left < 0 ? "Passed" : left === 0 ? "Today" : left + " days"}</td><td>${st}</td>
      <td>${canMin ? `<label class="small" style="display:flex;gap:6px;align-items:center"><input type="checkbox" data-min="${esc(key)}" ${S.minMode[key] ? "checked" : ""}> Aim for 30% only</label>` : ""}</td>
      <td><div class="row" style="flex-wrap:nowrap;gap:6px">${sub ? (hasScore(key) ? "" : `<button class="btn line" style="min-height:36px;padding:6px 12px" data-unsub="${esc(key)}">Undo</button>`) : `<button class="btn" style="min-height:36px;padding:6px 12px;background:var(--sage)" data-sub="${esc(key)}">Submitted</button><button class="btn line" style="min-height:36px;padding:6px 12px" data-ext="${esc(key)}">Extension</button>`}</div></td></tr>`;
  }).join("");
  const exts = S.extensions.slice().reverse();
  $("#view").innerHTML = `<h1>Deadlines</h1>
  <section class="card"><div class="tbox"><table><thead><tr><th>Module</th><th>Assignment</th><th>Cut-off</th><th>Left</th><th>Status</th><th>Effort</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>
</section>
  <section class="card" id="extForm" hidden></section>
  <section class="card"><h2>Extension tracker</h2>${exts.length ? `<div class="tbox"><table><thead><tr><th>Assignment</th><th>Asked</th><th>Status</th><th>New cut-off</th><th>Note</th><th></th></tr></thead><tbody>${exts.map((x, i) => `<tr><td>${esc(x.key.replace("|", " "))}</td><td>${x.asked ? nice(x.asked) : ""}</td><td>${x.status === "granted" ? `<span class="ok">Granted</span>` : x.status === "refused" ? `<span class="badc">Refused</span>` : `<span class="warnc">Waiting</span>`}</td><td>${x.newDate ? nice(x.newDate) : ""}</td><td>${esc(x.note || "")}</td><td><button class="btn line" style="min-height:34px;padding:4px 10px" data-exedit="${S.extensions.length - 1 - i}">Edit</button></td></tr>`).join("")}</tbody></table></div>` : `<p class="muted" style="margin:0">None yet.</p>`}</section>`;
  $$("[data-min]").forEach(c => c.addEventListener("change", () => { S.minMode[c.dataset.min] = c.checked ? 40 : 0; invalidate(); save(); renderDeadlines(); toast(c.checked ? "Plan trimmed to the best-value questions." : "Plan includes every question again."); }));
  $$("[data-ext]").forEach(b => b.addEventListener("click", () => extForm(b.dataset.ext)));
  $$("[data-sub]").forEach(b => b.addEventListener("click", () => { const [m, t] = b.dataset.sub.split("|"); const f = ITEMS.find(i => i.module === m && i.tma === t && i.finish); if (f) { S.progress[f.id] = 1; S.log.push({ id: f.id, t: Date.now(), d: todayISO(), m }); } S.today = null; checkBadges(); invalidate(); save(); renderDeadlines(); toast(`${m} ${t} marked as submitted.`); }));
  $$("[data-unsub]").forEach(b => b.addEventListener("click", () => { const [m, t] = b.dataset.unsub.split("|"); const f = ITEMS.find(i => i.module === m && i.tma === t && i.finish); if (f) delete S.progress[f.id]; S.today = null; invalidate(); save(); renderDeadlines(); }));
  $$("[data-exedit]").forEach(b => b.addEventListener("click", () => extForm(S.extensions[+b.dataset.exedit].key, +b.dataset.exedit)));
}
function extForm(key, idx) {
  const x = idx != null ? S.extensions[idx] : { key, asked: todayISO(), status: "waiting", newDate: "", note: "" };
  const d = deadlines().find(z => z.module + "|" + z.tma === key);
  const f = $("#extForm"); f.hidden = false;
  f.innerHTML = `<h2>Extension: ${esc(key.replace("|", " "))}</h2><div class="small muted">Current cut-off ${nice(d.cutoff)}${S.deadlines[key] ? ` · original ${nice(PLAN.deadlines.find(z => z.module + "|" + z.tma === key).cutoff)}` : ""}</div>
    <div class="row"><label class="f">Date asked<input class="in" type="date" id="x-asked" value="${x.asked || ""}"></label>
    <label class="f">Status<select class="in" id="x-status"><option value="waiting">Waiting</option><option value="granted">Granted</option><option value="refused">Refused</option></select></label>
    <label class="f">New cut-off<input class="in" type="date" id="x-date" value="${x.newDate || ""}"></label>
    <label class="f">Aim to finish by<input class="in" type="date" id="x-aim" value="${x.aim || ""}"></label></div>
    <label class="f">Note<input class="in" id="x-note" value="${esc(x.note || "")}" placeholder="e.g. emailed tutor"></label>
    <div class="row"><button class="btn pri" id="x-save">Save</button><button class="btn" id="x-cancel">Cancel</button>${S.deadlines[key] ? `<button class="btn line" id="x-reset">Back to original date</button>` : ""}</div>
`;
  $("#x-status").value = x.status || "waiting";
  f.scrollIntoView({ behavior: "smooth" });
  $("#x-cancel").addEventListener("click", () => { f.hidden = true; });
  const rs = $("#x-reset"); if (rs) rs.addEventListener("click", () => { delete S.deadlines[key]; rebuildItems(); invalidate(); save(); renderDeadlines(); toast("Back to the original cut-off."); });
  $("#x-save").addEventListener("click", () => {
    const rec = { key, asked: $("#x-asked").value, status: $("#x-status").value, newDate: $("#x-date").value, aim: $("#x-aim").value, note: $("#x-note").value.trim() };
    if (idx != null) S.extensions[idx] = rec; else S.extensions.push(rec);
    if (rec.status === "granted" && rec.newDate) { S.deadlines[key] = { cutoff: rec.newDate, target: rec.aim && rec.aim <= rec.newDate ? rec.aim : P.addDays(rec.newDate, -2) }; rebuildItems(); }
    invalidate(); save(); renderDeadlines(); toast(rec.status === "granted" && rec.newDate ? "Extension added. The plan has updated." : "Saved.");
  });
}

/* ---------------- Grades ---------------- */
function scoreInput(key, label, extra) { const v = S.scores[key]; return `<label class="f">${esc(label)}<input class="in" type="number" min="0" max="100" inputmode="numeric" data-score="${esc(key)}" value="${v == null ? "" : v}" placeholder="–" style="width:100px" ${extra || ""}></label>`; }
function gradeRow(key, label, need, okAt) {
  const v = sc(key), skipped = S.skippedTMAs[key];
  const res = skipped ? `<span class="muted">Skipped</span>` : v != null ? `<strong>${v}</strong> ${okAt != null ? (v >= okAt ? `<span class="ok">✓</span>` : `<span class="warnc">below ${okAt}</span>`) : ""}` : need;
  return `<tr><td><strong>${esc(label)}</strong></td><td>${skipped ? "" : `<input class="in" type="number" min="0" max="100" inputmode="numeric" data-score="${esc(key)}" value="${v == null ? "" : v}" aria-label="${esc(label)} score" style="width:84px;padding:8px 10px">`}</td><td style="text-align:right">${res}</td></tr>`;
}
function renderGrades() {
  const mNeed = mstNeed(70);
  const t6k = sc("M248|TMA 06"), exk = sc("M248|Exam");
  const clampW = v => Math.max(40, Math.min(100, Math.ceil(v)));
  // the bars always start on the lowest scores that still give a 2:1 (Route 1), updated as marks come in
  const wi = S.whatIf = { mst: mNeed == null ? 70 : clampW(mNeed), ema: 70, m248: clampW(t6k == null && exk == null ? 55 : t6k == null ? (55 - 0.8 * exk) / 0.2 : (55 - 0.2 * t6k) / 0.8) };
  const m348T = ["TMA 01", "TMA 02", "TMA 03", "TMA 04", "TMA 05", "TMA 06"], m248T = ["TMA 01", "TMA 02", "TMA 03", "TMA 04", "TMA 05"];
  const c348 = thirtyCount("M348", m348T), c248 = thirtyCount("M248", m248T);
  const left348 = m348T.filter(t => !S.skippedTMAs["M348|" + t] && sc("M348|" + t) == null).length, left248 = m248T.filter(t => sc("M248|" + t) == null).length;
  const t6 = sc("M248|TMA 06"), ex = sc("M248|Exam");
  const exNeed = t6 == null ? 55 : Math.max(0, (55 - 0.2 * t6) / 0.8), t6Need = ex == null ? 55 : Math.max(0, (55 - 0.8 * ex) / 0.2);
  const reachable = (mNeed == null ? mstOS(0) >= 70 : mNeed <= 100) && (4 - c348) <= left348 && (4 - c248) <= left248 && (sc("M348|EMA") == null || sc("M348|EMA") >= 70) && exNeed <= 100;
  const needTag = n => n > 100 ? `<span class="warnc">out of reach</span>` : `<strong>${Math.ceil(n)}+</strong>`;
  const predMST = mstOS(wi.mst), predEMA = sc("M348|EMA") == null ? wi.ema : sc("M348|EMA"), pred248 = m248OS(wi.m248, wi.m248);
  const res = classify(gradeOf(predMST), gradeOf(predEMA), gradeOf(pred248));
  $("#view").innerHTML = `<h1>Grades</h1>
  <div class="grid g3">
    <section class="card"><span class="chip MST374" style="align-self:flex-start">MST374</span><div class="tbox"><table><tbody>${["TMA 01", "TMA 02", "TMA 03", "TMA 04"].map(t => gradeRow("MST374|" + t, t, mNeed == null ? "" : needTag(mNeed))).join("")}</tbody></table></div></section>
    <section class="card"><span class="chip M348" style="align-self:flex-start">M348</span><div class="tbox"><table><tbody>${m348T.map(t => gradeRow("M348|" + t, t, c348 >= 4 ? `<span class="muted">optional</span>` : "<strong>30+</strong>", 30)).join("")}${gradeRow("M348|EMA", "EMA", "<strong>70+</strong>", 70)}</tbody></table></div><div class="small">${c348 >= 4 ? `<span class="ok">4 TMAs at 30+ ✓</span>` : `${c348} of 4 TMAs at 30+`}</div></section>
    <section class="card"><span class="chip M248" style="align-self:flex-start">M248</span><div class="tbox"><table><tbody>${m248T.map(t => gradeRow("M248|" + t, t, c248 >= 4 ? `<span class="muted">optional</span>` : "<strong>30+</strong>", 30)).join("")}${gradeRow("M248|TMA 06", "TMA 06", needTag(t6Need))}${gradeRow("M248|Exam", "Exam", needTag(exNeed))}</tbody></table></div><div class="small">${c248 >= 4 ? `<span class="ok">4 TMAs at 30+ ✓</span>` : `${c248} of 4 TMAs at 30+`}</div></section>
  </div>
  <details class="card" open><summary style="cursor:pointer;font-weight:700">Show the maths</summary>
    ${[["mst", "MST374 TMAs not marked yet"], ["ema", "M348 EMA"], ["m248", "M248 TMA 06 and exam"]].map(([k, l]) => `<label class="f">${l}: <span style="color:var(--ink);font-size:16px" id="wv-${k}">${wi[k]}</span><input type="range" min="40" max="100" value="${wi[k]}" data-wi="${k}"></label>`).join("")}
    <div class="tbox"><table><thead><tr><th>Module</th><th>Level</th><th>Credits</th><th>Grade</th><th>Points</th></tr></thead><tbody>
      ${FIXED.map(m => `<tr><td>${m.code}</td><td>${m.level}</td><td>${m.credits}</td><td>${GNAME[m.grade]}</td><td>${m.credits * m.grade * (m.level === 3 ? 2 : 1)}</td></tr>`).join("")}
      ${[["MST374", 3, predMST], ["M348", 3, predEMA], ["M248", 2, pred248]].map(([c, l, x]) => { const g = gradeOf(x); return `<tr><td><strong>${c}</strong></td><td>${l}</td><td>30</td><td>${g ? GNAME[g] : "Fail"} <span class="muted small">(${Math.round(x)})</span></td><td>${g ? 30 * g * (l === 3 ? 2 : 1) : "–"}</td></tr>`; }).join("")}
      <tr><td colspan="4"><strong>${res.cls}</strong> <span class="muted small">2:1 means 900 points or fewer, or up to 960 if at least 60 Level 3 credits are Grade 2 or better</span></td><td><strong>${res.pts || "–"}</strong></td></tr></tbody></table></div></details>`;
  $$("[data-score]").forEach(i => i.addEventListener("change", () => { const v = i.value.trim(); if (v === "") delete S.scores[i.dataset.score]; else S.scores[i.dataset.score] = Math.max(0, Math.min(100, +v)); S.today = null; invalidate(); save(); renderGrades(); }));
  $$("[data-wi]").forEach(r => { r.addEventListener("input", () => { $("#wv-" + r.dataset.wi).textContent = r.value; }); r.addEventListener("change", () => { S.whatIf[r.dataset.wi] = +r.value; save(); renderGrades(); const d = $("details"); if (d) d.open = true; }); });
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
   "settings": {optional partial: "weekdayMins","weekendMins" (numbers), "offDays" (array of weekday numbers 0=Sun..6=Sat), "periods" (FULL replacement array of {from,to,mins,off} where off = weekday numbers off in that stretch), "holidays" (array of {from,to,mins}), "skipDates" (FULL replacement array of YYYY-MM-DD days off), "dayMins" (object of YYYY-MM-DD -> minutes to MERGE; use 0 for a day off)},
   "deadlines": [optional {"key":"MODULE|TMA xx","cutoff":"YYYY-MM-DD","target":"YYYY-MM-DD"} for extensions or personal targets],
   "blocks": optional FULL replacement array of module blocks, same shape as the current ones: {"from","to","module"} for a date range on one module, {"from","to","off":true} for days off, {"from","until":"MODULE|TMA xx","module"} to stay on a module until that TMA is submitted, optional "stopAtFinish":true,
   "aimFor30Only": optional object "MODULE|TMA xx" -> true/false,
   "skipTMA": optional object "MODULE|TMA xx" -> true/false (true = she will not submit it)
 }}
Only include what needs changing. Keep her goal in mind and protect deadlines. If something she asks would miss a cut-off, say so kindly in the reply and suggest asking for an extension. If you need information, ask in "reply" and leave "changes" empty.`;
async function askPlanner(text) {
  const key = apiKey();
  if (!key) { toast("Add your API key first."); return; }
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
    diff = `<section class="card" style="background:var(--butter)"><h2>Proposed change</h2>${rows.length ? `<div class="tbox"><table class="diff"><thead><tr><th>Assignment</th><th>Cut-off</th><th>Finish before</th><th>Finish after</th></tr></thead><tbody>${rows.map(r => `<tr><td>${esc(r.k.replace("|", " "))}</td><td>${nice(r.cutoff)}</td><td>${r.before ? nice(r.before) : "–"}</td><td class="new ${r.after && r.after > r.cutoff ? "warnc" : ""}">${r.after ? nice(r.after) : "–"}</td></tr>`).join("")}</tbody></table></div>` : `<p class="muted" style="margin:0">No finish dates move. Your days and settings change as described.</p>`}
      <div class="row"><button class="btn pri" id="pl-apply">Apply</button><button class="btn" id="pl-discard">Discard</button></div></section>`;
  }
  const box = $("#plannerBox"); if (!box) return;
  box.innerHTML = `<section class="card"><h2>Ask the planner</h2><div style="display:flex;flex-direction:column;gap:10px;max-height:460px;overflow:auto" id="chatbox">${S.chat.slice(-20).map(m => `<div class="bubble ${m.role === "user" ? "me" : ""}">${esc(m.text)}</div>`).join("")}${busy ? `<div class="bubble muted">Thinking…</div>` : ""}</div>
    <form id="pl-form" class="row" style="flex-wrap:nowrap"><label class="sr" for="pl-in">Your message</label><textarea class="in" id="pl-in" rows="2" style="flex:1;resize:vertical" placeholder="e.g. Day off Thursday, or I got an extension for M248 TMA 03 to 2 Feb" ${busy ? "disabled" : ""}></textarea><button class="btn pri" ${busy ? "disabled" : ""}>Send</button></form>
    ${S.chat.length ? `<button class="btn line" id="pl-clear" style="align-self:flex-start">Clear chat</button>` : ""}</section>${diff}`;
  const cb = $("#chatbox"); cb.scrollTop = cb.scrollHeight;
  $("#pl-form").addEventListener("submit", ev => { ev.preventDefault(); const t = $("#pl-in").value.trim(); if (t) askPlanner(t); });
  $("#pl-in").addEventListener("keydown", ev => { if (ev.key === "Enter" && !ev.shiftKey) { ev.preventDefault(); $("#pl-form").requestSubmit(); } });
  const cl = $("#pl-clear"); if (cl) cl.addEventListener("click", () => { S.chat = []; pending = null; save(); renderPlanner(); });
  const ap = $("#pl-apply"); if (ap) ap.addEventListener("click", () => { applyChanges(pending); pending = null; rebuildItems(); S.today = null; invalidate(); save(); toast("Plan updated."); renderSide(); renderPlanner(); });
  const ds = $("#pl-discard"); if (ds) ds.addEventListener("click", () => { pending = null; renderPlanner(); });
}

/* ---------------- Quotes page ---------------- */
function renderQuotes() {
  const Q = allQuotes(), tints = ["var(--lilac)", "var(--rose)", "var(--butter)", "var(--apricot)", "var(--sage)", "var(--sky)"];
  const qb = $("#quotesBox"); if (!qb) return;
  qb.innerHTML = `
  <div class="grid g3">${Q.map((q, i) => `<section class="card" style="background:${tints[i % tints.length]};gap:10px"><blockquote style="margin:0;font-size:18px;line-height:1.45;font-weight:700">“${esc(q.q)}”</blockquote><div class="row" style="justify-content:space-between;flex-wrap:nowrap"><span class="small muted">${esc(q.s)}</span><button class="btn line" style="min-height:32px;padding:4px 10px;font-size:12px;border-color:rgba(0,0,0,.15)" data-qdel="${i}" aria-label="Remove this quote">Remove</button></div></section>`).join("")}</div>
`;
  $$("[data-qdel]").forEach(b => b.addEventListener("click", () => { const q = allQuotes()[+b.dataset.qdel]; if (!q) return; if ((S.quotes || []).some(x => x.q === q.q)) S.quotes = S.quotes.filter(x => x.q !== q.q); else S.quoteHidden = (S.quoteHidden || []).concat(q.q); save(); renderQuotes(); toast("Quote removed."); }));
}

/* ---------------- quotes from pasted text ---------------- */
async function findQuotes() {
  const text = $("#q-paste").value.trim(); if (!text) return;
  const key = apiKey(); if (!key) { toast("Add your API key first."); return; }
  const box = $("#q-found"); box.innerHTML = `<div class="muted">Looking…</div>`;
  try {
    const r = await fetch("https://api.anthropic.com/v1/messages", { method: "POST", headers: { "content-type": "application/json", "x-api-key": key, "anthropic-version": "2023-06-01", "anthropic-dangerous-direct-browser-access": "true" },
      body: JSON.stringify({ model: S.model || "claude-sonnet-5-5", max_tokens: 1500, system: 'Extract quotes from the pasted text for a student\'s motivation bank. Keep ONLY quotes about studying, learning, motivation, discipline, consistency, pushing yourself, effort or achievement. Skip adverts, links, questions, and anything off-topic (relationships, ethics, spirituality). Copy each quote exactly as written (keep line breaks as spaces). Attribute it to the person named in the text; if the text is a newsletter and the quote is the author\'s own idea, use the newsletter author. Reply with JSON only: {"quotes":[{"q":"...","s":"Name, Source if given"}]}', messages: [{ role: "user", content: text.slice(0, 20000) }] }) });
    const j = await r.json(); if (!r.ok) throw new Error(j && j.error ? j.error.message : "Request failed");
    const raw = (j.content || []).map(c => c.text || "").join(""); const m = raw.match(/\{[\s\S]*\}/);
    const have = new Set(allQuotes().map(q => q.q.toLowerCase()));
    const found = (JSON.parse(m ? m[0] : raw).quotes || []).filter(q => q.q && !have.has(q.q.toLowerCase()));
    if (!found.length) { box.innerHTML = `<div class="muted">No new quotes found.</div>`; return; }
    box.innerHTML = `<ul class="items">${found.map((q, i) => `<li><input type="checkbox" checked data-qpick="${i}" style="width:20px;height:20px" aria-label="Keep this quote"><div class="item-main" style="cursor:default"><span class="item-title">“${esc(q.q)}”</span><span class="item-sub">${esc(q.s || "")}</span></div></li>`).join("")}</ul><div class="row" style="margin-top:10px"><button class="btn pri" id="q-add">Add</button></div>`;
    $("#q-add").addEventListener("click", () => { const keep = $$("[data-qpick]").filter(c => c.checked).map(c => found[+c.dataset.qpick]); S.quotes = (S.quotes || []).concat(keep.map(q => ({ q: q.q.trim(), s: (q.s || "").trim() }))); save(); toast(`${keep.length} quote${keep.length === 1 ? "" : "s"} added.`); renderQuotes(); });
  } catch (e) { box.innerHTML = `<div class="warnc">Couldn't read that: ${esc(e.message)}</div>`; }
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
const caps = t => t.replace(/(mst374|m348|m248)/gi, x => x.toUpperCase());
async function renderResources() {
  const v = $("#view");
  let filesHtml = "";
  if (folderState === "ok") {
    const files = await indexFiles(); const q = (S.resQ || "").toLowerCase();
    const groups = { MST374: [], M348: [], M248: [], Other: [] };
    for (const f of files) { if (q && !f.path.toLowerCase().includes(q)) continue; const n = f.path.toLowerCase(); (n.includes("mst374") ? groups.MST374 : n.includes("m348") ? groups.M348 : n.includes("m248") ? groups.M248 : groups.Other).push(f); }
    const kind = p => p.startsWith("tmas/") ? "TMA" : p.startsWith("sessions/") ? "Computer" : p.startsWith("data/") ? "Data" : /\.pdf$/i.test(p) ? "Book" : "File";
    filesHtml = `<div class="row"><label class="sr" for="res-q">Filter files</label><input class="in" id="res-q" placeholder="Filter, e.g. book2 or tma03" value="${esc(S.resQ || "")}" style="flex:1;max-width:360px"><span class="small muted">${files.length} files</span></div>
      <div class="grid g3">${Object.entries(groups).filter(([, xs]) => xs.length).map(([g, xs]) => `<section class="card"><div class="row" style="justify-content:space-between"><span class="chip ${g}">${g}</span><span class="small muted">${xs.length}</span></div><ul class="items" style="max-height:420px;overflow:auto">${xs.sort((a, b) => a.path.localeCompare(b.path)).map(f => `<li><span style="color:var(--muted)">${ic(kind(f.path) === "Computer" ? "code" : kind(f.path) === "TMA" ? "pen" : "book", 18)}</span><button class="item-main" data-file="${esc(f.path)}"><span class="item-title" style="font-size:13px">${esc(caps(f.name.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ")))}</span><span class="item-sub">${kind(f.path)} · ${esc(caps(f.path.split("/").slice(0, -1).join("/") || "main folder"))}</span></button></li>`).join("")}</ul></section>`).join("")}</div>`;
  } else if (folderState === "ask") {
    filesHtml = `<section class="card"><h2>Reconnect your study folder</h2><div class="row"><button class="btn pri" id="r-re">Allow access</button><button class="btn" id="r-con">Choose a different folder</button></div></section>`;
  } else {
    filesHtml = `<section class="card"><h2>Connect your OU Study App folder</h2><div class="row"><button class="btn pri" id="r-con">${ic("folder", 16)}Choose folder</button></div></section>`;
  }
  v.innerHTML = `<h1>Resources</h1>${filesHtml}
  <section class="card"><h2>OU links</h2><div class="grid g3">${OU_LINKS.map(([n, u, d]) => `<a href="${u}" target="_blank" rel="noopener" style="display:flex;gap:12px;align-items:flex-start;padding:14px;border-radius:16px;background:var(--soft);text-decoration:none;color:var(--ink)"><span style="color:var(--acc)">${ic("link", 18)}</span><span><strong>${esc(n)}</strong><br><span class="small muted">${esc(d)}</span></span></a>`).join("")}</div></section>
  <details class="card fold" id="qfold"${S.qOpen ? " open" : ""}><summary><h2>Quotes</h2></summary><div id="quotesBox" style="display:flex;flex-direction:column;gap:18px"></div></details>
  ${skippedHtml()}`;
  renderQuotes();
  $$("[data-back]").forEach(b => b.addEventListener("click", () => { const id = b.dataset.back; S.skip = (S.skip || []).filter(x => x !== id); if (S.later) delete S.later[id]; if (S.moved) delete S.moved[id]; invalidate(); save(); renderResources(); toast("Back in the plan."); })); $("#qfold").addEventListener("toggle", ev => { S.qOpen = ev.target.open; save(); });

  const c = $("#r-con"); if (c) c.addEventListener("click", connectFolder);
  const r = $("#r-re"); if (r) r.addEventListener("click", reconnect);
  const rq = $("#res-q"); if (rq) rq.addEventListener("input", () => { S.resQ = rq.value; clearTimeout(rq._t); rq._t = setTimeout(() => { renderResources().then(() => { const x = $("#res-q"); x.focus(); x.setSelectionRange(x.value.length, x.value.length); }); }, 250); });
  $$("[data-file]").forEach(b => b.addEventListener("click", async () => { const f = fileIndex.find(x => x.path === b.dataset.file); if (f) openFile(f.handle); }));
}

function skippedHtml() {
  const prog = S.progress || {};
  const never = (S.skip || []).filter(id => BYID[id]), later = Object.keys(S.moved || {}).filter(id => BYID[id] && (prog[id] || 0) < 0.999 && !never.includes(id)).sort((a, b) => S.moved[a] < S.moved[b] ? -1 : 1);
  if (!never.length && !later.length) return "";
  const row = (id, sym) => `<li><span class="chip ${BYID[id].module}">${BYID[id].module}</span><div class="item-main" style="cursor:default"><span class="item-title">${esc(BYID[id].title)}</span>${sym === "↷" ? `<span class="item-sub">Moved to ${nice(S.moved[id], { weekday: "short", day: "numeric", month: "short" })}</span>` : ""}</div><span class="small muted" title="${sym === "⊘" ? "Dropped for good" : "Moved"}">${sym}</span><button type="button" class="xbtn" data-back="${id}" title="Bring it back now" aria-label="Bring ${esc(BYID[id].title)} back">↺</button></li>`;
  return `<details class="card fold"><summary><h2>Skipped</h2></summary><ul class="items">${later.map(id => row(id, "↷")).concat(never.map(id => row(id, "⊘"))).join("")}</ul></details>`;
}

/* ---------------- open an item ---------------- */
async function openEntry(e, idx, it0) {
  const it = it0 || BYID[e.id]; const m = $("#modal"); m.classList.remove("compact", "wide");
  $("#m-title").textContent = e ? entryLabel(e) : it.title;
  $("#m-sub").textContent = `${it.module}${it.detail ? " · " + it.detail : ""}`;
  const acts = [];
  if (idx != null && S.today && S.today.entries[idx] && !S.today.entries[idx].done) acts.push(`<button class="btn acc" id="m-done">${ic("check", 16, "currentColor", 3)}Done, tick it</button>`);
  acts.push(`<button class="btn" id="m-close">Close</button>`);
  $("#m-actions").innerHTML = acts.join("");
  let body = "";
  const nbM348 = it.module === "M348" && it.type === "computer";
  let unitRead = null;
  if (nbM348) { const ix = PLAN.items.findIndex(x => x.id === it.id); for (let j = ix - 1; j >= 0; j--) { const x = PLAN.items[j]; if (x.module === "M348" && x.type === "read" && x.file) { unitRead = x; break; } } }
  const refs = nbM348 ? [] : PLAN.refs.filter(r => r.module === it.module);
  const checklist = it.finish ? (PLAN.checklists[it.module] || []) : [];
  if (checklist.length) body += `<div style="padding:18px;display:flex;flex-direction:column;gap:8px"><h3>Before you submit</h3>${checklist.map((c, i) => { const k = it.id + ":" + i; return `<label style="display:flex;gap:10px;align-items:flex-start"><input type="checkbox" data-chk="${esc(k)}" ${S.checks[k] ? "checked" : ""} style="width:20px;height:20px;margin-top:2px"> <span>${esc(c)}</span></label>`; }).join("")}</div>`;
  if (it.type === "computer" && it.nb) body += `<div style="padding:18px 18px 0" class="small">Notebook: <strong>${esc(it.nb.split("/").pop())}</strong></div>`;
  if (refs.length) body += `<div class="row" style="padding:12px 18px"><span class="small muted">Look up:</span>${refs.map(r => `<button class="btn line" style="min-height:34px;padding:4px 12px" data-ref="${esc(r.file)}">${esc(r.title)}</button>`).join("")}</div>`;
  if (it.extras && it.extras.length) body += `<div class="row" style="padding:12px 18px"><span class="small muted">Resources:</span>${it.extras.map(r => r.url ? `<a class="btn line" style="min-height:34px;padding:4px 12px" href="${esc(r.url)}" target="_blank" rel="noopener">${esc(r.title)}</a>` : `<button class="btn line" style="min-height:34px;padding:4px 12px" data-xfile="${esc(r.file)}">${esc(r.title)}</button>`).join("")}</div>`;
  if (nbM348) {
    const nbUrl = it.nb ? "https://user.ocl.open.ac.uk/user/17599/notebooks/" + it.nb.split("/").map(encodeURIComponent).join("/") : "";
    body += `<div style="padding:12px 18px 0" class="row">${unitRead ? (folderState === "ok" ? `<button class="btn pri" id="m-unit">${ic("book", 16)}Open the unit text</button>` : `<button class="btn pri" id="m-con">${folderState === "ask" ? "Allow access" : "Connect folder"}</button>`) : ""}<a class="btn" href="https://ocl.open.ac.uk/ui/#/launch/106" target="_blank" rel="noopener">Start Jupyter</a>${nbUrl ? `<a class="btn" href="${esc(nbUrl)}" target="_blank" rel="noopener">Open this notebook</a>` : ""}</div><div style="height:18px"></div>`;
  } else if (it.file) {
    // MST374 notebooks live in OU Study App/notebooks/mst374_uNN, opened through the Jupyter started from Anaconda Navigator
    const u = it.module === "MST374" && it.nb && (it.nb.match(/session_(\d\d)_/) || [])[1];
    const nbLocal = u ? "http://localhost:8888/notebooks/" + ["Documents", "OU Study App", "notebooks", "mst374_u" + u, it.nb.replace("Computer_session", "CS")].map(encodeURIComponent).join("/") : "";
    if (nbLocal) body += `<div style="padding:12px 18px 0" class="small muted">Launch Jupyter in Anaconda Navigator first.</div>`;
    if (folderState === "ok") body += `<div style="padding:12px 18px 18px" class="row"><button class="btn pri" id="m-pdf">${ic("book", 16)}Open the PDF</button>${nbLocal ? `<a class="btn" href="${esc(nbLocal)}" target="_blank" rel="noopener">Open this notebook</a>` : ""}</div>`;
    else if (nbLocal) body += `<div style="padding:12px 18px 18px" class="row"><a class="btn" href="${esc(nbLocal)}" target="_blank" rel="noopener">Open this notebook</a><button class="btn" id="m-con">${folderState === "ask" ? "Allow access" : "Connect folder"}</button></div>`;
    else body += `<div style="padding:18px" class="row"><button class="btn pri" id="m-con">${folderState === "ask" ? "Allow access" : "Connect folder"}</button></div>`;
  }
  if (!body) body = "";
  $("#m-body").innerHTML = body;
  m.hidden = false; $("#m-close").focus();
  const close = () => { m.hidden = true; };
  $("#m-close").addEventListener("click", close);
  m.onclick = ev => { if (ev.target === m) close(); };
  document.onkeydown = ev => { if (ev.key === "Escape" && !m.hidden) close(); };
  const d = $("#m-done"); if (d) d.addEventListener("click", () => { close(); tick(idx); });
  $$("[data-chk]").forEach(c => c.addEventListener("change", () => { S.checks[c.dataset.chk] = c.checked; save(); }));
  const page = e && it.type === "read" && e.pFrom && it.pdf_from ? it.pdf_from + (e.pFrom - it.p_from) : it.pdf_from || 1;
  $$("[data-xfile]").forEach(b => b.addEventListener("click", async () => { const fh = await fileByPath(b.dataset.xfile); if (fh) openFile(fh); else toast("Couldn't find " + b.dataset.xfile + " in your folder."); }));
  const pb = $("#m-pdf"); if (pb) pb.addEventListener("click", async () => { const fh = await fileByPath(it.file); if (fh) openFile(fh, page); else toast("Couldn't find " + it.file + " in your folder."); });
  const mu = $("#m-unit"); if (mu) mu.addEventListener("click", async () => { const fh = await fileByPath(unitRead.file); if (fh) openFile(fh, unitRead.pdf_to || unitRead.pdf_from || 1); else toast("Couldn't find " + unitRead.file + " in your folder."); });
  const mc = $("#m-con"); if (mc) mc.addEventListener("click", async () => { if (folderState === "ask") await reconnect(); else await connectFolder(); openEntry(e, idx, it0); });
  $$("[data-ref]").forEach(b => b.addEventListener("click", async () => { const fh = await fileByPath(b.dataset.ref); if (fh) openFile(fh); else toast(folderState === "ok" ? "Couldn't find that file." : "Connect your study folder first."); }));
}

/* ---------------- Weekly review ---------------- */
function reviewHtml(off) {
  off = off || 0; const wk = weekDays(off), last = weekDays(off - 1), nxt = weekDays(off + 1);
  const ticks = S.log.filter(x => wk.includes(x.d)), lastTicks = S.log.filter(x => last.includes(x.d));
  const ms = wk.reduce((a, d) => a + (S.daylog[d] ? S.daylog[d].study : 0), 0);
  const perMod = MODS.map(m => [m, ticks.filter(x => x.m === m).length]);
  const fut = futurePlan(), fin = finishDates(fut);
  const nextWeek = nxt.map(d => fut.find(x => x.date === d) || { date: d });
  const tmaStatus = deadlines().filter(d => !submitted(d.module + "|" + d.tma) && !S.skippedTMAs[d.module + "|" + d.tma]).slice(0, 5).map(d => { const f = fin[d.module + "|" + d.tma]; return { d, s: !f ? ["muted", "Not in the plan yet"] : f <= d.target ? ["ok", "On track"] : f <= d.cutoff ? ["warnc", "A bit close"] : ["warnc", "Request an extension"] }; });
  const maxT = Math.max(1, ...wk.map(d => S.log.filter(x => x.d === d).length));
  return `<div class="muted">${nice(wk[0], { day: "numeric", month: "long" })} to ${nice(wk[6], { day: "numeric", month: "long" })}</div>
  <div class="grid g4">
    <section class="tile" style="background:var(--mint)"><div><div class="small muted">Items ticked</div><div class="big">${ticks.length}</div><div class="small muted">${lastTicks.length ? (ticks.length >= lastTicks.length ? "▲ " : "▼ ") + Math.abs(ticks.length - lastTicks.length) + " on last week" : ""}</div></div></section>
    <section class="tile" style="background:var(--butter)"><div><div class="small muted">Days studied</div><div class="big">${wk.filter(studiedOn).length}</div></div></section>
    <section class="tile" style="background:var(--sky)"><div><div class="small muted">Study time</div><div class="big">${ownTime(ms)}</div></div></section>
    <section class="tile" style="background:var(--apricot)"><div><div class="small muted">Streak</div><div class="big">${streak()} day${streak() === 1 ? "" : "s"}</div></div></section>
  </div>
  <div class="grid g2">
    <section class="card"><h2>Ticks by day</h2><div style="display:flex;gap:10px;align-items:flex-end;height:150px">${wk.map(d => { const n = S.log.filter(x => x.d === d).length; return `<div style="flex:1;display:flex;flex-direction:column;align-items:center;gap:6px;justify-content:flex-end;height:100%"><span class="small" style="font-weight:800">${n || ""}</span><div style="width:100%;max-width:44px;height:${Math.max(4, n / maxT * 100)}px;border-radius:12px;background:var(--acc)"></div><span class="small muted">${nice(d, { weekday: "short" })}</span></div>`; }).join("")}</div>
      <div class="row">${perMod.map(([m, n]) => `<span class="chip ${m}">${m}: ${n}</span>`).join("")}</div></section>
    <section class="card"><h2>Assignments</h2><ul class="items">${tmaStatus.map(({ d, s }) => `<li><span class="chip ${d.module}">${d.module}</span><div class="item-main" style="cursor:default"><span class="item-title">${esc(d.tma)}</span><span class="item-sub">Cut-off ${nice(d.cutoff)}</span></div><span class="${s[0]} small">${s[1]}</span></li>`).join("")}</ul></section>
  </div>
  <section class="card"><h2>Next week</h2><div class="grid" style="grid-template-columns:repeat(auto-fit,minmax(120px,1fr))">${nextWeek.map(d => `<div style="padding:12px;border-radius:16px;background:var(--soft);display:flex;flex-direction:column;gap:6px"><strong>${nice(d.date, { weekday: "short", day: "numeric" })}</strong>${d.module ? `<span class="chip ${d.module}">${d.module}</span><span class="small muted">${(d.entries || []).length} items</span>` : `<span class="muted small">${d.off ? "Day off" : "Free"}</span>`}</div>`).join("")}</div></section>`;
}

/* ---------------- Badges ---------------- */
function badgesHtml() {
  checkBadges();
  return BADGES.map(b => { const got = S.badges[b.id]; return `<div class="badge ${got ? "" : "locked"}"><span class="medal" style="background:${b.col}">${ic(b.id.startsWith("s") ? "flame" : b.id.startsWith("h") ? "timer" : b.id.startsWith("tma") ? "target" : b.id === "full" ? "check" : "badges", 30, "var(--ink)")}</span><strong>${esc(b.name)}</strong><span class="small muted">${got ? "Earned " + nice(got) : esc(b.why)}</span></div>`; }).join("");
}

/* ---------------- Settings ---------------- */

// ---------- background textures ----------
const TEXTURES = [["plain","Plain"],["notebook","Notebook"],["graph","Graph paper"],["dots","Dot grid"],["maths","Maths"],["geometry","Geometry"],["sticky","Sticky notes"],["planes","Paper planes"],["pencils","Pencils"],["books","Books"],["tea","Tea"],["bulbs","Lightbulbs"],["moons","Moon phases"],["leaves","Leaves"],["contours","Contours"],["honeycomb","Honeycomb"],["numbers","Numbers"],["graphs","Graphs"],["washi","Washi tape"]];
function texCSS(name, small) {
  const night = S.night, big = ["maths", "geometry", "sticky", "planes", "pencils", "books", "tea", "bulbs", "moons", "leaves", "contours", "numbers", "graphs", "washi"].includes(name);
  const c = night ? `rgba(245,242,237,${small ? .3 : .11})` : `rgba(70,60,95,${small ? .3 : .11})`, c2 = night ? `rgba(245,242,237,${small ? .45 : .19})` : `rgba(70,60,95,${small ? .42 : .18})`;
  const k = small ? (["maths", "numbers"].includes(name) ? .45 : big ? .32 : .6) : 1;
  const G = (body, w = 1.4) => `<g fill='none' stroke='${c2}' stroke-width='${w}' stroke-linecap='round' stroke-linejoin='round'>${body}</g>`;
  const at = (x, y, r, sc, body) => `<g transform='translate(${x} ${y}) rotate(${r}) scale(${sc || 1})'>${body}</g>`;
  const u = (w, h, body) => `url("data:image/svg+xml,${encodeURIComponent(`<svg xmlns='http://www.w3.org/2000/svg' width='${w * k}' height='${h * k}' viewBox='0 0 ${w} ${h}'>${body}</svg>`)}")`;
  switch (name) {
    case "notebook": return { image: `linear-gradient(to right,transparent ${70 * k}px,${night ? "rgba(248,180,200,.18)" : "rgba(230,130,160,.24)"} ${70 * k}px,${night ? "rgba(248,180,200,.18)" : "rgba(230,130,160,.24)"} ${72 * k}px,transparent ${72 * k}px),${u(10, 30, `<line x1='0' y1='29.5' x2='10' y2='29.5' stroke='${c2}' stroke-width='1'/>`)}`, repeat: "no-repeat,repeat" };
    case "graph": return { image: u(100, 100, [0, 20, 40, 60, 80].map(x => `<line x1='${x + .5}' y1='0' x2='${x + .5}' y2='100' stroke='${x ? c : c2}' stroke-width='1'/><line x1='0' y1='${x + .5}' x2='100' y2='${x + .5}' stroke='${x ? c : c2}' stroke-width='1'/>`).join("")) };
    case "dots": return { image: u(24, 24, `<circle cx='12' cy='12' r='1.5' fill='${c2}'/>`) };
    case "maths": { const sy = [["π", 20, 40, -8], ["∑", 120, 30, 6], ["√x", 190, 95, -4], ["∫", 60, 130, 10], ["x²", 150, 175, -6], ["θ", 230, 200, 8], ["∞", 30, 225, 0], ["Δ", 210, 20, -10], ["dy/dx", 90, 210, 4], ["e", 250, 130, 0]];
      return { image: u(280, 250, sy.map(([t, x, y, r]) => `<text x='${x}' y='${y}' transform='rotate(${r} ${x} ${y})' font-family='Georgia,serif' font-size='22' fill='${c2}'>${t}</text>`).join("")) }; }
    case "geometry": return { image: u(240, 220, `<g fill='none' stroke='${c2}' stroke-width='1.5'><path d='M30 60 L60 15 L90 60 Z'/><circle cx='170' cy='45' r='20'/><rect x='120' y='130' width='34' height='34' transform='rotate(15 137 147)'/><path d='M20 170 L70 170 L20 130 Z'/><circle cx='210' cy='180' r='10'/><path d='M190 110 l18 -10 l18 10 l0 20 l-18 10 l-18 -10 Z'/></g>`) };
    case "sticky": { const a = night ? .16 : .4; const f = ["250,237,192", "248,220,227", "218,231,246", "217,238,223"];
      return { image: u(300, 280, [[30, 30, -6, 0], [190, 60, 5, 1], [90, 170, 3, 2], [230, 200, -4, 3]].map(([x, y, r, i]) => `<rect x='${x}' y='${y}' width='54' height='54' rx='3' transform='rotate(${r} ${x + 27} ${y + 27})' fill='rgba(${f[i]},${a})'/>`).join("")) }; }
    case "planes": { const plane = `<path d='M0 0 L30 11 L0 22 L7 11 Z M7 11 L30 11'/>`;
      return { image: u(300, 240, G(at(40, 40, -12, 1, plane) + `<path d='M30 62 q-30 20 -10 50' stroke-dasharray='2 6'/>` + at(190, 120, 18, .9, plane) + `<path d='M185 135 q-40 10 -50 50' stroke-dasharray='2 6'/>` + at(230, 30, 5, .7, plane))) }; }
    case "pencils": { const pen = `<path d='M0 0 h34 v7 h-34 Z M34 0 l9 3.5 l-9 3.5 M-6 0 h6 v7 h-6 Z'/>`;
      return { image: u(280, 240, G(at(30, 40, 20, 1, pen) + at(170, 30, -30, 1, pen) + at(90, 150, 60, 1, pen) + at(200, 170, 5, 1, pen))) }; }
    case "books": { const stack = `<rect x='0' y='0' width='40' height='8' rx='1.5'/><rect x='4' y='8' width='34' height='9' rx='1.5'/><rect x='-2' y='17' width='44' height='8' rx='1.5'/><path d='M6 4 h8 M10 12 h10 M4 21 h12'/>`;
      return { image: u(260, 230, G(at(30, 40, 0, 1, stack) + at(160, 120, -4, 1, stack) + at(60, 170, 3, .8, stack))) }; }
    case "tea": { const cup = `<path d='M0 10 h26 v8 a13 13 0 0 1 -26 0 Z M26 13 q9 0 7 8 q-2 5 -9 4 M-4 32 h34'/><path d='M8 6 q-3 -4 0 -8 M16 6 q-3 -4 0 -8'/>`;
      return { image: u(260, 230, G(at(40, 40, 0, 1, cup) + at(170, 130, 0, 1, cup) + at(200, 30, 0, .7, cup))) }; }
    case "bulbs": { const b = `<path d='M0 0 a13 13 0 1 1 18 0 q-3 3 -3 8 h-12 q0 -5 -3 -8 Z M3 12 h12 M4 15 h10'/><path d='M9 -8 v-3 M-6 -2 l-3 -2 M24 -2 l3 -2'/>`;
      return { image: u(250, 230, G(at(40, 50, 0, 1, b) + at(170, 140, 10, 1, b) + at(190, 30, -8, .7, b))) }; }
    case "moons": { const r = 8, moon = (x, y, f) => `<circle cx='${x}' cy='${y}' r='${r}'/>` + (f === 0 ? `<circle cx='${x}' cy='${y}' r='${r}' fill='${c}'/>` : f === 4 ? "" : `<path d='M${x} ${y - r} A${r} ${r} 0 0 ${f < 2 ? 1 : 0} ${x} ${y + r} A${r * Math.abs(2 - f) / 2} ${r} 0 0 ${f < 2 ? 0 : 1} ${x} ${y - r} Z' fill='${c}' stroke='none'/>`);
      return { image: u(320, 220, G([0, 1, 2, 3, 4].map(i => moon(30 + i * 34, 30, i)).join("") + [4, 3, 2, 1, 0].map((f, i) => moon(170 + i * 34, 140, f)).join(""), 1.1)) }; }
    case "leaves": { const sprig = `<path d='M0 40 q6 -20 2 -40'/><ellipse cx='-6' cy='26' rx='7' ry='3.5' transform='rotate(-35 -6 26)'/><ellipse cx='9' cy='18' rx='7' ry='3.5' transform='rotate(30 9 18)'/><ellipse cx='-3' cy='8' rx='6' ry='3' transform='rotate(-40 -3 8)'/>`;
      return { image: u(260, 240, G(at(40, 40, -10, 1, sprig) + at(180, 110, 25, 1, sprig) + at(90, 170, 60, .8, sprig) + at(220, 20, -40, .7, sprig))) }; }
    case "contours": { const ring = (cx, cy, n) => Array.from({ length: n }, (_, i) => { const a = 18 + i * 16, b = 11 + i * 11; return `<path d='M${cx - a} ${cy} C${cx - a} ${cy - b * 1.2} ${cx + a * .8} ${cy - b} ${cx + a} ${cy - b * .1} C${cx + a * 1.1} ${cy + b} ${cx - a * .6} ${cy + b * 1.3} ${cx - a} ${cy} Z'/>`; }).join("");
      return { image: u(320, 300, G(ring(90, 90, 5) + ring(250, 230, 4), 1.1)) }; }
    case "honeycomb": { const r = 14, w = Math.sqrt(3) * r, hex = (cx, cy) => `<path d='${Array.from({ length: 6 }, (_, i) => { const a = Math.PI / 180 * (60 * i - 30); return (i ? "L" : "M") + (cx + r * Math.cos(a)).toFixed(2) + " " + (cy + r * Math.sin(a)).toFixed(2); }).join(" ")} Z'/>`;
      return { image: u(w, 3 * r, G(hex(w / 2, r) + hex(0, 2.5 * r) + hex(w, 2.5 * r), 1)) }; }
    case "numbers": { const ds = [["3", 20, 40, -8], ["7", 120, 30, 6], ["1", 200, 95, -4], ["0", 60, 130, 10], ["9", 150, 175, -6], ["4", 230, 210, 8], ["2", 30, 225, 0], ["8", 215, 25, -10], ["5", 95, 215, 4], ["6", 255, 130, 0]];
      return { image: u(280, 250, ds.map(([t, x, y, r]) => `<text x='${x}' y='${y}' transform='rotate(${r} ${x} ${y})' font-family='Georgia,serif' font-size='24' fill='${c2}'>${t}</text>`).join("")) }; }
    case "graphs": { const ax = `<path d='M0 0 v-34 M0 0 h40'/>`;
      return { image: u(280, 240, G(at(30, 70, 0, 1, ax + `<path d='M2 -4 q14 -2 18 -14 t18 -14'/>`) + at(170, 90, 0, 1, ax + `<path d='M2 -2 q8 -40 18 -16 q10 24 18 -14'/>`) + at(80, 200, 0, 1, ax + `<path d='M2 -30 q18 40 36 0'/>`) + at(210, 210, 0, .8, ax + `<path d='M2 -2 L38 -30'/>`))) }; }
    case "washi": { const a = night ? .14 : .35, f = ["250,237,192", "248,220,227", "218,231,246", "217,238,223"];
      const tape = (x, y, r, i, dash) => `<g transform='translate(${x} ${y}) rotate(${r})'><rect width='70' height='16' fill='rgba(${f[i]},${a})'/><path d='M4 8 h62' stroke='${c2}' stroke-width='1.2' stroke-dasharray='${dash}'/></g>`;
      return { image: u(300, 260, tape(30, 40, -12, 0, "3 4") + tape(170, 70, 8, 1, "1 5") + tape(70, 170, 4, 2, "8 4") + tape(200, 200, -6, 3, "2 3")) }; }
    default: return { image: "none" };
  }
}
function applyTexture() {
  const el = $("#tex"); if (!el) return; if (!TEXTURES.some(([k]) => k === S.texture)) S.texture = "plain"; const t = texCSS(S.texture);
  el.style.backgroundImage = t.image; el.style.backgroundRepeat = t.repeat || "repeat";
}
function renderSettings() {
  const st = S.settings, f = factors();
  $("#view").innerHTML = `<h1>Settings</h1>
  <section class="card"><h2>Badges</h2><div class="grid" style="grid-template-columns:repeat(auto-fill,minmax(160px,1fr))">${badgesHtml()}</div></section>

  <section class="card"><h2>Pattern</h2><div class="texgrid">${TEXTURES.map(([k, n]) => { const t = texCSS(k, true); return `<button class="texopt" data-tex="${k}" aria-pressed="${(S.texture || "plain") === k}"><span class="texsw" style="background-image:${t.image.replace(/"/g, "&quot;")};background-repeat:${t.repeat || "repeat"}"></span>${n}</button>`; }).join("")}</div></section>

  <section class="card"><h2>Pomodoro</h2><div class="row"><label class="f">Focus (min)<input class="in" type="number" min="5" max="90" id="p-work" value="${S.pomo.work}" style="width:100px"></label><label class="f">Break (min)<input class="in" type="number" min="1" max="30" id="p-brk" value="${S.pomo.brk}" style="width:100px"></label><label class="f">Stopwatch break chime (min)<input class="in" type="number" min="1" max="60" id="p-bm" value="${S.timer.breakMin || 10}" style="width:100px"></label></div></section>

  <section class="card"><h2>Study days</h2>
    ${st.rules ? `<div style="display:flex;gap:28px;flex-wrap:wrap;margin-bottom:6px"><div><div class="small muted">A normal day</div><div style="font-size:26px;font-weight:800">${fmtH(st.rules.H)}</div></div><div><div class="small muted">A Ramadan day</div><div style="font-size:26px;font-weight:800">${fmtH(st.rules.R != null ? st.rules.R : st.rules.H / 2)}</div></div></div>
    <div class="small muted">Worked out from your deadlines and your 10-day buffer. Two days off a week (Monday to Sunday): Tuesday and Friday, unless days off you add below are in that week.</div>` : ""}
    <div class="row"><label class="f">Days off from<input class="in" type="date" id="s-sf"></label><label class="f">to<input class="in" type="date" id="s-st"></label><button class="btn" id="s-addoff">Add days off</button></div>
    ${(st.skipDates || []).filter(d => d >= todayISO()).length ? `<div class="chips">${st.skipDates.filter(d => d >= todayISO()).sort().map(d => `<button class="chip" data-unskip="${d}" style="border:none;cursor:pointer">${nice(d)} ✕</button>`).join("")}</div>` : ""}</section>

  <section class="card"><h2>Location</h2><div class="small">${esc((S.loc || {}).name || "Madinah")}</div>
    <div class="row"><label class="f">Town or city<input class="in" id="s-loc" placeholder="e.g. Bradford" style="width:220px"></label><button class="btn" id="s-locgo">Set</button><button class="btn line" id="s-locme">Use my location</button></div></section>


  <section class="card"><h2>Your study folder</h2><div class="small">${folderState === "ok" ? "Connected" : "Not connected"}</div><div class="row"><button class="btn" id="s-folder">${folderState === "ok" ? "Change folder" : "Connect folder"}</button></div></section>

  <section class="card"><h2>Backup</h2><div class="small">Last backup: ${S.lastBackup ? new Date(S.lastBackup).toLocaleDateString("en-GB") : "never"}${!S.lastBackup || Date.now() - S.lastBackup > 7 * 864e5 ? ` <span class="tag">due</span>` : ""}</div>
    <div class="row"><button class="btn pri" id="s-backup">Back up now</button><label class="btn" for="s-restore">Restore a backup</label><input type="file" id="s-restore" accept=".json,application/json" class="sr"></div></section>`;
  $("#p-work").addEventListener("change", e => { S.pomo.work = Math.max(5, Math.min(90, +e.target.value || 25)); save(); });
  $("#p-brk").addEventListener("change", e => { S.pomo.brk = Math.max(1, Math.min(30, +e.target.value || 5)); save(); });
  $("#p-bm").addEventListener("change", e => { S.timer.breakMin = Math.max(1, Math.min(60, +e.target.value || 10)); save(); });
  $("#s-locgo").addEventListener("click", async () => {
    const q = $("#s-loc").value.trim(); if (!q) return;
    try { const r = await fetch("https://geocoding-api.open-meteo.com/v1/search?count=1&name=" + encodeURIComponent(q)); const j = await r.json(); const g = j.results && j.results[0];
      if (!g) { toast("Couldn't find that place."); return; } S.loc = { name: g.name + (g.country ? ", " + g.country : ""), lat: g.latitude, lon: g.longitude }; save(); weather(true); renderSettings(); toast("Location set."); } catch (e) { toast("Needs internet."); }
  });
  $("#s-locme").addEventListener("click", () => {
    if (!navigator.geolocation) { toast("Location isn't available here."); return; }
    navigator.geolocation.getCurrentPosition(p => { S.loc = { name: "My location", lat: +p.coords.latitude.toFixed(3), lon: +p.coords.longitude.toFixed(3) }; save(); weather(true); renderSettings(); toast("Location set."); }, () => toast("Couldn't get your location."));
  });
  $$("[data-tex]").forEach(b => b.addEventListener("click", () => { S.texture = b.dataset.tex; save(); applyTexture(); renderSettings(); }));
  $("#s-addoff").addEventListener("click", () => { const a = $("#s-sf").value, b = $("#s-st").value || a; if (!a) return; const set = new Set(st.skipDates || []); for (let d = a, g = 0; d <= b && g < 200; d = P.addDays(d, 1), g++) set.add(d); st.skipDates = Array.from(set); S.today = null; invalidate(); save(); renderSettings(); toast("Days off added."); });
  $$("[data-unskip]").forEach(b => b.addEventListener("click", () => { st.skipDates = st.skipDates.filter(d => d !== b.dataset.unskip); S.today = null; invalidate(); save(); renderSettings(); }));
  $("#s-folder").addEventListener("click", connectFolder);
  $("#s-backup").addEventListener("click", backup);
  $("#s-restore").addEventListener("change", ev => restore(ev.target.files[0]));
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

/* ---------------- weather background ---------------- */
let WX = null;
function wxKind(code, temp, isDay) {
  if (code >= 95) return "storm";
  if ((code >= 51 && code <= 67) || (code >= 80 && code <= 82)) return "rain";
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) return "snow";
  if (code === 45 || code === 48) return "fog";
  if (code >= 2 && code <= 3) return "cloud";
  if (isDay && temp >= 35) return "hot";
  return "clear";
}
const WX_LABEL = { storm: "thunder", rain: "rain", snow: "snow", fog: "fog", cloud: "cloudy", hot: "hot", clear: "clear" };
function phaseOf(now, rise, set) {
  if (!rise || !set) return "day";
  const m = 45 * 60000;
  if (now < rise - m || now > set + m) return "night";
  if (Math.abs(now - rise) <= m) return "dawn";
  if (Math.abs(now - set) <= m) return "dusk";
  return "day";
}
const SKY = {
  light: {
    clear: { day: ["#FFEFD2", "#FFF6E6", "#FCE3CC"], dawn: ["#FDE1CC", "#F8DCE3", "#E7DFF7"], dusk: ["#FCD9C5", "#F6D3DE", "#E1D8F4"], night: ["#DEE4F4", "#E7DFF7", "#F1EEF7"] },
    hot: { day: ["#FFD9BE", "#FFEBD9", "#FCD9C2"] },
    cloud: { day: ["#DDE4EE", "#ECEEF2", "#E2E7EE"], night: ["#DCE1EC", "#E6E4EE", "#EEEDF2"] },
    fog: { day: ["#E9E5DF", "#F1EEEA", "#E4E0DA"], night: ["#E2E1E6", "#EAE8EC", "#EFEEF1"] },
    rain: { day: ["#CFDEEE", "#E1E9F3", "#D6E2F0"], night: ["#D4DDEB", "#DFE4EE", "#E6EAF1"] },
    storm: { day: ["#C9D2DF", "#DBE0E8", "#CED6E2"], night: ["#CDD4E1", "#D9DEE8", "#E0E4EC"] },
    snow: { day: ["#EEF3F8", "#F6F8FA", "#EEF2F7"] }
  },
  night: {
    clear: { day: ["#24232B", "#1D1C22", "#2A2630"], night: ["#161A2A", "#1B1A24", "#221E2E"] },
    rain: { day: ["#1D2532", "#1B1F28", "#212835"] }, storm: { day: ["#1A202B", "#171B23", "#1E2430"] },
    cloud: { day: ["#22252C", "#1D1F25", "#24272E"] }, fog: { day: ["#25252A", "#1F1F24", "#29292E"] }
  }
};
function skyColors(kind, phase) {
  const set = SKY[S.night ? "night" : "light"], k = set[kind] || set.clear;
  const cols = k[phase] || k.day || set.clear.day;
  if (S.night) return cols.map(h => boost(h, 1.25, 0));
  return cols.map(h => boost(h, 1.55, 255));
}
function boost(hex, f, base) { const n = parseInt(hex.slice(1), 16), ch = [n >> 16, (n >> 8) & 255, n & 255].map(v => Math.max(0, Math.min(255, Math.round(base + (v - base) * f)))); return "#" + ch.map(v => v.toString(16).padStart(2, "0")).join(""); }
let particles = [], flash = 0, rafId = 0;
function applySky() {
  const kind = WX ? WX.kind : "clear", phase = WX ? WX.phase : "day";
  const c = skyColors(kind, phase);
  document.body.style.background = `linear-gradient(160deg, ${c[0]} 0%, ${c[1]} 50%, ${c[2]} 100%) fixed`;
  document.documentElement.style.setProperty("--bg", c[1]);
  const cv = $("#sky"); if (!cv) return;
  const W = cv.width = innerWidth, H = cv.height = innerHeight;
  const n = kind === "rain" ? 140 : kind === "storm" ? 180 : kind === "snow" ? 90 : kind === "cloud" ? 9 : kind === "fog" ? 6 : (phase === "night" ? 60 : 0);
  particles = Array.from({ length: n }, () => ({ x: Math.random() * W, y: Math.random() * H, s: Math.random(), v: Math.random() }));
  cancelAnimationFrame(rafId);
  const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const ctx = cv.getContext("2d");
  const draw = () => {
    ctx.clearRect(0, 0, W, H);
    const dark = S.night;
    for (const p of particles) {
      if (kind === "rain" || kind === "storm") { ctx.strokeStyle = dark ? "rgba(170,190,220,.45)" : "rgba(95,125,175,.42)"; ctx.lineWidth = 1.4; ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.lineTo(p.x - 3, p.y + 14 + p.s * 8); ctx.stroke(); if (!reduce) { p.y += 7 + p.v * 6; p.x -= 1.2; if (p.y > H) { p.y = -20; p.x = Math.random() * (W + 40); } } }
      else if (kind === "snow") { ctx.fillStyle = dark ? "rgba(230,235,245,.75)" : "rgba(135,150,180,.6)"; ctx.beginPath(); ctx.arc(p.x, p.y, 1.5 + p.s * 2, 0, 7); ctx.fill(); if (!reduce) { p.y += .6 + p.v; p.x += Math.sin(p.y / 40) * .4; if (p.y > H) p.y = -5; } }
      else if (kind === "cloud" || kind === "fog") { const r = (kind === "fog" ? 380 : 180) + p.s * 140; const g = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, r); const col = dark ? "255,255,255" : "255,255,255"; g.addColorStop(0, `rgba(${col},${kind === "fog" ? (dark ? .07 : .7) : (dark ? .06 : .75)})`); g.addColorStop(1, `rgba(${col},0)`); ctx.fillStyle = g; ctx.beginPath(); ctx.arc(p.x, p.y, r, 0, 7); ctx.fill(); if (!reduce) { p.x += .12 + p.v * .15; if (p.x - r > W) p.x = -r; } }
      else { const tw = reduce ? .6 : .4 + .4 * Math.sin(Date.now() / 900 + p.s * 10); ctx.fillStyle = dark ? `rgba(240,240,255,${tw})` : `rgba(120,125,175,${tw * .85})`; ctx.beginPath(); ctx.arc(p.x, p.y * .7, .8 + p.s * 1.2, 0, 7); ctx.fill(); }
    }
    if (kind === "storm" && !reduce) { if (flash > 0) { ctx.fillStyle = `rgba(255,255,255,${flash * (dark ? .12 : .35)})`; ctx.fillRect(0, 0, W, H); flash -= .04; } else if (Math.random() < .002) flash = 1; }
    if ((kind === "clear" || kind === "hot") && phase !== "night") {
      const sx = W * .9, sy = H * .06, pulse = reduce ? 1 : 1 + .04 * Math.sin(Date.now() / 1400);
      const g = ctx.createRadialGradient(sx, sy, 0, sx, sy, Math.max(W, H) * .6 * pulse); g.addColorStop(0, dark ? "rgba(255,210,160,.10)" : "rgba(255,205,140,.55)"); g.addColorStop(.35, dark ? "rgba(255,210,160,.04)" : "rgba(255,220,170,.25)"); g.addColorStop(1, "rgba(255,226,180,0)"); ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
      ctx.fillStyle = dark ? "rgba(255,214,160,.25)" : "rgba(255,196,120,.55)"; ctx.beginPath(); ctx.arc(sx, sy, 60 * pulse, 0, 7); ctx.fill();
      if (!reduce) rafId = requestAnimationFrame(draw);
    }
    if (!reduce && particles.length) rafId = requestAnimationFrame(draw);
  };
  draw();
}
async function weather(force) {
  const loc = S.loc || { name: "Madinah", lat: 24.4672, lon: 39.6111 };
  if (!force && S.wx && S.wx.key === loc.lat + "," + loc.lon && Date.now() - S.wx.t < 30 * 60000 && S.wx.d.hourly && S.wx.d.daily && S.wx.d.daily.temperature_2m_max) { useWx(S.wx.d, loc); return; }
  const q = `latitude=${loc.lat}&longitude=${loc.lon}&current=temperature_2m,weather_code,is_day&hourly=temperature_2m,weather_code,precipitation,precipitation_probability,is_day&daily=sunrise,sunset,weather_code,temperature_2m_max,temperature_2m_min,precipitation_sum,precipitation_probability_max&timezone=auto&forecast_days=2`;
  const ok = d => d && d.current && d.current.temperature_2m != null && d.daily && d.daily.temperature_2m_max && d.daily.temperature_2m_max[0] != null;
  try {
    let d = null;
    try { const r = await fetch("https://api.open-meteo.com/v1/forecast?models=ukmo_seamless&" + q); d = await r.json(); } catch (e) { d = null; }
    if (!ok(d)) { const r = await fetch("https://api.open-meteo.com/v1/forecast?" + q); d = await r.json(); }
    S.wx = { key: loc.lat + "," + loc.lon, t: Date.now(), d }; save(); useWx(d, loc);
  } catch (e) { if (S.wx) useWx(S.wx.d, loc); else applySky(); }
}
function useWx(d, loc) {
  const c = d.current, off = (d.utc_offset_seconds || 0) * 1000;
  const toMs = s => s ? Date.parse(s + ":00Z") - off : null; // local time strings → real time
  const now = Date.now(), rise = toMs(d.daily && d.daily.sunrise && d.daily.sunrise[0]), set = toMs(d.daily && d.daily.sunset && d.daily.sunset[0]);
  WX = { kind: wxKind(c.weather_code, c.temperature_2m, c.is_day), phase: phaseOf(now, rise, set), temp: Math.round(c.temperature_2m) };
  const w = $("#wx"); w.innerHTML = `${ic(WX.kind === "rain" || WX.kind === "storm" ? "coffee" : WX.phase === "night" ? "moon" : "sun", 14)} ${esc((loc.name || "").split(",")[0])} · ${WX.temp}° · ${WX_LABEL[WX.kind]}`; w.style.display = "inline-flex"; w.style.gap = "6px"; w.style.alignItems = "center"; w.hidden = false;
  const dl = d.daily || {};
  WX.fc = dl.temperature_2m_max ? { code: dl.weather_code[0], hi: Math.round(dl.temperature_2m_max[0]), lo: Math.round(dl.temperature_2m_min[0]), rain: dl.precipitation_probability_max && dl.precipitation_probability_max[0] != null ? dl.precipitation_probability_max[0] : null, mm: dl.precipitation_sum ? dl.precipitation_sum[0] || 0 : 0 } : null;
  const hr = d.hourly; WX.hours = null;
  if (hr && hr.time) {
    const nowLocal = new Date(now + off).toISOString().slice(0, 13), today = nowLocal.slice(0, 10);
    WX.hours = hr.time.map((t, i) => ({ t: Math.round(hr.temperature_2m[i]), time: t, code: hr.weather_code[i], day: hr.is_day ? hr.is_day[i] : 1, p: hr.precipitation_probability ? hr.precipitation_probability[i] : null, mm: hr.precipitation ? hr.precipitation[i] : 0 }))
      .filter(x => x.time.slice(0, 13) >= nowLocal && x.time.slice(0, 10) === today && x.t != null && !isNaN(x.t))
      .map(x => ({ h: x.time.slice(11, 13) === "00" ? "12am" : (+x.time.slice(11, 13) % 12 || 12) + (+x.time.slice(11, 13) < 12 ? "am" : "pm"), t: x.t, code: x.code, day: x.day, rain: x.p != null && x.p >= 20 ? x.p + "%" : x.mm >= 0.1 ? "rain" : "" }));
    if (!WX.hours.length) WX.hours = null;
  }
  applySky(); morningWx();
}

/* ---------------- morning screen ---------------- */
function fcText(fc) {
  if (!fc) return "";
  const c = fc.code, label = c >= 95 ? "Thunderstorms" : (c >= 51 && c <= 67) || (c >= 80 && c <= 82) ? "Rain" : (c >= 71 && c <= 77) || c === 85 || c === 86 ? "Snow" : c === 45 || c === 48 ? "Foggy" : c === 3 ? "Cloudy" : c === 2 ? "Partly cloudy" : c === 1 ? "Mostly sunny" : "Sunny";
  return `${label} · high ${fc.hi}° · low ${fc.lo}°${fc.rain != null ? ` · ${fc.rain}% chance of rain` : fc.mm > 0.2 && !/Rain|Thunder/.test(label) ? " · some rain" : ""}`;
}
function todaySummary(entries) {
  const groups = [], byKey = {};
  const add = (key, mod, make) => { if (!byKey[key]) { byKey[key] = { mod, make, nums: [], lo: Infinity, hi: -Infinity, text: null }; groups.push(byKey[key]); } return byKey[key]; };
  const range = (a, b) => a === b ? `${a}` : `${a}–${b}`;
  const plural = w => w.endsWith("y") ? w.slice(0, -1) + "ies" : w + "s";
  for (const e of entries) {
    const it = BYID[e.id]; if (!it) continue; let m;
    if (it.type === "read" && (e.pFrom || it.p_from)) {
      const name = it.title.split(",")[0], g = add(it.module + "|r|" + name, it.module, g => `${name}, ${g.lo === g.hi ? "page" : "pages"} ${range(g.lo, g.hi)}`);
      g.lo = Math.min(g.lo, e.pFrom || it.p_from); g.hi = Math.max(g.hi, e.pTo || it.p_to || it.p_from);
    } else if (it.type === "computer" && (m = it.title.match(/^(Computer Book \w+) Chapter (\d+)/))) {
      const g = add(it.module + "|cb|" + m[1], it.module, g => `${m[1]}, ${g.nums.length > 1 ? "chapters" : "chapter"} ${g.nums.length > 1 ? range(g.nums[0], g.nums[g.nums.length - 1]) : g.nums[0]}`); if (!g.nums.includes(+m[2])) g.nums.push(+m[2]);
    } else if (it.type === "computer" && (m = it.title.match(/^(.*?)\s(\d+\.\d+)/))) {
      const word = m[1], g = add(it.module + "|c|" + word, it.module, g => g.nums.length > 1 ? `${plural(word)} ${g.nums[0]}–${g.nums[g.nums.length - 1]}` : `${word} ${g.nums[0]}`); if (!g.nums.includes(m[2])) g.nums.push(m[2]);
    } else if (it.type === "tma" && (m = it.title.match(/^(TMA \d+): Question (\d+)/))) {
      const t = m[1], g = add(it.module + "|t|" + t, it.module, g => { const n = g.nums.slice().sort((a, b) => a - b); const consec = n.every((x, i) => !i || x === n[i - 1] + 1); return `${t}, ${n.length > 1 && consec ? `Q${n[0]}–Q${n[n.length - 1]}` : n.map(x => "Q" + x).join(", ")}`; }); if (!g.nums.includes(+m[2])) g.nums.push(+m[2]);
    } else {
      const label = entryLabel(e).replace(/\s*\(.*$/, ""); const g = add(it.module + "|o|" + label, it.module, () => label);
    }
  }
  const mods = new Set(groups.map(g => g.mod));
  return groups.map(g => (mods.size > 1 ? g.mod + " · " : "") + g.make(g));
}
function wxIcon(code, day) { return code >= 95 ? "⛈" : (code >= 51 && code <= 67) || (code >= 80 && code <= 82) ? "🌧" : (code >= 71 && code <= 77) || code === 85 || code === 86 ? "❄" : code === 45 || code === 48 ? "🌫" : code === 3 ? "☁" : code === 2 ? (day ? "⛅" : "☁") : day ? "☀" : "☾"; }
function hoursHtml(hours) { return hours.map(x => `<div class="mo-hr"><span class="small muted">${x.h}</span><span class="mo-ic">${wxIcon(x.code, x.day)}</span><strong>${x.t}°</strong>${x.rain ? `<span class="small" style="color:#4F78B5">${x.rain}</span>` : ""}</div>`).join(""); }
function morningWx() { const el = $("#mo-wx"); if (el && WX && WX.fc) { el.textContent = fcText(WX.fc); $("#mo-wxc").hidden = false; const hr = $("#mo-hours"); if (hr && WX.hours) hr.innerHTML = hoursHtml(WX.hours); } }
function showMorning(auto) {
  ensureToday();
  const T = S.today, q = quoteFor(), h = new Date().getHours();
  const lines = T.kind === "off" && !T.entries.length ? ["Day off"] : T.entries.length ? todaySummary(T.entries) : ["Nothing planned today"];
  const mods = [...new Set(T.entries.map(e => BYID[e.id] && BYID[e.id].module).filter(Boolean))];
  const next = deadlines().filter(d => !submitted(d.module + "|" + d.tma) && d.cutoff >= todayISO())[0];
  const el = $("#morning");
  el.innerHTML = `<div class="mo-in">
    <div class="mo-top">${h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening"} · ${nice(todayISO(), { weekday: "long", day: "numeric", month: "long" })}</div>
    <blockquote class="mo-q" style="--qs:${q.q.length < 60 ? 80 : q.q.length < 110 ? 62 : 48}px">“${esc(q.q)}”</blockquote><div class="mo-s">${esc(q.s)}</div>
    <div class="mo-grid">
      <div class="mo-card" style="background:var(--lilac)"><span class="small muted">Today${mods.length === 1 ? " · " + mods[0] : ""}</span><ul class="mo-list">${lines.map(l => `<li>${esc(l)}</li>`).join("")}</ul></div>
      ${next ? (() => { const dl = P.daysBetween(todayISO(), next.cutoff); return `<div class="mo-card" style="background:var(--butter)"><span class="small muted">Next deadline</span><strong>${esc(next.module + " " + next.tma)} · ${nice(next.cutoff, { day: "numeric", month: "short" })}</strong><span class="mo-big">${dl === 0 ? "Due today" : dl + (dl === 1 ? " day left" : " days left")}</span></div>`; })() : ""}
      <div class="mo-card mo-wide" id="mo-wxc" style="background:var(--sky)"${WX && WX.fc ? "" : " hidden"}><span class="small muted">${esc(((S.loc || {}).name || "Madinah").split(",")[0])} today · Met Office</span><strong id="mo-wx">${WX && WX.fc ? esc(fcText(WX.fc)) : ""}</strong><div class="mo-hours" id="mo-hours">${WX && WX.hours ? hoursHtml(WX.hours) : ""}</div></div>
    </div>
    <button class="btn pri mo-go" id="mo-go">Let's go</button></div>`;
  el.hidden = false; requestAnimationFrame(() => el.classList.add("show"));
  if (auto) { S.morningSeen = todayISO(); save(); }
  const close = () => { el.classList.remove("show"); setTimeout(() => { el.hidden = true; if (auto) maybeWeekly(); }, 450); };
  el.onclick = ev => { if (!ev.target.closest(".mo-card")) close(); };
  document.addEventListener("keydown", function k(ev) { if (ev.key === "Escape" && !el.hidden) { close(); document.removeEventListener("keydown", k); } });
  $("#mo-go").focus();
}
function maybeWeekly() {
  if (new Date().getDay() !== 1 || S.reviewSeen === todayISO()) return;
  S.reviewSeen = todayISO(); save();
  const m = $("#modal"); m.classList.remove("compact"); $("#m-title").textContent = "Your week"; $("#m-sub").textContent = "";
  $("#m-body").innerHTML = `<div class="wk-pop">${reviewHtml(-1)}</div>`;
  $("#m-actions").innerHTML = `<button class="btn pri" id="m-close">Close</button>`;
  m.hidden = false; m.classList.add("wide");
  const close = () => { m.hidden = true; m.classList.remove("wide"); };
  $("#m-close").addEventListener("click", close); m.onclick = ev => { if (ev.target === m) close(); };
}

/* ---------------- start ---------------- */
load(); applyPreDone();
// 14 Dec 2026: a unit a day as extras for 15–19 Dec (MST374 Units 3, 4, 5 with their TMA 02 questions)
if (!S.migUnitDays) {
  const r = (a, b) => PLAN.items.filter(i => i.module === "MST374" && i.id >= a && i.id <= b && i.type !== "marker" && !(i.tma && i.tma !== "TMA 02" && i.type === "tma")).map(i => i.id);
  S.pinDays = Object.assign(S.pinDays || {}, {
    "2026-12-15": r("MST374-0035", "MST374-0048"),
    "2026-12-16": r("MST374-0050", "MST374-0064"),
    "2026-12-17": r("MST374-0066", "MST374-0079"),
    "2026-12-19": r("MST374-0080", "MST374-0091") });
  S.migUnitDays = true; save();
}
// 28 Dec 2026: modules alternate — 1 day each until MST374 TMA 02 is in (13 Jan), then 2 days each until Ramadan,
// then the plan picks one module a day by deadline again.
// Replaces the M348-only week and the even spread to 3 Jan.
if (!S.migAltC) {
  const r = S.settings.rules;
  if (r) {
    r.alternate = { order: ["M348", "MST374"], phases: [{ from: "2026-12-28", len: 1 }, { from: "2027-01-14", len: 2 }, { from: "2027-02-08", len: 0 }] };
    r.evenDates = []; r.key = "";
    const dm = Object.assign({}, S.settings.dayMins); for (const d of Object.keys(dm)) if (d >= "2026-12-27" && d <= "2027-01-03") delete dm[d]; S.settings.dayMins = dm;
  }
  if (S.deadlines && S.deadlines["M348|TMA 03"]) S.deadlines["M348|TMA 03"].target = "2027-01-23";
  S.migEven = true;
  if (S.today && S.today.date === todayISO()) S.today = null;
  S.migAltC = true; save();
}
// 27 Dec 2026: Tue 29 Dec and Fri 1 Jan are study days this once (no days off that week)
if (!S.migWork1229) { const r = S.settings.rules; if (r) { r.workDates = Array.from(new Set((r.workDates || []).concat(["2026-12-29", "2027-01-01"]))); r.key = ""; } S.migWork1229 = true; save(); }
// 31 Dec 2026: today is an MST374 day (the turns carry on from here)
if (!S.migMst1231) { const r = S.settings.rules; if (r && r.alternate) { r.alternate.dayModule = Object.assign({}, r.alternate.dayModule, { "2026-12-31": "MST374" }); r.key = ""; } if (S.today && S.today.date === "2026-12-31") S.today = null; S.migMst1231 = true; save(); }
// 1 Jan 2027: today is an MST374 day too, plus the M348 TMA question she moved
if (!S.migMst0101) {
  const r = S.settings.rules; if (r && r.alternate) { r.alternate.dayModule = Object.assign({}, r.alternate.dayModule, { "2027-01-01": "MST374" }); r.key = ""; }
  const pm = Object.fromEntries((window.PLAN.items || []).map(i => [i.id, i])); for (const id of Object.keys(S.moved || {})) { const it = pm[id]; if (it && it.module === "M348" && it.tma && !it.finish && (S.progress[id] || 0) < 0.999) S.moved[id] = "2027-01-01"; }
  if (S.today && S.today.date === "2027-01-01") S.today = null; S.migMst0101 = true; save();
}
// 27 Dec 2026: M348 Units 5–6 and TMA 03 spread evenly over 27 Dec – 3 Jan, finishing on the 3rd
function evenSpread() {
  const t = todayISO(), from = "2026-12-27", to = "2027-01-03";
  if (S.migEven || t > to) return;
  const ch = ITEMS.filter(i => i.module === "M348" && i.type !== "marker");
  const fin = ch.findIndex(i => i.id === "M348-0166"), skip = new Set(skipList());
  let tot = 0; for (let i = 0; i <= fin; i++) { const it = ch[i]; if (skip.has(it.id)) continue; tot += (it.minutes || 0) * (1 - Math.min(1, S.progress[it.id] || 0)); }
  const days = []; for (let d = t < from ? from : t; d <= to; d = P.addDays(d, 1)) days.push(d);
  const share = Math.ceil(tot / Math.max(0.2, paceRatio()) / days.length / 5) * 5;
  const doneToday = (S.log || []).filter(l => l.d === t && BYID[l.id] && BYID[l.id].module !== "M348").reduce((a, l) => a + (l.b || 0), 0) / Math.max(0.2, paceRatio());
  const st = S.settings; st.dayMins = Object.assign({}, st.dayMins);
  for (const d of days) st.dayMins[d] = share + (d === t ? Math.round(doneToday) : 0);
  st.rules.evenDates = days; st.rules.key = "";
  S.deadlines = S.deadlines || {}; S.deadlines["M348|TMA 03"] = Object.assign({}, S.deadlines["M348|TMA 03"], { target: to });
  if (S.today && S.today.date === t) S.today = null;
  S.migEven = true; save();
}
// 1 Jan 2027: 1–4 Jan are all MST374 and TMA 02 is fully finished and submitted on the 4th, the work spread equally
// over the four days (the M348 TMA question she moved to today counts in today's share).
// Then: 5 Jan off, 6 Jan M248 TMA 03 (all of it, submitted that day), then M348 only until its TMA 03 is submitted.
function mstSpread() {
  const t = todayISO(), from = "2027-01-01", to = "2027-01-04", m248Day = "2027-01-06";
  if (S.migMstSpread4 || t > to) return;
  // no M348 on these days: the M348 question that was moved here goes back into the M348 work, in its normal place
  for (const id of Object.keys(S.moved || {})) { const it = BYID[id]; if (it && it.module !== "MST374" && S.moved[id] >= from && S.moved[id] <= to) delete S.moved[id]; }
  const r = S.settings.rules; if (!r) return;
  if (r.alternate) { const dm = Object.assign({}, r.alternate.dayModule); for (let d = from; d <= to; d = P.addDays(d, 1)) dm[d] = "MST374"; r.alternate.dayModule = dm; }
  r.m248Dates = Object.assign({}, r.m248Dates, { "TMA 03": [m248Day] });
  r.hold = { module: "M348", from: "2027-01-07", until: "M348|TMA 03" };
  const skip = new Set(skipList()), left = it => (it.minutes || 0) * (1 - Math.min(1, S.progress[it.id] || 0));
  const days = []; for (let d = t < from ? from : t; d <= to; d = P.addDays(d, 1)) days.push(d);
  // everything left up to and including TMA 02's submit, pinned to the four days in order, equal time each
  const ch = ITEMS.filter(i => i.module === "MST374" && i.type !== "marker");
  const fin = ch.findIndex(i => i.finish && i.tma === "TMA 02");
  const todo = []; for (let i = 0; i <= fin; i++) if (!skip.has(ch[i].id) && left(ch[i]) > 0) todo.push(ch[i]);
  const moved = Object.keys(S.moved || {}).filter(id => BYID[id] && S.moved[id] === t && BYID[id].module !== "MST374" && left(BYID[id]) > 0);
  // what's already been done today doesn't count: only the work still to do is split
  const all = todo.reduce((a, it) => a + left(it), 0) + moved.reduce((a, id) => a + left(BYID[id]), 0);
  const per = all / days.length; S.pins = {};
  let k = 0, acc = moved.reduce((a, id) => a + left(BYID[id]), 0);
  for (const it of todo) {
    const m = left(it);
    if (k < days.length - 1 && acc > 0 && acc + m / 2 > per) { k++; acc = 0; }
    S.pins[it.id] = days[k]; acc += m;
  }
  // 6 Jan: the whole of M248 TMA 03
  for (const it of ITEMS) if (it.module === "M248" && it.tma === "TMA 03" && it.type === "tma" && !skip.has(it.id) && left(it) > 0) S.pins[it.id] = m248Day;
  // nothing else added on those days (the pinned work fills them)
  const st = S.settings; st.dayMins = Object.assign({}, st.dayMins);
  for (const d of days.concat([m248Day])) st.dayMins[d] = 1;
  r.evenDates = []; r.workDates = Array.from(new Set((r.workDates || []).concat(days, [m248Day]))); r.key = "";
  S.deadlines = S.deadlines || {}; S.deadlines["MST374|TMA 02"] = Object.assign({}, S.deadlines["MST374|TMA 02"], { target: to });
  if (S.today && S.today.date === t) S.today = null;
  S.migMstSpread = true; S.migMstSpread2 = true; S.migMstSpread3 = true; S.migMstSpread4 = true; save();
}
// 27 Dec 2026: the gaps left in M348 Unit 4 are dropped (not going back to them)
if (!S.migU4Drop) {
  S.skip = Array.from(new Set((S.skip || []).concat(["M348-0096", "M348-0097", "M348-0098", "M348-0099", "M348-0100", "M348-0101", "M348-0102"].filter(id => (S.progress[id] || 0) < 0.999))));
  if (S.today && S.today.date === todayISO()) S.today = null; // rebuild today's list as an M348 day (ticked items stay)
  S.migU4Drop = true; save();
}
// 17 Dec 2026: the new plan (see "the plan from 17 Dec 2026" above)
if (!S.migNewPlan) {
  const st = S.settings, add = (a, b) => { for (let d = a; d <= b; d = P.addDays(d, 1)) if (!st.skipDates.includes(d)) st.skipDates.push(d); };
  st.skipDates = (st.skipDates || []).slice();
  add("2026-12-26", "2026-12-28"); add("2027-01-04", "2027-01-06"); add("2027-02-05", "2027-02-07"); add("2027-03-06", "2027-03-12"); add("2027-05-14", "2027-05-18");
  st.skipDates.sort();
  st.rules = { from: NP_FROM, defOff: [2, 5], ramFrom: RAM_FROM, ramTo: RAM_TO, H: 300, R: 150 };
  S.pinDays = {}; S.hoursLock = 0; S.later = {};
  S.migNewPlan = true; rebuildItems(); save();
}
// 16 Dec 2026: unit-a-day extras turned off (remaining days dropped)
if (!S.migUnitDaysOff) { if (S.pinDays) { delete S.pinDays["2026-12-17"]; delete S.pinDays["2026-12-19"]; } S.migUnitDaysOff = true; save(); }
// 14 Dec 2026: clear every "later" mark so all modules go back to plain order
if (!S.migLaterClear) { S.later = {}; S.migLaterClear = true; save(); }
// 13 Dec 2026: MST374 started again from the beginning; the redone work goes on today's list so no deadline moves
if (!S.migMstReset) {
  const ids = ["MST374-0000", "MST374-0001", "MST374-0002", "MST374-0003", "MST374-0004"];
  for (const id of ids) delete S.progress[id];
  S.pinToday = { date: todayISO(), ids }; S.migMstReset = true; save();
}
// 13 Dec 2026: M348 TMA 02 Q2(f) left out of the submission
// and the end of Unit 4 (pages 361–372, notebooks 4.10–4.12) put off until after TMA 02 is submitted
if (!S.migQ2f) {
  S.skip = Array.from(new Set((S.skip || []).concat("M348-0103")));
  S.later = S.later || {}; for (const id of ["M348-0098", "M348-0099", "M348-0100", "M348-0101", "M348-0102"]) if ((S.progress[id] || 0) < 0.999 && !S.later[id]) S.later[id] = "2026-12-14";
  S.migQ2f = true; save();
}
// the hours plan agreed on 10 Dec 2026
if (!S.migHours1210) {
  const st = S.settings;
  st.offDays = [5]; st.extraOff = []; st.holidays = [];
  st.periods = [
    { from: "2026-12-01", to: "2026-12-15", mins: 420, off: [5] },
    { from: "2026-12-16", to: "2027-01-02", mins: 420, off: [5, 6] },
    { from: "2027-01-03", to: "2027-01-05", mins: 0, off: [] },
    { from: "2027-01-06", to: "2027-02-07", mins: 300, off: [5, 6] },
    { from: "2027-02-08", to: "2027-03-09", mins: 180, off: [5] },
    { from: "2027-03-10", to: "2027-05-26", mins: 360, off: [5, 6] },
    { from: "2027-05-27", to: "2027-06-04", mins: 300, off: [5] }];
  st.skipDates = (st.skipDates || []).filter(d => !["2027-01-04", "2027-01-05", "2027-01-06"].includes(d));
  S.migHours1210 = true; if (S.today && !S.today.entries.some(e => e.done)) S.today = null; invalidate(); save();
}
if (!S.mig1218 && S.deadlines && S.deadlines["M348|TMA 02"] && S.deadlines["M348|TMA 02"].cutoff === "2026-12-08") {
  S.deadlines["M348|TMA 02"] = { cutoff: "2026-12-18", target: "2026-12-15" };
  S.extensions = (S.extensions || []).concat({ key: "M348|TMA 02", asked: "2026-12-06", status: "granted", newDate: "2026-12-18", aim: "2026-12-15", note: "" });
  for (const d of ["2026-12-06", "2026-12-07", "2026-12-08"]) if (S.settings.dayMins && S.settings.dayMins[d] === 960) delete S.settings.dayMins[d];
  S.mig1218 = true; if (S.today && !S.today.entries.some(e => e.done)) S.today = null; save();
}
rebuildItems();
evenSpread(); if (!S.migMstSpread4) { mstSpread(); rebuildItems(); invalidate(); }
// 1 Jan 2027: rebuild today's list once (it had lost the work fixed to today); ticked items stay
if (!S.migToday0101 && todayISO() === "2027-01-01") { S.today = null; S.migToday0101 = true; save(); }
$("#night").addEventListener("click", () => { S.night = !S.night; save(); render(); applySky(); });
addEventListener("resize", () => { clearTimeout(window._rs); window._rs = setTimeout(applySky, 200); });
setInterval(() => weather(), 15 * 60000);
setupSearch();
initFolder().then(render);
render();
if (S.morningSeen !== todayISO()) showMorning(true); else maybeWeekly();
setInterval(timerLoop, 1000);
document.addEventListener("visibilitychange", () => { if (!document.hidden && S.today && S.today.date !== todayISO()) { invalidate(); render(); } });
weather();
if ("serviceWorker" in navigator && location.protocol === "https:") navigator.serviceWorker.register("sw.js").catch(() => { /* offline support unavailable */ });
