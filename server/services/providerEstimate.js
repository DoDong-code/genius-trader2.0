/**
 * Provider 估值优先链路
 *
 * 优先级：小倍养基 / 养基宝（已登录且有数据）→ 本地引擎测算（兜底）
 *
 * 说明：
 * - 两个 Provider 并行尝试，先返回有效估值者胜出
 * - 单个 Provider 有超时保护，失败不影响兜底
 * - 结果带 30 秒内存缓存，避免前端轮询频繁请求第三方
 */
const { getCredential, disconnectCredential } = require('./sourceCredentials');
const { getProvider } = require('../providers/registry');

const PROVIDER_ORDER = ['xiaobeiyangji', 'yangjibao'];
// 微信端短名 → 服务端内部名；内部名原样透传，不影响网页端现有行为
const SOURCE_ALIASES = { xbyj: 'xiaobeiyangji', yjb: 'yangjibao' };
// 2026-12-18：2500 → 8000（与 BULK_FETCH_TIMEOUT_MS 对齐）。此前 race 超时不会取消底层
// fetch（僵尸请求占并发闸门最长 30s），现 tryProviderEstimate 用 AbortController 真实取消，
// 超时成本只剩用户等待；配合下方熔断器（连续失败即冷却），慢源/挂源不再拖垮链路。
const PROVIDER_TIMEOUT_MS = 8000;
const CACHE_TTL_MS = 300000; // 5 minutes TTL as requested
const ESTIMATE_CACHE_MAX = 2000; // P3.3: hard cap on fund codes kept in memory
// P3.10-DATA：批量预拉取（小倍/养基宝持仓估值）整体超时护栏。
// 根因：preFetchAllProviderEstimates 走 provider._request（AbortSignal.timeout=30000），
// 但批量预拉取本身没有任何更短的上限。当第三方慢/不可达时，getBulkFetchPromise 会
// 一直挂到 30s，导致 /estimate 与 /today-nav 请求远超前端 20s 中断，前端 loading 卡死。
// 这里给批量预拉取一个更短的整体上限：超时即 reject，调用方 .catch 吞掉后走本地引擎兜底
// （灰「估值」），不再无限等待第三方。这是修复真实 hang，不是用 timeout 掩盖——底层
// provider 的 30s 超时仍在，本护栏只是让「慢/挂」的第三方不再阻塞用户请求。
// 2026-12-29：8s → 15s。养基宝预拉取 = fetchAccounts + 逐账户 _fetchRawHoldings（串行），
// 8s 根本跑不完（生产日志 06:36-06:38 全部 "bulk pre-fetch failed: aborted"）→ 预拉取
// 从未成功 → 缓存永远空 → 每只基金都退化成单基金请求（8s 超时风暴，ext 队列堆到 27，
// RSS 冲上 400MB+）。15s 让预拉取能真正完成，后续请求大量变 cache-hit。
const BULK_FETCH_TIMEOUT_MS = 15000;

// ─── 2026-12-18 熔断器：第三方持续失败时停止风暴（内存/并发闸门/日志全被它拖垮）───
// key = `${source}|${userId}` → { fails, until }。
// - 连续失败 ≥ PROVIDER_BREAKER_FAILS → 冷却 PROVIDER_BREAKER_COOLDOWN_MS 内直接跳过该源；
// - 401（登录过期）→ 长冷却 PROVIDER_BREAKER_AUTH_COOLDOWN_MS + 断开凭证（前端提示重登）；
// - 任一成功 → 立即清零。冷却结束自动放行一次试探。
const PROVIDER_BREAKER_FAILS = 3;
const PROVIDER_BREAKER_COOLDOWN_MS = 5 * 60 * 1000;
const PROVIDER_BREAKER_AUTH_COOLDOWN_MS = 60 * 60 * 1000;
const providerBreaker = new Map();

function breakerKey(sourceName, userId) {
  return `${String(sourceName)}|${Number(userId) || 0}`;
}
function breakerOpen(sourceName, userId) {
  const st = providerBreaker.get(breakerKey(sourceName, userId));
  return Boolean(st && st.until > Date.now());
}
function breakerRecordSuccess(sourceName, userId) {
  providerBreaker.delete(breakerKey(sourceName, userId));
}
function breakerRecordFailure(sourceName, userId, err) {
  const key = breakerKey(sourceName, userId);
  const st = providerBreaker.get(key) || { fails: 0, until: 0 };
  st.fails += 1;
  // 2026-12-18（二轮）：收紧登录过期判定——只认结构化 statusCode===401 或明确的
  // 「未登录/登录已过期」文案。此前裸匹配 /401/ 会把第三方偶发错误页误判成登录过期，
  // 触发 disconnectCredential 清空凭证 → 同步直接报「未登录」。
  const authExpired = Boolean(err && (err.statusCode === 401 || /未登录|登录已过期/i.test(String(err.message || ''))));
  if (authExpired && st.fails >= 1) {
    // 登录过期：不再无意义重试（旧逻辑把它吞成 ok=false 风暴），长冷却 + 断开凭证
    st.until = Date.now() + PROVIDER_BREAKER_AUTH_COOLDOWN_MS;
    providerBreaker.set(key, st);
    disconnectCredential(sourceName, Number(userId) || 0).catch(() => {});
    console.warn(`[estimate][breaker] ${sourceName} user=${userId} 凭证失效（401），冷却 ${PROVIDER_BREAKER_AUTH_COOLDOWN_MS / 60000} 分钟，请重新登录第三方`);
  } else if (st.fails >= PROVIDER_BREAKER_FAILS) {
    st.until = Date.now() + PROVIDER_BREAKER_COOLDOWN_MS;
    providerBreaker.set(key, st);
    console.warn(`[estimate][breaker] ${sourceName} user=${userId} 连续失败 ${st.fails} 次，冷却 ${PROVIDER_BREAKER_COOLDOWN_MS / 60000} 分钟`);
  } else {
    providerBreaker.set(key, st);
  }
}

// 2026-12-18（二轮）：重新登录第三方后必须重置熔断器。
// 此前 401 长冷却（60min）只存内存，用户重新登录拿到新 token 后旧冷却仍然生效，
// 估值/预拉取继续 0ms 静默跳过——这是「凭证恢复了但同步/估值还是不行」的直接根因。
// 登录成功（saveCredential）与同步成功（import）后调用本函数，立即恢复该源请求。
function resetProviderBreaker(sourceName, userId = 0) {
  const key = breakerKey(sourceName, userId);
  if (providerBreaker.delete(key)) {
    console.log(`[estimate][breaker] ${sourceName} user=${userId} 熔断已重置（凭证已更新）`);
  }
}

// 跳过原因节流日志：每 source|user 60s 最多一条，避免风暴刷屏（此前 0ms 跳过完全静默，
// 日志只有 ok=false latency=0ms，无法分辨熔断/凭证缺失/真失败）。
const lastSkipLog = new Map();
function logSkipOnce(sourceName, userId, reason) {
  const key = `${breakerKey(sourceName, userId)}|${reason}`;
  const now = Date.now();
  const last = lastSkipLog.get(key) || 0;
  if (now - last < 60000) return;
  lastSkipLog.set(key, now);
  console.warn(`[estimate][skip] source=${sourceName} user=${userId} reason=${reason}`);
}

// P3.3: bounded LRU + TTL cache.
// The previous implementation used a bare `Map` that grew forever: every fund
// code ever queried stayed resident for the process lifetime. On a long-lived
// Render instance this silently leaked memory until OOM. Now:
//   - cacheGet() returns null (and evicts) on TTL expiry
//   - cacheSet() evicts the oldest entry when over capacity
//   - a periodic sweeper drops expired-but-untouched entries
// KEY 含 userId：同一基金不同登录账户的 provider 估值互不可见（防跨账户凭证/数据串用）
const estimateCache = new Map(); // `${code}|${userId}` -> { at, value }

function cacheKey(code, userId) {
  return `${String(code)}|${Number(userId) || 0}`;
}

function cacheGet(code, userId) {
  const e = estimateCache.get(cacheKey(code, userId));
  if (!e) return null;
  if (Date.now() - e.at >= CACHE_TTL_MS) {
    estimateCache.delete(cacheKey(code, userId));
    return null;
  }
  return e;
}

function cacheSet(code, userId, entry) {
  const key = cacheKey(code, userId);
  if (!estimateCache.has(key) && estimateCache.size >= ESTIMATE_CACHE_MAX) {
    const oldest = estimateCache.keys().next().value;
    if (oldest !== undefined) estimateCache.delete(oldest);
  }
  estimateCache.set(key, entry);
}

// periodic sweep: drop expired entries so untouched-but-expired codes don't linger
const estimateCacheSweeper = setInterval(() => {
  const now = Date.now();
  let evicted = 0;
  for (const [k, v] of estimateCache) {
    if (now - v.at >= CACHE_TTL_MS) { estimateCache.delete(k); evicted += 1; }
  }
  if (evicted > 0) {
    console.log(`[estimateCache] sweep evicted ${evicted}, size=${estimateCache.size}`);
  }
}, CACHE_TTL_MS);
if (estimateCacheSweeper.unref) estimateCacheSweeper.unref();

// lightweight heap watchdog to observe the leak fix in Render metrics
const heapWatchdog = setInterval(() => {
  const m = process.memoryUsage();
  console.log(`[heap] rss=${(m.rss / 1048576) | 0}MB heapUsed=${(m.heapUsed / 1048576) | 0}MB heapTotal=${(m.heapTotal / 1048576) | 0}MB estimateCache=${estimateCache.size}`);
}, CACHE_TTL_MS);
if (heapWatchdog.unref) heapWatchdog.unref();

const pendingBulkFetches = new Map(); // "sourceName:userId" -> Promise
const lastBulkFetchTime = new Map(); // "sourceName:userId" -> timestamp

function round2(value) {
  return Math.round(Number(value) * 100) / 100;
}

/**
 * 把 Provider 原始估值归一化为 Genius Trader 引擎输出结构
 * - estimate_growth 为百分比（如 1.23 表示 1.23%）
 * - GT 内部 estimate_change 为小数比率（0.0123）
 */
function normalizeProviderEstimate(provider, raw, code, amount) {
  const growth = Number(raw.estimate_growth);
  const nav = Number(raw.estimate_nav);
  if (!Number.isFinite(growth) || !Number.isFinite(nav)) return null;
  const change = growth / 100;
  const estimate = {
    fund_code: String(code),
    fund_name: String(raw.fund_name || ''),
    estimate_nav: nav,
    estimate_change: change,
    estimate_change_percent: round2(growth),
    estimate_profit: Number.isFinite(amount) ? round2(amount * change) : null,
    estimateProfit: Number.isFinite(amount) ? round2(amount * change) : null,
    estimate_time: raw.estimate_time || new Date().toISOString(),
    estimate_source: provider.sourceName,
    source: provider.sourceName,
    status_note: `${provider.displayName || provider.sourceName}估值`,
    trade_date: raw.trade_date || null
  };
  return estimate;
}

// 批量预拉取第三方估值并填充至全局缓存，实现 O(1) 毫秒级极速响应
async function preFetchAllProviderEstimates(sourceName, userId, signal) {
  const cacheKey = `${sourceName}:${userId}`;
  const now = Date.now();
  // 限流保护：30秒内不重复向第三方服务器发起批量请求
  if (lastBulkFetchTime.has(cacheKey) && now - lastBulkFetchTime.get(cacheKey) < 30000) {
    return;
  }
  lastBulkFetchTime.set(cacheKey, now);

  const credential = await getCredential(sourceName, userId);
  if (!credential || credential.status !== 'connected' || !credential.token) {
    logSkipOnce(sourceName, userId, 'no-credential');
    return;
  }

  const provider = getProvider(sourceName);
  if (!provider) return;
  provider.setToken(credential.token);

  if (sourceName === 'xiaobeiyangji') {
    try {
      // 1. 获取持仓列表以提取持仓基金代码，不消耗额外耗时
      const data = await provider._request('POST', '/yangji-api/api/get-hold-list', provider._commonBody(), signal);
      const items = ((data && data.list) || []).filter(item => item && item.money);
      if (items.length) {
        const codes = items.map(item => String(item.code));
        // 2. 一次性批量获取所有持仓基金的盘中估值
        const navList = await provider._getOptionalChangeNav(codes, signal);
        for (const item of (navList || [])) {
          const code = String(item.code);
          const valuation = Number(item.valuation);
          const valuationY = Number(item.valuationY);
          const nav = Number(item.nav);

          let estimateNav;
          let estimateGrowth;
          if (Number.isFinite(valuation) && valuation !== 0) {
            estimateNav = valuation;
            estimateGrowth = Number.isFinite(valuationY) ? valuationY * 100 : null;
          }

          if (Number.isFinite(estimateNav) && estimateGrowth !== null) {
            const rawObj = {
              fund_code: code,
              fund_name: '',
              estimate_nav: estimateNav,
              estimate_growth: estimateGrowth,
              estimate_time: new Date().toISOString(),
              trade_date: new Date().toISOString().slice(0, 10)
            };
            const normalized = normalizeProviderEstimate(provider, rawObj, code, undefined);
            if (normalized) {
              cacheSet(code, userId, { at: Date.now(), value: normalized });
            }
          }
        }
      }
    } catch (err) {
      console.warn('[bulk-estimate] xiaobeiyangji bulk pre-fetch failed:', err.message);
    }
  } else if (sourceName === 'yangjibao') {
    try {
      // 1. 批量获取养基宝多账户
      const accounts = await provider.fetchAccounts(signal);
      for (const account of accounts) {
        // 2. 获取该账户下的所有持仓（已自带估值 nv_info，单次请求即可拿全）
        const rawHoldings = await provider._fetchRawHoldings(account.account_id, signal);
        for (const holding of rawHoldings) {
          const code = String(holding.code);
          const nvInfo = holding.nv_info || {};
          const estimateNav = nvInfo.gsz || nvInfo.vgsz || nvInfo.zsgz;
          const estimateGrowth = nvInfo.gszzl || nvInfo.vgszzl || nvInfo.zsgzzl;
          if (estimateNav && estimateGrowth) {
            const rawObj = {
              fund_code: code,
              fund_name: String(holding.short_name || ''),
              estimate_nav: Number(estimateNav),
              estimate_growth: Number(estimateGrowth),
              estimate_time: new Date().toISOString(),
              trade_date: new Date().toISOString().slice(0, 10)
            };
            const normalized = normalizeProviderEstimate(provider, rawObj, code, undefined);
            if (normalized) {
              cacheSet(code, userId, { at: Date.now(), value: normalized });
            }
          }
        }
      }
    } catch (err) {
      console.warn('[bulk-estimate] yangjibao bulk pre-fetch failed:', err.message);
    }
  }
}

// 给批量预拉取加整体超时护栏，避免第三方慢/挂时请求无限期挂起（见 BULK_FETCH_TIMEOUT_MS 说明）
// 2026-12-29：race 胜出后必须 clearTimeout，否则每个等待者的 15s 定时器都会空转到期。
function withBulkTimeout(promise, cacheKey) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => {
        reject(new Error('bulk-fetch-timeout:' + cacheKey));
      }, BULK_FETCH_TIMEOUT_MS);
    })
  ]).finally(() => clearTimeout(timer));
}

// 采用 Promise 共享机制，防止并发请求时重复调用批量接口
// 2026-12-18：整体超时同时真实 abort 底层请求（此前超时后僵尸 fetch 继续占用并发闸门与 socket）
function getBulkFetchPromise(sourceName, userId) {
  const cacheKey = `${sourceName}:${userId}`;
  if (pendingBulkFetches.has(cacheKey)) {
    return withBulkTimeout(pendingBulkFetches.get(cacheKey), cacheKey);
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), BULK_FETCH_TIMEOUT_MS);
  const promise = preFetchAllProviderEstimates(sourceName, userId, controller.signal).finally(() => {
    clearTimeout(timer);
    pendingBulkFetches.delete(cacheKey);
  });

  pendingBulkFetches.set(cacheKey, promise);
  return withBulkTimeout(promise, cacheKey);
}

async function tryProviderEstimate(sourceName, code, amount, userId = 0) {
  // 2026-12-18：熔断器开着 → 直接跳过（不占用并发闸门、不打第三方）
  if (breakerOpen(sourceName, userId)) {
    logSkipOnce(sourceName, userId, 'breaker-open');
    return null;
  }
  // 凭证严格按登录账户隔离：每个账号只使用自己登录的第三方
  const credential = await getCredential(sourceName, userId);
  if (!credential || credential.status !== 'connected' || !credential.token) {
    logSkipOnce(sourceName, userId, 'no-credential');
    return null;
  }
  const provider = getProvider(sourceName);
  if (!provider || typeof provider.fetch_estimate !== 'function') return null;
  provider.setToken(credential.token);

  // 2026-12-18：真实取消——超时 race reject 的同时 abort 底层 fetch，
  // 僵尸请求不再占用全局并发闸门（withLimit max=6）与 socket/缓冲（内存超标根因）。
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PROVIDER_TIMEOUT_MS);
  try {
    const value = await Promise.race([
      Promise.resolve(provider.fetch_estimate(code, { signal: controller.signal })),
      new Promise((_, reject) => setTimeout(() => reject(new Error('provider-timeout')), PROVIDER_TIMEOUT_MS))
    ]);
    breakerRecordSuccess(sourceName, userId);
    if (!value) return null;
    return normalizeProviderEstimate(provider, value, code, amount);
  } catch (err) {
    breakerRecordFailure(sourceName, userId, err);
    return null;
  } finally {
    clearTimeout(timer);
    // 超时兜底 abort（正常路径 fetch 已结束，abort 无副作用）
    try { controller.abort(); } catch (e) { /* 忽略 */ }
  }
}

/**
 * 获取优先估值；无 Provider 估值时返回 null（由调用方走本地引擎兜底）
 * @param {string} code 基金代码
 * @param {number|undefined} amount 持有金额（用于估算收益）
 * @param {{force?: boolean, source?: string, userId?: number}} options
 */
async function fetchProviderEstimate(code, amount, options = {}) {
  const userId = Number(options.userId) || 0;
  // 统一 source 别名：微信端短名(xbyj/yjb) → 服务端内部名(xiaobeiyangji/yangjibao)；'auto' 视为「全部已连接 provider」
  let source = options.source ? (SOURCE_ALIASES[String(options.source)] || options.source) : undefined;
  if (source === 'auto') source = undefined; // auto = 让 PROVIDER_ORDER 全部参与（由后端按连接态择优）
  const targetSources = source ? [source] : PROVIDER_ORDER;
  const t0 = Date.now();

  // 1. 缓存优先：命中且未过期 → 立即返回（按 userId 隔离，避免跨账户串用）
  if (!options.force) {
    const cached = cacheGet(code, userId);
    if (cached && Date.now() - cached.at < CACHE_TTL_MS) {
      if (cached.value) {
        const copy = { ...cached.value };
        if (Number.isFinite(amount)) {
          copy.estimate_profit = round2(amount * copy.estimate_change);
          copy.estimateProfit = copy.estimate_profit;
        }
        console.log(`[estimate][cache-hit] code=${code} user=${userId} age=${Date.now() - cached.at}ms`);
        return copy;
      }
      return cached.value;
    }
    console.log(`[estimate][cache-miss] code=${code} user=${userId} sources=${targetSources.join(',')}`);
  }

  // 2. 后台预热其余基金缓存（Promise 合并 + 整体超时护栏），不阻塞当前基金的估值返回——
  // 避免「等全量持仓批量拉完」才轮到当前基金，也避免一个源慢拖住另一个源。
  // 当前基金的实际估值由下方单基金请求兜底层按「先到先得」返回，批量预拉取仅用于暖其它基金缓存。
  // 2026-12-29（熔断器污染修复）：预拉取失败/超时不再计入熔断器——它是纯后台缓存预热，
  // 不是用户请求。此前每个 cache-miss 请求都会挂到共享 bulk promise 上，bulk 一旦 8s
  // 超时，所有等待者各自记一次熔断失败（生产实测 user=1 连续失败从 3 飙到 33），把刚刚
  // 单基金请求还成功的健康源（yangjibao ok=true×7）也掐死 5 分钟 → 估值全灰、全部退化
  // 成本地引擎兜底 → 外部请求风暴 → RSS 冲高。单基金请求有自己的熔断记账
  // （tryProviderEstimate 内），bulk 只记日志。
  targetSources.forEach(src => {
    if (breakerOpen(src, userId)) {
      logSkipOnce(src, userId, 'breaker-open');
      return;
    }
    getBulkFetchPromise(src, userId).catch(e => {
      console.warn(`[estimate][bulk-fail] source=${src} user=${userId} err=${e && e.message}`);
    });
  });

  // 3. 批量预拉取后再次查缓存（大概率已填充）
  const cachedAfter = cacheGet(code, userId);
  if (cachedAfter && Date.now() - cachedAfter.at < CACHE_TTL_MS) {
    if (cachedAfter.value) {
      const copy = { ...cachedAfter.value };
      if (Number.isFinite(amount)) {
        copy.estimate_profit = round2(amount * copy.estimate_change);
        copy.estimateProfit = copy.estimate_profit;
      }
      console.log(`[estimate][bulk-filled] code=${code} user=${userId} latency=${Date.now() - t0}ms`);
      return copy;
    }
    return cachedAfter.value;
  }

  // 4. 兜底：逐 provider 单基金请求（任一有效即胜出，先到先得）
  const order = source ? PROVIDER_ORDER.filter(name => name === source) : PROVIDER_ORDER;
  const hit = await new Promise(resolve => {
    let settled = 0;
    const pending = order.map(sourceName => {
      const st = Date.now();
      return tryProviderEstimate(sourceName, code, amount, userId)
        .then(v => {
          console.log(`[estimate][single] source=${sourceName} code=${code} user=${userId} ok=${!!v} latency=${Date.now() - st}ms`);
          return v;
        })
        .catch(err => {
          console.warn(`[estimate][single-fail] source=${sourceName} code=${code} user=${userId} err=${err && err.message}`);
          return null;
        });
    });
    pending.forEach(p => {
      p.then(value => {
        if (value) { resolve(value); return; }
        settled += 1;
        if (settled === pending.length) resolve(null);
      });
    });
  });

  if (hit && !options.force) {
    cacheSet(String(code), userId, { at: Date.now(), value: hit });
    console.log(`[estimate][done] code=${code} user=${userId} source=${hit.source || hit.estimate_source || '?'} latency=${Date.now() - t0}ms`);
  }
  return hit;
}

// Phase 3.3-H：只读统计导出（不改变任何运行时行为），供 [MEMORY] 诊断采样 estimateCache 规模。
function stats() {
  return {
    estimateCacheSize: estimateCache.size,
    estimateCacheMax: ESTIMATE_CACHE_MAX,
    pendingBulkFetchesSize: pendingBulkFetches.size
  };
}

module.exports = {
  fetchProviderEstimate,
  tryProviderEstimate,
  normalizeProviderEstimate,
  resetProviderBreaker,
  PROVIDER_ORDER,
  stats
};
