'use strict';
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const {createDetector} = require('../ios/Web/bounce21.js');

const MIN = 60000;
const instruments = ['BTCUSDT', 'GRAMUSDT'];
const periods = {
  development: ['2026-11-03', '2026-11-10'],
  holdout: ['2026-11-10', '2026-11-17']
};
const dataRoot = process.argv[2] || path.resolve(__dirname, '../replay-data/klines');
const outputFile = process.argv[3] || path.join(__dirname,'bounce21_minute_results.json');
const methods = ['baseline', 'candidate'];
const states = ['WAIT', 'EARLY', 'CONFIRMED', 'CANCELLED'];
const metricStates = ['EARLY', 'CONFIRMED'];
const div = (n,d) => d ? n/d : null;
const add = values => values.reduce((acc,n)=>acc+n,0);

function load(symbol, start, stop) {
  const rows = JSON.parse(fs.readFileSync(path.join(dataRoot,symbol+'-1m.json'),'utf8'))
    .filter(r=>r[0]>=start-120*MIN && r[0]<stop)
    .map(([t,o,h,l,c,v])=>({t,o:+o,h:+h,l:+l,c:+c,v:+v}));
  assert.equal(rows[0].t,start-120*MIN);
  assert.equal(rows.at(-1).t,stop-MIN);
  rows.forEach((b,i)=>{
    assert.equal(b.t,start+(i-120)*MIN);
    assert.ok([b.o,b.h,b.l,b.c,b.v].every(Number.isFinite) && b.v>=0 && b.l>0 &&
      b.l<=Math.min(b.o,b.c) && Math.max(b.o,b.c)<=b.h);
  });
  return rows;
}

// Offline reference uses no detector decisions. Only this step sees subsequent bars.
function labelPivots(bars, first, end) {
  const labels = [];
  let blockedThrough = -1;
  for (let i=first;i<end;i++) {
    if (i<=blockedThrough) continue;
    let atr=0;
    for (let j=i-20;j<i;j++) {
      const r=bars[j], prev=bars[j-1].c;
      atr+=Math.max(r.h-r.l,Math.abs(r.h-prev),Math.abs(r.l-prev))/20;
    }
    if (atr<=0) continue;
    const pre = bars.slice(i-4,i), post = bars.slice(i+1,i+5);
    const b=bars[i];
    const long=pre.slice(1).every(r=>r.l>b.l) && post.slice(0,3).every(r=>r.l>=b.l)
      && pre.some(r=>r.c-b.l>=atr) && post.some(r=>r.c-b.l>=1.25*atr);
    const short=pre.slice(1).every(r=>r.h<b.h) && post.slice(0,3).every(r=>r.h<=b.h)
      && pre.some(r=>b.h-r.c>=atr) && post.some(r=>b.h-r.c>=1.25*atr);
    if (long===short) continue;
    labels.push({i, side:long?'LONG':'SHORT'});
    // Reference windows [i-4,i+4] of successive accepted events must be disjoint.
    blockedThrough=i+8;
  }
  return labels;
}

function emptyAccumulator() {
  return {bars:0, labels:{LONG:0,SHORT:0}, barStates:Object.fromEntries(states.map(s=>[s,0])),
    eventStates:Object.fromEntries(states.map(s=>[s,0])), cancellations:{},
    earlyByOffset:[0,0,0,0,0,0,0],
    stats:Object.fromEntries(metricStates.map(s=>[s,{
      tp:0, alerts:0, delayBars:[0,0,0,0], favorable5m:0, flat5m:0, sumReturn5mPct:0
    }]))};
}
function observe(bars, labels, symbol, method, first, end) {
  const result=emptyAccumulator(), lastId=new Set();
  const detector=createDetector({symbol, method, intervalMs:MIN});
  const candidates=new Map(labels.map(l=>[l.i,l]));
  const used={EARLY:new Set(),CONFIRMED:new Set()};
  const warnedPivots=new Set();
  for (const label of labels) result.labels[label.side]++;
  for (let i=0;i<end;i++) {
    const b=bars[i];
    const current=detector.push(b,b.t+MIN);
    if (i<first) continue;
    assert.equal(current.status,'ok');
    result.bars++;
    result.barStates[current.state]++;
    const e=current.event;
    if (!e) continue;
    assert.equal(e.time,b.t+MIN);
    assert.ok(!lastId.has(e.id), 'duplicate event '+e.id);
    lastId.add(e.id);
    result.eventStates[e.state]++;
    if (e.state==='CANCELLED') {
      result.cancellations[e.reason]=(result.cancellations[e.reason]||0)+1;
      continue;
    }
    if (e.state==='EARLY') {
      // A watch may precede the pivot. Report this separately from the common post-pivot score.
      for (let offset=-3;offset<=3;offset++) {
        const l=candidates.get(i-offset);
        if (l && l.side===e.side && !warnedPivots.has(l.i)) {
          warnedPivots.add(l.i);
          result.earlyByOffset[offset+3]++;
          break;
        }
      }
    }
    const metrics=result.stats[e.state];
    metrics.alerts++;
    const direction=e.side==='LONG'?1:-1;
    const forward=direction*(bars[i+5].c/b.c-1)*100;
    metrics.sumReturn5mPct+=forward;
    if(forward>0) metrics.favorable5m++;
    if(forward===0) metrics.flat5m++;
    for(let delay=0;delay<=3;delay++) {
      const label=candidates.get(i-delay);
      if(label && label.side===e.side && !used[e.state].has(label.i)) {
        used[e.state].add(label.i);
        metrics.delayBars[delay]++;
        metrics.tp++;
        break;
      }
    }
  }
  return result;
}
function merge(xs) {
  const out=emptyAccumulator();
  for (const x of xs) {
    out.bars+=x.bars;
    x.earlyByOffset.forEach((count,i)=>{out.earlyByOffset[i]+=count});
    for (const key of ['labels','barStates','eventStates','cancellations']) {
      for (const [name,n] of Object.entries(x[key])) out[key][name]=(out[key][name]||0)+n;
    }
    for (const state of metricStates) {
      for(const [name,n] of Object.entries(x.stats[state])) {
        if (name==='delayBars') n.forEach((v,i)=>{out.stats[state].delayBars[i]+=v});
        else out.stats[state][name]+=n;
      }
    }
  }
  return out;
}
function summary(x) {
  const totalLabels=add(Object.values(x.labels));
  return {
    eligibleBars:x.bars, referencePivots:totalLabels, referenceSides:x.labels,
    barsInState:x.barStates, barCoverageByState:Object.fromEntries(states.map(s=>[s,x.barStates[s]/x.bars])),
    eventCounts:x.eventStates, cancellationReasons:x.cancellations,
    earlyWarningWindow:{ offsetsMinutes:[-3,-2,-1,0,1,2,3], counts:x.earlyByOffset,
      tp:add(x.earlyByOffset),fp:x.eventStates.EARLY-add(x.earlyByOffset),
      fn:totalLabels-add(x.earlyByOffset), precision:div(add(x.earlyByOffset),x.eventStates.EARLY),
      recall:div(add(x.earlyByOffset),totalLabels)},
    matches:Object.fromEntries(metricStates.map(s=>{
      const m=x.stats[s];
      return [s,{ alerts:m.alerts,tp:m.tp,fp:m.alerts-m.tp,fn:totalLabels-m.tp,
        precision:div(m.tp,m.alerts), recall:div(m.tp,totalLabels), f1:div(2*m.tp,m.alerts+totalLabels),
        alertCoverage:div(m.alerts,x.bars), delayMinutesCounts:m.delayBars,
        meanDelayMinutes:div(add(m.delayBars.map((n,i)=>n*i)),m.tp),
        fiveMinuteFollowThrough:{upInAlertDirection:m.favorable5m,flat:m.flat5m,
          other:m.alerts-m.favorable5m-m.flat5m,fractionInAlertDirection:div(m.favorable5m,m.alerts),
          meanSignedReturnPct:div(m.sumReturn5mPct,m.alerts)}}];
    }))
  };
}

const report={schema:1,source:'Binance USD-M settled 1m futures klines', intervalMs:MIN,
  modelRows:'120 bars before first target for feature warm-up; no target outcomes enter the detector.',
  scoring:'Each week uses all minute bars except the final 5, reserved for realized outcomes. Times are bar close endpoints.',
  label:'First non-overlapping +-4-bar reversal window. Strict extreme over 3 preceding bars, weak extreme over 3 following bars, movement >=1 lagged 20-TR ATR into the wick and close recovery >=1.25 ATR in following 4 bars. Discard two-sided extremes.',
  match:'One-to-one by instrument, side and signal state; pivot close through +3 closed minutes. EARLY and CONFIRMED scored separately. Fraction-valued fields are 0..1, returnPct is percent.',
  periods:{}};
for(const [name,dates] of Object.entries(periods)) {
  const [start,stop]=dates.map(d=>Date.parse(d+'T00:00:00Z'));
  const result={fromUTC:new Date(start).toISOString(),toExclusiveUTC:new Date(stop).toISOString(),instruments:{},pooled:{}};
  const pooled=Object.fromEntries(methods.map(m=>[m,[]]));
  for(const symbol of instruments) {
    const bars=load(symbol,start,stop), first=120, end=bars.length-5;
    const labels=labelPivots(bars,first,end);
    result.instruments[symbol]={};
    for(const method of methods){
      const counts=observe(bars,labels,symbol,method,first,end);
      result.instruments[symbol][method]=summary(counts);
      pooled[method].push(counts);
    }
  }
  for(const method of methods)result.pooled[method]=summary(merge(pooled[method]));
  report.periods[name]=result;
}
fs.writeFileSync(outputFile,JSON.stringify(report,null,2)+'\n');
for(const [period,results] of Object.entries(report.periods)){
  for (const [symbol,models] of [...Object.entries(results.instruments),['All',results.pooled]]) {
    for(const method of methods) {
      const m=models[method].matches.CONFIRMED, round=x=>(100*x).toFixed(2);
      console.log([period,symbol,method,models[method].referencePivots,m.alerts,m.tp,
        round(m.precision),round(m.recall),round(m.f1),round(m.alertCoverage)].join(' '));
    }
  }
}
