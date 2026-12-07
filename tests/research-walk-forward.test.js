import test from 'node:test';
import assert from 'node:assert/strict';
import { appendSession, evaluatePolicies, replayCashPortfolio, scanFold } from '../src/saudi/research-walk-forward.js';

test('warmup starts again after the affected session without changing prior candles', () => {
  const history = [];
  const prior = { close: 12 };
  for (let i = 0; i < 80; i++) appendSession(history, prior);
  assert.equal(history.length, 51);
  appendSession(history, null);
  appendSession(history, { close: 13 });
  assert.deepEqual(history, [{ close: 13 }]);
  assert.deepEqual(prior, { close: 12 });
});

test('each technical ablation relaxes only that filter and preserves liquidity and geometry', () => {
  const all = { geometry: true, liquidity: true, trend: true, momentum: true, market_context: true, volume: true };
  for (const name of ['trend', 'momentum', 'market_context', 'volume']) {
    const chosen = evaluatePolicies({ ...all, [name]: false }, true);
    assert.equal(chosen.strict, false);
    assert.equal(chosen.weighted, true);
    assert.equal(chosen['without_' + name], true);
    assert.equal(Object.entries(chosen).filter(([key, pass]) => key.startsWith('without_') && pass).length, 1);
    assert.ok(Object.values(evaluatePolicies({ ...all, liquidity: false }, true)).every(pass => !pass));
    assert.ok(Object.values(evaluatePolicies({ ...all, geometry: false }, true)).every(pass => !pass));
  }
  assert.equal(evaluatePolicies({ ...all, volume: false }, true).production, true);
});

const time = i => `2023-01-0${i + 1}T00:00:00Z`;
const benchmark = Array.from({ length: 3 }, (_, i) => ({ timestamp: time(i) }));
const signal = { symbol: '2222', signalPrice: 20, stop: 18, target: 24, averageVolume: 10_000 };
const day = (...signals) => new Map([['strict', signals]]);

test('cash replay uses whole shares, next executable open and adverse costs with one shared balance', () => {
  const feed = { '2222': [[20, 25, 19, 22, 2000], [20, 20, 20, 20, 2000], [20, 20, 20, 20, 2000]] };
  const result = replayCashPortfolio(benchmark, feed, 0, 3, [day(signal), day(), day()], 'strict');
  assert.equal(result.entries, 1);
  assert.equal(result.closedTrades, 1);
  const expected = 4 * (24 * 0.999 * 0.9985 - 20 * 1.001 * 1.0015);
  assert.ok(Math.abs(result.closedNetPnlSar - expected) < 1e-10);
  const unaffordable = replayCashPortfolio(benchmark, feed, 0, 3, [day({ ...signal, stop: 5 }), day(), day()], 'strict');
  assert.equal(unaffordable.entries, 0);
  assert.equal(unaffordable.sizeRejected, 1);
});

test('replay cancels a missing entry and withholds return for an unresolved open position', () => {
  const feed = { '2222': [[20, 21, 19, 20, 2000], ['reported_split'], [20, 20, 20, 20, 2000]] };
  const result = replayCashPortfolio(benchmark, feed, 0, 3, [day(signal), day(signal), day()], 'strict');
  assert.equal(result.entries, 1);
  assert.equal(result.unresolved, 1);
  assert.equal(result.closedTrades, 0);
  assert.equal(result.netReturnPct, null);
  assert.equal(result.maxDrawdownPct, null);
  const missed = replayCashPortfolio(benchmark, feed, 0, 3, [day(), day(signal), day()], 'strict');
  assert.equal(missed.entries, 0);
  assert.equal(missed.gapRejected, 1);
});

test('a change on execution day does not alter a candidate generated from completed sessions', () => {
  const index = Array.from({ length: 51 }, (_, i) => ({
    timestamp: new Date(Date.UTC(2023, 0, i + 1)).toISOString(), close: 1000 + i
  }));
  const stocks = { '2222': index.map((_, i) => {
    const close = 20 + i / 10;
    return [close - 0.1, close + 0.2, close - 0.2, close, 100000];
  }) };
  const before = scanFold({ stocks }, index, 50, 51);
  assert.equal(before.diagnostic.technicalPopulation, 1);
  stocks['2222'][50] = ['missing_bar_inside_series'];
  assert.deepEqual(scanFold({ stocks }, index, 50, 51), before);
});
