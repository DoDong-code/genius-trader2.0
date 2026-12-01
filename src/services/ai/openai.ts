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

export interface AnalysisResponse {
  healthScore: number | null;
  healthText: string;
  healthColor: string;
  deviationText: string;
  riskScore: number | null;
  summary: string;
  rebalanceSuggestion?: string;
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

export async function chat(message: string, config: AIConfig): Promise<string> {
  const baseURL = config.baseURL || 'https://api.openai.com/v1';
  const apiKey = config.apiKey || process.env.OPENAI_API_KEY || '';
  
  if (!apiKey) {
    throw new Error('未配置 OpenAI API Key，请检查环境变量或临时输入');
  }

  // 服务端超时：前端给诊断 120s，服务端最多等 110s，避免 Render 网关/长连接先断开导致错误信息丢失
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 110000);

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
      temperature: 0.7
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

  const data = await response.json();
  return data?.choices?.[0]?.message?.content || '';
}

export async function analyzePortfolio(portfolioData: PortfolioData, config: AIConfig): Promise<AnalysisResponse> {
  const { buildAnalysisPrompt, normalizeAnalysis } = require('./analysisPrompt');
  const data = portfolioData as unknown as import('./analysisPrompt').PortfolioInput;
  const prompt = buildAnalysisPrompt(data);

  const text = await chat(prompt, config);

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
