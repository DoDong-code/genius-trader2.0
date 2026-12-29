(function(){
  window.FUND_API_BASE = localStorage.getItem('FUND_API_BASE') || '';
  window.AI_API_KEY = localStorage.getItem('AI_API_KEY') || '';
  window.__accountTabSelected = 'all';
  const s=window.portfolioState;if(!s)return;
  const root=document.querySelector('#view-root'),title=document.querySelector('#page-title');
  let view='portfolio',editing=false,selected=new Set();
  const esc=x=>String(x).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const money=n=>Math.round(n).toLocaleString('zh-CN'), acct=()=>s.accounts[s.getActive()]||{name:'',funds:[],strategy:[],closedPositions:[]};
  const money2=n=>{const v=Number(n)||0;return (v<0?'−':'')+Math.abs(v).toLocaleString('zh-CN',{minimumFractionDigits:2,maximumFractionDigits:2});};
  // 今日收益统一口径：优先用已刷新的 todayEstimate，兜底 amount × today（与持仓列表/详情抽屉同一数据源）
  const todayProfitOf=f=>Number.isFinite(Number(f&&f.todayEstimate))?Number(f.todayEstimate):((Number(f&&f.amount)||0)*(Number(f&&f.today)||0));
  // 账户类型：sync（同步账户）/ local（本地账户）。兼容旧 __source 数据。
  function ensureAccountType(acc) {
    if (!acc || typeof acc !== 'object') return;
    if (acc.accountType === 'sync' || acc.accountType === 'local') return;
    if (acc.__source) {
      acc.accountType = 'sync';
      acc.syncSource = acc.syncSource || acc.__source;
    } else {
      acc.accountType = 'local';
    }
    if (acc.accountType === 'local') acc.syncSource = acc.syncSource || null;
  }
  function isSyncAccount(acc) {
    return Boolean(acc && (acc.accountType === 'sync' || (!acc.accountType && acc.__source)));
  }
  // 同步账户 → 本地账户（解除同步，保留数据与来源记录）
  function convertAccountToLocal(acc) {
    if (!acc || !isSyncAccount(acc)) return;
    acc.originalSource = acc.syncSource || acc.__source || 'sync';
    acc.accountType = 'local';
    acc.syncSource = null;
    acc.convertedFromSync = true;
    acc.convertedTime = new Date().toISOString();
    delete acc.__source;
  }
  window.ensureAccountType = ensureAccountType;
  window.isSyncAccount = isSyncAccount;
  window.convertAccountToLocal = convertAccountToLocal;

  function buildCategoryTargets(strategyList) {
    const t = { '权益类': 35, '黄金类': 20, '债券类': 25, '海外类': 20, '其他': 10 };
    (strategyList || []).forEach(st => {
      ['权益类', '黄金类', '债券类', '海外类', '其他'].forEach(k => {
        const m = st.match(new RegExp(k + '[^0-9%]*(\\d+)\\s*%'));
        if (m) t[k] = parseFloat(m[1]);
      });
    });
    return t;
  }

  // ─────────────────────────────────────────────
  // 账户层级：父账户 / 子账户
  // ─────────────────────────────────────────────
  const FUND_SECTORS_BY_CODE = {
    '014002': '全球智能科技', '022184': '全球科技', '002771': '灵活配置',
    '002207': '黄金矿业', '019633': '半导体设备', '007339': '沪深300',
    '004253': '黄金', '013309': '恒生科技', '010827': '产业趋势',
    '025422': '数字经济', '014847': '债券', '008173': '债券',
    '020741': '债券', '015736': '纯债', '380006': '纯债',
    '004103': '债券', '009690': '灵活配置', '000001': '混合', '008702': '基金'
    , '018147': '全球科技', '016665': '全球科技'
  };

  function sectorNameOf(f) {
    if (!f) return '其他';
    const byCode = FUND_SECTORS_BY_CODE[f.code];
    if (byCode) return byCode;
    if (f.sector) return String(f.sector);
    const name = String(f.name || '');
    if (/恒生|港股|港美|香港/.test(name)) return '恒生科技';
    if (/QDII|全球|海外|新兴市场|纳斯达克|纳指|标普|日经|美股|道琼斯|欧洲/.test(name)) return '全球科技';
    if (f.category) return String(f.category);
    return '其他';
  }

  // 板块 → 大类资产（资产配比分析用，与持仓页板块口径一致）
  const ASSET_CLASS_BY_SECTOR = {
    '半导体设备': '权益类', '产业趋势': '权益类', '数字经济': '权益类',
    '灵活配置': '权益类', '混合': '权益类', '沪深300': '权益类',
    '黄金': '黄金类', '黄金矿业': '黄金类',
    '债券': '债券类', '纯债': '债券类',
    '全球科技': '海外类', '全球智能科技': '海外类', '恒生科技': '海外类'
  };
  function assetClassOf(f) {
    const sector = sectorNameOf(f);
    if (ASSET_CLASS_BY_SECTOR[sector]) return ASSET_CLASS_BY_SECTOR[sector];
    const raw = (f && f.category) || '';
    if (['权益类', '黄金类', '债券类', '海外类'].includes(raw)) return raw;
    const name = (f && f.name) || '';
    if (/黄金|贵金属|金矿/.test(name)) return '黄金类';
    if (/债|货币/.test(name)) return '债券类';
    if (/全球|海外|恒生|纳指|标普|QDII|美股/.test(name)) return '海外类';
    return '其他';
  }

  // 父账户有效持仓 = 自身持仓 + 全部子账户持仓（子账户带 subAccount 标记）
  function effectiveFundsOf(account) {
    if (!account) return [];
    const own = Array.isArray(account.funds) ? account.funds : [];
    if (!Array.isArray(account.children) || account.children.length === 0) return own;
    const all = own.slice();
    account.children.forEach(childName => {
      const child = s.accounts[childName];
      if (child && Array.isArray(child.funds)) {
        child.funds.forEach(f => all.push({ ...f, subAccount: child.name }));
      }
    });
    return all;
  }

  function rootAccountsOf() {
    return Object.values(s.accounts).filter(a => !a.parent);
  }

  // 把一组基金合并进目标账户（同代码合并金额/收益/份额，流水去重）
  function mergeFundsInto(target, funds) {
    (funds || []).forEach(cf => {
      const existing = (target.funds || []).find(pf => pf.code === cf.code);
      if (existing) {
        existing.amount = (Number(existing.amount) || 0) + (Number(cf.amount) || 0);
        existing.holdingProfit = (Number(existing.holdingProfit ?? existing.profit) || 0) + (Number(cf.holdingProfit ?? cf.profit) || 0);
        existing.shares = (Number(existing.shares) || 0) + (Number(cf.shares) || 0);
        const costBasis = (Number(existing.amount) || 0) - (Number(existing.holdingProfit) || 0);
        existing.holdingRate = costBasis > 0 ? existing.holdingProfit / costBasis : 0;
        existing.hold = existing.holdingRate;
        (cf.transactions || []).forEach(t => {
          const dup = (existing.transactions || []).some(x => x.type === t.type && x.date === t.date && Math.abs((x.amount || 0) - (t.amount || 0)) < 0.01);
          if (!dup) {
            existing.transactions = existing.transactions || [];
            existing.transactions.unshift(t);
          }
        });
      } else {
        target.funds = target.funds || [];
        target.funds.push(cf);
      }
    });
  }

  function buildAdviceText(diffPct, rules) {
    if (diffPct > 4) {
      let adviceText = '分批止盈 / 适当减仓';
      if (rules.recovery) adviceText = `止盈回本 (目标:${money(rules.recovery)})`;
      else if (rules.targetReturn) adviceText = `目标止盈 (门槛:${rules.targetReturn})`;
      return { adviceText, adviceColor: '#ff9500', adviceBg: 'rgba(255, 149, 0, 0.08)' };
    }
    if (diffPct < -4) {
      if (rules.suspendedBuy) return { adviceText: '暂停申购 / 观望', adviceColor: '#86868b', adviceBg: 'rgba(134, 134, 139, 0.08)' };
      let adviceText = '分批低吸 / 逢低定投';
      if (rules.fixedInvest) adviceText = `低吸定投 (${money(rules.fixedInvest)}/期)`;
      else if (rules.limit) adviceText = `限额定投 (单次:${money(rules.limit)})`;
      return { adviceText, adviceColor: '#e62c3b', adviceBg: 'rgba(230, 44, 59, 0.08)' };
    }
    let adviceText = '持有待涨 / 观望';
    if (rules.fixedInvest && !rules.suspendedBuy) adviceText = `策略观望 (定投:${money(rules.fixedInvest)})`;
    return { adviceText, adviceColor: '#1764ff', adviceBg: 'rgba(22, 100, 255, 0.08)' };
  }

  function loadCachedAiResult(a) {
    const accountName = a.name || '默认账户';
    // 2026-10-19 修复：删除 `|| LAST_AI_ANALYSIS` 全局键回退（对齐 mp1 MIG-002）。
    // 旧实现：账户没有自己的 AI 诊断缓存时回退读全局键 → 最后一个跑诊断的账户的
    // 总结被所有账户共享（权益账户显示「数据严重缺失」的账户的建议，一模一样）。
    // 账户未跑过诊断 → 诚实显示空态，引导用户去分析页跑该账户自己的 AI 诊断。
    const str = localStorage.getItem('LAST_AI_ANALYSIS_' + accountName);
    if (!str) return null;
    try { return JSON.parse(str); } catch (e) { return null; }
  }

  // ── AI 建议时效控制（2026-12-08）──
  // 诊断结果缓存（LAST_AI_ANALYSIS_<账户>）本身无日期标记，跨交易日后「今日整体策略 /
  // 今日重点操作」等建议总结仍显示上次内容。规则：缓存日期 ≠ 上海今日 → 过期，建议总结
  // 自动关闭（显示提示，不显示旧建议）；另支持用户手动 ✕ 关闭（当日有效）。
  // 日期以 Asia/Shanghai 为准（对齐全站北京时间口径）。
  function shanghaiAdviceToday() {
    return new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Shanghai' });
  }
  function isAiAdviceStale(accountName) {
    if (localStorage.getItem('AI_ENGINE') === 'local') return false; // 本地引擎实时计算，无时效问题
    const d = localStorage.getItem('LAST_AI_ANALYSIS_DATE_' + accountName);
    return !d || d !== shanghaiAdviceToday(); // 旧缓存无日期标记 → 一律视为过期
  }
  function isAiAdviceDismissed(accountName) {
    return localStorage.getItem('AI_ADVICE_DISMISSED_' + accountName) === shanghaiAdviceToday();
  }

  // P3.18：本地评估理由 —— 基于实际数据动态生成（估值/净值/涨跌/持仓比例/偏离/板块/建议），禁止统一固定文案
  function buildLocalAdviceReason(f, ctx) {
    const diffPct = ctx && ctx.diffPct;
    const currentPct = ctx && ctx.currentPct;
    const todayRate = ctx && ctx.todayRate;
    const adviceText = ctx && ctx.adviceText;
    const cat = ctx && ctx.cat;
    const parts = [];
    if (Number.isFinite(todayRate)) {
      const dir = todayRate >= 0 ? '上涨' : '下跌';
      parts.push('今日' + dir + ' ' + Math.abs(todayRate).toFixed(2) + '%');
    } else if (Number.isFinite(Number(f.holdingProfit))) {
      const hp = Number(f.holdingProfit);
      parts.push('当前持有' + (hp >= 0 ? '盈利' : '亏损') + ' ¥' + Math.abs(Math.round(hp)).toLocaleString('zh-CN'));
    } else if (Number.isFinite(Number(f.amount))) {
      parts.push('当前持仓 ¥' + Math.round(Number(f.amount)).toLocaleString('zh-CN'));
    }
    if (cat && cat !== '其他') {
      parts.push('所属' + cat + '板块' + (todayRate < 0 ? '走弱' : '表现尚可'));
    }
    if (Number.isFinite(currentPct)) {
      parts.push('持仓占比 ' + currentPct.toFixed(1) + '%');
    }
    if (Number.isFinite(diffPct)) {
      if (diffPct > 1) parts.push('高于目标配比 ' + diffPct.toFixed(1) + '%');
      else if (diffPct < -1) parts.push('低于目标配比 ' + Math.abs(diffPct).toFixed(1) + '%');
      else parts.push('与目标配比基本一致');
    }
    let conclusion = '维持持有观察';
    if (/加仓|买入|低吸|定投|加$/.test(adviceText || '')) conclusion = '处于配置窗口，可逢低分批介入';
    else if (/减仓|止盈|卖出|赎回|减$/.test(adviceText || '')) conclusion = '按纪律适度减仓、控制集中度';
    parts.push('建议' + conclusion);
    return parts.join('，');
  }

  /**
   * 统一决策报告：本地规则引擎 + AI 结果合并为一份标准结构，
   * 分析页与首页“今日操作建议”模块共用，避免两套口径。
   */
  function buildDecisionReport(a) {
    const funds = effectiveFundsOf(a);
    const strategyList = a.strategy || [];
    const closedPositions = a.closedPositions || [];
    const totalAssets = funds.reduce((x, f) => x + (Number(f.amount) || 0), 0);

    const categoryTotals = {};
    funds.forEach(f => {
      const cat = assetClassOf(f);
      categoryTotals[cat] = (categoryTotals[cat] || 0) + (Number(f.amount) || 0);
    });

    const colorMap = {
      '权益类': '#e62c3b',
      '黄金类': '#ffd60a',
      '债券类': '#0e9976',
      '海外类': '#1764ff',
      '其他': '#af52de'
    };
    const allocations = Object.keys(categoryTotals).map(cat => {
      const amt = categoryTotals[cat];
      const pct = totalAssets > 0 ? (amt / totalAssets) * 100 : 0;
      return {
        category: cat,
        amount: amt,
        amountStr: money(amt),
        pct,
        pctStr: pct.toFixed(2) + '%',
        color: colorMap[cat] || colorMap['其他']
      };
    }).sort((x, y) => y.amount - x.amount);

    const categoryTargets = buildCategoryTargets(strategyList);
    const activeCategories = new Set(funds.map(f => assetClassOf(f)));
    let activeTargetsSum = 0;
    activeCategories.forEach(cat => { activeTargetsSum += categoryTargets[cat] !== undefined ? categoryTargets[cat] : 10; });

    // P3.18 修复：本地引擎模式不读取任何 AI 缓存（避免历史 AI 胡编理由继续显示）
    const aiResult = localStorage.getItem('AI_ENGINE') === 'local' ? null : loadCachedAiResult(a);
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

    // 逐基金统一决策行（本地规则 + AI 建议合并）
    const rows = funds.map(f => {
      const cat = sectorNameOf(f);
      const classCat = assetClassOf(f);
      const countInCat = funds.filter(x => assetClassOf(x) === classCat).length;
      const targetCategoryPct = categoryTargets[classCat] !== undefined ? categoryTargets[classCat] : (categoryTargets['其他'] || 10);
      const normalizedCategoryTarget = activeTargetsSum > 0 ? (targetCategoryPct / activeTargetsSum) * 100 : targetCategoryPct;
      const targetPct = countInCat > 0 ? (normalizedCategoryTarget / countInCat) : 0;
      const currentPct = totalAssets > 0 ? ((Number(f.amount) || 0) / totalAssets) * 100 : 0;
      const diffPct = currentPct - targetPct;
      const { rules: parsedRules } = parseStrategyDetails(f, strategyList);

      let aiSugg = null;
      if (aiResult && aiResult.suggestions) {
        const norm = s => String(s || '').replace(/\s+/g, '');
        const strip = s => norm(s).replace(/(混合|A|C|债券|股票|基金|指数|ETF|联接|QDII|LOF|货币|精选|积极|稳健|价值|成长|灵活|配置|\(|\))/gi, '').trim();
        aiSugg = aiResult.suggestions.find(s => {
          const sName = s.fund || s.name || '';
          return (s.code && norm(s.code) === norm(f.code)) ||
            (sName && (norm(sName).includes(norm(f.name)) || norm(f.name).includes(norm(sName)))) ||
            (sName && (strip(sName).includes(strip(f.name)) || strip(f.name).includes(strip(sName))));
        }) || null;
      }

      let adviceText, adviceColor, adviceBg, adviceReason;
      let aiUnanalyzed = false;
      let aiActionType = '';
      const fbFallback = buildAdviceText(diffPct, parsedRules);
      if (aiSugg && String(aiSugg.action || '').trim()) {
        aiUnanalyzed = Boolean(aiSugg.unanalyzed) || String(aiSugg.action) === 'unanalyzed';
        // 统一分析规范（2026-12-01）：action=标准枚举，actionLabel=中文展示；
        // 旧缓存（中文词表）直接展示原文。
        adviceText = aiUnanalyzed
          ? '未完成分析'
          : String(aiSugg.actionLabel || aiSugg.action).trim();
        adviceReason = String(aiSugg.reason || '').trim() || '由 AI 结合组合配置与当前估值给出的操作建议。';
        aiActionType = String(aiSugg.actionType || '');
      } else {
        adviceText = fbFallback.adviceText;
        // P3.18：本地评估理由基于实际数据动态生成（不再统一固定文案）
        adviceReason = buildLocalAdviceReason(f, {
          diffPct,
          currentPct,
          todayRate: Number(f.today || 0) * 100,
          adviceText,
          cat
        });
      }

      const todayRate = Number(f.today || 0) * 100;
      const todayAmount = Number(f.amount || 0) * Number(f.today || 0);
      // 否定剥离文本（「暂不补仓」「不建议买入」「暂停申购」等不得误判为 buy/sell）。
      // 修复（2026-12-01）：06fc9f7 曾把 negationFreeText 误声明在 aiSugg 分支块内（const 块级作用域），
      // 无 AI 建议缓存的基金走下方分类链时 ReferenceError → buildDecisionReport 抛错 →
      // 切换账户后总览建议模块消失、AI 分析页无法打开。
      const negationFreeText = aiUnanalyzed ? '' : String(adviceText || '').replace(/(暂不|不建议|不宜|不适宜|无需|无须|不必|暂停|停止|避免|禁止|勿|慎重考虑|谨慎)[^，。；、\s]{0,6}/g, '');
      // 建议颜色统一按剥离后的文本判断（与 actionType 分类同源，fbFallback 自带颜色不再直接使用）
      if (aiUnanalyzed) { adviceColor = '#86868b'; adviceBg = 'rgba(134, 134, 139, 0.08)'; }
      else if (/(加|低吸|买|定投)/.test(negationFreeText)) { adviceColor = '#e62c3b'; adviceBg = 'rgba(230, 44, 59, 0.08)'; }
      else if (/(减|止盈|卖|赎|退出|清仓)/.test(negationFreeText)) { adviceColor = '#ff9500'; adviceBg = 'rgba(255, 149, 0, 0.08)'; }
      else { adviceColor = '#1764ff'; adviceBg = 'rgba(22, 100, 255, 0.08)'; }

      // 分类：优先 AI 标准枚举 actionType；做T 不得归为持有；退出/清仓归为 sell；
      // 否定表达（「暂不补仓」「不建议买入」「暂停申购」等）剥离后不得误判为加仓
      let actionType;
      if (aiActionType) {
        actionType = aiUnanalyzed ? 'unanalyzed' : aiActionType;
      } else if (/做T/i.test(adviceText)) {
        actionType = 't';
      } else if (/(加|低吸|买|定投)/.test(negationFreeText)) {
        actionType = 'buy';
      } else if (/(减|止盈|卖|赎|退出|清仓)/.test(negationFreeText)) {
        actionType = 'sell';
      } else if (/(观望|观察)/.test(negationFreeText)) {
        actionType = 'watch';
      } else {
        actionType = 'hold';
      }

      return {
        code: f.code,
        name: f.name,
        cat,
        amount: Number(f.amount) || 0,
        currentPct,
        todayRate,
        isTodayPositive: todayRate >= 0,
        todayAmount,
        adviceText,
        adviceColor,
        adviceBg,
        adviceReason,
        actionType
      };
    });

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
      summary: (aiResult && !isAiDelusional && aiResult.summary) ? aiResult.summary : null,
      // 结构化 summary（2026-12-01 可读性优化）：五模块分区渲染；旧缓存无此字段 → 前端回退整段文本
      summaryStructured: (aiResult && !isAiDelusional && aiResult.summaryStructured) ? aiResult.summaryStructured : null,
      rows,
      aiResult
    };
  }

  function parseStrategyDetails(f, list) {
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
      // 1. Direct match by 6-digit fund code
      if (st.includes(f.code)) {
        isMatch = true;
      } else {
        // 2. Match by well-known brands
        const brands = ["富国", "易方达", "华夏", "汇添富", "兴全", "景顺", "天弘", "交银", "广发", "中欧", "万家", "招商", "博时", "南方", "嘉实", "华安", "工银", "建信", "农银"];
        for (const b of brands) {
          if (f.name.includes(b) && st.includes(b)) {
            isMatch = true;
            break;
          }
        }
      }

      // 3. Match by partial substring of length >= 2 if no brand matched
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
        // Parse limit (限额)
        const limitMatch = st.match(/限额\s*(\d+)/);
        if (limitMatch) rules.limit = parseInt(limitMatch[1], 10);

        // Parse recovery (回本)
        const recoveryMatch = st.match(/回本\s*(\d+)/);
        if (recoveryMatch) rules.recovery = parseInt(recoveryMatch[1], 10);

        // Parse fixed invest (定投)
        const fixedMatch = st.match(/定投\s*(\d+)/);
        if (fixedMatch) rules.fixedInvest = parseInt(fixedMatch[1], 10);

        // Parse target profit (止盈)
        const targetProfitMatch = st.match(/止盈\s*(\d+%?)/);
        if (targetProfitMatch) rules.targetReturn = targetProfitMatch[1];

        // Check for suspended buy or only-sell constraints (e.g. 暂停申购, 已经暂停申购, 只允许卖出, 暂停买入, 禁止买入)
        if (st.includes("暂停申购") || st.includes("暂停买入") || st.includes("只允许卖出") || st.includes("只允许卖") || st.includes("禁止买入") || st.includes("禁止申购") || st.includes("暂停买")) {
          rules.suspendedBuy = true;
        }
      }
    });

    return { matched, rules };
  }

  /**
   * 结构化 summary 分区渲染（2026-12-01 可读性优化）：
   * 五个独立模块（今日整体策略 / 今日重点操作 / 暂不操作的重点基金 / 组合风险 / 做T机会），
   * 替代原来一整段连续文字。无结构化字段（旧缓存）返回 ''，由调用方回退整段文本渲染，
   * 绝不做换行符/正则拆分。总览「今日操作建议」模块与分析页共用同一渲染。
   */
  function renderSummaryModulesHtml(structured) {
    if (!structured || typeof structured !== 'object') return '';
    const strategy = String(structured.overallStrategy || '').trim();
    if (!strategy) return ''; // 新格式标记：无 overallStrategy 视为旧结果，整体回退
    const actions = Array.isArray(structured.keyActions) ? structured.keyActions : [];
    const watchRisks = Array.isArray(structured.watchRisks) ? structured.watchRisks : [];
    const risks = Array.isArray(structured.portfolioRisks) ? structured.portfolioRisks : [];
    const tOpp = structured.tOpportunity || null;
    const hasTOpp = Boolean(tOpp && tOpp.hasOpportunity);

    const actionTagClass = { buy: 'asm-tag-buy', sell: 'asm-tag-sell', t: 'asm-tag-t' };
    const actionsHtml = actions.length ? actions.map(k => {
      const cls = actionTagClass[k.action] || 'asm-tag-t';
      const cond = String(k.condition || '').trim();
      return `
        <li class="asm-action-item">
          <div class="asm-action-head">
            <span class="asm-fund">${esc(String(k.fundName || ''))}</span>
            <span class="asm-action-tag ${cls}">${esc(String(k.actionLabel || ''))}</span>
          </div>
          ${String(k.reason || '').trim() ? `<p class="asm-action-reason">${esc(String(k.reason))}</p>` : ''}
          ${cond ? `<p class="asm-action-cond">触发条件 / 建议金额：${esc(cond)}</p>` : ''}
        </li>
      `;
    }).join('') : '<li class="asm-empty">今日暂无明确操作机会</li>';

    const watchHtml = watchRisks.length ? `
      <div class="asm-section">
        <div class="asm-section-title">暂不操作的重点基金</div>
        <ul class="asm-watch-list">
          ${watchRisks.map(w => `
            <li class="asm-watch-item">
              <span class="asm-fund">${esc(String(w.fundName || ''))}</span>
              <span class="asm-watch-reason">${esc(String(w.reason || ''))}</span>
            </li>
          `).join('')}
        </ul>
      </div>
    ` : '';

    const risksHtml = risks.length ? `
      <div class="asm-section">
        <div class="asm-section-title">组合风险</div>
        <ul class="asm-risk-list">
          ${risks.map(r => `<li class="asm-risk-item">${esc(String(r))}</li>`).join('')}
        </ul>
      </div>
    ` : '';

    const tHtml = `
      <div class="asm-section">
        <div class="asm-section-title">做T机会</div>
        ${hasTOpp ? `
          <div class="asm-topp asm-topp-yes">
            <p class="asm-topp-fund">${esc(String(tOpp.fund || ''))}</p>
            ${String(tOpp.status || '').trim() ? `<p class="asm-topp-row"><span class="asm-topp-k">当前状态</span>${esc(String(tOpp.status))}</p>` : ''}
            ${String(tOpp.reducePlan || '').trim() ? `<p class="asm-topp-row"><span class="asm-topp-k">建议减仓</span>${esc(String(tOpp.reducePlan))}</p>` : ''}
            ${String(tOpp.buybackPlan || '').trim() ? `<p class="asm-topp-row"><span class="asm-topp-k">接回条件</span>${esc(String(tOpp.buybackPlan))}</p>` : ''}
            ${String(tOpp.detail || '').trim() ? `<p class="asm-action-cond">${esc(String(tOpp.detail))}</p>` : ''}
          </div>
        ` : `<p class="asm-empty">今日暂无符合条件的做T机会</p>`}
      </div>
    `;

    return `
      <div class="ai-summary-modules">
        <div class="asm-strategy">
          <div class="asm-strategy-head" role="button" aria-expanded="false" title="点击展开/收起策略详情">
            <span class="asm-eyebrow">今日整体策略</span>
            <span class="asm-strategy-arrow">▾</span>
          </div>
          <p class="asm-strategy-text">${esc(strategy)}</p>
        </div>
        <div class="asm-section">
          <div class="asm-section-title">今日重点操作</div>
          <ul class="asm-actions">${actionsHtml}</ul>
        </div>
        ${watchHtml}
        ${risksHtml}
        ${tHtml}
      </div>
    `;
  }

  function buildTodayAdviceModule(a) {
    const report = buildDecisionReport(a);
    const summaryHtml = renderSummaryModulesHtml(report.summaryStructured) || (report.summary ? `
      <div class="today-advice-summary"><strong>今日操作建议的总结：</strong>${esc(report.summary)}</div>
    ` : `
      <div class="today-advice-empty">今日操作建议总结尚未生成，点击右上角 › 前往分析页运行 AI 诊断</div>
    `);

    const todayKey = new Date().toLocaleDateString('en-CA');
    const updatedTime = localStorage.getItem('TODAY_ADVICE_AUTO_UPDATED_TIME_' + todayKey) || '';

    return `
      <section class="today-advice-section">
        <div class="today-advice-head">
          <div>
            <h2>今日操作建议</h2>
          </div>
          <div style="display:flex;align-items:center;gap:14px;">
            <div class="today-advice-meta">
              <span>每个交易日 14:40 自动更新</span>
              ${updatedTime ? `<span> · 今日 ${updatedTime} 已更新</span>` : ''}
            </div>
            <span class="today-advice-arrow" id="go-analysis-btn" role="button" aria-label="查看完整分析与操作建议" title="查看完整分析与操作建议">›</span>
          </div>
        </div>
        ${summaryHtml}
      </section>
    `;
  }

  let todayAdviceTimer = null;
  function scheduleTodayAdviceUpdate() {
    if (todayAdviceTimer) clearInterval(todayAdviceTimer);
    const runCheck = async () => {
      try {
        const res = await fetch('/api/market/status');
        const data = await res.json();
        if (!data || !data.success) return;
        const dateStr = data.date;
        const timeStr = data.time || '';
        const flagKey = 'TODAY_ADVICE_AUTO_UPDATED_' + dateStr;
        if (data.trading_day && timeStr >= '14:40' && localStorage.getItem(flagKey) !== '1') {
          localStorage.setItem(flagKey, '1');
          localStorage.setItem('TODAY_ADVICE_AUTO_UPDATED_TIME_' + dateStr, timeStr.slice(0, 5));
          // 14:40 自动更新同样走增量检查（不重拉全量快照/历史）
          if (typeof window.refreshTodayNav === 'function') window.refreshTodayNav();
          setTimeout(() => { if (view === 'overview') overview(); }, 8000);
        }
      } catch (e) { /* 忽略瞬时网络错误 */ }
    };
    runCheck();
    todayAdviceTimer = setInterval(runCheck, 60000);
  }

  // 今日官方净值自动补拉。
  // 背景：refreshTodayNav 原先只有两个入口 —— 14:40 一次性自动更新（用 localStorage flagKey
  // 每天只跑一次），以及「刷新净值」按钮。14:40 时官方净值尚未发布，flagKey 又被置上，
  // 于是晚上（20:00 后净值陆续发布）打开账户永远拿不到真实净值，只有点开详情抽屉
  // （fetchFundPayload(refresh=1) → mergeFundData → navUpdatedAt=今天）才会显示。
  // 2026-10-30 起：全天候增量检查（不再仅限净值发布时段，盘中也会补昨天漏掉的净值，
  // 见 checkTodayNavOnce 内注释）；refreshTodayNav 自带幂等：
  // 今日已确认净值的基金会被 hasTodayConfirmedNav 跳过，全部确认后零请求、自动收敛。
  let todayNavTimer = null;
  let todayNavLastCheckAt = 0;
  let todayNavLastCheckAccount = null;
  // 2026-10-30：打开网站「更新估值」第一优先级 —— 净值补检须等 live-estimates 估值队列清空后再启动
  // （启动 scan + MutationObserver 会持续入队估值请求，并发 6；净值补检若同时启动会与之抢占
  // 服务端/第三方数据源）。轮询 500ms；上限 120s 兜底防估值队列长期繁忙导致净值永远不补
  // （用户口径：估值优先，净值补全 10 分钟内完成即可）。
  async function waitForEstimatesIdle(maxWaitMs) {
    const deadline = Date.now() + (maxWaitMs || 120000);
    while (Date.now() < deadline) {
      if (typeof window.estimatesIdle !== 'function' || window.estimatesIdle()) return true;
      await new Promise(r => setTimeout(r, 500));
    }
    return false; // 超时放行：净值补全不能被无限阻塞
  }
  async function checkTodayNavOnce(minIntervalMs) {
    try {
      if (!window.auth || !window.auth.state || !window.auth.state.token) return;
      if (typeof window.refreshTodayNav !== 'function') return;
      const res = await fetch('/api/market/status');
      const data = await res.json();
      if (!data || !data.success) return;
      const timeStr = data.time || '';
      // 2026-10-30：交易日盘中不再一刀切跳过补检。
      // 背景：昨日仅上午打开过网站（Render 免费版晚间休眠、daily-nav 18:30–24:00 窗口没跑），
      // 次日盘中打开时旧闸门（06:00–18:00 直接 return）把补检完全挡住 →
      // 最近应披露日（如 10-29）的官方净值一小时都不更新，只能手动点「刷新净值」
      // 走 deep 兜底全量快照才拿到 latest_nav。
      // 现改为全天候补检，成本可控：
      //   - 盘中 today-nav 对 expected=今天的基金会命中服务端 before-close 快速返回（不打第三方）；
      //   - deep 兜底（全量快照取 latest_nav）每会话每基金仅一次（live-estimates navDeepDone 去重），
      //     打开网站约 1 分钟内即可补上漏掉的最近披露日净值（需求：10 分钟内补全，可以慢）；
      //   - 20 分钟周期 / 切账户 5 分钟节流保持不变，全部确认后零请求收敛。
      const now = Date.now();
      // 冷启动补检只覆盖当时的活跃账户；切换账户后新账户的持仓从未被检查过（2026-10-17 修复：
      // 周六切到「养基宝-债」净值一直停在 10-12）。活跃账户变化时绕过 minIntervalMs 节流，
      // 同一账户的重复检查仍按原节流间隔收敛（refreshTodayNav 幂等 + 服务端 today-nav 缓存优先）。
      const activeAccount = window.portfolioState && typeof window.portfolioState.getActive === 'function'
        ? window.portfolioState.getActive() : null;
      const accountChanged = Boolean(activeAccount) && activeAccount !== todayNavLastCheckAccount;
      if (now - todayNavLastCheckAt < minIntervalMs && !accountChanged) return;
      todayNavLastCheckAt = now;
      todayNavLastCheckAccount = activeAccount;
      // 估值优先：等 live-estimates 估值队列清空后再补净值（上限 120s，超时放行）。
      // 先记账再等待：占住节流槽，避免等待期间 60s 定时器重入产生并发等待。
      await waitForEstimatesIdle(120000);
      // deep=true：today-nav 取不到的基金兜底走「导入 + 全量快照」取 latest_nav。
      // 每只基金每个页面会话只兜底一次（live-estimates 内 navDeepDone 去重），不会反复打服务端。
      await window.refreshTodayNav({ navOnly: true, deep: true }); // 只拉净值，不回落去强拉估值
      if (view === 'overview' || view === 'portfolio') render(view);
    } catch (e) { /* 忽略瞬时网络错误 */ }
  }
  function scheduleTodayNavAutoCheck() {
    if (todayNavTimer) clearInterval(todayNavTimer);
    checkTodayNavOnce(0); // 启动即查一次：解决「晚上打开账户没有真实净值」——内部先等估值队列清空（估值第一优先级）再补净值
    todayNavTimer = setInterval(() => checkTodayNavOnce(20 * 60 * 1000), 60000);
  }

  // 活跃账户变化统一出口：portfolio-tabs / 子账户 tab / 账户行等切换后调用，
  // 按新账户持仓补拉净值（账户变化绕过节流，见 checkTodayNavOnce；同账户 5 分钟节流）。
  window.onActiveAccountChanged = function () {
    checkTodayNavOnce(5 * 60 * 1000);
  };

  window.onAccountTabChange = function (sel) {
    window.__accountTabSelected = sel || 'all';
    // 切账户后按新账户持仓补拉一次（5 分钟节流，避免频繁切换打满请求）
    checkTodayNavOnce(5 * 60 * 1000);
    if (view === 'overview') render('overview');
  };

  function overview(){
    const a = acct() || { name: '', funds: [], strategy: [], closedPositions: [] };
    const effFunds = effectiveFundsOf(a);
    const total = effFunds.reduce((x, f) => x + (Number(f.amount) || 0), 0);
    const day = effFunds.reduce((x, f) => x + todayProfitOf(f), 0);
    title.textContent = '天才交易员上线';
    const selectedTab = window.__accountTabSelected || 'all';
    const showAccountMgmt = selectedTab === 'all';
    const adviceModule = showAccountMgmt ? '' : buildTodayAdviceModule(a);
    const marketIndicesModule = `
      <div class="market-indices" id="market-indices">
        <div class="market-indices-head">
          <span class="eyebrow">行情</span>
        </div>
        <div class="market-indices-grid">加载中…</div>
      </div>
    `;
    root.innerHTML = `
      <div class="kpis">
        <div class="kpi"><span class="kpi-label">当前账户总资产</span><strong class="kpi-value">${money(total)}</strong></div>
        <div class="kpi"><span class="kpi-label">昨日收益</span><strong class="kpi-value">${money(day)}</strong><span class="kpi-sub">${total ? (day / total * 100).toFixed(2) : '0.00'}%</span></div>
        <div class="kpi"><span class="kpi-label">今日收益</span><strong class="kpi-value">0.00</strong><span class="kpi-sub"><span class="estimate-state">估算</span><span>0.00%</span></span></div>
        <div class="kpi"><span class="kpi-label">持有收益</span><strong class="kpi-value">0</strong><span class="kpi-sub">0.00%</span></div>
        <div class="kpi"><span class="kpi-label">累计收益</span><strong class="kpi-value">−9,839</strong><span class="kpi-sub">−19.12%</span></div>
      </div>
      ${marketIndicesModule}
      ${adviceModule}
      ${showAccountMgmt ? `
      <section class="list-section account-section">
        <div class="section-head">
          <div><p class="eyebrow">账户管理</p><h2>选择账户</h2></div>
          <button class="primary" data-action="toggle-edit">${editing ? '完成' : '编辑'}</button>
          ${editing ? '<button class="secondary-button" data-action="add-account">新增账户</button>' : ''}
        </div>
        <div class="account-list">
          ${rootAccountsOf().map(a => {
            const synced = isSyncAccount(a);
            const effFunds = effectiveFundsOf(a);
            const effTotal = effFunds.reduce((x, f) => x + (Number(f.amount) || 0), 0);
            const effDay = effFunds.reduce((x, f) => x + todayProfitOf(f), 0);
            const children = (a.children || []).map(n => s.accounts[n]).filter(Boolean);
            return `
              <div class="account-card ${editing ? 'account-edit-row' : ''}" data-account="${esc(a.name)}">
                ${editing ? '<input type="checkbox" data-check="' + esc(a.name) + '" ' + (selected.has(a.name) ? 'checked' : '') + ' />' : ''}
                <div><b>${esc(a.name)}${synced ? ' <span class="synced-badge">同步</span>' : ''}${children.length ? ` <span class="parent-badge">${children.length} 子账户</span>` : ''}</b>
                  <small>${effFunds.length ? effFunds.length + ' 项持仓' : '暂无持仓'}</small>
                </div>
                <div><strong>${money(effTotal)}</strong><span>${money(effDay)}</span></div>
              </div>
              ${editing ? `
                <div class="account-sub-actions">
                  <button type="button" class="link-btn" data-action="add-sub-account" data-parent="${esc(a.name)}">＋ 新建子账户</button>
                  ${!synced && effFunds.length ? `<button type="button" class="link-btn" data-action="split-by-sector" data-parent="${esc(a.name)}">按板块拆分</button>` : ''}
                </div>` : ''}
              ${children.map(c => `
                <div class="sub-account-card" data-sub-account="${esc(c.name)}">
                  <div><b>${esc(c.name)}</b><small>${c.funds.length ? c.funds.length + ' 项持仓' : '暂无持仓'}</small></div>
                  <div style="display: flex; align-items: center; gap: 10px;">
                    <div style="text-align: right;"><strong>${money(c.funds.reduce((x, f) => x + (Number(f.amount) || 0), 0))}</strong><span>${money(c.funds.reduce((x, f) => x + todayProfitOf(f), 0))}</span></div>
                    ${editing ? `<button type="button" class="link-btn danger-link" data-action="delete-sub-account" data-child="${esc(c.name)}" data-parent="${esc(a.name)}">删除</button>` : ''}
                  </div>
                </div>
              `).join('')}
            `;
          }).join('')}
        </div>
        ${editing ? `<div class="account-delete-bar"><button class="danger-button" data-action="delete" ${!selected.size ? 'disabled' : ''}>删除所选</button><button class="secondary-button" data-action="move-accounts" ${!selected.size ? 'disabled' : ''}>移动</button></div>` : ''}
      </section>
      ` : ''}
    `;
    if (!showAccountMgmt) scheduleTodayAdviceUpdate();
    loadMarketIndices();
  }

  let marketIndicesCache = { data: null, at: 0 };
  let marketIndicesTimer = null;
  // 市场分组（与服务端 INDEX_GROUPS 一致）：cn=A股5、hk=恒生科技、us=美股2。
  // 分组并行请求、哪组先到先渲染（2026-12-01：不等 8 个一起出）。
  const MARKET_GROUPS = ['cn', 'hk', 'us'];
  const MARKET_INDEX_ORDER = ['上证指数', '沪深300', '深证成指', '科创50', '创业板指', '恒生科技', '纳斯达克', '标普500'];
  async function loadMarketIndices(force) {
    const box = document.getElementById('market-indices');
    if (!box) return;
    const grid = box.querySelector('.market-indices-grid');
    const render = (indices, ok) => {
      if (!grid) return;
      if (!ok || !indices || !indices.length) {
        grid.innerHTML = '<span style="color:#86868b;font-size:12px;">行情数据暂不可用</span>';
        return;
      }
      grid.innerHTML = indices.map(item => {
        const pct = Number(item.changePercent);
        const okItem = item.ok && Number.isFinite(pct) && Number.isFinite(Number(item.price));
        const up = pct > 0;
        const color = okItem ? (up ? '#e62c3b' : '#0e9976') : '#86868b';
        const sign = okItem && up ? '+' : '';
        const price = okItem
          ? Number(item.price).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
          : '—';
        const change = okItem ? `${sign}${pct.toFixed(2)}%` : '—';
        const dirCls = okItem ? (up ? ' market-index-up' : ' market-index-down') : '';
        return `
          <div class="market-index-item${dirCls}">
            <span class="market-index-name">${esc(item.name)}</span>
            <strong class="market-index-price">${price}</strong>
            <span class="market-index-change" style="color:${color}">${change}</span>
          </div>`;
      }).join('');
    };
    const now = Date.now();
    // 本地 30s 内已有完整 8 指数 → 直接渲染，不重复请求
    const cached = marketIndicesCache.data;
    if (!force && cached && cached.length >= MARKET_INDEX_ORDER.length && now - marketIndicesCache.at < 30000) {
      render(cached, true);
    } else {
      // 分组渐进渲染：任一组到达即按固定顺序重绘（其余组继续等待）
      const merged = new Map();
      if (cached && cached.length) cached.forEach(i => merged.set(i.name, i)); // 旧数据先上屏占位
      const renderMerged = () => {
        const list = MARKET_INDEX_ORDER.map(n => merged.get(n)).filter(Boolean);
        if (list.length) render(list, true);
      };
      renderMerged();
      const fetchGroup = async (g) => {
        const res = await fetch('/api/market/indices?group=' + g + (force ? '&refresh=1' : ''));
        if (!res.ok) throw new Error('HTTP ' + res.status);
        const data = await res.json();
        ((data && data.indices) || []).forEach(i => { if (i && i.name) merged.set(i.name, i); });
        renderMerged();
      };
      const results = await Promise.allSettled(MARKET_GROUPS.map(fetchGroup));
      const anyOk = results.some(r => r.status === 'fulfilled');
      if (!anyOk) {
        render(null, false);
      } else {
        // 全部组结束后落缓存；缺组时缓存只含已有条目（下次仍会发分组请求补齐）
        marketIndicesCache = {
          data: MARKET_INDEX_ORDER.map(n => merged.get(n)).filter(Boolean),
          at: Date.now()
        };
      }
    }
    // 60 秒后自动刷新；页面已离开该模块则停止
    if (marketIndicesTimer) clearTimeout(marketIndicesTimer);
    marketIndicesTimer = setTimeout(() => {
      if (document.getElementById('market-indices')) loadMarketIndices();
    }, 60000);
  }

  window.refreshMarketIndices = function () { return loadMarketIndices(true); };

  function portfolio(){
    console.log('[PORTFOLIO] init activeAccountId=' + s.getActive());
    title.textContent = s.getActive();
    const a = acct() || { name: '', funds: [], strategy: [], closedPositions: [] };
    console.log('[PORTFOLIO] holdings account=' + (a ? a.name : 'none'));
    const funds = effectiveFundsOf(a);
    const totalAssets = funds.reduce((x, f) => x + (Number(f.amount) || 0), 0);
    const totalProfit = funds.reduce((x, f) => x + (Number(f.holdingProfit ?? f.profit) || 0), 0);
    const totalToday = funds.reduce((x, f) => x + todayProfitOf(f), 0);
    const profitRate = (totalAssets - totalProfit) > 0 ? totalProfit / (totalAssets - totalProfit) : 0;
    // 子账户 tab：父账户显示其子账户；子账户显示父账户下的兄弟子账户 + 返回父账户
    const parentAccount = a.parent ? s.accounts[a.parent] : null;
    const tabOwner = parentAccount || a;
    const childTabs = (tabOwner.children || []).map(n => s.accounts[n]).filter(Boolean);
    let subTabsHtml = '';
    if (childTabs.length) {
      const backChip = parentAccount
        ? `<button type="button" class="sub-tab parent-tab" data-parent-tab="${esc(parentAccount.name)}">← ${esc(parentAccount.name)}</button>`
        : '';
      subTabsHtml = `
        <div class="sub-account-tabs">
          <span class="sub-account-tabs-label">子账户</span>
          ${backChip}
          ${childTabs.map(c => `
            <button type="button" class="sub-tab ${c.name === a.name ? 'active' : ''}" data-sub-tab="${esc(c.name)}">${esc(c.name)}</button>
          `).join('')}
        </div>`;
    }
    root.innerHTML = `
      <section class="list-section holdings-section">
        <div class="section-head">
          <div><p class="eyebrow holdings-count"><span class="desktop-label">持仓 / ${funds.length} 项</span><span class="mobile-label">${funds.length} 项</span></p><h2 class="holdings-title">持仓列表</h2></div>
          <div class="section-head-actions">
            <button class="secondary-button column-customizer-btn" data-action="customize-columns"><span class="desktop-label">自定义表头</span><span class="mobile-label">自定义</span></button>
            ${a.parent ? `<button class="secondary-button add-from-parent-btn" data-action="add-from-parent" title="从父账户添加基金">＋ 父账户基金</button>` : ''}
            <button class="primary add-fund-button" data-action="add-fund">增加基金</button>
          </div>
        </div>
        ${childTabs.length ? `
        <div class="account-totals-row">
          <span>总资产 <b>${money(totalAssets)}</b></span>
          <span>持有收益 <b class="${totalProfit >= 0 ? 'positive' : 'negative'}">${money(totalProfit)}</b></span>
          <span>今日收益 <b class="${totalToday >= 0 ? 'positive' : 'negative'}">${money(totalToday)}</b></span>
          <span>收益率 <b class="${totalProfit >= 0 ? 'positive' : 'negative'}">${(profitRate * 100).toFixed(2)}%</b></span>
        </div>
        ` : ''}
        ${subTabsHtml}
        <div class="holding-head">
          <span data-col-key="fund">基金</span>
          <span data-col-key="todayProfit"><span class="desktop-label">今日收益</span><span class="mobile-label">今日</span></span>
          <span data-col-key="holdingProfit"><span class="desktop-label">持有收益</span><span class="mobile-label">持有</span></span>
          <span data-col-key="amount"><span class="desktop-label">持有金额</span><span class="mobile-label">金额</span></span>
        </div>
        <div class="fund-list">
          ${funds.length ? funds.map(f => `
            <button class="fund-row" data-code="${f.code}" title="${esc(f.name)}">
              <div class="fund-info" data-col-key="fund"><b title="${esc(f.name)}">${esc(f.name)}${f.autoInvest && f.autoInvest.enabled ? '<span style="display:inline-block;background:#1764ff;color:#fff;border-radius:4px;font-size:10px;line-height:1;padding:2px 4px;margin-left:4px;vertical-align:middle;font-weight:600;">定</span>' : ''}</b><small class="fund-meta"><span class="fund-code-text">${f.code}</span><span class="fund-meta-sep"> · </span><span class="fund-sector-text">${esc(f.category)}</span>${f.subAccount ? `<span class="fund-meta-sep"> · </span><span class="fund-sub-tag">${esc(f.subAccount)}</span>` : ''}</small></div>
              <div class="fund-today" data-col-key="todayProfit"><strong>${money2(todayProfitOf(f))}</strong><span>${((f.today * 100).toFixed(2))}%</span></div>
              <div class="fund-est" data-col-key="holdingProfit"><strong>${(f.amount * f.hold > 0 ? '+' : '')}${money2(f.amount * f.hold)}</strong><span>${(f.hold > 0 ? '+' : '')}${((f.hold * 100).toFixed(2))}%</span></div>
              <div class="fund-amount" data-col-key="amount"><strong>${money2(f.amount)}</strong><span>${((((Number.isFinite(f.holdingRate) ? f.holdingRate : f.hold) || 0) * 100).toFixed(2))}%</span></div>
            </button>
          `).join('') : `<div class="empty-state" style="padding:45px 10px;color:#86868b;text-align:center;font-size:13px;">暂无持仓，点击右上角「增加基金」开始管理</div>`}
        </div>
      </section>
    `;
  }
  function analysis(){
    title.textContent = '';
    const a = acct() || { name: '', funds: [], strategy: [], closedPositions: [] };
    const report = buildDecisionReport(a);
    const {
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
      summary,
      rows
    } = report;
    const aiResult = report.aiResult;

    // 只展示今日需要实际操作的基金（buy/sell/t）；持有、观察、未完成分析不进操作列表（既定产品需求）
    const actionRows = rows.filter(r => r.actionType === 'buy' || r.actionType === 'sell' || r.actionType === 't');

    const activeAccountName = a.name || '默认账户';
    const isLocalEngine = localStorage.getItem('AI_ENGINE') === 'local';
    let cachedTime = '';
    let cachedModel = '';
    if (isLocalEngine) {
      cachedModel = '本地规则引擎';
      cachedTime = '实时计算';
    } else {
      cachedTime = localStorage.getItem('LAST_AI_ANALYSIS_TIME_' + activeAccountName) || '';
      cachedModel = localStorage.getItem('LAST_AI_ANALYSIS_MODEL_' + activeAccountName) || '';
      if (!cachedTime) cachedTime = window.lastAnalysisTime || '—';
      if (!cachedModel) cachedModel = localStorage.getItem('AI_MODEL_NAME') || '—';
    }


    let allocHtml = '';
    if (allocations.length > 0) {
      allocHtml = allocations.map(item => `
        <div class="allocation-item" style="margin-bottom: 22px;">
          <div style="display: flex; justify-content: space-between; margin-bottom: 8px; font-size: 14px;">
            <span style="font-weight: 500; color: #1d1d1f;">${esc(item.category)}</span>
            <span style="color: #6e6e73; font-weight: 500;">${item.amountStr} (${item.pctStr})</span>
          </div>
          <div style="height: 6px; background: rgba(0,0,0,0.06); border-radius: 999px; overflow: hidden;">
            <div style="width: ${item.pct}%; height: 100%; background: ${item.color}; border-radius: 999px;"></div>
          </div>
        </div>
      `).join('');
    } else {
      allocHtml = `
        <div class="empty-state" style="padding: 40px 10px; color: #86868b; text-align: center;">
          <span style="font-size: 32px; display: block; margin-bottom: 12px;">📊</span>
          <span>当前账户无持仓，无法生成配置比例</span>
        </div>
      `;
    }

    let strategyHtml = '';
    if (strategyList.length > 0) {
      strategyHtml = `
        <div class="strategy-list" style="display: flex; flex-direction: column; gap: 14px;">
          ${strategyList.map((st, idx) => `
            <div class="strategy-bullet" style="display: flex; align-items: flex-start; gap: 12px; font-size: 14px; line-height: 1.5; color: #1d1d1f;">
              <span style="display: inline-block; width: 6px; height: 6px; background: #1764ff; border-radius: 50%; margin-top: 8px; flex-shrink: 0;"></span>
              <span>${esc(st)}</span>
            </div>
          `).join('')}
        </div>
      `;
    } else {
      strategyHtml = `
        <div class="empty-state" style="padding: 40px 10px; color: #86868b; text-align: center;">
          <svg width="36" height="36" viewBox="0 0 24 24" fill="none" stroke="#86868b" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" style="display: block; margin: 0 auto 12px auto;"><circle cx="12" cy="12" r="10"></circle><line x1="12" y1="16" x2="12" y2="12"></line><line x1="12" y1="8" x2="12.01" y2="8"></line></svg>
          <span>未设立投资策略方针。可在设置中增加策略细则</span>
        </div>
      `;
    }



    root.innerHTML = `
      <section class="analysis-page" style="width: 100% !important; max-width: none !important; margin: 0 !important; padding: 0 !important; box-sizing: border-box !important;">
        <!-- Injected Custom Styles for Animation and Responsiveness -->
        <style>
          @keyframes rotate {
            100% { transform: rotate(360deg); }
          }
          .analysis-page {
            width: 100% !important;
          }
          .analysis-layout-grid {
            display: grid;
            grid-template-columns: 1.5fr 1fr;
            gap: 28px;
            align-items: start;
            width: 100%;
          }
          @media (max-width: 1024px) {
            .analysis-layout-grid {
              grid-template-columns: 1fr;
              gap: 24px;
            }
          }
          @media (max-width: 720px) {
            .analysis-table-wrapper {
              display: none !important;
            }
            .analysis-cards {
              display: flex !important;
            }
          }

          /* Tooltip Details Reset & Styling */
          details.tooltip-details summary::-webkit-details-marker {
            display: none !important;
          }
          details.tooltip-details summary::marker {
            content: "" !important;
            display: none !important;
          }
          details.tooltip-details summary {
            list-style: none !important;
          }
          details.tooltip-details summary:hover {
            background: #1764ff !important;
            color: #ffffff !important;
            transform: scale(1.08);
          }
          details.tooltip-details[open] summary {
            background: #1764ff !important;
            color: #ffffff !important;
          }
        </style>

        <!-- AI建议 Panel (Full-width, and "今日预估组合收益" removed) -->
        <div class="panel" style="padding: 28px; border-radius: 18px; display: flex; flex-direction: column; gap: 24px; background: linear-gradient(135deg, #ffffff 0%, #f9f9fb 100%); border: 1px solid rgba(0,0,0,0.04); box-sizing: border-box; width: 100%; margin-bottom: 28px;">
          <div>
            <div style="display: flex; align-items: center; gap: 8px; margin: 4px 0 6px 0;">
              <h2 style="font-size: 24px; font-weight: 700; color: #1d1d1f; margin: 0;">AI建议</h2>
            </div>
          </div>

          <!-- AI Q&A Window (Moved below subtitle) -->
          <div style="display: flex; flex-direction: column; gap: 10px;">
            <div style="display: flex; align-items: center; gap: 8px;">
              <span style="font-size: 13.5px; font-weight: 600; color: #1d1d1f; display: inline-flex; align-items: center; gap: 4px;">
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="#86868b" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" style="display: inline-block; vertical-align: text-bottom; margin-right: 4px;"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"></path></svg>智能 AI 交互问答与调仓重构
              </span>
              <details class="tooltip-details" style="position: relative; display: inline-block;">
                <summary style="list-style: none; outline: none; cursor: pointer; display: inline-flex; align-items: center; justify-content: center; width: 18px; height: 18px; border-radius: 50%; background: rgba(22, 100, 255, 0.08); color: #1764ff; font-size: 11px; font-weight: 700; border: none; user-select: none; transition: all 0.2s;">
                  ?
                </summary>
                <div class="tooltip-bubble" style="position: absolute; left: 0; top: 24px; z-index: 1000; width: 320px; padding: 14px 18px; border-radius: 12px; background: #ffffff; color: #1d1d1f; box-shadow: 0 8px 32px rgba(0,0,0,0.12); border: 1px solid rgba(0,0,0,0.06); font-size: 13px; line-height: 1.6; font-weight: normal; text-align: left; white-space: normal;">
                  <div style="position: absolute; top: -6px; left: 12px; transform: rotate(45deg); width: 10px; height: 10px; background: #ffffff; border-left: 1px solid rgba(0,0,0,0.06); border-top: 1px solid rgba(0,0,0,0.06);"></div>
                  您可以针对当前投资组合进行提问。例如：“如果我想在下半年降低风险，应当怎么做？”、“增加1万黄金 and 减持一半新能源基金后，配比如何变化？”。AI 将根据提问实时重构诊断总结 and 具体基金建议。
                </div>
              </details>
            </div>
            <div style="display: flex; gap: 10px; align-items: center; width: 100%; flex-wrap: wrap;">
              ${window.innerWidth <= 760 ? `
              <textarea id="ai-question-input" rows="2" placeholder="向 AI 提问，或输入调仓指令（可多只、模糊）：易方达加仓2000 蓝筹减仓一半 中欧医疗清仓" style="flex: 1 1 100%; padding: 12px 14px; border-radius: 8px; border: 1px solid rgba(0,0,0,0.12); font-size: 13px; line-height: 1.5; outline: none; transition: border-color 0.2s; resize: none; font-family: inherit; box-sizing: border-box; min-height: 46px;">${esc(window.lastAIUserQuestion || '')}</textarea>` : `
              <input type="text" id="ai-question-input" value="${esc(window.lastAIUserQuestion || '')}" placeholder="向 AI 提问，或直接输入调仓指令（可多只、模糊）：易方达加仓2000 蓝筹减仓一半 中欧医疗清仓" style="flex: 1; padding: 10px 14px; border-radius: 8px; border: 1px solid rgba(0,0,0,0.12); font-size: 13px; outline: none; transition: border-color 0.2s;" />`}
              <div class="ai-ask-actions" style="display: flex; gap: 10px; align-items: center; ${window.innerWidth <= 760 ? 'width: 100%; justify-content: center;' : ''}">
                <button id="ai-trade-btn" class="primary" style="padding: 10px 18px; border-radius: 8px; font-size: 13px; font-weight: 600; display: inline-flex; align-items: center; justify-content: center; background: #0e9976; color: #fff; border: 0; cursor: pointer; transition: all 0.2s; white-space: nowrap; ${window.innerWidth <= 760 ? 'flex: 1;' : ''}">调仓</button>
                <button id="ai-ask-submit-btn" class="primary" style="padding: 10px 18px; border-radius: 8px; font-size: 13px; font-weight: 600; display: inline-flex; align-items: center; justify-content: center; background: #1764ff; color: #fff; border: 0; cursor: pointer; transition: all 0.2s; white-space: nowrap; ${window.innerWidth <= 760 ? 'flex: 1;' : ''}">提问</button>
                <button id="run-ai-analysis-btn" class="primary" style="padding: 10px 18px; border-radius: 8px; font-size: 13px; font-weight: 600; display: inline-flex; align-items: center; justify-content: center; background: #1764ff; color: #fff; border: 0; cursor: pointer; transition: all 0.2s; box-shadow: 0 4px 12px rgba(22, 100, 255,0.15); white-space: nowrap; ${window.innerWidth <= 760 ? 'flex: 1;' : ''}">
                  <span class="btn-text">诊断</span>
                </button>
              </div>
            </div>
            ${renderThinkingPanelHtml()}
            ${window.lastAIUserQuestion ? `
              <div style="background: rgba(22, 100, 255, 0.03); border: 1px dashed rgba(22, 100, 255, 0.25); padding: 10px 14px; border-radius: 8px; font-size: 12.5px; color: #1764ff; display: flex; justify-content: space-between; align-items: center;">
                <div style="line-height: 1.4;">
                  <strong>当前提问：</strong>"${esc(window.lastAIUserQuestion)}"
                </div>
                <button id="clear-ai-question-btn" style="background: none; border: none; color: #e62c3b; cursor: pointer; font-size: 12px; font-weight: 500; text-decoration: underline; padding: 0; margin-left: 12px; white-space: nowrap;">恢复默认诊断</button>
              </div>
            ` : ''}
          </div>

          <!-- AI 问答回答窗口 -->
          <div id="ai-answer-window-wrapper" style="position: relative; display: none;">
            <button id="close-ai-answer-btn" title="关闭回答" style="position: absolute; top: 6px; right: 6px; z-index: 10; width: 24px; height: 24px; border-radius: 50%; border: none; background: rgba(0,0,0,0.05); color: #666; font-size: 12px; line-height: 1; cursor: pointer; display: flex; align-items: center; justify-content: center; transition: background 0.2s;">✕</button>
            <div id="ai-answer-window" style="background: rgba(255,255,255,0.9); border: 1px solid rgba(0,0,0,0.08); border-radius: 12px; padding: 14px 34px 14px 16px; font-size: 13px; color: #1d1d1f; line-height: 1.7; box-shadow: 0 2px 10px rgba(0,0,0,0.03); white-space: pre-wrap; word-break: break-word;"></div>
          </div>

          ${(() => {
            // 2026-12-08：建议总结时效控制——新交易日（缓存日期≠上海今日）自动关闭旧建议；
            // 用户可点 ✕ 手动关闭当日建议总结；重新「诊断」后立即可见。
            if (isAiAdviceStale(activeAccountName)) {
              const cachedDate = localStorage.getItem('LAST_AI_ANALYSIS_DATE_' + activeAccountName) || '';
              return `
              <div style="background: rgba(134,134,139,0.06); border: 1px dashed rgba(0,0,0,0.14); padding: 12px 16px; border-radius: 8px; font-size: 12.5px; color: #86868b; line-height: 1.6; margin-top: 12px;">
                上一次 AI 诊断生成于 ${cachedDate ? esc(cachedDate) + ' ' : ''}${esc(cachedTime || '')}，非今日结果，建议总结已自动关闭。点击上方「诊断」获取今日最新建议。
              </div>`;
            }
            if (isAiAdviceDismissed(activeAccountName)) return '';
            const adviceInner = renderSummaryModulesHtml(report.summaryStructured) || (summary ? `
              <div style="background: rgba(22, 100, 255, 0.03); border-left: 4px solid #1764ff; padding: 14px 18px; border-radius: 8px; font-size: 13.5px; color: #1d1d1f; line-height: 1.6; margin-top: 12px;">
                <strong>今日操作建议的总结：</strong>${esc(summary)}
              </div>
            ` : '');
            if (!adviceInner) return '';
            return `
              <div style="display: flex; justify-content: flex-end; margin-top: 12px;">
                <button class="ai-summary-close-btn" title="关闭今日建议总结（重新诊断后恢复显示）" style="width: 24px; height: 24px; border-radius: 50%; border: none; background: rgba(0,0,0,0.05); color: #666; font-size: 12px; line-height: 1; cursor: pointer; display: flex; align-items: center; justify-content: center; transition: background 0.2s;">✕</button>
              </div>
              ${adviceInner}
            `;
          })()}

          <!-- 分析来源信息（仅展示模型与时间，已移除健康度/风险评分/组合配比建议） -->
          ${totalAssets > 0 ? `
          <div style="display: flex; align-items: center; gap: 16px; font-size: 11px; color: #86868b;">
            <span>模型: <b style="color: #0e9976; font-weight: 500;">${esc(cachedModel || '—')}</b></span>
            <span>时间: <b style="color: #0e9976; font-weight: 500;">${esc(cachedTime || '—')}</b></span>
          </div>
          ` : ''}

        </div>

        <!-- Today's Operations and Recommendations Panel (Full Width Sibling) -->
        <div class="panel" style="padding: 28px; border-radius: 18px; box-sizing: border-box; width: 100%; margin-bottom: 28px;">
          <div style="display: flex; align-items: center; gap: 8px; margin-bottom: 24px; margin-top: 6px;">
            <h2 style="font-size: 21px; font-weight: 650; margin: 0;">今日具体基金操作建议</h2>
          </div>

          ${funds.length === 0 ? `
            <div style="padding: 40px 10px; text-align: center; color: #86868b;">
              <span style="font-size: 32px; display: block; margin-bottom: 12px;">📈</span>
              <span>当前暂无任何持仓基金。请在“持仓列表”中添加您的第一支基金，即可获得今日诊断及操作建议！</span>
            </div>
          ` : actionRows.length === 0 ? `
            <div style="padding: 40px 10px; text-align: center; color: #86868b;">
              <span style="font-size: 32px; display: block; margin-bottom: 12px;">✅</span>
              <span>今日无需要操作的基金，其余基金均为持有 / 观望，暂无需操作。</span>
            </div>
          ` : `
            <!-- Desktop Table View -->
            <div class="analysis-table-wrapper" style="width: 100%; overflow-x: auto;">
              <table class="analysis-table" style="width: 100%; border-collapse: collapse; text-align: left; font-size: 14px;">
                <thead>
                  <tr style="border-bottom: 1.5px solid rgba(0,0,0,0.08); color: #86868b; font-weight: 500; font-size: 12px; letter-spacing: 0.03em;">
                    <th style="padding: 12px 16px; font-weight: 600; text-align: left; width: 20%;">基金名称 & 代码</th>
                    <th style="padding: 12px 16px; font-weight: 600; text-align: left; width: 15%;">目前仓位 (占比)</th>
                    <th style="padding: 12px 16px; font-weight: 600; text-align: left; width: 12%;">今日估算涨幅</th>
                    <th style="padding: 12px 16px; font-weight: 600; text-align: left; width: 20%;">操作建议</th>
                    <th style="padding: 12px 16px; font-weight: 600; text-align: left; width: 33%;">评估理由</th>
                  </tr>
                </thead>
                <tbody>
                  ${actionRows.map(row => {
                    const { name: fundName, code: fundCode, cat, amount: fundAmount, currentPct, todayRate, isTodayPositive, todayAmount, adviceText, adviceColor, adviceBg, adviceReason } = row;
                    return `
                      <tr style="border-bottom: 1px solid rgba(0,0,0,0.05); transition: background 0.15s;">
                        <td style="padding: 16px; vertical-align: middle;">
                          <div style="font-weight: 600; color: #1d1d1f;">${esc(fundName)}</div>
                          <div style="font-size: 11px; color: #86868b; font-family: monospace; margin-top: 2px;">${fundCode} · ${esc(cat)}</div>
                        </td>
                        <td style="padding: 16px; vertical-align: middle;">
                          <div style="font-weight: 600; color: #1d1d1f;">${money(fundAmount)}</div>
                          <div style="font-size: 12px; color: #6e6e73; margin-top: 2px;">${currentPct.toFixed(2)}%</div>
                        </td>
                        <td style="padding: 16px; vertical-align: middle;">
                          <div style="display: flex; flex-direction: column; align-items: flex-start;">
                            <span style="font-size: 14px; font-weight: 700; color: ${isTodayPositive ? '#e62c3b' : '#0e9976'};">
                              ${isTodayPositive ? '+' : ''}${todayAmount.toFixed(2)}
                            </span>
                            <span style="font-size: 11px; color: #86868b; margin-top: 2px;">
                              ${isTodayPositive ? '+' : ''}${todayRate.toFixed(2)}%
                            </span>
                          </div>
                        </td>
                        <td style="padding: 16px; vertical-align: middle;">
                          <span style="display: inline-block; padding: 6px 12px; border-radius: 20px; font-size: 12.5px; font-weight: 600; color: ${adviceColor}; background: ${adviceBg}; white-space: nowrap;">
                            ${esc(adviceText)}
                          </span>
                        </td>
                        <td style="padding: 16px; vertical-align: middle; color: #6e6e73; font-size: 13px; line-height: 1.4;">
                          ${esc(adviceReason)}
                        </td>
                      </tr>
                    `;
                  }).join('')}
                </tbody>
              </table>
            </div>

            <!-- Mobile Cards View (Hidden on desktop, visible on mobile) -->
            <div class="analysis-cards" style="display: none; flex-direction: column; gap: 16px;">
              ${actionRows.map(row => {
                const { name: fundName, code: fundCode, cat, amount: fundAmount, currentPct, todayRate, isTodayPositive, todayAmount, adviceText, adviceColor, adviceBg, adviceReason } = row;
                return `
                  <div style="background: #f5f5f7; border-radius: 12px; padding: 16px; display: flex; flex-direction: column; gap: 12px; border: 1px solid rgba(0,0,0,0.03);">
                    <div style="display: flex; justify-content: space-between; align-items: flex-start; gap: 8px;">
                      <div>
                        <b style="font-size: 14.5px; color: #1d1d1f; display: block; line-height: 1.3;">${esc(fundName)}</b>
                        <span style="font-size: 11px; color: #86868b; font-family: monospace;">${fundCode} · ${esc(cat)}</span>
                      </div>
                      <span style="display: inline-block; padding: 5px 10px; border-radius: 14px; font-size: 11.5px; font-weight: 600; color: ${adviceColor}; background: ${adviceBg}; white-space: nowrap;">
                        ${esc(adviceText)}
                      </span>
                    </div>

                    <div style="display: grid; grid-template-columns: repeat(2, 1fr); gap: 8px; border-top: 1px solid rgba(0,0,0,0.05); padding-top: 12px; text-align: left;">
                      <div>
                        <span style="font-size: 10px; color: #86868b; display: block; margin-bottom: 2px;">目前持仓</span>
                        <strong style="font-size: 12.5px; color: #1d1d1f; display: block;">${money(fundAmount)}</strong>
                        <span style="font-size: 11px; color: #6e6e73;">${currentPct.toFixed(1)}%</span>
                      </div>
                      <div>
                        <span style="font-size: 10px; color: #86868b; display: block; margin-bottom: 2px;">今日估值</span>
                        <strong style="font-size: 12.5px; font-weight: 700; color: ${isTodayPositive ? '#e62c3b' : '#0e9976'}; display: block;">
                          ${isTodayPositive ? '+' : ''}${todayAmount.toFixed(2)}
                        </strong>
                        <span style="font-size: 11px; color: #86868b;">${isTodayPositive ? '+' : ''}${todayRate.toFixed(2)}%</span>
                      </div>
                    </div>

                    <div style="background: rgba(0,0,0,0.015); padding: 8px 10px; border-radius: 6px; font-size: 11.5px; color: #6e6e73; line-height: 1.4; border-left: 3px solid ${adviceColor};">
                      <strong>评估理由：</strong>${esc(adviceReason)}
                    </div>
                  </div>
                `;
              }).join('')}
            </div>
          `}
        </div>

        <!-- Bottom Grid: Asset Allocation and Investment Strategy (Moved to Bottom) -->
        <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(340px, 1fr)); gap: 28px; margin-top: 28px; width: 100%;">
          <!-- Allocation Analysis -->
          <div class="panel" style="padding: 28px; border-radius: 18px; box-sizing: border-box; width: 100%;">
            <h2 style="font-size: 20px; font-weight: 650; margin-bottom: 8px; margin-top: 6px;">资产配比分析</h2>
            <p style="font-size: 13px; color: #86868b; margin-bottom: 24px; margin-top: 0;">当前账户下的细分大类资产构成比例</p>
            ${allocHtml}
          </div>

          <!-- Operating Strategy -->
          <div class="panel" style="padding: 28px; border-radius: 18px; box-sizing: border-box; width: 100%;">
            <h2 style="font-size: 20px; font-weight: 650; margin-bottom: 8px; margin-top: 6px;">投资操作策略</h2>
            <p style="font-size: 13px; color: #86868b; margin-bottom: 24px; margin-top: 0;">指导当前账户投资纪律的核心方针</p>
            ${strategyHtml}
          </div>
        </div>

        ${closedPositions.length ? `
        <div class="panel" style="padding: 28px; border-radius: 18px; box-sizing: border-box; width: 100%; margin-top: 28px;">
          <h2 style="font-size: 20px; font-weight: 650; margin-bottom: 8px; margin-top: 6px;">已清仓记录</h2>
          <div class="closed-list">
            ${closedPositions.map(c => `
              <div class="closed-row">
                <span>${esc(c.name)} <small>(${esc(c.code)})</small></span>
                <b>${money(Number(c.amount) || 0)}</b>
                <em>${esc(c.closedBefore || '')} · ${esc(c.reason || '清仓')}</em>
              </div>
            `).join('')}
          </div>
        </div>
        ` : ''}
      </section>
    `;
  }

  // ─────────────────────────────────────────────
  // 第三方基金同步（养基宝 / 小倍养基）
  // ─────────────────────────────────────────────
  let providerStatusCache = { yangjibao: null, xiaobeiyangji: null };
  let providerQrTimer = null;

  function providerApi(path, options) {
    const opts = Object.assign({}, options);
    // 默认 20s 超时；诊断类长请求可在 options.timeout 覆盖（毫秒），避免大账户长生成被前端误判为“请求超时”
    const timeoutMs = (opts && Number.isFinite(Number(opts.timeout)) && Number(opts.timeout) > 0) ? Number(opts.timeout) : 20000;
    delete opts.timeout;
    const headers = Object.assign({}, (opts && opts.headers) || {}, window.auth && window.auth.authHeaders ? window.auth.authHeaders() : {});
    // 第三方慢/挂时必须有明确反馈，禁止无限等待（同步按钮「没反应」根因之一）
    const controller = (typeof AbortController === 'function') ? new AbortController() : null;
    const timer = controller ? window.setTimeout(() => controller.abort(), timeoutMs) : null;
    return fetch(path, Object.assign({}, opts, { headers, signal: controller ? controller.signal : undefined }))
      .then(async res => {
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          const err = new Error(data.error || `HTTP ${res.status}`);
          err.status = res.status;
          err.data = data;
          throw err;
        }
        return data;
      })
      .catch(err => {
        if (err && err.name === 'AbortError') {
          const timeoutErr = new Error('请求超时，请稍后重试');
          timeoutErr.timeout = true;
          throw timeoutErr;
        }
        throw err;
      })
      .finally(() => {
        if (timer !== null) window.clearTimeout(timer);
      });
  }

  // ─────────────────────────────────────────────
  // AI 分析授权三按钮（复制API / 测试API / 复制JSON）启用态集中控制。
  // 2026-10-29 定版语义：「生成中」（Token + 数据预热，最长 ~90s）期间三按钮**禁用**，
  // 生成结束（成功或失败）统一恢复——避免生成期间点复制拿到半成品/旧数据造成误解。
  // externalGenInProgress 守卫：生成期间任何异步回调（含 applyExternalStatus 的状态检查）
  // 试图启用都会被拦截，防止竞态把按钮提前解锁。
  // ─────────────────────────────────────────────
  let externalGenInProgress = false;
  function setExternalActionButtonsEnabled(enabled) {
    if (enabled && externalGenInProgress) return; // 生成中禁用不可被异步回调解除
    ['external-copy-api-btn-ai', 'external-test-api-btn-ai', 'external-copy-json-btn'].forEach(id => {
      const btn = document.querySelector('#' + id);
      if (!btn) return;
      btn.disabled = !enabled;
      btn.style.opacity = enabled ? '1' : '0.4';
      btn.style.cursor = enabled ? 'pointer' : 'not-allowed';
      btn.style.pointerEvents = enabled ? 'auto' : 'none';
    });
  }

  // ─────────────────────────────────────────────
  // 剪贴板健壮写入 + 分析导出缓存（120 分钟内复制即时完成）
  // ─────────────────────────────────────────────
  // writeText 要求页面处于前台焦点：等待服务端计算期间窗口失焦会抛 "Document is not focused"。
  // 策略：失败 → window.focus() 重试一次 → 仍失败退回 textarea + execCommand('copy')。
  function copyTextToClipboard(text) {
    return (async () => {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        try {
          await navigator.clipboard.writeText(text);
          return true;
        } catch (clipErr) {
          console.warn('[clipboard] writeText 失败，聚焦后重试:', clipErr && clipErr.message);
        }
        try { window.focus(); } catch (focusErr) { /* 忽略 */ }
        await new Promise(r => setTimeout(r, 80));
        try {
          await navigator.clipboard.writeText(text);
          return true;
        } catch (clipErr2) {
          console.warn('[clipboard] 聚焦重试仍失败，退回 execCommand:', clipErr2 && clipErr2.message);
        }
      }
      try {
        const tempInput = document.createElement('textarea');
        tempInput.value = text;
        tempInput.style.position = 'fixed';
        tempInput.style.opacity = '0';
        document.body.appendChild(tempInput);
        tempInput.select();
        const ok = document.execCommand('copy');
        document.body.removeChild(tempInput);
        return !!ok;
      } catch (execErr) {
        console.warn('[clipboard] execCommand 兜底也失败:', execErr && execErr.message);
        return false;
      }
    })();
  }

  // 分析导出 JSON 结果缓存：同一账户 120 分钟内重复「复制」直接复用，不再触发服务端 90s 级重算。
  // 缓存绑定账户名；超期/解析失败/字段缺失一律视为无缓存（绝不复制过期或错误数据）。
  const ANALYSIS_EXPORT_CACHE_KEY = 'genius_analysis_export_cache_v2'; // v2：holdings 紧凑 {columns, rows} 结构（2026-10-21）
  const ANALYSIS_EXPORT_CACHE_TTL_MS = 120 * 60 * 1000; // 120 分钟
  // 2026-12-17：缓存绑定「本地持仓指纹」——清仓/调仓/加减仓后指纹变化，旧缓存立即作废
  // （此前只绑账户名 + 120 分钟 TTL，清仓后点「复制JSON」仍命中旧数据）。指纹含
  // code/amount/cost/costBasis + 策略 + 清仓记录，与服务端缓存键口径一致。
  function analysisExportLocalFingerprint(accountName) {
    const a = (typeof acct === 'function' && acct()) || null;
    if (!a || String(a.name) !== String(accountName)) return null; // 账户不匹配：禁用缓存
    const funds = Array.isArray(a.funds) ? a.funds : [];
    return JSON.stringify([
      funds.map(f => f ? [f.code, f.amount, f.cost, f.costBasis] : null),
      Array.isArray(a.strategy) ? a.strategy : [],
      Array.isArray(a.closedPositions) ? a.closedPositions : []
    ]);
  }
  function readAnalysisExportCache(accountName) {
    try {
      const raw = localStorage.getItem(ANALYSIS_EXPORT_CACHE_KEY);
      if (!raw) return null;
      const cached = JSON.parse(raw);
      if (!cached || !cached.account || !cached.jsonText || !Number.isFinite(cached.ts)) return null;
      if (cached.account !== accountName) return null;
      if (Date.now() - cached.ts > ANALYSIS_EXPORT_CACHE_TTL_MS) return null;
      // 指纹缺失（旧版本写入的缓存）或与当前本地持仓不一致 → 一律视为无缓存，重新导出
      if (cached.fp !== analysisExportLocalFingerprint(accountName)) return null;
      return cached;
    } catch (cacheErr) {
      return null;
    }
  }
  function writeAnalysisExportCache(accountName, jsonText) {
    try {
      localStorage.setItem(ANALYSIS_EXPORT_CACHE_KEY, JSON.stringify({
        account: accountName, jsonText, ts: Date.now(),
        fp: analysisExportLocalFingerprint(accountName)
      }));
    } catch (cacheErr) {
      console.warn('[analysis-export] 缓存写入失败（不影响本次复制）:', cacheErr && cacheErr.message);
    }
  }
  // 2026-11-20：策略/账户配置变更即失效导出缓存。缓存键只绑定账户名（不含策略指纹），
  // 改策略后直接点「复制JSON」会命中改策略前的旧缓存（服务端已重算，仅本地缓存过期）。
  function clearAnalysisExportCache() {
    try { localStorage.removeItem(ANALYSIS_EXPORT_CACHE_KEY); } catch (e) { /* 忽略 */ }
  }
  // 预热：触发一次完整导出并写入缓存，返回 Promise<boolean>（true=缓存已就绪）。
  // 「生成」按钮会 await 它——按钮保持「生成中…」直到数据真正算好，之后 120 分钟内复制即时完成。
  // 进行中的预热 Promise 会被复制入口复用（用户在预热期间点复制不会触发双重计算）。
  let analysisExportPrewarmPromise = null;
  // jobId（可选，2026-12-01 二轮）：携带时服务端按真实步骤注册进度任务（/api/task-progress
  // 轮询源），「生成」按钮据此外显 0→100 真实进度；不传时行为与旧版完全一致。
  function prewarmAnalysisExportCache(accountName, jobId) {
    if (!accountName) return Promise.resolve(false);
    const p = providerApi(
      `/api/portfolio/analysis-export?account=${encodeURIComponent(accountName)}&compact=1`
        + (jobId ? `&jobId=${encodeURIComponent(jobId)}` : ''),
      { timeout: 120000 }
    ).then(res => {
      if (analysisExportPrewarmPromise === p) analysisExportPrewarmPromise = null;
      if (res && res.success && res.export) {
        writeAnalysisExportCache(accountName, JSON.stringify(res.export, null, 2));
        console.log(`[analysis-export] 缓存已预热（账户「${accountName}」），120 分钟内复制将即时完成`);
        return true;
      }
      return false;
    }).catch(prewarmErr => {
      if (analysisExportPrewarmPromise === p) analysisExportPrewarmPromise = null;
      console.warn('[analysis-export] 预热失败（复制时将正常请求）:', prewarmErr && prewarmErr.message);
      return false;
    });
    analysisExportPrewarmPromise = p;
    return p;
  }

  // ─────────────────────────────────────────────
  // Apple 风格提示 / 弹窗
  // ─────────────────────────────────────────────
  function showToast(message, type = 'success') {
    const old = document.querySelector('.apple-toast');
    if (old) old.remove();
    const toast = document.createElement('div');
    toast.className = 'apple-toast';
    toast.setAttribute('role', 'status');
    const icon = type === 'error' ? '!' : type === 'warning' ? '⚠' : '✓';
    toast.innerHTML = `<span class="apple-toast-icon">${icon}</span><span>${esc(message)}</span>`;
    document.body.appendChild(toast);
    requestAnimationFrame(() => toast.classList.add('visible'));
    setTimeout(() => {
      toast.classList.remove('visible');
      setTimeout(() => toast.remove(), 260);
    }, 2800);
  }

  function showAppleDialog({ title, message = '', okText = '确定', cancelText = '取消', danger = false }) {
    return new Promise(resolve => {
      const overlay = document.createElement('div');
      overlay.className = 'confirm-overlay apple-dialog-overlay';
      overlay.innerHTML = `
        <div class="confirm-dialog apple-dialog" role="alertdialog" aria-modal="true">
          <h2>${esc(title)}</h2>
          ${message ? `<p class="apple-dialog-message">${esc(message)}</p>` : ''}
          <div class="confirm-actions apple-dialog-actions" style="${cancelText ? '' : 'display: flex; justify-content: center;'}">
            ${cancelText ? `<button type="button" class="apple-dialog-cancel" data-role="cancel">${esc(cancelText)}</button>` : ''}
            <button type="button" class="${danger ? 'apple-dialog-danger' : 'primary'}" data-role="ok"${cancelText ? '' : ' style="min-width:159px;"'}>${esc(okText)}</button>
          </div>
        </div>`;
      document.body.appendChild(overlay);
      requestAnimationFrame(() => overlay.classList.add('visible'));
      const close = result => {
        overlay.classList.remove('visible');
        setTimeout(() => overlay.remove(), 180);
        resolve(result);
      };
      overlay.addEventListener('click', e => {
        if (e.target === overlay || e.target.closest('[data-role="cancel"]')) close(false);
        else if (e.target.closest('[data-role="ok"]')) close(true);
      });
    });
  }
  window.showAppleDialog = showAppleDialog;

  function showAppleInputDialog({ title, message = '', placeholder = '', okText = '确定', cancelText = '取消' }) {
    return new Promise(resolve => {
      const overlay = document.createElement('div');
      overlay.className = 'confirm-overlay apple-dialog-overlay';
      overlay.innerHTML = `
        <div class="confirm-dialog apple-dialog" role="dialog" aria-modal="true">
          <h2>${esc(title)}</h2>
          ${message ? `<p class="apple-dialog-message">${esc(message)}</p>` : ''}
          <input class="apple-dialog-input" placeholder="${esc(placeholder)}" value="" autocomplete="off" />
          <div class="confirm-actions apple-dialog-actions">
            <button type="button" class="apple-dialog-cancel" data-role="cancel">${esc(cancelText)}</button>
            <button type="button" class="primary" data-role="ok">${esc(okText)}</button>
          </div>
        </div>`;
      document.body.appendChild(overlay);
      requestAnimationFrame(() => overlay.classList.add('visible'));
      const input = overlay.querySelector('.apple-dialog-input');
      input.focus();
      const close = result => {
        overlay.classList.remove('visible');
        setTimeout(() => overlay.remove(), 180);
        resolve(result);
      };
      const submit = () => {
        const value = input.value.trim();
        if (!value) return;
        close(value);
      };
      overlay.addEventListener('click', e => {
        if (e.target === overlay || e.target.closest('[data-role="cancel"]')) close(null);
        else if (e.target.closest('[data-role="ok"]')) submit();
      });
      input.addEventListener('keydown', e => {
        if (e.key === 'Enter') submit();
        else if (e.key === 'Escape') close(null);
      });
    });
  }

  function showMoveAccountsDialog(sources, targetOptions) {
    return new Promise(resolve => {
      const overlay = document.createElement('div');
      overlay.className = 'confirm-overlay apple-dialog-overlay';
      overlay.innerHTML = `
        <div class="confirm-dialog apple-dialog" role="dialog" aria-modal="true">
          <h2>移动账户</h2>
          <p class="apple-dialog-message">将「${esc(sources.join('、'))}」的持仓移动到目标账户。</p>
          <label style="display: block; margin-top: 16px; font-size: 12px; color: #6e6e73;">目标账户</label>
          <select class="apple-dialog-input" style="width: 100%; margin-top: 6px;">
            ${targetOptions.map(t => `<option value="${esc(t)}">${esc(t)}</option>`).join('')}
          </select>
          <label style="display: flex; align-items: center; gap: 8px; margin-top: 14px; font-size: 13px; color: #1d1d1f; cursor: pointer;">
            <input type="checkbox" id="move-keep-account" /> 移动后保留该账户（复制持仓到目标账户，原账户及持仓保留）
          </label>
          <div class="confirm-actions apple-dialog-actions">
            <button type="button" class="apple-dialog-cancel" data-role="cancel">取消</button>
            <button type="button" class="primary" data-role="ok">移动</button>
          </div>
        </div>`;
      document.body.appendChild(overlay);
      requestAnimationFrame(() => overlay.classList.add('visible'));
      const close = result => {
        overlay.classList.remove('visible');
        setTimeout(() => overlay.remove(), 180);
        resolve(result);
      };
      overlay.addEventListener('click', e => {
        if (e.target === overlay || e.target.closest('[data-role="cancel"]')) close(null);
        else if (e.target.closest('[data-role="ok"]')) {
          close({
            target: overlay.querySelector('select').value,
            keep: overlay.querySelector('#move-keep-account').checked
          });
        }
      });
      overlay.querySelector('select').focus();
    });
  }

  function showAddFromParentDialog(parentFunds, parentName) {
    return new Promise(resolve => {
      const overlay = document.createElement('div');
      overlay.className = 'confirm-overlay apple-dialog-overlay';
      overlay.innerHTML = `
        <div class="confirm-dialog apple-dialog" role="dialog" aria-modal="true">
          <h2>从父账户添加基金</h2>
          <p class="apple-dialog-message">选择「${esc(parentName)}」中的基金添加到当前子账户。</p>
          <div class="parent-fund-picker">
            ${parentFunds.length ? parentFunds.map(f => `
              <label class="parent-fund-item">
                <input type="checkbox" value="${esc(f.code)}" />
                <span><b>${esc(f.name)}</b><small>${f.code} · ${money(Number(f.amount) || 0)}</small></span>
              </label>`).join('') : '<div style="color:#86868b;font-size:13px;">父账户暂无持仓</div>'}
          </div>
          <label style="display:flex;align-items:center;gap:8px;margin-top:12px;font-size:13px;color:#1d1d1f;cursor:pointer;">
            <input type="checkbox" id="add-keep-parent" /> 父账户保留该基金（复制，不移出）
          </label>
          <div class="confirm-actions apple-dialog-actions">
            <button type="button" class="apple-dialog-cancel" data-role="cancel">取消</button>
            <button type="button" class="primary" data-role="ok">添加</button>
          </div>
        </div>`;
      document.body.appendChild(overlay);
      requestAnimationFrame(() => overlay.classList.add('visible'));
      const close = result => {
        overlay.classList.remove('visible');
        setTimeout(() => overlay.remove(), 180);
        resolve(result);
      };
      overlay.addEventListener('click', e => {
        if (e.target === overlay || e.target.closest('[data-role="cancel"]')) close(null);
        else if (e.target.closest('[data-role="ok"]')) {
          const codes = Array.from(overlay.querySelectorAll('.parent-fund-item input:checked')).map(i => i.value);
          if (!codes.length) return;
          close({ codes, copy: overlay.querySelector('#add-keep-parent').checked });
        }
      });
    });
  }

  async function refreshProviderStatus() {
    // 预热：页面加载即发出，顺带唤醒可能处于冷启动的后端实例（Render 免费版空闲休眠）。
    // 超时放宽到 60s，让唤醒过程走完；失败一律吞掉，不影响页面渲染。
    const [yjb, xbyj] = await Promise.all([
      providerApi('/api/provider/yangjibao/status', { timeout: 60000 }).catch(() => null),
      providerApi('/api/provider/xiaobeiyangji/status', { timeout: 60000 }).catch(() => null)
    ]);
    providerStatusCache.yangjibao = yjb;
    providerStatusCache.xiaobeiyangji = xbyj;
  }

  // 同步账户权威数据：从服务端加载并合并进本地状态（标记 accountType=sync，不持久化到 localStorage）
  async function refreshSyncedAccounts() {
    try {
      const data = await providerApi('/api/portfolio/accounts');
      const serverAccounts = data.accounts || [];
      const serverNames = new Set(serverAccounts.map(a => a.name));
      Object.keys(s.accounts).forEach(name => {
        const account = s.accounts[name];
        if (account && isSyncAccount(account) && !serverNames.has(name)) delete s.accounts[name];
      });
      serverAccounts.forEach(acc => {
        acc.accountType = 'sync';
        acc.syncSource = acc.source_name || 'sync';
        delete acc.__source;
        // 同步账户的持仓以服务端为准，但投资策略等本地元数据从备份中恢复
        const meta = (typeof window.getSyncAccountMeta === 'function') ? window.getSyncAccountMeta(acc.name) : null;
        const existing = s.accounts[acc.name];
        // 2026-11-17：meta.strategy 为空数组时不得覆盖已有策略（与 mp1 同语义：非空才算云端权威）
        if (meta && Array.isArray(meta.strategy) && meta.strategy.length) acc.strategy = meta.strategy.slice();
        // P3.19：meta 缺失时回退到内存中已由 applyAccounts 合并的策略，避免登录恢复路径把策略清空
        else if (existing && Array.isArray(existing.strategy) && existing.strategy.length) acc.strategy = existing.strategy.slice();
        else if (!Array.isArray(acc.strategy)) acc.strategy = [];

        // 2026-12-17：持仓「以本地为准」——syncMeta.funds 存在（含空数组=已清仓）时不被
        // 服务端 portfolio 表快照还原：清仓/调仓后点同步不再打回旧持仓（与服务端
        // loadUserAccounts 同一规则，保证本地 UI 与导出 JSON / AI 分析一致）。
        // 2026-12-18（时间戳决胜）：本地快照早于第三方最近一次 import（acc.updatedAt）时
        // 让位给 provider 最新持仓——点「同步」能看到第三方新买入/新清仓的基金。
        // 2026-12-29（echo 误压制修复）：仅当 meta.funds 稳定指纹（code|shares）与服务端
        // 不同（真实本地编辑）才覆盖。echo 快照（指纹一致）让位给服务端最新数据——此前
        // 12-25 echo 快照压制到 12-29，持仓金额不随净值涨跌更新（与支付宝差异大根因）。
        const fundsStableKey = fs => Array.isArray(fs)
          ? fs.map(f => `${f && f.code}|${Number(f && f.shares) || 0}`).sort().join(';')
          : '';
        if (meta && Array.isArray(meta.funds)
          && (Number(meta.fundsUpdatedAt) || 0) >= (Number(acc.updatedAt) || 0)
          && Array.isArray(acc.funds)
          && fundsStableKey(meta.funds) !== fundsStableKey(acc.funds)) {
          acc.funds = meta.funds.map(f => (f && typeof f === 'object') ? Object.assign({}, f) : f);
        }
        // Preserve children array if it exists in memory
        const oldAccount = s.accounts[acc.name];
        if (oldAccount && Array.isArray(oldAccount.children)) {
          acc.children = oldAccount.children.slice();
        }
        
        s.accounts[acc.name] = acc;
      });
      if (typeof window.ensureParentChildHierarchy === 'function') {
        window.ensureParentChildHierarchy();
      }
      // 若当前活动账户已不存在（例如默认账户被删除），回退到第一个可用账户
      if (!s.accounts[s.getActive()]) {
        const first = Object.keys(s.accounts)[0];
        s.setActive(first || '');
      }
      return serverAccounts;
    } catch (e) {
      return [];
    }
  }
  window.refreshSyncedAccounts = refreshSyncedAccounts;
  // 供估值流程判断当前是否已登录第三方（小倍/养基宝）
  window.getProviderConnected = function () {
    return Boolean(
      (providerStatusCache.yangjibao && providerStatusCache.yangjibao.logged_in) ||
      (providerStatusCache.xiaobeiyangji && providerStatusCache.xiaobeiyangji.logged_in)
    );
  };
  // For estimate source switcher: expose provider login status
  window.getProviderStatus = function () {
    return {
      yangjibao: Boolean(providerStatusCache.yangjibao && providerStatusCache.yangjibao.logged_in),
      xiaobeiyangji: Boolean(providerStatusCache.xiaobeiyangji && providerStatusCache.xiaobeiyangji.logged_in)
    };
  };

  // 登录后立即刷新第三方连接状态：否则数据源选择器一直按「未登录」置灰，
  // 必须手动进一次设置页才恢复（用户反馈的「重新登录后切源灰色」根因）。
  window.addEventListener('auth-changed', () => {
    if (window.auth && window.auth.state && window.auth.state.token) {
      refreshProviderStatus().then(() => {
        if (typeof window.refreshDataStatus === 'function') window.refreshDataStatus();
        if (view === 'setting') applyProviderStatus();
      }).catch(() => {});
    }
  });

  // 第三方同步时间显示（2026-11-26 修复 8 小时时差）：
  // 生产库 updated_at 为 TIMESTAMPTZ → JSON 序列化为带 Z 的 UTC ISO 串；本地 SQLite 为无时区 UTC 串。
  // 两者统一按 UTC 解析为 epoch，再渲染成北京时间（Asia/Shanghai），与 mp1 formatShanghaiTime 同规则。
  // 禁止直接字符串切片当本地时间用。
  function fmtSyncTime(input) {
    if (!input) return '—';
    let ts;
    if (input instanceof Date) ts = input.getTime();
    else if (typeof input === 'number') ts = input;
    else {
      let s = String(input).trim();
      if (!s) return '—';
      // 无时区标记的 UTC 串（"2026-11-26 06:54:03"）→ 按 UTC 解析，避免被浏览器当本地时间
      if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2})?/.test(s) && !/[Zz]$|[+-]\d{2}:?\d{2}$/.test(s)) {
        s = s.replace(' ', 'T') + 'Z';
      }
      ts = new Date(s).getTime();
    }
    if (!Number.isFinite(ts)) return '—';
    const d = new Date(ts);
    const sh = new Date(d.getTime() + d.getTimezoneOffset() * 60000 + 8 * 3600000);
    const pad = n => String(n).padStart(2, '0');
    return sh.getFullYear() + '-' + pad(sh.getMonth() + 1) + '-' + pad(sh.getDate()) +
      ' ' + pad(sh.getHours()) + ':' + pad(sh.getMinutes()) + ':' + pad(sh.getSeconds());
  }

  function applyProviderStatus() {
    const yjb = providerStatusCache.yangjibao;
    const yjbConnected = Boolean(yjb && yjb.logged_in);
    const yjbStatus = document.querySelector('#yjb-status-text');
    if (yjbStatus) yjbStatus.textContent = yjbConnected ? '已连接' : '未登录';
    const yjbLoginArea = document.querySelector('#yjb-login-area');
    const yjbConnectedArea = document.querySelector('#yjb-connected-area');
    if (yjbLoginArea) yjbLoginArea.style.display = yjbConnected ? 'none' : 'block';
    if (yjbConnectedArea) {
      yjbConnectedArea.style.display = yjbConnected ? 'block' : 'none';
      const last = yjbConnectedArea.querySelector('#yjb-last-sync');
      if (last) last.textContent = yjb && yjb.last_sync_at ? fmtSyncTime(yjb.last_sync_at) : '—';
    }

    const xbyj = providerStatusCache.xiaobeiyangji;
    const xbyjConnected = Boolean(xbyj && xbyj.logged_in);
    const xbyjStatus = document.querySelector('#xbyj-status-text');
    if (xbyjStatus) xbyjStatus.textContent = xbyjConnected ? '已连接' : '未登录';
    const xbyjLoginArea = document.querySelector('#xbyj-login-area');
    const xbyjConnectedArea = document.querySelector('#xbyj-connected-area');
    if (xbyjLoginArea) xbyjLoginArea.style.display = xbyjConnected ? 'none' : 'block';
    if (xbyjConnectedArea) {
      xbyjConnectedArea.style.display = xbyjConnected ? 'block' : 'none';
      const last = xbyjConnectedArea.querySelector('#xbyj-last-sync');
      if (last) last.textContent = xbyj && xbyj.last_sync_at ? fmtSyncTime(xbyj.last_sync_at) : '—';
    }
  }

  function applyExternalStatus() {
    const statusText = document.querySelector('#external-status-text');
    if (!statusText) return;
    const genBtn = document.querySelector('#external-gen-btn');
    const revokeBtn = document.querySelector('#external-revoke-btn');
    const area = document.querySelector('#external-token-area');
    const apiArea = document.querySelector('#external-api-area');
    const apiUrlAiEl = document.querySelector('#external-api-url-ai');

    // 三个操作按钮（复制API/测试API/复制JSON）的启用态统一走 setExternalActionButtonsEnabled()
    const testResultEl = document.querySelector('#external-test-result');

    if (apiArea) apiArea.style.display = 'block';

    const cachedToken = localStorage.getItem('genius_external_token');
    const cachedTime = localStorage.getItem('genius_external_token_created_at');
    let hasLocalToken = false;
    if (cachedToken && cachedTime) {
      if (Date.now() - Number(cachedTime) < 2 * 3600 * 1000) {
        hasLocalToken = true;
      } else {
        localStorage.removeItem('genius_external_token');
        localStorage.removeItem('genius_external_token_created_at');
      }
    }

    providerApi('/api/external/token/status')
      .then(data => {
        if (data && data.hasToken && hasLocalToken) {
          const apiBase = window.FUND_API_BASE || window.location.origin;
          const fullUrl = `${apiBase}/api/external/analysis/ai?token=${cachedToken}`;
          if (apiUrlAiEl) {
            apiUrlAiEl.textContent = fullUrl;
          }

          const expiryTime = Number(cachedTime) + 2 * 3600 * 1000;
          const minutesLeft = Math.round((expiryTime - Date.now()) / 60000);
          statusText.innerHTML = `已生成 <span style="color: #0e9976; font-weight: 500;">(有效期余 ${minutesLeft} 分钟)</span>`;
          
          if (genBtn) genBtn.style.display = '';
          if (revokeBtn) revokeBtn.style.display = '';

          // 启用三个按钮
          setExternalActionButtonsEnabled(true);
        } else {
          statusText.textContent = '未生成或已过期';
          if (genBtn) genBtn.style.display = '';
          if (revokeBtn) revokeBtn.style.display = 'none';
          if (testResultEl) testResultEl.style.display = 'none';
          
          if (apiUrlAiEl) {
            apiUrlAiEl.innerHTML = '<span style="color: #86868b; font-style: italic;">尚未生成只读 Token，请点击下方“生成”按钮（数据仅保留2小时）。</span>';
          }

          localStorage.removeItem('genius_external_token');
          localStorage.removeItem('genius_external_token_created_at');

          // 禁用三个按钮（仅在确认无有效 Token 时；本地仍持有未过期 Token 时保持可用）
          setExternalActionButtonsEnabled(false);
        }
        if (area) area.style.display = 'none';
      })
      .catch(() => {
        // 2026-10-27：状态检查失败 ≠ Token 失效。本地持有未过期 Token 时（典型场景：
        // 「生成中」服务端正忙于 90s 数据预热，状态请求瞬时失败/超时）按钮保持可用，
        // 不再打成禁用态导致用户在生成期间全程点不了复制API/测试API/复制JSON。
        statusText.textContent = hasLocalToken ? '已生成（状态检查暂时失败，功能不受影响）' : '未登录或获取失败';
        if (hasLocalToken) {
          if (apiUrlAiEl) {
            const apiBase = window.FUND_API_BASE || window.location.origin;
            apiUrlAiEl.textContent = `${apiBase}/api/external/analysis/ai?token=${cachedToken}`;
          }
          if (genBtn) genBtn.style.display = '';
          if (revokeBtn) revokeBtn.style.display = '';
          setExternalActionButtonsEnabled(true);
        } else {
          if (apiUrlAiEl) {
            apiUrlAiEl.innerHTML = '<span style="color: #e62c3b;">无法连接到授权服务器，请确保已登录账户。</span>';
          }
          // 禁用三个按钮
          setExternalActionButtonsEnabled(false);
        }
      });
  }

  // ── 按钮内部进度条（2026-12-01：5 个按钮统一「原按钮内置进度条」交互）──
  // 供本文件 / status-clock.js（刷新净值）/ detail-api.js（更新净值/持仓）共用（三者加载顺序 app-refactor 在前）。
  // 2026-12-01（二轮）：废弃循环加载条——pct 一律来自真实可数子任务（服务端真实步骤 /
  // 真实计数），从 0 → 100 单向推进，绝不到达 100 除非任务真实完成。
  // 视觉（用户截图定版）：按钮内整面填充——未完成部分 = 原色上叠白变浅（轨道），
  // 已完成部分 = 按钮原色（填充层），0→100 从左到右推进；结束后 stop 恢复原样（原色恢复）。
  // start 记录原 innerHTML，stop 时原样恢复（含原文案），成功/失败都必须调用 stop。
  window.btnProgress = {
    start(btn, label, pct) {
      if (!btn || btn.dataset.bpActive === '1') return;
      btn.dataset.bpActive = '1';
      btn.dataset.bpIdleHtml = btn.innerHTML;
      btn.classList.add('bp-active');
      btn.disabled = true;
      btn.setAttribute('aria-busy', 'true');
      // 2026-12-02（用户反馈定版）：五个按钮填充色统一 = 网站标准蓝 #1764ff，统一 0.6 置灰。
      // 深色按钮（生成/同步持仓）：整面填充模式——白字在深色填充上可读，轨道白50%叠原色。
      // 白色/透明按钮（刷新净值/更新净值/更新持仓）：整面实色填充会盖住蓝/黑文字（用户实测），
      // 改「底边细条」模式——按钮保持白底与原文字色（完全可读），进度 = 底边 3px 实色蓝
      // 从左往右推进，轨道 18% 蓝同样清晰可见；进度中观感仍与深色按钮同色系统一。
      let isLight = false;
      try {
        const bg = (getComputedStyle(btn).backgroundColor || '').trim();
        const m = bg.match(/^rgba?\(([^)]+)\)$/);
        if (m) {
          const parts = m[1].split(',').map(s => parseFloat(s));
          const alpha = parts.length === 4 ? parts[3] : 1;
          const bright = (parts[0] + parts[1] + parts[2]) / 3;
          isLight = alpha === 0 || bright >= 200;
        } else {
          isLight = true; // 背景色不可解析（渐变等）按白底处理
        }
      } catch (e) { /* 保持深色模式默认 */ }
      btn.style.opacity = '0.6'; // 统一置灰（五个按钮一致）
      const w = Math.max(0, Math.min(100, pct == null ? 0 : pct));
      if (isLight) {
        // top:auto 抵消 styles.css 中 .bp-track/.bp-fill 的 inset:0/top:0，细条贴底边
        btn.innerHTML = '<span class="bp-label">' + esc(label) + '</span>'
          + '<span class="bp-track" style="top:auto;height:3px;background:rgba(23,100,255,.18)"></span>'
          + '<span class="bp-fill" style="top:auto;height:3px;width:' + w + '%;background:#1764ff"></span>';
      } else {
        btn.innerHTML = '<span class="bp-label">' + esc(label) + '</span>'
          + '<span class="bp-track" style="background:rgba(255,255,255,.5)"></span>'
          + '<span class="bp-fill" style="width:' + w + '%;background:#1764ff"></span>';
      }
    },
    setPct(btn, pct) {
      if (!btn || btn.dataset.bpActive !== '1') return;
      const fill = btn.querySelector('.bp-fill');
      if (fill) fill.style.width = Math.max(0, Math.min(100, pct)) + '%';
    },
    isActive(btn) { return Boolean(btn) && btn.dataset.bpActive === '1'; },
    // 轮询服务端真实进度快照（/api/task-progress，与 AI 诊断同一 job store）。
    // mapPct(snapshot) → 0-100（由调用方按真实步骤/真实计数换算，绝不伪造）。
    // 返回 Promise<'success'|'failed'|'gone'|'stopped'>；stop() 会终止轮询。
    poll(btn, url, mapPct) {
      if (!btn) return Promise.resolve('stopped');
      const state = { timer: null, done: false };
      btn.__bpPoll = state;
      return new Promise(resolve => {
        const finish = result => {
          if (state.done) return;
          state.done = true;
          if (state.timer) clearTimeout(state.timer);
          if (btn.__bpPoll === state) delete btn.__bpPoll;
          resolve(result);
        };
        state.finish = finish;
        let missed = 0; // 404 次数：任务尚未注册（服务端还没开始）或已过期
        const tick = async () => {
          if (state.done || btn.dataset.bpActive !== '1') return finish('stopped');
          try {
            const res = await fetch(url, { cache: 'no-store' });
            const snap = res.ok ? await res.json().catch(() => null) : null;
            if (state.done) return;
            if (snap && snap.success) {
              missed = 0;
              const pct = mapPct ? mapPct(snap) : null;
              if (pct != null) window.btnProgress.setPct(btn, pct);
              if (snap.status === 'success') return finish('success');
              if (snap.status === 'failed') return finish('failed');
            } else {
              missed += 1;
              if (missed > 30) return finish('gone'); // ~20s 内服务端仍未注册任务
            }
          } catch (e) { /* 网络抖动继续轮询 */ }
          if (state.done) return;
          state.timer = setTimeout(tick, 700);
        };
        tick();
      });
    },
    stop(btn) {
      if (!btn || btn.dataset.bpActive !== '1') return;
      const poll = btn.__bpPoll;
      if (poll && poll.finish) poll.finish('stopped');
      delete btn.dataset.bpActive;
      btn.classList.remove('bp-active');
      btn.removeAttribute('aria-busy');
      btn.style.opacity = ''; // 恢复统一置灰前的原透明度
      if (btn.dataset.bpIdleHtml !== undefined) btn.innerHTML = btn.dataset.bpIdleHtml;
      delete btn.dataset.bpIdleHtml;
      btn.disabled = false;
    }
  };

  function runProviderImport(sourceName, overwrite) {
    const names = { yangjibao: '养基宝', xiaobeiyangji: '小倍养基' };
    // 按钮 DOM id 用缩写前缀（yjb / xbyj），与服务端 sourceName（yangjibao / xiaobeiyangji）不同。
    // 之前直接用 sourceName 拼选择器 → querySelector 返回 null → setBusy 全程空转（按钮不变灰、
    // 不变「同步中…」、还能连点）。这里统一做一次映射。
    const prefixes = { yangjibao: 'yjb', xiaobeiyangji: 'xbyj' };
    const prefix = prefixes[sourceName] || sourceName;
    const importBtn = document.querySelector('#' + prefix + '-import-btn');
    const overwriteBtn = document.querySelector('#' + prefix + '-overwrite-btn');
    // 进度条只显示在被点击的按钮内部（同步持仓 / 覆盖重导），另一按钮仅置灰防重
    const progressBtn = overwrite ? overwriteBtn : importBtn;
    // 2026-12-01（二轮）：真实进度——body 携带 jobId，服务端按真实节点写进度
    // （拉取第三方持仓 → 逐账户写入 → 更新同步状态），前端轮询换算 0-100。
    const bpJobId = 'bp-sync-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8);
    const setBusy = busy => {
      [importBtn, overwriteBtn].forEach(btn => {
        if (!btn) return;
        btn.disabled = busy;
        // 2026-12-02（用户定版）：五个按钮统一保留 0.6 置灰（含显示进度条的按钮），
        // btnProgress.start/stop 也会设置/清除 opacity，两处值一致不冲突。
        btn.style.opacity = busy ? '0.6' : '';
        btn.style.cursor = busy ? 'not-allowed' : '';
      });
      if (window.btnProgress) {
        if (busy && progressBtn) window.btnProgress.start(progressBtn, '同步中…', 0);
        if (!busy) [importBtn, overwriteBtn].forEach(btn => window.btnProgress.stop(btn));
      } else {
        // 兜底（helper 缺失时保持原行为不破坏）
        [importBtn, overwriteBtn].forEach(btn => {
          if (!btn) return;
          if (busy && btn.dataset.idleText === undefined) btn.dataset.idleText = btn.textContent;
          const idle = btn.dataset.idleText || (btn === importBtn ? '同步持仓' : '覆盖重导');
          btn.textContent = busy ? '同步中…' : idle;
        });
      }
    };
    // 防重复点击：任一同步进行中直接忽略
    if (importBtn && importBtn.disabled) return Promise.resolve();
    // 2026-12-02（四轮）真 bug 根因：必须先 start（置 bpActive）再 poll。
    // poll 首个 tick 同步执行，若此时 bpActive 尚未置位会立即 finish('stopped')——
    // 轮询从未启动，进度条永远停在 0%（整面浅蓝轨道，无填充推进）。
    setBusy(true);
    const pollDone = (window.btnProgress && progressBtn)
      ? window.btnProgress.poll(
          progressBtn,
          (window.FUND_API_BASE || window.location.origin) + '/api/task-progress?jobId=' + encodeURIComponent(bpJobId),
          snap => {
            if (snap.status === 'success') return 100;
            const steps = {};
            (snap.steps || []).forEach(s => { steps[s.key] = s.status; });
            const cnt = snap.fundProgress || { done: 0, total: 0 };
            const ratio = cnt.total > 0 ? cnt.done / cnt.total : 0;
            // 2026-12-02（三轮）：拉取阶段也按真实可数子任务推进（逐账户拉取真实计数，
            // 与「生成」按钮逐基金计数同一规范）——修复拉取第三方期间长时间停在 5% 的假停滞。
            // 阶段权重：拉取 2→50（逐账户推进）、写入 50→95（逐账户推进）、更新状态 96→98。
            if (steps.touch === 'done') return 98;
            if (steps.persist === 'done') return 96;
            if (steps.persist === 'running') return 50 + 45 * ratio;
            if (steps.fetch === 'done') return 50;
            if (steps.fetch === 'running') return cnt.total > 0 ? 2 + 48 * ratio : 2;
            return 2;
          }
        )
      : Promise.resolve('stopped');
    // 一键同步是重操作（第三方 2~N 次请求 + 服务端写库），且 Render 免费实例空闲后会冷启动
    // （唤醒常需 30~60s）。沿用 providerApi 默认 20s 必然「同步超时」，故单独放宽到 90s。
    return providerApi(`/api/provider/${sourceName}/import`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ overwrite: Boolean(overwrite), jobId: bpJobId }),
      timeout: 90000
    }).then(async data => {
      await pollDone.catch(() => {}).then(() => new Promise(r => setTimeout(r, 350))); // 让 100% 填充可见
      setBusy(false);
      const accountCount = (data.accounts || []).length;
      const fundCount = (data.accounts || []).reduce((sum, a) => sum + (a.funds || []).length, 0);
      await refreshProviderStatus().catch(() => {});
      await refreshSyncedAccounts();
      if (view === 'portfolio' || view === 'overview') render(view);
      showToast(`同步完成：成功导入 ${fundCount} 个基金、${accountCount} 个账户`);
      // 2026-12-08（用户定版）：诊断不自动生成——删除同步完成后的「是否立即进行 AI 分析」
      // 引导弹窗（showAppleDialog → runAiDiagnostics），同步完成仅 toast 提示；
      // 诊断只能由用户在分析页主动点击「诊断」触发。
      return { accountCount, fundCount };
    }).catch(err => {
      setBusy(false);
      if (err.data && err.data.token_expired) {
        showToast('登录已过期，请重新登录后再次同步', 'warning');
      } else if (err && err.timeout) {
        // 前端放弃等待 ≠ 后端失败：服务可能仍在冷启动或第三方仍在响应，
        // 明确告知用户稍等刷新，避免反复点击造成重复导入。
        showToast('响应超时（服务可能正在唤醒），请等待约 1 分钟后刷新页面查看结果', 'error');
      } else {
        showToast(`同步失败：${err.message || '网络错误'}`, 'error');
      }
      refreshProviderStatus().then(() => { if (view === 'setting') applyProviderStatus(); }).catch(() => {});
      throw err;
    });
  }

  // 提问结果持久化：切换视图也不丢失，回来自动恢复（含进行中/完成/失败状态）
  function aiChatStorageKey() {
    const a = (typeof acct === 'function' && acct()) || {};
    return 'LAST_AI_CHAT_' + (a.name || '默认账户');
  }
  function saveAiChatState(state) {
    window.__aiChatState = state;
    try { localStorage.setItem(aiChatStorageKey(), JSON.stringify(state)); } catch (e) {}
  }
  function loadAiChatState() {
    try { return JSON.parse(localStorage.getItem(aiChatStorageKey()) || 'null'); } catch (e) { return null; }
  }
  function clearAiAnswerWindow() {
    saveAiChatState(null);
    const wrapper = document.querySelector('#ai-answer-window-wrapper');
    const box = document.querySelector('#ai-answer-window');
    if (wrapper) wrapper.style.display = 'none';
    if (box) box.textContent = '';
  }
  function restoreAiAnswerWindow() {
    const wrapper = document.querySelector('#ai-answer-window-wrapper');
    const box = document.querySelector('#ai-answer-window');
    if (!wrapper || !box) return;
    const st = loadAiChatState();
    if (!st) return;
    wrapper.style.display = 'block';
    if (st.status === 'loading') box.textContent = st.reply || 'AI 正在思考，请稍候…';
    else if (st.status === 'done') box.textContent = st.reply || 'AI 未返回有效回答';
    else if (st.status === 'error') box.textContent = st.reply || '回答生成失败';
  }
  // AI 问答回答窗口：根据上方提问生成答案（输入“复盘”触发复盘分析）
  function askAiQuestion(question, submitBtn) {
    const a = acct();
    const answerWrapper = document.querySelector('#ai-answer-window-wrapper');
    const answerBox = document.querySelector('#ai-answer-window');
    const nowStr = new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    // 新提问时清除旧回答显示，避免切换账户后仍看到上一个账户的历史回答
    clearAiAnswerWindow();
    // P3.18：本地引擎模式 —— 提问也走本地（不调用外部 AI）
    if (localStorage.getItem('AI_ENGINE') === 'local') {
      const localReply = '本地引擎模式：当前未配置外部 AI 接口。请基于上方「今日操作建议」与持仓数据自行判断。';
      saveAiChatState({ status: 'done', reply: localReply, question: question || '', time: nowStr });
      if (answerWrapper) answerWrapper.style.display = 'block';
      if (answerBox) answerBox.textContent = localReply;
      if (typeof window.showToast === 'function') showToast('本地引擎模式：不调用外部 AI', 'success');
      return;
    }
    // 不论 DOM 是否存在都发起请求；状态存全局/localStorage，切换视图回来可恢复
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.style.opacity = '0.6';
      submitBtn.style.pointerEvents = 'none';
      submitBtn.textContent = '思考中…';
    }
    saveAiChatState({ status: 'loading', reply: 'AI 正在思考，请稍候…', question: question || '', time: nowStr });
    if (answerWrapper) answerWrapper.style.display = 'block';
    if (answerBox) answerBox.textContent = 'AI 正在思考，请稍候…';

    // 开始新一轮思考过程记录
    resetThinking();

    const holdings = effectiveFundsOf(a).map(f => ({
      name: f.name,
      code: f.code,
      amount: Number(f.amount) || 0,
      profit: Number(f.holdingProfit ?? f.profit) || 0,
      today_change: Number((f.today || 0) * (Number(f.amount) || 0)) || 0
    }));
    const isReview = /复盘/.test(question);
    const isBrief = /简短|简答|精简|简略|一句话|不要太长|尽量短|少说|brief|concise/i.test(question || '');

    // ── 思考过程：输入数据 ──
    const __portfolioForSummary = { account: a.name || '默认账户', strategies: a.strategy || [], holdings };
    pushThinking('收集输入数据',
      buildHoldingsSummaryWeb(__portfolioForSummary)
      + (isReview ? '\n模式：今日复盘分析' : `\n用户提问：${question}`)
      + (isBrief ? '\n回答偏好：简短模式' : ''),
      'done');

    const __aiStartTime = Date.now();

    (async () => {
      try {
        // AI 上下文由服务端按需组装（含最近 15 日历史 / 十大持仓）。
        // 前端只发送当前账户最小快照，不再逐只请求 /api/fund/:code（避免一次提问产生 N 个 HTTP 请求）。
        let reviewNote = '复盘分析';
        if (isReview) {
          try {
            const market = await providerApi('/api/market/status');
            reviewNote = market && market.trading_day && (market.time || '') >= '15:00'
              ? '今日已收盘'
              : '今日尚未收盘（当前为盘中数据，以下为盘中复盘）';
          } catch (e) { /* 默认提示 */ }
        }
        // ── 思考过程：组装请求 ──
        pushThinking('组装请求',
          `${isReview ? '复盘模式' : '问答模式'}：当前账户最小快照已发送，AI 上下文（最近 15 日历史 / 十大持仓）由服务端按需组装${reviewNote && isReview ? `\n盘面状态：${reviewNote}` : ''}`,
          'done');

        const aiProvider = localStorage.getItem('AI_PROVIDER') || 'OpenAI';
        const aiBaseURL = localStorage.getItem('AI_BASE_URL') || '';
        const aiModelName = localStorage.getItem('AI_MODEL_NAME') || 'gpt-5-mini';
        const aiAPIKey = window.AI_API_KEY || '';
        const historyKey = a.name || '默认账户';
        let historyArr = [];
        try { historyArr = JSON.parse(localStorage.getItem('LAST_AI_HISTORY_' + historyKey) || '[]'); } catch (e) { historyArr = []; }
        if (!Array.isArray(historyArr)) historyArr = [];

        // ── 思考过程：AI 配置（绝不显示密钥明文）──
        pushThinking('AI 配置',
          `提供商：${aiProvider}\n模型：${aiModelName}\n接口地址：${aiBaseURL || '（默认）'}\n密钥：${aiAPIKey ? '已配置' : '未配置（将无法调用 AI）'}\n请求端点：POST /api/ai/chat${historyArr.length ? `\n继承对话上下文：最近 ${historyArr.length} 轮` : ''}`,
          'done');

        // ── 思考过程：调用 ──
        pushThinking('调用 AI 问答', '请求已发出，等待模型回答...', 'running');

        const data = await providerApi('/api/ai/chat', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            message: question,
            account: { name: a.name || '默认账户', strategies: a.strategy || [], holdings },
            brief: isBrief,
            review: isReview,
            reviewNote,
            history: historyArr.slice(-4),
            config: { provider: aiProvider, baseURL: aiBaseURL, model: aiModelName, apiKey: aiAPIKey, maxTokens: isBrief ? 600 : 1500 }
          })
        });
        finishThinking('回答完成', `AI 已生成回答（耗时 ${Math.round((Date.now() - __aiStartTime) / 1000)} 秒）`, 'done');
        // 诊断流程可能已重新渲染页面，写入时重新获取窗口元素
        saveAiChatState({ status: 'done', reply: data.reply || 'AI 未返回有效回答', question: question || '', time: nowStr });
        const newHistory = historyArr.concat([{ q: question, a: data.reply || '' }]).slice(-4);
        try { localStorage.setItem('LAST_AI_HISTORY_' + historyKey, JSON.stringify(newHistory)); } catch (e) {}
        const freshWrapper = document.querySelector('#ai-answer-window-wrapper');
        const freshBox = document.querySelector('#ai-answer-window');
        if (freshWrapper) freshWrapper.style.display = 'block';
        if (freshBox) freshBox.textContent = data.reply || 'AI 未返回有效回答';
        if (submitBtn) { submitBtn.disabled = false; submitBtn.style.opacity = ''; submitBtn.style.pointerEvents = ''; submitBtn.textContent = '提问'; }
      } catch (err) {
        finishThinking('回答失败',
          `请求异常（${Math.round((Date.now() - __aiStartTime) / 1000)} 秒后失败）：${err.message || '网络错误'}\n常见原因：网络不通 / 服务端超时 / 密钥无效`,
          'failed');
        saveAiChatState({ status: 'error', reply: `回答生成失败：${err.message || '网络错误'}`, question: question || '', time: nowStr });
        const freshWrapper = document.querySelector('#ai-answer-window-wrapper');
        const freshBox = document.querySelector('#ai-answer-window');
        if (freshWrapper) freshWrapper.style.display = 'block';
        if (freshBox) freshBox.textContent = `回答生成失败：${err.message || '网络错误'}`;
        if (submitBtn) { submitBtn.disabled = false; submitBtn.style.opacity = ''; submitBtn.style.pointerEvents = ''; submitBtn.textContent = '提问'; }
      }
    })();
  }

  function showProviderQRModal(sourceName) {
    const names = { yangjibao: '养基宝', xiaobeiyangji: '小倍养基' };
    const overlay = document.createElement('div');
    overlay.className = 'confirm-overlay provider-qr-overlay';
    overlay.innerHTML = `
      <div class="confirm-dialog" style="text-align: center; max-width: 360px;">
        <h2>${names[sourceName] || sourceName}扫码登录</h2>
        <div id="provider-qr-image" style="margin: 18px auto; width: 240px; height: 240px; display: grid; place-items: center; color: #86868b; font-size: 13px;">正在获取二维码…</div>
        <p id="provider-qr-status" style="color: #86868b; font-size: 12px; margin: 0 0 14px 0;">请使用微信扫描二维码完成登录</p>
        <div class="confirm-actions"><button type="button" data-close>取消</button></div>
      </div>`;
    document.body.appendChild(overlay);
    requestAnimationFrame(() => overlay.classList.add('visible'));

    const close = () => {
      if (providerQrTimer) { clearInterval(providerQrTimer); providerQrTimer = null; }
      overlay.classList.remove('visible');
      setTimeout(() => overlay.remove(), 180);
    };
    overlay.addEventListener('click', e => {
      if (e.target === overlay || e.target.closest('[data-close]')) close();
    });

    providerApi(`/api/provider/${sourceName}/qrcode`, { method: 'POST' }).then(qr => {
      const box = overlay.querySelector('#provider-qr-image');
      const img = document.createElement('img');
      img.src = `https://api.qrserver.com/v1/create-qr-code/?size=240x240&data=${encodeURIComponent(qr.qr_url)}`;
      img.width = 240;
      img.height = 240;
      img.alt = '登录二维码';
      img.style.borderRadius = '8px';
      box.innerHTML = '';
      box.appendChild(img);

      const started = Date.now();
      providerQrTimer = setInterval(async () => {
        if (Date.now() - started > 90000) {
          clearInterval(providerQrTimer); providerQrTimer = null;
          const status = overlay.querySelector('#provider-qr-status');
          if (status) status.textContent = '二维码已过期，请重新获取';
          return;
        }
        try {
          const st = await providerApi(`/api/provider/${sourceName}/status?qr_id=${encodeURIComponent(qr.qr_id)}`);
          if (st.state === 'confirmed') {
            clearInterval(providerQrTimer); providerQrTimer = null;
            const status = overlay.querySelector('#provider-qr-status');
            if (status) status.textContent = '登录成功';
            setTimeout(() => {
              close();
              refreshProviderStatus().then(() => { if (view === 'setting') applyProviderStatus(); }).catch(() => {});
              showToast(`${names[sourceName] || sourceName}登录成功`);
            }, 500);
          } else if (st.state === 'expired') {
            clearInterval(providerQrTimer); providerQrTimer = null;
            const status = overlay.querySelector('#provider-qr-status');
            if (status) status.textContent = '二维码已过期，请重新获取';
          }
        } catch (e) { /* 网络波动继续轮询 */ }
      }, 2000);
    }).catch(() => {
      const box = overlay.querySelector('#provider-qr-image');
      if (box) box.textContent = '获取二维码失败，请重试';
    });
  }

  function setting(){
    title.textContent = '';
    const a = acct();
    const strategyList = a.strategy || [];

    const savedProvider = localStorage.getItem('AI_PROVIDER') || 'OpenAI';
    const savedBaseURL = localStorage.getItem('AI_BASE_URL') || '';
    const savedModelName = localStorage.getItem('AI_MODEL_NAME') || 'gpt-5-mini';
    const savedAPIKey = window.AI_API_KEY || '';

    window.settingsCollapsedState = window.settingsCollapsedState || { datasource: true, aimodel: true, providers: true, external: true, strategy: true, dangerzone: true };

    let strategyItemsHtml = '';
    if (strategyList.length > 0) {
      strategyItemsHtml = strategyList.map((st, idx) => `
        <div class="strategy-edit-item" style="display: flex; justify-content: space-between; align-items: center; padding: 12px 0; border-bottom: 1px solid rgba(0,0,0,0.06);">
          <span style="flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 14px; color: #1d1d1f; padding-right: 12px; line-height: 1.4;">${esc(st)}</span>
          <button class="delete-strategy-btn" data-strategy-idx="${idx}" style="background: none; border: 0; color: #e62c3b; font-size: 13px; cursor: pointer; padding: 4px 8px; font-weight: 500;">删除</button>
        </div>
      `).join('');
    } else {
      strategyItemsHtml = `
        <div style="color: #86868b; font-size: 13px; padding: 24px 0; text-align: center;">
          暂无策略方针，可在下方添加以规范投资纪律
        </div>
      `;
    }

    root.innerHTML = `
      <section class="settings-page" style="width: 100% !important; max-width: none !important; margin: 0 !important; padding: 0 !important; box-sizing: border-box !important;">
        <!-- Injected Custom Styles for Responsiveness and Accordion Animations -->
        <style>
          .settings-toggle-header:hover {
            background: #f5f5f7 !important;
          }
          .settings-toggle-header:active {
            background: #e8e8ed !important;
          }
        </style>

        <div style="display: flex; flex-direction: column; gap: 20px; width: 100%;">
          
          <!-- Section 1: Data Source API Configuration -->
          <div class="panel" style="padding: 0; border-radius: 18px; box-sizing: border-box; background: #fff; border: 1px solid rgba(0,0,0,0.06); box-shadow: 0 4px 12px rgba(0,0,0,0.01); overflow: hidden; transition: all 0.25s ease-in-out; width: 100%;">
            <div class="settings-toggle-header" data-panel="datasource" style="display: flex; justify-content: space-between; align-items: center; padding: 20px 24px; cursor: pointer; background: #fafafa; border-bottom: 1px solid rgba(0,0,0,0.04); user-select: none;">
              <div style="display: flex; align-items: center; gap: 12px;">
                <span style="display: inline-flex; align-items: center; justify-content: center; width: 20px; height: 20px; color: #86868b;"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"></circle><line x1="2" y1="12" x2="22" y2="12"></line><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"></path></svg></span>
                <div style="text-align: left;">
                  <h2 style="font-size: 16px; font-weight: 650; margin: 0; color: #1d1d1f;">数据源接口配置</h2>
                  <p style="font-size: 12px; color: #86868b; margin: 2px 0 0 0;">配置全局资产数据的抓取接口基地址，修改后立即应用到估值及详情查询</p>
                </div>
              </div>
              <div style="display: flex; align-items: center; gap: 8px;">
                <span class="toggle-arrow" style="font-size: 14px; color: #86868b; transition: transform 0.2s; transform: ${window.settingsCollapsedState.datasource ? 'rotate(-90deg)' : 'rotate(0deg)'}; font-weight: bold; display: inline-block;">▼</span>
              </div>
            </div>

            <div class="panel-body-datasource" style="display: ${window.settingsCollapsedState.datasource ? 'none' : 'block'}; padding: 24px;">
              <div style="margin-bottom: 16px;">
                <label style="display: block; font-size: 11px; color: #86868b; margin-bottom: 6px;">接口基地址 (API Base URL)</label>
                <div style="display: flex; gap: 10px;">
                  <input type="text" id="api-base-url-input" placeholder="留空默认使用当前服务器地址，例如: http://localhost:3000" 
                         value="${esc(window.FUND_API_BASE || '')}"
                         style="flex: 1; padding: 10px 12px; border: 1px solid rgba(0,0,0,0.12); border-radius: 8px; font-size: 13px; background: #f5f5f7; outline: none; box-sizing: border-box;" />
                  <button class="primary" id="save-api-btn" style="padding: 8px 16px; border-radius: 8px; font-size: 13px; height: 38px; line-height: 1; white-space: nowrap; background: #0e9976; font-weight: 600;">保存</button>
                </div>
              </div>

              <!-- List of currently in-use endpoints (目前已用接口) -->
              <div style="margin-bottom: 18px; padding-top: 14px; border-top: 1px solid rgba(0,0,0,0.06);">
                <span style="font-size: 12.5px; font-weight: 600; color: #1d1d1f; display: block; margin-bottom: 8px;">系统已接入的数据源接口：</span>
                <div style="display: flex; flex-direction: column; gap: 6px; font-size: 12px; font-family: monospace;">
                  <div style="display: flex; justify-content: space-between; align-items: center; background: rgba(0,0,0,0.02); padding: 6px 10px; border-radius: 6px;">
                    <span style="color: #1764ff; font-weight: 600;">[GET] /api/funds</span>
                    <span style="color: #86868b;">全量持仓基金同步</span>
                  </div>
                  <div style="display: flex; justify-content: space-between; align-items: center; background: rgba(0,0,0,0.02); padding: 6px 10px; border-radius: 6px;">
                    <span style="color: #1764ff; font-weight: 600;">[GET] /api/fund/{code}</span>
                    <span style="color: #86868b;">净值及单支基金详情</span>
                  </div>
                  <div style="display: flex; justify-content: space-between; align-items: center; background: rgba(0,0,0,0.02); padding: 6px 10px; border-radius: 6px;">
                    <span style="color: #1764ff; font-weight: 600;">[GET] /api/fund/import/{code}</span>
                    <span style="color: #86868b;">导入新增上市基金</span>
                  </div>
                  <div style="display: flex; justify-content: space-between; align-items: center; background: rgba(0,0,0,0.02); padding: 6px 10px; border-radius: 6px;">
                    <span style="color: #1764ff; font-weight: 600;">[GET] /api/fund/{code}/estimate</span>
                    <span style="color: #86868b;">基金实时净值测算</span>
                  </div>
                  <div style="display: flex; justify-content: space-between; align-items: center; background: rgba(0,0,0,0.02); padding: 6px 10px; border-radius: 6px;">
                    <span style="color: #1764ff; font-weight: 600;">[GET] /api/stock/{code}</span>
                    <span style="color: #86868b;">股票行情即时获取</span>
                  </div>
                </div>
              </div>

              <!-- Interface Testing Area (增加时可以调用/测试) -->
              <div style="padding: 14px; border-radius: 12px; background: rgba(22, 100, 255, 0.03); border: 1px dashed rgba(22, 100, 255, 0.2); margin-top: 14px;">
                <span style="font-size: 13px; font-weight: 600; color: #1764ff; display: flex; align-items: center; gap: 4px; margin-bottom: 6px;">接口连通性测试</span>
                <p style="font-size: 12px; color: #6e6e73; margin: 0 0 10px 0; line-height: 1.4;">输入一个基金代码，即可测试当前或待保存的数据源接口是否能连通并成功调用。</p>
                <div style="display: flex; gap: 8px; margin-bottom: 10px;">
                  <input type="text" id="test-fund-code-input" placeholder="000001" maxlength="6" value="000001"
                         style="width: 100px; padding: 8px 10px; border: 1px solid rgba(0,0,0,0.12); border-radius: 6px; font-size: 12px; background: #fff; text-align: center; font-family: monospace; outline: none; box-sizing: border-box;" />
                  <button class="primary" id="test-api-btn" style="flex: 1; padding: 8px 12px; border-radius: 6px; font-size: 12px; height: 32px; line-height: 1; white-space: nowrap; background: #1764ff; font-weight: 600;">一键测试</button>
                </div>
                <div id="test-api-result" style="display: none; padding: 12px; border-radius: 8px; background: #fff; border: 1px solid rgba(0,0,0,0.06); font-size: 12px; line-height: 1.5; color: #1d1d1f; overflow-x: auto;">
                </div>
              </div>
            </div>
          </div>

          <!-- Section 2: AI Model API Configuration -->
          <div class="panel" style="padding: 0; border-radius: 18px; box-sizing: border-box; background: #fff; border: 1px solid rgba(0,0,0,0.06); box-shadow: 0 4px 12px rgba(0,0,0,0.01); overflow: hidden; transition: all 0.25s ease-in-out; width: 100%;">
            <div class="settings-toggle-header" data-panel="aimodel" style="display: flex; justify-content: space-between; align-items: center; padding: 20px 24px; cursor: pointer; background: #fafafa; border-bottom: 1px solid rgba(0,0,0,0.04); user-select: none;">
              <div style="display: flex; align-items: center; gap: 12px;">
                <span style="display: inline-flex; align-items: center; justify-content: center; width: 20px; height: 20px; color: #86868b;"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="4" width="16" height="16" rx="2" ry="2"></rect><rect x="9" y="9" width="6" height="6"></rect><line x1="9" y1="1" x2="9" y2="4"></line><line x1="15" y1="1" x2="15" y2="4"></line><line x1="9" y1="20" x2="9" y2="23"></line><line x1="15" y1="20" x2="15" y2="23"></line><line x1="20" y1="9" x2="23" y2="9"></line><line x1="20" y1="15" x2="23" y2="15"></line><line x1="1" y1="9" x2="4" y2="9"></line><line x1="1" y1="15" x2="4" y2="15"></line></svg></span>
                <div style="text-align: left;">
                  <h2 style="font-size: 16px; font-weight: 650; margin: 0; color: #1d1d1f;">AI模型接口配置</h2>
                  <p style="font-size: 12px; color: #86868b; margin: 2px 0 0 0;">配置全局 AI 分析服务接口，修改后立即应用到持仓分析、智能建议、风险评估</p>
                </div>
              </div>
              <div style="display: flex; align-items: center; gap: 8px;">
                <span class="toggle-arrow" style="font-size: 14px; color: #86868b; transition: transform 0.2s; transform: ${window.settingsCollapsedState.aimodel ? 'rotate(-90deg)' : 'rotate(0deg)'}; font-weight: bold; display: inline-block;">▼</span>
              </div>
            </div>

            <div class="panel-body-aimodel" style="display: ${window.settingsCollapsedState.aimodel ? 'none' : 'block'}; padding: 24px;">
              <div style="display: flex; flex-direction: column; gap: 16px;">
                <!-- First Part: AI Provider selection -->
                <div>
                  <label style="display: block; font-size: 11px; color: #86868b; margin-bottom: 6px; font-weight: 500;">AI接口商 (AI Provider)</label>
                  <select id="ai-provider-select" style="width: 100%; padding: 10px 12px; border: 1px solid rgba(0,0,0,0.12); border-radius: 8px; font-size: 13px; background: #f5f5f7; outline: none; box-sizing: border-box; color: #1d1d1f; cursor: pointer; height: 38px;">
                    <option value="OpenAI" ${savedProvider === 'OpenAI' ? 'selected' : ''}>OpenAI</option>
                    <option value="DeepSeek" ${savedProvider === 'DeepSeek' ? 'selected' : ''}>DeepSeek</option>
                    <option value="Google Gemini" ${savedProvider === 'Google Gemini' ? 'selected' : ''}>Google Gemini</option>
                    <option value="Moonshot Kimi" ${savedProvider === 'Moonshot Kimi' ? 'selected' : ''}>Moonshot Kimi</option>
                    <option value="Claude" ${savedProvider === 'Claude' ? 'selected' : ''}>Claude</option>
                    <option value="自定义 OpenAI Compatible" ${savedProvider === '自定义 OpenAI Compatible' ? 'selected' : ''}>自定义 OpenAI Compatible</option>
                  </select>
                </div>

                <!-- Second Part: Interface Configuration fields -->
                <div>
                  <label style="display: block; font-size: 11px; color: #86868b; margin-bottom: 6px; font-weight: 500;">API Base URL</label>
                  <input type="text" id="ai-base-url-input" placeholder="留空默认使用官方基地址" 
                         value="${esc(savedBaseURL)}"
                         style="width: 100%; padding: 10px 12px; border: 1px solid rgba(0,0,0,0.12); border-radius: 8px; font-size: 13px; background: #f5f5f7; outline: none; box-sizing: border-box; color: #1d1d1f; height: 38px;" />
                </div>

                <div>
                  <label style="display: block; font-size: 11px; color: #86868b; margin-bottom: 6px; font-weight: 500;">API Key</label>
                  <!-- P3.18：不回填明文 Key（掩码占位）；留空保存 = 保留原 Key -->
                  <input type="password" id="ai-api-key-input" placeholder="已配置则留空保留原 Key，或输入新 Key 覆盖" 
                         value="${savedAPIKey ? '••••••••' : ''}"
                         autocomplete="new-password"
                         style="width: 100%; padding: 10px 12px; border: 1px solid rgba(0,0,0,0.12); border-radius: 8px; font-size: 13px; background: #f5f5f7; outline: none; box-sizing: border-box; color: #1d1d1f; height: 38px;" />
                </div>

                <div>
                  <label style="display: block; font-size: 11px; color: #86868b; margin-bottom: 6px; font-weight: 500;">Model名称 (Model Name)</label>
                  <input type="text" id="ai-model-name-input" placeholder="例如: gpt-5-mini" 
                         value="${esc(savedModelName)}"
                         style="width: 100%; padding: 10px 12px; border: 1px solid rgba(0,0,0,0.12); border-radius: 8px; font-size: 13px; background: #f5f5f7; outline: none; box-sizing: border-box; color: #1d1d1f; height: 38px;" />
                </div>

                <div style="display: flex; justify-content: flex-end; gap: 10px;">
                  <!-- P3.18：「本地引擎」在保存左侧：点击清空 AI 配置并切换 engine=local（规范 secondary-button 样式，与保存等高 44px） -->
                  <button class="secondary-button" id="local-engine-btn" style="min-height: 44px; font-size: 13px; white-space: nowrap;">本地引擎</button>
                  <button class="primary" id="save-ai-config-btn" style="padding: 0 16px; border-radius: 8px; font-size: 13px; font-weight: 600; white-space: nowrap; background: #0e9976; border: 0; color: #fff; cursor: pointer; display: flex; align-items: center; justify-content: center; height: 44px;">保存</button>
                </div>
              </div>

              <!-- Third Part: Supported endpoints list -->
              <div style="padding-top: 14px; border-top: 1px solid rgba(0,0,0,0.06); margin-top: 16px;">
                <span style="font-size: 12.5px; font-weight: 600; color: #1d1d1f; display: block; margin-bottom: 8px;">系统已接入的 AI 接口：</span>
                <div style="display: flex; flex-direction: column; gap: 6px; font-size: 12px; font-family: monospace;">
                  <div style="display: flex; justify-content: space-between; align-items: center; background: rgba(0,0,0,0.02); padding: 6px 10px; border-radius: 6px;">
                    <span style="color: #0e9976; font-weight: 600;">[POST] /api/ai/analyze</span>
                    <span style="color: #86868b;">基金持仓智能分析</span>
                  </div>
                  <div style="display: flex; justify-content: space-between; align-items: center; background: rgba(0,0,0,0.02); padding: 6px 10px; border-radius: 6px;">
                    <span style="color: #0e9976; font-weight: 600;">[POST] /api/ai/chat</span>
                    <span style="color: #86868b;">通用 AI 对话</span>
                  </div>
                  <div style="display: flex; justify-content: space-between; align-items: center; background: rgba(0,0,0,0.02); padding: 6px 10px; border-radius: 6px;">
                    <span style="color: #0e9976; font-weight: 600;">[GET] /api/ai/models</span>
                    <span style="color: #86868b;">获取可用模型列表</span>
                  </div>
                </div>
              </div>

              <!-- Fourth Part: Interface Connection Test Area -->
              <div style="padding: 14px; border-radius: 12px; background: rgba(14, 153, 118, 0.03); border: 1px dashed rgba(14, 153, 118, 0.2); display: flex; flex-direction: column; gap: 10px; margin-top: 16px;">
                <span style="font-size: 13px; font-weight: 600; color: #0e9976; display: flex; align-items: center; gap: 4px;">AI 接口连通性测试</span>
                <p style="font-size: 12px; color: #6e6e73; margin: 0; line-height: 1.4;">点击下方一键测试，将发送测试请求并计算调用响应时长、验证接口连通度。</p>
                
                <div>
                  <label style="display: block; font-size: 11px; color: #86868b; margin-bottom: 4px;">测试问题</label>
                  <input type="text" id="test-ai-question" value="现在几点了"
                         style="width: 100%; padding: 8px 10px; border: 1px solid rgba(0,0,0,0.12); border-radius: 6px; font-size: 12px; background: #fff; outline: none; box-sizing: border-box; color: #1d1d1f; height: 32px;" />
                </div>

                <div style="display: flex; gap: 8px;">
                  <button class="primary" id="test-ai-btn" style="flex: 1; padding: 8px 12px; border-radius: 6px; font-size: 12px; height: 32px; line-height: 1; white-space: nowrap; background: #0e9976; border: 0; color: #fff; font-weight: 600; cursor: pointer; display: flex; align-items: center; justify-content: center;">一键测试</button>
                </div>
                <div id="test-ai-result" style="display: none; padding: 12px; border-radius: 8px; background: #fff; border: 1px solid rgba(0,0,0,0.06); font-size: 12px; line-height: 1.5; color: #1d1d1f; overflow-x: auto; width: 100%; box-sizing: border-box;">
                </div>
              </div>
            </div>
          </div>

          <!-- Section 2.5: Third-party Fund Sync -->
          <div class="panel" style="padding: 0; border-radius: 18px; box-sizing: border-box; background: #fff; border: 1px solid rgba(0,0,0,0.06); box-shadow: 0 4px 12px rgba(0,0,0,0.01); overflow: hidden; transition: all 0.25s ease-in-out; width: 100%;">
            <div class="settings-toggle-header" data-panel="providers" style="display: flex; justify-content: space-between; align-items: center; padding: 20px 24px; cursor: pointer; background: #fafafa; border-bottom: 1px solid rgba(0,0,0,0.04); user-select: none;">
              <div style="display: flex; align-items: center; gap: 12px;">
                <span style="display: inline-flex; align-items: center; justify-content: center; width: 20px; height: 20px; color: #86868b;"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-9-9"></path><polyline points="15 3 21 3 21 9"></polyline><line x1="12" y1="9" x2="12" y2="15"></line><line x1="8" y1="13" x2="16" y2="13"></line></svg></span>
                <div style="text-align: left;">
                  <h2 style="font-size: 16px; font-weight: 650; margin: 0; color: #1d1d1f;">第三方基金同步</h2>
                  <p style="font-size: 12px; color: #86868b; margin: 2px 0 0 0;">养基宝 / 小倍养基一键导入持仓，自动同步估值</p>
                </div>
              </div>
              <div style="display: flex; align-items: center; gap: 8px;">
                <span class="toggle-arrow" style="font-size: 14px; color: #86868b; transition: transform 0.2s; transform: ${window.settingsCollapsedState.providers ? 'rotate(-90deg)' : 'rotate(0deg)'}; font-weight: bold; display: inline-block;">▼</span>
              </div>
            </div>

            <div class="panel-body-providers" style="display: ${window.settingsCollapsedState.providers ? 'none' : 'block'}; padding: 24px;">
              <!-- 养基宝 -->
              <div style="background: #fafafa; border: 1px solid rgba(0,0,0,0.04); border-radius: 12px; padding: 16px; margin-bottom: 16px;">
                <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 10px;">
                  <b style="font-size: 14px; color: #1d1d1f;">养基宝</b>
                  <span id="yjb-status-text" style="font-size: 12px; color: #86868b;">检查中…</span>
                </div>
                <div id="yjb-login-area" style="display: none;">
                  <button class="primary" id="yjb-qrcode-btn" style="width: 100%; padding: 9px 12px; border-radius: 8px; font-size: 13px;">扫码登录</button>
                </div>
                <div id="yjb-connected-area" style="display: none;">
                  <div style="font-size: 12px; color: #6e6e73; margin-bottom: 10px;">最后同步：<b id="yjb-last-sync" style="color: #1d1d1f;">—</b></div>
                  <div style="display: flex; gap: 8px;">
                    <button class="primary" id="yjb-import-btn" style="flex: 1; padding: 8px 12px; border-radius: 8px; font-size: 13px;">同步持仓</button>
                    <button class="secondary-button" id="yjb-overwrite-btn" style="flex: 1; padding: 8px 12px; border-radius: 8px; font-size: 13px;">覆盖重导</button>
                    <button id="yjb-logout-btn" style="flex: 1; padding: 8px 12px; border-radius: 8px; font-size: 13px; background: rgba(230, 44, 59,0.08); color: #e62c3b; border: 1px solid rgba(230, 44, 59,0.2); cursor: pointer; font-weight: 600;">退出登录</button>
                  </div>
                </div>
              </div>

              <!-- 小倍养基 -->
              <div style="background: #fafafa; border: 1px solid rgba(0,0,0,0.04); border-radius: 12px; padding: 16px;">
                <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 10px;">
                  <b style="font-size: 14px; color: #1d1d1f;">小倍养基</b>
                  <span id="xbyj-status-text" style="font-size: 12px; color: #86868b;">检查中…</span>
                </div>
                <div id="xbyj-login-area" style="display: none;">
                  <div style="display: flex; gap: 8px; margin-bottom: 8px;">
                    <input type="tel" id="xbyj-phone" placeholder="手机号" style="flex: 1; padding: 8px 10px; border: 1px solid rgba(0,0,0,0.12); border-radius: 6px; font-size: 13px; background: #fff; outline: none;" />
                    <button class="secondary-button" id="xbyj-sms-btn" style="padding: 8px 12px; border-radius: 6px; font-size: 13px; white-space: nowrap;">验证码</button>
                  </div>
                  <div style="display: flex; gap: 8px;">
                    <input type="text" id="xbyj-code" placeholder="短信验证码" style="flex: 1; padding: 8px 10px; border: 1px solid rgba(0,0,0,0.12); border-radius: 6px; font-size: 13px; background: #fff; outline: none;" />
                    <button class="primary" id="xbyj-login-btn" style="padding: 8px 12px; border-radius: 6px; font-size: 13px;">登录</button>
                  </div>
                  <div style="font-size: 11px; color: #86868b; margin-top: 8px; line-height: 1.5;">收不到验证码？请确认手机号已在「小倍养基」App 注册，并避免频繁点击发送。</div>
                </div>
                <div id="xbyj-connected-area" style="display: none;">
                  <div style="font-size: 12px; color: #6e6e73; margin-bottom: 10px;">最后同步：<b id="xbyj-last-sync" style="color: #1d1d1f;">—</b></div>
                  <div style="display: flex; gap: 8px;">
                    <button class="primary" id="xbyj-import-btn" style="flex: 1; padding: 8px 12px; border-radius: 8px; font-size: 13px;">同步全部</button>
                    <button class="secondary-button" id="xbyj-overwrite-btn" style="flex: 1; padding: 8px 12px; border-radius: 8px; font-size: 13px;">覆盖重导</button>
                    <button id="xbyj-logout-btn" style="flex: 1; padding: 8px 12px; border-radius: 8px; font-size: 13px; background: rgba(230, 44, 59,0.08); color: #e62c3b; border: 1px solid rgba(230, 44, 59,0.2); cursor: pointer; font-weight: 600;">退出登录</button>
                  </div>
                </div>
              </div>
            </div>
          </div>

          <!-- Section 3: Investment Strategy -->
          <div class="panel" style="padding: 0; border-radius: 18px; box-sizing: border-box; background: #fff; border: 1px solid rgba(0,0,0,0.06); box-shadow: 0 4px 12px rgba(0,0,0,0.01); overflow: hidden; transition: all 0.25s ease-in-out; width: 100%;">
            <div class="settings-toggle-header" data-panel="strategy" style="display: flex; justify-content: space-between; align-items: center; padding: 20px 24px; cursor: pointer; background: #fafafa; border-bottom: 1px solid rgba(0,0,0,0.04); user-select: none;">
              <div style="display: flex; align-items: center; gap: 12px;">
                <span style="display: inline-flex; align-items: center; justify-content: center; width: 20px; height: 20px; color: #86868b;"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"></path><rect x="8" y="2" width="8" height="4" rx="1" ry="1"></rect></svg></span>
                <div style="text-align: left;">
                  <h2 style="font-size: 16px; font-weight: 650; margin: 0; color: #1d1d1f;">投资策略方针</h2>
                  <p style="font-size: 12px; color: #86868b; margin: 2px 0 0 0;">规范投资纪律的自定义核心策略条目</p>
                </div>
              </div>
              <div style="display: flex; align-items: center; gap: 8px;">
                <span class="toggle-arrow" style="font-size: 14px; color: #86868b; transition: transform 0.2s; transform: ${window.settingsCollapsedState.strategy ? 'rotate(-90deg)' : 'rotate(0deg)'}; font-weight: bold; display: inline-block;">▼</span>
              </div>
            </div>

            <div class="panel-body-strategy" style="display: ${window.settingsCollapsedState.strategy ? 'none' : 'block'}; padding: 24px;">
              <div style="max-height: 220px; overflow-y: auto; margin-bottom: 18px; padding-right: 6px;">
                ${strategyItemsHtml}
              </div>

              <!-- Add Strategy Input form -->
              <div style="display: flex; gap: 12px; margin-top: 14px;">
                <input type="text" id="new-strategy-input" placeholder="例如：定投沪深300，每次投入500元..." 
                       style="flex: 1; padding: 10px 14px; border: 1px solid rgba(0,0,0,0.12); border-radius: 8px; font-size: 13px; background: #f5f5f7; color: #1d1d1f; outline: none; box-sizing: border-box;" />
                <button class="primary" id="add-strategy-btn" style="padding: 8px 16px; border-radius: 8px; font-size: 13px; height: 38px; line-height: 1; white-space: nowrap;">添加</button>
              </div>
            </div>
          </div>

          <!-- Section 3.5: 只读外部分析 API -->
          <div class="panel" style="padding: 0; border-radius: 18px; box-sizing: border-box; background: #fff; border: 1px solid rgba(0,0,0,0.06); box-shadow: 0 4px 12px rgba(0,0,0,0.01); overflow: hidden; transition: all 0.25s ease-in-out; width: 100%;">
            <div class="settings-toggle-header" data-panel="external" style="display: flex; justify-content: space-between; align-items: center; padding: 20px 24px; cursor: pointer; background: #fafafa; border-bottom: 1px solid rgba(0,0,0,0.04); user-select: none;">
              <div style="display: flex; align-items: center; gap: 12px;">
                <span style="display: inline-flex; align-items: center; justify-content: center; width: 20px; height: 20px; color: #1764ff;"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"></rect><path d="M7 11V7a5 5 0 0 1 10 0v4"></path></svg></span>
                <div style="text-align: left;">
                  <h2 style="font-size: 16px; font-weight: 650; margin: 0; color: #1d1d1f;">AI 分析授权</h2>
                  <p style="font-size: 12px; color: #86868b; margin: 2px 0 0 0;">数据访问 · 只读 Token 供外部 AI 分析使用</p>
                </div>
              </div>
              <div style="display: flex; align-items: center; gap: 8px;">
                <span class="toggle-arrow" style="font-size: 14px; color: #86868b; transition: transform 0.2s; transform: ${window.settingsCollapsedState.external ? 'rotate(-90deg)' : 'rotate(0deg)'}; font-weight: bold; display: inline-block;">▼</span>
              </div>
            </div>
            <div class="panel-body-external" style="display: ${window.settingsCollapsedState.external ? 'none' : 'block'}; padding: 24px;">
              <p style="font-size: 13px; color: #6e6e73; line-height: 1.6; margin: 0 0 14px 0;">把API或者JSON发送给第三方AI 即可分析当日操作建议，内容包含当日估值+15个交易日历史净值+前十大持仓</p>
              <div style="font-size: 13px; color: #1d1d1f; margin-bottom: 12px;">状态：<b id="external-status-text">检查中…</b></div>
              
              <!-- API 地址 Area -->
              <div id="external-api-area" style="display: block; margin-bottom: 18px; padding: 16px; background: #f5f5f7; border-radius: 12px; border: 1px solid rgba(0,0,0,0.06);">
                <!-- AI 专属精简 API -->
                <div style="margin-bottom: 16px;">
                  <div style="font-size: 12px; font-weight: 600; color: #1d1d1f; margin-bottom: 4px; display: flex; align-items: center; gap: 6px;">
                    <span>AI 专属精简 API (首选)</span>
                    <span style="font-size: 10px; font-weight: 500; padding: 1px 5px; border-radius: 4px; background: #e3f2fd; color: #0d47a1;">推荐</span>
                  </div>
                  <div id="external-api-url-ai" style="display: none;"></div>
                  <div style="display: flex; gap: 8px; width: 100%;">
                    <button class="secondary-button" id="external-copy-api-btn-ai" style="flex: 1; padding: 8px 6px; font-size: 11px; border-radius: 6px; cursor: not-allowed; text-align: center; justify-content: center; font-weight: 500; opacity: 0.4; pointer-events: none; display: inline-flex;" disabled>复制API</button>
                    <button class="secondary-button" id="external-test-api-btn-ai" style="flex: 1; padding: 8px 6px; font-size: 11px; border-radius: 6px; cursor: not-allowed; text-align: center; justify-content: center; font-weight: 500; opacity: 0.4; pointer-events: none; display: inline-flex;" disabled>测试API</button>
                    <button class="secondary-button" id="external-copy-json-btn" style="flex: 1; padding: 8px 6px; font-size: 11px; border-radius: 6px; cursor: not-allowed; text-align: center; justify-content: center; font-weight: 500; opacity: 0.4; pointer-events: none; display: inline-flex;" disabled>复制JSON</button>
                  </div>
                </div>

                <!-- Test Result Box -->
                <div id="external-test-result" style="display: none; padding: 12px; background: #fff; border-radius: 8px; border: 1px solid rgba(0,0,0,0.05); font-size: 12px; line-height: 1.6; color: #1d1d1f;"></div>
              </div>

              <div style="display: flex; gap: 8px;">
                <button class="primary" id="external-gen-btn" style="flex: 1; padding: 8px 12px; border-radius: 8px; font-size: 13px;">生成</button>
                <button id="external-revoke-btn" style="flex: 1; padding: 8px 12px; border-radius: 8px; font-size: 13px; background: rgba(230, 44, 59,0.08); color: #e62c3b; border: 1px solid rgba(230, 44, 59,0.2); cursor: pointer; font-weight: 600; display: none;">撤销</button>
              </div>
              <div id="external-token-area" style="display: none;">
                <input type="text" id="external-token-input" readonly />
              </div>
            </div>
          </div>

          <!-- Section 4: Danger Zone -->
          <div class="panel" style="padding: 0; border-radius: 18px; box-sizing: border-box; background: #fff; border: 1px solid rgba(230, 44, 59, 0.15); box-shadow: 0 4px 12px rgba(230, 44, 59, 0.01); overflow: hidden; transition: all 0.25s ease-in-out; width: 100%;">
            <div class="settings-toggle-header" data-panel="dangerzone" style="display: flex; justify-content: space-between; align-items: center; padding: 20px 24px; cursor: pointer; background: rgba(230, 44, 59, 0.02); border-bottom: 1px solid rgba(230, 44, 59, 0.08); user-select: none;">
              <div style="display: flex; align-items: center; gap: 12px;">
                <span style="display: inline-flex; align-items: center; justify-content: center; width: 20px; height: 20px; color: #e62c3b;"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"></path><line x1="12" y1="9" x2="12" y2="13"></line><line x1="12" y1="17" x2="12.01" y2="17"></line></svg></span>
                <div style="text-align: left;">
                  <h2 style="font-size: 16px; font-weight: 650; margin: 0; color: #e62c3b;">危险区域</h2>
                  <p style="font-size: 12px; color: #86868b; margin: 2px 0 0 0;">清空浏览器本地 LocalStorage 存储并进行数据重置</p>
                </div>
              </div>
              <div style="display: flex; align-items: center; gap: 8px;">
                <span class="toggle-arrow" style="font-size: 14px; color: #e62c3b; transition: transform 0.2s; transform: ${window.settingsCollapsedState.dangerzone ? 'rotate(-90deg)' : 'rotate(0deg)'}; font-weight: bold; display: inline-block;">▼</span>
              </div>
            </div>

            <div class="panel-body-dangerzone" style="display: ${window.settingsCollapsedState.dangerzone ? 'none' : 'block'}; padding: 24px;">
              <button id="reset-storage-btn" style="width: 100%; padding: 12px; border-radius: 8px; font-size: 13px; background: rgba(230, 44, 59,0.08); color: #e62c3b; border: 1px solid rgba(230, 44, 59,0.2); cursor: pointer; font-weight: 600; text-align: center; display: block;">清空并恢复出厂默认值</button>
            </div>
          </div>

        </div>
      </section>
    `;
    applyProviderStatus();
    refreshProviderStatus().then(() => { if (view === 'setting') applyProviderStatus(); }).catch(() => {});
    applyExternalStatus();
  }

  function render(v){
    view=v||view;
    document.querySelectorAll('.nav-tab').forEach(b=>b.classList.toggle('active',b.dataset.view===view));
    if(view==='overview') {
      overview();
    } else if(view==='portfolio') {
      portfolio();
    } else if(view==='analysis') {
      analysis();
      restoreAiAnswerWindow();
    } else if(view==='setting') {
      setting();
    } else {
      overview();
    }
  }

  // 匹配调仓指令中的基金（支持简称/部分名称，如“易方达加仓2000”）
  function matchesFundQuery(f, query) {
    if (!f || !f.name || !query) return false;
    if (query.includes(f.name)) return true;
    const cleanName = String(f.name).replace(/(混合|A|C|债券|股票|基金|指数|ETF|联接|QDII|LOF)/gi, '').trim();
    if (cleanName.length >= 2 && query.includes(cleanName)) return true;
    const keywords = (String(query).replace(/(加仓|增持|买入|减仓|减持|卖出|清仓|全部|一半|半仓|定投|元|万|块|日|号|今天|昨天|明天|调整|操作|调仓|改为|至|由|从|到|后|前|和|的|在|把|将|第|个|只|次|基金|账户|组合)/g, '').match(/[\u4e00-\u9fa5]{2,}/g) || []);
    return keywords.some(kw => String(f.name).includes(kw) || cleanName.includes(kw));
  }

  // 解析并执行调仓指令（加仓/减仓/清仓）。仅由“调仓”按钮触发，不调用 AI。
  function applyTradeInstruction(userQuery) {
    const a = acct();
    if (!a || !userQuery || !a.funds || !a.funds.length) return { acted: false, actionMsg: '' };
    let acted = false;
    let actionMsg = '';
    a.funds.forEach(f => {
      const matchedByName = matchesFundQuery(f, userQuery);
      const matchedByCode = f.code && userQuery.includes(String(f.code));
      if (!matchedByName && !matchedByCode) return;
      if (/(减仓一半|卖出一半|减半|减持一半|减仓50%|减持50%|卖出50%)/.test(userQuery)) {
        const oldAmt = f.amount;
        f.amount = Number((f.amount * 0.5).toFixed(2));
        acted = true;
        actionMsg += `\n- 【减仓一半】已将【${f.name}】持仓金额由 ${oldAmt.toLocaleString()} 调整为 ${f.amount.toLocaleString()}。`;
      } else if (/(清仓|全部卖出|卖出全部|减仓100%|全部减掉)/.test(userQuery)) {
        const oldAmt = f.amount;
        f.amount = 0;
        acted = true;
        actionMsg += `\n- 【清仓退出】已将【${f.name}】（原金额 ${oldAmt.toLocaleString()}）清空（设为 0）。`;
      } else if (/(减仓|减持|卖出|减仓占比|减仓比例)(\d+)%/.test(userQuery)) {
        const match = userQuery.match(/(减仓|减持|卖出|减仓占比|减仓比例)(\d+)%/);
        const pct = parseFloat(match[2]);
        if (pct > 0 && pct <= 100) {
          const oldAmt = f.amount;
          const ratio = (100 - pct) / 100;
          f.amount = Number((f.amount * ratio).toFixed(2));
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
          acted = true;
          actionMsg += `\n- 【加仓 ${val.toLocaleString()}】已将【${f.name}】持仓金额由 ${oldAmt.toLocaleString()} 增加至 ${f.amount.toLocaleString()}。`;
        }
      }
    });
    if (acted) window.savePortfolioState?.();
    return { acted, actionMsg };
  }

  // 在指令文本中定位某只基金的命中区间（用于把指令按基金切分成“各自的动作片段”）
  function findFundSpan(query, f) {
    if (!f || !f.name || !query) return null;
    const name = String(f.name);
    const candidates = [];
    if (name && query.includes(name)) {
      const i = query.indexOf(name);
      candidates.push({ start: i, end: i + name.length, text: name });
    }
    if (f.code && query.includes(String(f.code))) {
      const i = query.indexOf(String(f.code));
      candidates.push({ start: i, end: i + String(f.code).length, text: String(f.code) });
    }
    // 去后缀后的名称（A/C/混合/债券…），支持模糊简称
    const cleanName = name.replace(/(混合|A|C|债券|股票|基金|指数|ETF|联接|QDII|LOF|货币|精选|积极|稳健|价值|成长|灵活|配置)/gi, '').trim();
    if (cleanName.length >= 2 && query.includes(cleanName)) {
      const i = query.indexOf(cleanName);
      candidates.push({ start: i, end: i + cleanName.length, text: cleanName });
    }
    if (!candidates.length) {
      // 关键词模糊：从指令里抽取中文字符，命中基金名/清理名
      const kws = (query.replace(/(加仓|增持|买入|减仓|减持|卖出|清仓|全部|一半|半仓|定投|元|万|块|日|号|今天|昨天|明天|调整|操作|调仓|改为|至|由|从|到|后|前|和|的|在|把|将|第|个|只|次|基金|账户|组合)/g, '').match(/[\u4e00-\u9fa5]{2,}/g)) || [];
      let best = null;
      for (const kw of kws) {
        if (name.includes(kw) || cleanName.includes(kw)) {
          const i = query.indexOf(kw);
          if (!best || kw.length > best.text.length) best = { start: i, end: i + kw.length, text: kw };
        }
      }
      if (best) candidates.push(best);
    }
    if (!candidates.length) return null;
    // 选最长命中，定位最准确
    candidates.sort((a, b) => (b.end - b.start) - (a.end - a.start));
    return candidates[0];
  }

  // 解析单只基金片段里的动作（加仓/减仓/清仓）
  function parseActionFromTail(tail, oldAmount) {
    const amt = Number(oldAmount) || 0;
    if (/(清仓|全部卖出|卖出全部|减仓100%|全部减掉|清掉|清空)/.test(tail)) {
      return { label: '清仓', newAmount: 0 };
    }
    if (/(减仓一半|卖出一半|减半|减持一半|减仓50%|减持50%|卖出50%|半仓)/.test(tail)) {
      return { label: '减仓一半', newAmount: Number((amt * 0.5).toFixed(2)) };
    }
    let m = tail.match(/(减仓|减持|卖出|减仓占比|减仓比例)(\d+(?:\.\d+)?)\s*%/);
    if (m) {
      const pct = parseFloat(m[2]);
      if (pct > 0 && pct <= 100) return { label: `减仓 ${pct}%`, newAmount: Number((amt * (100 - pct) / 100).toFixed(2)) };
    }
    m = tail.match(/(加仓|增持|买入)(\d+(?:\.\d+)?)\s*%/);
    if (m) {
      const pct = parseFloat(m[2]);
      if (pct > 0) return { label: `加仓 ${pct}%`, newAmount: Number((amt * (100 + pct) / 100).toFixed(2)) };
    }
    m = tail.match(/(减仓|减持|卖出)(\d+(?:\.\d+)?)\s*(元|万)?/);
    if (m) {
      let val = parseFloat(m[2]);
      if (m[3] === '万') val *= 10000;
      if (val > 0) return { label: `减仓 ${val.toLocaleString()}`, newAmount: Number(Math.max(0, amt - val).toFixed(2)) };
    }
    m = tail.match(/(加仓|增持|买入)(\d+(?:\.\d+)?)\s*(元|万)?/);
    if (m) {
      let val = parseFloat(m[2]);
      if (m[3] === '万') val *= 10000;
      if (val > 0) return { label: `加仓 ${val.toLocaleString()}`, newAmount: Number((amt + val).toFixed(2)) };
    }
    return null;
  }

  // 把一条指令解析成多只基金的调仓计划（支持模糊、多只、各自动作）
  function parseTrades(userQuery) {
    const a = acct();
    if (!a || !a.funds || !a.funds.length) return [];
    const q = String(userQuery).trim();
    if (!q) return [];

    // 1. 找出所有基金在指令中的命中区间
    const spans = [];
    a.funds.forEach(f => {
      const span = findFundSpan(q, f);
      if (span) spans.push({ fund: f, start: span.start, end: span.end });
    });
    if (!spans.length) return [];

    // 2. 按起点排序，解决重叠（重叠时保留更具体的那只）
    spans.sort((x, y) => x.start - y.start || (y.end - y.start) - (x.end - x.start));
    const dedup = [];
    const seen = new Set();
    for (const s of spans) {
      const key = (s.fund.code || '') + '|' + s.fund.name;
      if (seen.has(key)) continue;
      // 丢弃与已选区间重叠的较短区间
      const overlap = dedup.some(d => s.start < d.end && d.start < s.end);
      if (overlap) continue;
      seen.add(key);
      dedup.push(s);
    }

    // 3. 为每只基金划分其对应的动作片段并解析（支持"动作在前"如"清仓 XX" 和 "动作在后"如"XX 清仓"）
    const trades = [];
    for (let i = 0; i < dedup.length; i++) {
      const s = dedup[i];
      const prevEnd = (i > 0) ? dedup[i - 1].end : 0;
      const nextStart = (i + 1 < dedup.length) ? dedup[i + 1].start : q.length;
      const prefix = q.slice(prevEnd, s.start);   // 基金名之前的文本（如"清仓 "）
      const tail   = q.slice(s.end, nextStart);     // 基金名之后的文本（如" 减仓一半"）
      // 优先从后缀解析（"XX基金 减仓一半"更常见）；无结果则从前缀解析（"清仓 XX基金"）
      let action = parseActionFromTail(tail, s.fund.amount);
      if (!action) action = parseActionFromTail(prefix, s.fund.amount);
      if (action) {
        trades.push({
          fund: s.fund,
          actionLabel: action.label,
          oldAmount: Number(s.fund.amount) || 0,
          newAmount: action.newAmount
        });
      }
    }
    return trades;
  }

  // 二次确认弹窗：列出每只基金的目标金额，支持就地修改后再执行
  function openTradeConfirmModal(trades) {
    return new Promise(resolve => {
      const overlay = document.createElement('div');
      overlay.className = 'confirm-overlay apple-dialog-overlay trade-confirm-overlay';
      const rows = trades.map((t, i) => {
        const delta = Number((t.newAmount - t.oldAmount).toFixed(2));
        const deltaText = delta === 0 ? '不变' : (delta > 0 ? `+${delta.toLocaleString()}` : delta.toLocaleString());
        const deltaColor = delta === 0 ? '#86868b' : (delta > 0 ? '#0e9976' : '#e62c3b');
        return `
          <div class="trade-row" data-idx="${i}">
            <div class="trade-fund">
              <div class="trade-name">${esc(t.fund.name || t.fund.code)}</div>
              <div class="trade-code">${esc(t.fund.code || '')}</div>
            </div>
            <div class="trade-action">${esc(t.actionLabel)}</div>
            <div class="trade-amounts">
              <div class="trade-old">现 ${Number(t.oldAmount).toLocaleString()}</div>
              <div class="trade-arrow">→</div>
              <div class="trade-new">
                <input type="number" class="trade-new-input" data-idx="${i}" value="${t.newAmount}" min="0" step="0.01" />
                <span class="trade-delta" style="color: ${deltaColor};">${deltaText}</span>
              </div>
            </div>
          </div>`;
      }).join('');
      overlay.innerHTML = `
        <div class="confirm-dialog apple-dialog trade-confirm-dialog" role="alertdialog" aria-modal="true">
          <h2>确认调仓操作</h2>
          <p class="apple-dialog-message">请核对每只基金的调仓金额，<b>目标金额可直接修改</b>，确认无误后执行。</p>
          <div class="trade-list">${rows}</div>
          <div class="confirm-actions apple-dialog-actions">
            <button type="button" class="apple-dialog-cancel" data-role="cancel">取消</button>
            <button type="button" class="primary" data-role="ok">确认</button>
          </div>
        </div>`;
      document.body.appendChild(overlay);
      requestAnimationFrame(() => overlay.classList.add('visible'));

      const close = result => {
        overlay.classList.remove('visible');
        setTimeout(() => overlay.remove(), 180);
        resolve(result);
      };
      overlay.addEventListener('click', e => {
        if (e.target === overlay) return; // 点遮罩不关闭，防误触
        if (e.target.closest('[data-role="cancel"]')) { close(null); return; }
        if (e.target.closest('[data-role="ok"]')) {
          const edited = trades.map((t, i) => {
            const inp = overlay.querySelector('.trade-new-input[data-idx="' + i + '"]');
            let v = inp ? parseFloat(inp.value) : t.newAmount;
            if (isNaN(v) || v < 0) v = t.newAmount;
            return { ...t, newAmount: Number(v.toFixed(2)) };
          });
          close(edited);
        }
      });
    });
  }

  // ─────────────────────────────────────────────
  // 思考过程（深度思考样式，可展开折叠；与 mp1 分析页同构）
  // 状态存 window.aiThinkingSteps，跨 render 保留；不含任何密钥明文
  // ─────────────────────────────────────────────
  function nowTimeStr() {
    return new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
  }

  function resetThinking() {
    window.aiThinkingSteps = [];
    window.aiThinkingExpanded = true;
    window.aiPanelClosed = false; // 新一轮思考：若上一轮被用户关闭，自动恢复显示
    renderThinkingPanelDom();
  }

  function pushThinking(title, detail, status) {
    if (!Array.isArray(window.aiThinkingSteps)) window.aiThinkingSteps = [];
    window.aiThinkingSteps.push({
      title: title || '',
      detail: detail || '',
      status: status || 'done', // running | done | failed
      time: nowTimeStr()
    });
    renderThinkingPanelDom();
  }

  // 结束最近一个 running 步骤（若最后一个不是 running 则视为新增）
  function finishThinking(title, detail, status) {
    if (!Array.isArray(window.aiThinkingSteps)) window.aiThinkingSteps = [];
    const last = window.aiThinkingSteps[window.aiThinkingSteps.length - 1];
    if (last && last.status === 'running') {
      last.title = title || last.title;
      last.detail = detail || last.detail;
      last.status = status || 'done';
      last.time = nowTimeStr();
    } else {
      window.aiThinkingSteps.push({ title: title || '', detail: detail || '', status: status || 'done', time: nowTimeStr() });
    }
    renderThinkingPanelDom();
  }

  // 持仓输入数据摘要（诊断 / 提问共用）
  function buildHoldingsSummaryWeb(portfolio) {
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
  }

  function renderThinkingPanelHtml() {
    // 2026-12-01（三轮合并）：原「思考过程」（前置刷新步骤）与「诊断进度 · model」（6 步
    // 真实进度）是上下两个并列面板，视觉割裂。现合并为单一「思考过程」模块：
    // - 头部右侧 = 真实状态（诊断成功/失败/进行中 · 已耗时 N 秒）+ 折叠切换 + 关闭按钮；
    // - 正文 = 进度条（诊断链路时）+ 前置思考步骤 + 6 步真实进度 + AI 流式输出 + 失败重试提示；
    // - 可折叠（window.aiThinkingExpanded）、可关闭（window.aiPanelClosed，新一轮自动恢复）。
    if (window.aiPanelClosed) return '';
    const steps = Array.isArray(window.aiThinkingSteps) ? window.aiThinkingSteps : [];
    const pst = window.aiProgressState;
    if (!steps.length && !pst) return '';

    const thinkItems = steps.map(s => `
      <div class="think-step">
        <div class="think-step-head">
          <span class="think-dot ${esc(s.status || 'done')}"></span>
          <span class="think-step-title ${esc(s.status || 'done')}">${esc(s.title)}</span>
          <span class="think-step-time">${esc(s.time || '')}</span>
        </div>
        ${s.detail ? `<div class="think-step-detail">${esc(s.detail)}</div>` : ''}
      </div>`).join('');

    let progressHtml = '';
    if (pst) {
      const total = pst.steps.length;
      const doneCount = pst.steps.filter(s => s.status === 'done').length;
      const pct = pst.status === 'success' ? 100 : Math.round((doneCount / total) * 100);
      const elapsedSec = Math.max(0, Math.round((Date.now() - pst.startedAt) / 1000));
      const progItems = pst.steps.map(s => {
        let detail = s.detail || '';
        // AI 等待阶段：只追加真实等待耗时，绝不伪造「模型已完成多少分析」
        if (s.key === 'ai' && s.status === 'running' && detail) {
          detail = `${detail}（已等待 ${elapsedSec} 秒）`;
        }
        // 刚脱离等待的步骤（1.2s 窗口）带出现动画：逐条浮现的节奏
        const fresh = s.appearedAt && (Date.now() - s.appearedAt) < 1200;
        return `
          <div class="pg-step pg-step-${esc(s.status)}${fresh ? ' pg-new' : ''}">
            <div class="pg-step-head">
              <span class="pg-dot ${esc(s.status)}"></span>
              <span class="pg-step-title">${esc(s.title)}</span>
              <span class="pg-step-status">${AI_PROGRESS_STATUS_LABEL[s.status] || ''}</span>
            </div>
            ${detail ? `<div class="pg-step-detail">${esc(detail)}</div>` : ''}
          </div>`;
      }).join('');
      // AI 流式生成区：有真实增量文本时显示（DeepSeek 打字机；诊断结束后保留供查看）
      // 初始内容直接内嵌已播放部分：面板被模板注入/outerHTML 重建时文本不丢失
      const _shownLen = Math.min(window.__aiStreamShown || 0, (pst.streamText || '').length);
      const _streamPreview = _shownLen > 0 ? esc((pst.streamText || '').slice(Math.max(0, _shownLen - 1800), _shownLen)) : '';
      const streamHtml = pst.streamText ? `
        <div class="pg-stream">
          <div class="pg-stream-label">AI 实时生成输出（真实模型返回，逐字播放）</div>
          <pre id="pg-stream-text" class="pg-stream-text">${_streamPreview}</pre>
        </div>
      ` : '';
      progressHtml = `
        <div class="pg-bar-row">
          <div class="pg-bar"><div class="pg-bar-fill" style="width:${pct}%"></div></div>
          <span class="pg-count">${doneCount}/${total} 步</span>
        </div>
        <div class="pg-steps">${progItems}</div>
        ${streamHtml}
        ${pst.status === 'failed' ? '<div class="pg-retry-hint">已完成的数据获取记录保留在上方，点击「诊断」按钮可重试。</div>' : ''}
      `;
    }

    const statusText = pst ? (
      pst.status === 'success' ? `诊断成功 · 已耗时 ${Math.max(0, Math.round((Date.now() - pst.startedAt) / 1000))} 秒`
        : pst.status === 'failed' ? `诊断失败 · 已耗时 ${Math.max(0, Math.round((Date.now() - pst.startedAt) / 1000))} 秒`
        : `进行中 · 已耗时 ${Math.max(0, Math.round((Date.now() - pst.startedAt) / 1000))} 秒`
    ) : '';

    return `
      <div id="ai-thinking-panel" class="think-panel pg-panel">
        <div class="think-header" id="ai-thinking-toggle">
          <span class="think-title">思考过程${pst && pst.model ? ` · ${esc(pst.model)}` : ''}</span>
          <span class="think-header-right">
            ${statusText ? `<span class="pg-status pg-status-${esc(pst.status)}">${statusText}</span>` : ''}
            <span class="think-toggle">${window.aiThinkingExpanded ? '收起 ▾' : '展开 ▸'}</span>
            <span class="think-close" id="ai-panel-close" role="button" aria-label="关闭思考过程面板" title="关闭">×</span>
          </span>
        </div>
        ${window.aiThinkingExpanded ? `<div class="think-body">${thinkItems}${progressHtml}</div>` : ''}
      </div>`;
  }

  // 统一渲染入口（合并后面板）：面板已在 DOM 中则原地刷新；不存在时主动插入到
  // 提问按钮容器之后（分析视图下点击即见，不依赖视图重渲染）。
  function renderThinkingPanelDom() {
    let panel = document.querySelector('#ai-thinking-panel');
    const html = renderThinkingPanelHtml();
    if (!html) {
      if (panel) panel.remove();
      return;
    }
    if (!panel) {
      const anchor = document.querySelector('.ai-ask-actions');
      // 2026-12-02 修复布局跳动：面板必须插到「输入行整行」之后（.ai-ask-actions 的父级
      // 是 flex-wrap 输入行），而不是按钮组之后——否则面板成为输入行的 flex 兄弟，
      // 首次点击「诊断」时挤在按钮右侧（截图 bug），视图重渲染后才落回下方。
      if (anchor && anchor.parentElement) {
        anchor.parentElement.insertAdjacentHTML('afterend', html);
      } else {
        return;
      }
    } else {
      panel.outerHTML = html;
    }
    // 面板被 outerHTML 重建后立即回填打字机已播放内容（避免流式文本闪烁清空）
    const st = window.aiProgressState;
    const el = document.querySelector('#pg-stream-text');
    if (st && st.streamText && el) {
      const shown = Math.min(window.__aiStreamShown || 0, st.streamText.length);
      el.textContent = st.streamText.slice(Math.max(0, shown - 1800), shown);
      el.scrollTop = el.scrollHeight;
    }
  }

  // ─────────────────────────────────────────────
  // 诊断真实进度面板（2026-12-01）：
  // - 步骤与状态全部来自服务端 /api/ai/analyze-progress 快照（真实任务节点写入，禁止虚构）；
  // - 前端仅在诊断请求飞行期间轮询（结束/失败立即停止），无固定假进度、无模板化思考文案；
  // - 百分比 = 真实已完成步骤数 / 总步骤数；AI 等待阶段只显示真实耗时。
  // ─────────────────────────────────────────────
  const AI_PROGRESS_STEP_TITLES = [
    { key: 'holdings', title: '读取账户持仓' },
    { key: 'history', title: '获取基金历史数据' },
    { key: 'transactions', title: '整理交易记录' },
    { key: 'risk', title: '分析持仓风险' },
    { key: 'ai', title: '提交 AI 模型分析' },
    { key: 'report', title: '生成诊断报告' }
  ];
  const AI_PROGRESS_STATUS_LABEL = { pending: '等待中', running: '进行中', done: '已完成', failed: '失败' };

  function initAiProgressState(jobId, provider, model) {
    // 新诊断：重置流式打字机状态（上一轮的已显示长度/定时器全部清掉）
    stopStreamTypewriter();
    window.__aiStreamShown = 0;
    window.aiPanelClosed = false; // 新诊断开始：若上一轮面板被用户关闭，自动恢复显示
    window.aiProgressState = {
      jobId: String(jobId),
      provider: provider || '',
      model: model || '',
      status: 'running',
      startedAt: Date.now(),
      streamText: '',
      steps: AI_PROGRESS_STEP_TITLES.map(s => ({ key: s.key, title: s.title, status: 'pending', detail: '' }))
    };
    // 第一步（读取账户持仓）随诊断请求发出即进入进行中（真实：请求已发出）
    window.aiProgressState.steps[0].status = 'running';
    window.aiProgressState.steps[0].detail = '正在读取账户信息……';
  }

  function applyProgressSnapshot(snap) {
    const st = window.aiProgressState;
    if (!st || !snap || !snap.success) return;
    if (snap.status) st.status = snap.status;
    if (snap.model) st.model = snap.model;
    (Array.isArray(snap.steps) ? snap.steps : []).forEach(s => {
      const local = st.steps.find(x => x.key === s.key);
      if (!local) return;
      // 记录首次「脱离等待」的时刻：1.2s 窗口内渲染带出现动画（逐条出现的节奏感）
      if (local.status === 'pending' && s.status && s.status !== 'pending') {
        local.appearedAt = Date.now();
      }
      local.status = s.status;
      local.detail = s.detail || '';
    });
    // AI 流式增量（真实模型输出）：前端打字机平滑播放
    if (typeof snap.streamText === 'string' && snap.streamText) {
      if (st.streamText !== snap.streamText) st.streamText = snap.streamText;
    }
    if (snap.status !== 'running') {
      // 诊断结束：流式文本保留展示（真实生成内容），但停止打字机定时器
      stopStreamTypewriter();
    }
  }

  // ── AI 流式文本打字机（2026-12-01）：把轮询拿到的真实模型增量平滑逐字播放 ──
  // 只是渲染层节奏控制：文字全部来自 DeepSeek 真实返回，绝不虚构/模板化。
  function ensureStreamTypewriter() {
    if (window.__aiTypeTimer) return;
    window.__aiTypeTimer = setInterval(() => {
      const st = window.aiProgressState;
      const el = document.querySelector('#pg-stream-text');
      if (!st || !el || !st.streamText) return;
      const shown = window.__aiStreamShown || 0;
      if (shown >= st.streamText.length) return;
      const next = Math.min(st.streamText.length, shown + 4);
      window.__aiStreamShown = next;
      // 显示尾部窗口（最多 1800 字符），像终端一样滚动
      el.textContent = st.streamText.slice(Math.max(0, next - 1800));
      el.scrollTop = el.scrollHeight;
    }, 24);
  }

  function stopStreamTypewriter() {
    if (window.__aiTypeTimer) {
      clearInterval(window.__aiTypeTimer);
      window.__aiTypeTimer = null;
    }
    // 结束时把剩余未播放文本一次性补齐（真实内容全量可见）
    const st = window.aiProgressState;
    if (st && st.streamText) {
      window.__aiStreamShown = st.streamText.length;
      const el = document.querySelector('#pg-stream-text');
      if (el) {
        el.textContent = st.streamText.slice(-1800);
        el.scrollTop = el.scrollHeight;
      }
    }
  }

  // 2026-12-01（三轮合并）：诊断进度已并入「思考过程」单一模块（renderThinkingPanelHtml）。
  // 保留 renderProgressPanelDom 为兼容别名——诊断链路多处调用点无需改动；
  // 原 renderProgressPanelHtml / #ai-progress-panel 独立面板已删除。
  function renderProgressPanelDom() {
    renderThinkingPanelDom();
  }

  function stopAiProgressPolling() {
    if (window.__aiProgressTimer) {
      clearInterval(window.__aiProgressTimer);
      window.__aiProgressTimer = null;
    }
    stopStreamTypewriter();
  }

  // 诊断期间轮询进度快照（仅飞行期间；返回/失败/离开即停）
  function pollAiProgress(jobId) {
    stopAiProgressPolling();
    window.__aiProgressTimer = setInterval(async () => {
      try {
        const snap = await providerApi('/api/ai/analyze-progress?jobId=' + encodeURIComponent(jobId), { method: 'GET', timeout: 5000 });
        applyProgressSnapshot(snap);
        renderProgressPanelDom();
        ensureStreamTypewriter();
      } catch (e) {
        if (e && e.status === 404) {
          // 任务过期/服务重启：进度数据不可得，如实提示；诊断请求本身仍在飞行
          const st = window.aiProgressState;
          if (st && st.jobId === jobId) {
            const hist = st.steps.find(s => s.key === 'history');
            if (hist && hist.status === 'running') hist.detail = '进度数据已过期（诊断仍在后台执行），等待最终结果…';
            renderProgressPanelDom();
          }
          stopAiProgressPolling();
        }
        // 其他瞬时网络错误：下一轮继续，不中断诊断
      }
    }, 800);
  }

  function runAiDiagnostics(userQuery) {
    const a = acct();
    if (!a) return;
    // 新诊断/调仓时清除上一个账户/上一次问答的历史回答，避免与当前账户诊断结果并列显示
    clearAiAnswerWindow();

    // 2. Build the portfolio payload to send to the real AI engine
    const portfolioData = {
      account: a.name || '默认账户',
      strategies: a.strategy || [],
      holdings: (a.funds || []).map(f => ({
        name: f.name || '',
        code: f.code || '',
        amount: Number(f.amount) || 0,
        profit: Number(f.cost ? (f.amount - f.cost) : 0).toFixed(2),
        today_change: Number((f.today || 0) * f.amount || 0).toFixed(2)
      }))
    };

    if (userQuery) {
      portfolioData.userQuery = userQuery;
    }

    const aiProvider = localStorage.getItem('AI_PROVIDER') || 'OpenAI';
    const aiBaseURL = localStorage.getItem('AI_BASE_URL') || '';
    const aiModelName = localStorage.getItem('AI_MODEL_NAME') || 'gpt-5-mini';
    const aiAPIKey = window.AI_API_KEY || '';

    const requestBody = {
      portfolio: portfolioData,
      config: {
        provider: aiProvider,
        baseURL: aiBaseURL,
        model: aiModelName,
        apiKey: aiAPIKey
      }
    };

    // Update button text if it exists
    const runAnalysisBtn = document.querySelector('#run-ai-analysis-btn');
    let btnText = null;
    if (runAnalysisBtn) {
      btnText = runAnalysisBtn.querySelector('.btn-text');
      // 记住按钮原文案（「诊断」），复位时还原；之前置忙后从未复位，一旦 render('analysis')
      // 未重建 DOM（如 analysis() 早退），按钮就会永久禁用且文案卡在「正在调取…」
      if (runAnalysisBtn.dataset.idleText === undefined && btnText) {
        runAnalysisBtn.dataset.idleText = btnText.textContent;
      }
      runAnalysisBtn.disabled = true;
      runAnalysisBtn.style.opacity = '0.7';
      if (btnText) btnText.textContent = userQuery ? '正在调取 AI 问答及调仓建议...' : '正在调取今日最新估值与诊断...';
    }

    // ── 诊断真实进度（2026-12-01）：每次诊断生成独立 jobId，服务端在真实任务节点写进度，
    //    前端诊断期间轮询快照；取代原「收集输入数据/AI 配置/调用 AI」模板化思考步骤 ──
    const progressJobId = (window.crypto && typeof window.crypto.randomUUID === 'function')
      ? window.crypto.randomUUID()
      : 'job-' + Date.now() + '-' + Math.random().toString(36).slice(2, 10);
    requestBody.jobId = progressJobId;
    initAiProgressState(progressJobId, aiProvider, aiModelName);
    renderProgressPanelDom();
    pollAiProgress(progressJobId);
    const aiStartTime = Date.now();

    providerApi('/api/ai/analyze', {
      method: 'POST',
      timeout: 120000,
      headers: {
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(requestBody)
    })
    .then(async resData => {
      if (resData && resData.success && resData.analysis) {
        window.lastAIAnalysisResult = resData.analysis;
        const activeAccountName = a.name || '默认账户';
        const timeString = new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
        // 2026-10-19：不再写全局键 LAST_AI_ANALYSIS（对齐 mp1 MIG-002）——
        // 全局键会把本账户的诊断结果串显到其他账户的「今日操作建议」。仅写账户隔离键。
        localStorage.setItem('LAST_AI_ANALYSIS_' + activeAccountName, JSON.stringify(resData.analysis));
        localStorage.setItem('LAST_AI_ANALYSIS_TIME_' + activeAccountName, timeString);
        localStorage.setItem('LAST_AI_ANALYSIS_MODEL_' + activeAccountName, aiModelName);
        // 2026-12-08：记录诊断生成日期（上海时区）——新交易日建议总结自动关闭的依据；
        // 新诊断清除当日手动关闭标记，保证最新结果立即可见。
        localStorage.setItem('LAST_AI_ANALYSIS_DATE_' + activeAccountName, shanghaiAdviceToday());
        localStorage.removeItem('AI_ADVICE_DISMISSED_' + activeAccountName);
        // 诊断结束：停止轮询并做一次最终快照同步（服务端为进度唯一事实来源）
        stopAiProgressPolling();
        try {
          const finalSnap = await providerApi('/api/ai/analyze-progress?jobId=' + encodeURIComponent(progressJobId), { method: 'GET', timeout: 5000 });
          applyProgressSnapshot(finalSnap);
        } catch (_e) { /* 最终快照拉取失败不影响诊断结果展示 */ }
        renderProgressPanelDom();
      } else {
        throw new Error((resData && resData.error) || 'AI 返回数据格式不正确');
      }
    })
    .catch(async err => {
      console.error('AI Analysis failed:', err);
      const lowerMsg = (err && err.message || '').toLowerCase();
      const providerName = (aiProvider || 'AI').trim();
      let errMsg = err && err.message ? err.message : '未知错误';
      if (err && err.name === 'AbortError' || lowerMsg.includes('abort') || lowerMsg.includes('timeout') || lowerMsg.includes('the operation was aborted')) {
        errMsg = `${providerName} 请求超时。当前诊断账户持仓较多，模型生成需要更长时间，请稍后重试。`;
      } else if (lowerMsg.includes('quota') || lowerMsg.includes('resource_exhausted') || lowerMsg.includes('rate_limit') || lowerMsg.includes('limit') || lowerMsg.includes('exceeded') || lowerMsg.includes('insufficient_quota')) {
        // 保留后端原始错误详情（HTTP 状态码 / 错误码 / 服务商返回 message），便于区分 quota/rate_limit/invalid_key
        const raw = err && err.message ? err.message : '';
        errMsg = `${providerName} API 额度已用尽或触发限频。\n原始错误：${raw}\n\n建议解决方法：\n1. 稍等半分钟后再次重试该操作；\n2. 前往【设置】页面切换为其他 AI 服务商，或配置您自己高配额的 API Key；\n3. 如使用 Google AI Studio，可开启随现随付（Pay-as-you-go）方案。`;
      }
      // 诊断失败：停止轮询；优先做一次最终快照同步（服务端记录的真实步骤状态为准），
      // 快照不可得时才用客户端已知错误做兜底标注；已完成步骤的真实记录保留
      stopAiProgressPolling();
      let finalApplied = false;
      try {
        const finalSnap = await providerApi('/api/ai/analyze-progress?jobId=' + encodeURIComponent(progressJobId), { method: 'GET', timeout: 5000 });
        if (finalSnap && finalSnap.success && window.aiProgressState && window.aiProgressState.jobId === progressJobId) {
          applyProgressSnapshot(finalSnap);
          finalApplied = true;
        }
      } catch (_e) { /* 快照不可得，走本地兜底标注 */ }
      const st = window.aiProgressState;
      if (st && st.jobId === progressJobId && !finalApplied) {
        const aiStep = st.steps.find(s => s.key === 'ai');
        const repStep = st.steps.find(s => s.key === 'report');
        if (aiStep && aiStep.status !== 'done') {
          aiStep.status = 'failed';
          aiStep.detail = `AI 请求失败（${Math.round((Date.now() - aiStartTime) / 1000)} 秒后）：${errMsg}`;
        }
        if (repStep && repStep.status !== 'done') repStep.status = 'pending';
        st.status = 'failed';
      }
      renderProgressPanelDom();
      alert(`AI 诊断分析失败:\n${errMsg}\n\n系统将继续使用内置规则计算引擎提供基础版偏离度调仓操作建议。`);
    })
    .finally(() => {
      window.lastAnalysisTime = new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
      // 复位诊断按钮：置忙后必须还原，否则按钮永久禁用
      if (runAnalysisBtn) {
        runAnalysisBtn.disabled = false;
        runAnalysisBtn.style.opacity = '';
        if (btnText) btnText.textContent = runAnalysisBtn.dataset.idleText || '诊断';
      }
      render('analysis');
    });
  }

  // 诊断前强制刷新当前账户全部基金的最新数据（估值/净值），刷新完成后再交给 AI
  async function refreshAccountDataBeforeAi() {
    const a = acct();
    const funds = effectiveFundsOf(a);
    await Promise.all(funds.map(async (f) => {
      if (!f || !f.code) return;
      try {
        const [snapshot, estimate] = await Promise.all([
          providerApi(`/api/fund/${f.code}?refresh=1&fast=1`),
          providerApi(`/api/fund/${f.code}/estimate?amount=${Number(f.amount) || 0}&force=1`)
        ]);
        const est = (estimate && estimate.estimate) || estimate || {};
        const change = Number(est.estimate_change);
        const profit = Number(est.estimate_profit);
        
        if (window.fundStore) {
          window.fundStore.update(f.code, {
            nav: (snapshot?.latest_nav || snapshot?.fund?.latest_nav) ? {
              date: snapshot?.latest_nav?.date || snapshot?.fund?.latest_nav?.date,
              nav: snapshot?.latest_nav?.nav || snapshot?.fund?.latest_nav?.nav,
              changePercent: snapshot?.latest_nav?.changePercent || snapshot?.fund?.latest_nav?.changePercent
            } : null,
            estimate: est,
            todayProfitPercent: Number.isFinite(change) ? change : undefined,
            todayProfit: Number.isFinite(profit) ? profit : (Number.isFinite(change) ? (Number(f.amount) || 0) * change : undefined),
            navUpdatedAt: snapshot?.latest_nav?.date || undefined,
            history: Array.isArray(snapshot?.history) ? snapshot.history : undefined,
            detail: snapshot?.fund || undefined
          });
        }
        
        if (Number.isFinite(change)) {
          f.today = change;
          f.todayEstimate = Number.isFinite(profit) ? profit : ((Number(f.amount) || 0) * change);
        }
        const navDate = snapshot && snapshot.latest_nav && snapshot.latest_nav.date;
        if (navDate) f.navUpdatedAt = navDate;
      } catch (e) { /* 单只基金刷新失败不阻塞整体 */ }
    }));
    // 估值/净值派生字段刷新（系统更新，非用户持仓编辑）：仅落本地，不触发云端 PUT
    if (typeof window.savePortfolioState === 'function') window.savePortfolioState({ system: true });
  }

  // 诊断入口：先刷新最新数据，再执行 AI 诊断
  async function runAiDiagnosticsFresh(userQuery) {
    const a = acct();
    if (!a) return;
    // P3.18：本地引擎模式 —— 不调用任何外部 AI API，直接用持仓本地数据重新渲染分析页
    if (localStorage.getItem('AI_ENGINE') === 'local') {
      if (typeof window.showToast === 'function') showToast('本地引擎模式：已基于持仓本地数据完成诊断', 'success');
      if (typeof analysis === 'function') analysis();
      return;
    }
    // 开始新一轮思考过程记录
    resetThinking();
    window.__thinkingFreshRun = true;
    // 2026-12-01：诊断进度面板在点击瞬间即初始化渲染（含前置估值刷新的真实状态），
    // 不再等 runAiDiagnostics 才出现——消除「点击后数秒无反馈」的空白期。
    initAiProgressState('pre-diagnosis', localStorage.getItem('AI_PROVIDER') || '', localStorage.getItem('AI_MODEL_NAME') || '');
    renderProgressPanelDom();
    // 若该账户 5 分钟内已在持仓页刷新过估值数据，直接使用，不再重复强制刷新
    const lastRefresh = (window.lastEstimatesRefreshAtByAccount || {})[a.name] || 0;
    if (Date.now() - lastRefresh < 5 * 60 * 1000) {
      pushThinking('刷新持仓估值', '持仓数据 5 分钟内已刷新过，直接使用本地缓存数据', 'done');
      const st0 = window.aiProgressState;
      if (st0) st0.steps[0].detail = '持仓数据 5 分钟内已刷新过，直接使用本地缓存';
      renderProgressPanelDom();
      runAiDiagnostics(userQuery);
      return;
    }
    // P3.18：非交易时段不刷新估值（直接使用最近净值）——复用 live-estimates 的交易日判断
    if (typeof window.__isTradingDay === 'function' && !window.__isTradingDay(new Date())) {
      pushThinking('刷新持仓估值', '今日非交易日，跳过估值刷新，直接使用最近交易日净值', 'done');
      const st0 = window.aiProgressState;
      if (st0) st0.steps[0].detail = '今日非交易日，跳过估值刷新';
      renderProgressPanelDom();
      runAiDiagnostics(userQuery);
      return;
    }
    const runBtn = document.querySelector('#run-ai-analysis-btn');
    if (runBtn) {
      runBtn.disabled = true;
      const text = runBtn.querySelector('.btn-text');
      if (text) text.textContent = '正在刷新最新数据…';
    }
    pushThinking('刷新持仓估值', `持仓数据超过 5 分钟未更新且为交易日，正在向服务端刷新 ${effectiveFundsOf(a).length} 只基金的最新估值/净值...`, 'running');
    // 前置刷新期间同步更新进度面板（真实任务状态）
    const st1 = window.aiProgressState;
    if (st1) {
      st1.steps[0].detail = `正在向服务端刷新 ${effectiveFundsOf(a).length} 只基金的最新估值/净值...`;
      renderProgressPanelDom();
    }
    await refreshAccountDataBeforeAi().catch(() => {});
    // 确保云端 user_data 已包含刚刷新的数据，DeepSeek 与持仓页面使用同一数据源
    if (typeof window.backupToCloud === 'function') {
      try { await window.backupToCloud(); } catch (e) { /* 云端同步失败不阻塞诊断 */ }
    }
    if (typeof window.markEstimatesRefreshed === 'function') window.markEstimatesRefreshed();
    finishThinking('刷新持仓估值', `估值刷新完成（${effectiveFundsOf(a).length} 只基金），云端数据已同步`, 'done');
    // return 而非裸调用：让调用方能 await 整条链；按钮复位交由 runAiDiagnostics 的 finally 完成
    return runAiDiagnostics(userQuery);
  }

  // Handle Enter key on AI Q&A Input
  root.addEventListener('keydown', e => {
    if (e.target.id === 'ai-question-input' && e.key === 'Enter') {
      if (e.shiftKey) return;
      e.preventDefault();
      const btn = document.querySelector('#ai-ask-submit-btn');
      if (btn) btn.click();
    }
  });

  root.addEventListener('click', async e => {
    // Close other tooltips when clicking outside or clicking another one
    const clickedDetails = e.target.closest('.tooltip-details');
    document.querySelectorAll('details.tooltip-details').forEach(d => {
      if (d !== clickedDetails) {
        d.removeAttribute('open');
      }
    });

    // 移动端：气泡展开后居中显示，避免超出屏幕
    if (clickedDetails && window.innerWidth <= 760) {
      const positionBubble = () => {
        if (!clickedDetails.hasAttribute('open')) return;
        const bubble = clickedDetails.querySelector('.tooltip-bubble');
        const summary = clickedDetails.querySelector('summary');
        if (!bubble || !summary) return;
        const rect = summary.getBoundingClientRect();
        const vw = window.innerWidth;
        const bubbleWidth = Math.min(320, vw - 32);
        bubble.style.position = 'fixed';
        bubble.style.left = '50%';
        bubble.style.top = (rect.bottom + 8) + 'px';
        bubble.style.transform = 'translateX(-50%)';
        bubble.style.width = bubbleWidth + 'px';
        bubble.style.maxWidth = (vw - 32) + 'px';
        bubble.style.zIndex = '2000';
        const arrow = bubble.firstElementChild;
        if (arrow) {
          const arrowLeft = Math.max(10, Math.min(bubbleWidth - 22, rect.left + rect.width / 2 - vw / 2 - 5));
          arrow.style.left = arrowLeft + 'px';
        }
      };
      clickedDetails.addEventListener('toggle', positionBubble, { once: true });
    }

    // 思考过程面板：关闭（×）——先于折叠判断，避免点关闭时同时触发折叠
    if (e.target.closest('#ai-panel-close')) {
      window.aiPanelClosed = true;
      renderThinkingPanelDom();
      return;
    }

    // 思考过程面板：展开 / 折叠
    const thinkToggle = e.target.closest('#ai-thinking-toggle');
    if (thinkToggle) {
      window.aiThinkingExpanded = !window.aiThinkingExpanded;
      renderThinkingPanelDom();
      return;
    }

    // 今日整体策略：默认折叠，点击头部展开/收起策略详情
    // （纯 DOM class 切换：分析页与持仓页「今日操作建议」两处共用同一结构，无需重渲染）
    const strategyHead = e.target.closest('.asm-strategy-head');
    if (strategyHead) {
      const box = strategyHead.closest('.asm-strategy');
      if (box) {
        box.classList.toggle('asm-strategy-open');
        strategyHead.setAttribute('aria-expanded', box.classList.contains('asm-strategy-open') ? 'true' : 'false');
      }
      return;
    }

    // 建议总结手动关闭（2026-12-08）：✕ 只关当前账户当日展示，重新「诊断」自动恢复
    const aiSummaryClose = e.target.closest('.ai-summary-close-btn');
    if (aiSummaryClose) {
      localStorage.setItem('AI_ADVICE_DISMISSED_' + (s.getActive() || '默认账户'), shanghaiAdviceToday());
      render('analysis');
      return;
    }

    const runAnalysisBtn = e.target.closest('#run-ai-analysis-btn');
    if (runAnalysisBtn) {
      runAiDiagnosticsFresh(window.lastAIUserQuestion);
      return;
    }

    const aiTradeBtn = e.target.closest('#ai-trade-btn');
    if (aiTradeBtn) {
      const input = document.querySelector('#ai-question-input');
      const val = input ? input.value.trim() : '';
      if (!val) {
        showToast('请输入调仓指令，例如：易方达加仓2000', 'warning');
        return;
      }
      const trades = parseTrades(val);
      if (!trades.length) {
        showToast('未识别到调仓指令，请包含基金名称和操作（加仓/减仓/清仓）及金额', 'warning');
        return;
      }
      const confirmed = await openTradeConfirmModal(trades);
      if (!confirmed) {
        showToast('已取消调仓', 'warning');
        return;
      }
      let actionMsg = '';
      const clearedFunds = [];
      confirmed.forEach(t => {
        const oldAmt = t.fund.amount;
        const delta = Number((t.newAmount - oldAmt).toFixed(2));
        t.fund.amount = t.newAmount;
        // 主动调仓生成买卖点（2026-12-01）：变多=买入、变少=卖出，口径与第三方同步推导一致
        if (Math.abs(delta) >= 0.01) {
          if (!Array.isArray(t.fund.transactions)) t.fund.transactions = [];
          t.fund.transactions.unshift({
            type: delta > 0 ? 'buy' : 'sell',
            amount: Math.abs(delta),
            date: new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Shanghai' })
          });
        }
        actionMsg += `\n- 【${t.actionLabel}】已将【${t.fund.name}】持仓金额由 ${Number(oldAmt).toLocaleString()} 调整为 ${t.newAmount.toLocaleString()}。`;
        if (t.newAmount === 0) clearedFunds.push(t.fund);
      });
      // 清仓的基金从持仓列表中移除
      if (clearedFunds.length > 0) {
        const a = acct();
        if (a && Array.isArray(a.funds)) {
          const clearedCodes = new Set(clearedFunds.map(f => f.code));
          const before = a.funds.length;
          a.funds = a.funds.filter(f => !clearedCodes.has(f.code));
          const removed = before - a.funds.length;
          if (removed > 0) actionMsg += `\n\n已从持仓列表中移除 ${removed} 只清仓基金。`;
        }
      }
      window.savePortfolioState?.();
      showAppleDialog({
        title: '调仓已执行',
        message: actionMsg.trim(),
        okText: '知道了',
        cancelText: ''
      });
      render('analysis');
      return;
    }

    const aiAskSubmitBtn = e.target.closest('#ai-ask-submit-btn');
    if (aiAskSubmitBtn) {
      if (aiAskSubmitBtn.disabled) return;
      const input = document.querySelector('#ai-question-input');
      const val = input ? input.value.trim() : '';
      if (!val) {
        alert('请输入需要咨询的问题！');
        return;
      }
      window.lastAIUserQuestion = val;
      askAiQuestion(val, aiAskSubmitBtn);
      return;
    }

    const clearAiQuestionBtn = e.target.closest('#clear-ai-question-btn');
    if (clearAiQuestionBtn) {
      window.lastAIUserQuestion = '';
      try { localStorage.removeItem('LAST_AI_HISTORY_' + (acct() && acct().name || '默认账户')); } catch (e) {}
      runAiDiagnostics('');
      clearAiAnswerWindow();
      return;
    }

    const closeAiAnswerBtn = e.target.closest('#close-ai-answer-btn');
    if (closeAiAnswerBtn) {
      clearAiAnswerWindow();
      return;
    }

    const goAnalysisBtn = e.target.closest('#go-analysis-btn');
    if (goAnalysisBtn) {
      render('analysis');
      return;
    }

    const adjustHoldingBtn = e.target.closest('.adjust-holding-btn');
    if (adjustHoldingBtn) {
      const code = adjustHoldingBtn.dataset.code;
      const a = acct();
      const fund = a.funds.find(x => x.code === code);
      if (fund) {
        const val = prompt('请输入 [' + fund.name + '] 的持仓金额 (元)：', fund.amount);
        if (val !== null) {
          const amt = parseFloat(val);
          if (!isNaN(amt) && amt >= 0) {
            fund.amount = amt;
            window.savePortfolioState?.();
            alert('持仓金额已成功修改为 ' + amt.toLocaleString());
            render('analysis');
          } else {
            alert('请输入有效的正数金额！');
          }
        }
      }
      return;
    }

    const action=e.target.closest('[data-action]')?.dataset.action;
    if(action==='toggle-edit'){
      editing=!editing;
      selected.clear();
      render('overview');
      return;
    }
    if(action==='add-account'){
      const n=prompt('输入账户名称');
      if(n&&!s.accounts[n]){
        s.accounts[n]={name:n,accountType:'local',syncSource:null,funds:[],strategy:[],closedPositions:[]};
        render('overview');
      }
      return;
    }
    if(action==='delete'){
      if(confirm('确定删除选中的账户吗？')){
        selected.forEach(n=>{
          const wasSynced = isSyncAccount(s.accounts[n]);
          Object.values(s.accounts).forEach(a => {
            if (Array.isArray(a.children)) {
              const i = a.children.indexOf(n);
              if (i !== -1) a.children.splice(i, 1);
            }
          });
          const target = s.accounts[n];
          if (target && Array.isArray(target.children)) {
            target.children.forEach(cn => { if (s.accounts[cn]) s.accounts[cn].parent = undefined; });
          }
          delete s.accounts[n];
          if (wasSynced) {
            // 2026-12-21：删除失败不再静默——服务端行删不掉的话 refreshSyncedAccounts
            // 会把账户拉回（「删掉的账户自动复活」），必须让用户知道。
            providerApi('/api/portfolio/delete', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ account_id: n })
            }).catch(() => {
              showToast(`「${n}」的服务端数据删除失败，刷新后可能恢复`, 'warning');
            });
          }
        });
        selected.clear();
        editing=false;
        render('overview');
      }
      return;
    }

    // --- Settings page interactive controls ---
    const toggleHeader = e.target.closest('.settings-toggle-header');
    if (toggleHeader) {
      const panelKey = toggleHeader.dataset.panel;
      if (panelKey) {
        window.settingsCollapsedState = window.settingsCollapsedState || { datasource: true, aimodel: true, providers: true, external: true, strategy: true, dangerzone: true };
        window.settingsCollapsedState[panelKey] = !window.settingsCollapsedState[panelKey];
        setting();
      }
      return;
    }

    const addStrategyBtn = e.target.closest('#add-strategy-btn');
    if (addStrategyBtn) {
      const input = document.querySelector('#new-strategy-input');
      const val = input ? input.value.trim() : '';
      if (val) {
        const a = acct();
        if (!a.strategy) a.strategy = [];
        a.strategy.push(val);
        clearAnalysisExportCache();
        window.savePortfolioState?.();
        setting();
      }
      return;
    }

    const delStrategyBtn = e.target.closest('.delete-strategy-btn');
    if (delStrategyBtn) {
      const idx = parseInt(delStrategyBtn.dataset.strategyIdx, 10);
      const a = acct();
      if (a.strategy && a.strategy[idx] !== undefined) {
        a.strategy.splice(idx, 1);
        clearAnalysisExportCache();
        window.savePortfolioState?.();
        setting();
      }
      return;
    }

    // --- AI 分析授权（只读 Token）---
    const externalGenBtn = e.target.closest('#external-gen-btn');
    if (externalGenBtn) {
      if (externalGenBtn.disabled || window.btnProgress.isActive(externalGenBtn)) return;
      // 2026-12-01（二轮）：真实进度 0→100——子任务①只读 Token 生成（客户端真实节点）；
      // 子任务②分析数据预热走服务端进度任务（读取持仓 → 逐基金增强真实计数 → 生成导出）。
      const genJobId = 'bp-gen-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8);
      window.btnProgress.start(externalGenBtn, '生成中…', 0);
      const genPollDone = window.btnProgress.poll(
        externalGenBtn,
        (window.FUND_API_BASE || window.location.origin) + '/api/task-progress?jobId=' + encodeURIComponent(genJobId),
        snap => {
          if (snap.status === 'success') return 100;
          const steps = {};
          (snap.steps || []).forEach(s => { steps[s.key] = s.status; });
          const cnt = snap.fundProgress || { done: 0, total: 0 };
          if (steps.export === 'done') return 98;
          if (steps.export === 'running') return 92;
          if (steps.enrich === 'done') return 90;
          if (steps.enrich === 'running') return 10 + 80 * (cnt.total > 0 ? cnt.done / cnt.total : 0);
          if (steps.holdings === 'done') return 10;
          return 2;
        }
      );
      // 2026-10-29 定版：「生成中」期间三按钮禁用（用户明确要求），点击瞬间即置禁用态，
      // 直到 Token + 数据预热全部完成（或失败）才恢复——防止生成期间点复制拿到半成品/旧数据。
      externalGenInProgress = true;
      setExternalActionButtonsEnabled(false);
      // 2026-10-21（二次修正）：「生成」= Token 生成 + 分析数据预热**全部完成**才恢复按钮。
      // 上一版预热是后台 fire-and-forget，按钮提前恢复，用户点复制时缓存还没算好 → 仍走完整 90s 重算。
      // 现在按钮保持「生成中…」直到缓存就绪，之后 120 分钟内「复制JSON」即时完成。
      (async () => {
        let prewarmStarted = false;
        try {
          const data = await providerApi('/api/external/token', { method: 'POST' });
          if (data && data.token) {
            localStorage.setItem('genius_external_token', data.token);
            localStorage.setItem('genius_external_token_created_at', String(Date.now()));
            applyExternalStatus();
            showToast('只读 Token 已生成，正在准备分析数据…', 'warning');
            window.btnProgress.setPct(externalGenBtn, 10); // 真实子任务①完成（Token 已生成）
            const st0 = window.portfolioState;
            const activeName0 = st0 && typeof st0.getActive === 'function' ? st0.getActive() : null;
            if (activeName0) {
              // 2026-10-21（三次修正）：「生成」= 强制刷新——上一版有缓存命中短路，
              // 120 分钟内已有缓存时点「生成」直接提示就绪、跳过重算（用户实测「秒生成」
              // 实为未刷新，复制拿到旧缓存）。现在总是重新预热并覆盖缓存，按钮保持
              // 「生成中…」直到新数据算好；只有「复制」才走缓存秒回。
              // 2026-12-01（二轮）：预热请求携带 jobId → 服务端真实步骤写进度，按钮 0→100。
              prewarmStarted = true;
              const warmed = await prewarmAnalysisExportCache(activeName0, genJobId);
              if (warmed) showToast('分析数据已刷新就绪：120 分钟内点「复制JSON」将即时完成');
              else showToast('Token 已生成，但分析数据刷新未完成（保留上次缓存，复制时可能为旧数据）', 'warning');
            } else {
              showToast('只读 Token 已生成并应用到 API 地址');
            }
          } else {
            showToast('生成失败，请先登录账号', 'error');
          }
        } catch (genErr) {
          showToast('生成失败，请先登录账号', 'error');
        }
        // 生成结束（成功或失败）统一出口：解除守卫 → 恢复三按钮 → 刷新状态展示
        if (prewarmStarted) {
          const pollResult = await genPollDone.catch(() => 'stopped');
          if (pollResult === 'success') {
            window.btnProgress.setPct(externalGenBtn, 100);
            await new Promise(r => setTimeout(r, 350)); // 让 100% 填充可见
          }
        }
        externalGenInProgress = false;
        setExternalActionButtonsEnabled(true);
        window.btnProgress.stop(externalGenBtn); // stop 内部会终止尚未完成的轮询
      })();
      return;
    }

    const externalCopyApiBtnAi = e.target.closest('#external-copy-api-btn-ai');
    if (externalCopyApiBtnAi) {
      const token = localStorage.getItem('genius_external_token');
      if (!token) {
        showToast('复制失败：请先点击上方“生成”按钮生成 Token', 'error');
        return;
      }
      const apiBase = window.FUND_API_BASE || window.location.origin;
      const fullUrl = `${apiBase}/api/external/analysis/ai?token=${token}`;

      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(fullUrl)
          .then(() => showToast('已复制 AI 专属 API 完整地址'))
          .catch(() => showToast('复制失败，请手动选择复制', 'error'));
      } else {
        const tempInput = document.createElement('input');
        tempInput.value = fullUrl;
        document.body.appendChild(tempInput);
        tempInput.select();
        document.execCommand('copy');
        document.body.removeChild(tempInput);
        showToast('已复制 AI 专属 API 完整地址');
      }
      return;
    }

    const externalCopyJsonBtn = e.target.closest('#external-copy-json-btn');
    if (externalCopyJsonBtn) {
      if (externalCopyJsonBtn.disabled) return;
      const _copyJsonBtn = externalCopyJsonBtn;
      _copyJsonBtn.disabled = true;
      _copyJsonBtn.style.opacity = '0.6';
      _copyJsonBtn.style.pointerEvents = 'none';
      _copyJsonBtn.textContent = '复制中…';
      // 估值：取前端持仓页已刷新的 f.today / f.todayEstimate（服务端接口读云端快照，不含前端实时估值）。
      // 历史净值：从服务端 /api/fund/:code/history 读取近 NAV_HISTORY_DAYS 个交易日。
      (async () => {
        const st = window.portfolioState;
        const activeName = st && typeof st.getActive === 'function' ? st.getActive() : null;
        const account = activeName && st.accounts ? st.accounts[activeName] : null;
        if (!account) {
          showToast('复制失败：未找到当前账户', 'error');
          return;
        }

        const NAV_HISTORY_DAYS = 15;

        // 优先走服务端统一导出端点：与 AI 分析同源，包含 performance / benchmark /
        // allocation / portfolioSummary 数据增强字段。
        // 2026-10-20：失败不再静默回退——结构化记录失败原因（状态码/耗时/错误类型，
        // 不含任何 token/cookie），提示「完整数据导出失败」并允许重试；仅当用户明确
        // 选择旧格式时才回退本地构建，且回退结果明确标注为基础数据。
        const describeExportFailure = (f) => {
          if (!f) return '未知原因';
          if (f.kind === 'timeout') return `导出请求超时（${Math.round((f.elapsedMs || 0) / 1000)}秒内服务端未完成计算）`;
          if (f.kind === 'http') {
            if (f.status === 401 || f.status === 403) return `登录状态失效（HTTP ${f.status}），请重新登录后再试`;
            if (f.status === 404) return '服务端暂无该导出接口（后端版本过旧，HTTP 404）';
            if (f.status >= 500) return `服务端导出错误（HTTP ${f.status}）：${f.message || ''}`;
            return `导出接口返回 HTTP ${f.status}：${f.message || ''}`;
          }
          if (f.kind === 'bad_response') return '服务端响应格式不符合预期（缺少 export 数据）';
          return `网络请求失败：${f.message || ''}`;
        };

        // 剪贴板写入走模块级 copyTextToClipboard()：writeText 失焦自动聚焦重试 + execCommand 兜底。
        // 2026-10-21 修复：剪贴板失败不再被误判为「导出失败」（此前与端点调用共用同一 try，
        // 会导致已成功获取的完整数据被丢弃并误报，旧版更会借此静默回退旧格式）。

        // 2026-10-21：120 分钟内同一账户已成功导出过 → 直接复用缓存立即复制，
        // 不再触发服务端 90s 级重算（点「生成」会后台刷新缓存）。
        const cachedExport = readAnalysisExportCache(activeName);
        if (cachedExport) {
          const cacheAgeMin = Math.max(0, Math.round((Date.now() - cachedExport.ts) / 60000));
          for (;;) {
            const copied = await copyTextToClipboard(cachedExport.jsonText);
            if (copied) {
              showToast(`已复制「${activeName}」的分析 JSON（缓存，${cacheAgeMin} 分钟前生成；点「生成」可刷新）`);
              return;
            }
            const retryCopy = confirm('缓存数据已在手，但复制到剪贴板失败（常见原因：浏览器窗口/标签页失去焦点）。\n\n请保持本页面在前台，点「确定」重试复制；点「取消」放弃并改走完整导出。');
            if (!retryCopy) break;
          }
        }

        // 无缓存但「生成」触发的预热正在进行 → 等它完成直接复用，避免双重计算
        if (!cachedExport && analysisExportPrewarmPromise) {
          showToast('分析数据正在准备中，完成后将自动复制…', 'warning');
          const warmed = await analysisExportPrewarmPromise;
          const fresh = warmed ? readAnalysisExportCache(activeName) : null;
          if (fresh) {
            for (;;) {
              const copied = await copyTextToClipboard(fresh.jsonText);
              if (copied) {
                showToast(`已复制「${activeName}」的分析 JSON（刚生成）`);
                return;
              }
              const retryCopy = confirm('数据已生成，但复制到剪贴板失败（常见原因：浏览器窗口/标签页失去焦点）。\n\n请保持本页面在前台，点「确定」重试复制；点「取消」放弃。');
              if (!retryCopy) break;
            }
          }
        }

        let useFallback = false;
        for (;;) {
          let failure = null;
          const exportStartedAt = Date.now();
          try {
            const exportRes = await providerApi(
              `/api/portfolio/analysis-export?account=${encodeURIComponent(activeName)}&compact=1`,
              // 2026-10-20 实测确认服务端重账户计算超 20s（已放宽本端点服务端护栏到 90s），
              // 前端预算对齐 AI analyze 的 120s，避免服务端仍在计算时前端先 abort。
              { timeout: 120000 }
            );
            if (exportRes && exportRes.success && exportRes.export) {
              const jsonText = JSON.stringify(exportRes.export, null, 2);
              // 成功即写缓存：120 分钟内同一账户再次「复制JSON」将即时完成，不再重算
              writeAnalysisExportCache(activeName, jsonText);
              // 剪贴板是导出成功后的独立一步：复制失败 ≠ 导出失败，
              // 在此循环内仅重试复制，不重新请求端点（数据已在手）。
              for (;;) {
                const copied = await copyTextToClipboard(jsonText);
                if (copied) {
                  showToast(`已复制当前账户「${activeName}」的完整分析 JSON`);
                  return;
                }
                const retryCopy = confirm('完整数据已获取，但复制到剪贴板失败（常见原因：浏览器窗口/标签页失去焦点）。\n\n请保持本页面在前台，点「确定」重试复制；点「取消」放弃本次复制。');
                if (!retryCopy) {
                  showToast('已取消复制：完整数据已获取但未写入剪贴板', 'error');
                  return;
                }
              }
            }
            failure = { kind: 'bad_response' };
          } catch (exportErr) {
            failure = {
              kind: exportErr && exportErr.timeout ? 'timeout' : (exportErr && exportErr.status ? 'http' : 'network'),
              status: (exportErr && exportErr.status) || null,
              message: (exportErr && exportErr.message) || '未知错误',
              elapsedMs: Date.now() - exportStartedAt
            };
          }
          // 结构化记录失败原因（仅状态码/耗时/错误类型，绝不含 token/cookie）
          console.warn('[analysis-export] 完整导出失败:', JSON.stringify(failure));
          const retry = confirm(`完整数据导出失败：${describeExportFailure(failure)}\n\n点击「确定」重试完整导出，点「取消」选择其他方式。`);
          if (retry) continue;
          useFallback = confirm('是否改用旧格式复制？\n\n旧格式仅含基础数据，不含完整分析指标（performance / benchmark / allocation / 重合明细 / 组合汇总 / 数据校验警告）。');
          break;
        }
        if (!useFallback) {
          showToast('已取消复制：完整数据导出未成功', 'error');
          return;
        }
        showToast('正在以旧格式复制：基础数据，不含完整分析指标…');

        const funds = effectiveFundsOf(account);
        const totalValue = funds.reduce((sum, f) => sum + (Number(f.amount) || 0), 0);
        const uniqueCodes = [...new Set(funds.map(f => String(f.code || '')).filter(c => /^\d{6}$/.test(c)))];

        showToast('正在获取近 15 个交易日净值与前十大持仓…');
        const navHistoryMap = new Map();
        const topHoldingsMap = new Map();
        await Promise.all(uniqueCodes.map(async code => {
          const controller = typeof AbortController === 'function' ? new AbortController() : null;
          const timer = controller ? setTimeout(() => controller.abort(), 8000) : null;
          try {
            // 历史净值与前十大持仓并行拉取，共用同一个 8s 超时控制
            const [res, holdingsRes] = await Promise.all([
              fetch(`/api/fund/${code}/history?limit=${NAV_HISTORY_DAYS}`,
                controller ? { signal: controller.signal } : undefined),
              fetch(`/api/fund/${code}/holdings`,
                controller ? { signal: controller.signal } : undefined)
            ]);
            if (res.ok) {
              const data = await res.json();
              const rows = Array.isArray(data && data.history) ? data.history : [];
              const list = rows
                .map(r => ({ date: String(r.date || ''), nav: Number(r.nav) }))
                .filter(r => r.date && Number.isFinite(r.nav))
                .slice(-NAV_HISTORY_DAYS);
              // 精简：历史净值直接写成「起止日: nav1, nav2, ...」字符串，AI 易读
              if (list.length) {
                const navs = list.map(r => r.nav).join(', ');
                navHistoryMap.set(code, `${list[0].date} 至 ${list[list.length - 1].date}: ${navs}`);
              }
            }
            if (holdingsRes.ok) {
              const holdingsData = await holdingsRes.json();
              const rows = Array.isArray(holdingsData && holdingsData.holdings) ? holdingsData.holdings : [];
              // 精简：前十大持仓写成「股票名(占比%)」逗号串，AI 易读；weight<=1 视为小数自动×100
              const list = rows
                .map(r => {
                  const w = Number(r.weight);
                  const pct = Number.isFinite(w) ? (w < 1 ? w * 100 : w) : null;
                  return { name: String(r.name || ''), pct };
                })
                .filter(r => r.name && r.pct !== null)
                .slice(0, 10);
              if (list.length) {
                topHoldingsMap.set(code, list.map(r => `${r.name}(${r.pct.toFixed(2)}%)`).join(', '));
              }
            }
          } catch (err) {
            // 单只基金拉取失败不影响整体复制
          } finally {
            if (timer) clearTimeout(timer);
          }
        }));

        const payload = {
          // 北京时间 ISO（+08:00）：toISOString() 恒输出 UTC（北京 14:29 显示 06:29Z），
          // 全站用户可见时间统一 Asia/Shanghai，+08:00 后缀防止消费方二次加 8 小时
          generatedAt: new Intl.DateTimeFormat('sv-SE', {
            timeZone: 'Asia/Shanghai',
            year: 'numeric', month: '2-digit', day: '2-digit',
            hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false
          }).format(new Date()).replace(' ', 'T') + '+08:00',
          account: {
            name: activeName,
            type: account.accountType || 'manual',
            fundCount: funds.length,
            totalValue: Number(totalValue.toFixed(2))
          },
          strategies: Array.isArray(account.strategy) ? account.strategy.slice() : [],
          holdings: funds.map(f => {
            const amount = Number(f.amount) || 0;
            const profit = Number(f.holdingProfit ?? f.profit ?? 0) || 0;
            const cost = (Number.isFinite(Number(f.cost)) && Number(f.cost) > 0)
              ? Number(f.cost)
              : Number((amount - profit).toFixed(2));
            const todayChange = Number(f.today) || 0;
            const todayProfit = Number.isFinite(Number(f.todayEstimate))
              ? Number(f.todayEstimate)
              : Number((amount * todayChange).toFixed(2));
            return {
              code: String(f.code || ''),
              name: String(f.name || f.code || ''),
              category: String(f.category || ''),
              subAccount: f.subAccount || undefined,
              amount: Number(amount.toFixed(2)),
              cost: Number(cost.toFixed(2)),
              profit: Number(profit.toFixed(2)),
              profitRate: amount > 0 ? Number((profit / amount).toFixed(4)) : 0,
              todayChange: Number(todayChange.toFixed(4)),
              todayProfit: Number(todayProfit.toFixed(2)),
              navUpdatedAt: f.navUpdatedAt || (f.latest_nav && f.latest_nav.date) || null,
              navHistory: navHistoryMap.get(String(f.code || '')) || '',
              topHoldings: topHoldingsMap.get(String(f.code || '')) || ''
            };
          })
        };

        const jsonText = JSON.stringify(payload, null, 2);
        const copied = await copyTextToClipboard(jsonText);
        if (copied) {
          showToast(`已复制基础数据 JSON（不含完整分析指标）`);
        } else {
          showToast('复制失败，请手动选择复制', 'error');
        }
      })().finally(() => {
        _copyJsonBtn.disabled = false;
        _copyJsonBtn.style.opacity = '';
        _copyJsonBtn.style.pointerEvents = '';
        _copyJsonBtn.textContent = '复制JSON';
      });
      return;
    }

    const externalTestApiBtnAi = e.target.closest('#external-test-api-btn-ai');
    if (externalTestApiBtnAi) {
      const resultArea = document.querySelector('#external-test-result');
      if (resultArea) {
        resultArea.style.display = 'block';
        resultArea.innerHTML = '<span style="color: #86868b; font-size: 12px; font-style: italic;">正在测试 AI 专属 API 接口...</span>';
      }

      const token = localStorage.getItem('genius_external_token');
      if (!token) {
        if (resultArea) {
          resultArea.innerHTML = '<span style="color: #e62c3b; font-weight: 500;">✗ 测试失败：本地无可用 Token 明文，请先点击上方“生成”按钮生成 Token</span>';
        }
        return;
      }

      const apiBase = window.FUND_API_BASE || window.location.origin;
      const fullUrl = `${apiBase}/api/external/analysis/ai?token=${token}`;

      fetch(fullUrl)
        .then(res => {
          if (!res.ok) throw new Error(`HTTP 错误 ${res.status}`);
          return res.json();
        })
        .then(data => {
          if (data && data.success) {
            const firstAccount = data.accounts && data.accounts[0] ? data.accounts[0].accountName : '无';
            const uniqueCodes = new Set();
            if (data.accounts) {
              data.accounts.forEach(acc => {
                if (acc.holdings) {
                  acc.holdings.forEach(h => uniqueCodes.add(h.code));
                }
              });
            }
            const holdingCount = uniqueCodes.size;
            const formattedAssets = Number(data.totalAssets || 0).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

            if (resultArea) {
              resultArea.innerHTML = `
                <div style="color: #34c759; font-weight: 600; margin-bottom: 6px; display: flex; align-items: center; gap: 4px;">
                  <span>✓ AI 专属 API 正常</span>
                </div>
                <div style="display: flex; flex-direction: column; gap: 4px; color: #1d1d1f; font-size: 12px;">
                  <div><b>账户：</b>${esc(firstAccount)}</div>
                  <div><b>总资产：</b>¥${formattedAssets}</div>
                  <div><b>持仓：</b>${holdingCount} 只</div>
                  <div style="color: #86868b; font-size: 11px; margin-top: 2px;">（已优化：历史日线限制为最近10天，不包含账单明细，极度节省 Token 吞吐）</div>
                </div>
              `;
            }
          } else {
            throw new Error(data.error || 'API 响应异常');
          }
        })
        .catch(err => {
          if (resultArea) {
            resultArea.innerHTML = `<span style="color: #e62c3b; font-weight: 500;">✗ API 测试失败：${esc(err.message)}</span>`;
          }
        });
      return;
    }

    const externalCopyApiBtn = e.target.closest('#external-copy-api-btn');
    if (externalCopyApiBtn) {
      const token = localStorage.getItem('genius_external_token');
      if (!token) {
        showToast('复制失败：请先点击上方“生成”按钮生成 Token', 'error');
        return;
      }
      const apiBase = window.FUND_API_BASE || window.location.origin;
      const fullUrl = `${apiBase}/api/external/analysis?token=${token}`;

      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(fullUrl)
          .then(() => showToast('已复制 API 完整地址'))
          .catch(() => showToast('复制失败，请手动选择复制', 'error'));
      } else {
        const tempInput = document.createElement('input');
        tempInput.value = fullUrl;
        document.body.appendChild(tempInput);
        tempInput.select();
        document.execCommand('copy');
        document.body.removeChild(tempInput);
        showToast('已复制 API 完整地址');
      }
      return;
    }

    const externalTestApiBtn = e.target.closest('#external-test-api-btn');
    if (externalTestApiBtn) {
      const resultArea = document.querySelector('#external-test-result');
      if (resultArea) {
        resultArea.style.display = 'block';
        resultArea.innerHTML = '<span style="color: #86868b; font-size: 12px; font-style: italic;">正在测试 API 接口...</span>';
      }

      const token = localStorage.getItem('genius_external_token');
      if (!token) {
        if (resultArea) {
          resultArea.innerHTML = '<span style="color: #e62c3b; font-weight: 500;">✗ 测试失败：本地无可用 Token 明文，请先点击上方“生成”按钮生成 Token</span>';
        }
        return;
      }

      const apiBase = window.FUND_API_BASE || window.location.origin;
      const fullUrl = `${apiBase}/api/external/analysis?token=${token}`;

      fetch(fullUrl)
        .then(res => {
          if (!res.ok) throw new Error(`HTTP 错误 ${res.status}`);
          return res.json();
        })
        .then(data => {
          if (data && data.success) {
            const firstAccount = data.accounts && data.accounts[0] ? data.accounts[0].name : '无';
            const uniqueCodes = new Set();
            if (data.accounts) {
              data.accounts.forEach(acc => {
                if (acc.holdings) {
                  acc.holdings.forEach(h => uniqueCodes.add(h.code));
                }
              });
            }
            const holdingCount = uniqueCodes.size;
            const formattedAssets = Number(data.totalAssets || 0).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

            if (resultArea) {
              resultArea.innerHTML = `
                <div style="color: #34c759; font-weight: 600; margin-bottom: 6px; display: flex; align-items: center; gap: 4px;">
                  <span>✓ API 正常</span>
                </div>
                <div style="display: flex; flex-direction: column; gap: 4px; color: #1d1d1f; font-size: 12px;">
                  <div><b>账户：</b>${esc(firstAccount)}</div>
                  <div><b>总资产：</b>¥${formattedAssets}</div>
                  <div><b>持仓：</b>${holdingCount} 只</div>
                </div>
              `;
            }
          } else {
            throw new Error(data.error || 'API 响应异常');
          }
        })
        .catch(err => {
          if (resultArea) {
            resultArea.innerHTML = `<span style="color: #e62c3b; font-weight: 500;">✗ API 测试失败：${esc(err.message)}</span>`;
          }
        });
      return;
    }

    const externalRevokeBtn = e.target.closest('#external-revoke-btn');
    if (externalRevokeBtn) {
      if (externalRevokeBtn.disabled) return;
      externalRevokeBtn.disabled = true;
      externalRevokeBtn.style.opacity = '0.6';
      externalRevokeBtn.style.pointerEvents = 'none';
      externalRevokeBtn.textContent = '撤销中…';
      providerApi('/api/external/token/revoke', { method: 'POST' })
        .then(() => {
          localStorage.removeItem('genius_external_token');
          localStorage.removeItem('genius_external_token_created_at');
          applyExternalStatus();
          showToast('已撤销');
        })
        .catch(() => showToast('撤销失败', 'error'))
        .finally(() => {
          externalRevokeBtn.disabled = false;
          externalRevokeBtn.style.opacity = '';
          externalRevokeBtn.style.pointerEvents = '';
          externalRevokeBtn.textContent = '撤销';
        });
      return;
    }


    const saveApiBtn = e.target.closest('#save-api-btn');
    if (saveApiBtn) {
      const input = document.querySelector('#api-base-url-input');
      const val = input ? input.value.trim().replace(/\/+$/, '') : '';
      localStorage.setItem('FUND_API_BASE', val);
      window.FUND_API_BASE = val;
      alert('数据源基地址保存并应用成功！');
      setting();
      return;
    }

    const testApiBtn = e.target.closest('#test-api-btn');
    if (testApiBtn) {
      const testCodeInput = document.querySelector('#test-fund-code-input');
      const testCode = testCodeInput ? testCodeInput.value.trim() : '000001';
      const baseUrlInput = document.querySelector('#api-base-url-input');
      const baseUrl = baseUrlInput ? baseUrlInput.value.trim().replace(/\/+$/, '') : '';
      
      const resultDiv = document.querySelector('#test-api-result');
      if (resultDiv) {
        resultDiv.style.display = 'block';
        resultDiv.innerHTML = '<span style="color: #6e6e73;">正在调用接口进行测试连接，请稍候...</span>';
      }
      
      let targetUrl = '';
      if (!baseUrl) {
        targetUrl = `/api/fund/${testCode}`;
      } else {
        if (!baseUrl.startsWith('http://') && !baseUrl.startsWith('https://')) {
          targetUrl = `${window.location.protocol}//${baseUrl}/api/fund/${testCode}`;
        } else {
          targetUrl = `${baseUrl}/api/fund/${testCode}`;
        }
      }
      
      const startTime = performance.now();
      
      fetch(targetUrl)
        .then(async response => {
          const duration = Math.round(performance.now() - startTime);
          if (response.ok) {
            const data = await response.json();
            if (resultDiv) {
              resultDiv.innerHTML = `
                <div style="color: #0e9976; font-weight: 600; margin-bottom: 6px;">✓ 接口连接成功 (耗时: ${duration}ms)</div>
                <div style="font-size: 11px; color: #86868b; margin-bottom: 6px;">请求地址: <span style="font-family: monospace;">${esc(targetUrl)}</span></div>
                <strong style="display:block; margin-bottom: 4px;">返回数据预览：</strong>
                <pre style="margin: 0; background: #f5f5f7; padding: 8px; border-radius: 6px; font-size: 11px; max-height: 120px; overflow-y: auto; font-family: monospace; white-space: pre-wrap; word-break: break-all;">${esc(JSON.stringify(data, null, 2).substring(0, 300))}...</pre>
              `;
            }
          } else {
            if (resultDiv) {
              resultDiv.innerHTML = `
                <div style="color: #e62c3b; font-weight: 600; margin-bottom: 6px;">✗ 接口响应失败 (HTTP 状态码: ${response.status})</div>
                <div style="font-size: 11px; color: #86868b; margin-bottom: 4px;">请求地址: <span style="font-family: monospace;">${esc(targetUrl)}</span></div>
                <div style="font-size: 12px; color: #6e6e73;">请检查接口地址配置是否正确，或该基金代码是否合法。</div>
              `;
            }
          }
        })
        .catch(err => {
          if (resultDiv) {
            resultDiv.innerHTML = `
              <div style="color: #e62c3b; font-weight: 600; margin-bottom: 6px;">✗ 接口连接异常/跨域错误</div>
              <div style="font-size: 11px; color: #86868b; margin-bottom: 6px;">请求地址: <span style="font-family: monospace;">${esc(targetUrl)}</span></div>
              <div style="font-size: 12px; color: #6e6e73; line-height: 1.4;">
                错误详情: <span style="color:#e62c3b; font-family: monospace;">${esc(err.message)}</span><br>
                提示：如果您配置的是外部 API 地址，请确保该 API 服务支持并开启了 **CORS 跨域请求**，否则浏览器由于安全策略会拦截请求。
              </div>
            `;
          }
        });
      return;
    }

    const saveAiConfigBtn = e.target.closest('#save-ai-config-btn');
    if (saveAiConfigBtn) {
      const provider = document.querySelector('#ai-provider-select')?.value || 'OpenAI';
      const baseURL = document.querySelector('#ai-base-url-input')?.value.trim() || '';
      const rawKey = document.querySelector('#ai-api-key-input')?.value.trim() || '';
      const modelName = document.querySelector('#ai-model-name-input')?.value.trim() || 'gpt-5-mini';
      // P3.18：掩码占位未改动 → 保留原 Key（不回填明文、不覆盖成掩码）
      const apiKey = rawKey === '••••••••' ? (window.AI_API_KEY || '') : rawKey;

      localStorage.setItem('AI_PROVIDER', provider);
      localStorage.setItem('AI_BASE_URL', baseURL);
      localStorage.setItem('AI_MODEL_NAME', modelName);
      localStorage.removeItem('AI_ENGINE'); // 保存外部配置 = 退出本地引擎

      if (apiKey) {
        window.AI_API_KEY = apiKey;
        localStorage.setItem('AI_API_KEY', apiKey);
      } else {
        window.AI_API_KEY = '';
        localStorage.removeItem('AI_API_KEY');
      }

      alert('AI 接口配置保存并应用成功！');
      setting();
      return;
    }

    const localEngineBtn = e.target.closest('#local-engine-btn');
    if (localEngineBtn) {
      // P3.18：本地引擎 —— 清空 AI 配置输入框与存储，切换 engine=local（分析/评估理由完全不依赖外部 AI）
      const keyInput = document.querySelector('#ai-api-key-input');
      const baseInput = document.querySelector('#ai-base-url-input');
      if (keyInput) keyInput.value = '';
      if (baseInput) baseInput.value = '';
      window.AI_API_KEY = '';
      localStorage.removeItem('AI_API_KEY');
      localStorage.removeItem('AI_BASE_URL');
      localStorage.setItem('AI_ENGINE', 'local');
      // 清理历史 AI 分析缓存（避免切换后仍显示旧 AI 胡编的摘要/理由）
      Object.keys(localStorage).forEach(function (k) {
        if (k.indexOf('LAST_AI_ANALYSIS') === 0) localStorage.removeItem(k);
      });
      if (typeof window.showToast === 'function') {
        window.showToast('已切换到本地引擎（不调用外部 AI API）', 'success');
      } else {
        alert('已切换到本地引擎（不调用外部 AI API）');
      }
      setting();
      return;
    }

    const testAiBtn = e.target.closest('#test-ai-btn');
    if (testAiBtn) {
      const provider = document.querySelector('#ai-provider-select')?.value || 'OpenAI';
      const baseURL = document.querySelector('#ai-base-url-input')?.value.trim() || '';
      const rawKey = document.querySelector('#ai-api-key-input')?.value.trim() || '';
      const apiKey = rawKey === '••••••••' ? (window.AI_API_KEY || '') : rawKey;
      const modelName = document.querySelector('#ai-model-name-input')?.value.trim() || 'gpt-5-mini';
      const question = document.querySelector('#test-ai-question')?.value.trim() || '现在几点了';
      
      const resultDiv = document.querySelector('#test-ai-result');
      if (resultDiv) {
        resultDiv.style.display = 'block';
        resultDiv.innerHTML = '<span style="color: #6e6e73;">正在发起 AI 服务连接测试，此过程可能需要几秒，请稍候...</span>';
      }
      
      const startTime = performance.now();
      
      fetch('/api/ai/chat', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          message: question,
          config: {
            provider,
            baseURL,
            model: modelName,
            apiKey
          }
        })
      })
      .then(async response => {
        const duration = Math.round(performance.now() - startTime);
        const data = await response.json().catch(() => ({}));
        
        if (response.ok && data.success) {
          if (resultDiv) {
            resultDiv.innerHTML = `
              <div style="color: #0e9976; font-weight: 600; margin-bottom: 6px;">✓ AI 接口调用成功 (耗时: ${duration}ms)</div>
              <div style="font-size: 11px; color: #86868b; margin-bottom: 6px;">使用模型: <span style="font-family: monospace;">${esc(modelName)}</span></div>
              <strong style="display:block; margin-bottom: 4px;">AI 原始回复：</strong>
              <div style="background: #f5f5f7; padding: 10px; border-radius: 6px; font-size: 12px; font-family: system-ui, -apple-system; white-space: pre-wrap; word-break: break-all; max-height: 200px; overflow-y: auto; color: #1d1d1f; border: 1px solid rgba(0,0,0,0.04);">${esc(data.reply)}</div>
            `;
          }
        } else {
          const errMsg = data.error || '未知网络或网关错误';
          if (resultDiv) {
            resultDiv.innerHTML = `
              <div style="color: #e62c3b; font-weight: 600; margin-bottom: 6px;">✗ AI 接口响应失败 (HTTP 状态码: ${response.status})</div>
              <div style="font-size: 12px; color: #6e6e73; margin-bottom: 6px; line-height: 1.4;">
                错误详情: <span style="color:#e62c3b; font-family: monospace; font-weight: 600;">${esc(errMsg)}</span>
              </div>
              <div style="font-size: 11.5px; color: #86868b; line-height: 1.4;">
                排查建议：<br>
                1. 确保在本地后台或环境变量中正确配置了对应的 API Key（如 <span style="font-family: monospace;">OPENAI_API_KEY</span> 等）或者在上方输入框中填写了临时的 API Key；<br>
                2. 检查网络或代理是否能顺畅访问服务商基地址；<br>
                3. 如果使用自定义 Compatible 端点，请确保服务端的 CORS 跨域请求已开启。
              </div>
            `;
          }
        }
      })
      .catch(err => {
        if (resultDiv) {
          resultDiv.innerHTML = `
            <div style="color: #e62c3b; font-weight: 600; margin-bottom: 6px;">✗ 接口调用异常</div>
            <div style="font-size: 12px; color: #6e6e73; line-height: 1.4;">
              错误详情: <span style="color:#e62c3b; font-family: monospace;">${esc(err.message)}</span><br>
              请检查您的网络连接或后端服务器是否正常运行。
            </div>
          `;
        }
      });
      return;
    }

    const copyJsonBtn = e.target.closest('#copy-json-btn');
    if (copyJsonBtn) {
      const backupObj = {
        accounts: s.accounts,
        active: s.getActive()
      };
      const str = JSON.stringify(backupObj, null, 2);
      const textarea = document.querySelector('#backup-json-area');
      if (textarea) {
        textarea.value = str;
        textarea.select();
        try {
          document.execCommand('copy');
          alert('备份 JSON 已成功生成并复制到剪贴板！');
        } catch (err) {
          alert('备份 JSON 已成功生成，请在文本框中手动复制。');
        }
      }
      return;
    }

    const importJsonBtn = e.target.closest('#import-json-btn');
    if (importJsonBtn) {
      const textarea = document.querySelector('#backup-json-area');
      const str = textarea ? textarea.value.trim() : '';
      if (!str || !str.startsWith('{')) {
        alert('请输入有效的备份 JSON 数据！');
        return;
      }

      if (confirm('导入将永久覆盖您当前的所有持仓与历史账户，不可撤销！是否确定导入？')) {
        try {
          const parsed = JSON.parse(str);
          if (parsed && parsed.accounts && typeof parsed.accounts === 'object') {
            Object.keys(s.accounts).forEach(k => delete s.accounts[k]);
            Object.keys(parsed.accounts).forEach(k => {
              s.accounts[k] = parsed.accounts[k];
            });
            const nextActive = s.accounts[parsed.active] ? parsed.active : Object.keys(s.accounts)[0] || '主账户';
            s.setActive(nextActive);
            window.savePortfolioState?.();
            alert('备份数据导入成功！');
            setting();
          } else {
            alert('JSON 数据格式有误，未包含 accounts 属性。');
          }
        } catch (err) {
          alert('JSON 解析失败，请检查数据。');
        }
      }
      return;
    }

    const resetStorageBtn = e.target.closest('#reset-storage-btn');
    if (resetStorageBtn) {
      if (confirm('警告：此操作将重置整个应用程序的本地存储！是否继续？')) {
        localStorage.removeItem('genius-trader-portfolio-v2');
        location.reload();
      }
      return;
    }

    // --- 第三方基金同步 ---
    const yjbQrcodeBtn = e.target.closest('#yjb-qrcode-btn');
    if (yjbQrcodeBtn) { showProviderQRModal('yangjibao'); return; }

    const yjbImportBtn = e.target.closest('#yjb-import-btn');
    if (yjbImportBtn) { runProviderImport('yangjibao', false); return; }

    const yjbOverwriteBtn = e.target.closest('#yjb-overwrite-btn');
    if (yjbOverwriteBtn) {
      showAppleDialog({
        title: '覆盖重导',
        message: '将清空养基宝账户已有持仓后重新导入，是否继续？',
        okText: '覆盖重导',
        danger: true
      }).then(ok => { if (ok) runProviderImport('yangjibao', true); });
      return;
    }

    const yjbLogoutBtn = e.target.closest('#yjb-logout-btn');
    if (yjbLogoutBtn) {
      if (yjbLogoutBtn.disabled) return;
      yjbLogoutBtn.disabled = true;
      yjbLogoutBtn.style.opacity = '0.6';
      yjbLogoutBtn.style.pointerEvents = 'none';
      yjbLogoutBtn.textContent = '退出中…';
      providerApi('/api/provider/yangjibao/logout', { method: 'POST' })
        .then(() => refreshProviderStatus())
        .then(() => refreshSyncedAccounts())
        .then(() => { if (view === 'setting' || view === 'overview' || view === 'portfolio') render(view); applyProviderStatus(); showToast('已退出养基宝'); })
        .catch(() => showToast('退出登录失败', 'error'))
        .finally(() => {
          yjbLogoutBtn.disabled = false;
          yjbLogoutBtn.style.opacity = '';
          yjbLogoutBtn.style.pointerEvents = '';
          yjbLogoutBtn.textContent = '退出登录';
        });
      return;
    }

    const xbyjSmsBtn = e.target.closest('#xbyj-sms-btn');
    if (xbyjSmsBtn) {
      if (xbyjSmsBtn.disabled) return;
      const phone = ((document.querySelector('#xbyj-phone') || {}).value || '').trim();
      if (!/^1\d{10}$/.test(phone)) { showToast('请输入正确的手机号', 'warning'); return; }

      xbyjSmsBtn.disabled = true;
      xbyjSmsBtn.style.pointerEvents = 'none';
      xbyjSmsBtn.style.opacity = '0.6';
      xbyjSmsBtn.textContent = '发送中…';

      providerApi('/api/provider/xiaobeiyangji/sendSMS', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone })
      }).then(() => {
        showToast('验证码已发送，请注意查收');
        let count = 60;
        xbyjSmsBtn.disabled = true;
        xbyjSmsBtn.style.cursor = 'not-allowed';
        xbyjSmsBtn.style.opacity = '0.6';
        xbyjSmsBtn.textContent = `${count}s`;

        const interval = setInterval(() => {
          count--;
          if (count <= 0) {
            clearInterval(interval);
            xbyjSmsBtn.disabled = false;
            xbyjSmsBtn.style.cursor = '';
            xbyjSmsBtn.style.pointerEvents = '';
            xbyjSmsBtn.style.opacity = '';
            xbyjSmsBtn.textContent = '验证码';
          } else {
            xbyjSmsBtn.textContent = `${count}s`;
          }
        }, 1000);
      }).catch(err => {
        xbyjSmsBtn.disabled = false;
        xbyjSmsBtn.style.pointerEvents = '';
        xbyjSmsBtn.style.opacity = '';
        xbyjSmsBtn.textContent = '验证码';
        showToast(`验证码发送失败：${err.message || '网络错误'}`, 'error');
      });
      return;
    }

    const xbyjLoginBtn = e.target.closest('#xbyj-login-btn');
    if (xbyjLoginBtn) {
      if (xbyjLoginBtn.disabled) return;
      const phone = ((document.querySelector('#xbyj-phone') || {}).value || '').trim();
      const code = ((document.querySelector('#xbyj-code') || {}).value || '').trim();
      if (!/^1\d{10}$/.test(phone)) { showToast('请输入正确的手机号', 'warning'); return; }
      if (!code) { showToast('请输入验证码', 'warning'); return; }
      xbyjLoginBtn.disabled = true;
      xbyjLoginBtn.style.opacity = '0.6';
      xbyjLoginBtn.style.pointerEvents = 'none';
      xbyjLoginBtn.textContent = '登录中…';
      providerApi('/api/provider/xiaobeiyangji/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone, code })
      }).then(() => refreshProviderStatus())
        .then(() => { if (view === 'setting') applyProviderStatus(); showToast('小倍养基登录成功'); })
        .catch(err => showToast(`登录失败：${err.message || '网络错误'}`, 'error'))
        .finally(() => {
          xbyjLoginBtn.disabled = false;
          xbyjLoginBtn.style.opacity = '';
          xbyjLoginBtn.style.pointerEvents = '';
          xbyjLoginBtn.textContent = '登录';
        });
      return;
    }

    const xbyjImportBtn = e.target.closest('#xbyj-import-btn');
    if (xbyjImportBtn) { runProviderImport('xiaobeiyangji', false); return; }

    const xbyjOverwriteBtn = e.target.closest('#xbyj-overwrite-btn');
    if (xbyjOverwriteBtn) {
      showAppleDialog({
        title: '覆盖重导',
        message: '将清空小倍养基账户已有持仓后重新导入，是否继续？',
        okText: '覆盖重导',
        danger: true
      }).then(ok => { if (ok) runProviderImport('xiaobeiyangji', true); });
      return;
    }

    const xbyjLogoutBtn = e.target.closest('#xbyj-logout-btn');
    if (xbyjLogoutBtn) {
      if (xbyjLogoutBtn.disabled) return;
      xbyjLogoutBtn.disabled = true;
      xbyjLogoutBtn.style.opacity = '0.6';
      xbyjLogoutBtn.style.pointerEvents = 'none';
      xbyjLogoutBtn.textContent = '退出中…';
      providerApi('/api/provider/xiaobeiyangji/logout', { method: 'POST' })
        .then(() => refreshProviderStatus())
        .then(() => refreshSyncedAccounts())
        .then(() => { if (view === 'setting' || view === 'overview' || view === 'portfolio') render(view); applyProviderStatus(); showToast('已退出小倍养基'); })
        .catch(() => showToast('退出登录失败', 'error'))
        .finally(() => {
          xbyjLogoutBtn.disabled = false;
          xbyjLogoutBtn.style.opacity = '';
          xbyjLogoutBtn.style.pointerEvents = '';
          xbyjLogoutBtn.textContent = '退出登录';
        });
      return;
    }

    // --- 账户层级：新建子账户 / 按板块拆分 ---
    const addSubAccountBtn = e.target.closest('[data-action="add-sub-account"]');
    if (addSubAccountBtn) {
      const parentName = addSubAccountBtn.dataset.parent;
      showAppleInputDialog({
        title: '新建子账户',
        message: `为「${parentName}」创建子账户`,
        placeholder: '例如：半导体、黄金、债券',
        okText: '创建'
      }).then(childName => {
        if (!childName) return;
        if (s.accounts[childName]) { showToast('该账户名称已存在', 'warning'); return; }
        s.accounts[childName] = { name: childName, accountType: 'local', syncSource: null, parent: parentName, funds: [], strategy: [], closedPositions: [] };
        const parent = s.accounts[parentName];
        if (parent) {
          parent.children = parent.children || [];
          parent.children.push(childName);
        }
        window.savePortfolioState?.();
        render('overview');
        showToast(`已创建子账户「${childName}」`);
      });
      return;
    }

    const splitBySectorBtn = e.target.closest('[data-action="split-by-sector"]');
    if (splitBySectorBtn) {
      const parentName = splitBySectorBtn.dataset.parent;
      const parent = s.accounts[parentName];
      if (parent) {
        showAppleDialog({
          title: '按板块拆分',
          message: `将把「${parentName}」的持仓按板块拆分为子账户，父账户只保留汇总。是否继续？`,
          okText: '开始拆分',
          danger: true
        }).then(ok => {
          if (!ok) return;
          const groups = {};
          (parent.funds || []).forEach(f => {
            const sector = sectorNameOf(f);
            (groups[sector] = groups[sector] || []).push(f);
          });
          parent.children = parent.children || [];
          Object.keys(groups).forEach(sector => {
            const childName = `${parentName}-${sector}`;
            if (!s.accounts[childName]) {
              s.accounts[childName] = { name: childName, accountType: 'local', syncSource: null, parent: parentName, funds: [], strategy: [], closedPositions: [] };
            }
            s.accounts[childName].funds = groups[sector];
            if (!parent.children.includes(childName)) parent.children.push(childName);
          });
          parent.funds = [];
          window.savePortfolioState?.();
          render('overview');
          showToast(`已按板块拆分为 ${Object.keys(groups).length} 个子账户`);
        });
      }
      return;
    }

    const deleteSubAccountBtn = e.target.closest('[data-action="delete-sub-account"]');
    if (deleteSubAccountBtn) {
      const childName = deleteSubAccountBtn.dataset.child;
      const parentName = deleteSubAccountBtn.dataset.parent;
      showAppleDialog({
        title: '删除子账户',
        message: `确定删除子账户「${childName}」？其持仓将合并回父账户「${parentName}」，父级总资产不变。`,
        okText: '删除',
        danger: true
      }).then(ok => {
        if (!ok) return;
        const parent = s.accounts[parentName];
        const child = s.accounts[childName];
        if (parent && child) {
          // 子账户持仓合并回父账户（同代码合并金额/收益，流水去重），父级总资产不减少
          mergeFundsInto(parent, child.funds);
          if (Array.isArray(parent.children)) {
            const index = parent.children.indexOf(childName);
            if (index !== -1) parent.children.splice(index, 1);
          }
        }
        delete s.accounts[childName];
        window.savePortfolioState?.();
        render('overview');
        showToast(`已删除子账户「${childName}」，持仓已合并回父账户`);
      });
      return;
    }

    const subAccountCard = e.target.closest('[data-sub-account]');
    if (subAccountCard && !editing) {
      s.setActive(subAccountCard.dataset.subAccount);
      render('portfolio');
      if (typeof window.onActiveAccountChanged === 'function') window.onActiveAccountChanged();
      return;
    }

    const moveAccountsBtn = e.target.closest('[data-action="move-accounts"]');
    if (moveAccountsBtn) {
      const sources = [...selected];
      if (!sources.length) return;
      const targetOptions = Object.keys(s.accounts).filter(n => !sources.includes(n));
      if (!targetOptions.length) {
        showToast('没有可移动的目标账户', 'warning');
        return;
      }
      showMoveAccountsDialog(sources, targetOptions).then(async result => {
        if (!result || !result.target) return;
        const target = s.accounts[result.target];
        if (!target) return;
        // 涉及同步账户：先转为本地账户（解除同步），提示用户后不再调用任何同步接口
        const involved = sources.map(name => s.accounts[name]).concat([target]).filter(Boolean);
        const hasSync = involved.some(isSyncAccount);
        if (hasSync) {
          const ok = await showAppleDialog({
            title: '移动账户',
            message: '修改同步账户持仓后，该账户将解除同步，转换为本地管理账户。',
            okText: '继续',
            cancelText: '取消'
          });
          if (!ok) return;
          involved.forEach(acc => {
            if (!isSyncAccount(acc)) return;
            const oldName = acc.name;
            convertAccountToLocal(acc);
            providerApi('/api/portfolio/rename', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ from: oldName, to: acc.name })
            }).catch(() => {});
          });
        }
        sources.forEach(name => {
          const src = s.accounts[name];
          if (!src || name === result.target) return;
          // 复制持仓（避免源/目标共享同一对象引用）
          const copiedFunds = (src.funds || []).map(f => ({ ...f, transactions: Array.isArray(f.transactions) ? f.transactions.slice() : [] }));
          mergeFundsInto(target, copiedFunds);
          if (!result.keep) {
            // 从其它账户的 children 引用中移除，子账户提升为根账户
            Object.values(s.accounts).forEach(a => {
              if (Array.isArray(a.children)) {
                const i = a.children.indexOf(name);
                if (i !== -1) a.children.splice(i, 1);
              }
            });
            if (Array.isArray(src.children)) {
              src.children.forEach(cn => { if (s.accounts[cn]) s.accounts[cn].parent = undefined; });
            }
            delete s.accounts[name];
          }
        });
        window.savePortfolioState?.();
        render('overview');
        showToast(`已移动 ${sources.length} 个账户到「${result.target}」`);
      });
      return;
    }

    const addFromParentBtn = e.target.closest('[data-action="add-from-parent"]');
    if (addFromParentBtn) {
      const child = acct();
      if (!child || !child.parent) return;
      const parent = s.accounts[child.parent];
      if (!parent || !(parent.funds || []).length) {
        showToast('父账户暂无持仓可添加', 'warning');
        return;
      }
      showAddFromParentDialog(parent.funds, parent.name).then(async result => {
        if (!result || !result.codes.length) return;
        let moved = 0;
        result.codes.forEach(code => {
          const index = (parent.funds || []).findIndex(f => f.code === code);
          if (index === -1) return;
          const fund = parent.funds[index];
          const fundToAdd = result.copy
            ? { ...fund, transactions: Array.isArray(fund.transactions) ? fund.transactions.slice() : [] }
            : fund;
          mergeFundsInto(child, [fundToAdd]);
          if (!result.copy) parent.funds.splice(index, 1);
          moved += 1;
        });
        window.savePortfolioState?.();
        // 从同步父账户移出基金 = 用户主动修改：父账户转为本地账户（解除同步），不再写回服务端
        if (!result.copy && isSyncAccount(parent)) {
          const oldName = parent.name;
          convertAccountToLocal(parent);
          providerApi('/api/portfolio/rename', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ from: oldName, to: parent.name })
          }).catch(() => showToast('父账户同步关系解除失败，请重试', 'warning'));
        }
        render('portfolio');
        showToast(`已添加 ${moved} 个基金到子账户「${child.name}」`);
      });
      return;
    }

    const subTab = e.target.closest('[data-sub-tab]');
    if (subTab) {
      s.setActive(subTab.dataset.subTab);
      render('portfolio');
      if (typeof window.onActiveAccountChanged === 'function') window.onActiveAccountChanged();
      return;
    }

    const parentTab = e.target.closest('[data-parent-tab]');
    if (parentTab) {
      s.setActive(parentTab.dataset.parentTab);
      render('portfolio');
      if (typeof window.onActiveAccountChanged === 'function') window.onActiveAccountChanged();
      return;
    }

    const row=e.target.closest('[data-account]');
    if(row&&!editing){
      s.setActive(row.dataset.account);
      render('portfolio');
      if (typeof window.onActiveAccountChanged === 'function') window.onActiveAccountChanged();
    }
  });
  root.addEventListener('change',e=>{
    const c=e.target.closest('[data-check]');
    if(c)c.checked?selected.add(c.dataset.check):selected.delete(c.dataset.check);
    const d=root.querySelector('[data-action="delete"]');
    if(d)d.disabled=!selected.size;
    const m=root.querySelector('[data-action="move-accounts"]');
    if(m)m.disabled=!selected.size;

    if (e.target.id === 'ai-provider-select') {
      const provider = e.target.value;
      const baseUrlInput = document.querySelector('#ai-base-url-input');
      const modelNameInput = document.querySelector('#ai-model-name-input');
      
      const defaults = {
        'OpenAI': { url: 'https://api.openai.com/v1', model: 'gpt-5-mini' },
        'DeepSeek': { url: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
        'Google Gemini': { url: 'https://generativelanguage.googleapis.com', model: 'gemini-2.5-pro' },
        'Moonshot Kimi': { url: 'https://api.moonshot.cn/v1', model: 'moonshot-v1-8k' },
        'Claude': { url: 'https://api.anthropic.com', model: 'claude-3-5-sonnet-latest' },
        '自定义 OpenAI Compatible': { url: '', model: '' }
      };
      
      if (defaults[provider]) {
        if (baseUrlInput) baseUrlInput.value = defaults[provider].url;
        if (modelNameInput) modelNameInput.value = defaults[provider].model;
      }
    }
  });
  document.querySelectorAll('.nav-tab').forEach(b=>b.addEventListener('click',()=>{editing=false;selected.clear();render(b.dataset.view)}));
  render('portfolio');
  // 阶段1：启动时从服务端加载同步账户权威数据
  // 先同步渲染当前视图（避免刷新瞬间闪现旧演示页），再异步合并同步账户
  render(view);
  refreshProviderStatus().catch(() => {});
  // 官方净值自动补拉放在同步账户合并完成之后，避免账户数据未就绪时按空持仓检查
  refreshSyncedAccounts()
    .then(() => render(view))
    .catch(() => {})
    .then(() => scheduleTodayNavAutoCheck());
  // 统一把新版渲染器挂到全局 state.render，供账户切换等模块调用，
  // 避免旧版 app.js 渲染器覆盖持仓页（导致今日操作建议模块丢失）。
  s.render = render;
  // 账户层级助手（供 account-tabs / portfolio-tabs / live-estimates 等脚本使用）
  s.effectiveFunds = effectiveFundsOf;
  s.rootAccounts = rootAccountsOf;
  // 供详情页等脚本调用的 Apple 风格提示
  window.showToast = showToast;
})();
