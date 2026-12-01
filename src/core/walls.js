// Wall lifecycle tracker. Walls are resting clusters >= `mult` x the median
// grouped level near price. Each is followed from birth until it disappears,
// and classified by what happened as price came close:
//   filled - price arrived and traded through a meaningful part of it
//   pulled - price arrived, the size vanished without being traded (spoof-like)
//   gone   - vanished while price was still far away
// Grades A-D combine age, relative size, size stability and approaches survived.

export class WallTracker {
  constructor({ group, range = 0.012, mult = 4, nearRows = 2 } = {}) {
    this.group = group;
    this.range = range;
    this.mult = mult;
    this.nearRows = nearRows;
    this.live = new Map(); // key -> wall
    this.history = [];     // ended walls (bounded)
    this.stats = { born: 0, approached: 0, pulled: 0, filled: 0 };
  }

  // tradedAt(lo, hi, since) -> volume traded in [lo, hi] since time `since`.
  update(book, t, tradedAt) {
    if (!book.ready) return;
    const bb = book.bestBid(), ba = book.bestAsk();
    if (!isFinite(bb) || !isFinite(ba)) return;
    const mid = (bb + ba) / 2, g = this.group, span = mid * this.range;
    const { bids, asks } = book.grouped(g, 100000);
    const seen = new Set();
    for (const [levels, side] of [[bids, 'bid'], [asks, 'ask']]) {
      const near = levels.filter(([p]) => Math.abs(p - mid) <= span);
      if (near.length < 5) continue;
      const med = near.map((l) => l[1]).sort((a, b) => a - b)[near.length >> 1];
      for (const [p, q] of near) {
        const key = `${side}:${Math.round(p / g)}`;
        const w = this.live.get(key);
        if (w) {
          seen.add(key);
          w.qty = q; w.maxQty = Math.max(w.maxQty, q); w.minQty = Math.min(w.minQty, q); w.lastSeen = t; w.median = med;
        } else if (q >= med * this.mult) {
          seen.add(key);
          this.stats.born++;
          this.live.set(key, { key, side, price: p, qty: q, maxQty: q, minQty: q, born: t, lastSeen: t, median: med,
            distBirth: Math.abs(p - mid) / g, approaches: 0, near: false, nearSince: null });
        }
      }
    }
    for (const [key, w] of this.live) {
      const lo = w.side === 'bid' ? w.price : w.price - g, hi = w.side === 'bid' ? w.price + g : w.price;
      const dist = Math.abs(w.price - mid) / g;
      const isNear = dist <= this.nearRows;
      if (isNear && !w.near) { w.approaches++; w.nearSince = t; this.stats.approached += w.approaches === 1 ? 1 : 0; }
      w.near = isNear;
      // A tracked wall ends when its level disappears or shrinks below the threshold.
      const alive = seen.has(key) && w.qty >= w.median * this.mult * 0.5;
      if (!alive) {
        let fate = 'gone';
        if (w.near || (w.nearSince && t - w.lastSeen < 3000)) {
          const traded = tradedAt(lo, hi, w.nearSince ?? w.born);
          fate = traded >= w.maxQty * 0.5 ? 'filled' : 'pulled';
          this.stats[fate]++;
        }
        this.live.delete(key);
        this.history.push({ ...w, ended: t, fate, grade: grade(w, t) });
        if (this.history.length > 300) this.history.shift();
      }
    }
    for (const w of this.live.values()) w.grade = grade(w, t);
  }

  walls() { return [...this.live.values()]; }
  spoofs(since) { return this.history.filter((w) => w.fate === 'pulled' && w.ended >= since); }
}

export function grade(w, t) {
  const ageMin = (t - w.born) / 60000;
  const size = Math.min(1, w.maxQty / (w.median * 12 || 1));             // 12x median = full marks
  const stability = w.maxQty ? 1 - (w.maxQty - w.minQty) / w.maxQty : 0; // resized walls are weaker
  const score = 35 * Math.min(1, ageMin / 30) + 30 * size + 20 * stability + 15 * Math.min(1, w.approaches / 2);
  w.score = Math.round(score);
  return score >= 75 ? 'A' : score >= 55 ? 'B' : score >= 35 ? 'C' : 'D';
}
