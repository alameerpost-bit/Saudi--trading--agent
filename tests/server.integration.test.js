import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { app } from '../server.js';

test('HTTP API integration: health, skills, validation, security headers, CORS and rate limiting', async () => {
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  const base = `http://127.0.0.1:${address.port}`;
  const headers = { Origin: 'https://alameerpost-bit.github.io' };
  try {
    const health = await fetch(`${base}/api/health`, { headers });
    assert.equal(health.status, 200);
    const healthData = await health.json();
    assert.equal(healthData.tradingEnabled, false);
    assert.equal(healthData.sahmkQuota.blocked, false);

    const quotaStatus = await fetch(`${base}/api/provider/quota`, { headers });
    assert.equal(quotaStatus.status, 200);
    const quotaData = await quotaStatus.json();
    assert.equal(quotaData.provider, 'SAHMK');
    assert.equal(quotaData.blocked, false);
    assert.equal(quotaData.tradingEnabled, false);
    assert.equal(healthData.argaamApiKeyConfigured, Boolean(process.env.ARGAAM_API_KEY));
    assert.equal(healthData.argaamSandboxConfigured, healthData.argaamFundamentalsSandboxConfigured, 'both Argaam products must report the same shared credential state');
    assert.equal(health.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(health.headers.get('x-frame-options'), 'DENY');
    assert.match(health.headers.get('content-security-policy'), /default-src 'none'/);
    assert.equal(health.headers.get('x-permitted-cross-domain-policies'), 'none');
    assert.equal(health.headers.get('cache-control'), 'no-store');
    assert.equal(health.headers.get('access-control-allow-origin'), 'https://alameerpost-bit.github.io');

    const skills = await fetch(`${base}/api/skills`, { headers });
    const registry = await skills.json();
    assert.equal(skills.status, 200);
    assert.equal(registry.skills.length, 11);
    assert.equal(registry.safety.automaticExecution, false);
    assert.ok(registry.skills.every(skill => skill.enabled === false));

    const invalidScreen = await fetch(`${base}/api/skills/screen`, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ companies: 'not-an-array', rules: [] })
    });
    assert.equal(invalidScreen.status, 400);
    assert.equal((await invalidScreen.json()).error, 'invalid_companies');

    // The quote-specific limiter permits 30 requests/minute; request 31 is rejected.
    let last;
    for (let i = 0; i < 31; i++) {
      last = await fetch(`${base}/api/quote/not-a-symbol`, { headers });
      if (i < 30) assert.equal(last.status, 400);
    }
    assert.equal(last.status, 429);
    assert.equal((await last.json()).error, 'rate_limit_exceeded');
    assert.ok(Number(last.headers.get('retry-after')) >= 1);

    // Use a separate client IP because quote and Argaam endpoints intentionally share a limiter.
    const argaamHeaders = { ...headers, 'X-Forwarded-For': '203.0.113.77' };
    // Argaam routes remain read-only and validate Tadawul symbols before provider access.
    const invalidArgaamSymbol = await fetch(`${base}/api/argaam/company/22`, { headers: argaamHeaders });
    assert.equal(invalidArgaamSymbol.status, 400);
    assert.equal((await invalidArgaamSymbol.json()).error, 'invalid_symbol');

    const invalidFundamentalsPeriod = await fetch(`${base}/api/argaam/fundamentals/2222?period=monthly`, { headers: argaamHeaders });
    assert.equal(invalidFundamentalsPeriod.status, 400);
    assert.equal((await invalidFundamentalsPeriod.json()).error, 'invalid_period');

    const invalidTasiHistoryRange = await fetch(`${base}/api/argaam/market/history?from=2026-12-07&to=2026-12-06`, { headers: argaamHeaders });
    assert.equal(invalidTasiHistoryRange.status, 400);
    assert.equal((await invalidTasiHistoryRange.json()).error, 'invalid_date_range');

    // TASI endpoints must fail closed without a configured Sandbox credential.
    if (!process.env.ARGAAM_API_KEY) {
      for (const path of [
        '/api/argaam/market/indicators',
        '/api/argaam/market/history?from=2026-01-01&to=2026-12-06'
      ]) {
        const response = await fetch(`${base}${path}`, { headers: argaamHeaders });
        assert.equal(response.status, 503, `expected fail-closed response for ${path}`);
        assert.equal((await response.json()).status, 503);
      }
    }

    // CI has no provider secret: verify missing shared credentials fail closed without network calls.
    if (!process.env.ARGAAM_API_KEY) {
      for (const path of [
        '/api/argaam/companies',
        '/api/argaam/company/2222',
        '/api/argaam/quote/2222',
        '/api/argaam/fundamentals/2222'
      ]) {
        const response = await fetch(`${base}${path}`, { headers: argaamHeaders });
        assert.equal(response.status, 503, `expected fail-closed response for ${path}`);
        assert.equal((await response.json()).status, 503);
      }
    }

  } finally {
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});
