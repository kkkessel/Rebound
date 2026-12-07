'use strict';
// Score original Kronos-mini output and the shipped forecast on identical origin bars.
const fs = require('node:fs');
const forecast = require('../ios/Web/forecast.js');
const profile = require('../ios/Web/forecast-data.js');
const read = path => JSON.parse(fs.readFileSync(path, 'utf8'));
const groups = read(process.argv[2]);
const reference = read(process.argv[3]);
const summary = {};
for (const row of reference) {
  const group = groups.find(g => g.symbol === row.symbol && g.period === row.period);
  const i = group.bars.findIndex(b => b.t === row.t);
  if (i < 159 || group.bars[i].c !== row.origin || group.bars[i+3].c !== row.actual)
    throw Error('Input history or outcome differs from the reference run');
  const history = group.bars.slice(i-159, i+1);
  const anchor = {...group.bars[i], closeAt: row.t+group.step};
  const predicted = forecast.project(anchor, group.step, profile.models[row.period],
    forecast.marketVolatility(history, group.step, 8), forecast.analogues(history, group.step));
  const models = {kronos:row.kronos, rebound:predicted.points[2].mid, last:row.origin};
  for (const id of [row.symbol + '/' + row.period, 'all']) {
    const groupScore = summary[id] ??= {};
    for (const [model, estimate] of Object.entries(models)) {
      const stats = groupScore[model] ??= {n:0, absPct:0, correct:0, directed:0};
      stats.n++;
      stats.absPct += Math.abs(estimate / row.actual-1)*100;
      const direction = Math.sign(estimate-row.origin);
      if (direction) {
        stats.directed++;
        stats.correct += Number(direction === Math.sign(row.actual-row.origin));
      }
    }
  }
}
for (const models of Object.values(summary))
  for (const stats of Object.values(models)) stats.mape=stats.absPct/stats.n;
console.log(JSON.stringify(summary,null,2));
