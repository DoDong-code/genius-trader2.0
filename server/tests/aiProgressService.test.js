/**
 * AI 诊断真实进度服务回归测试（2026-12-01）：
 * - 步骤生命周期（pending → running → done/failed）与快照字段；
 * - pct 只按真实 done 步骤计数，失败步骤不推进百分比；
 * - 单只基金进度真实计数 + 失败明细（简称+原因）；
 * - jobId 隔离 / 未知 jobId / TTL 过期清理。
 * 全程纯内存，不触库、不发网络请求。
 */
const test = require('node:test');
const assert = require('node:assert');

const prog = require('../services/aiProgressService');

test('createProgressJob：6 个真实步骤初始 pending，快照含 elapsed/doneCount/pct', () => {
  const job = prog.createProgressJob('job-1', { provider: 'DeepSeek', model: 'deepseek-v4-flash' });
  assert.ok(job);
  const snap = prog.getProgressSnapshot('job-1');
  assert.equal(snap.success, true);
  assert.equal(snap.status, 'running');
  assert.equal(snap.provider, 'DeepSeek');
  assert.equal(snap.model, 'deepseek-v4-flash');
  assert.equal(snap.totalCount, 6);
  assert.equal(snap.doneCount, 0);
  assert.equal(snap.pct, 0, '未完成任何步骤时百分比必须为 0');
  assert.deepEqual(snap.steps.map(s => s.title), [
    '读取账户持仓', '获取基金历史数据', '整理交易记录', '分析持仓风险', '提交 AI 模型分析', '生成诊断报告'
  ]);
  snap.steps.forEach(s => assert.equal(s.status, 'pending'));
});

test('步骤生命周期：running → done 推进真实百分比；failed 不计入完成', () => {
  prog.createProgressJob('job-2', { provider: 'DeepSeek', model: 'm' });
  prog.setStepRunning('job-2', 'holdings', '正在读取账户信息……');
  let snap = prog.getProgressSnapshot('job-2');
  assert.equal(snap.steps[0].status, 'running');
  assert.equal(snap.doneCount, 0, 'running 不算完成');
  prog.setStepDone('job-2', 'holdings', '已读取 7 只基金');
  prog.setStepRunning('job-2', 'history', '正在获取历史净值... 0/7');
  prog.setStepDone('job-2', 'history', '已完成 7/7 只基金');
  snap = prog.getProgressSnapshot('job-2');
  assert.equal(snap.doneCount, 2);
  assert.equal(snap.pct, Math.round((2 / 6) * 100), '百分比只能按真实完成步骤计算');
  // 失败步骤：不计入 done，不推进 pct，但 failedCount 可见
  prog.setStepFailed('job-2', 'ai', 'AI 请求失败：超时');
  snap = prog.getProgressSnapshot('job-2');
  assert.equal(snap.doneCount, 2, 'failed 步骤不得计入完成');
  assert.equal(snap.failedCount, 1);
  assert.equal(snap.steps[4].status, 'failed');
  assert.ok(/超时/.test(snap.steps[4].detail), '失败步骤必须带具体原因');
  prog.finishJob('job-2', 'failed');
  snap = prog.getProgressSnapshot('job-2');
  assert.equal(snap.status, 'failed');
  assert.ok(snap.pct < 100, '失败任务的百分比不得为 100%');
});

test('updateFundProgress：单只基金真实计数 + 失败明细（简称+原因）', () => {
  prog.createProgressJob('job-3', {});
  prog.updateFundProgress('job-3', { type: 'init', total: 7 });
  prog.updateFundProgress('job-3', { type: 'fund-done', code: '019633', name: '国泰半导体设备ETF联接C' });
  prog.updateFundProgress('job-3', { type: 'fund-done', code: '008702', name: '华夏黄金ETF联接C' });
  prog.updateFundProgress('job-3', { type: 'fund-failed', code: '014002', name: '浦银全球智能科技', reason: '净值接口超时' });
  const snap = prog.getProgressSnapshot('job-3');
  assert.equal(snap.fundProgress.total, 7);
  assert.equal(snap.fundProgress.done, 2);
  assert.equal(snap.fundProgress.failed, 1);
  assert.deepEqual(snap.fundProgress.failedList, [
    { name: '浦银全球智能科技', code: '014002', reason: '净值接口超时' }
  ]);
  // 超额失败明细封顶 30 条，不撑爆内存
  for (let i = 0; i < 40; i++) {
    prog.updateFundProgress('job-3', { type: 'fund-failed', code: String(i), name: `f${i}`, reason: 'x' });
  }
  const snap2 = prog.getProgressSnapshot('job-3');
  assert.equal(snap2.fundProgress.failedList.length, 30);
  assert.equal(snap2.fundProgress.failed, 41);
});

test('jobId 隔离：互不覆盖进度', () => {
  prog.createProgressJob('job-a', {});
  prog.createProgressJob('job-b', {});
  prog.setStepDone('job-a', 'holdings', 'A 完成');
  const a = prog.getProgressSnapshot('job-a');
  const b = prog.getProgressSnapshot('job-b');
  assert.equal(a.steps[0].status, 'done');
  assert.equal(b.steps[0].status, 'pending', '不同 jobId 进度必须隔离');
  assert.equal(b.doneCount, 0);
});

test('未知 jobId → null（端点据此返回 404）', () => {
  assert.equal(prog.getProgressSnapshot('no-such-job'), null);
  assert.equal(prog.getProgressSnapshot(''), null);
  assert.equal(prog.getProgressSnapshot(null), null);
});

test('TTL 过期清理：超过 10 分钟的旧任务不可再拉取', () => {
  prog.createProgressJob('job-old', {});
  const job = prog.getJob('job-old');
  // 直接回拨 createdAt/startedAt 模拟过期（不依赖真实等待）
  job.createdAt = Date.now() - 11 * 60 * 1000;
  // 新建任务触发 prune
  prog.createProgressJob('job-new', {});
  assert.equal(prog.getProgressSnapshot('job-old'), null, '过期任务必须被清理');
  assert.ok(prog.getProgressSnapshot('job-new'), '新任务不受影响');
});

test('AI 流式缓冲：appendStream 累积全文，运行中快照携带 streamText/streamSeq', () => {
  prog.createProgressJob('job-stream', {});
  prog.appendStream('job-stream', '{"sum');
  prog.appendStream('job-stream', '{"summary":"今日以观望为主"}');
  const snap = prog.getProgressSnapshot('job-stream');
  assert.equal(snap.streamText, '{"summary":"今日以观望为主"}', '快照必须携带累积全文');
  assert.ok(snap.streamSeq >= 2, 'seq 随增量递增');
  // 未知 jobId 静默忽略
  assert.doesNotThrow(() => prog.appendStream('no-such', 'x'));
});

test('AI 流式缓冲：诊断结束后快照不再携带 streamText（省流量）；超限停止累积', () => {
  prog.createProgressJob('job-stream2', {});
  prog.appendStream('job-stream2', 'part1');
  prog.finishJob('job-stream2', 'success');
  const snap = prog.getProgressSnapshot('job-stream2');
  assert.equal(snap.streamText, undefined, '结束后快照不得携带流式文本');
  // 超过 STREAM_MAX（512KB）的全文直接丢弃（异常输出保护）
  prog.createProgressJob('job-stream3', {});
  prog.appendStream('job-stream3', 'x'.repeat(600 * 1024));
  const snap3 = prog.getProgressSnapshot('job-stream3');
  assert.equal(snap3.streamText, undefined, '超限全文必须被拒绝');
});

// ── 2026-12-01（二轮）：按钮任务复用同一 job store（自定义步骤定义，additive） ──

test('createProgressJob：自定义步骤定义（按钮任务）+ label 透出快照', () => {
  prog.createProgressJob('job-btn', { label: '同步持仓' }, [
    { key: 'fetch', title: '拉取第三方持仓' },
    { key: 'persist', title: '写入账户持仓' },
    { key: 'touch', title: '更新同步状态' }
  ]);
  const snap = prog.getProgressSnapshot('job-btn');
  assert.equal(snap.label, '同步持仓');
  assert.equal(snap.totalCount, 3, '按钮任务按自定义步骤计数，不走 AI 6 步');
  assert.deepEqual(snap.steps.map(s => s.key), ['fetch', 'persist', 'touch']);
  // 真实计数：逐账户写入（updateCountProgress 与 fundProgress 同一存储结构）
  prog.updateCountProgress('job-btn', { type: 'init', total: 2 });
  prog.updateCountProgress('job-btn', { type: 'fund-done' });
  prog.setStepDone('job-btn', 'fetch');
  prog.setStepDone('job-btn', 'persist');
  prog.setStepDone('job-btn', 'touch');
  prog.finishJob('job-btn', 'success');
  const done = prog.getProgressSnapshot('job-btn');
  assert.equal(done.pct, 100, '全部真实步骤完成后百分比才为 100');
  assert.equal(done.fundProgress.done, 1);
  assert.equal(done.fundProgress.total, 2);
});

test('createProgressJob：不传自定义步骤时保持 AI 默认 6 步（旧调用方不受影响）', () => {
  prog.createProgressJob('job-default-steps', {});
  const snap = prog.getProgressSnapshot('job-default-steps');
  assert.equal(snap.totalCount, 6);
  assert.equal(snap.label, '');
});

test('updateCountProgress：init 重置计数（同步持仓拉取/写入两阶段复用同一计数器）', () => {
  // 2026-12-02：init 必须重置 done/failed——按钮任务按阶段复用计数器
  // （fetch 阶段=逐账户拉取，persist 阶段=逐账户写入），不重置会导致第二阶段 done 虚高。
  prog.createProgressJob('job-phase-reuse', { label: '同步持仓' }, [
    { key: 'fetch', title: '拉取第三方持仓' },
    { key: 'persist', title: '写入账户持仓' }
  ]);
  prog.updateCountProgress('job-phase-reuse', { type: 'init', total: 3 });
  prog.updateCountProgress('job-phase-reuse', { type: 'fund-done' });
  prog.updateCountProgress('job-phase-reuse', { type: 'fund-done' });
  prog.updateCountProgress('job-phase-reuse', { type: 'fund-failed', code: '1', name: 'a', reason: 'x' });
  let snap = prog.getProgressSnapshot('job-phase-reuse');
  assert.equal(snap.fundProgress.done, 2);
  assert.equal(snap.fundProgress.failed, 1);
  // 第二阶段 init：重置后从 0 重新计数
  prog.updateCountProgress('job-phase-reuse', { type: 'init', total: 3 });
  snap = prog.getProgressSnapshot('job-phase-reuse');
  assert.equal(snap.fundProgress.done, 0, 'init 必须重置 done');
  assert.equal(snap.fundProgress.failed, 0, 'init 必须重置 failed');
  assert.equal(snap.fundProgress.total, 3);
  prog.updateCountProgress('job-phase-reuse', { type: 'fund-done' });
  snap = prog.getProgressSnapshot('job-phase-reuse');
  assert.equal(snap.fundProgress.done, 1);
});
