import { FuturesBook } from './binance-futures.js';
import { OrderBook } from '../core/orderbook.js';
import { BYBIT_WS, bybitKlines, bybitKlinesBetween, bybitRecentTrades, tradeFromWs } from './bybit-rest.js';

// Bybit linear-perpetual trades + Binance USDⓈ-M futures order book: the
// same pairing lag0 uses (chart feed Bybit, order book Binance futures).
//
// Differences from BinanceFeed that the app must respect:
//  - `contiguousIds = false`: trade ids (seq) rise but skip values and are
//    shared by fills of one match, so gaps cannot be detected from ids.
//    After a reconnect the feed itself replays Bybit's last 1000 trades so
//    short drops are healed; longer ones cannot be.
//  - Bybit klines have no taker-buy volume. Candle history with delta and
//    footprints comes from this app's server recorder (/api/candles); bars
//    it did not record are flagged `nd` (no delta).
export class BybitFeed {
  constructor(inst) {
    this.inst = inst;
    this.sym = inst.symbol;
    this.contiguousIds = false;
    this.bookFeed = new FuturesBook(inst.bookSymbol || inst.symbol, { onBook: (b) => this.h?.onBook?.(b) });
    this.book = this.bookFeed.book;
    // Bybit's own top-50 book, on the same socket as the trades. Displayed
    // liquidity comes from Binance futures (lag0's choice), but anything that
    // compares trades with resting size (iceberg detection) needs one venue.
    this.tradeBook = new OrderBook();
    this.ws = null;
    this.wsIndex = 0;
    this.closed = false;
    this.ticker = {};
  }

  // Recorded candles (with delta + footprint) when the app server records
  // this instrument; otherwise plain Bybit klines (no delta).
  async fetchKlines(tf, limit = 1000) {
    try {
      const r = await fetch(`/api/candles?instrument=${encodeURIComponent(this.inst.key)}&tf=${tf.id}&limit=${limit}`);
      if (r.ok) {
        const j = await r.json();
        const out = j.candles.map((c) => ({ ...c, fp: c.fp ? new Map(c.fp.map(([k, s, b]) => [k, [s, b]])) : null }));
        out.lastId = j.lastId;
        out.recordedFrom = j.recordedFrom;
        return out;
      }
    } catch { /* no recorder: fall back to exchange klines */ }
    return bybitKlines(this.sym, tf, limit);
  }

  fetchKlinesBetween(tf, start, end) { return bybitKlinesBetween(this.sym, tf, start, end); }

  // Bybit exposes only the latest 1000 trades over REST (one page).
  async fetchRecentTrades(_pages, onBatch) {
    const trades = await bybitRecentTrades(this.sym);
    onBatch(trades);
    return trades.at(-1)?.id ?? 0;
  }

  connect(h) {
    this.h = h;
    if (!this.bookStarted) { this.bookStarted = true; this.bookFeed.start(); }
    h.onStatus?.('connecting');
    const ws = (this.ws = new WebSocket(BYBIT_WS[this.wsIndex % BYBIT_WS.length]));
    let opened = false, ping;
    // Trades arriving while a reconnect heal is in flight are held back so
    // older recovered trades are delivered first.
    this.held = this.everOpened ? [] : null;
    ws.onopen = () => {
      opened = true;
      ws.send(JSON.stringify({ op: 'subscribe', args: [`publicTrade.${this.sym}`, `tickers.${this.sym}`, `orderbook.50.${this.sym}`] }));
      ping = setInterval(() => ws.readyState === 1 && ws.send(JSON.stringify({ op: 'ping' })), 20_000);
      h.onStatus?.('connected');
      if (this.everOpened) this.healAfterReconnect(ws);
      this.everOpened = true;
    };
    ws.onmessage = (ev) => {
      const m = JSON.parse(ev.data);
      if (!m.topic) return;
      if (m.topic.startsWith('publicTrade.')) {
        const trades = m.data.map(tradeFromWs);
        if (this.held) this.held.push(...trades); else for (const t of trades) h.onTrade(t);
      } else if (m.topic.startsWith('orderbook.')) {
        const lv = (rows) => rows.map(([p, q]) => [+p, +q]);
        // A snapshot (or u=1 after a Bybit service restart) replaces the book.
        if (m.type === 'snapshot' || m.data.u === 1) this.tradeBook.load(lv(m.data.b), lv(m.data.a));
        else this.tradeBook.apply(lv(m.data.b), lv(m.data.a));
        h.onTradeBook?.(this.tradeBook);
      } else if (m.topic.startsWith('tickers.')) {
        Object.assign(this.ticker, m.data); // snapshot then partial deltas
        const t = this.ticker;
        if (t.lastPrice) h.onTicker?.({ last: +t.lastPrice, changePct: +t.price24hPcnt * 100, high: +t.highPrice24h, low: +t.lowPrice24h, vol: +t.volume24h, quoteVol: +t.turnover24h });
      }
    };
    ws.onclose = () => {
      clearInterval(ping);
      if (this.closed || ws !== this.ws) return;
      h.onStatus?.('reconnecting');
      if (!opened) this.wsIndex++; // host unreachable: try the alternate domain
      setTimeout(() => !this.closed && this.connect(h), 1500);
    };
    ws.onerror = () => ws.close();
  }

  async healAfterReconnect(ws) {
    try {
      const recent = await bybitRecentTrades(this.sym);
      if (ws !== this.ws) return;
      for (const t of recent) this.h.onTrade(t); // the app drops ones it already has
    } catch (e) { console.warn('bybit reconnect heal failed', e.message); }
    const held = this.held || []; this.held = null;
    for (const t of held) this.h.onTrade(t);
  }

  close() { this.closed = true; this.ws?.close(); this.bookFeed.close(); }
}
