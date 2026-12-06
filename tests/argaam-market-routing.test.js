import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../server.js', import.meta.url), 'utf8');
const start = source.indexOf('const ARGAAM_TADAWUL_MARKET_ID = 1;');
const end = source.indexOf('function firstFinite', start);
const argaam = source.slice(start, end);

test('Existing nonhistorical routing remains unchanged pending separate verification', () => {
  assert.notEqual(start, -1, 'central Tadawul market ID must be declared');
  assert.ok(argaam.includes("marketIds: String(ARGAAM_TADAWUL_MARKET_ID)"));
  assert.ok(argaam.includes("marketId: String(ARGAAM_TADAWUL_MARKET_ID)"));
  assert.ok(argaam.includes("`/markets/${ARGAAM_TADAWUL_MARKET_ID}/data`"));
  assert.ok(argaam.includes("normalizeArgaamFinancials(data, { symbol, marketId: ARGAAM_TADAWUL_MARKET_ID })"));
  assert.ok(!argaam.includes("marketId: 3"));
  assert.ok(!argaam.includes("marketId: '3'"));
  assert.ok(!argaam.includes("marketIds: '3'"));
  assert.ok(!argaam.includes("/markets/3/data"));
});

test('Argaam exposes a read-only market catalogue verification route', () => {
  assert.ok(argaam.includes("app.get('/api/argaam/markets'"));
  assert.ok(argaam.includes("argaamGet('/markets')"));
  assert.ok(!/app\.(post|put|patch|delete)\([^\n]*argaam/i.test(argaam));
});

test('TASI historical benchmark uses market ID 3 and Argaam index operations', () => {
  assert.ok(argaam.includes('const ARGAAM_HISTORY_MARKET_ID = 3;'));
  assert.ok(argaam.includes("`/markets/${ARGAAM_HISTORY_MARKET_ID}/data/history`"));
  assert.ok(argaam.includes('marketId: ARGAAM_HISTORY_MARKET_ID'));
  assert.ok(argaam.includes("app.get('/api/argaam/market/history'"));
  assert.ok(argaam.includes("benchmark: 'TASI'"));
  assert.ok(!argaam.includes(`/markets/3/data/history`));
  assert.ok(!argaam.includes('/markets/1/indicators'));
});

test('historical stock price requests also use market 3', () => {
  const route = source.slice(source.indexOf("app.get('/api/argaam/quote/:symbol/history'"), source.indexOf("app.get('/api/argaam/market/summary'"));
  assert.ok(route.includes("marketId: String(ARGAAM_HISTORY_MARKET_ID)"));
  assert.ok(route.includes("marketId: ARGAAM_HISTORY_MARKET_ID"));
});
