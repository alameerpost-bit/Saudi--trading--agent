import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeArgaamHistory, parseTradingDate, probeArgaamSandbox } from '../src/saudi/argaam-history.js';
import { backtestPortfolio } from '../src/saudi/portfolio-backtest.js';
const bar = { marketID: 3, tradingDate: '01-02-2026', openValue: 100, closeValue: 101, high: 102, low: 99, volume: 100000 };
const envelope = rows => ({ success: true, data: { marketId: 3, history: rows } });

test('normalizes observed Sandbox envelope and flags Friday, rather than relabeling real market data', () => {
  const data = normalizeArgaamHistory({ provider: 'ARGAAM_SANDBOX', marketId: 3, data: envelope([bar]) });
  assert.equal(data.candles[0].timestamp, '2026-01-02T00:00:00.000Z');
  assert.equal(data.candles[0].close, 101);
  assert.equal(data.diagnostics.offCalendar, 1);
});
test('rejects wrong markets, duplicate bars, impossible dates, symbol mismatch and broken OHLC', () => {
  assert.throws(() => normalizeArgaamHistory(envelope([{ ...bar, marketID: 1 }])), /market_id_mismatch/);
  assert.throws(() => normalizeArgaamHistory(envelope([bar, bar])), /duplicate/);
  assert.throws(() => parseTradingDate('02-30-2026'), /invalid_trading_date/);
  assert.throws(() => normalizeArgaamHistory(envelope([{ ...bar, symbol: '1111' }]), { symbol: '2222' }), /symbol_mismatch/);
  assert.throws(() => normalizeArgaamHistory(envelope([{ ...bar, low: 200 }])), /invalid_or_duplicate/);
});
test('probe uses exactly six read-only requests and never returns raw price rows', async () => {
  let requests = 0;
  const result = await probeArgaamSandbox({ key: 'fake', from: '2026-01-01', to: '2026-01-31', fetchImpl: async (url, options) => {
    requests++;
    assert.match(url, /^https:\/\/api-sandbox\.argaam\.com\/api\/v1\.1\//);
    assert.equal(options.headers.apikey, 'fake');
    if (requests === 1) assert.match(url, /\/markets\/3\/data\/history\?/);
    else assert.match(url, /marketId=3/);
    return { ok: true, json: async () => envelope([bar]) };
  }});
  assert.equal(requests, 6);
  assert.equal(result.evaluationAllowed, false);
  assert.equal(result.diagnostics[0].offCalendar, 1);
  assert.ok(!JSON.stringify(result).includes('closeValue'));
});
test('probe stops immediately on rate limit and does not retry', async () => {
  let requests = 0;
  await assert.rejects(probeArgaamSandbox({ key: 'fake', from: '2026-01-01', to: '2026-01-31', fetchImpl: async () => {
    requests++;
    return { ok: false, status: 429 };
  }}), /sandbox_http_429/);
  assert.equal(requests, 1);
});
function series(n, base) {
  return Array.from({ length: n }, (_, i) => {
    const close = base + i * 0.035 + Math.sin(i * 2.1) * 0.18;
    return { timestamp: new Date(Date.UTC(2024, 0, i + 1)).toISOString(), close, open: close - 0.03, high: close + 0.22, low: close - 0.22, volume: 150000 };
  });
}
const fixture = () => ({ stocks: { '2222': series(150, 20), '1120': series(150, 40) },
  benchmarkCandles: series(150, 10000), capitalSar: 100000, riskPercent: 1, commissionPercent: 0.15, slippageBps: 10, provenance: 'SYNTHETIC_FIXTURE' });
test('holdout is separate, starts flat and aggregates daily equity and fees', () => {
  const input = fixture();
  const report = backtestPortfolio(input);
  assert.equal(report.train.period.to, input.benchmarkCandles[104].timestamp);
  assert.equal(report.test.period.from, input.benchmarkCandles[105].timestamp);
  assert.equal(report.test.equityCurve.length, 45);
  assert.equal(report.evaluationAllowed, false);
  assert.ok(report.test.summary.trades > 0);
  assert.ok(report.test.summary.transactionCostsSar > 0);
  assert.equal(report.test.summary.netReturnPercent, Number(((report.test.equityCurve.at(-1).equitySar / input.capitalSar - 1) * 100).toFixed(2)));
  // Changes only in the future holdout must not change development-period results.
  input.stocks['2222'][149] = { ...input.stocks['2222'][149], volume: 0 };
  assert.deepEqual(backtestPortfolio(input).train, report.train);
});
test('blocks Sandbox, unlabelled data and nonmatching dates', () => {
  const input = fixture();
  assert.throws(() => backtestPortfolio({ ...input, provenance: 'ARGAAM_SANDBOX' }), /not_authorized/);
  assert.throws(() => backtestPortfolio({ ...input, provenance: undefined }), /not_authorized/);
  input.stocks['2222'].pop();
  assert.throws(() => backtestPortfolio(input), /alignment/);
});

test('TASI-only probe uses one request and emits comparison statuses without provider prices', async () => {
  let requests = 0;
  const result = await probeArgaamSandbox({ key: 'fake', from: '2026-09-09', to: '2026-09-10', tasiOnly: true,
    referenceCloses: {'2026-09-09': 101, '2026-09-10': 103},
    fetchImpl: async (url) => { requests++; assert.match(url, /\/markets\/3\/data\/history\?/);
      return {ok:true,json:async()=>envelope([{...bar,tradingDate:'09-09-2026'}, {...bar,tradingDate:'09-10-2026'}])}; }
  });
  assert.equal(requests,1);
  assert.equal(result.evaluationAllowed,false);
  assert.deepEqual(result.diagnostics[0].checks,[{date:'2026-09-09',status:'matched'},{date:'2026-09-10',status:'mismatch'}]);
  assert.ok(!JSON.stringify(result).includes('closeValue'));
});

test('private provisional Sandbox evaluation requires explicit opt-in and remains non-investment evidence', () => {
  const input = {...fixture(),provenance:'ARGAAM_SANDBOX_PRIVATE_EVALUATION'};
  assert.throws(()=>backtestPortfolio(input), /not_authorized/);
  const result=backtestPortfolio({...input,privateEvaluation:true});
  assert.equal(result.evaluationAllowed,false);
  assert.equal(result.resultType,'private_sandbox_provisional_not_investment_evidence');
});
