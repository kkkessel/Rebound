/* Viewport in exchange time; rendering and market data stay in the app. */
'use strict';
const ReboundChartGestures21 = {
  attach(canvas, controls, redraw, clearInspection) {
    let series=null, start=0, span=18, manual=false, bounds=null, pinch=null;
    const clamp=(x,min,max)=>Math.max(min,Math.min(max,x));
    function apply(){
      if(!bounds)return;
      const b=bounds;
      span=manual?clamp(span,b.min,b.max):Math.min(b.initial,b.max);
      start=manual?clamp(start,b.first,b.end-span*b.ms):b.end-span*b.ms;
      controls.out.disabled=span>=b.max-0.001;
      controls.in.disabled=span<=b.min+0.001;
      controls.live.disabled=!manual;
      canvas.dataset.start=String(start);canvas.dataset.span=String(span);
    }
    function setZoom(wanted,anchor,fraction){
      if(!bounds)return;
      manual=true;span=clamp(wanted,bounds.min,bounds.max);
      start=anchor-fraction*span*bounds.ms;apply();redraw();
    }
    function buttonZoom(factor){
      if(bounds)setZoom(span*factor,start+0.5*span*bounds.ms,0.5);
    }
    controls.in.onclick=()=>buttonZoom(2/3);
    controls.out.onclick=()=>buttonZoom(1.5);
    controls.live.onclick=()=>{manual=false;apply();redraw();};
    function fingers(touches){
      const [a,b]=touches;
      const mid=(a.clientX+b.clientX)/2-canvas.getBoundingClientRect().left;
      return {fraction:clamp(mid/bounds.width,0,1),distance:Math.hypot(a.clientX-b.clientX,a.clientY-b.clientY)};
    }
    canvas.addEventListener('touchstart',e=>{
      if(e.touches.length!==2||!bounds){pinch=null;return;}
      const p=fingers(e.touches);if(p.distance<4)return;
      if(e.cancelable)e.preventDefault();
      clearInspection();pinch={span,anchor:start+p.fraction*span*bounds.ms,distance:p.distance};
    },{passive:false});
    canvas.addEventListener('touchmove',e=>{
      if(!pinch||!bounds||e.touches.length!==2)return;
      if(e.cancelable)e.preventDefault();
      const p=fingers(e.touches);
      if(p.distance>=4)setZoom(pinch.span*pinch.distance/p.distance,pinch.anchor,p.fraction);
    },{passive:false});
    for(const type of ['touchend','touchcancel'])canvas.addEventListener(type,()=>{pinch=null;});
    return {
      active:()=>!!pinch,
      reset(key){
        if(series!==key){series=key;manual=false;pinch=null;bounds=null;}
      },
      window(key,first,end,ms,width,initial){
        this.reset(key);
        const max=Math.min(160,Math.round((end-first)/ms));
        bounds={first,end,ms,width,initial,max,min:Math.min(8,max)};
        apply();return {start,span};
      },
      clear(key){
        this.reset(key);bounds=null;delete canvas.dataset.start;delete canvas.dataset.span;
        controls.in.disabled=controls.out.disabled=controls.live.disabled=true;
      }
    };
  }
};
