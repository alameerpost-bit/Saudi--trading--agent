// Confirmed against Argaam's market catalogue. Never apply this ID to the
// unfiltered catalogue or to an adapter for a different market.
export const ARGAAM_TADAWUL_MARKET_ID = 3;

// A scoped response can omit redundant market IDs, but an explicit conflicting
// value anywhere in the response must not be relabelled as Tadawul.
export function hasConflictingArgaamMarket(payload) {
  if (payload === null || typeof payload !== 'object') return false;
  if (Array.isArray(payload)) return payload.some(hasConflictingArgaamMarket);
  return Object.entries(payload).some(([key, value]) => {
    if (key === 'marketId' || key === 'marketID') {
      return value != null && value !== ARGAAM_TADAWUL_MARKET_ID &&
        value !== String(ARGAAM_TADAWUL_MARKET_ID);
    }
    return hasConflictingArgaamMarket(value);
  });
}
