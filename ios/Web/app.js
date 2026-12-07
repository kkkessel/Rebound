'use strict';
const defaultsMarkets=['BTCUSDT','GRAMUSDT'];
const maxMarkets=12;
let names=[...defaultsMarkets];
const isListed=symbol=>Object.prototype.hasOwnProperty.call(marketArchive,symbol);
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
  persistJournal(); journal();
}
function process(symbol){
  const m=models[symbol],b=m.bar;if(!b)return;
  const last=m.history[m.history.length-1];
  if(!last||last.t!==b.t-interval){
    if(last&&last.t>=b.t)return;
    const now=Date.now();
    if((m.pending!==b.t || now-m.historyRequestedAt>=15000) && now>=m.retryAt){
      m.pending=b.t;m.historyRequestedAt=now;send('history',{symbol,until:b.t});
    }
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
  if(changed){persistJournal();journal();}
}
function tick(p){
  const e=p.data,k=e?.k,m=models[k?.s];if(!m||k.i!=='5m'||!Number.isFinite(e.E)||e.E<m.stamp)return;
  const b={t:+k.t,o:+k.o,h:+k.h,l:+k.l,c:+k.c,v:+k.v,buy:+k.V,final:k.x===true};
  if(!valid(b)||e.s!==k.s||b.t>Date.now()||Math.abs(Date.now()-e.E)>15000||
     !Number.isFinite(b.buy)||b.buy<0||b.buy>b.v||b.t<(m.bar?.t||0))return;
  const previous=m.bar;
  if(previous?.t===b.t&&(previous.final&&!b.final||b.v<previous.v||b.h<previous.h||b.l>previous.l))return;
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
let nativeOffline=false, lastState=null, chartFeedState=null;
let closedSource=[],displayedKey='';
const announced = new Set();
const duration=()=>periods[period][0];
const reduceMotion=()=>matchMedia('(prefers-reduced-motion: reduce)').matches;
const chartOwner=ReboundAnalysis21.create({
  send,
  onChart(view){
    const old=chartFeedState;
    chartFeedState=view;
    nativeOffline=view.connection==='offline';
    snapshot=view.dataStatus==='fresh';
    chartStamp=view.lastReceivedAt||0;
    if(view.closed.length!==closedSource.length || view.closed.some((bar,i)=>bar!==closedSource[i])){
      closedSource=view.closed;
      candles=view.closed.map(b=>({...b,final:true,closeAt:b.t+duration()-1}));
    }
    liveBar=view.forming?{...view.forming,final:false,closeAt:view.forming.t+duration()-1}:null;
    const latest=liveBar||candles.at(-1);
    if(latest&&snapshot)rememberQuote(selected,latest.c,Math.min(chartStamp,latest.closeAt));
    if(!old || old.dataStatus!==view.dataStatus || old.connection!==view.connection ||
        old.lastClosedAt!==view.lastClosedAt){drawKey='';render();}
  },
  onMinute(symbol,result,asOf){
    if(models[symbol])models[symbol].minuteBounce={result,asOf};
  }
});
function updateChartVisibility(){chartOwner.setVisible(!paused && !document.hidden);}
function requestChart(){
  const key=selected+'|'+period;
  if(displayedKey!==key){
    displayedKey=key;generation++;closedSource=[];candles=[];liveBar=null;
    chartFeedState=null;snapshot=false;chartStamp=0;drawKey='';
  }
  chartOwner.select(selected,period);
}
function selectChart(){
  for(const button of el('periods').children)button.setAttribute('aria-pressed',String(button.value===period));
  el('chart').setAttribute('aria-label','Свечной график '+selected+', '+periods[period][1]);
  animateNextPlot=true;requestChart();render();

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
  const now=Date.now(),saved=m.decision;
  const signal=saved && saved.barTime===m.bar?.t &&
    now<(saved.expiresAt||saved.barTime+interval)?saved:null;
  const state=signal?(signal.result||signal.side)+'|'+signal.id:'Ждать';
  const note=el('watch'),minute=m.minuteBounce;
  const observed=minute?.result;
  const side=observed?.side==='LONG'?'вверх':'вниз';
  const descriptions={
    EARLY:'Раннее предупреждение · '+side,
    CONFIRMED:'Подтверждённый отскок · '+side,
    CANCELLED:observed?.reason==='level_broken'?'Пробой уровня · отскок отменён':'Отскок отменён · время истекло',
    WAIT:'Минутный отскок пока не подтверждён'
  };
  note.hidden=!observed;
  if(observed){
    const level=Number.isFinite(observed.level)?' · '+price(observed.level)+' USDT':'';
    const late=now-minute.asOf>=60000||paused||navigator.onLine===false;
    note.textContent=descriptions[observed.state]+level+' · 1м · '+clocks.format(minute.asOf)+(late?' · последняя проверка':'');
  }
  soundTransition(state,signal);
  const key=selected+'|'+state;
  if(shown===key)return;shown=key;
  const h=el('direction');h.className='';
  if(signal){
    h.textContent=signal.result||signal.side;h.className=signal.side.toLowerCase();
    el('reason').textContent=signalCopy(signal)+' Зафиксировано в '+clocks.format(signal.observedAt)+'.';levels(signal);
  }else{
    h.textContent='Ждать';el('reason').textContent='Подтверждённого торгового сигнала нет.';levels(null);
  }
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
function persistJournal(){
  send('saveSignals',{items:ReboundRecent21.serialize(log)});
}
function saveRecentDismissal(){
  if(!window.webkit?.messageHandlers?.rebound)throw new Error('Native persistence unavailable');
  persistJournal();
}
let journalKey=null;
function journal(){
  const box=el('journal'),now=Date.now(),active=new Set(log.filter(s=>activeSignal(s,now)).map(s=>s.id));
  const visible=log.filter(ReboundRecent21.visible);
  const lead=visible.find(s=>active.has(s.id))||visible[0];
  const ordered=lead?[lead,...visible.filter(s=>s!==lead)]:[];
  const key=JSON.stringify(ordered.map(s=>[s.id,s.result,active.has(s.id)]));
  if(journalKey===key)return;journalKey=key;
  const expanded=new Set(Array.from(box.querySelectorAll('details[open]'),d=>d.dataset.id));
  const focused=document.activeElement?.closest('#journal details')?.dataset.id;
  box.replaceChildren();
  if(!ordered.length){box.textContent=log.length?'Нет недавних сигналов.':'Пока нет зафиксированных отскоков.';box.className='empty';return;}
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
    if(!index)row.className='journalLead';
    const label=asset.textContent+' '+s.side+', '+date.textContent;
    (index?rest:box).append(ReboundRecent21.decorate(row,label,saveRecentDismissal,journal));
  }
  if(rest.childElementCount)box.append(rest);
  if(focused)Array.from(box.querySelectorAll('details')).find(d=>d.dataset.id===focused)?.querySelector('summary').focus({preventScroll:true});
}
let analysisMode='action',forecastCache=null,chartLayout=null,inspected=null;
const horizonLabels={'1m':'3 минуты','5m':'15 минут','15m':'45 минут','1h':'3 часа','4h':'12 часов','1d':'3 дня','1w':'3 недели'};
const forecastChecks21={
  BTCUSDT:{'5m':[1536,0.1472,0.1596,3573,4608],'1h':[128,0.5252,0.5741,308,384]},
  GRAMUSDT:{'5m':[1536,0.2032,0.2259,3568,4608],'1h':[128,0.6601,0.7389,310,384]}
};
const forecastMessages21={open:'Свеча ещё формируется',insufficient:'Недостаточно закрытых свечей',gap:'Разрыв истории',stale:'Данные устарели',invalid:'Ошибка данных'};
let forecastPresentation=null;
function forecastBasis(now){
  const ms=duration(),feed=typeof chartFeedState==='undefined'?null:chartFeedState;
  const matching=feed&&feed.symbol===selected&&feed.interval===period;
  const state=matching?feed.dataStatus:!snapshot?'empty':'fresh';
  const closed=liveBar?.final?[...candles,liveBar]:candles;
  const input=closed.filter(b=>b.final!==false).slice(-160),last=input.at(-1);
  const lastAt=last?last.t+ms:null;
  const blocked=nativeOffline||navigator.onLine===false?'stale':state==='gap'?'gap':state==='stale'?'stale':
    state==='empty'?'insufficient':!last&&liveBar?'open':null;
  const stale=lastAt!==null&&now>=lastAt+ms;
  const key=[selected,period,blocked,stale].join('|');
  if(forecastCache?.key===key&&input.length===forecastCache.history.length&&input.every((b,i)=>{
    const x=forecastCache.history[i];return b.t===x.t&&b.o===x.o&&b.h===x.h&&b.l===x.l&&b.c===x.c;
  }))return forecastCache.value;
  const value=blocked?{status:blocked,lastClosedAt:lastAt,lastFact:last||null,intervalMs:ms,calculatedAt:now,horizon:3,candles:[],uncertainty:null}:
    ReboundForecast21.forecast(input,{symbol:selected,intervalMs:ms,now});
  forecastCache={key,history:input,value};return value;
}
function forecastRows(result){
  const host=el('forecastTable');host.replaceChildren();
  if(result.status!=='ready')return;
  const add=(parent,tag,text)=>{const n=document.createElement(tag);if(text!==undefined)n.textContent=text;parent.append(n);return n;};
  const tbl=add(host,'table');add(tbl,'caption','Расчётные цены, USDT');
  const header=add(add(tbl,'thead'),'tr');
  for(const title of ['Старт','Откр. / закр.','Мин. / макс.'])add(header,'th',title).scope='col';
  const body=add(tbl,'tbody');
  for(const b of result.candles){
    const row=add(body,'tr'),th=add(row,'th');th.scope='row';
    const tm=add(th,'time',duration()>=86400000?dayLabel.format(b.t):minuteLabel.format(b.t));
    tm.dateTime=new Date(b.t).toISOString();tm.setAttribute('aria-label',dateTime.format(b.t));
    for(const pairs of [[['Открытие',b.o],['Закрытие',b.c]],[['Минимум',b.l],['Максимум',b.h]]]){
      const td=add(row,'td');
      for(const [label,n] of pairs){const line=add(td,'span');line.className='rb-value';
        add(line,'span',label+' ').className='rb-hidden';line.append(document.createTextNode(price(n)));}
    }
  }
  if(result.uncertainty)for(const [i,b] of result.candles.entries())
    add(host,'p','Закрытие '+(i+1)+' · '+price(b.closeLow)+'–'+price(b.closeHigh)+' USDT');
}
function forecastView(now){
  const result=forecastBasis(now);
  if(analysisMode!=='forecast'||forecastPresentation===result)return result;
  forecastPresentation=result;
  const ready=result.status==='ready',last=result.candles.at(-1);
  el('forecastHorizon').textContent='Горизонт · '+horizonLabels[period]+' (3 свечи)';
  el('forecastTitle').textContent=ready?'Прогноз OHLC':forecastMessages21[result.status]||'Ожидание данных';
  el('forecastValue').textContent=ready?'Закрытие к '+shortStamp(last.t+duration())+' · '+price(last.c)+' USDT':'';
  el('forecastRange').textContent=ready&&result.uncertainty?'Диапазон закрытия третьей свечи · '+price(last.closeLow)+' – '+price(last.closeHigh)+' USDT':'';
  el('forecastBand').textContent=ready?(result.uncertainty?'Целевое покрытие 80% · '+result.uncertainty.sampleSize[2]+' прошлых наблюдений на горизонт.':'Проверенный диапазон неопределённости для этого ряда недоступен.'):'';
  const timing=result.lastClosedAt?'Последнее закрытие · '+dateTime.format(result.lastClosedAt)+'.':'Ожидаем историю закрытых свечей.';
  el('forecastNote').textContent=ready?'Расчёт · '+dateTime.format(result.calculatedAt)+'. Открытие и закрытие — последняя закрытая цена. Максимум и минимум оценены по 48 прошлым свечам.':timing;
  el('forecastPrices').hidden=!ready;forecastRows(result);
  const stats=forecastChecks21[selected]?.[period];
  el('forecastStats').textContent=stats?'16 ноября – 1 декабря 2026 г. · '+stats[0]+' неперекрывающихся прогнозов. Ошибка OHLC '+stats[1].toLocaleString('ru-RU',{maximumFractionDigits:4})+'%, последняя цена — '+stats[2].toLocaleString('ru-RU',{maximumFractionDigits:4})+'%. Полоса охватила '+stats[3]+' из '+stats[4]+' закрытий.':'Проверки на этом контракте и интервале пока нет.';
  return result;
}
function showInspector(){
  const info=el('candleInfo'),guide=el('candleGuide'),item=chartLayout?.items.find(v=>v.key===inspected);
  info.hidden=guide.hidden=!item;
  if(!item){inspected=null;return;}
  const {bar:b,predicted}=item,closeAt=b.t+duration()-1;
  guide.style.left=item.x+'px';
  const label=predicted?'Прогноз закрытия':b.final?'Закрытие':Date.now()<=closeAt?'Текущая цена':'Последняя цена';
  const closing=predicted||b.final?'':' · '+(Date.now()<=closeAt?'закроется':'закрытие по расписанию');
  info.textContent=label+' '+price(b.c)+' USDT'+closing+' · '+dayLabel.format(closeAt)+' '+clocks.format(closeAt);
}
function pickCandle(event){
  if(viewport21.active()||!chartLayout?.items.length)return;
  const x=event.clientX-el('chart').getBoundingClientRect().left;
  inspected=x<0||x>chartLayout.right?null:chartLayout.items.reduce((a,b)=>Math.abs(b.x-x)<Math.abs(a.x-x)?b:a).key;
  showInspector();
}
const plot=el('chart');
const viewport21=ReboundChartGestures21.attach(plot,{in:el('zoomIn'),out:el('zoomOut'),live:el('zoomLive')},
  ()=>{drawKey='';render();},()=>{inspected=null;showInspector();});
plot.addEventListener('pointerdown',pickCandle);
plot.addEventListener('pointermove',event=>{if(event.pointerType==='mouse'||event.buttons)pickCandle(event);});
plot.addEventListener('pointerleave',event=>{if(event.pointerType==='mouse'){inspected=null;showInspector();}});
plot.addEventListener('pointercancel',()=>{inspected=null;showInspector();});
document.addEventListener('pointerdown',event=>{if(event.target!==plot&&inspected!==null){inspected=null;showInspector();}});
plot.addEventListener('keydown',event=>{
  if(!chartLayout||!['ArrowLeft','ArrowRight','Escape'].includes(event.key))return;
  event.preventDefault();
  const items=chartLayout.items,idx=items.findIndex(b=>b.key===inspected);
  inspected=event.key==='Escape'||!items.length?null:items[Math.max(0,Math.min(items.length-1,idx<0?items.length-1:idx+(event.key==='ArrowRight'?1:-1)))].key;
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
function chart(bars,result){
  const canvas=el('chart'),rect=canvas.getBoundingClientRect(),w=rect.width,h=rect.height,dpr=Math.min(devicePixelRatio||1,3);
  if(!w||!h)return;
  const W=Math.round(w*dpr),H=Math.round(h*dpr);if(canvas.width!==W||canvas.height!==H){canvas.width=W;canvas.height=H;}
  const g=canvas.getContext('2d');g.setTransform(dpr,0,0,dpr,0,0);g.clearRect(0,0,w,h);
  const key=selected+'|'+period,ms=duration(),future=result.status==='ready'?result.candles:[];
  canvas.dataset.forecastCount=String(future.length);canvas.dataset.forecastState=result.status;
  if(result.lastFact)canvas.dataset.lastFact=String(result.lastFact.t);else delete canvas.dataset.lastFact;
  el('chartZoom').hidden=!bars.length;
  if(!bars.length){viewport21.clear(key);chartLayout=null;showInspector();return;}
  const css=getComputedStyle(document.documentElement),color=k=>css.getPropertyValue(k).trim();
  const past=bars.map(bar=>({bar,predicted:false,key:bar.t})),estimates=future.map(bar=>({bar,predicted:true,key:'p'+bar.t}));
  const all=past.concat(estimates),first=bars[0].t,end=Math.max(bars.at(-1).t,future.at(-1)?.t??0)+ms;
  g.font='11px -apple-system, sans-serif';
  const maxPrice=Math.max(...all.map(({bar})=>bar.h)),right=w-g.measureText(price(maxPrice*1.001)).width-11;
  const {start,span}=viewport21.window(key,first,end,ms,right,analysisMode==='forecast'?19:30);
  const step=right/span,timeX=t=>(t-start)/ms*step;
  const visible=all.filter(({bar})=>bar.t+ms/2>=start&&bar.t+ms/2<start+span*ms);
  if(!visible.length){chartLayout=null;showInspector();return;}
  const hiValue=Math.max(...visible.map(v=>v.bar.h)),loValue=Math.min(...visible.map(v=>v.bar.l));
  const pad=Math.max((hiValue-loValue)*.08,hiValue*.00001),hi=hiValue+pad,lo=Math.max(0,loValue-pad);
  const top=22,bottom=h-20,y=n=>top+(hi-n)/(hi-lo)*(bottom-top);
  const division=future.length?timeX(future[0].t):right;
  function line(x1,y1,x2,y2,stroke,dash=[],weight=1){
    g.beginPath();g.strokeStyle=stroke;g.lineWidth=weight;g.setLineDash(dash);
    g.moveTo(x1,y1);g.lineTo(x2,y2);g.stroke();g.setLineDash([]);
  }
  if(future.length&&division<right){
    const x=Math.max(0,division);
    g.fillStyle=color('--bluewash');g.fillRect(x,0,right-x,bottom+2);
    g.fillStyle=color('--accent');g.fillText('Прогноз',Math.max(0,Math.min(x+2,right-g.measureText('Прогноз').width)),12);
    if(division>=0)line(division,16,division,bottom+2,color('--accent'),[3,3]);
  }
  if(division>45){g.fillStyle=color('--sub');g.fillText('Факт',1,12);}
  for(const f of [.12,.5,.88]){
    const n=hi-f*(hi-lo),v=y(n);line(0,v,right,v,color('--line'));
    g.fillStyle=color('--sub');g.fillText(price(n),right+5,v+3);
  }
  // The live candle and the first forecast occupy adjacent halves of the same
  // exchange-time slot. This keeps updates visible without changing their dates.
  const forming=bars.at(-1)?.final===false?bars.at(-1):null;
  const twin=forming&&future[0]?.t===forming.t?forming.t:null;
  g.save();g.beginPath();g.rect(0,top,right,bottom-top);g.clip();
  for(const item of visible){
    const {bar:b,predicted}=item,paired=b.t===twin;
    const x=timeX(b.t+ms/2)+(paired?(predicted?1:-1)*step*.21:0); item.x=x;
    const c=color(predicted?'--accent':b.c>=b.o?'--up':'--down');
    const bw=Math.max(1,Math.min(16,step*(paired?.31:.62))),bt=Math.min(y(b.o),y(b.c)),bh=Math.abs(y(b.o)-y(b.c));
    line(x,y(b.h),x,y(b.l),c,predicted?[2,2]:[],1.25);
    g.fillStyle=c;g.strokeStyle=c;g.lineWidth=1.3;
    if(bh<1.3)line(x-bw/2,bt,x+bw/2,bt,c,[],1.8);
    else if(predicted){g.fillStyle=color('--card');g.fillRect(x-bw/2,bt,bw,bh);g.strokeRect(x-bw/2,bt,bw,bh);}
    else g.fillRect(x-bw/2,bt,bw,bh);
  }
  g.restore();visible.sort((a,b)=>a.x-b.x);
  chartLayout={bars:visible.filter(v=>!v.predicted).map(v=>v.bar),items:visible,step,right};
  canvas.dataset.plotRight=String(right);showInspector();
  g.fillStyle=color('--sub');const formatTime=ms>=3600000?dateLabel:minuteLabel;
  g.textAlign='left';g.fillText(formatTime.format(start),0,h-1);
  g.textAlign='right';g.fillText(formatTime.format(start+span*ms),right,h-1);g.textAlign='left';
  canvas.setAttribute('aria-label','Свечной график '+selected+', '+periods[period][1]+'. '+
    (future.length?'После пунктирной границы — три расчётные свечи. Цены доступны во вкладке «Прогноз». ':'')+
    'Стрелки влево и вправо показывают цену свечи.');
}
function render(){
  const m=models[selected],b=m.bar,now=Date.now(),fresh=freshSignal(m);
  if(el('home').hidden){signalView(m,fresh);return;}
  const quote=liveBar||candles.at(-1)||b;
  const stamp=chartStamp||m.stamp;
  const offline=navigator.onLine===false||nativeOffline;
  const status=chartFeedState?.dataStatus;
  const current=snapshot&&!offline;
  const hasData=Boolean(quote);
  el('status').textContent=offline?(hasData?'Нет сети · данные устарели':'Нет сети'):
    current?'Актуально':status==='gap'?'Пропуск свечей':hasData?'Данные с задержкой':
    now-started>15000?'Нет данных Binance':'Подключение…';
  el('status').className=current?'live':'';
  el('price').textContent=price(quote?.c);el('unit').textContent=selected==='1000PEPEUSDT'?'USDT / 1 000 PEPE':'USDT';
  el('clock').textContent=stamp?clocks.format(stamp):'—';
  signalView(m,fresh);
  journal();
  const projection=forecastView(now),bars=liveBar?[...candles,liveBar]:candles;
  const key=[generation,analysisMode,projection.status,projection.calculatedAt,liveBar?.final,liveBar?.t,
    liveBar?.o,liveBar?.h,liveBar?.l,liveBar?.c,bars.at(-1)?.c,bars.length,innerWidth,
    el('theme').value,matchMedia('(prefers-color-scheme: dark)').matches].join('|');
  el('plotMessage').textContent=bars.length?'':offline?'Нет сети':'Загрузка свечей…';
  if(key!==drawKey){
    drawKey=key;chart(bars,projection);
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
  if(updates.receive(type,p))return;
  chartOwner.receive(type,p);
  if(type==='tick'){tick(p);}
  else if(type==='news')receiveNews(p);
  else if(type==='translation')receiveTranslation(p);
  else if(type==='newsPrices')receivePrices(p);
  else if(type==='history'){history(p);if(p.symbol===selected)signalView(models[selected],freshSignal(models[selected]));}
  else if(type==='pause'){paused=true;lastState=null;updateChartVisibility();saveForecastQuotes();}
  else if(type==='resume'){paused=false;lastPacket=Date.now();reconnectAt=0;updateChartVisibility();}
  else if(type==='streamEnd'&&!paused){reconnectAt=Date.now()+retry;retry=Math.min(retry*2,30000);}
  else if(type==='appearance')appearance(p.theme);
  else if(type==='sounds'){soundsEnabled=!!p.enabled;el('sounds').checked=soundsEnabled;}
  else if(type==='restore'){
    chartOwner.configure(p.feedProtocol);
    if(Array.isArray(p.markets)){
      const listed=[...new Set(p.markets.filter(isListed))].slice(0,maxMarkets);
      const restored=listed.length?listed:[...defaultsMarkets];
      applyMarkets(restored,p.selected,JSON.stringify(restored)!==JSON.stringify(p.markets));
    }
    for(const [name,saved] of Object.entries(p.quotes||{})){
      if(saved)rememberQuote(name,saved.c,saved.asOf,false);
    }
    if(Array.isArray(p.items)){
      log=newestTen(ReboundRecent21.restore(p.items));
      if(p.items.length!==log.length||log.some((s,i)=>s.id!==p.items[i]?.id))persistJournal();
      for(const s of log)announced.add(s.id);
      for(const symbol of names){
        const last=log.find(s=>s.symbol===symbol&&s.barTime);
        if(last)Object.assign(models[symbol],{latch:last.side,latchBar:last.barTime,decision:{...last}});
      }
    }
    requestChart();render();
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
document.addEventListener('visibilitychange',updateChartVisibility);
window.addEventListener('offline',()=>{nativeOffline=true;chartOwner.setOnline(false);render();});
window.addEventListener('online',()=>{nativeOffline=false;chartOwner.setOnline(true);render();});
chartOwner.setOnline(navigator.onLine!==false);updateChartVisibility();

el('sounds').onchange=e=>{soundsEnabled=e.target.checked;send('sounds',{enabled:soundsEnabled});};
el('testChange').onclick=()=>send('previewTone',{kind:'change'});
el('testConfirm').onclick=()=>send('previewTone',{kind:'confirm'});
setInterval(checkActions,checkInterval);
setInterval(()=>{
  if(paused||document.hidden)return;
  const now=Date.now();
  if(navigator.onLine!==false && ((reconnectAt&&now>=reconnectAt)||(!reconnectAt&&now-lastPacket>45000))){reconnectAt=0;lastPacket=now;send('restart');}
  render();
},1000);
const updates=ReboundUpdates.bind(document,send);
journal();render();send('ready');selectChart();
