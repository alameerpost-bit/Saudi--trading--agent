import { backtestSaudiTrendStrategy } from './backtest.js';
import { HISTORICAL_SKILL_PROFILES, HISTORICAL_BUDGET, historicalTechnicalScreen, validateHistoricalSkillInputs } from './research-skills.js';
import { assessOhlcvQuality } from './safety.js';

const round = n => Number(n.toFixed(2));

// Independent equal-capital sleeves; never shares cash or rebalances across stocks.
// All sleeves use the very same sessions, and the untouched test window starts flat.
export function backtestPortfolio({ stocks, benchmarkCandles, capitalSar, riskPercent, commissionPercent, slippageBps, provenance, privateEvaluation = false, researchStrategy = null, skillProfile = "none" }) {
  const provisional = provenance === 'ARGAAM_SANDBOX_PRIVATE_EVALUATION' && privateEvaluation === true;
  if (provenance !== 'SYNTHETIC_FIXTURE' && !provisional) throw new Error('historical_market_evaluation_not_authorized');
  const symbols = Object.keys(stocks ?? {}).sort();
  if (symbols.length < 2) throw new Error('multiple_stocks_required');
  const n = benchmarkCandles?.length;
  if (!Number.isInteger(n) || n < 100 || !assessOhlcvQuality(benchmarkCandles).eligible) throw new Error('at_least_100_aligned_sessions_required');
  for (const symbol of symbols) {
    if (stocks[symbol].length !== n || !stocks[symbol].every((c, i) => c.timestamp === benchmarkCandles[i].timestamp)) throw new Error('exact_session_alignment_required');
  }
  if(!Object.hasOwn(HISTORICAL_SKILL_PROFILES,skillProfile)) throw new Error('unknown_historical_skill_profile');
  const skills=HISTORICAL_SKILL_PROFILES[skillProfile];
  if(skills.screen) validateHistoricalSkillInputs(stocks,benchmarkCandles);
  const split = Math.floor(n * 0.7);
  const run = (start, end) => {
    const benchmark = benchmarkCandles.slice(0, end);
    const dateSelections=new Map();
    if(skills.screen){
      // Slice to the evaluation boundary; individual ranks use only that day's prefix.
      const windowStocks=Object.fromEntries(symbols.map(s=>[s,stocks[s].slice(0,end)]));
      for(let i=start-1;i<end-1;i++){
        const r=historicalTechnicalScreen(windowStocks,benchmark,i);
        dateSelections.set(r.asOf,new Set(r.selected));
      }
    }
    const historicalScreen=skills.screen?(symbol,date)=>dateSelections.get(date)?.has(symbol)===true:null;
    const historicalBudget=skills.budget?HISTORICAL_BUDGET:null;
    const results = symbols.map(symbol => backtestSaudiTrendStrategy({
      symbol, candles: stocks[symbol].slice(0, end), benchmarkCandles: benchmark,
      capitalSar: capitalSar / symbols.length, riskPercent, commissionPercent, slippageBps,
      evaluationStartIndex: start, researchStrategy, historicalScreen, historicalBudget
    }));
    let peak = capitalSar, drawdown = 0;
    const curve = results[0].equityCurve.map((bar, i) => {
      const equity = results.reduce((sum, r) => sum + r.equityCurve[i].equitySar, 0);
      peak = Math.max(peak, equity);
      drawdown = Math.max(drawdown, (peak - equity) / peak * 100);
      return { timestamp: bar.timestamp, equitySar: equity };
    });
    const trades = results.flatMap(r => r.trades);
    const wins = trades.filter(t => t.pnlSar > 0).length;
    const losses = trades.filter(t => t.pnlSar < 0).length;
    const grossProfit = trades.reduce((sum,t)=>sum+Math.max(0,t.pnlSar),0);
    const grossLoss = trades.reduce((sum,t)=>sum+Math.max(0,-t.pnlSar),0);
    const dates = new Map(benchmark.map((bar,i)=>[bar.timestamp,i]));
    const durations = trades.map(t=>dates.get(t.exitDate)-dates.get(t.entryDate)+1);
    const exits = {};
    for (const t of trades) exits[t.exitReason]=(exits[t.exitReason]??0)+1;
    const net = (curve.at(-1).equitySar / capitalSar - 1) * 100;
    const benchmarkReturn = (benchmark.at(-1).close / benchmark[start].open - 1) * 100;
    return { period: { from: benchmark[start].timestamp, to: benchmark.at(-1).timestamp },
      summary: { trades: trades.length, wins, losses, grossProfitSar:round(grossProfit), grossLossSar:round(grossLoss),
        eligibleSignals:results.reduce((sum,r)=>sum+r.summary.eligibleSignals,0),
        ...(skillProfile!=='none'?{skillScreenRejected:results.reduce((sum,r)=>sum+(r.summary.skillScreenRejected??0),0),skillBudgetRejected:results.reduce((sum,r)=>sum+(r.summary.skillBudgetRejected??0),0)}:{}),
        profitFactor:grossLoss>0?round(grossProfit/grossLoss):null,
        meanHoldingSessions:durations.length?round(durations.reduce((a,b)=>a+b,0)/durations.length):null,
        maxHoldingSessions:durations.length?Math.max(...durations):null, exits,
        winRatePercent: trades.length ? round(wins / trades.length * 100) : null,
        netReturnPercent: round(net), benchmarkReturnPercent: round(benchmarkReturn),
        alphaPercentagePoints: round(net - benchmarkReturn), maxDrawdownPercent: round(drawdown),
        transactionCostsSar: round(results.reduce((sum, r) => sum + r.summary.transactionCostsSar, 0)) },
      stocks: results.map(r => ({ symbol: r.symbol, ...r.summary })), equityCurve: curve };
  };
  return { provenance, evaluationAllowed: false, resultType: provisional ? 'private_sandbox_provisional_not_investment_evidence' : 'synthetic_technical_check_not_investment_evidence',
    allocation: 'equal_initial_capital_independent_sleeves', ...(skillProfile!=='none'?{skillProfile}:{}), trainFraction: 0.7,
    train: run(50, split), test: run(split, n) };
}

