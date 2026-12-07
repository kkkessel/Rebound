/* Public USD-M chart feed. All timestamps are UTC milliseconds. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.ReboundStream21 = api;
})(typeof globalThis === 'object' ? globalThis : this, function () {
  'use strict';

  const intervals = {
    '1s': 1000, '1m': 60000, '3m': 180000, '5m': 300000, '15m': 900000,
    '30m': 1800000, '1h': 3600000, '2h': 7200000, '4h': 14400000,
    '6h': 21600000, '8h': 28800000, '12h': 43200000, '1d': 86400000,
    '3d': 259200000, '1w': 604800000, '1M': null
  };

  function nextOpen(t, interval) {
    if (interval !== '1M') return t + intervals[interval];
    const day = new Date(t);
    return Date.UTC(day.getUTCFullYear(), day.getUTCMonth() + 1, 1);
  }

  function price(v) {
    return typeof v === 'number' || (typeof v === 'string' && v.trim()) ? Number(v) : NaN;
  }

  function parseRow(raw, interval) {
    if (!Array.isArray(raw)) return null;
    const [t, o, h, l, c, v, end] = raw.slice(0, 7).map(price);
    if (!Number.isSafeInteger(t) || t < 0 || end !== nextOpen(t, interval) - 1 ||
        ![o,h,l,c,v].every(Number.isFinite) || v < 0 || l <= 0 ||
        l > Math.min(o,c) || h < Math.max(o,c)) return null;
    return Object.freeze({ t, o, h, l, c, v });
  }

  function route(symbol, interval) {
    return 'wss://fstream.binance.com/market/ws/' + encodeURIComponent(symbol.toLowerCase()) +
      '@kline_' + encodeURIComponent(interval);
  }

  async function restHistory({ symbol, interval, limit, signal }) {
    const params = new URLSearchParams({symbol, interval, limit: String(limit)});
    const response = await fetch('https://fapi.binance.com/fapi/v1/klines?' + params, {
      signal, cache: 'no-store', credentials: 'omit'
    });
    if (!response.ok) throw new Error('HTTP ' + response.status);
    return response.json();
  }

  function create(options) {
    const opts = options || {};
    const clock = opts.clock || {
      now: Date.now,
      setTimeout: (fn, delay) => setTimeout(fn, delay),
      clearTimeout: id => clearTimeout(id)
    };
    const random = opts.random || Math.random;
    const loadHistory = opts.loadHistory || restHistory;
    const makeSocket = opts.makeSocket || (url => new WebSocket(url));
    const historyLimit = Math.min(1500, Math.max(3, opts.historyLimit || 300));
    const quietMs = opts.quietMs || 45000;
    const requestMs = opts.requestTimeoutMs || 12000;
    const cache = new Map();
    const timers = new Map();
    let state = null;
    let conn = 'stopped', visible = true, online = true, destroyed = false;
    let socket = null, request = null, wsFailures = 0, restFailures = 0;
    let activeWS = false, trusted = false, initialHistory = false, suspect = false;
    let freshnessDeadline = 0;
    // A closed bar can arrive before REST, or while a gap is being repaired.
    let pending = null;

    function clearTimer(name) {
      if (timers.has(name)) clock.clearTimeout(timers.get(name));
      timers.delete(name);
    }

    function schedule(name, delay, fn) {
      clearTimer(name);
      const id = clock.setTimeout(() => {
        if (timers.get(name) !== id) return;
        timers.delete(name);
        fn();
      }, delay);
      timers.set(name, id);
    }

    function sorted() {
      if (!state) return [];
      if (!state.sorted) state.sorted = Array.from(state.bars.values()).sort((a,b) => a.bar.t-b.bar.t);
      return state.sorted;
    }

    function write(bar, done, source, stamp, tradeId) {
      const old = state.bars.get(bar.t);
      if (old) {
        if (old.done && !done) return false;
        if (old.done && old.source === 'ws' && source === 'rest') return false;
        if (!done) {
          // Both feeds describe the same cumulative trades in an open candle.
          // Arrival order alone cannot establish that a snapshot is newer.
          const prior = old.bar;
          if (bar.v < prior.v || bar.h < prior.h || bar.l > prior.l) return false;
          if (bar.v === prior.v && (bar.o !== prior.o || bar.h !== prior.h ||
              bar.l !== prior.l || bar.c !== prior.c)) return false;
          if (bar.v === prior.v && old.source === 'ws' && source === 'rest') return false;
        }
        if (old.source === source && old.done === done && stamp <= old.stamp &&
            (stamp < old.stamp || tradeId <= old.tradeId)) return false;
      }
      state.bars.set(bar.t, {bar, done, source, stamp, tradeId});
      state.sorted = null;
      if (state.bars.size > historyLimit) {
        state.bars.delete(sorted()[0].bar.t);
        state.sorted = null;
      }
      return true;
    }

    function shape() {
      const records = sorted();
      const closed = [];
      let forming = null, gap = false;
      records.forEach((r,i) => {
        if (i && nextOpen(records[i-1].bar.t,state.interval) !== r.bar.t) gap = true;
        if (r.done) closed.push(r.bar);
        else {
          forming = r.bar;
          if (i < records.length-1) gap = true; // A never-finalized previous bar is a hole.
        }
      });
      return {closed, forming, gap: gap || suspect};
    }

    function getSnapshot() {
      const {closed, forming, gap} = shape();
      const last = closed.length ? closed[closed.length-1] : null;
      const lastClosedAt = last ? nextOpen(last.t,state.interval) : null;
      const fresh = trusted && initialHistory && last && clock.now() < freshnessDeadline &&
        clock.now() < nextOpen(lastClosedAt,state.interval);
      const hasData = closed.length > 0 || Boolean(forming);
      const dataStatus = !hasData ? 'empty' : gap ? 'gap' : fresh ? 'fresh' : 'stale';
      return {symbol: state && state.symbol, interval: state && state.interval,
        intervalMs: state && intervals[state.interval], connection: conn, dataStatus,
        stale: dataStatus !== 'fresh', closed, forming, lastClosedAt,
        lastReceivedAt: state && state.receivedAt};
    }

    function publish() {
      const target = state;
      const view = getSnapshot();
      if (opts.onChange) opts.onChange(view);
      if (state !== target || !state || !running() || view.dataStatus !== 'fresh' || pending === null) return;
      const last = view.closed[view.closed.length-1];
      if (pending !== last.t || pending <= state.delivered) return;
      state.delivered = pending;
      pending = null;
      if (opts.onClosed) opts.onClosed(view);
    }

    function running() { return Boolean(state && visible && online && !destroyed); }

    function backoff(n) {
      return Math.min(30000, 1000 * Math.pow(2, Math.min(5, n))) * (0.85 + 0.15 * random());
    }

    function disposeSocket() {
      clearTimer('watch');
      if (!socket) return;
      const old = socket;
      socket = null;
      old.onopen = old.onclose = old.onmessage = old.onerror = null;
      try { old.close(); } catch (_) { /* already closed */ }
    }

    function abortHistory() {
      clearTimer('request');
      const old = request;
      request = null;
      if (old) old.abort();
    }

    function stopIO() {
      for (const name of Array.from(timers.keys())) clearTimer(name);
      disposeSocket();
      abortHistory();
      activeWS = false;
      trusted = false;
      initialHistory = false;
      suspect = false;
      pending = null;
      wsFailures = restFailures = 0;
    }

    function retryHistory() {
      if (!running() || timers.has('repair')) return;
      schedule('repair', backoff(restFailures++), syncHistory);
    }

    function recordFreshness() {
      trusted = true;
      state.receivedAt = clock.now();
      freshnessDeadline = clock.now() + quietMs;
      schedule('fresh', quietMs, () => {
        publish();
        if (running()) syncHistory();
      });
    }

    function syncHistory() {
      if (!running() || request) return;
      clearTimer('repair');
      const control = new AbortController();
      request = control;
      const cutoff = clock.now();
      const {symbol, interval} = state;
      schedule('request', requestMs, () => {
        abortHistory();
        if (!activeWS) trusted = false;
        retryHistory();
        publish();
      });
      Promise.resolve().then(() => {
        if (request !== control) return null;
        return loadHistory({symbol, interval, limit: historyLimit, signal: control.signal});
      }).then(raw => {
        if (request !== control) return;
        if (!Array.isArray(raw) || !raw.length) throw new Error('No bars');
        const bars = raw.map(r => parseRow(r, interval));
        if (bars.some(b => !b)) throw new Error('Invalid snapshot');
        if (bars.some((b,i) => i && b.t !== nextOpen(bars[i-1].t, interval))) {
          suspect = true;
          throw new Error('Incomplete snapshot');
        }
        const usable = bars.filter(b => b.t <= cutoff);
        if (!usable.length) throw new Error('Future snapshot');
        // A complete current window may follow a long period in the background.
        // Only evict old observations after an authoritative contiguous replacement exists.
        const first = usable[0].t;
        if (usable.length >= historyLimit && nextOpen(usable[usable.length-1].t, interval) >= cutoff) {
          for (const t of state.bars.keys()) if (t < first) state.bars.delete(t);
          state.sorted = null;
        }
        usable.forEach(b => write(b, nextOpen(b.t, interval) <= cutoff, 'rest', cutoff, 0));
        suspect = false;
        request = null;
        clearTimer('request');
        const last = usable[usable.length-1];
        const freshSnapshot = nextOpen(nextOpen(last.t,interval),interval) > clock.now();
        if (freshSnapshot) {
          if (!initialHistory) {
            const latest = sorted().filter(r => r.done).pop();
            if (latest) state.delivered = Math.max(state.delivered, latest.bar.t);
          }
          recordFreshness();
          initialHistory = true;
        } else if (!activeWS) trusted = false;
        const view = getSnapshot();
        if (view.dataStatus !== 'fresh') retryHistory();
        else {
          restFailures = 0;
          if (!activeWS) schedule('poll', Math.min(15000, quietMs/2), syncHistory);
        }
        publish();
      }).catch(() => {
        if (request !== control) return;
        request = null;
        clearTimer('request');
        if (!activeWS) trusted = false;
        retryHistory();
        publish();
      });
    }

    function lost(ws) {
      if (socket !== ws || !running()) return;
      disposeSocket();
      activeWS = false;
      trusted = false;
      conn = 'reconnecting';
      schedule('retry', backoff(wsFailures++), connect);
      publish();
      syncHistory();
    }

    function connect() {
      if (!running() || socket) return;
      clearTimer('retry');
      conn = 'connecting';
      let ws;
      try { ws = makeSocket(route(state.symbol, state.interval)); }
      catch (_) { lost(null); return; }
      socket = ws;
      const watch = () => schedule('watch', quietMs, () => lost(ws));
      ws.onopen = () => {
        if (socket !== ws || !running()) return;
        conn = 'connected';
        watch();
        publish();
      };
      ws.onmessage = event => {
        if (socket !== ws || !running()) return;
        let data;
        try { data = JSON.parse(event.data); } catch (_) { return; }
        const k = data && data.k;
        if (!k || data.e !== 'kline' || data.s !== state.symbol ||
            k.s !== state.symbol || k.i !== state.interval || typeof k.x !== 'boolean') return;
        const b = parseRow([k.t,k.o,k.h,k.l,k.c,k.v,k.T], state.interval);
        const stamp = price(data.E);
        const tradeId = Number.isSafeInteger(k.L) ? k.L : 0;
        const now = clock.now();
        if (!b || !Number.isSafeInteger(stamp) || b.t > now ||
            (k.x && nextOpen(b.t,state.interval) > now)) return;
        if (sorted().length && b.t < sorted()[0].bar.t) return;
        if (!write(b, k.x, 'ws', stamp, tradeId)) return;
        const recent = Math.abs(stamp - now) < quietMs;
        if (recent) {
          activeWS = true;
          conn = 'connected';
          wsFailures = 0;
          watch();
          clearTimer('poll');
          recordFreshness();
        }
        // Historical snapshots and partial updates never notify the strategy.
        // During recovery only a current live final received after the initial snapshot may do so.
        if (recent && k.x && initialHistory && b.t > state.delivered &&
            (pending === null || b.t > pending)) pending = b.t;
        const view = getSnapshot();
        if (view.dataStatus === 'gap' || view.dataStatus === 'stale' || !initialHistory) {
          if (!timers.has('repair')) syncHistory();
        }
        publish();
      };
      ws.onclose = ws.onerror = () => lost(ws);
      watch();
      publish();
    }

    function restart() {
      stopIO();
      if (!running()) {
        conn = destroyed ? 'stopped' : !visible ? 'paused' : !online ? 'offline' : 'stopped';
        publish();
        return;
      }
      syncHistory();
      connect();
    }

    function select(symbol, interval) {
      if (destroyed) throw new Error('Stream is destroyed');
      if (typeof symbol !== 'string' || !symbol.trim() || symbol.length > 64 ||
          !Object.prototype.hasOwnProperty.call(intervals, interval)) throw new TypeError('Unsupported market');
      symbol = symbol.trim().toUpperCase();
      if (state && state.symbol === symbol && state.interval === interval) return;
      stopIO();
      const key = symbol + ':' + interval;
      state = cache.get(key) || {symbol, interval, bars:new Map(), sorted:null, receivedAt:null, delivered:-1};
      cache.delete(key);
      cache.set(key,state);
      if (cache.size > 12) cache.delete(cache.keys().next().value);
      restart();
    }

    function setVisible(value) {
      if (destroyed || visible === Boolean(value)) return;
      visible = Boolean(value);
      restart();
    }
    function setOnline(value) {
      if (destroyed || online === Boolean(value)) return;
      online = Boolean(value);
      restart();
    }
    function destroy() {
      if (destroyed) return;
      destroyed = true;
      restart();
      cache.clear();
    }
    return Object.freeze({select, setVisible, setOnline, getSnapshot, destroy});
  }

  function bindLifecycle(controller, win, doc) {
    const visibility = () => controller.setVisible(!doc.hidden);
    const foreground = () => { controller.setOnline(win.navigator.onLine !== false); visibility(); };
    const hide = () => controller.setVisible(false);
    const online = () => controller.setOnline(true);
    const offline = () => controller.setOnline(false);
    const events = [[doc,'visibilitychange',visibility], [win,'pageshow',foreground],
      [win,'pagehide',hide], [win,'online',online], [win,'offline',offline]];
    events.forEach(([target,name,fn]) => target.addEventListener(name, fn));
    foreground();
    return () => events.forEach(([target,name,fn]) => target.removeEventListener(name, fn));
  }

  return Object.freeze({create, bindLifecycle});
});
