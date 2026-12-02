/**
 * 账户级历史盈亏序列服务（2026-11-20 盈亏分析抽屉）：
 * 按当前持仓 × 每只基金的历史净值日涨跌，还原账户级「日收益金额 / 日收益率 / 累计收益」序列，
 * 供 Web 盈亏分析抽屉的 收益走势 / 收益日历 使用（当日盈亏明细走前端实时估值，不走本服务）。
 *
 * 2026-11-20 二轮增强：
 * - 新增 buildPnlDetail(userId, accountName, from, to)：区间内每只基金的盈亏明细
 *   （日历点击某日/某月/某年时展示）。口径与序列完全一致：
 *   每基金 profit = Σ shares×(nav(d)−prevNav(d))，d ∈ [from,to] 且 prevNav 存在
 *   → 区间明细合计 == 日历/序列对应区间合计（逐日求和口径一致，不会出现两套数）。
 *
 * 口径与限制（必须如实告知用户）：
 * - 份额还原为近似值：shares = 当前持有金额 / 最新官方净值。历史申购/赎回/分红时点差异
 *   不在此还原（无逐日交易流水），因此历史日收益是「假设当前持仓一直持有」的近似口径；
 *   越近的日期越准，当日以官方净值日涨跌为准。
 * - 只用官方净值（fund_nav），绝不把估值冒充历史净值（BLUE-only-official-NV 契约）。
 * - 某基金在某日期缺净值 → 该基金该日不贡献收益/市值（不插值、不冒充 0 涨跌）。
 * - 历史不足 2 个净值点的基金整只剔除并写入 warnings。
 */
const { getHistory } = require('./navService');

/** 默认还原窗口（交易日天数，约 1.5 年），env 可调；上限 1000 防止超大体量 */
const PNL_HISTORY_LIMIT = Math.min(Math.max(Number(process.env.PNL_HISTORY_LIMIT || 400), 20), 1000);

// ── QDII（美股/港股）净值交易日归属（2026-12-02 用户定版）──
// QDII 基金净值日 T 对应境外上一交易日行情，且净值公布在下一国内交易日 → 日历上该笔
// 涨跌应归属到「下一国内交易日」。例：12.1 格 = 国内基金 12.1 净值收益 + 美股科技基金
// 11.27（周五）美股收益（净值日 11.30 的涨跌前移一格）。境外休市（如美国感恩节）当日
// 净值不涨不跌，收益自然为 0，无需额外剔除。
const CN_HOLIDAYS = new Set([
  // 中国大陆休市日（与 Web status-clock.js isTradingDay 同一清单，每年需更新）
  '2026-01-01', '2026-01-02',
  '2026-02-16', '2026-02-17', '2026-02-18', '2026-02-19', '2026-02-20', '2026-02-23', '2026-02-24',
  '2026-04-06',
  '2026-05-01', '2026-05-04', '2026-05-05',
  '2026-06-19',
  '2026-09-25',
  '2026-10-01', '2026-10-02', '2026-10-05', '2026-10-06', '2026-10-07'
]);

function isQdiiFundType(fundType) {
  // QDII-混合偏股 / QDII-普通股票 / 指数型-海外股票（恒生科技等海外指数联接）均按境外交易日归属
  return /QDII|海外/i.test(String(fundType || ''));
}

function isoToUtcDate(iso) {
  const [y, m, d] = String(iso).split('-').map(Number);
  return new Date(Date.UTC(y, (m || 1) - 1, d || 1));
}

/** 严格晚于 iso 的下一个国内交易日（跳过周末与节假日；节假日清单未覆盖的年份仅跳周末） */
function nextTradingDayIso(iso) {
  const d = isoToUtcDate(iso);
  for (;;) {
    d.setUTCDate(d.getUTCDate() + 1);
    const dow = d.getUTCDay();
    if (dow === 0 || dow === 6) continue;
    if (CN_HOLIDAYS.has(d.toISOString().slice(0, 10))) continue;
    return d.toISOString().slice(0, 10);
  }
}

/**
 * 严格早于 iso 的最近一个「已结束」国内交易日（2026-12-02：第三方同步推断买卖点日期）。
 * 周五同步 → 记周四？——不，反向迭代：周六/周日同步 → 周五；周一 → 上周五；
 * 节假日后 → 节前最后一个交易日。周末与节假日自动顺延（与 nextTradingDayIso 同一日历）。
 */
function prevTradingDayIso(iso) {
  const d = isoToUtcDate(iso);
  for (;;) {
    d.setUTCDate(d.getUTCDate() - 1);
    const dow = d.getUTCDay();
    if (dow === 0 || dow === 6) continue;
    if (CN_HOLIDAYS.has(d.toISOString().slice(0, 10))) continue;
    return d.toISOString().slice(0, 10);
  }
}

function shanghaiTodayIso() {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit'
  }).format(new Date());
}

/**
 * QDII 净值点序列按「下一国内交易日」前移归属：
 * - 目标日超过今日（净值日期=今日、今晚才公布）则保持原日期，避免日历出现未来日期；
 * - 目标日与前一归属日冲突时合并净值点（保留最新 nav，两段涨跌合并为一段），
 *   Σ日收益总额严格不变，仅该日粒度合并（该情形仅在当日净值已出时出现，极罕见）。
 */
function shiftQdiiPoints(points) {
  const today = shanghaiTodayIso();
  const out = [];
  for (const p of points) {
    let target = nextTradingDayIso(p.date);
    if (target > today) target = p.date;
    const last = out[out.length - 1];
    if (last && last.date === target) {
      last.nav = p.nav;
    } else {
      out.push({ date: target, nav: p.nav });
    }
  }
  return out;
}

function isSixDigitCode(code) {
  return /^\d{6}$/.test(String(code || ''));
}

/**
 * 加载账户持仓并还原每只基金的份额与净值映射（buildPnlHistory / buildPnlDetail 共用）。
 * @returns {{ found: boolean, perFund: Array, warnings: string[] }}
 */
async function loadFundSeries(userId, accountName, limit) {
  // 惰性 require：与 fund.js analysis-export 同风格，避免顶层循环依赖
  const { loadUserAccounts } = require('./portfolioAnalysisService');
  const accounts = await loadUserAccounts(userId);
  const target = accounts.find(a => a && a.name === accountName);
  if (!target) return { found: false, perFund: [], warnings: [] };

  const funds = (Array.isArray(target.funds) ? target.funds : [])
    .filter(f => f && isSixDigitCode(f.code) && Number(f.amount) > 0);
  const warnings = [];
  if (!funds.length) return { found: true, perFund: [], warnings };

  // QDII/海外基金识别（fund 表 fund_type 含 QDII 或「海外」）：
  // 此类基金净值涨跌归属到下一国内交易日（对应境外上一交易日行情，节假日自动顺延）。
  // 类型表读取失败时按非 QDII 处理（fail-safe，不改变原口径）。
  const qdiiCodes = new Set();
  try {
    const { all } = require('../database/dbAsync');
    const typeRows = await all('SELECT fund_code, fund_type FROM fund');
    for (const r of (typeRows || [])) {
      if (isQdiiFundType(r.fund_type)) qdiiCodes.add(String(r.fund_code));
    }
  } catch (e) { /* 读取失败按非 QDII 处理 */ }
  const hasQdii = funds.some(f => qdiiCodes.has(String(f.code)));

  const perFund = [];
  for (const f of funds) {
    let rows = null;
    try {
      rows = await getHistory(String(f.code), { limit: limit + 1 }); // +1：为窗口首日提供前一日基准
    } catch (e) {
      warnings.push(`${f.name || f.code}: 净值历史读取失败，未纳入还原`);
      continue;
    }
    const points = (Array.isArray(rows) ? rows : [])
      .map(r => ({ date: String(r.date || ''), nav: Number(r.nav) }))
      .filter(p => p.date && Number.isFinite(p.nav) && p.nav > 0);
    if (points.length < 2) {
      warnings.push(`${f.name || f.code}: 官方净值历史不足，未纳入还原`);
      continue;
    }
    // QDII（美股/港股）：净值点日期前移到下一国内交易日（2026-12-02 用户定版，见文件头说明）
    const shiftedPoints = qdiiCodes.has(String(f.code)) ? shiftQdiiPoints(points) : points;
    const lastNav = shiftedPoints[shiftedPoints.length - 1].nav;
    const shares = Number(f.amount) / lastNav; // 近似份额还原（口径见文件头注释）
    // 成本锚点（2026-12-01）：建仓净值 navP = cost / shares（= cost×lastNav/amount）。
    // 有锚点的基金，绝对累计 cumAbs(t) = shares×(nav(t) − navP) = 市值(t) − 成本，
    // 终点 = Σ(市值−成本) == 首页「累计收益」（成本口径），两端数字完全统一。
    const costDirect = Number(f.cost);
    const costBasis = Number(f.costBasis);
    const cost = Number.isFinite(costDirect) && costDirect > 0 ? costDirect
      : (Number.isFinite(costBasis) && costBasis > 0 ? costBasis : null);
    const navP = cost !== null ? cost / shares : null;
    const navMap = new Map(shiftedPoints.map(p => [p.date, p.nav]));
    // 每个日期的前一个净值点（严格早于该日期；缺日不插值，取最近一个更早点）
    const prevMap = new Map();
    let prevNav = null;
    for (const p of shiftedPoints) {
      prevMap.set(p.date, prevNav);
      prevNav = p.nav;
    }
    perFund.push({ code: String(f.code), name: String(f.name || f.code), shares, navMap, prevMap, points: shiftedPoints, cost, navP });
  }
  if (hasQdii) {
    warnings.push('QDII/海外基金（美股、港股）的净值涨跌已归属到下一国内交易日（对应境外上一交易日行情，境外节假日休市当日收益为 0、自动顺延）');
  }
  return { found: true, perFund, warnings };
}

/**
 * @param {number} userId
 * @param {string} accountName 精确账户名（与 loadUserAccounts 输出一致）
 * @param {number} [days] 还原窗口（交易日），默认 PNL_HISTORY_LIMIT
 * @returns {null | {
 *   account: string, firstDate: string, lastDate: string,
 *   base: number, costTotal: number, costAnchored: boolean,
 *   series: Array<{date, profit, value, rate, cum, cumRate, cumAbs, cumAbsRate}>,
 *   warnings: string[]
 * }} 账户不存在返回 null
 */
async function buildPnlHistory(userId, accountName, days) {
  const limit = Math.min(Math.max(Number(days) || PNL_HISTORY_LIMIT, 20), 1000);
  const { found, perFund, warnings } = await loadFundSeries(userId, accountName, limit);
  if (!found) return null;

  if (!perFund.length) {
    return {
      account: accountName,
      firstDate: null, lastDate: null, base: 0, series: [],
      warnings: warnings.length ? warnings : ['当前账户无有效持仓（需 6 位基金代码且持有金额 > 0）']
    };
  }

  const dateSet = new Set();
  for (const f of perFund) for (const p of f.points) dateSet.add(p.date);
  const dates = Array.from(dateSet).sort();
  // 期初市值：每只基金「首个可算日」的前一日市值之和（累计收益率分母）
  let base = 0;
  // 成本锚定（2026-12-01）：costTotal = Σ成本；cumStart = 绝对累计曲线的起点水平
  // （= Σ shares×(firstPrevNav − navP)，即窗口首日前的存量盈亏，相对成本）。
  // cumAbs(t) = cumStart + Σ profit(≤t)，终点 = Σ(市值−成本) == 首页累计收益。
  let costTotal = 0;
  let cumStart = 0;
  let anchoredFunds = 0;
  for (const f of perFund) {
    let firstPrev = null;
    for (const p of f.points) {
      const prevNav = f.prevMap.get(p.date);
      if (prevNav !== null && prevNav !== undefined) { firstPrev = prevNav; break; }
    }
    if (firstPrev !== null) base += f.shares * firstPrev;
    if (f.navP !== null && firstPrev !== null) {
      costTotal += f.cost;
      cumStart += f.shares * (firstPrev - f.navP);
      anchoredFunds += 1;
    }
  }
  const costAnchored = perFund.length > 0 && anchoredFunds === perFund.length && costTotal > 0;
  const round2 = n => { const v = Math.round(n * 100) / 100; return v === 0 ? 0 : v; }; // 归一化 -0
  const round6 = n => { const v = Math.round(n * 1e6) / 1e6; return v === 0 ? 0 : v; };
  const series = [];
  let cum = 0;
  let prevValue = null; // 上一有数据日期的市值（日收益率分母）
  for (const date of dates) {
    let value = 0;
    let profit = 0;
    let hasData = false;
    for (const f of perFund) {
      const nav = f.navMap.get(date);
      if (nav === undefined) continue;
      value += f.shares * nav;
      const prevNav = f.prevMap.get(date);
      if (prevNav !== null && prevNav !== undefined) {
        profit += f.shares * (nav - prevNav);
        hasData = true;
      }
    }
    if (!hasData) continue; // 该日期无任何基金可算日收益（只有孤立净值点）→ 跳过
    cum += profit;
    // 绝对累计（成本口径）：cumAbs(t) = cumStart + Σ profit(≤t) = Σ(市值(t) − 成本)
    const cumAbs = cumStart + cum;
    // 日收益率分母：首选上一有数据日期市值；首日（prevValue=null）用期初市值 base 兜底
    const denom = (prevValue !== null && prevValue > 0) ? prevValue : (base > 0 ? base : null);
    const rate = denom ? profit / denom : null;
    const cumRate = base > 0 ? cum / base : null;
    series.push({
      date,
      profit: round2(profit),
      value: round2(value),
      rate: rate === null ? null : round6(rate),
      cum: round2(cum),
      cumRate: cumRate === null ? null : round6(cumRate),
      // 成本锚定绝对累计（「全部」期间收益与首页累计收益同口径）
      cumAbs: round2(cumAbs),
      cumAbsRate: costTotal > 0 ? round6(cumAbs / costTotal) : null
    });
    prevValue = value;
  }

  if (warnings.length) warnings.push('历史日收益按「当前持仓 × 官方净值日涨跌」近似还原，不含历史申购/赎回时点差异');
  if (costAnchored) {
    warnings.push('「全部」为自建仓累计收益（成本口径 = 市值−成本），与首页累计收益一致；本周/本月/今年为还原窗口内的净值涨跌收益');
  } else if (perFund.length) {
    warnings.push('部分持仓缺少成本，累计收益未完全锚定成本口径');
  }
  const first = series.length ? series[0] : null;
  const last = series.length ? series[series.length - 1] : null;
  return {
    account: accountName,
    firstDate: first ? first.date : null,
    lastDate: last ? last.date : null,
    base: round2(base),
    costTotal: round2(costTotal),
    costAnchored,
    series,
    warnings
  };
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * 区间盈亏明细（日历点击 某日 / 某月 / 某年 → 每只基金的盈亏拆分）。
 * 口径与 buildPnlHistory 完全一致：逐日累加 shares×(nav−prevNav)，
 * 保证「明细合计 == 日历对应区间数值」。
 * @returns {null | { account, from, to, total, rateBase, items: Array<{code,name,profit,rate}> , warnings }}
 */
async function buildPnlDetail(userId, accountName, from, to) {
  if (!DATE_RE.test(String(from || '')) || !DATE_RE.test(String(to || ''))) {
    const err = new Error('日期格式非法（需 YYYY-MM-DD）');
    err.code = 'BAD_DATE';
    throw err;
  }
  if (String(from) > String(to)) {
    const err = new Error('区间起止颠倒');
    err.code = 'BAD_RANGE';
    throw err;
  }
  const { found, perFund, warnings } = await loadFundSeries(userId, accountName, PNL_HISTORY_LIMIT);
  if (!found) return null;

  const round2 = n => { const v = Math.round(n * 100) / 100; return v === 0 ? 0 : v; };
  const round6 = n => { const v = Math.round(n * 1e6) / 1e6; return v === 0 ? 0 : v; };
  const items = [];
  let total = 0;
  let rateBaseSum = 0; // 区间收益率分母 ≈ 各基金区间首日的前一日市值之和
  for (const f of perFund) {
    let profit = 0;
    let rateBase = null; // 该基金区间内首个可算日的前一日市值
    for (const p of f.points) {
      if (p.date < from || p.date > to) continue;
      const prevNav = f.prevMap.get(p.date);
      if (prevNav === null || prevNav === undefined) continue;
      profit += f.shares * (p.nav - prevNav);
      if (rateBase === null) rateBase = f.shares * prevNav;
    }
    if (rateBase === null) continue; // 区间内无可算日 → 该基金不出现
    total += profit;
    rateBaseSum += rateBase;
    items.push({
      code: f.code,
      name: f.name,
      profit: round2(profit),
      rate: rateBase > 0 ? round6(profit / rateBase) : null
    });
  }
  items.sort((a, b) => b.profit - a.profit);
  return {
    account: accountName,
    from,
    to,
    total: round2(total),
    rate: rateBaseSum > 0 ? round6(total / rateBaseSum) : null,
    items,
    warnings
  };
}

module.exports = { buildPnlHistory, buildPnlDetail, PNL_HISTORY_LIMIT, nextTradingDayIso, prevTradingDayIso, shiftQdiiPoints, isQdiiFundType };
