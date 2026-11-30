import test from 'node:test';
import assert from 'node:assert/strict';
import { buildArgaamFundamentalsRequest } from '../src/saudi/argaam-fundamentals.js';

test('latest Argaam financials use documented year window and Tadawul market', () => {
  const request = buildArgaamFundamentalsRequest();
  assert.equal(request.history, false);
  assert.equal(request.params.get('marketId'), '1');
  assert.equal(request.params.get('period'), 'year');
  assert.equal(request.params.has('year'), false);
  assert.equal(request.params.has('fiscalPeriod'), false);
});

test('historical Argaam financials can target a quarter', () => {
  const request = buildArgaamFundamentalsRequest({ year: '2025', fiscalPeriod: '2' });
  assert.equal(request.history, true);
  assert.equal(request.year, 2025);
  assert.equal(request.fiscalPeriod, 2);
  assert.equal(request.params.get('marketId'), '1');
  assert.equal(request.params.get('period'), 'year');
  assert.equal(request.params.get('year'), '2025');
  assert.equal(request.params.get('fiscalPeriod'), '2');
});

test('historical Argaam financials can target full fiscal year', () => {
  const request = buildArgaamFundamentalsRequest({ year: 2025, fiscalPeriod: 5 });
  assert.equal(request.params.get('fiscalPeriod'), '5');
});

test('rejects fiscal period without year', () => {
  assert.throws(() => buildArgaamFundamentalsRequest({ fiscalPeriod: 5 }), /year is required/);
});

test('rejects unsupported years and fiscal periods', () => {
  assert.throws(() => buildArgaamFundamentalsRequest({ year: '25', fiscalPeriod: 1 }), /four-digit year/);
  assert.throws(() => buildArgaamFundamentalsRequest({ year: 2025, fiscalPeriod: 6 }), /fiscalPeriod must be/);
  assert.throws(() => buildArgaamFundamentalsRequest({ year: 2025, fiscalPeriod: 'annual' }), /fiscalPeriod must be/);
});
