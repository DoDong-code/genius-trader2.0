/**
 * AI 诊断真实进度服务（2026-12-01）：
 * - /api/ai/analyze 在真实任务节点写入进度事件（内存 store，按 jobId 隔离）；
 * - 前端诊断期间轮询 GET /api/ai/analyze-progress?jobId=xxx 获取快照（仅诊断期间，结束即停）；
 * - 只记录系统真实执行的任务与数据获取状态（真实数量 / 真实失败原因），
 *   禁止模板化「AI 思考过程」与固定定时器自动递增的假进度；
 * - 百分比 = 真实已完成步骤数 / 总步骤数，绝不在任务未完成时跳到 100%。
 *
 * 传输方式：任务接口 + 轻量轮询（mp1 wx.request 无稳定 SSE；Web 同源复用同一方案）。
 * 不引入新依赖、不增加 AI 请求次数、不破坏无 jobId 的旧调用方（进度为纯 additive）。
 */

// 步骤定义（与 /api/ai/analyze 真实执行顺序一一对应，禁止虚构步骤）：
// 1. holdings     读取账户持仓（getOrBuildAnalysisData：账户选择 + 逐基金增强构建）
// 2. history      获取基金历史数据（逐基金 history/performance/benchmark，含单只失败明细）
// 3. transactions 整理交易记录（真实 transactions 统计）
// 4. risk         分析持仓风险（组合仓位 / 行业集中度 / 浮亏汇总，全部来自构建结果真实计算）
// 5. ai           提交 AI 模型分析（provider/model 真实值；等待期间只有真实耗时，无伪进度）
// 6. report       生成诊断报告（解析 + 归一化 + 逐只补齐）
const PROGRESS_STEPS = [
  { key: 'holdings', title: '读取账户持仓' },
  { key: 'history', title: '获取基金历史数据' },
  { key: 'transactions', title: '整理交易记录' },
  { key: 'risk', title: '分析持仓风险' },
  { key: 'ai', title: '提交 AI 模型分析' },
  { key: 'report', title: '生成诊断报告' }
];

const JOB_TTL_MS = 10 * 60 * 1000;   // 任务快照保留 10 分钟（诊断结束后前端仍可拉最终状态）
const JOB_MAX = 100;                  // 防止异常流量撑爆内存

const jobs = new Map(); // jobId -> job

function pruneJobs(now) {
  for (const [id, job] of jobs) {
    if (now - job.createdAt > JOB_TTL_MS) jobs.delete(id);
  }
  while (jobs.size > JOB_MAX) {
    const oldest = jobs.keys().next().value;
    if (oldest === undefined) break;
    jobs.delete(oldest);
  }
}

// 2026-12-01（二轮）：按钮内置进度条复用同一 job store（additive）——
// createProgressJob 第三参可传自定义步骤定义 [{key,title}]（如 Token 生成 / 同步持仓 /
// 基金全量刷新），不传时保持默认 AI 诊断 6 步。快照 pct 仍只按真实 done 步骤计数。
function createProgressJob(jobId, meta, customSteps) {
  const now = Date.now();
  pruneJobs(now);
  const stepsSource = Array.isArray(customSteps) && customSteps.length ? customSteps : PROGRESS_STEPS;
  const job = {
    jobId: String(jobId),
    provider: (meta && meta.provider) || '',
    model: (meta && meta.model) || '',
    label: (meta && meta.label) || '',
    status: 'running', // running | success | failed
    createdAt: now,
    startedAt: now,
    finishedAt: null,
    // 真实计数进度（AI=单只基金 history 步骤；按钮任务=可数子任务如账户写入）：
    // { done, failed, total, failedList: [{name, code, reason}] }
    fundProgress: { done: 0, failed: 0, total: 0, failedList: [] },
    steps: stepsSource.map(s => ({
      key: s.key,
      title: s.title,
      status: 'pending', // pending | running | done | failed
      detail: ''
    }))
  };
  jobs.set(job.jobId, job);
  return job;
}

function getJob(jobId) {
  return jobs.get(String(jobId || '')) || null;
}

function findStep(job, key) {
  return job.steps.find(s => s.key === key) || null;
}

function setStepRunning(jobId, key, detail) {
  const job = getJob(jobId);
  if (!job) return;
  const step = findStep(job, key);
  if (!step) return;
  step.status = 'running';
  if (detail !== undefined && detail !== null) step.detail = String(detail);
}

function setStepDetail(jobId, key, detail) {
  const job = getJob(jobId);
  if (!job) return;
  const step = findStep(job, key);
  if (!step) return;
  step.detail = String(detail === undefined || detail === null ? '' : detail);
}

function setStepDone(jobId, key, detail) {
  const job = getJob(jobId);
  if (!job) return;
  const step = findStep(job, key);
  if (!step) return;
  step.status = 'done';
  if (detail !== undefined && detail !== null) step.detail = String(detail);
}

function setStepFailed(jobId, key, detail) {
  const job = getJob(jobId);
  if (!job) return;
  const step = findStep(job, key);
  if (!step) return;
  step.status = 'failed';
  if (detail !== undefined && detail !== null) step.detail = String(detail);
}

function finishJob(jobId, status) {
  const job = getJob(jobId);
  if (!job) return;
  job.status = status === 'success' ? 'success' : 'failed';
  job.finishedAt = Date.now();
}

// AI 流式输出缓冲（2026-12-01 打字机效果）：真实模型增量文本（chat/completions stream）。
// 只存真实返回内容，绝不伪造；上限 512KB 防异常输出撑爆内存。
const STREAM_MAX = 512 * 1024;

/** AI 增量回调：full 为累积全文（服务端聚合，前端按序号增量打字机渲染） */
function appendStream(jobId, fullText) {
  const job = getJob(jobId);
  if (!job) return;
  const text = String(fullText || '');
  if (text.length > STREAM_MAX) return; // 超限停止累积（异常输出保护）
  job.streamText = text;
  job.streamSeq = (job.streamSeq || 0) + 1;
}

/** 单只基金历史数据进度（真实计数；失败带具体基金简称与原因） */
function updateFundProgress(jobId, event) {
  const job = getJob(jobId);
  if (!job) return;
  const fp = job.fundProgress;
  if (event && event.type === 'init') {
    // 2026-12-02：init 重置计数——同一 job 的可数子任务按阶段复用（如同步持仓：
    // 拉取阶段=逐账户拉取计数，写入阶段=逐账户写入计数），每个阶段 init 一次。
    // 此前不重置，按钮任务第二阶段会从上一阶段的 done 续跑导致百分比虚高。
    fp.done = 0;
    fp.failed = 0;
    fp.total = Math.max(0, Number(event.total) || 0);
    return;
  }
  if (event && event.type === 'fund-done') {
    fp.done += 1;
    return;
  }
  if (event && event.type === 'fund-failed') {
    fp.failed += 1;
    if (fp.failedList.length < 30) {
      fp.failedList.push({
        name: String((event && event.name) || ''),
        code: String((event && event.code) || ''),
        reason: String((event && event.reason) || '未知原因')
      });
    }
  }
}

// 按钮任务的通用真实计数（2026-12-01 二轮，additive）：与 fundProgress 同一存储结构，
// 语义为「本任务的可数子任务」（如同步持仓的账户数、逐基金增强的基金数）。别名导出，
// 按钮链路统一用此名，避免与 AI 诊断的 fundProgress 语义混淆。
const updateCountProgress = updateFundProgress;

/**
 * 快照（前端轮询返回体）：
 * - doneCount/pct 只按真实 done 状态的步骤计数；failed 步骤不计入完成、不推进百分比；
 * - elapsedSec 为真实耗时（含 AI 等待期间），等待中的 AI 步骤不产生任何伪进度。
 */
function getProgressSnapshot(jobId) {
  const job = getJob(jobId);
  if (!job) return null;
  const now = Date.now();
  const elapsedSec = Math.max(0, Math.round(((job.finishedAt || now) - job.startedAt) / 1000));
  const doneCount = job.steps.filter(s => s.status === 'done').length;
  const failedCount = job.steps.filter(s => s.status === 'failed').length;
  const totalCount = job.steps.length;
  return {
    success: true,
    jobId: job.jobId,
    status: job.status,
    label: job.label || '',
    provider: job.provider,
    model: job.model,
    elapsedSec,
    doneCount,
    failedCount,
    totalCount,
    pct: Math.round((doneCount / totalCount) * 100),
    fundProgress: {
      done: job.fundProgress.done,
      failed: job.fundProgress.failed,
      total: job.fundProgress.total,
      failedList: job.fundProgress.failedList.slice()
    },
    steps: job.steps.map(s => ({ key: s.key, title: s.title, status: s.status, detail: s.detail })),
    // AI 流式增量（真实模型输出；诊断运行中才携带，省流量）
    ...(job.status === 'running' && job.streamText ? { streamText: job.streamText, streamSeq: job.streamSeq || 0 } : {})
  };
}

module.exports = {
  PROGRESS_STEPS,
  createProgressJob,
  getJob,
  setStepRunning,
  setStepDetail,
  setStepDone,
  setStepFailed,
  finishJob,
  updateFundProgress,
  updateCountProgress,
  appendStream,
  getProgressSnapshot
};
