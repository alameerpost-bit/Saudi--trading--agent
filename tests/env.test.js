import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanEnvKey } from '../src/saudi/env.js';

test('cleanEnvKey preserves an ordinary API key', () => {
  assert.equal(cleanEnvKey('abc123-token'), 'abc123-token');
});

test('cleanEnvKey trims surrounding whitespace and newlines', () => {
  assert.equal(cleanEnvKey('  \\n  abc123-token  \\r\\n '), 'abc123-token');
});

test('cleanEnvKey removes matching wrapping quotes', () => {
  assert.equal(cleanEnvKey('"abc123-token"'), 'abc123-token');
  assert.equal(cleanEnvKey("'abc123-token'"), 'abc123-token');
});

test('cleanEnvKey returns undefined for empty values', () => {
  assert.equal(cleanEnvKey('  \\n  '), undefined);
  assert.equal(cleanEnvKey(null), undefined);
  assert.equal(cleanEnvKey(undefined), undefined);
});
