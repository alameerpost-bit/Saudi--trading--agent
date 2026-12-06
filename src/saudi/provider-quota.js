const DAILY_LIMIT_PATTERN = /(?:daily|today|per[- ]day|24[- ]hour).{0,80}(?:quota|limit|request|call)|(?:quota|limit|request|call).{0,80}(?:daily|today|per[- ]day|24[- ]hour)|(?:quota|limit).{0,80}(?:reached|exceeded)|(?:reached|exceeded).{0,80}(?:quota|limit)/i;
const GENERIC_LIMIT_PATTERN = /rate.?limit|too many requests|request limit exceeded/i;

function nextRiyadhMidnight(nowMs) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Riyadh', year: 'numeric', month: '2-digit', day: '2-digit'
  }).formatToParts(new Date(nowMs));
  const values = Object.fromEntries(parts.map(part => [part.type, part.value]));
  const nextDate = new Date(Date.UTC(Number(values.year), Number(values.month) - 1, Number(values.day) + 1));
  // Riyadh is UTC+03:00 and does not observe daylight saving time.
  return nextDate.getTime() - 3 * 60 * 60 * 1000;
}

function retryAfterMs(value) {
  if (!value) return null;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds > 0) return Math.min(seconds * 1000, 24 * 60 * 60 * 1000);
  const date = Date.parse(value);
  return Number.isFinite(date) && date > Date.now() ? Math.min(date - Date.now(), 24 * 60 * 60 * 1000) : null;
}

/**
 * Per-process provider circuit breaker. A daily-quota response blocks further
 * provider requests until the next Riyadh calendar day. Generic 429 responses
 * honor Retry-After (or use a conservative one-minute cooldown).
 */
export function createDailyQuotaGuard({ clock = Date.now } = {}) {
  let state = null;

  function current() {
    const now = clock();
    if (state && now >= state.retryAt) state = null;
    if (!state) return { blocked: false, reason: null, retryAt: null, remainingMs: 0 };
    return {
      blocked: true,
      reason: state.reason,
      retryAt: new Date(state.retryAt).toISOString(),
      remainingMs: Math.max(0, state.retryAt - now)
    };
  }

  function recordResponse({ status, body = '', retryAfter = null } = {}) {
    const now = clock();
    const message = typeof body === 'string' ? body : JSON.stringify(body || {});
    const daily = DAILY_LIMIT_PATTERN.test(message);
    const generic = status === 429 || (status === 403 && GENERIC_LIMIT_PATTERN.test(message));
    if (!daily && !generic) return current();

    const cooldown = daily
      ? nextRiyadhMidnight(now)
      : now + (retryAfterMs(retryAfter) ?? 60_000);
    if (!state || cooldown > state.retryAt) {
      state = {
        reason: daily ? 'daily_quota_exhausted' : 'provider_rate_limited',
        retryAt: cooldown
      };
    }
    return current();
  }

  return { getStatus: current, recordResponse };
}

export const sahmkQuotaGuard = createDailyQuotaGuard();
