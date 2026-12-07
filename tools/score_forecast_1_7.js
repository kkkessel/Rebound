'use strict';

const fs = require('node:fs');
const forecast = require('./fixtures/forecast_1_7.js');
const legacy = require('./fixtures/forecast_1_6.js');
const groups = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const profile = process.argv[3] ? JSON.parse(fs.readFileSync(process.argv[3], 'utf8')) :
  require('../ios/Web/forecast-data.js');
const results = {}, forecasts = [];

for (const {symbol, bars, step, period} of groups) {
  const r = results[period] ??= {n:0, inside:0, insideCentral:0, oldInside:0, absPct:0, oldAbsPct:0, flatPct:0,
    widthPct:0, centralWidthPct:0, oldWidthPct:0, oldDirectional:0, oldCorrect:0};
  const first = Math.max(59, bars.findIndex(bar => bar.t >= profile.models[period].testStart));
  for (let i=first; i+3<bars.length; i+=3) {
    const anchor = bars[i], actual = bars[i+3];
    if (actual.t !== anchor.t+3*step) continue;
    const history = bars.slice(Math.max(0,i-79), i+1);
    const volatility = forecast.marketVolatility(history, step), prior = legacy.predict(history, step);
    if (volatility === null || !prior) continue;
    const next = forecast.project({...anchor,closeAt:anchor.t+step},step,profile.models[period],volatility);
    const estimate = next.points[2], older = prior.points[2];
    r.n++;
    r.inside += Number(actual.c >= estimate.lo && actual.c <= estimate.hi);
    r.insideCentral += Number(actual.c >= estimate.innerLo && actual.c <= estimate.innerHi);
    r.oldInside += Number(actual.c >= older.lo && actual.c <= older.hi);
    r.absPct += Math.abs(estimate.mid/actual.c-1)*100;
    r.oldAbsPct += Math.abs(older.mid/actual.c-1)*100;
    r.flatPct += Math.abs(anchor.c/actual.c-1)*100;
    r.widthPct += (estimate.hi-estimate.lo)/anchor.c*100;
    r.centralWidthPct += (estimate.innerHi-estimate.innerLo)/anchor.c*100;
    const direction = Math.sign(actual.c-anchor.c);
    r.oldWidthPct += (older.hi-older.lo)/anchor.c*100;
    if (prior.trend) {r.oldDirectional++;r.oldCorrect+=Number(prior.trend===direction);}
    forecasts.push({symbol,period,i,actual:actual.c,close:anchor.c,estimate});
  }
}
if (process.argv[4]) fs.writeFileSync(process.argv[4], JSON.stringify(forecasts));
console.log(JSON.stringify(results, null, 2));
