import { INSTRUMENTS, TIMEFRAMES } from './config.js';
import { BinanceFeed } from './feeds/binance.js';
import { BybitFeed } from './feeds/bybit.js';
import { DhanFeed } from './feeds/dhan.js';
import { BarSeries, delta } from './core/bars.js';
import { HeatHistory, sessionVwap, impactEvents, liquidityWalls } from './core/analytics.js';
import {
  rollingPoc, marketStructure, impactZones, bigPlayers, stackedImbalances, volumeClimax, absorptions, autoRow,
  priceImpacts, impactFlow, sessionLevels, cvdPressure, cvdDivergences, liquidityTracker, deltaEvents,
  exhaustions,
} from './core/indicators.js';
import { chainRows, gammaLevels } from './core/gamma.js';
import { readTape } from './core/tape.js';
import { LatencyMonitor } from './core/latency.js';
import { WallTracker } from './core/walls.js';
import { IcebergDetector } from './core/iceberg.js';
import { Chart, fmtQty } from './render/chart.js';
import { TapePanel } from './ui/panels.js';   // the side order book was removed; the COB on the chart shows the book
import { INDICATORS, INDICATOR_DEFAULTS, TUNING, SettingsModal, applyReadMode } from './ui/settings.js';

// 'dhan' and 'vps' are both relayed by our server over SSE, so they share a client.
const FEEDS = { binance: BinanceFeed, bybit: BybitFeed, dhan: DhanFeed, vps: DhanFeed };
const MAX_STORE = 400_000;
// Feed silence that counts as a problem: every venue sends book or ticker
// updates continuously, so seconds of total silence means the stream is gone.
const FEED_QUIET_S = 10;
// A gap heal blocks every live print until it finishes, so it gets a deadline
// and a size ceiling rather than running for as long as REST takes.
const HEAL_BUDGET_MS = 2_500;
const HEAL_MAX_IDS = 20_000;
// Which exchange an NSE/BSE instrument actually trades on, for the feed pill.
const exchangeOf = (inst) => (inst?.exchangeSegment || '').startsWith('BSE') ? 'BSE' : 'NSE';
const BACKFILL_PAGES = 40; // x1000 aggregated trades of footprint history
const DAY = 86_400_000;
// Session day of the active instrument (UTC for crypto, IST for NSE).
const dayOf = (t) => Math.floor((t + (app.inst?.session.offsetMin ?? 0) * 60_000) / DAY);

const DEFAULTS = {
  symbol: 'BTCUSDT.P', tf: '1m',
  ...INDICATOR_DEFAULTS,
  row: 0, big: 0, bookGroup: 0, deltaH: 64, cvdH: 72, heatOpacity: 0.85, side: 'tape',
  recentNse: ['NSE:RELIANCE', 'NSE:HDFCBANK'], // NSE instruments shown in the symbol list
};

const store = {
  get() { try { return JSON.parse(localStorage.getItem('flowscope.settings') || '{}'); } catch { return {}; } },
  set(v) { try { localStorage.setItem('flowscope.settings', JSON.stringify(v)); } catch { /* storage unavailable */ } },
};

const $ = (s) => document.querySelector(s);

// One-time settings updates when a default changes meaning.
function migrate(s) {
  // v2: the heatmap colours from the smallest (blue) to the largest (red) size
  // on screen, which reads right with a straight line; 1.6 was the old default.
  if ((s.heatScaleV ?? 1) < 2) { s.heatContrast = 1; s.heatScaleV = 2; }
  // Liquidity walls are off for now: the heatmap and COB already show that
  // liquidity, and the full-width bands painted today's book across history.
  if ((s.wallsV ?? 1) < 2) { s.walls = false; s.wallsV = 2; }
  // Trade bubbles are off for now; the tape and the big-player marks cover it.
  if ((s.bubblesV ?? 1) < 2) { s.bubbles = false; s.bubblesV = 2; }
  // Absorption circles off too: the big-player marks say the same thing at
  // the price, without a circle over every bar.
  if ((s.absorptionV ?? 1) < 2) { s.absorption = false; s.absorptionV = 2; }
  // Support/resistance bands and stacked-imbalance tags off by default; both
  // have toolbar buttons (Zones, Stacks).
  if ((s.zonesV ?? 1) < 2) { s.impactZones = false; s.brokenZones = false; s.stacked = false; s.zonesV = 2; }
  // CVD moves onto the price chart: the line over the candles replaces both
  // VWAP and the pane below, so price and cumulative delta share one axis.
  if ((s.cvdLineV ?? 1) < 2) { s.cvdLine = true; s.vwap = false; s.cvd = false; s.cvdLineV = 2; }
  // v3 puts CVD back in its own pane below the chart: the overlay was fitted
  // to the visible range, so its height meant nothing and it crossed the
  // candles. The pane keeps its own axis and the divergence legs.
  if ((s.cvdLineV ?? 1) < 3) { s.cvdLine = false; s.cvd = true; s.cvdLineV = 3; }
  // The heatmap only reached back 6h by default while the server keeps 24h,
  // so most of the session had no liquidity behind it.
  if ((s.heatHistV ?? 1) < 2) { if ((s.heatHistoryH ?? 6) <= 6) s.heatHistoryH = 24; s.heatHistV = 2; }
  // Absorption bands replace the big-player bubbles: the same levels, but
  // as a price band that lasts and says who was absorbed and what it cost,
  // instead of a circle sitting on top of the footprint it is describing.
  // The levels are still computed -- the bands are built from them.
  if ((s.absorbBandsV ?? 1) < 2) { s.absorbBands = true; s.bigPlayers = false; s.absorbBandsV = 2; }
  // LVN and the POC/VAH/VAL lines are off by default now. Dropping them from
  // the read modes only changes a FRESH profile, so saved settings would have
  // kept drawing them; this turns them off once for anyone who already has
  // them on. Both remain in the Indicators modal to switch back on.
  if ((s.levelsV ?? 1) < 2) { s.lvn = false; s.valueArea = false; s.levelsV = 2; }
  // v2 takes the REST of the volume-profile layer off with them: the
  // histogram, the movable range profile, the previous-session levels and the
  // developing POC. Between the option walls, the absorption bands and the
  // exhaustion zones the same price band already carries everything it can
  // hold, and these were the lines being read past rather than read. Dropping
  // them from the Execution read mode only changes a FRESH profile, so this
  // turns them off once for anyone who already has them on. Nothing is
  // removed: every toggle is still in the Indicators modal, the Auction and
  // Structure read modes still switch the whole layer back on in one click,
  // and the session POC in the footer is unaffected.
  if ((s.profileV ?? 1) < 2) {
    s.profile = false; s.prevSession = false; s.rollingPoc = false; s.rangeTool = false;
    s.profileV = 2;
  }
  return s;
}

const app = {
  settings: migrate({ ...DEFAULTS, ...store.get() }),
  inst: null, tf: null, feed: null, book: null,
  series: new BarSeries(TIMEFRAMES[0], 1),
  heat: new HeatHistory(5),
  trades: [],     // rolling store of aggregated trades, ascending id
  bigTrades: [],
  derived: {},
  lastPrice: 0, lastTradeAt: 0, lastMsgAt: 0, paused: false,
  lat: new LatencyMonitor(),
  saveSettings() { store.set(this.settings); },
};

const chart = new Chart($('#chart'), app);
const tapePanel = new TapePanel($('#tapePanel'), app);
const settingsModal = new SettingsModal($('#settings'), app, () => settingsChanged());

// ---------------- data flow ----------------
let session = 0;      // bumps on symbol change to discard stale async work
let seriesReady = false;
let cutId = 0;        // trades with id <= cutId are already inside kline OHLCV

function storeTrades(batch, prepend) {
  if (prepend) {
    const first = app.trades[0]?.id ?? Infinity;
    const older = batch.filter((t) => t.id < first);
    app.trades = older.concat(app.trades);
    const minBig = Math.min(...app.inst.bigTrades);
    app.bigTrades = older.filter((t) => t.q >= minBig).concat(app.bigTrades);
    return older;
  }
  app.trades.push(...batch);
  if (app.trades.length > MAX_STORE) app.trades.splice(0, app.trades.length - MAX_STORE);
  return batch;
}

// Live trades must be gap-free: a jump in aggTrade id (REST/WS handover,
// reconnect, dropped frames) is healed from REST before anything newer is
// applied, so bars and footprints never silently miss volume.
let healing = false;
const pending = [];

// Binance aggTrade ids are contiguous (gaps are detectable and healed).
// Bybit ids (seq) only rise and are shared by fills of one match, so equal
// ids are told apart by exec id `k`, and gap healing is left to the feed.
let lastKeys = new Set(); // exec ids seen at the newest id

function onLiveTrade(tr) {
  if (healing) { pending.push(tr); return; }
  const last = app.trades.at(-1);
  if (last && tr.id < last.id) return;
  if (last && tr.id === last.id && (tr.k == null || lastKeys.has(tr.k))) return;
  if (app.feed.contiguousIds !== false && last && tr.id > last.id + 1) { healGap(last.id + 1, tr); return; }
  applyTrade(tr);
}

function rememberKey(tr) {
  const last = app.trades.at(-1);
  if (!last || tr.id !== last.id) lastKeys = new Set();
  if (tr.k != null) lastKeys.add(tr.k);
}

async function healGap(fromId, tr) {
  const my = session;
  const missing = tr.id - fromId;
  healing = true;
  app.lat.hold('healing');
  pending.push(tr);
  let ok = true;
  // A heal runs on a DEADLINE. REST returns 1000 trades a call, so closing a
  // reconnect-sized gap can mean dozens of sequential round trips, and every
  // live print that lands meanwhile is queued behind it: the tape freezes, the
  // header counts up, and the socket stays green the whole time because
  // nothing is actually wrong with it. That is the stall that reads as
  // "delayed data", and it had no log of any kind.
  //
  // Past the budget the gap is accepted instead. A hole in one footprint is
  // worth far less than a tape that stops for twenty seconds, and the gap is
  // now logged rather than silently waited out.
  const deadline = Date.now() + HEAL_BUDGET_MS;
  let got = 0;
  try {
    if (missing > HEAL_MAX_IDS) throw new Error(`${missing} prints is past the heal limit`);
    for (let id = fromId; id < tr.id;) {
      const batch = await app.feed.fetchTradesFrom(id, tr.id - id);
      if (my !== session) return; // symbol changed; startSymbol reset the queue
      if (!batch.length) break;
      for (const t of batch) if (t.id < tr.id) { applyTrade(t, true); got++; }
      id = batch.at(-1).id + 1;
      if (Date.now() > deadline && id < tr.id) throw new Error(`budget spent with ${tr.id - id} still missing`);
    }
  } catch (e) {
    if (my !== session) return;
    ok = false;
    app.lat.note('gap', `accepted a gap of ${missing - got} prints — ${e.message}`);
  }
  healing = false;
  app.lat.release();
  for (const t of pending.splice(0)) {
    if (ok) onLiveTrade(t);
    else if (t.id > (app.trades.at(-1)?.id ?? 0)) applyTrade(t);
  }
}

// `recovered` marks a print pulled back from REST to close a gap. Its exchange
// timestamp is minutes old by definition, so counting it as delivery lag would
// report a 6s feed for half a minute after every heal -- measuring our own
// repair rather than the stream.
function applyTrade(tr, recovered) {
  rememberKey(tr);
  storeTrades([tr]);
  const tb = app.feed.tradeBook;
  if (tb?.ready) {
    const before = app.icebergs.events.length;
    app.icebergs.onTrade(tr, tb);
    if (app.icebergs.events.length > before && app.settings.sound && app.settings.iceberg) beep(660);
  }
  if (tr.q >= Math.min(...app.inst.bigTrades)) {
    app.bigTrades.push(tr);
    if (app.bigTrades.length > 5000) app.bigTrades.splice(0, 1000);
  }
  app.lastPrice = tr.p;
  app.lastTradeAt = Date.now();
  // The exchange's own timestamp, so the pill reports DELIVERY LAG rather than
  // how busy the market happens to be.
  app.lat.trade(recovered ? 0 : tr.t, recovered ? 0 : tr.xt);
  tapePanel.push(tr);
  if (seriesReady && tr.id > cutId && app.series.addTrade(tr)) {
    chart.onNewBar();
    recomputeBars();
  }
  dataDirty = true;
}

async function loadSeries() {
  const my = ++loadToken;
  seriesReady = false;
  const tf = app.tf;
  const series = new BarSeries(tf, app.inst.step);
  app.series = series;
  app.derived = { walls: app.derived.walls, wallGroup: app.derived.wallGroup };
  setStatus('loading', `Loading ${tf.label}…`);
  try {
    if (tf.type === 'time') {
      const klines = await app.feed.fetchKlines(tf, 1500);
      if (my !== loadToken) return;
      series.loadKlines(klines);
      // Trades newer than the kline fetch continue the bars; older ones only fill footprints.
      // Server-recorded candles say exactly which trades they contain.
      cutId = klines.lastId ?? app.trades.at(-1)?.id ?? 0;
      app.recordedFrom = klines.recordedFrom ?? null;
      if (!cutId && firstRestId) cutId = firstRestId;
      // The bar open during the fetch races the kline snapshot (a trade can reach
      // the socket before the REST reply yet be missing from it). When the
      // gap-free trade store reaches back past its open, rebuild it from trades.
      const open = series.last;
      const rebuild = open && !open.full && app.trades.length && app.trades[0].t < open.t;
      if (rebuild) series.bars.pop();
      series.backfill(app.trades.filter((t) => t.id <= cutId && (!rebuild || t.t < open.t)));
      for (const t of app.trades) if (rebuild ? t.t >= open.t : t.id > cutId) series.addTrade(t);
    } else {
      cutId = 0;
      series.backfill(app.trades);
    }
    seriesReady = true;
    recomputeBars();
    chart.resetView();
    setStatus('ok');
  } catch (e) {
    console.error(e);
    setStatus('error', 'Failed to load history — retrying');
    setTimeout(() => my === loadToken && loadSeries(), 3000);
  }
}
let loadToken = 0;
let firstRestId = 0;

async function startSymbol(sym) {
  const my = ++session;
  app.feed?.close();
  if (!INSTRUMENTS[sym]) {
    setStatus('loading', `Loading ${sym}…`);
    try {
      const r = await fetch(`/api/instrument?key=${encodeURIComponent(sym)}`);
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || r.status);
      if (!j.live) throw new Error('Dhan is not configured on the server (.env)');
      INSTRUMENTS[sym] = j;
    } catch (e) {
      if (my === session) setStatus('error', `${sym}: ${e.message}`);
      return;
    }
    if (my !== session) return;
    rememberNse(sym);
  }
  const inst = INSTRUMENTS[sym];
  app.inst = inst;
  app.settings.symbol = sym;
  if (!inst.rows.includes(app.settings.row)) app.settings.row = inst.defaultRow;
  // Thresholds are per-instrument; reset when they are out of this symbol's range.
  if (!(app.settings.big >= inst.bigTrades[0] / 5 && app.settings.big <= inst.bigTrades.at(-1) * 5)) app.settings.big = inst.defaultBig;
  if (!(app.settings.absorbMin >= inst.absorbDefault / 15 && app.settings.absorbMin <= inst.absorbDefault * 6)) app.settings.absorbMin = inst.absorbDefault;
  app.saveSettings();
  app.trades = []; app.bigTrades = []; app.lastPrice = 0; firstRestId = 0;
  healing = false; pending.length = 0;
  app.heat = new HeatHistory(inst.heatStep, 4000 + Math.min(6, app.settings.heatHistoryH) * 3600);
  app.walls = new WallTracker({ group: app.settings.row || inst.defaultRow });
  app.icebergs = new IcebergDetector({ minVol: inst.bigTrades[0] });
  app.derived = {};
  seen = { climax: null, absorb: null };
  app.prevSession = null;
  tapePanel.clear();
  syncRowSelect();
  syncBigSlider();
  document.title = `${sym} · FlowScope`;
  $('#feedPill').textContent = { bybit: 'FEED: BYBIT · BOOK: BINANCE FUT', dhan: `FEED: DHAN · ${exchangeOf(inst)} (side inferred)`, vps: `FEED: VPS TICKS · ${exchangeOf(inst)} (side inferred)` }[inst.feed] || 'FEED: BINANCE SPOT';

  const feed = new FEEDS[inst.feed](inst);
  app.feed = feed;
  app.book = feed.book;
  // Any packet proves the feed is alive. A thin instrument can go a minute
  // without a trade while its book updates several times a second, so trade
  // age says how busy the market is, not whether the data is still arriving.
  const alive = () => { app.lastMsgAt = Date.now(); app.lat.msg(); };
  // Feeds that can tell us their own clock get their lag corrected for this
  // machine's drift; the rest report raw and say so in the tooltip.
  app.lat.trackClock(feed.serverTime ? () => feed.serverTime() : null);
  feed.connect({
    onTrade: (t) => { alive(); return my === session && onLiveTrade(t); },
    onBook: (b) => { alive(); bookDirty = true; if (feed.tradeBook === b) app.icebergs.onBook(b); },
    onTradeBook: (b) => { alive(); app.icebergs.onBook(b); }, // separate same-venue book (Bybit)
    onTicker: (t) => { alive(); app.ticker = t; },
    onStatus: (s, detail) => setConn(s, detail),
    // Feed-side diagnostics: how far behind the venue we are, and the events
    // that explain a stalled tape (book resyncs, forced reconnects).
    onDiag: (kind, detail) => {
      if (my !== session) return;
      if (kind === 'behind') app.lat.setBehind(detail);
      else app.lat.note(kind, detail);
    },
  });

  // Newest page of trades first so footprints appear quickly; the rest stream in.
  seriesReady = false;
  try {
    let first = true;
    const firstPage = deferred();
    const backfill = feed.fetchRecentTrades(BACKFILL_PAGES, (batch) => {
      if (my !== session) return;
      if (first) {
        first = false;
        firstRestId = batch.at(-1)?.id ?? 0;
        // Re-run live trades received so far on top of the newest REST page;
        // onLiveTrade dedupes the overlap and heals any gap between the two.
        const live = app.trades;
        app.trades = batch;
        lastKeys = new Set(batch.filter((t) => t.id === batch.at(-1)?.id && t.k != null).map((t) => t.k));
        app.bigTrades = batch.filter((t) => t.q >= Math.min(...inst.bigTrades));
        tapePanel.clear();
        for (const t of live) onLiveTrade(t);
        if (!app.lastPrice) app.lastPrice = batch.at(-1)?.p ?? 0;
        firstPage.resolve();
        return;
      }
      const older = storeTrades(batch, true);
      if (seriesReady && older.length) { app.series.backfill(older); recomputeBars(); dataDirty = true; }
    });
    backfill.catch((e) => { console.warn('backfill stopped', e); firstPage.resolve(); });
    loadPrevSession(my);
    loadHeatHistory(my);
    loadGamma(my);
    await firstPage.promise;
    if (my !== session) return;
    await loadSeries();
  } catch (e) {
    console.error(e);
    setStatus('error', 'Could not reach Binance');
  }
}

function deferred() { let resolve; const promise = new Promise((r) => (resolve = r)); return { promise, resolve }; }

// Liquidity history recorded by server.js (absent on plain static hosting).
async function loadHeatHistory(my) {
  try {
    const r = await fetch(`/api/heatmap?symbol=${encodeURIComponent(app.inst.key)}&hours=${app.settings.heatHistoryH}`);
    if (!r.ok) return;
    const buf = await r.arrayBuffer();
    if (my !== session) return;
    const dv = new DataView(buf);
    const n = dv.getUint32(0, true);
    const snaps = [];
    let o = 4;
    for (let s = 0; s < n; s++) {
      const t = dv.getFloat64(o, true), lo = dv.getInt32(o + 8, true), scale = dv.getFloat32(o + 12, true), len = dv.getUint32(o + 16, true);
      o += 20;
      const sizes = new Float32Array(len);
      for (let i = 0; i < len; i++) sizes[i] = dv.getUint16(o + i * 2, true) * scale;
      o += len * 2 + ((len * 2) % 4);
      snaps.push({ t, lo, sizes });
    }
    app.heat.prepend(snaps);
    app.heatHistoryFrom = snaps[0]?.t ?? null;
    chart.heatKey = ''; chart.dirty = true;
  } catch (e) { console.warn('heatmap history unavailable', e); }
}

// Previous session's POC / VAH / VAL / VWAP from its 1m candles: the latest
// session before today that has data (NSE skips weekends and holidays).
async function loadPrevSession(my) {
  try {
    const today = dayOf(Date.now()) * DAY - (app.inst.session.offsetMin ?? 0) * 60_000; // session-day start, UTC ms
    const lookback = app.inst.feed === 'dhan' ? 7 : 1;
    const tf = TIMEFRAMES.find((t) => t.id === '1m');
    const kl = await app.feed.fetchKlinesBetween(tf, today - lookback * DAY, today - 1);
    if (my !== session || !kl.length) return;
    const last = dayOf(kl.at(-1).t);
    const bars = kl.filter((k) => dayOf(k.t) === last).map((k) => ({ ...k, fp: null }));
    app.derived.prevSession = sessionLevels(bars, app.inst.step, app.inst.defaultRow);
    app.prevSession = app.derived.prevSession; // survives timeframe reloads
    chart.dirty = true;
  } catch (e) { console.warn('previous session unavailable', e); }
}

// ---------------- option chain / gamma levels ----------------
// Open interest for the charted instrument's UNDERLYING, from the server
// (Dhan's chain is REST, so it costs no websocket). Fetched only while the
// overlay is on: it is one request per minute per instrument against an
// account-wide rate limit of one per three seconds.
// `tried` is set by both outcomes, so a failing underlying backs off for the
// same minute a good one does; only switching the overlay off clears it, so
// turning it back on fetches at once instead of waiting out the minute.
let gammaKey = '', gammaAt = 0, gammaTried = false;
async function loadGamma(my, force = false) {
  const s = app.settings;
  if (!s.gammaLevels || !(app.inst.feed === 'dhan' || app.inst.feed === 'vps')) {
    app.derived.chain = null; app.derived.gamma = null; gammaTried = false; return;
  }
  const want = `${app.inst.key}|${s.gammaExpiry || 'nearest'}`;
  if (!force && want === gammaKey && gammaTried && Date.now() - gammaAt < 60_000) return;
  gammaKey = want; gammaAt = Date.now(); gammaTried = true;
  try {
    const r = await fetch(`/api/options?instrument=${encodeURIComponent(app.inst.key)}&expiry=${s.gammaExpiry || 'nearest'}`);
    const j = await r.json();
    if (my !== session) return;
    if (!r.ok) throw new Error(j.error || r.status);
    app.derived.chain = { ...j, rows: chainRows(j.oc) };
    app.derived.chainError = null;
    recomputeGamma();
    chart.dirty = true;
  } catch (e) {
    if (my !== session) return;
    app.derived.chain = null; app.derived.gamma = null;
    app.derived.chainError = e.message;
    gammaAt = Date.now();   // do not hammer a failing underlying
    console.warn('option chain unavailable:', e.message);
  }
}

// How much of the session is left, for the expected-move figure. NSE trades
// 09:15-15:30 IST; the close is not in the instrument metadata and gamma is
// NSE-only, so it is written here rather than invented for every venue.
// Outside the session the whole session is quoted, which is the number worth
// seeing before the open.
const NSE_OPEN_MIN = 9 * 60 + 15, NSE_CLOSE_MIN = 15 * 60 + 30;
const istMinutes = (inst, now) => ((((now + (inst.session?.offsetMin ?? 0) * 60_000) % DAY) + DAY) % DAY) / 60_000;
function sessionLeftMs(inst, now = Date.now()) {
  const mins = istMinutes(inst, now);
  const full = (NSE_CLOSE_MIN - NSE_OPEN_MIN) * 60_000;
  if (mins <= NSE_OPEN_MIN || mins >= NSE_CLOSE_MIN) return full;
  return (NSE_CLOSE_MIN - mins) * 60_000;
}
// Clock only -- it does not know about holidays, so a Diwali Monday reads as
// open. That is the right way round: it decides whether to TRUST a quote's
// implied volatility, and on a holiday the quotes are stale either way, which
// the chain's own age in the legend already says.
function nseOpenNow(inst, now = Date.now()) {
  const mins = istMinutes(inst, now);
  return mins >= NSE_OPEN_MIN && mins < NSE_CLOSE_MIN;
}

// Open, high and low of the session so far, so the expected range can be
// stated against what the day has actually done with it.
function sessionBand(bars, from) {
  if (!bars.length) return null;
  let hi = -Infinity, lo = Infinity;
  for (let i = Math.max(0, from); i < bars.length; i++) {
    if (bars[i].h > hi) hi = bars[i].h;
    if (bars[i].l < lo) lo = bars[i].l;
  }
  if (!isFinite(hi) || !isFinite(lo)) return null;
  return { open: bars[Math.max(0, from)].o, hi, lo, range: hi - lo };
}

// Levels from the cached chain. Cheap, so it reruns on every settings change
// and the basis / width knobs bite without another request.
function recomputeGamma() {
  const s = app.settings, d = app.derived, c = d.chain;
  if (!s.gammaLevels || !c?.rows?.length) { d.gamma = null; return; }
  const g = gammaLevels(c.rows, {
    spot: c.spot, lot: c.lot || 1, expiryMs: c.expiryMs,
    basis: s.gammaBasis || 'oi', window: (s.gammaWindow ?? 4) / 100,
    sessionMs: sessionLeftMs(app.inst),
    zoneCount: s.gammaZonesN ?? 5,
    live: nseOpenNow(app.inst),
  });
  if (!g) { d.gamma = null; return; }
  // The chain prices the INDEX; the chart prices a FUTURE on it, and a Dec
  // contract can sit a hundred points above the index it settles to. Drawing
  // an index strike straight onto the futures scale puts every level out by
  // exactly that much, which is the difference between a wall at the day's
  // high and a wall nowhere near it -- so shift by the live difference.
  // Guarded: past 2% something else is wrong (a stale chain, the wrong
  // underlying) and a wrong shift is worse than none, so it says so rather
  // than quietly moving the lines.
  const px = app.lastPrice || app.series.bars.at(-1)?.c || 0;
  const basis = px && c.spot ? px - c.spot : 0;
  const sane = !!px && !!c.spot && Math.abs(basis) <= c.spot * 0.02;
  const band = sessionBand(app.series.bars, d.sessionStarts?.at(-1) ?? 0);
  d.gamma = {
    ...g,
    shift: sane ? basis : 0, basisOff: !!px && !sane, chartPx: px,
    fetchedAt: c.fetchedAt, expiry: c.expiry,
    session: band,
    // What the day has used of what was priced in. Over 100% is not an error
    // -- a one-sigma band is exceeded about one session in three.
    rangeUsed: band && g.move?.day ? band.range / (2 * g.move.day) : null,
  };
}

// ---------------- derived analytics ----------------
let impactsAt = 0, indicatorsAt = 0, tradeScan = { key: '', out: [] };
let seen = { climax: null, absorb: null, big: null };

function recomputeBars() {
  const bars = app.series.bars;
  // CVD anchor: 'session' resets at each UTC day, 'loaded' runs from the first
  // loaded bar ('visible' is re-anchored at render time from the first bar on
  // screen). `cvdReset[i]` marks bars where a new accumulation starts.
  const cvd = new Array(bars.length), reset = new Uint8Array(bars.length);
  const bySession = app.settings.cvdAnchor === 'session';
  let s = 0, known = false;
  for (let i = 0; i < bars.length; i++) {
    if (bars[i].nd) { cvd[i] = NaN; known = false; continue; }
    if (!known || (bySession && dayOf(bars[i].t) !== dayOf(bars[i - 1].t))) { s = 0; reset[i] = 1; known = true; }
    s += delta(bars[i]); cvd[i] = s;
  }
  app.derived.cvd = cvd;
  app.derived.cvdReset = reset;
  // Footprint row chosen from the data. Scoring every candidate row over 150
  // footprints is far too heavy per update, and the answer only changes with
  // the symbol or the timeframe, so it is computed once for each.
  const rowKey = `${app.settings.symbol}|${app.tf?.id}`;
  if (app.derived.autoRowKey !== rowKey && bars.length > 20) {
    app.derived.autoRowKey = rowKey;
    app.derived.autoRow = autoRow(bars, app.inst);
    syncRowSelect();
  }
  app.derived.sessionStarts = [];
  for (let i = 1; i < bars.length; i++) if (dayOf(bars[i].t) !== dayOf(bars[i - 1].t)) app.derived.sessionStarts.push(i);
  app.derived.vwap = sessionVwap(bars, dayOf);
  app.derived.prevSession ??= app.prevSession;
  if (Date.now() - impactsAt > 1500) {
    impactsAt = Date.now();
    app.derived.impacts = impactEvents(bars).slice(-60);
  }
  if (Date.now() - indicatorsAt > 1000) { indicatorsAt = Date.now(); recomputeIndicators(); }
  chart.dirty = true;
}

// Heavier indicators, refreshed about once a second.
function recomputeIndicators() {
  const s = app.settings, inst = app.inst, bars = app.series.bars, d = app.derived;
  // The row the chart is actually DRAWING at, auto included. Using the raw
  // setting here split footprint cells in half behind the scenes, so a bubble
  // reported 44.6 while the cell under it plainly read 73.0 x 14.3.
  const row = (s.rowAuto ? d.autoRow : s.row) || inst.defaultRow;
  recomputeGamma();   // from the cached chain; the fetch is on its own timer
  if (!bars.length) return;
  d.rollingPoc = rollingPoc(bars, dayOf, inst.step, row); // always: the footer shows the session POC
  d.structure = s.structure ? marketStructure(bars, 3) : null;
  // Keep the map readable: the strongest live zones nearest price, and only
  // recent breaks / stacks.
  const last = bars.length - 1, px = bars[last].c;
  const zones = s.impactZones || s.brokenZones ? impactZones(bars, inst.step, row, d.impacts || []) : [];
  const dist = (z) => Math.abs((z.lo + z.hi) / 2 - px);
  d.zones = [
    ...zones.filter((z) => (z.state === 'active' || z.state === 'weakening') && z.grade !== 'D').sort((a, b) => dist(a) - dist(b)).slice(0, 6),
    ...zones.filter((z) => z.state === 'broken' && last - z.broken <= 120).slice(-5),
  ];
  d.stacked = s.stacked
    ? stackedImbalances(bars, inst.step, row, { from: bars.length - 300 }).filter((st) => st.end == null || last - st.end <= 20).slice(-10)
    : [];
  // Big-player levels: historical only (each needs its reaction to have
   // happened), so they are stable to review bar by bar.
  // Settled levels only by default: nothing is drawn until its reaction has
  // played out, so a mark never appears and then changes its mind.
  // No threshold control, and 4x is the figure every check of this detector
  // has been run against -- it was left at 2x when the slider was removed,
  // which quietly doubled the marks on the chart.
  d.bigPlayers = s.bigPlayers || s.absorbBands ? bigPlayers(bars, inst.step, row, { mult: 4, keep: Infinity, live: !!s.bigPlayersLive }) : [];
  d.pressure = cvdPressure(bars, { len: 20 }); // always: also drives the header pill
  d.liquidity = s.liqTracker ? liquidityTracker(app.heat, app.series, bars.length - 600, bars.length - 1, s.liqHalfLife * inst.heatStep) : null;
  d.divergences = s.cvdSignal ? cvdDivergences(bars, { len: 3 }).filter((v) => v.confirmedAt < bars.length).slice(-8) : [];
  d.climax = s.climax || s.sound ? volumeClimax(bars) : [];
  // One filter over every size-gated marker, so a busy instrument can be
  // thinned out with a single slider (see settings: markerScale).
  const mk = s.markerScale || 1;
  d.absorptions = s.absorption || s.sound ? absorptions(bars, inst.step, row, s.absorbMin * mk) : [];
  // Delta absorption / exhaustion share one pass; the two toggles pick which
  // kinds are drawn. markerScale raises the effort bar the same way it gates
  // every other size-filtered marker. Current session only, like the profile
  // levels: yesterday's marks are history you cannot act on, and they made
  // the chart unreadable on a multi-day load.
  const open = d.sessionStarts.at(-1) ?? 0;
  // One pass feeds both the one-bar marks and the lasting exhaustion zones.
  // The marks are trimmed to the current session; the zones are NOT, because
  // like the absorption bands they are budgeted per day and a multi-day chart
  // is the one place they earn their keep.
  const needDelta = s.deltaAbsorb || s.deltaExhaust || s.exhaustZones;
  const allDelta = needDelta
    ? deltaEvents(bars, { minEffort: 1.2 * mk, sessionStarts: d.sessionStarts })
    : [];
  d.deltaEvents = s.deltaAbsorb || s.deltaExhaust ? allDelta.filter((e) => e.i >= open) : [];
  d.exhaustions = s.exhaustZones
    ? exhaustions(bars, inst.step, row, {
      legs: allDelta.filter((e) => e.kind === 'exhaustion').map((e) => e.i),
      sessionStarts: d.sessionStarts,
    })
    : [];
  if (s.priceImpact || s.clusters || s.impactFlow) {
    // Full scan only when the trade store or the parameters changed.
    const key = `${app.trades[0]?.id}|${app.trades.at(-1)?.id}|${row}|${s.big}|${mk}`;
    if (key !== tradeScan.key) {
      tradeScan = { key, out: priceImpacts(app.trades, { row, minTicks: 2, minVol: Math.max(inst.bigTrades[0], s.big / 2) * mk }) };
    }
    d.priceImpacts = tradeScan.out;
    d.impactFlow = impactFlow(app.series, d.priceImpacts);
    d.clusters = impactClusters(d.priceImpacts, row);
  } else { d.priceImpacts = []; d.impactFlow = null; d.clusters = []; }
  alertOnNew();
}

// Clusters: 3+ impacts within 3 rows over the last 5 minutes.
function impactClusters(impacts, row) {
  const recent = impacts.filter((im) => im.t >= Date.now() - 300_000);
  const out = [];
  const used = new Set();
  for (const a of recent) {
    if (used.has(a)) continue;
    const grp = recent.filter((b) => !used.has(b) && Math.abs(b.to - a.to) <= row * 3);
    if (grp.length < 3) continue;
    grp.forEach((b) => used.add(b));
    const net = grp.reduce((x, b) => x + b.side * b.vol, 0);
    out.push({ t: Math.max(...grp.map((b) => b.t)), price: grp.reduce((x, b) => x + b.to, 0) / grp.length, count: grp.length, side: Math.sign(net) });
  }
  return out;
}

// ---------------- sound alerts ----------------
let audioCtx = null;
function beep(freq) {
  try {
    audioCtx ??= new AudioContext();
    const o = audioCtx.createOscillator(), g = audioCtx.createGain();
    o.frequency.value = freq; g.gain.value = 0.06;
    o.connect(g).connect(audioCtx.destination);
    o.start(); g.gain.exponentialRampToValueAtTime(0.0001, audioCtx.currentTime + 0.25); o.stop(audioCtx.currentTime + 0.25);
  } catch { /* audio unavailable */ }
}
// Two quick tones, so a big-player alert is distinct from the others.
function chime(a, b) { beep(a); setTimeout(() => beep(b), 160); }

function alertOnNew() {
  const d = app.derived, bars = app.series.bars;
  const lastC = d.climax.at(-1), lastA = d.absorptions.at(-1);
  const key = (e) => (e ? `${bars[e.i]?.t}|${e.side}` : null);
  const lastB = (d.bigPlayers || []).at(-1);
  const bigKey = lastB ? `${bars[lastB.i]?.t}|${lastB.price}|${lastB.role}|${lastB.kind}` : null;
  // First pass after load only records what already exists.
  if (seen.climax !== null && app.settings.sound) {
    if (lastC && key(lastC) !== seen.climax) beep(880);
    else if (lastA && key(lastA) !== seen.absorb) beep(520);
  }
  // Big players get their own alert: rising pair for a buyer, falling for a
  // seller, so the side is audible without looking.
  if (seen.big !== null && app.settings.soundBigPlayers && lastB && bigKey !== seen.big) {
    lastB.role === 'buyer' ? chime(660, 990) : chime(660, 440);
  }
  seen = { climax: key(lastC) ?? '', absorb: key(lastA) ?? '', big: bigKey ?? '' };
}

// Volume traded inside [lo, hi] since time `since` (scans the store tail).
function tradedAt(lo, hi, since) {
  let v = 0;
  for (let i = app.trades.length - 1; i >= 0 && app.trades[i].t >= since; i--) {
    const t = app.trades[i]; if (t.p >= lo && t.p <= hi) v += t.q;
  }
  return v;
}

setInterval(() => {
  // 1s cadence: heatmap snapshot, liquidity walls, analytics refresh.
  const book = app.book;
  if (book?.ready) {
    const bb = book.bestBid(), ba = book.bestAsk();
    if (isFinite(bb) && isFinite(ba)) {
      const mid = (bb + ba) / 2;
      app.heat.max = 4000 + Math.min(6, app.settings.heatHistoryH) * 3600;
      app.heat.push(Date.now(), book.bucketize(app.inst.heatStep, mid, mid * 0.03));
      const g = (app.settings.row || app.inst.defaultRow);
      app.derived.walls = liquidityWalls(book, g, mid, mid * 0.012);
      app.derived.wallGroup = g;
      if (app.walls.group !== g) app.walls = new WallTracker({ group: g });
      app.walls.update(book, Date.now(), tradedAt);
      app.derived.trackedWalls = app.walls.walls().filter((w) => w.grade !== 'D').sort((a, b) => b.qty - a.qty).slice(0, 8);
      app.derived.spoofs = app.walls.spoofs(Date.now() - 30 * 60_000);
    }
  }
  if (seriesReady) recomputeBars();
  // Open interest republishes every few minutes at best, so a minute between
  // chain requests is finer than the data itself changes.
  loadGamma(session);
  dataDirty = true;
}, 1000);

// ---------------- render loop ----------------
let dataDirty = true, bookDirty = false, lastFrame = 0, lastPanels = 0;
function frame(now) {
  requestAnimationFrame(frame);
  if (now - lastFrame >= 33 && (chart.dirty || (dataDirty && !app.paused))) {
    lastFrame = now;
    chart.dirty = false; dataDirty = false;
    chart.render();
  }
  if (now - lastPanels >= 200) {
    lastPanels = now;
    bookDirty = false;
    tapePanel.update();
    updateHeader();
    updateRead();
  }
}
requestAnimationFrame(frame);

// ---------------- header / status ----------------
function updateHeader() {
  const p = app.lastPrice || app.ticker?.last;
  if (p) $('#price').textContent = p.toFixed(app.inst.priceDp);
  const t = app.ticker;
  if (t) {
    // NSE tickers carry the session open rather than a percentage; work it out
    // rather than throwing here every frame, which killed the rest of the
    // header and left the tape and status pills frozen.
    const pct = Number.isFinite(t.changePct) ? t.changePct
      : (t.open > 0 && Number.isFinite(t.last) ? ((t.last - t.open) / t.open) * 100 : null);
    const ch = $('#change');
    ch.textContent = pct == null ? '' : `${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%`;
    ch.className = pct == null ? '' : pct >= 0 ? 'up' : 'down';
    const dp = app.inst.priceDp, px = (v) => (Number.isFinite(v) ? v.toFixed(dp) : '—');
    $('#stat24').innerHTML = `H <b>${px(t.high)}</b> L <b>${px(t.low)}</b> Vol <b>${Number.isFinite(t.vol) ? Math.round(t.vol).toLocaleString() : '—'}</b>`;
  }
  // The pill reports how long since the last print, but it only warns when the
  // FEED has gone quiet. Warning on trade age alone made every thin instrument
  // look broken: XAUT trades about once per 20s while its book ticks ~6 times
  // a second, so the pill sat amber permanently on a perfectly live feed.
  // DELIVERY LAG, not print age. Exchange timestamp to the moment this tab
  // acted on it, which on Binance spot is ~22ms at the median -- so a figure
  // in seconds is a fault and can be called one. The old pill showed the age
  // of the newest print, which is identical on a quiet market, a dead trade
  // channel and a blocked main thread, and so said nothing about any of them.
  const L = app.lat.snapshot({ quietLimitS: FEED_QUIET_S });
  const pill = $('#lastPill');
  // Clamped at zero for display. This clock and the venue's differ by tens of
  // milliseconds, which on a fast feed is enough to make the arithmetic
  // negative -- and "LAG: -33ms" reads as a broken instrument rather than as
  // the good news it actually is. The raw figure stays in the tooltip, where
  // the skew is named rather than hidden.
  const shown = L.p50 == null ? null : Math.max(0, L.p50);
  pill.textContent = shown == null
    ? (L.sinceTrade == null ? 'LAG: --' : `LAG: — · quiet ${L.sinceTrade.toFixed(0)}s`)
    : `LAG: ${shown < 1000 ? `${shown}ms` : `${(shown / 1000).toFixed(1)}s`}`;
  pill.classList.toggle('warn', L.state === 'warn');
  pill.classList.toggle('bad', L.state === 'bad');
  // The tooltip carries the diagnosis and the numbers behind it, so a stall
  // can be read off the header without opening the console.
  pill.title = [
    L.why || 'feed healthy',
    `delivery lag  p50 ${L.p50 ?? '—'}ms  p90 ${L.p90 ?? '—'}ms${app.inst?.feed === 'vps' || app.inst?.feed === 'dhan' ? '  (relay → here)' : ''}`,
    ...(L.x50 == null ? [] : [`exchange → here  p50 ${L.x50}ms  p90 ${L.x90}ms  (±1s, LTT is whole seconds)`]),
    // Negative lag means arrival is stamped EARLIER than the trade: this
    // clock reads behind the one that stamped it. Which of the two is wrong
    // cannot be told from this side, so the note states the difference, not
    // the blame -- and every lag figure above carries that much error.
    L.skew
      ? `clock: this machine is ${Math.abs(L.skew)}ms ${L.skew > 0 ? 'ahead of' : 'behind'} the venue (±${Math.round((L.skewRtt ?? 0) / 2)}ms) — removed from the figures above`
      : 'clock: not compared with the venue — lag carries this machine\'s drift',
    `last print ${L.sinceTrade == null ? '—' : L.sinceTrade.toFixed(1) + 's ago'} · last packet ${L.sinceMsg == null ? '—' : L.sinceMsg.toFixed(1) + 's ago'}`,
    L.behind ? `${L.behind} prints behind the venue for ${L.behindFor.toFixed(0)}s` : 'level with the venue',
    `main thread blocked ${L.blocked}ms of the last 10s`,
    'flowscope.lat() for the full table',
  ].join('\n');
  // Control state from the CVD signal (20-bar net aggressor share vs price move).
  const st = app.derived.pressure?.at(-1);
  if (st) {
    const [txt, cls] = PRESSURE_LABEL[st.state];
    $('#regime').textContent = `${txt} ${st.pressure >= 0 ? '+' : ''}${(st.pressure * 100).toFixed(0)}%`;
    $('#regime').className = `pill ${cls}`;
    $('#regime').title = PRESSURE_HELP;
  }
  if (app.inst?.feed === 'dhan' || app.inst?.feed === 'vps') {
    const src = app.inst.feed === 'vps' ? 'VPS TICKS' : 'DHAN';
    $('#feedPill').textContent = `FEED: ${src} · ${exchangeOf(app.inst)} · ${app.feed?.depth ? `${app.feed.depth}-LEVEL DEPTH` : 'DEPTH —'}`;
  }
  updateFooter();
}

const PRESSURE_LABEL = {
  buyers: ['BUYERS IN CONTROL', 'up'], sellers: ['SELLERS IN CONTROL', 'down'],
  absorbBuy: ['BUYING ABSORBED', 'warn'], absorbSell: ['SELLING ABSORBED', 'warn'], neutral: ['BALANCED', ''],
};
const PRESSURE_HELP = 'Net aggressor share of volume over the last 20 bars. Absorbed = aggression is not moving price (a passive order on the other side is taking it).';

// Footer: 24h volume, session CVD, live bar delta, trade rate, session POC.
function updateFooter() {
  const bars = app.series.bars; if (!bars.length) return;
  const today = dayOf(Date.now());
  let cvd = 0; for (let i = bars.length - 1; i >= 0 && dayOf(bars[i].t) === today; i--) cvd += delta(bars[i]);
  let n = 0; const since = Date.now() - 10_000;
  for (let i = app.trades.length - 1; i >= 0 && app.trades[i].t >= since; i--) n += app.trades[i].n;
  const d = delta(bars.at(-1)), poc = app.derived.rollingPoc?.at(-1);
  const cell = (label, val, cls = '') => `<span>${label} <b class="${cls}">${val}</b></span>`;
  $('#footer').innerHTML = [
    cell('24H VOL', app.ticker ? fmtQty(app.ticker.vol) : '—'),
    cell('SESSION CVD', fmtQty(cvd), cvd >= 0 ? 'up' : 'down'),
    cell('BAR Δ', fmtQty(d), d >= 0 ? 'up' : 'down'),
    cell('TRADES/S', (n / 10).toFixed(1)),
    cell('SESSION POC', isFinite(poc) ? poc.toFixed(app.inst.priceDp) : '—'),
    app.settings.walls ? cell('WALLS', `${app.walls?.live.size ?? 0} live · ${app.walls?.stats.pulled ?? 0} pulled`) : '',
    cell('ICEBERGS', `${app.icebergs?.active().length ?? 0} active · ${app.icebergs?.events.length ?? 0} seen`),
  ].join('');
}

function setConn(s, detail) {
  const el = $('#conn');
  el.dataset.state = s;
  el.querySelector('span').textContent = { connected: 'Connected', connecting: 'Connecting', reconnecting: 'Reconnecting', error: 'Feed error' }[s] || s;
  el.title = detail || '';
  if (s === 'error' && detail) setStatus('error', detail);
}

function setStatus(kind, msg) {
  const el = $('#loading');
  el.classList.toggle('hidden', kind === 'ok');
  el.classList.toggle('error', kind === 'error');
  if (msg) el.querySelector('.loading-text').textContent = msg;
}

// ---------------- controls ----------------
// The ROW control: 'Auto' plus the instrument's own row sizes. In auto mode
// the chosen value is shown beside it, so the setting is never a mystery.
function syncRowSelect() {
  const el = $('#rowSel');
  if (!el) return;
  const auto = app.derived.autoRow ?? app.inst.defaultRow;
  const opts = [`<option value="auto" ${app.settings.rowAuto ? 'selected' : ''}>auto · ${auto}</option>`]
    .concat((app.inst.rows || []).map((v) => `<option value="${v}" ${!app.settings.rowAuto && v === app.settings.row ? 'selected' : ''}>${v}</option>`));
  el.innerHTML = opts.join('');
}

function fillSelect(sel, values, cur, label) {
  $(sel).innerHTML = values.map((v) => `<option value="${v}" ${v === cur ? 'selected' : ''}>${label(v)}</option>`).join('');
}

function buildControls() {
  renderSymbolList();
  bindNseSearch();
  $('#symbolSel').addEventListener('change', (e) => startSymbol(e.target.value));

  const tfBox = $('#tfButtons');
  tfBox.innerHTML = TIMEFRAMES.filter((t) => t.type === 'time').map((t) => `<button data-tf="${t.id}">${t.label}</button>`).join('');
  $('#tickSel').innerHTML = `<option value="">Tick…</option>` + TIMEFRAMES.filter((t) => t.type === 'tick').map((t) => `<option value="${t.id}">${t.label}</option>`).join('');
  tfBox.addEventListener('click', (e) => { const id = e.target.dataset.tf; if (id) setTf(id); });
  $('#tickSel').addEventListener('change', (e) => e.target.value && setTf(e.target.value));

  document.querySelectorAll('[data-toggle]').forEach((b) => b.addEventListener('click', () => toggle(b.dataset.toggle)));
  document.querySelectorAll('[data-readmode]').forEach((b) => b.addEventListener('click', () => {
    applyReadMode(app.settings, b.dataset.readmode); settingsChanged();
  }));
  $('#indicatorsBtn').addEventListener('click', () => settingsModal.open());
  for (const el of toolbarSliders()) {
    el.addEventListener('input', (e) => {
      const t = TUNING.find((x) => x.key === el.dataset.key);
      app.settings[t.key] = +e.target.value;
      $(`#${t.key}Val`).textContent = t.fmt(+e.target.value, app.inst);
      settingsChanged();
    });
  }
  syncToolbar();
  $('#rowSel').addEventListener('change', (e) => {
    const v = e.target.value;
    if (v === 'auto') app.settings.rowAuto = true;
    else { app.settings.rowAuto = false; app.settings.row = +v; }
    app.saveSettings(); syncRowSelect(); chart.dirty = true;
  });
  $('#liveBtn').addEventListener('click', togglePause);
  $('#resetBtn').addEventListener('click', () => chart.resetView());
  $('#helpBtn').addEventListener('click', () => $('#help').classList.remove('hidden'));
  $('#helpClose').addEventListener('click', () => $('#help').classList.add('hidden'));
  $('#help').addEventListener('click', (e) => e.target.id === 'help' && $('#help').classList.add('hidden'));

  document.querySelectorAll('.side-tabs button').forEach((b) => b.addEventListener('click', () => setSide(b.dataset.side)));
  setSide(app.settings.side);

  window.addEventListener('keydown', (e) => {
    if (e.target.tagName === 'SELECT' || e.target.tagName === 'INPUT') return; // includes the NSE search box
    const k = e.key.toLowerCase();
    if (e.key === ' ') { e.preventDefault(); togglePause(); }
    else if (k === 'h') toggle('heatmap');
    else if (k === 'i') toggle('imbalance');
    else if (k === 'd') toggle('delta');
    else if (k === 'c') toggle('cvd');
    else if (k === 'p') toggle('profile');
    else if (k === 'b') toggle('bubbles');
    else if (k === 'f') toggle('footprint');
    else if (k === 'm') toggle('structure');
    else if (k === 'g') toggle('iceberg');
    else if (k === 'n') settingsModal.open();
    else if (e.key === '?') $('#help').classList.toggle('hidden');
    else if (e.key === 'Escape') {
      $('#help').classList.add('hidden'); settingsModal.close();
      if (chart.maxPane) chart.toggleMax(chart.maxPane);
    }
  });
}

// Toolbar sliders share their range and formatting with the Indicators modal.
const toolbarSliders = () => [...document.querySelectorAll('.tb-range[data-key]')];

function syncBigSlider() {
  if (!app.inst) return;
  for (const el of toolbarSliders()) {
    const t = TUNING.find((x) => x.key === el.dataset.key);
    const [min, max, step] = t.range(app.inst);
    el.min = min; el.max = max; el.step = step; el.value = app.settings[t.key];
    $(`#${t.key}Val`).textContent = t.fmt(+app.settings[t.key], app.inst);
  }
}

function renderSymbolList() {
  const crypto = Object.entries(INSTRUMENTS).filter(([, i]) => i.feed !== 'dhan');
  const opt = (k, label) => `<option value="${k}" ${k === app.settings.symbol ? 'selected' : ''}>${label}</option>`;
  $('#symbolSel').innerHTML =
    `<optgroup label="Crypto">${crypto.map(([k, i]) => opt(k, i.label || k)).join('')}</optgroup>` +
    `<optgroup label="NSE (Dhan)">${app.settings.recentNse.map((k) => opt(k, INSTRUMENTS[k]?.label || `${k.slice(4)} · NSE`)).join('')}</optgroup>`;
}

function rememberNse(key) {
  app.settings.recentNse = [key, ...app.settings.recentNse.filter((k) => k !== key)].slice(0, 12);
  app.saveSettings();
  renderSymbolList();
}

// Search box over every NSE equity and future (server-side scrip master).
function bindNseSearch() {
  const input = $('#nseSearch'), box = $('#nseResults');
  let timer, seq = 0;
  const close = () => box.classList.add('hidden');
  const pick = (key) => { input.value = ''; close(); app.settings.symbol = key; startSymbol(key); };
  input.addEventListener('input', () => {
    clearTimeout(timer);
    const q = input.value.trim();
    if (!q) return close();
    timer = setTimeout(async () => {
      const my = ++seq;
      try {
        const r = await fetch(`/api/nse/search?q=${encodeURIComponent(q)}`);
        const list = await r.json();
        if (my !== seq) return;
        if (!r.ok) { box.innerHTML = `<div class="nse-empty">${list.error}</div>`; box.classList.remove('hidden'); return; }
        box.innerHTML = list.length ? list.map((m) => `
          <button data-key="${m.key}"><b>${m.symbol}</b><span>${m.name || ''}</span>
            <em>${m.instrument === 'EQUITY' ? 'EQ' : m.instrument === 'FUTIDX' ? 'INDEX FUT' : 'STOCK FUT'}${m.expiry ? ' · ' + new Date(m.expiry).toLocaleDateString('en-IN', { day: '2-digit', month: 'short' }) : ''}</em></button>`).join('')
          : '<div class="nse-empty">No NSE match</div>';
        box.classList.remove('hidden');
      } catch { /* server unreachable */ }
    }, 200);
  });
  box.addEventListener('click', (e) => { const b = e.target.closest('[data-key]'); if (b) pick(b.dataset.key); });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { const first = box.querySelector('[data-key]'); if (first) pick(first.dataset.key); }
    if (e.key === 'Escape') { input.value = ''; close(); }
  });
  document.addEventListener('click', (e) => { if (!e.target.closest('.nse-search')) close(); });
}

function toggle(k) {
  app.settings[k] = !app.settings[k];
  settingsChanged();
}

// Any settings change: persist, refresh toolbar state and recompute indicators.
function settingsChanged() {
  app.saveSettings();
  syncToolbar();
  if (!settingsModal.root.classList.contains('hidden')) settingsModal.render();
  indicatorsAt = 0;
  if (seriesReady) recomputeBars();
  loadGamma(session);   // turning the overlay on, or switching expiry, fetches
  chart.heatKey = '';
  chart.dirty = true;
  tapePanel.dirty = true;
}

function syncToolbar() {
  syncBigSlider();
  document.querySelectorAll('[data-toggle]').forEach((b) => b.classList.toggle('on', !!app.settings[b.dataset.toggle]));
  document.querySelectorAll('[data-readmode]').forEach((b) => b.classList.toggle('on', b.dataset.readmode === app.settings.readMode));
  const n = INDICATORS.filter((i) => i.tab !== 'system' && app.settings[i.key]).length;
  $('#indicatorsBtn').textContent = `Indicators · ${n}`;
}

function togglePause() {
  app.paused = !app.paused;
  chart.frozen = app.paused ? app.series.bars.length : null;
  const b = $('#liveBtn');
  b.textContent = app.paused ? '❚❚ PAUSED' : '● LIVE';
  b.classList.toggle('paused', app.paused);
  chart.dirty = true;
}

function setTf(id) {
  const tf = TIMEFRAMES.find((t) => t.id === id);
  app.tf = tf;
  app.settings.tf = id; app.saveSettings();
  document.querySelectorAll('#tfButtons button').forEach((b) => b.classList.toggle('on', b.dataset.tf === id));
  $('#tickSel').value = tf.type === 'tick' ? id : '';
  $('#tickSel').classList.toggle('on', tf.type === 'tick');
  if (app.paused) togglePause();
  // Bars come from the candle API, not from the trade buffer, so this must not
  // wait on a REST trade page: with the market closed (or an empty buffer after
  // a server restart) `firstRestId` stays 0 and the timeframe never changed.
  if (app.feed) loadSeries();
}

// ---------------- Read panel ----------------
// The same tape read as src/dev/tape.mjs, in the side panel. Recomputed on a
// slow timer rather than every frame: it runs the big-player and divergence
// detectors over the whole series, which is far too heavy for 60fps.
let readAt = 0, readUpto = null;
function updateRead(force = false) {
  const el = $('#readPanel');
  if (!el || el.classList.contains('hidden')) return;
  const all = app.series?.bars || [];
  // Read up to the bar under the cursor, so hovering back through the chart
  // replays what the tape looked like at that moment. No cursor = live.
  const hover = chart.hoverIdx?.() ?? null;
  const upto = hover == null ? all.length - 1 : hover;
  const moved = upto !== readUpto;
  // Following the cursor needs to feel immediate; a still cursor only needs
  // the slow refresh, because this runs every detector over the series.
  if (!force && !(moved && Date.now() - readAt > 180) && Date.now() - readAt < 3000) return;
  readAt = Date.now(); readUpto = upto;
  const bars = upto >= 0 && upto < all.length - 1 ? all.slice(0, upto + 1) : all;
  const sessionStart = Math.min(app.derived.sessionStarts?.at(-1) ?? 0, Math.max(0, bars.length - 1));
  let r;
  try { r = readTape(bars, app.inst, { recent: 30, sessionStart }); }
  catch (e) { el.innerHTML = `<div class="read-body">read failed: ${e.message}</div>`; return; }
  const at = bars.at(-1);
  const asOf = at ? new Date(at.t + 5.5 * 3600e3).toISOString().slice(11, 16) : '--';
  const live = hover == null || hover >= all.length - 1;
  const cls = r.label.startsWith('bull') ? 'bull' : r.label.startsWith('bear') ? 'bear' : 'mixed';
  const col = cls === 'bull' ? 'up' : cls === 'bear' ? 'down' : 'muted';
  const meter = (v) => {
    const w = Math.abs(v) * 50;
    return `<div class="read-meter"><i class="${v < 0 ? 'neg' : ''}" style="left:${v < 0 ? 50 - w : 50}%;width:${w}%"></i></div>`;
  };
  const rows = r.components.map((c) => `
    <div class="read-row">
      <span class="read-name">${c.name.replace(/([A-Z])/g, ' $1').toLowerCase()} <span style="color:var(--muted)">x${c.weight}</span></span>
      ${meter(c.score)}
      <span class="read-detail">${c.detail}</span>
    </div>`).join('');
  el.innerHTML = `
    <div class="panel-head"><div><div class="eyebrow">Order flow</div><div class="panel-title">Tape read</div></div>
      <div class="mini-select">${live ? 'live' : `as of ${asOf}`} · ${bars.length - sessionStart} bars</div></div>
    <div class="read-body">
      <div class="read-verdict ${cls}">
        <span class="read-score" style="color:var(--${col})">${r.score >= 0 ? '+' : ''}${r.score}</span>
        <b>${r.label.toUpperCase()}</b>
        <div class="read-tally">${r.why ? r.why : `${r.agree} of ${r.components.length} components agree, ${r.disagree} disagree`}</div>
      </div>
      ${rows}
      <div class="read-note">${r.reliability}</div>
    </div>`;
}

function setSide(side) {
  if (side !== 'tape' && side !== 'read') side = 'tape';
  app.settings.side = side; app.saveSettings();
  document.querySelectorAll('.side-tabs button').forEach((b) => b.classList.toggle('on', b.dataset.side === side));
  $('#tapePanel').classList.toggle('hidden', side !== 'tape');
  $('#readPanel').classList.toggle('hidden', side !== 'read');
  if (side === 'read') updateRead(true);
}

buildControls();
setTf(TIMEFRAMES.some((t) => t.id === app.settings.tf) ? app.settings.tf : '1m');
startSymbol(INSTRUMENTS[app.settings.symbol] || /^(NSE|BSE):/.test(app.settings.symbol || '') ? app.settings.symbol : 'BTCUSDT.P');

// `flowscope.lat()` prints the feed latency table: delivery lag percentiles,
// prints behind the venue, main-thread block time, and the recent stall log.
window.flowscope = { app, chart, lat: () => app.lat.report(), verify: () => import('./dev/verify.js').then((m) => m.verify({ app, bookPanel: null })) }; // debugging + e2e verification
