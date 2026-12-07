'use strict';
const ReboundModel = (() => {
  function zones(bars, side, atr) {
    const field=side==='LONG'?'l':'h', pivots=[];
    for(let i=2;i<bars.length-2;i++){
      const window=bars.slice(i-2,i+3).map(b=>b[field]);
      const value=side==='LONG'?Math.min(...window):Math.max(...window);
      if(bars[i][field]===value&&window.indexOf(value)===2)pivots.push({value,i});
    }
    const result=[];
    for(const pivot of pivots){
      const neighbors=pivots.filter(p=>Math.abs(p.value-pivot.value)<=.25*atr);
      const visits=[];
      for(const p of neighbors)if(!visits.length||p.i-visits[visits.length-1].i>=3)visits.push(p);
      if(visits.length<2)continue;
      const prices=visits.map(p=>p.value).sort((a,b)=>a-b);
      const mid=Math.floor(prices.length/2);
      const level=(prices[mid]+prices[Math.floor((prices.length-1)/2)])/2;
      if(!result.some(z=>z.level===level))result.push({level,touches:prices.length});
    }
    return result;
  }
  function context(history){
    const bars=history.slice(-48), past=bars.slice(-20);
    if(bars.length<21)return null;
    const previous=bars.slice(-21,-1);
    const atr=past.reduce((s,b,i)=>s+Math.max(b.h-b.l,Math.abs(b.h-previous[i].c),Math.abs(b.l-previous[i].c)),0)/20;
    return {atr,previous:past[19].c,support:Math.min(...past.map(b=>b.l)),resistance:Math.max(...past.map(b=>b.h)),
      longZones:zones(bars,'LONG',atr),shortZones:zones(bars,'SHORT',atr)};
  }
  function evaluate(symbol,ctx,b,stamp,mode='boundary',previous=null){
    if(!ctx||ctx.atr<=0||b.h<=b.l||b.v<=0||b.o===b.c||!(b.buy>=0&&b.buy<=b.v))return null;
    const momentum=mode==='flow'||mode==='reclaim';
    if(momentum&&(!previous||stamp-previous.stamp<5000||stamp-previous.stamp>15000||previous.c===b.c))return null;
    const long=mode==='reclaim'?b.c>previous.c:b.c>b.o,sign=long?1:-1,extreme=long?b.l:b.h;
    let flow=long?b.buy/b.v:1-b.buy/b.v;
    if(momentum){
      const sameBar=previous.t===b.t;
      const volume=b.v-(sameBar?previous.v:0),buy=b.buy-(sameBar?previous.buy:0);
      if(volume<=0||buy<0||buy>volume||sign*(b.c-previous.c)<=0)return null;
      flow=long?buy/volume:1-buy/volume;
      if(flow<.55)return null;
    }
    if(flow<.52||sign*(b.o-extreme)<.3*(b.h-b.l))return null;
    const boundary={level:long?ctx.support:ctx.resistance,touches:0};
    const clusters=long?ctx.longZones:ctx.shortZones;
    const candidates=mode==='boundary'?[boundary]:mode==='cluster'?clusters:[...clusters,boundary];
    let best=null;
    for(const zone of candidates){
      const touch=sign*(extreme-zone.level)/ctx.atr,recovery=sign*(b.c-zone.level)/ctx.atr;
      if(touch<-.35||touch>.15||recovery<.35||recovery>1.25||sign*(ctx.previous-zone.level)<=.2*ctx.atr)continue;
      if(!best||zone.touches>best.touches||(zone.touches===best.touches&&Math.abs(extreme-zone.level)<Math.abs(extreme-best.level)))best=zone;
    }
    if(!best)return null;
    const stop=extreme-sign*.2*ctx.atr,target=b.c+2*(b.c-stop);
    if(Math.min(stop,target)<=0)return null;
    return {symbol,side:long?'LONG':'SHORT',entry:b.c,level:best.level,stop,target,flow,observedAt:stamp,touches:best.touches,atr:ctx.atr};
  }
  function repeated(candidate, recent){
    return recent.some(s=>s.symbol===candidate.symbol&&s.side===candidate.side&&
      candidate.observedAt>=s.observedAt&&candidate.observedAt-s.observedAt<90000&&Math.abs(s.level-candidate.level)<=.35*candidate.atr);
  }

  function observe(bar, stamp, previous, lastClosed) {
    if (!previous || stamp - previous.stamp < 5000 || stamp - previous.stamp > 15000) return null;
    let volume = bar.v, buyVolume = bar.buy;
    if (previous.t === bar.t) {
      volume -= previous.v;
      buyVolume -= previous.buy;
    } else {
      if (lastClosed?.t !== previous.t || bar.t - previous.t !== 300000) return null;
      volume += lastClosed.v - previous.v;
      buyVolume += lastClosed.buy - previous.buy;
    }
    if (!(volume > 0) || !Number.isFinite(buyVolume) || buyVolume < -.000001 * volume ||
        buyVolume > 1.000001 * volume) return null;
    return {stamp, c:bar.c, v:volume, buy:Math.max(0, Math.min(volume, buyVolume))};
  }

  // Find the level first, then measure the price and the aggressive volume after the touch.
  function reversal(symbol, ctx, exchanges, options = {}) {
    const {minimumRecovery=.4, maximumRecovery=.95, minimumFlow=.6, maximumAge=60000,
      minimumApproach=.9, areaTolerance=.4, requireZone=false, minimumRelativeVolume=.6} = options;
    if (!ctx || exchanges.length < 14 || !(ctx.atr > 0)) return null;
    const now = exchanges.at(-1), previous = exchanges.at(-2);
    const sign = Math.sign(now.c - previous.c);
    if (!sign) return null;
    const side = sign > 0 ? 'LONG' : 'SHORT';
    const start = exchanges.length - 1;
    let touchIndex = start - 1;
    for (let i=start-2; i>=8 && now.stamp - exchanges[i].stamp <= maximumAge; i--) {
      if (sign * (exchanges[i].c - exchanges[touchIndex].c) < 0) touchIndex = i;
    }
    const touch = exchanges[touchIndex];
    if (now.stamp - touch.stamp > maximumAge) return null;
    const approach = exchanges.slice(Math.max(0, touchIndex - 12), touchIndex);
    if (approach.some(sample => sign * (sample.c - touch.c) <= 0)) return null;
    const swing = Math.max(...approach.map(sample => sign * (sample.c - touch.c))) / ctx.atr;
    const recovery = sign * (now.c - touch.c) / ctx.atr;
    if (swing < minimumApproach || recovery < minimumRecovery || recovery > maximumRecovery) return null;

    const levels = sign > 0 ? ctx.longZones : ctx.shortZones;
    const boundary = sign > 0 ? ctx.support : ctx.resistance;
    const nearby = [...levels, {level:boundary, touches:0}]
      .filter(zone => Math.abs(zone.level - touch.c) <= areaTolerance * ctx.atr)
      .sort((a,b) => b.touches - a.touches || Math.abs(a.level - touch.c) - Math.abs(b.level - touch.c))[0];
    if (requireZone && !nearby) return null;

    const after = exchanges.slice(touchIndex + 1);
    const volume = after.reduce((sum, sample) => sum + sample.v, 0);
    const previousVolume = approach.reduce((sum, sample) => sum + sample.v, 0) / approach.length;
    const buyVolume = after.reduce((sum, sample) => sum + sample.buy, 0);
    const flow = sign > 0 ? buyVolume / volume : 1 - buyVolume / volume;
    if (!(flow >= minimumFlow) || volume / after.length < minimumRelativeVolume * previousVolume) return null;
    const stop = touch.c - sign * .2 * ctx.atr, target = now.c + 2 * (now.c - stop);
    if (Math.min(stop, target) <= 0) return null;
    return {symbol, side, entry:now.c, level:nearby?.level ?? touch.c, stop, target, flow,
      observedAt:now.stamp, touchAt:touch.stamp, touches:nearby?.touches ?? 0, atr:ctx.atr};
  }

  return {context,evaluate,repeated,observe,reversal};
})();
if(typeof module!=='undefined')module.exports=ReboundModel;
