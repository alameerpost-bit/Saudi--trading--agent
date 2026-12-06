import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyMarket, routeStrategy, momentumLiquidity, sectorStrength, signalQuality, allocateResearchCapital, SAMPLE_GROUPS } from '../src/saudi/research-complementary.js';
import { backtestPortfolio } from '../src/saudi/portfolio-backtest.js';

const bar=(i,close,volume=200000)=>({timestamp:new Date(Date.UTC(2024,0,i+1)).toISOString(),open:close*.995,high:close*1.01,low:close*.99,close,volume});
const series=(n,start,slope=0,noise=0)=>Array.from({length:n},(_,i)=>bar(i,start*(1+slope*i+noise*Math.sin(i*2.1))));
const fixture=()=>({stocks:{'1120':series(150,20,.003,.001),'1180':series(150,40,.001,.01),'2222':series(150,30,-.001,.005),'7010':series(150,30,.002,.003)},benchmarkCandles:series(150,10000,.001),capitalSar:1000,riskPercent:1,commissionPercent:0,slippageBps:10,provenance:'SYNTHETIC_FIXTURE',researchStrategy:'breakout',skillProfile:'combined'});
test('regime distinguishes bull bear range and high volatility; routes conservatively',()=>{
  const bull=classifyMarket(series(80,100,.002),60), bear=classifyMarket(series(80,100,-.002),60), range=classifyMarket(series(80,100),60);
  assert.equal(bull.state,'bull');assert.equal(bear.state,'bear');assert.equal(range.state,'range');
  assert.equal(routeStrategy(bull),'breakout');assert.equal(routeStrategy(bear),null);assert.equal(routeStrategy(range),'support_rebound');
  const shock=series(80,100,.002);for(let i=50;i<=70;i++)shock[i]=bar(i,100+8*(i%2?1:-1)); 
  assert.equal(classifyMarket(shock,70).highVolatility,true);assert.equal(routeStrategy(classifyMarket(shock,70)),null);
});
test('momentum, liquidity, and sector proxy use only completed history and identify missing peers',()=>{
  const p=fixture(),{stocks,benchmarkCandles:b}=p,i=60;
  const m=momentumLiquidity(stocks['1120'],b,i),s=sectorStrength(stocks,b,'1120',i,SAMPLE_GROUPS);
  assert.equal(m.pass,true);assert.equal(s.status,'sample_peer_proxy');
  assert.equal(sectorStrength(stocks,b,'2222',i,SAMPLE_GROUPS).status,'unavailable');
  assert.equal(momentumLiquidity(stocks['2222'],b,i).pass,false);
  stocks['1120'][61]=bar(61,1);stocks['1180'][61]=bar(61,1);
  assert.deepEqual(momentumLiquidity(stocks['1120'],b,i),m);assert.deepEqual(sectorStrength(stocks,b,'1120',i,SAMPLE_GROUPS),s);
});
test('signal score is a technical gate, rejects weak close and insufficient reward',()=>{
  const bars=series(80,20);
  bars[60]={...bars[60],high:21,low:18,close:20.8};
  assert.equal(signalQuality(bars,60,{stopLoss:20,target:22.4}).pass,true);
  assert.equal(signalQuality(bars,60,{stopLoss:20,target:21}).pass,false);
  bars[60]={...bars[60],close:18.2};
  assert.equal(signalQuality(bars,60,{stopLoss:17,target:21}).pass,false);
});
test('allocation is causal, conserves capital, and caps positions and peer concentration',()=>{
  const {stocks}=fixture(),a=allocateResearchCapital(stocks,49,1000,SAMPLE_GROUPS);
  assert.ok(Object.values(a.allocations).every(v=>v>0&&v<=300.00001));
  assert.ok(a.allocations['1120']+a.allocations['1180']<=400.00001);
  assert.ok(Math.abs(Object.values(a.allocations).reduce((s,v)=>s+v,0)+a.cashSar-1000)<1e-8);
  stocks['1120'][50]=bar(50,500);assert.deepEqual(allocateResearchCapital(stocks,49,1000,SAMPLE_GROUPS),a);
});
test('all complementary profiles execute with separate holdout and no future effect on development',()=>{
  for(const complementaryProfile of ['none','regime','momentum','sector','quality','allocation','all']){
    const p={...fixture(),complementaryProfile},a=backtestPortfolio(p);
    p.stocks['1120'][149]=bar(149,1000);p.benchmarkCandles[149]=bar(149,30000);
    const b=backtestPortfolio(p);
    assert.deepEqual(a.train,b.train);
    assert.equal(a.evaluationAllowed,false);
    assert.equal(a.test.equityCurve.length,45);
    assert.equal(a.test.summary.netReturnPercent,Number(((a.test.equityCurve.at(-1).equitySar/1000-1)*100).toFixed(2)));
  }
});
test('bear routing skips all flat decisions without ever opening a position',()=>{
  const p={...fixture(),complementaryProfile:'regime',benchmarkCandles:series(150,10000,-.002)};
  const r=backtestPortfolio(p);
  assert.equal(r.train.summary.trades,0);assert.equal(r.test.summary.trades,0);
  assert.equal(r.test.summary.routeSkipped,45*4);
});
