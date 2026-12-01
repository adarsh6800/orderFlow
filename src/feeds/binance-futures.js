import { OrderBook } from '../core/orderbook.js';

// Binance USDⓈ-M futures order book, kept in sync per Binance's futures
// procedure: buffer diffs, load a REST snapshot, drop diffs with
// u < lastUpdateId, the first applied diff must straddle it
// (U <= lastUpdateId <= u), then every diff's `pu` must equal the previous `u`.
const REST = 'https://fapi.binance.com';
const WS = 'wss://fstream.binance.com/stream';

export class FuturesBook {
  constructor(symbol, { onBook, onStatus } = {}) {
    this.sym = symbol.toLowerCase();
    this.SYM = symbol.toUpperCase();
    this.book = new OrderBook();
    this.onBook = onBook; this.onStatus = onStatus;
    this.closed = false;
  }

  start() {
    const ws = (this.ws = new WebSocket(`${WS}?streams=${this.sym}@depth@100ms`));
    this.buffer = [];
    this.lastU = null;
    this.synced = false;
    this.book.clear();
    ws.onopen = () => { this.onStatus?.('connected'); this.sync(); };
    ws.onmessage = (ev) => this.onDiff(JSON.parse(ev.data).data);
    ws.onclose = () => {
      if (this.closed || ws !== this.ws) return;
      this.onStatus?.('reconnecting');
      setTimeout(() => !this.closed && this.start(), 1500);
    };
    ws.onerror = () => ws.close();
  }

  async sync() {
    const ws = this.ws;
    try {
      const r = await fetch(`${REST}/fapi/v1/depth?symbol=${this.SYM}&limit=1000`);
      if (!r.ok) throw new Error(`${r.status}`);
      const snap = await r.json();
      if (ws !== this.ws || this.closed) return;
      this.book.load(snap.bids.map(([p, q]) => [+p, +q]), snap.asks.map(([p, q]) => [+p, +q]));
      this.lastU = snap.lastUpdateId;
      const buf = this.buffer; this.buffer = null;
      for (const d of buf) this.onDiff(d);
      this.onBook?.(this.book);
    } catch (e) {
      console.warn('futures depth snapshot failed, retrying', e.message);
      setTimeout(() => ws === this.ws && this.sync(), 3000);
    }
  }

  onDiff(d) {
    if (this.buffer) { this.buffer.push(d); return; }
    if (d.u < this.lastU) return;
    const ok = this.synced ? d.pu === this.lastU : d.U <= this.lastU && d.u >= this.lastU;
    if (!ok) { // sequence broken: resync from a fresh snapshot
      this.buffer = [d]; this.synced = false; this.book.ready = false;
      this.sync();
      return;
    }
    this.synced = true;
    this.book.apply(d.b.map(([p, q]) => [+p, +q]), d.a.map(([p, q]) => [+p, +q]));
    this.lastU = d.u;
    this.onBook?.(this.book);
  }

  close() { this.closed = true; this.ws?.close(); }
}
