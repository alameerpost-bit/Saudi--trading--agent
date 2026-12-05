/**
 * Conservative mapper for Argaam Fundamentals Sandbox financial statements.
 * Keeps provider-reported values and labels; never infers missing per-share data
 * or reclassifies ambiguous cash-flow fields.
 */
const finiteOrNull = value => typeof value === 'number' && Number.isFinite(value) ? value : null;

function tabFields(tabs, tabName) {
  const tab = Array.isArray(tabs) ? tabs.find(item =>
    String(item?.tabNameEn || '').trim().toLowerCase() === tabName.toLowerCase()
  ) : null;
  return Array.isArray(tab?.fields) ? tab.fields : [];
}

function fieldValue(fields, displayName) {
  const wanted = displayName.trim().toLowerCase();
  const item = fields.find(entry =>
    String(entry?.displayNameEn || '').trim().toLowerCase() === wanted
  );
  return finiteOrNull(item?.value);
}

function mapFields(fields, names) {
  return Object.fromEntries(Object.entries(names).map(([key, label]) => [key, fieldValue(fields, label)]));
}

export function normalizeArgaamFinancials(providerResponse, context = {}) {
  const financials = providerResponse?.data?.financials?.value;
  const statement = financials?.data;
  if (financials?.statusCode !== 200 || !statement || !Array.isArray(statement.tabs)) {
    return {
      status: 'unavailable',
      reason: 'financial_statement_payload_missing_or_not_successful',
      symbol: context.symbol || null,
      marketId: context.marketId ?? null
    };
  }

  const incomeFields = tabFields(statement.tabs, 'Income Statement');
  const balanceFields = tabFields(statement.tabs, 'Balance Sheet');
  const cashFlowFields = tabFields(statement.tabs, 'Cash Flow Statement');

  const incomeStatement = mapFields(incomeFields, {
    revenue: 'Sales',
    costOfSales: 'Cost of Sales',
    grossProfit: 'Gross Income',
    operatingExpenses: 'Operating Expenses',
    operatingIncome: 'Operating Income',
    financingExpense: 'Financing Expense',
    zakatAndTax: 'Zakat & Tax',
    netProfitBeforeUnusualItems: 'Net Profit Before Unusual Items',
    extraordinaryIncomeExpense: 'Extraordinary income/expense',
    netIncomeReported: 'Net Income',
    sharesOutstandingMillion: 'Shares Outstanding (Million)',
    epsBeforeUnusualItemsReported: 'Earnings Per Share before unusual items',
    epsReported: 'Earning Per Share',
    dilutedEpsReported: 'EPS Diluted'
  });

  const balanceSheet = mapFields(balanceFields, {
    cashAndCashEquivalents: 'Cash & Cash Equivalents',
    totalCurrentAssets: 'Total Current Assets',
    totalNonCurrentAssets: 'Total Non-Current Assets',
    totalAssets: 'Total Assets',
    totalCurrentLiabilities: 'Total Current liabilities',
    totalNonCurrentLiabilities: 'Total Non-Current Liabilities',
    totalLiabilities: 'Total Liabilities',
    totalShareholdersEquity: "Total Shareholders' Equity",
    minorityInterest: 'Minority Interest',
    totalOwnersEquity: 'Total Owners Equity',
    sharesOutstandingMillion: 'Shares Outstanding (Million)',
    bookValuePerShareReported: 'Book Value Per Share'
  });

  const cashFlowStatement = mapFields(cashFlowFields, {
    netIncomeLabelReported: 'Net Income',
    depreciationAndAmortization: 'Depreciation and Amortization',
    cashFlowsFromOperatingActivities: 'Cash Flows from Operating Activities',
    cashFlowsFromInvestingActivities: 'Cash Flows from Investing Activities',
    cashFlowsFromFinancingActivities: 'Cash Flows from Financing Activities',
    netChangeCashAndCashEquivalents: 'Net change cash & cash equivalents',
    cashAndCashEquivalentsAtPeriodEnd: 'Cash & cash equiv at period end',
    freeCashFlowReported: 'Free Cash Flow'
  });

  const qualityFlags = [];
  const perShareKeys = ['epsBeforeUnusualItemsReported', 'epsReported', 'dilutedEpsReported'];
  const hasPositiveEarningsAndShares =
    incomeStatement.netIncomeReported > 0 && incomeStatement.sharesOutstandingMillion > 0;
  for (const key of perShareKeys) {
    if (incomeStatement[key] === 0 && hasPositiveEarningsAndShares) {
      incomeStatement[key] = null;
      qualityFlags.push(key + '_zero_suspected_placeholder_set_to_null');
    }
  }
  if (balanceSheet.bookValuePerShareReported === 0 &&
      balanceSheet.totalOwnersEquity > 0 && balanceSheet.sharesOutstandingMillion > 0) {
    balanceSheet.bookValuePerShareReported = null;
    qualityFlags.push('book_value_per_share_zero_suspected_placeholder_set_to_null');
  }
  if (cashFlowStatement.netIncomeLabelReported !== null &&
      incomeStatement.netIncomeReported !== null &&
      cashFlowStatement.netIncomeLabelReported !== incomeStatement.netIncomeReported) {
    qualityFlags.push('cash_flow_net_income_label_differs_from_income_statement_do_not_reclassify_without_provider_definition');
  }
  if (cashFlowStatement.freeCashFlowReported === 0 &&
      cashFlowStatement.cashFlowsFromOperatingActivities > 0 &&
      cashFlowStatement.cashFlowsFromInvestingActivities < 0) {
    qualityFlags.push('free_cash_flow_zero_suspected_placeholder_preserve_raw_do_not_use_for_scoring');
  }

  return {
    status: 'available',
    schemaVersion: 1,
    symbol: context.symbol || null,
    marketId: context.marketId ?? statement.marketID ?? null,
    companyId: statement.companyID ?? null,
    periodEnd: statement.forDate || null,
    fiscalYear: statement.forYear ?? null,
    fiscalPeriod: statement.fiscalPeriod || null,
    valueScale: 'provider_native_units_not_declared_by_response',
    incomeStatement,
    balanceSheet,
    cashFlowStatement,
    quality: {
      usableForAutomatedFundamentalScoring: false,
      flags: qualityFlags,
      notes: [
        'Raw provider values are retained without assuming a currency scale.',
        'Shares Outstanding (Million) is mapped in the provider-declared million-share unit; currency scale remains unverified.',
        'Per-share zero values are marked unavailable only when positive reported earnings and share count make zero suspicious.',
        'A zero reported Free Cash Flow alongside positive operating cash flow and negative investing cash flow is flagged as suspect; the raw zero is preserved.',
        'The cash-flow Net Income label is preserved as reported and is not treated as net profit or pre-tax income.',
        'Financial analysis requires verified units, statement definitions, and period comparability.'
      ]
    }
  };
}
