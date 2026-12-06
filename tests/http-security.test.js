import test from 'node:test';
import assert from 'node:assert/strict';
import { createFixedWindowRateLimiter, normalizeSahmkBaseUrl, safeProviderMessage } from '../src/saudi/http-security.js';
import { createDailyQuotaGuard } from '../src/saudi/provider-quota.js';

test('Sahm base URL accepts only official HTTPS hosts and API path', () => {
  assert.equal(normalizeSahmkBaseUrl('https://api.sahmk.sa/api/v1/'), 'https://api.sahmk.sa/api/v1');
  assert.equal(normalizeSahmkBaseUrl('https://www.sahmk.sa/api/v1'), 'https://www.sahmk.sa/api/v1');
});
test('Sahm base URL rejects lookalike hosts, HTTP and credential forwarding', () => {
  for (const value of [
    'http://api.sahmk.sa/api/v1',
    'https://api.sahmk.sa.attacker.example/api/v1',
    'https://user:pass@api.sahmk.sa/api/v1',
    'https://api.sahmk.sa/other',
    'https://api.sahmk.sa/api/v1?redirect=https://attacker.example'
  ]) assert.throws(() => normalizeSahmkBaseUrl(value), /official Sahm/);
});
test('provider errors are sanitized and timeout remains identifiable', () => {
  assert.equal(safeProviderMessage(new Error('secret response body'), 'Argaam'), 'Argaam data is temporarily unavailable.');
  const timeout = new Error('internal'); timeout.cause = { name: 'TimeoutError' };
  assert.equal(safeProviderMessage(timeout, 'Argaam'), 'Argaam request timed out.');
});

test('fixed-window limiter blocks requests above the configured threshold', () => {
  const limiter = createFixedWindowRateLimiter({ windowMs: 10000, max: 1, maxKeys: 100 });
  const makeResponse = () => ({
    headers: {}, statusCode: 200, payload: null,
    set(name, value) { this.headers[name] = value; return this; },
    status(code) { this.statusCode = code; return this; },
    json(value) { this.payload = value; return this; }
  });
  const req = { ip: '192.0.2.10', socket: { remoteAddress: '127.0.0.1' } };
  let nextCalls = 0;
  const first = makeResponse();
  limiter(req, first, () => { nextCalls += 1; });
  const second = makeResponse();
  limiter(req, second, () => { nextCalls += 1; });
  assert.equal(nextCalls, 1);
  assert.equal(second.statusCode, 429);
  assert.equal(second.payload.error, 'rate_limit_exceeded');
  assert.equal(second.headers['Retry-After'] > 0, true);
});


test('Sahm daily quota exhaustion uses a full cooldown and requires a successful recovery probe', () => {
  let now = Date.parse('2026-12-06T08:00:00.000Z');
  const guard = createDailyQuotaGuard({ clock: () => now });
  const blocked = guard.recordResponse({
    status: 403,
    body: { message: 'Daily API request limit exceeded' }
  });
  assert.equal(blocked.blocked, true);
  assert.equal(blocked.reason, 'daily_quota_exhausted');
  assert.equal(blocked.retryAt, '2026-12-07T08:00:00.000Z');
  assert.equal(guard.getStatus().blocked, true);

  const successfulHttpErrorPayload = createDailyQuotaGuard({ clock: () => now });
  assert.equal(successfulHttpErrorPayload.recordResponse({
    status: 200, body: "You've reached your API limit for today."
  }).reason, 'daily_quota_exhausted');

  now = Date.parse('2026-12-07T08:00:00.000Z');
  const recovery = guard.getStatus();
  assert.equal(recovery.blocked, false);
  assert.equal(recovery.recoveryProbeRequired, true);
  const stillRequiresProbe = guard.recordResponse({ status: 502, body: 'Temporary upstream error' });
  assert.equal(stillRequiresProbe.recoveryProbeRequired, true);
  const recovered = guard.recordResponse({ status: 200, body: { timestamp: '2026-12-07T08:00:01Z' } });
  assert.equal(recovered.blocked, false);
  assert.equal(recovered.recoveryProbeRequired, false);
});
test('Sahm generic HTTP 429 honors Retry-After without classifying it as daily quota', () => {
  let now = Date.parse('2026-12-06T08:00:00.000Z');
  const guard = createDailyQuotaGuard({ clock: () => now });
  const status = guard.recordResponse({ status: 429, body: 'Too many requests', retryAfter: '120' });
  assert.equal(status.blocked, true);
  assert.equal(status.reason, 'provider_rate_limited');
  assert.equal(status.retryAt, '2026-12-06T08:02:00.000Z');
  now += 120001;
  assert.equal(guard.getStatus().blocked, false);
});

test('Sahm plan restriction is not mistaken for daily quota exhaustion', () => {
  const guard = createDailyQuotaGuard({ clock: () => Date.parse('2026-12-06T08:00:00.000Z') });
  const status = guard.recordResponse({ status: 403, body: 'Historical data is not included in your plan.' });
  assert.equal(status.blocked, false);
});
