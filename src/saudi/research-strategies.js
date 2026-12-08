// Research-only, long-only daily swing variants. No live integration or orders.
// Fixed rules selected before replay; no holdout-based parameter optimization.
export const RESEARCH_STRATEGIES = Object.freeze({
  breakout: Object.freeze({ maxHoldingSessions: 10, minimumRiskReward: 1.5 }),
  support_rebound: Object.freeze({ maxHoldingSessions: 7, minimumRiskReward: 1.5 }),
  trend_pullback: Object.freeze({ maxHoldingSessions: 20, minimumRiskReward: 1.5 })
});
const mean = values => values.reduce((a,b)=>a+b,0)/values.length;
const sma = (candles,n) => mean(candles.slice(-n).map(c=>c.close));
const maxHigh = candles => Math.max(...candles.map(c=>c.high));
const minLow = candles => Math.min(...candles.map(c=>c.low));
export function meetsRiskReward(reward, risk, minimum) {
  // Compare with a tiny scale-relative tolerance, not rounded display values.
  return Number.isFinite(reward) && Number.isFinite(risk) && risk > 0 &&
    reward + 1e-12 * Math.max(1, Math.abs(reward), Math.abs(risk*minimum)) >= risk*minimum;
}
export function analyzeResearchSignal(strategy, candles, benchmarkCandles) {
  const config=RESEARCH_STRATEGIES[strategy];
  if(!config) throw new Error('unknown_research_strategy');
  const reasons=[];
  const reject=(reason)=>({eligible:false,status:'NO_RECOMMENDATION',reasons:[reason],checks:[]});
  if(candles.length < (strategy === 'breakout' ? 51 : 50) || candles.length !== benchmarkCandles.length) return reject('insufficient_aligned_history');
  const last=candles.at(-1), previous=candles.at(-2);
  const prior20=candles.slice(-21,-1), prior50=candles.slice(-51,-1);
  const priorVolume=mean(prior20.map(c=>c.volume));
  const atr=mean(candles.slice(-14).map((c,i)=>{
    const p=candles[candles.length-15+i];
    return Math.max(c.high-c.low,Math.abs(c.high-p.close),Math.abs(c.low-p.close));
  }));
  if(!(atr>0)) return reject('invalid_atr');
  const entry=last.close, resistance=maxHigh(prior20), support=minLow(prior20);
  if(mean(prior20.map(c=>c.close*c.volume))<1_000_000) reasons.push('low_liquidity');
  // Market weakness is conditional on relative weakness, not a blanket veto.
  const stock5=entry/candles.at(-6).close-1;
  const market5=benchmarkCandles.at(-1).close/benchmarkCandles.at(-6).close-1;
  if(market5<0 && stock5<market5) reasons.push('weak_relative_strength');
  let stop,target,ceiling;
  if(strategy==='breakout'){
    if(!(entry>resistance && previous.close<=resistance)) reasons.push('no_confirmed_breakout');
    if(last.volume<1.2*priorVolume) reasons.push('no_volume_confirmation');
    stop=Math.min(resistance-0.25*atr,entry-atr);
    ceiling=maxHigh(prior50);
  } else if(strategy==='support_rebound'){
    if(!(last.low<=support+0.5*atr && last.low>=support-0.5*atr &&
         entry>support && entry>last.open && entry>previous.close)) reasons.push('no_confirmed_support_rebound');
    stop=Math.min(last.low,support)-0.25*atr;
    stop=Math.min(stop,entry-atr);
    ceiling=resistance;
    if(!(ceiling>entry)) reasons.push('no_room_to_resistance');
  } else {
    const prior=candles.slice(0,-1), ma20=sma(candles,20);
    if(!(ma20>sma(candles,50) && ma20>sma(candles.slice(0,-5),20) &&
        previous.close<=sma(prior,20) && entry>ma20)) reasons.push('no_trend_pullback_confirmation');
    stop=Math.min(minLow(candles.slice(-5))-0.25*atr,entry-atr);
    ceiling=resistance;
  }
  const risk=entry-stop;
  target=entry+2*risk;
  if(ceiling>entry) target=Math.min(target,ceiling);
  if(!(stop>0 && target>entry && meetsRiskReward(target-entry,risk,config.minimumRiskReward))) reasons.push('insufficient_room_to_target');
  return {eligible:reasons.length===0,status:reasons.length?'NO_RECOMMENDATION':'RESEARCH_CANDIDATE',reasons,checks:[],
    recommendation: reasons.length?null:{stopLoss:stop,target,riskReward:(target-entry)/risk}};
}
