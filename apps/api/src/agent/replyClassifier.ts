import { Type } from "@google/genai";
import {
  ReplyTriageResultSchema,
  type ReplyTriageResult,
} from "@relayops/shared";
import {
  createGeminiClient,
  estimateGeminiCostUsd,
  getGeminiEvalModel,
  getGeminiFallbackModel,
  type GenerateContentFn,
} from "./gemini";
import { callWithGeminiRetry } from "./geminiRetry";

const CONFIDENCE_GATE_THRESHOLD = 0.75;

const REPLY_TRIAGE_RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    label: {
      type: Type.STRING,
      enum: [
        "interested",
        "not_interested",
        "out_of_office",
        "unsubscribe",
        "wrong_person",
      ],
    },
    confidence: { type: Type.NUMBER },
    recommendedAction: {
      type: Type.STRING,
      enum: [
        "notify_slack_and_pause",
        "pause_sequence",
        "reschedule_later",
        "suppress_permanently",
        "human_review",
      ],
    },
    reasoning: { type: Type.STRING },
  },
  required: ["label", "confidence", "recommendedAction", "reasoning"],
};

const SYSTEM_INSTRUCTION = `You are a B2B email reply triage classifier.
Classify each reply into one exact label and recommendedAction:
- interested -> notify_slack_and_pause (asks for pricing, demo, call, more info, or expresses clear interest)
- not_interested -> pause_sequence (polite brush-off, "not a priority", "already have a vendor", "no thanks")
- out_of_office -> reschedule_later (OOO auto-responder, parental leave, vacation, return date)
- unsubscribe -> suppress_permanently (explicit opt-out, "remove me", "stop emailing", GDPR/CAN-SPAM deletion request)
- wrong_person -> human_review (no longer at company, "reach out to X instead", "not my department", forwarded/referring colleague)

Return confidence between 0.0 and 1.0 and a concise 1-sentence reasoning.`;

export interface ClassifyReplyOutput {
  result: ReplyTriageResult;
  model: string;
  inputTokens: number;
  outputTokens: number;
  estimatedCostUsd: number;
}

export async function classifyReply(
  input: { replyText: string; senderEmail?: string },
  deps: { generateContent?: GenerateContentFn; sleep?: (ms: number) => Promise<void> } = {},
): Promise<ClassifyReplyOutput> {
  const models = [
    getGeminiEvalModel(),
    getGeminiFallbackModel(),
    "gemini-3.1-flash-lite",
  ];
  const generateContent: GenerateContentFn =
    deps.generateContent ??
    ((req) => createGeminiClient().models.generateContent(req));

  const userPrompt = input.senderEmail
    ? `Sender: ${input.senderEmail}\nReply:\n${input.replyText}`
    : `Reply:\n${input.replyText}`;

  let modelUsed = models[0];
  const response = await callWithGeminiRetry(
    async (model) => {
      modelUsed = model;
      return generateContent({
        model,
        contents: [{ role: "user", parts: [{ text: userPrompt }] }],
        config: {
          systemInstruction: SYSTEM_INSTRUCTION,
          responseMimeType: "application/json",
          responseSchema: REPLY_TRIAGE_RESPONSE_SCHEMA,
        },
      });
    },
    { models, sleep: deps.sleep },
  );

  const inputTokens = response.usageMetadata?.promptTokenCount ?? 0;
  const outputTokens = response.usageMetadata?.candidatesTokenCount ?? 0;
  const estimatedCostUsd = estimateGeminiCostUsd(
    modelUsed,
    inputTokens,
    outputTokens,
  );

  const rawJson = JSON.parse(response.text ?? "{}") as unknown;
  const validated = ReplyTriageResultSchema.parse(rawJson);

  // Confidence gate: force human_review below 0.75
  const finalResult: ReplyTriageResult =
    validated.confidence < CONFIDENCE_GATE_THRESHOLD
      ? { ...validated, recommendedAction: "human_review" }
      : validated;

  return {
    result: finalResult,
    model: modelUsed,
    inputTokens,
    outputTokens,
    estimatedCostUsd,
  };
}
