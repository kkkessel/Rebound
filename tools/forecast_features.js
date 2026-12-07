'use strict';
const fs = require('node:fs');
const {marketVolatility} = require('../ios/Web/forecast.js');
const groups = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const records = [];
for (const {symbol, period, step, bars} of groups) {
  for (let i=40; i+3<bars.length; i++) {
    if (bars[i+3].t !== bars[i].t+3*step) continue;
    const volatility = marketVolatility(bars.slice(Math.max(0,i-79),i+1), step);
    if (volatility === null) continue;
    const actual = [1,2,3].map(h => Math.log(bars[i+h].c/bars[i].c));
    records.push({symbol,period,t:bars[i].t,lastTarget:bars[i+3].t,vol:volatility,actual});
  }
}
process.stdout.write(JSON.stringify(records));
