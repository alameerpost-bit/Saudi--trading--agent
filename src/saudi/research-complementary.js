// Experimental daily-swing skills. No broker, network, or production activation.
const mean=a=>a.reduce((s,x)=>s+x,0)/a.length;
const returns=(bars,i,n)=>bars.slice(i-n+1,i+1).map((b,j)=>b.close/bars[i-n+j].close-1);
const change=(bars,i,n)=>bars[i].close/bars[i-n].close-1;
const vol=(bars,i,n)=>{const r=returns(bars,i,n),m=mean(r);return Math.sqrt(mean(r.map(x=>(x-m)**2)));};
const sma=(bars,i,n)=>mean(bars.slice(i-n+1,i+1).map(b=>b.close));
// Broad fixed research groupings, NOT official historical sector membership or indices.
export const SAMPLE_GROUPS=Object.freeze({'2222':'energy','1120':'banks','1180':'banks','1150':'banks','2010':'materials','1211':'materials','2350':'materials','7010':'telecom','2280':'food','5110':'utilities'});
export const COMPLEMENTARY_PROFILES=Object.freeze({
  none:{},regime:{regime:true},momentum:{momentum:true},sector:{sector:true},
  quality:{quality:true},allocation:{allocation:true},
  all:{regime:true,momentum:true,sector:true,quality:true,allocation:true}
});
export function classifyMarket(bars,i){
  if(i<49||i>=bars.length) throw new Error('insufficient_regime_history');
  const fast=sma(bars,i,20),slow=sma(bars,i,50),trend=change(bars,i,20);
  const state=fast>slow&&trend>0?'bull':fast<slow&&trend<0?'bear':'range';
  const volatility=vol(bars,i,20);
  const highVolatility=volatility>Math.max(0.012,1.5*vol(bars,i,49));
  return {state,highVolatility,asOf:bars[i].timestamp};
}
export function routeStrategy(regime){
  if(regime.highVolatility||regime.state==='bear') return null;
  // Frozen before replay: one strategy per regime; no selection on future returns.
  return regime.state==='bull'?'breakout':regime.state==='range'?'support_rebound':null;
}
export function momentumLiquidity(bars,benchmark,i){
  const relative20=change(bars,i,20)-change(benchmark,i,20);
  const momentum5=change(bars,i,5);
  const turnover=mean(bars.slice(i-19,i+1).map(b=>b.close*b.volume));
  return {relative20,momentum5,turnover,pass:relative20>=0&&momentum5>0&&turnover>=1e6};
}
export function sectorStrength(stocks,benchmark,symbol,i,groups){
  const group=groups[symbol];
  if(!group)return {status:'unavailable',pass:true};
  const peers=Object.keys(stocks).filter(s=>s!==symbol&&groups[s]===group);
  if(!peers.length)return {status:'unavailable',pass:true};
  const relative=mean(peers.map(s=>change(stocks[s],i,20)))-change(benchmark,i,20);
  return {status:'sample_peer_proxy',relative,pass:relative>=0};
}
export function signalQuality(bars,i,recommendation){
  const b=bars[i], range=b.high-b.low;
  const closeLocation=range>0?(b.close-b.low)/range:0;
  const risk=b.close-recommendation.stopLoss, reward=recommendation.target-b.close;
  const rr=risk>0?reward/risk:0;
  // Explicit, frozen technical checks, not a calibrated probability of success.
  return {closeLocation,rr,pass:closeLocation>=0.6&&rr>=1.5-1e-12};
}
export function allocateResearchCapital(stocks,i,capitalSar,groups){
  if(i<20||!Number.isFinite(capitalSar)||capitalSar<=0)throw new Error('invalid_research_allocation');
  const symbols=Object.keys(stocks).sort();
  const inverse=Object.fromEntries(symbols.map(s=>[s,1/Math.max(0.005,vol(stocks[s],i,20))]));
  const total=Object.values(inverse).reduce((a,b)=>a+b,0);
  const weights=Object.fromEntries(symbols.map(s=>[s,Math.min(0.30,inverse[s]/total)]));
  // Cap broad group allocation at 40%, retaining unallocated amount in cash.
  const groupKeys=new Set(symbols.map(s=>groups[s]??'unknown'));
  for(const g of groupKeys){
    const members=symbols.filter(s=>(groups[s]??'unknown')===g);
    const sum=members.reduce((a,s)=>a+weights[s],0);
    if(sum>0.4)for(const s of members)weights[s]*=0.4/sum;
  }
  const allocations=Object.fromEntries(symbols.map(s=>[s,capitalSar*weights[s]]));
  return {allocations,cashSar:Math.max(0,capitalSar-Object.values(allocations).reduce((a,b)=>a+b,0)),asOf:stocks[symbols[0]][i].timestamp};
}
