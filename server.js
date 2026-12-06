import express from 'express';
import cors from 'cors';
import 'dotenv/config';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { screenTadawulCompanies } from './src/saudi/screener.js';
import { analyzeTechnicalOpportunity } from './src/saudi/opportunity-engine.js';
import { normalizeArgaamFinancials } from './src/saudi/argaam-fundamentals.js';
import { createFixedWindowRateLimiter, normalizeSahmkBaseUrl, safeProviderMessage } from './src/saudi/http-security.js';
import { sahmkQuotaGuard } from './src/saudi/provider-quota.js';
import { normalizeArgaamMarketCandidate, selectMarketSource } from './src/saudi/provider-arbitration.js';
import { cleanEnvKey } from './src/saudi/env.js';

const app = express();
const PORT = process.env.PORT || 3000;
const API_KEY = cleanEnvKey(process.env.SAHMK_API_KEY);
const ARGAAM_API_KEY = cleanEnvKey(process.env.ARGAAM_API_KEY); // Shared read-only credential for both Argaam Sandbox products
const ARGAAM_BASE = 'https://api-sandbox.argaam.com/api/v1.1';
const ARGAAM_PRODUCTION_API_KEY = cleanEnvKey(process.env.ARGAAM_PRODUCTION_API_KEY);
const ARGAAM_PRODUCTION_BASE = 'https://api.argaam.com/api/v1.1';
const ALLOWED_ORIGIN = process.env.ALLOWED_ORIGIN;
const BASE = normalizeSahmkBaseUrl(process.env.SAHMK_BASE_URL);
const SKILL_REGISTRY = JSON.parse(readFileSync(new URL('./skills/registry.json', import.meta.url), 'utf8'));

const allowedOrigins = new Set([
  'https://alameerpost-bit.github.io',
  'https://saudi-trading-agent-v2-preview.onrender.com',
  ...(ALLOWED_ORIGIN || '').split(',').map(s => s.trim()).filter(Boolean)
]);
app.use(cors({ origin(origin, callback) {
  // Public, read-only market endpoints: allow the published app and configured origins.
  if (!origin || allowedOrigins.has(origin)) return callback(null, true);
  return callback(null, false);
} }));
app.set('trust proxy', 1); // Trust only Render's single reverse proxy for client IP/HTTPS metadata.
app.use((req, res, next) => {
  res.set({
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
    'Cross-Origin-Resource-Policy': 'same-site',
    'X-Permitted-Cross-Domain-Policies': 'none',
    'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'self'; manifest-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"
  });
  if (req.secure) res.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  next();
});
app.use(express.json({ limit: '256kb' }));

// Serve the browser application from the same Render origin as its read-only API.
// Keep this allowlist explicit: do not expose source, tests, secrets, or repository files.
const PUBLIC_DIR = resolve(fileURLToPath(new URL('.', import.meta.url)));
const publicAssets = {
  '/styles.css': 'styles.css',
  '/app.js': 'app.js',
  '/manifest.webmanifest': 'manifest.webmanifest',
  '/icon.svg': 'icon.svg'
};
app.get('/', (_req, res) => {
  res.set('Cache-Control', 'no-cache');
  res.sendFile(resolve(PUBLIC_DIR, 'index.html'));
});
app.get('/index.html', (_req, res) => {
  res.set('Cache-Control', 'no-cache');
  res.sendFile(resolve(PUBLIC_DIR, 'index.html'));
});
for (const [route, filename] of Object.entries(publicAssets)) {
  app.get(route, (_req, res) => {
    res.set('Cache-Control', 'public, max-age=300');
    res.sendFile(resolve(PUBLIC_DIR, filename));
  });
}
app.use('/api', createFixedWindowRateLimiter({ windowMs: 15 * 60 * 1000, max: 180 }));
app.use(['/api/market', '/api/quote', '/api/history', '/api/argaam'], createFixedWindowRateLimiter({ windowMs: 60 * 1000, max: 30 }));
app.use('/api', (_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });

app.get('/api/skills', (_req, res) => res.json({ ...SKILL_REGISTRY, retrievedAt: new Date().toISOString() }));

app.post('/api/skills/screen', (req, res) => {
  const { companies, rules, rank, missing, maxAgeDays } = req.body || {};
  if (!Array.isArray(companies) || companies.length > 500) {
    return res.status(400).json({ error: 'invalid_companies', message: 'Provide an array of up to 500 company records.' });
  }
  if (!Array.isArray(rules) || rules.length === 0 || rules.length > 30) {
    return res.status(400).json({ error: 'invalid_rules', message: 'Provide between 1 and 30 screening rules.' });
  }
  if (rank !== undefined && (!Array.isArray(rank) || rank.length > 10)) {
    return res.status(400).json({ error: 'invalid_rank', message: 'Rank must contain no more than 10 metrics.' });
  }
  try {
    const result = screenTadawulCompanies(companies, { rules, rank, missing, maxAgeDays });
    res.json(result);
  } catch (error) {
    res.status(400).json({ error: 'invalid_screen_request', message: error.message });
  }
});

app.get('/api/health', (_req, res) => res.json({
  sahmkQuota: sahmkQuotaGuard.getStatus(),
  ok: true,
  provider: 'SAHMK',
  apiKeyConfigured: Boolean(API_KEY),
  argaamApiKeyConfigured: Boolean(ARGAAM_API_KEY),
  // Compatibility flags: both products intentionally share the same application credential.
  argaamSandboxConfigured: Boolean(ARGAAM_API_KEY),
  argaamFundamentalsSandboxConfigured: Boolean(ARGAAM_API_KEY),
  argaamMarketDataProductionConfigured: Boolean(ARGAAM_PRODUCTION_API_KEY),
  argaamMarketDataProductionBase: ARGAAM_PRODUCTION_API_KEY ? 'https://api.argaam.com' : null,
  tradingEnabled: false,
  serverTime: new Date().toISOString()
}));

let sahmkRequestQueue = Promise.resolve();

async function performProviderGet(path) {
  if (!API_KEY) {
    const error = new Error('SAHMK_API_KEY is not configured on the server.');
    error.status = 503;
    throw error;
  }
  let response;
  try {
    response = await fetch(`${BASE}${path}`, {
      headers: { 'X-API-Key': API_KEY, 'Accept': 'application/json' },
      signal: AbortSignal.timeout(15000)
    });
  } catch (cause) {
    const error = new Error(cause?.name === 'TimeoutError'
      ? 'SAHMK request timed out after 15 seconds.'
      : 'Could not connect to the SAHMK API host.');
    error.cause = cause;
    throw error;
  }
  const body = await response.text();
  let parsed;
  try { parsed = body ? JSON.parse(body) : {}; } catch { parsed = null; }
  const quota = sahmkQuotaGuard.recordResponse({
    status: response.status,
    body: parsed ?? body,
    retryAfter: response.headers.get('retry-after')
  });
  if (quota.blocked) {
    const error = new Error('SAHMK provider quota or rate limit reached.');
    error.status = 429;
    error.code = quota.reason;
    error.retryAt = quota.retryAt;
    throw error;
  }
  if (!response.ok) {
    const error = new Error(`SAHMK returned HTTP ${response.status}`);
    error.status = response.status;
    throw error;
  }
  if (parsed === null) throw new Error('SAHMK response was not valid JSON.');
  return parsed;
}

// Serialize all Sahm requests. If one response exhausts the quota, queued
// requests are rejected locally instead of continuing to consume the quota.
function providerGet(path) {
  const request = sahmkRequestQueue.then(() => {
    const quota = sahmkQuotaGuard.getStatus();
    if (quota.blocked) {
      const error = new Error('SAHMK request blocked by provider quota guard.');
      error.status = 429;
      error.code = quota.reason;
      error.retryAt = quota.retryAt;
      throw error;
    }
    if (quota.recoveryProbeRequired && path !== '/market/summary/?index=TASI') {
      const error = new Error('A single SAHMK health probe is required before normal requests resume.');
      error.status = 503;
      error.code = 'quota_recovery_probe_required';
      throw error;
    }
    return performProviderGet(path);
  });
  sahmkRequestQueue = request.catch(() => undefined);
  return request;
}

function sahmkQuotaPayload(error = null) {
  const status = sahmkQuotaGuard.getStatus();
  return {
    error: status.reason || error?.code || 'sahmk_rate_limited',
    provider: 'SAHMK',
    providerStatus: error?.status || null,
    retryAt: status.retryAt || error?.retryAt || null,
    retryAfterSeconds: status.blocked ? Math.max(1, Math.ceil(status.remainingMs / 1000)) : null,
    recoveryProbeRequired: status.recoveryProbeRequired,
    message: status.reason === 'daily_quota_exhausted'
      ? 'تم استنفاد الحصة اليومية لمزود سهمك. أوقف النظام الطلبات لمدة 24 ساعة من وقت الرصد، ثم يسمح بفحص صحي واحد قبل استئناف التحديث.'
      : 'تم إيقاف طلبات سهمك مؤقتاً بسبب حد الطلبات. سيعيد النظام المحاولة بعد انتهاء فترة الانتظار.',
    tradingEnabled: false
  };
}

function sendSahmkError(res, error, fallbackError) {
  if (error?.code === 'daily_quota_exhausted' || error?.code === 'provider_rate_limited' ||
      sahmkQuotaGuard.getStatus().blocked) {
    const payload = sahmkQuotaPayload(error);
    res.set('Retry-After', String(payload.retryAfterSeconds || 60));
    return res.status(429).json(payload);
  }
  const status = error.status === 503 ? 503 : error.status === 403 ? 403 : 502;
  return res.status(status).json({
    error: fallbackError,
    providerStatus: error.status || null,
    message: safeProviderMessage(error, 'SAHMK'),
    tradingEnabled: false
  });
}

app.get('/api/provider/quota', (_req, res) => res.json({ provider: 'SAHMK', ...sahmkQuotaGuard.getStatus(), tradingEnabled: false }));

app.get('/api/health/provider', async (_req, res) => {
  const quota = sahmkQuotaGuard.getStatus();
  if (quota.blocked) return res.status(429).json(sahmkQuotaPayload());
  try {
    const data = await providerGet('/market/summary/?index=TASI');
    res.json({
      ok: true,
      provider: 'SAHMK',
      authenticated: true,
      providerTimestamp: data.timestamp || null,
      isDelayed: typeof data.is_delayed === 'boolean' ? data.is_delayed : null,
      retrievedAt: new Date().toISOString(),
      tradingEnabled: false
    });
  } catch (error) {
    if (error?.code === 'daily_quota_exhausted' || error?.code === 'provider_rate_limited') return res.status(429).json({ ok: false, ...sahmkQuotaPayload(error) });
    res.status(error.status === 503 ? 503 : 502).json({
      ok: false,
      provider: 'SAHMK',
      authenticated: false,
      providerStatus: error.status || null,
      message: safeProviderMessage(error, 'SAHMK'),
      tradingEnabled: false
    });
  }
});

app.get('/api/market/summary', async (_req, res) => {
  try {
    const data = await providerGet('/market/summary/?index=TASI');
    res.json({ provider: 'SAHMK', retrievedAt: new Date().toISOString(), data });
  } catch (error) {
    sendSahmkError(res, error, 'market_data_unavailable');
  }
});

app.get('/api/quote/:symbol', async (req, res) => {
  const symbol = String(req.params.symbol || '').trim();
  if (!/^\d{4,5}$/.test(symbol)) return res.status(400).json({ error: 'invalid_symbol' });
  try {
    const data = await providerGet(`/quote/${encodeURIComponent(symbol)}/`);
    res.json({ provider: 'SAHMK', symbol, retrievedAt: new Date().toISOString(), data });
  } catch (error) {
    sendSahmkError(res, error, 'quote_unavailable');
  }
});

app.get('/api/history/:symbol', async (req, res) => {
  const symbol = String(req.params.symbol || '').trim();
  if (!/^\d{4,5}$/.test(symbol)) {
    return res.status(400).json({ error: 'invalid_symbol', message: 'Use a 4- or 5-digit Tadawul symbol.' });
  }
  const interval = String(req.query.interval || '1d').trim();
  const allowedIntervals = new Set(['1min', '5min', '15min', '30min', '60min', '1d', '1w', '1mo']);
  if (!allowedIntervals.has(interval)) {
    return res.status(400).json({ error: 'invalid_interval', message: 'Allowed intervals: 1min, 5min, 15min, 30min, 60min, 1d, 1w, 1mo.' });
  }
  const from = String(req.query.from || '').trim();
  const to = String(req.query.to || '').trim();
  const validDate = value => /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value + 'T00:00:00Z')) && new Date(value + 'T00:00:00Z').toISOString().slice(0, 10) === value;
  if ((from && !validDate(from)) || (to && !validDate(to)) || (from && to && from > to)) {
    return res.status(400).json({ error: 'invalid_date_range', message: 'Use valid YYYY-MM-DD dates with from <= to.' });
  }
  const limit = Math.max(1, Math.min(2000, Number.parseInt(req.query.limit || '500', 10) || 500));
  const offset = Math.max(0, Math.min(1000000, Number.parseInt(req.query.offset || '0', 10) || 0));
  const params = new URLSearchParams({ interval, limit: String(limit), offset: String(offset) });
  if (from) params.set('from', from);
  if (to) params.set('to', to);
  try {
    const data = await providerGet(`/historical/${encodeURIComponent(symbol)}/?${params.toString()}`);
    res.json({ provider: 'SAHMK', symbol, interval, from: from || null, to: to || null, retrievedAt: new Date().toISOString(), data });
  } catch (error) {
    if (error?.code === 'daily_quota_exhausted' || error?.code === 'provider_rate_limited') {
      return res.status(429).json(sahmkQuotaPayload(error));
    }
    const planLimit = error.status === 403;
    res.status(planLimit ? 403 : (error.status === 503 ? 503 : 502)).json({
      error: planLimit ? 'historical_data_plan_required' : 'history_unavailable',
      providerStatus: error.status || null,
      message: safeProviderMessage(error, 'SAHMK'),
      provider: 'SAHMK',
      tradingEnabled: false
    });
  }
});

const ARGAAM_TADAWUL_MARKET_ID = 1;

// Provider catalogue endpoint for verifying market IDs directly against Argaam.
app.get('/api/argaam/markets', async (_req, res) => {
  try {
    const data = await argaamGet('/markets');
    res.json({ provider: 'ARGAAM_SANDBOX', retrievedAt: new Date().toISOString(), data });
  } catch (error) { argaamError(res, error); }
});

app.get('/api/argaam/companies', async (req, res) => {
  const page = Math.max(1, Math.min(1000, Number.parseInt(req.query.page || '1', 10) || 1));
  const pageSize = Math.max(1, Math.min(100, Number.parseInt(req.query.pageSize || '20', 10) || 20));
  const params = new URLSearchParams({
    lang: '2',
    page: String(page),
    pageSize: String(pageSize),
    marketIds: String(ARGAAM_TADAWUL_MARKET_ID)
  });
  try {
    const data = await argaamGet('/companies', params);
    res.json({ provider: 'ARGAAM_SANDBOX', marketId: ARGAAM_TADAWUL_MARKET_ID, retrievedAt: new Date().toISOString(), page, pageSize, data });
  } catch (error) { argaamError(res, error); }
});


function argaamParams(input, defaults = {}) {
  const params = new URLSearchParams({ ...defaults, ...input, marketId: String(ARGAAM_TADAWUL_MARKET_ID) });
  return params;
}

async function argaamGet(path, params = {}, product = 'Market Data') {
  if (!ARGAAM_API_KEY) {
    const error = new Error('ARGAAM_API_KEY is not configured');
    error.status = 503;
    throw error;
  }
  const query = params instanceof URLSearchParams ? params.toString() : new URLSearchParams(params).toString();
  let response;
  try {
    response = await fetch(`${ARGAAM_BASE}${path}${query ? `?${query}` : ''}`, {
      headers: { apikey: ARGAAM_API_KEY, Accept: 'application/json' },
      signal: AbortSignal.timeout(15000)
    });
  } catch (cause) {
    const error = new Error(cause?.name === 'TimeoutError'
      ? `Argaam ${product} request timed out after 15 seconds.`
      : `Could not connect to the Argaam ${product} Sandbox.`);
    error.cause = cause;
    throw error;
  }
  const body = await response.text();
  if (!response.ok) {
    const error = new Error(`Argaam ${product} returned HTTP ${response.status}`);
    error.status = response.status;
    error.requestId = response.headers.get('x-request-id') || null;
    throw error;
  }
  try { return body ? JSON.parse(body) : {}; }
  catch { throw new Error(`Argaam ${product} response was not valid JSON.`); }
}

async function argaamProductionGet(path, params = {}, product = 'Market Data') {
  if (!ARGAAM_PRODUCTION_API_KEY) {
    const error = new Error('ARGAAM_PRODUCTION_API_KEY is not configured');
    error.status = 503;
    throw error;
  }
  const query = params instanceof URLSearchParams ? params.toString() : new URLSearchParams(params).toString();
  let response;
  try {
    response = await fetch(`${ARGAAM_PRODUCTION_BASE}${path}${query ? `?${query}` : ''}`, {
      headers: { apikey: ARGAAM_PRODUCTION_API_KEY, Accept: 'application/json' },
      signal: AbortSignal.timeout(15000)
    });
  } catch (cause) {
    const error = new Error(cause?.name === 'TimeoutError'
      ? `Argaam Production ${product} request timed out after 15 seconds.`
      : `Could not connect to Argaam Production ${product}.`);
    error.cause = cause;
    throw error;
  }
  const body = await response.text();
  if (!response.ok) {
    const error = new Error(`Argaam Production ${product} returned HTTP ${response.status}`);
    error.status = response.status;
    error.requestId = response.headers.get('x-request-id') || null;
    throw error;
  }
  try { return body ? JSON.parse(body) : {}; }
  catch { throw new Error(`Argaam Production ${product} response was not valid JSON.`); }
}

function validSymbol(req, res) {
  const symbol = String(req.params.symbol || '').trim();
  if (!/^\d{4,5}$/.test(symbol)) {
    res.status(400).json({ error: 'invalid_symbol', message: 'Use a 4- or 5-digit Tadawul symbol.' });
    return null;
  }
  return symbol;
}

function argaamError(res, error) {
  const status = error.status === 503 ? 503 : 502;
  res.status(status).json({
    error: error.status ? 'argaam_sandbox_unavailable' : 'argaam_request_failed',
    status: error.status || null,
    requestId: error.requestId || null,
    message: safeProviderMessage(error, 'Argaam')
  });
}

// Resolve a Tadawul ticker to Argaam's canonical company identity before using numeric IDs.
app.get('/api/argaam/company/:symbol', async (req, res) => {
  const symbol = validSymbol(req, res);
  if (!symbol) return;
  try {
    const data = await argaamGet(`/companies/by-symbol/${encodeURIComponent(symbol)}`, new URLSearchParams({ marketId: String(ARGAAM_TADAWUL_MARKET_ID) }));
    res.json({ provider: 'ARGAAM_SANDBOX', symbol, marketId: ARGAAM_TADAWUL_MARKET_ID, retrievedAt: new Date().toISOString(), data });
  } catch (error) { argaamError(res, error); }
});

// Read-only Argaam Sandbox endpoints. MarketID=1 identifies Saudi Tadawul main market.
app.get('/api/argaam/quote/:symbol', async (req, res) => {
  const symbol = validSymbol(req, res);
  if (!symbol) return;
  try {
    const data = await argaamGet(`/companies/${encodeURIComponent(symbol)}/price`, argaamParams({}));
    res.json({ provider: 'ARGAAM_SANDBOX', symbol, marketId: ARGAAM_TADAWUL_MARKET_ID, retrievedAt: new Date().toISOString(), data });
  } catch (error) { argaamError(res, error); }
});

app.get('/api/argaam/quote/:symbol/intraday', async (req, res) => {
  const symbol = validSymbol(req, res);
  if (!symbol) return;
  try {
    const data = await argaamGet(`/companies/${encodeURIComponent(symbol)}/price/intraday`, argaamParams({}));
    res.json({ provider: 'ARGAAM_SANDBOX', symbol, marketId: ARGAAM_TADAWUL_MARKET_ID, retrievedAt: new Date().toISOString(), data });
  } catch (error) { argaamError(res, error); }
});

app.get('/api/argaam/quote/:symbol/history', async (req, res) => {
  const symbol = validSymbol(req, res);
  if (!symbol) return;
  const from = String(req.query.from || '').trim();
  const to = String(req.query.to || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to) || from > to) {
    return res.status(400).json({ error: 'invalid_date_range', message: 'Provide from and to as YYYY-MM-DD, with from <= to.' });
  }
  try {
    const params = argaamParams({ from, to });
    const data = await argaamGet(`/companies/${encodeURIComponent(symbol)}/price/history`, params);
    res.json({ provider: 'ARGAAM_SANDBOX', symbol, marketId: ARGAAM_TADAWUL_MARKET_ID, from, to, retrievedAt: new Date().toISOString(), data });
  } catch (error) { argaamError(res, error); }
});

app.get('/api/argaam/market/summary', async (_req, res) => {
  try {
    const data = await argaamGet(`/markets/${ARGAAM_TADAWUL_MARKET_ID}/data`, new URLSearchParams());
    res.json({ provider: 'ARGAAM_SANDBOX', marketId: ARGAAM_TADAWUL_MARKET_ID, retrievedAt: new Date().toISOString(), data });
  } catch (error) { argaamError(res, error); }
});


// TASI-specific read-only endpoints. Argaam documents marketId=1 for Saudi Tadawul.
app.get('/api/argaam/market/indicators', async (_req, res) => {
  try {
    const data = await argaamGet(`/markets/${ARGAAM_TADAWUL_MARKET_ID}/indicators`, new URLSearchParams());
    res.json({
      provider: 'ARGAAM_SANDBOX',
      marketId: ARGAAM_TADAWUL_MARKET_ID,
      benchmark: 'TASI',
      retrievedAt: new Date().toISOString(),
      data
    });
  } catch (error) { argaamError(res, error); }
});

app.get('/api/argaam/market/history', async (req, res) => {
  const from = String(req.query.from || '').trim();
  const to = String(req.query.to || '').trim();
  const validDate = value => /^\\d{4}-\\d{2}-\\d{2}$/.test(value) &&
    !Number.isNaN(Date.parse(value + 'T00:00:00Z')) &&
    new Date(value + 'T00:00:00Z').toISOString().slice(0, 10) === value;
  if (!validDate(from) || !validDate(to) || from > to) {
    return res.status(400).json({
      error: 'invalid_date_range',
      message: 'Provide valid from and to dates as YYYY-MM-DD, with from <= to.'
    });
  }
  try {
    const params = new URLSearchParams({ from, to });
    const data = await argaamGet(
      `/markets/${ARGAAM_TADAWUL_MARKET_ID}/data/history`,
      params
    );
    res.json({
      provider: 'ARGAAM_SANDBOX',
      marketId: ARGAAM_TADAWUL_MARKET_ID,
      benchmark: 'TASI',
      from,
      to,
      retrievedAt: new Date().toISOString(),
      data
    });
  } catch (error) { argaamError(res, error); }
});



app.get('/api/argaam/fundamentals/:symbol', async (req, res) => {
  const symbol = validSymbol(req, res);
  if (!symbol) return;
  const period = String(req.query.period || 'quarterly').trim().toLowerCase();
  if (!['quarterly', 'annual', 'auto'].includes(period)) {
    return res.status(400).json({ error: 'invalid_period', message: 'period must be quarterly, annual, or auto.' });
  }
  try {
    const params = new URLSearchParams({ marketId: String(ARGAAM_TADAWUL_MARKET_ID), period });
    const data = await argaamGet(
      `/companies/${encodeURIComponent(symbol)}/financials`,
      params,
      'Fundamentals'
    );
    res.json({
      provider: 'ARGAAM_FUNDAMENTALS_SANDBOX',
      symbol,
      marketId: ARGAAM_TADAWUL_MARKET_ID,
      period,
      retrievedAt: new Date().toISOString(),
      normalization: 'conservative_v1_with_quality_flags',
      normalized: normalizeArgaamFinancials(data, { symbol, marketId: ARGAAM_TADAWUL_MARKET_ID }),
      data
    });
  } catch (error) {
    res.status(error.status === 503 ? 503 : 502).json({
      error: error.status ? 'argaam_fundamentals_unavailable' : 'argaam_fundamentals_request_failed',
      status: error.status || null,
      requestId: error.requestId || null,
      message: safeProviderMessage(error, 'Argaam Fundamentals')
    });
  }
});


function firstFinite(...values) {
  for (const value of values) {
    const number = Number(value);
    if (value !== null && value !== undefined && value !== '' && Number.isFinite(number)) return number;
  }
  return null;
}

function normalizeProviderCandles(payload) {
  const root = payload?.data ?? payload;
  const rows = Array.isArray(root) ? root :
    (root?.candles ?? root?.history ?? root?.prices ?? root?.items ?? root?.data);
  if (!Array.isArray(rows)) return [];
  return rows.map(row => ({
    timestamp: row?.timestamp ?? row?.datetime ?? row?.ForTime ?? row?.forTime ?? row?.date ?? row?.time ?? null,
    open: firstFinite(row?.open, row?.OpenValue, row?.o),
    high: firstFinite(row?.high, row?.High, row?.h),
    low: firstFinite(row?.low, row?.Low, row?.l),
    close: firstFinite(row?.close, row?.Close, row?.closeValue, row?.c),
    volume: firstFinite(row?.volume, row?.Volume, row?.v)
  }));
}

app.post('/api/opportunities/analyze', async (req, res) => {
  const symbol = String(req.body?.symbol || '').trim();
  if (!/^\d{4,5}$/.test(symbol)) return res.status(400).json({ error: 'invalid_symbol' });
  const preferences = req.body?.preferences;
  const riskSettings = req.body?.riskSettings;
  if (!riskSettings || !Number.isFinite(riskSettings.capitalSar) ||
      riskSettings.capitalSar <= 0 || !Number.isFinite(riskSettings.riskPercent) ||
      riskSettings.riskPercent < 0.1 || riskSettings.riskPercent > 5) {
    return res.status(400).json({ error: 'invalid_risk_settings', message: 'Valid capital and risk percentage are required.' });
  }
  const allowedPreferences = {
    style: ['swing', 'scalp', 'invest', 'all'],
    risk: ['conservative', 'balanced', 'high'],
    minimumRiskReward: ['1.5', '2', '3'],
    liquidity: ['auto', 'high', 'medium']
  };
  const suppliedPreferences = {
    style: preferences?.style || 'swing',
    risk: preferences?.risk || 'balanced',
    minimumRiskReward: String(preferences?.minimumRiskReward || '2'),
    liquidity: preferences?.liquidity || 'auto'
  };
  if (Object.entries(allowedPreferences).some(([key, values]) => !values.includes(suppliedPreferences[key]))) {
    return res.status(400).json({ error: 'invalid_recommendation_preferences', tradingEnabled: false });
  }
  const style = suppliedPreferences.style;
  if (style === 'invest' || style === 'all') {
    return res.status(422).json({
      error: 'analysis_mode_not_ready',
      message: style === 'invest'
        ? 'Investment mode remains blocked until fundamentals are verified for automated scoring.'
        : 'Multi-timeframe mode is not yet implemented.',
      tradingEnabled: false
    });
  }
  const interval = style === 'scalp' ? '5min' : '1d';
  const limit = style === 'scalp' ? 250 : 180;
  const nowMs = Date.now();
  let sahmCandidate = null;
  let quotaExhausted = false;
  let sahmUnavailable = false;
  try {
    const quoteResponse = await providerGet(`/quote/${encodeURIComponent(symbol)}/`);
    const marketResponse = await providerGet('/market/summary/?index=TASI');
    const historyResponse = await providerGet(`/historical/${encodeURIComponent(symbol)}/?interval=${interval}&limit=${limit}&offset=0`);
    const quote = quoteResponse?.data ?? quoteResponse;
    const market = marketResponse?.data ?? marketResponse;
    sahmCandidate = {
      provider: 'SAHMK', symbol,
      quote: {
        provider: 'SAHMK', symbol,
        price: firstFinite(quote?.price, quote?.last_price, quote?.close),
        isDelayed: quote?.is_delayed,
        sourceTimestamp: quote?.updated_at ?? quote?.timestamp ?? quote?.time,
        retrievedAt: new Date().toISOString()
      },
      market: {
        provider: 'SAHMK',
        isDelayed: market?.is_delayed,
        timestamp: market?.timestamp ?? market?.updated_at,
        changePercent: firstFinite(market?.index_change_percent, market?.change_percent)
      },
      candles: normalizeProviderCandles(historyResponse)
    };
  } catch (error) {
    sahmUnavailable = true;
    quotaExhausted = error?.code === 'daily_quota_exhausted' || error?.code === 'provider_rate_limited' || sahmkQuotaGuard.getStatus().blocked;
    if (!ARGAAM_PRODUCTION_API_KEY) {
      const status = error.status === 503 ? 503 : error.status === 403 ? 403 : 502;
      return res.status(status).json({
        error: error.status === 403 ? 'historical_data_plan_required' : 'opportunity_analysis_unavailable',
        providerStatus: error.status || null,
        message: safeProviderMessage(error, 'SAHMK'),
        tradingEnabled: false
      });
    }
  }

  let argaamCandidate = null;
  if (sahmUnavailable && ARGAAM_PRODUCTION_API_KEY) {
    try {
      const today = new Date(nowMs).toISOString().slice(0, 10);
      const from = new Date(nowMs - 365 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
      const [identity, quotePayload, marketPayload, historyPayload] = await Promise.all([
        argaamProductionGet(`/companies/by-symbol/${encodeURIComponent(symbol)}`, new URLSearchParams({ marketId: String(ARGAAM_TADAWUL_MARKET_ID) })),
        argaamProductionGet(`/companies/${encodeURIComponent(symbol)}/price/intraday`, argaamParams({})),
        argaamProductionGet(`/markets/${ARGAAM_TADAWUL_MARKET_ID}/quote`, new URLSearchParams()),
        argaamProductionGet(`/companies/${encodeURIComponent(symbol)}/price/history`, argaamParams({ from, to: today }))
      ]);
      argaamCandidate = normalizeArgaamMarketCandidate({
        symbol, identity, quotePayload, marketPayload,
        candles: normalizeProviderCandles(historyPayload),
        retrievedAt: new Date().toISOString(),
        provider: 'ARGAAM_PRODUCTION'
      });
    } catch {
      argaamCandidate = null;
    }
  }

  const selection = selectMarketSource({
    sahm: sahmCandidate,
    argaam: argaamCandidate,
    symbol,
    nowMs,
    maxQuoteAgeMs: 60_000,
    maxMarketAgeMs: 60_000
  });
  if (!selection.selected) {
    return res.json({
      symbol, market: 'Tadawul', currency: 'SAR',
      resultType: 'advisory_analysis_only_no_order',
      status: 'BLOCKED', eligible: false, recommendation: null,
      reasons: ['no_verified_fresh_market_source', ...(selection.checks.SAHMK?.reasons || []).map(reason => 'sahmk_' + reason), ...(selection.checks.ARGAAM_SANDBOX?.reasons || []).map(reason => 'argaam_' + reason)],
      source: null, sourceTimestamp: null,
      sourceChecks: selection.checks,
      quotaExhausted,
      tradingEnabled: false,
      userApprovalRequired: true,
      analyzedAt: new Date(nowMs).toISOString()
    });
  }

  const selected = selection.selected;
  const result = analyzeTechnicalOpportunity({
    symbol,
    quote: selected.quote,
    market: selected.market,
    candles: selected.candles,
    preferences: suppliedPreferences,
    riskSettings
  }, { nowMs });
  res.json({
    provider: selection.provider,
    interval,
    retrievedAt: new Date().toISOString(),
    sourceChecks: selection.checks,
    fallbackUsed: selection.provider === 'ARGAAM_PRODUCTION',
    quotaExhausted,
    ...result
  });
});

export { app };

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  app.listen(PORT, () => console.log(`Saudi Trading Agent API listening on ${PORT}`));
}
