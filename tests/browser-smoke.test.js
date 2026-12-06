import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = fileURLToPath(new URL('../', import.meta.url));
const mime = { '.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.webmanifest':'application/manifest+json','.svg':'image/svg+xml' };
let server, origin, browser;

test.before(async () => {
  server = createServer(async (req,res) => {
    try {
      const pathname=decodeURIComponent(new URL(req.url,'http://localhost').pathname);
      const relative=pathname==='/'?'index.html':pathname.slice(1);
      const file=normalize(join(root,relative));
      if(!file.startsWith(root)){res.writeHead(403).end();return;}
      const body=await readFile(file);
      res.writeHead(200,{'Content-Type':mime[extname(file)]||'application/octet-stream'});res.end(body);
    } catch { res.writeHead(404).end('Not found'); }
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  origin='http://127.0.0.1:'+server.address().port;
  browser=await chromium.launch({headless:true});
});
test.after(async()=>{await browser?.close();await new Promise(resolve=>server?.close(resolve));});

function mockProvider(page,{delayed=false,quotaBlocked=false,recoveryProbeRequired=false}={}) {
  const calls=[];
  return page.route('https://saudi-trading-agent.onrender.com/**',async route=>{
    const url=new URL(route.request().url());calls.push({method:route.request().method(),path:url.pathname});
    if(url.pathname==='/api/provider/quota')return route.fulfill({json:{
      provider:'SAHMK',blocked:quotaBlocked,reason:quotaBlocked?'daily_quota_exhausted':null,
      retryAt:quotaBlocked?'2026-12-07T08:00:00.000Z':null,recoveryProbeRequired,tradingEnabled:false
    }});
    if(url.pathname==='/api/health/provider')return route.fulfill({json:{
      ok:true,provider:'SAHMK',authenticated:true,isDelayed:false,tradingEnabled:false
    }});
    if(url.pathname==='/api/market/summary')return route.fulfill({json:{provider:'MOCK',data:{
      index_value:10800.5,index_change:12.5,index_change_percent:0.12,market_mood:'Bullish',
      advancing:120,declining:80,unchanged:15,timestamp:'2026-12-06T09:00:00+03:00',is_delayed:delayed
    }}});
    if(url.pathname.startsWith('/api/quote/'))return route.fulfill({json:{provider:'MOCK',symbol:url.pathname.split('/').pop(),retrievedAt:'2026-12-06T09:00:01+03:00',data:{
      price:25.4,change:0.2,change_percent:0.79,is_delayed:delayed,updated_at:'2026-12-06T09:00:00+03:00'
    }}});
    if(url.pathname==='/api/skills')return route.fulfill({json:{skills:Array.from({length:11},(_,i)=>({id:'skill-'+(i+1),nameAr:'مهارة '+(i+1),purpose:'اختبار تجريبي',notes:'غير مفعّلة'}))}});
    return route.fulfill({status:404,json:{error:'mock_not_found'}});
  }).then(()=>calls);
}

test('dashboard v2 exposes only trader-facing sections and hides internal roadmap and skills',async()=>{
 const page=await browser.newPage();const calls=await mockProvider(page);
 await page.goto(origin);
 await page.locator('#risk-modal').waitFor({state:'visible'});
 await page.locator('#save-risk').click();
 assert.equal(await page.locator('#risk-modal').isVisible(),false);
 assert.equal(await page.locator('.nav-link').count(),5);
 assert.equal(await page.locator('#roadmap').count(),0);
 assert.equal(await page.locator('.skills-panel').count(),0);
 assert.equal(await page.locator('.skill-item').count(),0);
 assert.ok(!calls.some(call=>call.path==='/api/skills'));
 assert.equal((await page.locator('#ticker-tasi-value').innerText()).trim(),'10,800.50');
 assert.match(await page.locator('#data-status-title').innerText(),/التوصيات ما زالت محجوبة/);
 assert.match(await page.locator('#opportunities-title').innerText(),/لا توجد فرص دخول/);
 assert.ok(calls.every(call=>call.method==='GET'));
 assert.ok(!calls.some(call=>/order|trade|broker/i.test(call.path)));
 await page.close();
});

test('watchlist add/remove, stock details and topbar risk settings work',async()=>{
 const page=await browser.newPage();await mockProvider(page);
 await page.goto(origin);
 await page.locator('#risk-modal').waitFor({state:'visible'});
 await page.locator('#save-risk').click();
 await page.locator('#watch-list tr').first().waitFor();
 await page.locator('#symbol').fill('1120');await page.locator('#watch-form button').click();
 await page.locator('#watch-list').getByText('1120').waitFor();
 await page.locator('#watch-list tr').filter({hasText:'1120'}).getByRole('button',{name:'عرض'}).click();
 assert.equal((await page.locator('#detail-symbol').innerText()).trim(),'1120');
 await page.locator('#open-risk-settings').click();
 await page.locator('#capital').fill('5000');await page.locator('#risk').fill('1.5');
 assert.match(await page.locator('#risk-budget').innerText(),/75\.00/);
 await page.locator('#save-risk').click();
 assert.equal(await page.locator('#risk-modal').isVisible(),false);
 await page.locator('#watch-list tr').filter({hasText:'1120'}).getByRole('button',{name:'حذف'}).click();
 assert.equal(await page.locator('#watch-list').getByText('1120').count(),0);
 await page.close();
});

test('recommendation governance is absent from dashboard content and opens only from navigation',async()=>{
 const page=await browser.newPage();await mockProvider(page);
 await page.goto(origin);
 await page.locator('#risk-modal').waitFor({state:'visible'});
 await page.locator('#save-risk').click();
 assert.equal(await page.locator('#recommendations').count(),0);
 assert.equal(await page.locator('#open-recommendation-controls').count(),0);
 assert.equal(await page.locator('#open-recommendation-controls-secondary').count(),0);
 await page.locator('#open-recommendation-controls-nav').click();
 assert.equal(await page.locator('#recommendation-modal').isVisible(),true);
 await page.getByText('مصدر البيانات وحداثتها',{exact:true}).waitFor();
 await page.getByText('الهدف السعري',{exact:true}).waitFor();
 await page.locator('#recommendation-modal').getByText('التداول الآلي',{exact:true}).waitFor();
 await page.locator('#done-recommendation-controls').click();
 assert.equal(await page.locator('#recommendation-modal').isVisible(),false);
 await page.close();
});

test('recommendation preferences are editable, validated and persisted locally',async()=>{
 const page=await browser.newPage();await mockProvider(page);
 await page.goto(origin);
 await page.locator('#risk-modal').waitFor({state:'visible'});
 await page.locator('#save-risk').click();
 await page.locator('#open-recommendation-controls-nav').click();
 assert.equal(await page.locator('#preference-style').inputValue(),'swing');
 assert.equal(await page.locator('#preference-risk').inputValue(),'balanced');
 assert.equal(await page.locator('#preference-rr').inputValue(),'2');
 assert.equal(await page.locator('#preference-liquidity').inputValue(),'auto');
 await page.locator('#preference-style').selectOption('invest');
 await page.locator('#preference-risk').selectOption('conservative');
 await page.locator('#preference-rr').selectOption('3');
 await page.locator('#preference-liquidity').selectOption('high');
 await page.locator('#save-recommendation-preferences').click();
 assert.match(await page.locator('#recommendation-preferences-status').innerText(),/حُفظت التفضيلات/);
 await page.reload();
 await page.locator('#open-recommendation-controls-nav').click();
 assert.equal(await page.locator('#preference-style').inputValue(),'invest');
 assert.equal(await page.locator('#preference-risk').inputValue(),'conservative');
 assert.equal(await page.locator('#preference-rr').inputValue(),'3');
 assert.equal(await page.locator('#preference-liquidity').inputValue(),'high');
 await page.locator('#reset-recommendation-preferences').click();
 assert.equal(await page.locator('#preference-style').inputValue(),'swing');
 assert.equal(await page.locator('#preference-risk').inputValue(),'balanced');
 assert.equal(await page.locator('#preference-rr').inputValue(),'2');
 assert.equal(await page.locator('#preference-liquidity').inputValue(),'auto');
 await page.close();
});

test('delayed market data is visibly blocked and never creates an entry signal',async()=>{
 const page=await browser.newPage();await mockProvider(page,{delayed:true});
 await page.goto(origin);
 await page.waitForFunction(()=>document.querySelector('#data-status-title')?.textContent==='البيانات متأخرة');
 assert.match(await page.locator('#quality-health').innerText(),/محجوبة/);
 assert.match(await page.locator('#opportunities-title').innerText(),/لا توجد فرص دخول مؤكدة/);
 await page.close();
});

test('opportunity analysis submits saved preferences and renders guarded result',async()=>{
 const page=await browser.newPage();await mockProvider(page);
 await page.route('https://saudi-trading-agent.onrender.com/api/opportunities/analyze',route=>route.fulfill({json:{
  symbol:'2222',status:'CANDIDATE_REQUIRES_USER_APPROVAL',eligible:true,tradingEnabled:false,
  userApprovalRequired:true,source:'SAHMK',sourceTimestamp:'2026-12-06T09:00:00+03:00',
  recommendation:{side:'BUY_CANDIDATE',entry:25,target:27,stopLoss:24,riskReward:2,quantity:10,estimatedRiskSar:10,confidenceScore:80},
  reasons:[]
 }}));
 await page.goto(origin);
 await page.locator('#risk-modal').waitFor({state:'visible'});
 await page.locator('#save-risk').click();
 await page.locator('#open-recommendation-controls-nav').click();
 await page.locator('#preference-risk').selectOption('conservative');
 await page.locator('#save-recommendation-preferences').click();
 await page.locator('#done-recommendation-controls').click();
 await page.locator('#run-opportunity-analysis').click();
 await page.getByText('فرصة مرشحة — تتطلب موافقتك',{exact:true}).waitFor();
 assert.match(await page.locator('#opportunity-result').innerText(),/27\.00/);
 assert.match(await page.locator('#opportunity-result').innerText(),/التداول الآلي معطّل/);
 await page.close();
});


test('watchlist scan analyzes every saved symbol sequentially and never submits orders',async()=>{
 const page=await browser.newPage();await mockProvider(page);
 const analyzed=[];
 await page.route('https://saudi-trading-agent.onrender.com/api/opportunities/analyze',async route=>{
  const body=route.request().postDataJSON();analyzed.push(body.symbol);
  return route.fulfill({json:{
   symbol:body.symbol,status:'BLOCKED',eligible:false,tradingEnabled:false,
   recommendation:null,source:null,sourceTimestamp:null,reasons:['fixture_blocked']
  }});
 });
 await page.goto(origin);
 await page.locator('#risk-modal').waitFor({state:'visible'});
 await page.locator('#save-risk').click();
 await page.locator('#symbol').fill('1120');await page.locator('#watch-form button').click();
 await page.locator('#run-opportunity-analysis').click();
 await page.getByText(/اكتمل فحص 2 من 2 أسهم/).waitFor();
 assert.deepEqual(analyzed,['2222','1120']);
 assert.equal(await page.locator('.opportunity-scan-item').count(),2);
 assert.ok(analyzed.every(symbol=>/^\\d{4,5}$/.test(symbol)));
 await page.close();
});

test('watchlist scan stops immediately when provider quota is exhausted',async()=>{
 const page=await browser.newPage();await mockProvider(page);
 let analyses=0;
 await page.route('https://saudi-trading-agent.onrender.com/api/opportunities/analyze',async route=>{
  analyses++;
  return route.fulfill({status:429,json:{error:'daily_quota_exhausted',message:'quota exhausted',retryAt:'2026-12-07T08:00:00Z'}});
 });
 await page.goto(origin);
 await page.locator('#risk-modal').waitFor({state:'visible'});
 await page.locator('#save-risk').click();
 await page.locator('#symbol').fill('1120');await page.locator('#watch-form button').click();
 await page.locator('#run-opportunity-analysis').click();
 await page.getByText(/أوقف الفحص لحماية حصة سهمك/).waitFor();
 assert.equal(analyses,1);
 assert.equal(await page.locator('.opportunity-scan-item').count(),0);
 await page.close();
});

test('dashboard stops before market requests when Sahm daily quota is exhausted',async()=>{
 const page=await browser.newPage();const calls=await mockProvider(page,{quotaBlocked:true});
 await page.goto(origin);
 await page.locator('#risk-modal').waitFor({state:'visible'});
 await page.locator('#save-risk').click();
 await page.getByText('تم إيقاف طلبات سهمك تلقائياً',{exact:true}).waitFor();
 assert.deepEqual(calls.map(call=>call.path),['/api/provider/quota']);
 assert.match(await page.locator('#data-status-detail').innerText(),/لن يرسل النظام أي طلبات إضافية/);
 await page.close();
});

test('dashboard fails closed when quota status endpoint is unavailable',async()=>{
 const page=await browser.newPage();
 await page.route('https://saudi-trading-agent.onrender.com/api/provider/quota',route=>route.fulfill({status:404,json:{error:'not_found'}}));
 const calls=[];
 await page.route('https://saudi-trading-agent.onrender.com/api/**',async route=>{
  const url=new URL(route.request().url());calls.push(url.pathname);
  return route.fulfill({status:404,json:{error:'not_found'}});
 });
 await page.goto(origin);
 await page.locator('#risk-modal').waitFor({state:'visible'});
 await page.locator('#save-risk').click();
 await page.getByText('لم يتم إرسال طلبات إلى سهمك',{exact:true}).waitFor();
 assert.deepEqual(calls,['/api/provider/quota']);
 await page.close();
});


test('dashboard runs one health probe before market refresh after quota cooldown',async()=>{
 const page=await browser.newPage();const calls=await mockProvider(page,{recoveryProbeRequired:true});
 await page.goto(origin);
 await page.locator('#risk-modal').waitFor({state:'visible'});
 await page.locator('#save-risk').click();
 await page.locator('#ticker-tasi-value').waitFor();
 assert.equal(calls[0].path,'/api/provider/quota');
 assert.equal(calls[1].path,'/api/health/provider');
 assert.ok(calls.some(call=>call.path==='/api/market/summary'));
 assert.ok(calls.every(call=>call.method==='GET'));
 await page.close();
});
