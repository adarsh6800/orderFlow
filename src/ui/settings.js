// Indicator registry + settings modal + read-mode presets.
// Every toggle lives here once; the toolbar, keyboard shortcuts and the modal
// all read from the same registry.

export const INDICATORS = [// ---- Chart: workspace ----
{
    key: 'footprint',
    tab: 'chart',
    group: 'Workspace',
    label: 'Footprint cells',
    desc: 'Sell × buy volume per price inside each bar once you zoom in far enough.'
}, {
    key: 'crosshair',
    tab: 'chart',
    group: 'Workspace',
    label: 'Crosshair',
    desc: 'Cursor lines with price and time readouts.'
}, // ---- Chart: value & structure ----
{
    key: 'vwap',
    tab: 'chart',
    group: 'Value & structure',
    label: 'Session VWAP',
    desc: 'Volume-weighted average price since the session open.'
}, {
    key: 'vwapBands',
    tab: 'chart',
    group: 'Value & structure',
    label: 'VWAP bands',
    desc: '±1σ and ±2σ volume-weighted deviation envelopes.'
}, {
    key: 'profile',
    tab: 'chart',
    group: 'Value & structure',
    label: 'Visible range profile',
    desc: 'Volume by price for what is on screen, with POC and 70% value area.'
}, {
    key: 'valueArea',
    tab: 'chart',
    group: 'Value & structure',
    label: 'POC / VAH / VAL lines',
    desc: 'The point of control and the 70% value-area edges of the volume profile, drawn across the chart as labelled lines. The profile histogram itself is unaffected -- turn this off to keep the shape of the auction without three more horizontal lines over the candles. Previous-session levels and the developing POC are separate settings.'
}, {
    key: 'lvn',
    tab: 'chart',
    group: 'Value & structure',
    label: 'Low volume nodes (LVN)',
    desc: 'Prices inside the profile that the auction raced through, drawn as dashed lines. Little traded there, so little inventory defends the level and price tends to cross it quickly again -- they are used as the location to wait at, then read the order flow when price returns. Only valleys with a heavier shelf on both sides count, so the thin tails at the top and bottom of the profile are not reported. Always built from traded volume and from the current session only, whatever the profile beside it is set to show. Needs the volume profile on.'
}, {
    key: 'prevSession',
    tab: 'chart',
    group: 'Value & structure',
    label: 'Previous session levels',
    desc: 'Prior session POC, value-area high/low and VWAP.'
}, {
    key: 'rollingPoc',
    tab: 'chart',
    group: 'Value & structure',
    label: 'Developing POC',
    desc: 'Session POC as it evolves bar by bar, showing value migration.'
}, {
    key: 'structure',
    tab: 'chart',
    group: 'Value & structure',
    label: 'Market structure',
    desc: 'Swing pivots labelled HH / HL / LH / LL with BOS and CHoCH breaks.'
}, // ---- Chart: impact ----
{
    key: 'priceImpact',
    tab: 'chart',
    group: 'Impact',
    label: 'Price impact arrows',
    desc: 'Bursts of one-sided aggression that pushed price two or more rows.'
}, {
    key: 'impactZones',
    tab: 'chart',
    group: 'Impact',
    label: 'Impact zones',
    desc: 'Levels left by outsized delta, classed as support or resistance by the reaction, graded by retests held.'
}, {
    key: 'brokenZones',
    tab: 'chart',
    group: 'Impact',
    label: 'Broken zones',
    desc: 'Zones that failed: lost support in red, broken resistance in green.'
}, {
    key: 'clusters',
    tab: 'chart',
    group: 'Impact',
    label: 'Impact clusters',
    desc: 'Soft glow where several recent impacts stack at one price.'
}, {
    key: 'impactFlow',
    tab: 'chart',
    group: 'Impact',
    label: 'Impact flow pane',
    desc: 'Per-bar volume carried by buy vs sell impacts.'
}, // ---- Order flow: core ----
{
    key: 'heatmap',
    tab: 'flow',
    group: 'Core',
    label: 'Liquidity heatmap',
    desc: 'Resting limit orders over time.'
}, {
    key: 'heatThick',
    tab: 'flow',
    group: 'Core',
    label: 'Heatmap line thickness by size',
    desc: 'Big resting size draws a thick line, small size a hairline. Off: every level fills its whole price row.'
}, {
    key: 'cvd',
    tab: 'flow',
    group: 'Core',
    label: 'CVD pane',
    desc: 'Cumulative taker-buy minus taker-sell volume.'
}, {
    key: 'delta',
    tab: 'flow',
    group: 'Core',
    label: 'Delta pane',
    desc: 'Net aggressor volume per bar.'
}, {
    key: 'cvdEma',
    tab: 'flow',
    group: 'Core',
    label: 'CVD EMA crossover',
    desc: 'Fast and slow EMAs of the cumulative delta line, with a triangle where they cross: fast over slow means recent flow is buying faster than the run average, fast under slow means selling. Each session gets its own pair, and no cross is reported until a session is slow-length bars old.'
}, {
    key: 'cvdSignal',
    tab: 'flow',
    group: 'Core',
    label: 'CVD buyer / seller signal',
    desc: 'Who is in control over the last 20 bars (net aggressor share vs price move), absorption when aggression fails to move price, and price/CVD divergences.'
}, {
    key: 'imbalance',
    tab: 'flow',
    group: 'Core',
    label: 'Imbalance highlights',
    desc: 'Footprint rows where one side beat the diagonal row 3:1.'
}, {
    key: 'liqTracker',
    tab: 'flow',
    group: 'Core',
    label: 'Liquidity tracker pane',
    desc: 'Resting bid vs ask size across the whole recorded depth, weighted towards levels near price (Bookmap LT style), with their imbalance.'
}, {
    key: 'walls',
    tab: 'flow',
    group: 'Core',
    label: 'Liquidity walls',
    desc: 'Unusually large resting clusters in the live book.'
}, // ---- Order flow: event detectors ----
{
    key: 'bubbles',
    tab: 'flow',
    group: 'Event detectors',
    label: 'Big trade bubbles',
    desc: 'Prints at or above the whale threshold.'
}, {
    key: 'absorption',
    tab: 'flow',
    group: 'Event detectors',
    label: 'Absorption traps',
    desc: 'Heavy aggression into a bar extreme that fails to follow through.'
}, {
    key: 'stacked',
    tab: 'flow',
    group: 'Event detectors',
    label: 'Stacked imbalances',
    desc: '3+ consecutive one-sided imbalance rows, kept until price trades through.'
}, {
    key: 'climax',
    tab: 'flow',
    group: 'Event detectors',
    label: 'Volume climax',
    desc: '≥4× median volume, one-sided delta, at a new 60-bar extreme.'
}, {
    key: 'deltaAbsorb',
    tab: 'flow',
    group: 'Event detectors',
    label: 'Delta absorption',
    desc: 'A bar whose delta is heavy and one-sided yet whose close barely moved with it: a passive side is filling every market order without giving way. Drawn as a lid on the high (sellers held) or a floor under the low (buyers held). Unlike absorption traps this needs only delta, so it also works on bars with no complete footprint.'
}, {
    key: 'deltaExhaust',
    tab: 'flow',
    group: 'Event detectors',
    label: 'Delta exhaustion',
    desc: 'A new extreme reached on half or less of the delta that drove the strongest push of the same leg -- price still makes the high, but the flow behind it is thinning. A hollow triangle points the way the move is running out. One mark per leg.'
}, {
    key: 'cvdLine',
    tab: 'flow',
    group: 'Core',
    label: 'CVD on the price chart',
    desc: 'Cumulative delta drawn over the candles instead of in its own pane. It is fitted to the visible range -- its height is not a price, only its shape and its slope against price mean anything. Each session is fitted separately.'
}, {
    key: 'rangeTool',
    tab: 'flow',
    group: 'Core',
    label: 'Range profile (movable)',
    desc: 'A box you drag across the chart: it shows the volume profile of just the candles it covers, with that range\'s own POC and value area. Drag the middle to move it, drag either edge to cover more or fewer candles.'
}, {
    key: 'cob',
    tab: 'flow',
    group: 'Core',
    label: 'Order book on chart (COB)',
    desc: 'The live book beside the price axis: ask sizes red above the price, bids green below, on the chart\'s own price scale, so it zooms and scrolls with it.'
}, {
    key: 'bigPlayers',
    tab: 'flow',
    group: 'Event detectors',
    label: 'Big players',
    desc: 'Prices where unusually large one-sided volume traded, labelled by what price did next: a passive buyer or seller who absorbed it, or the side that took liquidity and moved price. Historical only -- a level is labelled once its next 10 bars have passed, so nothing repaints.'
}, {
    key: 'absorbBands',
    tab: 'flow',
    group: 'Event detectors',
    label: 'Absorption bands',
    desc: 'Settled big-player levels where the AGGRESSOR lost, drawn as a price band that lasts instead of a mark on one bar: which side was absorbed, the volume and its notional value, and who held. Green below price means buyers held and selling was absorbed; red above means sellers held. A band runs until price CLOSES through it -- a wick into it is a test, not a break -- so whatever is still on screen is still in play. Needs Big players on to supply the levels.'
}, {
    key: 'exhaustZones',
    tab: 'flow',
    group: 'Event detectors',
    label: 'Exhaustion zones',
    desc: 'The opposite of absorption, kept as a level that lasts. Absorption is aggression hitting a wall; exhaustion is aggression finding nobody -- price prints the new extreme on a fraction of the volume that carried the rest of the move. Found two ways and drawn on either: a THIN TIP in the footprint (the top rows of a new high hold far less buying per row than the rest of the bar) or a FADED LEG (the new extreme came on half or less of the delta behind the leg\'s strongest push), which keeps it working on bars with no complete footprint. Drawn open and dotted, never filled, so it never reads as an absorption band, with a chevron pointing the way the move was still trying to go. A zone runs until price CLOSES beyond it. Measured on 35 NIFTY sessions, an exhaustion mark does NOT predict a reversal -- it predicts the END OF CONTINUATION: fading an unmarked extreme lost 4.7 points over the next 30 bars, fading a marked one broke even.'
}, // ---- Order flow: option positioning ----
{
    key: 'gammaLevels',
    tab: 'flow',
    group: 'Option positioning',
    label: 'Gamma levels (call wall / put wall / flip)',
    desc: 'Where the options market has its money, drawn as levels on the futures chart: the CALL WALL above price and the PUT WALL below it (the heaviest strikes), the GAMMA FLIP where dealer hedging changes character, MAX PAIN, and the heaviest strike overall when it is somewhere else. Open interest and per-strike gamma come straight from the exchange through Dhan, so the walls and max pain are counts over real positions, not a model. WHAT IS ASSUMED is who is on which side of that open interest: every gamma-exposure number published anywhere, this one included, assumes dealers are LONG the call open interest and SHORT the put open interest, because no exchange publishes the split. That assumption is the only thing that gives net gamma a SIGN, so it is the flip level and the "dealers long / short gamma" reading that rest on it -- the walls and max pain do not, which is why those are drawn solid and the flip dashed. Drawn in amber, which nothing else on the price chart uses: these are counts of open option contracts sitting at a strike all day, not trades that happened, so they deliberately do not borrow the green and red the order-flow overlays read in. Strikes are prices of the UNDERLYING INDEX, so on a futures chart every level is shifted by the live basis; the legend states the shift. NOTHING HERE CARRIES A HIT RATE, unlike absorption and exhaustion: the chain API serves a live snapshot and keeps no history, so there is nothing to measure one on. The server now records a snapshot a minute so that becomes answerable later.'
}, {
    key: 'gammaHud',
    tab: 'flow',
    group: 'Option positioning',
    label: 'Session regime panel (top right)',
    desc: 'One panel saying whether the session is set up to RANGE or to TREND, and how much to trust that. When dealers are net long gamma their hedging SELLS rallies and BUYS dips, which damps moves and holds price in a range; when they are net short it runs WITH price instead and the session trends. This is the one reading in the whole gamma family with a real mechanism behind it rather than a story. IT IS NOT A DIRECTION. A trending regime trends down as readily as up, and reading it as bullish or bearish is the commonest way this gets misused. The panel also states the distance to the gamma flip in expected moves, and warns when that is under half a move -- a regime call made ten points from the flip is undone by an ordinary session and must not read like one made two hundred points away. Finally it gives the day\'s 1σ expected move from at-the-money implied volatility and how much of it the session has already spent.'
}, {
    key: 'gammaRange',
    tab: 'flow',
    group: 'Option positioning',
    label: 'Expected move band (1σ)',
    desc: 'What the options market is pricing for today, as two dotted lines a standard deviation either side of the session open: spot × at-the-money IV × √time. THIS IS A 68% BAND, NOT A CEILING. Price closes outside it roughly one session in three, by construction. The GEX screens that label the same two numbers "1D Max" and "1D Min" are naming a one-sigma band as though it bounded the day, and that is the single most misread number in this family -- a touch of the upper line is not a short signal, it is the day doing what was priced. Useful for sizing expectations and for spotting the sessions that have already spent their range by lunch. The at-the-money volatility is the median of every live quote within 1.5% of price, both sides, because one stale quote on the ATM strike moves the whole band by a third.'
}, {
    key: 'gammaZones',
    tab: 'flow',
    group: 'Option positioning',
    label: 'Secondary strikes (G1–G5)',
    desc: 'The next-heaviest strikes after the walls, ranked and labelled G1 downwards, drawn thin and fading by rank. Ranking counts both exposures a strike carries, each scaled against the biggest of its kind: gamma says how violently a hedge has to be adjusted there, delta says how much of it there is to adjust. The named levels are excluded first, or G1 would just be the call wall under a second label. BE CLEAR ABOUT WHAT THEY ARE: strikes where hedging flow concentrates, so price can slow at one or move quickly through it. Which of the two happens is not knowable from open interest, and the screens that promise these are where price "explodes" are selling the difference. Off by default -- five more lines is a lot to add to a chart for information this soft.'
}, {
    key: 'gammaProfile',
    tab: 'flow',
    group: 'Option positioning',
    label: 'Net gamma by strike',
    desc: 'The gamma profile the levels come from, as a bar per strike at the left edge. Drawn in cyan and magenta on purpose, never this chart\'s green and red: positive net gamma is not bullish, it is DAMPING -- hedging sells into rallies and buys dips around it, which is what pins price to a strike -- and negative net gamma is not bearish, it is AMPLIFYING, where the same hedging chases the move instead. Cyan is damping, magenta is amplifying, and the price where the colour changes is the gamma flip.'
}, {
    key: 'bigPlayersLive',
    tab: 'flow',
    group: 'Event detectors',
    label: 'Big players: show forming marks',
    desc: 'Off: a level appears only once its reaction has played out, and never changes afterwards. On: it appears as soon as the volume prints, dashed and with a "?", and can still flip while it forms.'
}, {
    key: 'iceberg',
    tab: 'flow',
    group: 'Event detectors',
    label: 'Iceberg detection',
    desc: 'Levels that traded more than they ever showed and kept refilling: hidden or replenishing orders. Live only; trades and book must share a venue.'
}, {
    key: 'wallScore',
    tab: 'flow',
    group: 'Event detectors',
    label: 'Wall grades + pulled walls',
    desc: 'Tracks each wall’s life, grades it A–D, and marks walls cancelled as price approached.'
}, // ---- System ----
{
    key: 'soundBigPlayers',
    tab: 'system',
    group: 'Alerts',
    label: 'Sound: big players',
    desc: 'Two tones when a new big-player level appears: rising for a buyer, falling for a seller. With forming marks off, it sounds when the level settles (10 bars after the print); turn forming marks on for an immediate alert that can still flip.'
}, {
    key: 'sound',
    tab: 'system',
    group: 'Alerts',
    label: 'Sound alerts',
    desc: 'Short tone on new climax, absorption and iceberg events.'
}, ];

// Read modes set the overlay mix; everything stays individually adjustable.
export const READ_MODES = {
    // Execution carries no volume-profile layer: the histogram and the
    // previous-session levels put four more horizontal lines across the same
    // price band the option walls and the absorption bands already work in, and
    // they were the ones going unread. Auction and Structure still turn the
    // whole layer on, and every toggle stays in the Indicators modal.
    execution: ['footprint', 'crosshair', 'vwap', 'priceImpact', 'clusters', 'heatmap', 'heatThick', 'cob', 'cvd', 'cvdSignal', 'cvdEma', 'delta', 'imbalance', 'liqTracker', 'iceberg', 'bigPlayers', 'deltaAbsorb', 'deltaExhaust', 'absorbBands', 'exhaustZones', 'gammaLevels', 'gammaHud', 'gammaRange'],
    auction: ['crosshair', 'vwap', 'vwapBands', 'profile', 'prevSession', 'rollingPoc', 'structure', 'heatmap', 'heatThick', 'cob', 'cvd', 'cvdSignal', 'liqTracker'],
    structure: ['crosshair', 'vwap', 'profile', 'prevSession', 'rollingPoc', 'structure'],
};

export const INDICATOR_DEFAULTS = {
    ...Object.fromEntries(INDICATORS.map( (i) => [i.key, READ_MODES.execution.includes(i.key)])),
    readMode: 'execution',
    sound: false,
    candles: true,
    rowAuto: true,
    heatGain: 1,
    heatContrast: 1,
    heatHistoryH: 24,
    bubbleScale: 1,
    bubbleMax: 40,
    markerScale: 1,
    absorbMin: 0,
    impactH: 56,
    cvdAnchor: 'session',
    profileRange: 'session',
    profileMode: 'delta',
    liqHalfLife: 20,
    liqH: 64,
    // liquidity tracker: half-life in price rows, pane height
    cvdEmaFast: 9,
    cvdEmaSlow: 21,
    // CVD crossover periods, in bars
    absorbBandsMax: 20,
    // absorption bands kept per session
    absorbBandsFailed: 10,
    // ... and how many that price closed through
    // A NIFTY session produces about ten exhausted levels against roughly two
    // hundred absorbed ones, so these budgets sit far lower and still show
    // nearly everything a day makes.
    exhaustZonesMax: 10,
    // exhaustion zones still holding, per session
    exhaustZonesFailed: 6,
    // ... and how many price closed through
    gammaBasis: 'oi',
    // what makes a strike a wall: open interest or gamma exposure
    gammaExpiry: 'nearest',
    // which expiry's chain to read
    gammaWindow: 4,
    // how far either side of price to look, in % of spot
    gammaZonesN: 5,
    // how many secondary strikes to rank (G1..Gn)
};

export function applyReadMode(settings, mode) {
    for (const i of INDICATORS)
        if (i.tab !== 'system')
            settings[i.key] = READ_MODES[mode].includes(i.key);
    settings.readMode = mode;
}

// Tuning sliders, shared by the Indicators modal and the toolbar.
// `range(inst)` returns [min, max, step].
export const TUNING = [{
    key: 'heatContrast',
    label: 'Heatmap contrast',
    desc: 'How much bigger liquidity outshines smaller. Higher: thin levels fade and only the heavy levels stay bold. Lower: thin levels are lifted into view.',
    range: () => [0.4, 3, 0.1],
    fmt: (v) => v.toFixed(1)
}, {
    key: 'heatGain',
    label: 'Heatmap intensity',
    desc: 'Raise to reveal thin liquidity, lower if the map is too bright.',
    range: () => [0.25, 4, 0.05],
    fmt: (v) => `${v.toFixed(2)}×`
}, {
    key: 'liqHalfLife',
    label: 'Liquidity tracker half-life',
    desc: 'How fast a level stops counting with distance from price, in price rows. Lower = only liquidity right at the price; higher = the whole book.',
    range: () => [2, 100, 1],
    fmt: (v, inst) => `${v} rows (${+(v * inst.heatStep).toFixed(2)} ${inst.quote})`
}, {
    key: 'heatHistoryH',
    label: 'Heatmap history',
    desc: 'Hours of recorded order-book history to show (recorded by the server while it runs, up to 24h).',
    range: () => [1, 24, 1],
    fmt: (v) => `${v}h`
}, {
    key: 'big',
    label: 'Whale threshold',
    desc: 'Minimum print size for bubbles, tape highlight and impact sizing.',
    range: (inst) => [inst.bigTrades[0] / 5, inst.bigTrades.at(-1) * 5, inst.bigTrades[0] / 5],
    fmt: (v, inst) => `${+v.toFixed(3)} ${inst.base}`
}, {
    key: 'bubbleScale',
    label: 'Bubble size',
    desc: 'Shrink bubbles to keep footprint text readable.',
    range: () => [0.5, 3, 0.1],
    fmt: (v) => `${v.toFixed(1)}×`
}, {
    key: 'markerScale',
    label: 'Marker size filter',
    desc: 'One knob over every size-gated marker: bubbles, absorption circles and impact clusters. 2x means a print must be twice the size each detector asks for before it is drawn.',
    range: () => [1, 10, 0.5],
    fmt: (v) => `${v.toFixed(1)}×`
}, {
    key: 'bubbleMax',
    label: 'Bubbles on screen',
    desc: 'How many of the biggest prints to draw in the visible range. Raise the whale threshold to change WHICH prints qualify; this caps HOW MANY are drawn.',
    range: () => [5, 205, 5],
    fmt: (v) => (v > 200 ? 'all' : `${v} max`)
}, {
    key: 'cvdEmaFast',
    label: 'CVD fast EMA',
    desc: 'Bars in the fast cumulative-delta EMA. Shorter reacts sooner and crosses more often.',
    range: () => [2, 50, 1],
    fmt: (v) => `${v} bars`
}, {
    key: 'cvdEmaSlow',
    label: 'CVD slow EMA',
    desc: 'Bars in the slow cumulative-delta EMA, the baseline the fast one is measured against. It is raised above the fast period automatically if you set it below.',
    range: () => [3, 200, 1],
    fmt: (v) => `${v} bars`
}, {
    key: 'absorbBandsMax',
    label: 'Absorption bands per day',
    desc: 'How many levels that are STILL HOLDING to keep for each session, heaviest first and never two that overlap. Raise it to map a whole day; lower it to keep only the levels that mattered. Labels are dropped where they would cover each other, so the bands stay readable as this goes up.',
    range: () => [1, 40, 1],
    fmt: (v) => `${v} / day`
}, {
    key: 'absorbBandsFailed',
    label: 'Failed levels per day',
    desc: 'How many absorbed levels price later CLOSED THROUGH to draw, faded and unlabelled, under the ones still holding. Absorption fails far more often than it holds -- around one level in six survived across the sessions this was measured on -- so with this at zero the chart shows only the winners and reads as a far better signal than it is. The legend states the real hit rate for whatever is on screen either way. At the top of the range the budget and the no-overlap rule are both dropped and EVERY failed level draws, which is how to see what a session actually produces -- unreadable as a chart, honest as a count.',
    range: () => [0, 100, 5],
    fmt: (v) => (v >= 100 ? 'ALL (unfiltered)' : v ? `${v} / day` : 'hidden')
}, {
    key: 'exhaustZonesMax',
    label: 'Exhaustion zones per day',
    desc: 'How many exhausted levels that are STILL HOLDING to keep for each session, thinnest tip first and never two that overlap. A NIFTY session produces around ten exhausted levels in all, of which one or two hold, so the default already shows every holder most days.',
    range: () => [1, 20, 1],
    fmt: (v) => `${v} / day`
}, {
    key: 'exhaustZonesFailed',
    label: 'Failed exhaustions per day',
    desc: 'How many exhausted levels price later CLOSED BEYOND to draw, faded and unlabelled. Exhaustion fails even more often than absorption: 14.5% held across the 35 NIFTY sessions this was measured on, and the median failure was closed through within THREE bars, so most of these are short stubs by design -- the chevron on the origin bar is what makes them countable. With this at zero the chart keeps only the survivors and reads as a far better signal than it is; the legend states the real rate either way. At the top of the range the budget and the no-overlap rule are both dropped and every failed level draws.',
    range: () => [0, 100, 5],
    fmt: (v) => (v >= 100 ? 'ALL (unfiltered)' : v ? `${v} / day` : 'hidden')
}, {
    key: 'gammaWindow',
    label: 'Gamma strikes either side',
    desc: 'How far from the current price a strike can be and still count, as a percentage of it. This decides WHICH strike becomes the wall more than anything else does: a NIFTY chain runs to ±25%, and the single heaviest call strike in all of it is usually a far round number that no intraday move will reach. Narrow keeps the walls inside the day\'s likely range; wide finds the positional ones and will put a wall where price is not going. On the gamma-exposure basis it barely matters, because hedging weight collapses with distance on its own. It governs the walls, the share percentages and the strike strip only -- the gamma flip and max pain are read from the whole chain, so they do not move when this does.',
    range: () => [1, 12, 0.5],
    fmt: (v) => `±${v}% of price`
}, {
    key: 'gammaZonesN',
    label: 'Secondary strikes shown',
    desc: 'How many of the next-heaviest strikes to rank as G1 downwards. They fade by rank, because the ranking is the only thing separating them: G1 carries the most hedging exposure of the ones left after the walls, G5 much less. Past about five the lines stop adding anything and start taking the chart away from you.',
    range: () => [1, 10, 1],
    fmt: (v) => `G1–G${v}`
}, {
    key: 'absorbMin',
    label: 'Absorption threshold',
    desc: 'Volume trapped at a bar extreme before it is flagged.',
    range: (inst) => [inst.absorbDefault / 15, inst.absorbDefault * 6, inst.absorbDefault / 15],
    fmt: (v, inst) => `${+v.toFixed(2)} ${inst.base}`
}, ];

// Choice settings rendered as selects (values are strings).
const CHOICES = [{
    key: 'cvdAnchor',
    label: 'CVD anchor',
    desc: 'Where the running total starts. Session resets at each session open (00:00 UTC for crypto, 09:15 IST for NSE) so every viewer sees the same number; Visible starts at the left edge of the screen; Loaded starts at the first loaded bar.',
    options: [['session', 'Session'], ['visible', 'Visible range'], ['loaded', 'First loaded bar']]
}, {
    key: 'profileMode',
    label: 'Profile shows',
    desc: 'Volume: buy and sell volume per price, stacked. Delta: net (buy - sell) per price from a zero line -- green right where buyers dominated, red left where sellers did. POC, VAH and VAL stay volume-based either way.',
    options: [['volume', 'Volume'], ['delta', 'Delta']]
}, {
    key: 'gammaBasis',
    label: 'What makes a strike a wall',
    desc: 'Open interest is what "call wall" means in common use and what every Indian option-chain screen shows: the strike holding the most contracts. Gamma exposure instead ranks by how much dealer hedging each strike actually generates (open interest × the option\'s gamma), which pulls the wall towards price, because a far strike can hold enormous open interest and almost no gamma. The two genuinely disagree -- on a NIFTY weekly the heaviest call strike held seven times less gamma than the strike that topped the gamma reading -- so the label always states both numbers whichever is chosen.',
    options: [['oi', 'Open interest (conventional)'], ['gex', 'Gamma exposure']]
}, {
    key: 'gammaExpiry',
    label: 'Gamma from which expiry',
    desc: 'Nearest is the front contract, which carries nearly all the gamma and is what pins price on an expiry day. Monthly is the last expiry of that same month, where positional open interest sits -- steadier levels, far less hedging pressure behind them. One chain is read at a time.',
    options: [['nearest', 'Nearest expiry'], ['monthly', 'Monthly expiry']]
}, {
    key: 'profileRange',
    label: 'Volume profile range',
    desc: 'Session builds the profile, POC, VAH and VAL from the current session only (for NSE, today from the 09:00 pre-open auction on), so they stay put as you scroll. Visible range rebuilds them from whatever is on screen.',
    options: [['session', 'Current session'], ['visible', 'Visible range']]
}, ];

export class SettingsModal {
    constructor(root, app, onChange) {
        this.root = root;
        this.app = app;
        this.onChange = onChange;
        this.tab = 'chart';
        root.addEventListener('click', (e) => {
            if (e.target === root || e.target.closest('[data-close]'))
                this.close();
            const t = e.target.closest('[data-tab]');
            if (t) {
                this.tab = t.dataset.tab;
                this.render();
            }
            const m = e.target.closest('[data-mode]');
            if (m) {
                applyReadMode(app.settings, m.dataset.mode);
                this.changed();
                this.render();
            }
        }
        );
        root.addEventListener('input', (e) => {
            const el = e.target
              , k = el.dataset.key;
            if (!k)
                return;
            app.settings[k] = el.type === 'checkbox' ? el.checked : el.tagName === 'SELECT' ? el.value : +el.value;
            if (el.type === 'range')
                el.closest('.set-row').querySelector('.val').textContent = TUNING.find( (t) => t.key === k).fmt(+el.value, app.inst);
            this.changed();
        }
        );
    }

    changed() {
        this.app.saveSettings();
        this.onChange();
    }
    open() {
        this.root.classList.remove('hidden');
        this.render();
    }
    close() {
        this.root.classList.add('hidden');
    }

    render() {
        const s = this.app.settings
          , inst = this.app.inst;
        const rows = INDICATORS.filter( (i) => i.tab === this.tab);
        const groups = [...new Set(rows.map( (r) => r.group))];
        const toggle = (i) => `
      <label class="set-row"><div><b>${i.label}</b><span>${i.desc}</span></div>
        <input type="checkbox" class="switch" data-key="${i.key}" ${s[i.key] ? 'checked' : ''}></label>`;
        const slider = (t) => {
            const [min,max,step] = t.range(inst);
            return `<label class="set-row slider"><div><b>${t.label} <em class="val">${t.fmt(s[t.key], inst)}</em></b><span>${t.desc}</span></div>
        <input type="range" data-key="${t.key}" min="${min}" max="${max}" step="${step}" value="${s[t.key]}"></label>`;
        }
        ;
        const choice = (c) => `<label class="set-row"><div><b>${c.label}</b><span>${c.desc}</span></div>
        <select class="tb-select" data-key="${c.key}">${c.options.map( ([v,l]) => `<option value="${v}" ${s[c.key] === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label>`;
        const modes = this.tab === 'chart' ? `
      <div class="set-group"><h3>Read mode</h3><p class="set-note">Execution for timing entries, Auction for fair value and acceptance, Structure for a clean planning map. Pick one, then fine-tune below.</p>
        <div class="seg">${Object.keys(READ_MODES).map( (m) => `<button data-mode="${m}" class="${s.readMode === m ? 'on' : ''}">${m[0].toUpperCase() + m.slice(1)}</button>`).join('')}</div></div>` : '';
        this.root.innerHTML = `
      <div class="modal settings">
        <div class="modal-head"><h2>Indicators</h2><button data-close aria-label="Close">✕</button></div>
        <div class="set-tabs">${[['chart', 'Chart'], ['flow', 'Order flow'], ['system', 'System']].map( ([id,l]) => `<button data-tab="${id}" class="${this.tab === id ? 'on' : ''}">${l}</button>`).join('')}</div>
        <div class="modal-body">
          ${modes}
          ${groups.map( (g) => `<div class="set-group"><h3>${g}</h3>${rows.filter( (r) => r.group === g).map(toggle).join('')}</div>`).join('')}
          ${this.tab === 'flow' ? `<div class="set-group"><h3>Tuning</h3>${CHOICES.map(choice).join('')}${TUNING.map(slider).join('')}</div>` : ''}
        </div>
      </div>`;
    }
}
