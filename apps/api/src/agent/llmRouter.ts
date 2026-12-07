import { Type, type Content, type FunctionDeclaration } from "@google/genai";
import type { z } from "zod";
import type { AgentToolTraceEntry } from "@relayops/shared";
import { logger } from "../lib/logger";
import {
  AgentConfigError,
  createGeminiClient,
  estimateGeminiCostUsd,
  getGeminiEvalModel,
  getGeminiFallbackModel,
  getGeminiModel,
  type GenerateContentFn,
} from "./gemini";
import {
  callWithGeminiRetry,
  deduplicateModels,
  isRetryableGeminiError,
} from "./geminiRetry";

export type LLMProvider = "groq" | "gemini";
export type LLMTask = "eval" | "plan";

const GROQ_CHAT_COMPLETIONS_URL =
  "https://api.groq.com/openai/v1/chat/completions";

export const DEFAULT_GROQ_MODEL = "openai/gpt-oss-120b";
export const DEFAULT_GROQ_EVAL_MODEL = "openai/gpt-oss-20b";

export interface ToolParameterProperty {
  type: "string" | "integer" | "number" | "boolean" | "array";
  description?: string;
  items?: { type: "string" | "integer" | "number" | "boolean" };
}

export interface RouterToolDefinition {
  name: string;
  description: string;
  parameters: {
    type: "object";
    properties: Record<string, ToolParameterProperty>;
    required?: string[];
  };
}

export interface StructuredJsonParams<T> {
  systemPrompt: string;
  userPrompt: string;
  schema: z.ZodType<T>;
  task: LLMTask;
  maxAttemptsPerModel?: number;
  sleep?: (ms: number) => Promise<void>;
  fetchFn?: typeof fetch;
  generateContent?: GenerateContentFn;
}

export interface StructuredJsonResult<T> {
  data: T;
  provider: LLMProvider;
  model: string;
  inputTokens: number;
  outputTokens: number;
}

export interface ToolLoopParams {
  systemPrompt: string;
  userPrompt: string;
  tools: RouterToolDefinition[];
  executeTool: (
    name: string,
    args: Record<string, unknown>,
  ) => Promise<Record<string, unknown>>;
  maxTurns?: number;
  sleep?: (ms: number) => Promise<void>;
  fetchFn?: typeof fetch;
  generateContent?: GenerateContentFn;
}

export interface ToolLoopResult {
  finalText: string;
  toolTrace: AgentToolTraceEntry[];
  provider: LLMProvider;
  model: string;
  inputTokens: number;
  outputTokens: number;
}

interface GroqToolCall {
  id: string;
  type: "function";
  function: {
    name: string;
    arguments: string;
  };
}

interface GroqChatResponse {
  choices?: Array<{
    message?: {
      role?: string;
      content?: string | null;
      tool_calls?: GroqToolCall[];
    };
  }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
  };
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseProviderOrder(): LLMProvider[] {
  const raw = process.env.LLM_PROVIDER_ORDER?.trim() || "groq,gemini";
  const seen = new Set<LLMProvider>();
  const ordered: LLMProvider[] = [];

  for (const part of raw.split(",")) {
    const normalized = part.trim().toLowerCase();
    if (
      (normalized === "groq" || normalized === "gemini") &&
      !seen.has(normalized)
    ) {
      seen.add(normalized);
      ordered.push(normalized);
    }
  }

  return ordered.length > 0 ? ordered : ["groq", "gemini"];
}

function isGroqReasoningModel(model: string): boolean {
  const lower = model.toLowerCase();
  return (
    lower.includes("gpt-oss") ||
    lower.includes("qwen3") ||
    lower.includes("deepseek-r1")
  );
}

function getGroqModels(task: LLMTask): string[] {
  if (task === "plan") {
    return deduplicateModels([
      process.env.GROQ_MODEL?.trim() || DEFAULT_GROQ_MODEL,
      process.env.GROQ_EVAL_MODEL?.trim() || DEFAULT_GROQ_EVAL_MODEL,
    ]);
  }
  return deduplicateModels([
    process.env.GROQ_EVAL_MODEL?.trim() || DEFAULT_GROQ_EVAL_MODEL,
    "qwen/qwen3.8-27b",
    "llama-3.1-8b-instant",
  ]);
}

function getGeminiModels(task: LLMTask): string[] {
  if (task === "plan") {
    return deduplicateModels([
      getGeminiModel(),
      getGeminiFallbackModel(),
      "gemini-3.5-flash-lite",
    ]);
  }
  return deduplicateModels([
    getGeminiEvalModel(),
    getGeminiFallbackModel(),
    "gemini-3.1-flash-lite",
  ]);
}

function stripReasoningAndCodeFence(rawText: string): string {
  const withoutThink = rawText.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
  const match = withoutThink.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return match ? match[1].trim() : withoutThink;
}

function ensureJsonKeyword(text: string): string {
  return /\bjson\b/i.test(text) ? text : `${text}\n\nRespond with valid JSON.`;
}

function isRetryableProviderError(err: unknown): boolean {
  if (isRetryableGeminiError(err)) {
    return true;
  }
  if (err instanceof TypeError) {
    return true;
  }
  if (err instanceof Error) {
    const lower = err.message.toLowerCase();
    return (
      lower.includes("fetch failed") ||
      lower.includes("econnreset") ||
      lower.includes("etimedout") ||
      lower.includes("rate limit")
    );
  }
  return false;
}

function toGeminiSchemaType(type: ToolParameterProperty["type"]): Type {
  switch (type) {
    case "integer":
      return Type.INTEGER;
    case "number":
      return Type.NUMBER;
    case "boolean":
      return Type.BOOLEAN;
    case "array":
      return Type.ARRAY;
    default:
      return Type.STRING;
  }
}

function toGeminiFunctionDeclarations(
  tools: RouterToolDefinition[],
): FunctionDeclaration[] {
  return tools.map((tool) => ({
    name: tool.name,
    description: tool.description,
    parameters: {
      type: Type.OBJECT,
      properties: Object.fromEntries(
        Object.entries(tool.parameters.properties).map(([key, prop]) => [
          key,
          {
            type: toGeminiSchemaType(prop.type),
            ...(prop.description ? { description: prop.description } : {}),
            ...(prop.items
              ? { items: { type: toGeminiSchemaType(prop.items.type) } }
              : {}),
          },
        ]),
      ),
      ...(tool.parameters.required
        ? { required: tool.parameters.required }
        : {}),
    },
  }));
}

export function estimateProviderCostUsd(
  provider: LLMProvider,
  model: string,
  inputTokens: number,
  outputTokens: number,
): number {
  if (provider === "gemini") {
    return estimateGeminiCostUsd(model, inputTokens, outputTokens);
  }
  const lower = model.toLowerCase();
  const isSmall = lower.includes("8b") || lower.includes("20b");
  const inputRatePerMillion = isSmall ? 0.05 : 0.15;
  const outputRatePerMillion = isSmall ? 0.08 : 0.6;
  const raw =
    (inputTokens * inputRatePerMillion + outputTokens * outputRatePerMillion) /
    1_000_000;
  return Number(raw.toFixed(6));
}

async function callGroqChat(params: {
  apiKey: string;
  model: string;
  messages: Array<Record<string, unknown>>;
  tools?: Array<Record<string, unknown>>;
  jsonMode?: boolean;
  fetchFn: typeof fetch;
}): Promise<GroqChatResponse> {
  const body: Record<string, unknown> = {
    model: params.model,
    messages: params.messages,
  };

  if (isGroqReasoningModel(params.model)) {
    body.reasoning_format = "hidden";
  }

  if (params.tools && params.tools.length > 0) {
    body.tools = params.tools;
    body.tool_choice = "auto";
  }

  if (params.jsonMode) {
    body.response_format = { type: "json_object" };
  }

  const response = await params.fetchFn(GROQ_CHAT_COMPLETIONS_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${params.apiKey}`,
    },
    body: JSON.stringify(body),
  });

  if (!response.ok) {
    const errorText = await response.text().catch(() => "");
    const err = new Error(
      `Groq API error (${response.status}) on ${params.model}: ${errorText || response.statusText}`,
    ) as Error & { status?: number };
    err.status = response.status;
    throw err;
  }

  return (await response.json()) as GroqChatResponse;
}

/**
 * Generates and validates structured JSON across configured LLM providers
 * (Groq and Gemini) with automatic retry and cross-provider failover.
 */
export async function generateStructuredJson<T>(
  params: StructuredJsonParams<T>,
): Promise<StructuredJsonResult<T>> {
  const providers = parseProviderOrder();
  const fetchFn = params.fetchFn ?? fetch;
  const sleep = params.sleep ?? defaultSleep;
  const maxAttemptsPerModel = params.maxAttemptsPerModel ?? 2;

  const groqKey = process.env.GROQ_API_KEY?.trim();
  const geminiKey = process.env.GEMINI_API_KEY?.trim();

  const availableProviders = providers.filter((provider) => {
    if (provider === "groq") return Boolean(groqKey || params.fetchFn);
    return Boolean(geminiKey || params.generateContent);
  });

  if (availableProviders.length === 0) {
    throw new AgentConfigError(
      "No LLM provider configured; set GROQ_API_KEY and/or GEMINI_API_KEY",
    );
  }

  let lastError: unknown;

  for (const provider of availableProviders) {
    try {
      if (provider === "groq") {
        const models = getGroqModels(params.task);
        let modelUsed = models[0];
        const sysPrompt = ensureJsonKeyword(params.systemPrompt);

        const rawResponse = await callWithGeminiRetry(
          async (model) => {
            modelUsed = model;
            return callGroqChat({
              apiKey: groqKey ?? "",
              model,
              messages: [
                { role: "system", content: sysPrompt },
                { role: "user", content: params.userPrompt },
              ],
              jsonMode: true,
              fetchFn,
            });
          },
          { models, maxAttemptsPerModel, sleep },
        );

        const content = rawResponse.choices?.[0]?.message?.content ?? "{}";
        const parsedJson: unknown = JSON.parse(
          stripReasoningAndCodeFence(content),
        );
        const validated = params.schema.parse(parsedJson);

        return {
          data: validated,
          provider: "groq",
          model: modelUsed,
          inputTokens: rawResponse.usage?.prompt_tokens ?? 0,
          outputTokens: rawResponse.usage?.completion_tokens ?? 0,
        };
      }

      // Gemini provider
      const models = getGeminiModels(params.task);
      const generateContent: GenerateContentFn =
        params.generateContent ??
        ((req) => createGeminiClient().models.generateContent(req));

      let modelUsed = models[0];
      const response = await callWithGeminiRetry(
        async (model) => {
          modelUsed = model;
          return generateContent({
            model,
            contents: [{ role: "user", parts: [{ text: params.userPrompt }] }],
            config: {
              systemInstruction: params.systemPrompt,
              responseMimeType: "application/json",
            },
          });
        },
        { models, maxAttemptsPerModel, sleep },
      );

      const parsedJson: unknown = JSON.parse(
        stripReasoningAndCodeFence(response.text ?? "{}"),
      );
      const validated = params.schema.parse(parsedJson);

      return {
        data: validated,
        provider: "gemini",
        model: modelUsed,
        inputTokens: response.usageMetadata?.promptTokenCount ?? 0,
        outputTokens: response.usageMetadata?.candidatesTokenCount ?? 0,
      };
    } catch (err) {
      lastError = err;
      logger.warn(
        {
          provider,
          err: err instanceof Error ? err.message : String(err),
        },
        "LLM provider failed in generateStructuredJson; trying next provider if available",
      );
      if (!isRetryableProviderError(err) && availableProviders.length === 1) {
        throw err;
      }
    }
  }

  throw lastError;
}

/**
 * Runs a multi-turn tool-calling loop against Groq (OpenAI-compatible tool_calls)
 * with automatic failover to Gemini (@google/genai functionDeclarations).
 */
export async function runToolLoopWithFallback(
  params: ToolLoopParams,
): Promise<ToolLoopResult> {
  const providers = parseProviderOrder();
  const maxTurns = params.maxTurns ?? 5;
  const fetchFn = params.fetchFn ?? fetch;
  const sleep = params.sleep ?? defaultSleep;

  const groqKey = process.env.GROQ_API_KEY?.trim();
  const geminiKey = process.env.GEMINI_API_KEY?.trim();

  const availableProviders = providers.filter((provider) => {
    if (provider === "groq") return Boolean(groqKey || params.fetchFn);
    return Boolean(geminiKey || params.generateContent);
  });

  if (availableProviders.length === 0) {
    throw new AgentConfigError(
      "No LLM provider configured; set GROQ_API_KEY and/or GEMINI_API_KEY",
    );
  }

  let lastError: unknown;

  for (const provider of availableProviders) {
    try {
      if (provider === "groq") {
        const models = getGroqModels("plan");
        const openAiTools = params.tools.map((tool) => ({
          type: "function",
          function: {
            name: tool.name,
            description: tool.description,
            parameters: tool.parameters,
          },
        }));

        const messages: Array<Record<string, unknown>> = [
          { role: "system", content: ensureJsonKeyword(params.systemPrompt) },
          { role: "user", content: params.userPrompt },
        ];

        const toolTrace: AgentToolTraceEntry[] = [];
        let inputTokens = 0;
        let outputTokens = 0;
        let activeModel = models[0];
        let finalText = "";

        for (let turn = 0; turn < maxTurns; turn += 1) {
          const response = await callWithGeminiRetry(
            async (candidateModel) => {
              activeModel = candidateModel;
              return callGroqChat({
                apiKey: groqKey ?? "",
                model: candidateModel,
                messages,
                tools: openAiTools,
                fetchFn,
              });
            },
            { models, maxAttemptsPerModel: 2, sleep },
          );

          inputTokens += response.usage?.prompt_tokens ?? 0;
          outputTokens += response.usage?.completion_tokens ?? 0;

          const message = response.choices?.[0]?.message;
          const toolCalls = message?.tool_calls ?? [];

          if (toolCalls.length > 0) {
            messages.push({
              role: "assistant",
              content: message?.content ?? null,
              tool_calls: toolCalls,
            });

            for (const tc of toolCalls) {
              const fnName = tc.function.name;
              let fnArgs: Record<string, unknown> = {};
              try {
                fnArgs = JSON.parse(tc.function.arguments || "{}") as Record<
                  string,
                  unknown
                >;
              } catch {
                fnArgs = {};
              }

              const started = Date.now();
              const output = await params.executeTool(fnName, fnArgs);
              toolTrace.push({
                toolName: fnName,
                args: fnArgs,
                result: output,
                durationMs: Date.now() - started,
              });

              messages.push({
                role: "tool",
                tool_call_id: tc.id,
                content: JSON.stringify(output),
              });
            }
            continue;
          }

          finalText = stripReasoningAndCodeFence(message?.content ?? "");
          break;
        }

        if (!finalText.trim()) {
          messages.push({
            role: "user",
            content:
              "Return the final campaign draft JSON object now matching all required fields.",
          });

          const summary = await callWithGeminiRetry(
            async (candidateModel) => {
              activeModel = candidateModel;
              return callGroqChat({
                apiKey: groqKey ?? "",
                model: candidateModel,
                messages,
                jsonMode: true,
                fetchFn,
              });
            },
            { models, maxAttemptsPerModel: 2, sleep },
          );
          inputTokens += summary.usage?.prompt_tokens ?? 0;
          outputTokens += summary.usage?.completion_tokens ?? 0;
          finalText = stripReasoningAndCodeFence(
            summary.choices?.[0]?.message?.content ?? "",
          );
        }

        return {
          finalText,
          toolTrace,
          provider: "groq",
          model: activeModel,
          inputTokens,
          outputTokens,
        };
      }

      // Gemini provider
      const models = getGeminiModels("plan");
      const generateContent: GenerateContentFn =
        params.generateContent ??
        ((req) => createGeminiClient().models.generateContent(req));

      const functionDeclarations = toGeminiFunctionDeclarations(params.tools);
      const contents: Content[] = [
        { role: "user", parts: [{ text: params.userPrompt }] },
      ];

      const toolTrace: AgentToolTraceEntry[] = [];
      let inputTokens = 0;
      let outputTokens = 0;
      let activeModel = models[0];
      let finalText = "";

      for (let turn = 0; turn < maxTurns; turn += 1) {
        const response = await callWithGeminiRetry(
          async (candidateModel) => {
            activeModel = candidateModel;
            return generateContent({
              model: candidateModel,
              contents,
              config: {
                systemInstruction: params.systemPrompt,
                tools: [{ functionDeclarations }],
              },
            });
          },
          { models, maxAttemptsPerModel: 2, sleep },
        );

        inputTokens += response.usageMetadata?.promptTokenCount ?? 0;
        outputTokens += response.usageMetadata?.candidatesTokenCount ?? 0;

        const functionCalls = response.functionCalls;
        if (functionCalls && functionCalls.length > 0) {
          const modelContent = response.candidates?.[0]?.content ?? {
            role: "model",
            parts: functionCalls.map((fc) => ({ functionCall: fc })),
          };
          contents.push(modelContent);

          const functionResponses = [];
          for (const fc of functionCalls) {
            const fnName = fc.name ?? "unknown";
            const fnArgs = (fc.args ?? {}) as Record<string, unknown>;
            const started = Date.now();
            const output = await params.executeTool(fnName, fnArgs);
            toolTrace.push({
              toolName: fnName,
              args: fnArgs,
              result: output,
              durationMs: Date.now() - started,
            });
            functionResponses.push({
              functionResponse: {
                id: fc.id,
                name: fnName,
                response: { output },
              },
            });
          }

          contents.push({
            role: "user",
            parts: functionResponses,
          });
          continue;
        }

        finalText = stripReasoningAndCodeFence(response.text ?? "");
        break;
      }

      if (!finalText.trim()) {
        const summaryResponse = await callWithGeminiRetry(
          async (candidateModel) => {
            activeModel = candidateModel;
            return generateContent({
              model: candidateModel,
              contents: [
                ...contents,
                {
                  role: "user",
                  parts: [
                    {
                      text: "Return the final campaign draft JSON object now matching all required fields.",
                    },
                  ],
                },
              ],
              config: {
                systemInstruction: params.systemPrompt,
                responseMimeType: "application/json",
              },
            });
          },
          { models, maxAttemptsPerModel: 2, sleep },
        );

        inputTokens += summaryResponse.usageMetadata?.promptTokenCount ?? 0;
        outputTokens += summaryResponse.usageMetadata?.candidatesTokenCount ?? 0;
        finalText = stripReasoningAndCodeFence(summaryResponse.text ?? "");
      }

      return {
        finalText,
        toolTrace,
        provider: "gemini",
        model: activeModel,
        inputTokens,
        outputTokens,
      };
    } catch (err) {
      lastError = err;
      logger.warn(
        {
          provider,
          err: err instanceof Error ? err.message : String(err),
        },
        "LLM provider failed in runToolLoopWithFallback; failing over to next provider if available",
      );
      if (!isRetryableProviderError(err) && availableProviders.length === 1) {
        throw err;
      }
    }
  }

  throw lastError;
}
