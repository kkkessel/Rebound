#!/usr/bin/env node
'use strict';

// Reproduce the saved 2.0 origins and score all available fields on the fixed 2.1 grid.
// The two immutable 2.0 fixtures are byte copies of the shipped Web modules.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const old = require('./fixtures/forecast_2_0');
const calibration = require('./fixtures/forecast_2_0_profile').models;
const reference = require('./fixtures/kronos_mini_2_0.json');
const [inputDir, outDir, suppliedEngine] = process.argv.slice(2);
if (!inputDir || !outDir) throw Error('Usage: node tools/forecast21_paired.js KLINES_DIR OUTPUT_DIR [2.1-engine.js]');
const enginePath = suppliedEngine ? path.resolve(suppliedEngine) : path.join(__dirname,'../ios/Web/forecast21.js');
const modern = require(enginePath);
const from = Date.UTC(2026,10,16), until = Date.UTC(2026,11,2);
const timeframes = {'5m':300000,'1h':3600000};
const symbols = ['BTCUSDT','GRAMUSDT'];
const sha = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const iso = t => new Date(t).toISOString();
const sum = a => a.reduce((n,x)=>n+x,0);
const average = (n,d) => d ? n/d : null;
const error = (x,y) => 100 * Math.abs(x-y) / y;
const fields = ['o','h','l','c'];
function accumulator() {
  return {n:0, first:null, last:null, close:[0,0,0], field:[0,0,0,0], bandN:0, hits:[0,0,0], width:[0,0,0], kronosN:0, kronosErr:0};
}
function observe(a, pathC, target, full, bands, last, origin, kronos) {
  a.n++; a.first=Math.min(a.first??origin,origin); a.last=Math.max(a.last??origin,origin);
  pathC.forEach((x,k)=>{assert.ok(Number.isFinite(x) && x>0); a.close[k]+=error(x,target[k].c);});
  if(full) for(let h=0;h<3;h++)fields.forEach((k,i)=>{a.field[i]+=error(full[h][k],target[h][k]);});
  if(bands) {
    a.bandN++;
    bands.forEach(([lo,hi],i)=>{
      assert.ok(Number.isFinite(lo)&&Number.isFinite(hi)&&lo>0&&lo<=hi);
      a.hits[i]+=Number(lo<=target[i].c && target[i].c<=hi);
      a.width[i]+=100*(hi-lo)/last;
    });
  }
  if(kronos!=null){a.kronosN++;a.kronosErr+=error(kronos,target[2].c);}
}
function metrics(a, full) {
  return {n:a.n, firstOriginUTC:iso(a.first),lastOriginUTC:iso(a.last),
    closeMapePctByLead:a.close.map(x=>x/a.n), meanCloseMapePct:sum(a.close)/(3*a.n),
    ...(full ? {ohlcMapePct:sum(a.field)/(12*a.n), fieldMapePct:Object.fromEntries(fields.map((k,i)=>[k,a.field[i]/(3*a.n)]))} : {ohlcMapePct:null}),
    matchedCloseBands:{origins:a.bandN, hitsByLead:a.hits,coveragePctByLead:a.hits.map(x=>average(100*x,a.bandN)),
      meanWidthPctOfOriginByLead:a.width.map(x=>average(x,a.bandN))},
    ...(a.kronosN ? {cachedKronosMini:{predictions:a.kronosN,thirdCloseMapePct:a.kronosErr/a.kronosN}} : {})};
}
const methods=['rebound20','rebound21','lastClose'];
const groupScores = () => Object.fromEntries(methods.map(m=>[m,accumulator()]));
function describe(result) {
  const rows = Object.fromEntries(methods.map(m=>[m,metrics(result[m],m!=='rebound20')]));
  // The simple prior has no band. Keeping an empty count avoids implying perfect coverage.
  return rows;
}
const frozenFiles = {
 'forecast_2_0.js':sha(path.join(__dirname,'fixtures/forecast_2_0.js')),
 'forecast_2_0_profile.js':sha(path.join(__dirname,'fixtures/forecast_2_0_profile.js')),
 'kronos_mini_2_0.json':sha(path.join(__dirname,'fixtures/kronos_mini_2_0.json')),
 'forecast21.js':sha(enginePath)
};
const data = [];
for(const symbol of symbols) for(const [period,step] of Object.entries(timeframes)) {
  const filename=path.join(inputDir,symbol+'-'+period+'.json');
  const raw=JSON.parse(fs.readFileSync(filename));
  const bars=raw.map(([t,o,h,l,c,v,end],i)=>{
    const b={t:Number(t),o:Number(o),h:Number(h),l:Number(l),c:Number(c),v:Number(v)};
    assert.ok(Number.isSafeInteger(b.t)&&b.t%step===0 && Number(end)===b.t+step-1);
    if(i)assert.equal(b.t-Number(raw[i-1][0]),step);
    assert.ok(fields.every(k=>Number.isFinite(b[k])&&b[k]>0)&&b.v>=0&&Number.isFinite(b.v)
      && b.l<=Math.min(b.o,b.c)&&b.h>=Math.max(b.o,b.c));
    return b;
  });
  data.push({symbol,period,step,bars,index:new Map(bars.map((b,i)=>[b.t,i])),sha256:sha(filename)});
}
for(const sample of ['reference124','holdout3328']) {
  const combined=groupScores(), cells=[];
  for(const {symbol,period,step,bars,index,sha256} of data) {
    const current=groupScores(), model=calibration[period];
    let origins;
    if(sample==='reference124') {
      origins=reference.filter(x=>x.symbol===symbol&&x.period===period)
        .map(row=>({now:row.t+step, row}));
      assert.equal(origins.length,31);
    } else {
      origins=[];
      for(let now=from;now+3*step<=until;now+=3*step)origins.push({now});
    }
    assert.equal(new Set(origins.map(x=>x.now)).size,origins.length);
    for(const {now,row} of origins){
      const at=index.get(now), history=bars.slice(at-160,at), target=bars.slice(at,at+3);
      assert.ok(Number.isInteger(at)&&at>=160&&history.length===160&&target.length===3);
      assert.equal(history[0].t,now-160*step);assert.equal(target[2].t,now+2*step);
      const anchor={...history[159],closeAt:now};
      if(row){assert.equal(row.origin,anchor.c);assert.equal(row.actual,target[2].c);}
      const vol=old.marketVolatility(history,step,8); assert.ok(Number.isFinite(vol));
      const legacy=old.project(anchor,step,model,vol,old.analogues(history,step)).points;
      assert.ok(legacy.every((p,h)=>p.closeAt===now+(h+1)*step));
      const next=modern.forecast(history,{symbol,intervalMs:step,now});
      assert.equal(next.status,'ready');assert.ok(next.candles.every((c,h)=>c.t===now+h*step));
      const flat=target.map(()=>Object.fromEntries(fields.map(k=>[k,anchor.c])));
      // 2.0 mid is independent of calibrated band widths whenever observed vol is present.
      // 2.0 band widths are evaluated only on anchors outside their historical calibration.
      const bandOK=anchor.t>=model.testStart;
      for(const bucket of [current,combined]){
        observe(bucket.rebound20,legacy.map(x=>x.mid),target,null,bandOK?legacy.map(x=>[x.innerLo,x.innerHi]):null,anchor.c,now,null);
        observe(bucket.rebound21,next.candles.map(x=>x.c),target,next.candles,bandOK?next.candles.map(x=>[x.closeLow,x.closeHigh]):null,anchor.c,now,null);
        observe(bucket.lastClose,flat.map(x=>x.c),target,flat,null,anchor.c,now,row?.kronos);
      }
    }
    cells.push({symbol,period,sourceSHA256:sha256,declaredLegacyTestStartUTC:iso(model.testStart),scheduled:origins.length,models:describe(current)});
  }
  const models=describe(combined);
  const cachedKronosMini=models.lastClose.cachedKronosMini;
  delete models.lastClose.cachedKronosMini;
  for(const cell of cells){
    if(cell.models.lastClose.cachedKronosMini){
      cell.cachedKronosMini=cell.models.lastClose.cachedKronosMini;
      delete cell.models.lastClose.cachedKronosMini;
    }
  }
  assert.equal(models.rebound20.n,sample==='reference124'?124:3328);
  const report={sample,stepConvention:'Input ends on the last closed bar before origin. Three complete targets start at origin.',
    mape:'Absolute error divided by the corresponding realized price. Equal weights across fields and steps. Pooled origins have equal weight.',
    bandScope:'For a paired 2.0 vs 2.1 central close-band score the last input bar must be at or beyond the shipped 2.0 profile.testStart; widths relative to last known close. No O/H/L in 2.0; its bands describe future closes.',
    horizonBars:3,inputBars:160,source:'Binance USD-M public klines, native instrument and interval',sources:frozenFiles,
    cells,models,...(cachedKronosMini?{cachedKronosMini}:{})};
  const output=path.join(outDir,'forecast21_'+sample+'.json');
  fs.writeFileSync(output,JSON.stringify(report,null,2)+'\n');
  console.log(sample,methods.map(m=>[m,models[m].n,models[m].closeMapePctByLead[2],models[m].ohlcMapePct]),cachedKronosMini??'');
}
