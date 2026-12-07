/* Native-only chart transport. No sockets, HTTP requests or credentials in the WebView. */
'use strict';
const ReboundAnalysis21 = (() => {
  const minute = 60000;
  function create({send, onChart, onMinute}) {
    let protocol = 0, symbol = '', period = '', socket = null, sequence = 0;
    let visible = true, online = true, minuteTimer = null, minuteRequest = null;
    let minuteAnchor = null, legacyQueued = false, legacyGeneration = 0;
    const requests = new Map();

    function sendLegacyChart() {
      if (legacyQueued) return;
      legacyQueued = true;
      Promise.resolve().then(() => {
        legacyQueued = false;
        if (protocol !== 20 || !visible || !online || !symbol) return;
        if (!socket && !Array.from(requests.values()).some(r => !r.minuteOnly)) return;
        legacyGeneration = ++sequence;
        if (socket) socket.generation = legacyGeneration;
        send('chart', {symbol, period, generation:legacyGeneration});
      });
    }

    function makeSocket() {
      const local = {generation:++sequence, close() {
        if (socket !== local) return;
        socket = null;
        if (protocol === 21) send('chartUnsubscribe', {generation:local.generation});
      }};
      socket = local;
      if (protocol === 21) send('chartSubscribe', {symbol,period,generation:local.generation});
      else sendLegacyChart();
      return local;
    }

    function rows(options, minuteOnly=false) {
      const {symbol,interval:period,limit,signal} = options;
      return new Promise((resolve,reject) => {
        if (signal.aborted) { reject(new Error('Cancelled')); return; }
        const id = ++sequence;
        const record = {symbol,period,minuteOnly,resolve: value => finish(resolve,value),
                        reject: error => finish(reject,error)};
        function finish(fn,value) {
          if (!requests.delete(id)) return;
          signal.removeEventListener('abort',abort);
          fn(value);
        }
        function abort() {
          if (protocol === 21) send('chartCancelSnapshot',{requestId:id});
          finish(reject,new Error('Cancelled'));
        }
        requests.set(id,record);
        signal.addEventListener('abort',abort,{once:true});
        if (protocol === 21) send('chartSnapshot',{symbol,period,limit,requestId:id});
        else if (minuteOnly) {
          record.start = Math.floor(Date.now()/minute)*minute-60*minute;
          send('newsPrices',{symbol,start:record.start});
        } else sendLegacyChart();
      });
    }

    function acceptMinute(bars, now) {
      const last = bars[bars.length-1];
      if (!last || last.t + minute > now || now >= last.t+2*minute) return false;
      if (minuteAnchor === last.t) return true;
      const result = ReboundBounce21.scan(bars,{symbol,intervalMs:minute,asOf:now});
      if (result.status !== 'ok') return false;
      minuteAnchor = last.t;
      onMinute(symbol,result,last.t+minute);
      return true;
    }

    function scheduleMinute(delay) {
      clearTimeout(minuteTimer);
      if (protocol && visible && online && symbol && period !== '1m') minuteTimer = setTimeout(pollMinute,delay);
    }

    function pollMinute() {
      if (!visible || !online || !symbol || period === '1m') return;
      const control = new AbortController(), cutoff = Date.now();
      minuteRequest = control;
      const timeout = setTimeout(() => control.abort(),12000);
      rows({symbol,interval:'1m',limit:160,signal:control.signal},true).then(raw => {
        if (control !== minuteRequest || !Array.isArray(raw)) return;
        // A request spanning a bar boundary cannot finalize that bar.
        const bars = raw.map(r => ({t:+r[0],o:+r[1],h:+r[2],l:+r[3],c:+r[4],v:+r[5]}))
          .filter(b => Number.isSafeInteger(b.t) && b.t%minute===0 && b.t+minute<=cutoff);
        const now = Date.now(), ok = acceptMinute(bars,now);
        scheduleMinute(ok ? minute-now%minute+800 : 10000);
      }).catch(() => {
        if (control === minuteRequest) scheduleMinute(10000);
      }).finally(() => {
        clearTimeout(timeout);
        if (minuteRequest === control) minuteRequest=null;
      });
    }

    function cancelMinute() {
      clearTimeout(minuteTimer);
      const old = minuteRequest;
      minuteRequest = null;
      if (old) old.abort();
    }

    const feed = ReboundStream21.create({historyLimit:160,makeSocket,loadHistory:rows,
      onChange(view) {
        if (view.symbol !== symbol || view.interval !== period) return;
        if (period === '1m' && view.dataStatus === 'fresh') acceptMinute(view.closed,Date.now());
        onChart(view);
      }});

    function configure(version) {
      if (!protocol) protocol = version === 21 ? 21 : 20;
    }
    function select(nextSymbol,nextPeriod) {
      if (!protocol || !nextSymbol || (symbol===nextSymbol && period===nextPeriod)) return;
      cancelMinute(); minuteAnchor=null;
      symbol=nextSymbol; period=nextPeriod;
      feed.select(symbol,period);
      scheduleMinute(0);
    }
    function setVisible(value) {
      if (visible === value) return;
      visible=value; cancelMinute(); feed.setVisible(value);
      scheduleMinute(0);
    }
    function setOnline(value) {
      if (online === value) return;
      online=value; cancelMinute(); feed.setOnline(value);
      scheduleMinute(0);
    }
    function receive(type,p) {
      if (type === 'chartSnapshot') {
        const r=requests.get(p.requestId);
        if (r && r.symbol===p.symbol && r.period===p.period) r.resolve(p.rows);
      } else if (protocol===20 && type==='newsPrices') {
        for (const r of requests.values()) if (r.minuteOnly && r.symbol===p.symbol && r.start===p.start) r.resolve(p.rows);
      } else if (protocol===20 && type==='chartHistory' && p.generation===legacyGeneration) {
        for (const r of requests.values()) if (!r.minuteOnly && r.symbol===symbol && r.period===period) r.resolve(p.rows);
      } else if (socket && (type==='tick' && period==='5m' ||
          type==='chartTick' && period!=='5m' && socket.generation===p.generation)) {
        const packet = type==='tick' ? p : p.packet;
        const e = packet && packet.data;
        if (e && e.s===symbol && e.k && e.k.i===period) socket.onmessage?.({data:JSON.stringify(e)});
      } else if (socket && (type==='streamEnd' && period==='5m' ||
          type==='chartEnd' && period!=='5m' && p.generation===socket.generation)) {
        socket.onclose?.();
      }
    }
    return {configure,select,setVisible,setOnline,receive};
  }
  return {create};
})();
