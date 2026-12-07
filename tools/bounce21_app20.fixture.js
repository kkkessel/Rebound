'use strict';
const defaultsMarkets=['BTCUSDT','GRAMUSDT'];
const maxMarkets=12;
let names=[...defaultsMarkets];
const isListed=symbol=>Object.hasOwn(marketArchive,symbol);
function newMarketModel(){
  return {history:[],bar:null,pending:0,retryAt:0,stamp:0,received:0,context:null,contextTime:0,checked:0,decision:null,latch:'',latchBar:0};
}
const models=Object.fromEntries(names.map(s=>[s,newMarketModel()]));
const el=id=>document.getElementById(id);
const send=(action,body={})=>window.webkit?.messageHandlers?.rebound?.postMessage({action,...body});
const interval=300000;
const started=Date.now();
let selected=names[0], log=[], soundsEnabled=true, lastPacket=Date.now(), retry=1000, reconnectAt=0, paused=false, drawKey='';
const forecastQuotes={};
let nextQuoteSave=0;
const clocks=new Intl.DateTimeFormat('ru-RU',{hour:'2-digit',minute:'2-digit',second:'2-digit'});
const formats=new Map();
function price(n,s=selected){
  if(!Number.isFinite(n))return '—';
  const decimals=marketArchive[s]?.decimals??6;
  if(!formats.has(decimals))formats.set(decimals,new Intl.NumberFormat('ru-RU',{maximumFractionDigits:decimals,minimumFractionDigits:decimals}));
  return formats.get(decimals).format(n);
}
function saveForecastQuotes(){
  if(Object.keys(forecastQuotes).length)send('saveForecastQuotes',{quotes:forecastQuotes});
  nextQuoteSave=Date.now()+30000;
}
function rememberQuote(symbol,c,asOf,persist=true){
  if(!isListed(symbol)||!Number.isFinite(c)||c<=0||!Number.isFinite(asOf)||asOf<=0||asOf>Date.now()+5000||
    asOf<(forecastQuotes[symbol]?.asOf??0))return;
  forecastQuotes[symbol]={c,asOf};
  if(persist&&Date.now()>=nextQuoteSave)saveForecastQuotes();
}
function valid(b){return [b.t,b.o,b.h,b.l,b.c,b.v].every(Number.isFinite)&&b.t%interval===0&&b.l>0&&b.l<=Math.min(b.o,b.c)&&b.h>=Math.max(b.o,b.c)&&b.v>=0;}
function save(item){
  if(!names.includes(item.symbol)||!['LONG','SHORT'].includes(item.side)||typeof item.id!=='string'||!Number.isFinite(item.entry)||log.some(s=>s.id===item.id))return;
  log=newestTen([item,...log]);
  send('saveSignals',{items:log}); journal();
}
function process(symbol){
  const m=models[symbol],b=m.bar;if(!b)return;
  const last=m.history[m.history.length-1];
  if(!last||last.t!==b.t-interval){
    if(last&&last.t>=b.t)return;
    if(m.pending!==b.t && Date.now()>=m.retryAt){m.pending=b.t;send('history',{symbol,until:b.t});}
    return;
  }
  if(m.contextTime!==b.t){m.context=ReboundModel.context(m.history);m.contextTime=b.t;}
  if(b.final){m.history.push(b);m.history=m.history.slice(-64);}
}
function resolveSignal(symbol,b,stamp,previousStamp){
  let changed=false;
  for(const signal of log){
    if(signal.symbol!==symbol||signal.result||stamp<=signal.observedAt)continue;
    if(!signal.expiresAt&&Math.floor(signal.observedAt/interval)*interval!==b.t)continue;
    const sign=signal.side==='LONG'?1:-1;
    if(signal.expiresAt&&(!previousStamp||stamp-previousStamp>15000))signal.result='Перерыв в котировках';
    else if(signal.expiresAt&&stamp>signal.expiresAt)signal.result='Время истекло';
    else if(sign*(b.c-signal.stop)<=0)signal.result='Уровень отмены';
    else if(sign*(b.c-signal.target)>=0)signal.result='Цель достигнута';
    if(signal.result)changed=true;
  }
  if(changed){send('saveSignals',{items:log});journal();}
}
function tick(p){
  const e=p.data,k=e?.k,m=models[k?.s];if(!m||k.i!=='5m'||!Number.isFinite(e.E)||e.E<m.stamp)return;
  const b={t:+k.t,o:+k.o,h:+k.h,l:+k.l,c:+k.c,v:+k.v,buy:+k.V,final:k.x===true};
  if(!valid(b)||b.t<(m.bar?.t||0))return;
  const priorStamp=m.stamp;
  m.stamp=e.E;m.bar=b;m.received=Date.now();lastPacket=m.received;reconnectAt=0;retry=1000;
  rememberQuote(k.s,b.c,e.E);
  resolveSignal(k.s,b,e.E,priorStamp);process(k.s);
}
function history(p){
  const m=models[p.symbol];if(!m||m.pending!==p.until)return;
  m.pending=0;
  const rows=Array.isArray(p.rows)?p.rows.map(r=>({t:+r[0],o:+r[1],h:+r[2],l:+r[3],c:+r[4],v:+r[5],buy:+r[9]})):[];
  if(rows.length<21||rows.at(-1).t!==p.until-interval||!rows.every((b,i)=>valid(b)&&(!i||b.t===rows[i-1].t+interval))){
    m.retryAt=Date.now()+5000;return;
  }
  m.history=rows;m.contextTime=0;drawKey='';process(p.symbol);
}
const checkInterval=10000;
function observeBounce(symbol,m,b){
  const completed=m.history.at(-1)?.t===b.t?m.history.at(-2):m.history.at(-1);
  const sample=ReboundModel.observe(b,m.stamp,m.lastCheck,completed);
  m.samples=sample?[...(m.samples||[]).slice(-19),sample]:[];
  const bounce=ReboundModel.reversal(symbol,m.context,m.samples);
  if(!bounce){m.bounceSide='';return;}
  if(m.bounce?.touchAt===bounce.touchAt||(m.bounceSide===bounce.side&&m.bounceBar===b.t))return;
  m.bounceHistory=(m.bounceHistory||[]).filter(s=>bounce.observedAt-s.observedAt<90000);
  if(ReboundModel.repeated(bounce,m.bounceHistory))return;
  m.bounceHistory.push(bounce);
  m.bounce=bounce;m.bounceSide=bounce.side;m.bounceBar=b.t;
}
function checkActions(){
  if(paused||document.hidden)return;
  const now=Date.now();
  for(const symbol of names){
    const m=models[symbol],b=m.bar;
    if(!freshSignal(m)||!m.context||m.contextTime!==b.t||now>=b.t+interval)continue;
    observeBounce(symbol,m,b);
    const candidate=ReboundModel.confirmed(symbol,m.context,b,m.stamp,m.lastCheck,m.samples.at(-1));
    m.watch=candidate?null:ReboundModel.evaluate(symbol,m.context,b,m.stamp,'reclaim',m.lastCheck);
    m.lastCheck={t:b.t,c:b.c,buy:b.buy,v:b.v,stamp:m.stamp};
    m.checked=now;
    if(!candidate){
      const recorded=m.decision&&log.find(s=>s.id===m.decision.id);
      m.decision=recorded?.result&&!m.decision?.result?{...recorded}:null;
      m.latch='';continue;
    }
    if(m.latch!==candidate.side||m.latchBar!==b.t){
      m.cooldowns=(m.cooldowns||[]).filter(s=>candidate.observedAt-s.observedAt<90000);
      if(ReboundModel.repeated(candidate,log)||ReboundModel.repeated(candidate,m.cooldowns))continue;
      m.cooldowns.push({symbol,side:candidate.side,level:candidate.level,observedAt:candidate.observedAt});
      candidate.id='r13-'+symbol+'-'+m.stamp;
      candidate.expiresAt=m.stamp+interval;
      candidate.barTime=b.t;
      save(candidate);
      m.latch=candidate.side;m.latchBar=b.t;
      m.decision={...candidate};
    }else if(m.decision){
      const recorded=log.find(s=>s.id===m.decision.id);
      if(recorded)m.decision={...recorded};
    }
  }
  render();
}
function signalCopy(s){return s.side==='LONG'?'Цена вернулась выше поддержки.':'Цена вернулась ниже сопротивления.';}
function levels(s){
  const box=el('levels');box.replaceChildren();if(!s)return;
  const line=document.createElement('div');line.className='levels';
  for(const [name,n] of [['Сигнал',s.entry],['Отмена',s.stop],['Цель',s.target]]){
    const block=document.createElement('div'), label=document.createElement('small');label.textContent=name;
    block.append(label,price(n,s.symbol));line.append(block);
  }
  box.append(line);
}
let shown='';
const periods = {'1m':[60000,'1м'],'5m':[300000,'5м'],'15m':[900000,'15м'],'1h':[3600000,'1ч'],'4h':[14400000,'4ч'],'1d':[86400000,'1д'],'1w':[604800000,'1н']};
const dateLabel = new Intl.DateTimeFormat('ru-RU',{day:'numeric',month:'short',year:'2-digit'});
const dateTime = new Intl.DateTimeFormat('ru-RU',{day:'2-digit',month:'2-digit',year:'numeric',hour:'2-digit',minute:'2-digit',second:'2-digit'});
let period='5m', generation=0, candles=[], liveBar=null, chartStamp=0, snapshot=false;
let animateNextPlot=false;
let nextChartTry=0, chartAttempt=0, chartWait=2000, nativeOffline=false, lastState=null;
const announced = new Set();
const duration=()=>periods[period][0];
const reduceMotion=()=>matchMedia('(prefers-reduced-motion: reduce)').matches;
function requestChart(reset=false){
  if(reset){inspected=null;chartLayout=null;forecastCache=null;candles=[];liveBar=null;drawKey='';chartStamp=0;snapshot=false;chartWait=2000;}
  chartAttempt=Date.now();nextChartTry=0;
  send('chart',{symbol:selected,period,generation:++generation});
}
function retryChart(){
  if(!nextChartTry){nextChartTry=Date.now()+chartWait;chartWait=Math.min(chartWait*2,30000);}
}
function parseChartBar(t,o,h,l,c,v){
  const b={t:+t,o:+o,h:+h,l:+l,c:+c,v:+v};
  return Object.values(b).every(Number.isFinite)&&b.t>0&&b.l>0&&b.h>=Math.max(b.o,b.c)&&b.l<=Math.min(b.o,b.c)&&b.v>=0 ? b : null;
}
function chartTick(packet){
  const e=packet?.data,k=e?.k;
  if(k?.s!==selected||k.i!==period||!Number.isFinite(e.E)||e.E<chartStamp)return;
  const b=parseChartBar(k.t,k.o,k.h,k.l,k.c,k.v);if(!b||b.t<(liveBar?.t||0))return;
  if(liveBar&&b.t>liveBar.t){
    if(b.t-liveBar.t!==duration()||!liveBar.final){snapshot=false;retryChart();}
    candles=candles.filter(r=>r.t<liveBar.t).concat(liveBar).slice(-160);
  }
  b.final=k.x===true;b.closeAt=Number.isFinite(k.T)?k.T:b.t+duration()-1;
  liveBar=b;chartStamp=e.E;nativeOffline=false;
  rememberQuote(selected,b.c,e.E);
  if(snapshot){nextChartTry=0;chartWait=2000;}
}
function chartHistory(p){
  if(p.generation!==generation)return;
  const fetchedAt=Math.min(Number(p.fetchedAt)||Date.now(),Date.now());
  const rows=(p.rows||[]).map((r,i)=>{
    const b=parseChartBar(...r.slice(0,6));
    if(b){b.closeAt=Number.isFinite(r[6])?r[6]:b.t+duration()-1;
      b.final=i<p.rows.length-1||b.closeAt<fetchedAt-1000||(liveBar?.t===b.t&&liveBar.final===true);}
    return b;
  });
  if(!rows.length||!rows.every((b,i)=>b&&(!i||b.t-rows[i-1].t===duration()))){
    if(p.offline)nativeOffline=true;retryChart();return;
  }
  nativeOffline=false;
  const tail=rows[rows.length-1];
  if(liveBar&&liveBar.t-tail.t>duration()){retryChart();return;}
  candles=rows.filter(b=>b.t<(liveBar?.t||Infinity));
  if(!liveBar||tail.t>liveBar.t||(tail.t===liveBar.t&&tail.v>=liveBar.v))liveBar=tail;
  rememberQuote(selected,liveBar.c,liveBar===tail?Math.min(liveBar.closeAt,fetchedAt):chartStamp);
  candles=candles.filter(b=>b.t<liveBar.t);
  snapshot=true;drawKey='';render();
}
function selectChart(){
  for(const button of el('periods').children)button.setAttribute('aria-pressed',String(button.value===period));
  el('chart').setAttribute('aria-label','Свечной график '+selected+', '+periods[period][1]);
  animateNextPlot=true;requestChart(true);render();

}
function soundTransition(state,signal){
  if(paused||document.hidden){lastState=null;return;}
  if(lastState===state)return;
  const isNew=signal&&!signal.result&&!announced.has(signal.id);
  if(lastState!==null){
    if(isNew){announced.add(signal.id);if(soundsEnabled)send('tone',{kind:'confirm'});}
    else if(soundsEnabled)send('tone',{kind:'change'});
  }else if(signal){announced.add(signal.id);}
  lastState=state;
}
function freshSignal(m){return !!m?.bar&&!paused&&navigator.onLine!==false&&Date.now()-m.received<5000&&Math.abs(Date.now()-m.stamp)<5000;}
function signalView(m,fresh){
  const signal=fresh&&m.decision?.barTime===m.bar?.t?m.decision:null;
  const rebound=fresh&&m.bounce&&Date.now()-m.bounce.observedAt<90000?m.bounce:null;
  const watch=fresh&&m.watch&&Date.now()-m.watch.observedAt<15000&&!signal?m.watch:null;
  const note=el('watch');
  note.hidden=!rebound&&!watch;
  if(rebound)note.textContent='Отскок '+(rebound.side==='LONG'?'вверх':'вниз')+(rebound.pattern==='level'?' от уровня':' от экстремума')+' · '+price(rebound.level)+
    ' USDT · '+clocks.format(rebound.observedAt)+'. '+(rebound.side==='LONG'?'Покупки':'Продажи')+
    ' — '+Math.round(rebound.flow*100)+'% объёма после касания.';
  else if(watch)note.textContent='Наблюдение · '+(watch.side==='LONG'?'поддержка ':'сопротивление ')+price(watch.level)+' USDT'+(watch.touches?' · касаний: '+watch.touches:'')+'. '+(watch.side==='LONG'?'Покупки':'Продажи')+' — '+Math.round(watch.flow*100)+'% объёма с предыдущей проверки.';
  const ready=m.contextTime===m.bar?.t;
  const state=signal?(signal.result||signal.side)+'|'+signal.id:!fresh?'Ожидание котировок':ready?(m.checked?'Ждать':'Ожидание проверки'):'Загрузка истории';
  const key=selected+'|'+state;
  soundTransition(state,signal);
  if(shown===key)return;shown=key;
  const h=el('direction');h.className='';
  if(signal){h.textContent=signal.result||signal.side;h.className=signal.side.toLowerCase();el('reason').textContent=signalCopy(signal)+(Number.isFinite(signal.recentFlow)?' '+(signal.side==='LONG'?'Покупатели':'Продавцы')+' дали '+Math.round(signal.recentFlow*100)+'% объёма с прошлой проверки.':'')+' Зафиксировано в '+clocks.format(signal.observedAt)+'.';levels(signal);}
  else{h.textContent=state;el('reason').textContent=!fresh?'Ожидаем свежие данные Binance.':ready?(m.checked?'Условия для отскока пока не совпали.':'Первая проверка пройдёт в течение 10 секунд.'):'Определяем уровни по завершённым свечам.';levels(null);}
}
const dayLabel=new Intl.DateTimeFormat('ru-RU',{day:'numeric',month:'long'});
const minuteLabel=new Intl.DateTimeFormat('ru-RU',{hour:'2-digit',minute:'2-digit'});
const percentages=new Intl.NumberFormat('ru-RU',{maximumFractionDigits:1});
const shortStamp=t=>dayLabel.format(t)+' · '+minuteLabel.format(t);
function newestTen(items){
  const sorted=items.filter(s=>s&&typeof s.symbol==='string'&&/^[A-Z0-9]+USDT$/.test(s.symbol)&&['LONG','SHORT'].includes(s.side)&&
    typeof s.id==='string'&&Number.isFinite(s.observedAt)&&Number.isFinite(s.entry)).sort((a,b)=>b.observedAt-a.observedAt);
  const recent=[],seen=new Set();
  for(const s of sorted){
    if(seen.has(s.id))continue;
    recent.push(s);seen.add(s.id);
    if(recent.length===10)break;
  }
  return recent;
}
function activeSignal(s,now){
  const until=s.expiresAt??(Math.floor(s.observedAt/interval)+1)*interval;
  return !s.result&&s.observedAt<=now&&now<until&&freshSignal(models[s.symbol])&&
    !log.some(other=>other.symbol===s.symbol&&other.side!==s.side&&other.observedAt>s.observedAt);
}
let journalKey=null;
function journal(){
  const box=el('journal'),now=Date.now(),active=new Set(log.filter(s=>activeSignal(s,now)).map(s=>s.id));
  const lead=log.find(s=>active.has(s.id))||log[0];
  const ordered=lead?[lead,...log.filter(s=>s!==lead)]:[];
  const key=JSON.stringify(ordered.map(s=>[s.id,s.result,active.has(s.id)]));
  if(journalKey===key)return;journalKey=key;
  const expanded=new Set(Array.from(box.querySelectorAll('details[open]'),d=>d.dataset.id));
  const focused=document.activeElement?.closest('#journal details')?.dataset.id;
  box.replaceChildren();
  if(!ordered.length){box.textContent='Пока нет зафиксированных отскоков.';box.className='empty';return;}
  box.className='';
  const rest=document.createElement('div');rest.className='journalRest';
  for(const [index,s] of ordered.entries()){
    const row=document.createElement('details'),head=document.createElement('summary'),asset=document.createElement('span'),side=document.createElement('b'),info=document.createElement('dl');
    const serial=document.createElement('span'),date=document.createElement('time'),state=document.createElement('span');
    serial.className='rank';serial.textContent=String(index+1);
    asset.className='asset';asset.textContent=s.symbol.replace('USDT','');
    side.textContent=s.side;side.className='sideTag '+s.side.toLowerCase();
    date.dateTime=new Date(s.observedAt).toISOString();date.textContent=shortStamp(s.observedAt);
    state.textContent=active.has(s.id)?'Актуален':'Неактуален';state.className='signalState'+(active.has(s.id)?' active':'');
    head.className='logSummary';head.append(serial,asset,side,date,state);
    info.className='facts';
    const fields=[['Дата',dateTime.format(s.observedAt)],['Цена при сигнале',price(s.entry,s.symbol)+' USDT'],['Стоп-лосс',price(s.stop,s.symbol)+' USDT'],['Тейк-профит',price(s.target,s.symbol)+' USDT']];
    if(s.expiresAt)fields.push(['Отслеживание до',clocks.format(s.expiresAt)]);
    if(s.result)fields.push(['Результат',s.result]);
    for(const [key,value] of fields){
      const pair=document.createElement('div'),label=document.createElement('dt'),data=document.createElement('dd');
      label.textContent=key;data.textContent=value;pair.append(label,data);info.append(pair);
    }
    row.append(head,info);row.dataset.id=s.id;row.open=expanded.has(s.id);
    if(!index){row.className='journalLead';box.append(row);}else rest.append(row);
  }
  if(rest.childElementCount)box.append(rest);
  if(focused)Array.from(box.querySelectorAll('details')).find(d=>d.dataset.id===focused)?.querySelector('summary').focus({preventScroll:true});
}
let analysisMode='action',forecastCache=null,chartLayout=null,inspected=null;
const horizonLabels={'1m':'3 минуты','5m':'15 минут','15m':'45 минут','1h':'3 часа','4h':'12 часов','1d':'3 дня','1w':'3 недели'};
function forecastBasis(now){
  const step=duration(), finalBar=liveBar?.final?liveBar:null;
  if(forecastCache?.candles!==candles||forecastCache?.finalBar!==finalBar){
    const closed=finalBar?[...candles,finalBar]:candles;
    let start=closed.length;
    while(start>0&&closed.length-start<160&&closed[start-1].final)start--;
    const history=closed.slice(start), anchor=history.at(-1);
    forecastCache={candles,finalBar,anchor,count:history.length,
      volatility:ReboundForecast.marketVolatility(history,step,8),
      examples:ReboundForecast.analogues(history,step)};
  }
  const catalogue=typeof marketArchive==='undefined'?null:marketArchive[selected];
  const legacy=ReboundForecastData.prices[selected];
  const packed=legacy&&(!catalogue||legacy.asOf>catalogue.asOf)?legacy:catalogue;
  const learned=forecastQuotes[selected];
  const quote=learned&&(!packed||learned.asOf>=packed.asOf)?learned:packed;
  const {anchor,volatility,examples,count}=forecastCache;
  if(volatility&&anchor.closeAt+step>=Math.max(now,quote?.asOf||0)){
    const closeAt=anchor.closeAt+1;
    return {anchor:{t:anchor.t,c:anchor.c,closeAt},volatility,examples,count,asOf:closeAt,
      source:quote&&now-quote.asOf<=5000&&!paused?'Закрытые свечи Binance':'Последние закрытые свечи'};
  }
  if(!quote)return null;
  const weekOffset=period==='1w'?345600000:0;
  const start=Math.floor((quote.asOf-weekOffset)/step)*step+weekOffset;
  return {anchor:{t:start,c:quote.c,closeAt:start},volatility:null,examples:null,asOf:quote.asOf,
    source:quote===packed?'Архивная цена Binance':now-quote.asOf<=5000&&!paused?'Последняя котировка Binance':'Сохранённая котировка Binance'};
}
function forecastView(now){
  if(analysisMode!=='forecast')return null;
  const basis=forecastBasis(now), profile=ReboundForecastData.models[period];
  el('forecastHorizon').textContent='Горизонт · '+horizonLabels[period]+' (3 свечи)';
  if(!basis){
    el('forecastTitle').textContent='Ожидание первой котировки';
    el('forecastNote').textContent='Оценка появится после получения цены этого контракта.';
    for(const id of ['forecastValue','forecastRange','forecastBand','forecastStats'])el(id).textContent='';
    return null;
  }
  const typical=profile.typicalVolatility[selected];
  const reference=Object.values(profile.typicalVolatility).sort((a,b)=>a-b);
  const model={...profile,typicalVolatility:typical??reference[Math.floor(reference.length/2)]};
  const result=ReboundForecast.project(basis.anchor,duration(),model,basis.volatility,basis.examples);
  const end=result.points[2], examples=basis.examples;
  let title='Базовый сценарий', explanation;
  if(examples){
    const path=examples.paths[2], down=examples.count-path.up-path.flat;
    title=path.up/examples.count>=.60?'Сценарий роста':down/examples.count>=.60?'Сценарий снижения':'Смешанный сценарий';
    explanation='Из '+examples.count+' похожих эпизодов через три свечи рост наблюдался в '+path.up+', снижение в '+down+(path.flat?', без изменения — '+path.flat:'')+'.';
  }else if(basis.volatility){
    explanation='Доступно закрытых свечей — '+basis.count+'. Для сравнения сценариев нужна более длинная история.';
  }else{
    explanation=typical?'Диапазон по типичной волатильности контракта.':'Диапазон по справочной волатильности других контрактов.';
  }
  el('forecastTitle').textContent=title;
  el('forecastValue').textContent=(end.closeAt>now?'Ориентир к '+shortStamp(end.closeAt):'Оценка на '+shortStamp(end.closeAt))+' · '+price(end.mid)+' USDT';
  el('forecastRange').textContent='Основная полоса · '+price(end.innerLo)+' – '+price(end.innerHi)+' USDT';
  el('forecastBand').textContent='Широкая полоса · '+price(end.lo)+' – '+price(end.hi)+' USDT';
  el('forecastNote').textContent=basis.source+' · '+shortStamp(basis.asOf)+'. '+explanation;
  const stats=ReboundForecastData.scenarioCheck[selected]?.[period];
  el('forecastStats').textContent=stats?'Проверка по '+selected+' до 2 декабря 2026 г. На третьей свече в основную полосу попало '+stats.insideCentral+' из '+stats.n+' закрытий, в широкую — '+stats.inside+' из '+stats.n+'. '+
    (stats.calls?'Направление совпало в '+stats.hits+' из '+stats.calls+' выраженных сценариев.':'В проверке не было выраженных сценариев.'):
    'Отдельной проверки прогноза для этого контракта пока нет.';
  return result;
}
function showInspector(){
  const info=el('candleInfo'),guide=el('candleGuide'),index=chartLayout?.bars.findIndex(b=>b.t===inspected)??-1;
  info.hidden=guide.hidden=index<0;
  if(index<0){inspected=null;return;}
  const b=chartLayout.bars[index],closeAt=b.closeAt??b.t+duration()-1;
  guide.style.left=((index+.5)*chartLayout.step)+'px';
  const label=b.final?'Закрытие':Date.now()<=closeAt?'Текущая цена':'Последняя цена';
  const closing=b.final?'':' · '+(Date.now()<=closeAt?'закроется':'закрытие по расписанию');
  info.textContent=label+' '+price(b.c)+' USDT'+closing+' · '+dayLabel.format(closeAt)+' '+clocks.format(closeAt);
}
function pickCandle(event){
  const x=event.clientX-el('chart').getBoundingClientRect().left;
  inspected=chartLayout?.bars[Math.floor(x/chartLayout.step)]?.t??null;
  showInspector();
}
const plot=el('chart');
plot.addEventListener('pointerdown',pickCandle);
plot.addEventListener('pointermove',event=>{if(event.pointerType==='mouse'||event.buttons)pickCandle(event);});
plot.addEventListener('pointerleave',event=>{if(event.pointerType==='mouse'){inspected=null;showInspector();}});
plot.addEventListener('pointercancel',()=>{inspected=null;showInspector();});
document.addEventListener('pointerdown',event=>{if(event.target!==plot&&inspected!==null){inspected=null;showInspector();}});
plot.addEventListener('keydown',event=>{
  if(!chartLayout||!['ArrowLeft','ArrowRight','Escape'].includes(event.key))return;
  event.preventDefault();
  const bars=chartLayout.bars,idx=bars.findIndex(b=>b.t===inspected);
  inspected=event.key==='Escape'?null:bars[Math.max(0,Math.min(bars.length-1,idx<0?bars.length-1:idx+(event.key==='ArrowRight'?1:-1)))].t;
  showInspector();
});
for(const [id,mode] of [['actionTab','action'],['forecastTab','forecast']]){
  el(id).onclick=()=>{
    analysisMode=mode;
    el('forecastPanel').hidden=mode!=='forecast';el('actionPanel').hidden=mode!=='action';
    el('forecastTab').setAttribute('aria-pressed',String(mode==='forecast'));el('actionTab').setAttribute('aria-pressed',String(mode==='action'));
    inspected=null;drawKey='';render();
  };
}
function chart(bars,projection){
  const canvas=el('chart'),rect=canvas.getBoundingClientRect(),w=rect.width,h=rect.height,dpr=Math.min(devicePixelRatio||1,3);
  if(!w||!h)return;
  const W=Math.round(w*dpr),H=Math.round(h*dpr);if(canvas.width!==W||canvas.height!==H){canvas.width=W;canvas.height=H;}
  const g=canvas.getContext('2d');g.setTransform(dpr,0,0,dpr,0,0);g.clearRect(0,0,w,h);
  if(!bars.length&&!projection){chartLayout=null;showInspector();return;}
  let anchorIndex=projection?bars.findIndex(b=>b.t===projection.anchor.t):-1;
  if(projection&&anchorIndex<0){
    // A cached price can be outside the visible history. Draw its projection with its own time origin.
    bars=[];anchorIndex=0;
  }
  const css=getComputedStyle(document.documentElement),color=k=>css.getPropertyValue(k).trim();
  let hi=Math.max(...bars.map(b=>b.h)),lo=Math.min(...bars.map(b=>b.l));
  if(projection){
    hi=Math.max(hi,projection.anchor.c,...projection.points.map(p=>p.hi));
    lo=Math.min(lo,projection.anchor.c,...projection.points.map(p=>p.lo));
  }
  const pad=Math.max((hi-lo)*.08,hi*.00001);hi+=pad;lo=Math.max(0,lo-pad);
  g.font='11px -apple-system, sans-serif';const right=w-g.measureText(price(hi)).width-10, y=n=>9+(hi-n)/(hi-lo)*(h-23);
  for(const f of [.12,.5,.88]){
    const n=hi-f*(hi-lo),v=y(n);g.strokeStyle=color('--line');g.beginPath();g.moveTo(0,v);g.lineTo(right,v);g.stroke();
    g.fillStyle=color('--sub');g.fillText(price(n),right+5,v+3);
  }
  const slots=projection?Math.max(bars.length,anchorIndex+4):bars.length;
  const step=right/slots;
  chartLayout=bars.length?{bars,step}:null;showInspector();
  bars.forEach((b,i)=>{const x=(i+.5)*step,c=color(b.c>=b.o?'--up':'--down');g.strokeStyle=c;g.fillStyle=c;
    g.beginPath();g.moveTo(x,y(b.h));g.lineTo(x,y(b.l));g.stroke();g.fillRect(x-step*.32,Math.min(y(b.o),y(b.c)),Math.max(1,step*.64),Math.max(1,Math.abs(y(b.o)-y(b.c))));});
  if(projection){
    const x=i=>(anchorIndex+.5+i)*step,anchor=projection.anchor.c,points=projection.points;
    g.save();g.fillStyle=color('--accent');
    for(const [lower,upper,opacity] of [['lo','hi',.10],['innerLo','innerHi',.20]]){
      g.globalAlpha=opacity;g.beginPath();g.moveTo(x(0),y(anchor));
      points.forEach((p,i)=>g.lineTo(x(i+1),y(p[upper])));
      for(let i=points.length-1;i>=0;i--)g.lineTo(x(i+1),y(points[i][lower]));
      g.closePath();g.fill();
    }
    g.globalAlpha=1;g.strokeStyle=color('--accent');g.lineWidth=1.6;g.setLineDash([3,3]);
    g.beginPath();g.moveTo(x(0),y(anchor));points.forEach((p,i)=>g.lineTo(x(i+1),y(p.mid)));g.stroke();g.restore();
  }
  g.fillStyle=color('--sub');
  const firstTime=bars[0]?.t??projection?.anchor.closeAt;
  const lastTime=projection?.points.at(-1).closeAt??bars.at(-1).t;
  const formatTime=duration()>=3600000?dateLabel:minuteLabel;
  g.textAlign='left';g.fillText(formatTime.format(firstTime),0,h-1);
  g.textAlign='right';g.fillText(formatTime.format(lastTime),right,h-1);
  g.textAlign='left';
}
function render(){
  const m=models[selected],b=m.bar,now=Date.now(),fresh=freshSignal(m);
  if(el('home').hidden){signalView(m,fresh);return;}
  const recentChart=chartStamp&&Math.abs(now-chartStamp)<5000;
  const quote=recentChart&&(!fresh||chartStamp>m.stamp)?liveBar:b||liveBar;
  const stamp=quote===b?m.stamp:chartStamp;
  const offline=navigator.onLine===false||(nativeOffline&&!fresh&&!recentChart);
  const current=snapshot&&recentChart&&!offline;
  el('status').textContent=offline?'Нет сети':current?'Актуально':liveBar||b?'Данные с задержкой':now-started>15000?'Нет данных Binance':'Подключение…';
  el('status').className=current?'live':'';
  el('price').textContent=price(quote?.c);el('unit').textContent=selected==='1000PEPEUSDT'?'USDT / 1 000 PEPE':'USDT';
  el('clock').textContent=stamp?clocks.format(stamp):'—';
  signalView(m,fresh);
  journal();
  const projection=forecastView(now);
  const bars=candles.slice(projection?-16:-35);if(liveBar)bars.push(liveBar);
  const key=[generation,analysisMode,projection?.anchor.c,projection?.anchor.t,projection?.points[2].hi,liveBar?.final,liveBar?.t,liveBar?.c,liveBar?.h,liveBar?.l,candles.length,innerWidth,el('theme').value,matchMedia('(prefers-color-scheme: dark)').matches].join('|');
  el('plotMessage').textContent=bars.length>1||projection?'':offline?'Нет сети':nextChartTry?'Ожидание данных Binance':'Загрузка свечей…';
  if(key!==drawKey){
    drawKey=key;chart(bars.length>1||projection?bars:[],projection);
    if(bars.length>1){
      if(animateNextPlot&&!reduceMotion())el('chart').animate([{opacity:.25,transform:'translateY(3px)'},{opacity:1,transform:'translateY(0)'}],{duration:240});
      animateNextPlot=false;
    }
  }
  if(el('help').open){movement();requestNews();
    if(now>=nextNewsReview){nextNewsReview=now+15000;renderNews();}
  }
}
const articlesBySymbol={GRAMUSDT:/\b(toncoin|the open network|gram token|gram coin)\b|\$(gram|ton)\b/i,BTCUSDT:/\b(bitcoin|btc)\b/i,ETHUSDT:/\b(ethereum|ether|eth)\b/i,SOLUSDT:/\b(solana|sol)\b/i,DOGEUSDT:/\b(dogecoin|doge)\b/i,'1000PEPEUSDT':/\b(pepe|pepecoin|1000pepe)\b/i};
let nextNewsReview=0,articles=[],newsAt=0,newsDue=0,newsBusy=false,newsFailed=false;
function requestNews(){
  if(!newsBusy&&Date.now()>=newsDue&&!paused&&navigator.onLine!==false){newsBusy=true;send('news');}
}
function receiveNews(p){
  newsBusy=false;
  const xml=new DOMParser().parseFromString(p.xml||'','application/xml');
  const channel=xml.querySelector('rss > channel');
  newsFailed=!channel;newsDue=Date.now()+(newsFailed?60000:300000);
  if(channel){
    newsAt=Date.now();articles=[];
    for(const node of channel.querySelectorAll('item')){
      const field=key=>node.querySelector(key)?.textContent?.trim()||'';
      const title=field('title'),url=field('link'),stamp=Date.parse(field('pubDate'));
      if(!title||!/^https:\/\/www\.coindesk\.com\//i.test(url)||!Number.isFinite(stamp))continue;
      const description=plainFeedText(field('description')),parts=translationParts(title),titleParts=parts.length;
      articles.push({title,url,stamp,description,parts:parts.concat(translationParts(description)),titleParts,text:title+' '+description});
    }
    articles.sort((a,b)=>b.stamp-a.stamp);
  }
  renderNews();
}
const translations=new Map(), reactions=new Map(), originals=new Set();
function translationParts(text){
  // MyMemory accepts up to 500 UTF-8 bytes per request.
  const parts=[];let part='',bytes=0;
  for(const token of text.match(/\S+\s*/gu)||[]){
    const size=new TextEncoder().encode(token).length;
    if(bytes+size>490&&part){parts.push(part.trim());part='';bytes=0;}
    if(size>490){
      for(const char of token){
        const n=new TextEncoder().encode(char).length;
        if(bytes+n>490){parts.push(part.trim());part='';bytes=0;}
        part+=char;bytes+=n;
      }
    }else{part+=token;bytes+=size;}
  }
  if(part.trim())parts.push(part.trim());
  return parts;
}
function plainFeedText(value){
  // RSS descriptions may contain publisher HTML. Parse inertly and only display text.
  const doc=new DOMParser().parseFromString(value,'text/html');
  return (doc.body.textContent||'').replace(/\s+/gu,' ').trim();
}
function requestTranslation(source,now){
  let entry=translations.get(source);
  if(!entry||(!entry.text&&now>=entry.next)){
    entry={text:'',next:now+30000,pending:true};
    translations.set(source,entry);
    send('translate',{source,encoded:encodeURIComponent(source)});
  }
  return entry;
}
function receiveTranslation(p){
  if(!translations.has(p.source))return;
  translations.set(p.source,{text:plainFeedText(p.text||''),pending:false,next:Date.now()+300000});
  if(el('help').open)renderNews();
}
const reactionWindows=[5,15,60];
function reactionSummary(article){
  const now=Date.now(),start=Math.ceil(article.stamp/60000)*60000,key=selected+'|'+start;
  let data=reactions.get(key);
  if(!data){data={values:{},next:start+300000};reactions.set(key,data);}
  if(el('help').open&&now>=data.next&&navigator.onLine!==false&&!paused){
    data.next=now+30000;send('newsPrices',{symbol:selected,start});
  }
  const box=document.createElement('div');box.className='reaction';
  const label=document.createElement('small');label.textContent='После публикации · '+selected.replace('USDT','')+' · от '+clocks.format(start).slice(0,5);
  box.append(label,document.createElement('br'));
  for(const mins of reactionWindows){
    const value=data.values[mins],line=document.createElement('span');
    const due=now>=start+mins*60000;
    line.textContent=mins+' мин · '+(Number.isFinite(value)?(value>0?'↑ ':value<0?'↓ ':'')+value.toLocaleString('ru-RU',{maximumFractionDigits:2,minimumFractionDigits:2,signDisplay:'exceptZero'})+'%':due?(data.failed?'нет данных':'загрузка'):'ожидание');
    if(Number.isFinite(value))line.className=value>0?'long':value<0?'short':'';
    box.append(line);
  }
  return box;
}
function receivePrices(p){
  const entry=reactions.get(p.symbol+'|'+p.start);if(!entry)return;
  const now=Date.now(),rows=new Map((p.rows||[]).map(r=>[+r[0],r])),base=+rows.get(p.start)?.[1];
  for(const mins of reactionWindows){
    const end=p.start+mins*60000,close=+rows.get(end-60000)?.[4];
    if(now>=end&&base>0&&close>0&&Number.isFinite(close/base))entry.values[mins]=(close/base-1)*100;
  }
  const missing=reactionWindows.filter(m=>!Number.isFinite(entry.values[m]));
  entry.failed=missing.some(m=>now>=p.start+m*60000);
  entry.next=missing.length?Math.max(now+30000,p.start+missing[0]*60000):Infinity;
  if(el('help').open&&p.symbol===selected)renderNews();
}
function renderNews(){
  const box=el('news');box.replaceChildren();
  const coin=selected.replace('USDT','').replace('1000',''),now=Date.now();
  el('newsTitle').textContent='Новости · '+coin;
  const match=articlesBySymbol[selected]||new RegExp('(?:\\$'+coin+'\\b|\\b'+selected+'\\b)','i');
  const list=articles.filter(a=>a.stamp<=now&&now-a.stamp<7*86400000&&match.test(a.text)).slice(0,3);
  for(const a of list){
    const card=document.createElement('article'),title=document.createElement('h4'),intro=document.createElement('p'),meta=document.createElement('small'),buttons=document.createElement('div');
    card.className='newsCard';buttons.className='newsActions';
    const original=originals.has(a.url);
    const entries=a.parts.map(part=>el('help').open&&navigator.onLine!==false?requestTranslation(part,now):translations.get(part));
    const status=entries.every(e=>e?.text)?'ready':entries.some(e=>e&&!e.pending&&!e.text)?'failed':'loading';
    const ru=!original&&status==='ready';
    title.textContent=ru?entries.slice(0,a.titleParts).map(e=>e.text).join(' '):a.title;
    intro.textContent=ru?entries.slice(a.titleParts).map(e=>e.text).join(' '):a.description;
    const language=ru?'Машинный перевод':original?'Оригинал':status==='failed'||navigator.onLine===false?'Оригинал · перевод недоступен':'Оригинал · идёт перевод';
    meta.textContent='CoinDesk · '+dateTime.format(a.stamp)+' · '+language;
    const toggle=document.createElement('button'),link=document.createElement('button');
    toggle.textContent=ru?'Показать оригинал':status==='failed'?'Повторить перевод':'Показать перевод';
    toggle.disabled=status==='loading'&&!original;
    toggle.onclick=()=>{
      if(ru)originals.add(a.url);
      else{originals.delete(a.url);for(const part of a.parts){if(!translations.get(part)?.text)translations.delete(part);}}
      renderNews();
    };
    link.textContent='Читать в CoinDesk ↗';link.onclick=()=>send('article',{url:a.url});
    buttons.append(toggle,link);card.append(title);if(intro.textContent)card.append(intro);
    card.append(meta,reactionSummary(a),buttons);box.append(card);
  }
  if(list.length){
    const note=document.createElement('p');note.textContent='Изменение цены фьючерса считается от открытия первой полной минуты после публикации. На цену могли влиять и другие события.';box.append(note);
  }
  if(newsFailed||!list.length){
    const hint=document.createElement('p');hint.textContent=newsFailed?'Не удалось обновить ленту CoinDesk.':newsAt?'В ленте CoinDesk нет свежих публикаций о '+coin+' за последние 7 дней.':navigator.onLine===false?'Нет сети':'Загружаем CoinDesk…';box.append(hint);
  }
}
function movement(){
  const m=models[selected],bar=m.bar;
  el('moveTitle').textContent='Движение · '+selected.replace('USDT','');
  const prior=m.history.filter(b=>bar&&b.t<bar.t).slice(-12);
  if(!freshSignal(m)||prior.length!==12){el('movement').textContent='Ожидаем свежие котировки и историю за час.';return;}
  const start=prior[0],change=100*(bar.c/start.o-1),all=[...prior,bar];
  const pct=change.toLocaleString('ru-RU',{maximumFractionDigits:2,minimumFractionDigits:2,signDisplay:'exceptZero'});
  el('movement').textContent='С '+clocks.format(start.t).slice(0,5)+' цена изменилась на '+pct+'%. Минимум — '+price(Math.min(...all.map(b=>b.l)))+', максимум — '+price(Math.max(...all.map(b=>b.h)))+' USDT.';
}
function appearance(t){el('theme').value=t;document.documentElement.dataset.theme=t;drawKey='';render();}
window.reboundEvent=(type,p)=>{
  if(type==='waltTelegramFailed'){
    el('walletStatus').textContent='Не удалось открыть Telegram. Найдите @walt в поиске Telegram.';
    return;
  }
  if(type==='tick'){tick(p);chartTick(p);}
  else if(type==='chartTick'&&p.generation===generation)chartTick(p.packet);
  else if(type==='chartHistory')chartHistory(p);
  else if(type==='chartEnd'){if(p.offline)nativeOffline=true;retryChart();}
  else if(type==='news')receiveNews(p);
  else if(type==='translation')receiveTranslation(p);
  else if(type==='newsPrices')receivePrices(p);
  else if(type==='history'){history(p);if(p.symbol===selected)signalView(models[selected],freshSignal(models[selected]));}
  else if(type==='pause'){paused=true;lastState=null;saveForecastQuotes();}
  else if(type==='resume'){paused=false;lastPacket=Date.now();reconnectAt=0;requestChart();}
  else if(type==='streamEnd'&&!paused){reconnectAt=Date.now()+retry;retry=Math.min(retry*2,30000);}
  else if(type==='appearance')appearance(p.theme);
  else if(type==='sounds'){soundsEnabled=!!p.enabled;el('sounds').checked=soundsEnabled;}
  else if(type==='restore'){
    if(Array.isArray(p.markets)){
      const listed=[...new Set(p.markets.filter(isListed))].slice(0,maxMarkets);
      const restored=listed.length?listed:[...defaultsMarkets];
      applyMarkets(restored,p.selected,JSON.stringify(restored)!==JSON.stringify(p.markets));
    }
    for(const [name,saved] of Object.entries(p.quotes||{})){
      if(saved)rememberQuote(name,saved.c,saved.asOf,false);
    }
    if(Array.isArray(p.items)){
      log=newestTen(p.items);
      if(p.items.length!==log.length||log.some((s,i)=>s.id!==p.items[i]?.id))send('saveSignals',{items:log});
      for(const s of log)announced.add(s.id);
      for(const symbol of names){
        const last=log.find(s=>s.symbol===symbol&&s.barTime);
        if(last)Object.assign(models[symbol],{latch:last.side,latchBar:last.barTime,decision:{...last}});
      }
    }
    render();
  }
};
function switchMarket(symbol){
  if(!names.includes(symbol)||symbol===selected)return;
  selected=symbol;lastState=null;
  el('symbol').value=symbol;
  send('selectedMarket',{symbol});
  selectChart();renderNews();
}
function applyMarkets(next,preferred,persist=true){
  if(persist)send('markets',{symbols:next});
  for(const name of names)if(!next.includes(name))delete models[name];
  for(const name of next)if(!models[name])models[name]=newMarketModel();
  names=next;
  el('symbol').replaceChildren(...names.map(name=>new Option(name.slice(0,-4)+' / USDT',name)));
  switchMarket(names.includes(preferred)?preferred:names[0]);
  el('symbol').value=selected;
  renderMarketList();journal();
}
const searchMarkets=Object.keys(marketArchive);
const suggestedMarkets=['ETHUSDT','SOLUSDT','DOGEUSDT','1000PEPEUSDT','XRPUSDT','BNBUSDT'];
function drawMarketMatches(){
  const query=el('marketSearch').value.toUpperCase().replace(/[^A-Z0-9]/g,'');
  const pool=query?searchMarkets:[...defaultsMarkets,...suggestedMarkets];
  const matches=pool.filter(s=>!names.includes(s)&&s.startsWith(query));
  const box=el('marketResults');
  box.replaceChildren();
  if(names.length>=maxMarkets){el('marketStatus').textContent='Выбраны все 12 графиков. Чтобы добавить другой, уберите один из списка.';return;}
  if(!matches.length){el('marketStatus').textContent='Подходящих контрактов в каталоге нет.';return;}
  el('marketStatus').textContent='';
  const exact=matches.indexOf(query+'USDT');
  if(exact>0)matches.unshift(...matches.splice(exact,1));
  for(const name of matches.slice(0,5)){
    const row=document.createElement('button');row.type='button';row.className='addMarket';
    row.setAttribute('aria-label','Добавить '+name);row.dataset.symbol=name;
    const asset=document.createElement('span'),action=document.createElement('span');
    asset.textContent=name.slice(0,-4)+' / USDT';action.textContent='Добавить';
    row.append(asset,action);row.onclick=()=>{
      if(names.includes(name)||names.length>=maxMarkets)return;
      el('marketSearch').value='';
      applyMarkets([...names,name],selected);
      el('marketPicker').open=false;
      el('marketPicker').querySelector('summary').focus({preventScroll:true});
    };
    box.append(row);
  }
}
function renderMarketList(){
  const list=el('marketList');list.replaceChildren();
  for(const name of names){
    const row=document.createElement('div'),asset=document.createElement('span'),remove=document.createElement('button');
    row.className='marketRow';asset.textContent=name.slice(0,-4)+' / USDT';
    remove.className='removeMarket';remove.type='button';remove.dataset.symbol=name;remove.textContent='Убрать';
    remove.setAttribute('aria-label','Убрать '+name);remove.disabled=names.length===1;
    remove.onclick=()=>{if(names.length>1)applyMarkets(names.filter(s=>s!==name),selected);};
    row.append(asset,remove);list.append(row);
  }
  drawMarketMatches();
}
function setupMarkets(){
  const settings=el('marketsSettings');
  const list=document.createElement('div');list.id='marketList';list.className='marketList';
  const picker=document.createElement('details');picker.id='marketPicker';
  const heading=document.createElement('summary');heading.textContent='Добавить график';
  const form=document.createElement('form');form.className='marketAdd';form.onsubmit=e=>e.preventDefault();
  const search=document.createElement('input');search.id='marketSearch';search.type='search';search.placeholder='Поиск по тикеру';
  search.setAttribute('aria-label','Поиск бессрочного контракта');search.autocomplete='off';search.spellcheck=false;
  search.oninput=drawMarketMatches;
  const results=document.createElement('div');results.id='marketResults';
  const status=document.createElement('p');status.id='marketStatus';status.className='marketStatus';status.setAttribute('role','status');
  form.append(search,results,status);picker.append(heading,form);settings.append(list,picker);
  applyMarkets([...defaultsMarkets],selected,false);
}
setupMarkets();
el('symbol').onchange=e=>switchMarket(e.target.value);
el('theme').onchange=e=>{appearance(e.target.value);send('theme',{theme:e.target.value});};
let currentScreen='home';
const scrollPositions={home:0,wallet:0,settings:0};
for(const tab of document.querySelectorAll('.bottomTabs button')){
  tab.onclick=()=>{
    const next=tab.dataset.screen;if(next===currentScreen)return;
    scrollPositions[currentScreen]=scrollY;currentScreen=next;
    for(const id of Object.keys(scrollPositions))el(id).hidden=id!==next;
    for(const item of document.querySelectorAll('.bottomTabs button')){
      if(item===tab)item.setAttribute('aria-current','page');else item.removeAttribute('aria-current');
    }
    scrollTo(0,scrollPositions[next]);
    if(!reduceMotion())el(next).animate([{opacity:.55},{opacity:1}],{duration:160});
    if(next==='home'){drawKey='';render();}
  };
}
el('openTelegram').onclick=()=>{el('walletStatus').textContent='';};
el('help').ontoggle=()=>{if(el('help').open){movement();renderNews();requestNews();}};
for(const [id,[ms,label]] of Object.entries(periods)){
  const button=document.createElement('button');button.textContent=label;button.value=id;button.setAttribute('aria-label',({'1m':'1 минута','5m':'5 минут','15m':'15 минут','1h':'1 час','4h':'4 часа','1d':'1 день','1w':'1 неделя'})[id]);
  button.onclick=()=>{if(period!==id){period=id;selectChart();}};el('periods').append(button);
}
window.addEventListener('offline',()=>{nativeOffline=true;render();});
window.addEventListener('online',()=>{nativeOffline=false;requestChart(true);render();});

el('sounds').onchange=e=>{soundsEnabled=e.target.checked;send('sounds',{enabled:soundsEnabled});};
el('testChange').onclick=()=>send('previewTone',{kind:'change'});
el('testConfirm').onclick=()=>send('previewTone',{kind:'confirm'});
setInterval(checkActions,checkInterval);
setInterval(()=>{
  if(paused||document.hidden)return;
  const now=Date.now();
  if((reconnectAt&&now>=reconnectAt)||(!reconnectAt&&now-lastPacket>12000)){reconnectAt=0;lastPacket=now;send('restart');}
  if((nextChartTry&&now>=nextChartTry)||(!nextChartTry&&now-Math.max(chartStamp,chartAttempt)>15000)){requestChart();}
  render();
},1000);
journal();render();send('ready');selectChart();
