'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {create, bindLifecycle} = require('../ios/Web/stream21.js');

const M = 60000;
const epoch = Date.UTC(2026,10,5);
const t = i => epoch+i*M;
const flush = () => new Promise(resolve => setImmediate(resolve));
const row = (i, close=100, duration=M) => [t(i),'100',String(Math.max(105,close)), '95',String(close),'7',t(i)+duration-1];
const snapshot = (from=6,to=10) => Array.from({length:to-from+1},(_,i) => row(from+i));

function setup(options={}) {
  const timers = new Map(), sockets=[], requests=[], views=[], decisions=[];
  let time=t(10)+1000, nextId=1, maxActive=0;
  const clock = {now:()=>time,setTimeout(fn,delay){const id=nextId++;timers.set(id,{at:time+delay,fn});return id;},clearTimeout:id=>timers.delete(id)};
  const makeSocket = url => {
    const s={url,closed:false,close(){this.closed=true;}};
    sockets.push(s);maxActive=Math.max(maxActive,sockets.filter(x=>!x.closed).length);
    return s;
  };
  const loadHistory = request => new Promise((resolve,reject)=>requests.push({...request,resolve,reject}));
  const driver=create({clock,random:()=>1,makeSocket,loadHistory,onChange:s=>views.push(s),onClosed:s=>decisions.push(s),...options});
  const volumes = new Map();
  function msg(i,{candle,done=false,c=101,symbol='BTCUSDT',interval='1m',sock=sockets.at(-1),duration=M,E=time,L=1}={}){
    const key=symbol+':'+interval+':'+i;
    const raw=candle || row(i,c,duration);
    if(!candle)raw[5]=String((volumes.get(key) || 7)+1);
    volumes.set(key,Number(raw[5]));
    const [timeOpen,o,h,l,close,v,T]=raw;
    const k={s:symbol,i:interval,t:timeOpen,T,o,h,l,c:close,v,x:done,L};
    if(sock.onmessage)sock.onmessage({data:JSON.stringify({s:symbol,e:'kline',E,k})});
  }
  function setTime(at){time=at;}
  function advance(delta){
    const end=time+delta;
    let guard=0;
    for(;;) {
      const earliest=Array.from(timers).sort((a,b)=>a[1].at-b[1].at)[0];
      if(!earliest||earliest[1].at>end)break;
      if(++guard>1000)throw Error('runaway timer');
      timers.delete(earliest[0]);time=Math.max(time,earliest[1].at);earliest[1].fn();
    }
    time=end;
  }
  async function start(){driver.select('BTCUSDT','1m');await flush();return this;}
  async function prime(){await start();requests[0].resolve(snapshot());await flush();msg(10);return this;}
  return {driver,clock,timers,views,sockets,requests,decisions,msg,setTime,advance,start,prime,get maxActive(){return maxActive;}};
}

test('snapshot separates partial from closed; onChange does not emit strategy signal at bootstrap',async()=>{
  const h=setup();await h.prime();
  const s=h.driver.getSnapshot();assert.equal(s.dataStatus,'fresh'); assert.equal(s.connection,'connected');
  assert.deepEqual(s.closed.map(b=>b.t),[6,7,8,9].map(t));assert.equal(s.forming.t,t(10));assert.equal(s.lastClosedAt,t(10));
  assert.equal(h.sockets[0].url,'wss://fstream.binance.com/market/ws/btcusdt@kline_1m');
  h.msg(9,{done:true});assert.equal(h.decisions.length,0);
});

test('irregular live OHLC and wrong symbol/interval are ignored; old frames cannot roll a bar back',async()=>{
  const h=setup();await h.prime();h.msg(10,{c:108,E:t(10)+1200,L:7});
  h.msg(10,{c:102,E:t(10)+1100,L:6}); h.msg(10,{symbol:'GRAMUSDT',c:111}); h.msg(10,{interval:'5m',c:115});
  h.msg(10,{c:NaN}); const s=h.driver.getSnapshot();assert.equal(s.forming.c,108);
  h.setTime(t(11)+1);h.msg(10,{done:true,c:109});h.msg(10,{done:true,c:109});h.msg(10,{c:101});
  assert.equal(h.decisions.length,1);assert.equal(h.driver.getSnapshot().closed.at(-1).c,109);
  assert.equal(h.driver.getSnapshot().forming,null);
});

test('simultaneous REST snapshot and WS ticks preserve the newer WS high/close',async()=>{
  const h=setup();await h.start();h.msg(10,{c:110});
  h.requests[0].resolve(snapshot());await flush();assert.equal(h.driver.getSnapshot().forming.c,110);
  assert.equal(h.driver.getSnapshot().dataStatus,'fresh');
});

test('switching symbol and interval fences queued handlers, in-flight REST and repeated selects',async()=>{
  const h=setup();await h.start();const old=h.sockets[0], queued=old.onmessage;
  h.driver.select('GRAMUSDT','1m');await flush();const gram=h.requests[1];
  h.driver.select('GRAMUSDT','5m');h.driver.select('GRAMUSDT','5m');await flush();
  assert.equal(h.sockets.length,3);assert.equal(h.maxActive,1);assert.equal(h.requests[0].signal.aborted,true);
  gram.resolve(snapshot());h.requests[0].resolve(snapshot());queued({data:'{}'});
  await flush();const s=h.driver.getSnapshot();assert.equal(s.symbol,'GRAMUSDT');assert.equal(s.interval,'5m');assert.equal(s.dataStatus,'empty');
  h.requests[2].resolve([row(0,110,5*M),row(5,112,5*M),row(10,113,5*M)]);await flush();
  assert.deepEqual(h.driver.getSnapshot().closed.map(b=>b.c),[110,112]);assert.equal(h.driver.getSnapshot().forming.c,113);
});

test('error plus duplicate close schedules a single reconnect, retains candles, and leaves WAIT alone',async()=>{
  const h=setup();await h.prime();const old=h.sockets[0],close=old.onclose;old.onerror();close();
  assert.equal(h.driver.getSnapshot().connection,'reconnecting');assert.equal(h.driver.getSnapshot().stale,true);
  assert.equal(h.driver.getSnapshot().forming.c,101);assert.equal(h.driver.getSnapshot().closed.at(-1).t,t(9));
  h.advance(1000);await flush();assert.equal(h.sockets.length,2);assert.equal(h.maxActive,1);
  h.msg(10,{c:109});assert.equal(h.driver.getSnapshot().dataStatus,'fresh');
  assert.equal(h.decisions.length,0);
});

test('historical and current partial updates cannot mask a missing bar; REST fills it without duplicate signals',async()=>{
  const h=setup();await h.prime();
  h.setTime(t(12)+1000);h.msg(12,{c:103});assert.equal(h.driver.getSnapshot().dataStatus,'gap');
  await flush();assert.equal(h.requests.length,2); h.msg(12,{c:104,L:2});await flush();assert.equal(h.requests.length,2);
  h.requests[1].resolve(snapshot(8,12));await flush();
  const s=h.driver.getSnapshot();assert.equal(s.dataStatus,'fresh');assert.equal(s.forming.c,104);
  assert.deepEqual(s.closed.map(b=>b.t),[6,7,8,9,10,11].map(t));assert.equal(h.decisions.length,0);
});

test('closed event while gap is present waits for repair and notifies once at the current edge',async()=>{
  const h=setup();await h.prime();
  h.setTime(t(13)+1);h.msg(12,{done:true,c:107});await flush();
  assert.equal(h.driver.getSnapshot().dataStatus,'gap');assert.equal(h.decisions.length,0);
  h.requests.at(-1).resolve(snapshot(8,13));await flush();assert.equal(h.decisions.length,1);
  assert.equal(h.decisions[0].closed.at(-1).c,107);h.msg(12,{done:true,c:107});
  assert.equal(h.decisions.length,1);
});

test('timeout aborts only that REST and a late resolution cannot overwrite recovered state',async()=>{
  const h=setup({requestTimeoutMs:3000});await h.start();const old=h.requests[0];
  h.advance(3000);await flush();assert.equal(old.signal.aborted,true);assert.equal(h.driver.getSnapshot().dataStatus,'empty');
  h.advance(1000);await flush();assert.equal(h.requests.length,2);
  h.requests[1].resolve(snapshot());await flush();old.resolve(snapshot(0,3));await flush();
  assert.equal(h.driver.getSnapshot().closed.at(-1).t,t(9));assert.equal(h.maxActive,1);
});

test('rest error or empty snapshot preserves last valid closed and partial data',async()=>{
  for(const form of ['network','empty','invalid','malformed-gap']){
    const h=setup();await h.prime();h.sockets[0].onclose();await flush();
    const req=h.requests.at(-1);
    if(form==='network')req.reject(Error('timeout'));
    else if(form==='empty')req.resolve([]);
    else if(form==='invalid')req.resolve([row(9,NaN)]);
    else req.resolve([row(6),row(9)]);
    await flush();
    assert.ok(h.driver.getSnapshot().stale);assert.equal(h.driver.getSnapshot().forming.c,101);
    assert.equal(h.driver.getSnapshot().closed.at(-1).t,t(9));assert.equal(h.decisions.length,0);
  }
});

test('network offline / document background closes socket, cancels timers, and recovers with one fresh window',async()=>{
  const h=setup({historyLimit:5});await h.prime();h.driver.setVisible(false);h.driver.setVisible(false);
  h.driver.setOnline(false);assert.ok(h.driver.getSnapshot().stale);assert.equal(h.timers.size,0);
  h.driver.setVisible(true);assert.equal(h.driver.getSnapshot().connection,'offline');assert.equal(h.sockets.length,1);
  h.setTime(t(100)+1000);h.driver.setOnline(true);h.driver.setOnline(true);await flush();
  assert.equal(h.sockets.length,2);h.requests.at(-1).resolve(snapshot(96,100));await flush();
  const s=h.driver.getSnapshot();assert.equal(s.dataStatus,'fresh');assert.deepEqual(s.closed.map(b=>b.t),[96,97,98,99].map(t));
  assert.equal(h.decisions.length,0);h.driver.destroy();h.driver.destroy();assert.equal(h.timers.size,0);
  assert.ok(h.sockets.every(ws=>ws.closed));assert.equal(h.maxActive,1);
});

test('quiet socket expires; cached market is restored stale when revisited and never shown as another symbol',async()=>{
  const h=setup({quietMs:3000});await h.prime();h.advance(3000);await flush();
  assert.equal(h.driver.getSnapshot().connection,'reconnecting');assert.ok(h.driver.getSnapshot().stale);
  h.driver.select('GRAMUSDT','1m');assert.equal(h.driver.getSnapshot().forming,null);
  h.driver.select('BTCUSDT','1m');assert.equal(h.driver.getSnapshot().forming.c,101);
  assert.ok(h.driver.getSnapshot().stale);assert.equal(h.maxActive,1);
});

test('unseen, future-only, or stale candles never generate a strategy update',async()=>{
  const h=setup();await h.start();h.msg(20,{done:true});h.msg(20);h.requests[0].resolve(snapshot(0,3));await flush();
  assert.equal(h.driver.getSnapshot().dataStatus,'stale');assert.equal(h.decisions.length,0);
});

test('native lifecycle binding is idempotent under overlapping page/visibility events and removable',async()=>{
  const h=setup(), win=new EventTarget(),doc=new EventTarget();
  win.navigator={onLine:true};doc.hidden=false;
  const remove=bindLifecycle(h.driver,win,doc);await h.prime();
  doc.hidden=true;doc.dispatchEvent(new Event('visibilitychange'));win.dispatchEvent(new Event('pagehide'));
  doc.hidden=false;win.dispatchEvent(new Event('pageshow'));doc.dispatchEvent(new Event('visibilitychange'));
  await flush();assert.equal(h.sockets.length,2);assert.equal(h.maxActive,1);
  remove();win.dispatchEvent(new Event('offline'));assert.equal(h.driver.getSnapshot().connection,'connecting');
  h.driver.destroy();
});

function partial(volume, high, low, close) {
  return [t(10),'100',String(high),String(low),String(close),String(volume),t(11)-1];
}

test('REST with more trades advances an open WS candle; stale WS cannot undo it', async()=>{
  const h=setup(); await h.start(); h.msg(10,{candle:partial(12,109,94,108)});
  h.requests[0].resolve([...snapshot(6,9),partial(18,113,92,105)]); await flush();
  const expected={t:t(10),o:100,h:113,l:92,c:105,v:18};
  assert.deepEqual(h.driver.getSnapshot().forming,expected);
  h.setTime(t(10)+4000);
  for(const bad of [partial(13,113,92,107),partial(19,112,91,111),
                    partial(19,114,93,101),partial(18,113,92,110)]) {
    h.msg(10,{candle:bad});
    assert.deepEqual(h.driver.getSnapshot().forming,expected);
  }
  h.msg(10,{candle:partial(20,115,91,99)});
  assert.deepEqual(h.driver.getSnapshot().forming,{t:t(10),o:100,h:115,l:91,c:99,v:20});
  assert.equal(h.decisions.length,0);
});

test('WS advances a REST candle; an older, equal-volume or narrower REST snapshot cannot roll it back', async()=>{
  for(const bad of [partial(12,110,90,104),partial(17,109,89,103),
                    partial(17,111,91,102),partial(15,110,90,102)]) {
    const h=setup(); await h.start();
    h.requests[0].resolve([...snapshot(6,9),partial(11,107,95,104)]); await flush();
    h.setTime(t(10)+4500);
    h.msg(10,{candle:partial(15,110,90,106)});
    const expected={t:t(10),o:100,h:110,l:90,c:106,v:15};
    assert.deepEqual(h.driver.getSnapshot().forming,expected);
    h.sockets[0].onclose(); await flush();
    h.requests.at(-1).resolve([...snapshot(6,9),bad]); await flush();
    assert.deepEqual(h.driver.getSnapshot().forming,expected);
    assert.equal(h.decisions.length,0);
  }
});
