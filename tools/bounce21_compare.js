/* Pair the frozen v2.0 trade checker and causal closed-minute signals on the same clock. */
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const {execFileSync} = require('node:child_process');
const {createHash} = require('node:crypto');

const [samples, klines, minuteModule, destination, oldRoot = path.resolve(__dirname, '..')] = process.argv.slice(2);
if (!destination) throw Error('Usage: node bounce21_compare.js samplesRoot klinesDirectory minuteModule outputJson [original2.0Root]');
const legacyCheck = path.resolve(oldRoot, 'tools/compare_bounces_2_0.js');
const modelPath = path.resolve(oldRoot, 'ios/Web/model.js');
const old = require(modelPath);
const minute = require(path.resolve(minuteModule));
const hashFile = p => createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const TEN = 10000, MIN = 60000, FIVE = 300000;
const kinds = ['simpleConfirmed','minuteEarly','minuteConfirmed'];
const frac = (n,d) => d ? n/d : null;

const {readRows,count,metric,add,contiguous,reference,score}=require('./bounce21_tape');

function runDay(symbol,rows,minutes) {
  assert.equal(minutes.length,1440);
  const first=minutes[0].t, engines={};
  for(const rule of ['baseline','candidate']) engines[rule]=minute.createDetector({symbol,method:rule,intervalMs:MIN});
  const events=Object.fromEntries(kinds.map(k=>[k,[]]));
  const pending={}, delivered=new Set(), turns=[], last={};
  let m=0, eligible=0, alive=0, bar=null,ctx=null, history=[];
  const states={WAIT:0,EARLY:0,CONFIRMED:0,CANCELLED:0};
  const cancellations={};
  for(let i=0;i<rows.length;i++) {
    const r=rows[i], now=r.t+TEN;
    assert.ok(i===0 || (r.t>rows[i-1].t && (r.t-rows[i-1].t)%TEN===0));
    while(m<minutes.length && minutes[m].t+MIN<=now) {
      const b=minutes[m++];
      for(const rule of Object.keys(engines)) pending[rule]=engines[rule].push(b,b.t+MIN);
    }
    const t=Math.floor(r.t/FIVE)*FIVE;
    if(bar?.t!==t) {
      if(bar)history=bar.t===t-FIVE?[...history.slice(-63),bar]:[];
      ctx=old.context(history);
      bar={...r,t};
    } else {
      bar.h=Math.max(bar.h,r.h);bar.l=Math.min(bar.l,r.l);bar.c=r.c;bar.v+=r.v;bar.buy+=r.buy;
    }
    if(!ctx || r.t+TEN-1-r.stamp>=5000)continue;
    alive++;
    reference(rows,i,ctx,turns,last);
    const full=contiguous(rows,i,31);
    if(full) {
      eligible++;
      assert.equal(pending.candidate.status,'ok');
      states[pending.candidate.state]++;
    }
    // Deliver at the first common, fresh observation after the minute closes.
    // Dedupe before the outcome check so a gap in the future cannot move an alert.
    for(const rule of Object.keys(engines)){
      const e=pending[rule]?.event;
      if(!e)continue;
      const key=rule+'|'+e.id;
      if(delivered.has(key))continue;
      assert.ok(e.time<=now && now<e.time+MIN && r.t>=first);
      delivered.add(key);
      if(e.state==='CANCELLED'){
        if(rule==='candidate' && full)cancellations[e.reason]=(cancellations[e.reason]||0)+1;
      } else {
        const kind=rule==='baseline'?'simpleConfirmed':e.state==='EARLY'?'minuteEarly':'minuteConfirmed';
        events[kind].push({side:e.side,i});
      }
    }
  }
  return {strategies:Object.fromEntries(kinds.map(k=>[k,score(events[k],turns,rows,eligible)])),
    alive,eligible,labels:turns.length,rows:rows.length,states,cancellations};
}
function countsLegacy(raw,eligible) {
  return {labels:raw.turns,eligible,alerts:raw.alerts,tp:raw.matched,positive:raw.positive,negative:raw.negative,
    flat:raw.flat,delaySeconds:raw.delaySeconds,sumBasisPoints:raw.summedBasisPoints};
}
const report={metadata:{
  version:'2.1', protocol:'2.0 10-second aggTrades replay, common ready context, fresh stamp and 30 consecutive forward buckets; daily UTC reset',
  eventTime:'Clock is the end of each observed ten-second bucket; matching uses legacy bucket indices. A minute becomes visible only when its end is at or before this clock. Each minute transition can issue once on its first fresh common snapshot before the next minute closes.',
  outcomes:'Same-side unclaimed reference in previous 0..90s; return from the open of next bucket to close of the thirtieth; fees excluded.',
  coverage:'Eligible = fresh 10-second decision with legacy context and complete 5-minute outcome. Coverage = scored alerts / eligible. Continuous absence of prints is unobserved on tape.',
  units:'precision/recall/f1/coverage are fractions (0..1); returns basis points; delays seconds',
  checksum:{legacyChecker:hashFile(legacyCheck),legacyModel:hashFile(modelPath),minuteModel:hashFile(minuteModule)}
}, periods:{}};
for(const [period,days] of [['development',[3,9]],['holdout',[10,16]]]){
  const result={instruments:{},pooled:{}}, totals={};
  for(const symbol of ['BTCUSDT','GRAMUSDT']){
    const allMinutes=JSON.parse(fs.readFileSync(path.join(klines,symbol+'-1m.json'),'utf8'))
      .map(([t,o,h,l,c,v])=>({t,o:+o,h:+h,l:+l,c:+c,v:+v}));
    const folder=path.resolve(samples,period);
    const legacy=JSON.parse(execFileSync(process.execPath,[legacyCheck,folder,symbol],{encoding:'utf8'}));
    const aggregate=Object.fromEntries(kinds.map(k=>[k,count()]));
    let eligible=0, labels=0;
    const details=[];
    for(let day=days[0];day<=days[1];day++){
      const start=Date.UTC(2026,10,day),date=new Date(start).toISOString().slice(0,10);
      const filename=date+'-'+symbol+'.csv';
      assert.ok(legacy.files.includes(filename));assert.equal(legacy.files.length,7);
      const mins=allMinutes.filter(b=>b.t>=start && b.t<start+86400000);
      mins.forEach((b,i)=>assert.equal(b.t,start+i*MIN));
      const one=runDay(symbol,readRows(path.join(folder,filename)),mins);
      eligible+=one.eligible;labels+=one.labels;
      for(const kind of kinds)add(aggregate[kind],one.strategies[kind]);
      const {strategies,...summary}=one;
      details.push({date,...summary});
    }
    for(const [key,name] of [['2.0 bounce','legacyBounce'],['2.0 journal','legacyJournal']]){
      const raw=legacy.totals[key]; assert.equal(raw.turns,labels,'legacy label parity');
      aggregate[name]=countsLegacy(raw,eligible);
    }
    if(period==='development'){
      const expected=symbol==='BTCUSDT'?[1407,223,154]:[68,13,9];
      const b=aggregate.legacyBounce;
      assert.deepEqual([b.labels,b.alerts,b.tp],expected);
    }
    result.instruments[symbol]={days:details,metrics:{}};
    for(const [kind,x] of Object.entries(aggregate)){
      result.instruments[symbol].metrics[kind]=metric(x);
      totals[kind]??=count();add(totals[kind],x);
    }
  }
  for(const [k,x] of Object.entries(totals))result.pooled[k]=metric(x);
  report.periods[period]=result;
}
fs.writeFileSync(destination,JSON.stringify(report,null,2)+'\n');
for(const [p,r] of Object.entries(report.periods)){
  for(const [name,x] of Object.entries(r.pooled))
    console.log(p,name,x.alerts,x.tp,x.labels,(100*x.precision).toFixed(2),(100*x.recall).toFixed(2),(100*x.f1).toFixed(2),(100*x.coverage).toFixed(2));
}
