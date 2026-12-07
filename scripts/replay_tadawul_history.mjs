import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { backtestSaudiTrendStrategy } from '../src/saudi/backtest.js';
import { classifyMarket, momentumLiquidity, routeStrategy, signalQuality } from '../src/saudi/research-complementary.js';

const [experiment, ...windows] = process.argv.slice(2);
if (!['smart-exit', 'hybrid'].includes(experiment) || !windows.length ||
    windows.some(window => !/^\d{4}-\d{2}-\d{2},\d{4}-\d{2}-\d{2}$/.test(window))) {
  throw new Error('Usage: node scripts/replay_tadawul_history.mjs <smart-exit|hybrid> YYYY-MM-DD,YYYY-MM-DD [window ...]');
}

const periods = windows.map(window => window.split(','));
if (periods.some(([start, end], i) => start >= end || (i > 0 && start <= periods[i - 1][1]))) {
  throw new Error('Windows must be chronological and disjoint.');
}

const root = fileURLToPath(new URL('../data/historical/', import.meta.url));
const db = new DatabaseSync(resolve(root, 'tadawul-2026-12-06.sqlite'), { readOnly: true });
const manifest = JSON.parse(db.prepare('SELECT report FROM manifest').get().report);
const rows = db.prepare(`
  SELECT session || 'T00:00:00.000Z' AS timestamp, open, high, low, close, volume
  FROM bars WHERE symbol = ? AND session BETWEEN ? AND ? ORDER BY session
`);
const assumptions = {
  capitalSar: 100000, riskPercent: 1, commissionPercent: 0.15, slippageBps: 10, warmupSessions: 50,
  allocation: 'equal independent capital sleeves; each window starts flat',
  feed: 'archived OHLC; positive volume, exact TASI alignment, stable adjustment factor, no reported actions',
  limitations: 'current universe, whole-window quality screen, short evaluation windows, exploratory only'
};
const configs = experiment === 'smart-exit'
  ? [null, 7, 10, 20].flatMap(holdingLimitSessions => ['fixed', 'smart'].map(exitProfile => ({
    name: `${exitProfile}-${holdingLimitSessions ?? 'uncapped'}`, exitProfile, holdingLimitSessions
  })))
  : [
    { name: 'breakout' },
    { name: 'regime', regime: true },
    { name: 'momentum', momentum: true },
    { name: 'quality', quality: true },
    { name: 'hybrid', regime: true, momentum: true, quality: true }
  ].map(config => ({ ...config, exitProfile: 'fixed', holdingLimitSessions: 10, researchStrategy: 'breakout' }));

function loadWindow(window) {
  const audit = JSON.parse(readFileSync(resolve(root, `archive-quality-${window.join('-')}.json`), 'utf8'));
  assert.deepEqual(audit.inputs, manifest.inputs);
  assert.deepEqual(audit.cohort.window, window);
  const { sessions, symbols } = audit.cohort;
  assert.ok(symbols.length > 1 && new Set(symbols).size === symbols.length);
  const benchmark = rows.all('TASI', ...window);
  assert.equal(benchmark.length, sessions);
  assert.ok(benchmark.length >= 52, 'At least 52 complete sessions are needed');
  const stocks = new Map(symbols.map(symbol => {
    assert.match(symbol, /^\d{4,5}$/);
    const candles = rows.all(symbol, ...window);
    assert.equal(candles.length, sessions);
    assert.ok(candles.every((bar, index) => bar.timestamp === benchmark[index].timestamp && bar.volume > 0));
    return [symbol, candles];
  }));
  return { benchmark, stocks };
}

function evaluate(benchmark, stocks, config) {
  const start = assumptions.warmupSessions;
  const dates = new Map(benchmark.map((bar, index) => [bar.timestamp, index]));
  const routes = config.regime ? new Map(benchmark.slice(start - 1).map((bar, offset) =>
    [bar.timestamp, routeStrategy(classifyMarket(benchmark, start - 1 + offset))])) : null;
  const results = [...stocks].map(([symbol, candles]) => backtestSaudiTrendStrategy({
    symbol, candles, benchmarkCandles: benchmark,
    capitalSar: assumptions.capitalSar / stocks.size,
    riskPercent: assumptions.riskPercent,
    commissionPercent: assumptions.commissionPercent,
    slippageBps: assumptions.slippageBps,
    evaluationStartIndex: start,
    exitProfile: config.exitProfile,
    holdingLimitSessions: config.holdingLimitSessions,
    researchStrategy: config.researchStrategy,
    historicalRoute: routes ? date => routes.get(date) : null,
    historicalScreen: config.momentum ? (_symbol, date) => momentumLiquidity(candles, benchmark, dates.get(date)).pass : null,
    historicalQuality: config.quality ? (_symbol, index, recommendation) => signalQuality(candles, index, recommendation).pass : null
  }));
  const entries = new Map(results.flatMap(result => result.trades.map(trade =>
    [`${result.symbol}:${trade.entryDate}`, trade])));
  const trades = [...entries.values()];
  const durations = trades.map(trade => dates.get(trade.exitDate) - dates.get(trade.entryDate) + 1);
  assert.ok(durations.every(days => days >= 1 && (config.holdingLimitSessions === null || days <= config.holdingLimitSessions)));
  const curve = benchmark.slice(start).map((_, index) =>
    results.reduce((equity, result) => equity + result.equityCurve[index].equitySar, 0));
  let peak = assumptions.capitalSar;
  let drawdown = 0;
  for (const equity of curve) {
    peak = Math.max(peak, equity);
    drawdown = Math.max(drawdown, (peak - equity) / peak * 100);
  }
  const gains = trades.reduce((sum, trade) => sum + Math.max(0, trade.pnlSar), 0);
  const losses = trades.reduce((sum, trade) => sum + Math.max(0, -trade.pnlSar), 0);
  return { entries, metrics: {
    config: config.name,
    trades: trades.length,
    trailingActivations: results.reduce((sum, result) => sum + (result.summary.trailingActivations ?? 0), 0),
    trailingExits: trades.filter(trade => trade.exitReason === 'trailing_stop').length,
    timeLimitExits: trades.filter(trade => trade.exitReason === 'time_limit').length,
    avgHold: durations.length ? durations.reduce((a, b) => a + b, 0) / durations.length : null,
    netReturnPct: (curve.at(-1) / assumptions.capitalSar - 1) * 100,
    maxDrawdownPct: drawdown,
    profitFactor: losses > 0 ? gains / losses : null,
    costsSar: results.reduce((sum, result) => sum + result.summary.transactionCostsSar, 0)
  } };
}

function compareEntries(results) {
  return ['uncapped', 7, 10, 20].map(limit => {
    const fixed = results.get('fixed-' + limit).entries;
    const smart = results.get('smart-' + limit).entries;
    const paired = [...fixed].filter(([key]) => smart.has(key));
    return {
      holdingLimit: limit, sharedEntries: paired.length, fixedOnlyEntries: fixed.size - paired.length,
      smartOnlyEntries: smart.size - paired.length,
      sharedEntriesWithDifferentExit: paired.filter(([key, value]) => {
        const other = smart.get(key);
        return value.exitDate !== other.exitDate || value.exit !== other.exit || value.exitReason !== other.exitReason;
      }).length
    };
  });
}

const report = {
  experiment, inputs: manifest.inputs, assumptions, configs,
  windows: periods.map(window => {
    const { benchmark, stocks } = loadWindow(window);
    const index = assumptions.warmupSessions;
    const results = new Map(configs.map(config => [config.name, evaluate(benchmark, stocks, config)]));
    return {
      window, evaluatedFrom: benchmark[index].timestamp.slice(0, 10), evaluatedSessions: benchmark.length - index,
      symbols: stocks.size,
      benchmarkReturnPct: (benchmark.at(-1).close / benchmark[index].open - 1) * 100,
      metrics: [...results.values()].map(result => result.metrics),
      ...(experiment === 'smart-exit' ? { pairedEntries: compareEntries(results) } : {})
    };
  })
};
db.close();
writeFileSync(resolve(root, `${experiment}-validation.json`), JSON.stringify(report, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
console.log(JSON.stringify(report, null, 2));
