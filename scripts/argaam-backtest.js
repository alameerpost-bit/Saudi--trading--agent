import { appendFileSync } from 'node:fs';
import { probeArgaamSandbox, SAMPLE_SYMBOLS } from '../src/saudi/argaam-history.js';
import { backtestPortfolio } from '../src/saudi/portfolio-backtest.js';

function fixture() {
  const dates = [];
  for (let i = 0; dates.length < 240; i++) {
    const d = new Date(Date.UTC(2024, 0, 1 + i));
    if (![5, 6].includes(d.getUTCDay())) dates.push(d.toISOString());
  }
  const series = (base, step, amplitude, volume) => dates.map((timestamp, i) => {
    const close = base + i * step + Math.sin(i * 2.1) * amplitude;
    return { timestamp, open: close - amplitude / 5, high: close + amplitude * 1.3,
      low: close - amplitude * 1.3, close, volume };
  });
  return {
    stocks: Object.fromEntries(SAMPLE_SYMBOLS.map((s, i) => [s, series(20 + i * 5, 0.035 + i * 0.005, 0.18 + i * 0.02, 150000)])),
    benchmarkCandles: series(10000, 1.4, 3, 100000000),
    capitalSar: 100000, riskPercent: 1, commissionPercent: 0.15, slippageBps: 10,
    provenance: 'SYNTHETIC_FIXTURE'
  };
}
const mode = process.argv[2] ?? 'synthetic';
const write = s => { console.log(s); if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, s + '\n'); };
try {
  if (mode === 'synthetic') {
    const result = backtestPortfolio(fixture());
    write('# Synthetic portfolio check — NOT investment evidence');
    write('Five fixed symbols, artificial prices, equal independent sleeves; assumptions: SAR 100,000 total, risk 1% per sleeve per trade, commission 0.15% plus slippage 10 bps per side. No parameter training.');
    write('| Period | Trades | Win % | Net % | Synthetic index % | Alpha pp | Max drawdown % | Costs SAR |');
    write('|---|---:|---:|---:|---:|---:|---:|---:|');
    for (const [label, period] of [['Development (70%, after warm-up)', result.train], ['Holdout (30%)', result.test]]) {
      const s = period.summary;
      write('| ' + [label, s.trades, s.winRatePercent ?? 'N/A', s.netReturnPercent, s.benchmarkReturnPercent, s.alphaPercentagePoints, s.maxDrawdownPercent, s.transactionCostsSar].join(' | ') + ' |');
    }
  } else if (mode === 'sandbox-tasi-probe') {
    write('# TASI market 3 — single-request sandbox verification only');
    if (!process.env.ARGAAM_API_KEY?.trim()) {
      write('Blocked: ARGAAM_API_KEY repository secret is unavailable. No API request made.');
      process.exitCode = 1;
    } else {
      const result = await probeArgaamSandbox({ key: process.env.ARGAAM_API_KEY, from: '2026-09-09', to: '2026-09-10', tasiOnly: true,
        referenceCloses: {'2026-09-09': 11015.72, '2026-09-10': 11007.27} });
      const row = result.diagnostics[0];
      write('- Schema: ' + (row?.schema ?? 'missing') + '; calendar: ' + (row?.schema !== 'accepted' ? 'unverified' : row.offCalendar ? 'FAILED' : 'passed'));
      for (const check of row?.checks ?? []) write('- ' + check.date + ': ' + check.status);
      if (row?.schema !== 'accepted' || row.offCalendar || !row.identityVerified || row.checks?.length !== 2 || row.checks.some(c => c.status !== 'matched')) process.exitCode = 1;
      write('Sandbox remains diagnostic only. No provider prices or performance published.');
    }
  } else if (mode === 'sandbox-probe') {
    const today = new Date().toISOString().slice(0, 10);
    const from = String(Number(today.slice(0, 4)) - 1) + '-01-01';
    const result = await probeArgaamSandbox({ key: process.env.ARGAAM_API_KEY, from, to: today });
    // Public repo: only schema/status diagnostics, no provider prices, results or raw payloads.
    write('# Sandbox schema diagnostics — NOT historical investment evidence');
    write('Up to six read-only requests; no persistence or artifacts of provider prices.');
    for (const row of result.diagnostics) write('- ' + row.symbol + ': ' + (row.schema === 'accepted' ? 'schema accepted; calendar check ' + (row.offCalendar ? 'FAILED' : 'passed') + '; identity check ' + (row.identityVerified ? 'present' : 'unverified') : 'schema rejected'));
    if (result.diagnostics.length !== 6 || result.diagnostics.some(r => r.schema !== 'accepted' || r.offCalendar || !r.identityVerified)) process.exitCode = 1;
  } else throw new Error('invalid_mode');
} catch {
  // Avoid leaking URLs, request bodies, credentials, or provider messages on a public runner.
  write('Backtest or provider diagnostic failed. No provider data was published.');
  process.exitCode = 1;
}
