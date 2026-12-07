// node tools/compare_bounces.js DATA_DIRECTORY 2025|2026
// This program consumes chronological 10-second buckets; future buckets are used only for scoring.
'use strict';
const fs=require('node:fs'),path=require('node:path');
const old=require('./fixtures/model_1_2.js'),model=require('./fixtures/model_1_7.js');
const directory=process.argv[2],year=process.argv[3],strategies=process.argv.slice(4);
if(!/^202[56]$/.test(year)||!strategies.length)throw Error('Provide the year and strategies: old boundary cluster combined');
const sums={},daily={};
function counts(){return {signals:0,profit5:0,target:0,stop:0,time:0,ambiguous:0,points:0,turns:0,caught:0};}
function add(sum,c){for(const key of Object.keys(c))sum[key]+=c[key];}
function load(file){
  return fs.readFileSync(file,'utf8').trim().split('\n').slice(1).map(line=>{
    const [t,o,h,l,c,v,buy,stamp]=line.split(',').map(Number);return {t,o,h,l,c,v,buy,stamp};
  });
}
function score(signals,turns,rows){
  const n=counts();n.turns=turns.length;
  const used=new Set();
  for(const s of signals){
    const future=rows.slice(s.i+1,s.i+32).filter(r=>r.t<rows[s.i].t+310000);
    if(!future.length||future[0].t!==rows[s.i].t+10000||future.at(-1).t!==rows[s.i].t+300000)continue;
    const sign=s.side==='LONG'?1:-1,entry=future[0].o;
    n.signals++;
    const ret=10000*sign*(future.at(-1).c/entry-1);n.points+=ret;if(ret>0)n.profit5++;
    let outcome='time';
    for(const f of future){
      const favorable=sign*((sign===1?f.h:f.l)-s.target)>=0,adverse=sign*((sign===1?f.l:f.h)-s.stop)<=0;
      if(favorable||adverse){outcome=favorable&&adverse?'ambiguous':favorable?'target':'stop';break;}
    }
    n[outcome]++;
    for(let i=turns.length-1;i>=0;i--){
      const turn=turns[i],delay=rows[s.i].t-turn.t;
      if(delay<0)continue;
      if(delay>90000)break;
      if(turn.side===s.side&&!used.has(i)){used.add(i);break;}
    }
  }
  n.caught=used.size;return n;
}
function run(rows,symbol){
  let history=[],bar=null,ctx=null,originalCtx=null;
  const states=Object.fromEntries(strategies.map(k=>[k,{signals:[],side:null,time:0}]));
  const turns=[],lastTurn={};let previous=null,recent=[];
  for(let i=0;i<rows.length;i++){
    const r=rows[i],t=Math.floor(r.t/300000)*300000;
    if(bar?.t!==t){
      if(bar)history=bar.t===t-300000?[...history.slice(-63),bar]:[];
      ctx=model.context(history);originalCtx=old.context(history);
      bar={...r,t};
    }else{
      bar.h=Math.max(bar.h,r.h);bar.l=Math.min(bar.l,r.l);bar.c=r.c;bar.buy+=r.buy;bar.v+=r.v;
    }
    if(!ctx||r.t+9999-r.stamp>=5000||r.t+300000>rows.at(-1).t)continue;
    const observation=model.observe(bar,r.stamp,previous,history.at(-1));
    recent=observation?[...recent.slice(-19),observation]:[];
    for(const [name,state] of Object.entries(states)){
      let s;
      if(name==='old')s=old.evaluate(symbol,originalCtx,bar,r.stamp);
      else if(name.startsWith('reaction')) {
        const [flow,approach,recover,zone,rel]=name.split(':').slice(1).map(Number);
        const options=flow?{minimumFlow:flow,minimumApproach:approach,minimumRecovery:recover,
          requireZone:!!zone,minimumRelativeVolume:rel}:undefined;
        s=model.reversal(symbol,ctx,recent,options);
      }else s=model.evaluate(symbol,ctx,bar,r.stamp,name,previous);
      if(!s){state.side=null;continue;}
      if(state.side===s.side&&state.time===t)continue;
      if(s.touchAt===state.touchAt&&s.touchAt!==undefined)continue;
      if(name!=='old'&&model.repeated(s,state.signals.slice(-12)))continue;
      state.signals.push({...s,i});state.side=s.side;state.time=t;state.touchAt=s.touchAt;
    }
    previous={...bar,stamp:r.stamp};
    // Independent event labels: a new 2-minute closing extreme reversing 0.75 ATR
    // within 5 minutes before extending another 0.35 ATR, sampled on closes.
    const past=rows.slice(i-12,i);
    if(past.length!==12||past[0].t!==r.t-120000)continue;
    for(const [side,sign] of [['LONG',1],['SHORT',-1]]){
      if(r.t-(lastTurn[side]||0)<120000||past.some(p=>sign*(r.c-p.c)>=0))continue;
      for(let j=i+1;j<rows.length&&rows[j].t<=r.t+300000;j++){
        const d=sign*(rows[j].c-r.c)/ctx.atr;
        if(d<=-.35)break;
        if(d>=.75){turns.push({side,t:r.t});lastTurn[side]=r.t;break;}
      }
    }
  }
  return Object.fromEntries(Object.entries(states).map(([k,v])=>[k,score(v.signals,turns,rows)]));
}
const files=fs.readdirSync(directory).filter(f=>f.startsWith(year)&&f.endsWith('.csv')).sort();
if(!files.length || files.length%5!==0)throw Error('Expected complete sets of five contracts per day');
for(const file of files){
  const date=file.slice(0,10),symbol=file.slice(11,-4),results=run(load(path.join(directory,file)),symbol);
  daily[date]??={};
  for(const [k,n] of Object.entries(results)){
    add(sums[k]??=counts(),n);add(daily[date][k]??=counts(),n);
  }
}
console.log(JSON.stringify({sums,daily},null,2));
