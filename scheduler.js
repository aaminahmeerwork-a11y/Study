/* Study planner engine: turns the ordered study chains into day-by-day lists.
   Shared by the app (browser) and the tests (Node). */
(function (root) {
  "use strict";
  const MODULES = ["MST374", "M348", "M248"];

  function pad(n) { return (n < 10 ? "0" : "") + n; }
  function toISO(d) { return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()); }
  function fromISO(s) { const [y, m, d] = s.split("-").map(Number); return new Date(y, m - 1, d, 12); }
  function addDays(s, n) { const d = fromISO(s); d.setDate(d.getDate() + n); return toISO(d); }
  function daysBetween(a, b) { return Math.round((fromISO(b) - fromISO(a)) / 86400000); }
  function weekday(s) { return fromISO(s).getDay(); } // 0 Sun .. 6 Sat

  const DEFAULT_SETTINGS = {
    weekdayMins: 300,
    weekendMins: 450,
    offDays: [5],                                   // Friday
    extraOff: [],                                   // second weekly day off (none for now)
    holidays: [{ from: "2026-12-21", to: "2027-01-01", mins: 450 }],
    skipDates: [],                                  // one-off days off
    periods: [{ from: "2026-12-01", to: "2027-02-07", mins: 420 }],
    dayMins: {}  // same hours every study day (Madinah, until Ramadan)
  };

  // the plan from 17 Dec 2026: 2 days off a week (Mon–Sun); days off you add yourself use them up first,
  // otherwise Tuesday and Friday (with one of your own, Friday stays off; if yours is a Friday, Tuesday does)
  function weeklyOff(s, st) {
    const r = st.rules, skip = st.skipDates || [];
    const wd = weekday(s), mon = addDays(s, -((wd + 6) % 7));
    const own = []; for (let i = 0; i < 7; i++) { const x = addDays(mon, i); if (skip.includes(x)) own.push(x); }
    if ((r.workDates || []).includes(s)) return false;
    if (own.length >= 2) return false;
    const def = r.defOff || [2, 5];
    if (own.length === 1) { const keep = weekday(own[0]) === 5 ? 2 : 5; return wd === keep; }
    return def.includes(wd);
  }
  function cap(s, st) {
    const wd = weekday(s);
    if (st.dayMins && st.dayMins[s] != null) return st.dayMins[s];
    if ((st.skipDates || []).includes(s)) return 0;
    const r = st.rules;
    if (r && s >= r.from) {
      if (weeklyOff(s, st)) return 0;
      if (r.ramFrom && s >= r.ramFrom && s <= r.ramTo) return r.R != null ? r.R : Math.round((r.H || 300) / 2);
      return r.H || 300;
    }
    // a period with its own days off decides the day on its own
    for (const p of st.periods || []) if (p.off && s >= p.from && s <= p.to) return p.off.includes(wd) ? 0 : p.mins;
    if (st.offDays.includes(wd)) return 0;
    for (const x of st.extraOff || []) if (x.day === wd && s >= x.from && (!x.to || s <= x.to)) return 0;
    for (const p of st.periods || []) if (s >= p.from && s <= p.to) return p.mins;
    const weekend = wd === 0 || wd === 6;
    let base = weekend ? st.weekendMins : st.weekdayMins;
    for (const h of st.holidays || []) if (!weekend && s >= h.from && s <= h.to) base = Math.max(base, h.mins);
    return base;
  }

  function chains(items) {
    const c = {}; MODULES.forEach(m => c[m] = []);
    items.forEach(it => { (c[it.module] = c[it.module] || []).push(it); });
    return c;
  }

  function pagesOf(it) { return it.p_to - it.p_from + 1; }

  // cursor for one module: index of current item plus what's left of it
  function initCursor(ch, i, progress, ff) {
    while (i < ch.length) {
      const it = ch[i];
      const f = progress[it.id] || 0;
      if (it.type === "marker" || f < 0.999) break;
      i++;
    }
    const cur = { i, remMin: 0, pageFrom: null, started: false };
    if (i < ch.length) setItem(cur, ch[i], progress[ch[i].id] || 0, ff(ch[i]));
    return cur;
  }
  function setItem(cur, it, f, factor) {
    const full = (it.minutes || 0) * factor;
    cur.started = f > 0.001;
    if (it.type === "read" && it.p_from) {
      const tot = pagesOf(it);
      cur.pageFrom = it.p_from + Math.round(f * tot);
      cur.remMin = (it.p_to - cur.pageFrom + 1) * (full / tot);
    } else {
      cur.pageFrom = null;
      cur.remMin = (1 - f) * full;
    }
  }
  function advance(cur, ch, progress, ff) {
    cur.i++;
    while (cur.i < ch.length && ch[cur.i].type !== "marker" && (progress[ch[cur.i].id] || 0) >= 0.999) cur.i++;
    if (cur.i < ch.length) setItem(cur, ch[cur.i], progress[ch[cur.i].id] || 0, ff(ch[cur.i]));
  }

  // once a TMA's "finish and submit" item is ticked, any of its questions left unticked are dropped
  // (the study content stays in the queue, so skipped units still get studied later)
  function normProgress(items, progress, skip) {
    const p = Object.assign({}, progress || {});
    for (const id of skip || []) p[id] = 1;
    const sub = {};
    for (const it of items) if (it.finish && (p[it.id] || 0) >= 0.999) sub[it.module + "|" + it.tma] = true;
    for (const it of items) if (it.type === "tma" && sub[it.module + "|" + it.tma]) p[it.id] = 1;
    return p;
  }

  /* plan(): simulate from `start` and return days.
     Deadline-first: always works on whatever is due soonest (by its aim date), fills every study day,
     and gives a day more (up to 1.5x) when the work left before an aim date won't fit otherwise.
     state = { progress: {id: fraction}, factor: {type: x}, skip: [ids] }
     opts = { settings, blocks (only "off" blocks are used), paceRatio, end, maxDays } */
  function plan(items, state, start, opts) {
    opts = opts || {};
    const st = Object.assign({}, DEFAULT_SETTINGS, opts.settings || {});
    const end = opts.end || "2027-07-31";
    const maxDays = opts.maxDays || 400;
    const ratio = opts.paceRatio || 1;
    const ch = chains(items);
    const progress = normProgress(items, state.progress, state.skip);
    const ff = it => { const f = state.factor || {}; return f[it.type] || f[it.module] || 1; };
    const capCache = {};
    const baseCap = s => (s in capCache ? capCache[s] : (capCache[s] = Math.round(cap(s, st) * ratio)));
    // one-off days off: that day's work is spread over the 3 study days before and the 3 after it
    const spreadAdd = {};
    for (const off of (opts.spreadOff || [])) {
      if (off < start) continue;
      const lost = Math.round(cap(off, Object.assign({}, st, { skipDates: (st.skipDates || []).filter(x => x !== off) })) * ratio);
      if (!lost) continue;
      const before = [], after = [];
      for (let x = addDays(off, -1), g = 0; before.length < 3 && x >= start && g < 21; x = addDays(x, -1), g++) if (baseCap(x)) before.push(x);
      for (let x = addDays(off, 1), g = 0; after.length < 6 - before.length && g < 30; x = addDays(x, 1), g++) if (baseCap(x)) after.push(x);
      const tgt = before.concat(after); if (!tgt.length) continue;
      for (const x of tgt) spreadAdd[x] = (spreadAdd[x] || 0) + Math.round(lost / tgt.length);
    }
    const capOf = s => { const c = baseCap(s); return c ? c + (spreadAdd[s] || 0) : 0; };
    const offBlock = d => (opts.blocks || []).some(b => b.off && b.to && d >= b.from && d <= b.to);

    const BYID = {}, order = {}; items.forEach((it, i) => { BYID[it.id] = it; order[it.id] = i; });
    // remaining work per item
    const R = {};
    for (const m of MODULES) for (const it of ch[m]) {
      if (it.type === "marker") continue;
      const f = progress[it.id] || 0; if (f >= 0.999) continue;
      const cur = { remMin: 0, pageFrom: null, started: false }; setItem(cur, it, f, ff(it));
      if (cur.remMin > 0.5) R[it.id] = cur;
    }
    // each item's aim date = the aim of the next TMA/EMA it leads up to
    // items put off for later wait until the date given, and their aim is the TMA after the one they were skipped for
    const lat = state.later || {}, mov = state.moved || {};
    // moved items wait for their chosen date, then go on that date's list whatever the module
    const nb = it => { let a = it.not_before || ""; const b = lat[it.id] || "", c = mov[it.id] || ""; if (b > a) a = b; if (c > a) a = c; return a; };
    const aim = {};
    for (const m of MODULES) { let next = end, after = end; for (let i = ch[m].length - 1; i >= 0; i--) { const it = ch[m][i]; if (it.finish && it.target && (progress[it.id] || 0) < 0.999) { after = next; next = it.target; } aim[it.id] = it.aimBy && it.aimBy < next ? it.aimBy : next; } }
    const isFree = (it, d) => R[it.id] && !(nb(it) > d) && !(it.not_after && d > it.not_after);
    const nextOf = (m, d) => pickNext(ch[m], it => R[it.id] && isFree(it, d), lat);
    // how much harder today needs to be so every aim date still fits
    function rate(d) {
      const byAim = {};
      for (const m of MODULES) for (const it of ch[m]) if (R[it.id]) {
        const a = aim[it.id] < d ? d : aim[it.id];
        if (nb(it) > a) continue;
        byAim[a] = (byAim[a] || 0) + R[it.id].remMin;
      }
      let need = 0, worst = 0, capSum = 0, x = d;
      for (const a of Object.keys(byAim).sort()) {
        need += byAim[a];
        while (x <= a) { capSum += offBlock(x) ? 0 : capOf(x); x = addDays(x, 1); }
        if (capSum > 0) worst = Math.max(worst, need / capSum); else if (need > 0) worst = Math.max(worst, 99);
      }
      return worst;
    }
    function boost(d) {
      const byAim = {};
      for (const m of MODULES) for (const it of ch[m]) if (R[it.id]) {
        const a = aim[it.id] < d ? d : aim[it.id];
        if (nb(it) > a) continue;
        byAim[a] = (byAim[a] || 0) + R[it.id].remMin;
      }
      let need = 0, worst = 1, capSum = 0, x = d;
      for (const a of Object.keys(byAim).sort()) {
        need += byAim[a];
        while (x <= a) { capSum += offBlock(x) ? 0 : capOf(x); x = addDays(x, 1); }
        if (capSum > 0) worst = Math.max(worst, need / capSum); else if (need > 0) worst = Math.max(worst, 1.5);
      }
      return Math.min(1.5, worst);
    }

    const days = [];
    let d = start, prevMod = null;
    for (let n = 0; n < maxDays && d <= end; n++, d = addDays(d, 1)) {
      if (!Object.keys(R).length) break;
      const c0 = capOf(d);
      // work fixed to a day (moved with ↷, or pinned by a plan change) goes on that day; anything left from an earlier day goes on the first day
      const pin = state.pins || {};
      const forced = Array.from(new Set(Object.keys(mov).concat(Object.keys(pin)))).filter(id => R[id] && [mov[id], pin[id]].some(x => x && (x === d || (x < d && d === start)))).sort((a, b) => order[a] - order[b]);
      if ((c0 === 0 || offBlock(d)) && !forced.length) { days.push({ date: d, off: true, entries: [] }); continue; }
      let c;
      if (opts.spread) {
        // just what the aim dates need (plus a margin), never less than the floor or more than the cap
        const want = c0 * rate(d) * (opts.margin || 1.15);
        const cm = opts.capMaxOf ? opts.capMaxOf(d, c0) : (opts.capMax || 1e9);
        c = Math.round(Math.max(Math.min(opts.floor || 0, c0), Math.min(cm, want)));
      } else if (opts.fixed) c = c0; else c = Math.round(c0 * boost(d));
      let excl = (opts.moduleDays && opts.moduleDays[d]) || (opts.exclusive && d >= opts.exclusive.from && d <= opts.exclusive.to ? opts.exclusive.module : null);
      if (opts.hold && d >= opts.hold.from && R[opts.hold.finishId] && excl !== "M248") excl = opts.hold.module;
      let lock = null, lastUnit = null;
      let left = c; const entries = [], used = {};
      for (const id of forced) {
        const it = BYID[id], cur = R[id], e = { id, mins: Math.max(1, Math.round(cur.remMin)), part: cur.started ? "rest" : "all", moved: true };
        if (cur.pageFrom != null) { e.pFrom = cur.pageFrom; e.pTo = it.p_to; }
        entries.push(e); left -= cur.remMin; used[it.module] = (used[it.module] || 0) + cur.remMin; delete R[id];
      }
      while (left > 0) {
        let pick = null;
        for (const m of MODULES) {
          if (excl && m !== excl) continue;
          if (lock && m !== lock) continue;
          if (opts.allowed && !opts.allowed(m, d)) continue;
          const it = nextOf(m, d); if (!it) continue;
          // a module saved for last only starts once the others have nothing left (its own set-aside days aside)
          if (opts.lastModule === m && !it.ownDay && MODULES.some(o => o !== m && ch[o].some(x => R[x.id]))) continue;
          const a = aim[it.id];
          if (!pick || a < pick.a || (a === pick.a && m === prevMod)) pick = { m, it, a };
        }
        // a day set aside for one module that has nothing to do: any module can use it
        if (!pick && excl && !entries.length && opts.moduleDays && opts.moduleDays[d]) { excl = null; continue; }
        if (!pick) break;
        // a day ends when a unit is finished (the next unit starts the next day), unless the unit ended early in the day
        if (opts.unitStop && !(opts.evenDates || []).includes(d) && lastUnit && pick.it.type !== "tma" && pick.it.unit && pick.it.unit !== lastUnit && (c - left) >= c * 0.5) break;
        if (opts.oneModule) lock = pick.m;
        if (pick.it.type !== "tma" && pick.it.unit) lastUnit = pick.it.unit;
        const it = pick.it, cur = R[it.id], need = cur.remMin;
        if (need <= left + 10) {
          const e = { id: it.id, mins: Math.max(1, Math.round(need)), part: cur.started ? "rest" : "all" };
          if (cur.pageFrom != null) { e.pFrom = cur.pageFrom; e.pTo = it.p_to; }
          entries.push(e); left -= need; used[pick.m] = (used[pick.m] || 0) + need; delete R[it.id]; prevMod = pick.m;
          // the day a TMA is finished ends there
          if (it.finish && /^TMA/.test(it.tma || "")) { left = 0; break; }
        } else {
          if (left < 30) break;
          if (cur.pageFrom != null) {
            const tot = it.p_to - cur.pageFrom + 1, mpp = need / tot, can = Math.floor(left / mpp);
            if (can < 2 || can >= tot) break;
            entries.push({ id: it.id, mins: Math.round(can * mpp), part: "pages", pFrom: cur.pageFrom, pTo: cur.pageFrom + can - 1 });
            cur.pageFrom += can; cur.remMin -= can * mpp; cur.started = true; used[pick.m] = (used[pick.m] || 0) + can * mpp; left = 0;
          } else {
            entries.push({ id: it.id, mins: Math.round(left), part: cur.started ? "continue" : "start" });
            cur.remMin -= left; cur.started = true; used[pick.m] = (used[pick.m] || 0) + left; left = 0;
          }
          prevMod = pick.m;
        }
      }
      if (!entries.length) { days.push({ date: d, free: true, entries: [] }); continue; }
      const mods = Object.keys(used).sort((a, b) => used[b] - used[a]);
      days.push({ date: d, module: mods[0], modules: mods, entries, cap: c, used: Math.round(c - left), boosted: c > c0 + 5 });
    }
    return days;
  }

  // next item in a module: in order, except that work put off for later waits behind a TMA's own questions,
  // so you finish and submit the TMA first, then go back to it before anything new
  function pickNext(chain, ok, lat) {
    let L = null;
    for (const it of chain) {
      if (!ok(it)) continue;
      if (lat[it.id]) { if (!L) L = it; continue; }
      return L && it.type !== "tma" ? L : it;
    }
    return L;
  }

  // the next piece of work in a module after today's entries (for "Do the next one")
  function nextEntry(items, state, module, afterEntries, date) {
    const ch = chains(items)[module];
    const progress = normProgress(items, state.progress, state.skip);
    const ff = it => { const f = state.factor || {}; return f[it.type] || f[it.module] || 1; };
    for (const e of afterEntries || []) { const it = items.find(x => x.id === e.id); applyEntry(progress, items, e, it ? ff(it) : 1); }
    const d = date || toISO(new Date());
    const lat = state.later || {}, mov = state.moved || {};
    const it = pickNext(ch, x => x.type !== "marker" && (progress[x.id] || 0) < 0.999 && !([x.not_before || "", lat[x.id] || "", mov[x.id] || ""].sort().pop() > d), lat);
    if (!it) return null;
    const cur = { remMin: 0, pageFrom: null, started: false }; setItem(cur, it, progress[it.id] || 0, ff(it));
    const e = { id: it.id, mins: Math.max(1, Math.round(cur.remMin)), part: cur.started ? "rest" : "all", extra: true };
    if (cur.pageFrom != null) { e.pFrom = cur.pageFrom; e.pTo = it.p_to; }
    return e;
  }

  // progress after finishing an entry
  function applyEntry(progress, items, e, factor) {
    const it = items.find(x => x.id === e.id); if (!it) return;
    const before = progress[it.id] || 0;
    let f;
    if (e.part === "all" || e.part === "rest") f = 1;
    else if (it.type === "read" && it.p_from && e.pTo) f = (e.pTo - it.p_from + 1) / pagesOf(it);
    else f = before + e.mins / Math.max(1, (it.minutes || 1) * (factor || 1));
    progress[it.id] = Math.min(1, Math.max(before, f));
    return before;
  }

  const api = { normProgress, MODULES, DEFAULT_SETTINGS, toISO, fromISO, addDays, daysBetween, cap, plan, nextEntry, applyEntry, chains };
  if (typeof module !== "undefined" && module.exports) module.exports = api; else root.Planner = api;
})(typeof window !== "undefined" ? window : globalThis);
