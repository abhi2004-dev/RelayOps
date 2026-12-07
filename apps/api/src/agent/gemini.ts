import {
  GoogleGenAI,
  type GenerateContentParameters,
  type GenerateContentResponse,
} from "@google/genai";

export const DEFAULT_GEMINI_MODEL = "gemini-3.6-flash";
export const DEFAULT_GEMINI_EVAL_MODEL = "gemini-3.6-flash";
export const DEFAULT_GEMINI_FALLBACK_MODEL = "gemini-3.8-flash";

export class AgentConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AgentConfigError";
  }
}

export class AgentQuotaExceededError extends Error {
  readonly usedTokens: number;
  readonly limitTokens: number;

  constructor(usedTokens: number, limitTokens: number) {
    super(
      `Daily AI agent token budget exceeded (${usedTokens}/${limitTokens} tokens used in the last 24h)`,
    );
    this.name = "AgentQuotaExceededError";
    this.usedTokens = usedTokens;
    this.limitTokens = limitTokens;
  }
}

export type GenerateContentFn = (
  params: GenerateContentParameters,
) => Promise<GenerateContentResponse>;

export function getGeminiModel(): string {
  return process.env.GEMINI_MODEL?.trim() || DEFAULT_GEMINI_MODEL;
}

export function getGeminiEvalModel(): string {
  return process.env.GEMINI_EVAL_MODEL?.trim() || DEFAULT_GEMINI_EVAL_MODEL;
}

export function getGeminiFallbackModel(): string {
  return (
    process.env.GEMINI_FALLBACK_MODEL?.trim() || DEFAULT_GEMINI_FALLBACK_MODEL
  );
}

export function createGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    throw new AgentConfigError(
      "GEMINI_API_KEY is not configured; cannot execute AI agent run",
    );
  }
  return new GoogleGenAI({ apiKey });
}

export function estimateGeminiCostUsd(
  model: string,
  inputTokens: number,
  outputTokens: number,
): number {
  const isLite = model.toLowerCase().includes("lite");
  const inputRatePerMillion = isLite ? 0.075 : 0.15;
  const outputRatePerMillion = isLite ? 0.3 : 0.6;
  const raw =
    (inputTokens * inputRatePerMillion + outputTokens * outputRatePerMillion) /
    1_000_000;
  return Number(raw.toFixed(6));
}
