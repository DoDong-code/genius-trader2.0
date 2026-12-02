import { AIConfig, PortfolioData, AnalysisResponse } from './openai';
import {
  buildAnalysisPrompt, normalizeAnalysis, buildCompactDataBlocks, toCompactRows,
  UNIFIED_ANALYSIS_INSTRUCTION, COMPACT_ANALYSIS_INSTRUCTION, ACTION_VERBS, ACTION_LABELS, normalizeAction
} from './analysisPrompt';
import * as openai from './openai';
import * as deepseek from './deepseek';
import * as kimi from './kimi';
import * as gemini from './gemini';
import * as claude from './claude';

export { AIConfig, PortfolioData, AnalysisResponse };
// AI 输入适配层导出（紧凑 columns+rows 转换与 prompt 构造，供服务端/测试复用）
export { buildAnalysisPrompt, normalizeAnalysis, buildCompactDataBlocks, toCompactRows };
// 统一分析规范（设置页授权导出 JSON 复用同一套纪律；动作枚举与归一化工具）
export { UNIFIED_ANALYSIS_INSTRUCTION, COMPACT_ANALYSIS_INSTRUCTION, ACTION_VERBS, ACTION_LABELS, normalizeAction };

export async function chat(message: string, config: AIConfig, onDelta?: (delta: string, fullText: string) => void): Promise<string> {
  const provider = (config.provider || 'OpenAI').toLowerCase();

  switch (provider) {
    case 'openai':
      return openai.chat(message, config, onDelta);
    case 'deepseek':
      return deepseek.chat(message, config, onDelta);
    case 'moonshot kimi':
    case 'kimi':
      return kimi.chat(message, config, onDelta);
    case 'google gemini':
    case 'gemini':
      return gemini.chat(message, config, onDelta);
    case 'claude':
      return claude.chat(message, config, onDelta);
    case '自定义 openai compatible':
    case 'custom':
      // Custom OpenAI Compatible uses standard openai client
      return openai.chat(message, config, onDelta);
    default:
      throw new Error(`未知的 AI 服务商: ${config.provider}`);
  }
}

export async function analyzePortfolio(portfolioData: PortfolioData, config: AIConfig, onDelta?: (delta: string, fullText: string) => void): Promise<AnalysisResponse> {
  const provider = (config.provider || 'OpenAI').toLowerCase();

  switch (provider) {
    case 'openai':
      return openai.analyzePortfolio(portfolioData, config, onDelta);
    case 'deepseek':
      return deepseek.analyzePortfolio(portfolioData, config, onDelta);
    case 'moonshot kimi':
    case 'kimi':
      return kimi.analyzePortfolio(portfolioData, config, onDelta);
    case 'google gemini':
    case 'gemini':
      return gemini.analyzePortfolio(portfolioData, config, onDelta);
    case 'claude':
      return claude.analyzePortfolio(portfolioData, config, onDelta);
    case '自定义 openai compatible':
    case 'custom':
      return openai.analyzePortfolio(portfolioData, config, onDelta);
    default:
      throw new Error(`未知的 AI 服务商: ${config.provider}`);
  }
}
