// Bybit v5 public REST helpers (linear perpetuals). Shared by the browser
// feed and the server recorder.
export const BYBIT_REST = ['https://api.bybit.com', 'https://api.bytick.com'];
export const BYBIT_WS = ['wss://stream.bybit.com/v5/public/linear', 'wss://stream.bytick.com/v5/public/linear'];

export async function bybitGet(path) {
  let lastErr;
  for (const base of BYBIT_REST) {
    try {
      const r = await fetch(base + path);
      if (!r.ok) { lastErr = new Error(`${r.status} ${path}`); continue; }
      const j = await r.json();
      if (j.retCode !== 0) { lastErr = new Error(`bybit ${j.retCode} ${j.retMsg}`); continue; }
      return j.result;
    } catch (e) { lastErr = e; }
  }
  throw lastErr;
}

// Bybit klines carry OHLCV but no taker-buy volume, so delta is unknown:
// such bars are flagged `nd` (no delta) and buy volume is split evenly only
// so volume-by-price stays correct in total.
const toBar = (k) => ({ t: +k[0], o: +k[1], h: +k[2], l: +k[3], c: +k[4], v: +k[5], buyV: +k[5] / 2, nd: true });

// Newest `limit` bars, ascending.
export async function bybitKlines(symbol, tf, limit) {
  const out = [];
  let end = '';
  while (out.length < limit) {
    const n = Math.min(1000, limit - out.length);
    const res = await bybitGet(`/v5/market/kline?category=linear&symbol=${symbol}&interval=${tf.bybit}&limit=${n}${end}`);
    const rows = res.list; // newest first
    if (!rows.length) break;
    out.unshift(...rows.reverse().map(toBar));
    if (rows.length < n) break;
    end = `&end=${out[0].t - 1}`;
  }
  return out;
}

// All bars with open time in [start, end], ascending.
export async function bybitKlinesBetween(symbol, tf, start, end) {
  const out = [];
  let hi = end;
  while (hi >= start) {
    const res = await bybitGet(`/v5/market/kline?category=linear&symbol=${symbol}&interval=${tf.bybit}&start=${start}&end=${hi}&limit=1000`);
    const rows = res.list;
    if (!rows.length) break;
    out.unshift(...rows.reverse().map(toBar));
    hi = out[0].t - 1;
    if (rows.length < 1000) break;
  }
  return out;
}

// Trade shape used across the app: seq is monotonic but not contiguous and is
// shared by fills of one match, so `k` (exec id) disambiguates equal ids.
export const tradeFromWs = (t) => ({ id: +t.seq, k: t.i, t: +t.T, p: +t.p, q: +t.v, buy: t.S === 'Buy', n: 1 });
export const tradeFromRest = (t) => ({ id: +t.seq, k: t.execId, t: +t.time, p: +t.price, q: +t.size, buy: t.side === 'Buy', n: 1 });

// The latest (up to) 1000 trades, ascending. Covers roughly 1-2 minutes of BTC.
export async function bybitRecentTrades(symbol) {
  const res = await bybitGet(`/v5/market/recent-trade?category=linear&symbol=${symbol}&limit=1000`);
  return res.list.map(tradeFromRest).sort((a, b) => a.id - b.id || a.t - b.t);
}
