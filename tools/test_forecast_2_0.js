'use strict';
const assert = require('node:assert/strict');
const model = require('../ios/Web/forecast.js');
const previous = require('./fixtures/forecast_1_7.js');
const config = require('../ios/Web/forecast-data.js').models['5m'];
const step = 300000;
const candles = Array.from({length:165}, (_,i) => {
  const o=100+Math.sin(i/5), c=o+Math.sin(i/2)/4;
  return {t:i*step,o,h:Math.max(o,c)+.2,l:Math.min(o,c)-.2,c,v:5+i%13};
});
const history=candles.slice(0,160), anchor=history[159];
const volatility=model.marketVolatility(history,step);
const scenarios=model.analogues(history,step);
const result=model.project({...anchor,closeAt:160*step},step,config,volatility,scenarios);
assert.equal(scenarios.count,16);
assert.equal(scenarios.paths.length,3);
for (const [i,p] of result.points.entries()) {
  assert.equal(p.closeAt,(161+i)*step);
  assert(p.lo<=p.innerLo&&p.innerLo<=p.mid&&p.mid<=p.innerHi&&p.innerHi<=p.hi);
}
assert.deepEqual(model.project(anchor,step,config,volatility).points,previous.project(anchor,step,config,volatility).points);
assert.equal(model.analogues(history.slice(-22),step),null);
assert(model.marketVolatility(history.slice(-22),step,8)>0);
assert.equal(model.marketVolatility(history.slice(-7),step,8),null);
const gap=history.filter((_,i)=>i!==90);
assert.equal(model.analogues(gap,step),null);
assert.equal(model.marketVolatility(gap,step),null);
assert.equal(model.analogues([...history.slice(0,-1),{...anchor,v:NaN}],step),null);
const flat=history.map(b=>({...b,o:1,h:1,l:1,c:1,v:0}));
assert.equal(model.analogues(flat,step).paths[2].flat,16);
console.log('Verified paths, forecast horizon, interval nesting, legacy fallback, short history, gaps and inactive markets.');
