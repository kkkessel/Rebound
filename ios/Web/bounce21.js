/* Rebound 2.1. All times are UTC milliseconds. Inputs are closed OHLCV bars.
 * Times on outputs refer to the close boundary: open time + interval. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.ReboundBounce21 = factory();
})(typeof self === 'object' ? self : this, function () {
  'use strict';

  const DEFAULT_METHOD = 'candidate';
  const HISTORY = 21;
  const LEVEL_BARS = 12;
  const MAX_SETUP_BARS = 3;
  const CONFIRM_BARS = 4;
  const COOLDOWN_BARS = 4;

  const empty = status => ({
    state: 'WAIT', status, side: null, level: null,
    id: null, since: null, event: null, reason: null
  });

  function validBar(b) {
    return b && Number.isSafeInteger(b.t) && b.t >= 0 &&
      [b.o, b.h, b.l, b.c, b.v].every(Number.isFinite) &&
      b.l > 0 && b.l <= Math.min(b.o, b.c) && b.h >= Math.max(b.o, b.c) && b.v >= 0;
  }

  function createDetector(options) {
    const { symbol, intervalMs, method = DEFAULT_METHOD } = options || {};
    if (typeof symbol !== 'string' || !symbol || !Number.isSafeInteger(intervalMs) || intervalMs <= 0 ||
        !['candidate', 'baseline'].includes(method)) throw new TypeError('symbol, intervalMs or method');
    let history = [];
    let phase = null;
    let cooldownUntil = -Infinity;
    let previousOutput = empty('insufficient');
    let warming = 'insufficient';

    function reset(status) {
      history = [];
      phase = null;
      cooldownUntil = -Infinity;
      warming = status;
      previousOutput = empty(status);
    }

    function snapshot(p, event, reason) {
      return {
        state: p.state, status: 'ok', side: p.side, level: p.level,
        id: p.id, since: p.since, event: event || null, reason: reason || p.reason
      };
    }

    function transition(p, state, time, reason) {
      p.state = state;
      p.since = time;
      p.reason = reason;
      const event = { id: p.id + ':' + state, episodeId: p.id, state, side: p.side, time, level: p.level, reason };
      return snapshot(p, event);
    }

    function cancel(time, reason) {
      const output = transition(phase, 'CANCELLED', time, reason);
      phase = null;
      cooldownUntil = time + COOLDOWN_BARS * intervalMs;
      return output;
    }

    function context() {
      let tr = 0;
      for (let i = 1; i < history.length; i++) {
        const b = history[i], prev = history[i - 1].c;
        tr += Math.max(b.h - b.l, Math.abs(b.h - prev), Math.abs(b.l - prev));
      }
      const levels = history.slice(-LEVEL_BARS);
      const recent = history.slice(-4);
      return {
        atr: tr / (HISTORY - 1),
        low: Math.min(...levels.map(b => b.l)),
        high: Math.max(...levels.map(b => b.h)),
        ceiling: Math.max(...recent.map(b => b.c)),
        floor: Math.min(...recent.map(b => b.c))
      };
    }

    function evaluateSetup(b, time, starting) {
      const p = phase, direction = p.side === 'LONG' ? 1 : -1;
      p.extreme = direction === 1 ? Math.min(b.l, p.extreme) : Math.max(b.h, p.extreme);
      const reclaim = direction * (b.c - p.level) / p.atr;
      const recovery = direction * (b.c - p.extreme) / p.atr;
      if (reclaim < -0.55) return cancel(time, 'level_broken');
      if (p.state === 'CONFIRMED') {
        if (time < p.since + CONFIRM_BARS * intervalMs) return snapshot(p);
        phase = null;
        cooldownUntil = time;
        return empty('ok');
      }
      const range = b.h - b.l;
      const position = range > 0 ? (direction === 1 ? b.c - b.l : b.h - b.c) / range : 0;
      if (b.v > 0 && reclaim >= 0 && recovery >= 0.55 && position >= 0.55) {
        return transition(p, 'CONFIRMED', time, 'level_reclaimed');
      }
      if (time >= p.started + MAX_SETUP_BARS * intervalMs) return cancel(time, 'setup_expired');
      return starting ? transition(p, 'EARLY', time, 'level_test') : snapshot(p);
    }

    function evaluate(b, time) {
      if (phase) return evaluateSetup(b, time, false);
      if (time < cooldownUntil || b.v === 0) return empty('ok');
      const ctx = context();
      if (!(ctx.atr > 0)) return empty('ok');
      const baseline = method === 'baseline';
      const tolerance = baseline ? 0 : 0.12 * ctx.atr;
      let lower = b.l <= ctx.low + tolerance;
      let upper = b.h >= ctx.high - tolerance;
      if (baseline) {
        lower = lower && b.c > ctx.low;
        upper = upper && b.c < ctx.high;
      } else {
        lower = lower && ctx.ceiling - b.l >= 0.9 * ctx.atr && b.c >= ctx.low - 0.55 * ctx.atr;
        upper = upper && b.h - ctx.floor >= 0.9 * ctx.atr && b.c <= ctx.high + 0.55 * ctx.atr;
      }
      // A single OHLC candle cannot establish which side was tested first.
      if (lower === upper) return empty('ok');
      const side = lower ? 'LONG' : 'SHORT';
      phase = {
        id: [symbol, intervalMs, b.t, side].join(':'), side,
        level: lower ? ctx.low : ctx.high, extreme: lower ? b.l : b.h,
        atr: ctx.atr, started: time, state: 'EARLY', since: time, reason: 'level_test'
      };
      if (baseline) return transition(phase, 'CONFIRMED', time, 'simple_reclaim');
      return evaluateSetup(b, time, true);
    }

    function at(asOf, keepEvent) {
      const last = history[history.length - 1];
      if (!Number.isSafeInteger(asOf) || (last && asOf < last.t + intervalMs)) return empty('invalid');
      if (last && asOf >= last.t + 2 * intervalMs) return empty('stale');
      return keepEvent ? { ...previousOutput } : { ...previousOutput, event: null };
    }

    function push(b, asOf = Date.now()) {
      if (!Number.isSafeInteger(asOf)) return empty('invalid');
      // A rolling market feed may contain a changing, unfinished final candle.
      if (b && Number.isSafeInteger(b.t) && b.t + intervalMs > asOf) return at(asOf, false);
      if (!validBar(b)) { reset('invalid'); return empty('invalid'); }
      const prev = history[history.length - 1];
      if (prev && b.t === prev.t && ['o', 'h', 'l', 'c', 'v'].every(k => b[k] === prev[k])) {
        return at(asOf, false);
      }
      if (prev && b.t <= prev.t) { reset('invalid'); return empty('invalid'); }
      if (prev && b.t !== prev.t + intervalMs) reset('gap');
      const time = b.t + intervalMs;
      previousOutput = history.length < HISTORY ? empty(warming) : evaluate(b, time);
      history.push({ t: b.t, o: b.o, h: b.h, l: b.l, c: b.c, v: b.v });
      if (history.length > HISTORY) history.shift();
      return at(asOf, true);
    }
    return { push, current: (asOf = Date.now()) => at(asOf, false) };
  }

  function scan(bars, options) {
    const { asOf = Date.now(), intervalMs } = options || {};
    const detector = createDetector(options);
    if (!Array.isArray(bars) || !Number.isSafeInteger(asOf)) return empty('invalid');
    let last = empty('insufficient'), lastTime = null;
    for (const b of bars) {
      if (b && Number.isSafeInteger(b.t) && b.t + intervalMs > asOf) continue;
      last = detector.push(b, asOf);
      lastTime = b && b.t;
    }
    return Number.isSafeInteger(lastTime) && asOf >= lastTime + 2 * intervalMs ? empty('stale') : last;
  }

  return Object.freeze({ createDetector, scan, defaultMethod: DEFAULT_METHOD });
});
