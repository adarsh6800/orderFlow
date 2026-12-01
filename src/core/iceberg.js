// Iceberg (hidden / replenishing liquidity) detection.
//
// An iceberg shows a small slice at one price and refills as it is hit. From
// public data it shows up as a passive level that:
//   1. absorbs more executed volume than was ever displayed there
//      (executed >= ratio x peak displayed size), and
//   2. is replenished: the displayed size rises again after being traded into
//      (counted as refills).
// Trades and book MUST come from the same venue. A refill can also be a new
// order joining the level; public data cannot tell them apart, so this marks
// "iceberg-like" behaviour, not a confirmed hidden order.
//
// Feed it live: onTrade(trade) for every aggressive trade, onBook(book) on
// every book update. Passive side: a buy aggressor lifts the ASK at its price,
// a sell aggressor hits the BID.

export class IcebergDetector {
  // graceMs: an iceberg's visible slice is often eaten to zero for a moment
  // before it refills, so an empty level is only "pulled" after this long.
  constructor({ ratio = 1.5, minRefills = 2, minVol = 1, idleMs = 60_000, graceMs = 1500, maxEvents = 200 } = {}) {
    Object.assign(this, { ratio, minRefills, minVol, idleMs, graceMs, maxEvents });
    this.levels = new Map(); // "ask:price" -> level state
    this.events = [];        // detected icebergs (newest last)
  }

  onTrade(tr, book) {
    const side = tr.buy ? 'ask' : 'bid';
    const key = `${side}:${tr.p}`;
    let L = this.levels.get(key);
    if (!L) {
      const shown = (side === 'ask' ? book.asks : book.bids).get(tr.p) || 0;
      L = { side, price: tr.p, executed: 0, execSinceObs: 0, peak: shown, lastShown: shown, refills: 0, t0: tr.t, t1: tr.t, event: null };
      this.levels.set(key, L);
    }
    L.executed += tr.q; L.execSinceObs += tr.q; L.t1 = tr.t;
    this.check(L);
  }

  // Refill = displayed size rises after volume traded into the level since
  // the previous observation. A vanished level ends tracking.
  onBook(book, now = Date.now()) {
    const bb = book.bestBid(), ba = book.bestAsk();
    for (const [key, L] of this.levels) {
      const q = (L.side === 'ask' ? book.asks : book.bids).get(L.price) || 0;
      if (q > L.lastShown + 1e-12 && L.execSinceObs > 0) { L.refills++; L.execSinceObs = 0; this.check(L); }
      if (q > L.peak) L.peak = q;
      L.lastShown = q;
      if (q === 0) {
        // Traded through (price now beyond the level) ends it at once; an
        // empty level with price still in front of it may yet refill.
        const through = L.side === 'ask' ? bb >= L.price : ba <= L.price;
        L.emptySince ??= now;
        if (through) this.end(key, L, 'broken', now);
        else if (now - L.emptySince >= this.graceMs) this.end(key, L, 'pulled', now);
      } else {
        L.emptySince = null;
        if (now - L.t1 > this.idleMs) this.end(key, L, 'holding', now);
      }
    }
  }

  check(L) {
    const hit = L.executed >= Math.max(this.ratio * L.peak, this.minVol) && L.refills >= this.minRefills;
    if (hit && !L.event) {
      L.event = { side: L.side, price: L.price, t0: L.t0, t1: L.t1, executed: 0, peak: 0, refills: 0, state: 'active' };
      this.events.push(L.event);
      if (this.events.length > this.maxEvents) this.events.shift();
    }
    if (L.event) Object.assign(L.event, { t1: L.t1, executed: L.executed, peak: L.peak, refills: L.refills, hidden: Math.max(0, L.executed - L.peak) });
  }

  end(key, L, state, now) {
    if (L.event) { L.event.state = state; L.event.ended = now; }
    this.levels.delete(key);
  }

  active() { return this.events.filter((e) => e.state === 'active'); }
}
