'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { scan, createDetector } = require('../ios/Web/bounce21.js');

const MINUTE = 60000;
const wall = Date.UTC(2026, 10, 1);
const opts = { symbol: 'TEST', intervalMs: MINUTE, method: 'candidate' };
function bar(i, o = 100, h = 100.5, l = 99.5, c = 100) {
  return { t: wall + i * MINUTE, o, h, l, c, v: 1 };
}
const end = b => b.t + MINUTE;
const setup = bar(21, 99.6, 99.8, 99.08, 99.19);
const reclaimed = bar(22, 99.19, 100.15, 99.1, 99.94);
const still = bar(23, 99.94, 100.05, 99.75, 99.85);
const broken = bar(24, 99.85, 99.95, 98.8, 98.85);
const prefix = Array.from({ length: 21 }, (_, i) => bar(i));
const observe = (rows, asOf) => scan(rows, { ...opts, asOf: asOf ?? end(rows.at(-1)) });

for (const side of ['LONG', 'SHORT']) {
  const rows = [...prefix, setup, reclaimed, still, broken].map(b => side === 'LONG' ? b : {
    t: b.t, o: 200 - b.o, h: 200 - b.l, l: 200 - b.h, c: 200 - b.c, v: b.v
  });
  const detector = createDetector(opts);
  const events = [];
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const value = detector.push(row, end(row));
    assert.deepEqual(observe(rows, end(row)), value, 'appending future candles cannot change a past snapshot');
    if (i < 21) assert.equal(value.status, 'insufficient');
    if (value.event) {
      events.push(value.event);
      assert.equal(value.since, end(row));
      assert.equal(value.event.time, value.since);
      assert.equal(value.side, side);
      assert.equal(value.event.episodeId, value.id);
    }
    const repeated = detector.push(row, end(row));
    assert.equal(repeated.state, value.state);
    assert.equal(repeated.event, null);
  }
  assert.deepEqual(events.map(e => e.state), ['EARLY','CONFIRMED','CANCELLED']);
  assert.equal(new Set(events.map(e => e.id)).size, 3);
  assert.equal(new Set(events.map(e => e.episodeId)).size, 1);
  assert.equal(events[2].reason, 'level_broken');
}

const waiting = [22,23,24].map(i => bar(i, 99.2, 99.5, 99.08, 99.21));
assert.equal(observe([...prefix, setup, ...waiting]).reason, 'setup_expired');
assert.equal(observe([...prefix, bar(21, 100, 101, 99, 100)]).state, 'WAIT');
assert.equal(observe([...prefix, { ...setup, v: 0 }]).state, 'WAIT');
assert.equal(observe([...prefix,setup,reclaimed], end(setup)+1000).state, 'EARLY');
assert.equal(observe([...prefix,setup], end(setup)+MINUTE).status, 'stale');
assert.equal(observe([...prefix,setup,bar(23)]).status, 'gap');
assert.equal(observe([...prefix,setup, ...Array.from({length:22},(_,i)=>bar(23+i))]).status,'ok');
assert.equal(observe([...prefix, { ...setup, h: 98 }]).status, 'invalid');
assert.equal(observe([...prefix, { ...setup, c: NaN }]).status, 'invalid');
assert.equal(observe([...prefix, setup, {...setup, c: 99.1}]).status, 'invalid');
assert.equal(observe([], wall).status, 'insufficient');
assert.equal(observe([...prefix,setup], NaN).status, 'invalid');
const guard = createDetector(opts);
for (const b of [...prefix,setup]) guard.push(b,end(b));
assert.equal(guard.current(wall).status, 'invalid');
assert.equal(guard.push(setup,end(setup)).event,null);
assert.throws(() => createDetector({symbol:'',intervalMs:0}),TypeError);

const browser = { self: {} };
vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../ios/Web/bounce21.js'),'utf8'),browser);
const browserResult = browser.self.ReboundBounce21.scan([...prefix,setup,reclaimed], { ...opts, asOf:end(reclaimed) });
assert.deepEqual(JSON.parse(JSON.stringify(browserResult)),observe([...prefix,setup,reclaimed]));
console.log('bounce OK: CommonJS/browser exports, both sides, all transitions, one-shot IDs, expiry, missing/corrupt history, freshness, clock rollback, causality.');
