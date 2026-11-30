/**
 * Build documented Argaam Fundamentals v1.1 requests.
 * /financials exposes the latest statements; /financials/history accepts
 * explicit year and fiscalPeriod (1-4 quarter, 5 full year).
 */
export function buildArgaamFundamentalsRequest({ year, fiscalPeriod } = {}) {
  const hasYear = year !== undefined && year !== null && String(year).trim() !== '';
  const hasFiscalPeriod = fiscalPeriod !== undefined && fiscalPeriod !== null && String(fiscalPeriod).trim() !== '';

  if (!hasYear && !hasFiscalPeriod) {
    return {
      history: false,
      year: null,
      fiscalPeriod: null,
      params: new URLSearchParams({ marketId: '1', period: 'year' })
    };
  }

  if (!hasYear) {
    throw new TypeError('year is required when fiscalPeriod is specified.');
  }
  const yearText = String(year).trim();
  if (!/^\d{4}$/.test(yearText) || Number(yearText) < 1900 || Number(yearText) > 2100) {
    throw new TypeError('year must be a four-digit year between 1900 and 2100.');
  }

  let fiscal = null;
  if (hasFiscalPeriod) {
    const fiscalText = String(fiscalPeriod).trim();
    if (!/^[1-5]$/.test(fiscalText)) {
      throw new TypeError('fiscalPeriod must be 1, 2, 3, 4, or 5.');
    }
    fiscal = Number(fiscalText);
  }

  const params = new URLSearchParams({
    marketId: '1',
    period: 'year',
    year: yearText
  });
  if (fiscal !== null) params.set('fiscalPeriod', String(fiscal));

  return {
    history: true,
    year: Number(yearText),
    fiscalPeriod: fiscal,
    params
  };
}
