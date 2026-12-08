import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeTechnicalOpportunity } from '../src/saudi/opportunity-engine.js';
import { assessPaperBar, advancePaperState, createPaperState } from '../src/saudi/paper-forward.js';

const days = ['2027-01-03', '2027-01-04', '2027-01-05'];
const freeze = 'a'.repeat(40);
const captured = Date.parse(days[0] + 'T15:00:00+03:00');
const after = day => Date.parse(day + 'T15:25:00+03:00');
const start = () => createPaperState(days, freeze, Date.parse('2027-01-01T13:00:00Z'));

function liveFixture() {
  const candles = Array.from({ length: 70 }, (_, i) => {
    const close = 20 + i * 0.035 + Math.sin(i * 2.1) * 0.18;
    return { timestamp: new Date(captured - (69 - i) * 86400000).toISOString(),
      open: close - 0.03, high: close + 0.22, low: close - 0.22, close, volume: 150000 };
  });
  const timestamp = new Date(captured).toISOString();
  const advisory = analyzeTechnicalOpportunity({
    symbol: '2222', candles,
    quote: { price: candles.at(-1).close, provider: 'SAHMK', isDelayed: false, sourceTimestamp: timestamp, retrievedAt: timestamp },
    market: { provider: 'SAHMK', isDelayed: false, changePercent: 0.4, timestamp },
    riskSettings: { capitalSar: 1000, riskPercent: 1 }
  }, { nowMs: captured });
  assert.equal(advisory.eligible, true);
  return { ...advisory, provider: 'SAHMK', interval: '1d',
    observedAverageVolume20: 150000, captureEvidence: 'test discardable advisory fixture' };
}

function bar(session, price, overrides = {}) {
  return { session, open: price, high: price + 0.1, low: price - 0.1, close: price,
    volume: 150000, corporateAction: false, priceBasis: 'nominal_unadjusted', evidence: 'fixture',
    ...overrides };
}

test('records the actual advisory output and fills only at the registered next open', () => {
  const candidate = liveFixture();
  const first = { session: days[0], candidates: [candidate], bars: { '2222': bar(days[0], 10) } };
  const pending = advancePaperState(start(), first, after(days[0]));
  assert.equal(pending.position, null);
  assert.equal(pending.pending.stop, candidate.recommendation.stopLoss);
  assert.equal(pending.pending.target, candidate.recommendation.target);
  const opening = candidate.recommendation.entry + 0.01;
  const second = advancePaperState(pending, { session: days[1], bars: { '2222': bar(days[1], opening) } }, after(days[1]));
  assert.equal(second.events[1].entry.price, opening);
  assert.ok(Number.isInteger(second.events[1].entry.shares));
  assert.equal(second.tradingEnabled, false);
});

test('recording is same-day, strictly ordered and idempotent without overwriting a ledger event', () => {
  assert.throws(() => createPaperState(days, freeze, after(days[0])), /strictly future/);
  assert.throws(() => advancePaperState(start(), { session: days[1] }, after(days[1])), /next registered/);
  assert.throws(() => advancePaperState(start(), { session: days[0] }, after(days[1])), /same day/);
  const packet = { session: days[0] };
  const state = advancePaperState(start(), packet, after(days[0]));
  assert.equal(advancePaperState(state, packet, after(days[1])), state);
  assert.throws(() => advancePaperState(state, { ...packet, candidates: [liveFixture()] }, after(days[0])), /cannot be replaced/);
});

test('zero-volume or non-nominal evidence cannot open a paper position', () => {
  const candidate = liveFixture();
  const initial = advancePaperState(start(), { session: days[0], candidates: [candidate] }, after(days[0]));
  assert.deepEqual(assessPaperBar(bar(days[1], 20, { volume: 0 }), days[1]), {
    indicatorUsable: false, executionUsable: false, reason: 'zero_volume_no_verified_trade'
  });
  const adjusted = bar(days[1], 20, { priceBasis: 'split_adjusted' });
  assert.equal(assessPaperBar(adjusted, days[1]).indicatorUsable, true);
  const state = advancePaperState(initial, { session: days[1], bars: { '2222': adjusted } }, after(days[1]));
  assert.equal(state.events[1].entry, null);
  assert.equal(state.events[1].rejectedPriorCandidate, 'nominal_price_not_verified');
});

test('late packets can only be missed sessions; an open position locks outlay instead of inventing an exit', () => {
  const candidate = liveFixture();
  const initial = advancePaperState(start(), { session: days[0], candidates: [candidate] }, after(days[0]));
  const opened = advancePaperState(initial, { session: days[1], bars: {
    '2222': bar(days[1], candidate.recommendation.entry)
  } }, after(days[1]));
  assert.ok(opened.position);
  const missed = advancePaperState(opened, { session: days[2], missed: true }, after('2027-01-06'));
  assert.equal(missed.position, null);
  assert.equal(missed.events[2].exit, null);
  assert.equal(missed.locked[0].outlaySar, opened.position.outlaySar);
  assert.equal(missed.cash, opened.cash);
});

test('stale or synthetic captured advice fails closed', () => {
  const fixture = liveFixture();
  for (const candidate of [{ ...fixture, provider: 'HISTORICAL_REPLAY' },
    { ...fixture, sourceTimestamp: new Date(captured - 61000).toISOString() }, { ...fixture, tradingEnabled: true }]) {
    assert.throws(() => advancePaperState(start(), { session: days[0], candidates: [candidate] }, after(days[0])),
      /frozen daily recommendation/);
  }
});
