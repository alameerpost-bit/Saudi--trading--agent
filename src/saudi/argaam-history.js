import { assessOhlcvQuality } from './safety.js';

export const MARKET_ID = 3;
export const SAMPLE_SYMBOLS = Object.freeze(['2222', '1120', '1180', '2010', '7010']);
export function parseTradingDate(value) {
  const match = typeof value === 'string' && /^(\d{2})-(\d{2})-(\d{4})$/.exec(value);
  const iso = match ? match[3] + '-' + match[1] + '-' + match[2] : value;
  if (typeof iso !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) throw new Error('invalid_trading_date');
  const date = new Date(iso + 'T00:00:00.000Z');
  if (!Number.isFinite(+date) || date.toISOString().slice(0, 10) !== iso) throw new Error('invalid_trading_date');
  return date.toISOString();
}

// Deliberately accept only explicit history fields, never recursively guess prices.
export function normalizeArgaamHistory(payload, { symbol, from, to } = {}) {
  const envelope = payload?.provider ? payload.data : payload;
  const data = envelope?.data;
  if (envelope?.success !== true || !data || typeof data !== 'object') throw new Error('invalid_history_envelope');
  const market = data.marketId ?? data.marketID;
  if (market != null && Number(market) !== MARKET_ID) throw new Error('market_id_mismatch');
  if (payload?.marketId != null && Number(payload.marketId) !== MARKET_ID) throw new Error('market_id_mismatch');
  const rows = data.history ?? data.companyPrices ?? data.prices;
  if (!Array.isArray(rows) || rows.length === 0) throw new Error('missing_history_rows');
  const identity = data.symbol ?? data.stockSymbol ?? data.ticker;
  if (symbol && identity != null && String(identity).replace(/\.SE$/, '') !== symbol) throw new Error('symbol_mismatch');
  const candles = rows.map(row => {
    const rowMarket = row.marketId ?? row.marketID;
    if (rowMarket != null && Number(rowMarket) !== MARKET_ID) throw new Error('market_id_mismatch');
    const rowSymbol = row.symbol ?? row.stockSymbol ?? row.ticker;
    if (symbol && rowSymbol != null && String(rowSymbol).replace(/\.SE$/, '') !== symbol) throw new Error('symbol_mismatch');
    if (!symbol && rowMarket == null && market == null) throw new Error('market_id_missing');
    const timestamp = parseTradingDate(row.tradingDate ?? row.date);
    const day = timestamp.slice(0, 10);
    if ((from && day < from) || (to && day > to)) throw new Error('date_outside_requested_range');
    return {
      timestamp, open: row.openValue ?? row.open ?? row.OpenValue,
      high: row.high ?? row.High, low: row.low ?? row.Low,
      close: row.closeValue ?? row.close ?? row.Close, volume: row.volume ?? row.Volume
    };
  }).sort((a, b) => a.timestamp.localeCompare(b.timestamp));
  if (!assessOhlcvQuality(candles).eligible) throw new Error('invalid_or_duplicate_ohlcv');
  const offCalendar = candles.filter(c => [5, 6].includes(new Date(c.timestamp).getUTCDay())).length;
  return { candles, diagnostics: { candleCount: candles.length, offCalendar, identityVerified: !symbol || identity != null || rows.every(row => String(row.symbol ?? row.stockSymbol ?? row.ticker ?? '').replace(/\.SE$/, '') === symbol) } };
}

// Sandbox data is always diagnostic only. A passing schema is not proof of real prices.
export async function probeArgaamSandbox({ key, from, to, fetchImpl = fetch, tasiOnly = false, referenceCloses = {} }) {
  if (!key?.trim()) throw new Error('missing_ARGAAM_API_KEY');
  if (parseTradingDate(from) > parseTradingDate(to)) throw new Error('invalid_date_range');
  const specs = [{ label: 'TASI', path: `/markets/${MARKET_ID}/data/history` },
    ...(tasiOnly ? [] : SAMPLE_SYMBOLS.map(symbol => ({ label: symbol, symbol, path: '/companies/' + symbol + '/price/history' })))];
  const diagnostics = [];
  for (const spec of specs) {
    const params = new URLSearchParams({ from, to, ...(spec.symbol ? { marketId: String(MARKET_ID) } : {}) });
    let response;
    try {
      response = await fetchImpl('https://api-sandbox.argaam.com/api/v1.1' + spec.path + '?' + params, {
        headers: { apikey: key.trim(), Accept: 'application/json' },
        redirect: 'error', signal: AbortSignal.timeout(15000)
      });
    } catch { throw new Error('sandbox_connection_failed'); }
    if (!response.ok) throw new Error('sandbox_http_' + response.status);
    let payload;
    try { payload = await response.json(); } catch { throw new Error('sandbox_invalid_json'); }
    try {
      const { candles, diagnostics: quality } = normalizeArgaamHistory(payload, { ...spec, from, to });
      const checks = spec.symbol ? [] : Object.entries(referenceCloses).map(([date, expected]) => {
        const found = candles.find(c => c.timestamp.slice(0, 10) === date);
        return { date, status: !found ? 'missing' : Math.abs(found.close - expected) < 0.011 ? 'matched' : 'mismatch' };
      });
      diagnostics.push({ symbol: spec.label, schema: 'accepted', ...quality, checks });
    } catch (error) {
      diagnostics.push({ symbol: spec.label, schema: 'rejected', reason: error.message });
    }
    if (payload?.success !== true) break; // no retries after provider-level failure
  }
  return { provider: 'ARGAAM_SANDBOX', evaluationAllowed: false, diagnostics };
}
