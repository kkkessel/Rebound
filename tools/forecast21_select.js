#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { parseArgs } = require('node:util');

const FIELDS = ['o', 'h', 'l', 'c'];
const MODELS = ['flat', 'range', 'drift'];
const SYMBOLS = ['BTCUSDT', 'GRAMUSDT'];
const INTERVALS = { '5m': 300000, '1h': 3600000 };
const PERIODS = {
  development: ['2026-10-15', '2026-11-16'],
  test: ['2026-11-16', '2026-12-02']
};
const HORIZON = 3;
const HISTORY = 160;
const LOOKBACK = 48;

function newScore() {
  return { n: 0, error: [0, 0, 0, 0], intervals: 0, hits: 0, widths: 0 };
}

function newScores() {
  return MODELS.map(() => Array.from({ length: HORIZON }, newScore));
}

function addScore(target, value) {
  target.n += value.n;
  value.error.forEach((error, i) => { target.error[i] += error; });
  target.intervals += value.intervals;
  target.hits += value.hits;
  target.widths += value.widths;
}

function score(target, prediction, actual, lastClose) {
  target.n++;
  FIELDS.forEach((field, i) => {
    target.error[i] += 100 * Math.abs(prediction[field] - actual[field]) / actual[field];
  });
  if (prediction.closeLow == null && prediction.closeHigh == null) return;
  const { closeLow, closeHigh } = prediction;
  if (!Number.isFinite(closeLow) || !Number.isFinite(closeHigh) || closeLow <= 0 || closeLow > closeHigh) {
    throw new Error('Invalid prediction interval at ' + prediction.t);
  }
  target.intervals++;
  if (actual.c >= closeLow && actual.c <= closeHigh) target.hits++;
  target.widths += 100 * (closeHigh - closeLow) / lastClose;
}

function ratio(n, d) {
  return d ? n / d : null;
}

function metrics(score) {
  const { n, error, intervals, hits, widths } = score;
  return {
    candles: n,
    ohlcMapePct: ratio(error.reduce((total, v) => total + v, 0), 4 * n),
    fieldMapePct: Object.fromEntries(FIELDS.map((k, i) => [k, ratio(error[i], n)])),
    intervalsIssued: intervals, hits,
    closeIntervalCoveragePct: ratio(100 * hits, intervals),
    meanIntervalWidthPctOfLastClose: ratio(widths, intervals)
  };
}

function summarize(scores) {
  return Object.fromEntries(MODELS.map((model, m) => {
    const aggregate = newScore();
    scores[m].forEach(step => addScore(aggregate, step));
    return [model, {
      predictions: scores[m][0].n, ...metrics(aggregate),
      thirdCloseMapePct: ratio(scores[m][2].error[3], scores[m][2].n),
      byStep: scores[m].map((s, i) => ({ step: i + 1, ...metrics(s) }))
    }];
  }));
}

function pooled(groups) {
  const result = newScores();
  groups.forEach(g => {
    result.forEach((steps, m) => steps.forEach((s, i) => addScore(s, g.scores[m][i])));
  });
  return summarize(result);
}

function macro(groups) {
  // Equal weights for each contract × interval; counts live in the pooled results.
  const rows = groups.map(g => summarize(g.scores));
  const avg = values => {
    const valid = values.filter(Number.isFinite);
    return ratio(valid.reduce((sum, x) => sum + x, 0), valid.length);
  };
  function avgMetrics(cells) {
    return {
      ohlcMapePct: avg(cells.map(r => r.ohlcMapePct)),
      fieldMapePct: Object.fromEntries(FIELDS.map(k => [k, avg(cells.map(r => r.fieldMapePct[k]))])),
      closeIntervalCoveragePct: avg(cells.map(r => r.closeIntervalCoveragePct)),
      meanIntervalWidthPctOfLastClose: avg(cells.map(r => r.meanIntervalWidthPctOfLastClose))
    };
  }
  return Object.fromEntries(MODELS.map(model => {
    const cells = rows.map(r => r[model]);
    return [model, {
      cellsWithForecasts: cells.filter(cell => cell.predictions > 0).length,
      ...avgMetrics(cells), thirdCloseMapePct: avg(cells.map(r => r.thirdCloseMapePct)),
      byStep: Array.from({ length: HORIZON }, (_, i) =>
        ({ step: i + 1, ...avgMetrics(cells.map(r => r.byStep[i])) }))
    }];
  }));
}

function validOhlc(c) {
  return c && FIELDS.every(f => Number.isFinite(c[f]) && c[f] > 0) &&
    c.h >= Math.max(c.o, c.c) && c.l <= Math.min(c.o, c.c);
}

function readHistory(file, intervalMs) {
  const rows = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!Array.isArray(rows)) throw new Error('Expected Binance kline array in ' + file);
  let previous = -Infinity;
  return rows.map(row => {
    const [t, o, h, l, c, v, end] = row.map(Number);
    const candle = { t, o, h, l, c, v };
    if (!validOhlc(candle) || !Number.isFinite(v) || v < 0 || !Number.isSafeInteger(t) ||
        t <= previous || t % intervalMs !== 0 || end !== t + intervalMs - 1) {
      throw new Error('Invalid or unordered Binance kline at ' + t + ' in ' + file);
    }
    previous = t;
    return candle;
  });
}

function evaluateCell(forecast, data, symbol, interval, start, end) {
  const intervalMs = INTERVALS[interval];
  const file = path.join(data, symbol + '-' + interval + '.json');
  const bars = readHistory(file, intervalMs);
  const byTime = new Map(bars.map((bar, i) => [bar.t, i]));
  const scores = newScores();
  const diag = {
    scheduled: 0, missingTargets: 0, shortHistory: 0, eligible: 0, paired: 0,
    statuses: Object.fromEntries(MODELS.map(m => [m, {}]))
  };
  for (let now = start; now + HORIZON * intervalMs <= end; now += HORIZON * intervalMs) {
    diag.scheduled++;
    const at = byTime.get(now);
    const actual = at === undefined ? [] : bars.slice(at, at + HORIZON);
    if (actual.length !== HORIZON || actual.some((b, i) => b.t !== now + i * intervalMs)) {
      diag.missingTargets++;
      continue;
    }
    if (at < HISTORY) {
      diag.shortHistory++;
      continue;
    }
    diag.eligible++;
    const history = bars.slice(at - HISTORY, at);
    const results = MODELS.map(model => {
      const result = forecast(history, { intervalMs, now, model, symbol, lookback: LOOKBACK });
      if (!result || typeof result.status !== 'string') throw new Error('Missing forecast status');
      const statuses = diag.statuses[model];
      statuses[result.status] = (statuses[result.status] || 0) + 1;
      if (result.status === 'ready' && (!Array.isArray(result.candles) ||
          result.candles.length !== HORIZON || result.candles.some((bar, i) =>
            !validOhlc(bar) || bar.t !== now + i * intervalMs))) {
        throw new Error('Invalid ready forecast for ' + model + '/' + symbol + ' at ' + now);
      }
      return result;
    });
    if (results.some(result => result.status !== 'ready')) continue;
    diag.paired++;
    results.forEach((r, m) => r.candles.forEach((bar, i) =>
      score(scores[m][i], bar, actual[i], history[history.length - 1].c)));
  }
  return { symbol, interval, scores, diagnostics: diag };
}

function main() {
  const { values } = parseArgs({ options: {
    data: { type: 'string' }, out: { type: 'string' }, split: { type: 'string' }
  } });
  if (!values.data || !values.out || !Object.hasOwn(PERIODS, values.split)) {
    throw new Error('Usage: node evaluate.js --data DIR --out DIR --split development|test');
  }
  const { forecast } = require('../ios/Web/forecast21.js');
  const [start, end] = PERIODS[values.split].map(date => Date.parse(date + 'T00:00:00Z'));
  const groups = SYMBOLS.flatMap(symbol => Object.keys(INTERVALS).map(interval =>
    evaluateCell(forecast, values.data, symbol, interval, start, end)));
  const report = {
    split: values.split, targetsFromUTC: new Date(start).toISOString(),
    targetsUntilUTCExclusive: new Date(end).toISOString(), horizonBars: HORIZON, strideBars: HORIZON,
    historyBars: HISTORY, lookback: LOOKBACK, source: 'Binance USD-M futures klines',
    design: 'Each UTC origin is the opening time of the first target. All targets are inside the named split; the input ends on the previous bar. Only origins ready for all models are scored.',
    definitions: {
      ohlcMapePct: 'Mean absolute percentage error using actual price per field, equal weight for each OHLC field and step.',
      closeIntervalCoveragePct: 'Inclusive fraction of target closes inside the issued interval, times 100.',
      meanIntervalWidthPctOfLastClose: 'Mean upper minus lower bound, divided by last known close and multiplied by 100.',
      micro: 'Every paired origin has equal weight. 5m contributes more origins than 1h.',
      macro: 'Each contract/interval cell with a defined metric has equal weight.'
    },
    cells: groups.map(g => ({ symbol: g.symbol, interval: g.interval, diagnostics: g.diagnostics,
      models: summarize(g.scores) })),
    bySymbol: Object.fromEntries(SYMBOLS.map(s => [s, pooled(groups.filter(g => g.symbol === s))])),
    micro: pooled(groups), macro: macro(groups)
  };
  fs.mkdirSync(values.out, { recursive: true });
  const file = path.join(values.out, values.split + '.json');
  const temp = file + '.tmp-' + process.pid;
  fs.writeFileSync(temp, JSON.stringify(report, null, 2) + '\n');
  fs.renameSync(temp, file);
  process.stdout.write(JSON.stringify({ file, pairedOrigins: report.micro.flat.predictions,
    cells: report.cells.map(g => [g.symbol, g.interval, g.diagnostics.paired]),
    macroOhlcMapePct: Object.fromEntries(MODELS.map(m => [m, report.macro[m].ohlcMapePct])) }) + '\n');
}
if (require.main === module) main();
