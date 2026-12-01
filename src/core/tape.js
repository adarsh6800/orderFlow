// Tape read: every order-flow signal on the chart, scored and added up.
//
// This DESCRIBES the balance of evidence on the tape right now. It is not a
// forecast and it is not advice: each component is a measurement, the weights
// are a stated opinion about which measurements matter, and `reliability`
// carries what the backtest actually found about them (weak, mostly).
//
// Every component returns a score in [-1, +1] (negative = bearish) plus the
// numbers behind it, so a reading can always be taken apart and checked.
import { delta } from './bars.js';
import { bigPlayers, cvdDivergences, marketStructure } from './indicators.js';
import { volumeProfile, sessionVwap } from './analytics.js';

const clamp = (v, lo = -1, hi = 1) => Math.max(lo, Math.min(hi, v));
const sum = (a) => a.reduce((x, y) => x + y, 0);
const median = (a) => { if (!a.length) return 0; const s = [...a].sort((x, y) => x - y); return s[s.length >> 1]; };

// Weights: how much each component counts. Order-flow lore rates aggression
// and its agreement with price highest; location and structure are context.
export const WEIGHTS = {
  recentDelta: 3,     // who is crossing the spread right now
  deltaAgreement: 3,  // does price go with that aggression, or absorb it
  sessionDelta: 2,    // the day's net aggression
  bigPlayers: 2,      // large one-sided prints, by side and kind
  divergence: 2,      // aggression fading at the extremes
  structure: 1.5,     // higher highs / lower lows
  location: 1.5,      // where price sits in the day's value
};

// ---------- components ----------

// Net aggressor share over the last `len` bars, and over the session.
function deltaShare(bars, from) {
  const seg = bars.slice(from).filter((b) => !b.nd);
  const v = sum(seg.map((b) => b.v));
  if (!seg.length || v <= 0) return null;
  return { share: sum(seg.map(delta)) / v, vol: v, bars: seg.length };
}

// Aggression vs what price did with it. Sellers pressing AND price falling is
// initiative (continuation); sellers pressing while price holds is absorption
// (the passive side is winning), which points the other way.
function agreement(bars, from, atr) {
  const d = deltaShare(bars, from);
  if (!d || atr <= 0) return null;
  const seg = bars.slice(from);
  const moved = (seg.at(-1).c - seg[0].o) / atr;
  const pressing = Math.abs(d.share) >= 0.08;
  if (!pressing) return { score: 0, share: d.share, moved, kind: 'balanced' };
  const same = Math.sign(moved) === Math.sign(d.share) && Math.abs(moved) >= 0.3;
  // Initiative: score with the aggressor. Absorption: score against them.
  const mag = clamp(Math.abs(d.share) / 0.3);
  return same
    ? { score: Math.sign(d.share) * mag, share: d.share, moved, kind: 'initiative' }
    : { score: -Math.sign(d.share) * mag * 0.8, share: d.share, moved, kind: 'absorbed' };
}

// Big-player marks in the recent window, weighted by how outsized they were.
// `absorbed` points at the passive winner, `initiative` at the aggressor --
// both are already encoded in each mark's `role`.
function bigPlayerBalance(bars, inst, from) {
  const marks = bigPlayers(bars, inst.step, inst.defaultRow, { mult: 4, live: false }).filter((e) => e.i >= from);
  if (!marks.length) return null;
  const w = marks.map((e) => (e.role === 'buyer' ? 1 : -1) * Math.min(4, e.ratio / 4));
  const net = sum(w), gross = sum(w.map(Math.abs));
  return { score: gross > 0 ? clamp(net / gross) : 0, buyers: marks.filter((e) => e.role === 'buyer').length, sellers: marks.filter((e) => e.role === 'seller').length, n: marks.length };
}

// Divergences confirmed inside the window, newest counting most.
function divergenceScore(bars, from) {
  const all = cvdDivergences(bars).filter((d) => d.to >= from && d.from >= from);
  if (!all.length) return null;
  let s = 0;
  all.forEach((d, i) => { s += (d.type === 'bullish' ? 1 : -1) * (0.5 + 0.5 * (i + 1) / all.length); });
  return { score: clamp(s / all.length), bullish: all.filter((d) => d.type === 'bullish').length, bearish: all.filter((d) => d.type === 'bearish').length };
}

// Higher highs and higher lows, or the opposite, over the recent pivots.
function structureScore(bars, from) {
  const { pivots } = marketStructure(bars, 3);
  const recent = pivots.filter((p) => p.i >= from);
  const highs = recent.filter((p) => p.kind === 'H'), lows = recent.filter((p) => p.kind === 'L');
  if (highs.length < 2 || lows.length < 2) return null;
  const hh = highs.at(-1).price > highs.at(-2).price, hl = lows.at(-1).price > lows.at(-2).price;
  const lh = highs.at(-1).price < highs.at(-2).price, ll = lows.at(-1).price < lows.at(-2).price;
  const score = (hh && hl) ? 1 : (lh && ll) ? -1 : (hh || hl) ? 0.4 : (lh || ll) ? -0.4 : 0;
  return { score, pattern: (hh && hl) ? 'higher highs and lows' : (lh && ll) ? 'lower highs and lows' : 'mixed' };
}

// Where price sits against the session's value area and VWAP.
function locationScore(bars, inst, from) {
  const vp = volumeProfile(bars, from, bars.length - 1, inst.step, inst.defaultRow);
  if (!vp) return null;
  const row = inst.defaultRow;
  const poc = vp.poc * row + row / 2, vah = vp.vah * row + row / 2, val = vp.val * row + row / 2;
  const vw = sessionVwap(bars, () => bars[from].t);
  const vwap = vw?.[bars.length - 1] ?? null;
  const px = bars.at(-1).c;
  let score = 0;
  if (px > vah) score += 0.6; else if (px < val) score -= 0.6;
  if (vwap != null) score += px > vwap ? 0.4 : -0.4;
  return { score: clamp(score), price: px, poc, vah, val, vwap };
}

// ---------- the read ----------

export function readTape(bars, inst, { recent = 30, sessionStart = 0 } = {}) {
  const usable = bars.filter((b) => !b.nd && b.fp && b.full).length;
  const out = { components: [], score: 0, label: 'no read', bars: bars.length, withDelta: usable };
  if (bars.length < 30) { out.why = 'not enough bars'; return out; }
  if (usable < 20) { out.why = 'this chart has no buy/sell split (exchange history only), so there is no order flow to read'; return out; }

  const from = Math.max(sessionStart, 0);
  const recentFrom = Math.max(from, bars.length - recent);
  const ranges = bars.slice(-200).map((b) => b.h - b.l).filter((x) => x > 0);
  const atr = median(ranges) || 1e-9;

  const add = (name, res, detail) => { if (res) out.components.push({ name, score: clamp(res.score ?? 0), weight: WEIGHTS[name], detail }); };

  const rd = deltaShare(bars, recentFrom);
  if (rd) add('recentDelta', { score: clamp(rd.share / 0.3) }, `last ${rd.bars} bars: ${(rd.share * 100).toFixed(0)}% net aggressor on ${Math.round(rd.vol).toLocaleString()} volume`);

  const ag = agreement(bars, recentFrom, atr);
  if (ag) add('deltaAgreement', ag, `${ag.kind}: ${(ag.share * 100).toFixed(0)}% aggression with price ${ag.moved >= 0 ? '+' : ''}${ag.moved.toFixed(2)} ATR`);

  const sd = deltaShare(bars, from);
  if (sd) add('sessionDelta', { score: clamp(sd.share / 0.2) }, `session: ${(sd.share * 100).toFixed(0)}% net aggressor over ${sd.bars} bars`);

  const bp = bigPlayerBalance(bars, inst, from);
  if (bp) add('bigPlayers', bp, `${bp.buyers} buyer vs ${bp.sellers} seller marks (${bp.n} total)`);

  const dv = divergenceScore(bars, from);
  if (dv) add('divergence', dv, `${dv.bullish} bullish, ${dv.bearish} bearish`);

  const st = structureScore(bars, from);
  if (st) add('structure', st, st.pattern);

  const lo = locationScore(bars, inst, from);
  if (lo) add('location', lo, `price ${lo.price.toFixed(inst.priceDp)} vs VAH ${lo.vah.toFixed(inst.priceDp)} / POC ${lo.poc.toFixed(inst.priceDp)} / VAL ${lo.val.toFixed(inst.priceDp)}`);

  const totalW = sum(out.components.map((c) => c.weight));
  out.score = totalW ? Math.round((sum(out.components.map((c) => c.score * c.weight)) / totalW) * 100) : 0;
  // Deliberately wide neutral band: below this the components disagree enough
  // that calling a side would be reading noise.
  out.label = out.score >= 35 ? 'bullish' : out.score <= -35 ? 'bearish' : 'mixed / no clear side';
  out.agree = out.components.filter((c) => Math.sign(c.score) === Math.sign(out.score) && c.score !== 0).length;
  out.disagree = out.components.filter((c) => Math.sign(c.score) === -Math.sign(out.score) && c.score !== 0).length;
  out.reliability = 'Measured, not assumed: on 6 sessions across 20-40 instruments these components showed no edge that survived testing '
    + '(absorbed marks +0.14 ATR at 15m, t=3.3, but flat by 2h and absent in BTC; initiative weakly negative; all marks pooled, nothing). '
    + 'Treat this as a description of the tape, not a prediction.';
  return out;
}
