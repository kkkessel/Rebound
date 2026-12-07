'use strict';

const ReboundForecast = (() => {
  const horizons = [1, 2, 3];

  function marketVolatility(history, interval) {
    const bars = history.slice(-80);
    if (bars.length < 41 || !bars.every((bar, i) => bar.c > 0 &&
      Number.isFinite(bar.c) && Number.isFinite(bar.t) && (!i || bar.t - bars[i - 1].t === interval))) return null;

    const logPrice = bars.map(bar => Math.log(bar.c));
    const moves = logPrice.slice(1).map((value, i) => value - logPrice[i]);
    const baselineVariance = moves.reduce((sum, move) => sum + move ** 2, 0) / moves.length;
    let recentVariance = baselineVariance;
    for (const move of moves.slice(-35)) recentVariance = .85 * recentVariance + .15 * move ** 2;
    return Math.max(.00002, Math.sqrt(.55 * baselineVariance + .45 * recentVariance));
  }

  function project(anchor, interval, model, observedVolatility) {
    const volatility = observedVolatility ?? model.typicalVolatility;
    const widening = observedVolatility == null ? 1.25 : 1;
    const points = horizons.map((horizon, index) => {
      const scale = volatility * Math.sqrt(horizon) * widening;
      const width = model.widths[index] * scale;
      const innerWidth = model.centralWidths[index] * scale;
      return {
        closeAt: anchor.closeAt + horizon * interval,
        mid: anchor.c,
        lo: anchor.c * Math.exp(-width),
        hi: anchor.c * Math.exp(width),
        innerLo: anchor.c * Math.exp(-innerWidth),
        innerHi: anchor.c * Math.exp(innerWidth)
      };
    });
    return {anchor, points};
  }

  return {marketVolatility, project};
})();
if (typeof module !== 'undefined') module.exports = ReboundForecast;
