/**
 * 同步账户持仓权威存储（阶段1）
 *
 * 同步账户（养基宝-* / 小倍养基-*）的持仓写入服务端 portfolio 表，
 * 前端只做展示；手动账户仍保存在浏览器 localStorage，互不干扰。
 *
 * user_id=0 表示未登录/本地模式；登录用户使用自己的 user_id 隔离数据。
 */
const { run, all, transaction } = require('../database/dbAsync');
// 交易日历：第三方同步推断的买卖点日期 = 上一个交易日（跳周末 + 国内节假日）
const { prevTradingDayIso } = require('./pnlHistoryService');

// —— 交易点推导（每次第三方同步对比上次快照）——
// 份额变化小于该阈值视为未变动（数据源份额通常保留 2 位小数）
const SHARE_EPSILON = 1e-4;
// 单只基金保留的交易点上限（防止无限增长）
const MAX_TRANSACTIONS = 200;

function fundUpsertSql() {
  return `
    INSERT INTO fund (fund_code, fund_name, created_at, updated_at)
    VALUES (?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
    ON CONFLICT(fund_code) DO UPDATE SET fund_name = excluded.fund_name, updated_at = CURRENT_TIMESTAMP
  `;
}

async function upsertFund(fundCode, fundName) {
  await run(fundUpsertSql(), [String(fundCode), String(fundName || fundCode)]);
}

// 上海时区当天日期（YYYY-MM-DD）：同步产生的交易点以本地（中国）日期记账，
// 避免服务器为 UTC 时把北京时间晚上 8 点后的同步记成前一天
function shanghaiToday() {
  return new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Shanghai' });
}

// 解析 DB 中存储的交易记录 JSON（容错：坏数据按空数组处理）
function parseTxns(raw) {
  try {
    const arr = JSON.parse(raw || '[]');
    return Array.isArray(arr) ? arr.filter(t => t && typeof t === 'object') : [];
  } catch (e) {
    return [];
  }
}

// 合并历史交易点 + 新交易点：按日期倒序（最新在前，与手动记账 unshift 语义一致），截断上限。
// 新交易点放在数组头部参与稳定排序：同日期内最新生成的记录排最前。
function mergeTxns(oldTxns, newTxn) {
  const merged = newTxn ? [newTxn, ...oldTxns] : [...oldTxns];
  return merged
    .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')))
    .slice(0, MAX_TRANSACTIONS);
}

/**
 * 整账户替换：先清空该用户的同步账户持仓，再写入最新数据（覆盖重同步语义）
 *
 * 交易点推导（P：每次同步作为买卖点）：
 * - 对比上次持仓快照（同 user_id + account_id）：
 *   - 份额变多 → 加仓（type='buy'，金额 = 成本增量，兜底 份额增量 × 单位成本/现价）
 *   - 份额变少 → 减仓（type='sell'，金额 = 卖出份额 × 上次单位市值）
 *   - 份额未变 → 原样保留历史交易点（不再被数据源单条 buy 覆盖）
 * - 首次出现的持仓：保留数据源提供的首笔买入（含 operation_date），金额修正为成本
 *
 * @param {string} accountName 账户名称（如 养基宝-天天基金）
 * @param {Array} funds Genius Trader 基金结构
 * @param {number} userId 用户 ID，默认 0（未登录）
 */
async function replaceSyncedAccount(accountName, funds, userId = 0, sourceName = '') {
  await transaction(async ({ run: txRun, all: txAll }) => {
    // 差异基准：读取该账户当前持仓快照（必须在 DELETE 之前，且与写入同一事务内）
    const oldRows = await txAll(
      'SELECT fund_code, shares, cost, amount, transactions FROM portfolio WHERE user_id = ? AND account_id = ?',
      [userId, String(accountName)]
    );
    const oldByCode = new Map();
    for (const row of oldRows || []) {
      oldByCode.set(String(row.fund_code), row);
    }

    await txRun('DELETE FROM portfolio WHERE user_id = ? AND account_id = ?', [userId, String(accountName)]);
    for (const fund of funds || []) {
      if (!fund || !fund.code) continue;
      const amount = Number(fund.amount) || 0;
      const shares = Number(fund.shares) || 0;
      const costNav = Number(fund.costNav) || 0;
      // 成本：优先用数据源单位成本 × 份额；否则用 市值 - 收益
      const cost = costNav > 0 && shares > 0
        ? costNav * shares
        : Math.max(0, amount - (Number(fund.holdingProfit) || 0));

      // —— 交易点推导 ——
      const old = oldByCode.get(String(fund.code));
      let transactions;
      const today = shanghaiToday();
      // 2026-12-02：第三方同步推断的买卖点统一记为「上一个交易日」（最近一个已结束的
      // 交易日），不用今天的同步日期；周末/节假日按交易日历自动顺延到节前最后交易日。
      const syncInferDate = prevTradingDayIso(today);
      if (!old) {
        // 新增持仓：保留数据源提供的首笔买入记录，金额统一修正为成本（数据源给的是市值）
        const providerTxns = Array.isArray(fund.transactions)
          ? fund.transactions.filter(t => t && typeof t === 'object')
          : [];
        if (providerTxns.length) {
          transactions = providerTxns.map(t => ({
            ...t,
            type: t.type === 'sell' ? 'sell' : 'buy',
            amount: cost > 0 ? cost : (Number(t.amount) || 0)
          }));
        } else if (shares > 0) {
          // 数据源未带首笔记录：合成为首笔买入（属同步推断，非真实成交记录，显式标记）
          transactions = [{ type: 'buy', amount: cost > 0 ? cost : amount, date: syncInferDate, source: 'sync' }];
        } else {
          transactions = [];
        }
      } else {
        const oldShares = Number(old.shares) || 0;
        const oldCost = Number(old.cost) || 0;
        const oldAmount = Number(old.amount) || 0;
        const oldTxns = parseTxns(old.transactions);
        const delta = shares - oldShares;
        // 2026-12-02：缺份额防护——只有「两侧份额均有效」或「明确的清仓」才允许推断买卖点。
        // 任一侧缺份额（0/无效）而仍有市值时，无法排除净值波动导致的市值变化，一律不生成，
        // 保留历史交易点（避免把缺数据/净值波动误判成卖出）。
        const bothSharesValid = oldShares > 0 && shares > 0;
        const explicitClearout = oldShares > 0 && shares <= 0 && !(amount > 0);
        if (!bothSharesValid && !explicitClearout) {
          transactions = mergeTxns(oldTxns, null);
        } else if (Math.abs(delta) <= SHARE_EPSILON) {
          // 持仓未变：保留历史交易点（重复同步不重复生成买卖点）
          transactions = mergeTxns(oldTxns, null);
        } else if (delta > 0) {
          // 加仓：金额优先用成本增量（真实投入），兜底 份额增量 × 单位成本 / 现价
          let buyAmount = cost - oldCost;
          if (!(buyAmount > 0)) {
            buyAmount = costNav > 0
              ? delta * costNav
              : (shares > 0 ? delta * (amount / shares) : 0);
          }
          transactions = mergeTxns(oldTxns, {
            type: 'buy',
            amount: Math.round(buyAmount * 100) / 100,
            date: syncInferDate,
            source: 'sync' // 第三方同步推断标记：不得伪装成真实成交记录
          });
        } else {
          // 减仓：卖出金额 = 卖出份额 × 上次单位市值（上次同步时点的估算市值）
          const soldShares = -delta;
          const oldPrice = oldShares > 0
            ? oldAmount / oldShares
            : (shares > 0 ? amount / shares : 0);
          transactions = mergeTxns(oldTxns, {
            type: 'sell',
            amount: Math.round(soldShares * oldPrice * 100) / 100,
            date: syncInferDate,
            source: 'sync' // 第三方同步推断标记：不得伪装成真实成交记录
          });
        }
      }

      await txRun(fundUpsertSql(), [String(fund.code), String(fund.name || fund.code)]);
      await txRun(`
        INSERT INTO portfolio (user_id, account_id, fund_code, shares, cost, amount, category, transactions, is_synced, source_name, converted_at, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, NULL, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
      `, [
        userId,
        String(accountName),
        String(fund.code),
        shares,
        cost,
        amount,
        String(fund.category || '基金'),
        JSON.stringify(transactions),
        String(sourceName || '')
      ]);
    }
  });
}

/**
 * 2026-12-22：时间戳决胜总根因修复——pg 驱动对 timestamptz 返回 Date 对象，
 * 此前 String(Date).replace(' ','T') 产出 "TueTDec 22 2026 ..."，Date.parse 必然
 * NaN → updatedAt 恒为 0 → 客户端/服务端时间戳决胜永远判 syncMeta 胜出，
 * provider import 永远无法生效（生产实测「份额不一致」总根因）。
 * 兼容三种形态：Date 对象 / ISO 字符串 / SQLite "YYYY-MM-DD HH:MM:SS" 字符串。
 */
function toEpochMs(value) {
  if (!value) return 0;
  if (value instanceof Date) return value.getTime() || 0;
  const parsed = Date.parse(String(value).replace(' ', 'T'));
  return Number.isFinite(parsed) ? parsed : 0;
}

/**
 * 读取某用户的全部同步账户（Genius Trader 账户结构，供前端展示）
 */
async function listSyncedAccounts(userId = 0) {
  const rows = await all(`
    SELECT p.account_id, p.fund_code, p.shares, p.cost, p.amount, p.category, p.transactions,
           p.source_name, f.fund_name, MAX(p.updated_at) AS account_updated_at
    FROM portfolio p
    JOIN fund f ON f.fund_code = p.fund_code
    WHERE p.is_synced = 1 AND p.converted_at IS NULL AND p.user_id = ?
    GROUP BY p.account_id, p.source_name, p.fund_code, f.fund_name,
             p.shares, p.cost, p.amount, p.category, p.transactions, p.created_at
    ORDER BY p.account_id, p.created_at
  `, [userId]);

  const byAccount = new Map();
  rows.forEach(row => {
    const accountName = String(row.account_id);
    if (!byAccount.has(accountName)) {
      byAccount.set(accountName, {
        name: accountName,
        source_name: String(row.source_name || ''),
        funds: [],
        strategy: [],
        closedPositions: [],
        // 2026-12-18：账户级服务端更新时间（epoch ms）——与 syncMeta.fundsUpdatedAt 做
        // 时间戳决胜（meta 更新→本地为准；第三方 import 更晚→provider 为准）。
        // 2026-12-22：toEpochMs 修复 pg Date 对象解析（详见函数注释），此前恒为 0。
        updatedAt: toEpochMs(row.account_updated_at)
      });
    }
    const account = byAccount.get(accountName);
    const amount = Number(row.amount) || 0;
    const cost = Number(row.cost) || 0;
    const shares = Number(row.shares) || 0;
    const holdingProfit = amount - cost;
    const holdingRate = cost > 0 ? holdingProfit / cost : 0;
    let transactions = [];
    try { transactions = JSON.parse(row.transactions || '[]'); } catch (e) { transactions = []; }
    account.funds.push({
      code: String(row.fund_code),
      name: String(row.fund_name || row.fund_code),
      category: String(row.category || '基金'),
      amount,
      holdingProfit,
      holdingRate,
      hold: holdingRate,
      shares,
      costNav: shares > 0 ? cost / shares : 0,
      transactions,
      today: 0,
      manualToday: null,
      holdings: []
    });
  });
  return [...byAccount.values()];
}

/**
 * 墓碑（tombstone）机制（2026-12-21）：用户删除同步账户后，若不记墓碑，
 * 下一次第三方 import 会把 provider 仍上报的该账户重新写回 portfolio 表
 * → 「删掉的账户过一会自动出现」。墓碑存服务端 sync_markers 表
 * （key TEXT PRIMARY KEY），不走 user_data，天然免疫客户端整包 PUT 的 echo 竞态。
 * key 形如 deleted-sync-account:{userId}:{sourceName}:{accountName}。
 */
const DELETED_SYNC_ACCOUNT_PREFIX = 'deleted-sync-account:';

async function recordDeletedSyncAccount(accountName, sourceName, userId = 0) {
  const { setSyncMarker } = require('../database/dbAsync');
  const key = `${DELETED_SYNC_ACCOUNT_PREFIX}${userId}:${String(sourceName || 'unknown')}:${String(accountName)}`;
  await setSyncMarker(key, Date.now());
}

async function listDeletedSyncAccounts(userId = 0, sourceName = null) {
  const { getSyncMarker } = require('../database/dbAsync');
  const prefix = sourceName == null
    ? `${DELETED_SYNC_ACCOUNT_PREFIX}${userId}:`
    : `${DELETED_SYNC_ACCOUNT_PREFIX}${userId}:${String(sourceName)}:`;
  const rows = await all('SELECT key FROM sync_markers WHERE key LIKE ?', [prefix + '%']);
  return rows.map(row => {
    const rest = String(row.key).slice(prefix.length);
    const idx = rest.indexOf(':');
    // sourceName 未指定时 rest = "{source}:{accountName}"；指定时 rest = accountName
    return sourceName == null ? rest.slice(idx + 1) : rest;
  });
}

async function clearDeletedSyncAccountsBySource(sourceName, userId = 0) {
  await run(
    "DELETE FROM sync_markers WHERE key LIKE ?",
    [`${DELETED_SYNC_ACCOUNT_PREFIX}${userId}:${String(sourceName)}:%`]
  );
}

/**
 * import 前过滤：跳过用户已删除（墓碑）的账户。返回 { accounts, skipped }。
 */
async function filterTombstonedAccounts(sourceName, accounts, userId = 0) {
  const list = Array.isArray(accounts) ? accounts : [];
  if (!list.length) return { accounts: [], skipped: [] };
  const deleted = await listDeletedSyncAccounts(userId, String(sourceName));
  if (!deleted.length) return { accounts: list, skipped: [] };
  const deletedSet = new Set(deleted);
  const kept = list.filter(a => a && !deletedSet.has(String(a.name)));
  const skipped = list.filter(a => a && deletedSet.has(String(a.name))).map(a => String(a.name));
  return { accounts: kept, skipped };
}

/**
 * 清空某用户的同步账户（2026-12-21：删除即记墓碑，防止下次 import 复活）
 */
async function clearSyncedAccount(accountName, userId = 0) {
  const name = String(accountName);
  const srcRows = await all('SELECT DISTINCT source_name FROM portfolio WHERE user_id = ? AND account_id = ?', [userId, name]);
  const source = (srcRows[0] && srcRows[0].source_name) || null;
  await run('DELETE FROM portfolio WHERE user_id = ? AND account_id = ?', [userId, name]);
  if (source) await recordDeletedSyncAccount(name, source, userId);
}

/**
 * 退出第三方数据源时，删除该数据源的全部同步账户（个人应用：一份登录全局生效）
 */
async function clearSyncedAccountsBySource(sourceName, userId = 0) {
  await run('DELETE FROM portfolio WHERE source_name = ? AND user_id = ?', [String(sourceName), userId]);
}

/**
 * 用户主动修改同步账户（改名/移动）后，将其标记为“已转换”，
 * 原记录保留（休眠），不再参与同步列表，也不会被自动恢复。
 */
async function markSyncedAccountConverted(accountName, userId = 0) {
  await run(
    'UPDATE portfolio SET converted_at = COALESCE(converted_at, CURRENT_TIMESTAMP) WHERE user_id = ? AND account_id = ?',
    [userId, String(accountName)]
  );
}

module.exports = {
  replaceSyncedAccount,
  listSyncedAccounts,
  clearSyncedAccount,
  filterTombstonedAccounts,
  listDeletedSyncAccounts,
  clearDeletedSyncAccountsBySource,
  clearSyncedAccountsBySource,
  markSyncedAccountConverted,
  upsertFund
};
