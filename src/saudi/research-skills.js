// Read-only historical adapters; never switch the live registry or broker on.
import { screenTadawulCompanies } from './screener.js';
import { analyzeSaudiQuarterlyResults } from './analyst.js';
import { assessOhlcvQuality } from './safety.js';

export const HISTORICAL_SKILL_PROFILES=Object.freeze({
  none:Object.freeze({screen:false,budget:false}),
  screener:Object.freeze({screen:true,budget:false}),
  budget:Object.freeze({screen:false,budget:true}),
  combined:Object.freeze({screen:true,budget:true})
});
export const HISTORICAL_BUDGET=Object.freeze({reservePercent:15,maxPositionPercent:85});
const mean=a=>a.reduce((x,y)=>x+y,0)/a.length;

/** Rank only the supplied sample as of a completed session (not the full market). */
export function historicalTechnicalScreen(stocks,benchmark,index) {
  if(!Number.isInteger(index)||index<20||index>=benchmark.length) throw new Error('invalid_historical_screen_index');
  const asOf=benchmark[index].timestamp, nowMs=Date.parse(asOf);
  const marketReturn=benchmark[index].close/benchmark[index-20].close-1;
  const companies=Object.keys(stocks).sort().map(symbol=>{
    const series=stocks[symbol];
    if(series.length<=index||series[index].timestamp!==asOf||series[index-20].timestamp!==benchmark[index-20].timestamp) throw new Error('historical_screen_alignment_required');
    const bars=series.slice(index-19,index+1);
    return {symbol,market:'Tadawul',currency:'SAR',source:'HISTORICAL_OHLCV_SAMPLE',asOf,
      metrics:{relativeReturn20:100*(series[index].close/series[index-20].close-1-marketReturn),
        turnover20Sar:mean(bars.map(b=>b.close*b.volume))}};
  });
  const result=screenTadawulCompanies(companies,{nowMs,maxAgeDays:0,missing:'fail',
    rules:[{metric:'turnover20Sar',op:'>=',value:1000000},{metric:'relativeReturn20',op:'>=',value:0}],
    rank:[{metric:'relativeReturn20',order:'desc',weight:2},{metric:'turnover20Sar',order:'desc',weight:1}]});
  // Stable tie break, only top 60% of the FIXED sample; never forward-fill ranks.
  const selected=result.results.filter(r=>r.status==='PASS').sort((a,b)=>b.score-a.score||a.symbol.localeCompare(b.symbol)).slice(0,Math.ceil(companies.length*0.6)).map(r=>r.symbol);
  return {asOf,selected,coverage:companies.length,resultType:'historical_sample_screen_only',liveActivationAllowed:false};
}

/** Point-in-time fundamentals adapter. No date guess, no retrospective revisions. */
export function historicalFinancialAnalysis({symbol,records,nowMs}) {
  const blocked=reason=>({status:'BLOCKED',reason,analysis:null,liveActivationAllowed:false});
  if(!Number.isFinite(nowMs)||!Array.isArray(records)||!/^\d{4,5}$/.test(symbol)) return blocked('missing_historical_financial_input');
  const timestamp=v=>typeof v==='string'&&v.includes('T')&&/(Z|[+-]\d\d:\d\d)$/.test(v)?Date.parse(v):NaN;
  const known=records.filter(r=>{
    if(r?.symbol!==symbol||r.verifiedPointInTime!==true||r.market!=='Tadawul'||r.currency!=='SAR'||typeof r.source!=='string'||!r.source||!r.statement) return false;
    const period=Date.parse(r.statement.periodEnd),published=timestamp(r.statement.publishedAt),available=timestamp(r.availableAt);
    return [period,published,available].every(Number.isFinite)&&period<=published&&published<=available&&available<=nowMs;
  }).sort((a,b)=>Date.parse(b.statement.periodEnd)-Date.parse(a.statement.periodEnd)||timestamp(b.availableAt)-timestamp(a.availableAt));
  const current=known[0];
  if(!current) return blocked('no_verified_archived_statement_available_at_decision');
  const period=new Date(current.statement.periodEnd);
  const quarter=d=>Math.floor(d.getUTCMonth()/3);
  const previous=known.find(r=>{
    const d=new Date(r.statement.periodEnd);
    return r.source===current.source&&period.getUTCFullYear()-d.getUTCFullYear()===1&&quarter(period)===quarter(d);
  });
  if(!previous) return blocked('no_comparable_prior_year_statement_available_at_decision');
  try{
    const analysis=analyzeSaudiQuarterlyResults({symbol,market:'Tadawul',currency:'SAR',source:current.source,current:current.statement,previousYear:previous.statement},{nowMs});
    const metrics={revenueGrowth:analysis.comparison.yearOverYearGrowthPercent.revenue,netMargin:analysis.comparison.marginsPercent.net};
    const screen=screenTadawulCompanies([{symbol,market:'Tadawul',currency:'SAR',source:current.source,asOf:current.availableAt,metrics}],{
      nowMs,maxAgeDays:240,missing:'fail',rules:[{metric:'revenueGrowth',op:'>=',value:0},{metric:'netMargin',op:'>',value:0}]});
    return {status:'AVAILABLE',analysis,screenStatus:screen.results[0].status,liveActivationAllowed:false};
  }catch{return blocked('invalid_or_stale_comparable_statements');}
}

/** Compare independently: no rules are chosen on the reused holdout. */
export function validateHistoricalSkillInputs(stocks,benchmark) {
  if(!assessOhlcvQuality(benchmark).eligible) throw new Error('invalid_historical_skill_benchmark');
  for(const series of Object.values(stocks)) if(series.length!==benchmark.length||!assessOhlcvQuality(series).eligible||series.some((b,i)=>b.timestamp!==benchmark[i].timestamp)) throw new Error('historical_screen_alignment_required');
}
