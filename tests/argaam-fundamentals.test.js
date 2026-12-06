import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeArgaamFinancials } from '../src/saudi/argaam-fundamentals.js';

const providerResponse = {
  success: true,
  data: {
    financials: {
      value: {
        statusCode: 200,
        data: {
          companyID: 3509,
          marketID: 3,
          forDate: '31/12/2025',
          forYear: 2025,
          fiscalPeriod: 'YEAR',
          tabs: [
            { tabNameEn: 'Income Statement', fields: [
              { displayNameEn: 'Sales', value: 1671204 },
              { displayNameEn: 'Cost of Sales', value: -832877 },
              { displayNameEn: 'Gross Income', value: 838327 },
              { displayNameEn: 'Operating Expenses', value: -99080 },
              { displayNameEn: 'Operating Income', value: 739247 },
              { displayNameEn: 'Net Profit Before Unusual Items', value: 380227.6 },
              { displayNameEn: 'Net Income', value: 348042 },
              { displayNameEn: 'Shares Outstanding (Million)', value: 242000 },
              { displayNameEn: 'Earnings Per Share before unusual items', value: 0 },
              { displayNameEn: 'Earning Per Share', value: 0 },
              { displayNameEn: 'EPS Diluted', value: null }
            ]},
            { tabNameEn: 'Balance Sheet', fields: [
              { displayNameEn: 'Total Assets', value: 2551964 },
              { displayNameEn: 'Total Liabilities', value: 830220 },
              { displayNameEn: 'Total Owners Equity', value: 1721744 },
              { displayNameEn: 'Shares Outstanding (Million)', value: 242000 },
              { displayNameEn: 'Book Value Per Share', value: 0 }
            ]},
            { tabNameEn: 'Cash Flow Statement', fields: [
              { displayNameEn: 'Net Income', value: 702860 },
              { displayNameEn: 'Cash Flows from Operating Activities', value: 510798 },
              { displayNameEn: 'Cash Flows from Investing Activities', value: -203902 },
              { displayNameEn: 'Free Cash Flow', value: 0 }
            ]}
          ]
        }
      }
    }
  }
};

test('maps Argaam annual statement by tab and preserves reported values', () => {
  const result = normalizeArgaamFinancials(providerResponse, { symbol: '2222', marketId: 3 });
  assert.equal(result.status, 'available');
  assert.equal(result.companyId, 3509);
  assert.equal(result.periodEnd, '31/12/2025');
  assert.equal(result.incomeStatement.revenue, 1671204);
  assert.equal(result.incomeStatement.netIncomeReported, 348042);
  assert.equal(result.balanceSheet.totalAssets, 2551964);
  assert.equal(result.cashFlowStatement.cashFlowsFromOperatingActivities, 510798);
  assert.equal(result.quality.usableForAutomatedFundamentalScoring, false);
});

test('does not confuse the cash-flow Net Income label with income-statement net income', () => {
  const result = normalizeArgaamFinancials(providerResponse);
  assert.equal(result.cashFlowStatement.netIncomeLabelReported, 702860);
  assert.equal(result.incomeStatement.netIncomeReported, 348042);
  assert.ok(result.quality.flags.some(flag => flag.startsWith('cash_flow_net_income_label_differs')));
});

test('treats suspicious zero per-share values as unavailable, without inventing replacements', () => {
  const result = normalizeArgaamFinancials(providerResponse);
  assert.equal(result.incomeStatement.epsReported, null);
  assert.equal(result.balanceSheet.bookValuePerShareReported, null);
  assert.ok(result.quality.flags.includes('epsReported_zero_suspected_placeholder_set_to_null'));
  assert.equal(result.incomeStatement.dilutedEpsReported, null);
});

test('flags suspicious zero free cash flow while preserving the provider-reported raw value', () => {
  const result = normalizeArgaamFinancials(providerResponse);
  assert.equal(result.cashFlowStatement.freeCashFlowReported, 0);
  assert.ok(result.quality.flags.includes('free_cash_flow_zero_suspected_placeholder_preserve_raw_do_not_use_for_scoring'));
});

test('fails closed when the financial statement payload is missing or unsuccessful', () => {
  assert.equal(normalizeArgaamFinancials({ data: {} }).status, 'unavailable');
  const unsuccessful = structuredClone(providerResponse);
  unsuccessful.data.financials.value.statusCode = 401;
  assert.equal(normalizeArgaamFinancials(unsuccessful).status, 'unavailable');
});
