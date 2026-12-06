import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeTechnicalOpportunity } from '../src/saudi/opportunity-engine.js';

const nowMs = Date.parse('2026-12-06T07:00:00.000Z');
function fixture(overrides = {}) {
  const candles = Array.from({ length: 70 }, (_, index) => {
    const close = 20 + index * 0.035 + Math.sin(index * 2.1) * 0.18;
    return {
      timestamp: new Date(nowMs - (69 - index) * 86400000).toISOString(),
      open: close - 0.03, high: close + 0.22, low: close - 0.22,
      close, volume: 150000
    };
  });
  const last = candles.at(-1);
  return {
    symbol: '2222',
    quote: {
      provider: 'SAHMK', price: last.close, isDelayed: false,
      sourceTimestamp: new Date(nowMs).toISOString(),
      retrievedAt: new Date(nowMs).toISOString()
    },
    market: {
      provider: 'SAHMK', isDelayed: false, changePercent: 0.4,
      timestamp: new Date(nowMs).toISOString()
    },
    candles,
    preferences: { style: 'swing', risk: 'balanced', minimumRiskReward: '2', liquidity: 'auto' },
    riskSettings: { capitalSar: 10000, riskPercent: 1 },
    ...overrides
  };
}

test('produces a user-approval candidate from fresh verified market data without broker costs', () => {
  const result = analyzeTechnicalOpportunity(fixture(), { nowMs });
  assert.equal(result.tradingEnabled, false);
  assert.equal(result.userApprovalRequired, true);
  assert.equal(result.resultType, 'advisory_analysis_only_no_order');
  assert.equal(result.status, 'CANDIDATE_REQUIRES_USER_APPROVAL');
  assert.equal(result.eligible, true);
  assert.equal(result.recommendation.side, 'BUY_CANDIDATE');
  assert.ok(result.recommendation.target > result.recommendation.entry);
  assert.ok(result.recommendation.entry > result.recommendation.stopLoss);
  assert.ok(result.recommendation.riskReward >= 2);
  assert.ok(result.recommendation.quantity > 0);
  assert.ok(result.recommendation.estimatedRiskSar <= 100);
});

test('delayed, stale, or unknown quote data blocks all recommendations', () => {
  for (const quote of [
    { ...fixture().quote, isDelayed: true },
    { ...fixture().quote, sourceTimestamp: new Date(nowMs - 120000).toISOString() },
    { ...fixture().quote, isDelayed: null }
  ]) {
    const result = analyzeTechnicalOpportunity(fixture({ quote }), { nowMs });
    assert.equal(result.eligible, false);
    assert.equal(result.recommendation, undefined);
    assert.equal(result.status, 'BLOCKED');
  }
});

test('missing or delayed TASI context and insufficient candles fail closed', () => {
  const base = fixture();
  for (const input of [
    fixture({ market: null }),
    fixture({ market: { ...base.market, isDelayed: true } }),
    fixture({ candles: base.candles.slice(-20) })
  ]) {
    const result = analyzeTechnicalOpportunity(input, { nowMs });
    assert.equal(result.eligible, false);
    assert.equal(result.status, 'BLOCKED');
  }
});

test('investment style requires fundamentals explicitly approved for automated scoring', () => {
  const input = fixture({ preferences: { ...fixture().preferences, style: 'invest' } });
  const result = analyzeTechnicalOpportunity(input, { nowMs });
  assert.ok(result.reasons.includes('verified_fundamentals_required_for_investment_style'));
  assert.equal(result.eligible, false);
});

test('broker commission and slippage inputs cannot change recommendation pricing or position sizing', () => {
  const baseline = analyzeTechnicalOpportunity(fixture(), { nowMs });
  const withLegacyCosts = analyzeTechnicalOpportunity(fixture({ transactionCosts: { commissionPercent: 2, slippageBps: 500 } }), { nowMs });
  assert.equal(baseline.eligible, withLegacyCosts.eligible);
  assert.deepEqual(baseline.recommendation, withLegacyCosts.recommendation);
  assert.equal(baseline.costAssumptions, undefined);
});

test('invalid user preferences and symbols are rejected rather than silently normalized', () => {
  assert.throws(() => analyzeTechnicalOpportunity(fixture({ symbol: 'AAPL' }), { nowMs }), /Tadawul symbol/);
  assert.throws(() => analyzeTechnicalOpportunity(fixture({
    preferences: { ...fixture().preferences, risk: 'reckless' }
  }), { nowMs }), /preference/);
});

test('higher liquidity and risk-reward preferences tighten eligibility', () => {
  const input = fixture({ preferences: { style: 'swing', risk: 'conservative', minimumRiskReward: '3', liquidity: 'high' } });
  const result = analyzeTechnicalOpportunity(input, { nowMs });
  assert.equal(result.eligible, false);
  assert.ok(result.reasons.length > 0);
});

test('all-timeframe and investment modes remain blocked until their data requirements exist', () => {
  const all = analyzeTechnicalOpportunity(fixture({
    preferences: { ...fixture().preferences, style: 'all' }
  }), { nowMs });
  assert.ok(all.reasons.includes('multi_timeframe_analysis_not_implemented'));
  const incompleteFundamentals = analyzeTechnicalOpportunity(fixture({
    preferences: { ...fixture().preferences, style: 'invest' },
    fundamentals: { usableForAutomatedFundamentalScoring: true, metrics: { revenueGrowthYoY: 5 } }
  }), { nowMs });
  assert.ok(incompleteFundamentals.reasons.includes('complete_verified_fundamental_metrics_required'));
});
