import { readFileSync, writeFileSync } from 'node:fs';
import { asCandle, ASSUMPTIONS, POLICIES, replayCashPortfolio, scanFold } from '../src/saudi/research-walk-forward.js';

const root = new URL('../data/historical/', import.meta.url);
const file = new URL('segmented-walk-forward-feed.json', root);
const feed = JSON.parse(readFileSync(file, 'utf8'));
const benchmark = feed.benchmark.map(([date, ...values]) => asCandle(values, date + 'T00:00:00Z'));
const dateOf = bar => bar.timestamp.slice(0, 10);

// Freeze before scoring. Prior dated strategy runs started in 2024 or later.
// The development prefixes expand; every evaluation starts flat and uses
// candles available before its first execution session for warmup.
const plan = [
  { name: 'development', notBefore: '2021-12-07', through: '2022-12-31', kind: 'development' },
  { name: '2023-h1', notBefore: '2023-01-01', through: '2023-06-30', kind: 'validation', developedThrough: '2022-12-31' },
  { name: '2023-h2', notBefore: '2023-07-01', through: '2023-12-31', kind: 'validation', developedThrough: '2023-06-30' }
];
const percent = (part, whole) => whole ? part / whole * 100 : null;
const slip = ASSUMPTIONS.slippageBps / 10000;

function diagnostics(diagnostic) {
  const funnel = Object.entries(diagnostic.funnel);
  return {
    ...diagnostic,
    funnelStages: funnel.map(([filter, after], i) => {
      const before = i === 0 ? after : funnel[i - 1][1];
      return { filter, before, after, rejected: before - after, rejectedPct: percent(before - after, before) };
    }),
    independentRejectedPct: Object.fromEntries(Object.entries(diagnostic.independentFails)
      .map(([name, count]) => [name, percent(count, diagnostic.technicalPopulation)]))
  };
}

const report = {
  plan, inputs: feed.inputs, assumptions: ASSUMPTIONS,
  dataCounts: feed.report.counts,
  broadZeroVolumeDates: feed.report.broad_zero_volume_dates,
  membership: feed.report.membership,
  priceBasis: feed.report.price_basis,
  nominalPriceLimit: feed.report.nominal_price_limit,
  inference: 'exploratory only; no candidate selected; no thresholds tuned on validation',
  folds: plan.map(period => {
    const first = benchmark.findIndex(bar => dateOf(bar) >= period.notBefore);
    const end = benchmark.findIndex(bar => dateOf(bar) > period.through);
    if (first < 0 || end <= first) throw new Error('Incomplete requested benchmark period');
    const { diagnostic, candidates } = scanFold(feed, benchmark, first, end);
    return {
      ...period,
      from: dateOf(benchmark[first]), to: dateOf(benchmark[end - 1]), sessions: end - first,
      benchmarkPriceReturnPct: (benchmark[end - 1].close / benchmark[first].open - 1) * 100,
      benchmarkSlippageProxyPct: (benchmark[end - 1].close * (1 - slip) / (benchmark[first].open * (1 + slip)) - 1) * 100,
      diagnostics: diagnostics(diagnostic),
      policies: Object.fromEntries(POLICIES.map(name => [name, replayCashPortfolio(benchmark, feed.stocks, first, end, candidates, name)]))
    };
  })
};
writeFileSync(new URL('walk-forward-1000-sar.json', root), JSON.stringify(report, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
console.log(JSON.stringify(report, null, 2));
