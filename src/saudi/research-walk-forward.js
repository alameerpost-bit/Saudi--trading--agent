import { analyzeTechnicalOpportunity } from './opportunity-engine.js';
import { calculateSaudiPositionSize } from './safety.js';
import { analyzeResearchSignal, meetsRiskReward, RESEARCH_STRATEGIES } from './research-strategies.js';
import { classifyMarket, routeStrategy } from './research-complementary.js';

export const TECHNICAL_FILTERS = Object.freeze(['trend', 'momentum', 'market_context', 'volume']);
export const ASSUMPTIONS = Object.freeze({
  capitalSar: 1000, riskPercent: 1, commissionPercent: 0.15, slippageBps: 10,
  holdingSessions: 10, maxVolumeShare: 0.001, warmup: 50, maxPositions: 1
});
export const POLICIES = Object.freeze([
  'production', 'strict', 'weighted',
  ...TECHNICAL_FILTERS.map(name => `without_${name}`),
  ...Object.keys(RESEARCH_STRATEGIES), 'combined'
]);

export function asCandle(row, timestamp) {
  return typeof row?.[0] === 'number'
    ? { timestamp, open: row[0], high: row[1], low: row[2], close: row[3], volume: row[4] }
    : null;
}

export function appendSession(history, candle) {
  if (!candle) {
    history.length = 0;
    return;
  }
  history.push(candle);
  if (history.length > ASSUMPTIONS.warmup + 1) history.shift();
}

function newDiagnostic() {
  const sequential = ['observed_universe', 'clean_current_bar', 'consecutive_history', 'geometry', 'liquidity', ...TECHNICAL_FILTERS];
  return {
    funnel: Object.fromEntries(sequential.map(name => [name, 0])),
    independentFails: Object.fromEntries(['geometry', 'liquidity', ...TECHNICAL_FILTERS, 'score'].map(name => [name, 0])),
    technicalPopulation: 0,
    completeChecks: 0,
    liquidityOnlyCounterfactual: 0,
    scoreOnlyCounterfactual: 0,
    signals: Object.fromEntries(POLICIES.map(name => [name, 0]))
  };
}

export function evaluatePolicies(checks, scorePass) {
  const hard = checks.geometry && checks.liquidity;
  const strict = TECHNICAL_FILTERS.every(name => checks[name]);
  return {
    production: hard && scorePass && TECHNICAL_FILTERS.slice(0, 3).every(name => checks[name]),
    strict: hard && strict,
    weighted: hard && scorePass,
    ...Object.fromEntries(TECHNICAL_FILTERS.map(omitted => [
      'without_' + omitted, hard && TECHNICAL_FILTERS.every(name => name === omitted || checks[name])
    ]))
  };
}

function technicalAssessment(symbol, history, current, priorBenchmarkClose, benchmarkChange) {
  let assessment;
  analyzeTechnicalOpportunity({
    symbol,
    candles: history,
    quote: { provider: 'LOCAL_HISTORY', price: current.close, isDelayed: false,
      sourceTimestamp: current.timestamp, retrievedAt: current.timestamp },
    market: { timestamp: current.timestamp, isDelayed: false, changePercent: (benchmarkChange / priorBenchmarkClose - 1) * 100 },
    riskSettings: { capitalSar: ASSUMPTIONS.capitalSar, riskPercent: ASSUMPTIONS.riskPercent }
  }, { nowMs: Date.parse(current.timestamp), onTechnicalAssessment: result => { assessment = result; } });
  return assessment;
}

export function scanFold(feed, benchmark, first, end) {
  const diagnostic = newDiagnostic();
  const candidates = Array.from({ length: end - first }, () => new Map(POLICIES.map(policy => [policy, []])));
  for (const [symbol, bars] of Object.entries(feed.stocks)) {
    const history = [];
    let appeared = false;
    for (let session = 0; session < end - 1; session++) {
      const current = asCandle(bars[session], benchmark[session].timestamp);
      // Any observed archive bar, including an event bar, can establish first appearance.
      appeared ||= bars[session][0] !== 'before_first_observation';
      appendSession(history, current);
      if (!appeared || session + 1 < first) continue;
      diagnostic.funnel.observed_universe++;
      if (!current) continue;
      diagnostic.funnel.clean_current_bar++;
      if (history.length < ASSUMPTIONS.warmup) continue;
      diagnostic.funnel.consecutive_history++;
      const assessment = technicalAssessment(symbol, history, current, benchmark[session - 1].close, benchmark[session].close);
      if (!assessment) continue;
      const checks = Object.fromEntries(assessment.checks.map(check => [check.name, check.passed]));
      checks.geometry = assessment.validRiskReward && assessment.stop > 0 && assessment.stop < current.close;
      checks.score = assessment.score >= assessment.minimumScore;
      diagnostic.technicalPopulation++;
      for (const name of Object.keys(diagnostic.independentFails)) {
        diagnostic.independentFails[name] += Number(!checks[name]);
      }
      for (const name of ['geometry', 'liquidity', ...TECHNICAL_FILTERS]) {
        if (!checks[name]) break;
        diagnostic.funnel[name]++;
      }
      const selected = evaluatePolicies(checks, checks.score);
      if (checks.geometry && TECHNICAL_FILTERS.every(name => checks[name])) {
        diagnostic.completeChecks++;
        diagnostic.liquidityOnlyCounterfactual += Number(!checks.liquidity);
      }
      if (checks.geometry && checks.liquidity && TECHNICAL_FILTERS.slice(0, 3).every(name => checks[name])) {
        diagnostic.scoreOnlyCounterfactual += Number(!checks.score);
      }
      const averageVolume = history.slice(-20).reduce((sum, bar) => sum + bar.volume, 0) / 20;
      const signal = { symbol, score: assessment.score, averageVolume, turnover: assessment.averageTradedValue20,
        signalPrice: current.close, stop: assessment.stop, target: assessment.target };
      const day = candidates[session + 1 - first];
      for (const [name, eligible] of Object.entries(selected)) {
        if (eligible) day.get(name).push(signal);
      }
      if (!checks.liquidity) continue;
      const context = benchmark.slice(session - history.length + 1, session + 1);
      const individual = Object.keys(RESEARCH_STRATEGIES).map(name => [name, analyzeResearchSignal(name, history, context)]);
      const route = routeStrategy(classifyMarket(benchmark, session));
      for (const [name, result] of individual) {
        if (!result.eligible) continue;
        const candidate = { ...signal, stop: result.recommendation.stopLoss, target: result.recommendation.target,
          minimumRiskReward: RESEARCH_STRATEGIES[name].minimumRiskReward };
        day.get(name).push(candidate);
        if (name === route) day.get('combined').push(candidate);
      }
    }
  }
  for (const day of candidates) {
    for (const [name, signals] of day) {
      signals.sort((a, b) => b.score - a.score || b.turnover - a.turnover || a.symbol.localeCompare(b.symbol));
      diagnostic.signals[name] += signals.length;
    }
  }
  return { diagnostic, candidates };
}

export function replayCashPortfolio(benchmark, stocks, first, end, candidates, policy) {
  const { capitalSar, riskPercent, commissionPercent, slippageBps, holdingSessions, maxVolumeShare } = ASSUMPTIONS;
  const commission = commissionPercent / 100, slip = slippageBps / 10000;
  let cash = capitalSar, peak = cash, drawdown = 0, position = null;
  let entries = 0, gapRejected = 0, geometryRejected = 0, sizeRejected = 0, unresolved = 0;
  let blockedWhileHolding = 0, exitCosts = 0, entryCosts = 0;
  const pnls = [];

  function exit(price) {
    const proceeds = position.shares * price * (1 - slip);
    const net = proceeds * (1 - commission);
    exitCosts += position.shares * price - net;
    cash += net;
    pnls.push(net - position.outlay);
    position = null;
  }

  for (let day = first; day < end; day++) {
    const signals = candidates[day - first].get(policy);
    if (position) {
      blockedWhileHolding += signals.length;
    } else {
      for (const signal of signals) {
        const bar = asCandle(stocks[signal.symbol][day], benchmark[day].timestamp);
        if (!bar) {
          gapRejected++;
          continue;
        }
        const risk = signal.signalPrice - signal.stop;
        const rewardRatio = (signal.target - signal.signalPrice) / risk;
        const fixedBarriers = signal.minimumRiskReward !== undefined;
        const stop = fixedBarriers ? signal.stop : bar.open - risk;
        const target = fixedBarriers ? signal.target : bar.open + risk * rewardRatio;
        if (!(stop > 0 && stop < bar.open && target > bar.open) ||
            (fixedBarriers && !meetsRiskReward(target - bar.open, bar.open - stop, signal.minimumRiskReward))) {
          geometryRejected++;
          continue;
        }
        if (cash <= 0) {
          sizeRejected++;
          continue;
        }
        const size = calculateSaudiPositionSize({
          capitalSar: cash, cashAvailableSar: cash, riskPercent, entryPrice: bar.open, stopPrice: stop,
          commissionPercent, slippageBps
        });
        const shares = Math.min(size.shares, Math.floor(signal.averageVolume * maxVolumeShare));
        const outlay = shares * bar.open * (1 + slip) * (1 + commission);
        if (shares < 1 || outlay > cash) {
          sizeRejected++;
          continue;
        }
        entries++;
        entryCosts += outlay - shares * bar.open;
        cash -= outlay;
        position = { symbol: signal.symbol, shares, outlay, stop, target, entryDay: day };
        break;
      }
    }
    if (position) {
      const bar = asCandle(stocks[position.symbol][day], benchmark[day].timestamp);
      if (!bar) {
        // No price is invented. Keep the invested cash unavailable; unknown
        // proceeds prevent reporting a complete portfolio-return estimate.
        unresolved++;
        position = null;
      } else if (bar.open <= position.stop) {
        exit(bar.open);
      } else if (bar.open >= position.target) {
        exit(position.target);
      } else if (bar.low <= position.stop) {
        exit(position.stop);
      } else if (bar.high >= position.target) {
        exit(position.target);
      } else if (day - position.entryDay + 1 >= holdingSessions || day === end - 1) {
        exit(bar.close);
      }
    }
    const close = position ? asCandle(stocks[position.symbol][day], benchmark[day].timestamp).close : 0;
    const equity = cash + (position ? position.shares * close * (1 - slip) * (1 - commission) : 0);
    peak = Math.max(peak, equity);
    drawdown = Math.max(drawdown, (peak - equity) / peak * 100);
  }
  const profit = pnls.reduce((sum, pnl) => sum + Math.max(0, pnl), 0);
  const loss = pnls.reduce((sum, pnl) => sum + Math.max(0, -pnl), 0);
  return {
    entries, closedTrades: pnls.length, unresolved, gapRejected, geometryRejected, sizeRejected, blockedWhileHolding,
    closedNetPnlSar: profit - loss, costsSar: entryCosts + exitCosts,
    netReturnPct: unresolved ? null : (cash / capitalSar - 1) * 100,
    maxDrawdownPct: unresolved ? null : drawdown,
    closedTradesProfitFactor: loss > 0 ? profit / loss : null
  };
}
