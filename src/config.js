// Instrument definitions. `step` is the finest footprint bucket (price units);
// `heatStep` is the order-book heatmap bucket; `rows` are selectable footprint
// row sizes; `bigTrades` are selectable bubble thresholds (base-asset qty).
// `session` anchors VWAP / session CVD / developing POC: the session day is
// the calendar day at UTC+offsetMin (UTC for crypto, IST for NSE).
export const INSTRUMENTS = {
  // Bybit perpetual trades + Binance USDⓈ-M futures book (lag0's pairing).
  'BTCUSDT.P': {
    feed: 'bybit', symbol: 'BTCUSDT', bookSymbol: 'BTCUSDT', label: 'BTCUSDT.P · Bybit', base: 'BTC', quote: 'USDT',
    priceDp: 1, qtyDp: 3, step: 1, heatStep: 5,
    rows: [1, 5, 10, 25, 50, 100], defaultRow: 10,
    bigTrades: [1, 2, 5, 10, 25], defaultBig: 5, absorbDefault: 15,
    bookGroups: [0.1, 1, 5, 10], defaultGroup: 0.1,
    session: { tz: 'UTC', offsetMin: 0, label: '00:00 UTC' },
  },
  BTCUSDT: {
    feed: 'binance', symbol: 'BTCUSDT', label: 'BTCUSDT · Binance spot', base: 'BTC', quote: 'USDT',
    priceDp: 1, qtyDp: 4, step: 1, heatStep: 5,
    rows: [1, 5, 10, 25, 50, 100], defaultRow: 10,
    bigTrades: [0.5, 1, 2, 5, 10], defaultBig: 2, absorbDefault: 5,
    bookGroups: [0.01, 0.1, 1, 5, 10], defaultGroup: 0.1,
    session: { tz: 'UTC', offsetMin: 0, label: '00:00 UTC' },
  },
  ETHUSDT: {
    feed: 'binance', symbol: 'ETHUSDT', label: 'ETHUSDT · Binance spot', base: 'ETH', quote: 'USDT',
    priceDp: 2, qtyDp: 3, step: 0.1, heatStep: 0.5,
    rows: [0.1, 0.5, 1, 2.5, 5, 10], defaultRow: 1,
    bigTrades: [10, 25, 50, 100, 250], defaultBig: 50, absorbDefault: 60,
    bookGroups: [0.01, 0.1, 0.5, 1], defaultGroup: 0.1,
    session: { tz: 'UTC', offsetMin: 0, label: '00:00 UTC' },
  },
  SOLUSDT: {
    feed: 'binance', symbol: 'SOLUSDT', label: 'SOLUSDT · Binance spot', base: 'SOL', quote: 'USDT',
    priceDp: 2, qtyDp: 2, step: 0.01, heatStep: 0.05,
    rows: [0.01, 0.05, 0.1, 0.25, 0.5], defaultRow: 0.1,
    bigTrades: [100, 250, 500, 1000, 2500], defaultBig: 500, absorbDefault: 800,
    bookGroups: [0.01, 0.05, 0.1, 0.5], defaultGroup: 0.01,
    session: { tz: 'UTC', offsetMin: 0, label: '00:00 UTC' },
  },
  // Gold against the dollar. None of these feeds carry spot XAUUSD -- it is a
  // forex/CFD instrument -- so this is Tether Gold, one token per troy ounce,
  // which tracks it closely and is the most traded of the gold tokens
  // (~64k trades a day against PAXG's 27k). Priced in dollars per ounce, 24/7,
  // with a real book and tape, so the footprint and heatmap work normally.
  XAUTUSDT: {
    feed: 'binance', symbol: 'XAUTUSDT', label: 'XAUT/USDT · gold, Binance spot', base: 'oz', quote: 'USDT',
    priceDp: 2, qtyDp: 4, step: 0.01, heatStep: 0.1,
    // a 1m bar covers about 0.22 of a dollar, so these rows span blob to noise
    rows: [0.01, 0.05, 0.1, 0.25, 0.5, 1], defaultRow: 0.05,
    // trades are small: the median print is ~0.001 oz, the biggest ~0.4
    bigTrades: [0.05, 0.1, 0.25, 0.5, 1], defaultBig: 0.25, absorbDefault: 1,
    bookGroups: [0.01, 0.05, 0.1, 0.5], defaultGroup: 0.01,
    session: { tz: 'UTC', offsetMin: 0, label: '00:00 UTC' },
  },
  // NSE instruments are not listed here: every NSE stock and future is
  // built on demand from Dhan's scrip master (src/feeds/nse-master.js).
};
for (const [key, inst] of Object.entries(INSTRUMENTS)) inst.key = key;

export const TIMEFRAMES = [
  { id: '1m', label: '1m', type: 'time', ms: 60_000, binance: '1m', bybit: '1' },
  { id: '5m', label: '5m', type: 'time', ms: 300_000, binance: '5m', bybit: '5' },
  { id: '15m', label: '15m', type: 'time', ms: 900_000, binance: '15m', bybit: '15' },
  { id: '1h', label: '1H', type: 'time', ms: 3_600_000, binance: '1h', bybit: '60' },
  { id: '100t', label: '100T', type: 'tick', n: 100 },
  { id: '500t', label: '500T', type: 'tick', n: 500 },
  { id: '1000t', label: '1000T', type: 'tick', n: 1000 },
  { id: '2000t', label: '2000T', type: 'tick', n: 2000 },
  { id: '5000t', label: '5000T', type: 'tick', n: 5000 },
];
