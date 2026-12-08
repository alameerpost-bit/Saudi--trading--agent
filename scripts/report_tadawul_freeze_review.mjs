import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { asCandle, ASSUMPTIONS, replayCashPortfolio, scanFold } from '../src/saudi/research-walk-forward.js';

const root = new URL('../data/historical/', import.meta.url);
const read = name => JSON.parse(readFileSync(new URL(name, root), 'utf8'));
const feed = read('segmented-walk-forward-feed.json');
const prior = read('walk-forward-capacity-and-signals.json');
assert.deepEqual(feed.inputs, prior.inputs);
const dates = new Map(feed.benchmark.map((bar, index) => [bar[0], index]));
const benchmark = feed.benchmark.map(([date, ...bar]) => asCandle(bar, date + 'T00:00:00Z'));
const fold = prior.folds.find(period => period.name === '2023-h2');
const first = dates.get(fold.from), end = dates.get(fold.to) + 1;
const { candidates, diagnostic } = scanFold(feed, benchmark, first, end);
const capital = [1000, 5000, 10000, 100000];
const scenarios = ['before_broker_commission', 'with_optional_commission'];
const comparison = Object.fromEntries(scenarios.map((scenario, i) =>
  [scenario, Object.fromEntries(capital.map(capitalSar => {
    const result = replayCashPortfolio(benchmark, feed.stocks, first, end, candidates, 'strict',
      { capitalSar, commissionPercent: i ? ASSUMPTIONS.commissionPercent : 0 });
    const recorded = fold.policies.strict[scenario].portfolios[capitalSar];
    for (const key of ['netReturnPct', 'maxDrawdownPct', 'entries', 'closedTrades', 'closedTradesProfitFactor']) {
      assert.equal(result[key], recorded[key], `instrumentation altered frozen result: ${key}`);
    }
    return [capitalSar, result];
  }))]));
const signals = fold.policies.strict.before_broker_commission.signalResults.overall;
assert.equal(signals.unresolved, 47);
assert.equal(signals.filled, signals.closed + signals.unresolved);
const sensitivity = [1, 0.9, 0.75, 0.5, 0].map(fractionRecovered => ({
  fractionRecovered,
  meanReturnPct: (signals.totalReturnPct + signals.unresolved * (fractionRecovered - 1) * 100) / signals.filled
}));
const report = {
  from: fold.from, to: fold.to, independent: false, benchmarkSlippageProxyPct: fold.benchmarkSlippageProxyPct,
  comparison, signals, sensitivity, parity: diagnostic.advisoryParity
};
writeFileSync(new URL('freeze-review.json', root), JSON.stringify(report, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
console.log(JSON.stringify(report, null, 2));
