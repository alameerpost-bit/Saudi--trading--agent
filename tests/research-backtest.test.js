import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeResearchSignal, RESEARCH_STRATEGIES, meetsRiskReward } from '../src/saudi/research-strategies.js';
import { backtestSaudiTrendStrategy } from '../src/saudi/backtest.js';
import { backtestPortfolio } from '../src/saudi/portfolio-backtest.js';
const bar=(i,close=20,extra={})=>({timestamp:new Date(Date.UTC(2024,0,i+1)).toISOString(),open:close,high:close+0.2,low:close-0.2,close,volume:100000,...extra});
const benchmark=n=>Array.from({length:n},(_,i)=>bar(i,10000));
const breakoutFixture=()=>Array.from({length:80},(_,i)=>i<50?bar(i):i===50?bar(i,21,{open:20.1,low:20,high:21.2,volume:160000}):bar(i,21.1));
test('risk/reward tolerance fixes floating-point errors without accepting meaningfully smaller reward',()=>{
  assert.ok(meetsRiskReward(1.9999999999999996,1,2));
  assert.ok(!meetsRiskReward(1.99,1,2));
  assert.ok(!meetsRiskReward(2,0,2));
});
test('breakout uses prior highs, volume and completed bars, and rejects unconfirmed breakout',()=>{
  const candles=breakoutFixture().slice(0,51);
  const signal=analyzeResearchSignal('breakout',candles,benchmark(51));
  assert.equal(signal.eligible,true);
  assert.ok(signal.recommendation.target>candles.at(-1).close);
  assert.ok(signal.recommendation.stopLoss<candles.at(-1).close);
  candles[50]={...candles[50],volume:100000};
  assert.equal(analyzeResearchSignal('breakout',candles,benchmark(51)).eligible,false);
});
test('support rebound requires confirmed recovery and room to resistance',()=>{
  const candles=Array.from({length:50},(_,i)=>bar(i,24));
  candles[45]=bar(45,20.4,{low:20,high:20.7});
  candles[48]=bar(48,20.3,{low:20.1});
  candles[49]=bar(49,20.8,{open:20.2,low:20.1,high:21});
  const signal=analyzeResearchSignal('support_rebound',candles,benchmark(50));
  assert.equal(signal.eligible,true);
  assert.ok(signal.recommendation.target<=24.2);
  candles[49]={...candles[49],close:20.1};
  assert.equal(analyzeResearchSignal('support_rebound',candles,benchmark(50)).eligible,false);
});
test('trend pullback requires rising trend and actual reclaim of SMA20',()=>{
  const candles=Array.from({length:50},(_,i)=>bar(i,20+i*0.1));
  candles[48]=bar(48,23.5);
  candles[49]=bar(49,25.0);
  const signal=analyzeResearchSignal('trend_pullback',candles,benchmark(50));
  assert.equal(signal.eligible,true);
  candles[49]=bar(49,23.5);
  assert.equal(analyzeResearchSignal('trend_pullback',candles,benchmark(50)).eligible,false);
});
const input=(candles=breakoutFixture())=>({symbol:'2222',candles,benchmarkCandles:benchmark(candles.length),capitalSar:10000,riskPercent:1,commissionPercent:0,slippageBps:10,researchStrategy:'breakout'});
test('fixed barriers: next opening price, 10 session time limit, and no chasing gap past target',()=>{
  const candles=breakoutFixture();
  const r=backtestSaudiTrendStrategy(input(candles));
  assert.equal(r.trades.length,1);
  assert.equal(r.trades[0].entryDate,candles[51].timestamp);
  assert.equal(r.trades[0].exitDate,candles[60].timestamp);
  assert.equal(r.trades[0].exitReason,'time_limit');
  const gap=[...candles];gap[51]=bar(51,30,{volume:100000});
  assert.equal(backtestSaudiTrendStrategy(input(gap)).trades.length,0);
});
test('each research strategy is independently replayed; future holdout cannot change development',()=>{
  const candles=Array.from({length:120},(_,i)=>breakoutFixture()[i]??bar(i,21.1));
  for(const researchStrategy of Object.keys(RESEARCH_STRATEGIES)){
    const p={stocks:{'2222':candles,'1120':candles},benchmarkCandles:benchmark(120),capitalSar:10000,riskPercent:1,commissionPercent:0,slippageBps:10,provenance:'SYNTHETIC_FIXTURE',researchStrategy};
    const a=backtestPortfolio(p);
    assert.equal(a.evaluationAllowed,false);
    assert.equal(a.train.period.to,candles[83].timestamp);
    assert.equal(a.test.period.from,candles[84].timestamp);
    assert.ok((a.train.summary.maxHoldingSessions??0)<=RESEARCH_STRATEGIES[researchStrategy].maxHoldingSessions);
    const changed=[...candles];changed[119]=bar(119,50);
    assert.deepEqual(backtestPortfolio({...p,stocks:{'2222':changed,'1120':candles}}).train,a.train);
  }
});

import { selectResearchCandidate } from '../src/saudi/research-selection.js';
test('selection is based only on development, holdout failure cannot pick a runner-up or activate live',()=>{
  const make=(group)=>({ok:true,group,strategies:Object.fromEntries(['breakout','support_rebound','trend_pullback'].map((name,i)=>{
    const summary={trades:25,wins:15,losses:10,grossProfitSar:30,grossLossSar:10,netReturnPercent:3-i,benchmarkReturnPercent:0,maxDrawdownPercent:2,meanHoldingSessions:5,maxHoldingSessions:7};
    return [name,{costs:{train:{summary},test:{summary:{...summary,netReturnPercent:i===0?-1:10}}}}];
  }))});
  const r=selectResearchCandidate([make('a'),make('b')]);
  assert.equal(r.selectedOnDevelopment,'breakout');
  assert.equal(r.holdoutPassed,false);
  assert.equal(r.liveActivationAllowed,false);
});
