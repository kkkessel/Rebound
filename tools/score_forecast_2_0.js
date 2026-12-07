'use strict';

// Usage: node tools/score_forecast_2_0.js /path/to/forecast_2_0_candles.json
const fs = require('node:fs');
const model = require('../ios/Web/forecast.js');
const previous = require('./fixtures/forecast_1_7.js');
const profile = require('../ios/Web/forecast-data.js');
const groups = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const summary = [];
for (const {symbol, period, bars, step} of groups) {
  const calibration=profile.models[period];
  const cutoff=Math.max(Math.floor(bars.length*.75),bars.findIndex(b=>b.t>=calibration.testStart));
  const stats={symbol,period,n:0,conditional:0,hits:0,calls:0,inner:0,wide:0,
    absPct:0,innerWidthPct:0,wideWidthPct:0,intervalScore:0,oldN:0,oldAbsPct:0,oldInner:0,oldWide:0,
    oldInnerWidthPct:0,oldWideWidthPct:0,oldIntervalScore:0,shortHistory:0};
  for (let i=cutoff; i+3<bars.length; i+=3) {
    const history=bars.slice(Math.max(0,i-159),i+1), last=bars[i], actual=bars[i+3];
    if (actual.t!==last.t+3*step) continue;
    const volatility=model.marketVolatility(history,step,8), olderVol=previous.marketVolatility(history,step);
    if (volatility==null) continue;
    const examples=model.analogues(history,step);
    const anchor={...last,closeAt:last.t+step};
    const current=model.project(anchor,step,calibration,volatility,examples).points[2];
    if (!olderVol) stats.shortHistory++;
    if (examples) {
      stats.conditional++;
      const p=examples.paths[2];
      // A tilt label requires at least 60% of the historical paths to agree.
      const up=p.up/examples.count>=.60, down=(examples.count-p.up-p.flat)/examples.count>=.60;
      if (up||down) {stats.calls++;stats.hits+=Number(up?actual.c>last.c:actual.c<last.c);}
    }
    function intervalScore(p) {
      return (p.innerHi-p.innerLo + 10*Math.max(0,p.innerLo-actual.c,actual.c-p.innerHi))/last.c*100;
    }
    stats.n++;
    stats.absPct+=Math.abs(current.mid/actual.c-1)*100;
    stats.inner+=Number(current.innerLo<=actual.c&&actual.c<=current.innerHi);
    stats.wide+=Number(current.lo<=actual.c&&actual.c<=current.hi);
    stats.innerWidthPct+=(current.innerHi-current.innerLo)/last.c*100;
    stats.wideWidthPct+=(current.hi-current.lo)/last.c*100;
    stats.intervalScore+=intervalScore(current);
    if (olderVol!=null) {
      const prior=previous.project(anchor,step,calibration,olderVol).points[2];
      stats.oldN++;
      stats.oldAbsPct+=Math.abs(prior.mid/actual.c-1)*100;
      stats.oldInner+=Number(prior.innerLo<=actual.c&&actual.c<=prior.innerHi);
      stats.oldWide+=Number(prior.lo<=actual.c&&actual.c<=prior.hi);
      stats.oldInnerWidthPct+=(prior.innerHi-prior.innerLo)/last.c*100;
      stats.oldWideWidthPct+=(prior.hi-prior.lo)/last.c*100;
      stats.oldIntervalScore+=intervalScore(prior);
    }
  }
  summary.push(stats);
}
console.log(JSON.stringify(summary,null,2));
