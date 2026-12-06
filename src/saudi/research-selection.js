// Selection uses development ONLY. Holdout can reject but never select a runner-up.
// A Sandbox result is never eligible for live recommendations.
export function summarizeResearchGroups(reports, scenario, period, strategy) {
  const a=reports.map(r=>r.strategies[strategy][scenario][period].summary);
  const sum=k=>a.reduce((s,v)=>s+v[k],0);
  const trades=sum('trades'), wins=sum('wins'), losses=sum('losses');
  const profit=sum('grossProfitSar'), loss=sum('grossLossSar');
  return {trades,wins,losses,winRatePercent:trades?100*wins/trades:null,
    netReturnPercent:sum('netReturnPercent')/a.length,
    benchmarkReturnPercent:sum('benchmarkReturnPercent')/a.length,
    worstGroupDrawdownPercent:Math.max(...a.map(v=>v.maxDrawdownPercent)),
    profitFactor:loss>0?profit/loss:null,
    meanHoldingSessions:trades?a.reduce((s,v)=>s+(v.meanHoldingSessions??0)*v.trades,0)/trades:null,
    maxHoldingSessions:Math.max(...a.map(v=>v.maxHoldingSessions??0)),
    groupReturns:a.map(v=>v.netReturnPercent)};
}
export function selectResearchCandidate(reports) {
  if(reports.length!==2||new Set(reports.map(r=>r.group)).size!==2||reports.some(r=>!r.ok)) throw new Error('two_successful_groups_required');
  const names=['breakout','support_rebound','trend_pullback'];
  const development=names.map(strategy=>({strategy,...summarizeResearchGroups(reports,'costs','train',strategy)}));
  const eligible=development.filter(r=>r.trades>=20&&r.groupReturns.every(x=>x>0)&&
    r.profitFactor!==null&&r.profitFactor>=1.2&&r.worstGroupDrawdownPercent<=5);
  eligible.sort((a,b)=>b.netReturnPercent-a.netReturnPercent||b.profitFactor-a.profitFactor||a.strategy.localeCompare(b.strategy));
  const candidate=eligible[0]??null;
  const holdout=candidate?summarizeResearchGroups(reports,'costs','test',candidate.strategy):null;
  const passed=holdout!==null&&holdout.trades>=20&&holdout.groupReturns.every(x=>x>0)&&
    holdout.profitFactor!==null&&holdout.profitFactor>1&&holdout.worstGroupDrawdownPercent<=5;
  return {selectedOnDevelopment:candidate?.strategy??null,holdoutPassed:passed,
    liveActivationAllowed:false,status:passed?'provisional_candidate_requires_verified_data':'no_strategy_validated',
    development,holdout};
}
