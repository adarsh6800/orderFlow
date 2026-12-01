import { OrderBook } from '../core/orderbook.js';

// Browser side of the Dhan feed. It never talks to Dhan directly: server.cjs
// holds the access token, keeps the Dhan websocket, and relays normalised
// data over Server-Sent Events. Needs the app server (not static hosting).
//  - trades carry an inferred aggressor side (NSE publishes none), see
//    TradeInferrer in dhan-proto.js
//  - the book is the deepest live Dhan depth (200 levels for the viewed
//    instrument, else 20, else 5), each side replaced wholesale
export class DhanFeed {
  constructor(inst) {
    this.inst = inst;
    this.contiguousIds = false;
    this.book = new OrderBook();
    this.tradeBook = this.book; // trades and book come from the same venue
    this.q = `instrument=${encodeURIComponent(inst.key)}`;
  }

  async json(path) {
    const r = await fetch(path);
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || `${r.status} ${path}`);
    return j;
  }

  async fetchKlines(tf, limit = 1000) {
    const j = await this.json(`/api/candles?${this.q}&tf=${tf.id}&limit=${limit}`);
    const out = j.candles.map((c) => ({ ...c, fp: c.fp ? new Map(c.fp.map(([k, s, b]) => [k, [s, b]])) : null }));
    out.lastId = j.lastId;
    out.recordedFrom = j.recordedFrom;
    return out;
  }

  async fetchKlinesBetween(tf, start, end) {
    const j = await this.json(`/api/candles?${this.q}&tf=${tf.id}&from=${start}&to=${end}`);
    return j.candles.filter((c) => c.t >= start && c.t <= end);
  }

  async fetchRecentTrades(_pages, onBatch) {
    const j = await this.json(`/api/trades?${this.q}`);
    onBatch(j.trades);
    return j.trades.at(-1)?.id ?? 0;
  }

  connect(h) {
    this.h = h;
    h.onStatus?.('connecting');
    const es = (this.es = new EventSource(`/api/stream?${this.q}`));
    es.addEventListener('trade', (e) => { for (const t of JSON.parse(e.data)) h.onTrade(t); });
    es.addEventListener('book', (e) => {
      const { bids, asks, depth } = JSON.parse(e.data);
      this.depth = depth; // 5, 20 or 200 levels (deepest live source)
      this.book.load(bids, asks);
      h.onBook?.(this.book);
    });
    es.addEventListener('ticker', (e) => h.onTicker?.(JSON.parse(e.data)));
    es.addEventListener('status', (e) => {
      const s = JSON.parse(e.data);
      h.onStatus?.(s.state, s.detail);
    });
    es.onerror = () => h.onStatus?.('reconnecting'); // EventSource retries by itself
  }

  close() { this.es?.close(); }
}
