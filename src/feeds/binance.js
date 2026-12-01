import { OrderBook } from '../core/orderbook.js';

// Binance spot market-data feed. Public endpoints only, no keys.
// Every feed exposes the same surface so the app is feed-agnostic:
//   fetchKlines(tf, limit)          -> [{t,o,h,l,c,v,buyV}]
//   fetchRecentTrades(pages, onBatch) -> newest id; calls onBatch(trades) oldest-first
//   connect({onTrade,onBook,onTicker,onStatus}) / close()
//   book: OrderBook (kept in sync by the feed)
// Trade shape: {id, t, p, q, buy (aggressor was buyer), n (trade count)}

const REST = ['https://data-api.binance.vision', 'https://api.binance.com', 'https://api1.binance.com'];
const WS = ['wss://data-stream.binance.vision/stream', 'wss://stream.binance.com:9443/stream'];
// Silence that means the socket is dead rather than the market being quiet.
const STALE_MS = 10_000;
// How long the venue may report prints we have not received before the trade
// channel counts as dead. Long enough to ride out a slow second, short enough
// that nobody sits in front of a stalled tape wondering.
const DEAD_STREAM_MS = 8_000;

async function getJSON(path) {
  let lastErr;
  for (const base of REST) {
    try {
      const r = await fetch(base + path);
      if (r.ok) return await r.json();
      lastErr = new Error(`${r.status} ${path}`);
      if (r.status === 429 || r.status === 418) break; // rate limited — do not hammer mirrors
    } catch (e) { lastErr = e; }
  }
  throw lastErr;
}

const toTrade = (a) => ({ id: a.a, t: a.T, p: +a.p, q: +a.q, buy: !a.m, n: a.l - a.f + 1 });

export class BinanceFeed {
  constructor(inst) {
    this.inst = inst;
    this.sym = inst.symbol;
    this.book = new OrderBook();
    this.tradeBook = this.book; // trades and book come from the same venue
    this.ws = null;
    this.closed = false;
    this.wsIndex = 0;
    this.lastTradeId = 0;   // last raw trade id we have applied
    this.behind = 0;        // prints the venue says exist that we have not seen
    this.behindSince = 0;
  }

  // Kept here rather than in the monitor so the feed's own watchdog can act on
  // it without reaching back into the app.
  setBehind(k) {
    const v = Math.max(0, k);
    if (v > 0 && this.behind === 0) this.behindSince = Date.now();
    if (v === 0) this.behindSince = 0;
    this.behind = v;
    this.h?.onDiag?.('behind', v);
  }

  // The venue's own clock, so delivery lag can be measured without this
  // machine's drift being counted as feed delay.
  async serverTime() { return (await getJSON('/api/v3/time')).serverTime; }

  async fetchKlines(tf, limit = 1000) {
    const out = [];
    let endTime = '';
    // Binance caps klines at 1000/request; page backwards for larger limits.
    while (out.length < limit) {
      const n = Math.min(1000, limit - out.length);
      const rows = await getJSON(`/api/v3/klines?symbol=${this.sym}&interval=${tf.binance}&limit=${n}${endTime}`);
      if (!rows.length) break;
      out.unshift(...rows.map((k) => ({ t: k[0], o: +k[1], h: +k[2], l: +k[3], c: +k[4], v: +k[5], buyV: +k[9], trades: k[8] })));
      if (rows.length < n) break;
      endTime = `&endTime=${rows[0][0] - 1}`;
    }
    return out;
  }

  // All klines with open time in [start, end], paging forward.
  async fetchKlinesBetween(tf, start, end) {
    const out = [];
    for (let s = start; s <= end;) {
      const rows = await getJSON(`/api/v3/klines?symbol=${this.sym}&interval=${tf.binance}&startTime=${s}&endTime=${end}&limit=1000`);
      if (!rows.length) break;
      out.push(...rows.map((k) => ({ t: k[0], o: +k[1], h: +k[2], l: +k[3], c: +k[4], v: +k[5], buyV: +k[9], trades: k[8] })));
      s = rows.at(-1)[0] + tf.ms;
    }
    return out;
  }

  // Backfills aggregated trades newest -> oldest in pages of 1000. Batches are
  // delivered oldest-first so callers can build bars incrementally.
  async fetchRecentTrades(pages, onBatch) {
    const first = (await getJSON(`/api/v3/aggTrades?symbol=${this.sym}&limit=1000`)).map(toTrade);
    const newestId = first.length ? first[first.length - 1].id : 0;
    onBatch(first);
    let fromId = first.length ? first[0].id : 0;
    for (let i = 1; i < pages && fromId > 0 && !this.closed; i++) {
      const start = Math.max(0, fromId - 1000);
      const batch = (await getJSON(`/api/v3/aggTrades?symbol=${this.sym}&fromId=${start}&limit=${fromId - start}`)).map(toTrade);
      if (!batch.length) break;
      onBatch(batch);
      fromId = batch[0].id;
    }
    return newestId;
  }

  // Up to 1000 trades starting at `fromId` (used to heal stream gaps).
  async fetchTradesFrom(fromId, limit) {
    return (await getJSON(`/api/v3/aggTrades?symbol=${this.sym}&fromId=${fromId}&limit=${Math.min(1000, limit)}`)).map(toTrade);
  }

  connect(h) {
    this.h = h;
    const s = this.sym.toLowerCase();
    const url = `${WS[this.wsIndex % WS.length]}?streams=${s}@aggTrade/${s}@depth@100ms/${s}@ticker`;
    h.onStatus?.('connecting');
    const ws = (this.ws = new WebSocket(url));
    this.depthBuffer = [];
    this.lastU = null;
    this.book.clear();
    let opened = false;

    // A dropped connection normally closes and the retry below picks it up, but
    // a half-open socket (slept laptop, idle proxy, dead route) stays
    // readyState OPEN and silent for ever: the chart then sits on "connected"
    // with a frozen book and no error anywhere. The depth stream alone runs at
    // 100ms, so STALE_MS of complete silence can only mean the stream is gone.
    // Closing it is what starts the reconnect, and the first trade afterwards
    // heals the id gap, so no prints are lost.
    this.lastMsgAt = Date.now();
    this.lastTradeId = 0;
    this.setBehind(0);
    clearInterval(this.watchdog);
    this.watchdog = setInterval(() => {
      if (this.closed || ws !== this.ws) return clearInterval(this.watchdog);
      if (ws.readyState !== 1) return;
      if (Date.now() - this.lastMsgAt > STALE_MS) {
        h.onStatus?.('reconnecting', 'feed went quiet');
        this.h.onDiag?.('reconnect', 'no packets for ' + (STALE_MS / 1000) + 's');
        try { ws.close(); } catch { /* already gone */ }
        return;
      }
      // A combined stream can lose ONE of its channels and stay open: depth
      // keeps arriving every 100ms, the socket never goes quiet, the status
      // pill stays green, and no print has landed for half a minute. Silence
      // alone cannot see this, which is why it went unnoticed -- but the
      // ticker is still naming a last trade id we have not reached, and a gap
      // that only grows is proof the trade channel is dead rather than the
      // market being thin. A thin market leaves the id where it is, so this
      // cannot fire on one.
      if (this.behind > 0 && Date.now() - this.behindSince > DEAD_STREAM_MS) {
        h.onStatus?.('reconnecting', `${this.behind} prints behind`);
        this.h.onDiag?.('reconnect', `aggTrade channel stalled — ${this.behind} prints behind for ${((Date.now() - this.behindSince) / 1000).toFixed(0)}s`);
        try { ws.close(); } catch { /* already gone */ }
      }
    }, 2000);

    ws.onopen = () => { opened = true; this.lastMsgAt = Date.now(); h.onStatus?.('connected'); this.syncBook(); };
    ws.onmessage = (ev) => {
      this.lastMsgAt = Date.now();
      const { stream, data } = JSON.parse(ev.data);
      if (stream.endsWith('@aggTrade')) {
        // `l` is the id of the last raw trade inside this aggregate. The
        // ticker publishes the venue's own last trade id, so the two together
        // say exactly how many prints we are missing.
        this.lastTradeId = data.l;
        this.setBehind(0);
        h.onTrade(toTrade(data));
      } else if (stream.endsWith('@ticker')) {
        // L = last trade id at the venue, published once a second.
        if (this.lastTradeId) this.setBehind(data.L - this.lastTradeId);
        h.onTicker?.({ last: +data.c, changePct: +data.P, high: +data.h, low: +data.l, vol: +data.v, quoteVol: +data.q });
      } else this.onDepth(data);
    };
    ws.onclose = () => {
      clearInterval(this.watchdog);
      if (this.closed || ws !== this.ws) return;
      h.onStatus?.('reconnecting');
      if (!opened) this.wsIndex++; // endpoint unreachable — try the next mirror
      setTimeout(() => !this.closed && this.connect(h), 1500);
    };
    ws.onerror = () => ws.close();
  }

  // Local book sync per Binance docs: buffer diffs, load a snapshot, drop diffs
  // older than the snapshot, then require contiguous U == prev u + 1.
  async syncBook() {
    const ws = this.ws;
    try {
      const snap = await getJSON(`/api/v3/depth?symbol=${this.sym}&limit=5000`);
      if (ws !== this.ws || this.closed) return;
      this.book.load(snap.bids.map(([p, q]) => [+p, +q]), snap.asks.map(([p, q]) => [+p, +q]));
      this.lastU = snap.lastUpdateId;
      const buf = this.depthBuffer; this.depthBuffer = null;
      for (const d of buf) this.onDepth(d);
      this.h.onBook?.(this.book);
    } catch (e) {
      console.warn('depth snapshot failed, retrying', e);
      setTimeout(() => ws === this.ws && this.syncBook(), 3000);
    }
  }

  onDepth(d) {
    if (this.depthBuffer) { this.depthBuffer.push(d); return; }
    if (d.u <= this.lastU) return;
    if (d.U > this.lastU + 1) { // gap — resync
      this.h.onDiag?.('resync', `depth gap ${d.U - this.lastU - 1} updates`);
      this.depthBuffer = [d];
      this.book.ready = false;
      this.syncBook();
      return;
    }
    this.book.apply(d.b.map(([p, q]) => [+p, +q]), d.a.map(([p, q]) => [+p, +q]));
    this.lastU = d.u;
    this.h.onBook?.(this.book);
  }

  close() {
    this.closed = true;
    clearInterval(this.watchdog);
    this.ws?.close();
  }
}
