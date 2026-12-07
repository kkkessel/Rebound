/* Rebound 2.1: three bars from closed, contiguous OHLC observations. */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.ReboundForecast21 = api;
})(typeof globalThis === "object" ? globalThis : this, function () {
  "use strict";

  const HORIZON = 3;
  const WINDOW = 48;
  const MAX_HISTORY = 160;
  const BAND_WINDOW = 120;
  const DEFAULT_MODEL = "range";
  const MODELS = ["flat", "range", "drift"];

  function number(value) {
    if (typeof value === "number") return value;
    if (typeof value === "string" && value.trim() !== "") return Number(value);
    return NaN;
  }

  function validCandle(bar) {
    return [bar.o, bar.h, bar.l, bar.c].every(x => Number.isFinite(x) && x > 0) &&
      bar.l <= Math.min(bar.o, bar.c) && bar.h >= Math.max(bar.o, bar.c);
  }

  function percentile(sorted, p) {
    const pos = (sorted.length - 1) * p;
    const lo = Math.floor(pos);
    return sorted[lo] + (sorted[Math.ceil(pos)] - sorted[lo]) * (pos - lo);
  }

  function median(values) {
    return percentile(values.sort((a, b) => a - b), 0.5);
  }

  // All dates are Unix milliseconds. A candle closing exactly at "now" is available.
  function forecast(input, options) {
    const opts = options || {};
    const intervalMs = number(opts.intervalMs);
    const now = opts.now === undefined ? Date.now() : number(opts.now);
    const model = opts.model === undefined ? DEFAULT_MODEL : opts.model;
    const out = {
      status: "invalid", calculatedAt: now, intervalMs, horizon: HORIZON, model,
      lastClosedAt: null, lastFact: null, forecastFrom: null, openExcluded: false,
      closedCount: 0, candles: [], uncertainty: null
    };
    if (!Array.isArray(input) || !Number.isSafeInteger(intervalMs) || intervalMs <= 0 ||
        !Number.isSafeInteger(now) || !MODELS.includes(model)) return out;

    const history = [];
    // Read backwards to bound work on large arrays. Future rows never contribute prices.
    for (let i = input.length - 1; i >= 0 && history.length < MAX_HISTORY; i--) {
      const bar = input[i];
      if (!bar || !Number.isSafeInteger(number(bar.t))) return out;
      const t = number(bar.t);
      if (t + intervalMs > now) {
        if (t <= now) out.openExcluded = true;
        if (history.length) return out; // input is out of order
        continue;
      }
      const item = { t, o: number(bar.o), h: number(bar.h), l: number(bar.l), c: number(bar.c) };
      if (!validCandle(item)) return out;
      if (!history.length) {
        out.lastFact = item;
        out.lastClosedAt = t + intervalMs;
      }
      if (history.length && history[history.length - 1].t - t !== intervalMs) {
        out.status = "gap";
        return out;
      }
      history.push(item);
      out.closedCount = history.length;
    }
    history.reverse();
    if (!history.length) {
      out.status = out.openExcluded ? "open" : "insufficient";
      return out;
    }
    const last = history[history.length - 1];
    if (now - out.lastClosedAt >= intervalMs) {
      out.status = "stale";
      return out;
    }
    if (history.length < WINDOW + HORIZON) {
      out.status = "insufficient";
      return out;
    }

    let previous = last.c;
    const recent = history.slice(-WINDOW);
    const highFactor = median(recent.map(x => x.h / x.o));
    const lowFactor = median(recent.map(x => x.l / x.o));
    const band = /^(BTC|GRAM)USDT$/.test(opts.symbol || "") &&
      (intervalMs === 300000 || intervalMs === 3600000) &&
      history.length >= BAND_WINDOW + HORIZON;
    const sampleSize = [];
    for (let step = 1; step <= HORIZON; step++) {
      let c = last.c;
      let h = last.c;
      let l = last.c;
      if (model === "range") {
        // Price persistence plus median within-bar excursions. Dojis are intentional.
        h = last.c * highFactor;
        l = last.c * lowFactor;
      } else if (model === "drift") {
        // Direct historical medians at each lead, anchored to the close at the origin.
        const closes = [], highs = [], lows = [];
        for (let j = history.length - WINDOW; j < history.length; j++) {
          const anchor = history[j - step].c;
          closes.push(history[j].c / anchor);
          highs.push(history[j].h / anchor);
          lows.push(history[j].l / anchor);
        }
        c = last.c * (1 + 0.25 * (median(closes) - 1));
        h = Math.max(previous, c, last.c * median(highs));
        l = Math.min(previous, c, last.c * median(lows));
      }
      const path = { t: last.t + step * intervalMs, o: previous, h, l, c,
        closeLow: null, closeHigh: null };
      if (!validCandle(path)) return Object.assign(out, { candles: [], uncertainty: null });
      if (band) {
        const changes = [];
        for (let j = history.length - BAND_WINDOW; j < history.length; j++) {
          changes.push(history[j].c / history[j - step].c);
        }
        changes.sort((a, b) => a - b);
        // Marginal empirical bounds for each close; these are not simultaneous path bounds.
        path.closeLow = last.c * percentile(changes, 0.1);
        path.closeHigh = last.c * percentile(changes, 0.9);
        if (!Number.isFinite(path.closeLow) || !Number.isFinite(path.closeHigh)) {
          return Object.assign(out, { candles: [], uncertainty: null });
        }
        sampleSize.push(changes.length);
      }
      out.candles.push(path);
      previous = c;
    }
    out.forecastFrom = out.lastClosedAt;
    out.status = "ready";
    if (band) out.uncertainty = { scope: "close", type: "historical", nominalCoverage: 0.8, sampleSize };
    return out;
  }

  return Object.freeze({ forecast, DEFAULT_MODEL });
});
