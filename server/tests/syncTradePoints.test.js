/**
 * 第三方同步交易点推导测试
 *
 * 每次同步对比上次持仓快照：
 * - 份额变多 → 加仓（buy 交易点，金额 = 成本增量）
 * - 份额变少 → 减仓（sell 交易点，金额 = 卖出份额 × 上次单位市值）
 * - 份额未变 → 保留历史交易点，不被数据源单条记录覆盖
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');

delete process.env.DATABASE_URL;

// 使用独立临时数据库（必须在 require db 相关模块前设置）
process.env.FUND_DB_PATH = path.join(os.tmpdir(), `sync-trade-points-test-${process.pid}.sqlite`);

const {
  replaceSyncedAccount,
  listSyncedAccounts,
  clearSyncedAccount
} = require('../services/portfolioService');
const { prevTradingDayIso } = require('../services/pnlHistoryService');

const ACCOUNT = '养基宝-交易点测试';
const USER_ID = 0;

function shanghaiToday() {
  return new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Shanghai' });
}

// 同步推断交易点日期 = 上一个交易日（2026-12-02 定版，不用同步当天日期）
function syncInferDate() {
  return prevTradingDayIso(shanghaiToday());
}

async function getFundTxns(code) {
  const accounts = await listSyncedAccounts(USER_ID);
  const account = accounts.find(a => a.name === ACCOUNT);
  assert.ok(account, `账户 ${ACCOUNT} 应存在`);
  const fund = account.funds.find(f => f.code === code);
  assert.ok(fund, `基金 ${code} 应存在`);
  return fund.transactions;
}

test('同步交易点推导：首建 → 加仓 → 不变 → 减仓 → 新增基金', async () => {
  await clearSyncedAccount(ACCOUNT, USER_ID);

  // —— 第 1 次同步：初始建仓（数据源带单条 buy，金额为市值 110，应修正为成本 100）——
  await replaceSyncedAccount(ACCOUNT, [{
    code: '000001',
    name: '测试基金',
    amount: 110,
    holdingProfit: 10,
    shares: 100,
    costNav: 1.0,
    transactions: [{ type: 'buy', amount: 110, date: '2026-08-01' }]
  }], USER_ID, 'yangjibao');

  let txns = await getFundTxns('000001');
  assert.equal(txns.length, 1);
  assert.equal(txns[0].type, 'buy');
  assert.equal(txns[0].amount, 100, '首笔买入金额应修正为成本（100），而非市值（110）');
  assert.equal(txns[0].date, '2026-08-01', '保留数据源 operation_date');

  // —— 第 2 次同步：加仓（份额 100 → 150，成本 100 → 150，买入点 = 成本增量 50）——
  await replaceSyncedAccount(ACCOUNT, [{
    code: '000001',
    name: '测试基金',
    amount: 165,
    holdingProfit: 15,
    shares: 150,
    costNav: 1.0
  }], USER_ID, 'yangjibao');

  txns = await getFundTxns('000001');
  assert.equal(txns.length, 2, '加仓应新增 1 条交易点');
  assert.equal(txns[0].type, 'buy');
  assert.equal(txns[0].amount, 50, '加仓金额 = 成本增量（150 - 100）');
  assert.equal(txns[0].date, syncInferDate(), '同步推导的交易点日期为上一个交易日');
  assert.equal(txns[1].date, '2026-08-01', '历史交易点保留');

  // —— 第 3 次同步：持仓未变 → 不新增交易点 ——
  await replaceSyncedAccount(ACCOUNT, [{
    code: '000001',
    name: '测试基金',
    amount: 170,
    holdingProfit: 20,
    shares: 150,
    costNav: 1.0
  }], USER_ID, 'yangjibao');

  txns = await getFundTxns('000001');
  assert.equal(txns.length, 2, '份额未变不应新增交易点');

  // —— 第 4 次同步：减仓（份额 150 → 100，上次单位市值 165/150 = 1.1，卖出点 = 50 × 1.1 = 55）——
  await replaceSyncedAccount(ACCOUNT, [{
    code: '000001',
    name: '测试基金',
    amount: 120,
    holdingProfit: 20,
    shares: 100,
    costNav: 1.0
  }], USER_ID, 'yangjibao');

  txns = await getFundTxns('000001');
  assert.equal(txns.length, 3, '减仓应新增 1 条交易点');
  assert.equal(txns[0].type, 'sell');
  assert.equal(txns[0].amount, 56.67, '卖出金额 = 卖出份额 × 上次单位市值（170/150 × 50）');
  assert.equal(txns[0].date, syncInferDate());

  // —— 第 5 次同步：新基金出现（无数据源交易记录 → 生成首笔买入，日期为当天）——
  await replaceSyncedAccount(ACCOUNT, [
    {
      code: '000001',
      name: '测试基金',
      amount: 120,
      holdingProfit: 20,
      shares: 100,
      costNav: 1.0
    },
    {
      code: '000002',
      name: '新基金',
      amount: 505,
      holdingProfit: 5,
      shares: 500,
      costNav: 1.0
    }
  ], USER_ID, 'yangjibao');

  txns = await getFundTxns('000001');
  assert.equal(txns.length, 3, '老基金历史交易点继续保留');

  const newTxns = await getFundTxns('000002');
  assert.equal(newTxns.length, 1);
  assert.equal(newTxns[0].type, 'buy');
  assert.equal(newTxns[0].amount, 500, '新基金首笔买入按成本记账');
  assert.equal(newTxns[0].date, syncInferDate());

  await clearSyncedAccount(ACCOUNT, USER_ID);
});

test('清仓（份额归零）生成全额卖出点', async () => {
  await clearSyncedAccount('养基宝-清仓测试', USER_ID);

  await replaceSyncedAccount('养基宝-清仓测试', [{
    code: '000003',
    name: '清仓基金',
    amount: 200,
    holdingProfit: 0,
    shares: 200,
    costNav: 1.0
  }], USER_ID, 'yangjibao');

  // 全部卖出：份额 200 → 0（数据源仍返回该持仓但份额为 0）
  await replaceSyncedAccount('养基宝-清仓测试', [{
    code: '000003',
    name: '清仓基金',
    amount: 0,
    holdingProfit: 0,
    shares: 0,
    costNav: 0
  }], USER_ID, 'yangjibao');

  const accounts = await listSyncedAccounts(USER_ID);
  const account = accounts.find(a => a.name === '养基宝-清仓测试');
  assert.ok(account);
  const fund = account.funds.find(f => f.code === '000003');
  assert.ok(fund);
  assert.equal(fund.shares, 0);
  assert.equal(fund.transactions.length, 2);
  assert.equal(fund.transactions[0].type, 'sell');
  assert.equal(fund.transactions[0].amount, 200, '清仓卖出金额 = 上次全部市值');
  assert.equal(fund.transactions[1].type, 'buy');

  await clearSyncedAccount('养基宝-清仓测试', USER_ID);
});

test('同步推断标记：diff 生成的买卖点必须带 source=sync，不伪装成真实成交', async () => {
  await clearSyncedAccount('养基宝-标记测试', USER_ID);
  await replaceSyncedAccount('养基宝-标记测试', [{
    code: '000010', name: '标记基金', amount: 100, holdingProfit: 0, shares: 100, costNav: 1.0
  }], USER_ID, 'yangjibao');
  // 份额 100 → 150：生成买入点
  await replaceSyncedAccount('养基宝-标记测试', [{
    code: '000010', name: '标记基金', amount: 150, holdingProfit: 0, shares: 150, costNav: 1.0
  }], USER_ID, 'yangjibao');
  const txns = await (await listSyncedAccounts(USER_ID)).find(a => a.name === '养基宝-标记测试')
    .funds.find(f => f.code === '000010').transactions;
  assert.equal(txns[0].type, 'buy');
  assert.equal(txns[0].source, 'sync', 'diff 推导的买入点必须带 source=sync 标记');
  assert.equal(txns[0].date, syncInferDate(), '日期为上一交易日');
  await clearSyncedAccount('养基宝-标记测试', USER_ID);
});

test('缺份额防护：仅有市值变化（净值波动/缺份额）不生成买卖点', async () => {
  await clearSyncedAccount('养基宝-缺份额测试', USER_ID);
  // 首建：有份额（正常）
  await replaceSyncedAccount('养基宝-缺份额测试', [{
    code: '000020', name: '缺份额基金', amount: 100, holdingProfit: 0, shares: 100, costNav: 1.0
  }], USER_ID, 'xiaobeiyangji');
  // 场景1：新数据缺份额（shares=0）但仍有市值 → 无法排除净值波动，不得生成卖出点
  await replaceSyncedAccount('养基宝-缺份额测试', [{
    code: '000020', name: '缺份额基金', amount: 120, holdingProfit: 20, shares: 0, costNav: 0
  }], USER_ID, 'xiaobeiyangji');
  let fund = (await listSyncedAccounts(USER_ID)).find(a => a.name === '养基宝-缺份额测试')
    .funds.find(f => f.code === '000020');
  assert.equal(fund.transactions.length, 1, '缺份额不得误判为清仓卖出');
  // 场景2：恢复份额数据后份额未变（100），仅市值从 120 回到 110（净值波动）→ 不生成
  await replaceSyncedAccount('养基宝-缺份额测试', [{
    code: '000020', name: '缺份额基金', amount: 110, holdingProfit: 10, shares: 100, costNav: 1.0
  }], USER_ID, 'xiaobeiyangji');
  fund = (await listSyncedAccounts(USER_ID)).find(a => a.name === '养基宝-缺份额测试')
    .funds.find(f => f.code === '000020');
  assert.equal(fund.transactions.length, 1, '份额未变（恢复数据后）不生成买卖点');
  // 场景3：份额真减少（100 → 80）→ 生成卖出点
  await replaceSyncedAccount('养基宝-缺份额测试', [{
    code: '000020', name: '缺份额基金', amount: 88, holdingProfit: 8, shares: 80, costNav: 1.0
  }], USER_ID, 'xiaobeiyangji');
  fund = (await listSyncedAccounts(USER_ID)).find(a => a.name === '养基宝-缺份额测试')
    .funds.find(f => f.code === '000020');
  assert.equal(fund.transactions.length, 2, '真实份额减少生成卖出点');
  assert.equal(fund.transactions[0].type, 'sell');
  assert.equal(fund.transactions[0].source, 'sync');
  await clearSyncedAccount('养基宝-缺份额测试', USER_ID);
});
