import {
  ReplyTriageResultSchema,
  type ReplyTriageResult,
} from "@relayops/shared";
import type { GenerateContentFn } from "./gemini";
import {
  estimateProviderCostUsd,
  generateStructuredJson,
  type LLMProvider,
} from "./llmRouter";

const CONFIDENCE_GATE_THRESHOLD = 0.75;

const SYSTEM_INSTRUCTION = `You are a B2B email reply triage classifier.
Classify each reply into one exact label and recommendedAction:
- interested -> notify_slack_and_pause (asks for pricing, demo, call, more info, or expresses clear interest)
- not_interested -> pause_sequence (polite brush-off, "not a priority", "already have a vendor", "no thanks")
- out_of_office -> reschedule_later (OOO auto-responder, parental leave, vacation, return date)
- unsubscribe -> suppress_permanently (explicit opt-out, "remove me", "stop emailing", GDPR/CAN-SPAM deletion request)
- wrong_person -> human_review (no longer at company, "reach out to X instead", "not my department", forwarded/referring colleague)

Respond ONLY with a valid JSON object matching this exact schema:
{
  "label": "interested" | "not_interested" | "out_of_office" | "unsubscribe" | "wrong_person",
  "confidence": number (0.0 to 1.0),
  "recommendedAction": "notify_slack_and_pause" | "pause_sequence" | "reschedule_later" | "suppress_permanently" | "human_review",
  "reasoning": string (concise 1-sentence explanation)
}`;

export interface ClassifyReplyOutput {
  result: ReplyTriageResult;
  provider: LLMProvider;
  model: string;
  inputTokens: number;
  outputTokens: number;
  estimatedCostUsd: number;
}

export async function classifyReply(
  input: { replyText: string; senderEmail?: string },
  deps: {
    generateContent?: GenerateContentFn;
    fetchFn?: typeof fetch;
    sleep?: (ms: number) => Promise<void>;
  } = {},
): Promise<ClassifyReplyOutput> {
  const userPrompt = input.senderEmail
    ? `Sender: ${input.senderEmail}\nReply:\n${input.replyText}`
    : `Reply:\n${input.replyText}`;

  const routed = await generateStructuredJson({
    systemPrompt: SYSTEM_INSTRUCTION,
    userPrompt,
    schema: ReplyTriageResultSchema,
    task: "eval",
    fetchFn: deps.fetchFn,
    generateContent: deps.generateContent,
    sleep: deps.sleep,
  });

  const estimatedCostUsd = estimateProviderCostUsd(
    routed.provider,
    routed.model,
    routed.inputTokens,
    routed.outputTokens,
  );

  // Confidence gate: force human_review below 0.75
  const finalResult: ReplyTriageResult =
    routed.data.confidence < CONFIDENCE_GATE_THRESHOLD
      ? { ...routed.data, recommendedAction: "human_review" }
      : routed.data;

  return {
    result: finalResult,
    provider: routed.provider,
    model: `${routed.provider}:${routed.model}`,
    inputTokens: routed.inputTokens,
    outputTokens: routed.outputTokens,
    estimatedCostUsd,
  };
}
