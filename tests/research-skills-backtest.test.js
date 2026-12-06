import test from 'node:test';
import assert from 'node:assert/strict';
import { historicalTechnicalScreen,historicalFinancialAnalysis,HISTORICAL_BUDGET } from '../src/saudi/research-skills.js';
import { backtestSaudiTrendStrategy } from '../src/saudi/backtest.js';
import { backtestPortfolio } from '../src/saudi/portfolio-backtest.js';
const bar=(i,close=20,extra={})=>({timestamp:new Date(Date.UTC(2024,0,i+1)).toISOString(),open:close,high:close+.2,low:close-.2,close,volume:100000,...extra});
const series=(n,slope=0)=>Array.from({length:n},(_,i)=>bar(i,20+i*slope));
const benchmark=n=>Array.from({length:n},(_,i)=>bar(i,10000));
test('historical screener uses actual screener, point-in-time relative strength, liquidity and stable sample ranks',()=>{
  const stocks={'2222':series(80,.05),'1120':series(80,.1),'1180':series(80,-.03),'2010':series(80,.02),'7010':series(80,.04)};
  const b=benchmark(80), before=historicalTechnicalScreen(stocks,b,49);
  assert.equal(before.selected.length,3);
  assert.ok(before.selected.includes('1120'));
  assert.ok(!before.selected.includes('1180'));
  stocks['1120'][50]=bar(50,1);
  assert.deepEqual(historicalTechnicalScreen(stocks,b,49),before);
});
const fixture=(n=120)=>Array.from({length:n},(_,i)=>i<49?bar(i):i===49?bar(i,21,{open:20.1,low:20,high:21.2,volume:160000}):bar(i,21.1));
const input=(candles=fixture())=>({symbol:'2222',candles,benchmarkCandles:benchmark(candles.length),capitalSar:10000,riskPercent:5,commissionPercent:0,slippageBps:10,researchStrategy:'breakout'});
test('screener suppresses an actual candidate; budget limits change shares but never raise risk',()=>{
  const base=backtestSaudiTrendStrategy(input());
  assert.equal(base.trades.length,1);
  const filtered=backtestSaudiTrendStrategy({...input(),historicalScreen:()=>false});
  assert.equal(filtered.trades.length,0);
  assert.equal(filtered.summary.skillScreenRejected,1);
  const budget=backtestSaudiTrendStrategy({...input(),historicalBudget:HISTORICAL_BUDGET});
  assert.equal(budget.trades.length,1);
  assert.ok(budget.trades[0].shares<base.trades[0].shares);
  assert.ok(budget.trades[0].shares*budget.trades[0].executedEntry<=8500);
});
test('all skill profiles preserve chronological development and block unauthorized provider data',()=>{
  const b=benchmark(120),stocks={'2222':fixture(),'1120':series(120,.02)};
  const p={stocks,benchmarkCandles:b,capitalSar:1000,riskPercent:1,commissionPercent:0,slippageBps:10,provenance:'SYNTHETIC_FIXTURE',researchStrategy:'breakout'};
  const none=backtestPortfolio(p);
  assert.deepEqual(backtestPortfolio({...p,skillProfile:'none'}),none);
  for(const skillProfile of ['screener','budget','combined']){
    const a=backtestPortfolio({...p,skillProfile});
    const changed=[...stocks['2222']];changed[119]=bar(119,50);
    const modified=backtestPortfolio({...p,skillProfile,stocks:{...stocks,'2222':changed}});
    assert.deepEqual(a.train,modified.train);
    assert.equal(a.evaluationAllowed,false);
    assert.throws(()=>backtestPortfolio({...p,skillProfile,provenance:'ARGAAM_SANDBOX'}),/not_authorized/);
  }
});
const financial=(periodEnd,publishedAt,availableAt,revenue)=>({symbol:'2222',market:'Tadawul',currency:'SAR',source:'ARCHIVED_FIXTURE',verifiedPointInTime:true,availableAt,statement:{periodEnd,publishedAt,revenue,grossProfit:revenue*.4,operatingIncome:revenue*.3,netIncome:revenue*.2,dilutedEps:1}});
test('financial adapter actually calls analyst and screener; ignores revisions and publications from the future',()=>{
  const previous=financial('2023-03-31','2023-05-01T12:00:00Z','2023-05-01T12:00:00Z',100);
  const current=financial('2024-03-31','2024-05-01T12:00:00Z','2024-05-01T12:00:00Z',120);
  const revision=financial('2024-03-31','2024-05-01T12:00:00Z','2024-07-01T12:00:00Z',999);
  const nowMs=Date.parse('2024-06-01T00:00:00Z');
  const result=historicalFinancialAnalysis({symbol:'2222',records:[previous,current,revision],nowMs});
  assert.equal(result.status,'AVAILABLE');
  assert.equal(result.screenStatus,'PASS');
  assert.equal(result.analysis.comparison.yearOverYearGrowthPercent.revenue,20);
  assert.equal(historicalFinancialAnalysis({symbol:'2222',records:[previous,revision],nowMs}).status,'BLOCKED');
  assert.equal(historicalFinancialAnalysis({symbol:'2222',records:[previous,{...current,verifiedPointInTime:false}],nowMs}).status,'BLOCKED');
  assert.equal(historicalFinancialAnalysis({symbol:'2222',records:[previous,{...current,availableAt:'2024-05-01'}],nowMs}).status,'BLOCKED');
});
