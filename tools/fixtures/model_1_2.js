'use strict';
const ReboundModel = (() => {
  function context(history) {
    const bars = history.slice(-21);
    if (bars.length < 21) return null;
    const past = bars.slice(1);
    const atr = past.reduce((sum,b,i) => sum + Math.max(b.h-b.l, Math.abs(b.h-bars[i].c), Math.abs(b.l-bars[i].c)),0)/20;
    return {support:Math.min(...past.map(b=>b.l)), resistance:Math.max(...past.map(b=>b.h)), previous:past[19].c, atr};
  }
  function evaluate(symbol, ctx, b, stamp) {
    if (!ctx || ctx.atr<=0 || b.h<=b.l || b.v<=0 || b.o===b.c || !(b.buy>=0 && b.buy<=b.v)) return null;
    const sign=b.c>b.o ? 1 : -1;
    const level=sign===1 ? ctx.support : ctx.resistance;
    const extreme=sign===1 ? b.l : b.h;
    const flow=sign===1 ? b.buy/b.v : 1-b.buy/b.v;
    const touch=sign*(extreme-level)/ctx.atr, recovery=sign*(b.c-level)/ctx.atr;
    if (touch<-.35 || touch>.15 || recovery<.35 || recovery>1.25 || flow<.52 ||
        sign*(ctx.previous-level)<=.2*ctx.atr || sign*(b.o-extreme)<.3*(b.h-b.l)) return null;
    const stop=extreme-sign*.2*ctx.atr, target=b.c+2*(b.c-stop);
    if (Math.min(stop,target)<=0) return null;
    return {id:'live-'+symbol+'-'+b.t,symbol,side:sign===1?'LONG':'SHORT',entry:b.c,level,stop,target,flow,observedAt:stamp};
  }
  return {context,evaluate};
})();
if(typeof module!=='undefined') module.exports=ReboundModel;
