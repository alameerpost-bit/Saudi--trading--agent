import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { app } from '../server.js';

test('opportunity API validates symbol and requires capital and risk settings', async () => {
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port;
  try {
    const invalidSymbol = await fetch(base + '/api/opportunities/analyze', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ symbol: 'AAPL', riskSettings: { capitalSar: 1000, riskPercent: 1 } })
    });
    assert.equal(invalidSymbol.status, 400);
    assert.equal((await invalidSymbol.json()).error, 'invalid_symbol');

    const invalidRisk = await fetch(base + '/api/opportunities/analyze', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ symbol: '2222', riskSettings: { capitalSar: 1000, riskPercent: 9 } })
    });
    assert.equal(invalidRisk.status, 400);
    assert.equal((await invalidRisk.json()).error, 'invalid_risk_settings');

    if (!process.env.SAHMK_API_KEY) {
      const unavailable = await fetch(base + '/api/opportunities/analyze', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ symbol: '2222', preferences: { style: 'swing' }, riskSettings: { capitalSar: 1000, riskPercent: 1 } })
      });
      assert.equal(unavailable.status, 503);
      const unavailableBody = await unavailable.json();
      assert.ok(['opportunity_analysis_unavailable','historical_data_plan_required'].includes(unavailableBody.error));
      assert.equal(unavailableBody.tradingEnabled, false);
    }
  } finally {
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});
