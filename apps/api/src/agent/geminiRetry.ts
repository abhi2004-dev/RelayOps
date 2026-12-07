import { logger } from "../lib/logger";

const RETRYABLE_STATUS_CODES = new Set([429, 500, 502, 503, 504]);
const RETRYABLE_MESSAGE_PATTERNS = [
  "unavailable",
  "resource_exhausted",
  "high demand",
  "overloaded",
];
const BASE_BACKOFF_MS = [1500, 3500];

export interface GeminiRetryOptions {
  models: string[];
  maxAttemptsPerModel?: number;
  sleep?: (ms: number) => Promise<void>;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function extractNumericCode(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === "string" && /^\d{3}$/.test(value.trim())) {
    return Number.parseInt(value.trim(), 10);
  }
  return undefined;
}

export function isRetryableGeminiError(err: unknown): boolean {
  if (!err || typeof err !== "object") {
    return false;
  }

  const record = err as Record<string, unknown>;
  const nestedError =
    record.error && typeof record.error === "object"
      ? (record.error as Record<string, unknown>)
      : undefined;
  const cause =
    record.cause && typeof record.cause === "object"
      ? (record.cause as Record<string, unknown>)
      : undefined;

  const candidateCodes = [
    extractNumericCode(record.status),
    extractNumericCode(record.statusCode),
    extractNumericCode(record.code),
    extractNumericCode(nestedError?.code),
    extractNumericCode(nestedError?.status),
    extractNumericCode(cause?.status),
    extractNumericCode(cause?.code),
  ];

  if (
    candidateCodes.some(
      (code) => code !== undefined && RETRYABLE_STATUS_CODES.has(code),
    )
  ) {
    return true;
  }

  const message = String(
    record.message ?? nestedError?.message ?? "",
  ).toLowerCase();

  return RETRYABLE_MESSAGE_PATTERNS.some((pattern) =>
    message.includes(pattern),
  );
}

export function deduplicateModels(models: string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];

  for (const raw of models) {
    const model = raw.trim();
    if (!model || seen.has(model)) continue;
    seen.add(model);
    result.push(model);
  }

  return result;
}

/**
 * Executes a Gemini operation across an ordered list of models, retrying
 * transient 429/5xx/overload errors with exponential backoff + jitter before
 * failing over to the next model in the chain.
 */
export async function callWithGeminiRetry<T>(
  fn: (model: string) => Promise<T>,
  options: GeminiRetryOptions,
): Promise<T> {
  const models = deduplicateModels(options.models);
  if (models.length === 0) {
    throw new Error("callWithGeminiRetry requires at least one model name");
  }

  const maxAttemptsPerModel = Math.max(1, options.maxAttemptsPerModel ?? 2);
  const sleep = options.sleep ?? defaultSleep;
  let lastError: unknown;

  for (let modelIdx = 0; modelIdx < models.length; modelIdx += 1) {
    const model = models[modelIdx];

    for (let attempt = 1; attempt <= maxAttemptsPerModel; attempt += 1) {
      try {
        return await fn(model);
      } catch (err) {
        lastError = err;
        if (!isRetryableGeminiError(err)) {
          throw err;
        }

        const errMessage = err instanceof Error ? err.message : String(err);

        if (attempt < maxAttemptsPerModel) {
          const baseMs =
            BASE_BACKOFF_MS[attempt - 1] ??
            BASE_BACKOFF_MS[BASE_BACKOFF_MS.length - 1];
          const jitterMs = Math.floor(Math.random() * 501);
          const delayMs = baseMs + jitterMs;

          logger.warn(
            {
              model,
              attempt,
              maxAttemptsPerModel,
              delayMs,
              err: errMessage,
            },
            "Transient Gemini error; retrying same model",
          );

          await sleep(delayMs);
          continue;
        }

        const nextModel = models[modelIdx + 1];
        if (nextModel) {
          logger.warn(
            {
              failedModel: model,
              nextModel,
              attempts: maxAttemptsPerModel,
              err: errMessage,
            },
            "Gemini model exhausted retries; failing over to next model",
          );
        }
      }
    }
  }

  throw lastError;
}
