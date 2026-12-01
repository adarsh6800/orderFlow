// Full-depth local order book: price -> qty maps for each side.
export class OrderBook {
  constructor() { this.clear(); }

  clear() {
    this.bids = new Map();
    this.asks = new Map();
    this.ready = false;
    this.version = 0;
  }

  load(bids, asks) {
    this.bids.clear(); this.asks.clear();
    for (const [p, q] of bids) if (q > 0) this.bids.set(p, q);
    for (const [p, q] of asks) if (q > 0) this.asks.set(p, q);
    this.ready = true;
    this.version++;
  }

  apply(bids, asks) {
    for (const [p, q] of bids) q > 0 ? this.bids.set(p, q) : this.bids.delete(p);
    for (const [p, q] of asks) q > 0 ? this.asks.set(p, q) : this.asks.delete(p);
    this.version++;
  }

  bestBid() { let b = -Infinity; for (const p of this.bids.keys()) if (p > b) b = p; return b; }
  bestAsk() { let a = Infinity; for (const p of this.asks.keys()) if (p < a) a = p; return a; }

  // Levels grouped into `group`-sized buckets. Bids are floored and asks are
  // ceiled so a grouped level never crosses the spread.
  grouped(group, depth) {
    const g = (map, key) => {
      const out = new Map();
      for (const [p, q] of map) { const k = key(p / group); out.set(k, (out.get(k) || 0) + q); }
      return out;
    };
    // epsilon guards against float error, e.g. 80930.1 / 0.1 = 809300.99999
    const bm = g(this.bids, (x) => Math.floor(x + 1e-7));
    const am = g(this.asks, (x) => Math.ceil(x - 1e-7));
    const bids = [...bm].sort((a, b) => b[0] - a[0]).slice(0, depth).map(([k, q]) => [k * group, q]);
    const asks = [...am].sort((a, b) => a[0] - b[0]).slice(0, depth).map(([k, q]) => [k * group, q]);
    return { bids, asks };
  }

  // Resting size per heat bucket within +/- range of mid. Returns a compact
  // snapshot used by the heatmap history.
  bucketize(step, mid, range) {
    const lo = Math.floor((mid - range) / step), hi = Math.ceil((mid + range) / step);
    const n = hi - lo + 1;
    if (n <= 0 || n > 20000) return null;
    const sizes = new Float32Array(n);
    // Same epsilon as grouped(): 700.05 / 0.05 is 14000.9999..., and a bare
    // floor put 40% of NSE levels one bucket low -- drawn a tick below their
    // price, summed into their neighbour, leaving an empty row behind.
    for (const [p, q] of this.bids) { const k = Math.floor(p / step + 1e-7) - lo; if (k >= 0 && k < n) sizes[k] += q; }
    for (const [p, q] of this.asks) { const k = Math.floor(p / step + 1e-7) - lo; if (k >= 0 && k < n) sizes[k] += q; }
    return { lo, sizes };
  }
}
