// 收敛改造回归测试（2026-10-16）：
// 1) f43 精度：fltt=2 直读格式化浮点，禁止 ETF 价格放大 10 倍（生产事故 7.391442 根因）
// 2) profitRate 统一成本口径 profit/cost（与 Web/mp1 持仓页 holdingRate 一致）
// 3) sync 账户策略合并（user_data 为准，缺失如实 []）
// 4) 紧凑 AI 数据表 + Prompt 双路径（有表紧凑 / 无表回退）
// 全程只用内存桩，不连接任何数据库（含本地 sqlite）。
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

// —— 先打桩，再 require 被测模块 ——
const fundService = require('../services/fundService');
const navService = require('../services/navService');
const portfolioService = require('../services/portfolioService');
const accountStateService = require('../services/accountStateService');
const providerEstimate = require('../services/providerEstimate');
const estimateEngine = require('../services/estimateEngine');
const dbAsync = require('../database/dbAsync');
const fundMetricsService = require('../services/fundMetricsService');

fundService.getFund = async (code) => ({ fund_name: `F${code}`, fund_type: '基金' });
navService.getHistory = async () => [{ date: '2024-01-01', nav: 1 }, { date: '2024-01-02', nav: 1.01 }];
navService.getLatestPair = async () => [{ date: '2024-01-02', nav: 1.01 }, { date: '2024-01-02', nav: 1 }];
providerEstimate.fetchProviderEstimate = async () => ({ estimate_change: 0.01 });
estimateEngine.calculateFundEstimate = async () => ({ estimate_change: 0.005 });
dbAsync.all = async () => []; // computeAccountOverlap 走内存桩，绝不触库

let syncAccounts = [];
let savedState = { active: '手动账户', accounts: {} };
portfolioService.listSyncedAccounts = async () => syncAccounts;
accountStateService.getUserState = async () => savedState;

fundMetricsService.getPerformanceHistory = async () => [
  { date: '2024-01-01', nav: 1 }, { date: '2024-01-02', nav: 1.01 }
];
fundMetricsService.getBenchmarkMetrics = async () => ({
  name: null, return1m: null, return3m: null, relativeReturn1m: null,
  dataAsOf: null, kind: null, source: null, unavailableReason: null
});

const portfolioAnalysisService = require('../services/portfolioAnalysisService');
const marketService = require('../services/marketService');

// ---------------------------------------------------------------------------
test('formatPctCell：正/负/零/空/字符串防重复格式化', () => {
  const f = portfolioAnalysisService.formatPctCell;
  assert.equal(f(-0.0105), '-1.05%');
  assert.equal(f(-0.020815), '-2.08%');
  assert.equal(f(0.050847), '+5.08%');
  assert.equal(f(-0.1566), '-15.66%');
  assert.equal(f(-0.44918), '-44.92%');
  assert.equal(f(0), '0.00%');
  assert.equal(f(null), '—');
  assert.equal(f(undefined), '—');
  assert.equal(f(''), '—');
  assert.equal(f(NaN), '—');
  assert.equal(f(Infinity), '—');
  assert.equal(f('-2.08%'), '-2.08%'); // 已格式化字符串原样透传，禁止二次转换
  assert.equal(f(0.000001), '0.00%');   // 舍入为 0 → 0.00%，不出 +0.00%
});

test('buildAnalysisTable：列数一致、行严格对齐 columns、空值 —', () => {
  const holdings = [{
    code: '013309', name: '易方达恒生科技C', amount: 11137.08, cost: 15910.48,
    profit: -4773.40, profitRate: -0.30, todayEstimate: 0.0097,
    transactions: [
      { type: 'buy', amount: 50, date: '2026-12-01' },
      { type: 'sell', amount: 55, date: '2026-11-20' },
      { type: 'buy', amount: 100, date: '2026-08-01' }
    ],
    performance: {
      return1m: -0.0573, return3m: -0.1450, return6m: -0.1802, return1y: -0.3567,
      maxDrawdown1y: -0.3653, drawdownFromHigh1y: -0.3653, trend: 'down', dataAsOf: '2026-10-15'
    },
    benchmark: { relativeReturn1m: -0.0321 },
    allocation: { role: 'sector', sector: '恒生科技', maxAmount: null, overlapWarning: null }
  }, {
    code: '007339', name: '易方达沪深300ETF联接C', amount: 18500, cost: 0, profit: 500,
    profitRate: null, todayEstimate: null,
    performance: {}, benchmark: {}, allocation: {}
  }];
  const table = portfolioAnalysisService.buildAnalysisTable(holdings);
  assert.deepEqual(table.columns, [
    'code', 'name', 'amount', 'cost', 'profit', 'profitPct', 'todayPct',
    '1m', '3m', '6m', '1y', 'mdd', 'ddHigh', 'trend', 'rel1m', 'rel6m', 'rel1y',
    'navDate', 'topHoldings', 'overlapDetail', 'recentTrades'
  ]);
  assert.equal(table.funds.length, 2);
  for (const row of table.funds) assert.equal(row.length, table.columns.length);
  const r0 = table.funds[0];
  assert.equal(r0[0], '013309');
  assert.equal(r0[5], '-30.00%');   // profitPct（成本口径预格式化）
  assert.equal(r0[6], '+0.97%');    // todayPct
  assert.equal(r0[7], '-5.73%');    // 1m
  assert.equal(r0[14], '-3.21%');   // rel1m
  assert.equal(r0[15], '—');        // rel6m（stub 未提供 → —）
  assert.equal(r0[16], '—');        // rel1y
  assert.equal(r0[17], '2026-10-15'); // navDate
  assert.equal(r0[18], '无数据');   // topHoldings 缺失 → 明确标注，不冒充
  assert.equal(r0[19], '无数据');   // overlapDetail 缺失 → 明确标注
  assert.equal(r0[20], '12-01加仓50元 11-20减仓55元 08-01加仓100元'); // recentTrades（最新在前）
  const r1 = table.funds[1];
  assert.equal(r1[5], '—');   // profitRate=null → —，禁止 0.00% 冒充
  assert.equal(r1[7], '—');
  assert.equal(r1[13], 'unknown');
  assert.equal(r1[17], '');
  assert.equal(r1[20], '—');  // 无交易记录 → —
});

test('buildAnalysisTable：recentTrades 兼容中文类型 + 超过 5 笔截断', () => {
  const holdings = [{
    code: '000001', name: '测试基金', amount: 100, cost: 100, profit: 0,
    performance: {}, benchmark: {},
    transactions: [
      { type: '加仓', amount: 30, date: '2026-12-01' },
      { type: '赎回', amount: 40, date: '2026-11-28' },
      { type: 'buy', amount: 10, date: '2026-11-27' },
      { type: 'sell', amount: 20, date: '2026-11-26' },
      { type: 'buy', amount: 5, date: '2026-11-25' },
      { type: 'buy', amount: 6, date: '2026-11-24' }
    ]
  }];
  const table = portfolioAnalysisService.buildAnalysisTable(holdings);
  const row = table.funds[0];
  // 只取最近 5 笔；中文类型 加仓/赎回 与英文 buy/sell 均正确识别
  assert.equal(row[20], '12-01加仓30元 11-28减仓40元 11-27加仓10元 11-26减仓20元 11-25加仓5元');
});

test('buildAnalysisTable：topHoldings/overlapDetail 有数据时原样透传（不重复格式化）', () => {
  const holdings = [{
    code: '007339', name: '易方达沪深300ETF联接C', amount: 100, cost: 100, profit: 0,
    performance: {}, benchmark: { relativeReturn6m: 0.031 },
    topHoldings: '贵州茅台 5.2%、宁德时代 3.1%',
    overlapDetail: '贵州茅台:本5.2%/彼013309 3.1%'
  }];
  const table = portfolioAnalysisService.buildAnalysisTable(holdings);
  const row = table.funds[0];
  assert.equal(row[15], '+3.10%');  // rel6m 数值 → 格式化为百分数
  assert.equal(row[18], '贵州茅台 5.2%、宁德时代 3.1%'); // 摘要串原样透传
  assert.equal(row[19], '贵州茅台:本5.2%/彼013309 3.1%'); // 明细串原样透传（服务端已保证无 | 分隔符）
});

test('formatOverlapDetail：空/缺失 → null；多条 → 「；」分隔且不含表格分隔符', () => {
  const f = portfolioAnalysisService.formatOverlapDetail;
  assert.equal(f(null), null);
  assert.equal(f(undefined), null);
  assert.equal(f([]), null);
  const s = f([
    { stockCode: '600519', stockName: '贵州茅台', minePct: 5.2, otherCode: '013309', otherPct: 3.1 },
    { stockCode: '300750', stockName: '宁德时代', minePct: 3.0, otherCode: '013309', otherPct: 6.0 }
  ]);
  assert.equal(s, '贵州茅台:本5.20%/彼013309 3.10%；宁德时代:本3.00%/彼013309 6.00%');
  assert.ok(!s.includes('|'));
});

test('formatOverlapDetail/topHoldingsSummary：浮点噪声统一两位小数（0.0585→5.85% 等）；空数据按原约定', () => {
  // 复现生产 JSON 噪声：normalizeHoldingRows 的 0.0585×100 = 5.8500000000000005
  const noiseMine = 0.0585 * 100;
  const noiseOther = 0.1006 * 100;
  assert.notEqual(String(noiseMine), '5.85'); // 确认噪声真实存在，被格式化层消除
  const s = portfolioAnalysisService.formatOverlapDetail([
    { stockCode: '601899', stockName: '中金黄金', minePct: noiseMine, otherCode: '002207', otherPct: noiseOther },
    { stockCode: '603993', stockName: '洛阳钼业', minePct: 0.074 * 100, otherCode: '014002', otherPct: 0.0739999999 * 100 }
  ]);
  assert.equal(s, '中金黄金:本5.85%/彼002207 10.06%；洛阳钼业:本7.40%/彼014002 7.40%');
  const top = portfolioAnalysisService.topHoldingsSummary([
    { stockCode: '601899', stockName: '中金黄金', weightPct: 0.0585 * 100 },
    { stockCode: '300750', stockName: '宁德时代', weightPct: 0.074 * 100 }
  ]);
  assert.equal(top, '中金黄金 5.85%、宁德时代 7.40%');
  // 空数据按原约定返回 null
  assert.equal(portfolioAnalysisService.topHoldingsSummary([]), null);
  assert.equal(portfolioAnalysisService.topHoldingsSummary(null), null);
  assert.equal(portfolioAnalysisService.formatOverlapDetail(null), null);
});

test('buildDataWarnings：1 年收益可算但回撤缺失、基准 1y 历史不足 各自成条；正常数据不误报', () => {
  const w = portfolioAnalysisService.buildDataWarnings({
    strategies: ['x'],
    holdings: [
      { code: '010827', name: '大成产业趋势C', profitRate: -0.1, performance: { return1y: -0.02, maxDrawdown1y: null, dataAsOf: '2026-10-19' }, benchmark: { kind: null } },
      { code: '007339', name: '沪深300联接C', profitRate: -0.1, performance: { return1y: -0.05, maxDrawdown1y: -0.2, dataAsOf: '2026-10-19' }, benchmark: { kind: 'auxiliary', return1y: null, unavailableReason: 'benchmark_history_insufficient_for_1y' } }
    ]
  });
  assert.equal(w.length, 2);
  assert.ok(w[0].includes('010827') && w[0].includes('回撤不可用'), w[0]);
  assert.ok(w[1].includes('007339') && w[1].includes('基准历史不足一年'), w[1]);
  // 1y 不足走专用文案，不再触发通用「基准数据不可用」→ 同一基金不重复堆叠
  assert.equal(w.filter(x => x.includes('007339')).length, 1);
  // 正常完整数据 → 不误报
  const clean = portfolioAnalysisService.buildDataWarnings({
    strategies: ['x'],
    holdings: [
      { code: '013309', name: '恒生科技C', profitRate: -0.3, performance: { return1y: -0.35, maxDrawdown1y: -0.36, dataAsOf: '2026-10-19' }, benchmark: { kind: 'auxiliary', return1y: -0.36, unavailableReason: null } }
    ]
  });
  assert.equal(clean.length, 0);
});

test('buildDataWarnings：profitRate null / 基准不可用 / 策略缺失 如实报告', () => {
  const portfolio = {
    strategies: [],
    holdings: [
      { code: '1', name: 'A', profitRate: null, benchmark: { unavailableReason: 'benchmark_series_scale_anomaly' }, performance: { return1m: -0.01, dataAsOf: null } }
    ]
  };
  const w = portfolioAnalysisService.buildDataWarnings(portfolio);
  assert.equal(w.length, 4); // profitRate=null、基准不可用、dataAsOf 缺失、策略缺失
  assert.ok(w[0].includes('盈亏率不可用'));
  assert.ok(w[1].includes('benchmark_series_scale_anomaly'));
  assert.ok(w[2].includes('dataAsOf=null'));
  const clean = portfolioAnalysisService.buildDataWarnings({ strategies: ['x'], holdings: [] });
  assert.equal(clean.length, 0);
});

test('loadUserAccounts：sync 账户合并 user_data 策略；缺失时如实 []', async () => {
  syncAccounts = [{
    name: '养基宝-权益', source_name: 'yangjibao', strategy: [], closedPositions: [],
    funds: [{ code: '013309', amount: 1000, holdingProfit: -100, holdingRate: -0.1, cost: 1100, today: 0 }]
  }];
  savedState = {
    active: '养基宝-权益',
    accounts: {
      '养基宝-权益': { accountType: 'sync', strategy: ['沪深300作为核心宽基 持仓不超过2万', '一年以内回本15000元'], targetRecovery: 15000, maxFunds: 10 }
    }
  };
  let accounts = await portfolioAnalysisService.loadUserAccounts(1);
  assert.equal(accounts.length, 1);
  assert.equal(accounts[0].source, 'sync');
  assert.equal(accounts[0].strategy.length, 2);           // user_data 策略被合并
  assert.equal(accounts[0].targetRecovery, 15000);
  assert.equal(accounts[0].maxFunds, 10);
  // user_data 无该账户（换名/未保存）→ 保持 []，不伪造
  savedState = { active: 'x', accounts: {} };
  accounts = await portfolioAnalysisService.loadUserAccounts(1);
  assert.deepEqual(accounts[0].strategy, []);
  assert.equal(accounts[0].targetRecovery, undefined);
});

test('buildAnalysisPortfolio：profitRate 成本口径 profit/cost（同源 AI 与导出）', async () => {
  syncAccounts = [];
  savedState = {
    active: '手动账户',
    accounts: {
      '手动账户': {
        accountType: 'local', name: '手动账户',
        strategy: ['权益持仓不超过10万元'],
        funds: [
          { code: '019633', amount: 1936.00, cost: 6707.00, holdingProfit: -4771.00, today: 0.01 },
          { code: '013309', amount: 11137.08, cost: 15910.48, holdingProfit: -4773.40, today: 0.02 }
        ]
      }
    }
  };
  const portfolio = await portfolioAnalysisService.buildAnalysisPortfolio(1, { accountId: '手动账户', timeoutMs: 5000 });
  const h0 = portfolio.holdings.find(x => x.code === '019633');
  const h1 = portfolio.holdings.find(x => x.code === '013309');
  // 成本口径：-4771/6707 ≈ -0.7114（旧市值口径会得出 -2.4645）
  assert.ok(Math.abs(h0.profitRate - (-4771 / 6707)) < 1e-6, `profitRate=${h0.profitRate}`);
  assert.ok(Math.abs(h1.profitRate - (-4773.40 / 15910.48)) < 1e-6);
  // 紧凑表随 portfolio 输出，且行内 profitPct 与 profitRate 同源
  assert.ok(portfolio.analysisTable && portfolio.analysisTable.funds.length === 2);
  const row0 = portfolio.analysisTable.funds[0];
  assert.equal(row0[0], '019633');
  assert.equal(row0[5], '-71.13%');
});

test('buildAnalysisPortfolio：前十大重仓摘要与重合明细从 fund_holdings 传入 AI 输入', async () => {
  syncAccounts = [];
  savedState = {
    active: '手动账户',
    accounts: {
      '手动账户': {
        accountType: 'local', name: '手动账户', strategy: ['x'],
        funds: [
          { code: '019633', amount: 1000, cost: 1000, holdingProfit: 0, today: 0 },
          { code: '013309', amount: 1000, cost: 1000, holdingProfit: 0, today: 0 }
        ]
      }
    }
  };
  // 临时接管 dbAsync.all：返回真实形状的 fund_holdings 行（019633 与 013309 在贵州茅台重合）
  const realAll = dbAsync.all;
  dbAsync.all = async (sql, params) => {
    if (/FROM fund_holdings/i.test(sql)) {
      assert.deepEqual([...params].sort(), ['013309', '019633']);
      return [
        { fund_code: '019633', stock_code: '600519', stock_name: '贵州茅台', weight: 0.052, report_date: '2026-09-30' },
        { fund_code: '019633', stock_code: '000001', stock_name: '平安银行', weight: 0.031, report_date: '2026-09-30' },
        { fund_code: '013309', stock_code: '600519', stock_name: '贵州茅台', weight: 0.048, report_date: '2026-09-30' }
      ];
    }
    return [];
  };
  try {
    const portfolio = await portfolioAnalysisService.buildAnalysisPortfolio(1, { accountId: '手动账户', timeoutMs: 8000 });
    const h0 = portfolio.holdings.find(x => x.code === '019633');
    const h1 = portfolio.holdings.find(x => x.code === '013309');
    // 前十大摘要（weight<1 自动 ×100；权重统一两位小数）
    assert.equal(h0.topHoldings, '贵州茅台 5.20%、平安银行 3.10%');
    // 重合明细：贵州茅台双方均 ≥3% → 一条明细
    assert.equal(h0.overlapDetail, '贵州茅台:本5.20%/彼013309 4.80%');
    assert.equal(h1.overlapDetail, '贵州茅台:本4.80%/彼019633 5.20%');
    // 紧凑表新列承载（rel6m=15 / rel1y=16 / topHoldings=18 / overlapDetail=19）
    const row0 = portfolio.analysisTable.funds.find(r => r[0] === '019633');
    assert.equal(row0[18], '贵州茅台 5.20%、平安银行 3.10%');
    assert.equal(row0[19], '贵州茅台:本5.20%/彼013309 4.80%');
    // 历史绩效仍存在（performance/historySummary 不被新字段挤掉）
    assert.ok(h0.performance && 'return1m' in h0.performance);
    assert.ok(typeof h0.historySummary === 'string');
  } finally {
    dbAsync.all = realAll;
  }
  // 无持仓数据（db 返回空）→ topHoldings/overlapDetail 如实 null，不冒充
  dbAsync.all = async () => [];
  const emptyPortfolio = await portfolioAnalysisService.buildAnalysisPortfolio(1, { accountId: '手动账户', timeoutMs: 8000 });
  const eh0 = emptyPortfolio.holdings.find(x => x.code === '019633');
  assert.equal(eh0.topHoldings, null);
  assert.equal(eh0.overlapDetail, null);
  const emptyRow = emptyPortfolio.analysisTable.funds.find(r => r[0] === '019633');
  assert.equal(emptyRow[18], '无数据');
  assert.equal(emptyRow[19], '无数据');
});

// ---------------------------------------------------------------------------
// marketService f43 精度（fltt=2 直读，禁止 /100 放大 ETF 价格）
// ---------------------------------------------------------------------------
const realFetch = globalThis.fetch;
function stubFetchOnce(respond) {
  const calls = [];
  globalThis.fetch = async (url, options) => {
    calls.push(String(url));
    return {
      ok: true,
      status: 200,
      headers: { get: () => 'application/json' },
      text: async () => respond(String(url))
    };
  };
  return calls;
}
test.afterEach(() => { globalThis.fetch = realFetch; });

test('fetchStockQuote：fltt=2 下 ETF 3 位小数价格直读不放大', async () => {
  const calls = stubFetchOnce((url) => {
    assert.ok(url.includes('fltt=2'), `请求必须带 fltt=2，实际 ${url}`);
    return JSON.stringify({ data: { f12: '159915', f14: '创业板ETF易方达', f43: 2.789, f57: '159915', f58: '创业板ETF易方达', f170: -0.61 } });
  });
  const q = await marketService.fetchStockQuote('159915');
  assert.ok(calls.length >= 1);
  assert.equal(q.price, 2.789);              // 旧逻辑 /100 会得出 27.89（10 倍污染）
  assert.ok(Math.abs(q.change_percent - -0.0061) < 1e-9); // -0.61% → 小数比例
});

test('fetchStockQuote：fltt=2 下股票 2 位小数价格同样直读', async () => {
  stubFetchOnce(() => JSON.stringify({ data: { f12: '600519', f14: '贵州茅台', f43: 1329.00, f57: '600519', f58: '贵州茅台', f170: 1.22 } }));
  const q = await marketService.fetchStockQuote('600519');
  assert.equal(q.price, 1329.00);            // 旧逻辑 /100 会得出 13.29
  assert.ok(Math.abs(q.change_percent - 0.0122) < 1e-9);
});

// 2026-11-30：fetchIndexQuotes 的东财 fltt=2 用例随"指数去东财、改腾讯+新浪双源竞速"移除，
// 指数行为契约见 server/tests/marketIndexSources.test.js。

// ---------------------------------------------------------------------------
// AI bundle 双路径（文本级新鲜度检查：防止遗漏 npm run build:ai）
// ---------------------------------------------------------------------------
test('AI bundle：含紧凑数据表路径 + 无表回退为 columns+rows 紧凑块（2026-10-21 格式改造）', () => {
  const bundle = fs.readFileSync(path.resolve(__dirname, '../services/ai/index.js'), 'utf8');
  assert.ok(bundle.includes('持仓数据表'), 'bundle 应包含紧凑数据表标题');
  assert.ok(bundle.includes('analysisTable'), 'bundle 应读取 analysisTable 字段');
  assert.ok(bundle.includes('profitPct=盈亏率(成本口径=盈亏/成本)'), 'bundle 应包含成本口径列说明');
  assert.ok(bundle.includes('严禁编造或重复换算'), '应禁止 AI 重复换算百分比');
  // 回退路径（客户端自带 portfolio、无 analysisTable 时）：旧冗长块已改为 columns+rows 紧凑块
  assert.ok(bundle.includes('当前持仓明细（columns+rows）'), '应包含 holdings 紧凑块');
  assert.ok(bundle.includes('量化表现（performance，真实净值按日历窗口计算）'), '应包含 performance 紧凑块');
  assert.ok(bundle.includes('业绩基准对比（benchmark，仅列出已配置基准的基金'), '应包含 benchmark 紧凑块');
  assert.ok(bundle.includes('columns[i] 对应每行第 i 个值'), '应包含行列对齐读取规则');
  assert.ok(bundle.includes('基金角色与仓位上限（allocation）'), 'allocation 紧凑块双路径均渲染');
  assert.ok(bundle.includes('数据质量警告'), 'dataWarnings 应进入 prompt');
});
