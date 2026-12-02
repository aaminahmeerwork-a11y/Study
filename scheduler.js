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

  function cap(s, st) {
    const wd = weekday(s);
    if (st.dayMins && st.dayMins[s] != null) return st.dayMins[s];
    if (st.offDays.includes(wd)) return 0;
    if ((st.skipDates || []).includes(s)) return 0;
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
     state = { progress: {id: fraction}, factor: {module: x}, lastStudied: {module: iso} } */
  function plan(items, state, start, opts) {
    opts = opts || {};
    const st = Object.assign({}, DEFAULT_SETTINGS, opts.settings || {});
    const end = opts.end || "2027-05-31";
    const maxDays = opts.maxDays || 400;
    const ch = chains(items);
    const progress = normProgress(items, state.progress, state.skip);
    const ff = it => { const f = state.factor || {}; return f[it.type] || f[it.module] || 1; };
    const factor = ff;
    const cursors = {}; const last = {};
    MODULES.forEach(m => {
      cursors[m] = initCursor(ch[m], 0, progress, ff);
      last[m] = (state.lastStudied || {})[m] || addDays(start, -3);
    });
    // cumulative capacity for quick range sums
    const capCache = {};
    const capOf = s => (s in capCache ? capCache[s] : (capCache[s] = cap(s, st)));
    function capRange(a, b) { let t = 0, x = a, n = 0; while (x <= b && n < 500) { t += capOf(x); x = addDays(x, 1); n++; } return t; }

    // fixed module blocks: date ranges first, then "until this TMA is finished" blocks in order
    const blocks = opts.blocks || [];
    const finIdx = {};
    for (const m of MODULES) ch[m].forEach((it, i) => { if (it.finish) finIdx[m + "|" + it.tma] = i; });
    const finDone = key => { const [m] = key.split("|"); const i = finIdx[key]; return i == null || cursors[m].i > i || (progress[ch[m][i].id] || 0) >= 0.999; };
    function blockFor(d) {
      for (const b of blocks) if (b.to && d >= b.from && d <= b.to) return b;
      for (const b of blocks) if (b.until && (!b.from || d >= b.from) && !finDone(b.until)) return b;
      return null;
    }
    const usable = (m, d) => { const cur = cursors[m], list = ch[m];
      while (cur.i < list.length && list[cur.i].type === "marker") advance(cur, list, progress, ff);
      return cur.i < list.length && !(list[cur.i].not_before && list[cur.i].not_before > d); };

    const days = [];
    let d = start;
    for (let n = 0; n < maxDays && d <= end; n++, d = addDays(d, 1)) {
      if (!MODULES.some(m => cursors[m].i < ch[m].length)) break;
      const c = capOf(d);
      if (c === 0) { days.push({ date: d, off: true, entries: [] }); continue; }
      const blk = blockFor(d);
      if (blk && blk.off) { days.push({ date: d, off: true, flight: true, entries: [] }); continue; }
      let best = blk && blk.module && usable(blk.module, d) ? { m: blk.module, score: 99, dl: d, forced: true } : null;
      for (const m of (best ? [] : MODULES)) {
        const cur = cursors[m], list = ch[m];
        // skip markers at the cursor
        while (cur.i < list.length && list[cur.i].type === "marker") advance(cur, list, progress, ff);
        if (cur.i >= list.length) continue;
        const nb = list[cur.i].not_before;
        if (nb && nb > d) continue;
        let need = 0, dl = null;
        for (let i = cur.i; i < list.length; i++) {
          const it = list[i];
          need += i === cur.i ? cur.remMin : (progress[it.id] || 0) >= 0.999 ? 0 : (it.minutes || 0) * ff(it);
          if (it.target) { dl = it.target; break; }
        }
        if (!dl) dl = end;
        const avail = Math.max(1, capRange(d, dl < d ? d : dl));
        const ratio = need / avail;
        const gap = daysBetween(last[m], d);
        const score = ratio * (daysBetween(d, dl) <= 14 ? 1.5 : 1) + (gap >= 6 ? 0.15 : 0) + (dl <= d ? 5 : 0); // a target that is today or passed comes first
        if (!best || score > best.score + 1e-9 || (Math.abs(score - best.score) < 1e-9 && dl < best.dl)) best = { score, m, dl };
      }
      if (!best) { days.push({ date: d, free: true, entries: [] }); continue; }
      const m = best.m, list = ch[m], cur = cursors[m];
      let left = c; const entries = [];
      while (left > 0 && cur.i < list.length) {
        const it = list[cur.i];
        if (it.type === "marker") { advance(cur, list, progress, ff); continue; }
        if (it.not_before && it.not_before > d) break;
        const need = cur.remMin;
        if (need <= left + 10) {
          const e = { id: it.id, mins: Math.max(1, Math.round(need)), part: cur.started ? "rest" : "all" };
          if (cur.pageFrom != null) { e.pFrom = cur.pageFrom; e.pTo = it.p_to; }
          entries.push(e); left -= need;
          advance(cur, list, progress, ff);
          if (blk && blk.stopAtFinish && it.finish) break;
        } else {
          if (left < 30) break;
          if (cur.pageFrom != null) {
            const tot = it.p_to - cur.pageFrom + 1, mpp = need / tot;
            const can = Math.floor(left / mpp);
            if (can < 2 || can >= tot) break;
            entries.push({ id: it.id, mins: Math.round(can * mpp), part: "pages", pFrom: cur.pageFrom, pTo: cur.pageFrom + can - 1 });
            cur.pageFrom += can; cur.remMin -= can * mpp; cur.started = true; left -= can * mpp;
            break;
          } else {
            entries.push({ id: it.id, mins: Math.round(left), part: cur.started ? "continue" : "start" });
            cur.remMin -= left; cur.started = true; left = 0;
          }
        }
      }
      last[m] = d;
      days.push({ date: d, module: m, entries, cap: c, used: Math.round(c - left) });
    }
    return days;
  }

  // the next piece of work in a module after today's entries (for "Do the next one")
  function nextEntry(items, state, module, afterEntries) {
    const ch = chains(items)[module];
    const progress = normProgress(items, state.progress, state.skip);
    const ff = it => { const f = state.factor || {}; return f[it.type] || f[it.module] || 1; };
    for (const e of afterEntries || []) { const it = items.find(x => x.id === e.id); applyEntry(progress, items, e, it ? ff(it) : 1); }
    const cur = initCursor(ch, 0, progress, ff);
    while (cur.i < ch.length && ch[cur.i].type === "marker") advance(cur, ch, progress, ff);
    if (cur.i >= ch.length) return null;
    const it = ch[cur.i];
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
