import { assessMarketDataQuality, assessOhlcvQuality, calculateSaudiPositionSize } from './safety.js';

const ALLOWED = {
  style: new Set(['swing', 'scalp', 'invest', 'all']),
  risk: new Set(['conservative', 'balanced', 'high']),
  minimumRiskReward: new Set(['1.5', '2', '3']),
  liquidity: new Set(['auto', 'high', 'medium'])
};
const finite = value => typeof value === 'number' && Number.isFinite(value);
const average = values => values.reduce((sum, value) => sum + value, 0) / values.length;

function normalizePreferences(input = {}) {
  const preferences = {
    style: input.style ?? 'swing',
    risk: input.risk ?? 'balanced',
    minimumRiskReward: String(input.minimumRiskReward ?? '2'),
    liquidity: input.liquidity ?? 'auto'
  };
  for (const [key, allowed] of Object.entries(ALLOWED)) {
    if (!allowed.has(preferences[key])) throw new TypeError('Invalid recommendation preference: ' + key);
  }
  return preferences;
}

function sma(values, period) {
  if (values.length < period) return null;
  return average(values.slice(-period));
}

function rsi(values, period = 14) {
  if (values.length <= period) return null;
  let gains = 0, losses = 0;
  for (let i = values.length - period; i < values.length; i++) {
    const change = values[i] - values[i - 1];
    if (change > 0) gains += change;
    else losses -= change;
  }
  if (losses === 0) return gains === 0 ? 50 : 100;
  const rs = (gains / period) / (losses / period);
  return 100 - (100 / (1 + rs));
}

function atr(candles, period = 14) {
  if (candles.length <= period) return null;
  const ranges = [];
  for (let i = 1; i < candles.length; i++) {
    const candle = candles[i], previous = candles[i - 1];
    ranges.push(Math.max(candle.high - candle.low, Math.abs(candle.high - previous.close), Math.abs(candle.low - previous.close)));
  }
  return average(ranges.slice(-period));
}

function blocked(symbol, reasons, context = {}) {
  return {
    symbol, market: 'Tadawul', currency: 'SAR',
    resultType: 'advisory_analysis_only_no_order',
    status: 'BLOCKED', eligible: false, reasons,
    source: context.source ?? null,
    sourceTimestamp: context.sourceTimestamp ?? null,
    analyzedAt: new Date(context.nowMs ?? Date.now()).toISOString(),
    tradingEnabled: false
  };
}

/**
 * Deterministic technical opportunity assessment. Caller must supply normalized
 * provider data; this function never fetches data and never submits orders.
 */
export function analyzeTechnicalOpportunity(input = {}, options = {}) {
  const { symbol, quote, market, candles, riskSettings, transactionCosts, fundamentals } = input;
  const nowMs = Number.isFinite(options.nowMs) ? options.nowMs : Date.now();
  if (typeof symbol !== 'string' || !/^\d{4,5}$/.test(symbol)) throw new TypeError('A valid Tadawul symbol is required.');
  const preferences = normalizePreferences(input.preferences);
  const reasons = [];

  const quoteQuality = assessMarketDataQuality(quote && {
    provider: quote.provider, symbol, isDelayed: quote.isDelayed,
    sourceTimestamp: quote.sourceTimestamp, retrievedAt: quote.retrievedAt
  }, { nowMs, maxAgeSeconds: options.maxQuoteAgeSeconds ?? 60 });
  if (!quoteQuality.eligible) reasons.push(...quoteQuality.reasons.map(reason => 'quote_' + reason));

  const marketTimestamp = Date.parse(market?.timestamp || '');
  if (!market || market.isDelayed !== false || !Number.isFinite(marketTimestamp)) reasons.push('tasi_data_missing_or_delay_status_unknown');
  else if (marketTimestamp > nowMs + 5000) reasons.push('tasi_timestamp_in_future');
  else if (nowMs - marketTimestamp > (options.maxMarketAgeSeconds ?? 60) * 1000) reasons.push('tasi_data_stale');
  if (!finite(market?.changePercent)) reasons.push('tasi_change_percent_missing');

  const candleQuality = assessOhlcvQuality(candles);
  if (!candleQuality.eligible) reasons.push(...candleQuality.reasons.map(reason => 'candles_' + reason));
  const minimumCandles = preferences.style === 'invest' ? 100 : preferences.style === 'scalp' ? 60 : 50;
  if (!Array.isArray(candles) || candles.length < minimumCandles) reasons.push('insufficient_candles_' + minimumCandles);

  if (preferences.style === 'invest') {
    if (fundamentals?.usableForAutomatedFundamentalScoring !== true) {
      reasons.push('verified_fundamentals_required_for_investment_style');
    } else {
      const metrics = fundamentals.metrics || {};
      if (![metrics.revenueGrowthYoY, metrics.netMargin, metrics.pe].every(finite)) {
        reasons.push('complete_verified_fundamental_metrics_required');
      } else if (metrics.revenueGrowthYoY < 0 || metrics.netMargin <= 0 || metrics.pe <= 0) {
        reasons.push('fundamental_quality_threshold_not_met');
      }
    }
  }
  if (preferences.style === 'all') reasons.push('multi_timeframe_analysis_not_implemented');
  if (!riskSettings || !finite(riskSettings.capitalSar) || riskSettings.capitalSar <= 0 ||
      !finite(riskSettings.riskPercent) || riskSettings.riskPercent < 0.1 || riskSettings.riskPercent > 5) {
    reasons.push('valid_capital_and_risk_settings_required');
  }
  if (!transactionCosts || !finite(transactionCosts.commissionPercent) ||
      !finite(transactionCosts.slippageBps) || transactionCosts.commissionPercent < 0 ||
      transactionCosts.slippageBps < 0) {
    reasons.push('verified_commission_and_slippage_assumptions_required');
  }

  const prices = Array.isArray(candles) ? candles.map(candle => candle.close) : [];
  const last = candles?.at?.(-1);
  const entry = quote?.price;
  if (!finite(entry) || entry <= 0) reasons.push('valid_current_quote_required');
  if (last && finite(entry) && Math.abs(entry - last.close) / last.close > (options.maxQuoteCandleDeviationPercent ?? 3) / 100) {
    reasons.push('quote_and_latest_candle_diverge');
  }
  if (reasons.length) return blocked(symbol, [...new Set(reasons)], {
    source: quote?.provider, sourceTimestamp: quote?.sourceTimestamp, nowMs
  });

  const closes = prices;
  const sma20 = sma(closes, 20), sma50 = sma(closes, 50);
  const rsi14 = rsi(closes, 14), atr14 = atr(candles, 14);
  const recent = candles.slice(-20);
  const averageTradedValue20 = average(recent.map(candle => candle.close * candle.volume));
  const minimumTradedValue = preferences.liquidity === 'high' ? 5000000 :
    preferences.liquidity === 'medium' ? 2000000 : 1000000;
  const support20 = Math.min(...recent.map(candle => candle.low));
  const resistance20 = Math.max(...recent.map(candle => candle.high));
  const technical = {
    sma20, sma50, rsi14, atr14, averageTradedValue20,
    support20, resistance20,
    trend: sma20 > sma50 && entry > sma20 ? 'bullish' : 'not_confirmed'
  };

  const riskBands = {
    conservative: { minRsi: 50, maxRsi: 65, minScore: 4 },
    balanced: { minRsi: 45, maxRsi: 70, minScore: 3 },
    high: { minRsi: 40, maxRsi: 75, minScore: 2 }
  };
  const band = riskBands[preferences.risk];
  const scoreChecks = [
    { name: 'trend', passed: technical.trend === 'bullish', weight: 2 },
    { name: 'momentum', passed: rsi14 >= band.minRsi && rsi14 <= band.maxRsi, weight: 1 },
    { name: 'liquidity', passed: averageTradedValue20 >= minimumTradedValue, weight: 1 },
    { name: 'market_context', passed: market.changePercent >= -0.5, weight: 1 },
    { name: 'volume', passed: average(recent.slice(-5).map(c => c.volume)) >= average(recent.slice(0, 15).map(c => c.volume)), weight: 1 }
  ];
  const score = scoreChecks.reduce((sum, check) => sum + (check.passed ? check.weight : 0), 0);
  const maxScore = scoreChecks.reduce((sum, check) => sum + check.weight, 0);
  const riskDistance = Math.max(atr14 * 1.5, entry * 0.01);
  const stop = Math.min(entry - riskDistance, support20 * 0.995);
  const riskPerShare = entry - stop;
  const target = entry + riskPerShare * Number(preferences.minimumRiskReward);
  const actualRiskReward = (target - entry) / riskPerShare;

  if (score < band.minScore) reasons.push('technical_score_below_risk_profile_threshold');
  if (averageTradedValue20 < minimumTradedValue) reasons.push('liquidity_below_selected_threshold');
  if (technical.trend !== 'bullish') reasons.push('bullish_trend_not_confirmed');
  if (rsi14 < band.minRsi || rsi14 > band.maxRsi) reasons.push('momentum_outside_selected_risk_band');
  if (market.changePercent < -0.5) reasons.push('tasi_market_context_weak');
  if (actualRiskReward < Number(preferences.minimumRiskReward)) reasons.push('risk_reward_below_user_minimum');

  let sizing = null;
  try {
    sizing = calculateSaudiPositionSize({
      capitalSar: riskSettings.capitalSar, riskPercent: riskSettings.riskPercent,
      entryPrice: entry, stopPrice: stop,
      commissionPercent: transactionCosts.commissionPercent,
      slippageBps: transactionCosts.slippageBps
    });
    if (sizing.shares < 1) reasons.push('position_size_below_one_share');
  } catch { reasons.push('position_sizing_failed'); }

  const eligible = reasons.length === 0;
  return {
    symbol, market: 'Tadawul', currency: 'SAR',
    resultType: 'advisory_analysis_only_no_order',
    status: eligible ? 'CANDIDATE_REQUIRES_USER_APPROVAL' : 'NO_RECOMMENDATION',
    eligible, reasons,
    recommendation: eligible ? {
      side: 'BUY_CANDIDATE', entry: Number(entry.toFixed(2)),
      target: Number(target.toFixed(2)), stopLoss: Number(stop.toFixed(2)),
      riskReward: Number(actualRiskReward.toFixed(2)),
      quantity: sizing.shares, estimatedCostSar: Number(sizing.estimatedCostSar.toFixed(2)),
      estimatedRiskSar: Number(sizing.estimatedRiskSar.toFixed(2)),
      confidenceScore: Number((score / maxScore * 100).toFixed(1)),
      technical, checks: scoreChecks
    } : null,
    technical, checks: scoreChecks,
    source: quote.provider, sourceTimestamp: quote.sourceTimestamp,
    marketSource: market.provider || null, marketTimestamp: market.timestamp,
    analyzedAt: new Date(nowMs).toISOString(),
    preferences, riskSettings,
    costAssumptions: transactionCosts,
    tradingEnabled: false,
    userApprovalRequired: true
  };
}
