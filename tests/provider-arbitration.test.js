import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeArgaamMarketCandidate, selectMarketSource, verifyMarketSource } from '../src/saudi/provider-arbitration.js';

const nowMs = Date.parse('2026-12-06T10:00:00.000Z');
const candles = Array.from({ length: 60 }, (_, i) => ({ timestamp: new Date(nowMs - (60 - i) * 86400000).toISOString(), open: 10, high: 11, low: 9, close: 10 + i / 100, volume: 100000 }));
function candidate(provider, timestamp = '2026-12-06T09:59:30.000Z') {
  return {
    provider, symbol: '2222', marketId: provider.startsWith('ARGAAM_') ? 3 : undefined,
    quote: { provider, symbol: '2222', price: 25, isDelayed: false, sourceTimestamp: timestamp },
    market: { provider, isDelayed: false, timestamp, changePercent: 0.4 },
    candles
  };
}

test('source arbitration prefers fresh verified Sahm data', () => {
  const result = selectMarketSource({ sahm: candidate('SAHMK'), argaam: candidate('ARGAAM_SANDBOX'), symbol: '2222', nowMs });
  assert.equal(result.provider, 'SAHMK');
  assert.equal(result.selected, result.checks.SAHMK.eligible ? result.selected : null);
});

test('verifyMarketSource rejects a raw Argaam Sandbox candidate without normalization', () => {
  const raw = candidate('ARGAAM_SANDBOX');
  const result = verifyMarketSource(raw, { symbol: '2222', nowMs });
  assert.equal(result.eligible, false);
  assert.ok(result.reasons.includes('argaam_sandbox_not_authoritative_for_live_recommendations'));
});

test('Argaam Sandbox is never selected for live opportunity recommendations', () => {
  const result = selectMarketSource({ sahm: null, argaam: candidate('ARGAAM_SANDBOX'), symbol: '2222', nowMs });
  assert.equal(result.provider, null);
  assert.equal(result.selected, null);
  assert.ok(result.checks.ARGAAM_SANDBOX.reasons.includes('argaam_sandbox_not_authoritative_for_live_recommendations'));
});

test('verified Argaam Production can serve as fallback when Sahm is unavailable', () => {
  const result = selectMarketSource({ sahm: null, argaam: candidate('ARGAAM_PRODUCTION'), symbol: '2222', nowMs });
  assert.equal(result.provider, 'ARGAAM_PRODUCTION');
  assert.equal(result.selected.provider, 'ARGAAM_PRODUCTION');
  assert.equal(result.checks.ARGAAM_PRODUCTION.eligible, true);
});

test('stale Argaam sandbox quote and TASI context are rejected', () => {
  const stale = candidate('ARGAAM_SANDBOX', '2026-11-29T00:00:00.000Z');
  const result = selectMarketSource({ sahm: null, argaam: stale, symbol: '2222', nowMs });
  assert.equal(result.provider, null);
  assert.ok(result.checks.ARGAAM_SANDBOX.reasons.includes('quote_data_stale'));
  assert.ok(result.checks.ARGAAM_SANDBOX.reasons.includes('tasi_data_stale'));
});

test('Argaam payload normalization rejects wrong symbol, market and unknown delay status', () => {
  const normalized = normalizeArgaamMarketCandidate({
    symbol: '2222',
    identity: { data: { stockSymbol: '1180.SE', marketId: 1 } },
    quotePayload: { data: { stockSymbol: '1180.SE', marketId: 1, price: 25, tradingDate: '2026-12-06T09:59:30Z', isDelayed: false } },
    marketPayload: { data: { marketId: 3, timestamp: '2026-12-06T09:59:30Z', changePercent: 0.2, isDelayed: false } },
    candles, retrievedAt: new Date(nowMs).toISOString()
  });
  assert.ok(normalized.reasons.includes('argaam_symbol_identity_mismatch'));
  assert.ok(normalized.reasons.includes('argaam_market_id_mismatch'));
  assert.equal(verifyMarketSource(normalized, { symbol: '2222', nowMs }).eligible, false);
});

test('both quote and TASI timestamps are mandatory and checked independently', () => {
  const item = candidate('ARGAAM_SANDBOX');
  item.market.timestamp = '2026-11-29T00:00:00.000Z';
  const result = verifyMarketSource(item, { symbol: '2222', nowMs });
  assert.ok(result.reasons.includes('tasi_data_stale'));
  assert.equal(result.eligible, false);
});

test('Argaam response envelope timestamp cannot disguise stale underlying quote and TASI rows', () => {
  const normalized = normalizeArgaamMarketCandidate({
    symbol: '2222',
    identity: { timestamp: '2026-12-06T09:59:59Z', data: { symbol: '2222', profile: [{ companyID: 3509, stockSymbol: '2222.SE' }] } },
    quotePayload: { timestamp: '2026-12-06T09:59:59Z', data: { companyId: 3509, marketId: 3, forDate: '2026-11-29T00:00:00', companyPrices: [{ Close: 26.36, ForTime: '2026-11-29T10:02:00' }] } },
    marketPayload: { timestamp: '2026-12-06T09:59:59Z', data: { marketId: 3, data: [{ marketID: 3, tradingDate: '11-29-2026', percentageChange: 0.8623, isOpened: false }] } },
    candles,
    retrievedAt: new Date(nowMs).toISOString()
  });
  assert.equal(Date.parse(normalized.quote.sourceTimestamp), Date.parse('2026-11-29T10:02:00Z'));
  assert.equal(Date.parse(normalized.market.timestamp), Date.parse('2026-11-29T00:00:00Z'));
  assert.ok(normalized.reasons.includes('argaam_quote_delay_status_not_verified_false'));
  assert.ok(normalized.reasons.includes('argaam_tasi_delay_status_not_verified_false'));
  assert.equal(verifyMarketSource(normalized, { symbol: '2222', nowMs }).eligible, false);
});

test('fresh Argaam production accepts market 3 and rejects contradictory row or candidate IDs', () => {
  const timestamp = '2026-12-06T09:59:30Z';
  const input = {
    provider: 'ARGAAM_PRODUCTION', symbol: '2222', candles,
    identity: { data: { stockSymbol: '2222.SE', marketId: 3 } },
    quotePayload: { data: { stockSymbol: '2222', marketId: '3', price: 25, timestamp, isDelayed: false } },
    marketPayload: { data: { marketId: 3, data: [{ marketID: 3, timestamp, percentageChange: 0.2, isDelayed: false }] } }
  };
  const normalized = normalizeArgaamMarketCandidate(input);
  assert.equal(normalized.marketId, 3);
  assert.equal(verifyMarketSource(normalized, { symbol: '2222', nowMs }).eligible, true);

  input.marketPayload.data.data[0].marketID = 1;
  const rejected = normalizeArgaamMarketCandidate(input);
  assert.ok(verifyMarketSource(rejected, { symbol: '2222', nowMs }).reasons.includes('argaam_market_id_mismatch'));
  const wrongQuote = { ...normalized, quote: { ...normalized.quote, marketId: 14 } };
  assert.ok(verifyMarketSource(wrongQuote, { symbol: '2222', nowMs }).reasons.includes('argaam_market_id_mismatch'));
});
