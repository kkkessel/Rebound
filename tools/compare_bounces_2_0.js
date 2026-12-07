// node tools/compare_bounces_2_0.js data_directory symbol [YYYY]
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const previous = require('./fixtures/model_1_7.js');
const current = require('../ios/Web/model.js');
const bucket = 10000, candle = 300000;

function load(file) {
  return fs.readFileSync(file, 'utf8').trim().split('\n').slice(1).map(line => {
    const [t,o,h,l,c,v,buy,stamp] = line.split(',').map(Number);
    return {t,o,h,l,c,v,buy,stamp};
  });
}
function score(events, turns, rows) {
  const claimed = new Set();
  const result = {alerts:0,turns:turns.length,matched:0,positive:0,negative:0,flat:0,
    summedBasisPoints:0,delaySeconds:0,target:0,stop:0,timeout:0,ambiguous:0};
  for (const {signal, i} of events) {
    const row = rows[i], sign = signal.side === 'LONG' ? 1 : -1;
    const future = rows.slice(i+1, i+31);
    if (future.length !== 30 || future.some((r,j) => r.t !== row.t + (j+1)*bucket)) continue;
    result.alerts++;
    const ret = 10000 * sign * (future.at(-1).c/future[0].o - 1);
    result.summedBasisPoints += ret;
    result[ret>0 ? 'positive' : ret<0 ? 'negative' : 'flat']++;
    let exit = 'timeout';
    for (const r of future) {
      const target = sign * ((sign>0 ? r.h : r.l) - signal.target) >= 0;
      const stop = sign * ((sign>0 ? r.l : r.h) - signal.stop) <= 0;
      if (target || stop) {
        exit = target && stop ? 'ambiguous' : target ? 'target' : 'stop';
        break;
      }
    }
    result[exit]++;
    for (let k=turns.length-1;k>=0;k--) {
      const turn = turns[k], delay = row.t-turn.t;
      if (delay < 0) continue;
      if (delay > 90000) break;
      if (turn.side !== signal.side || claimed.has(k)) continue;
      claimed.add(k);result.matched++;result.delaySeconds += delay/1000;break;
    }
  }
  return result;
}
function run(rows, symbol) {
  const strategies = [previous,current].map((model,index) => ({model,index,
    events:{bounce:[],journal:[]},latches:{bounce:{},journal:{}},recent:[]}));
  let bar = null, history = [], ctx = null, prev = null;
  const labels = [], lastTurn = {};
  for (let i=0;i<rows.length;i++) {
    const r=rows[i], t=Math.floor(r.t/candle)*candle;
    if (bar?.t !== t) {
      if (bar) history = bar.t === t-candle ? [...history.slice(-63),bar] : [];
      ctx = current.context(history);
      bar={...r,t};
    } else {
      bar.h=Math.max(bar.h,r.h);bar.l=Math.min(bar.l,r.l);
      bar.c=r.c;bar.buy+=r.buy;bar.v+=r.v;
    }
    if (!ctx || r.t+bucket-1-r.stamp>=5000) continue;
    for (const s of strategies) {
      const sample=s.model.observe(bar,r.stamp,prev,history.at(-1));
      s.recent=sample ? [...s.recent.slice(-19),sample] : [];
      const candidates = {
        bounce:s.model.reversal(symbol,ctx,s.recent),
        journal:s.index===0 ? previous.evaluate(symbol,ctx,bar,r.stamp)
                            : current.confirmed(symbol,ctx,bar,r.stamp,prev,sample)
      };
      for (const [kind,signal] of Object.entries(candidates)) {
        const latch=s.latches[kind], events=s.events[kind];
        if (!signal) {latch.side='';continue;}
        if (latch.side===signal.side && latch.t===t) continue;
        if (kind==='bounce' && signal.touchAt===latch.touchAt) continue;
        if (s.model.repeated(signal,events.slice(-12).map(e=>e.signal))) continue;
        events.push({signal,i});Object.assign(latch,{side:signal.side,t,touchAt:signal.touchAt});
      }
    }
    prev={...bar,stamp:r.stamp};
    // This block labels the tape only for scoring. The detector never sees future prices.
    const past=rows.slice(i-12,i), future=rows.slice(i+1,i+31);
    if (past.length!==12 || past[0].t!==r.t-120000 || future.length!==30 ||
        future.at(-1).t!==r.t+candle) continue;
    for (const [side,sign] of [['LONG',1],['SHORT',-1]]) {
      if (r.t-(lastTurn[side]||0)<120000 || past.some(p=>sign*(r.c-p.c)>=0)) continue;
      for (const f of future) {
        const d=sign*(f.c-r.c)/ctx.atr;
        if (d<=-.35) break;
        if (d>=.75) {labels.push({side,t:r.t});lastTurn[side]=r.t;break;}
      }
    }
  }
  return strategies.map(s=>Object.fromEntries(Object.entries(s.events).map(([k,v])=>[k,score(v,labels,rows)])));
}
const [directory, symbol='BTCUSDT', year=''] = process.argv.slice(2);
const files = fs.readdirSync(directory).filter(f=>f.startsWith(year)&&f.endsWith('-'+symbol+'.csv')).sort();
if (!files.length) throw Error('No matching ten-second CSV inputs');
const totals={};
for (const file of files) {
  const outputs=run(load(path.join(directory,file)),symbol);
  outputs.forEach((output,i)=>{
    for (const [kind,count] of Object.entries(output)) {
      const key=(i===0?'1.7 ':'2.0 ')+kind;
      const dest=totals[key]??={};
      for (const [metric,n] of Object.entries(count)) dest[metric]=(dest[metric]||0)+n;
    }
  });
}
console.log(JSON.stringify({symbol,files,totals},null,2));
