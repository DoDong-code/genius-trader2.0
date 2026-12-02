var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __esm = (fn, res, err) => function __init() {
  if (err) throw err[0];
  try {
    return fn && (res = (0, fn[__getOwnPropNames(fn)[0]])(fn = 0)), res;
  } catch (e) {
    throw err = [e], e;
  }
};
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// src/services/ai/analysisPrompt.ts
var analysisPrompt_exports = {};
__export(analysisPrompt_exports, {
  ACTION_LABELS: () => ACTION_LABELS,
  ACTION_VERBS: () => ACTION_VERBS,
  COMPACT_ANALYSIS_INSTRUCTION: () => COMPACT_ANALYSIS_INSTRUCTION,
  UNIFIED_ANALYSIS_INSTRUCTION: () => UNIFIED_ANALYSIS_INSTRUCTION,
  analyzeWithPrompt: () => analyzeWithPrompt,
  buildAnalysisPrompt: () => buildAnalysisPrompt,
  buildCompactDataBlocks: () => buildCompactDataBlocks,
  normalizeAction: () => normalizeAction,
  normalizeAnalysis: () => normalizeAnalysis,
  toCompactRows: () => toCompactRows
});
function toCompactRows(items, specs) {
  const columns = specs.map((s) => s.key);
  const source = Array.isArray(items) ? items : [];
  const rows = source.map((item) => specs.map((spec) => {
    const v = spec.value(item);
    return v === void 0 ? null : v;
  }));
  return { columns, rows };
}
function pctNum(v) {
  if (v === null || v === void 0 || !Number.isFinite(Number(v))) return null;
  return Number((Number(v) * 100).toFixed(2));
}
function buildCompactDataBlocks(holdings) {
  const list = Array.isArray(holdings) ? holdings : [];
  const holdingsTable = toCompactRows(list, [
    { key: "code", value: (h) => h.code || null },
    { key: "name", value: (h) => h.name || null },
    { key: "amount", value: (h) => Number.isFinite(Number(h.amount)) ? Number(h.amount) : null },
    { key: "cost", value: (h) => Number.isFinite(Number(h.cost)) ? Number(h.cost) : null },
    { key: "profit", value: (h) => Number.isFinite(Number(h.profit)) ? Number(h.profit) : null },
    { key: "profitRatePct", value: (h) => pctNum(h.profitRate) },
    { key: "todayEstimatePct", value: (h) => pctNum(h.todayEstimate) },
    { key: "direction", value: (h) => h.direction || h.type || null }
  ]);
  const performanceTable = toCompactRows(list, [
    { key: "code", value: (h) => h.code || null },
    { key: "return1mPct", value: (h) => pctNum(h.performance?.return1m) },
    { key: "return3mPct", value: (h) => pctNum(h.performance?.return3m) },
    { key: "return6mPct", value: (h) => pctNum(h.performance?.return6m) },
    { key: "return1yPct", value: (h) => pctNum(h.performance?.return1y) },
    { key: "maxDrawdown1yPct", value: (h) => pctNum(h.performance?.maxDrawdown1y) },
    { key: "drawdownFromHigh1yPct", value: (h) => pctNum(h.performance?.drawdownFromHigh1y) },
    { key: "volatility20dPct", value: (h) => pctNum(h.performance?.volatility20d) },
    { key: "trend", value: (h) => h.performance && h.performance.trend || null },
    { key: "dataAsOf", value: (h) => h.performance && h.performance.dataAsOf || null },
    { key: "historyDays", value: (h) => h.performance && h.performance.historyDays !== null && h.performance.historyDays !== void 0 ? h.performance.historyDays : null }
  ]);
  const withBench = list.filter((h) => h.benchmark && h.benchmark.name);
  const benchmarkTable = withBench.length ? toCompactRows(withBench, [
    { key: "code", value: (h) => h.code || null },
    { key: "benchName", value: (h) => h.benchmark && h.benchmark.name || null },
    { key: "benchKind", value: (h) => h.benchmark && h.benchmark.kind || null },
    { key: "bench1mPct", value: (h) => pctNum(h.benchmark?.return1m) },
    { key: "bench3mPct", value: (h) => pctNum(h.benchmark?.return3m) },
    { key: "bench6mPct", value: (h) => pctNum(h.benchmark?.return6m) },
    { key: "bench1yPct", value: (h) => pctNum(h.benchmark?.return1y) },
    { key: "rel1mPct", value: (h) => pctNum(h.benchmark?.relativeReturn1m) },
    { key: "rel6mPct", value: (h) => pctNum(h.benchmark?.relativeReturn6m) },
    { key: "rel1yPct", value: (h) => pctNum(h.benchmark?.relativeReturn1y) },
    { key: "benchDataAsOf", value: (h) => h.benchmark && h.benchmark.dataAsOf || null }
  ]) : null;
  const allocationTable = toCompactRows(list, [
    { key: "code", value: (h) => h.code || null },
    { key: "role", value: (h) => h.allocation && h.allocation.role ? ROLE_LABEL[h.allocation.role] || h.allocation.role : null },
    { key: "sector", value: (h) => h.allocation && h.allocation.sector || null },
    { key: "maxAmount", value: (h) => h.allocation && h.allocation.maxAmount !== null && h.allocation.maxAmount !== void 0 ? h.allocation.maxAmount : null },
    { key: "overlapWarning", value: (h) => h.allocation && h.allocation.overlapWarning !== void 0 ? h.allocation.overlapWarning : null }
  ]);
  const holdingsDetailTable = toCompactRows(list, [
    { key: "code", value: (h) => h.code || null },
    { key: "topHoldings", value: (h) => h.topHoldings === void 0 ? null : h.topHoldings },
    { key: "overlapDetail", value: (h) => h.overlapDetail === void 0 ? null : h.overlapDetail }
  ]);
  return {
    holdings: holdingsTable,
    performance: performanceTable,
    benchmark: benchmarkTable,
    allocation: allocationTable,
    holdingsDetail: holdingsDetailTable
  };
}
function compactBlockText(title, table, extraNote) {
  return `【${title}】
${extraNote ? extraNote + "\n" : ""}${JSON.stringify(table)}`;
}
function normalizeAction(raw) {
  const s = String(raw || "").trim();
  if (!s) return "watch";
  const lower = s.toLowerCase();
  if (ACTION_LABELS[lower]) return lower;
  if (/做t/i.test(s)) return "t";
  if (/加仓|补仓|低吸|定投|买入|申购/.test(s) || /buy/i.test(s)) return "buy";
  if (/减仓|止盈|卖出|赎回|清仓|退出|止损/.test(s) || /sell/i.test(s)) return "sell";
  if (/观察|观望/.test(s)) return "watch";
  if (/持有|暂不/.test(s) || /hold/i.test(s)) return "hold";
  return "watch";
}
function fmtMoney(v) {
  if (v === null || v === void 0 || !Number.isFinite(Number(v))) return "未提供";
  return `¥${Math.round(Number(v)).toLocaleString("zh-CN")}`;
}
function money(v) {
  return Number.isFinite(Number(v)) ? Number(v) : 0;
}
function buildPositionNarrative(holdings, closedPositions) {
  const lines = [];
  holdings.forEach((h) => {
    const txs = Array.isArray(h.transactions) ? h.transactions : [];
    if (txs.length === 0) return;
    const buys = txs.filter((t) => /买|加|申购|定投|入|buy/i.test(t.type || ""));
    const sells = txs.filter((t) => /卖|减|赎|出|清|sell/i.test(t.type || ""));
    const buyAmt = buys.reduce((s, t) => s + money(t.amount), 0);
    const sellAmt = sells.reduce((s, t) => s + money(t.amount), 0);
    const tail = `${h.name || h.code || ""}（${h.code || ""}）：近期买入约 ${fmtMoney(buyAmt)}、卖出约 ${fmtMoney(sellAmt)}`;
    lines.push(tail);
  });
  if (Array.isArray(closedPositions) && closedPositions.length > 0) {
    closedPositions.slice(-6).forEach((c) => {
      const reason = Array.isArray(c?.reason) ? c.reason.join("、") : c?.reason || "调仓清算";
      lines.push(`已清仓/调出 ${c?.name || ""}（${c?.code || ""}）约 ${fmtMoney(c?.amount)}，理由：${reason}`);
    });
  }
  if (lines.length === 0) return "未提供（无近期交易与清仓记录）";
  return lines.join("；\n");
}
function buildAnalysisPrompt(data) {
  const account = data.account || {};
  const strategies = Array.isArray(data.strategies) && data.strategies.length > 0 ? data.strategies.map((s, i) => `${i + 1}. ${s}`).join("\n") : "未设置自定义策略。请勿自行编造任何「目标配比」「目标仓位」或「高于/低于目标」等表述；仅基于当前持仓实际构成给出观察类建议。";
  const holdings = Array.isArray(data.holdings) ? data.holdings : [];
  const compact = buildCompactDataBlocks(holdings);
  const COMPACT_NOTE = "读取规则：columns[i] 对应每行第 i 个值，必须先按表头还原字段含义再分析；带Pct后缀的列=百分数数值（-7.36表示-7.36%）；金额单位=人民币元；null=数据缺失，严禁当作0或编造；禁止将不同列的数值混用。";
  const holdingsJsonBlock = compactBlockText(
    "当前持仓明细（columns+rows）",
    compact.holdings,
    `${COMPACT_NOTE} profitRatePct=盈亏率（成本口径=盈亏/成本）；todayEstimatePct=今日估算涨跌；direction=持仓方向/分类。`
  );
  const performanceJsonBlock = compactBlockText(
    "量化表现（performance，真实净值按日历窗口计算）",
    compact.performance,
    `${COMPACT_NOTE} trend: up=上升趋势/sideways=横盘震荡/down=下降趋势/unknown=数据不足；dataAsOf=计算所用净值日期；historyDays=有效交易日数。`
  );
  const benchmarkJsonBlock = compact.benchmark ? compactBlockText(
    "业绩基准对比（benchmark，仅列出已配置基准的基金；未列出的基金未配置基准，严禁默认与沪深300比较）",
    compact.benchmark,
    `${COMPACT_NOTE} bench*=基准同期收益；rel*=相对基准超额（基金-基准）。`
  ) : "";
  const allocationJsonBlock = compactBlockText(
    "基金角色与仓位上限（allocation）",
    compact.allocation,
    `${COMPACT_NOTE} maxAmount=null=无单独上限；overlapWarning: true=与其他持仓存在真实重仓重合/false=无显著重仓重合/null=重合数据不足未判定。`
  );
  const holdingsDetailJsonBlock = compactBlockText(
    "前十大重仓与重合明细（真实报告期数据）",
    compact.holdingsDetail,
    `${COMPACT_NOTE} topHoldings/overlapDetail=紧凑文本串；null=未获取到或未判定，严禁编造。`
  );
  const dataWarningsBlock = Array.isArray(data.dataWarnings) && data.dataWarnings.length > 0 ? `【数据质量警告（以下数据存在可靠性问题，分析时必须考虑，不得忽略）】
${data.dataWarnings.map((w) => `- ${w}`).join("\n")}
` : "";
  const historyBlock = holdings.length ? holdings.map((h) => `${h.code || ""} ${h.name || ""}：${h.historySummary || "未提供"}`).join("\n") : "（无）";
  const ps = data.portfolioSummary;
  const portfolioSummaryBlock = ps ? [
    `权益总持仓目标上限：${ps.equityCap === null || ps.equityCap === void 0 ? "未提供" : fmtMoney(ps.equityCap)}`,
    `核心宽基：${ps.coreIndex || "未指定"}，目标上限 ${ps.coreIndexCap === null || ps.coreIndexCap === void 0 ? "未提供" : fmtMoney(ps.coreIndexCap)}`,
    `回本目标：${ps.recoveryTarget === null || ps.recoveryTarget === void 0 ? "未提供" : fmtMoney(ps.recoveryTarget)}（定义待确认，见下），期限 ${ps.recoveryHorizonMonths === null || ps.recoveryHorizonMonths === void 0 ? "未提供" : `${ps.recoveryHorizonMonths} 个月`}`,
    `可用现金：${ps.cashAvailable === null || ps.cashAvailable === void 0 ? "未提供" : fmtMoney(ps.cashAvailable)}；已实现盈亏：${ps.realizedProfitLoss === null || ps.realizedProfitLoss === void 0 ? "未提供" : fmtMoney(ps.realizedProfitLoss)}`
  ].join("\n") : "未提供";
  const narrative = buildPositionNarrative(holdings, data.closedPositions);
  const combination = data.combinationSummary || "未提供";
  const analysisTable = data.analysisTable && Array.isArray(data.analysisTable.funds) && data.analysisTable.funds.length > 0 ? data.analysisTable : null;
  const tableBlock = analysisTable ? [
    '列说明：amount/cost/profit=金额(元)；profitPct=盈亏率(成本口径=盈亏/成本)；todayPct=今日估算涨跌；1m/3m/6m/1y=近1/3/6/12月收益率；mdd=近1年最大回撤；ddHigh=距近1年高点回撤；trend=趋势(up/sideways/down/unknown)；rel1m/rel6m/rel1y=近1/6/12月相对基准超额；navDate=计算所用净值日期；topHoldings=前十大重仓摘要(最新报告期，"无数据"=未获取到，不要编造)；overlapDetail=与其他持仓基金的重仓重合明细(股票:本x%/彼基金代码 y%，最多3条，"无数据"=未判定或未获取)；recentTrades=近期加减仓(最近5笔同步/记账推导，格式 MM-DD加仓50元 或 MM-DD减仓55元，"—"=无交易记录)。百分比已格式化为字符串，「—」= 数据缺失，严禁编造或重复换算。',
    analysisTable.columns.join(" | "),
    ...analysisTable.funds.map((row) => row.join(" | "))
  ].join("\n") : null;
  return `你是一个真正理解这个基金账户“过去发生了什么”的资深投资顾问。你的唯一目标：结合账户历史做判断，并直接给出今天每只基金该怎么操作。少讲废话，把最重要的操作直接给到每只基金。

【当前账户】
账户名：${account.name || "默认账户"}
账户总资产：${fmtMoney(account.totalValue)}
回本目标：${money(account.targetRecovery) > 0 ? fmtMoney(account.targetRecovery) : "未设置"}
用户投资策略（所有建议必须遵守，不得违背）：
${strategies}

【组合策略上限（人工配置，优先级最高）】
${portfolioSummaryBlock}
注意：若回本目标标注「定义待确认」，不要自行解释为已确认的目标，仅在需要时提示用户确认。

${tableBlock ? `【持仓数据表（唯一持仓数据源，列顺序严格对应表头；「—」= 缺失）】
${tableBlock}` : `${holdingsJsonBlock}

${performanceJsonBlock}

${benchmarkJsonBlock}`}

${allocationJsonBlock}
${dataWarningsBlock}【历史与调仓摘要（真实数据，严禁编造；无数据写“未提供”）】
近期交易与清仓推导（已减多少、近期是否加仓）：
${narrative}
${tableBlock ? "" : `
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
2. 严禁机械化规则：今天涨→卖、今天跌→减、盈利→止盈、亏损→止损、跌多→补、涨多→卖，一律禁止。必须综合【量化表现（趋势/回撤/波动率）、基准相对表现、基金角色与上限、当前仓位、持仓成本、历史调仓与交易记录（transactions/recentTrades，含最近加仓/减仓方向与金额）、基金间重合度、用户策略、回本目标、当前市场环境】再给操作。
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

【输出要求（结构化 JSON）】
- summary：今日总体判断——必须覆盖五项：① 今日整体是否需要操作；② 哪些基金需要重点处理（用「基金简称（代码）」）；③ 哪些基金暂时不动、为什么；④ 当前组合最大的风险；⑤ 是否存在值得执行的做T机会。不限制句数，但必须言之有物，禁止空话套话。
- 总结结构化字段（与 summary 并列返回，前端分区展示，禁止塞成一整段文字）：
  - overallStrategy：今日整体策略，一句话（如「今日以观望为主，暂停新增买入」「今日没有明确交易机会，暂不操作」）；
  - keyActions：今日重点操作列表，只放真正需要执行的操作（加仓/减仓/做T），按重要程度排列；每项含 fundName（基金简称（代码））/ fundCode / actionLabel（加仓|减仓|做T）/ reason（具体操作理由）/ condition（触发条件或建议金额，无则 null）；没有实际操作时给空数组 []（前端将展示「今日暂无明确操作机会」），严禁把持有、观察、暂不操作的基金混入；
  - watchRisks：暂不操作但值得特别提醒风险或限制的基金（不重复罗列全部持仓），每项含 fundName / reason（如「中期趋势偏弱，暂不追加」）；仅作风险提示，不得写成交易建议，严禁与 keyActions 重复；
  - portfolioRisks：组合风险，最多 3 条最重要的（行业或市场集中度 / 当前整体仓位与浮亏 / 中期趋势与回撤风险），每条先给结论再给数据依据，数字必须来自上方真实数据；
  - tOpportunity：做T机会单独判断，不得为给建议而强行推荐做T；有机会时返回 {"hasOpportunity": true, "fund": "基金简称（代码）", "status": "当前状态", "reducePlan": "建议减仓比例或金额", "buybackPlan": "预计什么条件考虑接回"}，没有符合历史数据条件的机会时必须返回 {"hasOpportunity": false, "detail": "今日暂无符合条件的做T机会"}。
- operations：必须覆盖上方所有持仓基金，每只一条，不得遗漏、不得合并。每条包含以下字段：
  - fundCode：基金真实 code；
  - fundName：基金简称（从持仓数据表/JSON 中读取，严禁自行猜测或改写）；
  - trend：趋势判断 up / sideways / down / unknown（unknown=历史数据不足，必须如实标注，不得编造趋势）；
  - evidence：判断依据（必须引用上方真实数据：收益率/回撤/波动率/基准超额/成本/仓位占比/角色上限/recentTrades 加减仓记录；可多句，不限字数）；
  - action：动作枚举，只能取 hold / buy / sell / t / watch 之一（hold=继续持有、buy=加仓、sell=减仓/退出、t=做T、watch=观察）；
  - actionReason：操作理由（说明为什么是这个动作而不是其他动作，不限字数）；
  - buyCondition：可执行的买入条件（如「跌破X」或「回落至Y%」）；不适用填 null；
  - sellCondition：可执行的卖出条件（如「反弹至X」或「跌破前低」）；不适用填 null；
  - risk：主要风险提示（1~2 条）。
- 必须消费数据表中的 recentTrades 列：识别每只基金最近加仓/减仓的时间、方向与金额并纳入判断（recentTrades=— 时说明无交易记录，如实说明，严禁编造交易信号）。
- 数据不足的基金必须在 evidence 中明确标注「历史数据不足」，禁止编造历史依据；不允许只根据当天估值或重仓股涨跌决定操作。
- 每只基金必须有独立判断；退出、反弹减仓必须给 sell，做T 给 t，不得归为持有。
- 建议做T时必须综合【历史净值走势、近期上涨幅度与回撤、反弹持续性、当前持仓成本与浮亏、recentTrades 最近交易记录、基金波动特征】判断，不得因近1月上涨就自动建议做T；必须明确区分：短期反弹、中期趋势反转、超跌后的技术性修复、反弹后可能再次回落；必须写明是否今天执行、减仓触发条件、预计减仓比例或金额（数据不足时不虚构）、回落接回条件；不满足条件时明确写「今日暂不操作」。

【中文输出规范（强制）】
- 所有用户可见文字（summary/evidence/actionReason/buyCondition/sellCondition/risk）必须使用简体中文，禁止中英文混杂；枚举字段（action/trend）除外。
- 提及基金必须写「基金简称（代码）」（如「易方达恒生科技（013309）」），首次全称、后续可简称；禁止只写代码。基金名称从上方数据读取，严禁猜测。
- 表述必须自然中文：写「全部基金中期趋势均偏弱」「当前选择观察，而不是直接减仓」，禁止「全部 trend=down」「选择 watch 而非 hold」这类程序化中英混杂。

请严格按照以下 JSON 返回（纯 JSON，不要 markdown、不要 \`\`\`json\`\`\` 块、不要多余文字）：
{
  "summary": "今日总体判断（覆盖五项）",
  "overallStrategy": "今日整体策略（一句话）",
  "keyActions": [ { "fundName": "基金简称（代码）", "fundCode": "基金代码", "actionLabel": "加仓|减仓|做T", "reason": "具体操作理由", "condition": "触发条件或建议金额" } ],
  "watchRisks": [ { "fundName": "基金简称（代码）", "reason": "暂不操作的原因 / 风险提示" } ],
  "portfolioRisks": [ "结论 + 数据依据" ],
  "tOpportunity": { "hasOpportunity": false, "detail": "今日暂无符合条件的做T机会" },
  "operations": [
    { "fundCode": "基金代码", "fundName": "基金简称", "trend": "up|sideways|down|unknown", "evidence": "判断依据", "action": "hold|buy|sell|t|watch", "actionReason": "操作理由", "buyCondition": null, "sellCondition": null, "risk": "主要风险" }
  ]
}
（兼容字段 healthScore / riskScore / rebalanceSuggestion 一律返回 null，不要生成，也不参与任何操作建议。）

用户问题：${data.userQuery || "（无，请给出今日整体操作建议）"}`;
}
function normalizeSummaryStructured(raw, holdings) {
  if (!raw || typeof raw !== "object") return null;
  const byCode = {};
  holdings.forEach((h) => {
    if (h && h.code) byCode[String(h.code)] = h;
  });
  let keyActions = [];
  if (Array.isArray(raw.keyActions)) {
    keyActions = raw.keyActions.filter((k) => k && (k.fundName || k.fundCode || k.fund)).map((k) => {
      const action = normalizeAction(k.action || k.actionLabel || "");
      const code = k.fundCode ? String(k.fundCode) : "";
      const h = code ? byCode[code] : null;
      return {
        fundName: String(k.fundName || k.fund || h && h.name || code || ""),
        fundCode: code,
        action,
        actionLabel: ACTION_LABELS[action] || String(k.actionLabel || k.action || ""),
        reason: String(k.reason || ""),
        condition: k.condition === void 0 || k.condition === null ? "" : String(k.condition)
      };
    });
  }
  if (keyActions.length === 0 && Array.isArray(raw.operations)) {
    raw.operations.forEach((o) => {
      if (!o || !o.fundCode && !o.code) return;
      const action = normalizeAction(o.action);
      if (action !== "buy" && action !== "sell" && action !== "t") return;
      const code = String(o.fundCode || o.code || "");
      const h = byCode[code] || null;
      keyActions.push({
        fundName: String(o.fundName || o.fund || h && h.name || code),
        fundCode: code,
        action,
        actionLabel: ACTION_LABELS[action] || "",
        reason: String(o.actionReason || o.reason || ""),
        condition: String(o.sellCondition || o.buyCondition || "")
      });
    });
  }
  const watchRisks = Array.isArray(raw.watchRisks) ? raw.watchRisks.filter((w) => w && (w.fundName || w.fund)).map((w) => ({ fundName: String(w.fundName || w.fund || ""), reason: String(w.reason || "") })) : [];
  const portfolioRisks = Array.isArray(raw.portfolioRisks) ? raw.portfolioRisks.map((r) => typeof r === "string" ? r : String(r && (r.text || r.risk || r.reason) || "")).filter((r) => r).slice(0, 3) : [];
  let tOpportunity = null;
  if (raw.tOpportunity && typeof raw.tOpportunity === "object") {
    const t = raw.tOpportunity;
    tOpportunity = {
      hasOpportunity: Boolean(t.hasOpportunity === true || t.hasOpportunity === void 0 && t.fund),
      fund: String(t.fund || ""),
      status: String(t.status || ""),
      reducePlan: String(t.reducePlan || ""),
      buybackPlan: String(t.buybackPlan || ""),
      detail: String(t.detail || "")
    };
  } else if (typeof raw.tOpportunity === "string" && raw.tOpportunity.trim()) {
    tOpportunity = { hasOpportunity: false, detail: raw.tOpportunity.trim() };
  }
  const overallStrategy = String(raw.overallStrategy || "").trim();
  if (!overallStrategy && keyActions.length === 0 && watchRisks.length === 0 && portfolioRisks.length === 0 && !tOpportunity) {
    return null;
  }
  return { overallStrategy, keyActions, watchRisks, portfolioRisks, tOpportunity };
}
function normalizeAnalysis(raw, data) {
  const holdings = Array.isArray(data.holdings) ? data.holdings : [];
  const byCode = {};
  holdings.forEach((h) => {
    if (h && h.code) byCode[String(h.code)] = h;
  });
  const ops = Array.isArray(raw && raw.operations) ? raw.operations : [];
  const suggestions = [];
  const seenCodes = /* @__PURE__ */ new Set();
  ops.forEach((o) => {
    if (!o || !o.fundCode && !o.code) return;
    const code = String(o.fundCode || o.code || "");
    const h = byCode[code] || {};
    const action = normalizeAction(o.action);
    seenCodes.add(code);
    suggestions.push({
      // fundName 优先（统一规范要求 AI 回填简称）；回退 AI 原文 fund → 持仓真实名称
      fund: String(o.fundName || o.fund || h.name || code),
      code,
      action,
      actionType: action,
      actionLabel: ACTION_LABELS[action] || String(o.action || "观察"),
      reason: String(o.actionReason || o.reason || ""),
      trend: String(o.trend || ""),
      evidence: String(o.evidence || ""),
      buyCondition: o.buyCondition === void 0 || o.buyCondition === null ? "" : String(o.buyCondition),
      sellCondition: o.sellCondition === void 0 || o.sellCondition === null ? "" : String(o.sellCondition),
      risk: String(o.risk || ""),
      unanalyzed: false,
      targetPct: null
    });
  });
  const unanalyzedCodes = [];
  holdings.forEach((h) => {
    const code = String(h && h.code || "");
    if (!code || seenCodes.has(code)) return;
    unanalyzedCodes.push(code);
    suggestions.push({
      fund: h.name || code,
      code,
      action: "unanalyzed",
      actionType: "unanalyzed",
      actionLabel: "未完成分析",
      reason: "AI 未返回该基金的分析结果，本次不生成操作建议，不得视为持有结论。",
      trend: "",
      evidence: "",
      buyCondition: "",
      sellCondition: "",
      risk: "",
      unanalyzed: true,
      targetPct: null
    });
  });
  return {
    healthScore: null,
    healthText: "",
    healthColor: "",
    deviationText: "",
    riskScore: null,
    summary: raw && raw.summary || "",
    summaryStructured: normalizeSummaryStructured(raw, holdings),
    rebalanceSuggestion: "",
    suggestions,
    unanalyzedCodes,
    incomplete: unanalyzedCodes.length > 0
  };
}
async function analyzeWithPrompt(portfolioData, config, chatImpl) {
  const data = portfolioData;
  const prompt = buildAnalysisPrompt(data);
  const text = await chatImpl(prompt, config);
  let clean = (text || "").trim();
  if (clean.startsWith("```")) {
    clean = clean.replace(/^```[a-zA-Z]*\n/, "").replace(/\n```$/, "");
  }
  clean = clean.trim();
  try {
    return normalizeAnalysis(JSON.parse(clean), data);
  } catch (err) {
    console.error("[analysisPrompt] Failed to parse AI response as JSON:", text, err);
    const fallback = {
      healthScore: null,
      healthText: "",
      healthColor: "",
      deviationText: "",
      riskScore: null,
      summary: `无法解析 AI 返回的 JSON 数据。AI 原始回复: ${(text || "").substring(0, 120)}...`,
      rebalanceSuggestion: "",
      suggestions: []
    };
    return fallback;
  }
}
var ACTION_VERBS, ACTION_LABELS, ROLE_LABEL, UNIFIED_ANALYSIS_INSTRUCTION, COMPACT_ANALYSIS_INSTRUCTION;
var init_analysisPrompt = __esm({
  "src/services/ai/analysisPrompt.ts"() {
    ACTION_VERBS = ["hold", "buy", "sell", "t", "watch"];
    ACTION_LABELS = {
      hold: "继续持有",
      buy: "加仓",
      sell: "减仓",
      t: "做T",
      watch: "观察"
    };
    ROLE_LABEL = {
      core: "核心宽基",
      growth: "成长配置",
      sector: "行业主题",
      defensive: "防御配置",
      diversifier: "分散配置",
      unknown: "未确认"
    };
    UNIFIED_ANALYSIS_INSTRUCTION = `你是一个真正理解这个基金账户"过去发生了什么"的资深投资顾问。请基于本 JSON 中的账户数据（account / strategies / portfolioSummary / holdings）完成分析，并给出结构化结论。

【数据读取规则】
- holdings[] 为当前持仓：amount=市值(元)、cost=成本(元)、profit=盈亏(元)、profitRate=盈亏率(成本口径=盈亏/成本，null=不可用)、todayChange/todayProfit=今日估算；
- performance：return1m/3m/6m/1y=近1/3/6/12月收益(小数比率，-0.0736=-7.36%)、maxDrawdown1y=近1年最大回撤、drawdownFromHigh1y=距近1年高点回撤、volatility20d=近20日波动率、trend=趋势(up/sideways/down/unknown)、dataAsOf=净值日期、historyDays=有效交易日数；
- benchmark：已配置基准的同期收益与相对超额(rel*)；未配置基准的基金严禁默认与沪深300比较；
- allocation：role=基金角色、maxAmount=仓位上限(元，null=无上限)、overlapWarning=重仓重合警示；topHoldings=前十大重仓摘要；overlapDetail=基金间重合明细；
- transactions[]：真实交易点（type: buy=买入/加仓、sell=卖出/减仓；date；amount=金额(元)），最新在前，来自第三方同步差异推导与用户记账；必须消费，严禁编造或忽略交易记录；
- dataWarnings[]：数据质量警告（存在可靠性问题的字段清单），分析时必须考虑；
- null / 空字段=数据缺失，严禁当作0或编造。

【分析纪律（强制）】
1. 对每只基金必须区分三个问题：是否值得继续持有？当前仓位是否合理？今天是否适合卖？长期应退出 ≠ 今天大跌必须割肉；长期值得持有 ≠ 当前仓位过高时不能减仓。
2. 严禁机械化规则：今天涨→卖、今天跌→减、盈利→止盈、亏损→止损、跌多→补、涨多→卖，一律禁止。必须综合【量化表现（趋势/回撤/波动率）、基准相对表现、基金角色与上限、当前仓位、持仓成本、transactions 交易记录、基金间重合度、用户策略、回本目标】再给操作。
3. 禁止仅凭以下单一信息给出买卖建议：当日涨跌幅、单只基金浮亏比例、个别股票重合、连续下跌天数、不完整或未经验证的信息。
4. 必须消费 transactions：识别每只基金最近加仓/减仓的时间、方向与金额并纳入判断（如「近期仍有加仓说明用户在主动投入」）；无交易记录时如实说明，禁止编造交易信号。
5. 数据不足的基金（trend=unknown、historyDays 少、基准未提供、回撤未提供）必须在 evidence 中明确标注「历史数据不足」，可给 watch/hold 结论，不得强行下判断。
6. 禁止只根据当天估值涨跌或重仓股涨跌决定操作。
7. 核心宽基角色与 maxAmount 是有效策略输入：任何针对核心宽基的减仓建议必须论证「为什么需要调整核心配置本身」（如超过上限、组合暴露失衡），不得以持仓重合为理由。
8. 若建议减仓，必须明确说明"为什么减这只、而不是另一只"。
9. 评估理由中的数字必须直接引用 JSON 中的真实数据，严禁编造未提供的数字；某项数据「未提供」时不得假装它存在。
10. 建议做T时必须综合【历史净值走势、近期上涨幅度与回撤、反弹持续性、当前持仓成本与浮亏、transactions 最近交易记录、基金波动特征】判断，不得因近1月上涨就自动建议做T；必须明确区分：短期反弹、中期趋势反转、超跌后的技术性修复、反弹后可能再次回落，四者给出不同结论。

【中文输出规范（强制）】
1. 所有用户可见文字（summary / evidence / actionReason / buyCondition / sellCondition / risk）必须使用简体中文，禁止中英文混杂；枚举字段（action / trend）除外。
2. 提及基金必须写「基金简称（代码）」，如「易方达恒生科技（013309）」，首次出现用全称、后续可用简称；禁止只写代码（如「018147、014002 趋势最差」）。基金名称从 holdings 中读取，严禁自行猜测或改写。
3. 表述必须自然中文，例如写「全部基金中期趋势均偏弱」「当前选择观察，而不是直接减仓」，禁止出现「全部 trend=down」「选择 watch 而非 hold」这类程序化中英混杂。
4. trend 枚举对应中文：up=趋势向好、sideways=震荡、down=趋势偏弱、unknown=数据不足；action 枚举对应中文：hold=持有、watch=观察、buy=加仓、sell=减仓、t=做T。

【summary 必须回答（不限制句数，但五项都要覆盖）】
① 今日整体是否需要操作；② 哪些基金需要重点处理（用「基金简称（代码）」）；③ 哪些基金暂时不动、为什么；④ 当前组合最大的风险；⑤ 是否存在值得执行的做T机会。

【总结结构化输出（强制，前端分区展示，禁止塞成一整段文字）】
除 summary 字符串外，必须同时返回以下结构化字段（各字段独立、禁止把多个模块的内容塞进同一个字段）：
- overallStrategy：今日整体策略，一句话（例：「今日以观望为主，暂停新增买入」「今日没有明确交易机会，暂不操作」）。
- keyActions：今日重点操作列表，只放真正需要执行的操作（加仓/减仓/做T），按重要程度排列；每项含 fundName（基金简称（代码））、fundCode、actionLabel（加仓/减仓/做T）、reason（具体操作理由）、condition（触发条件或建议金额，无则 null）。没有实际操作时给空数组 []（前端将展示「今日暂无明确操作机会」），严禁把持有/观察/暂不操作的基金混入。
- watchRisks：暂不操作但值得特别提醒风险或限制的基金，只列需要提醒的（不重复罗列全部持仓）；每项含 fundName、reason（如「中期趋势偏弱，暂不追加」）；仅作风险提示，不得写成交易建议，严禁与 keyActions 重复。
- portfolioRisks：组合风险，最多 3 条最重要的（行业或市场集中度 / 当前整体仓位与浮亏 / 中期趋势与回撤风险），每条先给结论再给数据依据，引用真实数字。
- tOpportunity：做T机会，单独判断，不得为给建议而强行推荐。有机会时：{"hasOpportunity": true, "fund": "基金简称（代码）", "status": "当前状态", "reducePlan": "建议减仓比例或金额", "buybackPlan": "预计什么条件考虑接回"}；没有符合历史数据条件的机会时必须返回 {"hasOpportunity": false, "detail": "今日暂无符合条件的做T机会"}。

【做T建议的可执行性（强制）】
建议 action=t 时必须明确：是否建议今天执行、减仓触发条件（如「今日盘中估值涨超1.5%」）、预计减仓比例或金额（数据不足时写「比例由您决定」，严禁虚构）、回落到什么条件考虑接回；不满足触发条件时明确写「今日暂不操作，等待条件触发」。

【输出规范（严格 JSON，不要 markdown）】
{
  "summary": "今日总体判断（兼容保留，一句话整体判断）",
  "overallStrategy": "今日整体策略（一句话）",
  "keyActions": [
    { "fundName": "基金简称（代码）", "fundCode": "基金代码", "actionLabel": "加仓|减仓|做T", "reason": "具体操作理由", "condition": "触发条件或建议金额，无则 null" }
  ],
  "watchRisks": [
    { "fundName": "基金简称（代码）", "reason": "暂不操作的原因 / 风险提示" }
  ],
  "portfolioRisks": ["结论 + 数据依据（最多 3 条）"],
  "tOpportunity": { "hasOpportunity": false, "detail": "今日暂无符合条件的做T机会" },
  "operations": [
    {
      "fundCode": "基金代码",
      "fundName": "基金简称（从 holdings 读取）",
      "trend": "up|sideways|down|unknown",
      "evidence": "判断依据（引用真实数据：收益率/回撤/波动率/基准超额/成本/仓位占比/角色上限/transactions 加减仓记录）",
      "action": "hold|buy|sell|t|watch",
      "actionReason": "操作理由（说明为什么是这个动作而不是其他动作）",
      "buyCondition": "可执行买入条件（如「跌破X」或「回落至Y%」），不适用填 null",
      "sellCondition": "可执行卖出条件（如「反弹至X」或「跌破前低」），不适用填 null",
      "risk": "主要风险提示"
    }
  ]
}
- operations 必须覆盖 holdings 中所有基金，每只一条，不得遗漏、不得合并；
- keyActions / watchRisks / portfolioRisks / tOpportunity 为总结结构化字段（规范见上），与 operations 并列返回，缺一不可；
- action 枚举：hold=继续持有、buy=加仓、sell=减仓/退出、t=做T、watch=观察；退出与反弹减仓必须给 sell，不得归为 hold；
- 每只基金必须有独立判断与完整字段，全部中文书写。`;
    COMPACT_ANALYSIS_INSTRUCTION = `你是资深基金投资顾问。基于本 JSON（account/strategies/portfolioSummary/holdings）分析账户过去发生了什么，输出结构化结论。

【数据要点】holdings[]: amount/cost/profit=市值/成本/盈亏(元)，profitRate=盈亏率(成本口径，null=不可用)；performance: return1m/3m/6m/1y(小数比率)、maxDrawdown1y、trend(up/sideways/down/unknown)、dataAsOf=净值日期；benchmark.rel*=相对基准超额，未配置基准严禁默认与沪深300比较；allocation.maxAmount=仓位上限(null=无)；transactions[]=真实交易点(type:buy=买入加仓/sell=卖出减仓、date、amount=金额元，最新在前，来自第三方同步差异推导与用户记账)，必须消费，严禁编造或忽略；dataWarnings[]必须纳入分析；null=数据缺失，严禁当作0。

【纪律】①区分三问：是否值得继续持有/仓位是否合理/今天是否适合卖——长期应退出≠今天必须割肉，长期值得持有≠仓位过高时不能减仓。②严禁机械规则（涨卖跌补、止盈止损）；必须综合【趋势/回撤/波动率、基准相对表现、角色与上限、当前仓位、成本、transactions 加减仓、基金间重合、用户策略、回本目标】。③禁止仅凭单日涨跌、单一浮亏比例、个别股票重合、连跌天数下结论。④必须消费 transactions：识别近期加/减仓时间方向金额；无记录如实说明。⑤数据不足（trend=unknown、historyDays 少、无基准）必须标注「历史数据不足」，只能 watch/hold。⑥核心宽基减仓必须论证为何调整核心配置本身；建议减仓必须说明「为什么减这只而不是那只」。⑦理由必须引用 JSON 真实数字，缺失不得假装存在。⑧做T必须综合【走势、近期涨幅与回撤、反弹持续性、成本与浮亏、波动特征、transactions】，区分短期反弹/趋势反转/超跌修复/反弹再回落四种情形。

【中文输出】用户可见文字全部简体中文；基金写「简称（代码）」；trend 中文：up=趋势向好/sideways=震荡/down=趋势偏弱/unknown=数据不足；action 枚举：hold=持有、buy=加仓、sell=减仓、t=做T、watch=观察。

【summary 五问】①今日整体是否需要操作②哪些基金重点处理③哪些不动为什么④组合最大风险⑤有无做T机会。

【结构化输出（严格 JSON，不要 markdown）】除 summary 外必须返回：overallStrategy=今日策略一句话；keyActions[]（fundName/fundCode/actionLabel:加仓|减仓|做T/reason/condition，无操作给[]，严禁混入持有观察基金）；watchRisks[]（fundName/reason，仅风险提示）；portfolioRisks[]（≤3条，结论+数据依据）；tOpportunity（{hasOpportunity,fund,status,reducePlan,buybackPlan} 或 {hasOpportunity:false,detail:"今日暂无符合条件的做T机会"}）；operations[]（覆盖 holdings 全部基金，每只一条，不得遗漏合并）：{"fundCode","fundName","trend":"up|sideways|down|unknown","evidence","action":"hold|buy|sell|t|watch","actionReason","buyCondition"(不适用null),"sellCondition"(不适用null),"risk"}。退出与反弹减仓必须给 sell，不得归为 hold；全部中文书写。`;
  }
});

// src/services/ai/index.ts
var index_exports = {};
__export(index_exports, {
  ACTION_LABELS: () => ACTION_LABELS,
  ACTION_VERBS: () => ACTION_VERBS,
  COMPACT_ANALYSIS_INSTRUCTION: () => COMPACT_ANALYSIS_INSTRUCTION,
  UNIFIED_ANALYSIS_INSTRUCTION: () => UNIFIED_ANALYSIS_INSTRUCTION,
  analyzePortfolio: () => analyzePortfolio6,
  buildAnalysisPrompt: () => buildAnalysisPrompt,
  buildCompactDataBlocks: () => buildCompactDataBlocks,
  chat: () => chat6,
  normalizeAction: () => normalizeAction,
  normalizeAnalysis: () => normalizeAnalysis,
  toCompactRows: () => toCompactRows
});
module.exports = __toCommonJS(index_exports);

// src/services/ai/openai.ts
async function chat(message, config, onDelta) {
  const baseURL = config.baseURL || "https://api.openai.com/v1";
  const apiKey = config.apiKey || process.env.OPENAI_API_KEY || "";
  if (!apiKey) {
    throw new Error("未配置 OpenAI API Key，请检查环境变量或临时输入");
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 11e4);
  const useStream = typeof onDelta === "function";
  const response = await fetch(`${baseURL}/chat/completions`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Authorization": `Bearer ${apiKey}`
    },
    body: JSON.stringify({
      model: config.model || "gpt-5-mini",
      messages: [
        { role: "user", content: message }
      ],
      temperature: 0.7,
      ...useStream ? { stream: true } : {}
    }),
    signal: controller.signal
  });
  clearTimeout(timer);
  if (!response.ok) {
    const errorData = await response.json().catch(() => ({}));
    const status = response.status;
    const code = errorData?.error?.code || errorData?.error?.type || "";
    const message2 = errorData?.error?.message || `HTTP error! status: ${status}`;
    throw new Error(`[${status}${code ? ` ${code}` : ""}] ${message2}`);
  }
  if (useStream) {
    const contentType = response.headers.get("content-type") || "";
    if (contentType.includes("text/event-stream") && response.body) {
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let aggregated = "";
      let done = false;
      while (!done) {
        const chunk = await reader.read();
        if (chunk.done) break;
        buffer += decoder.decode(chunk.value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() || "";
        for (const rawLine of lines) {
          const line = rawLine.trim();
          if (!line.startsWith("data:")) continue;
          const payload = line.slice(5).trim();
          if (!payload || payload === "[DONE]") continue;
          try {
            const parsed = JSON.parse(payload);
            const delta = parsed?.choices?.[0]?.delta?.content || "";
            if (delta) {
              aggregated += delta;
              onDelta(delta, aggregated);
            }
          } catch (_e) {
          }
        }
      }
      if (aggregated) return aggregated;
      throw new Error("AI 流式响应未返回任何内容");
    }
    const data2 = await response.json();
    const text = data2?.choices?.[0]?.message?.content || "";
    if (text) onDelta(text, text);
    return text;
  }
  const data = await response.json();
  return data?.choices?.[0]?.message?.content || "";
}
async function analyzePortfolio(portfolioData, config, onDelta) {
  const { buildAnalysisPrompt: buildAnalysisPrompt2, normalizeAnalysis: normalizeAnalysis2 } = (init_analysisPrompt(), __toCommonJS(analysisPrompt_exports));
  const data = portfolioData;
  const prompt = buildAnalysisPrompt2(data);
  const text = await chat(prompt, config, onDelta);
  let cleanText = text.trim();
  if (cleanText.startsWith("```")) {
    cleanText = cleanText.replace(/^```[a-zA-Z]*\n/, "").replace(/\n```$/, "");
  }
  cleanText = cleanText.trim();
  try {
    return normalizeAnalysis2(JSON.parse(cleanText), data);
  } catch (err) {
    console.error("Failed to parse AI response as JSON:", text, err);
    return {
      healthScore: null,
      healthText: "",
      healthColor: "",
      deviationText: "",
      riskScore: null,
      summary: `无法解析 AI 返回的 JSON 数据。AI 原始回复: ${text.substring(0, 100)}...`,
      suggestions: []
    };
  }
}

// src/services/ai/index.ts
init_analysisPrompt();

// src/services/ai/deepseek.ts
async function chat2(message, config, onDelta) {
  const mergedConfig = {
    ...config,
    baseURL: config.baseURL || "https://api.deepseek.com/v1",
    apiKey: config.apiKey || process.env.DEEPSEEK_API_KEY || "",
    model: config.model || "deepseek-chat"
  };
  return chat(message, mergedConfig, onDelta);
}
async function analyzePortfolio2(portfolioData, config, onDelta) {
  const mergedConfig = {
    ...config,
    baseURL: config.baseURL || "https://api.deepseek.com/v1",
    apiKey: config.apiKey || process.env.DEEPSEEK_API_KEY || "",
    model: config.model || "deepseek-chat"
  };
  return analyzePortfolio(portfolioData, mergedConfig, onDelta);
}

// src/services/ai/kimi.ts
async function chat3(message, config, onDelta) {
  const apiKey = config.apiKey || process.env.KIMI_API_KEY || process.env.MOONSHOT_API_KEY || "";
  const mergedConfig = {
    ...config,
    baseURL: config.baseURL || "https://api.moonshot.cn/v1",
    apiKey,
    model: config.model || "moonshot-v1-8k"
  };
  return chat(message, mergedConfig, onDelta);
}
async function analyzePortfolio3(portfolioData, config, onDelta) {
  const apiKey = config.apiKey || process.env.KIMI_API_KEY || process.env.MOONSHOT_API_KEY || "";
  const mergedConfig = {
    ...config,
    baseURL: config.baseURL || "https://api.moonshot.cn/v1",
    apiKey,
    model: config.model || "moonshot-v1-8k"
  };
  return analyzePortfolio(portfolioData, mergedConfig, onDelta);
}

// src/services/ai/gemini.ts
async function chat4(message, config, onDelta) {
  const apiKey = config.apiKey || process.env.GEMINI_API_KEY || "";
  const model = config.model || "gemini-2.5-pro";
  if (!apiKey) {
    throw new Error("未配置 Gemini API Key，请检查环境变量或临时输入");
  }
  const isCustomBase = config.baseURL && !config.baseURL.includes("generativelanguage.googleapis.com");
  if (isCustomBase) {
    const mergedConfig = {
      ...config,
      baseURL: config.baseURL,
      apiKey,
      model
    };
    return chat(message, mergedConfig, onDelta);
  }
  const baseUrl = config.baseURL || "https://generativelanguage.googleapis.com";
  const cleanBaseUrl = baseUrl.endsWith("/") ? baseUrl.slice(0, -1) : baseUrl;
  const targetUrl = `${cleanBaseUrl}/v1beta/models/${model}:generateContent?key=${apiKey}`;
  const response = await fetch(targetUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      contents: [
        {
          parts: [
            { text: message }
          ]
        }
      ]
    })
  });
  if (!response.ok) {
    const errText = await response.text();
    throw new Error(`Gemini API Response error (${response.status}): ${errText}`);
  }
  const data = await response.json();
  const textContent = data?.candidates?.[0]?.content?.parts?.[0]?.text;
  if (!textContent) {
    throw new Error("Gemini API 未返回有效的 text 字段，请检查输入或模型");
  }
  return textContent;
}
async function analyzePortfolio4(portfolioData, config, onDelta) {
  const { buildAnalysisPrompt: buildAnalysisPrompt2, normalizeAnalysis: normalizeAnalysis2 } = (init_analysisPrompt(), __toCommonJS(analysisPrompt_exports));
  const data = portfolioData;
  const prompt = buildAnalysisPrompt2(data);
  const text = await chat4(prompt, config, onDelta);
  let cleanText = text.trim();
  if (cleanText.startsWith("```")) {
    cleanText = cleanText.replace(/^```[a-zA-Z]*\n/, "").replace(/\n```$/, "");
  }
  cleanText = cleanText.trim();
  try {
    return normalizeAnalysis2(JSON.parse(cleanText), data);
  } catch (err) {
    console.error("Failed to parse Gemini AI response as JSON:", text, err);
    return {
      healthScore: null,
      healthText: "",
      healthColor: "",
      deviationText: "",
      riskScore: null,
      summary: `无法解析 AI 返回的 JSON 数据。AI 原始回复: ${text.substring(0, 100)}...`,
      suggestions: []
    };
  }
}

// src/services/ai/claude.ts
async function chat5(message, config, onDelta) {
  const apiKey = config.apiKey || process.env.CLAUDE_API_KEY || process.env.ANTHROPIC_API_KEY || "";
  const model = config.model || "claude-3-5-sonnet-latest";
  if (!apiKey) {
    throw new Error("未配置 Claude API Key，请检查环境变量或临时输入");
  }
  const isCustomBase = config.baseURL && !config.baseURL.includes("api.anthropic.com");
  if (isCustomBase) {
    const mergedConfig = {
      ...config,
      baseURL: config.baseURL,
      apiKey,
      model
    };
    return chat(message, mergedConfig, onDelta);
  }
  const baseUrl = config.baseURL || "https://api.anthropic.com";
  const cleanBaseUrl = baseUrl.endsWith("/") ? baseUrl.slice(0, -1) : baseUrl;
  const targetUrl = `${cleanBaseUrl}/v1/messages`;
  const response = await fetch(targetUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": apiKey,
      "anthropic-version": "2023-06-01"
    },
    body: JSON.stringify({
      model,
      max_tokens: 4096,
      messages: [
        { role: "user", content: message }
      ]
    })
  });
  if (!response.ok) {
    const errText = await response.text();
    throw new Error(`Claude API Response error (${response.status}): ${errText}`);
  }
  const data = await response.json();
  const textContent = data?.content?.[0]?.text;
  if (!textContent) {
    throw new Error("Claude API 未返回有效的 text 字段");
  }
  return textContent;
}
async function analyzePortfolio5(portfolioData, config, onDelta) {
  const { buildAnalysisPrompt: buildAnalysisPrompt2, normalizeAnalysis: normalizeAnalysis2 } = (init_analysisPrompt(), __toCommonJS(analysisPrompt_exports));
  const data = portfolioData;
  const prompt = buildAnalysisPrompt2(data);
  const text = await chat5(prompt, config, onDelta);
  let cleanText = text.trim();
  if (cleanText.startsWith("```")) {
    cleanText = cleanText.replace(/^```[a-zA-Z]*\n/, "").replace(/\n```$/, "");
  }
  cleanText = cleanText.trim();
  try {
    return normalizeAnalysis2(JSON.parse(cleanText), data);
  } catch (err) {
    console.error("Failed to parse Claude AI response as JSON:", text, err);
    return {
      healthScore: null,
      healthText: "",
      healthColor: "",
      deviationText: "",
      riskScore: null,
      summary: `无法解析 AI 返回的 JSON 数据。AI 原始回复: ${text.substring(0, 100)}...`,
      suggestions: []
    };
  }
}

// src/services/ai/index.ts
async function chat6(message, config, onDelta) {
  const provider = (config.provider || "OpenAI").toLowerCase();
  switch (provider) {
    case "openai":
      return chat(message, config, onDelta);
    case "deepseek":
      return chat2(message, config, onDelta);
    case "moonshot kimi":
    case "kimi":
      return chat3(message, config, onDelta);
    case "google gemini":
    case "gemini":
      return chat4(message, config, onDelta);
    case "claude":
      return chat5(message, config, onDelta);
    case "自定义 openai compatible":
    case "custom":
      return chat(message, config, onDelta);
    default:
      throw new Error(`未知的 AI 服务商: ${config.provider}`);
  }
}
async function analyzePortfolio6(portfolioData, config, onDelta) {
  const provider = (config.provider || "OpenAI").toLowerCase();
  switch (provider) {
    case "openai":
      return analyzePortfolio(portfolioData, config, onDelta);
    case "deepseek":
      return analyzePortfolio2(portfolioData, config, onDelta);
    case "moonshot kimi":
    case "kimi":
      return analyzePortfolio3(portfolioData, config, onDelta);
    case "google gemini":
    case "gemini":
      return analyzePortfolio4(portfolioData, config, onDelta);
    case "claude":
      return analyzePortfolio5(portfolioData, config, onDelta);
    case "自定义 openai compatible":
    case "custom":
      return analyzePortfolio(portfolioData, config, onDelta);
    default:
      throw new Error(`未知的 AI 服务商: ${config.provider}`);
  }
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  ACTION_LABELS,
  ACTION_VERBS,
  COMPACT_ANALYSIS_INSTRUCTION,
  UNIFIED_ANALYSIS_INSTRUCTION,
  analyzePortfolio,
  buildAnalysisPrompt,
  buildCompactDataBlocks,
  chat,
  normalizeAction,
  normalizeAnalysis,
  toCompactRows
});
