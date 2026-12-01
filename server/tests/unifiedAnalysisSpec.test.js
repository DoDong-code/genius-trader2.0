/**
 * 统一分析规范回归测试（2026-12-01）：
 * 设置页「天才分析授权」导出与分析页 /api/ai/analyze 共用同一套分析规范
 * （唯一来源 = src/services/ai/analysisPrompt.ts，经 AI bundle 暴露）。
 * 全程纯内存，直接 require AI bundle（不触库、不发网络请求）。
 */
const test = require('node:test');
const assert = require('node:assert');

const ai = require('../services/ai/index.js');
const {
  buildAnalysisPrompt,
  normalizeAnalysis,
  normalizeAction,
  ACTION_VERBS,
  UNIFIED_ANALYSIS_INSTRUCTION
} = ai;

// ─────────────────────────────────────────────
// 1) 统一动作枚举与归一化（兼容英文枚举与旧中文词表）
// ─────────────────────────────────────────────
test('ACTION_VERBS：统一动作枚举 hold/buy/sell/t/watch', () => {
  assert.deepEqual(ACTION_VERBS, ['hold', 'buy', 'sell', 't', 'watch']);
});

test('normalizeAction：英文枚举 / 旧中文词表 / 做T / 退出 均正确归一化', () => {
  // 英文枚举直通
  assert.equal(normalizeAction('hold'), 'hold');
  assert.equal(normalizeAction('buy'), 'buy');
  assert.equal(normalizeAction('sell'), 'sell');
  assert.equal(normalizeAction('t'), 't');
  assert.equal(normalizeAction('watch'), 'watch');
  // 旧中文词表兼容（AI 未按新枚举返回时不丢结论）
  assert.equal(normalizeAction('继续持有'), 'hold');
  assert.equal(normalizeAction('暂不操作'), 'hold');
  assert.equal(normalizeAction('分批补仓'), 'buy');
  assert.equal(normalizeAction('分批低吸'), 'buy');
  assert.equal(normalizeAction('适量减仓'), 'sell');
  assert.equal(normalizeAction('反弹减仓'), 'sell');
  assert.equal(normalizeAction('反弹退出'), 'sell');
  assert.equal(normalizeAction('退出'), 'sell');
  assert.equal(normalizeAction('清仓'), 'sell');
  assert.equal(normalizeAction('做T'), 't');
  assert.equal(normalizeAction('观察'), 'watch');
  assert.equal(normalizeAction('观望'), 'watch');
  // 未知 / 空 → watch（观察），不得编造为持有
  assert.equal(normalizeAction(''), 'watch');
  assert.equal(normalizeAction(null), 'watch');
  assert.equal(normalizeAction('未知词'), 'watch');
});

// ─────────────────────────────────────────────
// 2) normalizeAnalysis：枚举透传 + 新结构化字段 + 漏返回不伪造
// ─────────────────────────────────────────────
const MOCK_HOLDINGS = [
  { code: '007339', name: '易方达沪深300ETF联接C' },
  { code: '013309', name: '易方达恒生科技C' },
  { code: '019633', name: '国泰半导体设备ETF联接C' }
];

test('normalizeAnalysis：hold、watch、t、sell、buy 均正常归一化展示（枚举+中文标签）', () => {
  const r = normalizeAnalysis({
    summary: '组合整体承压',
    operations: [
      { fundCode: '007339', trend: 'down', action: 'hold', actionReason: '核心宽基，趋势未破坏', evidence: '1m -5.7% 回撤可控', buyCondition: null, sellCondition: null, risk: '继续阴跌' },
      { fundCode: '013309', trend: 'sideways', action: 't', actionReason: '震荡区间做T', evidence: '波动率偏高', buyCondition: '回落至前低', sellCondition: '反弹至前高', risk: '做T失败加大成本' },
      { fundCode: '019633', trend: 'down', action: 'watch', actionReason: '历史数据不足，先观察', evidence: 'historyDays 少', buyCondition: null, sellCondition: null, risk: '趋势未确认' }
    ]
  }, { holdings: MOCK_HOLDINGS });

  assert.equal(r.suggestions.length, 3);
  const byCode = {};
  r.suggestions.forEach(s => { byCode[s.code] = s; });

  const h = byCode['007339'];
  assert.equal(h.action, 'hold');
  assert.equal(h.actionType, 'hold');
  assert.equal(h.actionLabel, '继续持有');
  assert.equal(h.reason, '核心宽基，趋势未破坏');
  assert.equal(h.evidence, '1m -5.7% 回撤可控');
  assert.equal(h.buyCondition, '');
  assert.equal(h.trend, 'down');
  assert.equal(h.unanalyzed, false);

  const t = byCode['013309'];
  assert.equal(t.action, 't');
  assert.equal(t.actionLabel, '做T');        // 做T 不再被识别为普通持有
  assert.equal(t.buyCondition, '回落至前低');
  assert.equal(t.sellCondition, '反弹至前高');

  const w = byCode['019633'];
  assert.equal(w.action, 'watch');
  assert.equal(w.actionLabel, '观察');
  assert.equal(r.incomplete, false);
});

test('normalizeAnalysis：AI 漏返回基金 → 明确标记未完成分析，绝不伪造持有结论', () => {
  const r = normalizeAnalysis({
    summary: 'x',
    operations: [
      { fundCode: '007339', trend: 'down', action: 'sell', actionReason: '相对基准持续走弱' }
    ]
  }, { holdings: MOCK_HOLDINGS });

  assert.equal(r.incomplete, true);
  assert.deepEqual(r.unanalyzedCodes, ['013309', '019633']);
  const missing = r.suggestions.find(s => s.code === '013309');
  assert.ok(missing, '漏返回基金必须出现在 suggestions 中（不得静默消失）');
  assert.equal(missing.action, 'unanalyzed');
  assert.notEqual(missing.action, '持有', '不得伪造「持有」动作');
  assert.equal(missing.actionLabel, '未完成分析');
  assert.equal(missing.unanalyzed, true);
  assert.ok(!/建议维持当前持仓/.test(missing.reason), '不得伪造持有结论文案');
  assert.ok(/未返回/.test(missing.reason), '必须明确说明 AI 未返回');
});

test('normalizeAnalysis：兼容旧格式返回（无 actionReason/trend 等新字段 + 中文 action）', () => {
  const r = normalizeAnalysis({
    summary: 'x',
    operations: [
      { fundCode: '007339', action: '反弹减仓', reason: '仓位过重' }
    ]
  }, { holdings: MOCK_HOLDINGS });
  const s = r.suggestions[0];
  assert.equal(s.action, 'sell');          // 旧中文词表 → 标准枚举
  assert.equal(s.actionLabel, '减仓');
  assert.equal(s.reason, '仓位过重');       // 旧 reason 字段兼容
  assert.equal(s.evidence, '');
});

test('normalizeAnalysis：fundName 字段优先（中文输出规范），回退 fund / 持仓名称', () => {
  const r = normalizeAnalysis({
    summary: 'x',
    operations: [
      { fundCode: '007339', fundName: '易方达沪深300', action: 'hold', actionReason: '核心宽基不动' },
      { fundCode: '013309', fund: '恒生科技C', action: 'watch', actionReason: '观察' }
    ]
  }, { holdings: MOCK_HOLDINGS });
  const byCode = {};
  r.suggestions.forEach(s => { byCode[s.code] = s; });
  assert.equal(byCode['007339'].fund, '易方达沪深300', 'fundName 优先');
  assert.equal(byCode['013309'].fund, '恒生科技C', '回退 AI 原 fund 字段');
});

// ─────────────────────────────────────────────
// 3b) 中文输出规范（2026-12-01 强制中文修复）：两入口同锚点 + fundName 字段
// ─────────────────────────────────────────────
test('中文输出规范：分析页 Prompt 与统一指令共用同一套中文要求', () => {
  const prompt = buildAnalysisPrompt({ holdings: MOCK_HOLDINGS });
  const anchors = [
    '基金简称（代码）',        // 基金名称展示规范
    '禁止中英文混杂',          // 中文输出强制
    '严禁自行猜测或改写',      // 基金名从数据读取
    '短期反弹、中期趋势反转、超跌后的技术性修复', // 做T情形区分
    '今日暂不操作',            // 条件不满足时明确不操作
    '是否存在值得执行的做T机会', // summary 五问之一
    '当前组合最大的风险'        // summary 五问之一
  ];
  anchors.forEach(a => {
    assert.ok(UNIFIED_ANALYSIS_INSTRUCTION.includes(a), `统一指令应包含中文规范锚点: ${a}`);
    assert.ok(prompt.includes(a), `分析页 Prompt 应包含同一锚点: ${a}`);
  });
  // 输出 schema 含 fundName（基金简称回填）
  assert.ok(UNIFIED_ANALYSIS_INSTRUCTION.includes('"fundName"'), '统一指令 schema 含 fundName');
  assert.ok(prompt.includes('fundName'), '分析页输出要求含 fundName');
});

// ─────────────────────────────────────────────
// 3) Prompt 统一规范：输出限制放开 + recentTrades 消费 + 数据不足标记
// ─────────────────────────────────────────────
test('buildAnalysisPrompt：输出规范含统一动作枚举与结构化字段，移除过度精简限制', () => {
  const prompt = buildAnalysisPrompt({ holdings: MOCK_HOLDINGS });
  // 动作枚举进入输出要求
  assert.ok(prompt.includes('hold / buy / sell / t / watch'), '必须声明统一动作枚举');
  // 结构化字段
  ['fundCode', 'trend', 'evidence', 'actionReason', 'buyCondition', 'sellCondition', 'risk']
    .forEach(k => assert.ok(prompt.includes(k), `输出要求必须包含 ${k}`));
  // 移除过度精简限制
  assert.ok(!prompt.includes('最多 3 句话'), 'summary 不再限制 3 句');
  assert.ok(!prompt.includes('≤ 15 个汉字'), 'reason 不再限制 15 字');
  assert.ok(!prompt.includes('≤15字'));
  // 每只基金独立判断 + 退出/做T 分类
  assert.ok(prompt.includes('独立判断'));
  assert.ok(prompt.includes('不得归为持有'));
});

test('buildAnalysisPrompt：必须消费 recentTrades，识别最近加仓/减仓方向', () => {
  const prompt = buildAnalysisPrompt({
    holdings: MOCK_HOLDINGS,
    analysisTable: { columns: ['code', 'recentTrades'], funds: [['007339', '12-01加仓50元']] }
  });
  assert.ok(prompt.includes('recentTrades'), '列说明必须包含 recentTrades');
  assert.ok(/必须消费/.test(prompt), '必须声明强制消费交易点');
  assert.ok(/加仓|减仓/.test(prompt), '必须要求识别加仓/减仓方向');
  assert.ok(/严禁编造交易信号/.test(prompt), '无记录时禁止编造交易信号');
});

test('buildAnalysisPrompt：缺少历史净值必须明确标记数据不足，禁止编造历史依据', () => {
  const prompt = buildAnalysisPrompt({ holdings: MOCK_HOLDINGS });
  assert.ok(prompt.includes('历史数据不足'), '数据不足必须明确标记');
  assert.ok(prompt.includes('unknown'), 'trend unknown 如实标注');
  assert.ok(prompt.includes('禁止编造历史依据') || prompt.includes('严禁编造'), '禁止编造历史依据');
});

// ─────────────────────────────────────────────
// 4) 统一指令（设置页授权 JSON 附带）与分析页 Prompt 共用同一套纪律
// ─────────────────────────────────────────────
test('UNIFIED_ANALYSIS_INSTRUCTION：与分析页 Prompt 共用同一套分析纪律', () => {
  assert.ok(UNIFIED_ANALYSIS_INSTRUCTION && UNIFIED_ANALYSIS_INSTRUCTION.length > 200, '统一指令必须存在');

  const prompt = buildAnalysisPrompt({ holdings: MOCK_HOLDINGS });
  // 两处共用的关键纪律短语（同一规范的核心锚点）
  const sharedAnchors = [
    '严禁机械化规则',          // 禁止机械涨跌规则
    '长期应退出 ≠ 今天大跌必须割肉', // 三问区分
    'hold=继续持有、buy=加仓、sell=减仓/退出、t=做T、watch=观察', // 动作枚举释义
    '严禁当作0或编造',         // 缺失值语义
    'transactions'              // 交易点消费（两处均显式引用）
  ];
  sharedAnchors.forEach(a => {
    assert.ok(UNIFIED_ANALYSIS_INSTRUCTION.includes(a), `统一指令应包含锚点: ${a}`);
    assert.ok(prompt.includes(a), `分析页 Prompt 应包含同一锚点: ${a}`);
  });
});

test('UNIFIED_ANALYSIS_INSTRUCTION：包含数据读取规则 / 交易点 / 输出规范', () => {
  assert.ok(UNIFIED_ANALYSIS_INSTRUCTION.includes('holdings[]'), '数据读取规则');
  assert.ok(UNIFIED_ANALYSIS_INSTRUCTION.includes('transactions[]'), '交易点字段说明');
  assert.ok(UNIFIED_ANALYSIS_INSTRUCTION.includes('dataWarnings[]'), '数据质量警告说明');
  assert.ok(UNIFIED_ANALYSIS_INSTRUCTION.includes('operations 必须覆盖 holdings 中所有基金'), '覆盖全部持仓');
  assert.ok(UNIFIED_ANALYSIS_INSTRUCTION.includes('"fundCode"'), '结构化输出字段');
});

// ─────────────────────────────────────────────
// 5) 结构化 summary（2026-12-01 可读性优化）：五模块分区输出 + 归一化透传 + 旧格式回退
// ─────────────────────────────────────────────
test('结构化 summary：两个 Prompt 入口均包含五模块结构化字段规范', () => {
  const prompt = buildAnalysisPrompt({ holdings: MOCK_HOLDINGS });
  const anchors = [
    'overallStrategy',
    'keyActions',
    'watchRisks',
    'portfolioRisks',
    'tOpportunity',
    '今日暂无明确操作机会',            // keyActions 空数组时的展示文案
    '今日暂无符合条件的做T机会',        // tOpportunity 无机会时的展示文案
    '严禁把持有',                      // 持有/观察/暂不操作不得混入 keyActions
    '不得写成交易建议',                // watchRisks 仅作风险提示
    '最多 3 条'                        // portfolioRisks 上限
  ];
  anchors.forEach(a => {
    assert.ok(UNIFIED_ANALYSIS_INSTRUCTION.includes(a), `统一指令应包含结构化 summary 锚点: ${a}`);
    assert.ok(prompt.includes(a), `分析页 Prompt 应包含同一锚点: ${a}`);
  });
});

test('normalizeAnalysis：结构化 summary 字段归一化透传（summaryStructured）', () => {
  const r = normalizeAnalysis({
    summary: '今日以观望为主',
    overallStrategy: '今日以观望为主，暂停新增买入。',
    keyActions: [
      { fundName: '易方达恒生科技（013309）', fundCode: '013309', actionLabel: '做T', reason: '震荡区间高抛低吸', condition: '今日盘中估值涨超1.5%时减仓' }
    ],
    watchRisks: [
      { fundName: '建信新兴市场（013309）', reason: '中期趋势偏弱，暂不追加' }
    ],
    portfolioRisks: ['海外科技占比高，集中度风险（持仓市值 x 元，占组合 y%）', '中期趋势与回撤风险'],
    tOpportunity: { hasOpportunity: true, fund: '易方达恒生科技（013309）', status: '震荡区间', reducePlan: '减仓 1/3', buybackPlan: '回落 2% 接回' }
  }, { holdings: MOCK_HOLDINGS });

  const s = r.summaryStructured;
  assert.ok(s, '新格式返回必须有 summaryStructured');
  assert.equal(s.overallStrategy, '今日以观望为主，暂停新增买入。');
  assert.equal(s.keyActions.length, 1);
  assert.equal(s.keyActions[0].action, 't');
  assert.equal(s.keyActions[0].actionLabel, '做T');
  assert.equal(s.keyActions[0].condition, '今日盘中估值涨超1.5%时减仓');
  assert.equal(s.watchRisks.length, 1);
  assert.equal(s.watchRisks[0].reason, '中期趋势偏弱，暂不追加');
  assert.equal(s.portfolioRisks.length, 2);
  assert.equal(s.tOpportunity.hasOpportunity, true);
  assert.equal(s.tOpportunity.buybackPlan, '回落 2% 接回');
  // summary 字符串必须保留（兼容旧消费方）
  assert.equal(r.summary, '今日以观望为主');
});

test('normalizeAnalysis：keyActions 缺失时从 operations（buy/sell/t）派生兜底，与操作列表口径一致', () => {
  const r = normalizeAnalysis({
    summary: 'x',
    overallStrategy: '今日有局部做T机会。',
    operations: [
      { fundCode: '007339', fundName: '易方达沪深300', action: 'hold', actionReason: '核心宽基不动' },
      { fundCode: '013309', fundName: '易方达恒生科技', action: 't', actionReason: '震荡做T', sellCondition: '反弹至前高' },
      { fundCode: '019633', fundName: '国泰半导体', action: 'watch', actionReason: '观察' }
    ]
  }, { holdings: MOCK_HOLDINGS });

  const s = r.summaryStructured;
  assert.ok(s, '有 overallStrategy 即视为新格式');
  assert.equal(s.keyActions.length, 1, 'hold/watch 不得进入 keyActions');
  assert.equal(s.keyActions[0].fundCode, '013309');
  assert.equal(s.keyActions[0].action, 't');
  assert.equal(s.keyActions[0].condition, '反弹至前高', 'condition 兜底取 sellCondition/buyCondition');
});

test('normalizeAnalysis：旧格式返回（无结构化字段）→ summaryStructured=null，前端回退整段 summary', () => {
  const r = normalizeAnalysis({
    summary: '旧版一整段总结文字',
    operations: [
      { fundCode: '007339', action: 'hold', actionReason: '持有' }
    ]
  }, { holdings: MOCK_HOLDINGS });
  assert.equal(r.summaryStructured, null, '无任何结构化字段时必须为 null（不伪造分区数据）');
});

test('normalizeAnalysis：portfolioRisks 最多 3 条；tOpportunity 无机会/字符串格式归一化', () => {
  const r = normalizeAnalysis({
    summary: 'x',
    overallStrategy: '暂不操作。',
    portfolioRisks: ['风险1', '风险2', '风险3', '风险4'],
    tOpportunity: { hasOpportunity: false, detail: '今日暂无符合条件的做T机会' }
  }, { holdings: MOCK_HOLDINGS });
  assert.equal(r.summaryStructured.portfolioRisks.length, 3, '超过 3 条截断');
  assert.equal(r.summaryStructured.tOpportunity.hasOpportunity, false);

  const r2 = normalizeAnalysis({
    summary: 'x',
    overallStrategy: '暂不操作。',
    tOpportunity: '今日暂无符合条件的做T机会'
  }, { holdings: MOCK_HOLDINGS });
  assert.equal(r2.summaryStructured.tOpportunity.hasOpportunity, false);
  assert.equal(r2.summaryStructured.tOpportunity.detail, '今日暂无符合条件的做T机会');
});

test('mp1 设置页本地回退副本与统一指令保持同步（结构化 summary 段）', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const settingSrc = fs.readFileSync(
    path.join(__dirname, '../../mp1/pages/setting/setting.js'), 'utf8');
  ['overallStrategy', 'keyActions', 'watchRisks', 'portfolioRisks', 'tOpportunity',
   '今日暂无符合条件的做T机会', '严禁把持有', '不得写成交易建议'].forEach(a => {
    assert.ok(settingSrc.includes(a), `mp1 本地回退副本应包含锚点: ${a}`);
  });
});
