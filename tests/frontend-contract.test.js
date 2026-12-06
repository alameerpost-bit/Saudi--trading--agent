import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const frontend = readFileSync(new URL('../app.js', import.meta.url), 'utf8');
const backend = readFileSync(new URL('../server.js', import.meta.url), 'utf8');

test('all frontend DOM references resolve to published HTML elements', () => {
  const ids = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map(match => match[1]));
  const referenced = new Set([...frontend.matchAll(/\$\(["']([^"']+)["']\)/g)].map(match => match[1]));
  assert.deepEqual([...referenced].filter(id => !ids.has(id)), []);
});

test('dashboard navigation exposes every agreed product area', () => {
  for (const id of ['dashboard','opportunities','stocks']) {
    assert.match(html, new RegExp('id="' + id + '"'));
    assert.match(html, new RegExp('href="#' + id + '"'));
  }
  // The broker area is a settings dialog opened from a nav button, not a hash link.
  assert.match(html, /id="broker"/);
  assert.match(html, /id="open-broker-settings-nav"/);
  assert.match(html, /id="open-recommendation-controls-nav"/);
  assert.doesNotMatch(html, /id="roadmap"|href="#roadmap"|خارطة التطوير/);
  assert.doesNotMatch(html, /class="panel skills-panel"|id="skills-list"|المهارات التحليلية/);
  assert.doesNotMatch(frontend, /loadSkills\(/);
});

test('frontend uses only existing read-only market and quote routes', () => {
  assert.ok(frontend.includes('getJSON("/api/market/summary")'));
  assert.ok(frontend.includes('getJSON("/api/quote/"+encodeURIComponent(s))'));
  assert.doesNotMatch(frontend, /\/api\/skills/);
  assert.ok(backend.includes("app.get('/api/market/summary'"));
  assert.ok(backend.includes("app.get('/api/quote/:symbol'"));
  assert.ok(backend.includes("app.get('/api/skills'"));
  assert.ok(backend.includes('tradingEnabled: false'));
});

test('risk settings collect capital and risk percentage only', () => {
  assert.match(html, /id="risk-modal"/);
  assert.match(html, /id="open-risk-settings"/);
  assert.match(html, /id="capital"/);
  assert.match(html, /id="risk"/);
  assert.doesNotMatch(html, /id="capital-management"/);
  assert.doesNotMatch(html, /id="entry"|id="stop"/);
  assert.match(html, /سعر الدخول − وقف الخسارة/);
});

test('recommendation controls and card requirements are presented in a modal, not expanded on the page', () => {
  assert.match(html, /id="open-recommendation-controls-nav"/);
  assert.doesNotMatch(html, /id="recommendations"|id="open-recommendation-controls"|id="open-recommendation-controls-secondary"/);
  assert.match(html, /id="recommendation-modal"/);
  assert.match(html, /id="close-recommendation-controls"/);
  assert.match(html, /id="done-recommendation-controls"/);
  assert.match(html, /ضوابط أساسية ثابتة/);
  assert.match(html, /متطلبات بطاقة التوصية/);
  assert.match(html, /الهدف السعري/);
  assert.match(html, /وقف الخسارة/);
  assert.match(frontend, /openRecommendationModal/);
  assert.match(frontend, /open-recommendation-controls-nav/);
  assert.match(frontend, /closeRecommendationModal/);
  assert.doesNotMatch(html, /class="controls-grid"/);
  assert.doesNotMatch(html, /class="requirements"/);
  assert.doesNotMatch(frontend, /open-recommendation-controls-secondary/);
});

test('recommendation preferences are editable, persisted locally and cannot change fixed safety controls', () => {
  for (const id of ['preference-style','preference-risk','preference-rr','preference-liquidity','save-recommendation-preferences','reset-recommendation-preferences']) {
    assert.match(html, new RegExp('id="' + id + '"'));
    assert.match(frontend, new RegExp(id));
  }
  assert.match(frontend, /localStorage\.setItem\(PREFERENCES_KEY/);
  assert.match(frontend, /DEFAULT_PREFERENCES/);
  assert.match(html, /لا يمكن تعطيلها/);
  assert.match(html, /التداول الآلي/);
  assert.match(html, /ولا تتجاوز شروط جودة البيانات/);
});

test('entry opportunities remain blocked until verified analysis is implemented', () => {
  assert.match(html, /لا توجد فرص دخول مؤكدة حالياً/);
  assert.match(frontend, /لا توجد حالياً طبقة تحليل فني مكتملة ومختبرة/);
  assert.doesNotMatch(frontend, /\/api\/(orders|trade|broker)/i);
});

test('frontend and backend JavaScript parse without syntax errors', () => {
  for (const file of ['app.js', 'server.js']) {
    const result = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr || result.stdout);
  }
});

test('TASI is displayed only in the animated ticker, not duplicated below the data notice', () => {
  assert.match(html, /class="market-ticker"/);
  assert.match(html, /id="ticker-tasi-value"/);
  assert.doesNotMatch(html, /id="tasi-value"|class="index-panel"/);
});


test('dashboard uses the TASI ticker for index direction and keeps market breadth as a separate measure', () => {
  assert.match(html, /class="market-ticker"/);
  assert.doesNotMatch(html, /id="market-mood"|اتجاه السوق/);
  assert.match(html, /id="advancing"/);
  assert.match(html, /id="declining"/);
  assert.match(html, /id="unchanged"/);
  assert.match(html, /id="breadth-advancing"/);
  assert.match(frontend, /breadthTotal/);
  assert.doesNotMatch(frontend, /market-mood/);
});

test('entry opportunities have one dedicated page and are not duplicated as a dashboard card', () => {
  assert.match(html, /id="opportunities"/);
  assert.doesNotMatch(html, /id="ready-opportunities"|فرص دخول جاهزة/);
  assert.match(html, /href="#opportunities"/);
});


test('system health is presented as a separate animated ticker with live status fields', () => {
  assert.match(html, /class="system-ticker"/);
  assert.match(html, /id="provider-health"/);
  assert.match(html, /id="quality-health"/);
  assert.match(html, /id="system-time"/);
  assert.doesNotMatch(html, /class="health-grid"|class="health-item"/);
  assert.match(frontend, /provider-health-copy/);
  assert.match(frontend, /quality-health-copy/);
});


test('system status ticker appears immediately above the TASI ticker', () => {
  assert.ok(html.indexOf('class="system-ticker"') < html.indexOf('class="market-ticker"'));
});


test('market breadth card spans the dashboard width', () => {
  assert.match(html, /class="market-grid"[\s\S]*?class="panel stat-panel"/);
  assert.match(readFileSync(new URL('../styles.css', import.meta.url), 'utf8'), /\.market-grid\{grid-template-columns:minmax\(0,1fr\)\}/);
});

test('risk setup is a required first-entry modal with a topbar edit shortcut', () => {
  assert.match(frontend, /if\(!hasSavedRisk\)openRiskModal\(true\)/);
  assert.match(frontend, /open-risk-settings/);
  assert.match(frontend, /closeRiskModal/);
});

test('opportunity analysis is connected to saved preferences and the read-only API', () => {
  assert.doesNotMatch(html, /id="opportunity-symbol"/);
  assert.match(html, /id="run-opportunity-analysis"/);
  assert.match(html, /اكتشاف فرص السوق/);
  assert.match(html, /قائمة المراقبة لا تحدد الأسهم/);
  assert.doesNotMatch(frontend, /symbolsToScan|opportunity-scan-item/);
  assert.match(frontend, /محرك اكتشاف الفرص على مستوى سوق تداول مستقل عن قائمة المراقبة/);
  assert.match(html, /id="opportunity-analysis-status"/);
  assert.match(html, /id="opportunity-result"/);
  assert.match(frontend, /API_BASE\+"\/api\/opportunities\/analyze"/);
  assert.match(frontend, /preferences:readRecommendationPreferences\(\)/);
  assert.match(frontend, /riskSettings:\{capitalSar:/);
  assert.match(backend, /app\.post\('\/api\/opportunities\/analyze'/);
  assert.match(backend, /tradingEnabled: false/);
  assert.doesNotMatch(frontend, /\/api\/(orders|trade|broker)/i);
});

test('Sahm quota guard is checked before market refresh and displayed as a hard stop', () => {
  assert.match(backend, /app\.get\('\/api\/provider\/quota'/);
  assert.match(backend, /sahmkRequestQueue/);
  assert.match(backend, /daily_quota_exhausted/);
  assert.match(frontend, /getJSON\("\/api\/provider\/quota"\)/);
  assert.match(frontend, /الحصة اليومية مستنفدة/);
  assert.match(frontend, /لا توجد توصيات دخول أثناء توقف المزود/);
});

test('quota recovery requires a full cooldown and one successful provider health probe', () => {
  assert.match(backend, /recoveryProbeRequired/);
  assert.match(backend, /quota\.recoveryProbeRequired && path !== '\/market\/summary\/\?index=TASI'/);
  assert.match(frontend, /getJSON\("\/api\/health\/provider"\)/);
  assert.match(frontend, /if\(quota\.recoveryProbeRequired\)/);
});
