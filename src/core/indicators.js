// Indicator engine: pure functions over bars / trades so each one can be
// regression-tested against exchange data. Price rows use the same keys as
// the footprint: row key k covers [k*row, (k+1)*row).
import { aggregateFp, delta } from './bars.js';

const median = (a) => { if (!a.length) return 0; const s = a.slice().sort((x, y) => x - y); return s[s.length >> 1]; };

// Calls fn(rowKey, sellVol, buyVol) for a bar's volume at `row` granularity.
// Full footprints are exact; kline-only bars spread volume evenly over [l, h].
export function eachRow(bar, step, row, fn) {
  if (bar.fp && bar.full) {
    for (const [k, c] of aggregateFp(bar.fp, step, row)) fn(k, c[0], c[1]);
  } else if (bar.v > 0) {
    const k0 = Math.floor(bar.l / row + 1e-7), k1 = Math.floor(bar.h / row + 1e-7);
    const n = k1 - k0 + 1, s = (bar.v - bar.buyV) / n, b = bar.buyV / n;
    for (let k = k0; k <= k1; k++) fn(k, s, b);
  }
}

// ---------- Market structure ----------
// Swing pivots need `len` bars on each side; a pivot is only known `len` bars
// later, so breaks are evaluated from the confirmation bar onward (no lookahead).
export function marketStructure(bars, len = 3) {
  const pivots = [];
  for (let i = len; i < bars.length - len; i++) {
    let hi = true, lo = true;
    for (let j = i - len; j <= i + len && (hi || lo); j++) {
      if (j === i) continue;
      if (bars[j].h >= bars[i].h) hi = false;
      if (bars[j].l <= bars[i].l) lo = false;
    }
    if (hi) pivots.push({ i, price: bars[i].h, kind: 'H' });
    if (lo) pivots.push({ i, price: bars[i].l, kind: 'L' });
  }
  let lastH = null, lastL = null;
  for (const p of pivots) {
    if (p.kind === 'H') { p.label = !lastH ? 'H' : p.price > lastH.price ? 'HH' : 'LH'; lastH = p; }
    else { p.label = !lastL ? 'L' : p.price > lastL.price ? 'HL' : 'LL'; lastL = p; }
  }
  // Zig-zag: alternate H/L, keeping the more extreme of consecutive same-kind pivots.
  const zig = [];
  for (const p of pivots) {
    const last = zig.at(-1);
    if (last && last.kind === p.kind) {
      if ((p.kind === 'H' && p.price > last.price) || (p.kind === 'L' && p.price < last.price)) zig[zig.length - 1] = p;
    } else zig.push(p);
  }
  // Break of structure: close through the latest confirmed swing. In the
  // direction of the prevailing trend = BOS, against it = CHoCH.
  const events = [];
  let trend = 0, sh = null, sl = null, k = 0;
  for (let i = 0; i < bars.length; i++) {
    while (k < pivots.length && pivots[k].i + len <= i) {
      const p = pivots[k++];
      if (p.kind === 'H') sh = { ...p, broken: false }; else sl = { ...p, broken: false };
    }
    const c = bars[i].c;
    if (sh && !sh.broken && c > sh.price) { sh.broken = true; events.push({ i, from: sh.i, price: sh.price, dir: 1, type: trend < 0 ? 'CHoCH' : 'BOS' }); trend = 1; }
    if (sl && !sl.broken && c < sl.price) { sl.broken = true; events.push({ i, from: sl.i, price: sl.price, dir: -1, type: trend > 0 ? 'CHoCH' : 'BOS' }); trend = -1; }
  }
  return { pivots, zig, events, trend };
}

// ---------- Rolling (developing) session POC ----------
export function rollingPoc(bars, sessionOf, step, row) {
  const out = new Array(bars.length);
  let cur = null, rows = new Map(), pocK = null, pocV = -1;
  for (let i = 0; i < bars.length; i++) {
    const s = sessionOf(bars[i].t);
    if (s !== cur) { cur = s; rows = new Map(); pocK = null; pocV = -1; }
    eachRow(bars[i], step, row, (k, sv, bv) => {
      const v = (rows.get(k) || 0) + sv + bv;
      rows.set(k, v);
      if (v > pocV) { pocV = v; pocK = k; }
    });
    out[i] = pocK == null ? NaN : (pocK + 0.5) * row;
  }
  return out;
}

// ---------- Session levels (POC / VAH / VAL / VWAP) for a bar set ----------
export function sessionLevels(bars, step, row) {
  const rows = new Map();
  let pv = 0, v = 0;
  for (const b of bars) {
    eachRow(b, step, row, (k, sv, bv) => rows.set(k, (rows.get(k) || 0) + sv + bv));
    pv += ((b.h + b.l + b.c) / 3) * b.v; v += b.v;
  }
  if (!rows.size) return null;
  const keys = [...rows.keys()].sort((a, b) => a - b);
  let pi = 0, total = 0;
  keys.forEach((k, idx) => { total += rows.get(k); if (rows.get(k) > rows.get(keys[pi])) pi = idx; });
  let lo = pi, hi = pi, acc = rows.get(keys[pi]);
  while (acc < total * 0.7 && (lo > 0 || hi < keys.length - 1)) {
    const up = hi < keys.length - 1 ? rows.get(keys[hi + 1]) : -1;
    const dn = lo > 0 ? rows.get(keys[lo - 1]) : -1;
    if (up >= dn) acc += rows.get(keys[++hi]); else acc += rows.get(keys[--lo]);
  }
  return { poc: (keys[pi] + 0.5) * row, vah: (keys[hi] + 1) * row, val: keys[lo] * row, vwap: pv / v, volume: total };
}

// ---------- Absorption bands ----------
// The same settled big-player levels, framed as a price band that lasts
// rather than a bubble at one bar: which side was absorbed, what it cost
// them, and who held. A level stays live until price CLOSES through it --
// a wick into it is a test, not a break.
//
// Only `absorbed` levels qualify. An `initiative` level is the aggressor
// winning, which is a different thing and reads wrongly as support.
export function absorptionBands(events, bars, row, { maxAge = 400, limit = 20, failedLimit = 0, sessionStarts = [] } = {}) {
  const out = [];
  for (const e of events) {
    if (e.kind !== 'absorbed') continue;
    const buyAbsorbed = e.aggressive === 'buy';
    // Aggressive buying absorbed -> a passive seller held the offer, so the
    // level is resistance above. Selling absorbed -> support below.
    const half = row / 2;
    const lo = e.price - half, hi = e.price + half;
    let until = null;
    for (let j = e.i + 1; j < bars.length && j - e.i <= maxAge; j++) {
      if (buyAbsorbed ? bars[j].c > hi : bars[j].c < lo) { until = j; break; }
    }
    out.push({
      i: e.i, lo, hi, until, price: e.price, vol: e.vol,
      side: buyAbsorbed ? -1 : 1,           // the side now favoured
      absorbed: buyAbsorbed ? 'BUY' : 'SELL',
      held: buyAbsorbed ? 'sellers' : 'buyers',
      role: buyAbsorbed ? 'resistance' : 'support',
      notional: e.price * e.vol,
    });
  }
  return keepPerSession(out, { sessionStarts, limit, failedLimit, rank: (b) => b.vol });
}

// ---------- Shared: what a lasting overlay is allowed to draw ----------
// Both lasting overlays -- absorption bands and exhaustion zones -- produce
// far more levels than a chart can carry: a session makes dozens and they
// stack on top of each other. So each session gets a budget and no two kept
// levels may overlap, because a second one inside the first says nothing the
// first did not.
//
// HELD and FAILED levels are ranked SEPARATELY, each by `rank`, each with its
// own budget. Ranking survival ahead of size (as the absorption bands did
// until the band backtest) quietly turns the chart into a highlight reel:
// across 35 NIFTY sessions only 15.7% of absorbed levels were never closed
// through, yet 69.1% of the ones drawn had survived, because the failures
// lost their slots to the survivors. More than half the bands on screen were
// there for having worked rather than for being big, so the hold rate a
// trader read off the chart was four times the real one. Failures now get
// their own budget and are drawn faded, which puts the base rate back on the
// chart instead of filtering it away.
//
// The budget is PER SESSION. Taken over the whole loaded history one busy day
// wins every slot and the other days show nothing, which is the one thing a
// multi-day chart is for. Overlap is judged within a day too: the same price
// absorbed again on a later day is a fresh level, not a repeat.
//
// Each kept level carries `day`, `dayHeld` and `dayTotal` so the chart can
// state the day's true hold rate rather than leave it to be inferred from
// this filtered sample.
function keepPerSession(items, { sessionStarts = [], limit, failedLimit, rank }) {
  const dayOfBar = (i) => {
    let d = 0;
    for (const start of sessionStarts) { if (i < start) break; d++; }
    return d;
  };
  const perDay = new Map();
  for (const b of items) {
    const day = dayOfBar(b.i);
    let g = perDay.get(day);
    if (!g) { g = { held: [], failed: [], nHeld: 0, nAll: 0 }; perDay.set(day, g); }
    g.nAll++;
    if (b.until == null) { g.nHeld++; g.held.push(b); } else g.failed.push(b);
  }
  const picked = [];
  for (const [day, g] of perDay) {
    const kept = [];
    // Held first, so a surviving level always wins the space over a failed
    // one at the same price -- it is the one still in play.
    // Two levels clash only if they cover the same prices AT THE SAME TIME.
    // Price alone was enough while every band ran to the right edge, but a
    // failed one stops where price closed through it, so a level that broke
    // at 10:00 does not crowd out a different level at that price at 14:00 --
    // and, more to the point, the held bands stopped swallowing the whole
    // failed budget, which left the base rate just as hidden as before.
    const clash = (b, k) => b.lo < k.hi && b.hi > k.lo &&
      b.i <= (k.until ?? Infinity) && k.i <= (b.until ?? Infinity);
    // An INFINITE budget also drops the overlap test: at that setting the
    // point is to count what a session really produces, and a level suppressed
    // for sitting inside another would make the count read low.
    const take = (list, budget) => {
      const all = budget === Infinity;
      for (const b of list.sort((x, y) => rank(y) - rank(x))) {
        if (budget <= 0) break;
        if (!all && kept.some((k) => clash(b, k))) continue;
        b.day = day; b.dayHeld = g.nHeld; b.dayTotal = g.nAll;
        kept.push(b); budget--;
      }
    };
    take(g.held, limit);
    take(g.failed, failedLimit);
    picked.push(...kept);
  }
  return picked.sort((a, b) => a.i - b.i || a.price - b.price);
}

// ---------- Exhaustion ----------
// The other way a move ends. Absorption is the aggressor running into a wall:
// heavy volume at the extreme that buys no ground, because somebody passive is
// filling all of it. Exhaustion is the aggressor running into NOBODY -- price
// still prints the new high, but it gets there on a fraction of the volume
// that carried the rest of the move, because the side driving it has run out
// of participants.
//
// Two readings, and a bar qualifies on either:
//   tip  the footprint. Aggressor volume in the top `edge` rows of a new high
//        (or the bottom rows of a new low) against that same side's volume per
//        row through the rest of the bar. Needs complete cells, so it goes
//        quiet on partly recorded bars and on feeds with no per-price data.
//   leg  the delta fade `deltaEvents` already finds: a new extreme reached on
//        at most half the delta of the leg's strongest push. Needs only a
//        delta, so it carries the detector wherever the footprint cannot.
//
// WHAT THIS MEASURED, on the 35 cached NIFTY sessions (13,279 one-minute bars
// holding 2,050 thirty-bar extremes): an exhaustion mark does NOT predict a
// reversal. It predicts the END OF CONTINUATION, which is a smaller and
// different claim.
//
// Fading an UNMARKED extreme lost 4.7 NIFTY points over the next 30 bars
// (t = -4.6) -- on this instrument a new extreme usually keeps going, so
// fading one is a losing position by default. Fading a MARKED extreme came
// out at +1.5 points, indistinguishable from zero. The gap between the two
// was +6.2 points (Welch t = 2.4, n = 348) and it survived every setting
// tried: edge 2 and 3, thinness anywhere from 0.2 to 0.7. At edge 1 it
// collapsed, which is why one row is not enough to call a tip thin.
//
// It was positive in September (+7.8) and October (+7.1) and slightly
// negative in November (-1.2). Three months is not a regime test. Read the
// mark as "the trend's edge here is gone", not as a short.
export function exhaustions(bars, step, row, {
  look = 30,          // bars that define a new extreme
  minWin = 10,        // ... but the window is clipped at the session open, and
                      //     a shorter one than this says nothing, so skip it
  edge = 2,           // rows at the extreme that count as the last push
  thin = 0.4,         // their volume per row against the rest of the bar's
  minSpan = 4,        // a bar this narrow has no tip to speak of
  legs = [],          // bar indexes deltaEvents already called a tired leg
  sessionStarts = [],
} = {}) {
  const out = [];
  const legAt = new Set(legs);
  const starts = [0, ...sessionStarts];
  let si = 0;
  for (let i = 1; i < bars.length; i++) {
    // A window may not reach back over the overnight gap: this morning's high
    // against yesterday afternoon's says nothing about who is left in today's
    // move.
    while (si + 1 < starts.length && starts[si + 1] <= i) si++;
    const from = Math.max(i - look, starts[si]);
    if (i - from < minWin) continue;
    const b = bars[i];
    if (b.nd || !b.v || b.h <= b.l) continue;
    let hiMax = -Infinity, loMin = Infinity;
    for (let j = from; j < i; j++) {
      if (bars[j].h > hiMax) hiMax = bars[j].h;
      if (bars[j].l < loMin) loMin = bars[j].l;
    }
    const newHigh = b.h > hiMax, newLow = b.l < loMin;
    // Neither, or an outside bar that made both: there is no single extreme
    // to call exhausted, so say nothing rather than pick one.
    if (newHigh === newLow) continue;
    const ratio = tipRatio(b, step, row, newHigh, edge, minSpan);
    const thinTip = ratio != null && ratio <= thin;
    const leg = legAt.has(i);
    if (!thinTip && !leg) continue;
    out.push({
      i, side: newHigh ? -1 : 1,          // the side now favoured, as everywhere else
      price: newHigh ? b.h : b.l,
      extreme: newHigh ? 'high' : 'low',
      ran: newHigh ? 'buyers' : 'sellers', // who ran out
      ratio, by: thinTip && leg ? 'both' : leg ? 'leg' : 'tip',
      // Thinner tip = stronger. A leg-only call has no tip number to rank on,
      // so it sits at the threshold rather than at the top of the order.
      strength: 1 - Math.min(ratio ?? thin, thin),
    });
  }
  return out;
}

// Aggressor volume per row at the extreme against aggressor volume per row
// through the rest of the bar. Null when the bar cannot answer: no complete
// footprint, too few rows, or nothing traded away from the tip.
function tipRatio(b, step, row, atHigh, edge, minSpan) {
  if (!b.fp || !b.full) return null;
  const cells = aggregateFp(b.fp, step, row);
  const kLo = Math.floor(b.l / row + 1e-7), kHi = Math.floor(b.h / row + 1e-7);
  const span = kHi - kLo + 1;
  if (span < minSpan || span <= edge) return null;
  const col = atHigh ? 1 : 0;   // buying made the high, selling made the low
  let tip = 0, rest = 0;
  for (let k = kLo; k <= kHi; k++) {
    const v = cells.get(k)?.[col] || 0;
    if (atHigh ? k > kHi - edge : k < kLo + edge) tip += v; else rest += v;
  }
  const perRest = rest / (span - edge);
  return perRest > 0 ? (tip / edge) / perRest : null;
}

// ---------- Exhaustion zones ----------
// The same marks, kept as a level that lasts rather than a mark on one bar.
// An exhausted high is a price buying could not get through on the flow it
// had; it stays live until price CLOSES beyond it, at which point the move
// found fuel after all and the zone has failed. Same contract as the
// absorption bands, including the failed budget -- exhaustion fails more
// often than it holds and a chart that drew only the survivors would read as
// a far better signal than it is.
export function exhaustionZones(events, bars, row, {
  maxAge = 400, limit = 10, failedLimit = 10, sessionStarts = [],
} = {}) {
  const half = row / 2;
  const out = events.map((e) => {
    const lo = e.price - half, hi = e.price + half;
    let until = null;
    for (let j = e.i + 1; j < bars.length && j - e.i <= maxAge; j++) {
      if (e.side < 0 ? bars[j].c > hi : bars[j].c < lo) { until = j; break; }
    }
    return { ...e, lo, hi, until, role: e.side < 0 ? 'resistance' : 'support' };
  });
  return keepPerSession(out, { sessionStarts, limit, failedLimit, rank: (z) => z.strength });
}

// ---------- Low volume nodes ----------
// Prices the auction raced through: little traded there, so little inventory
// sits at that level to defend it, and price tends to cross it quickly again.
// Traders use them as the location to work from -- wait for price to return
// to one, then read the flow there rather than anywhere on the chart.
//
// A node only counts inside a VALLEY, with a higher-volume shelf on BOTH
// sides. That is what separates a real LVN from the thin tails every profile
// has at its extremes, which are low for the trivial reason that price barely
// reached them.
export function lowVolumeNodes(vp, row, { maxShare = 0.35, radius = 1, limit = 6 } = {}) {
  if (!vp?.rows?.size) return [];
  const keys = [...vp.rows.keys()].sort((a, b) => a - b);
  const k0 = keys[0], n = keys.at(-1) - k0 + 1;
  if (n < 5) return [];
  // Dense over the whole range: a price that never traded is missing from the
  // map, and it is the deepest kind of node there is.
  // sell + buy: this is TRADED VOLUME per price, never delta. A balanced
  // price that traded heavily is a shelf, not a gap, however little net flow
  // it carries -- the profile the chart draws can be switched to delta, and
  // the nodes must not follow it.
  const vol = new Float64Array(n);
  for (const [k, c] of vp.rows) vol[k - k0] = c[0] + c[1];

  const found = [];
  for (let i = radius; i < n - radius; i++) {
    let isMin = true;
    for (let d = 1; d <= radius && isMin; d++) if (vol[i] > vol[i - d] || vol[i] > vol[i + d]) isMin = false;
    if (!isMin) continue;
    // Walk out each way to the top of the adjoining shelf, stopping where the
    // profile drops below this row again -- that is the next valley, and the
    // volume between the two belongs to this one.
    let left = 0, right = 0;
    for (let j = i - 1; j >= 0; j--) { if (vol[j] > left) left = vol[j]; else if (vol[j] < vol[i]) break; }
    for (let j = i + 1; j < n; j++) { if (vol[j] > right) right = vol[j]; else if (vol[j] < vol[i]) break; }
    const shelf = Math.min(left, right);
    if (!shelf || vol[i] > maxShare * shelf) continue;
    found.push({ k: k0 + i, price: (k0 + i) * row + row / 2, vol: vol[i], shelf, depth: 1 - vol[i] / shelf });
  }
  // Deepest first, and never two rows of one valley reported as two nodes.
  found.sort((a, b) => b.depth - a.depth);
  const kept = [];
  for (const e of found) {
    if (kept.some((x) => Math.abs(x.k - e.k) <= radius + 1)) continue;
    kept.push(e);
    if (kept.length >= limit) break;
  }
  return kept.sort((a, b) => a.price - b.price);
}

// ---------- Footprint imbalances ----------
// Diagonal comparison: buy at row k vs sell at row k-1 (buyers lifting the
// offer one row above where sellers hit), sell at k vs buy at k+1.
// The diagonal row must exist (price actually traded there); bar-edge rows
// with nothing to compare against are not imbalances. Tiny cells are ignored.
export function imbalanceRows(cells, ratio = 3, minShare = 0.05) {
  let maxV = 0;
  for (const c of cells.values()) maxV = Math.max(maxV, c[0], c[1]);
  const floor = maxV * minShare;
  const buy = new Set(), sell = new Set();
  for (const [k, c] of cells) {
    const below = cells.get(k - 1), above = cells.get(k + 1);
    if (below && c[1] > floor && c[1] >= ratio * Math.max(below[0], floor)) buy.add(k);
    if (above && c[0] > floor && c[0] >= ratio * Math.max(above[1], floor)) sell.add(k);
  }
  return { buy, sell };
}

// ---------- Stacked imbalances ----------
// >= `stack` consecutive imbalance rows on one side. Buy stacks act as
// support, sell stacks as resistance, until a later close trades through.
export function stackedImbalances(bars, step, row, { ratio = 3, stack = 3, from = 0 } = {}) {
  const out = [];
  for (let i = Math.max(0, from); i < bars.length; i++) {
    const b = bars[i];
    if (!b.fp || !b.full) continue;
    const cells = aggregateFp(b.fp, step, row);
    const { buy, sell } = imbalanceRows(cells, ratio);
    for (const [set, side] of [[buy, 1], [sell, -1]]) {
      const ks = [...set].sort((a, c) => a - c);
      let run = [];
      const flush = () => {
        if (run.length >= stack) {
          const lo = run[0] * row, hi = (run.at(-1) + 1) * row;
          let end = null;
          for (let j = i + 1; j < bars.length; j++) {
            if ((side > 0 && bars[j].c < lo) || (side < 0 && bars[j].c > hi)) { end = j; break; }
          }
          out.push({ i, side, lo, hi, rows: run.length, end });
        }
        run = [];
      };
      for (const k of ks) { if (run.length && k !== run.at(-1) + 1) flush(); run.push(k); }
      flush();
    }
  }
  return out;
}

// ---------- Volume climax ----------
// Volume >= mult x median of the previous `look` bars, one-sided flow
// (|delta| / volume >= minDelta) and a new `look`-bar high or low.
export function volumeClimax(bars, { look = 60, mult = 4, minDelta = 0.3 } = {}) {
  const out = [];
  for (let i = look; i < bars.length; i++) {
    const b = bars[i];
    if (!b.v) continue;
    const prev = bars.slice(i - look, i);
    if (b.v < mult * median(prev.map((x) => x.v))) continue;
    const d = delta(b);
    if (Math.abs(d) / b.v < minDelta) continue;
    const newHigh = b.h > Math.max(...prev.map((x) => x.h));
    const newLow = b.l < Math.min(...prev.map((x) => x.l));
    if (!newHigh && !newLow) continue;
    out.push({ i, side: d > 0 ? 1 : -1, extreme: newHigh ? 'high' : 'low', ratio: b.v / median(prev.map((x) => x.v)) });
  }
  return out;
}

// ---------- Absorption (trap) markers ----------
// Heavy aggression into a bar's extreme that fails: >= `threshold` sold in the
// bottom `edge` rows yet the bar closes in its upper half (sellers trapped),
// or the mirror for buyers at the top.
export function absorptions(bars, step, row, threshold, edge = 2) {
  const out = [];
  bars.forEach((b, i) => {
    if (!b.fp || !b.full || b.h <= b.l) return;
    const cells = aggregateFp(b.fp, step, row);
    const kLo = Math.floor(b.l / row + 1e-7), kHi = Math.floor(b.h / row + 1e-7);
    let sellLow = 0, buyHigh = 0;
    for (let k = kLo; k < kLo + edge; k++) sellLow += cells.get(k)?.[0] || 0;
    for (let k = kHi; k > kHi - edge; k--) buyHigh += cells.get(k)?.[1] || 0;
    const pos = (b.c - b.l) / (b.h - b.l);
    if (sellLow >= threshold && pos >= 0.5) out.push({ i, side: 1, price: b.l, vol: sellLow });
    if (buyHigh >= threshold && pos <= 0.5) out.push({ i, side: -1, price: b.h, vol: buyHigh });
  });
  return out;
}

// ---------- Delta absorption and exhaustion ----------
// Two ways aggression fails, read from OHLC and delta alone. The footprint
// `absorptions` above needs complete cells, so it goes quiet on any bar the
// recorder only partly covered and on feeds with no per-price data at all;
// these work wherever delta is known, which is everywhere.
//
//   absorption  heavy one-sided delta that buys almost no ground. Market
//               orders are being filled by a passive side that will not step
//               back, so it is the aggressor who ends up trapped.
//   exhaustion  a new extreme reached on a fraction of the delta that built
//               the leg. Price still prints the high, but the side driving it
//               is running out of participants.
//
// Everything is measured against a rolling window, so the thresholds stay
// ratios and no per-instrument contract size has to be configured.
//
// A leg reports at most one exhaustion: once demand has been called thin,
// saying it again on each weaker high would just stack marks on one move.
export function deltaEvents(bars, {
  look = 30,          // window for the medians and the extremes
  // Chosen for how many marks land on the chart, not for what they predict:
  // at 0.25 / 1.2 / 0.25 absorption fired on 15% of NIFTY bars, which is
  // wallpaper. These put it near 5%, about one every twenty bars.
  minPressure = 0.35, // |delta| / volume: how one-sided the bar has to be
  minEffort = 2.0,    // |delta| against the window median, so a quiet bar is not "heavy"
  maxPush = 0.1,      // close move / median range: absorbed if it went nowhere
  fade = 0.5,         // a new extreme on <= this much of the leg's strongest push
  minLeg = 3,         // extremes in a leg before it is worth calling it tired
  sessionStarts = [], // bar indexes where a new session opens
} = {}) {
  const out = [];
  let legUp = null, legDn = null;
  // A leg cannot run across the overnight gap: measuring this morning's high
  // against a push from two days ago says nothing about who is left in the
  // move. The window medians are allowed to span it -- they only describe
  // what a normal bar looks like on this instrument.
  const opens = new Set(sessionStarts);
  for (let i = look; i < bars.length; i++) {
    const b = bars[i];
    if (opens.has(i)) { legUp = null; legDn = null; }
    if (b.nd || !b.v || b.h <= b.l) continue;
    const d = delta(b), ad = Math.abs(d), dir = Math.sign(d);
    const win = bars.slice(i - look, i);
    const medRange = median(win.map((x) => x.h - x.l)) || 1e-9;
    // Floored against volume: a window of evenly matched bars has a median
    // delta of zero, and without the floor every later bar then counts as
    // "heavier than usual" and the detector sprays marks. On liquid data the
    // median delta is well above the floor and it never binds.
    const medVol = median(win.map((x) => x.v));
    const effortScale = Math.max(median(win.map((x) => (x.nd ? 0 : Math.abs(delta(x))))), 0.1 * medVol) || 1e-9;
    const newHigh = b.h > Math.max(...win.map((x) => x.h));
    const newLow = b.l < Math.min(...win.map((x) => x.l));

    // Absorption: one-sided and heavy, yet the close barely moved with it.
    // `side` names the PASSIVE side that won, which is the side to trade with.
    const push = (dir * (b.c - b.o)) / medRange;
    if (ad / b.v >= minPressure && ad >= minEffort * effortScale && push <= maxPush) {
      out.push({ i, kind: 'absorption', side: -dir, price: dir > 0 ? b.h : b.l, delta: d, push });
    }

    // Exhaustion: compare against the strongest push of the current leg, not
    // the previous bar -- in a trend almost every bar is a new high, and
    // measuring each one against the last fires on every pause.
    const leg = newHigh ? legUp : newLow ? legDn : null;
    if (leg && dir === (newHigh ? 1 : -1) && !leg.fired && leg.n >= minLeg && ad <= fade * leg.max) {
      leg.fired = true;
      out.push({
        i, kind: 'exhaustion', side: newHigh ? -1 : 1, price: newHigh ? b.h : b.l,
        delta: d, peak: leg.max, drop: ad / leg.max,
      });
    }
    // A new extreme extends its own leg and ends the opposite one.
    if (newHigh) { legUp = { max: Math.max(legUp?.max ?? 0, ad), n: (legUp?.n ?? 0) + 1, fired: legUp?.fired ?? false }; legDn = null; }
    if (newLow) { legDn = { max: Math.max(legDn?.max ?? 0, ad), n: (legDn?.n ?? 0) + 1, fired: legDn?.fired ?? false }; legUp = null; }
  }
  return out;
}

// ---------- Price impact ----------
// A burst = consecutive same-side aggressive trades, each within `gapMs` of
// the previous. It is an impact when it moves price >= minTicks rows and
// carries >= minVol.
export function priceImpacts(trades, { row, minTicks = 2, minVol = 0.5, gapMs = 250 } = {}) {
  const out = [];
  let run = null;
  const flush = () => {
    if (!run) return;
    const move = (run.to - run.from) * (run.buy ? 1 : -1);
    const ticks = move / row;
    if (ticks >= minTicks && run.vol >= minVol) {
      out.push({ t: run.t0, tEnd: run.t1, side: run.buy ? 1 : -1, from: run.from, to: run.to, vol: run.vol, ticks: Math.round(ticks * 10) / 10 });
    }
    run = null;
  };
  for (const tr of trades) {
    if (run && (tr.buy !== run.buy || tr.t - run.t1 > gapMs)) flush();
    if (!run) run = { buy: tr.buy, t0: tr.t, t1: tr.t, from: tr.p, to: tr.p, vol: 0 };
    run.t1 = tr.t; run.to = tr.p; run.vol += tr.q;
  }
  flush();
  return out;
}

// ---------- Impact zones with lifecycle ----------
// Seeds are outlier-delta bars (initiative). Role follows the outcome:
// absorbed buying -> resistance at the high, absorbed selling -> support at
// the low; held buying -> support, held selling -> resistance at the bar's
// volume POC. Each zone then tracks retests, defences and its break.
export function impactZones(bars, step, row, events, { maxAge = 400 } = {}) {
  const zones = [];
  for (const e of events) {
    if (e.state !== 'absorbed' && e.state !== 'held') continue;
    const b = bars[e.i];
    let role, lo, hi;
    const pad = Math.max(row, (b.h - b.l) * 0.15);
    if (e.state === 'absorbed') {
      role = e.side > 0 ? 'resistance' : 'support';
      [lo, hi] = e.side > 0 ? [b.h - pad, b.h] : [b.l, b.l + pad];
    } else {
      role = e.side > 0 ? 'support' : 'resistance';
      let pk = null, pv = -1;
      eachRow(b, step, row, (k, s, v) => { if (s + v > pv) { pv = s + v; pk = k; } });
      const mid = (pk + 0.5) * row;
      lo = mid - pad / 2; hi = mid + pad / 2;
    }
    const z = { i: e.i, role, lo, hi, origin: e.state, side: e.side, z: e.z, touches: 0, defenses: 0, insideCloses: 0, broken: null, state: 'active' };
    for (let j = e.i + 1; j < bars.length && j - e.i <= maxAge; j++) {
      const x = bars[j];
      const touched = role === 'support' ? x.l <= hi : x.h >= lo;
      if (!touched) continue;
      z.touches++;
      if (role === 'support' ? x.c < lo : x.c > hi) { z.broken = j; z.state = 'broken'; break; }
      if (x.c >= lo && x.c <= hi) z.insideCloses++;
      else z.defenses++;
    }
    if (z.state === 'active' && bars.length - 1 - e.i > maxAge) z.state = 'expired';
    if (z.state === 'active' && (z.touches >= 4 || z.insideCloses >= 2)) z.state = 'weakening';
    z.strength = Math.max(0, Math.min(100, Math.round(35 + 6 * Math.min(z.z, 5) + 12 * z.defenses - 10 * z.insideCloses - (z.state === 'weakening' ? 15 : 0))));
    z.grade = z.strength >= 75 ? 'A' : z.strength >= 55 ? 'B' : z.strength >= 35 ? 'C' : 'D';
    zones.push(z);
  }
  return zones;
}

// ---------- Big-player activity ----------
// Where unusually large, one-sided volume traded at a single price -- the mark
// a size player leaves. Exchanges publish no identity, so this is the
// footprint, not the trader.
//
// A price row qualifies when it trades `mult` times the typical row volume
// with at least `side` of it on one side. What happened next names it:
//   aggressive selling, price then higher  -> a passive BUYER absorbed it
//   aggressive buying,  price then lower   -> a passive SELLER absorbed it
//   aggression with price following through -> that side took liquidity
// A row whose reaction has fully played out is settled: `absorbed` or
// `initiative`, and it never changes afterwards. A row from the last `wait`
// bars is still `forming`: it is judged on the bars so far and can flip, so
// the chart draws it dashed. Set `live: false` to see settled levels only.
export function bigPlayers(bars, step, row, { mult = 4, side = 0.55, wait = 10, keep = 600, live = true, moveAway = 0.6 } = {}) {
  const last = bars.length - 1;
  if (last < 6) return [];
  // Only bars that could produce a mark set the yardstick: bars without a
  // buy/sell split (an exchange candle, no footprint) are skipped below, and
  // including them here calibrated the threshold on the wrong population.
  const sample = [];
  for (const b of bars) {
    if (!b.v || b.nd || !(b.fp && b.full)) continue;
    eachRow(b, step, row, (k, s, bu) => { const v = s + bu; if (v > 0) sample.push(v); });
  }
  if (sample.length < 50) return [];
  const typical = median(sample);
  if (!(typical > 0)) return [];
  // A verdict needs price to have left the level, not a fixed number of bars:
  // waiting `wait` bars on a 15m chart took hours. Once price closes this far
  // away (a fraction of a typical bar's range) the question is answered, so
  // most levels settle on the next bar or two; `wait` is only the backstop.
  const ranges = bars.slice(-200).map((b) => b.h - b.l).filter((x) => x > 0);
  const away = Math.max(row, median(ranges) * moveAway);

  const out = [];
  // Every bar is scanned, including the most recent ones: a level that already
  // settled on the next bar must show up then, not `wait` bars later. When
  // `live` is off the unsettled ones are dropped below instead of the bars
  // being skipped here.
  for (let i = 0; i <= last; i++) {
    const b = bars[i];
    if (!b.v || b.nd) continue;
    eachRow(b, step, row, (k, s, bu) => {
      const vol = s + bu;
      if (vol < mult * typical) return;
      const d = bu - s;
      if (Math.abs(d) / vol < side) return;
      const price = (k + 0.5) * row;
      // The first close far enough from the level settles it; otherwise the
      // close `wait` bars later does.
      let end = -1;
      for (let j = i + 1; j <= Math.min(last, i + wait); j++) {
        if (Math.abs(bars[j].c - price) >= away) { end = j; break; }
      }
      const timedOut = end < 0 && last >= i + wait;
      if (timedOut) end = i + wait;
      const settled = end >= 0;
      if (!settled && !live) return;   // historical mode: only final verdicts
      const close = bars[settled ? end : last].c;
      const aggressive = d > 0 ? 'buy' : 'sell';
      const absorbed = aggressive === 'sell' ? close > price : close < price;
      out.push({
        i, k, price, vol, delta: d, aggressive, absorbed, settled, barsToSettle: settled ? end - i : last - i,
        role: absorbed ? (aggressive === 'sell' ? 'buyer' : 'seller') : (aggressive === 'buy' ? 'buyer' : 'seller'),
        kind: settled ? (absorbed ? 'absorbed' : 'initiative') : 'forming',
        moved: close - price, ratio: vol / typical,
      });
    });
  }
  // A generous cap only to bound the work: the chart shows the biggest of
  // whatever is on screen, so the threshold -- not this -- sets the density.
  return out.sort((a, b) => b.vol - a.vol).slice(0, keep).sort((a, b) => a.i - b.i);
}

// The big-player marks to draw. Every session shows its own, with no
// reference to any other: an earlier day's activity used to set a size floor
// here, which meant a busy Monday could silence Tuesday entirely.
//
// The choice is made once for the whole session and never consults the visible
// range, so zooming and panning only change WHETHER a mark is on screen, never
// WHICH marks exist. An earlier version thinned per visible window, and a mark
// you were looking at vanished the moment you zoomed out.
export function bigPlayersShown(all, sessionStarts = [], bucket = 20) {
  const starts = [0, ...sessionStarts];
  const out = [];
  for (let s = 0; s < starts.length; s++) {
    const from = starts[s], to = starts[s + 1] ?? Infinity;
    // At most one mark per `bucket` bars, so they stay spread across the day.
    // A flat "biggest N" bunched them wherever the heaviest trading was --
    // usually the close -- and left the middle of the day bare. The buckets are
    // a fixed width in bar-index space: they do not move when the chart is
    // panned or zoomed, nor as the session grows.
    const best = new Map();
    for (const e of all) {
      if (e.i < from || e.i >= to) continue;
      const b = Math.floor(e.i / bucket), cur = best.get(b);
      // Ties go to the earlier bar, so the result never depends on input order.
      if (!cur || e.vol > cur.vol || (e.vol === cur.vol && e.i < cur.i)) best.set(b, e);
    }
    out.push(...best.values());
  }
  return out.sort((a, b) => a.i - b.i);
}

// The footprint row that suits this chart, measured from the bars themselves.
//
// Two things make a footprint readable, and they pull against each other:
//   * enough rows to show structure -- a 3-row bar is a blob;
//   * enough volume per row that both sides actually traded there. A cell
//     reading "0 x 325" is not an imbalance, it is a thin cell, and at a fine
//     row most cells look like that.
// So each of the instrument's own row sizes is scored on real footprints and
// the best compromise wins. That makes the setting follow the timeframe AND
// the instrument without anyone choosing: NIFTY's 11-point 1m bar wants a
// different row from its 47-point 15m bar, and both differ from a Rs1,200
// stock whose whole range is one rupee.
const ROWS_WANTED = [8, 16];   // rows per bar: fewer is a blob, more is noise
const TWO_SIDED_MIN = 0.3;     // ...and at least this share of cells with both sides

export function autoRow(bars, inst, { look = 150 } = {}) {
  const ladder = (inst.rows?.length ? inst.rows : [inst.step]).slice().sort((a, b) => a - b);
  const sample = [];
  for (let i = bars.length - 1; i >= 0 && sample.length < look; i--) {
    const b = bars[i];
    if (b.fp && b.full && !b.nd && b.v > 0) sample.push(b);
  }
  // No footprints (exchange history only): fall back to a tenth of the range.
  if (sample.length < 10) {
    const ranges = bars.map((b) => b.h - b.l).filter((x) => x > 0).sort((a, b) => a - b);
    if (!ranges.length) return inst.defaultRow;
    const want = ranges[ranges.length >> 1] / 10;
    return ladder.reduce((best, r) => (Math.abs(Math.log(r / want)) < Math.abs(Math.log(best / want)) ? r : best), ladder[0]);
  }
  const med = (a) => { const x = a.slice().sort((p, q) => p - q); return x[x.length >> 1]; };
  let best = inst.defaultRow, bestScore = Infinity;
  for (const row of ladder) {
    const counts = [], twoSided = [];
    for (const b of sample) {
      const cells = aggregateFp(b.fp, inst.step, row);
      if (!cells.size) continue;
      let both = 0;
      for (const c of cells.values()) if (c[0] > 0 && c[1] > 0) both++;
      counts.push(cells.size);
      twoSided.push(both / cells.size);
    }
    if (!counts.length) continue;
    const n = med(counts), two = med(twoSided);
    // distance outside the wanted band, in log terms, plus a thinness penalty
    const low = ROWS_WANTED[0], high = ROWS_WANTED[1];
    const band = n < low ? Math.log(low / n) : n > high ? Math.log(n / high) : 0;
    const thin = two < TWO_SIDED_MIN ? (TWO_SIDED_MIN - two) * 4 : 0;
    const score = band + thin;
    if (score < bestScore) { bestScore = score; best = row; }
  }
  return best;
}

// ---------- CVD signal: who is in control ----------
// Over a rolling `len`-bar window:
//   pressure = net aggressor share = sum(delta) / sum(volume), in [-1, 1]
//   move     = price change over the window in units of average bar range
// States:
//   'buyers'   aggressive buying AND price rising      (initiative working)
//   'sellers'  aggressive selling AND price falling
//   'absorbBuy'  aggressive buying but price not rising  -> a passive seller is absorbing
//   'absorbSell' aggressive selling but price not falling -> a passive buyer is absorbing
//   'neutral'  no clear aggressor side
// Strength scales with |pressure|. Uses raw per-bar delta, so it is
// independent of where the CVD line is anchored.
export function cvdPressure(bars, { len = 20, minPressure = 0.08, minMove = 0.5 } = {}) {
  const out = new Array(bars.length).fill(null);
  let sd = 0, sv = 0, sr = 0, nd = 0; // nd = bars in window with unknown delta
  for (let i = 0; i < bars.length; i++) {
    const b = bars[i];
    sd += delta(b); sv += b.v; sr += b.h - b.l; if (b.nd) nd++;
    if (i >= len) { const o = bars[i - len]; sd -= delta(o); sv -= o.v; sr -= o.h - o.l; if (o.nd) nd--; }
    if (i < len - 1 || sv <= 0 || nd > 0) continue;
    const pressure = sd / sv;
    const avgRange = sr / len || 1e-9;
    const move = (b.c - bars[i - len + 1].o) / avgRange;
    let state = 'neutral';
    if (pressure >= minPressure) state = move >= minMove ? 'buyers' : move <= 0 ? 'absorbBuy' : 'neutral';
    else if (pressure <= -minPressure) state = move <= -minMove ? 'sellers' : move >= 0 ? 'absorbSell' : 'neutral';
    out[i] = { state, pressure, move, strength: Math.min(1, Math.abs(pressure) / 0.3) };
  }
  return out;
}

// Fast/slow EMA crossover on the cumulative delta line, which turns the shape
// of CVD into dated signals: fast over slow = the recent flow is buying
// faster than the run average, fast under slow = selling.
//
// CVD restarts at every session anchor and breaks over stretches with no
// recorded delta, so each accumulation run carries its own pair of EMAs --
// running one across a reset would read the jump back to zero as a signal.
// Both start seeded at the first value of the run, which makes them equal
// there, so no cross is reported until the run is `slow` bars old; otherwise
// the shared seed fires one on the second bar of every session.
//
// `cvd` is the same array the pane draws (per the CVD anchor setting) and
// `reset[i]` marks the first bar of a run. Nothing here looks ahead: a cross
// at bar i is known at bar i.
export function cvdEmaCross(cvd, reset, { fast = 9, slow = 21 } = {}) {
  const n = cvd.length;
  if (slow <= fast) slow = fast + 1;
  const f = new Array(n).fill(NaN), sl = new Array(n).fill(NaN), crosses = [];
  const kf = 2 / (fast + 1), ks = 2 / (slow + 1);
  let ef = 0, es = 0, run = 0, prev = 0; // prev: last armed sign of fast - slow
  for (let i = 0; i < n; i++) {
    const v = cvd[i];
    if (!Number.isFinite(v)) { run = 0; prev = 0; continue; }
    if (run === 0 || reset?.[i]) { ef = es = v; run = 1; prev = 0; }
    else { ef += (v - ef) * kf; es += (v - es) * ks; run++; }
    f[i] = ef; sl[i] = es;
    if (run < slow) continue;
    const sign = ef > es ? 1 : ef < es ? -1 : 0;
    if (!sign) continue;
    if (prev && sign !== prev) crosses.push({ i, dir: sign > 0 ? 'bull' : 'bear', cvd: v, fast: ef, slow: es });
    prev = sign;
  }
  return { fast: f, slow: sl, crosses };
}

// Price/CVD divergence at confirmed swing pivots (no lookahead: a pivot is
// known `len` bars after it forms). Bearish: price higher high, CVD lower
// high -> buying is fading. Bullish: price lower low, CVD higher low ->
// selling is fading. CVD here is the continuous (never reset) running sum.
export function cvdDivergences(bars, { len = 3, maxGap = 60, minDrop = 3 } = {}) {
  const cum = new Array(bars.length);
  let s = 0; for (let i = 0; i < bars.length; i++) { s += delta(bars[i]); cum[i] = s; }
  // How far CVD must actually move to count, in units of a typical bar's
  // delta near the pivot. Without this ANY drop qualified: a 195 dip on a
  // running total of -746,460 was being drawn as "buying fading".
  const absD = bars.map((b) => Math.abs(delta(b)));
  const scaleAt = (i) => median(absD.slice(Math.max(0, i - maxGap), i + 1).filter((v) => v > 0));
  const { pivots } = marketStructure(bars, len);
  const out = [];
  let lastH = null, lastL = null;
  for (const p of pivots) {
    const prev = p.kind === 'H' ? lastH : lastL;
    if (prev && p.i - prev.i <= maxGap) {
      // A stretch with no recorded delta has no scale to judge against, so it
      // produces no divergence rather than a meaningless one.
      const need = minDrop * scaleAt(p.i);
      const moved = Math.abs(cum[p.i] - cum[prev.i]) >= need && need > 0;
      if (moved && p.kind === 'H' && p.price > prev.price && cum[p.i] < cum[prev.i]) out.push({ type: 'bearish', from: prev.i, to: p.i, confirmedAt: p.i + len, p0: prev.price, p1: p.price, c0: cum[prev.i], c1: cum[p.i] });
      if (moved && p.kind === 'L' && p.price < prev.price && cum[p.i] > cum[prev.i]) out.push({ type: 'bullish', from: prev.i, to: p.i, confirmedAt: p.i + len, p0: prev.price, p1: p.price, c0: cum[prev.i], c1: cum[p.i] });
    }
    if (p.kind === 'H') lastH = p; else lastL = p;
  }
  return out;
}

// ---------- Liquidity tracker (Bookmap LT style) ----------
// Resting bid and ask size summed across the WHOLE recorded depth, weighted
// so that levels near the price count most: weight = 0.5 ^ (distance /
// halfLife). Returns per-bar { bid, ask } from the last book snapshot inside
// each bar, so the curves line up with the candles.
//
// Our snapshots store one size per price bucket without a side, so the split
// is made at the bar's closing price: buckets below it are bids, above asks.
// That matches how a book looks at that moment (nothing rests across the spread).
export function liquidityTracker(heat, series, i0, i1, halfLife) {
  const out = new Array(series.bars.length);
  if (!heat.snaps.length || halfLife <= 0) return out;
  const k = Math.LN2 / halfLife;
  for (let i = Math.max(0, i0); i <= Math.min(series.bars.length - 1, i1); i++) {
    const bar = series.bars[i];
    const si = heat.indexAt(Math.min(series.endOf(i), Date.now()));
    if (si < 0) continue;
    const snap = heat.snaps[si];
    // Cached per snapshot: the same snapshot serves every bar it covers.
    if (snap.lt && snap.lt.half === halfLife && snap.lt.mid === bar.c) { out[i] = snap.lt; continue; }
    let bid = 0, ask = 0;
    for (let j = 0; j < snap.sizes.length; j++) {
      const q = snap.sizes[j];
      if (q <= 0) continue;
      const price = (snap.lo + j + 0.5) * heat.step, d = price - bar.c;
      const w = Math.exp(-k * Math.abs(d));
      if (d < 0) bid += q * w; else ask += q * w;
    }
    out[i] = snap.lt = { half: halfLife, mid: bar.c, bid, ask };
  }
  return out;
}

// Per-bar buy/sell volume carried by price impacts.
export function impactFlow(series, impacts) {
  const buy = new Float64Array(series.bars.length), sell = new Float64Array(series.bars.length);
  for (const im of impacts) {
    const i = series.indexAt(im.t);
    if (i < 0) continue;
    (im.side > 0 ? buy : sell)[i] += im.vol;
  }
  return { buy, sell };
}
