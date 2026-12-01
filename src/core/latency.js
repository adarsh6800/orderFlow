// Feed latency instrument.
//
// WHY THIS EXISTS. The header used to report "LAST: 21s", which was the age of
// the newest PRINT, and that number answers a question nobody was asking. A
// quiet instrument shows 21s on a perfectly healthy feed; a feed whose trade
// stream died shows 21s too; so does a main thread blocked for 21s. Three
// completely different faults, one indistinguishable number, and no way to
// tell which one you were looking at.
//
// What actually matters is DELIVERY LAG: the gap between the exchange stamping
// a print and this tab acting on it. Measured against Binance spot that figure
// is 22ms at the median and 41ms at the worst over 20s of BTCUSDT, so anything
// in whole seconds is a fault, not the market being slow, and it can be said
// so plainly.
//
// This class separates the three causes:
//   lag      -- exchange timestamp to arrival. Transport and nothing else.
//   behind   -- prints the venue says exist that we have not received. Proves
//               a dead trade stream even while the book keeps updating, which
//               is the failure the old "any message = alive" watchdog missed
//               entirely: depth at 100ms kept the connection looking healthy
//               while no trade had arrived for half a minute.
//   blocked  -- main-thread time stolen by long tasks. A feed can be perfect
//               and still look frozen if the renderer is eating the thread,
//               and that reads as "delayed data" to anyone watching.
//
// Everything is kept in ring buffers and summarised on demand, so running it
// permanently costs nothing worth measuring.

const RING = 512;          // trades kept for percentiles (~80s at 6/s)
const WINDOW_MS = 30_000;  // how far back a summary looks

export class LatencyMonitor {
  constructor({ onWarn } = {}) {
    this.onWarn = onWarn;
    this.lag = new Float64Array(RING);
    this.xlag = new Float64Array(RING);  // exchange -> here, where the venue stamps a time
    this.hasX = false;
    this.at = new Float64Array(RING);
    this.n = 0;
    this.lastTradeAt = 0;    // when a print last arrived (local clock)
    this.lastMsgAt = 0;      // when ANY packet last arrived
    this.lastTradeT = 0;     // exchange timestamp of that print
    this.behind = 0;         // prints the venue has that we do not
    this.behindSince = 0;
    this.blocked = [];       // [at, ms] long tasks
    this.events = [];        // recent stalls / resyncs / reconnects, newest last
    this.counts = { trades: 0, heals: 0, healMs: 0, resyncs: 0, reconnects: 0, gaps: 0 };
    this.stall = null;       // { reason, since } while something is holding prints back
    this.warnedAt = 0;
    this.skew = 0;           // this clock minus the venue's, ms (positive = we run fast)
    this.skewRtt = null;     // round trip of the sample it came from, as its error bar
    this.observeLongTasks();
  }

  // Measure this machine's clock against the venue's and keep subtracting it.
  //
  // WITHOUT THIS THE INSTRUMENT IS WORSE THAN USELESS: lag is measured as
  // `now - exchange timestamp`, so a clock that runs fast is reported as feed
  // delay, indistinguishable from a genuinely late feed. This laptop had
  // drifted 697ms ahead of Binance, which painted the pill amber at 779ms on
  // a feed whose real delivery was 82ms -- and sent us looking at XAUT, the
  // network and the renderer for a fault that was in the motherboard. It had
  // never synced once (`Source: Local CMOS Clock`) and was drifting about
  // 150ms a day, so this is not a one-off to be waved away.
  //
  // `probe` returns the venue's current epoch ms. Sampling is NTP's trick:
  // the exchange stamps its reply somewhere inside the round trip, so the
  // sample with the SMALLEST round trip has the tightest bound on where, and
  // averaging in the slow ones only adds noise.
  trackClock(probe, { every = 600_000, samples = 5 } = {}) {
    if (!probe) return;
    const run = async () => {
      let best = null;
      for (let i = 0; i < samples; i++) {
        const t0 = Date.now();
        let server;
        try { server = await probe(); } catch { continue; }
        const t1 = Date.now(), rtt = t1 - t0;
        if (!Number.isFinite(server)) continue;
        if (!best || rtt < best.rtt) best = { rtt, offset: (t0 + rtt / 2) - server };
        await new Promise((r) => setTimeout(r, 150));
      }
      if (!best) return;
      const was = this.skew;
      this.skew = Math.round(best.offset);
      this.skewRtt = best.rtt;
      if (Math.abs(this.skew) > 250 && Math.abs(this.skew - was) > 100) {
        this.note('clock', `this machine is ${Math.abs(this.skew)}ms ${this.skew > 0 ? 'ahead of' : 'behind'} the venue (±${Math.round(best.rtt / 2)}ms); lag figures are corrected by it`);
      }
    };
    run();
    clearInterval(this.clockTimer);
    this.clockTimer = setInterval(run, every);
    this.clockTimer.unref?.();
  }

  // Long tasks are the only way to see the renderer stealing the thread from
  // the socket. Not every browser ships the entry type; losing it costs us the
  // `blocked` figure and nothing else, so it is not worth guarding against.
  observeLongTasks() {
    try {
      this.po = new PerformanceObserver((l) => {
        const now = Date.now();
        for (const e of l.getEntries()) {
          if (e.duration < 50) continue;
          this.blocked.push([now, e.duration]);
          if (e.duration > 500) this.note('blocked', `main thread busy ${Math.round(e.duration)}ms`);
        }
        if (this.blocked.length > 256) this.blocked.splice(0, this.blocked.length - 256);
      });
      this.po.observe({ entryTypes: ['longtask'] });
    } catch { /* not supported; `blocked` stays empty */ }
  }

  // Any packet at all. Proves the socket is alive, proves nothing about trades.
  msg() { this.lastMsgAt = Date.now(); }

  // One print, with the exchange's own timestamp on it. `t` is the trade time
  // in ms; feeds that cannot supply one pass 0 and only the gap is tracked.
  // `xt`, where a feed can supply it, is the EXCHANGE's own timestamp. On the
  // NSE relay `t` is only the moment the VPS decoded the packet, so `t` alone
  // measures the relay-to-browser hop and says nothing about how long the tick
  // took to reach the relay in the first place.
  trade(t, xt) {
    const now = Date.now();
    this.lastMsgAt = now;
    this.lastTradeAt = now;
    this.counts.trades++;
    if (!t) return;
    this.lastTradeT = t;
    const i = this.n++ % RING;
    this.lag[i] = now - t;
    this.xlag[i] = xt ? now - xt : NaN;
    if (xt) this.hasX = true;
    this.at[i] = now;
    // A relay figure that is reliably negative is a clock difference between
    // this machine and the relay, not a feed arriving from the future. Said
    // once, because every latency number here is then suspect by that much.
    if (this.lag[i] < -250 && !this.skewed) {
      this.skewed = true;
      this.note('clock', `this machine reads ${Math.round(-this.lag[i])}ms behind the relay — lag figures carry that error`);
    }
  }

  // How many prints the venue says it has issued that we have not seen. Only
  // feeds that publish a last-trade id can answer this; the rest stay at 0.
  setBehind(k) {
    const was = this.behind;
    this.behind = Math.max(0, k | 0);
    if (this.behind > 0 && was === 0) this.behindSince = Date.now();
    if (this.behind === 0) this.behindSince = 0;
  }

  // Something is deliberately holding prints back (a gap heal, a resync).
  // Named, so the pill can say which rather than just going amber.
  hold(reason) { if (!this.stall) this.stall = { reason, since: Date.now() }; }
  release() {
    if (!this.stall) return 0;
    const ms = Date.now() - this.stall.since;
    if (this.stall.reason === 'healing') { this.counts.heals++; this.counts.healMs += ms; }
    if (ms > 1000) this.note(this.stall.reason, `held prints for ${(ms / 1000).toFixed(1)}s`);
    this.stall = null;
    return ms;
  }

  note(kind, detail) {
    this.events.push({ at: Date.now(), kind, detail });
    if (this.events.length > 100) this.events.shift();
    if (kind === 'resync') this.counts.resyncs++;
    if (kind === 'reconnect') this.counts.reconnects++;
    if (kind === 'gap') this.counts.gaps++;
    console.warn(`[feed] ${kind}: ${detail}`);
  }

  // Percentiles are reported with the clock offset removed, so every figure
  // above is the feed's own delay and not this machine's error.
  pct(p, which = 'lag') {
    const now = Date.now(), v = [], src = this[which];
    const n = Math.min(this.n, RING);
    for (let i = 0; i < n; i++) if (now - this.at[i] <= WINDOW_MS && !Number.isNaN(src[i])) v.push(src[i]);
    if (!v.length) return null;
    v.sort((a, b) => a - b);
    return Math.round(v[Math.min(v.length - 1, Math.floor(p * v.length))]) - this.skew;
  }

  // One call per header refresh. `state` is what the pill colours itself by,
  // `why` is the sentence a human needs to know what to do about it.
  //
  // The order of the checks is the diagnosis: a held stream explains itself, a
  // blocked thread is ours to fix, a venue that has moved on without us is a
  // dead stream, high lag is the network, and a quiet market is not a fault at
  // all. Judging on print age alone -- which is what the old pill did -- gets
  // the last two exactly backwards.
  snapshot({ quietLimitS = 10 } = {}) {
    const now = Date.now();
    const sinceTrade = this.lastTradeAt ? (now - this.lastTradeAt) / 1000 : null;
    const sinceMsg = this.lastMsgAt ? (now - this.lastMsgAt) / 1000 : null;
    let blocked = 0;
    for (const [at, ms] of this.blocked) if (now - at <= 10_000) blocked += ms;
    const p50 = this.pct(0.5), p90 = this.pct(0.9);
    const x50 = this.hasX ? this.pct(0.5, 'xlag') : null;
    const x90 = this.hasX ? this.pct(0.9, 'xlag') : null;
    const behindFor = this.behindSince ? (now - this.behindSince) / 1000 : 0;

    let state = 'ok', why = '';
    if (this.stall) {
      const held = (now - this.stall.since) / 1000;
      if (held > 1) { state = 'warn'; why = `${this.stall.reason} — prints held ${held.toFixed(1)}s`; }
    } else if (sinceMsg != null && sinceMsg > quietLimitS) {
      state = 'bad'; why = `no packets for ${sinceMsg.toFixed(0)}s — socket is gone`;
    } else if (this.behind > 0 && behindFor > 3) {
      state = 'bad'; why = `${this.behind} prints behind for ${behindFor.toFixed(0)}s — trade stream stalled`;
    } else if (blocked > 2000) {
      state = 'warn'; why = `main thread blocked ${(blocked / 1000).toFixed(1)}s of the last 10s`;
    } else if (p90 != null && p90 > 1000) {
      state = 'bad'; why = `delivery lag ${(p90 / 1000).toFixed(1)}s`;
    } else if (x90 != null && x90 > 2000) {
      // Exchange timestamps here are whole seconds, so a tick stamped at the
      // top of its second and delivered instantly still measures up to 999ms.
      // The threshold sits above that, and is not a claim about the hop.
      state = 'bad'; why = `${(x90 / 1000).toFixed(1)}s behind the exchange clock`;
    } else if (p90 != null && p90 > 250) {
      state = 'warn'; why = `delivery lag ${p90}ms`;
    }

    // Warn at most once every 5s, so a sustained fault is one line a tick
    // instead of a console that scrolls away the first occurrence.
    if (state === 'bad' && now - this.warnedAt > 5000) {
      this.warnedAt = now;
      console.warn(`[feed] ${why} | lag p50 ${p50}ms p90 ${p90}ms | last print ${sinceTrade?.toFixed(1)}s ago | blocked ${Math.round(blocked)}ms/10s`);
    }
    return { state, why, p50, p90, x50, x90, sinceTrade, sinceMsg, blocked: Math.round(blocked), behind: this.behind, behindFor, skew: this.skew, skewRtt: this.skewRtt };
  }

  // Printed by `flowscope.lat()` in the console. Deliberately a table of the
  // raw numbers rather than a verdict: when something is wrong at 09:20 the
  // useful thing is the counts, not a label.
  report() {
    const s = this.snapshot();
    console.table({
      'lag p50 (ms)': s.p50, 'lag p90 (ms)': s.p90, 'lag max 30s (ms)': this.pct(1),
      'exchange lag p50 (ms)': s.x50, 'exchange lag p90 (ms)': s.x90,
      'since last print (s)': s.sinceTrade?.toFixed(1), 'since last packet (s)': s.sinceMsg?.toFixed(1),
      'prints behind': s.behind, 'blocked ms /10s': s.blocked,
      trades: this.counts.trades, 'gap heals': this.counts.heals,
      'heal total (ms)': Math.round(this.counts.healMs), 'book resyncs': this.counts.resyncs,
      reconnects: this.counts.reconnects, 'id gaps': this.counts.gaps,
    });
    console.log(this.events.slice(-20).map((e) => `${new Date(e.at).toLocaleTimeString()}  ${e.kind}  ${e.detail}`).join('\n'));
    return s;
  }
}
