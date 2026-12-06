import test from 'node:test';
import assert from 'node:assert/strict';
import { backtestSaudiTrendStrategy } from '../src/saudi/backtest.js';

function marketSeries(length = 140, base = 100, trend = 0.08) {
  return Array.from({ length }, (_, i) => {
    const movement = i < 65 ? -0.08 * i : -5.2 + (i - 65) * (trend + 0.27);
    const close = base + movement + Math.sin(i / 4) * 1.8;
    return {
      timestamp: new Date(Date.UTC(2026, 0, 1 + i)).toISOString(),
      open: close - 0.15, high: close + 0.8, low: close - 0.8,
      close, volume: 1000000
    };
  });
}
const fixture = () => ({
  symbol: '2222',
  candles: marketSeries(),
  benchmarkCandles: marketSeries(140, 10000, 0.4),
  capitalSar: 10000, riskPercent: 1,
  commissionPercent: 0.15, slippageBps: 10
});

test('backtest reports strategy, TASI benchmark, alpha, drawdown and transaction costs', () => {
  const result = backtestSaudiTrendStrategy(fixture());
  assert.equal(result.benchmark, 'TASI');
  assert.equal(result.resultType, 'historical_simulation_not_a_forecast');
  assert.ok(Number.isFinite(result.summary.strategyReturnPercent));
  assert.ok(Number.isFinite(result.summary.benchmarkReturnPercent));
  assert.ok(Number.isFinite(result.summary.alphaVsTasiPercentagePoints));
  assert.ok(result.summary.maxDrawdownPercent >= 0);
  assert.ok(result.summary.transactionCostsSar >= 0);
  assert.ok(result.summary.trades > 0, 'fixture should exercise at least one completed trade');
  assert.equal(result.assumptions.entry, 'next_bar_open');
  assert.equal(result.assumptions.intrabarTieBreak, 'stop_first');
});

test('backtest rejects missing TASI comparison, invalid candles and missing cost assumptions', () => {
  const input = fixture();
  assert.throws(() => backtestSaudiTrendStrategy({ ...input, benchmarkCandles: null }), /TASI benchmark/);
  assert.throws(() => backtestSaudiTrendStrategy({ ...input, candles: input.candles.slice(0, 20) }), /60 valid/);
  assert.throws(() => backtestSaudiTrendStrategy({ ...input, commissionPercent: undefined }), /assumptions/);
});

test('backtest includes commission and slippage in reported assumptions and costs', () => {
  const result = backtestSaudiTrendStrategy(fixture());
  assert.equal(result.assumptions.commissionPercentPerSide, 0.15);
  assert.equal(result.assumptions.slippageBpsPerSide, 10);
  assert.ok(result.summary.transactionCostsSar >= 0);
});
