// Option-gamma structure from an option chain: the dealer-hedging levels a
// chart can be read against -- call wall, put wall, gamma flip, max pain --
// and the per-strike profile they are derived from. Pure functions; the chain
// is fetched server-side (see feeds/dhan-options.js).
//
// WHAT IS MEASURED AND WHAT IS ASSUMED, because the two are easy to confuse
// here and the difference decides how much the lines are worth:
//
//  MEASURED. Open interest per strike, per side, and the option's gamma, both
//  straight from the exchange via Dhan. Nothing is modelled to get the walls
//  or max pain -- they are counts and a payout sum over real OI.
//
//  ASSUMED. Who is on which side of that OI. Every published gamma-exposure
//  number, this one included, assumes market makers are LONG the call OI and
//  SHORT the put OI, because the exchange never publishes the dealer split.
//  That single assumption is what turns OI into a sign, and the sign is what
//  the whole "long gamma pins, short gamma amplifies" reading rests on. When
//  it is wrong -- a day when customers are the ones selling calls, say -- the
//  net-gamma sign is wrong with it, and the flip level is meaningless. The
//  walls and max pain do not depend on it at all, which is why they are
//  drawn solid and the flip is drawn dashed.
//
//  NOT MEASURED HERE AT ALL: whether any of it predicts anything. Absorption
//  and exhaustion in indicators.js carry hit rates because 35 sessions of
//  footprints were on disk to measure them on. There is no option-chain
//  history to measure these on -- the API serves only a live snapshot -- so no
//  rate is claimed anywhere in the UI. The server records a snapshot every
//  refresh so that this becomes answerable later.
//
// OI UNITS. Dhan reports `oi` and `volume` in UNITS (shares), not lots, so
// exposure needs no lot multiplier; `lot` here only converts counts back into
// lots for display.

const SQ2PI = Math.sqrt(2 * Math.PI);
const DAY = 86_400_000;
const YEAR_MS = 365 * DAY;

// Black-Scholes gamma, ACT/365. Used ONLY to evaluate the gamma profile at
// prices other than the current spot, which is what a zero-gamma level needs
// and a chain snapshot cannot give. Checked against Dhan's own greeks over a
// live NIFTY chain: same formula, median ratio 0.95 across 171 strikes with
// real OI, so the shape this traces is theirs.
export function bsGamma(S, K, T, iv, r = 0) {
  if (!(S > 0 && K > 0 && T > 0 && iv > 0)) return 0;
  const sT = iv * Math.sqrt(T);
  const d1 = (Math.log(S / K) + (r + (iv * iv) / 2) * T) / sT;
  return Math.exp((-d1 * d1) / 2) / SQ2PI / (S * sT);
}

// Dhan's `oc` map ({ "25600.000000": { ce: {...}, pe: {...} } }) -> sorted
// rows. Strikes with no open interest on either side are dropped: an option
// chain is mostly empty strikes, and they are not levels.
export function chainRows(oc) {
  const out = [];
  for (const [k, v] of Object.entries(oc || {})) {
    const strike = +k;
    if (!isFinite(strike) || strike <= 0) continue;
    const side = (o) => ({
      oi: +o?.oi || 0,
      prevOi: +o?.previous_oi || 0,
      gamma: +o?.greeks?.gamma || 0,
      delta: +o?.greeks?.delta || 0,   // negative on puts, as Dhan sends it
      iv: (+o?.implied_volatility || 0) / 100,
      ltp: +o?.last_price || 0,
      volume: +o?.volume || 0,
    });
    const call = side(v?.ce), put = side(v?.pe);
    if (!call.oi && !put.oi) continue;
    out.push({ strike, call, put });
  }
  return out.sort((a, b) => a.strike - b.strike);
}

// Gamma exposure of one side at one strike, in rupees of dealer delta per 1%
// move in the underlying: gamma x OI x S^2 x 1%.
export const gexOf = (gamma, oi, spot) => gamma * oi * spot * spot * 0.01;

// Delta exposure: rupees of underlying a side's open interest is equivalent
// to. Dhan sends put delta negative, so a put's DEX is negative and the two
// sides net against each other without a sign flip here.
export const dexOf = (delta, oi, spot) => delta * oi * spot;

// Per-strike profile within `window` (a fraction of spot) of the current
// price. Rows keep both readings -- OI and gamma exposure -- because they
// name different levels and the two are both in use: a far strike with huge
// OI is a wall by the OI reading and nothing by the gamma one.
export function gammaProfile(rows, { spot, window = 0.06 } = {}) {
  const lo = spot * (1 - window), hi = spot * (1 + window);
  return rows.filter((r) => r.strike >= lo && r.strike <= hi).map((r) => {
    const callGex = gexOf(r.call.gamma, r.call.oi, spot);
    const putGex = gexOf(r.put.gamma, r.put.oi, spot);
    const callDex = dexOf(r.call.delta, r.call.oi, spot);
    const putDex = dexOf(r.put.delta, r.put.oi, spot);
    return {
      strike: r.strike,
      callOi: r.call.oi, putOi: r.put.oi,
      callOiChg: r.call.oi - r.call.prevOi, putOiChg: r.put.oi - r.put.prevOi,
      callGex, putGex,
      netGex: callGex - putGex,   // dealers long calls / short puts (see header)
      callDex, putDex, netDex: callDex + putDex,
      totalOi: r.call.oi + r.put.oi,
    };
  });
}

// Net dealer gamma at a hypothetical spot, holding each strike's implied
// volatility fixed (sticky-strike). Positive: dealers are long gamma there
// and hedging damps moves; negative: hedging adds to them.
export function netGammaAt(rows, S, { expiryMs, now = Date.now(), rate = 0 } = {}) {
  const T = Math.max((expiryMs - now) / YEAR_MS, 1 / (365 * 24 * 60)); // never 0
  let net = 0;
  for (const r of rows) {
    if (r.call.oi) net += bsGamma(S, r.strike, T, r.call.iv, rate) * r.call.oi;
    if (r.put.oi) net -= bsGamma(S, r.strike, T, r.put.iv, rate) * r.put.oi;
  }
  return net * S * S * 0.01;
}

// Zero-gamma ("gamma flip") price: where net dealer gamma changes sign. The
// one nearest spot is the one that matters, since that is the boundary price
// would have to cross to change regime. Null when the profile holds one sign
// across the whole scanned band, which is the common case on a quiet chain
// and is worth saying rather than inventing a level for.
export function zeroGamma(rows, { spot, expiryMs, now = Date.now(), rate = 0, span = 0.08, steps = 160 } = {}) {
  if (!rows.length || !(spot > 0) || !(expiryMs > now)) return null;
  const lo = spot * (1 - span), hi = spot * (1 + span);
  const dx = (hi - lo) / steps;
  const at = (S) => netGammaAt(rows, S, { expiryMs, now, rate });
  let prevS = lo, prevV = at(lo), best = null;
  for (let i = 1; i <= steps; i++) {
    const S = lo + i * dx, v = at(S);
    if (prevV !== 0 && v !== 0 && (prevV < 0) !== (v < 0)) {
      // Linear interpolation between the bracketing samples: the curve is
      // smooth and the step is ~0.1% of spot, so this is tighter than the
      // strike grid the levels around it sit on.
      const price = prevS + (S - prevS) * (-prevV / (v - prevV));
      if (!best || Math.abs(price - spot) < Math.abs(best.price - spot)) best = { price, step: dx };
    }
    prevS = S; prevV = v;
  }
  if (!best) return null;
  return { ...best, below: best.price < spot, netAtSpot: at(spot) };
}

// Max pain: the strike at which the total intrinsic value owed to option
// holders at expiry is smallest -- the classic pin candidate. A payout sum
// over real OI, with no view on who holds what.
export function maxPain(rows) {
  let best = null;
  for (const x of rows) {
    let payout = 0;
    for (const r of rows) {
      if (r.strike < x.strike) payout += r.call.oi * (x.strike - r.strike);
      else if (r.strike > x.strike) payout += r.put.oi * (r.strike - x.strike);
    }
    if (!best || payout < best.payout) best = { strike: x.strike, payout };
  }
  return best;
}

// At-the-money implied volatility: the MEDIAN of every live quote within
// `band` of spot, both sides. Median, not mean, and not the single ATM strike,
// because one stale quote wrecks it -- on a chain pulled after the close the
// 25600 call printed 11.3% against its own put's 16.0%, and either one alone
// would have moved the expected range by a third. Quotes outside 1%-250% are
// dropped as unpriced rather than averaged in.
// `maxDist` is a backstop, not the selection: the nearest strikes are what is
// wanted, but on a chain whose near strikes are all unpriced the nearest LIVE
// one can be 17% away, and a wing quote is not an at-the-money volatility.
export function atmIv(rows, spot, nStrikes = 3, maxDist = 0.05) {
  const ok = (s) => s.oi > 0 && s.iv >= 0.01 && s.iv <= 2.5;
  const near = rows
    .filter((r) => (ok(r.call) || ok(r.put)) && Math.abs(r.strike - spot) <= spot * maxDist)
    .sort((a, b) => Math.abs(a.strike - spot) - Math.abs(b.strike - spot))
    .slice(0, Math.max(1, nStrikes));
  const per = [];
  for (const r of near) {
    // The call and the put of one strike are AVERAGED, never pooled. Dhan
    // inverts implied volatility against the index spot while the options are
    // priced off the forward, which on a Dec contract sits ~90 points higher.
    // That makes every call look cheap and every put dear by the same amount:
    // on a live NIFTY chain the gap was 4.4 points at EVERY strike, which is
    // a forward artefact, not a smile. Pooling the two clusters and taking a
    // median lands arbitrarily on one side of the gap; the midpoint is the
    // estimate put-call parity actually supports.
    const both = [r.call, r.put].filter(ok);
    if (both.length) per.push(both.reduce((s, x) => s + x.iv, 0) / both.length);
  }
  if (!per.length) return null;
  per.sort((a, b) => a - b);
  return per[per.length >> 1];
}

// What the options market is pricing for the move, as one standard deviation:
// spot x sigma x sqrt(time). Three horizons, because they answer different
// questions -- a full trading day, whatever is left of this session, and all
// the way to expiry.
//
// This is a 1-SIGMA band, not a ceiling and not a floor. Price closes outside
// it about one session in three, by construction. Screens that label the same
// number "1D Max" and "1D Min" are naming a 68% band as though it bounded the
// day, and that is the single most misread number in this whole family.
//
// `sessionMs` is time left in the session. Scaling by sqrt of calendar time
// assumes variance arrives evenly through the day, which it does not -- the
// open and the close carry more of it -- so the intraday figure is a first
// approximation and nothing finer.
export function expectedMove(rows, { spot, expiryMs, now = Date.now(), sessionMs = null, strikes = 3, live = true } = {}) {
  const iv = atmIv(rows, spot, strikes);
  if (!iv || !(spot > 0)) return null;
  const at = (ms) => (ms > 0 ? spot * iv * Math.sqrt(ms / YEAR_MS) : null);
  return {
    iv,
    day: at(DAY),
    session: sessionMs == null ? null : at(sessionMs),
    expiry: at(expiryMs - now),
    // Implied volatility read off a CLOSED market is inflated, and knowing
    // why matters more than the number. Dhan inverts it from the last traded
    // price, which stops moving at 15:30 while time to expiry keeps running
    // down, so sigma has to rise to reproduce a frozen price out of less
    // time: sigma scales as 1/sqrt(T). Measured across one weekend it did
    // exactly that -- 13.7% at 3.76 days became 22.0% at 1.50, and 22.0 x
    // sqrt(1.50/3.76) = 13.9. The product sigma*sqrt(T) is preserved, so the
    // EXPIRY figure stays right while the day and session figures inflate,
    // because they re-scale an inflated sigma onto fresh time. There is no
    // fixing that from a stale chain, so it is flagged instead of dressed up.
    stale: !live,
  };
}

// Secondary gamma zones -- the G1..Gn of the GEX screens. The walls are the
// heaviest strike on each side; these are simply the next heaviest, ranked by
// how much hedging exposure sits on them. Both exposures count, scaled against
// the biggest of each so neither drowns the other: gamma says how violently a
// hedge has to be adjusted, delta says how much there is to adjust.
//
// What they are NOT is a prediction. A strike carrying real open interest is
// somewhere hedging flow concentrates, so price can slow there or move
// quickly through it -- which of the two is not knowable from open interest,
// and anyone selling you the difference is selling you a story.
export function gammaZones(profile, { count = 5, exclude = [], minOi = 0 } = {}) {
  const live = profile.filter((p) => !exclude.includes(p.strike) && p.totalOi > minOi);
  if (!live.length) return [];
  const maxG = Math.max(...live.map((p) => Math.abs(p.netGex))) || 1;
  const maxD = Math.max(...live.map((p) => Math.abs(p.netDex))) || 1;
  return live
    .map((p) => ({ ...p, score: Math.abs(p.netGex) / maxG + Math.abs(p.netDex) / maxD }))
    .sort((a, b) => b.score - a.score)
    .slice(0, Math.max(0, count))
    .map((p, i) => ({ ...p, rank: i + 1, label: `G${i + 1}` }))
    .sort((a, b) => a.strike - b.strike);
}

// The volatility regime, which is the one read in this whole family with a
// mechanism behind it rather than a story.
//
//  Dealers long gamma (net positive): hedging SELLS rallies and BUYS dips, so
//  moves get damped and price tends to stay in a range.
//  Dealers short gamma (net negative): the same hedging runs WITH price, so
//  moves get extended and the session trends.
//
// It says nothing about which way. A trending regime is as happy to trend
// down as up, and reading it as a direction is the commonest way this gets
// misused.
//
// `fragile` matters as much as the sign. The flip is a price, and if it sits
// less than half an expected move away then a perfectly ordinary session
// crosses it and the regime changes underneath you. A regime call made two
// hundred points from the flip is a different object from one made ten
// points away, and the two should not read the same on a chart.
export function regimeOf({ netAtSpot, flip, spot, sigma }) {
  const long = netAtSpot >= 0;
  const dist = flip ? Math.abs(spot - flip.price) : null;
  const sig = sigma > 0 && dist != null ? dist / sigma : null;
  return {
    long,
    kind: long ? 'pinned' : 'trending',
    label: long ? 'RANGE-BOUND' : 'TRENDING',
    says: long ? 'hedging damps moves: fade extremes, expect rotation'
      : 'hedging extends moves: expect follow-through, fade nothing',
    net: netAtSpot,
    flipPrice: flip?.price ?? null,
    flipDist: dist,
    flipSigma: sig,
    flipBelow: flip?.below ?? null,
    fragile: sig != null && sig < 0.5,
  };
}

// The levels an order-flow chart is read against.
//  basis 'oi'  -- the wall is the strike holding the most open interest, which
//                 is what "call wall" means in common use and on every Indian
//                 option-chain screen;
//  basis 'gex' -- the wall is the strike carrying the most gamma exposure,
//                 i.e. where hedging flow is heaviest. A long-dated strike
//                 with enormous OI can be the first and not the second.
// Walls are looked for strictly on their own side of spot: a call wall under
// price is not a ceiling, it is already breached.
export function gammaLevels(rows, {
  spot, lot = 1, expiryMs, now = Date.now(), rate = 0, basis = 'oi',
  window = 0.04, minOi = 0, sessionMs = null, zoneCount = 5, live = true,
} = {}) {
  if (!rows.length || !(spot > 0)) return null;
  const near = rows.filter((r) => Math.abs(r.strike - spot) <= spot * window
    && (r.call.oi >= minOi || r.put.oi >= minOi));
  if (!near.length) return null;
  const prof = gammaProfile(near, { spot, window: 1 });
  const rank = (p, side) => (basis === 'gex' ? (side === 'call' ? p.callGex : p.putGex)
    : (side === 'call' ? p.callOi : p.putOi));

  const pick = (side, keep) => {
    const cands = prof.filter(keep).filter((p) => rank(p, side) > 0);
    if (!cands.length) return null;
    const top = cands.reduce((a, b) => (rank(b, side) > rank(a, side) ? b : a));
    const totOi = prof.reduce((s, p) => s + (side === 'call' ? p.callOi : p.putOi), 0);
    const totGex = prof.reduce((s, p) => s + (side === 'call' ? p.callGex : p.putGex), 0);
    return {
      strike: top.strike, side,
      oi: side === 'call' ? top.callOi : top.putOi,
      oiChg: side === 'call' ? top.callOiChg : top.putOiChg,
      gex: side === 'call' ? top.callGex : top.putGex,
      lots: Math.round((side === 'call' ? top.callOi : top.putOi) / (lot || 1)),
      shareOi: totOi ? (side === 'call' ? top.callOi : top.putOi) / totOi : 0,
      shareGex: totGex ? (side === 'call' ? top.callGex : top.putGex) / totGex : 0,
    };
  };

  const sum = (f) => prof.reduce((s, p) => s + f(p), 0);
  const callOi = sum((p) => p.callOi), putOi = sum((p) => p.putOi);
  const callGex = sum((p) => p.callGex), putGex = sum((p) => p.putGex);
  // The flip and max pain read the WHOLE chain, not the wall window. Which
  // strike is a wall is a question about the neighbourhood price is in, and
  // narrowing it is the point of the window; where total dealer gamma changes
  // sign, and where the least is owed at expiry, are properties of the book
  // as a whole, and making them move when a cosmetic width knob moves would
  // mean reporting a different flip for the same chain.
  const flip = zeroGamma(rows, { spot, expiryMs, now, rate });
  // The regime at spot comes from the same curve as the flip, so the two can
  // never contradict each other on screen.
  const netAtSpot = flip ? flip.netAtSpot : netGammaAt(rows, spot, { expiryMs, now, rate });
  const pin = prof.reduce((a, b) => (b.totalOi > a.totalOi ? b : a));
  const callWall = pick('call', (p) => p.strike >= spot);
  const putWall = pick('put', (p) => p.strike <= spot);
  const pain = maxPain(rows);
  const move = expectedMove(rows, { spot, expiryMs, now, sessionMs, live });
  // The secondary zones sit BETWEEN the named levels, so the named levels are
  // taken out of the running first -- otherwise G1 is just the call wall
  // again under a second label.
  const zones = gammaZones(prof, {
    count: zoneCount,
    exclude: [callWall?.strike, putWall?.strike, pain?.strike, pin.strike].filter((s) => s != null),
  });

  return {
    spot, lot, basis, window, expiryMs, strikes: prof.length,
    dte: Math.max(0, (expiryMs - now) / DAY),
    profile: prof,
    callWall,
    putWall,
    pin: { strike: pin.strike, totalOi: pin.totalOi, lots: Math.round(pin.totalOi / (lot || 1)) },
    maxPain: pain,
    flip,
    zones,
    move,
    regime: regimeOf({ netAtSpot, flip, spot, sigma: move?.session || move?.day }),
    totals: {
      callOi, putOi, pcr: callOi ? putOi / callOi : 0,
      callGex, putGex, netGex: callGex - putGex,
      callDex: sum((p) => p.callDex), putDex: sum((p) => p.putDex),
      netDex: sum((p) => p.netDex),
      netAtSpot, regime: netAtSpot >= 0 ? 'long' : 'short',
    },
  };
}
