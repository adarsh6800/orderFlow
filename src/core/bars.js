// Bar series with per-price footprint. A bar:
//   {t, o,h,l,c, v, buyV, n, fp: Map<key, [sellVol, buyVol]> | null, full}
// fp keys are floor(price / step): key k covers [k*step, (k+1)*step). `full` is true when fp covers the
// whole bar (built from trades) rather than only part of a kline bar.

export class BarSeries {
  constructor(tf, step) {
    this.tf = tf;
    this.step = step;
    this.bars = [];
    this.version = 0;
    this.tickCount = 0; // trades counted into the last tick bar
  }

  get last() { return this.bars[this.bars.length - 1]; }

  // Klines may arrive with a complete footprint (server-recorded, `full`) or
  // flagged `nd` when the exchange gives no taker split (delta unknown).
  loadKlines(klines) {
    this.bars = klines.map((k) => ({ ...k, n: k.trades || 0, fp: k.fp ?? null, full: !!(k.full && k.fp), nd: !!k.nd, src: 'kline' }));
    this.version++;
  }

  static newBar(t, p) {
    return { t, o: p, h: p, l: p, c: p, v: 0, buyV: 0, n: 0, fp: new Map(), full: true, src: 'trades' };
  }

  addFp(bar, tr) {
    if (!bar.fp) bar.fp = new Map();
    const k = Math.floor(tr.p / this.step + 1e-7);
    let cell = bar.fp.get(k);
    if (!cell) bar.fp.set(k, (cell = [0, 0]));
    if (tr.unk) { cell[0] += tr.q / 2; cell[1] += tr.q / 2; } else cell[tr.buy ? 1 : 0] += tr.q;
  }

  // Live trade: updates OHLCV + footprint, opening new bars as needed.
  // Returns true when a new bar was opened.
  addTrade(tr) {
    let opened = false;
    let bar = this.last;
    if (this.tf.type === 'time') {
      const t0 = Math.floor(tr.t / this.tf.ms) * this.tf.ms;
      if (!bar || t0 > bar.t) {
        bar = BarSeries.newBar(t0, tr.p);
        this.bars.push(bar);
        opened = true;
      }
    } else if (!bar || this.tickCount >= this.tf.n) {
      bar = BarSeries.newBar(tr.t, tr.p);
      this.bars.push(bar);
      this.tickCount = 0;
      opened = true;
    }
    if (tr.p > bar.h) bar.h = tr.p;
    if (tr.p < bar.l) bar.l = tr.p;
    bar.c = tr.p;
    bar.v += tr.q;
    // An unclassified trade (NSE: no aggressor flag, see core/classify.js)
    // counts half to each side, so it adds volume but no delta.
    if (tr.unk) bar.buyV += tr.q / 2; else if (tr.buy) bar.buyV += tr.q;
    bar.n += tr.n;
    this.tickCount += tr.n;
    this.addFp(bar, tr);
    this.version++;
    return opened;
  }

  // Historical trades (oldest-first batch, older than anything seen so far).
  // Time bars: only fill the footprint of existing kline bars (their OHLCV is
  // already exact). Tick bars: prepend bars built from the trades.
  backfill(trades) {
    if (!trades.length) return;
    if (this.tf.type === 'time') {
      let i = this.bars.length - 1;
      for (let j = trades.length - 1; j >= 0; j--) {
        const tr = trades[j];
        while (i >= 0 && this.bars[i].t > tr.t) i--;
        if (i < 0) break;
        if (this.bars[i].full) continue; // footprint already complete (e.g. server-recorded)
        this.addFp(this.bars[i], tr);
      }
      // A kline bar's footprint is complete once it accounts for the bar's whole
      // (exchange-reported) volume. Only bars touched by this batch can change.
      const oldest = Math.max(0, this.indexAt(trades[0].t));
      for (let k = oldest; k < this.bars.length; k++) {
        const b = this.bars[k];
        if (b.full || !b.fp) continue;
        let s = 0; for (const c of b.fp.values()) s += c[0] + c[1];
        if (Math.abs(s - b.v) <= 1e-7 * Math.max(1, b.v)) b.full = true;
      }
    } else {
      const n = this.tf.n;
      const built = [];
      let bar = null, count = 0;
      for (const tr of trades) {
        if (!bar || count >= n) { bar = BarSeries.newBar(tr.t, tr.p); built.push(bar); count = 0; }
        if (tr.p > bar.h) bar.h = tr.p;
        if (tr.p < bar.l) bar.l = tr.p;
        bar.c = tr.p; bar.v += tr.q; bar.buyV += tr.unk ? tr.q / 2 : (tr.buy ? tr.q : 0); bar.n += tr.n; count += tr.n;
        this.addFp(bar, tr);
      }
      // Batches rarely align to bar boundaries; the partial newest bar of this
      // batch is merged into the oldest existing bar to avoid a stub bar.
      const first = this.bars[0];
      if (first && built.length && count < n) {
        const b = built.pop();
        first.t = b.t; first.o = b.o;
        first.h = Math.max(first.h, b.h); first.l = Math.min(first.l, b.l);
        first.v += b.v; first.buyV += b.buyV; first.n += b.n;
        for (const [k, c] of b.fp) {
          const cur = first.fp.get(k);
          if (cur) { cur[0] += c[0]; cur[1] += c[1]; } else first.fp.set(k, c);
        }
      }
      this.bars.unshift(...built);
      if (this.bars.length === built.length) this.tickCount = count;
    }
    this.version++;
  }

  // Binary search: index of the bar containing time t (-1 if before first).
  indexAt(t) {
    const b = this.bars;
    let lo = 0, hi = b.length - 1, r = -1;
    while (lo <= hi) {
      const m = (lo + hi) >> 1;
      if (b[m].t <= t) { r = m; lo = m + 1; } else hi = m - 1;
    }
    return r;
  }

  // End time of bar i (start of the next bar, or now for the live bar).
  endOf(i) {
    const b = this.bars;
    if (i + 1 < b.length) return b[i + 1].t;
    return this.tf.type === 'time' ? b[i].t + this.tf.ms : Math.max(Date.now(), b[i].t + 1);
  }
}

// Bars flagged `nd` have unknown taker split: they contribute no delta.
export const delta = (b) => (b.nd ? 0 : 2 * b.buyV - b.v);

// Aggregate a bar footprint into rows of `row` price units. Returns
// Map<rowKey, [sell, buy]> where rowKey * row is the row's low price.
export function aggregateFp(fp, step, row) {
  const ratio = Math.max(1, Math.round(row / step));
  if (ratio === 1) return fp;
  const out = new Map();
  for (const [k, c] of fp) {
    const rk = Math.floor(k / ratio);
    const cur = out.get(rk);
    if (cur) { cur[0] += c[0]; cur[1] += c[1]; } else out.set(rk, [c[0], c[1]]);
  }
  return out;
}
