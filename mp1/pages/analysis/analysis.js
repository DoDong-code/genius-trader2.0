// pages/analysis/analysis.js
import { http } from '../../utils/request.js';
import { pct } from '../../utils/format.js';
import { isTradingDay } from '../../utils/tradingDay.js';
const app = getApp();

Page({
  data: {
    activeAccountName: '',
    allocations: [],
    strategy: [],
    closedPositions: [],

    // Custom Topbar heights
    statusBarHeight: 20,
    navBarHeight: 44,

    // AI configurations for display
    aiModelName: '',
    aiAnalysisTime: '',

    // Q&A properties
    userQuery: '',
    lastUserQuery: '',
    isLoading: false,
    loadingText: '',
    aiAnswer: '',
    aiSummary: '',
    // 结构化 AI 总结（2026-12-01 可读性优化）：五模块分区渲染；null 时回退整段 aiSummary 文本
    summaryStructured: null,

    // Decision report metrics
    report: null,
    hasAi: false,

    // 思考过程（合并面板 2026-12-01 三轮：思考步骤 + 诊断进度 + AI 流式输出，可折叠可关闭）
    thinkingSteps: [],
    thinkingExpanded: false,
    panelClosed: false, // 用户点 × 关闭面板；新诊断开始自动恢复
    strategyExpanded: false, // 今日整体策略：默认折叠，点击头部展开

    // 诊断真实进度面板（2026-12-01）：步骤状态来自服务端真实任务节点，
    // 仅诊断请求飞行期间轮询（结束/失败/离开页面即停），禁止假进度与模板化思考文案
    progressActive: false,
    progressSteps: [],
    progressDone: 0,
    progressTotal: 6,
    progressPct: 0,
    progressElapsed: 0,
    progressStatus: 'running', // running | success | failed

    // 当前展开详情的持仓（默认收起：只展示简要判断，点击展开历史依据/操作条件/风险）
    expandedCode: ''
  },

  onLoad() {
    this.setData({
      statusBarHeight: app.globalData.statusBarHeight,
      navBarHeight: app.globalData.navBarHeight
    });
  },

  onShow() {
    // 实验功能关闭时「分析」tab 隐藏，若用户仍停留在此页则跳回总览
    if (!wx.getStorageSync('experimentalMode')) {
      wx.switchTab({ url: '/pages/index/index' });
      return;
    }
    if (typeof this.getTabBar === 'function' && this.getTabBar()) {
      this.getTabBar().highlight('/pages/analysis/analysis');
    }
    this.refreshData();
  },

  onPullDownRefresh() {
    this.refreshData();
    setTimeout(() => {
      wx.stopPullDownRefresh();
      wx.showToast({ title: '诊断更新成功', icon: 'success' });
    }, 800);
  },

  // 离开页面即停止进度轮询与耗时计时（诊断请求本身由服务端继续执行，结果照常落缓存）
  onUnload() {
    this.stopProgressPolling();
  },

  onHide() {
    this.stopProgressPolling();
  },

  refreshData() {
    const activeAccountName = app.globalData.activeAccountName;
    const account = app.getActiveAccount();
    
    // Calculate the complete decision report combining local calculations and cached AI suggestions
    const report = this.buildDecisionReport(account);

    // Retrieve AI configurations and details
    const isLocalEngine = wx.getStorageSync('ai_engine') === 'local';
    let aiAnalysisTime = '';
    let aiModelName = '';
    if (isLocalEngine) {
      aiModelName = '本地规则引擎';
      aiAnalysisTime = '实时计算';
    } else {
      aiAnalysisTime = wx.getStorageSync('LAST_AI_ANALYSIS_TIME_' + activeAccountName) || '';
      aiModelName = wx.getStorageSync('LAST_AI_ANALYSIS_MODEL_' + activeAccountName) || '';
    }
    const lastUserQuery = wx.getStorageSync('LAST_USER_QUERY_' + activeAccountName) || '';
    const aiAnswer = wx.getStorageSync('LAST_AI_ANSWER_' + activeAccountName) || '';

    this.setData({
      activeAccountName,
      allocations: report.allocations,
      strategy: report.strategyList,
      closedPositions: report.closedPositions,
      report,
      hasAi: report.hasAi,
      aiSummary: report.summary || '',
      summaryStructured: report.summaryStructured || null,
      aiAnalysisTime,
      aiModelName,
      lastUserQuery,
      aiAnswer
    });
  },

  // ─────────────────────────────────────────────
  // local analysis engine helpers (parity with app-refactor.js)
  // ─────────────────────────────────────────────

  sectorNameOf(f) {
    const FUND_SECTORS_BY_CODE = {
      '014002': '全球智能科技', '022184': '全球科技', '002771': '灵活配置',
      '002207': '黄金矿业', '019633': '半导体设备', '007339': '沪深300',
      '004253': '黄金', '013309': '恒生科技', '010827': '产业趋势',
      '025422': '数字经济', '014847': '债券', '008173': '债券',
      '020741': '债券', '015736': '纯债', '380006': '纯债',
      '004103': '债券', '009690': '灵活配置', '000001': '混合', '008702': '基金'
    };
    return (f && (FUND_SECTORS_BY_CODE[f.code] || f.sector || f.category)) || '其他';
  },

  assetClassOf(f) {
    const sector = this.sectorNameOf(f);
    const ASSET_CLASS_BY_SECTOR = {
      '半导体设备': '权益类', '产业趋势': '权益类', '数字经济': '权益类',
      '灵活配置': '权益类', '混合': '权益类', '沪深300': '权益类',
      '黄金': '黄金类', '黄金矿业': '黄金类',
      '债券': '债券类', '纯债': '债券类',
      '全球科技': '海外类', '全球智能科技': '海外类', '恒生科技': '海外类'
    };
    if (ASSET_CLASS_BY_SECTOR[sector]) return ASSET_CLASS_BY_SECTOR[sector];
    const raw = (f && f.category) || '';
    if (['权益类', '黄金类', '债券类', '海外类'].includes(raw)) return raw;
    const name = (f && f.name) || '';
    if (/黄金|贵金属|金矿/.test(name)) return '黄金类';
    if (/债|货币/.test(name)) return '债券类';
    if (/全球|海外|恒生|纳指|标普|QDII|美股/.test(name)) return '海外类';
    return '其他';
  },

  effectiveFundsOf(account) {
    if (!account) return [];
    const own = Array.isArray(account.funds) ? account.funds : [];
    if (!Array.isArray(account.children) || account.children.length === 0) return own;
    const all = own.slice();
    account.children.forEach(childName => {
      const child = app.globalData.accounts[childName];
      if (child && Array.isArray(child.funds)) {
        child.funds.forEach(f => all.push({ ...f, subAccount: child.name }));
      }
    });
    return all;
  },

  buildCategoryTargets(strategyList) {
    const t = { '权益类': 35, '黄金类': 20, '债券类': 25, '海外类': 20, '其他': 10 };
    (strategyList || []).forEach(st => {
      ['权益类', '黄金类', '债券类', '海外类', '其他'].forEach(k => {
        const m = st.match(new RegExp(k + '[^0-9%]*(\\d+)\\s*%'));
        if (m) t[k] = parseFloat(m[1]);
      });
    });
    return t;
  },

  buildAdviceText(diffPct, rules) {
    if (diffPct > 4) {
      let adviceText = '分批止盈 / 适当减仓';
      if (rules.recovery) adviceText = `止盈回本 (目标:¥${rules.recovery})`;
      else if (rules.targetReturn) adviceText = `目标止盈 (门槛:${rules.targetReturn})`;
      return { adviceText, adviceColor: '#ff9500', adviceBg: 'rgba(255, 149, 0, 0.08)' };
    }
    if (diffPct < -4) {
      if (rules.suspendedBuy) return { adviceText: '暂停申购 / 观望', adviceColor: '#86868b', adviceBg: 'rgba(134, 134, 139, 0.08)' };
      let adviceText = '分批低吸 / 逢低定投';
      if (rules.fixedInvest) adviceText = `低吸定投 (¥${rules.fixedInvest}/期)`;
      else if (rules.limit) adviceText = `限额定投 (单次:¥${rules.limit})`;
      return { adviceText, adviceColor: '#e62c3b', adviceBg: 'rgba(230, 44, 59, 0.08)' };
    }
    let adviceText = '持有待涨 / 观望';
    if (rules.fixedInvest && !rules.suspendedBuy) adviceText = `策略观望 (定投:¥${rules.fixedInvest})`;
    return { adviceText, adviceColor: '#1764ff', adviceBg: 'rgba(22, 100, 255, 0.08)' };
  },

  loadCachedAiResult(account) {
    const accountName = account.name || '默认账户';
    // 仅按账户隔离读取，禁止回退全局键 —— 避免未分析账户串显其他账户的 AI 结论（对齐 MIG-002）
    const str = wx.getStorageSync('LAST_AI_ANALYSIS_' + accountName);
    if (!str) return null;
    try {
      return typeof str === 'string' ? JSON.parse(str) : str;
    } catch (e) {
      return null;
    }
  },

  // P3.18：本地评估理由 —— 基于实际数据动态生成（与网页端 buildLocalAdviceReason 同构）
  buildLocalAdviceReason(f, ctx) {
    const diffPct = ctx && ctx.diffPct;
    const currentPct = ctx && ctx.currentPct;
    const todayRate = ctx && ctx.todayRate;
    const adviceText = ctx && ctx.adviceText;
    const cat = ctx && ctx.cat;
    const parts = [];
    if (Number.isFinite(todayRate)) {
      const dir = todayRate >= 0 ? '上涨' : '下跌';
      parts.push(`今日${dir} ${Math.abs(todayRate).toFixed(2)}%`);
    } else if (Number.isFinite(Number(f.holdingProfit))) {
      const hp = Number(f.holdingProfit);
      parts.push(`当前持有${hp >= 0 ? '盈利' : '亏损'} ¥${Math.abs(Math.round(hp)).toLocaleString('zh-CN')}`);
    } else if (Number.isFinite(Number(f.amount))) {
      parts.push(`当前持仓 ¥${Math.round(Number(f.amount)).toLocaleString('zh-CN')}`);
    }
    if (cat && cat !== '其他') {
      parts.push(`所属${cat}板块${todayRate < 0 ? '走弱' : '表现尚可'}`);
    }
    if (Number.isFinite(currentPct)) {
      parts.push(`持仓占比 ${currentPct.toFixed(1)}%`);
    }
    if (Number.isFinite(diffPct)) {
      if (diffPct > 1) parts.push(`高于目标配比 ${diffPct.toFixed(1)}%`);
      else if (diffPct < -1) parts.push(`低于目标配比 ${Math.abs(diffPct).toFixed(1)}%`);
      else parts.push('与目标配比基本一致');
    }
    let conclusion = '维持持有观察';
    if (/加仓|买入|低吸|定投|加$/.test(adviceText || '')) conclusion = '处于配置窗口，可逢低分批介入';
    else if (/减仓|止盈|卖出|赎回|减$/.test(adviceText || '')) conclusion = '按纪律适度减仓、控制集中度';
    parts.push(`建议${conclusion}`);
    return parts.join('，');
  },

  parseStrategyDetails(f, list) {
    const matched = [];
    const rules = {
      limit: null,
      recovery: null,
      targetReturn: null,
      fixedInvest: null,
      suspendedBuy: false
    };

    list.forEach(st => {
      let isMatch = false;
      if (st.includes(f.code)) {
        isMatch = true;
      } else {
        const brands = ["富国", "易方达", "华夏", "汇添富", "兴全", "景顺", "天弘", "交银", "广发", "中欧", "万家", "招商", "博时", "南方", "嘉实", "华安", "工银", "建信", "农银"];
        for (const b of brands) {
          if (f.name.includes(b) && st.includes(b)) {
            isMatch = true;
            break;
          }
        }
      }

      if (!isMatch) {
        const cleanName = f.name.replace(/(基金|混合|指数|股票|债券|A|C|LOF|ETF|联接)/g, '');
        if (cleanName.length >= 2) {
          for (let i = 0; i <= cleanName.length - 2; i++) {
            const slice = cleanName.substring(i, i + 2);
            if (st.includes(slice)) {
              isMatch = true;
              break;
            }
          }
        }
      }

      if (isMatch) {
        matched.push(st);
        const limitMatch = st.match(/限额\s*(\d+)/);
        if (limitMatch) rules.limit = parseInt(limitMatch[1], 10);

        const recoveryMatch = st.match(/回本\s*(\d+)/);
        if (recoveryMatch) rules.recovery = parseInt(recoveryMatch[1], 10);

        const fixedMatch = st.match(/定投\s*(\d+)/);
        if (fixedMatch) rules.fixedInvest = parseInt(fixedMatch[1], 10);

        const targetProfitMatch = st.match(/止盈\s*(\d+%?)/);
        if (targetProfitMatch) rules.targetReturn = targetProfitMatch[1];

        if (st.includes("暂停申购") || st.includes("暂停买入") || st.includes("只允许卖出") || st.includes("只允许卖") || st.includes("禁止买入") || st.includes("禁止申购") || st.includes("暂停买")) {
          rules.suspendedBuy = true;
        }
      }
    });

    return { matched, rules };
  },

  // 统一动作分类（与 AI 标准枚举 hold/buy/sell/t/watch 对齐，2026-12-01 统一分析规范）：
  // 优先使用 AI 归一化输出的 actionType；旧缓存（中文词表）走文本正则兜底。
  // 修复：做T 不得归为持有；退出/反弹减仓/清仓 必须归为 sell；观察/观望 归为 watch。
  // 否定表达（「暂不补仓」「不建议买入」「暂停申购」等）剥离后不得误判为加仓。
  classifyActionText(text) {
    const s = String(text || '');
    if (/做T/i.test(s)) return 't';
    // 先剥离否定表达（否定词 + 后续动作短语），防止误判为 buy/sell
    const negationFree = s.replace(/(暂不|不建议|不宜|不适宜|无需|无须|不必|暂停|停止|避免|禁止|勿|慎重考虑|谨慎)[^，。；、\s]{0,6}/g, '');
    if (/(加|低吸|买|定投)/.test(negationFree)) return 'buy';
    if (/(减|止盈|卖|赎|退出|清仓)/.test(negationFree)) return 'sell';
    if (/(观望|观察)/.test(negationFree)) return 'watch';
    return 'hold';
  },

  // 动作枚举 → 展示配色（涨红跌绿做T橙，未完成分析灰）
  actionStyleOf(actionType) {
    switch (actionType) {
      case 'buy': return { color: '#e62c3b', bg: 'rgba(230, 44, 59, 0.08)' };
      case 'sell':
      case 't': return { color: '#ff9500', bg: 'rgba(255, 149, 0, 0.08)' };
      case 'unanalyzed': return { color: '#86868b', bg: 'rgba(134, 134, 139, 0.08)' };
      default: return { color: '#1764ff', bg: 'rgba(22, 100, 255, 0.08)' };
    }
  },

  // 趋势枚举 → 中文（unknown=数据不足，如实标注）
  trendLabelOf(trend) {
    const map = { up: '上升趋势', sideways: '横盘震荡', down: '下降趋势', unknown: '数据不足' };
    return map[trend] || '';
  },

  buildDecisionReport(a) {
    const funds = this.effectiveFundsOf(a);
    const strategyList = a.strategy || [];
    const closedPositions = (a.closedPositions || []).map(cp => ({
      ...cp,
      reasonStr: Array.isArray(cp.reason) ? cp.reason.join('、') : (cp.reason || '调仓清算'),
      amountStr: (cp.amount !== undefined && cp.amount !== null && cp.amount !== '')
        ? `¥${Math.round(Number(cp.amount)).toLocaleString('zh-CN')}` : ''
    }));
    const totalAssets = funds.reduce((x, f) => x + (Number(f.amount) || 0), 0);

    const categoryTotals = {};
    funds.forEach(f => {
      const cat = this.assetClassOf(f);
      categoryTotals[cat] = (categoryTotals[cat] || 0) + (Number(f.amount) || 0);
    });

    const colorMap = {
      '权益类': '#e62c3b',
      '黄金类': '#ffd60a',
      '债券类': '#30d158',
      '海外类': '#1764ff',
      '其他': '#bf5af2'
    };

    const allocations = Object.keys(categoryTotals).map(cat => {
      const amt = categoryTotals[cat];
      // 二次验收修复：局部变量不能用 pct（遮蔽 import 的 pct 格式化函数 → 页面崩溃空白）
      const pctVal = totalAssets > 0 ? (amt / totalAssets) * 100 : 0;
      return {
        category: cat,
        amount: amt,
        amountStr: `¥${Math.round(amt).toLocaleString('zh-CN')}`,
        pct: pctVal,
        pctStr: pct(pctVal / 100, false),
        color: colorMap[cat] || colorMap['其他']
      };
    }).sort((x, y) => y.amount - x.amount);

    const categoryTargets = this.buildCategoryTargets(strategyList);
    const activeCategories = new Set(funds.map(f => this.assetClassOf(f)));
    let activeTargetsSum = 0;
    activeCategories.forEach(cat => { activeTargetsSum += categoryTargets[cat] !== undefined ? categoryTargets[cat] : 10; });

    // P3.18 修复：本地引擎模式不读取任何 AI 缓存（避免历史 AI 胡编理由继续显示）
    const aiResult = wx.getStorageSync('ai_engine') === 'local' ? null : this.loadCachedAiResult(a);
    // 健康度/风险评分/组合配比建议已取消生成（需求：删除无用组合评分，仅保留字段为 null 以兼容）
    // summary 仍以 AI 返回为准；保留轻量幻觉兜底，防止 AI 声称"无持仓"
    const hasActualHoldings = funds.length > 0;
    const aiDeviationText = (aiResult && aiResult.deviationText) || '';
    const isAiDelusional = hasActualHoldings &&
      /为空|无持仓|空白|无任何持仓|暂无.*数据|无法判断/.test(aiDeviationText);

    // 兼容字段（固定为 null / 空，不参与任何判断与展示）
    const healthScore = null;
    const healthText = '';
    const healthColor = '';
    const deviationText = '';
    const riskScore = null;
    const riskLevel = '';
    const rebalanceSuggestion = '';

    const rows = funds.map(f => {
      const cat = this.sectorNameOf(f);
      const classCat = this.assetClassOf(f);
      const countInCat = funds.filter(x => this.assetClassOf(x) === classCat).length;
      const targetCategoryPct = categoryTargets[classCat] !== undefined ? categoryTargets[classCat] : (categoryTargets['其他'] || 10);
      const normalizedCategoryTarget = activeTargetsSum > 0 ? (targetCategoryPct / activeTargetsSum) * 100 : targetCategoryPct;
      const targetPct = countInCat > 0 ? (normalizedCategoryTarget / countInCat) : 0;
      const currentPct = totalAssets > 0 ? ((Number(f.amount) || 0) / totalAssets) * 100 : 0;
      const diffPct = currentPct - targetPct;
      const { rules: parsedRules } = this.parseStrategyDetails(f, strategyList);

      let aiSugg = null;
      if (aiResult && aiResult.suggestions) {
        aiSugg = aiResult.suggestions.find(s =>
          (s.code && String(s.code) === String(f.code)) ||
          (s.fund && (s.fund.includes(f.name) || f.name.includes(s.fund)))
        ) || null;
      }

      let adviceText, adviceColor, adviceBg, adviceReason;
      let actionType;
      // 结构化分析字段（统一分析规范：历史依据 / 买入条件 / 卖出条件 / 风险）
      let evidence = '', buyCondition = '', sellCondition = '', risk = '', trendMark = '';
      let aiUnanalyzed = false;
      if (aiSugg) {
        aiUnanalyzed = Boolean(aiSugg.unanalyzed) || String(aiSugg.action || '') === 'unanalyzed';
        // 优先标准枚举 actionType（normalizeAnalysis 归一化输出），旧缓存走中文正则兜底
        actionType = aiUnanalyzed
          ? 'unanalyzed'
          : (aiSugg.actionType || this.classifyActionText(aiSugg.actionLabel || aiSugg.action));
        adviceText = aiUnanalyzed
          ? '未完成分析'
          : String(aiSugg.actionLabel || aiSugg.action || '').trim();
        adviceReason = String(aiSugg.reason || '').trim()
          || (aiUnanalyzed ? 'AI 未返回该基金的分析结果。' : '由 AI 结合组合配置与当前估值给出的操作建议。');
        evidence = String(aiSugg.evidence || '');
        buyCondition = String(aiSugg.buyCondition || '');
        sellCondition = String(aiSugg.sellCondition || '');
        risk = String(aiSugg.risk || '');
        trendMark = this.trendLabelOf(aiSugg.trend);
        const style = this.actionStyleOf(actionType);
        adviceColor = style.color;
        adviceBg = style.bg;
      } else {
        const fb = this.buildAdviceText(diffPct, parsedRules);
        adviceText = fb.adviceText;
        adviceColor = fb.adviceColor;
        adviceBg = fb.adviceBg;
        // P3.18：本地评估理由基于实际数据动态生成（不再统一固定文案）
        adviceReason = this.buildLocalAdviceReason(f, {
          diffPct,
          currentPct,
          todayRate: Number(f.today || 0) * 100,
          adviceText,
          cat
        });
        actionType = this.classifyActionText(adviceText);
      }

      const todayRate = Number(f.today || 0) * 100;
      const todayAmount = Number(f.amount || 0) * Number(f.today || 0);

      return {
        code: f.code,
        name: f.name,
        cat,
        amount: Number(f.amount) || 0,
        amountStr: `¥${Math.round(f.amount).toLocaleString('zh-CN')}`,
        currentPct,
        currentPctStr: pct(currentPct / 100, false),
        todayRate: todayRate.toFixed(2),
        isTodayPositive: todayRate >= 0,
        todayAmountStr: (todayRate >= 0 ? '+' : '') + todayAmount.toFixed(2),
        adviceText,
        adviceColor,
        adviceBg,
        adviceReason,
        actionType,
        aiUnanalyzed,
        trendMark,
        evidence,
        buyCondition,
        sellCondition,
        risk,
        hasDetail: Boolean(trendMark || evidence || buyCondition || sellCondition || risk || aiUnanalyzed)
      };
    });

    // 展示规则（既定产品需求，2026-12-01 恢复）：只展示有实际操作建议的基金（buy/sell/t）；
    // 持有、观察、未完成分析的基金不进入今日操作列表；无操作建议时显示空态。
    // displayRows 保留供数据消费（导出/调试），页面展示只取 actionRows。
    const ACTION_ORDER = { buy: 0, sell: 0, t: 0, watch: 1, hold: 1, unanalyzed: 2 };
    const displayRows = rows.slice().sort((x, y) =>
      (ACTION_ORDER[x.actionType] !== undefined ? ACTION_ORDER[x.actionType] : 1)
      - (ACTION_ORDER[y.actionType] !== undefined ? ACTION_ORDER[y.actionType] : 1));

    return {
      funds,
      strategyList,
      closedPositions,
      allocations,
      totalAssets,
      healthScore,
      healthText,
      healthColor,
      deviationText,
      riskScore,
      riskLevel,
      rebalanceSuggestion,
      hasAi: Boolean(aiResult),
      summary: aiResult && aiResult.summary ? aiResult.summary : null,
      // 结构化 summary（normalizeAnalysis 输出，随 LAST_AI_ANALYSIS_ 缓存透传；旧缓存为 null）
      summaryStructured: (aiResult && aiResult.summaryStructured) || null,
      rows,
      displayRows,
      actionRows: rows.filter(r => r.actionType === 'buy' || r.actionType === 'sell' || r.actionType === 't'),
      aiResult
    };
  },

  // 展开 / 收起单只持仓的分析详情（历史依据、操作条件、风险）
  onToggleAdviceDetail(e) {
    const code = String((e && e.currentTarget && e.currentTarget.dataset.code) || '');
    this.setData({ expandedCode: this.data.expandedCode === code ? '' : code });
  },

  // ─────────────────────────────────────────────
  // Interactive handlers (trading commands parsing & AI chat/diagnostics)
  // ─────────────────────────────────────────────

  matchesFundQuery(f, query) {
    if (!f || !f.name || !query) return false;
    if (query.includes(f.name)) return true;
    const cleanName = String(f.name).replace(/(混合|A|C|债券|股票|基金|指数|ETF|联接|QDII|LOF)/gi, '').trim();
    if (cleanName.length >= 2 && query.includes(cleanName)) return true;
    const keywords = (String(query).replace(/(加仓|增持|买入|减仓|减持|卖出|清仓|全部|一半|半仓|定投|元|万|块|日|号|今天|昨天|明天|调整|操作|调仓|改为|至|由|从|到|后|前|和|的|在|把|将|第|个|只|次|基金|账户|组合)/g, '').match(/[\u4e00-\u9fa5]{2,}/g) || []);
    return keywords.some(kw => String(f.name).includes(kw) || cleanName.includes(kw));
  },

  applyTradeInstruction(userQuery) {
    const a = app.getActiveAccount();
    if (!a || !userQuery || !a.funds || !a.funds.length) return { acted: false, actionMsg: '' };
    let acted = false;
    let actionMsg = '';
    // 主动调仓生成买卖点（2026-12-01）：变多=买入、变少=卖出，口径与第三方同步推导一致
    const pushTxn = (f, type, amount) => {
      if (!Array.isArray(f.transactions)) f.transactions = [];
      f.transactions.unshift({
        type,
        amount: Math.round(Math.abs(amount) * 100) / 100,
        date: app.globalData.shanghaiToday || ''
      });
    };
    a.funds.forEach(f => {
      const matchedByName = this.matchesFundQuery(f, userQuery);
      const matchedByCode = f.code && userQuery.includes(String(f.code));
      if (!matchedByName && !matchedByCode) return;
      if (/(减仓一半|卖出一半|减半|减持一半|减仓50%|减持50%|卖出50%)/.test(userQuery)) {
        const oldAmt = f.amount;
        f.amount = Number((f.amount * 0.5).toFixed(2));
        pushTxn(f, 'sell', oldAmt - f.amount);
        acted = true;
        actionMsg += `\n- 【减仓一半】已将【${f.name}】持仓金额由 ${oldAmt.toLocaleString()} 调整为 ${f.amount.toLocaleString()}。`;
      } else if (/(清仓|全部卖出|卖出全部|减仓100%|全部减掉)/.test(userQuery)) {
        const oldAmt = f.amount;
        f.amount = 0;
        pushTxn(f, 'sell', oldAmt);
        acted = true;
        actionMsg += `\n- 【清仓退出】已将【${f.name}】（原金额 ${oldAmt.toLocaleString()}）清空（设为 0）。`;
      } else if (/(减仓|减持|卖出|减仓占比|减仓比例)(\d+)%/.test(userQuery)) {
        const match = userQuery.match(/(减仓|减持|卖出|减仓占比|减仓比例)(\d+)%/);
        const pct = parseFloat(match[2]);
        if (pct > 0 && pct <= 100) {
          const oldAmt = f.amount;
          const ratio = (100 - pct) / 100;
          f.amount = Number((f.amount * ratio).toFixed(2));
          pushTxn(f, 'sell', oldAmt - f.amount);
          acted = true;
          actionMsg += `\n- 【减仓 ${pct}%】已将【${f.name}】持仓金额由 ${oldAmt.toLocaleString()} 减少至 ${f.amount.toLocaleString()}。`;
        }
      } else if (/(加仓|增持|买入)(\d+)%/.test(userQuery)) {
        const match = userQuery.match(/(加仓|增持|买入)(\d+)%/);
        const pct = parseFloat(match[2]);
        if (pct > 0) {
          const oldAmt = f.amount;
          const ratio = (100 + pct) / 100;
          f.amount = Number((f.amount * ratio).toFixed(2));
          pushTxn(f, 'buy', f.amount - oldAmt);
          acted = true;
          actionMsg += `\n- 【加仓 ${pct}%】已将【${f.name}】持仓金额由 ${oldAmt.toLocaleString()} 增加至 ${f.amount.toLocaleString()}。`;
        }
      } else if (/(减仓|减持|卖出)(\d+)(元|万)?/.test(userQuery)) {
        const match = userQuery.match(/(减仓|减持|卖出)(\d+)(元|万)?/);
        let val = parseFloat(match[2]);
        if (match[3] === '万') val *= 10000;
        if (val > 0) {
          const oldAmt = f.amount;
          f.amount = Math.max(0, Number((f.amount - val).toFixed(2)));
          pushTxn(f, 'sell', oldAmt - f.amount);
          acted = true;
          actionMsg += `\n- 【减仓 ${val.toLocaleString()}】已将【${f.name}】持仓金额由 ${oldAmt.toLocaleString()} 减少至 ${f.amount.toLocaleString()}。`;
        }
      } else if (/(加仓|增持|买入)(\d+)(元|万)?/.test(userQuery)) {
        const match = userQuery.match(/(加仓|增持|买入)(\d+)(元|万)?/);
        let val = parseFloat(match[2]);
        if (match[3] === '万') val *= 10000;
        if (val > 0) {
          const oldAmt = f.amount;
          f.amount = Number((f.amount + val).toFixed(2));
          pushTxn(f, 'buy', f.amount - oldAmt);
          acted = true;
          actionMsg += `\n- 【加仓 ${val.toLocaleString()}】已将【${f.name}】持仓金额由 ${oldAmt.toLocaleString()} 增加至 ${f.amount.toLocaleString()}。`;
        }
      }
    });
    if (acted) app.saveState();
    return { acted, actionMsg };
  },

  onInputUserQuery(e) {
    this.setData({ userQuery: e.detail.value });
  },

  onApplyTrade() {
    const val = this.data.userQuery.trim();
    if (!val) {
      wx.showToast({ title: '请输入调仓指令', icon: 'none' });
      return;
    }
    const res = this.applyTradeInstruction(val);
    if (res.acted) {
      wx.showModal({
        title: '指令执行成功',
        content: `已成功为您执行以下调仓操作：${res.actionMsg}`,
        showCancel: false,
        success: () => {
          this.setData({ userQuery: '' });
          this.refreshData();
        }
      });
    } else {
      wx.showModal({
        title: '指令执行未匹配',
        content: '未能匹配到符合条件的基金。请确认指令中包含了本组合中的基金名称（或简称）及具体的加/减仓动作，例如：“大成产业趋势加仓2000元”',
        showCancel: false
      });
    }
  },

  onAskAi() {
    const val = this.data.userQuery.trim();
    if (!val) {
      wx.showToast({ title: '请输入提问内容', icon: 'none' });
      return;
    }
    this.askAiQuestion(val);
  },

  async onRunAiAnalysis() {
    // P3.18：本地引擎模式 —— 不调用任何外部 AI API，直接用持仓本地数据完成分析
    if (wx.getStorageSync('ai_engine') === 'local') {
      wx.showToast({ title: '本地引擎模式：已基于持仓本地数据完成分析', icon: 'none' });
      this.refreshData();
      return;
    }
    this.setData({
      isLoading: true,
      loadingText: '正在刷新账户持仓估值数据...'
    });

    // 开始新一轮思考过程记录
    this.resetThinking();

    try {
      // P3.18：数据决策树 —— 持仓数据 ≤5min 直接使用；>5min 且交易日才刷新估值；
      // 非交易日 / 当天净值已存在 → 不刷新（refreshData 直接使用最近净值）
      let saved = null;
      try { saved = wx.getStorageSync('genius-trader-portfolio-v2'); } catch (e) { /* ignore */ }
      const lastSync = (saved && saved.updatedAt) ? Number(saved.updatedAt) : 0;
      const syncAgeMin = lastSync > 0 ? Math.round((Date.now() - lastSync) / 60000) : -1;
      if (Date.now() - lastSync > 5 * 60 * 1000) {
        if (isTradingDay(new Date())) {
          this.pushThinking('刷新持仓估值', `持仓数据已 ${syncAgeMin >= 0 ? syncAgeMin : '未知'} 分钟未更新，且为交易日，正在向服务端刷新最新估值...`, 'running');
          await this.refreshAccountDataBeforeAi();
          this.finishThinking('刷新持仓估值', `估值刷新完成（${this.effectiveFundsOf(app.getActiveAccount()).length} 只基金）`, 'done');
        } else {
          this.pushThinking('刷新持仓估值', '今日非交易日，跳过估值刷新，直接使用最近交易日净值', 'done');
        }
        // 非交易时段：不刷新估值，直接使用最近一个交易日净值
      } else {
        this.pushThinking('刷新持仓估值', `持仓数据仅 ${syncAgeMin} 分钟前更新（≤5 分钟），直接使用本地缓存数据`, 'done');
      }
    } catch (e) {
      console.warn('Failed to refresh valuations:', e);
      this.finishThinking('刷新持仓估值', `估值刷新失败：${(e && e.message) || e}（将继续使用本地数据诊断）`, 'failed');
    }

    const lastUserQuery = this.data.lastUserQuery || '';
    await this.runAiDiagnostics(lastUserQuery);
  },

  onClearAiQuestion() {
    const activeAccountName = app.globalData.activeAccountName;
    wx.removeStorageSync('LAST_USER_QUERY_' + activeAccountName);
    wx.removeStorageSync('LAST_AI_ANSWER_' + activeAccountName);
    wx.removeStorageSync('LAST_AI_HISTORY_' + activeAccountName);
    
    this.setData({
      lastUserQuery: '',
      aiAnswer: '',
      userQuery: ''
    });

    this.refreshData();
  },

  // ─────────────────────────────────────────────
  // 思考过程（深度思考样式，可展开折叠）
  // ─────────────────────────────────────────────

  nowTimeStr() {
    return new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
  },

  resetThinking() {
    this.setData({ thinkingSteps: [], thinkingExpanded: true, panelClosed: false });
  },

  pushThinking(title, detail, status) {
    const steps = this.data.thinkingSteps.slice();
    steps.push({
      title: title || '',
      detail: detail || '',
      status: status || 'done', // running | done | failed
      time: this.nowTimeStr()
    });
    this.setData({ thinkingSteps: steps });
  },

  // 结束最近一个 running 步骤（若最后一个不是 running 则视为新增）
  finishThinking(title, detail, status) {
    const steps = this.data.thinkingSteps.slice();
    const last = steps.length ? steps[steps.length - 1] : null;
    if (last && last.status === 'running') {
      last.title = title || last.title;
      last.detail = detail || last.detail;
      last.status = status || 'done';
      last.time = this.nowTimeStr();
      this.setData({ thinkingSteps: steps });
    } else {
      this.pushThinking(title, detail, status);
    }
  },

  // ─────────────────────────────────────────────
  // 诊断真实进度面板（2026-12-01）：服务端真实任务节点写进度，前端诊断期间轮询快照。
  // 步骤定义与服务端 aiProgressService.PROGRESS_STEPS 一一对应，禁止虚构步骤。
  // ─────────────────────────────────────────────

  AI_PROGRESS_STEPS: [
    { key: 'holdings', title: '读取账户持仓' },
    { key: 'history', title: '获取基金历史数据' },
    { key: 'transactions', title: '整理交易记录' },
    { key: 'risk', title: '分析持仓风险' },
    { key: 'ai', title: '提交 AI 模型分析' },
    { key: 'report', title: '生成诊断报告' }
  ],

  startProgressPanel(jobId) {
    this.stopProgressPolling();
    const steps = this.AI_PROGRESS_STEPS.map(s => ({ key: s.key, title: s.title, status: 'pending', detail: '' }));
    // 第一步（读取账户持仓）随诊断请求发出即进入进行中（真实：请求已发出）
    steps[0].status = 'running';
    steps[0].detail = '正在读取账户信息……';
    this._progressJobId = String(jobId);
    this._progressStartedAt = Date.now();
    this.setData({
      progressActive: true,
      progressStatus: 'running',
      progressSteps: steps,
      progressDone: 0,
      progressTotal: steps.length,
      progressPct: 0,
      progressElapsed: 0,
      // 合并面板：新诊断自动恢复显示（用户上一轮可能点 × 关闭过）
      panelClosed: false,
      thinkingExpanded: true,
      // AI 流式打字机（真实模型增量输出；新诊断重置）
      progressStreamText: ''
    });
    // 已耗时（真实计时，仅显示用；等待 AI 期间不产生任何伪进度）
    this._progressElapsedTimer = setInterval(() => {
      const sec = Math.max(0, Math.round((Date.now() - this._progressStartedAt) / 1000));
      this.setData({ progressElapsed: sec });
    }, 1000);
    // 进度轮询（仅诊断飞行期间；结束/失败/离开页面立即停止）
    this._progressPollTimer = setInterval(async () => {
      try {
        const snap = await http.get('/api/ai/analyze-progress', { jobId: this._progressJobId }, { silent: true });
        if (snap && snap.success) this.applyProgressSnapshot(snap);
      } catch (e) {
        const status = (e && (e.statusCode || e.status || e.code));
        if (status === 404) {
          // 任务过期/服务重启：如实提示，等待诊断请求自身返回最终结果
          this.stopProgressPolling();
        }
        // 其他瞬时网络错误：下一轮继续，不中断诊断
      }
    }, 1000);
  },

  applyProgressSnapshot(snap) {
    const remoteSteps = Array.isArray(snap.steps) ? snap.steps : [];
    const steps = this.data.progressSteps.map(local => {
      const remote = remoteSteps.find(s => s.key === local.key);
      if (!remote) return local;
      return { key: local.key, title: local.title, status: remote.status, detail: remote.detail || '' };
    });
    const done = steps.filter(s => s.status === 'done').length;
    // AI 流式增量（真实模型输出）：随轮询逐步增长，wxml 尾部窗口渲染（打字机观感）
    const patch = {
      progressSteps: steps,
      progressDone: done,
      // 百分比只按真实完成步骤计算；仅诊断成功时为 100%
      progressPct: snap.status === 'success' ? 100 : Math.round((done / steps.length) * 100),
      progressStatus: snap.status || this.data.progressStatus,
      progressElapsed: snap.elapsedSec !== undefined ? snap.elapsedSec : this.data.progressElapsed
    };
    if (typeof snap.streamText === 'string' && snap.streamText) {
      patch.progressStreamText = snap.streamText.slice(-1600);
    }
    this.setData(patch);
  },

  // 诊断失败的本地兜底标注（服务端快照不可得时；原因取自客户端真实错误）
  markProgressFailed(errMsg) {
    const steps = this.data.progressSteps.map(s => ({ ...s }));
    const aiStep = steps.find(s => s.key === 'ai');
    const repStep = steps.find(s => s.key === 'report');
    if (aiStep && aiStep.status !== 'done') {
      aiStep.status = 'failed';
      aiStep.detail = `AI 请求失败（${Math.round((Date.now() - this._progressStartedAt) / 1000)} 秒后）：${errMsg || '网络错误'}`;
    }
    if (repStep && repStep.status !== 'done') repStep.status = 'pending';
    this.setData({ progressSteps: steps, progressStatus: 'failed' });
  },

  stopProgressPolling() {
    if (this._progressPollTimer) { clearInterval(this._progressPollTimer); this._progressPollTimer = null; }
    if (this._progressElapsedTimer) { clearInterval(this._progressElapsedTimer); this._progressElapsedTimer = null; }
  },

  // 持仓输入数据摘要（诊断 / 提问共用；不含任何密钥）
  buildHoldingsSummary(portfolio) {
    const funds = (portfolio && portfolio.holdings) || [];
    const total = funds.reduce((s, f) => s + (Number(f.amount) || 0), 0);
    const lines = funds.map(f =>
      `· ${f.name || f.code}(${f.code})：持仓 ¥${Number(f.amount || 0).toLocaleString('zh-CN')}，今日估算 ${f.today_change}`
    );
    const strategyCount = (portfolio && portfolio.strategies ? portfolio.strategies.length : 0) || 0;
    let text = `账户：${(portfolio && portfolio.account) || '默认账户'}\n`
      + `持仓 ${funds.length} 只，总市值 ¥${total.toLocaleString('zh-CN')}，策略 ${strategyCount} 条`;
    if (lines.length) text += '\n' + lines.join('\n');
    return text;
  },

  onToggleThinking() {
    this.setData({ thinkingExpanded: !this.data.thinkingExpanded });
  },

  // 关闭整个「思考过程」合并面板（新诊断自动恢复显示）
  onClosePanel() {
    this.setData({ panelClosed: true });
  },

  // 今日整体策略：默认折叠，点击头部展开/收起
  onToggleStrategy() {
    this.setData({ strategyExpanded: !this.data.strategyExpanded });
  },

  async refreshAccountDataBeforeAi() {
    const account = app.getActiveAccount();
    const funds = this.effectiveFundsOf(account);
    const promises = funds.map(async (f) => {
      if (!f || !f.code) return;
      try {
        const snapshotUrl = `/api/fund/${f.code}?refresh=1&force=1`;
        const estimateUrl = `/api/fund/${f.code}/estimate?amount=${Number(f.amount) || 0}&force=1`;

        const [snapshotRes, estimateRes] = await Promise.all([
          http.get(snapshotUrl, null, { silent: true }).catch(() => null),
          http.get(estimateUrl, null, { silent: true }).catch(() => null)
        ]);

        const est = (estimateRes && estimateRes.estimate) || estimateRes || {};
        const change = Number(est.estimate_change);
        if (Number.isFinite(change)) {
          f.today = change;
          const profit = Number(est.estimate_profit);
          f.todayEstimate = Number.isFinite(profit) ? profit : ((Number(f.amount) || 0) * change);
        }
        const navDate = snapshotRes && snapshotRes.latest_nav && snapshotRes.latest_nav.date;
        if (navDate) f.navUpdatedAt = navDate;
      } catch (e) {
        console.warn('Refresh failed for fund', f.code, e);
      }
    });

    await Promise.all(promises);
    app.saveState();
  },

  async runAiDiagnostics(userQuery) {
    const a = app.getActiveAccount();
    // 提前 return 前必须复位 isLoading：onRunAiAnalysis 已在入口置 true，
    // 否则按钮永久 disabled、加载框永久显示
    if (!a) {
      this.setData({ isLoading: false });
      return;
    }
    // P3.18：本地引擎兜底（双保险）—— 不调用外部 AI，直接用本地报告
    if (wx.getStorageSync('ai_engine') === 'local') {
      this.setData({ isLoading: false });
      this.refreshData();
      return;
    }

    const portfolioData = {
      account: a.name || '默认账户',
      strategies: a.strategy || [],
      holdings: (a.funds || []).map(f => ({
        name: f.name || '',
        code: f.code || '',
        amount: Number(f.amount) || 0,
        profit: Number(f.holdingProfit ?? f.profit ?? 0).toFixed(2),
        today_change: Number(f.todayEstimate ?? ((f.today || 0) * f.amount) ?? 0).toFixed(2)
      }))
    };

    if (userQuery) {
      portfolioData.userQuery = userQuery;
    }

    const aiProvider = wx.getStorageSync('ai_provider') || 'OpenAI';
    const aiBaseURL = wx.getStorageSync('ai_base_url_config') || '';
    const aiModelName = wx.getStorageSync('ai_model_name') || 'gpt-5-mini';
    const aiAPIKey = wx.getStorageSync('ai_api_key') || '';

    const requestBody = {
      portfolio: portfolioData,
      config: {
        provider: aiProvider,
        baseURL: aiBaseURL,
        model: aiModelName,
        apiKey: aiAPIKey
      }
    };

    this.setData({
      isLoading: true,
      loadingText: userQuery ? '正在调取天才问答及调仓建议...' : '正在调取今日最新估值与诊断...'
    });

    // ── 诊断真实进度（2026-12-01）：每次诊断生成独立 jobId，服务端在真实任务节点写进度，
    //    小程序诊断期间轮询快照；取代原「收集输入数据/AI 配置/调用 AI」模板化思考步骤 ──
    const progressJobId = 'job-' + Date.now() + '-' + Math.random().toString(36).slice(2, 10);
    requestBody.jobId = progressJobId;
    this.startProgressPanel(progressJobId);
    const aiStartTime = Date.now();

    try {
      const data = await http.post('/api/ai/analyze', requestBody, { silent: true, timeout: 120000 });
      if (data && data.success && data.analysis) {
        const analysis = data.analysis;
        const activeAccountName = a.name || '默认账户';
        const timeString = new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
        const elapsedSec = Math.round((Date.now() - aiStartTime) / 1000);

        // 仅写账户隔离键，不再写全局键 LAST_AI_ANALYSIS —— 避免跨账户串显（对齐 MIG-002）
        wx.setStorageSync('LAST_AI_ANALYSIS_' + activeAccountName, analysis);
        wx.setStorageSync('LAST_AI_ANALYSIS_TIME_' + activeAccountName, timeString);
        wx.setStorageSync('LAST_AI_ANALYSIS_MODEL_' + activeAccountName, aiModelName);

        // 诊断结束：停止轮询并做一次最终快照同步（服务端为进度唯一事实来源）
        this.stopProgressPolling();
        try {
          const finalSnap = await http.get('/api/ai/analyze-progress', { jobId: progressJobId }, { silent: true });
          if (finalSnap && finalSnap.success) this.applyProgressSnapshot(finalSnap);
        } catch (_e) { /* 最终快照拉取失败不影响诊断结果展示 */ }

        wx.showToast({ title: '天才诊断更新成功', icon: 'success' });
      } else {
        const errMsg = (data && data.error) || '分析返回异常';
        // 诊断失败：停止轮询；优先最终快照同步（服务端真实步骤状态为准），不可得再本地兜底标注
        this.stopProgressPolling();
        let finalApplied = false;
        try {
          const finalSnap = await http.get('/api/ai/analyze-progress', { jobId: progressJobId }, { silent: true });
          if (finalSnap && finalSnap.success) { this.applyProgressSnapshot(finalSnap); finalApplied = true; }
        } catch (_e) { /* 快照不可得，走本地兜底标注 */ }
        if (!finalApplied) this.markProgressFailed(errMsg);
        wx.showModal({
          title: '天才诊断失败',
          content: `${errMsg}\n\n系统将继续使用内置规则计算引擎提供基础版配比建议。`,
          showCancel: false
        });
      }
    } catch (err) {
      const elapsedSec = Math.round((Date.now() - aiStartTime) / 1000);
      this.stopProgressPolling();
      let finalApplied = false;
      try {
        const finalSnap = await http.get('/api/ai/analyze-progress', { jobId: progressJobId }, { silent: true });
        if (finalSnap && finalSnap.success) { this.applyProgressSnapshot(finalSnap); finalApplied = true; }
      } catch (_e) { /* 快照不可得，走本地兜底标注 */ }
      if (!finalApplied) this.markProgressFailed(err.message || '网络错误');
      wx.showModal({
        title: 'AI 诊断异常',
        content: `${err.message || '网络错误'}\n\n系统将继续使用内置规则计算引擎提供基础版配比建议。`,
        showCancel: false
      });
    } finally {
      this.setData({ isLoading: false });
      this.refreshData();
    }
  },

  async askAiQuestion(question) {
    const a = app.getActiveAccount();
    if (!a) return;
    // P3.18：本地引擎模式 —— 提问也走本地（不调用外部 AI）
    if (wx.getStorageSync('ai_engine') === 'local') {
      wx.showToast({ title: '本地引擎模式：不调用外部 AI，已回答基于本地数据', icon: 'none' });
      this.setData({ aiAnswer: '本地引擎模式：当前未配置外部 AI 接口。请基于上方「今日操作建议」与持仓数据自行判断。' });
      this.refreshData();
      return;
    }

    this.setData({
      isLoading: true,
      loadingText: '天才正在思考，请稍候...'
    });

    // 开始新一轮思考过程记录
    this.resetThinking();

    const holdings = this.effectiveFundsOf(a).map(f => ({
      name: f.name,
      code: f.code,
      amount: Number(f.amount) || 0,
      profit: Number(f.holdingProfit ?? f.profit) || 0,
      today_change: Number((f.today || 0) * (Number(f.amount) || 0)) || 0
    }));

    const portfolio = { account: a.name || '默认账户', strategies: a.strategy || [], holdings };
    const isReview = /复盘/.test(question);

    // ── 思考过程：输入数据 ──
    this.pushThinking('收集输入数据',
      this.buildHoldingsSummary(portfolio) + (isReview ? '\n模式：今日复盘分析' : `\n用户提问：${question}`),
      'done');

    let prompt = '';
    if (isReview) {
        let closedNote = '复盘分析';
      try {
        const marketRes = await http.get('/api/market/status', null, { silent: true }).catch(() => null);
        closedNote = marketRes && marketRes.trading_day && (marketRes.time || '') >= '15:00'
          ? '今日已收盘'
          : '今日尚未收盘（当前为盘中数据，以下为盘中复盘）';
      } catch (e) { /* ignore */ }
      prompt = `${closedNote}。请对以下基金组合进行复盘分析，包括：今日行情与持仓表现回顾、主要涨跌原因、明日关注要点、投资纪律执行情况与后续操作建议。\n组合数据：\n${JSON.stringify(portfolio, null, 2)}\n`;
    } else {
      prompt = `请基于以下基金组合数据回答用户问题，回答尽量具体、给出操作建议。\n组合数据：\n${JSON.stringify(portfolio, null, 2)}\n用户问题：${question}`;
    }

    // ── 思考过程：构建提问 ──
    this.pushThinking('构建提问',
      `${isReview ? '复盘模式' : '问答模式'}：已将持仓数据与问题组装为完整提问（提示词 ${prompt.length} 字）`,
      'done');

    const aiProvider = wx.getStorageSync('ai_provider') || 'OpenAI';
    const aiBaseURL = wx.getStorageSync('ai_base_url_config') || '';
    const aiModelName = wx.getStorageSync('ai_model_name') || 'gpt-5-mini';
    const aiAPIKey = wx.getStorageSync('ai_api_key') || '';

    // ── 思考过程：AI 配置（绝不显示密钥明文）──
    this.pushThinking('AI 配置',
      `提供商：${aiProvider}\n模型：${aiModelName}\n接口地址：${aiBaseURL || '（默认）'}\n密钥：${aiAPIKey ? '已配置' : '未配置（将无法调用 AI）'}\n请求端点：POST /api/ai/chat`,
      'done');

    const aiStartTime = Date.now();

    try {
      const historyKey = a.name || '默认账户';
      let historyArr = [];
      try { historyArr = wx.getStorageSync('LAST_AI_HISTORY_' + historyKey) || []; } catch (e) { historyArr = []; }
      if (!Array.isArray(historyArr)) historyArr = [];

      if (historyArr.length) {
        this.pushThinking('继承对话上下文', `已带入最近 ${historyArr.length} 轮历史对话`, 'done');
      }

      // ── 思考过程：调用 ──
      this.pushThinking('调用 AI 问答', '请求已发出，等待模型回答...', 'running');

      const data = await http.post('/api/ai/chat', {
        message: prompt,
        history: historyArr.slice(-4),
        config: { provider: aiProvider, baseURL: aiBaseURL, model: aiModelName, apiKey: aiAPIKey }
      }, { silent: true });
      if (data && data.success) {
        const reply = data.reply || 'AI 未返回有效回答';
        const activeAccountName = a.name || '默认账户';
        const elapsedSec = Math.round((Date.now() - aiStartTime) / 1000);

        this.finishThinking('回答完成', `AI 已生成回答（耗时 ${elapsedSec} 秒）`, 'done');

        wx.setStorageSync('LAST_USER_QUERY_' + activeAccountName, question);
        wx.setStorageSync('LAST_AI_ANSWER_' + activeAccountName, reply);
        wx.setStorageSync('LAST_AI_ANALYSIS_MODEL_' + activeAccountName, aiModelName);

        // 连续追问：累积历史对话（最多保留 4 轮）供后端继承上下文
        const newHistory = historyArr.concat([{ q: question, a: reply }]).slice(-4);
        wx.setStorageSync('LAST_AI_HISTORY_' + activeAccountName, newHistory);

        this.setData({
          lastUserQuery: question,
          aiAnswer: reply,
          userQuery: ''
        });
      } else {
        const errMsg = (data && data.error) || '回答返回异常';
        this.finishThinking('回答失败', `服务端返回失败：${errMsg}`, 'failed');
        wx.showModal({
          title: '回答生成失败',
          content: errMsg,
          showCancel: false
        });
      }
    } catch (err) {
      const elapsedSec = Math.round((Date.now() - aiStartTime) / 1000);
      this.finishThinking('回答失败',
        `请求异常（${elapsedSec} 秒后失败）：${err.message || '网络连接失败'}\n常见原因：网络不通 / 密钥无效`,
        'failed');
      wx.showModal({
        title: '回答生成异常',
        content: err.message || '网络连接失败',
        showCancel: false
      });
    } finally {
      this.setData({ isLoading: false });
      this.refreshData();
    }
  }
});
