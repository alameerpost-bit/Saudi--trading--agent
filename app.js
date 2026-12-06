const $ = id => document.getElementById(id);
const API_BASE = "https://saudi-trading-agent.onrender.com";
const WATCH_KEY = "saudi-agent-watchlist-v2";
const RISK_KEY = "saudi-agent-risk-v1";
const PREFERENCES_KEY = "saudi-agent-recommendation-preferences-v1";
const BROKER_KEY = "saudi-agent-broker-settings-v1";
const DEFAULT_PREFERENCES = Object.freeze({style:"swing",risk:"balanced",minimumRiskReward:"2",liquidity:"auto"});
let symbols = readJSON(WATCH_KEY, ["2222"]);
let quotes = {};
let market = null;
let selectedSymbol = null;
if (!Array.isArray(symbols)) symbols = ["2222"];
symbols = [...new Set(symbols.filter(s => /^\d{4,5}$/.test(String(s))))].slice(0,30);
const savedRisk = readJSON(RISK_KEY, null);
let hasSavedRisk = !!savedRisk && validCapital(savedRisk.capital) && validRiskPercent(savedRisk.risk);
const initialRisk = hasSavedRisk ? savedRisk : { capital: 1000, risk: 1 };
$("capital").value = initialRisk.capital;
$("risk").value = initialRisk.risk;
function readJSON(key, fallback){try{return JSON.parse(localStorage.getItem(key) || JSON.stringify(fallback));}catch{return fallback;}}
function readBrokerSettings(){
 const saved=readJSON(BROKER_KEY,{});
 return {name:typeof saved?.name==="string"?saved.name.trim().slice(0,100):"",url:typeof saved?.url==="string"?saved.url.trim().slice(0,500):""};
}
function validBrokerUrl(value){
 if(!value)return "";
 try{const parsed=new URL(value);return ["http:","https:"].includes(parsed.protocol)?parsed.href:"";}catch{return "";}
}
function renderBrokerSettings(){
 const settings=readBrokerSettings();
 $("broker-name").value=settings.name;
 $("broker-url").value=settings.url;
 $("broker-display-name").textContent=settings.name||"لم يتم ضبط اسم الوسيط";
 $("broker-display-detail").textContent=settings.url?"الرابط المحفوظ: "+settings.url:(settings.name?"تم حفظ اسم الوسيط فقط. أضف رابط الموقع لتمكين فتحه مباشرة.":"يمكنك حفظ اسم الوسيط أو رابط موقعه. لا نطلب بيانات الدخول ولا نربط حساب التداول.");
 $("broker-config-state").textContent=settings.name||settings.url?"تم الحفظ على هذا الجهاز":"غير مضبوط";
 const openLink=$("open-broker-website");
 if(settings.url){openLink.href=settings.url;openLink.hidden=false;}else{openLink.removeAttribute("href");openLink.hidden=true;}
}
function openBrokerModal(){
 renderBrokerSettings();
 $("broker-modal").hidden=false;
 document.body.classList.add("risk-modal-open");
 $("broker-name").focus();
}
function closeBrokerModal(){
 $("broker-modal").hidden=true;
 document.body.classList.remove("risk-modal-open");
 $("open-broker-settings-nav").focus();
}
function saveBrokerSettings(){
 const name=$("broker-name").value.trim();
 const rawUrl=$("broker-url").value.trim();
 if(!name&&!rawUrl){$("broker-save-status").textContent="أدخل اسم الوسيط أو رابط موقعه قبل الحفظ.";return;}
 const url=rawUrl?validBrokerUrl(rawUrl):"";
 if(rawUrl&&!url){$("broker-save-status").textContent="الرابط غير صالح. استخدم رابطاً كاملاً يبدأ بـ https:// أو http://.";return;}
 try{localStorage.setItem(BROKER_KEY,JSON.stringify({name,url}));$("broker-save-status").textContent="تم حفظ إعداد الوسيط على هذا الجهاز فقط.";renderBrokerSettings();}
 catch{$("broker-save-status").textContent="تعذر الحفظ في هذا الجهاز.";}
}

function persistWatch(){try{localStorage.setItem(WATCH_KEY,JSON.stringify(symbols));}catch{}}
function money(value,digits=2){const n=Number(value);return Number.isFinite(n)?n.toLocaleString("en-US",{minimumFractionDigits:digits,maximumFractionDigits:digits}):"—";}
function signed(value){const n=Number(value);return Number.isFinite(n)?(n>0?"+":"")+money(n):"—";}
function validCapital(value){return Number.isFinite(Number(value))&&Number(value)>0;}
function validRiskPercent(value){return Number.isFinite(Number(value))&&Number(value)>=0.1&&Number(value)<=5;}
function setStatus(title,detail,kind="neutral"){const box=$("data-notice");box.dataset.kind=kind;$("data-status-title").textContent=title;$("data-status-detail").textContent=detail;}
function readRecommendationPreferences(){
 const saved=readJSON(PREFERENCES_KEY,null);
 if(!saved||typeof saved!=="object")return {...DEFAULT_PREFERENCES};
 return {
  style:["swing","scalp","invest","all"].includes(saved.style)?saved.style:DEFAULT_PREFERENCES.style,
  risk:["conservative","balanced","high"].includes(saved.risk)?saved.risk:DEFAULT_PREFERENCES.risk,
  minimumRiskReward:["1.5","2","3"].includes(String(saved.minimumRiskReward))?String(saved.minimumRiskReward):DEFAULT_PREFERENCES.minimumRiskReward,
  liquidity:["auto","high","medium"].includes(saved.liquidity)?saved.liquidity:DEFAULT_PREFERENCES.liquidity
 };
}
function setRecommendationPreferenceFields(preferences){
 $("preference-style").value=preferences.style;
 $("preference-risk").value=preferences.risk;
 $("preference-rr").value=preferences.minimumRiskReward;
 $("preference-liquidity").value=preferences.liquidity;
}
function currentRecommendationPreferences(){
 return {style:$("preference-style").value,risk:$("preference-risk").value,minimumRiskReward:$("preference-rr").value,liquidity:$("preference-liquidity").value};
}
function saveRecommendationPreferences(){
 const preferences=currentRecommendationPreferences();
 if(!["swing","scalp","invest","all"].includes(preferences.style)||!["conservative","balanced","high"].includes(preferences.risk)||!["1.5","2","3"].includes(preferences.minimumRiskReward)||!["auto","high","medium"].includes(preferences.liquidity)){
  $("recommendation-preferences-status").textContent="تعذر حفظ الإعدادات: تحقق من الاختيارات.";return;
 }
 try{localStorage.setItem(PREFERENCES_KEY,JSON.stringify(preferences));$("recommendation-preferences-status").textContent="حُفظت التفضيلات على هذا الجهاز. لن تتجاوز ضوابط الحماية الأساسية.";}
 catch{$("recommendation-preferences-status").textContent="تعذر الحفظ في هذا الجهاز.";}
}
function updateRiskBudget(){const capital=Number($("capital").value),risk=Number($("risk").value);$("risk-budget").innerHTML=validCapital(capital)&&validRiskPercent(risk)?money(capital*risk/100)+' <small>ر.س</small>':"—";}
function renderMarket(){
 const d=market?.data;if(!d)return;
 const rawBreadth=[d.advancing,d.declining,d.unchanged];
 const breadth=rawBreadth.map(Number);
 $("advancing").textContent=d.advancing??"—";$("declining").textContent=d.declining??"—";$("unchanged").textContent=d.unchanged??"—";
 const breadthAvailable=rawBreadth.every(value=>value!==null&&value!==undefined&&String(value).trim()!=="")&&breadth.every(n=>Number.isFinite(n)&&n>=0);
 const breadthTotal=breadthAvailable?breadth.reduce((sum,n)=>sum+n,0):0;
 if(breadthTotal>0){
  [["breadth-advancing",breadth[0]],["breadth-declining",breadth[1]],["breadth-unchanged",breadth[2]]].forEach(([id,count])=>$(id).style.width=(count/breadthTotal*100)+"%");
 }else{
  ["breadth-advancing","breadth-declining","breadth-unchanged"].forEach(id=>$(id).style.width="0%");
 }
 const ticker=$("ticker-tasi-value")?.closest(".market-ticker");
 const value=money(d.index_value,2),change=signed(d.index_change),percent=Number.isFinite(Number(d.index_change_percent))?signed(d.index_change_percent)+"%":"—";
 if(ticker){
  ticker.classList.toggle("negative",Number(d.index_change_percent)<0);
  [["ticker-tasi-value","ticker-tasi-value-copy",value],["ticker-tasi-change","ticker-tasi-change-copy",change],["ticker-tasi-percent","ticker-tasi-percent-copy",percent]].forEach(([a,b,v])=>{const first=$(a),second=$(b);if(first)first.textContent=v;if(second)second.textContent=v;});
 }
}
function quoteFreshness(q){if(!q)return "لم تصل قراءة";if(q.is_delayed===true)return "متأخرة — لا توصية";if(!q.updated_at)return "توقيت المصدر غير متاح";const date=new Date(q.updated_at);if(Number.isNaN(date.getTime()))return "توقيت غير صالح";return "وقت المصدر: "+date.toLocaleString("ar-SA",{dateStyle:"short",timeStyle:"short"});}
function renderWatchlist(){
 const body=$("watch-list");body.replaceChildren();refreshOpportunitySymbols();
 if(!symbols.length){const tr=document.createElement("tr"),td=document.createElement("td");td.colSpan=6;td.className="empty-row";td.textContent="قائمة المراقبة فارغة. أضف رمز سهم للبدء.";tr.append(td);body.append(tr);return;}
 for(const symbol of symbols){
  const q=quotes[symbol]?.data;const tr=document.createElement("tr");
  const name=document.createElement("td"),open=document.createElement("button");open.type="button";open.className="symbol-button";open.textContent=symbol;open.addEventListener("click",()=>showStock(symbol));name.append(open);tr.append(name);
  const price=document.createElement("td");price.textContent=q?money(q.price):"—";tr.append(price);
  const change=document.createElement("td");change.textContent=q?signed(q.change)+" ("+signed(q.change_percent)+"%)":"—";change.dir="ltr";tr.append(change);
  const freshness=document.createElement("td");freshness.textContent=quoteFreshness(q);tr.append(freshness);
  const detail=document.createElement("td"),detailBtn=document.createElement("button");detailBtn.type="button";detailBtn.className="row-action";detailBtn.textContent="عرض";detailBtn.addEventListener("click",()=>showStock(symbol));detail.append(detailBtn);tr.append(detail);
  const remove=document.createElement("td"),removeBtn=document.createElement("button");removeBtn.type="button";removeBtn.className="row-action remove";removeBtn.textContent="حذف";removeBtn.addEventListener("click",()=>{symbols=symbols.filter(s=>s!==symbol);delete quotes[symbol];persistWatch();renderWatchlist();if(selectedSymbol===symbol)clearStockDetail();});remove.append(removeBtn);tr.append(remove);body.append(tr);
 }
}

function refreshOpportunitySymbols(){
 const select=$("opportunity-symbol");if(!select)return;
 const current=select.value;select.replaceChildren();
 for(const symbol of symbols){const option=document.createElement("option");option.value=symbol;option.textContent=symbol;select.append(option);}
 if(symbols.includes(current))select.value=current;
 const button=$("run-opportunity-analysis");if(button)button.disabled=!hasSavedRisk||symbols.length===0;
}
function renderOpportunityResult(result){
 const box=$("opportunity-result");box.replaceChildren();box.hidden=false;
 const heading=document.createElement("h4");
 const recommendation=result.recommendation;
 heading.textContent=result.status==="CANDIDATE_REQUIRES_USER_APPROVAL"?"فرصة مرشحة — تتطلب موافقتك":result.status==="BLOCKED"?"تم حجب التحليل":"لا توجد توصية مستوفية للشروط";
 box.append(heading);box.dataset.state=recommendation?"candidate":result.status==="BLOCKED"?"blocked":"none";
 if(recommendation){
  const grid=document.createElement("div");grid.className="result-grid";
  const metrics=[["الدخول",money(recommendation.entry)+" ر.س"],["الهدف",money(recommendation.target)+" ر.س"],["وقف الخسارة",money(recommendation.stopLoss)+" ر.س"],["العائد/المخاطرة",recommendation.riskReward+" : 1"],["الكمية",recommendation.quantity+" سهم"],["المخاطرة المقدرة",money(recommendation.estimatedRiskSar)+" ر.س"],["الثقة الفنية",recommendation.confidenceScore+"%"]];
  for(const [label,value] of metrics){const item=document.createElement("div");item.className="result-metric";const small=document.createElement("small");small.textContent=label;const strong=document.createElement("b");strong.textContent=value;item.append(small,strong);grid.append(item);}
  box.append(grid);
 }
 if(Array.isArray(result.reasons)&&result.reasons.length){const list=document.createElement("ul");for(const reason of result.reasons){const item=document.createElement("li");item.textContent=reason;list.append(item);}box.append(list);}
 const note=document.createElement("p");note.className="muted";note.textContent="المصدر: "+(result.source||"غير متاح")+" · توقيت المصدر: "+(result.sourceTimestamp||"غير متاح")+" · التداول الآلي معطّل. هذه نتيجة تحليلية ولا تنفذ أي أمر.";box.append(note);
}
function renderOpportunityScanItem(symbol,result){
 const card=document.createElement("article");card.className="opportunity-scan-item";
 const title=document.createElement("h4");title.textContent=symbol+" · "+(result.status==="CANDIDATE_REQUIRES_USER_APPROVAL"?"فرصة مرشحة":result.status==="BLOCKED"?"محجوب":"لا توجد فرصة مستوفية");card.append(title);
 if(result.recommendation){
  const rec=result.recommendation;const metrics=[["الدخول",money(rec.entry)+" ر.س"],["الهدف",money(rec.target)+" ر.س"],["وقف الخسارة",money(rec.stopLoss)+" ر.س"],["العائد/المخاطرة",rec.riskReward+" : 1"],["الكمية",rec.quantity+" سهم"],["المخاطرة",money(rec.estimatedRiskSar)+" ر.س"]];
  const grid=document.createElement("div");grid.className="result-grid";
  for(const [label,value] of metrics){const item=document.createElement("div");item.className="result-metric";const small=document.createElement("small");small.textContent=label;const strong=document.createElement("b");strong.textContent=value;item.append(small,strong);grid.append(item);}
  card.append(grid);
 }
 if(Array.isArray(result.reasons)&&result.reasons.length){const list=document.createElement("ul");for(const reason of result.reasons){const item=document.createElement("li");item.textContent=reason;list.append(item);}card.append(list);}
 const note=document.createElement("p");note.className="muted";note.textContent="المصدر: "+(result.source||"غير متاح")+" · وقت المصدر: "+(result.sourceTimestamp||"غير متاح")+" · لا يوجد تنفيذ آلي.";card.append(note);
 return card;
}
async function runOpportunityAnalysis(){
 const button=$("run-opportunity-analysis"),symbolsToScan=[...symbols];
 if(!hasSavedRisk){$("opportunity-analysis-status").textContent="أكمل إعداد رأس المال ونسبة المخاطرة أولاً.";return;}
 if(!symbolsToScan.length){$("opportunity-analysis-status").textContent="قائمة المراقبة فارغة. أضف الأسهم أولاً.";return;}
 button.disabled=true;button.textContent="جارٍ فحص القائمة…";
 const output=$("opportunity-result");output.replaceChildren();output.hidden=false;
 $("opportunity-analysis-status").textContent="يتم فحص "+symbolsToScan.length+" سهماً بالتتابع. يتوقف الفحص عند تعذر التحقق من المزود أو الحصة.";
 try{
  const quota=await getJSON("/api/provider/quota");
  if(quota.blocked)throw Object.assign(new Error("حصة سهمك مستنفدة؛ أوقف الفحص قبل إرسال أي تحليل."),{code:quota.reason||"daily_quota_exhausted",retryAt:quota.retryAt});
  let completed=0,candidates=0;
  for(const symbol of symbolsToScan){
   if(!symbols.includes(symbol))continue;
   $("opportunity-analysis-status").textContent="فحص "+symbol+" ("+(completed+1)+" من "+symbolsToScan.length+") — الطلبات متسلسلة لتجنب الضغط على المزود.";
   const response=await fetch(API_BASE+"/api/opportunities/analyze",{method:"POST",headers:{"Content-Type":"application/json","Accept":"application/json"},cache:"no-store",body:JSON.stringify({
    symbol,preferences:readRecommendationPreferences(),
    riskSettings:{capitalSar:Number($("capital").value),riskPercent:Number($("risk").value)}
   })});
   const result=await response.json().catch(()=>({}));
   if(!response.ok){
    const error=new Error(result.message||result.error||("HTTP "+response.status));error.code=result.error||null;error.status=response.status;error.retryAt=result.retryAt||null;throw error;
   }
   if(!symbols.includes(symbol))continue;
   output.append(renderOpportunityScanItem(symbol,result));completed++;
   if(result.recommendation) candidates++;
  }
  $("opportunity-analysis-status").textContent="اكتمل فحص "+completed+" من "+symbolsToScan.length+" أسهم. الفرص المرشحة: "+candidates+" — جميعها تتطلب موافقتك ولا تنفذ تلقائياً.";
 }catch(error){
  const quotaFailure=["daily_quota_exhausted","provider_rate_limited"].includes(error.code)||error.status===429;
  $("opportunity-analysis-status").textContent=(quotaFailure?"أوقف الفحص لحماية حصة سهمك. ":"توقف الفحص احترازياً بسبب تعذر التحقق من البيانات. ")+error.message+" لم تُصدر توصية للأسهم التي لم تُفحص.";
 }
 button.disabled=!hasSavedRisk||symbols.length===0;button.textContent="فحص قائمة المراقبة";
}

function showStock(symbol){
 selectedSymbol=symbol;const q=quotes[symbol]?.data;
 $("stock-detail").scrollIntoView({behavior:"smooth",block:"nearest"});
 $("stock-detail-content").hidden=false;document.querySelector(".detail-placeholder").hidden=true;
 $("detail-symbol").textContent=symbol;$("detail-price").textContent=q?money(q.price)+" ر.س":"غير متاح";
 $("detail-change").textContent=q?signed(q.change)+" ("+signed(q.change_percent)+"%)":"غير متاح";
 $("detail-time").textContent=q?.updated_at?new Date(q.updated_at).toLocaleString("ar-SA"):"غير متاح";
 $("detail-state").textContent=q?(q.is_delayed===true?"بيانات متأخرة":"قراءة مزود — تحقق من التوقيت"):"لا توجد قراءة";
 $("detail-source").textContent="المصدر: "+(quotes[symbol]?.provider||"SAHMK")+" · وقت استلام الخادم: "+(quotes[symbol]?.retrievedAt||"غير متاح");
}
function clearStockDetail(){selectedSymbol=null;$("stock-detail-content").hidden=true;document.querySelector(".detail-placeholder").hidden=false;}
async function getJSON(path){const response=await fetch(API_BASE+path,{headers:{Accept:"application/json"},cache:"no-store"});const body=await response.json().catch(()=>({}));if(!response.ok){const error=new Error(body.message||body.error||("HTTP "+response.status));error.code=body.error||null;error.status=response.status;error.retryAt=body.retryAt||null;throw error;}return body;}
async function refreshData(){
 const button=$("refresh-data");button.disabled=true;button.textContent="جارٍ التحديث…";setStatus("جارٍ التحقق من حصة سهمك","يتم التحقق من حالة مزود البيانات قبل إرسال طلبات جديدة.","neutral");
 try{
  const quota=await getJSON("/api/provider/quota");
  if(quota.blocked){
   const reset=quota.retryAt?new Date(quota.retryAt).toLocaleString("ar-SA",{timeZone:"Asia/Riyadh",dateStyle:"medium",timeStyle:"short"}):"بعد انتهاء فترة الحظر";
   $("provider-health").textContent=quota.reason==="daily_quota_exhausted"?"الحصة اليومية مستنفدة":"طلبات سهمك متوقفة مؤقتاً";
   $("provider-health").closest(".system-status-item").dataset.state="bad";
   $("provider-health-copy").textContent=$("provider-health").textContent;
   $("quality-health").textContent="لا توجد طلبات جديدة — البيانات غير محدثة";
   $("quality-health").closest(".system-status-item").dataset.state="warning";
   $("quality-health-copy").textContent=$("quality-health").textContent;
   setStatus("تم إيقاف طلبات سهمك تلقائياً","لن يرسل النظام أي طلبات إضافية إلى سهمك حتى "+reset+". لا تصدر توصيات باستخدام بيانات قديمة.","warning");
   button.disabled=false;button.textContent="↻ تحديث البيانات";return;
  }
  if(quota.recoveryProbeRequired){
   const probe=await getJSON("/api/health/provider");
   if(!probe.ok)throw new Error("لم ينجح الفحص الصحي بعد فترة إيقاف الحصة.");
   $("provider-health").textContent="اجتاز فحص استعادة الاتصال";
   $("provider-health").closest(".system-status-item").dataset.state="good";
   $("provider-health-copy").textContent=$("provider-health").textContent;
  }
 }catch(error){
  $("provider-health").textContent="تعذر التحقق من حصة سهمك";
  $("provider-health").closest(".system-status-item").dataset.state="bad";
  $("provider-health-copy").textContent=$("provider-health").textContent;
  $("quality-health").textContent="تم إيقاف التحديث احترازياً";
  $("quality-health").closest(".system-status-item").dataset.state="warning";
  $("quality-health-copy").textContent=$("quality-health").textContent;
  setStatus("لم يتم إرسال طلبات إلى سهمك","تعذر التحقق من حالة الحصة أو فشل فحص الاستعادة. أوقف النظام التحديث احترازياً؛ لا تستخدم بيانات قديمة لإصدار توصيات.","warning");
  button.disabled=false;button.textContent="↻ تحديث البيانات";return;
 }
 const requestedSymbols=[...symbols];const results=await Promise.allSettled([getJSON("/api/market/summary"),...requestedSymbols.map(s=>getJSON("/api/quote/"+encodeURIComponent(s)))]);
 const marketResult=results[0];if(marketResult.status==="fulfilled"){market=marketResult.value;renderMarket();}
 let good=0,delayed=market?.data?.is_delayed===true,missingTimestamp=!market?.data?.timestamp;
 requestedSymbols.forEach((symbol,index)=>{const result=results[index+1];if(result.status==="fulfilled"){quotes[symbol]=result.value;good++;if(result.value.data?.is_delayed===true)delayed=true;if(!result.value.data?.updated_at)missingTimestamp=true;}else delete quotes[symbol];});
 renderWatchlist();if(selectedSymbol)showStock(selectedSymbol);
 const failed=results.filter(r=>r.status==="rejected").length;const now=new Date().toLocaleString("ar-SA",{dateStyle:"medium",timeStyle:"medium"});
 $("last-retrieved").textContent="آخر محاولة جلب: "+now;$("system-time").textContent=now;
 const providerStatus=$("provider-health"),qualityStatus=$("quality-health");
 providerStatus.textContent=marketResult.status==="fulfilled"?"متصل — استجابة مستلمة":"تعذر الاتصال";
 providerStatus.closest(".system-status-item").dataset.state=marketResult.status==="fulfilled"?"good":"bad";
 qualityStatus.textContent=delayed?"قراءة متأخرة — محجوبة":missingTimestamp?"توقيت غير مكتمل":"استلام ناجح — التحقق الفني مطلوب";
 qualityStatus.closest(".system-status-item").dataset.state="warning";
 $("provider-health-copy").textContent=providerStatus.textContent;
 $("quality-health-copy").textContent=qualityStatus.textContent;
 $("system-time-copy").textContent=now;
 if(marketResult.status==="fulfilled"&&good===requestedSymbols.length&&!delayed&&!missingTimestamp){setStatus("وصلت القراءات — التوصيات ما زالت محجوبة","تم استلام البيانات، لكن لا توجد حالياً طبقة تحليل فني مكتملة ومختبرة لإصدار فرص دخول. راجع توقيت كل سهم قبل استخدام السعر.","success");}
 else{
  const quotaError=results.find(r=>r.status==="rejected"&&["daily_quota_exhausted","provider_rate_limited"].includes(r.reason?.code))?.reason;
  if(quotaError){
   const reset=quotaError.retryAt?new Date(quotaError.retryAt).toLocaleString("ar-SA",{timeZone:"Asia/Riyadh",dateStyle:"medium",timeStyle:"short"}):"بعد انتهاء فترة الانتظار";
   providerStatus.textContent=quotaError.code==="daily_quota_exhausted"?"الحصة اليومية مستنفدة":"حد الطلبات مفعل";
   providerStatus.closest(".system-status-item").dataset.state="bad";
   qualityStatus.textContent="تم إيقاف التحديث — لا تستخدم البيانات الحالية للتوصيات";
   $("provider-health-copy").textContent=providerStatus.textContent;$("quality-health-copy").textContent=qualityStatus.textContent;
   setStatus("تم إيقاف طلبات سهمك تلقائياً","لن يرسل النظام طلبات أخرى إلى سهمك حتى "+reset+". لا توجد توصيات دخول أثناء توقف المزود.","warning");
  }else{
   const errors=results.filter(r=>r.status==="rejected").map(r=>r.reason?.message).filter(Boolean).join(" | ");
   setStatus(delayed?"البيانات متأخرة":"البيانات غير مكتملة","تم استلام "+good+" من "+requestedSymbols.length+" قراءات أسهم. الطلبات المتعثرة: "+failed+". "+errors+" لا توجد فرص دخول أو توصيات في هذه الحالة.","warning");
  }
 }
 button.disabled=false;button.textContent="↻ تحديث البيانات";
}
$("watch-form").addEventListener("submit",event=>{
 event.preventDefault();const input=$("symbol"),symbol=input.value.trim();
 if(!/^\d{4,5}$/.test(symbol)){input.setCustomValidity("أدخل رمز تداول من 4 أو 5 أرقام.");input.reportValidity();return;}
 input.setCustomValidity("");if(symbols.includes(symbol)){input.value="";return;}
 if(symbols.length>=30){input.setCustomValidity("الحد الأقصى 30 سهماً في قائمة المراقبة.");input.reportValidity();return;}
 symbols.push(symbol);persistWatch();renderWatchlist();input.value="";refreshData();
});
$("symbol").addEventListener("input",()=>$("symbol").setCustomValidity(""));
$("refresh-data").addEventListener("click",refreshData);
$("capital").addEventListener("input",updateRiskBudget);$("risk").addEventListener("input",updateRiskBudget);
function openRiskModal(required=false){$("risk-modal").hidden=false;document.body.classList.add("risk-modal-open");$("close-risk-settings").hidden=required;setTimeout(()=>$("capital").focus(),0);}
function closeRiskModal(){if(!hasSavedRisk)return;$("risk-modal").hidden=true;document.body.classList.remove("risk-modal-open");$("open-risk-settings").focus();}
function openRecommendationModal(){ $("recommendation-modal").hidden=false;document.body.classList.add("risk-modal-open");$("close-recommendation-controls").focus(); }
 function closeRecommendationModal(){ $("recommendation-modal").hidden=true;document.body.classList.remove("risk-modal-open");$("open-recommendation-controls-nav").focus(); }
 setRecommendationPreferenceFields(readRecommendationPreferences());
 $("save-recommendation-preferences").addEventListener("click",saveRecommendationPreferences);
 $("reset-recommendation-preferences").addEventListener("click",()=>{setRecommendationPreferenceFields({...DEFAULT_PREFERENCES});saveRecommendationPreferences();});
 $("open-recommendation-controls-nav").addEventListener("click",openRecommendationModal);
 $("close-recommendation-controls").addEventListener("click",closeRecommendationModal);
 $("done-recommendation-controls").addEventListener("click",closeRecommendationModal);
 $("recommendation-modal").addEventListener("click",event=>{if(event.target===$("recommendation-modal"))closeRecommendationModal();});
 $("open-risk-settings").addEventListener("click",()=>openRiskModal(false));
$("close-risk-settings").addEventListener("click",closeRiskModal);
$("risk-modal").addEventListener("click",event=>{if(event.target===$("risk-modal"))closeRiskModal();});
document.addEventListener("keydown",event=>{if(event.key==="Escape"){if(!$("broker-modal").hidden)closeBrokerModal();else if(!$("recommendation-modal").hidden)closeRecommendationModal();else if(!$("risk-modal").hidden)closeRiskModal();}});

$("open-broker-settings-nav").addEventListener("click",openBrokerModal);
$("open-broker-settings").addEventListener("click",openBrokerModal);
$("close-broker-settings").addEventListener("click",closeBrokerModal);
$("broker-modal").addEventListener("click",event=>{if(event.target===$("broker-modal"))closeBrokerModal();});
$("save-broker-settings").addEventListener("click",saveBrokerSettings);
$("clear-broker-settings").addEventListener("click",()=>{
 try{localStorage.removeItem(BROKER_KEY);$("broker-save-status").textContent="تم مسح إعداد الوسيط من هذا الجهاز.";renderBrokerSettings();}
 catch{$("broker-save-status").textContent="تعذر مسح الإعداد.";}
});
renderBrokerSettings();
$("run-opportunity-analysis").addEventListener("click",runOpportunityAnalysis);
$("save-risk").addEventListener("click",()=>{
 const capital=Number($("capital").value),risk=Number($("risk").value);
 if(!validCapital(capital)||!validRiskPercent(risk)){$("risk-save-status").textContent="أدخل رأس مال موجباً ونسبة مخاطرة بين 0.1% و5%." ;return;}
 try{localStorage.setItem(RISK_KEY,JSON.stringify({capital,risk}));hasSavedRisk=true;$("risk-save-status").textContent="تم حفظ إعدادات المخاطر على هذا الجهاز فقط.";}catch{$("risk-save-status").textContent="تعذر الحفظ في هذا الجهاز.";return;}
 updateRiskBudget();refreshOpportunitySymbols();$("risk-modal-description").textContent="تم حفظ الإعدادات. يمكنك تعديلها في أي وقت من أيقونة رأس المال والمخاطر في الشريط العلوي.";closeRiskModal();
});
document.querySelectorAll(".nav-link").forEach(link=>link.addEventListener("click",()=>{document.querySelectorAll(".nav-link").forEach(item=>item.classList.remove("active"));link.classList.add("active");}));
updateRiskBudget();renderWatchlist();refreshData();
if(!hasSavedRisk)openRiskModal(true);
if("serviceWorker" in navigator&&location.protocol.startsWith("http"))addEventListener("load",()=>navigator.serviceWorker.register("./service-worker.js").catch(()=>{}));
