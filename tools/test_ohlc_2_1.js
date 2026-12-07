"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { forecast, DEFAULT_MODEL } = require("../ios/Web/forecast21.js");
const intervalMs = 300000;
const start = Date.UTC(2026, 9, 1);
const history = Array.from({length: 160}, (_, i) => {
  const o = 97 + i / 25;
  return {t: start + i * intervalMs, o, h: o + 2, l: o - 2, c: o + 0.75, v: 20};
});
const last = history[159];
const now = last.t + intervalMs;
const options = {intervalMs, now, symbol: "BTCUSDT"};
const copy = x => JSON.parse(JSON.stringify(x));
const saved = copy(history);
const base = forecast(history, options);
assert.equal(DEFAULT_MODEL, "range");
assert.equal(base.status, "ready");
assert.equal(base.lastClosedAt, now);
assert.equal(base.forecastFrom, now);
assert.equal(base.calculatedAt, now);
assert.deepEqual(base.lastFact, {t: last.t, o: last.o, h: last.h, l: last.l, c: last.c});
assert.deepEqual(base.uncertainty.sampleSize, [120, 120, 120]);
assert.deepEqual(base.candles.map(x => x.t), [now, now + intervalMs, now + 2 * intervalMs]);
for (const c of base.candles) {
  assert.equal(c.c, last.c);
  assert.equal(c.o, last.c);
  assert.ok(c.h > c.c && c.l < c.c && c.closeHigh >= c.closeLow);
}
assert.deepEqual(history, saved);
const open = {t: now, o: 400, h: 880, l: 1, c: 700};
const future = {t: now + intervalMs, o: "invalid", h: 0, l: 9, c: 11};
for (const advancedNow of [now, now + 1, now + intervalMs - 1]) {
  const opts = {...options, now: advancedNow};
  for (const model of ["flat", "range", "drift"]) {
    const prefix = forecast(history, {...opts, model});
    const mixed = forecast(history.concat(open, future), {...opts, model});
    assert.equal(mixed.openExcluded, true);
    assert.deepEqual(mixed.candles, prefix.candles);
    assert.deepEqual(mixed.uncertainty, prefix.uncertainty);
    assert.equal(mixed.lastFact.t, last.t);
  }
}
assert.equal(forecast([open], options).status, "open");
assert.equal(forecast([], options).status, "insufficient");
assert.equal(forecast(history.slice(-50), options).status, "insufficient");
assert.equal(forecast(history.slice(-51), options).status, "ready");
assert.equal(forecast(history.slice(-122), options).uncertainty, null);
assert.ok(forecast(history.slice(-123), options).uncertainty);
assert.equal(forecast(history, {...options,symbol:"SOLUSDT"}).uncertainty, null);
assert.equal(forecast(history, {...options,now:now+intervalMs}).status, "stale");
assert.equal(forecast(history.concat(open), {...options,now:now+intervalMs}).lastFact.c, open.c);
for (const bad of [history.filter((_,i) => i !== 150), history.concat(last),
  history.map((x,i) => i === 123 ? {...x,t:x.t+1000} : x)]) {
  const result = forecast(bad,options);
  assert.equal(result.status,"gap");
  assert.equal(result.candles.length,0);
  assert.equal(result.lastClosedAt,now);
}
for (const c of [null,0,NaN,Infinity," ",-1,true]) {
  assert.equal(forecast(history.slice(0,-1).concat({...last,c}),options).status,"invalid");
}
assert.equal(forecast(history.slice(0,-1).concat({...last,h:last.l-1}),options).status,"invalid");
assert.equal(forecast(history,{...options,intervalMs:0}).status,"invalid");
const ctx = vm.createContext({});
vm.runInContext(fs.readFileSync(path.join(__dirname,"../ios/Web/forecast21.js"),"utf8"),ctx);
assert.deepEqual(copy(ctx.ReboundForecast21.forecast(history,options)),base);
console.log("PASS: closed-bar cutoff, prefix invariance, stale/gap, OHLC, retained fact, browser/CommonJS");
