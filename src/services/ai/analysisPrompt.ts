import { AIConfig, PortfolioData, AnalysisResponse } from './openai';

/**
 * 统一 AI 分析 Prompt 构造器（Web + 小程序共用同一套判断逻辑）
 *
 * 设计目标（对齐需求）：
 * - AI 真正理解账户历史（成本 / 交易 / 调仓 / 净值走势 / 仓位形成）
 * - 区分「是否值得持有 / 仓位是否合理 / 今天是否适合卖」三问
 * - 禁止机械化涨跌规则、禁止自动债券/稳健建议
 * - 要求极简输出 + 标准动作词 + 结构化 operations
 * - 取消健康度/风险评分的生成（保留字段为 null，不参与判断、不展示）
 */

export interface AnalysisPerformance {
  return1m?: number | null;
  return3m?: number | null;
  return6m?: number | null;
  return1y?: number | null;
  maxDrawdown1y?: number | null;
  drawdownFromHigh1y?: number | null;
  volatility20d?: number | null;
  trend?: 'up' | 'sideways' | 'down' | 'unknown' | null;
  dataAsOf?: string | null;
  historyDays?: number | null;
}

export interface AnalysisBenchmark {
  name?: string | null;
  return1m?: number | null;
  return3m?: number | null;
  return6m?: number | null;
  return1y?: number | null;
  relativeReturn1m?: number | null;
  relativeReturn6m?: number | null;
  relativeReturn1y?: number | null;
  dataAsOf?: string | null;
  kind?: string | null;
  source?: string | null;
  unavailableReason?: string | null;
}

export interface AnalysisAllocation {
  role?: string | null;
  sector?: string | null;
  maxAmount?: number | null;
  overlapWarning?: boolean | null;
}

export interface AnalysisPortfolioSummary {
  equityCap?: number | null;
  coreIndex?: string | null;
  coreIndexCap?: number | null;
  recoveryTarget?: number | null;
  recoveryHorizonMonths?: number | null;
  cashAvailable?: number | null;
  realizedProfitLoss?: number | null;
  recoveryDefinitionStatus?: string | null;
}

export interface AnalysisHolding {
  code?: string;
  name?: string;
  amount?: number;
  cost?: number;
  profit?: number;
  profitRate?: number;
  todayEstimate?: number;
  type?: string;
  direction?: string;
  positionType?: string;
  historySummary?: string;
  performance?: AnalysisPerformance | null;
  benchmark?: AnalysisBenchmark | null;
  allocation?: AnalysisAllocation | null;
  /** 前十大重仓摘要串（最新报告期，真实 fund_holdings；无数据 null，不要编造） */
  topHoldings?: string | null;
  /** 与组合内其他基金的重仓重合明细（紧凑串，最多 3 条；无数据/无重合 null） */
  overlapDetail?: string | null;
  transactions?: Array<{ type?: string; date?: string; amount?: number; shares?: number }>;
}

export interface AnalysisAccount {
  name?: string;
  type?: string;
  totalValue?: number;
  targetRecovery?: number;
  maxFunds?: number;
}

/** 服务端预格式化的紧凑持仓数据表（列名一次定义，行严格对齐 columns；空值 '—'） */
export interface AnalysisTable {
  columns: string[];
  funds: (string | number)[][];
}

export interface PortfolioInput {
  account?: AnalysisAccount;
  strategies?: string[];
  strategy?: { core?: string[]; forbidden?: string[]; rules?: string[] };
  portfolioSummary?: AnalysisPortfolioSummary | null;
  /** 有表时优先渲染，跳过逐基金多层冗长块；无表回退旧结构（客户端自带 portfolio 兼容） */
  analysisTable?: AnalysisTable | null;
  holdings?: AnalysisHolding[];
  closedPositions?: Array<{ name?: string; code?: string; closedBefore?: string; amount?: number; reason?: string | string[] }>;
  combinationSummary?: string;
  totalAssets?: number;
  /** 服务端数据质量警告（真实数据源问题；非空时 prompt 单独渲染，禁止忽略） */
  dataWarnings?: string[] | null;
}

// ─────────────────────────────────────────────
// AI 专用紧凑格式（columns 表头 + rows 行数据）
// 仅用于发给 AI 的输入适配层；共享原始对象、导出 JSON、外部 API 结构一律不变。
// ─────────────────────────────────────────────

/** 紧凑表：字段名只在 columns 出现一次；每行 rows[i].length 严格 === columns.length */
export interface CompactTable {
  columns: string[];
  rows: unknown[][];
}

/** 列取值声明：key=列名（同时固定列顺序），value=取值/换算函数 */
export interface CompactColumnSpec<T> {
  key: string;
  value: (item: T) => unknown;
}

/**
 * 同构对象数组 → { columns, rows }（AI 专用转换，不重算任何业务数据）：
 * - 行值严格按 specs 声明顺序取值，杜绝行列错位；每行长度恒等于 columns.length；
 * - undefined → null（缺失），null/0/false/'' 原样保留（都是有效值，禁止当缺失删除或混淆）；
 * - 换算（如小数比率→百分数数值）只能通过显式 value 函数声明，与 Prompt 列说明一一对应。
 */
export function toCompactRows<T>(items: T[] | null | undefined, specs: CompactColumnSpec<T>[]): CompactTable {
  const columns = specs.map(s => s.key);
  const source = Array.isArray(items) ? items : [];
  const rows = source.map(item => specs.map(spec => {
    const v = spec.value(item);
    return v === undefined ? null : v;
  }));
  return { columns, rows };
}

/** 小数比率 → 百分数数值（-0.0736 → -7.36，表示 -7.36%）；null/非数值 → null（缺失保留，绝不变 0） */
function pctNum(v: number | null | undefined): number | null {
  if (v === null || v === undefined || !Number.isFinite(Number(v))) return null;
  return Number((Number(v) * 100).toFixed(2));
}

/**
 * AI 专用紧凑数据块（唯一适配点）：把持仓数组拆成 5 个同构 {columns, rows} 块。
 * 与旧版逐基金长文本块承载完全相同的信息，仅消除重复字段名；换算只有 pctNum（×100 保留 2 位）。
 */
export interface CompactDataBlocks {
  /** 当前持仓：金额/成本/盈亏/盈亏率/今日估算/方向 */
  holdings: CompactTable;
  /** 量化表现：各周期收益/回撤/波动率/趋势/数据日期 */
  performance: CompactTable;
  /** 业绩基准对比：仅含已配置基准的基金；全部未配置时为 null（prompt 注明未列出=未配置） */
  benchmark: CompactTable | null;
  /** 基金角色与仓位上限 */
  allocation: CompactTable;
  /** 前十大重仓摘要 + 重合明细（紧凑文本串，null 如实保留） */
  holdingsDetail: CompactTable;
}

export function buildCompactDataBlocks(holdings: AnalysisHolding[]): CompactDataBlocks {
  const list = Array.isArray(holdings) ? holdings : [];

  const holdingsTable = toCompactRows(list, [
    { key: 'code', value: h => h.code || null },
    { key: 'name', value: h => h.name || null },
    { key: 'amount', value: h => (Number.isFinite(Number(h.amount)) ? Number(h.amount) : null) },
    { key: 'cost', value: h => (Number.isFinite(Number(h.cost)) ? Number(h.cost) : null) },
    { key: 'profit', value: h => (Number.isFinite(Number(h.profit)) ? Number(h.profit) : null) },
    { key: 'profitRatePct', value: h => pctNum(h.profitRate) },
    { key: 'todayEstimatePct', value: h => pctNum(h.todayEstimate) },
    { key: 'direction', value: h => h.direction || h.type || null }
  ]);

  const performanceTable = toCompactRows(list, [
    { key: 'code', value: h => h.code || null },
    { key: 'return1mPct', value: h => pctNum(h.performance?.return1m) },
    { key: 'return3mPct', value: h => pctNum(h.performance?.return3m) },
    { key: 'return6mPct', value: h => pctNum(h.performance?.return6m) },
    { key: 'return1yPct', value: h => pctNum(h.performance?.return1y) },
    { key: 'maxDrawdown1yPct', value: h => pctNum(h.performance?.maxDrawdown1y) },
    { key: 'drawdownFromHigh1yPct', value: h => pctNum(h.performance?.drawdownFromHigh1y) },
    { key: 'volatility20dPct', value: h => pctNum(h.performance?.volatility20d) },
    { key: 'trend', value: h => (h.performance && h.performance.trend) || null },
    { key: 'dataAsOf', value: h => (h.performance && h.performance.dataAsOf) || null },
    { key: 'historyDays', value: h => (h.performance && h.performance.historyDays !== null && h.performance.historyDays !== undefined ? h.performance.historyDays : null) }
  ]);

  const withBench = list.filter(h => h.benchmark && h.benchmark.name);
  const benchmarkTable: CompactTable | null = withBench.length
    ? toCompactRows(withBench, [
        { key: 'code', value: h => h.code || null },
        { key: 'benchName', value: h => (h.benchmark && h.benchmark.name) || null },
        { key: 'benchKind', value: h => (h.benchmark && h.benchmark.kind) || null },
        { key: 'bench1mPct', value: h => pctNum(h.benchmark?.return1m) },
        { key: 'bench3mPct', value: h => pctNum(h.benchmark?.return3m) },
        { key: 'bench6mPct', value: h => pctNum(h.benchmark?.return6m) },
        { key: 'bench1yPct', value: h => pctNum(h.benchmark?.return1y) },
        { key: 'rel1mPct', value: h => pctNum(h.benchmark?.relativeReturn1m) },
        { key: 'rel6mPct', value: h => pctNum(h.benchmark?.relativeReturn6m) },
        { key: 'rel1yPct', value: h => pctNum(h.benchmark?.relativeReturn1y) },
        { key: 'benchDataAsOf', value: h => (h.benchmark && h.benchmark.dataAsOf) || null }
      ])
    : null;

  const allocationTable = toCompactRows(list, [
    { key: 'code', value: h => h.code || null },
    { key: 'role', value: h => (h.allocation && h.allocation.role ? (ROLE_LABEL[h.allocation.role] || h.allocation.role) : null) },
    { key: 'sector', value: h => (h.allocation && h.allocation.sector) || null },
    { key: 'maxAmount', value: h => (h.allocation && h.allocation.maxAmount !== null && h.allocation.maxAmount !== undefined ? h.allocation.maxAmount : null) },
    { key: 'overlapWarning', value: h => (h.allocation && h.allocation.overlapWarning !== undefined ? h.allocation.overlapWarning : null) }
  ]);

  const holdingsDetailTable = toCompactRows(list, [
    { key: 'code', value: h => h.code || null },
    { key: 'topHoldings', value: h => (h.topHoldings === undefined ? null : h.topHoldings) },
    { key: 'overlapDetail', value: h => (h.overlapDetail === undefined ? null : h.overlapDetail) }
  ]);

  return {
    holdings: holdingsTable,
    performance: performanceTable,
    benchmark: benchmarkTable,
    allocation: allocationTable,
    holdingsDetail: holdingsDetailTable
  };
}

/** 紧凑块 → prompt 文本段：columns[i] 对应每行第 i 个值（JSON 紧凑序列化，无空白） */
function compactBlockText(title: string, table: CompactTable, extraNote?: string): string {
  return `【${title}】
${extraNote ? extraNote + '\n' : ''}${JSON.stringify(table)}`;
}

// 标准动作词表（约束 AI 输出，保证前端可直接展示）
export const ACTION_VERBS = [
  '继续持有', '暂不操作', '暂不补仓', '分批补仓', '做T', '适量减仓', '反弹减仓', '反弹退出', '退出', '观察'
];

function fmtPct(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(Number(v))) return '未提供';
  return `${(Number(v) * 100).toFixed(2)}%`;
}

function fmtMoney(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(Number(v))) return '未提供';
  return `¥${Math.round(Number(v)).toLocaleString('zh-CN')}`;
}

function money(v: number | null | undefined): number {
  return Number.isFinite(Number(v)) ? Number(v) : 0;
}

function fmtNum(v: number | null | undefined): string {
  const n = Number(v);
  return (v === null || v === undefined || !Number.isFinite(n)) ? '未提供' : String(n);
}

/** 趋势与角色等枚举值的安全中文映射（未知原样输出「未提供/unknown」） */
function fmtEnum(v: string | null | undefined, map: Record<string, string>): string {
  if (!v) return '未提供';
  return map[v] || v;
}

const TREND_LABEL: Record<string, string> = {
  up: '上升趋势', sideways: '横盘震荡', down: '下降趋势', unknown: '数据不足(unknown)'
};

const ROLE_LABEL: Record<string, string> = {
  core: '核心宽基', growth: '成长配置', sector: '行业主题',
  defensive: '防御配置', diversifier: '分散配置', unknown: '未确认'
};

function fmtDataAsOf(perf?: AnalysisPerformance | null): string {
  const d = perf && perf.dataAsOf ? String(perf.dataAsOf) : '';
  const days = perf && perf.historyDays !== null && perf.historyDays !== undefined ? Number(perf.historyDays) : null;
  if (!d) return '无有效历史净值';
  return days !== null && Number.isFinite(days) ? `${d}（有效 ${days} 个交易日）` : d;
}

/**
 * 由交易记录 + 清仓记录推导「仓位形成说明」（已减多少、近期是否加仓）
 * 纯后端只读推导，不编造。
 */
function buildPositionNarrative(
  holdings: AnalysisHolding[],
  closedPositions: PortfolioInput['closedPositions']
): string {
  const lines: string[] = [];
  holdings.forEach(h => {
    const txs = Array.isArray(h.transactions) ? h.transactions : [];
    if (txs.length === 0) return;
    // 兼容英文类型（同步推导的交易点 type='buy'/'sell'）与中文类型（买入/加仓/卖出/减仓/赎回等）
    const buys = txs.filter(t => /买|加|申购|定投|入|buy/i.test(t.type || ''));
    const sells = txs.filter(t => /卖|减|赎|出|清|sell/i.test(t.type || ''));
    const buyAmt = buys.reduce((s, t) => s + money(t.amount), 0);
    const sellAmt = sells.reduce((s, t) => s + money(t.amount), 0);
    const tail = `${h.name || h.code || ''}（${h.code || ''}）：近期买入约 ${fmtMoney(buyAmt)}、卖出约 ${fmtMoney(sellAmt)}`;
    lines.push(tail);
  });
  if (Array.isArray(closedPositions) && closedPositions.length > 0) {
    closedPositions.slice(-6).forEach(c => {
      const reason = Array.isArray(c?.reason) ? c!.reason!.join('、') : (c?.reason || '调仓清算');
      lines.push(`已清仓/调出 ${c?.name || ''}（${c?.code || ''}）约 ${fmtMoney(c?.amount)}，理由：${reason}`);
    });
  }
  if (lines.length === 0) return '未提供（无近期交易与清仓记录）';
  return lines.join('；\n');
}

export function buildAnalysisPrompt(data: PortfolioInput): string {
  const account = data.account || {};
  const strategies = Array.isArray(data.strategies) && data.strategies.length > 0
    ? data.strategies.map((s, i) => `${i + 1}. ${s}`).join('\n')
    : '未设置自定义策略。请勿自行编造任何「目标配比」「目标仓位」或「高于/低于目标」等表述；仅基于当前持仓实际构成给出观察类建议。';

  const holdings = Array.isArray(data.holdings) ? data.holdings : [];
  // —— AI 专用紧凑格式（columns+rows）：字段名只在表头出现一次，降低重复文本/Token ——
  const compact = buildCompactDataBlocks(holdings);

  // 统一读取规则（每个紧凑块前声明一次，块内不再重复）：columns[i] 对应每行第 i 个值；
  // 带 Pct 后缀的列为百分数数值（-7.36 表示 -7.36%，由小数比率×100 换算）；金额单位人民币元；
  // null=数据缺失（严禁当作 0、false 或编造）；禁止将不同列的数值混用。
  const COMPACT_NOTE = '读取规则：columns[i] 对应每行第 i 个值，必须先按表头还原字段含义再分析；带Pct后缀的列=百分数数值（-7.36表示-7.36%）；金额单位=人民币元；null=数据缺失，严禁当作0或编造；禁止将不同列的数值混用。';

  const holdingsJsonBlock = compactBlockText(
    '当前持仓明细（columns+rows）',
    compact.holdings,
    `${COMPACT_NOTE} profitRatePct=盈亏率（成本口径=盈亏/成本）；todayEstimatePct=今日估算涨跌；direction=持仓方向/分类。`
  );
  const performanceJsonBlock = compactBlockText(
    '量化表现（performance，真实净值按日历窗口计算）',
    compact.performance,
    `${COMPACT_NOTE} trend: up=上升趋势/sideways=横盘震荡/down=下降趋势/unknown=数据不足；dataAsOf=计算所用净值日期；historyDays=有效交易日数。`
  );
  const benchmarkJsonBlock = compact.benchmark
    ? compactBlockText(
        '业绩基准对比（benchmark，仅列出已配置基准的基金；未列出的基金未配置基准，严禁默认与沪深300比较）',
        compact.benchmark,
        `${COMPACT_NOTE} bench*=基准同期收益；rel*=相对基准超额（基金-基准）。`
      )
    : '';
  const allocationJsonBlock = compactBlockText(
    '基金角色与仓位上限（allocation）',
    compact.allocation,
    `${COMPACT_NOTE} maxAmount=null=无单独上限；overlapWarning: true=与其他持仓存在真实重仓重合/false=无显著重仓重合/null=重合数据不足未判定。`
  );
  const holdingsDetailJsonBlock = compactBlockText(
    '前十大重仓与重合明细（真实报告期数据）',
    compact.holdingsDetail,
    `${COMPACT_NOTE} topHoldings/overlapDetail=紧凑文本串；null=未获取到或未判定，严禁编造。`
  );

  // 数据质量警告（服务端真实数据源问题；非空时必须纳入分析，禁止为省 Token 删除）
  const dataWarningsBlock = (Array.isArray(data.dataWarnings) && data.dataWarnings.length > 0)
    ? `【数据质量警告（以下数据存在可靠性问题，分析时必须考虑，不得忽略）】\n${data.dataWarnings.map(w => `- ${w}`).join('\n')}\n`
    : '';

  const historyBlock = holdings.length
    ? holdings.map(h => `${h.code || ''} ${h.name || ''}：${h.historySummary || '未提供'}`).join('\n')
    : '（无）';

  const ps = data.portfolioSummary;
  const portfolioSummaryBlock = ps ? [
    `权益总持仓目标上限：${ps.equityCap === null || ps.equityCap === undefined ? '未提供' : fmtMoney(ps.equityCap)}`,
    `核心宽基：${ps.coreIndex || '未指定'}，目标上限 ${ps.coreIndexCap === null || ps.coreIndexCap === undefined ? '未提供' : fmtMoney(ps.coreIndexCap)}`,
    `回本目标：${ps.recoveryTarget === null || ps.recoveryTarget === undefined ? '未提供' : fmtMoney(ps.recoveryTarget)}（定义待确认，见下），期限 ${ps.recoveryHorizonMonths === null || ps.recoveryHorizonMonths === undefined ? '未提供' : `${ps.recoveryHorizonMonths} 个月`}`,
    `可用现金：${ps.cashAvailable === null || ps.cashAvailable === undefined ? '未提供' : fmtMoney(ps.cashAvailable)}；已实现盈亏：${ps.realizedProfitLoss === null || ps.realizedProfitLoss === undefined ? '未提供' : fmtMoney(ps.realizedProfitLoss)}`
  ].join('\n') : '未提供';

  const narrative = buildPositionNarrative(holdings, data.closedPositions);
  const combination = data.combinationSummary || '未提供';

  // —— 紧凑数据表路径：服务端（buildAnalysisTable）是百分比唯一格式化点，此处只渲染不换算。
  // 有表时跳过逐基金 holdings/performance/benchmark/history 四个冗长块；无表回退旧结构。 ——
  const analysisTable = (data.analysisTable && Array.isArray(data.analysisTable.funds) && data.analysisTable.funds.length > 0)
    ? data.analysisTable
    : null;
  const tableBlock = analysisTable ? [
    '列说明：amount/cost/profit=金额(元)；profitPct=盈亏率(成本口径=盈亏/成本)；todayPct=今日估算涨跌；1m/3m/6m/1y=近1/3/6/12月收益率；mdd=近1年最大回撤；ddHigh=距近1年高点回撤；trend=趋势(up/sideways/down/unknown)；rel1m/rel6m/rel1y=近1/6/12月相对基准超额；navDate=计算所用净值日期；topHoldings=前十大重仓摘要(最新报告期，"无数据"=未获取到，不要编造)；overlapDetail=与其他持仓基金的重仓重合明细(股票:本x%/彼基金代码 y%，最多3条，"无数据"=未判定或未获取)；recentTrades=近期加减仓(最近5笔同步/记账推导，格式 MM-DD加仓50元 或 MM-DD减仓55元，"—"=无交易记录)。百分比已格式化为字符串，「—」= 数据缺失，严禁编造或重复换算。',
    analysisTable.columns.join(' | '),
    ...analysisTable.funds.map(row => row.join(' | '))
  ].join('\n') : null;

  return `你是一个真正理解这个基金账户“过去发生了什么”的资深投资顾问。你的唯一目标：结合账户历史做判断，并直接给出今天每只基金该怎么操作。少讲废话，把最重要的操作直接给到每只基金。

【当前账户】
账户名：${account.name || '默认账户'}
账户总资产：${fmtMoney(account.totalValue)}
回本目标：${money(account.targetRecovery) > 0 ? fmtMoney(account.targetRecovery) : '未设置'}
用户投资策略（所有建议必须遵守，不得违背）：
${strategies}

【组合策略上限（人工配置，优先级最高）】
${portfolioSummaryBlock}
注意：若回本目标标注「定义待确认」，不要自行解释为已确认的目标，仅在需要时提示用户确认。

${tableBlock
    ? `【持仓数据表（唯一持仓数据源，列顺序严格对应表头；「—」= 缺失）】
${tableBlock}`
    : `${holdingsJsonBlock}

${performanceJsonBlock}

${benchmarkJsonBlock}`}

${allocationJsonBlock}
${dataWarningsBlock}【历史与调仓摘要（真实数据，严禁编造；无数据写“未提供”）】
近期交易与清仓推导（已减多少、近期是否加仓）：
${narrative}
${tableBlock ? '' : `
历史净值表现（每只）：
${historyBlock}

${holdingsDetailJsonBlock}`}【组合关系（不要孤立分析一只基金）】
${combination}

【分析纪律（强制）】
1. 对每只基金必须区分三个问题，不得混为一谈：
   - 该基金是否值得继续持有？
   - 当前仓位是否合理？
   - 今天是否适合卖？
   注意：长期应退出 ≠ 今天大跌必须割肉；长期值得持有 ≠ 当前仓位过高时不能减仓。
2. 严禁机械化规则：今天涨→卖、今天跌→减、盈利→止盈、亏损→止损、跌多→补、涨多→卖，一律禁止。必须综合【量化表现（趋势/回撤/波动率）、基准相对表现、基金角色与上限、当前仓位、持仓成本、历史调仓、基金间重合度、用户策略、回本目标、当前市场环境】再给操作。
3. 禁止仅凭以下单一信息给出买卖建议：当日涨跌幅、单只基金浮亏比例、个别股票重合、连续下跌天数、缺少日期的历史净值、不完整或未经验证的新闻。
4. 必须区分以下情形，给出不同结论：
   ① 基金短期回调，但中期趋势尚未破坏（如近3月收益为正、未跌破趋势）→ 不因短期波动减仓；
   ② 中期趋势走弱（近3月/近1年收益显著为负、回撤持续扩大）→ 控制新增仓位；
   ③ 大幅回撤后出现企稳信号但未确认反转 → 观察，不急抄底；
   ④ 基金表现显著弱于其业绩基准 → 说明相对弱势及可能原因；
   ⑤ 基金与其他持仓存在真实风险集中（overlapWarning）→ 作为组合风险提示，说明集中度，不直接等于卖出；若提供 overlapDetail（重合明细），须引用具体重合股票与双方权重说明集中程度，无明细时不得编造具体股票；
   ⑥ 数据不足（historyDays 少、基准未提供、回撤未提供）→ 明确列出缺失项及其影响，可给「观察」结论，不得强行下判断。
5. 基金之间的持仓重合度只能作为组合风险的一项参考，绝不能仅凭「沪深300与某基金存在个别重仓股票重合」就建议减仓沪深300等核心宽基。
6. 核心宽基定位与目标上限是有效策略输入：若 allocation 中某基金 role=核心宽基且设有 maxAmount，任何针对它的减仓建议必须论证「为什么需要调整核心配置本身」（如超过上限、组合暴露失衡），不得以持仓重合为理由。
7. 可以提出持有、观察、补仓、减仓或做T建议，但必须给出具体数据依据、操作条件（如「若反弹至X」或「若跌破前低」）及主要风险。不得因为「每日分析」的要求就强制生成买卖操作；没有值得操作的就明确说「暂不操作」。
8. 若建议减仓，必须明确说明“为什么减这只、而不是另一只”。
9. 尊重账户自身策略，不得仅因某类占比高就机械建议增配债券/稳健资产；须结合整个组合与用户实际策略判断。
10. 评估理由中的数字必须直接引用上方数据，严禁编造未提供的数字；某项数据「未提供」时不得假装它存在。

【输出要求（极简，务必短，减少生成耗时）】
- summary：今日总体判断，最多 3 句话，只说最重要的事，不要展开。
- operations：必须覆盖上方所有持仓基金，每只一条。action 必须从固定词表选取：${ACTION_VERBS.join(' / ')}。
- reason：限 1 句、≤ 15 个汉字的极短说明（例如“仓位过重，逢高减”“长期逻辑弱，择机退”），严禁写成多句长文。
- 用基金真实 code 回填 fundCode。

请严格按照以下 JSON 返回（纯 JSON，不要 markdown、不要 \`\`\`json\`\`\` 块、不要多余文字）：
{
  "summary": "今日总体操作判断（3句以内）",
  "operations": [
    { "fundCode": "基金代码", "action": "动作(固定词表)", "reason": "≤15字极短说明" }
  ]
}
（兼容字段 healthScore / riskScore / rebalanceSuggestion 一律返回 null，不要生成，也不参与任何操作建议。）

用户问题：${data.userQuery || '（无，请给出今日整体操作建议）'}`;
}

/**
 * 把 AI 原始返回归一化为 AnalysisResponse（供 Web / 小程序现有客户端消费）：
 * - 将 operations[].fundCode 映射为 suggestions[].code
 * - 用真实持仓补齐 fund 名称
 * - healthScore / riskScore 固定为 null（不参与判断、不展示）
 */
export function normalizeAnalysis(raw: any, data: PortfolioInput): AnalysisResponse {
  const holdings = Array.isArray(data.holdings) ? data.holdings : [];
  const byCode: Record<string, AnalysisHolding> = {};
  holdings.forEach(h => { if (h && h.code) byCode[String(h.code)] = h; });

  const ops = Array.isArray(raw && raw.operations) ? raw.operations : [];
  const suggestions = ops
    .filter((o: any) => o && (o.fundCode || o.code))
    .map((o: any) => {
      const code = String(o.fundCode || o.code || '');
      const h = byCode[code] || {};
      return {
        fund: o.fund || h.name || code,
        code,
        action: o.action || '观察',
        reason: o.reason || '',
        targetPct: null
      };
    });

  return {
    healthScore: null as any,
    healthText: '',
    healthColor: '',
    deviationText: '',
    riskScore: null as any,
    summary: (raw && raw.summary) || '',
    rebalanceSuggestion: '',
    suggestions
  };
}

// 兼容：让 index.ts 的 analyzePortfolio 也能直接调用（如需要）
export async function analyzeWithPrompt(portfolioData: PortfolioData, config: AIConfig, chatImpl: (m: string, c: AIConfig) => Promise<string>): Promise<AnalysisResponse> {
  const data = portfolioData as unknown as PortfolioInput;
  const prompt = buildAnalysisPrompt(data);
  const text = await chatImpl(prompt, config);
  let clean = (text || '').trim();
  if (clean.startsWith('```')) {
    clean = clean.replace(/^```[a-zA-Z]*\n/, '').replace(/\n```$/, '');
  }
  clean = clean.trim();
  try {
    return normalizeAnalysis(JSON.parse(clean), data);
  } catch (err) {
    console.error('[analysisPrompt] Failed to parse AI response as JSON:', text, err);
    const fallback: AnalysisResponse = {
      healthScore: null as any,
      healthText: '',
      healthColor: '',
      deviationText: '',
      riskScore: null as any,
      summary: `无法解析 AI 返回的 JSON 数据。AI 原始回复: ${(text || '').substring(0, 120)}...`,
      rebalanceSuggestion: '',
      suggestions: []
    };
    return fallback;
  }
}
