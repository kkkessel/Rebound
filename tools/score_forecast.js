'use strict';
const fs=require('node:fs'), forecast=require('./fixtures/forecast_1_6.js');
const groups=JSON.parse(fs.readFileSync(process.argv[2],'utf8')),results={};
for(const {bars,step,period} of groups){
  const r=results[period]??={n:0,inside:0,absPct:0,flatPct:0,directional:0,correct:0};
  for(let i=59;i+3<bars.length;i+=3){
    const future=bars[i+3];
    if(future.t!==bars[i].t+3*step)continue;
    const f=forecast.predict(bars.slice(i-59,i+1),step);if(!f)continue;
    const target=f.points[2];
    r.n++;
    r.inside+=Number(future.c>=target.lo&&future.c<=target.hi);
    r.absPct+=Math.abs(target.mid/future.c-1)*100;r.flatPct+=Math.abs(bars[i].c/future.c-1)*100;
    if(f.trend){r.directional++;r.correct+=Number(f.trend===Math.sign(future.c-bars[i].c));}
  }
}
console.log(JSON.stringify(results,null,2));
