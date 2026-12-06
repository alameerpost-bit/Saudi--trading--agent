import { assessOhlcvQuality, calculateSaudiPositionSize } from './safety.js';

const mean = values => values.reduce((sum, value) => sum + value, 0) / values.length;
function movingAverage(values, end, period) {
  if (end + 1 < period) return null;
  return mean(values.slice(end - period + 1, end + 1));
}
function trueRange(candle, previous) {
  return Math.max(candle.high - candle.low, Math.abs(candle.high - previous.close), Math.abs(candle.low - previous.close));
}
function averageTrueRange(candles, end, period = 14) {
  if (end < period) return null;
  const values = [];
  for (let i = end - period + 1; i <= end; i++) values.push(trueRange(candles[i], candles[i - 1]));
  return mean(values);
}

/**
 * Conservative long-only SMA trend backtest. Signals use completed bars and
 * entries occur on the following bar open. If stop and target are both touched
 * within one candle, stop is assumed first (worst-case intrabar ordering).
 */
export function backtestSaudiTrendStrategy(input = {}) {
  const { symbol, candles, benchmarkCandles, capitalSar, riskPercent, commissionPercent, slippageBps } = input;
  if (typeof symbol !== 'string' || !/^\d{4,5}$/.test(symbol)) throw new TypeError('A Tadawul symbol is required.');
  if (!Array.isArray(candles) || candles.length < 60 || !assessOhlcvQuality(candles).eligible) {
    throw new TypeError('At least 60 valid chronological OHLCV candles are required.');
  }
  if (!Array.isArray(benchmarkCandles) || benchmarkCandles.length !== candles.length ||
      !assessOhlcvQuality(benchmarkCandles).eligible) {
    throw new TypeError('Matching, valid TASI benchmark candles are required.');
  }
  if (![capitalSar, riskPercent, commissionPercent, slippageBps].every(Number.isFinite) ||
      capitalSar <= 0 || riskPercent <= 0 || riskPercent > 5 ||
      commissionPercent < 0 || slippageBps < 0) {
    throw new RangeError('Explicit capital, risk, commission and slippage assumptions are required.');
  }

  const trades = [];
  let position = null;
  let equity = capitalSar;
  let peak = capitalSar;
  let maxDrawdownPercent = 0;
  let totalCostsSar = 0;
  const closes = candles.map(candle => candle.close);

  for (let i = 50; i < candles.length - 1; i++) {
    const candle = candles[i];
    if (position) {
      const stopHit = candle.low <= position.stop;
      const targetHit = candle.high >= position.target;
      if (stopHit || targetHit) {
        const exitPrice = stopHit ? position.stop : position.target;
        const exitGross = position.shares * exitPrice;
        const exitCosts = exitGross * (commissionPercent / 100 + slippageBps / 10000);
        const pnl = position.shares * (exitPrice - position.entry) - position.entryCosts - exitCosts;
        equity += pnl;
        totalCostsSar += exitCosts;
        trades.push({
          entryDate: position.entryDate, exitDate: candle.timestamp,
          entry: position.entry, exit: exitPrice, stop: position.stop, target: position.target,
          shares: position.shares, pnlSar: Number(pnl.toFixed(2)),
          exitReason: stopHit ? 'stop_loss' : 'target'
        });
        position = null;
      }
    }
    if (!position) {
      const fastNow = movingAverage(closes, i, 20), slowNow = movingAverage(closes, i, 50);
      const fastPrevious = movingAverage(closes, i - 1, 20), slowPrevious = movingAverage(closes, i - 1, 50);
      if (fastNow > slowNow && fastPrevious <= slowPrevious && closes[i] > fastNow) {
        const next = candles[i + 1];
        const entry = next.open;
        const atr = averageTrueRange(candles, i);
        if (!Number.isFinite(atr) || atr <= 0) continue;
        const stop = entry - atr * 1.5;
        const sizing = calculateSaudiPositionSize({
          capitalSar: equity, riskPercent, entryPrice: entry, stopPrice: stop,
          commissionPercent, slippageBps
        });
        if (sizing.shares < 1) continue;
        position = {
          entry, stop, target: entry + (entry - stop) * 2,
          shares: sizing.shares, entryDate: next.timestamp,
          entryCosts: sizing.entryFeesAndSlippageSar
        };
        totalCostsSar += sizing.entryFeesAndSlippageSar;
      }
    }
    const markToMarketEquity = position
      ? equity + position.shares * (candle.close - position.entry) - position.entryCosts -
        position.shares * candle.close * (commissionPercent / 100 + slippageBps / 10000)
      : equity;
    peak = Math.max(peak, markToMarketEquity);
    maxDrawdownPercent = Math.max(maxDrawdownPercent, (peak - markToMarketEquity) / peak * 100);
  }

  if (position) {
    const last = candles.at(-1), exitGross = position.shares * last.close;
    const exitCosts = exitGross * (commissionPercent / 100 + slippageBps / 10000);
    const pnl = position.shares * (last.close - position.entry) - position.entryCosts - exitCosts;
    equity += pnl; totalCostsSar += exitCosts;
    trades.push({
      entryDate: position.entryDate, exitDate: last.timestamp,
      entry: position.entry, exit: last.close, stop: position.stop, target: position.target,
      shares: position.shares, pnlSar: Number(pnl.toFixed(2)), exitReason: 'end_of_test'
    });
  }

  const first = benchmarkCandles[0].close, last = benchmarkCandles.at(-1).close;
  const costRate = commissionPercent / 100 + slippageBps / 10000;
  const benchmarkReturnPercent = ((last * (1 - costRate) / (first * (1 + costRate))) - 1) * 100;
  const strategyReturnPercent = (equity / capitalSar - 1) * 100;
  const wins = trades.filter(trade => trade.pnlSar > 0).length;
  return {
    symbol, benchmark: 'TASI', resultType: 'historical_simulation_not_a_forecast',
    period: { from: candles[0].timestamp, to: candles.at(-1).timestamp },
    assumptions: { capitalSar, riskPercent, commissionPercentPerSide: commissionPercent, slippageBpsPerSide: slippageBps, entry: 'next_bar_open', intrabarTieBreak: 'stop_first', maxConcurrentPositions: 1 },
    summary: {
      trades: trades.length, wins, losses: trades.length - wins,
      winRatePercent: trades.length ? Number((wins / trades.length * 100).toFixed(2)) : null,
      strategyReturnPercent: Number(strategyReturnPercent.toFixed(2)),
      benchmarkReturnPercent: Number(benchmarkReturnPercent.toFixed(2)),
      alphaVsTasiPercentagePoints: Number((strategyReturnPercent - benchmarkReturnPercent).toFixed(2)),
      maxDrawdownPercent: Number(maxDrawdownPercent.toFixed(2)),
      endingEquitySar: Number(equity.toFixed(2)),
      transactionCostsSar: Number(totalCostsSar.toFixed(2))
    },
    trades
  };
}
