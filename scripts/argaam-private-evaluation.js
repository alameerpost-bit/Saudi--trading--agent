// One-off evaluation: no raw provider data or plaintext performance in Actions.
import { createCipheriv, randomBytes, publicEncrypt, constants } from 'node:crypto';
import { normalizeArgaamHistory, SAMPLE_SYMBOLS, MARKET_ID } from '../src/saudi/argaam-history.js';
import { backtestSaudiTrendStrategy } from '../src/saudi/backtest.js';
import { backtestPortfolio } from '../src/saudi/portfolio-backtest.js';

const publicKey = `-----BEGIN PUBLIC KEY-----
MIIBojANBgkqhkiG9w0BAQEFAAOCAY8AMIIBigKCAYEArViVqiSl6CaKCSuVaoJM
a6T9YMZn3Aw26hBxWyAnisfZ/9APs1h41KmeK4WTKTaf/0DHPPVC1loTQaRdpcb+
uWjRQNLETuJRI8O2V+F7qgq/IsM7Hgt1OioWzp0HahtjRMVcUWK+HoxelPU/AHMM
1a4dubmbrmoOi9wej5lH4euNNcg72M4fwXf4uk+u0O/rF4/PRnomccCw0QrIfvUO
MJ+HNHn9M0sxutxYhHVCo9VUteHXuw8YCrXE/LhzymyUcGWe9yWG/jcSZCmEluav
4HAMX3zXjPfcWwl3zP5DApOrG1KCzRCr5r0kNDj+wRbS8E9buvhrbOdCEC8vEpYe
nSQt21b/w0Gyvkxa7AHUEDXnmNeurUsQDhiop0SWIzWHQ6zVKAeM4lXtqWCQwIQF
fnT4624wB33UjCTKjYDj5n8s46hBQiHbSGvOM75/WeM4tBZZSrhTBiE97gAJM/LO
i65k2sMUAFiE73mwx3eSCDX6mY7xtV/rkLgpfA11jDN1AgMBAAE=
-----END PUBLIC KEY-----`;
const BASE = 'https://saudi-trading-agent.onrender.com';
const from='2024-01-01', to='2026-11-30';
const references={'2026-09-09':11015.72,'2026-09-10':11007.27};
const received=[];
const group=process.argv[2] ?? 'original';
const alternate=['1150','1211','2280','5110','2350'];
const symbols=group==='complementary-original' ? SAMPLE_SYMBOLS : group==='complementary-alternate' ? alternate : group==='complementary-all' ? [...alternate,...SAMPLE_SYMBOLS] : group==='skills-alternate' ? alternate : group==='skills-original' ? SAMPLE_SYMBOLS : group==='research-alternate' ? alternate : group==='research-original' ? SAMPLE_SYMBOLS : group==='diagnostic-alternate' ? alternate : group==='diagnostic' ? SAMPLE_SYMBOLS : group==='alternate' ? alternate : group==='original' ? SAMPLE_SYMBOLS : null;
if(!symbols) throw new Error('invalid_evaluation_group');
const fail = (reason) => { throw new Error(reason); };
function encrypted(value) {
  const key=randomBytes(32), iv=randomBytes(12);
  const cipher=createCipheriv('aes-256-gcm',key,iv);
  const body=Buffer.concat([cipher.update(JSON.stringify(value),'utf8'),cipher.final()]);
  return Buffer.from(JSON.stringify({k:publicEncrypt({key:publicKey,oaepHash:'sha256',padding:constants.RSA_PKCS1_OAEP_PADDING},key).toString('base64'),iv:iv.toString('base64'),tag:cipher.getAuthTag().toString('base64'),body:body.toString('base64')})).toString('base64');
}

async function load(symbol) {
  const path=symbol==='TASI' ? '/api/argaam/market/history' : '/api/argaam/quote/'+symbol+'/history';
  const res=await fetch(BASE+path+'?'+new URLSearchParams({from,to}), {redirect:'error',signal:AbortSignal.timeout(30000)});
  if(!res.ok) fail('http_'+res.status+'_'+symbol);
  const payload=await res.json();
  if(payload.provider!=='ARGAAM_SANDBOX'||payload.marketId!==MARKET_ID||payload.from!==from||payload.to!==to) fail('wrapper_mismatch_'+symbol);
  const raw=payload.data?.data;
  if (Number(raw?.marketId)!==MARKET_ID || !Array.isArray(raw?.history)) fail('identity_or_history_missing_'+symbol);
  const row = normalizeArgaamHistory(payload,{symbol:symbol==='TASI'?undefined:symbol,from,to});
  if(row.diagnostics.offCalendar) fail('off_calendar_'+symbol);
  if(symbol==='TASI'){
    if(payload.benchmark!=='TASI' || !raw.history.every(r=>r.bid==='SASEIDX:IND')) fail('benchmark_identity_mismatch');
    for(const [date,close] of Object.entries(references)){
      const match=row.candles.find(c=>c.timestamp.slice(0,10)===date);
      if(!match || Math.abs(match.close-close)>0.011) fail('benchmark_reference_mismatch_'+date);
    }
  } else {
    if(payload.symbol!==symbol||!Number.isInteger(raw.companyId)||!raw.history.every(r=>r.companyID===raw.companyId)||received.some(r=>r.companyId===raw.companyId)) fail('company_identity_mismatch_'+symbol);
    if(symbol==='2222'&&raw.companyId!==3509) fail('aramco_identity_mismatch');
  }
  received.push({symbol,count:row.candles.length,first:row.candles[0].timestamp.slice(0,10),last:row.candles.at(-1).timestamp.slice(0,10),companyId:raw.companyId});
  if(row.candles.length<100) fail('insufficient_sessions_'+symbol);
  if(row.candles[0].timestamp.slice(0,10)>'2024-01-15'||row.candles.at(-1).timestamp.slice(0,10)<'2026-11-25') fail('coverage_shorter_than_requested_'+symbol);
  return row.candles;
}
try {
  const benchmarkCandles=await load('TASI');
  const stocks={};
  for(const symbol of symbols) stocks[symbol]=await load(symbol);
  if(group.startsWith('complementary-')){
    const assumptions={capitalSar:group==='complementary-all'?2000:1000,riskPercent:1,slippageBps:10,provenance:'ARGAAM_SANDBOX_PRIVATE_EVALUATION',privateEvaluation:true,skillProfile:'combined'};
    const fields=['trades','wins','netReturnPercent','maxDrawdownPercent','profitFactor','eligibleSignals','momentumRejected','sectorRejected','sectorUnavailable','qualityRejected','routeSkipped','grossProfitSar','grossLossSar','benchmarkReturnPercent','byRegime'];
    const variants={};
    for(const [name,strategy,profile] of [
      ...['corrected_baseline','breakout','support_rebound','trend_pullback'].flatMap(strategy=>['none','momentum','sector','quality','allocation'].map(profile=>[strategy+'_'+profile,strategy,profile])),
      ['adaptive_regime','corrected_baseline','regime'],['adaptive_all','corrected_baseline','all']
    ]){
      const input={stocks,benchmarkCandles,...assumptions,researchStrategy:strategy==='corrected_baseline'?null:strategy,complementaryProfile:profile,walkForward:profile==='all'||profile==='regime'};
      const trim=r=>({train:fields.map(f=>r.train.summary[f]??null),test:fields.map(f=>r.test.summary[f]??null),
        windows:r.chronologicalWindows?.map(w=>({period:w.period,metrics:fields.map(f=>w.summary[f]??null)}))??null});
      variants[name]={base:trim(backtestPortfolio({...input,commissionPercent:0})),costs:trim(backtestPortfolio({...input,commissionPercent:0.155}))};
    }
    console.log('PRIVATE_EVALUATION_ENCRYPTED='+encrypted({ok:true,group,assumptions,fields,variants,limitations:['Sandbox provisional, reused dates; no selection or live activation','Fixed sample, broad peer groups only; no official point-in-time sector index','Allocation fixed at each window start and capped; unused capital held in cash; no pooled cash or dynamic rebalancing','Chronological windows are repeated exploratory evaluations, not independent future validation']}));
  } else if(group==='skills-original'||group==='skills-alternate'){
    const assumptions={capitalSar:1000,riskPercent:1,slippageBps:10,provenance:'ARGAAM_SANDBOX_PRIVATE_EVALUATION',privateEvaluation:true};
    const fields=['trades','wins','netReturnPercent','maxDrawdownPercent','profitFactor','eligibleSignals','skillScreenRejected','skillBudgetRejected','grossProfitSar','grossLossSar'];
    const variants={};
    for(const strategy of ['corrected_baseline','breakout','support_rebound','trend_pullback']){
      variants[strategy]={};
      for(const skillProfile of ['none','screener','budget','combined']){
        const input={stocks,benchmarkCandles,...assumptions,researchStrategy:strategy==='corrected_baseline'?null:strategy,skillProfile};
        const trim=r=>Object.fromEntries(['train','test'].map(period=>[period,fields.map(f=>r[period].summary[f]??null)]));
        variants[strategy][skillProfile]={base:trim(backtestPortfolio({...input,commissionPercent:0})),costs:trim(backtestPortfolio({...input,commissionPercent:0.155}))};
      }
    }
    console.log('PRIVATE_EVALUATION_ENCRYPTED='+encrypted({ok:true,group,assumptions,fields,variants,financialAnalyst:{status:'blocked_for_market_replay',reason:'verified_point_in_time_archived_financials_missing'},limitations:['Sandbox provisional; previously observed holdout, exploratory only','Sample-level screen, not whole market','Independent sleeves; budget reserve and exposure cap per sleeve, no pooled cash','No live activation or strategy adoption']}));
  } else if(group==='research-original'||group==='research-alternate'){
    const assumptions={capitalSar:1000,riskPercent:1,slippageBps:10,provenance:'ARGAAM_SANDBOX_PRIVATE_EVALUATION',privateEvaluation:true};
    const strategies={};
    const trim=r=>({train:{period:r.train.period,summary:r.train.summary},test:{period:r.test.period,summary:r.test.summary}});
    for(const strategy of ['corrected_baseline','breakout','support_rebound','trend_pullback']){
      const input={stocks,benchmarkCandles,...assumptions,researchStrategy:strategy==='corrected_baseline'?null:strategy};
      strategies[strategy]={base:trim(backtestPortfolio({...input,commissionPercent:0})),costs:trim(backtestPortfolio({...input,commissionPercent:0.155}))};
    }
    console.log('PRIVATE_EVALUATION_ENCRYPTED='+encrypted({ok:true,group,assumptions,strategies,limitations:['Sandbox provisional; reused chronological holdout','Fixed ten-stock sample in two independent five-stock allocations','No price adjustment or dividend verification','No live activation']}));
  } else if(group==='diagnostic'||group==='diagnostic-alternate'){
    const end=Math.floor(benchmarkCandles.length*0.7);
    const benchmark=benchmarkCandles.slice(0,end);
    const diagnostics=[];
    for(const symbol of symbols){
      if(stocks[symbol].length!==benchmarkCandles.length || !stocks[symbol].every((c,i)=>c.timestamp===benchmarkCandles[i].timestamp)) fail('exact_session_alignment_required');
      const counts={decisions:0,eligible:0,reasons:{},soleReasons:{},checksFailed:{},blocked:0,technicallyEligibleIgnoringSize:0};
      const inc=(obj,k)=>obj[k]=(obj[k]??0)+1;
      const result=backtestSaudiTrendStrategy({symbol,candles:stocks[symbol].slice(0,end),benchmarkCandles:benchmark,capitalSar:200,riskPercent:1,commissionPercent:0,slippageBps:10,onDecision(d){
        counts.decisions++;
        if(d.eligible) counts.eligible++;
        if(d.status==='BLOCKED') counts.blocked++;
        if(d.reasons.every(r=>r==='position_size_below_one_share')) counts.technicallyEligibleIgnoringSize++;
        for(const reason of d.reasons) inc(counts.reasons,reason);
        if(d.reasons.length===1) inc(counts.soleReasons,d.reasons[0]);
        for(const check of d.checks) if(!check.passed) inc(counts.checksFailed,check.name);
      }});
      const exits={};
      const durations=[];
      const dateIndex=new Map(benchmark.map((c,i)=>[c.timestamp,i]));
      for(const t of result.trades){
        inc(exits,t.exitReason);
        durations.push(dateIndex.get(t.exitDate)-dateIndex.get(t.entryDate)+1);
      }
      diagnostics.push({symbol,...counts,notEvaluatedWhileHolding:end-50-counts.decisions,trades:result.summary.trades,wins:result.summary.wins,losses:result.summary.losses,exits,durations,netReturnPercent:result.summary.netStrategyReturnPercent,averageWinSar:result.summary.averageWinSar,averageLossSar:result.summary.averageLossSar});
    }
    console.log('PRIVATE_EVALUATION_ENCRYPTED='+encrypted({ok:true,group,developmentPeriod:{from:benchmark[50].timestamp,to:benchmark.at(-1).timestamp},sessions:end-50,diagnostics}));
  } else {
  const assumptions={capitalSar:1000,riskPercent:1,slippageBps:10,provenance:'ARGAAM_SANDBOX_PRIVATE_EVALUATION',privateEvaluation:true};
  const primary=backtestPortfolio({stocks,benchmarkCandles,...assumptions,commissionPercent:0});
  const costs=backtestPortfolio({stocks,benchmarkCandles,...assumptions,commissionPercent:0.155});
  const trim=r=>({resultType:r.resultType,evaluationAllowed:r.evaluationAllowed,train:{period:r.train.period,summary:r.train.summary,stocks:r.train.stocks},test:{period:r.test.period,summary:r.test.summary,stocks:r.test.stocks}});
  console.log('PRIVATE_EVALUATION_ENCRYPTED='+encrypted({ok:true,group,from,to,received,assumptions,primary:trim(primary),costs:trim(costs),costCommissionPercent:0.155,limitations:['Sandbox; two reference closes only','Corporate-action price adjustments and dividends not independently verified','Five fixed stocks; not a full-market result','Long-only swing strategy, equal sleeves, no optimization']}));
  }
} catch(error) {
  const message=String(error?.message??'error');
  const safe=/^(http_\d+_[A-Z0-9]+|wrapper_mismatch_[A-Z0-9]+|identity_or_history_missing_[A-Z0-9]+|off_calendar_[A-Z0-9]+|benchmark_identity_mismatch|benchmark_reference_mismatch_\d{4}-\d{2}-\d{2}|company_identity_mismatch_[A-Z0-9]+|aramco_identity_mismatch|insufficient_sessions_[A-Z0-9]+|coverage_shorter_than_requested_[A-Z0-9]+|exact_session_alignment_required|invalid_or_duplicate_ohlcv|market_id_mismatch|invalid_history_envelope|missing_history_rows|invalid_trading_date|date_outside_requested_range)$/.test(message)?message:'unclassified_failure';
  console.log('PRIVATE_EVALUATION_ENCRYPTED='+encrypted({ok:false,group,reason:safe,received}));process.exitCode=1;
}

