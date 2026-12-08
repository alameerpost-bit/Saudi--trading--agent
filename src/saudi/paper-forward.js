import { createHash } from 'node:crypto';
import { assessOhlcvQuality, calculateSaudiPositionSize } from './safety.js';
import { ASSUMPTIONS, entryAtOpen, fixedExitPrice } from './research-walk-forward.js';

const providerNames = new Set(['SAHMK', 'ARGAAM_PRODUCTION']);
const formatDay = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Riyadh', year: 'numeric', month: '2-digit', day: '2-digit' });
const dayOf = ms => formatDay.format(ms);
const dayPattern = /^\d{4}-\d{2}-\d{2}$/;
const symbolPattern = /^\d{4,5}$/;
const slip = ASSUMPTIONS.slippageBps / 10000;
const freezePattern = /^[0-9a-f]{40}$/;
const currentTime = ms => Number.isFinite(ms) ? ms : Date.now();

function validSession(date) {
  if (typeof date !== 'string' || !dayPattern.test(date)) return false;
  const utc = new Date(date + 'T00:00:00Z');
  return Number.isFinite(+utc) && utc.toISOString().slice(0, 10) === date && ![5, 6].includes(utc.getUTCDay());
}

export function createPaperState(calendar, freezeId, time) {
  const now = currentTime(time);
  const today = dayOf(now);
  if (!freezePattern.test(freezeId) || !Array.isArray(calendar) || !calendar.length ||
      calendar.some((session, i) => !validSession(session) || session <= today || (i > 0 && session <= calendar[i - 1]))) {
    throw new Error('Supply a version and an ordered, verified calendar of strictly future sessions.');
  }
  return {
    schemaVersion: 1, freezeId, openedAt: new Date(now).toISOString(), calendar: [...calendar],
    initialCash: ASSUMPTIONS.capitalSar, cash: ASSUMPTIONS.capitalSar, pending: null, position: null, locked: [],
    events: [], commissionPercent: 0, slippageBps: ASSUMPTIONS.slippageBps, tradingEnabled: false
  };
}

function closeCapturedCandidate(candidate, session, now) {
  const analyzed = Date.parse(candidate?.analyzedAt);
  const quote = Date.parse(candidate?.sourceTimestamp), market = Date.parse(candidate?.marketTimestamp);
  const rec = candidate?.recommendation;
  const dateStart = Date.parse(session + 'T14:59:00+03:00');
  const dateEnd = Date.parse(session + 'T15:20:00+03:00');
  if (!candidate || candidate.tradingEnabled !== false || candidate.userApprovalRequired !== true ||
      candidate.resultType !== 'advisory_analysis_only_no_order' ||
      candidate.status !== 'CANDIDATE_REQUIRES_USER_APPROVAL' || candidate.eligible !== true ||
      candidate.marketSource !== candidate.provider || candidate.market !== 'Tadawul' || candidate.currency !== 'SAR' || candidate.interval !== '1d' ||
      !symbolPattern.test(candidate.symbol) || !providerNames.has(candidate.provider) || candidate.source !== candidate.provider ||
      !(analyzed >= dateStart && analyzed <= dateEnd && analyzed <= now) ||
      ![quote, market].every(timestamp => timestamp <= analyzed && timestamp >= analyzed - 60_000) ||
      candidate.preferences?.style !== 'swing' || candidate.preferences?.risk !== 'balanced' ||
      candidate.preferences?.minimumRiskReward !== '2' || candidate.preferences?.liquidity !== 'auto' ||
      candidate.riskSettings?.capitalSar !== ASSUMPTIONS.capitalSar || candidate.riskSettings?.riskPercent !== ASSUMPTIONS.riskPercent ||
      rec?.side !== 'BUY_CANDIDATE' || ![rec.entry, rec.stopLoss, rec.target, rec.confidenceScore].every(Number.isFinite) ||
      !(rec.stopLoss > 0 && rec.stopLoss < rec.entry && rec.target > rec.entry) ||
      !Number.isFinite(rec.technical?.averageTradedValue20) || rec.technical.averageTradedValue20 < 1_000_000 ||
      !Number.isFinite(candidate.observedAverageVolume20) || candidate.observedAverageVolume20 <= 0 ||
      typeof candidate.captureEvidence !== 'string' || !candidate.captureEvidence.trim()) {
    throw new Error('Candidate does not match the frozen daily recommendation and capture contract.');
  }
  return {
    symbol: candidate.symbol, signalPrice: rec.entry, stop: rec.stopLoss, target: rec.target,
    score: rec.confidenceScore, turnover: rec.technical.averageTradedValue20,
    capturedAt: candidate.analyzedAt, averageVolume: candidate.observedAverageVolume20, captureEvidence: candidate.captureEvidence
  };
}

export function assessPaperBar(input, session) {
  if (!input || input.session !== session || !input.evidence?.trim?.()) {
    return { indicatorUsable: false, executionUsable: false, reason: 'missing_session_evidence' };
  }
  const bar = { open: input.open, high: input.high, low: input.low, close: input.close, volume: input.volume, timestamp: session };
  if (!assessOhlcvQuality([bar]).eligible || input.corporateAction !== false) {
    return { indicatorUsable: false, executionUsable: false, reason: 'invalid_ohlcv_or_corporate_action' };
  }
  if (bar.volume === 0) {
    return { indicatorUsable: false, executionUsable: false, reason: 'zero_volume_no_verified_trade' };
  }
  if (input.priceBasis !== 'nominal_unadjusted') {
    return { indicatorUsable: input.priceBasis === 'split_adjusted',
      executionUsable: false, reason: 'nominal_price_not_verified' };
  }
  return { indicatorUsable: true, executionUsable: true, bar };
}

function settlePosition(state, event, price) {
  const { shares, outlaySar } = state.position;
  const proceedsSar = shares * price * (1 - slip);
  state.cash += proceedsSar;
  event.exit = { symbol: state.position.symbol, price, shares, proceedsSar, pnlSar: proceedsSar - outlaySar };
  state.position = null;
}

export function advancePaperState(original, packet, time) {
  const now = currentTime(time);
  const { session, missed = false, candidates = [], bars = {} } = packet;
  if (original?.schemaVersion !== 1 || original.tradingEnabled !== false || !validSession(session) ||
      typeof missed !== 'boolean' || !Array.isArray(candidates) || !bars || Array.isArray(bars) ||
      typeof bars !== 'object' || (missed && (candidates.length || Object.keys(bars).length))) {
    throw new Error('Invalid paper session.');
  }
  const digest = createHash('sha256').update(JSON.stringify(packet)).digest('hex');
  const existing = original.events.find(event => event.session === session);
  if (existing) {
    if (existing.digest !== digest) throw new Error('A recorded session cannot be replaced.');
    return original;
  }
  const index = original.events.length;
  if (original.calendar[index] !== session || session <= dayOf(Date.parse(original.openedAt))) {
    throw new Error('Process the next registered future session in order.');
  }
  const today = dayOf(now);
  if (missed ? session >= today : session !== today || now < Date.parse(session + 'T15:20:00+03:00')) {
    throw new Error('Capture the same day after the close, or record a past uncaptured session as missed.');
  }
  const ranked = candidates.map(candidate => closeCapturedCandidate(candidate, session, now))
    .sort((a, b) => b.score - a.score || b.turnover - a.turnover || a.symbol.localeCompare(b.symbol));
  if (new Set(ranked.map(candidate => candidate.symbol)).size !== ranked.length) throw new Error('Duplicate candidate symbol.');
  const state = structuredClone(original);
  const event = { session, recordedAt: new Date(now).toISOString(), digest, missed,
    candidates: ranked, entry: null, exit: null, rejectedPriorCandidate: null };
  // Only the one candidate committed at the previous close is considered.
  const prior = state.pending;
  state.pending = null;
  if (!state.position && prior) {
    const evidence = assessPaperBar(bars[prior.symbol], session);
    const entry = evidence.executionUsable ? entryAtOpen(prior, evidence.bar) : null;
    if (!entry) event.rejectedPriorCandidate = evidence.reason ?? 'opening_barrier_invalid';
    else if (state.cash <= 0) event.rejectedPriorCandidate = 'no_cash';
    else {
      const opening = evidence.bar.open;
      const size = calculateSaudiPositionSize({
        capitalSar: state.cash, cashAvailableSar: state.cash, riskPercent: ASSUMPTIONS.riskPercent,
        entryPrice: opening, stopPrice: entry.stop, commissionPercent: 0, slippageBps: ASSUMPTIONS.slippageBps
      });
      const shares = Math.min(size.shares, Math.floor(prior.averageVolume * ASSUMPTIONS.maxVolumeShare));
      const outlaySar = shares * opening * (1 + slip);
      if (!shares || outlaySar > state.cash) event.rejectedPriorCandidate = 'risk_cash_or_liquidity_limit';
      else {
        state.cash -= outlaySar;
        state.position = { ...entry, symbol: prior.symbol, shares, outlaySar, entryDay: index };
        event.entry = { symbol: prior.symbol, price: opening, shares, outlaySar, evidence: bars[prior.symbol].evidence };
      }
    }
  }
  if (state.position) {
    const evidence = assessPaperBar(bars[state.position.symbol], session);
    if (!evidence.executionUsable) {
      event.unresolved = { symbol: state.position.symbol, outlaySar: state.position.outlaySar, reason: evidence.reason };
      state.locked.push(event.unresolved);
      state.position = null;
    } else {
      const price = fixedExitPrice(evidence.bar, state.position, index, state.calendar.length);
      if (price !== null) {
        const source = bars[state.position.symbol].evidence;
        settlePosition(state, event, price);
        event.exit.evidence = source;
      }
    }
  }
  if (!state.position && index + 1 < state.calendar.length) state.pending = ranked[0] ?? null;
  state.events.push(event);
  return state;
}
