const DAILY_LIMIT_PATTERN = /(?:daily|today|per[- ]day|24[- ]hour).{0,80}(?:quota|limit|request|call)|(?:quota|limit|request|call).{0,80}(?:daily|today|per[- ]day|24[- ]hour)|(?:quota|limit).{0,80}(?:reached|exceeded)|(?:reached|exceeded).{0,80}(?:quota|limit)/i;
const GENERIC_LIMIT_PATTERN = /rate.?limit|too many requests|request limit exceeded/i;
const DAY_MS = 24 * 60 * 60 * 1000;

function retryAfterMs(value, now) {
  if (!value) return null;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds > 0) return Math.min(seconds * 1000, 7 * DAY_MS);
  const date = Date.parse(value);
  return Number.isFinite(date) && date > now ? Math.min(date - now, 7 * DAY_MS) : null;
}

/**
 * Per-process provider circuit breaker. Daily quota responses use a full
 * 24-hour cooldown from detection because the provider's reset timezone/time
 * is not documented. After cooldown, exactly one health probe is allowed
 * before ordinary market/quote requests resume.
 */
export function createDailyQuotaGuard({ clock = Date.now } = {}) {
  let state = null;

  function current() {
    const now = clock();
    if (state && state.retryAt !== null && now >= state.retryAt) {
      state = { reason: state.reason, retryAt: null, recoveryProbeRequired: true };
    }
    if (!state) return {
      blocked: false, reason: null, retryAt: null, remainingMs: 0,
      recoveryProbeRequired: false
    };
    const blocked = state.retryAt !== null;
    return {
      blocked,
      reason: state.reason,
      retryAt: state.retryAt === null ? null : new Date(state.retryAt).toISOString(),
      remainingMs: blocked ? Math.max(0, state.retryAt - now) : 0,
      recoveryProbeRequired: Boolean(state.recoveryProbeRequired)
    };
  }

  function recordResponse({ status, body = '', retryAfter = null } = {}) {
    const now = clock();
    const message = typeof body === 'string' ? body : JSON.stringify(body || {});
    const daily = DAILY_LIMIT_PATTERN.test(message);
    const generic = status === 429 || (status === 403 && GENERIC_LIMIT_PATTERN.test(message));
    if (!daily && !generic) {
      if (state?.recoveryProbeRequired && status >= 200 && status < 300) state = null;
      return current();
    }

    const cooldown = now + (daily ? DAY_MS : (retryAfterMs(retryAfter, now) ?? 60_000));
    if (!state || state.retryAt === null || cooldown > state.retryAt) {
      state = {
        reason: daily ? 'daily_quota_exhausted' : 'provider_rate_limited',
        retryAt: cooldown,
        recoveryProbeRequired: false
      };
    }
    return current();
  }

  return { getStatus: current, recordResponse };
}

export const sahmkQuotaGuard = createDailyQuotaGuard();
