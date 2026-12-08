import { asCandle, ASSUMPTIONS, entryAtOpen, fixedExitPrice } from './research-walk-forward.js';

function add(map, key, outcome) {
  const group = map[key] ??= { signals: 0, filled: 0, closed: 0, unresolved: 0,
    invalidBar: 0, geometry: 0, totalReturnPct: 0, profitable: 0 };
  group.signals++;
  if (outcome.status === 'invalidBar' || outcome.status === 'geometry') {
    group[outcome.status]++;
    return;
  }
  group.filled++;
  if (outcome.status === 'unresolved') {
    group.unresolved++;
    return;
  }
  group.closed++;
  group.profitable += Number(outcome.returnPct > 0);
  group.totalReturnPct += outcome.returnPct;
}

function summarize(group) {
  return {
    ...group,
    meanClosedReturnPct: group.closed ? group.totalReturnPct / group.closed : null,
    closedWinPct: group.closed ? 100 * group.profitable / group.closed : null,
    zeroRecoveryMeanFilledReturnPct: group.filled
      ? (group.totalReturnPct - group.unresolved * 100) / group.filled : null
  };
}

function resolveSignal(signal, rows, index, end, commissionPercent) {
  const open = asCandle(rows[index], '');
  if (!open) return { status: 'invalidBar' };
  const barriers = entryAtOpen(signal, open);
  if (!barriers) return { status: 'geometry' };
  const commission = commissionPercent / 100;
  const slip = ASSUMPTIONS.slippageBps / 10000;
  const cost = open.open * (1 + slip) * (1 + commission);
  for (let day = index; day < end; day++) {
    const bar = asCandle(rows[day], '');
    if (!bar) return { status: 'unresolved' };
    const price = fixedExitPrice(bar, { ...barriers, entryDay: index }, day, end);
    if (price !== null) {
      const proceeds = price * (1 - slip) * (1 - commission);
      return { status: 'closed', returnPct: (proceeds / cost - 1) * 100 };
    }
  }
  throw new Error('Signal position was not closed or quarantined.');
}

export function evaluateSignalsIndependently(stocks, first, end, candidates, policy, commissionPercent, sectors = {}, onOutcome) {
  const totals = Object.create(null);
  const byRegime = Object.create(null), bySector = Object.create(null), byLiquidity = Object.create(null);
  for (let day = first; day < end; day++) {
    for (const signal of candidates[day - first].get(policy)) {
      const outcome = resolveSignal(signal, stocks[signal.symbol], day, end, commissionPercent);
      onOutcome?.({ symbol: signal.symbol, sessionIndex: day, ...outcome });
      add(totals, 'all', outcome);
      add(byRegime, signal.regime ?? 'unknown', outcome);
      add(bySector, sectors[signal.symbol] ?? 'Unknown', outcome);
      const turnover = signal.turnover;
      add(byLiquidity, turnover < 2e6 ? '1m-<2m' : turnover < 5e6 ? '2m-<5m' : '>=5m', outcome);
    }
  }
  const groups = map => Object.fromEntries(Object.entries(map).map(([key, value]) => [key, summarize(value)]));
  return { overall: totals.all ? summarize(totals.all) : null,
    byRegime: groups(byRegime), bySector: groups(bySector), byLiquidity: groups(byLiquidity) };
}
