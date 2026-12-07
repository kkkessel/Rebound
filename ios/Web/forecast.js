'use strict';

const ReboundForecast = (() => {
  const horizons = [1, 2, 3];
  const context = 12;
  const clip = (value, limit) => Math.max(-limit, Math.min(limit, value));

  function marketVolatility(history, interval, minimumBars=41) {
    const bars = history.slice(-80);
    if (bars.length < minimumBars || !bars.every((bar, i) => bar.c > 0 &&
      Number.isFinite(bar.c) && Number.isFinite(bar.t) && (!i || bar.t - bars[i - 1].t === interval))) return null;

    const logPrice = bars.map(bar => Math.log(bar.c));
    const moves = logPrice.slice(1).map((value, i) => value - logPrice[i]);
    const baselineVariance = moves.reduce((sum, move) => sum + move ** 2, 0) / moves.length;
    let recentVariance = baselineVariance;
    for (const move of moves.slice(-35)) recentVariance = .85 * recentVariance + .15 * move ** 2;
    return Math.max(.00002, Math.sqrt(.55 * baselineVariance + .45 * recentVariance));
  }

  function candleShape(bars, end) {
    let range = 0, volume = 0;
    for (let i=end-context; i<end; i++) {
      const b=bars[i], previous=bars[i-1].c;
      range += Math.log(Math.max(b.h,previous) / Math.min(b.l,previous));
      volume += b.v;
    }
    const b = bars[end], scale = Math.max(.00002, range / context);
    const closeLocation = b.h > b.l ? 2 * (b.c-b.l) / (b.h-b.l) - 1 : 0;
    const relativeVolume = volume > 0 ? Math.log1p(context*b.v/volume)-Math.LN2 : 0;
    return {scale, features:[
      clip(Math.log(b.c/b.o)/scale, 3), closeLocation,
      clip(Math.log(b.h/b.l)/scale, 3), clip(relativeVolume, 2),
      clip(Math.log(b.c/bars[end-3].c)/(scale*Math.sqrt(3)), 3)
    ]};
  }

  function quantile(values, q) {
    const offset=(values.length-1)*q, low=Math.floor(offset), high=Math.ceil(offset);
    return values[low]+(values[high]-values[low])*(offset-low);
  }

  // Compare only complete OHLCV windows. A candidate's following three bars must
  // also end before the current feature window. No future price is read at its origin.
  function analogues(history, interval) {
    const bars=history.slice(-160), end=bars.length-1;
    if (bars.length<64 || !bars.every((b,i)=>Number.isFinite(b.t) &&
      (!i || b.t-bars[i-1].t===interval) && [b.o,b.h,b.l,b.c,b.v].every(Number.isFinite) &&
      b.o>0 && b.c>0 && b.l>0 && b.l<=Math.min(b.o,b.c) && b.h>=Math.max(b.o,b.c) && b.v>=0)) return null;
    const current=candleShape(bars,end), candidates=[];
    for (let i=context+1; i+3<end-context; i++) {
      const {scale,features}=candleShape(bars,i);
      const distance=features.reduce((sum,v,k)=>sum+(v-current.features[k])**2,0);
      candidates.push({i,scale,distance});
    }
    candidates.sort((a,b)=>a.distance-b.distance || b.i-a.i);
    const selected=[];
    for (const candidate of candidates) {
      // Each subsequent realised path must have distinct bars.
      if (selected.every(item=>Math.abs(candidate.i-item.i)>=3)) selected.push(candidate);
      if (selected.length===16) break;
    }
    if (selected.length<10) return null;
    const paths=horizons.map(h=>{
      const moves=selected.map(({i,scale})=>Math.log(bars[i+h].c/bars[i].c)*current.scale/scale)
        .sort((a,b)=>a-b);
      const up=moves.filter(move=>move>0).length, flat=moves.filter(move=>move===0).length;
      return {p10:quantile(moves,.1), median:quantile(moves,.5), p90:quantile(moves,.9), up, flat};
    });
    return {count:selected.length,paths};
  }

  function project(anchor, interval, model, observedVolatility, examples=null) {
    const volatility = observedVolatility ?? model.typicalVolatility;
    const widening = observedVolatility == null ? 1.25 : 1;
    const points = horizons.map((horizon, index) => {
      const scale = volatility * Math.sqrt(horizon) * widening;
      const width = model.widths[index] * scale, typicalInner = model.centralWidths[index] * scale;
      const path=examples?.paths[index];
      // Small analogue sets have noisy medians and tails. Shrink the median to
      // the last close, and the endpoints to the older calibrated interval.
      const mid=path ? .25*clip(path.median,scale) : 0;
      const innerLo=path ? Math.max(-width,Math.min(mid,-.70*typicalInner+.30*path.p10)) : -typicalInner;
      const innerHi=path ? Math.min(width,Math.max(mid,.70*typicalInner+.30*path.p90)) : typicalInner;
      return {
        closeAt: anchor.closeAt + horizon * interval,
        mid: anchor.c*Math.exp(mid), lo: anchor.c*Math.exp(-width), hi: anchor.c*Math.exp(width),
        innerLo: anchor.c*Math.exp(innerLo), innerHi: anchor.c*Math.exp(innerHi)
      };
    });
    return {anchor, points, examples};
  }

  return {marketVolatility, analogues, project};
})();
if (typeof module !== 'undefined') module.exports = ReboundForecast;
