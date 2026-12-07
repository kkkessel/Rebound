'use strict';
const fs=require('node:fs');
const assert=require('node:assert/strict');
const TEN=10000;
const frac=(n,d)=>d?n/d:null;

function readRows(filename) {
  return fs.readFileSync(filename,'utf8').trim().split('\n').slice(1).map(line => {
    const [t,o,h,l,c,v,buy,stamp]=line.split(',').map(Number);
    assert.ok(Number.isSafeInteger(t) && stamp>=t && stamp<t+TEN && v>0);
    return {t,o,h,l,c,v,buy,stamp};
  });
}

function count() {
  return {labels:0, eligible:0, alerts:0, tp:0, positive:0, negative:0, flat:0, delaySeconds:0, sumBasisPoints:0};
}

function metric(x) {
  return {...x, fp:x.alerts-x.tp, fn:x.labels-x.tp, precision:frac(x.tp,x.alerts),recall:frac(x.tp,x.labels),
    f1:frac(2*x.tp,x.alerts+x.labels),coverage:frac(x.alerts,x.eligible),meanDelaySeconds:frac(x.delaySeconds,x.tp),
    meanFiveMinuteReturnBasisPoints:frac(x.sumBasisPoints,x.alerts)};
}
function add(to,from) { for(const k of Object.keys(to))to[k]+=from[k]; }
function contiguous(rows, i, count) {
  return i>=0 && i+count<=rows.length && rows[i+count-1].t===rows[i].t+(count-1)*TEN;
}

// Exact original event definition. Endpoints imply continuity since buckets occur at most once per grid slot.
function reference(rows, i, ctx, turns, last) {
  if (!contiguous(rows,i-12,43)) return;
  const row=rows[i];
  for (const [side,sign] of [['LONG',1],['SHORT',-1]]) {
    if (row.t-(last[side]||0)<120000) continue;
    if (rows.slice(i-12,i).some(p=>sign*(row.c-p.c)>=0)) continue;
    for (let j=i+1;j<=i+30;j++) {
      const d=sign*(rows[j].c-row.c)/ctx.atr;
      if(d<=-.35)break;
      if(d>=.75){turns.push({side,t:row.t});last[side]=row.t;break;}
    }
  }
}

function score(events,labels,rows,eligible) {
  const x=count(), used=new Set();
  x.labels=labels.length;
  x.eligible=eligible;
  let cursor=0;
  for(const {side,i} of events) {
    if(!contiguous(rows,i,31))continue;
    const t=rows[i].t,sign=side==='LONG'?1:-1;
    x.alerts++;
    const bp=sign*10000*(rows[i+30].c/rows[i+1].o-1);
    x.sumBasisPoints+=bp;
    x[bp>0?'positive':bp<0?'negative':'flat']++;
    while(cursor<labels.length && labels[cursor].t<=t)cursor++;
    for(let j=cursor-1;j>=0 && t-labels[j].t<=90000;j--) {
      if(used.has(j)||labels[j].side!==side)continue;
      x.tp++; x.delaySeconds+=(t-labels[j].t)/1000; used.add(j);break;
    }
  }
  return x;
}

module.exports={readRows,count,metric,add,contiguous,reference,score};
