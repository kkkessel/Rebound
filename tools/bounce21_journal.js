'use strict';
const fs=require('node:fs'), path=require('node:path'), assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const tape=require('./bounce21_tape');
const project=path.resolve(__dirname,'..');
const model=require(path.join(project,'ios/Web/model.js'));
const minute=require(path.join(project,'ios/Web/bounce21.js'));
const [samples,minuteDir,dest]=process.argv.slice(2);
if(!dest)throw Error('Usage: node tools/bounce21_journal.js samplesRoot klinesDirectory result.json');
const symbols=['BTCUSDT','GRAMUSDT'],sides=['LONG','SHORT'],MIN=60000,TEN=10000,FIVE=300000;
const methods=['journal20','journal21Shipped','candidateJournal','detector20','minuteEarly','minuteConfirmed','simpleConfirmed'];
const hash=b=>createHash('sha256').update(b).digest('hex');
function extract(src) {
  const names=['newMarketModel','freshSignal','observeBounce','checkActions','save','newestTen'];
  return names.map(n=>{
    const a=src.indexOf('\nfunction '+n+'(')+1;
    assert.ok(a>0,n);
    const e=src.indexOf('\n',a),first=src.slice(a,e);
    return first.endsWith('}')?first:src.slice(a,src.indexOf('\n}',e)+2);
  }).join('\n');
}
// Real production checkActions/save functions; only clock, visibility, DOM and persistence are mocked.
const f20=extract(fs.readFileSync(path.join(__dirname,'bounce21_app20.fixture.js'),'utf8'));
const f21=extract(fs.readFileSync(path.join(project,'ios/Web/app.js'),'utf8'));
function production(functions) {
  return new Function('symbol','base','floor',[
    "const names=[symbol],interval=300000,models={[symbol]:newMarketModel()};",
    "let paused=false,log=[],saved=null,clock=0,prevBounce=null;",
    "const Date={now:()=>clock},document={hidden:false},navigator={onLine:true};",
    "function render(){} function journal(){}",
    "function send(action,body){if(action==='saveSignals')saved={...body.items[0]};}",
    "function persistJournal(){saved={...log[0]};}",
    "const ReboundModel={...base,confirmed(...args){",
    "if(floor===null)return base.confirmed(...args); const b=models[symbol].bounce;",
    "return b && b.observedAt===args[3] && b.flow>=floor ? {...b} : null;}};",
    functions,
    "return (bar,context,history,stamp,now)=>{clock=now;saved=null;const m=models[symbol];",
    "Object.assign(m,{bar,context,history,stamp,received:now,contextTime:bar.t});checkActions();",
    "const bounce=m.bounce && m.bounce!==prevBounce && m.bounce.observedAt===stamp?{...m.bounce}:null;",
    "prevBounce=m.bounce;return {saved,bounce};};"
  ].join('\n'));
}
const make20=production(f20),make21=production(f21);
const priceSeries=Object.fromEntries(symbols.map(s=>[s,JSON.parse(fs.readFileSync(path.join(minuteDir,s+'-1m.json'),'utf8')).map(([t,o,h,l,c,v])=>({t,o:+o,h:+h,l:+l,c:+c,v:+v}))]));

function runDay(date,period,symbol,floor) {
  const rows=tape.readRows(path.join(samples,period,date+'-'+symbol+'.csv'));
  const start=Date.parse(date+'T00:00:00Z'),mins=priceSeries[symbol].filter(b=>b.t>=start&&b.t<start+86400000);
  assert.equal(mins.length,1440);mins.forEach((b,i)=>assert.equal(b.t,start+i*MIN));
  const apps=[make20(symbol,model,null),make21(symbol,model,null),make21(symbol,model,floor)];
  const deciders=['baseline','candidate'].map(method=>minute.createDetector({symbol,intervalMs:MIN,method}));
  const alerts=Object.fromEntries(methods.map(k=>[k,[]])),states=[],seen=new Set(),labels=[], last={};
  let eligible=0,bar=null,ctx=null,history=[],m=0;
  for(let i=0;i<rows.length;i++){
    const r=rows[i],t=Math.floor(r.t/FIVE)*FIVE,now=r.t+TEN-1;
    if(bar?.t!==t){
      if(bar)history=bar.t===t-FIVE?[...history.slice(-63),bar]:[];
      ctx=model.context(history);bar={...r,t};
    }else{bar.h=Math.max(bar.h,r.h);bar.l=Math.min(bar.l,r.l);bar.c=r.c;bar.v+=r.v;bar.buy+=r.buy;}
    while(m<mins.length&&mins[m].t+MIN<=r.t+TEN){
      const b=mins[m++];deciders.forEach((d,n)=>{states[n]=d.push(b,b.t+MIN)});
    }
    const prod=apps.map(fn=>fn(bar,ctx,history,r.stamp,now));
    if(!ctx||now-r.stamp>=5000)continue;
    tape.reference(rows,i,ctx,labels,last);
    const complete=tape.contiguous(rows,i,31);if(complete)eligible++;
    function record(k,e){if(e&&complete)alerts[k].push({i,side:e.side,t:r.t,flow:e.flow});}
    record('journal20',prod[0].saved);record('journal21Shipped',prod[1].saved);record('candidateJournal',prod[2].saved);record('detector20',prod[0].bounce);
    for(let n=0;n<2;n++){
      const e=states[n]?.event;if(!e)continue;
      const id=n+'|'+e.id;if(seen.has(id))continue;seen.add(id);
      if(e.state==='EARLY'||e.state==='CONFIRMED')record(n===0?'simpleConfirmed':e.state==='EARLY'?'minuteEarly':'minuteConfirmed',e);
    }
  }
  return {date,symbol,rows,labels,eligible,alerts};
}
function run(period,threshold){
  const out=[],first=period==='development'?3:10;
  for(let i=first;i<first+7;i++)
    for(const s of symbols)out.push(runDay('2026-11-'+String(i).padStart(2,'0'),period,s,threshold));
  return out;
}
function summary(days){
  const byInstrument={},pooled={};
  for(const s of symbols){
    byInstrument[s]={};
    for(const side of sides){
      const group={};
      for(const k of methods){
        const total=tape.count();
        for(const day of days.filter(d=>d.symbol===s)){
          tape.add(total,tape.score(day.alerts[k].filter(e=>e.side===side),day.labels.filter(l=>l.side===side),day.rows,day.eligible));
        }
        group[k]=tape.metric(total);
        pooled[k]??=tape.count();
        const increment={...total};if(side==='SHORT')increment.eligible=0;
        tape.add(pooled[k],increment);
      }
      byInstrument[s][side]=group;
    }
  }
  return {byInstrument,pooled:Object.fromEntries(Object.entries(pooled).map(([k,x])=>[k,tape.metric(x)]))};
}
// Repeated, deterministic, label-blind thinning within each contract and side. No holdout rank affects the deployable rule.
function balanced(days,compare) {
  const keys=['journal20',compare],equal=Object.fromEntries(keys.map(k=>[k,[]])),cells={};
  for(let seed=0;seed<100;seed++){
    const totals=Object.fromEntries(keys.map(k=>[k,tape.count()]));
    for(const s of symbols)for(const side of sides){
      const relevant=days.filter(x=>x.symbol===s);
      const lists=keys.map(k=>relevant.flatMap(d=>d.alerts[k].filter(e=>e.side===side).map(e=>({e,rank:hash([seed,s,side,e.t].join('|')),date:d.date}))).sort((a,b)=>a.rank.localeCompare(b.rank)));
      const n=Math.min(...lists.map(v=>v.length));cells[s+' '+side]=n;
      for(let j=0;j<2;j++){
        const selected=lists[j].slice(0,n);
        for(const d of relevant){
          const events=selected.filter(e=>e.date===d.date).map(v=>v.e).sort((a,b)=>a.i-b.i);
          const m=tape.score(events,d.labels.filter(l=>l.side===side),d.rows,d.eligible);
          if(side==='SHORT')m.eligible=0;
          tape.add(totals[keys[j]],m);
        }
      }
    }
    for(const k of keys)equal[k].push(tape.metric(totals[k]));
  }
  const avg=(arr,f)=>arr.reduce((a,m)=>a+m[f],0)/arr.length;
  return {method:'100 fixed SHA-256 rankings; min(old,new) in each contract and side. Descriptive no-label holdout volume control.',cells,metrics:Object.fromEntries(keys.map(k=>[k,{
    n:equal[k][0].alerts,avgTP:avg(equal[k],'tp'),avgFP:avg(equal[k],'fp'),avgPrecision:avg(equal[k],'precision'),avgRecall:avg(equal[k],'recall'),minTP:Math.min(...equal[k].map(x=>x.tp)),maxTP:Math.max(...equal[k].map(x=>x.tp))
  }]))};
}
const setup=run('development',.60);
const target=setup.reduce((n,d)=>n+d.alerts.journal20.length,0);
const support=setup.flatMap(d=>d.alerts.detector20);
const grid=Array.from({length:41},(_,i)=>(60+i)/100).map(floor=>({floor,n:support.filter(e=>e.flow>=floor).length}));
grid.sort((a,b)=>Math.abs(a.n-target)-Math.abs(b.n-target)||b.floor-a.floor);
const floor=grid[0].floor;
const result={metadata:{target:'legacy 5 minute rebound of .75 ATR before .35 ATR adverse, matched same side within 90 seconds',
  production:'checkActions, observeBounce, freshSignal, save, newestTen and state factory from both original and shipping app. DOM/clock/storage mocked.',
  candidate:'New old-style reversal with observed aggressor-side volume fraction >= floor, on its own observation, journal latch/cooldown preserved.',
  split:'3-9 November count-only floor calibration; 10-16 November evaluation. Earlier work had already inspected aggregate unfiltered detector outcomes for this week.',
  plannedGate:'Natural count 75-125% of legacy, better precision and no worse recall, fewer FP before and after equal-volume comparisons.',
  developmentBudget:target,flowFloor:floor,countGrid:grid,
  sourceSHA256:{app20Functions:hash(f20),app21Functions:hash(f21)}},periods:{}};
for(const p of ['development','holdout']){
  const items=run(p,floor);result.periods[p]={...summary(items),budgetComparison:balanced(items,'candidateJournal'),budgetMinute:balanced(items,'minuteConfirmed')};
}
fs.writeFileSync(dest,JSON.stringify(result,null,2)+'\n');
console.log('frozen floor',floor);
for(const [p,v] of Object.entries(result.periods)){
  for(const [k,m] of Object.entries(v.pooled))console.log(p,k,m.alerts,m.tp,m.labels,(100*m.precision).toFixed(2),(100*m.recall).toFixed(2),m.meanDelaySeconds?.toFixed(1));
  console.log(JSON.stringify(v.budgetComparison));
}
