import { analyzeTechnicalOpportunity } from './opportunity-engine.js';
import { calculateSaudiPositionSize } from './safety.js';
import { analyzeResearchSignal, meetsRiskReward, RESEARCH_STRATEGIES } from './research-strategies.js';
import { classifyMarket, momentumLiquidity, routeStrategy, signalQuality } from './research-complementary.js';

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
    advisoryParity: { compared: 0, agreed: 0, historicalOnly: 0, advisoryOnly: 0, historicalOnlyReasons: {} },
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
  const advisory = analyzeTechnicalOpportunity({
    symbol,
    candles: history,
    quote: { provider: 'LOCAL_HISTORY', price: current.close, isDelayed: false,
      sourceTimestamp: current.timestamp, retrievedAt: current.timestamp },
    market: { timestamp: current.timestamp, isDelayed: false, changePercent: (benchmarkChange / priorBenchmarkClose - 1) * 100 },
    riskSettings: { capitalSar: ASSUMPTIONS.capitalSar, riskPercent: ASSUMPTIONS.riskPercent }
  }, { nowMs: Date.parse(current.timestamp), onTechnicalAssessment: result => { assessment = result; } });
  return assessment && { ...assessment, advisory };
}

export const COMPLEMENTARY_ENTRY_POLICIES = Object.freeze([
  'breakout_regime', 'breakout_momentum', 'breakout_quality', 'breakout_budget'
]);

export function scanFold(feed, benchmark, first, end, { includeSkills = false } = {}) {
  const policies = includeSkills ? [...POLICIES, ...COMPLEMENTARY_ENTRY_POLICIES] : POLICIES;
  const diagnostic = newDiagnostic();
  for (const policy of COMPLEMENTARY_ENTRY_POLICIES) {
    if (includeSkills) diagnostic.signals[policy] = 0;
  }
  const regimes = new Map();
  const candidates = Array.from({ length: end - first }, () => new Map(policies.map(policy => [policy, []])));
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
      const parity = diagnostic.advisoryParity;
      parity.compared++;
      if (selected.production === assessment.advisory.eligible) parity.agreed++;
      else if (selected.production) {
        parity.historicalOnly++;
        for (const reason of assessment.advisory.reasons) {
          parity.historicalOnlyReasons[reason] = (parity.historicalOnlyReasons[reason] ?? 0) + 1;
        }
      } else parity.advisoryOnly++;

      if (checks.geometry && TECHNICAL_FILTERS.every(name => checks[name])) {
        diagnostic.completeChecks++;
        diagnostic.liquidityOnlyCounterfactual += Number(!checks.liquidity);
      }
      if (checks.geometry && checks.liquidity && TECHNICAL_FILTERS.slice(0, 3).every(name => checks[name])) {
        diagnostic.scoreOnlyCounterfactual += Number(!checks.score);
      }
      const averageVolume = history.slice(-20).reduce((sum, bar) => sum + bar.volume, 0) / 20;
      if (!regimes.has(session)) regimes.set(session, classifyMarket(benchmark, session));
      const regime = regimes.get(session);
      const signal = { symbol, score: assessment.score, averageVolume, turnover: assessment.averageTradedValue20,
        regime: regime.highVolatility ? 'high-volatility' : regime.state,
        signalPrice: current.close, stop: assessment.stop, target: assessment.target };
      const day = candidates[session + 1 - first];
      for (const [name, eligible] of Object.entries(selected)) {
        if (eligible) day.get(name).push(signal);
      }
      if (!checks.liquidity) continue;
      const context = benchmark.slice(session - history.length + 1, session + 1);
      const individual = Object.keys(RESEARCH_STRATEGIES).map(name => [name, analyzeResearchSignal(name, history, context)]);
      const route = routeStrategy(regime);
      for (const [name, result] of individual) {
        if (!result.eligible) continue;
        const candidate = { ...signal, stop: result.recommendation.stopLoss, target: result.recommendation.target,
          minimumRiskReward: RESEARCH_STRATEGIES[name].minimumRiskReward };
        day.get(name).push(candidate);
        if (name === route) day.get('combined').push(candidate);
        if (includeSkills && name === 'breakout') {
          if (route === 'breakout') day.get('breakout_regime').push(candidate);
          if (momentumLiquidity(history, context, history.length - 1).pass) day.get('breakout_momentum').push(candidate);
          if (signalQuality(history, history.length - 1, result.recommendation).pass) day.get('breakout_quality').push(candidate);
          day.get('breakout_budget').push(candidate);
        }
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

export function entryAtOpen(signal, bar) {
  if (!bar) return null;
  const risk = signal.signalPrice - signal.stop;
  const fixed = signal.minimumRiskReward !== undefined;
  const stop = fixed ? signal.stop : bar.open - risk;
  const target = fixed ? signal.target : bar.open + risk * ((signal.target - signal.signalPrice) / risk);
  if (!(stop > 0 && stop < bar.open && target > bar.open) ||
      (fixed && !meetsRiskReward(target - bar.open, bar.open - stop, signal.minimumRiskReward))) return null;
  return { stop, target };
}

export function fixedExitPrice(bar, position, day, end) {
  if (bar.open <= position.stop) return bar.open;
  // The target order is credited at its limit even for a favorable gap.
  if (bar.open >= position.target) return position.target;
  if (bar.low <= position.stop) return position.stop;
  if (bar.high >= position.target) return position.target;
  if (day - position.entryDay + 1 >= ASSUMPTIONS.holdingSessions || day === end - 1) return bar.close;
  return null;
}

export function replayCashPortfolio(benchmark, stocks, first, end, candidates, policy, options = {}) {
  const {
    capitalSar = ASSUMPTIONS.capitalSar, commissionPercent = ASSUMPTIONS.commissionPercent,
    reservePercent = 0, maxPositionPercent = 100, onDisposition
  } = options;
  const { riskPercent, slippageBps, maxVolumeShare } = ASSUMPTIONS;
  const commission = commissionPercent / 100, slip = slippageBps / 10000;
  let cash = capitalSar, peak = cash, drawdown = 0, position = null;
  let entries = 0, unresolved = 0, lockedOutlaySar = 0;
  let exitCosts = 0, entryCosts = 0;
  let totalClosingExposurePct = 0, peakEntryCashUsedPct = 0;
  const rejections = { openPosition: 0, lowerRank: 0, invalidBar: 0, geometry: 0,
    exhaustedCash: 0, sharePrice: 0, riskBudget: 0, participation: 0, positionCap: 0 };
  const pnls = [];
  function reject(signal, day, reason) {
    rejections[reason]++;
    onDisposition?.({ symbol: signal.symbol, session: benchmark[day].timestamp, reason });
  }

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
      for (const signal of signals) reject(signal, day, 'openPosition');
    } else {
      for (const [rank, signal] of signals.entries()) {
        const bar = asCandle(stocks[signal.symbol][day], benchmark[day].timestamp);
        if (!bar) {
          reject(signal, day, 'invalidBar');
          continue;
        }
        const barriers = entryAtOpen(signal, bar);
        if (!barriers) {
          reject(signal, day, 'geometry');
          continue;
        }
        if (cash <= 0) {
          reject(signal, day, 'exhaustedCash');
          continue;
        }
        const size = calculateSaudiPositionSize({
          capitalSar: cash, cashAvailableSar: cash, riskPercent, entryPrice: bar.open, stopPrice: barriers.stop,
          commissionPercent, slippageBps, reservePercent, maxPositionPercent
        });
        const participationLimit = Math.floor(signal.averageVolume * maxVolumeShare);
        const shares = Math.min(size.shares, participationLimit);
        const outlay = shares * bar.open * (1 + slip) * (1 + commission);
        if (shares < 1 || outlay > cash) {
          let reason = 'positionCap';
          if (!size.limits.sharesByCash || outlay > cash) reason = 'sharePrice';
          else if (!size.limits.sharesByRisk) reason = 'riskBudget';
          else if (!participationLimit) reason = 'participation';
          reject(signal, day, reason);
          continue;
        }
        entries++;
        onDisposition?.({ symbol: signal.symbol, session: benchmark[day].timestamp, reason: 'filled', shares });
        for (const remaining of signals.slice(rank + 1)) reject(remaining, day, 'lowerRank');
        entryCosts += outlay - shares * bar.open;
        peakEntryCashUsedPct = Math.max(peakEntryCashUsedPct, outlay / cash * 100);
        cash -= outlay;
        position = { symbol: signal.symbol, shares, outlay, ...barriers, entryDay: day };
        break;
      }
    }
    if (position) {
      const bar = asCandle(stocks[position.symbol][day], benchmark[day].timestamp);
      if (!bar) {
        unresolved++;
        lockedOutlaySar += position.outlay;
        position = null;
      } else {
        const exitPrice = fixedExitPrice(bar, position, day, end);
        if (exitPrice !== null) exit(exitPrice);
      }
    }
    const close = position ? asCandle(stocks[position.symbol][day], benchmark[day].timestamp).close : 0;
    const exposure = position ? position.shares * close * (1 - slip) * (1 - commission) : 0;
    const equity = cash + exposure;
    if (equity > 0) totalClosingExposurePct += exposure / equity * 100;
    peak = Math.max(peak, equity);
    drawdown = Math.max(drawdown, (peak - equity) / peak * 100);
  }
  const profit = pnls.reduce((sum, pnl) => sum + Math.max(0, pnl), 0);
  const loss = pnls.reduce((sum, pnl) => sum + Math.max(0, -pnl), 0);
  return {
    entries, closedTrades: pnls.length, unresolved, lockedOutlaySar, rejections,
    gapRejected: rejections.invalidBar, geometryRejected: rejections.geometry,
    sizeRejected: rejections.exhaustedCash + rejections.sharePrice + rejections.riskBudget + rejections.participation + rejections.positionCap,
    blockedWhileHolding: rejections.openPosition,
    closedNetPnlSar: profit - loss, costsSar: entryCosts + exitCosts,
    netReturnPct: unresolved ? null : (cash / capitalSar - 1) * 100,
    maxDrawdownPct: unresolved ? null : drawdown,
    meanClosingExposurePct: unresolved ? null : totalClosingExposurePct / (end - first),
    peakEntryCashUsedPct,
    zeroRecoveryStressReturnPct: (cash / capitalSar - 1) * 100,
    closedTradesProfitFactor: loss > 0 ? profit / loss : null
  };
}
