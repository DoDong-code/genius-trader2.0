// 2026-12-29 验收测试：持仓金额随最新净值重算 + syncMeta echo 不再压制服务端
// 运行前必须 unset DATABASE_URL（走本地 SQLite 回退）；用 FUND_DB_PATH 指向临时库。
process.env.FUND_DB_PATH = require('path').join(__dirname, 'test_nav_recompute_tmp.sqlite');

const assert = require('assert');
const fs = require('fs');
try { fs.unlinkSync(process.env.FUND_DB_PATH); } catch (e) {}

const dbAsync = require('../database/dbAsync');
const { run, all, get } = dbAsync;
const { listSyncedAccounts, refreshFundAmountsFromNav } = require('../services/portfolioService');
const { loadUserAccounts } = require('../services/portfolioAnalysisService');

async function main() {
  // ── 准备数据：fund + fund_nav + portfolio ──
  await run(`INSERT OR REPLACE INTO fund (fund_code, fund_name) VALUES ('000001', '测试基金A'), ('000002', '测试基金B')`);
  // 基金A：最新净值 2026-12-26 = 1.100（比快照日 12-25 新 → 应重算）
  await run(`INSERT OR REPLACE INTO fund_nav (fund_code, date, nav) VALUES ('000001', '2026-12-24', 1.080), ('000001', '2026-12-25', 1.090), ('000001', '2026-12-26', 1.100)`);
  // 基金B：最新净值 2026-12-25 = 2.000（不晚于快照日 → 保持快照值）
  await run(`INSERT OR REPLACE INTO fund_nav (fund_code, date, nav) VALUES ('000002', '2026-12-24', 1.980), ('000002', '2026-12-25', 2.000)`);
  // portfolio 快照：updated_at = 2026-12-25 06:44（用 CURRENT_TIMESTAMP 不行，需显式）
  await run(`INSERT INTO portfolio (user_id, account_id, fund_code, shares, cost, amount, category, transactions, is_synced, source_name)
             VALUES (999, '测试账户', '000001', 1000, 900, 1090, '基金', '[]', 1, 'yangjibao')`);
  await run(`INSERT INTO portfolio (user_id, account_id, fund_code, shares, cost, amount, category, transactions, is_synced, source_name)
             VALUES (999, '测试账户', '000002', 500, 1000, 990, '基金', '[]', 1, 'yangjibao')`);
  // 把 updated_at 改成 2026-12-25（SQLite 字符串形态）
  await run(`UPDATE portfolio SET updated_at = '2026-12-25 06:44:46' WHERE user_id = 999`);

  // ── 1) listSyncedAccounts：A 重算 = 1000×1.100 = 1100；B 保持 990 ──
  const accounts = await listSyncedAccounts(999);
  assert.strictEqual(accounts.length, 1, '应有 1 个同步账户');
  const fA = accounts[0].funds.find(f => f.code === '000001');
  const fB = accounts[0].funds.find(f => f.code === '000002');
  assert.strictEqual(fA.amount, 1100, `A 应重算为 1100，实际 ${fA.amount}`);
  assert.strictEqual(fA.holdingProfit, 200, `A holdingProfit 应为 200，实际 ${fA.holdingProfit}`);
  assert.strictEqual(fB.amount, 990, `B 不晚于快照日应保持 990，实际 ${fB.amount}`);
  console.log('✓ listSyncedAccounts 净值重算通过（A=1100 重算, B=990 保持）');

  // ── 2) loadUserAccounts：echo（指纹一致）不覆盖 → 用服务端重算值 ──
  // user_data 本地形态：getUserState 读哪个表？先看 accountStateService 用什么存储。
  const state = {
    accounts: { '测试账户': { accountType: 'sync', name: '测试账户', strategy: ['沪深300'] } },
    active: '测试账户',
    syncMeta: {
      '测试账户': {
        funds: [
          { code: '000001', shares: 1000, amount: 1090, holdingProfit: 190 },  // 旧冻结快照
          { code: '000002', shares: 500, amount: 990 }
        ],
        fundsUpdatedAt: Date.now(), // 时间戳比服务端新（echo 场景），但指纹一致
        strategy: ['沪深300']
      }
    },
    updatedAt: Date.now()
  };
  await run(`INSERT OR REPLACE INTO user_data (user_id, data) VALUES (999, ?)`, [JSON.stringify(state)]);

  const loaded = await loadUserAccounts(999);
  const syncAcc = loaded.find(a => a.name === '测试账户' && a.source === 'sync');
  assert.ok(syncAcc, '应有同步账户');
  const lA = syncAcc.funds.find(f => f.code === '000001');
  const lB = syncAcc.funds.find(f => f.code === '000002');
  assert.strictEqual(lA.amount, 1100, `echo 场景应取服务端重算值 1100，实际 ${lA.amount}`);
  assert.strictEqual(lA.holdingProfit, 200, `echo 场景 holdingProfit 应为 200，实际 ${lA.holdingProfit}`);
  assert.strictEqual(lB.amount, 990, `B 应保持 990，实际 ${lB.amount}`);
  console.log('✓ loadUserAccounts echo 不压制服务端（fundsUpdatedAt 更新但指纹一致 → 用服务端 1100）');

  // ── 3) loadUserAccounts：真实编辑（shares 变化）→ meta 覆盖 + 重算 ──
  state.syncMeta['测试账户'].funds = [
    { code: '000001', shares: 800, amount: 872, holdingProfit: -28 },  // 用户调仓后快照（cost=900 由 amount-profit 反推）
    { code: '000002', shares: 500, amount: 990 }
  ];
  state.syncMeta['测试账户'].fundsUpdatedAt = Date.now();
  await run(`INSERT OR REPLACE INTO user_data (user_id, data) VALUES (999, ?)`, [JSON.stringify(state)]);
  const loaded2 = await loadUserAccounts(999);
  const syncAcc2 = loaded2.find(a => a.name === '测试账户' && a.source === 'sync');
  const eA = syncAcc2.funds.find(f => f.code === '000001');
  assert.strictEqual(eA.amount, 880, `真实编辑 meta 覆盖后应按净值重算 800×1.100=880，实际 ${eA.amount}`);
  assert.strictEqual(eA.holdingProfit, -20, `真实编辑 holdingProfit 应为 880-900=-20，实际 ${eA.holdingProfit}`);
  console.log('✓ loadUserAccounts 真实编辑（指纹不同）meta 覆盖 + 净值重算通过（880）');

  // ── 4) refreshFundAmountsFromNav 纯函数级验证：fund_nav 缺失时保持原值 ──
  const bare = [{ code: '999999', shares: 100, amount: 50, cost: 40 }];
  await refreshFundAmountsFromNav(bare, Date.now());
  assert.strictEqual(bare[0].amount, 50, '无净值记录应保持原值');
  console.log('✓ 无净值记录保持快照值通过');

  console.log('\nALL PASS');
}

main()
  .catch(e => { console.error('TEST FAIL:', e && e.message); process.exitCode = 1; })
  .finally(async () => { try { fs.unlinkSync(process.env.FUND_DB_PATH); } catch (e) {} });
