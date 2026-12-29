/**
 * P3.18-NET：当天净值缓存服务（后端唯一准源）
 *
 * 规则（网页 + 小程序统一）：
 *   - 唯一键：fund_code + trade_date（fund_nav 表 UNIQUE(fund_code, date)）
 *   - 当天净值第一次成功获取（小倍/养基宝）→ 立即写入 fund_nav 缓存
 *   - 之后当天所有场景（切 Tab/刷新/切数据源/刷新按钮/重启）→ 只读缓存，禁止重复请求
 *   - 仅进入新交易日才允许获取新净值
 *   - 收盘前（A股 15:00 前）不写缓存（避免盘中估算污染）；收盘后且 provider 返回 expected 日净值才写
 *   - 进程内并发锁：同一基金同时只有一个获取请求（防止并发重复获取）
 */
const dbAsync = require('../database/dbAsync');
const { fetchProviderEstimate } = require('./providerEstimate');
const { expectedNavDateFor } = require('./estimateStatus');
const { shanghaiDateString } = require('./marketService');
// P0-6：统一出站 HTTP 客户端（timeout/abort/retry），避免裸 fetch。
const { fetchWithTimeout } = require('../utils/httpClient');

// 进程内并发锁：fund_code -> Promise（同一基金并发请求共享同一次获取）
const inFlight = new Map();

// 2026-12-29 负结果节流：同一 code+expected 拉取失败（两个源都没拿到）后，
// 120s 内不再重复外呼。此前每来一个请求就重新打 Yahoo+Eastmoney（生产实测
// 014002 2026-12-28 三分钟内 miss×3、每次双源并发），数据源没有时纯属空转，
// 白占并发闸门并推高 RSS。
const NAV_FETCH_NEGATIVE_TTL_MS = 120 * 1000;
const lastFailedFetch = new Map(); // `${fundCode}|${expected}` -> timestamp
function navFetchRecentlyFailed(fundCode, expected) {
  const key = `${fundCode}|${expected}`;
  const last = lastFailedFetch.get(key) || 0;
  return last > 0 && (Date.now() - last) < NAV_FETCH_NEGATIVE_TTL_MS;
}
function markNavFetchFailed(fundCode, expected) {
  const key = `${fundCode}|${expected}`;
  lastFailedFetch.set(key, Date.now());
  // 防 Map 无界增长：只在超过 500 键时清理过期项
  if (lastFailedFetch.size > 500) {
    const now = Date.now();
    for (const [k, ts] of lastFailedFetch) {
      if (now - ts >= NAV_FETCH_NEGATIVE_TTL_MS) lastFailedFetch.delete(k);
    }
  }
}

// P3.3: global concurrency limit for EXTERNAL NAV source fetches.
// Without this, when an account of N funds is loaded against a cold cache, each
// fund's ensureTodayNav fires up to 4 external requests (provider bulk, Yahoo,
// Eastmoney) simultaneously. N funds × 4 in flight at once spikes both memory
// and outbound connections on a shared Render instance → OOM. This caps the
// number of simultaneously-executing external fetches regardless of N. The
// per-fund inFlight lock above still prevents duplicate fetches for the SAME fund.
const MAX_EXTERNAL_CONCURRENCY = 6;
let activeExternal = 0;
const externalQueue = [];

function runExternal(fn) {
  return new Promise((resolve, reject) => {
    externalQueue.push({ fn, resolve, reject });
    pumpExternal();
  });
}

function pumpExternal() {
  while (activeExternal < MAX_EXTERNAL_CONCURRENCY && externalQueue.length > 0) {
    const { fn, resolve, reject } = externalQueue.shift();
    activeExternal += 1;
    Promise.resolve()
      .then(fn)
      .then(resolve, reject)
      .finally(() => {
        activeExternal -= 1;
        pumpExternal();
      });
  }
}

function logHit(code, date) { console.log(`[NAV CACHE] hit ${code} ${date}`); }
function logMiss(code, date) { console.log(`[NAV CACHE] miss ${code} ${date}`); }
function logFetch(source, code) { console.log(`[NAV FETCH] source=${source} code=${code}`); }
function logSaved(code, date) { console.log(`[NAV CACHE] saved ${code} ${date}`); }

// A股 15:00（北京时间）收盘守卫：收盘后才允许把 provider 当天净值写入缓存
function isAfterClose(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
  }).formatToParts(now);
  const t = Object.fromEntries(parts.map(p => [p.type, p.value]));
  return Number(t.hour) * 60 + Number(t.minute) >= 15 * 60;
}

async function getCachedNav(fundCode, tradeDate) {
  return dbAsync.get(
    'SELECT date, nav, source, fetched_at FROM fund_nav WHERE fund_code = ? AND date = ?',
    [fundCode, tradeDate]
  );
}

/**
 * 确保当天净值存在：命中缓存直接返回；未命中且满足时间窗口时并发拉取多个数据源。
 * @param {string} fundCode
 * @param {{userId?: number}} options
 * @returns {Promise<{date:string, nav:number|null, source:string|null, fromCache:boolean, cached:boolean, reason?:string}>}
 */
async function ensureTodayNav(fundCode, options = {}) {
  const fund = await dbAsync.get('SELECT fund_type, fund_name FROM fund WHERE fund_code = ?', [fundCode]);
  const expected = expectedNavDateFor(fund);

  // ① 先查缓存：当天已成功获取 → 直接返回（不请求 provider）
  const cached = await getCachedNav(fundCode, expected);
  if (cached) {
    logHit(fundCode, expected);
    // changePercent 与 fundService latest_nav 同口径：相对前一交易日（fund_nav 前一行）的比例。
    // 正常取数路径会把 provider 连续 5 行一并写库，因此这里的「前一行」即上一交易日（2026-10-17）。
    let changePercent = null;
    const prevRow = await dbAsync.get(
      'SELECT nav FROM fund_nav WHERE fund_code = ? AND date < ? ORDER BY date DESC LIMIT 1',
      [fundCode, expected]
    );
    if (prevRow && Number(prevRow.nav) > 0 && Number(cached.nav) > 0) {
      changePercent = Number(cached.nav) / Number(prevRow.nav) - 1;
    }
    return { date: expected, nav: Number(cached.nav), source: cached.source || null, changePercent, fromCache: true, cached: true };
  }
  logMiss(fundCode, expected);

  // ② 收盘前：如果 expected 刚好是今天，且未过 15:00，则不允许写/请求（避免盘中估算污染当天缓存）
  // 特例：如果是 QDII（expected 是历史交易日）或者非交易日，其 expected 是历史交易日，允许随时获取
  if (expected === shanghaiDateString() && !isAfterClose()) {
    return { date: expected, nav: null, source: null, fromCache: false, cached: false, reason: 'before-close' };
  }

  // ③ 并发锁：同一基金同时只有一个获取请求
  if (inFlight.has(fundCode)) return inFlight.get(fundCode);
  // ③' 负结果节流：近期双源都失败过 → 短窗内直接如实返回 unavailable，不重复外呼
  if (navFetchRecentlyFailed(fundCode, expected)) {
    return { date: expected, nav: null, source: null, fromCache: false, cached: false, reason: 'provider-unavailable' };
  }
  const promise = (async () => {
    // 正式净值（fund_nav）只从「权威已确认净值源」取：Yahoo Finance / 天天基金(Eastmoney)。
    // 注意：小倍养基 / 养基宝 在此故意不纳入 —— 它们在盘中返回的是「估值」而非「确认净值」，
    // 若把关口放宽到 provider 会违反「不得将盘中估值写成正式历史净值」硬约束（见需求 §三.4）。
    // 盘中估值走 /estimate（providerEstimate 已优先 provider + 本地兜底），与本路径职责分离。

    // 3. Yahoo Fetcher (symbol: ${fundCode}.OF)
    async function fetchFromYahoo() {
      logFetch('yahoo', fundCode);
      try {
        const symbol = `${fundCode}.OF`;
        const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?interval=1d&range=5d`;
        const response = await fetchWithTimeout(url, {
          headers: {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
            'Referer': 'https://finance.yahoo.com/'
          },
          timeout: 4000
        });
        if (!response.ok) return null;
        const json = await response.json();
        const result = json?.chart?.result?.[0];
        const timestamps = result?.timestamp;
        const closes = result?.indicators?.quote?.[0]?.close;
        if (Array.isArray(timestamps) && Array.isArray(closes) && timestamps.length > 0) {
          let expectedResult = null;
          for (let i = 0; i < timestamps.length; i++) {
            const timestamp = timestamps[i];
            const nav = Number(closes[i]);
            if (Number.isFinite(nav) && nav > 0) {
              const date = new Intl.DateTimeFormat('en-CA', {
                timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit'
              }).format(new Date(timestamp * 1000));
              await dbAsync.run(
                `INSERT INTO fund_nav (fund_code, date, nav, acc_nav, source, fetched_at)
                 VALUES (?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
                 ON CONFLICT (fund_code, date) DO UPDATE SET
                   nav = excluded.nav,
                   acc_nav = CASE WHEN excluded.acc_nav IS NOT NULL AND excluded.acc_nav > 0 THEN excluded.acc_nav ELSE fund_nav.acc_nav END,
                   source = excluded.source,
                   fetched_at = CURRENT_TIMESTAMP`,
                [fundCode, date, nav, nav, 'yahoo']
              );
              if (date === expected) {
                // changePercent 直接用 Yahoo 相邻交易日 close 推导（provider 序列无缺口，
                // 即使 fund_nav 有历史缺口也不会把多日累计涨跌幅冒充单日——2026-10-17）
                const prevClose = i > 0 ? Number(closes[i - 1]) : NaN;
                expectedResult = {
                  nav, date, source: 'yahoo',
                  changePercent: Number.isFinite(prevClose) && prevClose > 0 ? nav / prevClose - 1 : null
                };
              }
            }
          }
          if (expectedResult) return expectedResult;
        }
      } catch (err) {
        // ignore
      }
      return null;
    }

    // 4. 天天基金 (Eastmoney history) fetcher
    async function fetchFromTiantian() {
      logFetch('eastmoney', fundCode);
      try {
        const { fetchHistory } = require('./marketService');
        const res = await fetchHistory(fundCode, { pageSize: 5, maxPages: 1, withMeta: true }).catch(() => null);
        if (!res) return null;
        const history = Array.isArray(res) ? res : res.history;
        if (Array.isArray(history) && history.length > 0) {
          let expectedResult = null;
          for (let i = history.length - 1; i >= 0; i--) {
            const item = history[i];
            const date = item.date;
            const nav = Number(item.nav);
            const accNav = Number(item.accNav) || nav;
            if (date && Number.isFinite(nav) && nav > 0) {
              await dbAsync.run(
                `INSERT INTO fund_nav (fund_code, date, nav, acc_nav, source, fetched_at)
                 VALUES (?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
                 ON CONFLICT (fund_code, date) DO UPDATE SET
                   nav = excluded.nav,
                   acc_nav = CASE WHEN excluded.acc_nav IS NOT NULL AND excluded.acc_nav > 0 THEN excluded.acc_nav ELSE fund_nav.acc_nav END,
                   source = excluded.source,
                   fetched_at = CURRENT_TIMESTAMP`,
                [fundCode, date, nav, accNav, 'eastmoney']
              );
              if (date === expected) {
                // history 按日期升序：item[i] 的前一交易日 = history[i-1]（provider 序列无缺口，
                // 即使 fund_nav 有历史缺口也不会把多日累计涨跌幅冒充单日——2026-10-17）
                const prevItem = i > 0 ? history[i - 1] : null;
                const prevNav = prevItem ? Number(prevItem.nav) : NaN;
                expectedResult = {
                  nav, date, accNav, source: 'eastmoney',
                  changePercent: Number.isFinite(prevNav) && prevNav > 0 ? nav / prevNav - 1 : null
                };
              }
            }
          }
          if (expectedResult) return expectedResult;
        }
      } catch (err) {
        // ignore
      }
      return null;
    }

    const promises = [
      runExternal(fetchFromYahoo),
      runExternal(fetchFromTiantian)
    ];

    const result = await new Promise((resolve) => {
      let resolved = false;
      let completed = 0;
      promises.forEach(p => {
        p.then(val => {
          if (resolved) return;
          if (val) {
            resolved = true;
            resolve(val);
          } else {
            completed++;
            if (completed === promises.length) {
              resolve(null);
            }
          }
        }).catch(() => {
          if (resolved) return;
          completed++;
          if (completed === promises.length) {
            resolve(null);
          }
        });
      });
    });

    if (result) {
      lastFailedFetch.delete(`${fundCode}|${expected}`);
      const accNav = result.accNav || result.nav;
      await dbAsync.run(
        `INSERT INTO fund_nav (fund_code, date, nav, acc_nav, source, fetched_at)
         VALUES (?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
         ON CONFLICT (fund_code, date) DO UPDATE SET
           nav = excluded.nav,
           acc_nav = CASE WHEN excluded.acc_nav IS NOT NULL AND excluded.acc_nav > 0 THEN excluded.acc_nav ELSE fund_nav.acc_nav END,
           source = excluded.source,
           fetched_at = CURRENT_TIMESTAMP`,
        [fundCode, expected, result.nav, accNav, result.source]
      );
      logSaved(fundCode, expected);
      return {
        date: expected, nav: result.nav, source: result.source,
        changePercent: Number.isFinite(Number(result.changePercent)) ? Number(result.changePercent) : null,
        fromCache: false, cached: true
      };
    }

    return { date: expected, nav: null, source: null, fromCache: false, cached: false, reason: 'provider-unavailable' };
  })();
  inFlight.set(fundCode, promise);
  try {
    const res = await promise;
    if (!res || !res.cached) markNavFetchFailed(fundCode, expected);
    return res;
  } finally {
    inFlight.delete(fundCode);
  }
}

// Phase 3.3-H：只读统计导出（不改变任何运行时行为），供 [MEMORY] 诊断采样 nav 路径并发/队列规模。
function stats() {
  return {
    activeExternal,
    externalQueueSize: externalQueue.length,
    inFlightSize: inFlight.size,
    maxExternalConcurrency: MAX_EXTERNAL_CONCURRENCY
  };
}

module.exports = { ensureTodayNav, getCachedNav, isAfterClose, stats };
