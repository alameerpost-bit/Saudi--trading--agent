import test from 'node:test';
import assert from 'node:assert/strict';
import { backtestSaudiTrendStrategy } from '../src/saudi/backtest.js';

const startMs = Date.parse('2026-01-01T00:00:00.000Z');
function series(length = 72, base = 20, benchmark = false) {
  return Array.from({ length }, (_, index) => {
    const close = benchmark
      ? base + index * 1.4 + Math.sin(index / 4) * 3
      : base + index * 0.035 + Math.sin(index * 2.1) * 0.18;
    return {
      timestamp: new Date(startMs + index * 86400000).toISOString(),
      open: close - (benchmark ? 0.2 : 0.03),
      high: close + (benchmark ? 2 : 0.22),
      low: close - (benchmark ? 2 : 0.22),
      close,
      volume: benchmark ? 100000000 : 150000
    };
  });
}
const fixture = (overrides = {}) => ({
  symbol: '2222',
  candles: series(),
  benchmarkCandles: series(72, 10000, true),
  capitalSar: 10000,
  riskPercent: 1,
  commissionPercent: 0.15,
  slippageBps: 10,
  ...overrides
});

test('replays the production swing opportunity engine and reports gross/net performance vs TASI', () => {
  const result = backtestSaudiTrendStrategy(fixture());
  assert.equal(result.strategy, 'production_opportunity_engine_swing_replay');
  assert.equal(result.benchmark, 'TASI');
  assert.equal(result.resultType, 'historical_simulation_not_a_forecast');
  assert.ok(result.summary.eligibleSignals > 0, 'fixture should exercise production-engine signals');
  assert.ok(result.summary.trades > 0, 'fixture should exercise at least one simulated trade');
  assert.ok(Number.isFinite(result.summary.grossStrategyReturnPercent));
  assert.ok(Number.isFinite(result.summary.netStrategyReturnPercent));
  assert.ok(Number.isFinite(result.summary.benchmarkReturnPercent));
  assert.ok(Number.isFinite(result.summary.alphaVsTasiPercentagePoints));
  assert.ok(result.summary.maxDrawdownPercent >= 0);
  assert.ok(result.summary.transactionCostsSar > 0);
  assert.equal(result.assumptions.entry, 'next_session_open');
  assert.equal(result.assumptions.signal, 'completed_daily_bar_only');
  assert.equal(result.assumptions.intrabarTieBreak, 'stop_first');
  assert.ok(result.trades.every(trade => trade.entryDate >= result.period.from));
});

test('uses next-session open rather than the signal candle close as the simulated entry', () => {
  const input = fixture();
  const result = backtestSaudiTrendStrategy(input);
  if (result.trades.length) {
    const trade = result.trades[0];
    const entryIndex = input.candles.findIndex(candle => candle.timestamp === trade.entryDate);
    assert.equal(trade.entry, Number(input.candles[entryIndex].open.toFixed(2)));
  }
});

test('rejects missing TASI, misaligned dates, invalid candles and missing cost assumptions', () => {
  const input = fixture();
  assert.throws(() => backtestSaudiTrendStrategy({ ...input, benchmarkCandles: null }), /TASI benchmark/);
  const misaligned = input.benchmarkCandles.map((candle, index) =>
    index === 10 ? { ...candle, timestamp: new Date(Date.parse(candle.timestamp) + 3600000).toISOString() } : candle);
  assert.throws(() => backtestSaudiTrendStrategy({ ...input, benchmarkCandles: misaligned }), /aligned timestamps/);
  assert.throws(() => backtestSaudiTrendStrategy({ ...input, candles: input.candles.slice(0, 20) }), /52 valid/);
  assert.throws(() => backtestSaudiTrendStrategy({ ...input, commissionPercent: undefined }), /assumptions/);
});

test('daily historical replay explicitly rejects unsupported recommendation styles', () => {
  assert.throws(() => backtestSaudiTrendStrategy(fixture({
    preferences: { style: 'scalp', risk: 'balanced', minimumRiskReward: '2', liquidity: 'auto' }
  })), /swing recommendation style/);
});

test('commission and slippage are applied in execution simulation, not to recommendation generation', () => {
  const baseline = backtestSaudiTrendStrategy(fixture({ commissionPercent: 0, slippageBps: 0 }));
  const withCosts = backtestSaudiTrendStrategy(fixture({ commissionPercent: 0.15, slippageBps: 10 }));
  assert.equal(baseline.summary.eligibleSignals, withCosts.summary.eligibleSignals);
  assert.ok(withCosts.summary.transactionCostsSar >= baseline.summary.transactionCostsSar);
  assert.ok(withCosts.summary.netStrategyReturnPercent <= withCosts.summary.grossStrategyReturnPercent);
});

test('decision observer reports eligibility and reasons without changing replay', () => {
  const input = fixture();
  const baseline = backtestSaudiTrendStrategy(input);
  const decisions = [];
  const observed = backtestSaudiTrendStrategy({...input, onDecision: d => decisions.push(d)});
  assert.deepEqual(observed, baseline);
  assert.equal(decisions.filter(d => d.eligible).length, baseline.summary.eligibleSignals);
  assert.ok(decisions.every(d => Array.isArray(d.reasons) && Array.isArray(d.checks)));
  assert.ok(decisions.length <= input.candles.length - 50);
});
