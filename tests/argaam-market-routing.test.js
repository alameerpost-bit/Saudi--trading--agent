import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../server.js', import.meta.url), 'utf8');
const start = source.indexOf('const ARGAAM_TADAWUL_MARKET_ID = 3;');
const end = source.indexOf('function firstFinite', start);
const argaam = source.slice(start, end);

test('Argaam Tadawul routing uses TASI MarketID 3 consistently', () => {
  assert.notEqual(start, -1, 'central Tadawul market ID must be declared');
  assert.ok(argaam.includes("marketIds: String(ARGAAM_TADAWUL_MARKET_ID)"));
  assert.ok(argaam.includes("marketId: String(ARGAAM_TADAWUL_MARKET_ID)"));
  assert.ok(argaam.includes("`/markets/${ARGAAM_TADAWUL_MARKET_ID}/data`"));
  assert.ok(argaam.includes("normalizeArgaamFinancials(data, { symbol, marketId: ARGAAM_TADAWUL_MARKET_ID })"));
  assert.doesNotMatch(argaam, /marketId:\\s*1|marketId:\\s*'1'|marketIds:\\s*'1'|markets\\/1\\/data/);
});

test('Argaam exposes a read-only market catalogue verification route', () => {
  assert.match(argaam, /app\\.get\\('\/api\/argaam\/markets'/);
  assert.match(argaam, /argaamGet\\('\/markets'\\)/);
  assert.doesNotMatch(argaam, /app\\.(post|put|patch|delete)\\(.*argaam/i);
});
