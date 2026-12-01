import { aggregateFp, delta } from './bars.js';

// ---------- Heatmap history ----------
// One snapshot of resting liquidity per second, bucketed at `heatStep`.
export class HeatHistory {
  constructor(step, maxSnapshots = 7200) {
    this.step = step;
    this.max = maxSnapshots;
    this.snaps = []; // {t, lo, sizes: Float32Array}
    this.ref = 1;    // robust intensity reference (~99th percentile)
  }

  push(t, snap) {
    if (!snap) return;
    this.snaps.push({ t, lo: snap.lo, sizes: snap.sizes });
    if (this.snaps.length > this.max) this.snaps.splice(0, this.snaps.length - this.max);
    const vals = Array.from(snap.sizes).filter((v) => v > 0).sort((a, b) => a - b);
    if (vals.length) {
      const p = vals[Math.floor(vals.length * 0.99)];
      // smooth so colours do not flicker; seed directly from the first snapshot
      this.ref = this.snaps.length === 1 ? p : this.ref * 0.9 + p * 0.1;
    }
  }

  // Merge recorded history (older, ascending) in front of live snapshots.
  prepend(history) {
    const first = this.snaps[0]?.t ?? Infinity;
    const older = history.filter((s) => s.t < first);
    this.snaps = older.concat(this.snaps);
    if (this.snaps.length > this.max) this.snaps.splice(0, this.snaps.length - this.max);
    if (older.length && this.snaps.length === older.length) {
      const vals = Array.from(older.at(-1).sizes).filter((v) => v > 0).sort((a, b) => a - b);
      if (vals.length) this.ref = vals[Math.floor(vals.length * 0.99)];
    }
  }

  indexAt(t) {
    const s = this.snaps;
    let lo = 0, hi = s.length - 1, r = -1;
    while (lo <= hi) { const m = (lo + hi) >> 1; if (s[m].t <= t) { r = m; lo = m + 1; } else hi = m - 1; }
    return r;
  }
}

// ---------- Volume profile over a bar range ----------
// Bars with a footprint contribute exact per-price volume; kline-only bars
// spread their volume evenly across [low, high] (standard approximation).
export function volumeProfile(bars, i0, i1, step, row) {
  const rows = new Map(); // rowKey -> [sell, buy]
  const add = (k, s, b) => { const c = rows.get(k); if (c) { c[0] += s; c[1] += b; } else rows.set(k, [s, b]); };
  for (let i = Math.max(0, i0); i <= Math.min(bars.length - 1, i1); i++) {
    const bar = bars[i];
    if (bar.fp && bar.full) {
      for (const [k, c] of aggregateFp(bar.fp, step, row)) add(k, c[0], c[1]);
    } else if (bar.v > 0) {
      const k0 = Math.floor(bar.l / row + 1e-7), k1 = Math.floor(bar.h / row + 1e-7);
      const n = k1 - k0 + 1;
      const sell = (bar.v - bar.buyV) / n, buy = bar.buyV / n;
      for (let k = k0; k <= k1; k++) add(k, sell, buy);
    }
  }
  if (!rows.size) return null;
  const keys = [...rows.keys()].sort((a, b) => a - b);
  let poc = keys[0], max = 0, total = 0;
  for (const k of keys) { const c = rows.get(k); const v = c[0] + c[1]; total += v; if (v > max) { max = v; poc = k; } }
  // Value area: expand from POC toward the larger neighbour until 70% of volume.
  let lo = keys.indexOf(poc), hi = lo, acc = max;
  const vol = (idx) => { const c = rows.get(keys[idx]); return c[0] + c[1]; };
  while (acc < total * 0.7 && (lo > 0 || hi < keys.length - 1)) {
    const up = hi < keys.length - 1 ? vol(hi + 1) : -1;
    const dn = lo > 0 ? vol(lo - 1) : -1;
    if (up >= dn) acc += vol(++hi); else acc += vol(--lo);
  }
  return { rows, max, total, poc, vah: keys[hi], val: keys[lo] };
}

// ---------- Session VWAP (per bar) ----------
export function sessionVwap(bars, sessionStart) {
  const out = new Array(bars.length).fill(NaN);
  let pv = 0, v = 0, pv2 = 0, cur = null;
  for (let i = 0; i < bars.length; i++) {
    const b = bars[i];
    const s = sessionStart(b.t);
    if (s !== cur) { cur = s; pv = 0; v = 0; pv2 = 0; }
    const tp = (b.h + b.l + b.c) / 3;
    pv += tp * b.v; pv2 += tp * tp * b.v; v += b.v;
    if (v > 0) { const m = pv / v; out[i] = { vwap: m, sd: Math.sqrt(Math.max(0, pv2 / v - m * m)), s }; }
  }
  return out;
}

// ---------- Initiative / absorption events ----------
// A bar whose |delta| is an outlier (z >= 2 over a rolling window) is an
// initiative event. The outcome is judged by the reaction over the next
// `look` bars: price moving with the aggressor = "held", against it =
// "absorbed". The most recent events are "pending" until enough bars pass.
export function impactEvents(bars, window = 100, look = 3) {
  const events = [];
  const ds = bars.map(delta);
  for (let i = 20; i < bars.length; i++) {
    const w0 = Math.max(0, i - window);
    let s = 0, s2 = 0, n = 0;
    for (let j = w0; j < i; j++) { s += Math.abs(ds[j]); s2 += ds[j] * ds[j]; n++; }
    const mean = s / n, sd = Math.sqrt(Math.max(1e-12, s2 / n - mean * mean));
    const z = (Math.abs(ds[i]) - mean) / sd;
    if (z < 2) continue;
    const side = ds[i] > 0 ? 1 : -1;
    const bar = bars[i];
    const level = side > 0 ? bar.h : bar.l;
    let state = 'pending';
    if (i + look < bars.length) {
      const after = bars[i + look].c;
      const range = Math.max(bar.h - bar.l, 1e-9);
      const move = ((after - bar.c) / range) * side;
      state = move > 0.25 ? 'held' : move < -0.25 ? 'absorbed' : 'stalled';
    }
    events.push({ i, side, z, level, state, delta: ds[i] });
  }
  return events;
}

// ---------- Liquidity walls ----------
// Largest resting clusters on each side, grouped to `group` price units,
// that stand out (>= mult x median level size).
export function liquidityWalls(book, group, mid, range, count = 3, mult = 4) {
  if (!book.ready) return [];
  const g = book.grouped(group, 100000);
  const pick = (levels, side) => {
    const inRange = levels.filter(([p]) => Math.abs(p - mid) <= range);
    if (inRange.length < 5) return [];
    const sorted = inRange.map((l) => l[1]).sort((a, b) => a - b);
    const med = sorted[Math.floor(sorted.length / 2)];
    return inRange
      .filter(([, q]) => q >= med * mult)
      .sort((a, b) => b[1] - a[1])
      .slice(0, count)
      .map(([p, q]) => ({ price: p, qty: q, side }));
  };
  return [...pick(g.bids, 'bid'), ...pick(g.asks, 'ask')];
}
