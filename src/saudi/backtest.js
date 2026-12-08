import { RESEARCH_STRATEGIES, analyzeResearchSignal, meetsRiskReward } from './research-strategies.js';
import { analyzeTechnicalOpportunity } from './opportunity-engine.js';
import { assessOhlcvQuality, calculateSaudiPositionSize } from './safety.js';

const finite = value => typeof value === 'number' && Number.isFinite(value);
const round = value => Number(value.toFixed(2));

function timestampKey(candle) {
  const value = Date.parse(candle?.timestamp || candle?.time || '');
  return Number.isFinite(value) ? value : null;
}

function validateSeries(candles, benchmarkCandles) {
  if (!Array.isArray(candles) || candles.length < 52 || !assessOhlcvQuality(candles).eligible) {
    throw new TypeError('At least 52 valid chronological stock OHLCV candles are required.');
  }
  if (!Array.isArray(benchmarkCandles) || benchmarkCandles.length !== candles.length ||
      !assessOhlcvQuality(benchmarkCandles).eligible) {
    throw new TypeError('Matching, valid TASI benchmark candles are required.');
  }
  for (let i = 0; i < candles.length; i++) {
    if (timestampKey(candles[i]) !== timestampKey(benchmarkCandles[i])) {
      throw new TypeError('Stock and TASI candles must have exactly aligned timestamps.');
    }
  }
}

/**
 * Replay the production swing opportunity engine against completed historical
 * daily bars. A signal is evaluated after bar close; execution is simulated at
 * the following session open. Historical replay timestamps are deliberately
 * used as the decision clock so live-data freshness checks remain deterministic.
 *
 * This is a long-only advisory simulation. It never places orders.
 */
export function backtestSaudiTrendStrategy(input = {}) {
  const {
    symbol, candles, benchmarkCandles, capitalSar, riskPercent,
    commissionPercent, slippageBps, evaluationStartIndex = 50, onDecision, researchStrategy = null, historicalScreen = null, historicalBudget = null, historicalRoute = null, historicalQuality = null,
    exitProfile = 'fixed', holdingLimitSessions = null,
    preferences = { style: 'swing', risk: 'balanced', minimumRiskReward: '2', liquidity: 'auto' }
  } = input;

  if (typeof symbol !== 'string' || !/^\d{4,5}$/.test(symbol)) {
    throw new TypeError('A Tadawul symbol is required.');
  }
  validateSeries(candles, benchmarkCandles);
  if (exitProfile !== 'fixed' && exitProfile !== 'smart') throw new TypeError('Unknown exit profile.');
  if (holdingLimitSessions !== null && (!Number.isInteger(holdingLimitSessions) || holdingLimitSessions < 1)) {
    throw new RangeError('Holding limit must be a positive integer number of sessions.');
  }
  if (![capitalSar, riskPercent, commissionPercent, slippageBps].every(Number.isFinite) ||
      capitalSar <= 0 || riskPercent < 0.1 || riskPercent > 5 ||
      commissionPercent < 0 || slippageBps < 0) {
    throw new RangeError('Explicit capital, risk, commission and slippage assumptions are required.');
  }
  if (!Number.isInteger(evaluationStartIndex) || evaluationStartIndex < 50 || evaluationStartIndex >= candles.length) {
    throw new RangeError('Invalid evaluation start index; at least 50 warm-up bars required.');
  }
  if (preferences?.style !== 'swing') {
    throw new TypeError('Historical daily backtesting currently supports the swing recommendation style only.');
  }

  if (researchStrategy !== null && !Object.hasOwn(RESEARCH_STRATEGIES, researchStrategy)) throw new TypeError('Unknown research strategy.');
  const research = researchStrategy === null ? null : RESEARCH_STRATEGIES[researchStrategy];

  if (historicalScreen !== null && typeof historicalScreen !== "function") throw new TypeError("invalid_historical_screen");
  if (historicalBudget !== null && (!Number.isFinite(historicalBudget.reservePercent) || historicalBudget.reservePercent<0 || historicalBudget.reservePercent>=100 || !Number.isFinite(historicalBudget.maxPositionPercent) || historicalBudget.maxPositionPercent<=0 || historicalBudget.maxPositionPercent>100)) throw new TypeError("invalid_historical_budget");
  const trades = [];
  const equityCurve = [];
  let position = null;
  let equity = capitalSar;
  let grossPnlSar = 0;
  let totalCostsSar = 0;
  let peakEquity = capitalSar;
  let maxDrawdownPercent = 0;
  let eligibleSignals = 0;
  let trailingActivations = 0;
  let skillScreenRejected = 0, skillBudgetRejected = 0, routeSkipped = 0, qualityRejected = 0;

  const closePosition = (positionToClose, nominalExit, exitDate, exitReason) => {
    const slipRate = slippageBps / 10000;
    const executedExit = nominalExit * (1 - slipRate);
    const exitCommission = positionToClose.shares * executedExit * commissionPercent / 100;
    const exitSlippage = positionToClose.shares * (nominalExit - executedExit);
    const grossPnl = positionToClose.shares * (nominalExit - positionToClose.nominalEntry);
    const costs = positionToClose.entryCosts + exitCommission + exitSlippage;
    const netPnl = grossPnl - costs;
    equity += netPnl;
    grossPnlSar += grossPnl;
    totalCostsSar += exitCommission + exitSlippage;
    trades.push({
      entryDate: positionToClose.entryDate,
      exitDate,
      entry: round(positionToClose.nominalEntry),
      executedEntry: round(positionToClose.executedEntry),
      exit: round(nominalExit),
      executedExit: round(executedExit),
      stop: round(positionToClose.stop),
      target: round(positionToClose.target),
      shares: positionToClose.shares,
      grossPnlSar: round(grossPnl),
      transactionCostsSar: round(costs),
      pnlSar: round(netPnl),
      exitReason
    });
  };

  // The first possible decision uses 50 completed daily candles. Index i is
  // the execution session; its preceding candle (i - 1) generates the signal.
  for (let i = evaluationStartIndex; i < candles.length; i++) {
    const candle = candles[i];

    if (position) {
      const activeStop = position.trailingStop ?? position.stop;
      const stopHit = candle.low <= activeStop;
      const targetHit = candle.high >= position.target;
      if (stopHit || targetHit) {
        // Conservative intraday ordering if both barriers occur in one bar.
        const stopReason = position.trailingStop === undefined ? 'stop_loss' : 'trailing_stop';
        closePosition(position, stopHit ? Math.min(candle.open, activeStop) : position.target,
          candle.timestamp, stopHit ? stopReason : 'target');
        position = null;
        recordEquity(candle, equity);
        continue;
      }
      if (position.maxHoldingSessions && i - position.entryIndex + 1 >= position.maxHoldingSessions) {
        closePosition(position, candle.close, candle.timestamp, 'time_limit');
        position = null;
        recordEquity(candle, equity);
        continue;
      }
    } else {
      const signalIndex = i - 1;
      const signalCandle = candles[signalIndex];
      const previousBenchmark = benchmarkCandles[signalIndex - 1];
      const signalBenchmark = benchmarkCandles[signalIndex];
      const marketChangePercent = previousBenchmark
        ? (signalBenchmark.close / previousBenchmark.close - 1) * 100
        : null;

      if (finite(marketChangePercent)) {
        const decisionTime = timestampKey(signalCandle);
        const routed = historicalRoute ? historicalRoute(signalCandle.timestamp) : researchStrategy;
        // Bull regime can try the pullback only when the breakout signal is not eligible.
        // Both decisions use the same completed history, never the execution day's prices.
        const strategyForDay = routed==='breakout'&&historicalRoute&&!analyzeResearchSignal('breakout',candles.slice(0,signalIndex+1),benchmarkCandles.slice(0,signalIndex+1)).eligible?'trend_pullback':routed;
        if (historicalRoute && !strategyForDay) { routeSkipped++; recordEquity(candle,equity); continue; }
        const dayResearch = strategyForDay ? RESEARCH_STRATEGIES[strategyForDay] : null;
        const replay = dayResearch ? analyzeResearchSignal(strategyForDay, candles.slice(0,signalIndex+1), benchmarkCandles.slice(0,signalIndex+1)) : analyzeTechnicalOpportunity({
          symbol,
          quote: {
            provider: 'HISTORICAL_REPLAY',
            price: signalCandle.close,
            isDelayed: false,
            sourceTimestamp: signalCandle.timestamp,
            retrievedAt: signalCandle.timestamp
          },
          market: {
            provider: 'HISTORICAL_TASI_REPLAY',
            isDelayed: false,
            changePercent: marketChangePercent,
            timestamp: signalCandle.timestamp
          },
          candles: candles.slice(0, signalIndex + 1),
          preferences,
          riskSettings: { capitalSar: equity, riskPercent }
        }, { nowMs: decisionTime });

        // Read-only diagnostics: copy only the decision metadata, never prices.
        onDecision?.({ eligible: replay.eligible, status: replay.status, reasons: [...replay.reasons], checks: replay.checks?.map(({name, passed}) => ({name, passed})) ?? [] });

        const screenPass = !historicalScreen || !replay.eligible || historicalScreen(symbol,signalCandle.timestamp) === true;
        if (replay.eligible && !screenPass) skillScreenRejected++;
        const qualityPass = !historicalQuality || !replay.eligible || !replay.recommendation || historicalQuality(symbol,signalIndex,replay.recommendation) === true;
        if(replay.eligible&&!qualityPass) qualityRejected++;
        if (replay.eligible && replay.recommendation && screenPass && qualityPass) {
          eligibleSignals++;
          const recommendation = replay.recommendation;
          const signalEntry = signalCandle.close;
          const riskDistance = signalEntry - recommendation.stopLoss;
          const nominalEntry = candle.open;
          const fixedStop = recommendation.stopLoss;
          const fixedTarget = recommendation.target;
          const validEntry = dayResearch
            ? nominalEntry > fixedStop && nominalEntry < fixedTarget &&
              meetsRiskReward(fixedTarget-nominalEntry, nominalEntry-fixedStop, dayResearch.minimumRiskReward)
            : riskDistance > 0 && nominalEntry > riskDistance;
          if (validEntry) {
            // Preserve the engine's ATR/support-derived risk distance across
            // the overnight gap; do not pretend the close was executable.
            const stop = dayResearch ? fixedStop : nominalEntry - riskDistance;
            const target = dayResearch ? fixedTarget : nominalEntry + riskDistance * recommendation.riskReward;
            const sizingInput = {
              capitalSar: equity,
              riskPercent,
              entryPrice: nominalEntry,
              stopPrice: stop,
              commissionPercent,
              slippageBps
            };
            const sizing = calculateSaudiPositionSize({...sizingInput,...(historicalBudget?{reservePercent:historicalBudget.reservePercent,maxPositionPercent:historicalBudget.maxPositionPercent}:{})});
            if (historicalBudget && sizing.shares === 0 && calculateSaudiPositionSize(sizingInput).shares > 0) skillBudgetRejected++;

            if (sizing.shares > 0) {
              const executedEntry = nominalEntry * (1 + slippageBps / 10000);
              const entryCommission = sizing.shares * executedEntry * commissionPercent / 100;
              const entrySlippage = sizing.shares * (executedEntry - nominalEntry);
              const entryCosts = entryCommission + entrySlippage;
              totalCostsSar += entryCosts;
              position = {
                nominalEntry,
                executedEntry,
                stop,
                target,
                shares: sizing.shares,
                entryDate: candle.timestamp,
                entryIndex: i,
                maxHoldingSessions: holdingLimitSessions ?? dayResearch?.maxHoldingSessions,
                entryCosts
              };

              // Entry-day stop/target touches are included; stop wins ties.
              const stopHit = candle.low <= stop;
              const targetHit = candle.high >= target;
              if (stopHit || targetHit) {
                closePosition(position, stopHit ? stop : target, candle.timestamp,
                  stopHit ? 'stop_loss' : 'target');
                position = null;
                recordEquity(candle, equity);
                continue;
              }
              if (position.maxHoldingSessions === 1) {
                closePosition(position, candle.close, candle.timestamp, 'time_limit');
                position = null;
                recordEquity(candle, equity);
                continue;
              }
            }
          }
        }
      }
    }

    // Update after checking existing barriers. The new stop applies next session.
    if (position && exitProfile === 'smart') {
      const initialRisk = position.nominalEntry - position.stop;
      if (candle.close >= position.nominalEntry + initialRisk) {
        if (position.trailingStop === undefined) trailingActivations++;
        position.trailingStop = Math.max(position.trailingStop ?? position.stop, candle.close - initialRisk);
      }
    }

    const markToMarket = position
      ? equity + position.shares * (candle.close - position.nominalEntry) -
        position.entryCosts -
        position.shares * candle.close * (slippageBps / 10000 + (1 - slippageBps / 10000) * commissionPercent / 100)
      : equity;
    recordEquity(candle, markToMarket);
  }

  function recordEquity(candle, markToMarket) {
    equityCurve.push({ timestamp: candle.timestamp, equitySar: markToMarket });
    peakEquity = Math.max(peakEquity, markToMarket);
    if (peakEquity > 0) {
      maxDrawdownPercent = Math.max(maxDrawdownPercent,
        (peakEquity - markToMarket) / peakEquity * 100);
    }
  }

  if (position) {
    const last = candles.at(-1);
    closePosition(position, last.close, last.timestamp, 'end_of_test');
    equityCurve.pop();
    recordEquity(last, equity);
  }

  const benchmarkReturnPercent =
    (benchmarkCandles.at(-1).close / benchmarkCandles[evaluationStartIndex].open - 1) * 100;
  const netReturnPercent = (equity / capitalSar - 1) * 100;
  const grossReturnPercent = ((capitalSar + grossPnlSar) / capitalSar - 1) * 100;
  const wins = trades.filter(trade => trade.pnlSar > 0);
  const losses = trades.filter(trade => trade.pnlSar < 0);
  const grossProfit = wins.reduce((sum, trade) => sum + trade.pnlSar, 0);
  const grossLoss = Math.abs(losses.reduce((sum, trade) => sum + trade.pnlSar, 0));
  const summary = {
    trades: trades.length,
    eligibleSignals,
    ...(exitProfile === 'smart' ? { trailingActivations } : {}),
    ...(historicalScreen || historicalBudget ? {skillScreenRejected,skillBudgetRejected}:{}),
    ...(historicalRoute || historicalQuality ? {routeSkipped,qualityRejected}:{}),
    wins: wins.length,
    losses: losses.length,
    winRatePercent: trades.length ? round(wins.length / trades.length * 100) : null,
    grossStrategyReturnPercent: round(grossReturnPercent),
    netStrategyReturnPercent: round(netReturnPercent),
    benchmarkReturnPercent: round(benchmarkReturnPercent),
    alphaVsTasiPercentagePoints: round(netReturnPercent - benchmarkReturnPercent),
    maxDrawdownPercent: round(maxDrawdownPercent),
    profitFactor: grossLoss > 0 ? round(grossProfit / grossLoss) : null,
    averageWinSar: wins.length ? round(grossProfit / wins.length) : null,
    averageLossSar: losses.length ? round(losses.reduce((sum, trade) => sum + trade.pnlSar, 0) / losses.length) : null,
    endingEquitySar: round(equity),
    transactionCostsSar: round(totalCostsSar)
  };

  return {
    symbol,
    benchmark: 'TASI',
    resultType: 'historical_simulation_not_a_forecast',
    strategy: historicalRoute ? 'research_adaptive' : research ? 'research_'+researchStrategy : 'production_opportunity_engine_swing_replay',
    period: { from: candles[evaluationStartIndex].timestamp, to: candles.at(-1).timestamp },
    assumptions: {
      capitalSar,
      riskPercent,
      commissionPercentPerSide: commissionPercent,
      slippageBpsPerSide: slippageBps,
      entry: 'next_session_open',
      signal: 'completed_daily_bar_only',
      intrabarTieBreak: 'stop_first',
      maxConcurrentPositions: 1,
      ...(exitProfile === 'smart' ? { exitProfile, trailingActivationR: 1, trailingDistanceR: 1 } : {}),
      brokerFeesIncludedInRecommendationEngine: false,
      ...(research ? { fixedSignalStopAndTarget: true } : {}),
      ...(holdingLimitSessions !== null || research ? { maxHoldingSessions: holdingLimitSessions ?? research.maxHoldingSessions } : {})
    },
    summary,
    equityCurve,
    trades
  };
}
