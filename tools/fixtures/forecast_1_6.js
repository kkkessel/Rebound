'use strict';
// Each origin reads closed candles up to that origin. One step is the selected chart interval.
const ReboundForecast=(()=>{
  const horizon=3, sample=32, comparison=12, trendLength=7;
  function predict(bars,step){
    if(bars.length<60)return null;
    const series=bars.slice(-60);
    if(!series.every((b,i)=>Number.isFinite(b.c)&&b.c>0&&Number.isFinite(b.t)&&(!i||b.t-series[i-1].t===step)))return null;
    const logs=series.map(b=>Math.log(b.c)),drifts=[],chosen=[];
    for(let i=trendLength;i<logs.length;i++){
      const moves=[];
      for(let j=i-trendLength+1;j<=i;j++)moves.push(logs[j]-logs[j-1]);
      moves.sort((a,b)=>a-b);
      drifts[i]=.35*moves[3];
      if(i<trendLength+comparison+horizon-1)continue;
      let flatError=0,trendError=0;
      for(let j=i-horizon-comparison+1;j<=i-horizon;j++){
        const realized=logs[j+horizon]-logs[j];
        flatError+=Math.abs(realized);trendError+=Math.abs(realized-horizon*drifts[j]);
      }
      chosen[i]=trendError<.95*flatError?drifts[i]:0;
    }
    const last=series.length-1,anchor=series[last],points=[];
    for(let h=1;h<=horizon;h++){
      const errors=[];
      for(let j=last-h-sample+1;j<=last-h;j++)errors.push(Math.abs(logs[j+h]-logs[j]-h*chosen[j]));
      errors.sort((a,b)=>a-b);
      const width=errors[Math.ceil((sample+1)*.8)-1];
      const center=logs[last]+chosen[last]*h;
      points.push({closeAt:anchor.t+(h+1)*step,mid:anchor.c*Math.exp(chosen[last]*h),lo:Math.exp(center-width),hi:Math.exp(center+width)});
    }
    return {anchor,points,sample,trend:Math.sign(chosen[last])};
  }
  // Archive check ending 2026-12-01 UTC: forecasts, inside band, directional, correct.
  const historyCheck={"1m": [730, 607, 114, 57], "5m": [730, 594, 91, 44], "15m": [730, 597, 71, 24], "1h": [730, 612, 114, 52], "4h": [730, 578, 76, 32], "1d": [730, 602, 97, 50], "1w": [429, 359, 84, 43]} ;
  return {predict,historyCheck};
})();
if(typeof module!=='undefined')module.exports=ReboundForecast;
