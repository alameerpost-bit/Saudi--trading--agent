import assert from 'node:assert/strict';
import { closeSync, existsSync, openSync, readFileSync, writeFileSync, writeSync } from 'node:fs';
import { asCandle, ASSUMPTIONS, COMPLEMENTARY_ENTRY_POLICIES, POLICIES, replayCashPortfolio, scanFold } from '../src/saudi/research-walk-forward.js';
import { evaluateSignalsIndependently } from '../src/saudi/research-signal-evaluation.js';
import { HISTORICAL_BUDGET } from '../src/saudi/research-skills.js';

const root = new URL('../data/historical/', import.meta.url);
const read = name => JSON.parse(readFileSync(new URL(name, root), 'utf8'));
const feed = read('segmented-walk-forward-feed.json');
const warmup = read('warmup-and-nominal-audit.json');
const earlier = read('walk-forward-1000-sar.json');
assert.deepEqual(feed.inputs, earlier.inputs);
assert.deepEqual(feed.inputs, warmup.inputs);
const benchmark = feed.benchmark.map(([date, ...values]) => asCandle(values, date + 'T00:00:00Z'));
const sessions = new Map(feed.benchmark.map((row, index) => [row[0], index]));
const policies = [
  // These policies diagnose the current request; the prior ablation remains in its own report.
  ...POLICIES.filter(name => !name.startsWith('without_')),
  ...COMPLEMENTARY_ENTRY_POLICIES
];
const capitals = [1000, 5000, 10000, 100000];
const scenarios = [
  { name: 'before_broker_commission', commissionPercent: 0 },
  { name: 'with_optional_commission', commissionPercent: ASSUMPTIONS.commissionPercent }
];

const reportOutput = new URL('walk-forward-capacity-and-signals.json', root);
if (existsSync(reportOutput)) throw new Error('Archive the previous report before rerunning');
const ledger = openSync(new URL('walk-forward-signal-dispositions.jsonl', root), 'wx', 0o600);
const log = row => writeSync(ledger, JSON.stringify(row) + '\n');

const report = {
  inputs: feed.inputs, assumptions: ASSUMPTIONS, capitals, scenarios,
  interpretation: 'Retrospective on previously observed periods; all prices are as exported. No strategy selection.',
  sectorSource: warmup.sector_source,
  folds: earlier.folds.map(({ name, from, to, kind, benchmarkSlippageProxyPct }) => {
    const first = sessions.get(from), end = sessions.get(to) + 1;
    assert.ok(Number.isInteger(first) && Number.isInteger(end) && first < end);
    const { candidates, diagnostic } = scanFold(feed, benchmark, first, end, { includeSkills: true });
    return {
      name, from, to, originalRole: kind, independentValidation: false, benchmarkSlippageProxyPct,
      signals: diagnostic.signals,
      policies: Object.fromEntries(policies.map(policy => [policy, Object.fromEntries(scenarios.map(scenario => {
        const commission = { commissionPercent: scenario.commissionPercent };
        const budget = policy === 'breakout_budget' ? HISTORICAL_BUDGET : {};
        const signalResults = evaluateSignalsIndependently(feed.stocks, first, end, candidates, policy,
          scenario.commissionPercent, warmup.sectors, ({ sessionIndex, ...outcome }) => {
            log({ instance: 'independent', fold: name, policy, scenario: scenario.name,
              session: benchmark[sessionIndex].timestamp, ...outcome });
          });
        const portfolios = Object.fromEntries(capitals.map(capitalSar => {
          const result = replayCashPortfolio(benchmark, feed.stocks, first, end, candidates, policy,
            { ...commission, ...budget, capitalSar, onDisposition: disposition =>
              log({ instance: 'portfolio', fold: name, policy, scenario: scenario.name, capitalSar, ...disposition }) });
          assert.equal(result.entries + Object.values(result.rejections).reduce((sum, n) => sum + n, 0),
            diagnostic.signals[policy], 'each signal has exactly one portfolio disposition');
          assert.equal(result.entries, result.closedTrades + result.unresolved);
          return [capitalSar, result];
        }));
        return [scenario.name, { signalResults, portfolios }];
      }))]))
    };
  })
};
closeSync(ledger);
writeFileSync(reportOutput, JSON.stringify(report, null, 2) + '\n',
  { mode: 0o600, flag: 'wx' });
for (const fold of report.folds) {
  console.log(fold.name, fold.from, fold.to);
  for (const [policy, results] of Object.entries(fold.policies)) {
    const { signalResults, portfolios } = results.before_broker_commission;
    console.log(policy, signalResults.overall?.signals ?? 0, signalResults.overall?.closed ?? 0,
      signalResults.overall?.unresolved ?? 0, signalResults.overall?.zeroRecoveryMeanFilledReturnPct ?? null,
      ...capitals.map(capital => [portfolios[capital].entries, portfolios[capital].netReturnPct,
        portfolios[capital].zeroRecoveryStressReturnPct]));
  }
}
