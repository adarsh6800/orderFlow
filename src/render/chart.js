import { aggregateFp, delta } from '../core/bars.js';
import { volumeProfile } from '../core/analytics.js';
import { imbalanceRows, bigPlayersShown, cvdEmaCross, lowVolumeNodes, absorptionBands, exhaustionZones } from '../core/indicators.js';

const C = {
  bg: '#0a0e17', grid: 'rgba(120,140,180,0.07)', text: '#7d8aa5', textHi: '#d6deef',
  up: '#1fd18a', down: '#f0435a', upA: 'rgba(31,209,138,', downA: 'rgba(240,67,90,',
  // Candle bodies carry the order-flow reading: an ordinary bar is drawn in
  // the light shade, a bar with 3:1 diagonal imbalance in the dark one.
  upLight: '#86efc4', downLight: '#ff9aa8',
  // Footprint cells are drawn as a light cluster block, like a printed
  // footprint chart: near-white when the two sides are even, saturating
  // towards the winning side's colour.
  fpBase: '#eef1f5', fpUp: '#00b050', fpDown: '#ff2d2d',
  fpText: '#101418', fpSep: '#6b7280',
  imb: '#1d4ed8',   // a footprint figure that is 3:1 imbalanced against its diagonal
  upDark: '#0b8f5c', downDark: '#a11d33',
  axisBg: '#0d1220', border: '#1a2235', vwap: '#c084fc', poc: '#facc15', cross: 'rgba(200,210,235,0.35)',
  pane: '#0b1019',
  emaFast: '#f59e0b', emaSlow: '#a78bfa',  // CVD crossover pair
  lvn: '#22d3ee',   // low volume node: a gap in the profile, not a volume level
};
// Option positioning gets its OWN hue family, deliberately not the green and
// red the rest of this chart uses. The first version drew the call wall in
// C.down and the put wall in C.up, which made a wall pixel-identical to an
// absorption band: same red, same box, same horizontal line, and the two mean
// nothing like each other -- one is a count of open option contracts sitting
// there all day, the other is a trade that happened. Amber is the only range
// left unused on the price chart (green/red is order flow, yellow is POC,
// blue is the volume profile and VAH/VAL, purple is VWAP, cyan is LVN), so
// the whole option layer reads as one family at a glance and the two walls
// are told apart by shade, side and label rather than by hue.
const GAM = {
  call: '251,146,60',    // bright amber, above price
  put: '253,186,116',    // pale amber, below price
  flip: '232,121,249',   // magenta: the same colour the profile strip paints
                         // short gamma in, because the flip is its boundary
  pain: '148,163,184',   // slate: a neutral statistic, not a positioning read
  peak: '100,116,139',
  zone: '217,119,6',     // dim amber: the secondary strikes, same family as
                         // the walls and plainly subordinate to them
  range: '125,135,160',  // the one-sigma band, grey because it is a statistic
                         // about the day and not a level anyone is defending
};

const AXIS_W = 74, COB_W = 78, TIME_H = 22, DIV_H = 7, MONO = '"JetBrains Mono", ui-monospace, Consolas, monospace';

// Heatmap colour ramp, sampled from the reference gradient (22 stops, blended
// in between): dark slate -> blue -> sky blue -> pale -> yellow -> orange -> red.
// Thin liquidity is blue, heavier turns yellow, the heaviest red.
const RAMP = [
  [0.000, [32, 48, 56]],
  [0.048, [33, 54, 64]],
  [0.095, [24, 61, 81]],
  [0.143, [22, 68, 94]],
  [0.190, [16, 76, 109]],
  [0.238, [1, 89, 128]],
  [0.286, [0, 99, 142]],
  [0.333, [0, 111, 169]],
  [0.381, [0, 123, 185]],
  [0.429, [0, 134, 201]],
  [0.476, [23, 162, 223]],
  [0.524, [83, 190, 233]],
  [0.571, [152, 209, 238]],
  [0.619, [204, 220, 221]],
  [0.667, [223, 226, 191]],
  [0.714, [235, 238, 119]],
  [0.762, [242, 246, 65]],
  [0.810, [254, 235, 46]],
  [0.857, [255, 204, 32]],
  [0.905, [255, 147, 16]],
  [0.952, [253, 61, 3]],
  [1.000, [254, 29, 12]],
];
const LUT = (() => {
  const lut = new Uint8ClampedArray(256 * 4);
  for (let i = 0; i < 256; i++) {
    const v = i / 255;
    let j = 0; while (j < RAMP.length - 2 && v > RAMP[j + 1][0]) j++;
    const [a, ca] = RAMP[j], [b, cb] = RAMP[j + 1];
    const f = (v - a) / (b - a);
    for (let c = 0; c < 3; c++) lut[i * 4 + c] = ca[c] + (cb[c] - ca[c]) * f;
    lut[i * 4 + 3] = Math.min(240, 70 + v * 170);   // colour carries size; keep low (blue) levels visible
  }
  return lut;
})();
const LIVE_EDGE_PX = 18; // how far the current book extends past the last bar
const BIG_PLAYER_SPACING_MS = 20 * 60_000; // at most one big-player mark per this much TIME
const IMBALANCE_RATIO = 3;     // a price must trade 3x the diagonal one to be imbalanced
const BAR_STACK = 3;           // ...and this many CONSECUTIVE such rows make a stack
// Colour scale: the largest resting size on screen is the red end of the
// ramp, the smallest *normal* size (this percentile) the blue end -- the true
// minimum is usually a stray tiny order (0.001 BTC against a 7.6 BTC median),
// which pushed ordinary liquidity into yellow. Anything below stays darkest.
// Levels are placed by order of magnitude (0.1, 1, 10, 100 are equal steps):
// sizes span several, and on a straight line one big wall put 99% of the map
// in the darkest colour. CONTRAST bends the scale, HEAT shifts it up.
const BLUE_PCTL = 0.10;

function niceStep(range, target) {
  const raw = range / Math.max(1, target);
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const n = raw / mag;
  return (n < 1.5 ? 1 : n < 3 ? 2 : n < 7 ? 5 : 10) * mag;
}

// Blend two #rrggbb colours; t = 0 gives the first, 1 the second.
function mixHex(a, b, t) {
  const pa = parseInt(a.slice(1), 16), pb = parseInt(b.slice(1), 16);
  const r = Math.round(((pa >> 16) & 255) * (1 - t) + ((pb >> 16) & 255) * t);
  const g = Math.round(((pa >> 8) & 255) * (1 - t) + ((pb >> 8) & 255) * t);
  const bl = Math.round((pa & 255) * (1 - t) + (pb & 255) * t);
  return `rgb(${r},${g},${bl})`;
}

export function fmtQty(v) {
  const a = Math.abs(v);
  if (a >= 1e6) return (v / 1e6).toFixed(2) + 'M';
  if (a >= 1e4) return (v / 1e3).toFixed(1) + 'K';
  if (a >= 100) return v.toFixed(0);
  if (a >= 10) return v.toFixed(1);
  if (a === 0) return '0';
  return v.toFixed(2);
}

// Notional traded at a level. Indian quotes read in crore and lakh, which is
// what the number means to someone trading NIFTY; everything else in M / K.
export function money(v, quote) {
  const a = Math.abs(v);
  if (quote === 'INR') {
    if (a >= 1e7) return `₹${(v / 1e7).toFixed(2)}Cr`;
    if (a >= 1e5) return `₹${(v / 1e5).toFixed(2)}L`;
    return `₹${v.toFixed(0)}`;
  }
  const s = quote === 'USDT' || quote === 'USD' ? '$' : '';
  if (a >= 1e9) return `${s}${(v / 1e9).toFixed(2)}B`;
  if (a >= 1e6) return `${s}${(v / 1e6).toFixed(2)}M`;
  if (a >= 1e3) return `${s}${(v / 1e3).toFixed(1)}K`;
  return `${s}${v.toFixed(0)}`;
}

// Open interest reads in LOTS on every Indian option screen, and in lakh and
// thousand rather than millions.
export const fmtLots = (n) => (Math.abs(n) >= 1e5 ? `${(n / 1e5).toFixed(2)}L`
  : Math.abs(n) >= 1e3 ? `${(n / 1e3).toFixed(1)}k` : String(Math.round(n)));
// Gamma exposure: rupees of dealer delta per 1% move in the underlying. On an
// index this is always crore, so it is only ever shown in crore.
export const fmtCr = (v) => `₹${Math.abs(v) >= 1e9 ? (v / 1e7).toFixed(0) : (v / 1e7).toFixed(1)}Cr`;

const pad2 = (n) => String(n).padStart(2, '0');

// Iceberg sides: hidden buyer (bid) / hidden seller (ask).
const ICE_RGB = { bid: '94,234,212', ask: '253,164,175' };

// CVD control states (see cvdPressure).
const STATE_RGB = { buyers: '31,209,138', sellers: '240,67,90', absorbBuy: '245,158,11', absorbSell: '56,189,248', neutral: '125,138,165' };
const STATE_TEXT = {
  buyers: 'BUYERS IN CONTROL', sellers: 'SELLERS IN CONTROL', neutral: 'BALANCED',
  absorbBuy: 'BUYING ABSORBED (passive seller)', absorbSell: 'SELLING ABSORBED (passive buyer)',
};

export class Chart {
  constructor(canvas, app) {
    this.cv = canvas;
    this.ctx = canvas.getContext('2d');
    this.app = app; // {series, heat, book, bigTrades, settings, inst, derived}
    this.barW = 9;
    this.scrollPx = 0;
    this.manualPrice = null; // {max, min} when user has scaled price
    // Per sub-pane vertical zoom, by pane id. 1 = auto-fit to what is on
    // screen; dragging that pane's own axis multiplies its range, so the
    // delta axis scales delta and leaves price alone.
    this.paneK = {};
    this.mouse = null;
    this.drag = null;
    // A sub-pane blown up to fill the canvas, by id. Double-click a sub-pane
    // to study it on its own; the price chart and the other panes step aside.
    this.maxPane = null;
    this.heatCv = document.createElement('canvas');
    this.heatKey = '';
    this.dirty = true;
    this.frozen = null; // bars snapshot length when paused
    this.bindEvents();
    new ResizeObserver(() => this.resize()).observe(canvas.parentElement);
    this.resize();
  }

  // ---------- layout ----------
  resize() {
    const r = this.cv.parentElement.getBoundingClientRect();
    this.W = Math.max(200, r.width); this.H = Math.max(200, r.height);
    this.dpr = window.devicePixelRatio || 1;
    this.cv.width = Math.round(this.W * this.dpr); this.cv.height = Math.round(this.H * this.dpr);
    this.cv.style.width = this.W + 'px'; this.cv.style.height = this.H + 'px';
    this.heatKey = '';
    this.dirty = true;
  }

  layout() {
    const s = this.app.settings;
    // With the COB on, a column right of the price axis holds the live book.
    const plotW = this.W - AXIS_W - (s.cob ? COB_W : 0);
    const avail = this.H - TIME_H;
    const panes = [];
    const subPanes = [['delta', 'deltaH'], ['cvd', 'cvdH'], ['impactFlow', 'impactH'], ['liqTracker', 'liqH']].filter(([id]) => s[id]);
    // Maximized: that pane takes the whole plot and the main pane collapses to
    // nothing. Everything keyed off `main` then clips itself away, and the
    // time axis still sits under the pane, so scroll and zoom carry over.
    const maxed = subPanes.find(([id]) => id === this.maxPane);
    if (maxed) {
      const main = { id: 'main', y: 0, h: 0 };
      const pane = { id: maxed[0], hk: maxed[1], y: 0, h: avail };
      return { plotW, panes: [main, pane], main, timeY: avail, maxed: pane.id };
    }
    const subs = subPanes.reduce((a, [, hk]) => a + s[hk] + DIV_H, 0);
    const mainH = Math.max(120, avail - subs);
    let y = 0;
    panes.push({ id: 'main', y, h: mainH });
    y += mainH;
    for (const [id, hk] of subPanes) { panes.push({ id, hk, y: y + DIV_H, h: s[hk], div: y }); y += DIV_H + s[hk]; }
    return { plotW, panes, main: panes[0], timeY: y };
  }

  get bars() { return this.app.series.bars; }
  get lastIdx() { return (this.frozen ?? this.bars.length) - 1; }
  rightPad(plotW) { return this.app.settings.profile ? Math.min(180, plotW * 0.22) + 30 : 60; }

  xOf(i) { return this.L.plotW - this.rightPad(this.L.plotW) + this.scrollPx - (this.lastIdx - i) * this.barW; }
  idxAt(x) { return this.lastIdx - (this.L.plotW - this.rightPad(this.L.plotW) + this.scrollPx - x) / this.barW; }

  timeAtX(x) {
    const f = this.idxAt(x);
    const i = Math.floor(f + 0.5);
    if (i > this.lastIdx) return Infinity;
    if (i < 0) return -Infinity;
    const frac = f + 0.5 - i;
    const b = this.bars[i];
    return b.t + frac * (this.app.series.endOf(i) - b.t);
  }

  xOfTime(t) {
    const i = this.app.series.indexAt(t);
    if (i < 0) return null;
    const b = this.bars[i];
    const frac = Math.min(1, (t - b.t) / Math.max(1, this.app.series.endOf(i) - b.t));
    return this.xOf(i) - this.barW / 2 + frac * this.barW;
  }

  visibleRange() {
    const i0 = Math.max(0, Math.floor(this.idxAt(0)));
    const i1 = Math.min(this.lastIdx, Math.ceil(this.idxAt(this.L.plotW)));
    return [i0, i1];
  }

  priceScale(i0, i1) {
    const m = this.L.main;
    let max, min;
    if (this.manualPrice) ({ max, min } = this.manualPrice);
    else {
      max = -Infinity; min = Infinity;
      for (let i = i0; i <= i1; i++) { const b = this.bars[i]; if (b.h > max) max = b.h; if (b.l < min) min = b.l; }
      if (!isFinite(max)) { const p = this.app.lastPrice || 1; max = p * 1.001; min = p * 0.999; }
      const padP = Math.max((max - min) * 0.08, max * 0.0003);
      max += padP; min -= padP;
    }
    this.pMax = max; this.pMin = min;
    const top = m.y + 6, h = Math.max(1, m.h - 12);
    this.y = (p) => top + ((max - p) / (max - min)) * h;
    this.pAt = (y) => max - ((y - top) / h) * (max - min);
    this.pxPerPrice = h / (max - min);
  }

  // ---------- render ----------
  render() {
    const ctx = this.ctx, s = this.app.settings;
    this.L = this.layout();
    const { plotW, panes, main } = this.L;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.fillStyle = C.bg; ctx.fillRect(0, 0, this.W, this.H);
    if (!this.bars.length) { this.drawEmpty(); return; }

    const [i0, i1] = this.visibleRange();
    this.priceScale(i0, i1);
    this.i0 = i0; this.i1 = i1;

    // With a pane maximized the price chart has no height, so skip it all:
    // the heatmap in particular cannot build a zero-row bitmap.
    if (!this.L.maxed) {
      ctx.save();
      ctx.beginPath(); ctx.rect(0, main.y, plotW, main.h); ctx.clip();
      this.drawGrid(main);
      if (s.heatmap) this.drawHeatmap(main);
      this.drawSessionBreaks(main);
      if (s.gammaProfile) this.drawGammaProfile();
      if (s.gammaRange) this.drawGammaRange();
      if (s.gammaZones) this.drawGammaZones();
      if (s.gammaLevels) this.drawGammaLevels();
      if (s.wallScore) this.drawSpoofs();
      if (s.walls) this.drawWalls();
      if (s.iceberg) this.drawIcebergs();
      if (s.prevSession) this.drawPrevSession();
      if (s.impactZones || s.brokenZones) this.drawZones(i0, i1);
      if (s.stacked) this.drawStacked(i0, i1);
      if (s.vwap) this.drawVwap(i0, i1);
      if (s.cvdLine) this.drawCvdLine(main, i0, i1);
      if (s.rollingPoc) this.drawRollingPoc(i0, i1);
      if (s.candles !== false) this.drawBars(i0, i1);
      if (s.structure) this.drawStructure(i0, i1);
      if (s.cvdSignal) this.drawDivergences(i0, i1);
      if (s.priceImpact) this.drawPriceImpacts();
      if (s.clusters) this.drawClusters();
      if (s.absorption) this.drawAbsorptions(i0, i1);
      if (s.deltaAbsorb || s.deltaExhaust) this.drawDeltaEvents(i0, i1);
      if (s.climax) this.drawClimax(i0, i1);
      if (s.bubbles) this.drawBubbles();
      if (s.profile) this.drawProfile(i0, i1);
      if (s.rangeTool) this.drawRange(main);
      if (s.absorbBands) this.drawAbsorptionBands(i0, i1);
      if (s.exhaustZones) this.drawExhaustionZones(i0, i1);
      if (s.bigPlayers) this.drawBigPlayers(i0, i1);
      if (s.gammaLevels) this.drawGammaTags();
      if (s.iceberg) this.drawIcebergTags(); // on top of candles and profile
      this.drawLastPrice();
      ctx.restore();
    }

    for (const p of panes) {
      if (p.id === 'delta') this.drawDelta(p, i0, i1);
      if (p.id === 'cvd') this.drawCvd(p, i0, i1);
      if (p.id === 'impactFlow') this.drawImpactFlow(p, i0, i1);
      if (p.id === 'liqTracker') this.drawLiquidity(p, i0, i1);
      if (p.div != null) this.drawDivider(p.div);
    }
    if (!this.L.maxed) {
      this.drawPriceAxis(main);
      if (s.cob) this.drawCob(main);
    }
    this.drawTimeAxis();
    if (!this.L.maxed) this.drawLegend();
    // After the legend, not before it: the legend is drawn outside the clip
    // at the very end, so a panel painted earlier had its own text written
    // over by the notes.
    if (!this.L.maxed && s.gammaHud) this.drawGammaHud();
    if (s.crosshair) this.drawCrosshair();
  }

  drawEmpty() {
    const ctx = this.ctx;
    ctx.fillStyle = C.text; ctx.font = `13px ${MONO}`; ctx.textAlign = 'center';
    ctx.fillText('Loading market data…', this.W / 2, this.H / 2);
    ctx.textAlign = 'left';
  }

  drawGrid(main) {
    const ctx = this.ctx;
    ctx.strokeStyle = C.grid; ctx.lineWidth = 1;
    const st = niceStep(this.pMax - this.pMin, main.h / 70);
    ctx.beginPath();
    for (let p = Math.ceil(this.pMin / st) * st; p <= this.pMax; p += st) {
      const y = Math.round(this.y(p)) + 0.5; ctx.moveTo(0, y); ctx.lineTo(this.L.plotW, y);
    }
    for (const x of this.timeTicks().map((t) => t.x)) { ctx.moveTo(Math.round(x) + 0.5, main.y); ctx.lineTo(Math.round(x) + 0.5, main.y + main.h); }
    ctx.stroke();
  }

  drawHeatmap(main) {
    const heat = this.app.heat;
    if (!heat.snaps.length) return;
    const plotW = this.L.plotW;
    const scale = 2; // render at half resolution then upscale
    const cw = Math.ceil(plotW / scale), ch = Math.ceil(main.h / scale);
    const s = this.app.settings;
    const key = [cw, ch, heat.snaps.length, heat.snaps[heat.snaps.length - 1].t, this.pMax, this.pMin, this.barW, this.scrollPx, this.bars.length, this.lastIdx, s.heatGain, s.heatContrast, s.heatThick].join('|');
    if (key !== this.heatKey) {
      this.heatKey = key;
      this.heatCv.width = cw; this.heatCv.height = ch;
      const hctx = this.heatCv.getContext('2d');
      const img = hctx.createImageData(cw, ch);
      const d = img.data;
      const step = heat.step;
      // Contrast is the curve's exponent: above 1 thin levels fade and walls
      // stand out; below 1 thin levels are lifted into view.
      const gamma = s.heatContrast || 1.6;
      const thick = s.heatThick !== false;
      const liveX = this.xOf(this.lastIdx) + this.barW / 2;
      const last = heat.snaps.length - 1;
      // Every price level fills its own height (Bookmap-style continuous map):
      // one bucket may cover several pixel rows when zoomed in, or several
      // buckets share a row when zoomed out (then the largest wins).
      // Adjacent price buckets are combined into rows of the COB's size, so
      // a cluster of thin lines reads as one solid band, zooming in splits it
      // and zooming out merges it -- and each band sits beside its COB row.
      const gp = Math.max(step, Math.ceil(this.rowGroup() / step - 1e-9) * step);
      const f = Math.max(1, Math.round(gp / step));
      const gLo = Math.floor(this.pMin / gp), gHi = Math.ceil(this.pMax / gp), nG = gHi - gLo + 1;
      // rowEdge[j] = pixel row of price (gLo + j) * gp, i.e. row j's lower
      // edge; its upper edge is rowEdge[j + 1] (higher price = smaller row).
      const rowEdge = new Int32Array(nG + 1);
      for (let j = 0; j < rowEdge.length; j++) rowEdge[j] = Math.round((this.y((gLo + j) * gp) - main.y) / scale);

      // Pass 1: which snapshot each column shows, and its combined rows.
      const colSi = new Int32Array(cw).fill(-1);
      const seen = new Set();
      for (let cx = 0; cx < cw; cx++) {
        const x = (cx + 0.5) * scale;
        if (x > liveX + LIVE_EDGE_PX) break;
        let si;
        if (x >= liveX) si = last;
        else { const t = this.timeAtX(x); si = t === -Infinity ? -1 : heat.indexAt(t); }
        colSi[cx] = si;
        if (si >= 0) seen.add(si);
      }
      const rowsOf = new Map();
      for (const si of seen) {
        const snap = heat.snaps[si], rows = new Float32Array(nG);
        const kFrom = Math.max(snap.lo, gLo * f), kTo = Math.min(snap.lo + snap.sizes.length - 1, (gHi + 1) * f - 1);
        for (let k = kFrom; k <= kTo; k++) {
          const q = snap.sizes[k - snap.lo];
          if (q > 0) rows[Math.floor(k / f) - gLo] += q;
        }
        rowsOf.set(si, rows);
      }
      // The smallest and largest row size on screen set the two ends of the
      // colour ramp, whatever the zoom, timeframe or instrument.
      let qMin = Infinity, qMax = 0;
      for (const rows of rowsOf.values()) for (const q of rows) if (q > 0) { if (q < qMin) qMin = q; if (q > qMax) qMax = q; }
      let qLow = qMin;
      if (qMax > 0 && qMax > qMin) {
        // BLUE_PCTL of the sizes on screen, from a log-binned histogram: one
        // pass instead of sorting every value per redraw.
        const l0 = Math.log(qMin), bw = (Math.log(qMax) - l0) / 256, bins = new Uint32Array(256);
        let total = 0;
        for (const rows of rowsOf.values()) for (const q of rows) if (q > 0) { bins[Math.min(255, Math.floor((Math.log(q) - l0) / bw))]++; total++; }
        let acc = 0, bi = 0;
        while (bi < 255 && acc + bins[bi] < total * BLUE_PCTL) acc += bins[bi++];
        qLow = Math.exp(l0 + bi * bw);
      }
      this.heatRange = qMax > 0 ? { blueEnd: qLow, redEnd: qMax, smallest: qMin, rowPrice: gp } : null;
      if (qMax > 0) {
        const lMin = Math.log(qLow), lSpan = Math.log(qMax) - lMin || 1, lGain = Math.log(s.heatGain || 1);

        // Pass 2: paint each combined row as a band.
        let prevSi = -2, col = null;
        for (let cx = 0; cx < cw; cx++) {
          const si = colSi[cx];
          if (si < 0) continue;
          if (si !== prevSi) {
            prevSi = si;
            const rows = rowsOf.get(si);
            col = new Uint8Array(ch);
            for (let G = 0; G < nG; G++) {
              const q = rows[G];
              if (!(q > 0)) continue;
              // Position between the smallest (blue) and largest (red) row,
              // by order of magnitude; every non-empty row prints.
              const v = Math.max(0, (Math.log(q) - lMin + lGain) / lSpan);
              const level = Math.max(1, Math.min(255, Math.round(Math.pow(Math.min(1, v), gamma) * 255)));
              const r0 = rowEdge[G + 1], r1 = Math.max(r0 + 1, rowEdge[G]);
              let a = r0, b = r1;
              if (thick) {
                // The heaviest rows fill their band, the lightest half of it,
                // centred: size still shows, neighbours never merge.
                const h = Math.max(1, Math.round((r1 - r0) * (0.5 + 0.5 * (level / 255))));
                a = Math.round((r0 + r1 - h) / 2); b = a + h;
              }
              for (let r = a; r < b; r++) if (r >= 0 && r < ch && level > col[r]) col[r] = level;
            }
          }
          for (let cy = 0; cy < ch; cy++) {
            const v = col[cy]; if (!v) continue;
            const o = (cy * cw + cx) * 4, l = v * 4;
            d[o] = LUT[l]; d[o + 1] = LUT[l + 1]; d[o + 2] = LUT[l + 2]; d[o + 3] = LUT[l + 3];
          }
        }
      }
      hctx.putImageData(img, 0, 0);
    }
    const ctx = this.ctx;
    ctx.imageSmoothingEnabled = false;
    ctx.globalAlpha = this.app.settings.heatOpacity ?? 0.85;
    ctx.drawImage(this.heatCv, 0, main.y, cw * scale, ch * scale);
    ctx.globalAlpha = 1;
  }

  drawWalls() {
    const ctx = this.ctx, plotW = this.L.plotW, scored = this.app.settings.wallScore;
    const walls = (scored ? this.app.derived.trackedWalls : this.app.derived.walls) || [];
    const g = this.app.derived.wallGroup;
    ctx.font = `10px ${MONO}`;
    for (const w of walls) {
      if (scored) {
        // Tracked wall: band starts at birth; label carries grade and age.
        const lo = w.side === 'bid' ? w.price : w.price - g;
        const x0 = Math.max(0, this.xOfTime(w.born) ?? 0);
        const yT = this.y(lo + g), yB = this.y(lo), h = Math.max(3, yB - yT);
        const col = w.side === 'bid' ? '31,209,138' : '240,67,90';
        const a = { A: 0.3, B: 0.22, C: 0.14, D: 0.08 }[w.grade] ?? 0.1;
        ctx.fillStyle = `rgba(${col},${a})`; ctx.fillRect(x0, yT, plotW - x0, h);
        ctx.fillStyle = `rgb(${col})`;
        const age = Math.round((Date.now() - w.born) / 60000);
        ctx.fillText(`${w.side === 'bid' ? 'BID' : 'ASK'} WALL ${w.grade} · ${fmtQty(w.qty)} · ${age}m`, x0 + 6, yT - 3);
        continue;
      }
      const y0 = this.y(w.price + (w.side === 'ask' ? 0 : g)), y1 = this.y(w.price - (w.side === 'ask' ? g : 0));
      const top = Math.min(y0, y1), h = Math.max(3, Math.abs(y1 - y0));
      ctx.fillStyle = w.side === 'bid' ? 'rgba(31,209,138,0.10)' : 'rgba(240,67,90,0.10)';
      ctx.fillRect(0, top, plotW, h);
      ctx.strokeStyle = w.side === 'bid' ? 'rgba(31,209,138,0.55)' : 'rgba(240,67,90,0.55)';
      ctx.setLineDash([2, 4]); ctx.beginPath(); ctx.moveTo(0, top + h / 2); ctx.lineTo(plotW, top + h / 2); ctx.stroke(); ctx.setLineDash([]);
      ctx.fillStyle = w.side === 'bid' ? C.up : C.down;
      ctx.fillText(`${w.side === 'bid' ? 'BID WALL' : 'ASK WALL'} ${fmtQty(w.qty)} @ ${w.price.toFixed(this.app.inst.priceDp)}`, 8, top - 3);
    }
  }

  // Icebergs, layer 1 (behind candles): a line at the level. Active icebergs
  // run to the right edge like a live price level; ended ones stop where
  // they ended. Labels are drawn separately on the right (drawIcebergTags).
  drawIcebergs() {
    const ctx = this.ctx, ice = this.app.icebergs?.events || [], plotW = this.L.plotW;
    for (const e of ice) {
      const active = e.state === 'active';
      const x0 = Math.max(0, this.xOfTime(e.t0) ?? 0);
      const x1 = active ? plotW : (this.xOfTime(e.ended ?? e.t1) ?? plotW);
      if (x1 < 0 || x0 > plotW) continue;
      const y = Math.round(this.y(e.price)) + 0.5;
      if (y < this.L.main.y || y > this.L.main.y + this.L.main.h) continue;
      const col = ICE_RGB[e.side];
      ctx.strokeStyle = `rgba(${col},${active ? 0.9 : 0.45})`; ctx.lineWidth = active ? 2 : 1;
      ctx.setLineDash(active ? [] : [4, 3]);
      ctx.beginPath(); ctx.moveTo(x0, y); ctx.lineTo(Math.max(x0 + 4, x1), y); ctx.stroke();
      ctx.setLineDash([]); ctx.lineWidth = 1;
      // Diamond where it was first hit.
      ctx.fillStyle = `rgba(${col},${active ? 1 : 0.55})`;
      ctx.beginPath(); ctx.moveTo(x0, y - 4); ctx.lineTo(x0 + 4, y); ctx.lineTo(x0, y + 4); ctx.lineTo(x0 - 4, y); ctx.closePath(); ctx.fill();
    }
  }

  // Icebergs, layer 2 (on top of everything): one tag per iceberg stacked at
  // the right edge of the chart, never overlapping, with a leader line to its
  // level when it had to be shifted. Active ones plus those ended in the last
  // 15 minutes, nearest to price first, at most 8.
  drawIcebergTags() {
    const ctx = this.ctx, plotW = this.L.plotW, main = this.L.main, dp = this.app.inst.priceDp;
    const now = Date.now(), last = this.bars[this.lastIdx]?.c ?? 0;
    const items = (this.app.icebergs?.events || [])
      .filter((e) => e.state === 'active' || now - (e.ended ?? e.t1) < 15 * 60_000)
      .map((e) => ({ e, y: this.y(e.price) }))
      .filter(({ y }) => y >= main.y + 8 && y <= main.y + main.h - 8)
      .sort((a, b) => Math.abs(a.e.price - last) - Math.abs(b.e.price - last))
      .slice(0, 8)
      .sort((a, b) => a.y - b.y);
    if (!items.length) return;
    // The profile occupies a strip on the right; labels end before it starts.
    const rightEdge = plotW - (this.app.settings.profile ? Math.min(180, plotW * 0.22) + 10 : 4);
    ctx.font = `600 10px ${MONO}`;
    const H = 16, GAP = 2;
    // Stack top-down, then pull back up if the stack ran off the bottom.
    let cursor = -Infinity;
    for (const it of items) { it.ty = Math.max(it.y - H / 2, cursor); cursor = it.ty + H + GAP; }
    const overflow = cursor - (main.y + main.h);
    if (overflow > 0) for (const it of items) it.ty -= overflow;
    for (const { e, y, ty } of items) {
      const active = e.state === 'active', col = ICE_RGB[e.side];
      const ratio = e.peak > 0 ? ` ×${(e.executed / e.peak).toFixed(1)}` : '';
      const text = `ICE ${e.side === 'bid' ? 'BID' : 'ASK'} ${e.price.toFixed(dp)} · ${fmtQty(e.executed)} (${fmtQty(e.hidden)} hidden)${ratio} · ${e.refills}↻${active ? '' : ` · ${e.state}`}`;
      // Stop short of the profile: these used to be flush with the right edge
      // and sat straight on top of the delta profile's bars.
      const w = ctx.measureText(text).width + 12, x = rightEdge - w;
      if (Math.abs(ty + H / 2 - y) > 1) { // shifted: leader line back to the level
        ctx.strokeStyle = `rgba(${col},0.6)`;
        ctx.beginPath(); ctx.moveTo(x, ty + H / 2); ctx.lineTo(x - 10, y); ctx.lineTo(x - 18, y); ctx.stroke();
      }
      ctx.fillStyle = 'rgba(10,14,23,0.92)'; ctx.fillRect(x, ty, w, H);
      ctx.strokeStyle = `rgba(${col},${active ? 0.95 : 0.45})`; ctx.strokeRect(x + 0.5, ty + 0.5, w - 1, H - 1);
      ctx.fillStyle = `rgba(${col},${active ? 1 : 0.6})`; ctx.fillRect(x, ty, 3, H); // side stripe
      ctx.fillText(text, x + 7, ty + 11.5);
    }
  }

  // Price leg of each CVD divergence: price made a new extreme that CVD did not confirm.
  drawDivergences(i0, i1) {
    const ctx = this.ctx;
    for (const dv of this.app.derived.divergences || []) {
      if (dv.to < i0 || dv.from > i1) continue;
      const bull = dv.type === 'bullish', col = bull ? C.up : C.down;
      const x0 = this.xOf(dv.from), x1 = this.xOf(dv.to), off = bull ? 8 : -8;
      ctx.strokeStyle = col; ctx.lineWidth = 1.5; ctx.setLineDash([4, 3]);
      ctx.beginPath(); ctx.moveTo(x0, this.y(dv.p0) - off); ctx.lineTo(x1, this.y(dv.p1) - off); ctx.stroke();
      ctx.setLineDash([]); ctx.lineWidth = 1;
      ctx.font = `600 9.5px ${MONO}`; ctx.fillStyle = col; ctx.textAlign = 'center';
      ctx.fillText(bull ? 'BULL DIV · selling fading' : 'BEAR DIV · buying fading', x1, this.y(dv.p1) + (bull ? 22 : -16));
      ctx.textAlign = 'left';
    }
  }

  // Session boundaries (instrument session day): VWAP, session CVD and developing POC restart here.
  drawSessionBreaks(main) {
    const ctx = this.ctx;
    for (const i of this.app.derived.sessionStarts || []) {
      if (i < this.i0 || i > this.i1) continue;
      const x = Math.round(this.xOf(i) - this.barW / 2) + 0.5;
      ctx.strokeStyle = 'rgba(148,163,184,0.4)'; ctx.setLineDash([2, 4]);
      ctx.beginPath(); ctx.moveTo(x, main.y); ctx.lineTo(x, main.y + main.h); ctx.stroke(); ctx.setLineDash([]);
      ctx.font = `600 9.5px ${MONO}`; ctx.fillStyle = '#94a3b8';
      ctx.fillText(`NEW SESSION · ${this.app.inst.session.label}`, x + 5, main.y + 34);
    }
  }

  // Horizontal band from bar i0 to bar i1 (or the live edge) with a label.
  band(iFrom, iTo, lo, hi, fill, stroke, label, labelCol, sub) {
    const ctx = this.ctx;
    const x0 = this.xOf(iFrom) - this.barW / 2;
    const x1 = iTo == null ? this.L.plotW : this.xOf(iTo) + this.barW / 2;
    if (x1 < 0 || x0 > this.L.plotW) return;
    const yT = this.y(hi), yB = this.y(lo), h = Math.max(2, yB - yT);
    ctx.fillStyle = fill; ctx.fillRect(x0, yT, x1 - x0, h);
    if (stroke) { ctx.strokeStyle = stroke; ctx.strokeRect(x0 + 0.5, yT + 0.5, x1 - x0 - 1, h - 1); }
    if (label) {
      const x = Math.max(4, x0 + 4);
      // A second line sits under the first, so the pair reads as one tag and
      // the band's own top edge is not crossed by text.
      ctx.font = `600 9.5px ${MONO}`; ctx.fillStyle = labelCol || stroke;
      ctx.fillText(label, x, sub ? yT - 14 : yT - 3);
      if (sub) { ctx.font = `9px ${MONO}`; ctx.fillStyle = C.text; ctx.fillText(sub, x, yT - 4); }
    }
  }

  drawZones(i0, i1) {
    const s = this.app.settings, zones = this.app.derived.zones || [];
    for (const z of zones) {
      if (z.i > i1) continue;
      const sup = z.role === 'support';
      if (z.state === 'broken') {
        if (!s.brokenZones || (z.broken ?? 0) < i0) continue;
        // lost support is bearish (red), broken resistance bullish (green)
        this.band(z.i, z.broken, z.lo, z.hi, sup ? 'rgba(240,67,90,0.08)' : 'rgba(31,209,138,0.08)',
          sup ? 'rgba(240,67,90,0.45)' : 'rgba(31,209,138,0.45)', `${sup ? 'LOST SUPPORT' : 'BROKEN RESISTANCE'} ✕`);
        continue;
      }
      if (!s.impactZones || z.state === 'expired') continue;
      const weak = z.state === 'weakening';
      const a = weak ? 0.07 : 0.14;
      this.band(z.i, null, z.lo, z.hi,
        sup ? `rgba(31,209,138,${a})` : `rgba(240,67,90,${a})`,
        sup ? `rgba(31,209,138,${weak ? 0.35 : 0.7})` : `rgba(240,67,90,${weak ? 0.35 : 0.7})`,
        `${sup ? 'SUPPORT' : 'RESISTANCE'} ${z.grade} (${z.strength})${z.defenses ? ` · held ${z.defenses}×` : ''}${weak ? ' · weakening' : ''}`);
    }
  }

  drawStacked(i0, i1) {
    for (const st of this.app.derived.stacked || []) {
      if (st.i > i1 || (st.end != null && st.end < i0)) continue;
      const buy = st.side > 0;
      this.band(st.i, st.end, st.lo, st.hi,
        buy ? 'rgba(61,252,170,0.10)' : 'rgba(255,107,128,0.10)', buy ? 'rgba(61,252,170,0.55)' : 'rgba(255,107,128,0.55)',
        `${buy ? 'BUY' : 'SELL'} STACK ×${st.rows}`);
    }
  }

  hline(price, col, label, dash = [5, 4]) {
    const ctx = this.ctx, y = this.y(price);
    if (y < this.L.main.y || y > this.L.main.y + this.L.main.h) return;
    ctx.strokeStyle = col; ctx.setLineDash(dash); ctx.globalAlpha = 0.75;
    ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(this.L.plotW, y); ctx.stroke();
    ctx.setLineDash([]); ctx.globalAlpha = 1;
    ctx.font = `600 9.5px ${MONO}`; ctx.fillStyle = col;
    ctx.fillText(`${label} ${price.toFixed(this.app.inst.priceDp)}`, 6, y - 3);
  }

  drawPrevSession() {
    const p = this.app.derived.prevSession; if (!p) return;
    this.hline(p.poc, '#fbbf24', 'PVPOC', [6, 3]);
    this.hline(p.vah, '#93c5fd', 'PVAH');
    this.hline(p.val, '#93c5fd', 'PVAL');
    this.hline(p.vwap, '#d8b4fe', 'PVWAP', [2, 3]);
  }

  // Step line through a per-bar series.
  stepLine(arr, i0, i1, col, width = 1.4) {
    const ctx = this.ctx; if (!arr) return;
    ctx.strokeStyle = col; ctx.lineWidth = width; ctx.beginPath();
    const breaks = new Set(this.app.derived.sessionStarts || []); // session values restart: don't join them
    let started = false;
    for (let i = i0; i <= i1; i++) {
      const v = arr[i]; if (!isFinite(v) || breaks.has(i)) started = false;
      if (!isFinite(v)) continue;
      const x0 = this.xOf(i) - this.barW / 2, x1 = this.xOf(i) + this.barW / 2, y = this.y(v);
      if (started) ctx.lineTo(x0, y); else ctx.moveTo(x0, y);
      ctx.lineTo(x1, y); started = true;
    }
    ctx.stroke(); ctx.lineWidth = 1;
  }

  drawRollingPoc(i0, i1) {
    this.stepLine(this.app.derived.rollingPoc, i0, i1, 'rgba(250,204,21,0.85)');
  }

  drawStructure(i0, i1) {
    const ms = this.app.derived.structure; if (!ms) return;
    const ctx = this.ctx;
    ctx.strokeStyle = 'rgba(203,213,225,0.45)'; ctx.lineWidth = 1; ctx.beginPath();
    let started = false;
    for (const p of ms.zig) {
      if (p.i < i0 - 50 || p.i > i1 + 50) continue;
      const x = this.xOf(p.i), y = this.y(p.price);
      started ? ctx.lineTo(x, y) : ctx.moveTo(x, y); started = true;
    }
    ctx.stroke();
    ctx.font = `600 9.5px ${MONO}`; ctx.textAlign = 'center';
    for (const p of ms.pivots) {
      if (p.i < i0 || p.i > i1 || p.label.length < 2) continue;
      const up = p.label === 'HH' || p.label === 'HL';
      ctx.fillStyle = up ? C.up : C.down;
      ctx.fillText(p.label, this.xOf(p.i), p.kind === 'H' ? this.y(p.price) - 6 : this.y(p.price) + 14);
    }
    for (const e of ms.events) {
      if (e.i < i0 || e.from > i1) continue;
      const y = this.y(e.price), x0 = this.xOf(e.from), x1 = this.xOf(e.i);
      const col = e.dir > 0 ? C.up : C.down;
      ctx.strokeStyle = col; ctx.setLineDash([3, 3]);
      ctx.beginPath(); ctx.moveTo(x0, y); ctx.lineTo(x1, y); ctx.stroke(); ctx.setLineDash([]);
      ctx.fillStyle = col; ctx.fillText(e.type, (x0 + x1) / 2, y + (e.dir > 0 ? -4 : 12));
    }
    ctx.textAlign = 'left';
  }

  arrow(x, y0, y1, col, w) {
    const ctx = this.ctx, dir = y1 < y0 ? -1 : 1, hs = Math.min(7, Math.abs(y1 - y0) / 2 + 3);
    ctx.strokeStyle = ctx.fillStyle = col; ctx.lineWidth = w;
    ctx.beginPath(); ctx.moveTo(x, y0); ctx.lineTo(x, y1 - dir * hs); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(x, y1); ctx.lineTo(x - hs * 0.7, y1 - dir * hs); ctx.lineTo(x + hs * 0.7, y1 - dir * hs); ctx.closePath(); ctx.fill();
    ctx.lineWidth = 1;
  }

  drawPriceImpacts() {
    const t0 = this.bars[this.i0]?.t ?? 0;
    for (const im of this.app.derived.priceImpacts || []) {
      if (im.t < t0) continue;
      const x = this.xOfTime(im.t); if (x == null || x > this.L.plotW) continue;
      const w = Math.min(4, 1 + Math.sqrt(im.vol / (this.app.settings.big || 1)));
      this.arrow(x, this.y(im.from), this.y(im.to), im.side > 0 ? 'rgba(61,252,170,0.9)' : 'rgba(255,107,128,0.9)', w);
    }
  }

  drawClusters() {
    const ctx = this.ctx;
    for (const c of this.app.derived.clusters || []) {
      const x = this.xOfTime(c.t); if (x == null) continue;
      const y = this.y(c.price), r = 16 + c.count * 4;
      const g = ctx.createRadialGradient(x, y, 0, x, y, r);
      const rgb = c.side > 0 ? '61,252,170' : c.side < 0 ? '255,107,128' : '250,204,21';
      g.addColorStop(0, `rgba(${rgb},0.35)`); g.addColorStop(1, `rgba(${rgb},0)`);
      ctx.fillStyle = g; ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
    }
  }

  drawAbsorptions(i0, i1) {
    const ctx = this.ctx;
    ctx.font = `600 9px ${MONO}`; ctx.textAlign = 'center';
    for (const a of this.app.derived.absorptions || []) {
      if (a.i < i0 || a.i > i1) continue;
      const x = this.xOf(a.i), y = a.side > 0 ? this.y(a.price) + 13 : this.y(a.price) - 13;
      const col = a.side > 0 ? C.up : C.down;
      ctx.fillStyle = 'rgba(10,14,23,0.85)'; ctx.strokeStyle = col; ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.arc(x, y, 9, 0, Math.PI * 2); ctx.fill(); ctx.stroke(); ctx.lineWidth = 1;
      ctx.fillStyle = col; ctx.fillText(Math.round(a.vol), x, y + 3);
    }
    ctx.textAlign = 'left';
  }

  // Delta absorption and exhaustion, both drawn against the candle they
  // belong to and coloured by the side they favour, not by the aggressor:
  // these are marks you would trade with, not with the flow that failed.
  drawDeltaEvents(i0, i1) {
    const ctx = this.ctx, s = this.app.settings;
    for (const e of this.app.derived.deltaEvents || []) {
      if (e.i < i0 || e.i > i1) continue;
      if (e.kind === 'absorption' ? !s.deltaAbsorb : !s.deltaExhaust) continue;
      const x = this.xOf(e.i), col = e.side > 0 ? C.up : C.down;
      const w = Math.max(4, Math.min(this.barW * 0.45, 11));
      if (e.kind === 'absorption') {
        // A lid on the high, or a floor under the low: the wall the
        // aggression ran into, with its ends turned towards the bar.
        const y = Math.round(this.y(e.price)) + (e.side > 0 ? 3.5 : -3.5);
        const tick = e.side > 0 ? -3 : 3;
        ctx.strokeStyle = col; ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(x - w, y + tick); ctx.lineTo(x - w, y); ctx.lineTo(x + w, y); ctx.lineTo(x + w, y + tick);
        ctx.stroke(); ctx.lineWidth = 1;
      } else {
        // Hollow triangle pointing the way the move is running out of fuel.
        // The volume climax diamond is filled, so hollow reads as the softer
        // of the two without needing a second colour.
        const y = this.y(e.price) + (e.side > 0 ? 11 : -11), r = 5.5;
        ctx.strokeStyle = col; ctx.fillStyle = C.bg; ctx.lineWidth = 1.5;
        ctx.beginPath();
        if (e.side > 0) { ctx.moveTo(x, y - r); ctx.lineTo(x + r, y + r); ctx.lineTo(x - r, y + r); }
        else { ctx.moveTo(x, y + r); ctx.lineTo(x + r, y - r); ctx.lineTo(x - r, y - r); }
        ctx.closePath(); ctx.fill(); ctx.stroke(); ctx.lineWidth = 1;
      }
    }
  }

  drawClimax(i0, i1) {
    const ctx = this.ctx;
    for (const c of this.app.derived.climax || []) {
      if (c.i < i0 || c.i > i1) continue;
      const b = this.bars[c.i], x = this.xOf(c.i);
      const y = c.extreme === 'high' ? this.y(b.h) - 12 : this.y(b.l) + 12, s = 6;
      ctx.fillStyle = '#f59e0b'; ctx.strokeStyle = '#fff7ed';
      ctx.beginPath(); ctx.moveTo(x, y - s); ctx.lineTo(x + s, y); ctx.lineTo(x, y + s); ctx.lineTo(x - s, y); ctx.closePath();
      ctx.fill(); ctx.stroke();
    }
  }

  // Walls that vanished as price approached them (pulled, spoof-like).
  drawSpoofs() {
    const ctx = this.ctx, g = this.app.derived.wallGroup || 1;
    for (const w of this.app.derived.spoofs || []) {
      const x0 = this.xOfTime(w.born) ?? 0, x1 = this.xOfTime(w.ended) ?? this.L.plotW;
      const lo = w.side === 'bid' ? w.price : w.price - g;
      const yT = this.y(lo + g), yB = this.y(lo);
      ctx.fillStyle = 'rgba(245,158,11,0.10)'; ctx.fillRect(x0, yT, Math.max(2, x1 - x0), Math.max(2, yB - yT));
      ctx.strokeStyle = 'rgba(245,158,11,0.6)'; ctx.setLineDash([2, 2]);
      ctx.strokeRect(x0 + 0.5, yT + 0.5, Math.max(2, x1 - x0) - 1, Math.max(2, yB - yT) - 1); ctx.setLineDash([]);
      ctx.font = `9px ${MONO}`; ctx.fillStyle = '#f59e0b'; ctx.fillText(`PULLED ${fmtQty(w.maxQty)}`, x1 + 3, yB);
    }
  }

  // Liquidity tracker: weighted resting bid (green) vs ask (red) across the
  // whole recorded depth, with their imbalance as a line through the middle.
  drawLiquidity(p, i0, i1) {
    const ctx = this.ctx, plotW = this.L.plotW, lt = this.app.derived.liquidity;
    ctx.fillStyle = C.pane; ctx.fillRect(0, p.y, this.W, p.h);
    if (!lt) return;
    let max = 1e-9;
    for (let i = i0; i <= i1; i++) { const v = lt[i]; if (v) max = Math.max(max, v.bid, v.ask); }
    max *= this.scaleOf(p.id);
    const y = (v) => p.y + p.h - 4 - (v / max) * (p.h - 12);
    ctx.save(); ctx.beginPath(); ctx.rect(0, p.y, plotW, p.h); ctx.clip();
    for (const [side, col, fill] of [['bid', C.up, 'rgba(31,209,138,0.20)'], ['ask', C.down, 'rgba(240,67,90,0.20)']]) {
      const path = new Path2D();
      let started = false, firstX = 0, lastX = 0;
      for (let i = i0; i <= i1; i++) {
        const v = lt[i]; if (!v) { started = false; continue; }
        const x = this.xOf(i);
        if (!started) { path.moveTo(x, y(v[side])); firstX = x; started = true; } else path.lineTo(x, y(v[side]));
        lastX = x;
      }
      if (!started) continue;
      const area = new Path2D(path);
      area.lineTo(lastX, p.y + p.h); area.lineTo(firstX, p.y + p.h); area.closePath();
      ctx.fillStyle = fill; ctx.fill(area);
      ctx.strokeStyle = col; ctx.lineWidth = 1.4; ctx.stroke(path); ctx.lineWidth = 1;
    }
    // Imbalance: (bid - ask) / (bid + ask), zero in the middle of the pane.
    const mid = p.y + p.h / 2;
    ctx.strokeStyle = 'rgba(226,232,240,0.75)'; ctx.setLineDash([]); ctx.beginPath();
    let on = false;
    for (let i = i0; i <= i1; i++) {
      const v = lt[i]; if (!v) { on = false; continue; }
      const imb = (v.bid - v.ask) / (v.bid + v.ask || 1);
      const yy = mid - imb * (p.h / 2 - 6), x = this.xOf(i);
      on ? ctx.lineTo(x, yy) : ctx.moveTo(x, yy); on = true;
    }
    ctx.stroke();
    ctx.restore();
    this.paneAxis(p, [max, 0]);
    const hv = this.hoverIdx() ?? this.lastIdx, v = lt[hv];
    if (v) {
      const imb = ((v.bid - v.ask) / (v.bid + v.ask || 1)) * 100;
      this.paneTitle(p, 'LIQUIDITY', `bid ${fmtQty(v.bid)} · ask ${fmtQty(v.ask)} · ${imb >= 0 ? '+' : ''}${imb.toFixed(0)}%`, imb >= 0 ? C.up : C.down);
    } else this.paneTitle(p, 'LIQUIDITY', 'recording…', C.text);
  }

  drawImpactFlow(p, i0, i1) {
    const ctx = this.ctx, plotW = this.L.plotW, f = this.app.derived.impactFlow;
    ctx.fillStyle = C.pane; ctx.fillRect(0, p.y, this.W, p.h);
    if (!f) return;
    let m = 1e-9;
    for (let i = i0; i <= i1; i++) m = Math.max(m, f.buy[i] || 0, f.sell[i] || 0);
    m *= this.scaleOf(p.id);
    const mid = p.y + p.h / 2, sc = (p.h / 2 - 4) / m, w = Math.max(1, Math.floor(this.barW * 0.72));
    ctx.save(); ctx.beginPath(); ctx.rect(0, p.y, plotW, p.h); ctx.clip();
    for (let i = i0; i <= i1; i++) {
      const x = Math.round(this.xOf(i) - w / 2);
      if (f.buy[i]) { ctx.fillStyle = C.up; ctx.fillRect(x, mid - f.buy[i] * sc, w, f.buy[i] * sc); }
      if (f.sell[i]) { ctx.fillStyle = C.down; ctx.fillRect(x, mid, w, f.sell[i] * sc); }
    }
    ctx.restore();
    this.paneAxis(p, [m, 0, -m]);
    const hv = this.hoverIdx() ?? this.lastIdx;
    const net = (f.buy[hv] || 0) - (f.sell[hv] || 0);
    this.paneTitle(p, 'IMPACT FLOW', fmtQty(net), net >= 0 ? C.up : C.down);
  }

  // CVD drawn over the candles instead of in its own pane. It is a volume
  // total, not a price, so it is fitted to the visible range: the line's shape
  // and its slope against price are what matter, never its height on the axis.
  // Each accumulation (a session reset) is fitted and drawn separately, so two
  // days never join into one misleading slope.
  drawCvdLine(main, i0, i1) {
    const cvd = this.app.derived.cvd, reset = this.app.derived.cvdReset;
    if (!cvd) return;
    const ctx = this.ctx;
    // The run on screen: from the last reset at or before i0.
    let from = i0;
    for (let i = i0; i >= 0; i--) { if (reset?.[i]) { from = i; break; } if (i === 0) from = 0; }
    let lo = Infinity, hi = -Infinity;
    for (let i = Math.max(from, i0); i <= i1; i++) { const v = cvd[i]; if (!Number.isFinite(v)) continue; if (v < lo) lo = v; if (v > hi) hi = v; }
    if (!Number.isFinite(lo) || hi === lo) return;
    const pad = main.h * 0.12, top = main.y + pad, h = main.h - pad * 2;
    const yOf = (v) => top + h - ((v - lo) / (hi - lo)) * h;
    ctx.save();
    ctx.strokeStyle = C.cvd || '#38bdf8'; ctx.lineWidth = 1.6;
    ctx.beginPath();
    let started = false;
    for (let i = i0; i <= i1; i++) {
      const v = cvd[i];
      if (!Number.isFinite(v) || reset?.[i]) { started = false; if (!Number.isFinite(v)) continue; }
      const x = this.xOf(i), y = yOf(v);
      started ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
      started = true;
    }
    ctx.stroke();
    // Label the ends so the scale is never mistaken for a price.
    const last = cvd[i1];
    if (Number.isFinite(last)) {
      ctx.font = `600 9.5px ${MONO}`;
      ctx.fillStyle = C.cvd || '#38bdf8';
      const txt = `CVD ${fmtQty(last)}`;
      ctx.fillText(txt, Math.min(this.xOf(i1) + 6, this.L.plotW - ctx.measureText(txt).width - 4), yOf(last) - 4);
    }
    ctx.restore();
  }

  drawVwap(i0, i1) {
    const v = this.app.derived.vwap; if (!v) return;
    const ctx = this.ctx;
    const line = (fn, style, dash) => {
      ctx.strokeStyle = style; ctx.setLineDash(dash); ctx.beginPath();
      let started = false, sess = null;
      for (let i = i0; i <= i1; i++) {
        const o = v[i]; if (!o) { started = false; continue; }
        if (o.s !== sess) { started = false; sess = o.s; } // VWAP restarts each session: never join them
        const x = this.xOf(i), y = this.y(fn(o));
        started ? ctx.lineTo(x, y) : ctx.moveTo(x, y); started = true;
      }
      ctx.stroke(); ctx.setLineDash([]);
    };
    ctx.lineWidth = 1;
    if (this.app.settings.vwapBands) {
      for (const [k, a] of [[1, 0.4], [2, 0.25]]) {
        line((o) => o.vwap + k * o.sd, `rgba(192,132,252,${a})`, [3, 4]);
        line((o) => o.vwap - k * o.sd, `rgba(192,132,252,${a})`, [3, 4]);
      }
    }
    ctx.lineWidth = 1.6;
    line((o) => o.vwap, C.vwap, []);
    ctx.lineWidth = 1;
  }

  drawBars(i0, i1) {
    const s = this.app.settings, inst = this.app.inst;
    const row = this.effectiveRow();
    const rowPx = row * this.pxPerPrice;
    const fpMode = s.footprint && this.barW >= 62 && rowPx >= 11;
    this.fpMode = fpMode;
    for (let i = i0; i <= i1; i++) {
      const b = this.bars[i];
      if (fpMode && b.fp && b.full) this.drawFootprintBar(i, b, row, rowPx, inst);
      else this.drawCandle(i, b);
    }
  }

  effectiveRow() {
    const s = this.app.settings;
    if (s.rowAuto) return this.app.derived.autoRow || this.app.inst.defaultRow;
    return s.row || this.app.inst.defaultRow;
  }

  // Order-flow imbalance: the footprint's own 3:1 diagonal rule, the same one
  // the Stacks detector uses. A bar carrying several of them on one side is
  // drawn in the darker shade of its colour. Cached per bar and row size --
  // this runs for every visible bar, and the footprint is not cheap to walk.
  // Dark = this bar carries a STACKED imbalance: `BAR_STACK` or more 3:1
  // diagonal imbalances at CONSECUTIVE prices on one side -- the same rule the
  // Stacks detector uses. Scattered imbalances no longer darken a bar; a
  // contiguous run is the thing that acts as a shelf.
  //
  // Measured at the instrument's OWN row, not the ROW selector: the selector
  // is a display grouping, and tying the shading to it made every candle go
  // light the moment ROW was raised.
  barImbalanced(b) {
    if (b.nd || !b.fp || !b.full) return false;          // no split = never called imbalanced
    const row = this.app.inst.defaultRow;
    if (b._imbRow === row) return b._imb;
    const cells = aggregateFp(b.fp, this.app.inst.step, row);
    const { buy, sell } = imbalanceRows(cells, IMBALANCE_RATIO);
    const longestRun = (set) => {
      const ks = [...set].sort((x, y) => x - y);
      let best = 0, cur = 0;
      for (let i = 0; i < ks.length; i++) { cur = i && ks[i] === ks[i - 1] + 1 ? cur + 1 : 1; if (cur > best) best = cur; }
      return best;
    };
    b._imbRow = row;
    b._imb = Math.max(longestRun(buy), longestRun(sell)) >= BAR_STACK;
    return b._imb;
  }

  drawCandle(i, b, forcedW) {
    const ctx = this.ctx, x = this.xOf(i);
    const up = b.c >= b.o;
    const w = forcedW ?? Math.max(1, Math.floor(this.barW * 0.72));
    const yo = this.y(b.o), yc = this.y(b.c);
    const strong = this.barImbalanced(b);
    ctx.strokeStyle = ctx.fillStyle = up ? (strong ? C.upDark : C.upLight) : (strong ? C.downDark : C.downLight);
    ctx.beginPath(); ctx.moveTo(Math.round(x) + 0.5, this.y(b.h)); ctx.lineTo(Math.round(x) + 0.5, this.y(b.l)); ctx.stroke();
    const top = Math.min(yo, yc), h = Math.max(1, Math.abs(yc - yo));
    ctx.fillRect(Math.round(x - w / 2), top, w, h);
  }

  drawFootprintBar(i, b, row, rowPx, inst) {
    const ctx = this.ctx;
    const x = this.xOf(i), x0 = x - this.barW / 2 + 1, w = this.barW - 3;
    const cells = aggregateFp(b.fp, inst.step, row);
    const ratio = Math.max(1, Math.round(row / inst.step));
    const pr = (k) => (ratio === 1 ? k * inst.step : k * row);
    let maxV = 0, pocK = null;
    for (const [k, c] of cells) { const v = c[0] + c[1]; if (v > maxV) { maxV = v; pocK = k; } }
    // mini candle on the left edge
    const up = b.c >= b.o, strong = this.barImbalanced(b);
    ctx.fillStyle = up ? (strong ? C.upDark : C.upLight) : (strong ? C.downDark : C.downLight);
    ctx.fillRect(x0, this.y(b.h), 2, Math.max(1, this.y(b.l) - this.y(b.h)));
    const cx0 = x0 + 5, cw = w - 5, mid = cx0 + cw / 2;
    const fs = Math.min(11, Math.floor(rowPx - 2));
    ctx.font = `${fs}px ${MONO}`;
    ctx.textBaseline = 'middle';
    const imb = this.app.settings.imbalance ? imbalanceRows(cells) : null;
    for (const [k, c] of cells) {
      const yTop = this.y(pr(k) + row), yBot = this.y(pr(k));
      if (yBot < this.L.main.y || yTop > this.L.main.y + this.L.main.h) continue;
      const [sell, buy] = c, d = buy - sell;
      // Opaque cell, graded from near-white to a saturated side colour by how
      // lopsided it was against the heaviest cell in the bar. Printed on a
      // light block with dark text, the way a cluster chart reads: the figure
      // stays legible at every shade, which a translucent tint on a dark
      // background does not.
      const t = Math.min(1, Math.abs(d) / (maxV || 1));
      ctx.fillStyle = mixHex(C.fpBase, d >= 0 ? C.fpUp : C.fpDown, t);
      ctx.fillRect(cx0, yTop + 0.5, cw, yBot - yTop - 1);
      // An imbalanced figure is printed in BLUE on whichever side it is, so
      // "which side" is the cell's colour and "imbalanced" is the text -- two
      // readings that never compete for the same cue.
      let buyCol = C.fpText, sellCol = C.fpText;
      if (imb?.buy.has(k)) buyCol = C.imb;
      if (imb?.sell.has(k)) sellCol = C.imb;
      const yM = (yTop + yBot) / 2;
      ctx.textAlign = 'right'; ctx.fillStyle = sellCol; ctx.fillText(fmtQty(sell), mid - 6, yM);
      ctx.textAlign = 'center'; ctx.fillStyle = C.fpSep; ctx.fillText('X', mid, yM);
      ctx.textAlign = 'left'; ctx.fillStyle = buyCol; ctx.fillText(fmtQty(buy), mid + 6, yM);
      if (k === pocK) { ctx.strokeStyle = C.poc; ctx.strokeRect(cx0 + 0.5, yTop + 0.5, cw - 1, yBot - yTop - 1); }
    }
    ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
  }

  drawBubbles() {
    const ctx = this.ctx, trades = this.app.bigTrades, s = this.app.settings;
    const min = s.big * (s.markerScale || 1);   // the shared marker filter
    const t0 = this.bars[this.i0]?.t ?? 0;
    // Everything on screen that clears the whale threshold...
    const shown = [];
    for (const tr of trades) {
      if (tr.q < min || tr.t < t0) continue;
      const x = this.xOfTime(tr.t); if (x == null || x < -20 || x > this.L.plotW) continue;
      shown.push({ tr, x });
    }
    // ...then only the biggest `bubbleMax` of them, so a busy instrument does
    // not bury the candles. The cap counts what is visible, so zooming in
    // reveals the smaller prints inside the range instead of hiding them.
    const cap = s.bubbleMax > 200 ? 0 : (s.bubbleMax ?? 0);   // top of the slider means all
    if (cap > 0 && shown.length > cap) {
      shown.sort((a, b) => b.tr.q - a.tr.q).length = cap;
      shown.sort((a, b) => a.tr.t - b.tr.t);
    }
    // Labels are most of the clutter, so print them only on the bubbles that
    // are large for what is on screen.
    let label = 0;
    if (shown.length > 12) {
      const qs = shown.map((b) => b.tr.q).sort((a, b) => a - b);
      label = qs[Math.floor(qs.length * 0.75)];   // the top quarter
    }
    for (const { tr, x } of shown) {
      const y = this.y(tr.p);
      const r = Math.min(40, (3 + Math.sqrt(tr.q / min) * 5) * (s.bubbleScale || 1));
      ctx.fillStyle = tr.buy ? 'rgba(31,209,138,0.28)' : 'rgba(240,67,90,0.28)';
      ctx.strokeStyle = tr.buy ? C.up : C.down;
      ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      if (r > 12 && tr.q >= label) {
        ctx.fillStyle = '#fff'; ctx.font = `9px ${MONO}`; ctx.textAlign = 'center';
        ctx.fillText(fmtQty(tr.q), x, y + 3); ctx.textAlign = 'left';
      }
    }
  }

  drawProfile(i0, i1) {
    const inst = this.app.inst, ctx = this.ctx, plotW = this.L.plotW;
    // Current session (default): from the last session open to the newest
    // bar, whatever is on screen, so POC / VAH / VAL do not move as you scroll.
    let from = i0, to = i1, x0 = 0;
    if ((this.app.settings.profileRange ?? 'session') === 'session') {
      from = this.app.derived.sessionStarts?.at(-1) ?? 0;
      to = this.lastIdx;
      x0 = Math.max(0, this.xOf(from) - this.barW / 2);   // levels start at the open
    }
    // The levels come from the ROW setting, which zooming does not change.
    // Only the drawn histogram coarsens with zoom (rows >= 3px): computing
    // the levels from that would shift them by half a bucket as the price
    // axis re-fits while you scroll.
    const base = this.effectiveRow();
    const lv = volumeProfile(this.bars, from, to, inst.step, base);
    this.profile = lv && { ...lv, row: base };
    if (!lv) return;
    const mid = (k) => k * base + base / 2;
    const poc = mid(lv.poc), vah = mid(lv.vah), val = mid(lv.val);

    let row = base;
    while (row * this.pxPerPrice < 3) row *= 2;
    const vp = row === base ? lv : volumeProfile(this.bars, from, to, inst.step, row);
    const width = Math.min(180, plotW * 0.22), right = plotW - 2;
    // Delta mode: net (buy - sell) per price from a zero line, green right for
    // buyers, red left for sellers. Volume mode: sell and buy stacked.
    const deltaMode = (this.app.settings.profileMode || 'volume') === 'delta';
    // Delta bars come from the candles on screen, so scrolling re-reads who
    // was buying and selling there. POC / VAH / VAL keep the range set above.
    const dvp = deltaMode ? volumeProfile(this.bars, i0, i1, inst.step, row) : null;
    let maxD = 1e-9;
    if (dvp) for (const [, c] of dvp.rows) maxD = Math.max(maxD, Math.abs(c[1] - c[0]));
    const axis = right - width / 2;
    for (const [k, c] of (dvp ?? vp).rows) {
      const lo = k * row, hi = lo + row;
      const yTop = this.y(hi), yBot = this.y(lo);
      const h = Math.max(1, yBot - yTop - 1);
      const isPoc = poc >= lo && poc < hi, isVA = hi > val && lo <= vah;
      if (deltaMode) {
        // One bar per price: the net side only. 10 bought and 7 sold draws
        // +3 green; 7 bought and 10 sold draws -3 red.
        const d = c[1] - c[0];
        const w = (Math.abs(d) / maxD) * (width / 2);
        const up = d >= 0;
        ctx.fillStyle = isPoc
          ? `rgba(250,204,21,${isVA ? 0.85 : 0.7})`
          : up ? `rgba(31,209,138,${isVA ? 0.6 : 0.3})` : `rgba(240,67,90,${isVA ? 0.6 : 0.3})`;
        ctx.fillRect(up ? axis : axis - w, yTop, Math.max(1, w), h);
        continue;
      }
      const ws = (c[0] / vp.max) * width, wb = (c[1] / vp.max) * width;
      ctx.fillStyle = isPoc ? 'rgba(250,204,21,0.75)' : `rgba(240,67,90,${isVA ? 0.42 : 0.2})`;
      ctx.fillRect(right - ws - wb, yTop, ws, h);
      ctx.fillStyle = isPoc ? 'rgba(250,204,21,0.9)' : `rgba(31,209,138,${isVA ? 0.42 : 0.2})`;
      ctx.fillRect(right - wb, yTop, wb, h);
    }
    if (deltaMode) {   // the zero line the bars grow from
      ctx.fillStyle = 'rgba(148,163,184,0.45)';
      ctx.fillRect(Math.round(axis), this.L.main.y, 1, this.L.main.h);
    }
    // The profile's own net delta: buyers minus sellers over its whole range.
    let net = 0;
    for (const [, c] of (dvp ?? vp).rows) net += c[1] - c[0];
    ctx.font = `600 10px ${MONO}`;
    ctx.fillStyle = net >= 0 ? C.up : C.down;
    ctx.textAlign = 'right';
    ctx.fillText(`NET Δ ${net >= 0 ? '+' : '-'}${fmtQty(Math.abs(net))}`, right, this.L.main.y + 12);
    ctx.textAlign = 'left';
    ctx.font = `10px ${MONO}`;
    const lbl = (price, name, col, dash) => {
      const y = this.y(price);
      ctx.strokeStyle = col; ctx.setLineDash(dash); ctx.globalAlpha = 0.6;
      ctx.beginPath(); ctx.moveTo(x0, y); ctx.lineTo(plotW, y); ctx.stroke(); ctx.setLineDash([]); ctx.globalAlpha = 1;
      ctx.fillStyle = col; ctx.textAlign = 'right';
      ctx.fillText(`${name} ${price.toFixed(inst.priceDp)}`, right - width - 6, y - 3);
      ctx.textAlign = 'left';
    };
    // The value-area lines are optional: the histogram already shows where
    // volume sat, and three labelled lines across every candle is a lot of
    // ink for it. Off by default; the profile itself is unaffected.
    if (this.app.settings.valueArea) {
      lbl(vah, 'VAH', '#60a5fa', [4, 4]);
      lbl(val, 'VAL', '#60a5fa', [4, 4]);
      lbl(poc, 'POC', C.poc, [6, 3]);
    }
    // Low volume nodes last, so a node sitting on VAH or VAL reads over it:
    // the gap is the level you act at, the value-area edge only names it.
    if (this.app.settings.lvn) {
      // Always the current session, even when the profile beside it is set to
      // the visible range: a gap that moves every time you scroll is not a
      // level you can wait at. Reuses `lv` when that is already the session.
      const open = this.app.derived.sessionStarts?.at(-1) ?? 0;
      const sv = from === open && to === this.lastIdx
        ? lv : volumeProfile(this.bars, open, this.lastIdx, inst.step, base);
      const lx = Math.max(0, this.xOf(open) - this.barW / 2);
      this.lvn = sv ? lowVolumeNodes(sv, base) : [];
      for (const nd of this.lvn) {
        const y = this.y(nd.price);
        if (y < this.L.main.y || y > this.L.main.y + this.L.main.h) continue;
        ctx.strokeStyle = C.lvn; ctx.setLineDash([2, 4]); ctx.globalAlpha = 0.75;
        ctx.beginPath(); ctx.moveTo(lx, y); ctx.lineTo(plotW, y); ctx.stroke();
        ctx.setLineDash([]); ctx.globalAlpha = 1;
        ctx.fillStyle = C.lvn; ctx.textAlign = 'right';
        ctx.fillText(`LVN ${nd.price.toFixed(inst.priceDp)}`, right - width - 6, y + 10);
        ctx.textAlign = 'left';
      }
    }
  }

  // Absorbed levels as lasting price bands rather than a mark at one bar:
  // the side that was absorbed, what it cost them, and who held. A band runs
  // until price closes through it, so what is on screen is still in play.
  drawAbsorptionBands(i0, i1) {
    const inst = this.app.inst;
    const s = this.app.settings;
    const bands = absorptionBands(this.app.derived.bigPlayers || [], this.bars, this.effectiveRow(),
      { sessionStarts: this.app.derived.sessionStarts || [],
        limit: s.absorbBandsMax || 20,
        // 100 is the top of the slider and means ALL: no budget, no overlap
        // filter, every level price closed through gets drawn.
        failedLimit: (s.absorbBandsFailed ?? 10) >= 100 ? Infinity : (s.absorbBandsFailed ?? 10) });
    const vis = bands.filter((b) => !(b.i > i1 || (b.until != null && b.until < i0)));
    const col = (b) => (b.side > 0 ? '31,209,138' : '240,67,90');   // support : resistance

    // Failed levels go down first and stay underneath: price closed through
    // them, so they are the base rate, not somewhere to trade from. Dashed
    // and dim, and never labelled -- a tag would give a broken level the same
    // weight on screen as one still holding. The dash does the talking, so
    // the fill can stay out of the way of the footprint underneath.
    this.ctx.setLineDash([3, 3]);
    let drawnFailed = 0, drawnHeld = 0;
    for (const b of vis) {
      if (b.until == null) continue;
      drawnFailed++;
      this.band(b.i, b.until, b.lo, b.hi, `rgba(${col(b)},0.06)`, `rgba(${col(b)},0.45)`);
    }
    this.ctx.setLineDash([]);

    const taken = [];   // tag boxes already placed, so later ones can stand aside
    for (const b of vis) {
      if (b.until != null) continue;
      drawnHeld++;
      this.band(b.i, b.until, b.lo, b.hi, `rgba(${col(b)},0.10)`, `rgba(${col(b)},0.55)`);
      // The band always draws; its label only if there is room. At twenty a
      // session the tags would otherwise pile into an unreadable stack, and a
      // band with no label still shows the level and its colour.
      this.tag(
        Math.max(4, this.xOf(b.i) - this.barW / 2),
        (this.y(b.hi) + this.y(b.lo)) / 2,
        `${b.absorbed} absorbed ${fmtQty(b.vol)} ${inst.base}`,
        `${money(b.notional, inst.quote)} · ${b.held} held`,
        col(b), taken);
    }

    // The true hold rate for the sessions on screen, counted over every
    // absorbed level those days produced -- not over the handful drawn. The
    // legend states it, because the picture alone cannot: the drawn mix is
    // capped by two budgets and will not match the underlying ratio.
    let held = 0, all = 0;
    for (const d of new Set(vis.map((b) => b.day))) {
      const any = vis.find((b) => b.day === d);
      held += any.dayHeld; all += any.dayTotal;
    }
    this.absorbRate = all ? { held, all, drawnHeld, drawnFailed } : null;
  }

  // Exhausted extremes as a level that lasts: the price a move could not get
  // through on the flow it had left. Drawn OPEN and DOTTED where the
  // absorption bands are filled and solid, because the two are opposites and
  // the chart should not make them look alike -- absorption is the aggressor
  // hitting a wall, exhaustion is the aggressor finding an empty room.
  drawExhaustionZones(i0, i1) {
    const s = this.app.settings;
    const zones = exhaustionZones(this.app.derived.exhaustions || [], this.bars, this.effectiveRow(),
      { sessionStarts: this.app.derived.sessionStarts || [],
        limit: s.exhaustZonesMax || 10,
        // 100 is the top of the slider and means ALL: no budget, no overlap
        // filter, every exhausted level price closed through gets drawn.
        failedLimit: (s.exhaustZonesFailed ?? 6) >= 100 ? Infinity : (s.exhaustZonesFailed ?? 6) });
    const vis = zones.filter((z) => !(z.i > i1 || (z.until != null && z.until < i0)));
    const col = (z) => (z.side > 0 ? '31,209,138' : '240,67,90');   // support : resistance

    // Failures first and underneath: price closed through them, so they are
    // the base rate rather than somewhere to trade from. Most die within
    // three bars, so the rail is often only a few pixels wide -- the chevron
    // on the origin bar is what keeps them countable at all.
    let drawnFailed = 0, drawnHeld = 0;
    for (const z of vis) {
      if (z.until == null) continue;
      drawnFailed++;
      this.exhaustMark(z, `rgba(${col(z)},0.38)`, false);
    }
    const taken = [];
    for (const z of vis) {
      if (z.until != null) continue;
      drawnHeld++;
      this.exhaustMark(z, `rgba(${col(z)},0.85)`, true);
      this.tag(
        Math.max(4, this.xOf(z.i) - this.barW / 2),
        (this.y(z.hi) + this.y(z.lo)) / 2,
        `${z.ran.toUpperCase()} RAN OUT at the ${z.extreme}`,
        // What actually fired it, not whatever the tip happened to measure: a
        // leg-triggered zone can sit on a perfectly busy tip, and labelling
        // that number as the reason read as nonsense (`tip 28× the bar`).
        z.by === 'leg' ? `leg delta faded · ${z.role}`
          : z.by === 'both' ? `tip ${z.ratio.toFixed(2)}× + leg faded · ${z.role}`
            : `tip ${z.ratio.toFixed(2)}× the bar · ${z.role}`,
        col(z), taken);
    }

    // The true hold rate for the sessions on screen, over every exhausted
    // level those days produced rather than the handful drawn -- the same
    // reason the absorption bands state theirs.
    let held = 0, all = 0;
    for (const d of new Set(vis.map((z) => z.day))) {
      const any = vis.find((z) => z.day === d);
      held += any.dayHeld; all += any.dayTotal;
    }
    this.exhaustRate = all ? { held, all, drawnHeld, drawnFailed } : null;
  }

  // One exhausted level: a dotted rail at the extreme, running to where price
  // closed through it, with an open chevron on the origin bar pointing the
  // way the move was still trying to go when it ran out.
  exhaustMark(z, stroke, held) {
    const ctx = this.ctx;
    const x0 = this.xOf(z.i) - this.barW / 2;
    const x1 = z.until == null ? this.L.plotW : this.xOf(z.until) + this.barW / 2;
    if (x1 < 0 || x0 > this.L.plotW) return;
    const yT = this.y(z.hi), yB = this.y(z.lo), h = Math.max(2, yB - yT);
    ctx.save();
    ctx.setLineDash(held ? [2, 3] : [1, 4]);
    ctx.strokeStyle = stroke; ctx.lineWidth = held ? 1.5 : 1;
    ctx.strokeRect(x0 + 0.5, yT + 0.5, Math.max(2, x1 - x0) - 1, h - 1);
    ctx.setLineDash([]);
    // The chevron sits outside the zone, on the far side from the bar: above
    // an exhausted high, below an exhausted low.
    const x = this.xOf(z.i), r = held ? 5 : 3.5;
    const y = z.side < 0 ? yT - r - 3 : yB + r + 3;
    ctx.beginPath();
    if (z.side < 0) { ctx.moveTo(x - r, y + r); ctx.lineTo(x, y - r); ctx.lineTo(x + r, y + r); }
    else { ctx.moveTo(x - r, y - r); ctx.lineTo(x, y + r); ctx.lineTo(x + r, y - r); }
    ctx.stroke();
    ctx.restore();
  }

  // ---- option-gamma levels ----
  // Unlike everything else on this chart these do not come from the tape at
  // all: they come from open interest in the OPTIONS on the underlying, which
  // is why they sit still all day while the order flow moves. They are drawn
  // under the candles and labelled against the price axis, away from the
  // order-flow tags on the left.
  //
  // Strikes are prices of the UNDERLYING. On a futures chart every level is
  // shifted by the live basis (see recomputeGamma in main.js) so a 25800
  // strike lands where 25800 of index is on the futures scale, not 60 points
  // out from it.
  gammaRows() {
    const g = this.app.derived.gamma;
    if (!g) return [];
    const sh = g.shift || 0, out = [];
    const pct = (f) => `${(f * 100).toFixed(0)}%`;
    if (g.callWall) {
      out.push({ price: g.callWall.strike + sh, col: GAM.call, dash: [10, 4], w: 1.8, a: 0.85,
        head: `CALL WALL ${g.callWall.strike}`,
        sub: `${fmtLots(g.callWall.lots)} lots · ${fmtCr(g.callWall.gex)} γ · ${pct(g.callWall.shareOi)} of near calls` });
    }
    if (g.putWall) {
      out.push({ price: g.putWall.strike + sh, col: GAM.put, dash: [10, 4], w: 1.8, a: 0.85,
        head: `PUT WALL ${g.putWall.strike}`,
        sub: `${fmtLots(g.putWall.lots)} lots · ${fmtCr(g.putWall.gex)} γ · ${pct(g.putWall.shareOi)} of near puts` });
    }
    if (g.flip) {
      out.push({ price: g.flip.price + sh, col: GAM.flip, dash: [4, 4], w: 1.4, a: 0.8,
        head: `γ FLIP ${Math.round(g.flip.price)}`,
        sub: `${g.flip.below ? 'short' : 'long'} γ below it, ${g.flip.below ? 'long' : 'short'} above` });
    }
    if (g.maxPain) {
      out.push({ price: g.maxPain.strike + sh, col: GAM.pain, dash: [2, 5], w: 1.2, a: 0.7,
        head: `MAX PAIN ${g.maxPain.strike}`, sub: `smallest payout at ${g.expiry || 'expiry'}` });
    }
    // The heaviest strike overall is usually one of the walls; it is only
    // worth a fifth line when it is somewhere else.
    if (g.pin && ![g.callWall?.strike, g.putWall?.strike, g.maxPain?.strike].includes(g.pin.strike)) {
      out.push({ price: g.pin.strike + sh, col: GAM.peak, dash: [1, 5], w: 1, a: 0.6,
        head: `OI PEAK ${g.pin.strike}`, sub: `${fmtLots(g.pin.lots)} lots, both sides` });
    }
    return out;
  }

  drawGammaLevels() {
    const ctx = this.ctx, main = this.L.main;
    for (const r of this.gammaRows()) {
      const y = this.y(r.price);
      if (y < main.y || y > main.y + main.h) continue;
      ctx.strokeStyle = `rgba(${r.col},${r.a})`; ctx.lineWidth = r.w; ctx.setLineDash(r.dash);
      ctx.beginPath(); ctx.moveTo(0, Math.round(y) + 0.5); ctx.lineTo(this.L.plotW, Math.round(y) + 0.5); ctx.stroke();
      ctx.setLineDash([]); ctx.lineWidth = 1;
    }
  }

  // A gamma level is usually OUTSIDE the day's range -- that is rather the
  // point of a wall -- and an intraday chart scales to the day, so the line
  // itself is off screen almost all the time. Dropping the label with it left
  // the overlay invisible on exactly the days it had something to say, so an
  // off-screen level is pinned to the edge it lies beyond, with an arrow and
  // how far away it is. It comes into view on its own as price approaches.
  // The regime panel, top right. This is the one reading in the gamma family
  // with a mechanism rather than a story behind it, and it is a VOLATILITY
  // call, not a direction: long dealer gamma means hedging damps moves, short
  // means it extends them, and a trending regime trends down as readily as up.
  // Cyan and magenta, the same two colours the strike strip paints damping and
  // amplifying in, so the panel and the profile agree at a glance.
  gammaHudH() { return this.app.settings.gammaHud && this.app.derived.gamma?.regime ? 62 : 0; }

  drawGammaHud() {
    const g = this.app.derived.gamma, r = g?.regime;
    if (!r) return;
    const ctx = this.ctx, main = this.L.main;
    // Below the legend's first line, not over it: the bar readout is the one
    // thing on this chart that must never be covered.
    const w = 236, h = 62, x = this.L.plotW - w - 6, y = main.y + 24;
    const rgb = r.long ? '34,211,238' : '232,121,249';
    ctx.save();
    ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(x, y, w, h, 5); else ctx.rect(x, y, w, h);
    ctx.fillStyle = 'rgba(8,12,20,0.93)'; ctx.fill();
    ctx.strokeStyle = `rgba(${rgb},0.75)`; ctx.lineWidth = 1.5; ctx.stroke(); ctx.lineWidth = 1;

    ctx.font = `600 8.5px ${MONO}`; ctx.fillStyle = '#6b7a94';
    ctx.fillText(`SESSION REGIME · ${g.expiry || ''} ${g.dte.toFixed(1)}dte`, x + 9, y + 13);

    ctx.font = `700 15px ${MONO}`; ctx.fillStyle = `rgb(${rgb})`;
    ctx.fillText(r.label, x + 9, y + 30);
    ctx.font = `9px ${MONO}`; ctx.fillStyle = '#8392ad';
    const net = `${r.net >= 0 ? '+' : '-'}${fmtCr(r.net).slice(1)}`;
    ctx.textAlign = 'right';
    ctx.fillText(`net γ ${net}`, x + w - 9, y + 30);
    ctx.textAlign = 'left';

    // A regime call made within half an expected move of the flip is one an
    // ordinary session undoes, and it must not read the same as one made far
    // from it.
    ctx.font = `9.5px ${MONO}`;
    if (r.fragile) {
      ctx.fillStyle = '#fbbf24';
      ctx.fillText(`⚠ flip ${Math.round(r.flipPrice)} only ${r.flipSigma.toFixed(1)}σ away — may switch`, x + 9, y + 44);
    } else {
      ctx.fillStyle = '#8392ad';
      ctx.fillText(r.flipSigma != null
        ? `flip ${Math.round(r.flipPrice)} · ${r.flipSigma.toFixed(1)}σ ${r.flipBelow ? 'below' : 'above'}`
        : 'no flip within ±8%', x + 9, y + 44);
    }

    const m = g.move;
    if (m) {
      const dp = this.app.inst.priceDp;
      const used = g.rangeUsed;
      ctx.fillStyle = m.stale ? '#6b7a94' : '#8392ad';
      ctx.fillText(m.stale
        ? `1σ day ±${m.day.toFixed(dp)} — market shut, IV inflated`
        : `1σ day ±${m.day.toFixed(dp)} (${((m.day / g.spot) * 100).toFixed(2)}%)`, x + 9, y + 56);
      if (used != null && !m.stale) {
        ctx.textAlign = 'right';
        ctx.fillStyle = used >= 1 ? '#fbbf24' : '#8392ad';
        ctx.fillText(`range used ${(used * 100).toFixed(0)}%`, x + w - 9, y + 56);
        ctx.textAlign = 'left';
      }
    }
    ctx.restore();
  }

  // Secondary zones: the next-heaviest strikes after the named levels. Thin,
  // dim and labelled only by rank, because that is all they are -- G1 carries
  // more hedging exposure than G2, and neither says which way price leaves.
  drawGammaZones() {
    const g = this.app.derived.gamma;
    if (!g?.zones?.length) return;
    const ctx = this.ctx, main = this.L.main, sh = g.shift || 0;
    ctx.save();
    ctx.font = `600 8.5px ${MONO}`;
    for (const z of g.zones) {
      const y = this.y(z.strike + sh);
      if (y < main.y || y > main.y + main.h) continue;
      const a = 0.5 - (z.rank - 1) * 0.06;   // G1 strongest, fading by rank
      ctx.strokeStyle = `rgba(${GAM.zone},${Math.max(0.16, a)})`;
      ctx.setLineDash([3, 5]); ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(0, Math.round(y) + 0.5); ctx.lineTo(this.L.plotW, Math.round(y) + 0.5); ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = `rgba(${GAM.zone},0.85)`;
      ctx.fillText(`${z.label} ${z.strike}`, 4, y - 3);
    }
    ctx.restore();
  }

  // The session's one-sigma band, anchored on the open. A 68% band, NOT a
  // ceiling: price closes outside it about one session in three, which is why
  // it is drawn as two faint dotted lines and labelled 1σ rather than as the
  // "day max / day min" the GEX screens call it.
  drawGammaRange() {
    const g = this.app.derived.gamma;
    const m = g?.move, b = g?.session;
    if (!m?.day || !b) return;
    const ctx = this.ctx, main = this.L.main;
    ctx.save();
    ctx.setLineDash([1, 4]); ctx.lineWidth = 1;
    ctx.strokeStyle = `rgba(${GAM.range},0.55)`;
    ctx.font = `600 8.5px ${MONO}`;
    for (const [p, tag] of [[b.open + m.day, '+1σ'], [b.open - m.day, '−1σ']]) {
      const y = this.y(p);
      if (y < main.y || y > main.y + main.h) continue;
      ctx.beginPath(); ctx.moveTo(0, Math.round(y) + 0.5); ctx.lineTo(this.L.plotW, Math.round(y) + 0.5); ctx.stroke();
      ctx.fillStyle = `rgba(${GAM.range},0.9)`;
      ctx.fillText(`${tag} ${p.toFixed(this.app.inst.priceDp)}`, 4, y - 3);
    }
    ctx.restore();
  }

  drawGammaTags() {
    const main = this.L.main, taken = [], x = this.L.plotW - 6;
    const px = this.app.derived.gamma?.chartPx || this.bars.at(-1)?.c || 0;
    const dp = this.app.inst.priceDp;
    // The band where a full two-line tag fits: clear of the legend at the top
    // and the time axis at the bottom.
    // main.y + 54 clears the legend at its tallest: the bar readout plus two
    // wrapped lines of notes. The regime panel pushes it further down when it
    // is on, since both live at the top right.
    const hud = this.gammaHudH();
    const inTop = main.y + (hud ? 24 + hud + 8 : 54), inBot = main.y + main.h - 16;
    // Anything beyond it becomes a one-line chip, stacked away from the edge
    // it lies past. Stacking matters: on a quiet day three of these are all
    // above the range at once, and clamping them to one price put three
    // boxes on top of each other.
    let upY = inTop + 8, dnY = inBot - 6;
    for (const r of this.gammaRows()) {
      const y = this.y(r.price);
      // A level in the band gets the full two-line tag -- unless another one
      // is already there, in which case it joins the chip stack rather than
      // being dropped. Dropping it lost max pain entirely whenever it landed
      // within a tag's height of a wall, which is exactly when the two sitting
      // on top of each other is worth knowing about.
      if (y >= inTop && y <= inBot && this.tag(x, y, r.head, r.sub, r.col, taken, 'right')) continue;
      const up = y < (inTop + inBot) / 2, d = r.price - px;
      const chip = `${up ? '▲' : '▼'} ${r.head} ${d > 0 ? '+' : ''}${d.toFixed(dp)}`;
      if (up) { this.tag(x, upY, chip, null, r.col, taken, 'right'); upY += 24; }
      else { this.tag(x, dnY, chip, null, r.col, taken, 'right'); dnY -= 24; }
    }
  }

  // Net dealer gamma by strike, as a bar per strike at the left edge. Cyan
  // and magenta rather than green and red on purpose: positive net gamma is
  // not bullish, it is DAMPING -- hedging sells rallies and buys dips around
  // it -- and negative is not bearish, it is AMPLIFYING. Painting it in this
  // chart's buy/sell colours would read as a directional call it is not.
  drawGammaProfile() {
    const g = this.app.derived.gamma;
    if (!g?.profile?.length) return;
    const ctx = this.ctx, main = this.L.main, W = 54, sh = g.shift || 0;
    const prof = g.profile;
    const max = Math.max(...prof.map((p) => Math.abs(p.netGex)));
    if (!(max > 0)) return;
    const diffs = prof.slice(1).map((p, i) => p.strike - prof[i].strike).filter((d) => d > 0).sort((a, b) => a - b);
    const gapPx = diffs.length ? Math.abs(this.y(0) - this.y(diffs[diffs.length >> 1])) : 6;
    // Capped, not just tiled: zoomed in, one strike can own 80 pixels of the
    // scale and the profile becomes a solid colour block down the edge
    // instead of a readable bar per strike.
    const h = Math.max(1, Math.min(gapPx - 1, 13));
    ctx.save();
    ctx.globalAlpha = 0.5;
    for (const p of prof) {
      const y = this.y(p.strike + sh);
      if (y < main.y - h || y > main.y + main.h + h) continue;
      const w = Math.max(1, (Math.abs(p.netGex) / max) * W);
      ctx.fillStyle = p.netGex >= 0 ? '#22d3ee' : '#e879f9';
      ctx.fillRect(0, y - h / 2, w, h);
    }
    ctx.globalAlpha = 0.8;
    ctx.strokeStyle = 'rgba(131,146,173,0.5)';
    ctx.beginPath(); ctx.moveTo(0.5, main.y); ctx.lineTo(0.5, main.y + main.h); ctx.stroke();
    ctx.restore();
  }

  // A boxed two-line tag, centred on y: the heading in the band's own colour,
  // the detail under it in plain text. Opaque, because these sit over the
  // heatmap and the footprint, where bare text is unreadable.
  tag(x, y, head, sub, rgb, taken, anchor) {
    const ctx = this.ctx, padX = 7, padY = 5, lead = 13;
    ctx.font = `600 11px ${MONO}`;
    const w = Math.max(ctx.measureText(head).width,
      sub ? (ctx.font = `10px ${MONO}`, ctx.measureText(sub).width) : 0) + padX * 2;
    const h = (sub ? 11 + lead : 11) + padY * 2;
    // `anchor: 'right'` makes x the RIGHT edge, for tags that hang off the
    // price axis instead of growing from the bar they belong to.
    if (anchor === 'right') x -= w;
    const top = Math.round(y - h / 2);
    // With a `taken` list, stand aside rather than overprint: an unreadable
    // stack of boxes is worse than the band on its own.
    if (taken) {
      if (taken.some((t) => x < t.x + t.w && x + w > t.x && top < t.y + t.h && top + h > t.y)) return false;
      taken.push({ x, y: top, w, h });
    }
    ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(x, top, w, h, 4); else ctx.rect(x, top, w, h);
    ctx.fillStyle = 'rgba(8,12,20,0.93)'; ctx.fill();
    ctx.strokeStyle = `rgba(${rgb},0.9)`; ctx.lineWidth = 1.5; ctx.stroke(); ctx.lineWidth = 1;
    ctx.font = `600 11px ${MONO}`; ctx.fillStyle = `rgb(${rgb})`;
    ctx.fillText(head, x + padX, top + padY + 9);
    if (sub) {
      ctx.font = `10px ${MONO}`; ctx.fillStyle = '#c7d2e4';
      ctx.fillText(sub, x + padX, top + padY + 9 + lead);
    }
    return true;
  }

  // Where big one-sided volume traded, named by what price did next. Drawn
  // only for levels whose reaction has already happened (see bigPlayers).
  drawBigPlayers(i0, i1) {
    const ctx = this.ctx, found = this.app.derived.bigPlayers || [];
    if (!found.length) return;
    // Every session's biggest, each sized against the sessions before it.
    // Chosen per session, not per view, so panning and zooming only decide what
    // is on screen, never what exists.
    // Spacing in time, not in bars: 20 bars is 20 minutes on a 1m chart but
    // 100 on a 5m one, which left a 5m session with two marks out of sixteen.
    const barMs = this.app.tf?.ms || 60_000;
    const bucket = Math.max(2, Math.round(BIG_PLAYER_SPACING_MS / barMs));
    const shown = bigPlayersShown(found, this.app.derived.sessionStarts ?? [], bucket);
    const events = shown.filter((e) => e.i >= i0 - 2 && e.i <= i1);
    if (!events.length) return;
    // Bubbles, not labels: colour is the side the volume traded on -- red for
    // volume that went off at the BID (a seller crossing), green for volume
    // lifted at the ASK. Size grows with how outsized the print was, and the
    // quantity is written in the bubble. `absorbed` keeps a pale ring, so the
    // level the passive side won is still distinguishable at a glance.
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const placed = [];   // bubbles already drawn, so they never sit on top of each other
    // Biggest first: a collision is settled by the two marks themselves, not
    // by left-to-right order, which changes with the scroll position.
    for (const e of [...events].sort((a, b) => b.vol - a.vol)) {
      const x = this.xOf(e.i), y = this.y(e.price);
      if (y < this.L.main.y || y > this.L.main.y + this.L.main.h) continue;
      const atAsk = e.aggressive === 'buy';
      const rgb = atAsk ? '31,209,138' : '240,67,90';
      const txt = fmtQty(e.vol);
      // radius from how many times the typical size it was, clamped so one
      // enormous print cannot swallow the chart
      const r = Math.max(9, Math.min(26, 7 + (e.ratio || 4) * 0.9));
      const fs = Math.max(8, Math.min(11, r * 0.62));
      ctx.font = `600 ${fs}px ${MONO}`;
      const needed = ctx.measureText(txt).width + 6;
      const rad = Math.max(r, needed / 2);
      if (placed.some((p) => Math.hypot(p.x - x, p.y - y) < p.r + rad + 2)) continue;
      placed.push({ x, y, r: rad });
      ctx.globalAlpha = e.settled === false ? 0.5 : 1;
      ctx.beginPath();
      ctx.arc(x, y, rad, 0, Math.PI * 2);
      // Zoomed into the footprint the cells ARE the order flow, and a filled
      // disc sat on top of two or three rows of figures. There the mark is
      // drawn as a ring instead: it still says where the print was and which
      // side took it, while the numbers underneath stay readable. The size is
      // not written either -- the cell it points at already prints it.
      if (this.fpMode) {
        ctx.strokeStyle = `rgba(${rgb},0.95)`;
        ctx.lineWidth = 2;
        if (e.settled === false) ctx.setLineDash([3, 3]);
        ctx.stroke();
        ctx.setLineDash([]); ctx.lineWidth = 1;
        if (e.kind === 'absorbed') {   // absorbed: a second, paler ring outside
          ctx.beginPath(); ctx.arc(x, y, rad + 3, 0, Math.PI * 2);
          ctx.strokeStyle = 'rgba(255,255,255,0.7)'; ctx.lineWidth = 1.2; ctx.stroke(); ctx.lineWidth = 1;
        }
        ctx.globalAlpha = 1;
        continue;
      }
      ctx.fillStyle = `rgba(${rgb},0.85)`;
      ctx.fill();
      // absorbed = the passive side won this level: mark it with a ring
      if (e.kind === 'absorbed') {
        ctx.strokeStyle = 'rgba(255,255,255,0.85)';
        ctx.lineWidth = 1.5;
        ctx.stroke();
      } else if (e.settled === false) {
        ctx.strokeStyle = `rgba(${rgb},0.9)`;
        ctx.setLineDash([3, 3]); ctx.lineWidth = 1.5; ctx.stroke(); ctx.setLineDash([]);
      }
      ctx.lineWidth = 1;
      ctx.fillStyle = '#071018';
      ctx.fillText(txt, x, y + 0.5);
      ctx.globalAlpha = 1;
    }
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
  }

  // ---------- movable range profile ----------
  // A box the user drags across the chart. It profiles ONLY the candles it
  // covers, so you can park it over a stretch and read where the volume
  // actually traded, independently of the session profile on the right.
  // Stored as the timestamps of its first and last bar, so it stays over the
  // same candles when the timeframe, zoom or scroll changes.
  rangeIdx() {
    const s = this.app.settings, series = this.app.series;
    if (s.rangeFrom == null || s.rangeTo == null) return null;
    const a = series.indexAt(s.rangeFrom), b = series.indexAt(s.rangeTo);
    if (a < 0 || b < 0) return null;
    return { from: Math.min(a, b), to: Math.max(a, b) };
  }

  // Park it over the middle of the screen the first time it is switched on.
  initRange() {
    const [i0, i1] = this.visibleRange();
    const span = Math.max(5, Math.round((i1 - i0) / 3));
    const mid = Math.round((i0 + i1) / 2);
    this.setRange(Math.max(0, mid - (span >> 1)), Math.min(this.lastIdx, mid + (span >> 1)));
  }

  setRange(from, to) {
    const s = this.app.settings, bars = this.bars;
    from = Math.max(0, Math.min(this.lastIdx, from));
    to = Math.max(0, Math.min(this.lastIdx, to));
    if (to - from < 1) to = Math.min(this.lastIdx, from + 1);
    s.rangeFrom = bars[from]?.t ?? null;
    s.rangeTo = bars[to]?.t ?? null;
    this.app.saveSettings?.();
    this.dirty = true;
  }

  // Screen box for the current range, or null when it is off.
  rangeBox() {
    const r = this.rangeIdx();
    if (!r) return null;
    const x0 = this.xOf(r.from) - this.barW / 2, x1 = this.xOf(r.to) + this.barW / 2;
    return { ...r, x0, x1 };
  }

  drawRange(main) {
    const ctx = this.ctx, inst = this.app.inst;
    if (this.app.settings.rangeFrom == null) this.initRange();
    const box = this.rangeBox();
    if (!box) return;
    const { from, to, x0, x1 } = box;
    const top = main.y, bot = main.y + main.h;
    ctx.save();
    // the covered candles, tinted
    ctx.fillStyle = 'rgba(96,165,250,0.07)';
    ctx.fillRect(x0, top, x1 - x0, main.h);
    ctx.strokeStyle = 'rgba(96,165,250,0.55)'; ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(Math.round(x0) + 0.5, top); ctx.lineTo(Math.round(x0) + 0.5, bot);
    ctx.moveTo(Math.round(x1) + 0.5, top); ctx.lineTo(Math.round(x1) + 0.5, bot);
    ctx.stroke();
    // grab handles
    ctx.fillStyle = 'rgba(96,165,250,0.85)';
    for (const x of [x0, x1]) ctx.fillRect(Math.round(x) - 2, (top + bot) / 2 - 14, 4, 28);

    // the profile of just these bars
    let row = this.effectiveRow();
    while (row * this.pxPerPrice < 3) row *= 2;
    const vp = volumeProfile(this.bars, from, to, inst.step, row);
    if (vp) {
      let max = 1e-9, total = 0, net = 0;
      for (const [, c] of vp.rows) { const v = c[0] + c[1]; if (v > max) max = v; total += v; net += c[1] - c[0]; }
      const width = Math.max(60, Math.min(220, (x1 - x0) * 0.55));
      for (const [k, c] of vp.rows) {
        const lo = k * row, hi = lo + row, v = c[0] + c[1];
        const yTop = this.y(hi), h = Math.max(1, this.y(lo) - yTop - 1);
        if (yTop > bot || yTop + h < top) continue;
        const w = (v / max) * width;
        const isPoc = k === vp.poc, inVa = k >= vp.val && k <= vp.vah;
        ctx.fillStyle = isPoc ? 'rgba(250,204,21,0.8)' : inVa ? 'rgba(96,165,250,0.45)' : 'rgba(96,165,250,0.22)';
        ctx.fillRect(x0, yTop, w, h);
      }
      const poc = vp.poc * row + row / 2;
      const yp = this.y(poc);
      if (yp >= top && yp <= bot) {
        ctx.strokeStyle = C.poc; ctx.setLineDash([6, 3]);
        ctx.beginPath(); ctx.moveTo(x0, Math.round(yp) + 0.5); ctx.lineTo(x1, Math.round(yp) + 0.5); ctx.stroke();
        ctx.setLineDash([]);
      }
      // one summary line above the box
      ctx.font = `600 10px ${MONO}`;
      const label = `RANGE ${to - from + 1} bars · vol ${fmtQty(total)} · Δ ${net >= 0 ? '+' : ''}${fmtQty(net)} · POC ${poc.toFixed(inst.priceDp)}`;
      const w = ctx.measureText(label).width + 10;
      const lx = Math.min(Math.max(0, x0), this.L.plotW - w);
      ctx.fillStyle = 'rgba(10,14,23,0.85)';
      ctx.fillRect(lx, top + 2, w, 14);
      ctx.fillStyle = net >= 0 ? C.up : C.down;
      ctx.fillText(label, lx + 5, top + 12);
    }
    ctx.restore();
  }

  // Which part of the range box a point is on: an edge, the middle, or nothing.
  hitRange(m) {
    if (!this.app.settings.rangeTool || !this.L) return null;
    const main = this.L.main;
    if (m.y < main.y || m.y > main.y + main.h || m.x > this.L.plotW) return null;
    const box = this.rangeBox();
    if (!box) return null;
    if (Math.abs(m.x - box.x0) <= 5) return 'left';
    if (Math.abs(m.x - box.x1) <= 5) return 'right';
    if (m.x > box.x0 && m.x < box.x1) return 'move';
    return null;
  }

  drawLastPrice() {
    const b = this.bars[this.lastIdx]; if (!b) return;
    const ctx = this.ctx, y = Math.round(this.y(b.c)) + 0.5;
    ctx.strokeStyle = b.c >= b.o ? C.up : C.down; ctx.setLineDash([2, 3]);
    ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(this.L.plotW, y); ctx.stroke(); ctx.setLineDash([]);
  }

  drawDelta(p, i0, i1) {
    const ctx = this.ctx, plotW = this.L.plotW;
    ctx.fillStyle = C.pane; ctx.fillRect(0, p.y, this.W, p.h);
    let m = 1e-9;
    for (let i = i0; i <= i1; i++) m = Math.max(m, Math.abs(delta(this.bars[i])));
    m *= this.scaleOf(p.id);
    const mid = p.y + p.h / 2, sc = (p.h / 2 - 4) / m;
    const w = Math.max(1, Math.floor(this.barW * 0.72));
    ctx.save(); ctx.beginPath(); ctx.rect(0, p.y, plotW, p.h); ctx.clip();
    ctx.strokeStyle = C.grid; ctx.beginPath(); ctx.moveTo(0, mid + 0.5); ctx.lineTo(plotW, mid + 0.5); ctx.stroke();
    for (let i = i0; i <= i1; i++) {
      if (this.bars[i].nd) continue; // delta unknown: leave a gap rather than a fake zero
      const d = delta(this.bars[i]), x = this.xOf(i), h = d * sc;
      ctx.fillStyle = d >= 0 ? C.up : C.down;
      ctx.fillRect(Math.round(x - w / 2), d >= 0 ? mid - h : mid, w, Math.max(1, Math.abs(h)));
    }
    ctx.restore();
    this.paneAxis(p, [m, 0, -m]);
    const hv = this.hoverIdx() ?? this.lastIdx, hb = this.bars[hv];
    if (hb.nd) this.paneTitle(p, 'DELTA', 'n/a (not recorded)', C.text);
    else this.paneTitle(p, 'DELTA', fmtQty(delta(hb)), delta(hb) >= 0 ? C.up : C.down);
  }

  drawCvd(p, i0, i1) {
    const ctx = this.ctx, plotW = this.L.plotW, anchor = this.app.settings.cvdAnchor;
    ctx.fillStyle = C.pane; ctx.fillRect(0, p.y, this.W, p.h);
    let cvd = this.app.derived.cvd, reset = this.app.derived.cvdReset;
    if (!cvd) return;
    if (anchor === 'visible') {
      // Re-anchor at the first bar on screen.
      cvd = new Array(this.bars.length); reset = new Uint8Array(this.bars.length);
      let s = 0, known = false;
      for (let i = i0; i <= i1; i++) {
        if (this.bars[i].nd) { cvd[i] = NaN; known = false; continue; }
        if (!known) { s = 0; reset[i] = 1; known = true; }
        s += delta(this.bars[i]); cvd[i] = s;
      }
    }
    // The crossover runs on whatever series the pane is drawing, so it
    // follows the CVD anchor instead of needing its own.
    const ema = this.app.settings.cvdEma
      ? cvdEmaCross(cvd, reset, { fast: this.app.settings.cvdEmaFast, slow: this.app.settings.cvdEmaSlow })
      : null;
    // Fit the accumulation on screen rather than forcing the zero line into
    // range: a session that is 1,200 lots net short squashes its whole shape
    // into a few pixels at the bottom if zero has to stay visible. Zero, and
    // the sign shading with it, is drawn only when it falls inside the fit.
    let lo = Infinity, hi = -Infinity;
    for (let i = i0; i <= i1; i++) if (isFinite(cvd[i])) { lo = Math.min(lo, cvd[i]); hi = Math.max(hi, cvd[i]); }
    // An EMA carries values from before the left edge, so it can sit outside
    // the visible CVD range; fit it too or a cross can land off the pane.
    if (ema) for (let i = i0; i <= i1; i++) for (const v of [ema.fast[i], ema.slow[i]]) {
      if (isFinite(v)) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
    }
    if (!isFinite(lo)) { lo = -1; hi = 1; }
    const pad = (hi - lo) * 0.08;
    lo -= pad; hi += pad;
    if (hi - lo < 1e-9) { hi += 1; lo -= 1; }
    const k = this.scaleOf(p.id);
    if (k !== 1) { const c = (hi + lo) / 2, half = ((hi - lo) / 2) * k; hi = c + half; lo = c - half; }
    const y = (v) => p.y + 5 + ((hi - v) / (hi - lo)) * (p.h - 10);
    ctx.save(); ctx.beginPath(); ctx.rect(0, p.y, plotW, p.h); ctx.clip();
    const zeroIn = lo <= 0 && hi >= 0;
    if (zeroIn) { ctx.strokeStyle = C.grid; ctx.beginPath(); ctx.moveTo(0, Math.round(y(0)) + 0.5); ctx.lineTo(plotW, Math.round(y(0)) + 0.5); ctx.stroke(); }
    // One segment per accumulation run. Area is shaded against zero: green
    // while buyers lead the run, red while sellers do, so a restart at zero
    // reads as a restart rather than a collapse.
    const zeroY = y(0);
    let segStart = i0;
    while (segStart <= i1 && !isFinite(cvd[segStart])) segStart++;
    const flush = (end) => {
      while (end >= segStart && !isFinite(cvd[end])) end--;
      if (end < segStart) return;
      const path = new Path2D();
      for (let i = segStart; i <= end; i++) { const x = this.xOf(i); i === segStart ? path.moveTo(x, y(cvd[i])) : path.lineTo(x, y(cvd[i])); }
      if (zeroIn) {
        const area = new Path2D(path);
        area.lineTo(this.xOf(end), zeroY); area.lineTo(this.xOf(segStart), zeroY); area.closePath();
        for (const [top, h, col] of [[p.y, zeroY - p.y, 'rgba(31,209,138,0.18)'], [zeroY, p.y + p.h - zeroY, 'rgba(240,67,90,0.18)']]) {
          ctx.save(); ctx.beginPath(); ctx.rect(0, top, plotW, h); ctx.clip();
          ctx.fillStyle = col; ctx.fill(area); ctx.restore();
        }
      }
      ctx.strokeStyle = '#60a5fa'; ctx.lineWidth = 1.5; ctx.stroke(path); ctx.lineWidth = 1;
    };
    for (let i = i0 + 1; i <= i1; i++) {
      if (reset[i]) {
        flush(i - 1); segStart = i;
        const x = Math.round(this.xOf(i) - this.barW / 2) + 0.5;
        ctx.strokeStyle = 'rgba(148,163,184,0.5)'; ctx.setLineDash([2, 3]);
        ctx.beginPath(); ctx.moveTo(x, p.y); ctx.lineTo(x, p.y + p.h); ctx.stroke(); ctx.setLineDash([]);
        ctx.font = `600 9.5px ${MONO}`; ctx.fillStyle = '#94a3b8';
        // After a no-delta stretch this is where recorded delta begins, not a session reset.
        ctx.fillText(isFinite(cvd[i - 1]) ? `RESET ${this.app.inst.session.label} (was ${fmtQty(cvd[i - 1])})` : 'DELTA RECORDED FROM HERE', x + 5, p.y + 26);
      }
    }
    flush(i1);
    if (zeroIn) { ctx.font = `9.5px ${MONO}`; ctx.fillStyle = '#56627c'; ctx.fillText('0', plotW - 12, zeroY - 3); }
    // The crossover pair over the line, with a triangle where they cross.
    // Each line breaks wherever its run does, so a session reset is a gap
    // rather than a stroke back across the pane.
    if (ema) {
      const run = (arr, col) => {
        ctx.strokeStyle = col; ctx.lineWidth = 1.2; ctx.beginPath();
        let pen = false;
        for (let i = i0; i <= i1; i++) {
          const v = arr[i];
          if (!isFinite(v)) { pen = false; continue; }
          const x = this.xOf(i), yv = y(v);
          pen ? ctx.lineTo(x, yv) : ctx.moveTo(x, yv);
          pen = true;
        }
        ctx.stroke(); ctx.lineWidth = 1;
      };
      run(ema.slow, C.emaSlow); run(ema.fast, C.emaFast);
      for (const c of ema.crosses) {
        if (c.i < i0 || c.i > i1) continue;
        const x = this.xOf(c.i), yv = y((c.fast + c.slow) / 2), up = c.dir === 'bull', r = 5;
        ctx.beginPath();
        if (up) { ctx.moveTo(x, yv - r); ctx.lineTo(x + r, yv + r); ctx.lineTo(x - r, yv + r); }
        else { ctx.moveTo(x, yv + r); ctx.lineTo(x + r, yv - r); ctx.lineTo(x - r, yv - r); }
        ctx.closePath();
        // The marker sits where the two lines meet, so it needs its own edge
        // to stay readable against them.
        ctx.fillStyle = up ? C.up : C.down; ctx.fill();
        ctx.strokeStyle = C.pane; ctx.lineWidth = 1.2; ctx.stroke(); ctx.lineWidth = 1;
      }
    }
    const sig = this.app.settings.cvdSignal, pr = this.app.derived.pressure;
    if (sig && pr) {
      // Control strip along the bottom: one cell per bar, colour = state, opacity = strength.
      const w = Math.max(1, this.barW), yS = p.y + p.h - 5;
      for (let i = i0; i <= i1; i++) {
        const st = pr[i]; if (!st || st.state === 'neutral') continue;
        ctx.fillStyle = `rgba(${STATE_RGB[st.state]},${0.3 + 0.7 * st.strength})`;
        ctx.fillRect(this.xOf(i) - w / 2, yS, w, 4);
      }
      // Divergence segments between the two CVD pivots (same session only).
      for (const dv of this.app.derived.divergences || []) {
        if (dv.to < i0 || dv.from > i1 || reset.slice(dv.from + 1, dv.to + 1).some(Boolean)) continue;
        const col = dv.type === 'bullish' ? C.up : C.down;
        ctx.strokeStyle = col; ctx.lineWidth = 1.5; ctx.setLineDash([4, 3]);
        ctx.beginPath(); ctx.moveTo(this.xOf(dv.from), y(cvd[dv.from])); ctx.lineTo(this.xOf(dv.to), y(cvd[dv.to])); ctx.stroke();
        ctx.setLineDash([]); ctx.lineWidth = 1;
      }
    }
    ctx.restore();
    this.paneAxis(p, [hi, lo], y);
    const hv = this.hoverIdx() ?? this.lastIdx;
    const label = { session: 'CVD · session', visible: 'CVD · visible', loaded: 'CVD · loaded' }[anchor] || 'CVD';
    this.paneTitle(p, label, fmtQty(cvd[hv] ?? 0), '#60a5fa');
    if (ema) {
      const gap = ema.fast[hv] - ema.slow[hv];
      const cfg = this.app.settings;
      const txt = `EMA ${cfg.cvdEmaFast}/${cfg.cvdEmaSlow} ${isFinite(gap) ? `${gap >= 0 ? '+' : ''}${fmtQty(gap)}` : '--'}`;
      ctx.font = `600 9.5px ${MONO}`;
      ctx.fillStyle = !isFinite(gap) ? C.text : gap >= 0 ? C.up : C.down;
      ctx.fillText(txt, plotW - 8 - ctx.measureText(txt).width, p.y + 13);
    }
    const st = sig && pr?.[hv];
    if (st) {
      const txt = `${STATE_TEXT[st.state]} · ${st.pressure >= 0 ? '+' : ''}${(st.pressure * 100).toFixed(0)}% net aggressor (20 bars)`;
      ctx.font = `600 10px ${MONO}`; ctx.fillStyle = st.state === 'neutral' ? C.text : `rgb(${STATE_RGB[st.state]})`;
      ctx.fillText(txt, 8, p.y + 27);
    }
  }

  paneAxis(p, vals, yFn) {
    const ctx = this.ctx, x = this.L.plotW;
    ctx.fillStyle = C.axisBg; ctx.fillRect(x, p.y, AXIS_W, p.h);
    ctx.fillStyle = C.text; ctx.font = `10px ${MONO}`;
    vals.forEach((v, j) => {
      const y = yFn ? yFn(v) : p.y + 6 + (j / (vals.length - 1)) * (p.h - 12);
      ctx.fillText(fmtQty(v), x + 6, Math.min(p.y + p.h - 3, Math.max(p.y + 10, y + 3)));
    });
  }

  paneTitle(p, name, val, col) {
    const ctx = this.ctx;
    ctx.font = `600 10px ${MONO}`; ctx.fillStyle = C.text; ctx.fillText(name, 8, p.y + 13);
    ctx.fillStyle = col; ctx.fillText(val, 8 + ctx.measureText(name + ' ').width, p.y + 13);
    // Only the maximized pane says so: a hint on every pane would be noise.
    if (this.L.maxed !== p.id) return;
    const hint = 'FULL SCREEN · DOUBLE-CLICK OR ESC TO RESTORE';
    ctx.font = `9.5px ${MONO}`; ctx.fillStyle = '#4b5873';
    ctx.fillText(hint, this.L.plotW - 8 - ctx.measureText(hint).width, p.y + p.h - 8);
  }

  drawDivider(y) {
    const ctx = this.ctx;
    ctx.fillStyle = C.border; ctx.fillRect(0, y, this.W, DIV_H);
    ctx.fillStyle = '#3a4560'; ctx.fillRect(this.L.plotW / 2 - 14, y + 3, 28, 1.5);
  }

  drawPriceAxis(main) {
    const ctx = this.ctx, x = this.L.plotW, inst = this.app.inst;
    ctx.fillStyle = C.axisBg; ctx.fillRect(x, main.y, AXIS_W, main.h);
    ctx.fillStyle = C.border; ctx.fillRect(x, 0, 1, this.H);
    ctx.font = `10px ${MONO}`; ctx.fillStyle = C.text;
    const st = niceStep(this.pMax - this.pMin, main.h / 70);
    const dp = st < 1 ? Math.min(inst.priceDp, Math.ceil(-Math.log10(st))) : 0;
    for (let p = Math.ceil(this.pMin / st) * st; p <= this.pMax; p += st) ctx.fillText(p.toFixed(dp), x + 8, this.y(p) + 3);
    const tag = (price, bg, fg = '#06101c') => {
      const y = this.y(price);
      if (y < main.y || y > main.y + main.h) return;
      ctx.fillStyle = bg; ctx.fillRect(x + 1, y - 8, AXIS_W - 1, 16);
      ctx.fillStyle = fg; ctx.font = `600 10px ${MONO}`; ctx.fillText(price.toFixed(inst.priceDp), x + 6, y + 3.5);
      ctx.font = `10px ${MONO}`;
    };
    const v = this.app.derived.vwap?.[this.lastIdx];
    if (this.app.settings.vwap && v) tag(v.vwap, C.vwap);
    if (this.app.settings.profile && this.profile) tag(this.profile.poc * this.profile.row + this.profile.row / 2, C.poc);
    const b = this.bars[this.lastIdx];
    if (b) tag(b.c, b.c >= b.o ? C.up : C.down);
  }

  // Price per row for the COB and the heatmap: the finest multiple of the
  // tick that keeps a row at least 11px tall at the current vertical zoom.
  // Both use it, so heatmap bands line up with the COB rows beside them.
  rowGroup() {
    const step = this.app.inst.step;
    let g = step;
    for (const m of [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10000]) {
      g = +(step * m).toFixed(10);
      if (g * this.pxPerPrice >= 11) break;
    }
    return g;
  }

  // Current order book on the chart's own price scale (right of the axis):
  // asks red above the price, bids green below, one row per price group.
  // Rows follow the chart's vertical zoom -- the finest grouping that keeps a
  // row at least 11px tall -- so zooming in splits them, zooming out merges.
  drawCob(main) {
    const ctx = this.ctx, book = this.app.book, inst = this.app.inst;
    const x0 = this.L.plotW + AXIS_W, w = this.W - x0;
    ctx.fillStyle = C.axisBg; ctx.fillRect(x0, 0, w, this.H);
    ctx.fillStyle = C.border; ctx.fillRect(x0, 0, 1, this.H);
    if (!book?.ready || !inst) return;
    const g = this.rowGroup();
    const key = `${book.version}|${g}`;
    if (this.cobKey !== key) { this.cobKey = key; this.cobLevels = book.grouped(g, Infinity); }
    const { bids, asks } = this.cobLevels;
    // Bids are grouped down (a row covers [p, p + g)), asks up ((p - g, p]).
    const rows = [];
    for (const [p, q] of bids) { if (p + g < this.pMin) break; if (p <= this.pMax) rows.push({ lo: p, hi: p + g, q, ask: false }); }
    for (const [p, q] of asks) { if (p - g > this.pMax) break; if (p >= this.pMin) rows.push({ lo: p - g, hi: p, q, ask: true }); }
    if (!rows.length) return;
    let maxQ = 0; for (const r of rows) if (r.q > maxQ) maxQ = r.q;
    ctx.save(); ctx.beginPath(); ctx.rect(x0 + 1, main.y, w - 1, main.h); ctx.clip();
    const barMax = w - 6;
    ctx.font = `9px ${MONO}`; ctx.textBaseline = 'middle';
    // When a row is wider than the spread, the best bid and best ask share a
    // band; each then takes half of it (ask on top) instead of the ask being
    // painted over the bid at the touch.
    const band = (r) => Math.round(r.lo / g);
    const askBands = new Set(rows.filter((r) => r.ask).map(band));
    const bidBands = new Set(rows.filter((r) => !r.ask).map(band));
    for (const r of rows) {
      let yTop = this.y(r.hi), yBot = this.y(r.lo);
      const b = band(r);
      if (r.ask && bidBands.has(b)) yBot = (yTop + yBot) / 2;
      if (!r.ask && askBands.has(b)) yTop = (yTop + yBot) / 2;
      const h = Math.max(1, yBot - yTop - 1);
      const len = Math.max(1, (r.q / maxQ) * barMax);
      ctx.fillStyle = r.ask ? 'rgba(240,67,90,0.75)' : 'rgba(31,209,138,0.75)';
      ctx.fillRect(x0 + 3, yTop + 0.5, len, h);
      if (h >= 9) {
        ctx.fillStyle = '#e6edf7';
        ctx.fillText(fmtQty(r.q), x0 + 5, yTop + h / 2 + 0.5);
      }
    }
    ctx.textBaseline = 'alphabetic';
    ctx.restore();
    ctx.fillStyle = C.text; ctx.font = `600 9px ${MONO}`;
    ctx.fillText(`COB ${g}`, x0 + 5, main.y + 11);
  }

  timeTicks() {
    const out = [];
    if (!this.bars.length || !this.L) return out;
    const minGap = 90;
    const every = Math.max(1, Math.ceil(minGap / this.barW));
    const tf = this.app.series.tf;
    // For time bars align to round multiples of the tick span.
    const spanMs = tf.type === 'time' ? tf.ms * every : 0;
    const niceSpans = [60e3, 300e3, 900e3, 1800e3, 3600e3, 7200e3, 14400e3, 21600e3, 43200e3, 86400e3];
    const span = spanMs ? niceSpans.find((s) => s >= spanMs) || 86400e3 : 0;
    for (let i = Math.max(0, this.i0 ?? 0); i <= (this.i1 ?? this.lastIdx); i++) {
      const b = this.bars[i];
      if (span ? b.t % span === 0 : i % every === 0) out.push({ x: this.xOf(i), t: b.t });
    }
    return out;
  }

  fmtTime(t, withDate) {
    const d = new Date(t);
    const hm = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
    if (withDate || (d.getHours() === 0 && d.getMinutes() === 0)) return `${d.getDate()} ${d.toLocaleString('en', { month: 'short' })}${withDate ? ' ' + hm : ''}`;
    return this.app.series.tf.type === 'tick' ? `${hm}:${pad2(d.getSeconds())}` : hm;
  }

  drawTimeAxis() {
    const ctx = this.ctx, y = this.L.timeY;
    ctx.fillStyle = C.axisBg; ctx.fillRect(0, y, this.W, TIME_H);
    ctx.fillStyle = C.border; ctx.fillRect(0, y, this.W, 1);
    ctx.fillStyle = C.text; ctx.font = `10px ${MONO}`; ctx.textAlign = 'center';
    for (const { x, t } of this.timeTicks()) if (x > 20 && x < this.L.plotW - 20) ctx.fillText(this.fmtTime(t), x, y + 15);
    ctx.textAlign = 'left';
  }

  hoverIdx() {
    if (!this.mouse || this.mouse.x > this.L?.plotW) return null;
    const i = Math.round(this.idxAt(this.mouse.x));
    return i >= 0 && i <= this.lastIdx ? i : null;
  }

  drawLegend() {
    const ctx = this.ctx, i = this.hoverIdx() ?? this.lastIdx, b = this.bars[i];
    if (!b) return;
    const dp = this.app.inst.priceDp;
    const parts = [
      ['O', b.o.toFixed(dp)], ['H', b.h.toFixed(dp)], ['L', b.l.toFixed(dp)], ['C', b.c.toFixed(dp)],
      ['V', fmtQty(b.v)], ['Δ', b.nd ? 'n/a' : fmtQty(delta(b))],
    ];
    ctx.font = `11px ${MONO}`;
    let x = 10;
    const y = this.L.main.y + 16;
    ctx.fillStyle = 'rgba(10,14,23,0.7)'; ctx.fillRect(4, y - 12, 420, 17);
    ctx.fillStyle = C.textHi; ctx.fillText(`${this.app.inst.symbol} · ${this.app.series.tf.label}`, x, y);
    x += ctx.measureText(`${this.app.inst.symbol} · ${this.app.series.tf.label}`).width + 12;
    const col = b.c >= b.o ? C.up : C.down;
    for (const [k, v] of parts) {
      ctx.fillStyle = C.text; ctx.fillText(k, x, y); x += ctx.measureText(k).width + 3;
      ctx.fillStyle = k === 'Δ' ? (delta(b) >= 0 ? C.up : C.down) : col; ctx.fillText(v, x, y); x += ctx.measureText(v).width + 10;
    }
    // Second line: notes about what is on screen rather than about this bar.
    const notes = [];
    if (this.fpMode === false && this.app.settings.footprint && this.barW < 62) {
      notes.push(['scroll to zoom in for footprint', '#4b5873']);
    }
    // Absorption holds far less often than a chart of absorption bands looks
    // like it does, so the rate is stated outright. It counts every absorbed
    // level the visible sessions produced, including the ones no budget was
    // left to draw.
    const ar = this.app.settings.absorbBands ? this.absorbRate : null;
    if (ar) {
      const pct = (ar.held / ar.all) * 100;
      notes.push([`absorption held ${ar.held}/${ar.all} (${pct.toFixed(0)}%) on screen`,
        pct >= 50 ? C.up : '#8392ad']);
      // What is actually painted, next to what those days produced. The two
      // never match -- a held band runs to the right edge so it is always in
      // view, a failed one is a stub back at the bar it broke on -- and
      // saying so is the only way the picture stops overstating the signal.
      notes.push([`drawn ${ar.drawnHeld} holding / ${ar.drawnFailed} failed of ${ar.all - ar.held} failures`,
        '#8392ad']);
    }
    // Exhaustion is held to the same account, and for the same reason: it
    // fails more often than it holds, and the drawn mix cannot show that.
    const xr = this.app.settings.exhaustZones ? this.exhaustRate : null;
    if (xr) {
      const pct = (xr.held / xr.all) * 100;
      notes.push([`exhaustion held ${xr.held}/${xr.all} (${pct.toFixed(0)}%) on screen`,
        pct >= 50 ? C.up : '#8392ad']);
    }
    // Gamma gets no hit rate because there is nothing to measure one on: the
    // chain API serves a live snapshot and keeps no history. What the note
    // does carry is the three things that decide whether the lines mean
    // anything at all -- which expiry they are from, how stale the snapshot
    // is, and the futures basis every level was shifted by.
    const g = this.app.settings.gammaLevels ? this.app.derived.gamma : null;
    if (g) {
      const age = (Date.now() - (g.fetchedAt || 0)) / 1000;
      // With the regime panel up, the expiry and the regime are already on
      // screen in larger type. Repeating them here only made this note long
      // enough to run under the panel, since a single note cannot wrap.
      const bits = this.gammaHudH()
        ? ['γ']
        : [`γ ${this.app.derived.chain?.symbol || ''} ${g.expiry || ''} ${g.dte.toFixed(1)}dte`,
          `dealers ${g.totals.regime} γ (assumed)`];
      bits.push(`PCR ${g.totals.pcr.toFixed(2)}`);
      if (g.shift) bits.push(`basis ${g.shift > 0 ? '+' : ''}${g.shift.toFixed(1)}`);
      if (g.basisOff) bits.push('BASIS OFF >2%: levels NOT shifted');
      if (age > 180) bits.push(`chain ${Math.round(age / 60)}m old`);
      notes.push([bits.join(' · '), g.basisOff ? C.down : '#8392ad']);
    } else if (this.app.settings.gammaLevels && this.app.derived.chainError) {
      notes.push([`option chain: ${this.app.derived.chainError}`, C.down]);
    }
    // Wrapped, not clipped: with both lasting overlays on, three notes are
    // wider than the plot and the last one used to run out under the price
    // axis -- which is exactly the line that states the base rate.
    // The regime panel sits in the top right corner the notes would otherwise
    // wrap into, so they wrap short of it while it is up.
    const wrapW = this.L.plotW - (this.gammaHudH() ? 248 : 0);
    let nx = 10, ny = y + 16;
    for (const [txt, fill] of notes) {
      const w = ctx.measureText(txt).width;
      if (nx > 10 && nx + w > wrapW) { nx = 10; ny += 12; }
      ctx.fillStyle = fill; ctx.fillText(txt, nx, ny);
      nx += w + 14;
    }
  }

  drawCrosshair() {
    const m = this.mouse; if (!m || this.drag) return;
    const ctx = this.ctx, { plotW, timeY } = this.L;
    if (m.x > plotW || m.y > timeY) return;
    ctx.strokeStyle = C.cross; ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(Math.round(m.x) + 0.5, 0); ctx.lineTo(Math.round(m.x) + 0.5, timeY);
    ctx.moveTo(0, Math.round(m.y) + 0.5); ctx.lineTo(plotW, Math.round(m.y) + 0.5);
    ctx.stroke(); ctx.setLineDash([]);
    ctx.font = `10px ${MONO}`;
    const main = this.L.main;
    if (m.y >= main.y && m.y <= main.y + main.h) {
      ctx.fillStyle = '#2a3550'; ctx.fillRect(plotW + 1, m.y - 8, AXIS_W - 1, 16);
      ctx.fillStyle = '#fff'; ctx.fillText(this.pAt(m.y).toFixed(this.app.inst.priceDp), plotW + 6, m.y + 3.5);
    }
    const i = this.hoverIdx();
    if (i != null) {
      const label = this.fmtTime(this.bars[i].t, true);
      const w = ctx.measureText(label).width + 12;
      ctx.fillStyle = '#2a3550'; ctx.fillRect(m.x - w / 2, timeY + 1, w, TIME_H - 1);
      ctx.fillStyle = '#fff'; ctx.textAlign = 'center'; ctx.fillText(label, m.x, timeY + 15); ctx.textAlign = 'left';
    }
  }

  // ---------- interaction ----------
  // Blow one sub-pane up to the whole canvas, or come back. Passing the id
  // already showing restores, so the same gesture toggles.
  toggleMax(id) {
    this.maxPane = this.maxPane === id ? null : id;
    this.heatKey = '';          // the heatmap bitmap is sized to the main pane
    this.dirty = true;
  }

  resetView() {
    this.barW = 9; this.scrollPx = 0; this.manualPrice = null; this.paneK = {}; this.dirty = true;
  }

  zoomTime(factor, x) {
    const L = this.L || this.layout();
    const iM = this.idxAt(x);
    this.barW = Math.min(220, Math.max(1.2, this.barW * factor));
    this.scrollPx = x - L.plotW + this.rightPad(L.plotW) + (this.lastIdx - iM) * this.barW;
    this.clampScroll();
    this.dirty = true;
  }

  clampScroll() {
    const maxS = Math.max(0, this.bars.length * this.barW - 50);
    // Scrolling forward runs until every bar has left the screen, so a session
    // can always be pushed off entirely. Half a plot width was not enough when
    // the previous session filled more than half of it, and stopping with the
    // last bar still on screen left a few candles stuck at the edge.
    // Double-click, or Reset, comes back.
    const minS = -Math.max(this.L.plotW * 0.5,
      this.L.plotW - this.rightPad(this.L.plotW) + this.barW * 2);
    this.scrollPx = Math.min(maxS, Math.max(minS, this.scrollPx));
  }

  // Keep the viewport steady when a new bar opens while the user is scrolled back.
  onNewBar() { if (this.scrollPx > 0.5) this.scrollPx += this.barW; }

  hitDivider(y) {
    for (const p of this.L?.panes || []) if (p.div != null && y >= p.div - 2 && y <= p.div + DIV_H + 2) return p;
    return null;
  }

  // The pane a y belongs to, and its vertical zoom.
  paneAt(y) {
    for (const p of this.L?.panes || []) if (y >= p.y && y < p.y + p.h) return p;
    return null;
  }

  scaleOf(id) { return this.paneK[id] || 1; }

  bindEvents() {
    const cv = this.cv;
    const pos = (e) => { const r = cv.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
    cv.addEventListener('mousemove', (e) => {
      const m = pos(e); this.mouse = m; this.dirty = true;
      const d = this.drag;
      if (!d) {
        const hit = this.hitRange(m);
        cv.style.cursor = hit === 'move' ? 'grab' : hit ? 'col-resize'
          : this.hitDivider(m.y) ? 'row-resize' : m.x > this.L?.plotW ? 'ns-resize' : m.y > this.L?.timeY ? 'ew-resize' : 'crosshair';
        return;
      }
      const dx = m.x - d.x, dy = m.y - d.y;
      if (d.kind === 'pan') {
        this.scrollPx = d.scroll + dx; this.clampScroll();
        // The price scale has no height while a pane is maximized, so dragging
        // up and down there must not drag the hidden chart's prices with it.
        if (this.manualPrice && !this.L.maxed) {
          const dp = dy / this.pxPerPrice;
          this.manualPrice = { max: d.price.max + dp, min: d.price.min + dp };
        }
      } else if (d.kind === 'price') {
        const f = Math.exp(dy * 0.006);
        const mid = (d.price.max + d.price.min) / 2, half = ((d.price.max - d.price.min) / 2) * f;
        this.manualPrice = { max: mid + half, min: mid - half };
      } else if (d.kind === 'paneScale') {
        // Same feel as the price axis: drag down to zoom out.
        this.paneK[d.id] = Math.min(50, Math.max(0.02, d.k * Math.exp(dy * 0.006)));
      } else if (d.kind === 'time') {
        this.barW = Math.min(220, Math.max(1.2, d.barW * Math.exp(-dx * 0.01)));
      } else if (d.kind === 'range') {
        // Whole bars, so the box always lines up with the candles it profiles.
        const step = Math.round(dx / this.barW);
        if (d.edge === 'move') this.setRange(d.from + step, d.to + step);
        else if (d.edge === 'left') this.setRange(Math.min(d.from + step, d.to - 1), d.to);
        else this.setRange(d.from, Math.max(d.to + step, d.from + 1));
      } else if (d.kind === 'div') {
        const s = this.app.settings, key = d.pane.hk;
        s[key] = Math.min(this.H * 0.45, Math.max(36, d.h - dy));
        this.app.saveSettings?.();
        this.heatKey = '';
      }
    });
    cv.addEventListener('mousedown', (e) => {
      const m = pos(e);
      const pane = this.hitDivider(m.y);
      const price = { max: this.pMax, min: this.pMin };
      const axis = !pane && m.x > this.L.plotW ? this.paneAt(m.y) : null;
      const onRange = this.hitRange(m);
      if (onRange) {
        const r = this.rangeIdx();
        this.drag = { kind: 'range', edge: onRange, from: r.from, to: r.to, x: m.x, y: m.y };
      }
      else if (pane) this.drag = { kind: 'div', pane, y: m.y, h: this.app.settings[pane.hk] };
      // The axis strip belongs to the pane beside it: only the main pane's
      // scales price, a sub-pane's scales that pane's own values.
      else if (axis && axis.id !== 'main') this.drag = { kind: 'paneScale', id: axis.id, y: m.y, k: this.scaleOf(axis.id) };
      else if (m.x > this.L.plotW) this.drag = { kind: 'price', y: m.y, price };
      else if (m.y > this.L.timeY) this.drag = { kind: 'time', x: m.x, barW: this.barW };
      else this.drag = { kind: 'pan', x: m.x, y: m.y, scroll: this.scrollPx, price: this.manualPrice || price };
      this.drag.x ??= m.x; this.drag.y ??= m.y;
    });
    window.addEventListener('mouseup', () => { this.drag = null; this.dirty = true; });
    cv.addEventListener('mouseleave', () => { this.mouse = null; this.dirty = true; });
    // Double-click a sub-pane to blow it up to the full canvas, again to come
    // back. On the price chart it keeps its old job of resetting the view.
    cv.addEventListener('dblclick', (e) => {
      const p = this.paneAt(pos(e).y);
      if (p && p.id !== 'main') this.toggleMax(p.id);
      else this.resetView();
    });
    cv.addEventListener('wheel', (e) => {
      e.preventDefault();
      const m = pos(e);
      const sub = m.x > this.L.plotW ? this.paneAt(m.y) : null;
      if (sub && sub.id !== 'main') {
        this.paneK[sub.id] = Math.min(50, Math.max(0.02, this.scaleOf(sub.id) * Math.exp(e.deltaY * 0.0015)));
      } else if (e.ctrlKey || e.metaKey || m.x > this.L.plotW) {
        const f = Math.exp(e.deltaY * 0.0015);
        const pm = this.pAt(Math.min(m.y, this.L.main.y + this.L.main.h));
        const max = this.pMax, min = this.pMin;
        this.manualPrice = { max: pm + (max - pm) * f, min: pm - (pm - min) * f };
      } else if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
        this.scrollPx += (e.shiftKey ? e.deltaY : e.deltaX) * 0.8; this.clampScroll();
      } else {
        this.zoomTime(Math.exp(-e.deltaY * 0.0015), m.x);
      }
      this.dirty = true;
    }, { passive: false });
  }
}
