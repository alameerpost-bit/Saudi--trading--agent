import { ARGAAM_TADAWUL_MARKET_ID, hasConflictingArgaamMarket } from './argaam-market.js';

const finite = value => typeof value === 'number' && Number.isFinite(value);

function deepValues(root, wanted, depth = 0, out = []) {
  if (depth > 7 || root == null || out.length > 200) return out;
  if (Array.isArray(root)) {
    for (const item of root.slice(0, 30)) deepValues(item, wanted, depth + 1, out);
  } else if (typeof root === 'object') {
    for (const [key, value] of Object.entries(root)) {
      if (wanted.has(key) && value !== null && value !== undefined && value !== '') out.push(value);
      if (value && typeof value === 'object') deepValues(value, wanted, depth + 1, out);
    }
  }
  return out;
}

function firstValue(root, keys) {
  return deepValues(root, new Set(keys))[0] ?? null;
}

function numberValue(root, keys) {
  for (const value of deepValues(root, new Set(keys))) {
    const number = Number(value);
    if (value !== '' && value !== null && Number.isFinite(number)) return number;
  }
  return null;
}

function dateValue(root, keys) {
  for (const value of deepValues(root, new Set(keys))) {
    const timestamp = typeof value === 'number'
      ? (value < 1e12 ? value * 1000 : value)
      : Date.parse(String(value));
    if (Number.isFinite(timestamp)) return new Date(timestamp).toISOString();
  }
  return null;
}

function normalizeSymbol(value) {
  return String(value ?? '').trim().toUpperCase().replace(/\.SE$/, '');
}

export function normalizeArgaamMarketCandidate({ symbol, identity, quotePayload, marketPayload, candles, retrievedAt, provider = 'ARGAAM_SANDBOX' }) {
  const identityData = identity?.data ?? identity;
  const quoteData = quotePayload?.data ?? quotePayload;
  const marketData = marketPayload?.data ?? marketPayload;
  const quoteRows = Array.isArray(quoteData?.companyPrices) ? quoteData.companyPrices :
    (Array.isArray(quoteData?.price) ? quoteData.price : []);
  const quoteRow = quoteRows.at(-1) ?? quoteData;
  const marketRows = Array.isArray(marketData?.data) ? marketData.data : [];
  const marketRow = marketRows[0] ?? marketData;
  const identitySymbol = normalizeSymbol(firstValue(identityData, ['stockSymbol', 'symbol', 'ticker', 'code']));
  const quoteSymbol = normalizeSymbol(firstValue(quoteData, ['stockSymbol', 'symbol', 'ticker']));
  const identityCompanyId = numberValue(identityData, ['companyId', 'companyID']);
  const quoteCompanyId = numberValue(quoteData, ['companyId', 'companyID']);
  const price = numberValue(quoteRow, ['lastPrice', 'price', 'close', 'Close', 'closeValue', 'last']);
  // Use the provider's actual last intraday bar timestamp, never the API envelope timestamp.
  const quoteTimestamp = dateValue(quoteRow, ['ForTime', 'forTime', 'timestamp', 'datetime', 'updatedAt', 'updated_at', 'tradingDate', 'forDate', 'date', 'time']);
  // Market freshness is based on the underlying TASI market row, not response retrieval time.
  const marketTimestamp = dateValue(marketRow, ['tradingDate', 'forDate', 'updatedAt', 'updated_at', 'timestamp', 'date', 'time']);
  const delayedValue = firstValue(quoteRow, ['isDelayed', 'is_delayed', 'delayed']) ?? firstValue(quoteData, ['isDelayed', 'is_delayed', 'delayed']);
  const marketDelayedValue = firstValue(marketRow, ['isDelayed', 'is_delayed', 'delayed']);
  const changePercent = numberValue(marketRow, ['indexChangePercent', 'changePercent', 'change_percent', 'percentageChange']);
  const reasons = provider === 'ARGAAM_SANDBOX' ? ['argaam_sandbox_not_authoritative_for_live_recommendations'] : [];
  const quoteIdentityMatches = quoteSymbol
    ? quoteSymbol === normalizeSymbol(symbol)
    : identityCompanyId !== null && quoteCompanyId !== null && identityCompanyId === quoteCompanyId;
  if (identitySymbol !== normalizeSymbol(symbol) || !quoteIdentityMatches) reasons.push('argaam_symbol_identity_mismatch');
  if ([identity, quotePayload, marketPayload].some(hasConflictingArgaamMarket)) reasons.push('argaam_market_id_mismatch');
  if (!finite(price) || price <= 0) reasons.push('argaam_quote_price_missing');
  if (delayedValue !== false) reasons.push('argaam_quote_delay_status_not_verified_false');
  if (marketDelayedValue !== false) reasons.push('argaam_tasi_delay_status_not_verified_false');
  if (!quoteTimestamp) reasons.push('argaam_quote_timestamp_missing');
  if (!marketTimestamp) reasons.push('argaam_tasi_timestamp_missing');
  if (!finite(changePercent)) reasons.push('argaam_tasi_change_percent_missing');
  if (!Array.isArray(candles) || candles.length < 50) reasons.push('argaam_history_insufficient');
  return {
    provider,
    symbol: normalizeSymbol(symbol),
    marketId: ARGAAM_TADAWUL_MARKET_ID,
    quote: { provider, symbol: normalizeSymbol(symbol), marketId: ARGAAM_TADAWUL_MARKET_ID, price, isDelayed: delayedValue, sourceTimestamp: quoteTimestamp, retrievedAt },
    market: { provider, marketId: ARGAAM_TADAWUL_MARKET_ID, isDelayed: marketDelayedValue, timestamp: marketTimestamp, changePercent },
    candles: Array.isArray(candles) ? candles : [],
    reasons
  };
}

export function verifyMarketSource(candidate, { symbol, nowMs = Date.now(), maxQuoteAgeMs = 60_000, maxMarketAgeMs = 60_000 } = {}) {
  const reasons = [...(candidate?.reasons || [])];
  // Defense in depth: Sandbox data is never authoritative, even without normalization.
  if (candidate?.provider === 'ARGAAM_SANDBOX') reasons.push('argaam_sandbox_not_authoritative_for_live_recommendations');
  const quote = candidate?.quote;
  const market = candidate?.market;
  if (!candidate || normalizeSymbol(candidate.symbol) !== normalizeSymbol(symbol)) reasons.push('source_symbol_mismatch');
  if (candidate && candidate.quote?.provider !== candidate.provider) reasons.push('quote_provider_mismatch');
  if (candidate && candidate.market?.provider !== candidate.provider) reasons.push('market_provider_mismatch');
  if (candidate?.provider?.startsWith('ARGAAM_') &&
      (candidate.marketId !== ARGAAM_TADAWUL_MARKET_ID || hasConflictingArgaamMarket(candidate))) {
    reasons.push('argaam_market_id_mismatch');
  }
  if (!quote || normalizeSymbol(quote.symbol) !== normalizeSymbol(symbol)) reasons.push('quote_symbol_mismatch');
  if (!quote || quote.isDelayed !== false) reasons.push('quote_delayed_or_delay_status_unknown');
  if (!market || market.isDelayed !== false) reasons.push('tasi_delayed_or_delay_status_unknown');
  const quoteTime = Date.parse(quote?.sourceTimestamp || '');
  const marketTime = Date.parse(market?.timestamp || '');
  if (!Number.isFinite(quoteTime)) reasons.push('quote_timestamp_invalid');
  else if (quoteTime > nowMs + 5000) reasons.push('quote_timestamp_in_future');
  else if (nowMs - quoteTime > maxQuoteAgeMs) reasons.push('quote_data_stale');
  if (!Number.isFinite(marketTime)) reasons.push('tasi_timestamp_invalid');
  else if (marketTime > nowMs + 5000) reasons.push('tasi_timestamp_in_future');
  else if (nowMs - marketTime > maxMarketAgeMs) reasons.push('tasi_data_stale');
  if (!finite(quote?.price) || quote.price <= 0) reasons.push('quote_price_invalid');
  if (!finite(market?.changePercent)) reasons.push('tasi_change_percent_invalid');
  if (!Array.isArray(candidate?.candles) || candidate.candles.length < 50) reasons.push('history_insufficient');
  return { eligible: reasons.length === 0, reasons: [...new Set(reasons)] };
}

export function selectMarketSource({ sahm, argaam, symbol, nowMs = Date.now(), maxQuoteAgeMs = 60_000, maxMarketAgeMs = 60_000 }) {
  const sahmCheck = verifyMarketSource(sahm, { symbol, nowMs, maxQuoteAgeMs, maxMarketAgeMs });
  if (sahmCheck.eligible) return { selected: sahm, provider: 'SAHMK', checks: { SAHMK: sahmCheck, ARGAAM_PRODUCTION: null, ARGAAM_SANDBOX: null } };
  const argaamCheck = verifyMarketSource(argaam, { symbol, nowMs, maxQuoteAgeMs, maxMarketAgeMs });
  const argaamKey = argaam?.provider === 'ARGAAM_SANDBOX' ? 'ARGAAM_SANDBOX' : 'ARGAAM_PRODUCTION';
  const checks = { SAHMK: sahmCheck, ARGAAM_PRODUCTION: null, ARGAAM_SANDBOX: null, [argaamKey]: argaamCheck };
  if (argaam?.provider === 'ARGAAM_PRODUCTION' && argaamCheck.eligible) return { selected: argaam, provider: 'ARGAAM_PRODUCTION', checks };
  return { selected: null, provider: null, checks, reasons: ['no_verified_fresh_market_source'] };
}
