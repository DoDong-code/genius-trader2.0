export interface AIConfig {
  provider: string;
  baseURL?: string;
  apiKey?: string;
  model: string;
}

export interface PortfolioData {
  account: string;
  strategies?: string[];
  holdings: Array<{
    name: string;
    code: string;
    amount: number | string;
    profit: number | string;
    today_change: number | string;
  }>;
}

// ─────────────────────────────────────────────
// 结构化 summary（2026-12-01 可读性优化）：
// 把原来一整段 summary 文字拆为五个独立模块，前端分区渲染。
// 兼容策略：summary 字符串保留不删（旧消费方/旧缓存不受影响），
// 新字段由 normalizeAnalysis 归一化后经 summaryStructured 透传。
// ─────────────────────────────────────────────

export interface SummaryKeyAction {
  /** 基金简称（代码），如「建信新兴市场（013309）」 */
  fundName: string;
  fundCode?: string;
  /** 标准动作枚举 buy/sell/t */
  action?: string;
  /** 中文动作标签（加仓/减仓/做T） */
  actionLabel?: string;
  /** 具体操作理由 */
  reason?: string;
  /** 触发条件或建议金额（无则空） */
  condition?: string;
}

export interface SummaryWatchRisk {
  /** 基金简称（代码） */
  fundName: string;
  /** 暂不操作的原因 / 风险提示（仅风险提示，不得伪装成交易建议） */
  reason?: string;
}

export interface SummaryTOpportunity {
  /** 是否存在符合历史数据条件的做T机会 */
  hasOpportunity?: boolean;
  /** 对应基金（简称（代码）） */
  fund?: string;
  /** 当前状态 */
  status?: string;
  /** 建议减仓比例或金额 */
  reducePlan?: string;
  /** 预计什么条件考虑接回 */
  buybackPlan?: string;
  /** 无机会时的说明文案（如「今日暂无符合条件的做T机会」） */
  detail?: string;
}

export interface SummaryStructured {
  /** 今日整体策略（一句话） */
  overallStrategy?: string;
  /** 今日重点操作（只放真正要执行的操作，按重要程度排列） */
  keyActions?: SummaryKeyAction[];
  /** 暂不操作但值得特别提醒风险的基金（不重复展示全部持仓） */
  watchRisks?: SummaryWatchRisk[];
  /** 组合风险（最多 3 条，每条先结论后数据依据） */
  portfolioRisks?: string[];
  /** 做T机会（无机会时 AI 返回 hasOpportunity=false，前端固定展示「今日暂无符合条件的做T机会」） */
  tOpportunity?: SummaryTOpportunity | null;
}

export interface AnalysisResponse {
  healthScore: number | null;
  healthText: string;
  healthColor: string;
  deviationText: string;
  riskScore: number | null;
  summary: string;
  rebalanceSuggestion?: string;
  /** 结构化 summary（新格式；旧缓存/旧 AI 返回为 null，前端回退整段 summary 渲染） */
  summaryStructured?: SummaryStructured | null;
  suggestions: Array<{
    fund: string;
    code: string;
    action: string;
    reason: string;
    targetPct?: number | null;
    /** 统一动作枚举（hold/buy/sell/t/watch/unanalyzed）与中文展示标签 */
    actionType?: string;
    actionLabel?: string;
    /** 结构化分析字段（统一分析规范，2026-12-01） */
    trend?: string;
    evidence?: string;
    buyCondition?: string;
    sellCondition?: string;
    risk?: string;
    /** AI 漏返回该基金时 true（未完成分析，不得视为持有结论） */
    unanalyzed?: boolean;
  }>;
  /** AI 漏返回分析的持仓代码列表；incomplete=true 表示本次结果不完整 */
  unanalyzedCodes?: string[];
  incomplete?: boolean;
}

export async function chat(message: string, config: AIConfig, onDelta?: (delta: string, fullText: string) => void): Promise<string> {
  const baseURL = config.baseURL || 'https://api.openai.com/v1';
  const apiKey = config.apiKey || process.env.OPENAI_API_KEY || '';

  if (!apiKey) {
    throw new Error('未配置 OpenAI API Key，请检查环境变量或临时输入');
  }

  // 服务端超时：前端给诊断 120s，服务端最多等 110s，避免 Render 网关/长连接先断开导致错误信息丢失
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 110000);

  // 2026-12-01：流式输出（打字机实时进度）。传入 onDelta 时走 stream:true，
  // 聚合完整文本后返回——最终结果解析路径与非流式完全一致；SSE 解析失败自动回退。
  const useStream = typeof onDelta === 'function';

  const response = await fetch(`${baseURL}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${apiKey}`
    },
    body: JSON.stringify({
      model: config.model || 'gpt-5-mini',
      messages: [
        { role: 'user', content: message }
      ],
      temperature: 0.7,
      ...(useStream ? { stream: true } : {})
    }),
    signal: controller.signal
  });

  clearTimeout(timer);

  if (!response.ok) {
    const errorData = await response.json().catch(() => ({}));
    const status = response.status;
    const code = errorData?.error?.code || errorData?.error?.type || '';
    const message = errorData?.error?.message || `HTTP error! status: ${status}`;
    // 把状态码和错误码拼进 message，方便前端精确诊断（quota/rate_limit/invalid_request 等）
    throw new Error(`[${status}${code ? ` ${code}` : ''}] ${message}`);
  }

  if (useStream) {
    const contentType = response.headers.get('content-type') || '';
    if (contentType.includes('text/event-stream') && response.body) {
      // 真流式：逐块读取 SSE，每收到增量立即回调 onDelta（打字机实时进度的核心）
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let aggregated = '';
      let done = false;
      while (!done) {
        const chunk = await reader.read();
        if (chunk.done) break;
        buffer += decoder.decode(chunk.value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() || ''; // 最后一段可能不完整，留待下一块
        for (const rawLine of lines) {
          const line = rawLine.trim();
          if (!line.startsWith('data:')) continue;
          const payload = line.slice(5).trim();
          if (!payload || payload === '[DONE]') continue;
          try {
            const parsed = JSON.parse(payload);
            const delta = parsed?.choices?.[0]?.delta?.content || '';
            if (delta) {
              aggregated += delta;
              onDelta!(delta, aggregated);
            }
          } catch (_e) { /* 忽略无法解析的行（心跳/注释） */ }
        }
      }
      if (aggregated) return aggregated;
      // SSE 响应但未解析出任何内容：显式报错（body 已被流式消费，无法回退 JSON 解析）
      throw new Error('AI 流式响应未返回任何内容');
    }
    // 服务端不支持流式（返回普通 JSON）：按非流式路径解析
    const data = await response.json();
    const text = data?.choices?.[0]?.message?.content || '';
    if (text) onDelta!(text, text);
    return text;
  }

  const data = await response.json();
  return data?.choices?.[0]?.message?.content || '';
}

export async function analyzePortfolio(portfolioData: PortfolioData, config: AIConfig, onDelta?: (delta: string, fullText: string) => void): Promise<AnalysisResponse> {
  const { buildAnalysisPrompt, normalizeAnalysis } = require('./analysisPrompt');
  const data = portfolioData as unknown as import('./analysisPrompt').PortfolioInput;
  const prompt = buildAnalysisPrompt(data);

  const text = await chat(prompt, config, onDelta);

  // Clean potential markdown wrappers
  let cleanText = text.trim();
  if (cleanText.startsWith('```')) {
    cleanText = cleanText.replace(/^```[a-zA-Z]*\n/, '').replace(/\n```$/, '');
  }
  cleanText = cleanText.trim();

  try {
    return normalizeAnalysis(JSON.parse(cleanText), data);
  } catch (err) {
    console.error('Failed to parse AI response as JSON:', text, err);
    // Return fallback structure
    return {
      healthScore: null,
      healthText: '',
      healthColor: '',
      deviationText: '',
      riskScore: null,
      summary: `无法解析 AI 返回的 JSON 数据。AI 原始回复: ${text.substring(0, 100)}...`,
      suggestions: []
    };
  }
}
