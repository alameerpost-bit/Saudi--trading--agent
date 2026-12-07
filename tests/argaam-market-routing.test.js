import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';

test('Tadawul routes use market 3, reject scoped conflicts and preserve the global catalogue', async t => {
  process.env.ARGAAM_API_KEY = 'test-only';
  process.env.ARGAAM_PRODUCTION_API_KEY = 'test-only';
  delete process.env.SAHMK_API_KEY;
  const { app } = await import('../server.js');
  const nativeFetch = globalThis.fetch;
  const upstream = [];
  let conflict = false;
  t.mock.method(globalThis, 'fetch', async (input, options) => {
    const url = new URL(input);
    if (url.hostname === '127.0.0.1') return nativeFetch(input, options);
    assert.ok(['api-sandbox.argaam.com', 'api.argaam.com'].includes(url.hostname));
    upstream.push(url);
    const data = url.pathname.endsWith('/markets')
      ? [{ marketID: 1 }, { marketID: 3 }, { marketID: 14 }]
      : { marketId: '3', history: [{ marketID: conflict ? 1 : 3 }] };
    return Response.json({ success: true, data });
  });

  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())));
  const base = 'http://127.0.0.1:' + server.address().port;
  const dates = '?from=2026-09-09&to=2026-09-10';
  const routes = [
    ['/companies?marketIds=1', '/companies', 'marketIds'],
    ['/company/2222?marketId=1', '/companies/by-symbol/2222', 'marketId'],
    ['/quote/2222', '/companies/2222/price', 'marketId'],
    ['/quote/2222/intraday', '/companies/2222/price/intraday', 'marketId'],
    ['/quote/2222/history' + dates, '/companies/2222/price/history', 'marketId'],
    ['/market/summary', '/markets/3/data'],
    ['/market/history' + dates, '/markets/3/data/history'],
    ['/fundamentals/2222?period=annual', '/companies/2222/financials', 'marketId']
  ];
  for (const [route, path, queryKey] of routes) {
    const response = await fetch(base + '/api/argaam' + route);
    assert.equal(response.status, 200, route);
    assert.equal((await response.json()).marketId, 3, route);
    const request = upstream.at(-1);
    assert.equal(request.pathname, '/api/v1.1' + path);
    if (queryKey) assert.equal(request.searchParams.get(queryKey), '3');
  }

  const catalogue = await fetch(base + '/api/argaam/markets');
  assert.deepEqual((await catalogue.json()).data.data.map(row => row.marketID), [1, 3, 14]);
  assert.equal(upstream.at(-1).search, '');

  conflict = true;
  const rejected = await fetch(base + '/api/argaam/quote/2222/history' + dates);
  assert.equal(rejected.status, 502);
  assert.equal((await rejected.json()).error, 'argaam_request_failed');

  conflict = false;
  const analysis = await fetch(base + '/api/opportunities/analyze', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ symbol: '2222', riskSettings: { capitalSar: 10000, riskPercent: 1 } })
  });
  assert.equal((await analysis.json()).tradingEnabled, false);
  const production = upstream.slice(-4);
  assert.deepEqual(production.map(url => url.pathname), [
    '/api/v1.1/companies/by-symbol/2222',
    '/api/v1.1/companies/2222/price/intraday',
    '/api/v1.1/markets/3/quote',
    '/api/v1.1/companies/2222/price/history'
  ]);
  for (const [index, url] of production.entries()) {
    assert.equal(url.hostname, 'api.argaam.com');
    if (index !== 2) assert.equal(url.searchParams.get('marketId'), '3');
  }
});
