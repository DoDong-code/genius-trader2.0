const {
  importFund,
  getFund,
  getFundHoldings,
  getRealtimeFundEstimate,
  listFunds
} = require('../services/fundService');
const { getHistory } = require('../services/navService');
const fundMetrics = require('../services/fundMetricsService');
const { estimatePortfolio } = require('../services/estimateService');
const {
  calculateFundEstimate,
  calculateAccountEstimate
} = require('../services/estimateEngine');
const { calibrateFund } = require('../services/calibrationEngine');
const { fetchStockQuote } = require('../services/marketService');
const { getDatabase } = require('../database/db');
const dbAsync = require('../database/dbAsync');
const fs = require('fs');
const path = require('path');

function sendJson(response, statusCode, payload) {
  response.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type,X-AI-API-Key,Authorization'
  });
  response.end(JSON.stringify(payload));
}

// AI bundle 安全加载：产物缺失或被 ensureAiBundle 标记为缺失时，显式返回 null
// （让调用方返回 503 降级），绝不抛出 500 / 崩溃。避免每次请求都 try/catch require。
function loadAiBundle() {
  if (process.env.__AI_BUNDLE_MISSING === '1') return null;
  try {
    return require('../services/ai/index');
  } catch (e) {
    if (e && e.code === 'MODULE_NOT_FOUND') {
      process.env.__AI_BUNDLE_MISSING = '1';
      return null;
    }
    throw e;
  }
}

// 统一 AI 分析指令（唯一规范来源 = src/services/ai/analysisPrompt.ts UNIFIED_ANALYSIS_INSTRUCTION）：
// 随 analysis-export 授权 JSON 一并输出，使第三方 AI 与分析页共用同一套分析纪律。
// bundle 缺失时返回 ''（导出功能不因指令缺失而失败，向后兼容旧消费方）。
function loadUnifiedAnalysisInstruction() {
  try {
    const ai = loadAiBundle();
    return (ai && ai.UNIFIED_ANALYSIS_INSTRUCTION) || '';
  } catch (e) {
    return '';
  }
}

// 2026-12-02：授权 JSON 精简——优先使用 bundle 暴露的紧凑版分析指令
// （COMPACT_ANALYSIS_INSTRUCTION，与全文同一来源 analysisPrompt.ts，保留动作枚举/
// 交易点消费/输出 JSON 骨架等分析必需约束，删冗长重复说明）；bundle 未含紧凑版时
// 回退全文（向后兼容，分析能力不变）。
function loadCompactAnalysisInstruction() {
  try {
    const ai = loadAiBundle();
    return (ai && ai.COMPACT_ANALYSIS_INSTRUCTION) || (ai && ai.UNIFIED_ANALYSIS_INSTRUCTION) || '';
  } catch (e) {
    return '';
  }
}

// 北京时间 ISO 8601（带 +08:00）：服务器多为 UTC，new Date().toISOString() 恒输出
// UTC（北京 14:29 显示成 06:29Z）。全站用户可见时间统一 Asia/Shanghai；+08:00 后缀
// 自带时区语义，消费方不会二次加 8 小时。
function shanghaiIsoNow() {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
    hour12: false
  }).formatToParts(new Date());
  const get = t => (parts.find(p => p.type === t) || {}).value || '';
  return `${get('year')}-${get('month')}-${get('day')}T${get('hour') === '24' ? '00' : get('hour')}:${get('minute')}:${get('second')}+08:00`;
}

// ---------------------------------------------------------------------------
// AI 聊天上下文：按需注入（最小实现，非意图识别系统）
// 规则：基础上下文只含账户必要信息；仅在问题明显涉及历史/持仓结构时，才从现有
// 缓存/数据库补充。严禁新增外部行情请求；历史只取最近 15 条；十大持仓由
// getFundHoldings 自带 LIMIT 10。绝不发送 fundStore / localStorage 原始缓存 / 全库。
// ---------------------------------------------------------------------------
const AI_HISTORY_KEYWORDS = /历史|走势|净值|最近|近\s*\d+\s*(?:日|天|个?交易日)|回撤|涨跌|趋势|波动|阶段|区间|表现/i;
const AI_HOLDINGS_KEYWORDS = /十大持仓|重仓|底层|持仓结构|行业|股票|成分|个股|集中度/i;
const AI_DEEP_KEYWORDS = /全面分析|深度分析|详细分析|完整分析|综合分析/i;
const AI_HISTORY_LIMIT = 15;

async function buildAiChatContext(account, question) {
  const rawHoldings = (account && Array.isArray(account.holdings)) ? account.holdings : [];
  const context = {
    account: (account && account.name) || '未命名账户',
    strategies: (account && Array.isArray(account.strategies)) ? account.strategies : [],
    holdings: rawHoldings.map(h => ({
      name: (h && h.name) || '',
      code: (h && h.code) || '',
      amount: Number(h && h.amount) || 0,
      profit: Number(h && h.profit) || 0,
      today_change: Number(h && h.today_change) || 0
    }))
  };
  const text = String(question || '');
  const deep = AI_DEEP_KEYWORDS.test(text);
  const needHistory = deep || AI_HISTORY_KEYWORDS.test(text);
  const needHoldings = deep || AI_HOLDINGS_KEYWORDS.test(text);
  if (!needHistory && !needHoldings) return context;

  for (const fund of context.holdings) {
    const code = String(fund.code || '').trim();
    if (!/^\d{6}$/.test(code)) continue; // 非标准基金代码：跳过，避免无效查询
    if (needHistory) {
      try {
        const rows = await getHistory(code, { limit: AI_HISTORY_LIMIT });
        fund.recent15 = (rows || []).map(r => ({ date: r.date, nav: r.nav }));
      } catch (e) { fund.recent15 = null; }
    }
    if (needHoldings) {
      try {
        const rows = await getFundHoldings(code);
        fund.topHoldings = (rows || []).map(r => ({
          name: r.stock_name, code: r.stock_code, weight: r.weight, report_date: r.report_date
        }));
      } catch (e) { fund.topHoldings = null; }
    }
  }
  return context;
}

function routeMatch(pathname, expression) {
  const match = pathname.match(expression);
  return match ? match.slice(1).map(decodeURIComponent) : null;
}

const MAX_BODY_BYTES = Math.max(1, Number(process.env.MAX_BODY_BYTES || 32 * 1024 * 1024)); // 32MB 硬上限，防止大 JSON 撑爆堆（解 OOM）
function readJsonBody(request) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    request.on('data', chunk => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
      total += buf.length;
      if (total > MAX_BODY_BYTES) {
        // 超过硬上限：立即拒绝并销毁连接，避免巨型 body 驻留堆中
        reject(Object.assign(new Error('Request body too large'), { statusCode: 413 }));
        request.destroy();
        return;
      }
      chunks.push(buf);
    });
    request.on('end', () => {
      try {
        const raw = chunks.length ? Buffer.concat(chunks).toString('utf8') : '';
        if (total > 512 * 1024) console.log('[DIAG] large request body bytes=' + total);
        resolve(raw ? JSON.parse(raw) : {});
      } catch (e) {
        reject(Object.assign(new Error('Invalid JSON'), { statusCode: 400 }));
      }
    });
    request.on('error', err => reject(err));
  });
}

async function handleFundApi(request, response, url) {
  if (request.method === 'OPTIONS') {
    sendJson(response, 204, {});
    return true;
  }

  // ---- 只读外部分析 API（Token 管理用会话登录态；数据接口用只读 Token）----
  if (url.pathname.startsWith('/api/external/')) {
    const { handleExternalApi, handleExternalAuthApi } = require('./external');
    if (url.pathname.startsWith('/api/external/token')) {
      const { userFromRequest } = require('../services/authService');
      const user = await userFromRequest(request);
      return handleExternalAuthApi(request, response, url, user ? Number(user.id) : 0);
    }
    return handleExternalApi(request, response, url);
  }

  // ---- 账号认证 ----
  if (url.pathname === '/api/auth/register' && request.method === 'POST') {
    const body = await readJsonBody(request);
    const { register } = require('../services/authService');
    const result = await register(body.email, body.password);
    sendJson(response, 200, { success: true, ...result });
    return true;
  }

  if (url.pathname === '/api/auth/login' && request.method === 'POST') {
    let body;
    try { body = await readJsonBody(request); }
    catch (e) { sendJson(response, e.statusCode || 400, { success: false, error: e.message }); return true; }
    const { login } = require('../services/authService');
    const result = await login(body.email, body.password);
    sendJson(response, 200, { success: true, ...result });
    return true;
  }

  if (url.pathname === '/api/auth/logout' && request.method === 'POST') {
    const { logout, tokenFromRequest } = require('../services/authService');
    await logout(tokenFromRequest(request));
    sendJson(response, 200, { success: true });
    return true;
  }

  if (url.pathname === '/api/auth/me' && request.method === 'GET') {
    const { userFromRequest } = require('../services/authService');
    const user = await userFromRequest(request);
    sendJson(response, 200, { success: true, user });
    return true;
  }

  // ---- 云端账户状态（登录用户或匿名小程序用户持久化）----
  if (url.pathname === '/api/account/state' && request.method === 'GET') {
    const { userFromRequest } = require('../services/authService');
    const { getUserState } = require('../services/accountStateService');
    const user = await userFromRequest(request);
    const userId = user ? Number(user.id) : 0; // 匿名小程序用户用 userId=0
    const state = await getUserState(userId);
    sendJson(response, 200, { success: true, state });
    return true;
  }

  if (url.pathname === '/api/account/state' && request.method === 'PUT') {
    const { userFromRequest } = require('../services/authService');
    const { getUserState, saveUserState, isEmptyStateOverwrite, mergeSlimState } = require('../services/accountStateService');
    const user = await userFromRequest(request);
    const userId = user ? Number(user.id) : 0; // 匿名小程序用户用 userId=0
    let body;
    try { body = await readJsonBody(request); }
    catch (e) { sendJson(response, e.statusCode || 400, { success: false, error: e.message }); return true; }
    if (!body.state) {
      sendJson(response, 400, { success: false, error: '缺少 state' });
      return true;
    }
    // 防误覆盖保护（2026-08-26）：云端已有账户数据时，拒绝空 state 覆盖。
    const existing = await getUserState(userId);
    if (isEmptyStateOverwrite(existing, body.state)) {
      // 二轮审查（项5）：Web 精简形态（accounts 空 + syncMeta 非空）→ 字段增量合并，
      // 保留云端 accounts（mp1 整包形态），只合并策略/活跃账户等字段，不再 409。
      const merged = mergeSlimState(existing, body.state);
      if (merged) {
        try {
          await saveUserState(userId, merged);
          sendJson(response, 200, { success: true, merged: true });
        } catch (e) {
          sendJson(response, e.statusCode || 500, { success: false, error: e.message, code: e.code });
        }
        return true;
      }
      sendJson(response, 409, {
        success: false,
        error: '拒绝覆盖：云端已有账户数据，拒绝写入空/缺失账户状态',
        code: 'EMPTY_STATE_REJECTED'
      });
      return true;
    }
    try {
      await saveUserState(userId, body.state);
    } catch (e) {
      sendJson(response, e.statusCode || 500, { success: false, error: e.message, code: e.code });
      return true;
    }
    sendJson(response, 200, { success: true });
    return true;
  }

  // ---- 账户备份（最多 5 个快照）----
  if (url.pathname === '/api/account/backups' && request.method === 'GET') {
    const { userFromRequest } = require('../services/authService');
    const { listBackups } = require('../services/accountBackupService');
    const user = await userFromRequest(request);
    const userId = user ? Number(user.id) : 0;
    const backups = await listBackups(userId);
    sendJson(response, 200, { success: true, backups });
    return true;
  }

  if (url.pathname === '/api/account/backups' && request.method === 'POST') {
    const { userFromRequest } = require('../services/authService');
    const { createBackup, listBackups } = require('../services/accountBackupService');
    const user = await userFromRequest(request);
    const userId = user ? Number(user.id) : 0;
    let body;
    try { body = await readJsonBody(request); }
    catch (e) { sendJson(response, e.statusCode || 400, { success: false, error: e.message }); return true; }
    if (!body.state) {
      sendJson(response, 400, { success: false, error: '缺少 state' });
      return true;
    }
    await createBackup(userId, body.state, body.reason || 'manual');
    const backups = await listBackups(userId);
    sendJson(response, 200, { success: true, backups });
    return true;
  }

  {
    const restoreMatch = url.pathname.match(/^\/api\/account\/backups\/(\d+)\/restore$/);
    if (restoreMatch && request.method === 'POST') {
      const { userFromRequest } = require('../services/authService');
      const { getBackup } = require('../services/accountBackupService');
      const { saveUserState } = require('../services/accountStateService');
      const user = await userFromRequest(request);
      const userId = user ? Number(user.id) : 0;
      const snapshot = await getBackup(userId, restoreMatch[1]);
      if (!snapshot) {
        sendJson(response, 404, { success: false, error: '备份不存在' });
        return true;
      }
      // 恢复：写回 user_data（upsert，原子单条写入，失败不破坏现有数据）
      try {
        await saveUserState(userId, snapshot);
        sendJson(response, 200, { success: true, state: snapshot });
      } catch (e) {
        sendJson(response, e.statusCode || 500, { success: false, error: '恢复失败：' + (e.message || '未知错误'), code: e.code });
      }
      return true;
    }
  }

  // 删除备份（仅限本人）
  {
    const deleteMatch = url.pathname.match(/^\/api\/account\/backups\/(\d+)$/);
    if (deleteMatch && request.method === 'DELETE') {
      const { userFromRequest } = require('../services/authService');
      const { deleteBackup, listBackups } = require('../services/accountBackupService');
      const user = await userFromRequest(request);
      const userId = user ? Number(user.id) : 0;
      await deleteBackup(userId, deleteMatch[1]);
      const backups = await listBackups(userId);
      sendJson(response, 200, { success: true, backups });
      return true;
    }
  }

  if (url.pathname === '/api/portfolio/delete' && request.method === 'POST') {
    const body = await readJsonBody(request);
    const { clearSyncedAccount } = require('../services/portfolioService');
    const { userFromRequest } = require('../services/authService');
    const user = await userFromRequest(request);
    const userId = user ? Number(user.id) : 0;
    if (!body.account_id) {
      sendJson(response, 400, { success: false, error: '缺少 account_id' });
      return true;
    }
    await clearSyncedAccount(body.account_id, userId);
    sendJson(response, 200, { success: true });
    return true;
  }

  if (url.pathname === '/api/portfolio/rename' && request.method === 'POST') {
    const body = await readJsonBody(request);
    const { markSyncedAccountConverted } = require('../services/portfolioService');
    const { userFromRequest } = require('../services/authService');
    const user = await userFromRequest(request);
    const userId = user ? Number(user.id) : 0;
    if (!body.from || !body.to) {
      sendJson(response, 400, { success: false, error: '缺少 from/to' });
      return true;
    }
    // 同步账户改名 = 用户主动修改：原同步账户转为休眠记录（保留数据、不再自动恢复）
    await markSyncedAccountConverted(body.from, userId);
    sendJson(response, 200, { success: true });
    return true;
  }

  if (url.pathname === '/api/portfolio/update' && request.method === 'POST') {
    const body = await readJsonBody(request);
    const { replaceSyncedAccount } = require('../services/portfolioService');
    const { userFromRequest } = require('../services/authService');
    const user = await userFromRequest(request);
    const userId = user ? Number(user.id) : 0;
    if (!body.account_id || !Array.isArray(body.funds)) {
      sendJson(response, 400, { success: false, error: '缺少 account_id 或 funds' });
      return true;
    }
    await replaceSyncedAccount(body.account_id, body.funds, userId);
    sendJson(response, 200, { success: true });
    return true;
  }

  // 数据增强：统一「基金分析 JSON」导出端点（Web + 小程序共用同一数据源与计算规则）。
  // 与 AI 分析（/api/ai/analyze）同源：buildAnalysisPortfolio 生成 performance / benchmark /
  // allocation / portfolioSummary，并保留原有导出字段（amount/cost/profit/todayChange/.../
  // navHistory/topHoldings）。navHistory 保持近 15 个交易日的精简字符串，不扩大体积。
  // 账户级历史盈亏序列（2026-11-20 盈亏分析抽屉）：官方净值还原日收益/累计收益，
  // 只读不写、不触外部行情；口径与近似限制见 pnlHistoryService 文件头注释。
  if (url.pathname === '/api/portfolio/pnl-history' && request.method === 'GET') {
    const { userFromRequest } = require('../services/authService');
    const user = await userFromRequest(request);
    const userId = user ? Number(user.id) : 0;
    if (!userId) {
      sendJson(response, 401, { success: false, error: '请先登录' });
      return true;
    }
    const accountName = url.searchParams.get('account') || '';
    if (!accountName) {
      sendJson(response, 400, { success: false, error: '缺少 account 参数' });
      return true;
    }
    try {
      const { buildPnlHistory, buildPnlDetail } = require('../services/pnlHistoryService');
      // 2026-11-20 二轮：from+to → 区间盈亏明细（日历点击某日/某月/某年 → 每只基金拆分）
      const from = url.searchParams.get('from');
      const to = url.searchParams.get('to');
      if (from || to) {
        if (!from || !to) {
          sendJson(response, 400, { success: false, error: '区间明细需同时提供 from 与 to' });
          return true;
        }
        let detail;
        try {
          detail = await buildPnlDetail(userId, accountName, from, to);
        } catch (de) {
          if (de && (de.code === 'BAD_DATE' || de.code === 'BAD_RANGE')) {
            sendJson(response, 400, { success: false, error: de.message });
            return true;
          }
          throw de;
        }
        if (!detail) {
          sendJson(response, 404, { success: false, error: `未找到账户「${accountName}」` });
          return true;
        }
        sendJson(response, 200, Object.assign({ success: true }, detail));
        return true;
      }
      const result = await buildPnlHistory(userId, accountName, url.searchParams.get('days'));
      if (!result) {
        sendJson(response, 404, { success: false, error: `未找到账户「${accountName}」` });
        return true;
      }
      sendJson(response, 200, Object.assign({ success: true }, result));
    } catch (e) {
      sendJson(response, 500, { success: false, error: e && e.message ? e.message : '盈亏历史构建失败' });
    }
    return true;
  }

  if (url.pathname === '/api/portfolio/analysis-export' && request.method === 'GET') {
    const { userFromRequest } = require('../services/authService');
    const user = await userFromRequest(request);
    const userId = user ? Number(user.id) : 0;
    if (!userId) {
      sendJson(response, 401, { success: false, error: '请先登录' });
      return true;
    }
    const accountName = url.searchParams.get('account') || undefined;
    // 按钮真实进度（2026-12-01 二轮，additive）：携带 jobId 时注册进度任务——
    // 「生成」按钮轮询 /api/task-progress 拿真实百分比（逐基金增强真实计数）。
    // 不带 jobId 的旧调用方（mp1 / 外部 AI / 复制JSON）完全不受影响。
    const progressJobId = url.searchParams.get('jobId') || null;
    let progressDone = false;
    if (progressJobId) {
      const { createProgressJob, setStepRunning, setStepDone, setStepFailed, finishJob } = require('../services/aiProgressService');
      createProgressJob(progressJobId, { label: '生成分析数据' }, [
        { key: 'holdings', title: '读取账户持仓' },
        { key: 'enrich', title: '逐基金增强分析' },
        { key: 'export', title: '生成导出数据' }
      ]);
      setStepRunning(progressJobId, 'holdings');
    }
    try {
      // 紧凑导出（2026-10-21 用户确认）：?compact=1 时 holdings 改为 {columns, rows} 扁平宽表，
      // 消除每行重复字段名；不带参数保持原对象数组契约（mp1 / 旧调用方不受影响）。
      const compact = url.searchParams.get('compact') === '1';
      const { runInRequestScope } = require('../utils/requestScope');
      const payload = await runInRequestScope(async () => {
        const { buildAnalysisPortfolio, loadUserAccounts, buildDataWarnings } = require('../services/portfolioAnalysisService');
        const { requestMemo } = require('../utils/requestScope');
        // 真实进度回调（仅按钮任务携带 jobId 时注入）：account 事件=持仓读取完成，
        // fund-done/fund-failed=逐基金增强真实计数。绝不虚构事件。
        const onProgress = progressJobId ? (ev => {
          const { setStepRunning, setStepDone, setStepDetail, updateCountProgress } = require('../services/aiProgressService');
          if (!ev || progressDone) return;
          if (ev.type === 'account') {
            setStepDone(progressJobId, 'holdings', `账户「${ev.accountName || ''}」${ev.fundCount || 0} 只基金`);
            setStepRunning(progressJobId, 'enrich');
            updateCountProgress(progressJobId, { type: 'init', total: ev.fundCount || 0 });
          } else if (ev.type === 'fund-done') {
            updateCountProgress(progressJobId, { type: 'fund-done' });
            const { getProgressSnapshot } = require('../services/aiProgressService');
            const snap = getProgressSnapshot(progressJobId);
            if (snap && snap.fundProgress.total > 0) {
              setStepDetail(progressJobId, 'enrich', `${snap.fundProgress.done}/${snap.fundProgress.total}`);
            }
          } else if (ev.type === 'fund-failed') {
            updateCountProgress(progressJobId, { type: 'fund-failed', code: ev.code, name: ev.name, reason: ev.reason });
          }
        }) : null;
        // 2026-10-20 实测（用户截图 HTTP 500 "Analysis timeout after 20000ms"）：
        // 重账户的 buildAnalysisPortfolio 会超过全局默认 20s 软超时（Neon 远程逐查询延迟 +
        // 基准/净值历史首次回填各有一次 8s 等待），导致完整导出必然失败。
        // 仅本端点放宽到 90s：仍低于 Render 代理 ~100s 上限，也低于前端 120s 预算；
        // 全局默认 ANALYSIS_TIMEOUT_MS 与 AI analyze / external 路径不受影响。
        const portfolio = await buildAnalysisPortfolio(
          userId,
          Object.assign(
            accountName ? { account: accountName } : { useActive: true },
            { timeoutMs: 90000 },
            onProgress ? { onProgress } : {}
          )
        );
        if (progressJobId && !progressDone) {
          const { setStepDone, setStepRunning } = require('../services/aiProgressService');
          setStepDone(progressJobId, 'enrich');
          setStepRunning(progressJobId, 'export');
        }
        if (!portfolio || !portfolio.account) {
          return null;
        }
        const accounts = await loadUserAccounts(userId);
        const rawAccount = accounts.find(a => a.name === portfolio.account.name) || null;
        const rawFunds = (rawAccount && Array.isArray(rawAccount.funds)) ? rawAccount.funds : [];
        const fundsOut = [];
        for (const h of (portfolio.holdings || [])) {
          const rawFund = rawFunds.find(f => String(f.code) === String(h.code)) || null;
          let topHoldings = '';
          try {
            topHoldings = await requestMemo(`tophold:${h.code}`, async () => {
              const rows = await getFundHoldings(String(h.code)) || [];
              const list = rows
                .map(r => {
                  const w = Number(r.weight);
                  const pct = Number.isFinite(w) ? (w < 1 ? w * 100 : w) : null;
                  return { name: String(r.stock_name || ''), pct };
                })
                .filter(r => r.name && r.pct !== null)
                .slice(0, 10);
              return list.length ? list.map(r => `${r.name}(${r.pct.toFixed(2)}%)`).join(', ') : '';
            });
          } catch (e) { topHoldings = ''; }
          fundsOut.push({
            code: h.code,
            name: h.name,
            category: String((rawFund && (rawFund.category || rawFund.fund_type)) || h.type || ''),
            subAccount: rawFund ? rawFund.subAccount || undefined : undefined,
            amount: Number((Number(h.amount) || 0).toFixed(2)),
            cost: Number((Number(h.cost) || 0).toFixed(2)),
            profit: Number((Number(h.profit) || 0).toFixed(2)),
            // 盈亏率与 AI 同源（buildAnalysisPortfolio.enrichFund）：成本口径 profit/cost，
            // 与 Web / 小程序持仓页 holdingRate 一致；cost 无效时 null，禁止 0 冒充。
            // 注意必须先排除 null/undefined：Number(null)===0 会把「无盈亏率」冒充成 0（2026-10-20 审计修复）。
            profitRate: (h.profitRate !== null && h.profitRate !== undefined && Number.isFinite(Number(h.profitRate)))
              ? Number(Number(h.profitRate).toFixed(4))
              : null,
            todayChange: Number((Number(h.todayEstimate) || 0).toFixed(4)),
            todayProfit: Number((Number(h.today_change) || 0).toFixed(2)),
            navUpdatedAt: (Array.isArray(h.history) && h.history.length)
              ? h.history[h.history.length - 1].date
              : (rawFund && rawFund.navUpdatedAt) || null,
            navHistory: fundMetrics.compactNavHistoryString(h.history || [], 15),
            topHoldings,
            performance: h.performance || null,
            benchmark: h.benchmark || null,
            allocation: h.allocation || null,
            // 基金间重仓股重叠明细（computeOverlapMap 共用遍历产出，enrichFund 已挂 h）；
            // 无数据/单只基金时为 null，禁止冒充「无重合」。
            overlapDetail: h.overlapDetail === undefined ? null : h.overlapDetail,
            // 交易点（买入/卖出/加仓/减仓，最新在前）：同步账户由同步差异推导（portfolioService），
            // 手动账户为用户记账；rawFund 全量优先，回退 enrichFund 近 8 条；无记录 []。
            transactions: (rawFund && Array.isArray(rawFund.transactions))
              ? rawFund.transactions
              : (Array.isArray(h.transactions) ? h.transactions : [])
          });
        }
        return {
          // 北京时间 ISO（+08:00）：UTC 服务器原先恒输出 06:29Z 这类 UTC 时间
          generatedAt: shanghaiIsoNow(),
          // 统一标准 JSON 结构版本（与外部 AI 专属 API buildAnalysisCompactJson 同一常量）
          schemaVersion: require('../services/portfolioAnalysisService').STANDARD_ANALYSIS_JSON_SCHEMA_VERSION,
          // 统一 AI 分析指令（与分析页 /api/ai/analyze 同一规范；2026-12-02 起输出紧凑版，
          // 保留动作枚举/交易点消费/输出骨架，删冗长重复说明，分析能力不变）：
          // 复制 JSON 后可直接交给任意第三方 AI；仅文本精简，字段结构不变。
          analysisInstruction: loadCompactAnalysisInstruction(),
          account: {
            name: portfolio.account.name,
            type: (rawAccount && rawAccount.accountType) || portfolio.account.type || 'manual',
            fundCount: fundsOut.length,
            totalValue: Number((Number(portfolio.account.totalValue) || 0).toFixed(2))
          },
          strategies: Array.isArray(portfolio.strategies) ? portfolio.strategies.slice() : [],
          portfolioSummary: portfolio.portfolioSummary || null,
          // 数据校验警告（真实数据源问题如实标注：profitRate 口径、基准不可用原因、策略缺失）。
          // 不改变任何原有字段结构，仅追加校验输出。
          dataWarnings: buildDataWarnings(portfolio),
          holdings: fundsOut
        };
      }, { userId });
      if (!payload) {
        if (progressJobId && !progressDone) {
          const { setStepFailed, finishJob } = require('../services/aiProgressService');
          setStepFailed(progressJobId, 'export', '账户不存在');
          finishJob(progressJobId, 'failed');
          progressDone = true;
        }
        sendJson(response, 404, { success: false, error: '账户不存在' });
        return true;
      }
      // buildCompactExport 必须在本层解构（2026-10-21 修复 ReferenceError：
      // 此前误放入 runInRequestScope 回调内部解构，而使用点在回调外的 sendJson 行，
      // 块级作用域不可见 → compact=1 时 HTTP 500 "buildCompactExport is not defined"。
      // 默认路径因短路求值未评估该标识符，本地测试此前未暴露）。
      const { buildCompactExport } = require('../services/portfolioAnalysisService');
      if (progressJobId && !progressDone) {
        const { setStepDone, finishJob } = require('../services/aiProgressService');
        setStepDone(progressJobId, 'export');
        finishJob(progressJobId, 'success');
        progressDone = true;
      }
      sendJson(response, 200, { success: true, export: compact ? buildCompactExport(payload) : payload });
    } catch (err) {
      if (progressJobId && !progressDone) {
        const { finishJob } = require('../services/aiProgressService');
        finishJob(progressJobId, 'failed');
        progressDone = true;
      }
      sendJson(response, err.statusCode || 500, { success: false, error: err.message || '导出失败' });
    }
    return true;
  }

  // 第三方 Provider API（养基宝 / 小倍养基）
  if (url.pathname.startsWith('/api/provider/')) {
    const { handleProviderApi } = require('./provider');
    const { userFromRequest } = require('../services/authService');
    const user = await userFromRequest(request);
    await handleProviderApi(request, response, url, user ? Number(user.id) : 0);
    return true;
  }

  // Handle AI Routes
  if (url.pathname.startsWith('/api/ai/')) {
    if (url.pathname === '/api/ai/models' && request.method === 'GET') {
      sendJson(response, 200, {
        success: true,
        models: {
          "OpenAI": ["gpt-5-mini", "gpt-4o", "gpt-4o-mini"],
          "DeepSeek": ["deepseek-chat", "deepseek-coder"],
          "Google Gemini": ["gemini-2.5-pro", "gemini-2.5-flash"],
          "Moonshot Kimi": ["moonshot-v1-8k", "moonshot-v1-32k"],
          "Claude": ["claude-3-5-sonnet-latest", "claude-3-5-haiku-latest"],
          "自定义 OpenAI Compatible": []
        }
      });
      return true;
    }

    if (request.method === 'POST') {
      const body = await new Promise((resolve, reject) => {
        let chunkStr = '';
        request.on('data', chunk => { chunkStr += chunk; });
        request.on('end', () => {
          try {
            resolve(chunkStr ? JSON.parse(chunkStr) : {});
          } catch (e) {
            reject(new Error('Invalid JSON'));
          }
        });
        request.on('error', err => reject(err));
      });

      // Extract custom API key from headers if available
      const headerKey = request.headers['x-ai-api-key'];

      if (url.pathname === '/api/ai/chat') {
        const message = body.message;
        const config = body.config || {};
        if (headerKey && !config.apiKey) {
          config.apiKey = headerKey;
        }
        
        const ai = loadAiBundle();
        if (!ai) {
          sendJson(response, 503, { success: false, error: 'AI 服务暂不可用（构建产物缺失，请先执行 npm run build:ai）' });
          return true;
        }
        try {
          // 服务端按需组装 AI 上下文：仅当调用方附带 account 时注入；
          // 未附带 account 的旧调用方式保持原样（纯 chat，不注入任何数据）。
          let aiMessage = message;
          if (body.account && typeof body.account === 'object') {
            const context = await buildAiChatContext(body.account, message);
            // P3.19：连续追问上下文继承（同一账户、同一次分析）——把前端回传的最近 N 条 Q&A 拼进 prompt
            const historyArr = Array.isArray(body.history) ? body.history.slice(-4) : [];
            const historyText = historyArr.length
              ? '\n【历史对话，请继承理解，不要每次重新只盯当天数据】\n' +
                historyArr.map((h, i) => `Q${i + 1}: ${h && h.q ? h.q : ''}\nA${i + 1}: ${h && h.a ? h.a : ''}`).join('\n') + '\n'
              : '';
            if (body.review) {
              aiMessage = `${body.reviewNote || '复盘分析'}。请对以下基金组合进行复盘分析，包括：今日行情与持仓表现回顾、主要涨跌原因、明日关注要点、投资纪律执行情况与后续操作建议。${historyText}\n组合数据：\n${JSON.stringify(context, null, 2)}\n`;
            } else {
              const style = body.brief
                ? '回答请高度简洁，控制在200字以内，直接给结论和关键操作建议，不要展开分析、不要长篇分点。'
                : '回答简洁明了、直击要点，避免冗余，不要过度展开。';
              aiMessage = `请基于以下基金组合数据回答用户问题。${style}${historyText}\n组合数据：\n${JSON.stringify(context, null, 2)}\n用户问题：${message}`;
            }
          }
          const reply = await ai.chat(aiMessage, config);
          sendJson(response, 200, { success: true, reply });
        } catch (err) {
          sendJson(response, 500, { success: false, error: err.message });
        }
        return true;
      }

      if (url.pathname === '/api/ai/analyze') {
        const config = body.config || {};
        if (headerKey && !config.apiKey) {
          config.apiKey = headerKey;
        }

        // 诊断请求日志
        try {
          fs.appendFileSync(path.join(__dirname, '..', 'ai-trace.log'),
            `[${new Date().toISOString()}] /api/ai/analyze 收到请求. provider=${config.provider} model=${config.model} hasKey=${!!(config.apiKey)} keyLen=${(config.apiKey||'').length}\n`);
        } catch (e) {}

        // 真实诊断进度（2026-12-01，additive）：前端传 jobId 时记录真实任务进度，
        // 前端诊断期间轮询 GET /api/ai/analyze-progress?jobId=xxx；无 jobId 的旧调用方完全不受影响。
        const jobId = body && body.jobId ? String(body.jobId) : null;
        const prog = jobId ? require('../services/aiProgressService') : null;
        if (prog) {
          prog.createProgressJob(jobId, { provider: config.provider, model: config.model });
          prog.setStepRunning(jobId, 'holdings', '正在读取账户信息……');
        }

        // 统一数据源：与持仓页面、外部分析 API 一致（服务端按当前登录用户构建）
        // 2026-10-21：内部 AI 改走 getOrBuildAnalysisData 统一构建入口——与外部 AI
        // 共用同一份标准 JSON 与 5 分钟跨请求共享缓存（命中时不再重复估值链/历史/基准计算）。
        const { userFromRequest } = require('../services/authService');
        const user = await userFromRequest(request);
        const userId = user ? Number(user.id) : 0;
        const { getOrBuildAnalysisData } = require('../services/portfolioAnalysisService');
        let portfolio;
        let dataNotice = null; // additive：构建失败原因随响应暴露（不破坏前端契约），杜绝静默回退伪装成「AI 数据缺失」
        // 逐基金真实进度（仅 jobId 存在时接线；计数在闭包内维护，detail 实时更新）
        let fundTotal = 0, fundDoneN = 0, fundFailN = 0;
        const failedFunds = [];
        const progressOptions = prog ? {
          onProgress: ev => {
            try {
              if (!ev) return;
              if (ev.type === 'account') {
                fundTotal = Math.max(0, Number(ev.fundCount) || 0);
                prog.updateFundProgress(jobId, { type: 'init', total: fundTotal });
                prog.setStepDetail(jobId, 'holdings',
                  `账户「${ev.accountName}」共 ${fundTotal} 只基金，持仓总额 ¥${Number(ev.totalValue || 0).toLocaleString('zh-CN')}，正在逐只构建分析数据...`);
                prog.setStepRunning(jobId, 'history', `正在获取 ${fundTotal} 只基金的历史净值与指标... 0/${fundTotal}`);
              } else if (ev.type === 'fund-done') {
                fundDoneN += 1;
                prog.updateFundProgress(jobId, ev);
                prog.setStepDetail(jobId, 'history',
                  `已完成 ${fundDoneN + fundFailN}/${fundTotal} 只基金（近1/3/6/12月收益、回撤、波动率、基准超额）`);
              } else if (ev.type === 'fund-failed') {
                fundFailN += 1;
                failedFunds.push(`${ev.name || ev.code}（${ev.reason || '历史数据读取失败'}）`);
                prog.updateFundProgress(jobId, ev);
                prog.setStepDetail(jobId, 'history',
                  `已完成 ${fundDoneN + fundFailN}/${fundTotal} 只基金；历史数据缺失：${failedFunds.join('、')}`);
              }
            } catch (_e) { /* 进度事件绝不影响诊断主流程 */ }
          }
        } : {};
        try {
          // 修复账户错配：优先采用前端当前选中的账户名（body.portfolio.account），
          // 避免「前端选中默认账户(5万+)，AI 却分析了另一只账户」的错配。
          // 后端 state.active 与前端的 s.getActive() 解析可能不一致，不再信任 useActive 单点。
          // timeoutMs=90000：生产构建（历史回填/估值链）常超默认 20s（与 analysis-export 同根因），
          // 超时抛错会触发前端兜底数据（仅 5 个基础字段），AI 将报「成本/业绩/重仓均未提供」。
          const reqAccount = (body && body.portfolio && body.portfolio.account) || null;
          let entry = await getOrBuildAnalysisData(userId, Object.assign(
            reqAccount ? { account: reqAccount, timeoutMs: 90000 } : { useActive: true, timeoutMs: 90000 },
            progressOptions
          ));
          portfolio = entry.portfolio;
          // 显式账户未匹配到（name 不一致等边缘情况）时回退 useActive，保证分析不中断
          if (reqAccount && (!portfolio || !portfolio.account)) {
            entry = await getOrBuildAnalysisData(userId, Object.assign({ useActive: true, timeoutMs: 90000 }, progressOptions));
            portfolio = entry.portfolio;
          }

          // ── 真实进度：数据构建完成节点（holdings/history/transactions/risk 全部基于真实构建结果）──
          if (prog && portfolio && Array.isArray(portfolio.holdings)) {
            const _funds = portfolio.holdings;
            const _totalValue = (_funds || []).reduce((s, f) => s + (Number(f.amount) || 0), 0);
            const _cacheState = entry && entry.cacheState ? entry.cacheState : 'miss';
            const _cacheNote = _cacheState === 'hit'
              ? '（命中 5 分钟共享缓存，直接复用上次构建结果，未重新获取数据）'
              : (_cacheState === 'shared' ? '（与其他诊断请求共用同一次构建）'
                : '（历史净值/业绩/基准数据来自数据库，窗口不足时已自动增量回补）');
            prog.setStepDone(jobId, 'holdings',
              `已读取 ${_funds.length} 只基金，持仓总额 ¥${_totalValue.toLocaleString('zh-CN')}${_cacheNote}`);

            const _failNote = failedFunds.length ? `；历史数据缺失：${failedFunds.join('、')}` : '';
            prog.setStepDone(jobId, 'history',
              fundTotal > 0
                ? `已完成 ${fundDoneN + fundFailN}/${fundTotal} 只基金（近1/3/6/12月收益、最大回撤、波动率、基准超额${_cacheState === 'hit' ? '，命中缓存未重新获取' : ''}）${_failNote}`
                : ((_cacheState === 'hit' || _cacheState === 'shared')
                  ? '命中 5 分钟共享缓存，历史指标复用上次诊断的真实获取结果，本次未重新获取'
                  : '数据来自前端基础数据，未执行逐基金历史获取'));

            // 交易记录真实统计（transactions 来自第三方同步推导与用户记账）
            let _txnBuy = 0, _txnSell = 0;
            (_funds || []).forEach(f => {
              (Array.isArray(f.transactions) ? f.transactions : []).forEach(t => {
                if (/买|加|申购|定投|入|buy/i.test(t && t.type || '')) _txnBuy += 1;
                else if (/卖|减|赎|出|清|sell/i.test(t && t.type || '')) _txnSell += 1;
              });
            });
            const _txnTotal = _txnBuy + _txnSell;
            prog.setStepDone(jobId, 'transactions', _txnTotal > 0
              ? `已读取 ${_txnTotal} 笔交易（买入/加仓 ${_txnBuy} 笔、卖出/减仓 ${_txnSell} 笔），已生成近期加减仓摘要`
              : '暂无交易记录（近期加减仓摘要将如实标注「无交易记录」，不编造交易信号）');

            // 组合风险真实汇总（全部来自构建结果，缺失项如实跳过）
            try {
              const _riskParts = [];
              const _sectorAgg = {};
              let _profitSum = 0, _profitKnown = false;
              (_funds || []).forEach(f => {
                const _amt = Number(f.amount) || 0;
                const _sec = (f.allocation && f.allocation.sector) || f.direction || f.type || '未分类';
                _sectorAgg[_sec] = (_sectorAgg[_sec] || 0) + _amt;
                if (Number.isFinite(Number(f.profit))) { _profitSum += Number(f.profit); _profitKnown = true; }
              });
              if (_totalValue > 0) {
                const _topSector = Object.keys(_sectorAgg).sort((a, b) => _sectorAgg[b] - _sectorAgg[a])[0];
                if (_topSector) {
                  _riskParts.push(`最大板块「${_topSector}」占比 ${((_sectorAgg[_topSector] / _totalValue) * 100).toFixed(1)}%`);
                }
              }
              if (_profitKnown) {
                _riskParts.push(`组合合计${_profitSum >= 0 ? '浮盈' : '浮亏'} ¥${Math.abs(Math.round(_profitSum)).toLocaleString('zh-CN')}`);
              }
              const _mddWorst = (_funds || [])
                .filter(f => f.performance && Number.isFinite(Number(f.performance.maxDrawdown1y)))
                .sort((a, b) => Number(b.performance.maxDrawdown1y) - Number(a.performance.maxDrawdown1y))[0];
              if (_mddWorst) {
                _riskParts.push(`近1年最大回撤最深：${_mddWorst.name || _mddWorst.code}（${(Number(_mddWorst.performance.maxDrawdown1y) * 100).toFixed(2)}%）`);
              }
              prog.setStepDone(jobId, 'risk', `已完成组合风险数据整理：${_riskParts.length ? _riskParts.join('；') : '组合风险字段数据不足'}`);
            } catch (_re) {
              prog.setStepDone(jobId, 'risk', '已完成组合风险数据整理（部分风险字段缺失，已如实标注）');
            }
          }
        } catch (err) {
          // 兜底：使用客户端提供的结构，不破坏现有功能；失败原因必须可见（日志 + dataNotice）
          console.error('[ai/analyze] 服务端分析数据构建失败，回退前端基础数据:', err && err.message);
          dataNotice = `服务端完整数据构建失败（${(err && err.message) || '未知错误'}），本次诊断基于前端基础数据（无成本/业绩/回撤/重仓明细）`;
          portfolio = body.portfolio;
          // 真实进度：构建失败的阶段必须如实标注为失败（不得伪装成功）
          if (prog) {
            prog.setStepFailed(jobId, 'holdings', `服务端完整数据构建失败：${(err && err.message) || '未知错误'}`);
            prog.setStepFailed(jobId, 'history', '未执行：服务端数据构建失败，本次基于前端基础数据');
            prog.setStepFailed(jobId, 'transactions', '未执行：服务端数据构建失败，本次基于前端基础数据');
            prog.setStepFailed(jobId, 'risk', '未执行：服务端数据构建失败，本次基于前端基础数据');
          }
        }
        if (body && body.userQuery) {
          // 浅拷贝挂载 userQuery：共享缓存对象一律只读，禁止原地修改（否则污染其他调用方）
          portfolio = portfolio ? { ...portfolio, userQuery: body.userQuery } : { userQuery: body.userQuery };
        }

        const ai = loadAiBundle();
        if (!ai) {
          if (prog) {
            prog.setStepFailed(jobId, 'ai', 'AI 服务暂不可用（构建产物缺失，请先执行 npm run build:ai）');
            prog.finishJob(jobId, 'failed');
          }
          sendJson(response, 503, { success: false, error: 'AI 服务暂不可用（构建产物缺失，请先执行 npm run build:ai）' });
          return true;
        }
        const aiStartMs = Date.now();
        if (prog) {
          prog.setStepRunning(jobId, 'ai', `正在向 ${config.provider || 'AI'} / ${config.model || '模型'} 提交诊断数据……`);
        }
        try {
          // 2026-12-01 流式打字机：AI 增量文本实时写入进度 job（真实模型输出，非伪造）；
          // 前端轮询快照携带 streamText 逐字渲染。onDelta 仅在有 jobId（诊断流）时写入 store。
          const analysis = await ai.analyzePortfolio(portfolio, config, prog
            ? (_delta, fullText) => { try { prog.appendStream(jobId, fullText); } catch (_e) {} }
            : undefined);
          // 服务端兜底：按持仓逐只补齐 suggestions（无论 AI 是否返回）
          try {
            const _h = (portfolio && Array.isArray(portfolio.holdings)) ? portfolio.holdings : [];
            if (_h.length > 0) {
              const _exist = Array.isArray(analysis.suggestions) ? analysis.suggestions.filter(s => s && typeof s === 'object') : [];
              const _byCode = {};
              const _byName = [];
              const _norm = x => String(x || '').replace(/\s+/g, '');
              const _strip = x => _norm(x).replace(/(混合|A|C|债券|股票|基金|指数|ETF|联接|QDII|LOF|货币|精选|积极|稳健|价值|成长|灵活|配置|\(|\))/gi, '').trim();
              _exist.forEach(s => {
                if (s && s.code) _byCode[String(s.code).trim()] = s;
                if (s && (s.fund || s.name)) _byName.push(s);
              });
              // 名称模糊匹配：AI 漏填 code 时（DeepSeek 常见问题），用 fund/name 字段匹配持仓
              const _matchByName = name => {
                const ff = _norm(name), ff2 = _strip(name);
                return _byName.find(s => {
                  const sf = _norm(s.fund || s.name || '');
                  const sf2 = _strip(s.fund || s.name || '');
                  return (sf && (sf.includes(ff) || ff.includes(sf))) ||
                         (sf2 && ff2 && (sf2.includes(ff2) || ff2.includes(sf2)));
                }) || null;
              };
              analysis.suggestions = _h.map(h => {
                const _code = String((h && h.code) || '').trim();
                if (_byCode[_code]) return _byCode[_code];
                const _byNameHit = _matchByName(h.name);
                if (_byNameHit) return _byNameHit; // 命中 AI 原始建议（保留 action/reason），不被兜底覆盖
                // AI 漏返回该基金：明确标记「未完成分析」，绝不自动伪造持有结论
                return {
                  fund: (h && h.name) || '', code: (h && h.code) || '',
                  action: 'unanalyzed', actionType: 'unanalyzed', actionLabel: '未完成分析',
                  reason: 'AI 未返回该基金的分析结果，本次不生成操作建议，不得视为持有结论。',
                  unanalyzed: true, targetPct: null
                };
              });
            }
          } catch (_e) {}
          try {
            fs.appendFileSync(path.join(__dirname, '..', 'ai-trace.log'),
              `[${new Date().toISOString()}] AI 成功. keys=${Object.keys(analysis).join(',')} suggestions=${Array.isArray(analysis.suggestions) ? analysis.suggestions.length : 'N/A'} firstCode=${analysis.suggestions && analysis.suggestions[0] && analysis.suggestions[0].code}\n`);
          } catch (e) {}
          // 真实进度：AI 返回 → 报告生成（解析/归一化/逐只补齐已在上方完成）
          if (prog) {
            const _aiWaitSec = Math.round((Date.now() - aiStartMs) / 1000);
            prog.setStepDone(jobId, 'ai', `模型已返回结果（等待 ${_aiWaitSec} 秒）`);
            const _sugg = Array.isArray(analysis.suggestions) ? analysis.suggestions : [];
            const _unanalyzed = _sugg.filter(s => s && (s.unanalyzed || s.action === 'unanalyzed')).length;
            prog.setStepDone(jobId, 'report',
              `诊断成功：${_sugg.length} 只基金完成分析${_unanalyzed > 0 ? `，${_unanalyzed} 只 AI 未返回已标记「未完成分析」` : ''}，结果已更新到页面`);
            prog.finishJob(jobId, 'success');
          }
          sendJson(response, 200, dataNotice ? { success: true, analysis, dataNotice } : { success: true, analysis });
        } catch (err) {
          try {
            fs.appendFileSync(path.join(__dirname, '..', 'ai-trace.log'),
              `[${new Date().toISOString()}] AI 失败: ${err.message}\n`);
          } catch (e) {}
          // 真实进度：AI 请求/解析失败 → ai 步骤标注具体原因（报告步骤未执行）
          if (prog) {
            prog.setStepFailed(jobId, 'ai', `AI 请求失败（${Math.round((Date.now() - aiStartMs) / 1000)} 秒后）：${(err && err.message) || '未知错误'}`);
            prog.setStepFailed(jobId, 'report', '未执行：AI 模型未返回有效结果');
            prog.finishJob(jobId, 'failed');
          }
          sendJson(response, 500, { success: false, error: err.message });
        }
        return true;
      }
    }
  }

  // 股票历史行情同步（校准依赖 stock_price 历史数据，A2）
  // 必须放在「非 GET 直接 return false」守卫之前，否则 POST 不可达
  let stockMatch = routeMatch(url.pathname, /^\/api\/stock\/sync-history$/);
  if (stockMatch && request.method === 'POST') {
    const body = await readJsonBody(request);
    const days = Number(body.days) || 365;
    const { syncFundHoldingsHistory, syncAllHoldingsHistory } = require('../services/stockHistoryService');
    const result = body.fundCode
      ? await syncFundHoldingsHistory(String(body.fundCode), { days })
      : await syncAllHoldingsHistory({ days });
    sendJson(response, 200, { success: true, ...result });
    return true;
  }

  if (request.method !== 'GET') return false;

  // AI 诊断进度快照（诊断期间前端轻量轮询；jobId 由前端每次诊断随机生成，进度内容不含密钥）。
  // 仅诊断期间轮询，诊断结束/失败后前端立即停止；服务端快照 10 分钟后自动过期。
  if (url.pathname === '/api/ai/analyze-progress') {
    const { getProgressSnapshot } = require('../services/aiProgressService');
    const snapshot = getProgressSnapshot(url.searchParams.get('jobId'));
    if (!snapshot) {
      sendJson(response, 404, { success: false, error: '进度任务不存在或已过期' });
      return true;
    }
    sendJson(response, 200, snapshot);
    return true;
  }

  // 按钮任务进度快照（2026-12-01 二轮，additive）：与 /api/ai/analyze-progress 同一内存
  // job store，供 Token 生成 / 同步持仓 / 基金全量刷新等按钮任务轮询真实百分比。
  // 内容不含密钥；快照 10 分钟后自动过期；jobId 不存在时 404（前端继续轮询等待任务注册）。
  if (url.pathname === '/api/task-progress') {
    const { getProgressSnapshot } = require('../services/aiProgressService');
    const snapshot = getProgressSnapshot(url.searchParams.get('jobId'));
    if (!snapshot) {
      sendJson(response, 404, { success: false, error: '进度任务不存在或已过期' });
      return true;
    }
    sendJson(response, 200, snapshot);
    return true;
  }

  if (url.pathname === '/api/market/status') {
    const { isTradingDay, shanghaiDateString } = require('../services/marketService');
    const now = new Date();
    sendJson(response, 200, {
      success: true,
      trading_day: isTradingDay(),
      date: shanghaiDateString(),
      time: new Intl.DateTimeFormat('en-GB', {
        timeZone: 'Asia/Shanghai',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false
      }).format(now)
    });
    return true;
  }

  if (url.pathname === '/api/market/indices' && request.method === 'GET') {
    // ?group=cn|hk|us → 该市场分组独立竞速返回（先到先渲染）；无/非法 group → 全部 8 个（兼容旧客户端）
    const { fetchIndexQuotes, INDEX_GROUPS } = require('../services/marketService');
    const groupParam = url.searchParams.get('group');
    const group = groupParam && Object.prototype.hasOwnProperty.call(INDEX_GROUPS, groupParam) ? groupParam : undefined;
    const force = url.searchParams.get('refresh') === '1';
    const indices = await fetchIndexQuotes(force, group);
    sendJson(response, 200, { success: true, indices });
    return true;
  }

  if (url.pathname === '/api/funds') {
    sendJson(response, 200, { success: true, funds: await listFunds() });
    return true;
  }

  if (url.pathname === '/api/portfolio/accounts' && request.method === 'GET') {
    const { listSyncedAccounts } = require('../services/portfolioService');
    const { userFromRequest } = require('../services/authService');
    const user = await userFromRequest(request);
    const userId = user ? Number(user.id) : 0;
    sendJson(response, 200, { success: true, accounts: await listSyncedAccounts(userId) });
    return true;
  }

  let match = routeMatch(url.pathname, /^\/api\/fund\/import\/(\d{6})$/);
  if (match) {
    const result = await importFund(match[0], {
      force: url.searchParams.get('force') === '1'
    });
    sendJson(response, 200, result);
    return true;
  }

  match = routeMatch(url.pathname, /^\/api\/fund\/(\d{6})\/history$/);
  if (match) {
    const fund = await getFund(match[0]);
    if (!fund) {
      sendJson(response, 404, { success: false, error: '基金尚未导入' });
      return true;
    }
    const history = await getHistory(match[0], {
      limit: url.searchParams.get('limit')
    });
    sendJson(response, 200, {
      success: true,
      fund_code: match[0],
      records: history.length,
      history
    });
    return true;
  }

  // 前十大持仓（轻量端点）：仅返回重仓股，避免为取持仓而下载全量历史净值
  match = routeMatch(url.pathname, /^\/api\/fund\/(\d{6})\/holdings$/);
  if (match) {
    const rows = await getFundHoldings(match[0]); // 自带 LIMIT 10（最新报告期、按权重降序）
    sendJson(response, 200, {
      success: true,
      fund_code: match[0],
      holdings: (rows || []).map(r => ({
        code: r.stock_code,
        name: r.stock_name,
        weight: r.weight,
        reportDate: r.report_date
      }))
    });
    return true;
  }

  match = routeMatch(url.pathname, /^\/api\/fund\/(\d{6})\/estimate$/);
  if (match) {
    const amount = url.searchParams.has('amount')
      ? Number(url.searchParams.get('amount')) : undefined;
    const force = url.searchParams.get('force') === '1';
    const mode = url.searchParams.get('mode');
    const { userFromRequest } = require('../services/authService');
    const user = await userFromRequest(request);
    const { fetchProviderEstimate } = require('../services/providerEstimate');
    const userId = user ? Number(user.id) : 0;
    let estimate;
    if (mode === 'provider') {
      // 仅取第三方估值（供前端在本地估值后更正）
      estimate = await fetchProviderEstimate(match[0], amount, {
        force,
        userId,
        source: url.searchParams.get('source') || undefined
      });
      if (!estimate) {
        // Provider 无数据时回退到本地引擎，但保留 source 标识
        // 让前端徽标仍显示用户选择的数据源（如"小倍"）而非"估算"
        const requestedSource = url.searchParams.get('source') || undefined;
        estimate = await calculateFundEstimate(match[0], { amount, force });
        if (estimate && requestedSource) {
          estimate.estimate_source = requestedSource;
          estimate.source = requestedSource;
          // P3.18-ESTIMATE-STATE：标记真实来源为本地（data_status 判定不误判为 provider 当日数据）
          estimate.data_source_actual = 'local';
        }
      }
    } else if (mode === 'local') {
      estimate = await calculateFundEstimate(match[0], { amount, force });
    } else {
      // 谁快谁先出：第三方与本地引擎并行，先返回有效值者胜出
      const providerP = fetchProviderEstimate(match[0], amount, { force, userId }).catch(() => null);
      const localP = calculateFundEstimate(match[0], { amount, force }).catch(() => null);
      estimate = await new Promise(resolve => {
        let settled = 0;
        const check = () => { if (settled >= 2) resolve(null); };
        [providerP, localP].forEach(p => {
          p.then(value => {
            if (value) {
              resolve(value);
              return;
            }
            settled += 1;
            check();
          });
        });
      });
    }
    // P3.18-ESTIMATE-STATE：统一 data_status（状态判定放后端，Web/mp1 只负责展示）
    // 2026-11-27 防护：估值构建失败（如东财行情源不可用）时 estimate 为 null，此前直接
    // estimate.data_status 赋值会抛 "Cannot set properties of null"，对外表现为 500 崩溃。
    if (!estimate) {
      sendJson(response, 200, { success: false, error: '估值暂不可用（行情数据源失败，请稍后重试）' });
      return true;
    }
    const { resolveDataStatus, expectedNavDateFor, PROVIDER_SOURCES } = require('../services/estimateStatus');
    const navLatest = await dbAsync.get('SELECT date FROM fund_nav WHERE fund_code = ? ORDER BY date DESC LIMIT 1', [match[0]]);
    const fundRow = await dbAsync.get('SELECT fund_type, fund_name FROM fund WHERE fund_code = ?', [match[0]]);
    const confirmedNavDate = navLatest && navLatest.date;
    const expectedNavDate = expectedNavDateFor(fundRow);
    const actualSource = estimate ? (estimate.data_source_actual || estimate.source || null) : null;
    const providerTradeDate = estimate ? (estimate.trade_date || estimate.nav_date || null) : null;
    estimate.data_status = resolveDataStatus({
      confirmedNavDate,
      expectedNavDate,
      providerSource: actualSource && PROVIDER_SOURCES.has(String(actualSource)) ? String(actualSource) : null,
      providerTradeDate
    });
    sendJson(response, 200, { success: true, ...estimate });
    return true;
  }

  // P3.18-NET：当天净值（缓存优先）。前端页面加载/刷新时调用；
  // 命中 fund_nav 当天缓存 → 直接返回（不请求 provider）；未命中且收盘后 → 按小倍→养基宝获取并写缓存。
  // 幂等：即使连续点击刷新，也只会命中缓存，不会重复请求 provider。
  match = routeMatch(url.pathname, /^\/api\/fund\/(\d{6})\/today-nav$/);
  if (match) {
    const { ensureTodayNav } = require('../services/navCacheService');
    const { userFromRequest } = require('../services/authService');
    const user = await userFromRequest(request);
    const source = url.searchParams.get('source') || null;
    const result = await ensureTodayNav(match[0], { userId: user ? Number(user.id) : 0, preferredSource: source });
    sendJson(response, 200, { success: true, ...result });
    return true;
  }

  match = routeMatch(url.pathname, /^\/api\/fund\/(\d{6})\/calibration$/);
  if (match) {
    const calibration = await calibrateFund(match[0], {
      force: url.searchParams.get('recalibrate') === '1'
    });
    sendJson(response, 200, { success: true, calibration });
    return true;
  }

  stockMatch = routeMatch(url.pathname, /^\/api\/stock\/([^/]+)\/history$/);
  if (stockMatch) {
    const days = Number(url.searchParams.get('days')) || 365;
    const { fetchStockHistory } = require('../services/marketService');
    const result = await fetchStockHistory(stockMatch[0], { limit: days });
    sendJson(response, 200, {
      success: true,
      stock_code: stockMatch[0],
      records: result.records.length,
      source: result.source,
      start: result.records[0]?.date || null,
      end: result.records[result.records.length - 1]?.date || null,
      history: result.records
    });
    return true;
  }

  // 只读诊断：回读 stock_price 真实落库数据（A2→A3 写库验证用，绝不写库）
  stockMatch = routeMatch(url.pathname, /^\/api\/stock\/([^/]+)\/prices$/);
  if (stockMatch) {
    const code = stockMatch[0];
    const from = url.searchParams.get('from') || null;
    const to = url.searchParams.get('to') || null;
    const where = ['stock_code = ?'];
    const params = [code];
    if (from) { where.push('date >= ?'); params.push(from); }
    if (to) { where.push('date <= ?'); params.push(to); }
    const cond = where.join(' AND ');
    // 走 dbAsync：生产 PostgreSQL / 本地 SQLite 回退。CAST 成 INTEGER 避免 PG 的 COUNT/SUM 以 bigint 字符串返回导致 NaN。
    const agg = await dbAsync.get(`
      SELECT CAST(COUNT(*) AS INTEGER) AS total,
             CAST(COUNT(DISTINCT date) AS INTEGER) AS distinct_dates,
             MIN(date) AS min_date,
             MAX(date) AS max_date,
             CAST(COALESCE(SUM(CASE WHEN price IS NULL THEN 1 ELSE 0 END), 0) AS INTEGER) AS null_price,
             CAST(COALESCE(SUM(CASE WHEN change_percent IS NULL THEN 1 ELSE 0 END), 0) AS INTEGER) AS null_change
      FROM stock_price WHERE ${cond}
    `, params);
    const rows = await dbAsync.all(`
      SELECT stock_code, date, price, change_percent, updated_at
      FROM stock_price WHERE ${cond}
      ORDER BY date ASC
    `, params);
    sendJson(response, 200, {
      success: true,
      stock_code: code,
      total: Number(agg.total),
      distinct_dates: Number(agg.distinct_dates),
      min_date: agg.min_date,
      max_date: agg.max_date,
      null_price: Number(agg.null_price || 0),
      null_change: Number(agg.null_change || 0),
      duplicates: Number(agg.total) - Number(agg.distinct_dates),
      rows
    });
    return true;
  }

  match = routeMatch(url.pathname, /^\/api\/fund\/(\d{6})$/);
  if (match) {
    // 按钮真实进度（2026-12-01 二轮，additive）：详情抽屉「更新净值/更新持仓」携带 jobId 时
    // 注册进度任务（拉取档案 → 读取历史 → 读取持仓 → 获取估值，全为真实节点）。
    const detailJobId = url.searchParams.get('jobId') || null;
    const detailSteps = detailJobId ? (() => {
      const { createProgressJob, setStepRunning } = require('../services/aiProgressService');
      createProgressJob(detailJobId, { label: '更新基金数据' }, [
        { key: 'refresh', title: '拉取最新档案' },
        { key: 'history', title: '读取历史净值' },
        { key: 'holdings', title: '读取持仓数据' },
        { key: 'estimate', title: '获取实时估值' }
      ]);
      setStepRunning(detailJobId, 'refresh');
      return {
        done(key, detail) { const { setStepDone, setStepRunning } = require('../services/aiProgressService'); setStepDone(detailJobId, key, detail); },
        running(key, detail) { const { setStepRunning } = require('../services/aiProgressService'); setStepRunning(detailJobId, key, detail); },
        fail(key, detail) { const { setStepFailed, finishJob } = require('../services/aiProgressService'); if (key) setStepFailed(detailJobId, key, detail); finishJob(detailJobId, 'failed'); },
        finish() { const { finishJob } = require('../services/aiProgressService'); finishJob(detailJobId, 'success'); }
      };
    })() : null;
    let fund = await getFund(match[0]);
    if (!fund) {
      try {
        console.log(`[auto-import] API fund details: auto-importing ${match[0]}...`);
        await importFund(match[0]);
        fund = await getFund(match[0]);
      } catch (importErr) {
        console.error(`[auto-import] Failed to auto-import fund ${match[0]} during details request:`, importErr.message);
      }
    }
    if (!fund) {
      if (detailSteps) detailSteps.fail('refresh', '基金尚未导入');
      sendJson(response, 404, { success: false, error: '基金尚未导入' });
      return true;
    }
    // 2026-12-02：历史净值日期探针（详情抽屉「更新净值」先检查再补足，additive、只读）：
    // 只拉上游最近几条净值（不写库、不触发全量导入），与库内最新日期对比。
    // 前端据 upstreamLatestDate <= localLatestDate 判定「已最新，无需更新」，否则走 refresh 补足。
    if (url.searchParams.get('navLatest') === '1') {
      const { fetchHistory } = require('../services/marketService');
      const localRow = await dbAsync.get('SELECT MAX(date) AS max_date FROM fund_nav WHERE fund_code = ?', [match[0]]);
      let upstreamLatestDate = null;
      let probeOk = true;
      try {
        const res = await fetchHistory(match[0], { pageSize: 5, maxPages: 1, withMeta: true });
        const rows = Array.isArray(res) ? res : ((res && res.history) || []);
        for (const it of rows) {
          if (it && it.date && (!upstreamLatestDate || String(it.date) > upstreamLatestDate)) {
            upstreamLatestDate = String(it.date);
          }
        }
      } catch (probeErr) {
        probeOk = false;
        console.warn(`[navLatest-probe] ${match[0]}: ${probeErr.message}`);
      }
      sendJson(response, 200, {
        success: probeOk,
        fund_code: match[0],
        localLatestDate: (localRow && localRow.max_date) || null,
        upstreamLatestDate
      });
      return true;
    }
    // 2026-11-03（F）：refresh=1（非 fast）时捕获本次导入的持仓来源，随响应透出，
    // 让前端能区分「真拉到上游数据」与「失败后回显库内旧数据」（原先静默吞错无法区分）。
    let holdingsSource = null; // fast/普通路径后台导入无法捕获，保持 null
    if (url.searchParams.get('refresh') === '1') {
      // fast=1：立即返回缓存数据，后台异步增量刷新（持仓季度级、历史每日增量），抽屉秒开
      if (url.searchParams.get('fast') === '1') {
        importFund(match[0]).catch(error => {
          console.warn(`[fund-refresh-fast] ${match[0]}: ${error.message}`);
        });
      } else {
        try {
          const refreshResult = await importFund(match[0], { force: true });
          holdingsSource = (refreshResult && refreshResult.holdings_source) || null;
        } catch (refreshErr) {
          console.warn(`[fund-refresh] ${match[0]}: ${refreshErr.message}`);
        }
      }
      fund = (await getFund(match[0])) || fund;
    }
    if (detailSteps) { detailSteps.done('refresh', holdingsSource ? `持仓来源：${holdingsSource}` : ''); detailSteps.running('history'); }
    const history = await getHistory(match[0]);
    if (detailSteps) { detailSteps.done('history', `${history.length} 条`); detailSteps.running('holdings'); }
    const holdingsRows = await getFundHoldings(match[0]);
    if (detailSteps) { detailSteps.done('holdings', `${holdingsRows.length} 只重仓股`); detailSteps.running('estimate'); }
    const isFast = url.searchParams.get('fast') === '1';
    const realtimeEstimate = (!isFast && url.searchParams.get('refresh') === '1')
      ? await getRealtimeFundEstimate(match[0])
      : null;
    if (detailSteps) { detailSteps.done('estimate'); detailSteps.finish(); }
    sendJson(response, 200, {
      success: true,
      fund,
      latest_nav: fund.latest_nav,
      history,
      data_status: {
        history: history.length ? 'normal' : 'pending',
        label: history.length ? '数据正常' : '等待数据源'
      },
      holdings: holdingsRows,
      holdings_source: holdingsSource,
      estimate: realtimeEstimate
    });
    return true;
  }

  match = routeMatch(url.pathname, /^\/api\/stock\/([A-Za-z0-9.-]+)$/);
  if (match) {
    const quote = await fetchStockQuote(match[0]);
    if (!quote) {
      sendJson(response, 404, { success: false, error: '股票行情暂不可用' });
      return true;
    }
    sendJson(response, 200, { success: true, quote });
    return true;
  }

  match = routeMatch(url.pathname, /^\/api\/portfolio\/([^/]+)\/estimate$/);
  if (match) {
    sendJson(response, 200, {
      success: true,
      ...await estimatePortfolio(match[0])
    });
    return true;
  }

  match = routeMatch(url.pathname, /^\/api\/account\/([^/]+)\/estimate$/);
  if (match) {
    const estimate = await calculateAccountEstimate(match[0], {
      force: url.searchParams.get('force') === '1'
    });
    sendJson(response, 200, { success: true, ...estimate });
    return true;
  }

  return false;
}

module.exports = {
  handleFundApi,
  sendJson
};
