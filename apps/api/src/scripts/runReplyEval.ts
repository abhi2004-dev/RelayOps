import fs from "node:fs";
import path from "node:path";
import type { ReplyTriageLabel } from "@relayops/shared";
import { classifyReply } from "../agent/replyClassifier";
import { loadEnv } from "../lib/env";

loadEnv();

interface EvalCase {
  id: string;
  expectedLabel: ReplyTriageLabel;
  replyText: string;
  notes?: string;
}

interface MisclassifiedCase {
  id: string;
  expected: ReplyTriageLabel;
  predicted: ReplyTriageLabel;
  confidence: number;
  replyText: string;
}

interface EvalCaseError {
  id: string;
  expected: ReplyTriageLabel;
  error: string;
  replyText: string;
}

const LABELS: ReplyTriageLabel[] = [
  "interested",
  "not_interested",
  "out_of_office",
  "unsubscribe",
  "wrong_person",
];

function resolveRepoRoot(): string {
  const candidates = [
    path.resolve(__dirname, "../../../.."),
    process.cwd(),
    path.resolve(process.cwd(), "../.."),
  ];

  for (const candidate of candidates) {
    if (fs.existsSync(path.join(candidate, "evals", "replies.json"))) {
      return candidate;
    }
  }

  throw new Error("Could not locate evals/replies.json relative to repo root");
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function main(): Promise<void> {
  const repoRoot = resolveRepoRoot();
  const datasetPath = path.join(repoRoot, "evals", "replies.json");
  const reportPath = path.join(repoRoot, "evals", "latest-report.json");

  const dataset = JSON.parse(
    fs.readFileSync(datasetPath, "utf8"),
  ) as EvalCase[];

  const minAccuracy = Number(process.env.EVAL_MIN_ACCURACY || 0.85);
  const perClassTotals: Record<
    ReplyTriageLabel,
    { total: number; correct: number }
  > = {
    interested: { total: 0, correct: 0 },
    not_interested: { total: 0, correct: 0 },
    out_of_office: { total: 0, correct: 0 },
    unsubscribe: { total: 0, correct: 0 },
    wrong_person: { total: 0, correct: 0 },
  };

  const misclassified: MisclassifiedCase[] = [];
  const errors: EvalCaseError[] = [];
  const providerModelCounts: Record<string, number> = {};
  let correctCount = 0;
  let totalInputTokens = 0;
  let totalOutputTokens = 0;
  let totalLatencyMs = 0;
  let totalCostUsd = 0;
  let modelUsed = "";

  const providerOrder = (process.env.LLM_PROVIDER_ORDER || "groq,gemini")
    .split(",")
    .map((p) => p.trim().toLowerCase())
    .filter(Boolean);
  const usingGroqFreeTier =
    Boolean(process.env.GROQ_API_KEY?.trim()) &&
    providerOrder.includes("groq") &&
    (providerOrder[0] === "groq" || !process.env.GEMINI_API_KEY?.trim());
  const interCasePauseMs = usingGroqFreeTier ? 2200 : 500;

  for (let i = 0; i < dataset.length; i += 1) {
    const item = dataset[i];
    const started = Date.now();
    perClassTotals[item.expectedLabel].total += 1;

    try {
      const output = await classifyReply({ replyText: item.replyText });
      const latencyMs = Date.now() - started;

      modelUsed = output.model;
      providerModelCounts[output.model] =
        (providerModelCounts[output.model] ?? 0) + 1;
      totalLatencyMs += latencyMs;
      totalInputTokens += output.inputTokens;
      totalOutputTokens += output.outputTokens;
      totalCostUsd += output.estimatedCostUsd;

      if (output.result.label === item.expectedLabel) {
        correctCount += 1;
        perClassTotals[item.expectedLabel].correct += 1;
      } else {
        misclassified.push({
          id: item.id,
          expected: item.expectedLabel,
          predicted: output.result.label,
          confidence: output.result.confidence,
          replyText: item.replyText,
        });
      }
    } catch (err) {
      const latencyMs = Date.now() - started;
      totalLatencyMs += latencyMs;
      const errMessage = err instanceof Error ? err.message : String(err);
      errors.push({
        id: item.id,
        expected: item.expectedLabel,
        error: errMessage,
        replyText: item.replyText,
      });
      console.warn(`[eval] Case ${item.id} failed: ${errMessage}`);
    }

    if (i < dataset.length - 1) {
      await sleep(interCasePauseMs);
    }
  }

  const totalCases = dataset.length;
  const accuracy = totalCases > 0 ? correctCount / totalCases : 0;
  const avgLatencyMs =
    totalCases > 0 ? Math.round(totalLatencyMs / totalCases) : 0;

  const perClassSummary = Object.fromEntries(
    LABELS.map((label) => {
      const stats = perClassTotals[label];
      return [
        label,
        {
          correct: stats.correct,
          total: stats.total,
          accuracy:
            stats.total > 0 ? Number((stats.correct / stats.total).toFixed(4)) : 0,
        },
      ];
    }),
  );

  const primaryProviderModel =
    Object.entries(providerModelCounts).sort((a, b) => b[1] - a[1])[0]?.[0] ||
    modelUsed ||
    "unknown";

  const report = {
    timestamp: new Date().toISOString(),
    model: primaryProviderModel,
    providersUsed: providerModelCounts,
    interCasePauseMs,
    totalCases,
    correctCount,
    errorCount: errors.length,
    accuracy: Number(accuracy.toFixed(4)),
    minAccuracyThreshold: minAccuracy,
    passed: accuracy >= minAccuracy,
    perClass: perClassSummary,
    misclassified,
    errors,
    tokens: {
      input: totalInputTokens,
      output: totalOutputTokens,
      total: totalInputTokens + totalOutputTokens,
    },
    estimatedCostUsd: Number(totalCostUsd.toFixed(6)),
    avgLatencyMs,
  };

  fs.writeFileSync(reportPath, JSON.stringify(report, null, 2), "utf8");

  console.log("\n=== RelayOps Reply Triage Eval Report ===");
  console.log(`Provider / Model: ${report.model}`);
  console.log(`Providers Used:   ${JSON.stringify(providerModelCounts)}`);
  console.log(`Pacing Delay:     ${interCasePauseMs} ms`);
  console.log(
    `Overall Accuracy: ${(accuracy * 100).toFixed(1)}% (${correctCount}/${totalCases}) [min: ${(minAccuracy * 100).toFixed(1)}%]`,
  );
  console.log(
    `Tokens:           ${report.tokens.total} (in: ${totalInputTokens}, out: ${totalOutputTokens})`,
  );
  console.log(`Avg Latency:      ${avgLatencyMs} ms`);
  console.log("\nPer-Class Accuracy:");
  console.table(
    LABELS.map((label) => ({
      Label: label,
      Correct: perClassTotals[label].correct,
      Total: perClassTotals[label].total,
      Accuracy: `${(perClassSummary[label].accuracy * 100).toFixed(1)}%`,
    })),
  );

  if (misclassified.length > 0) {
    console.log("\nMisclassified Examples:");
    console.table(
      misclassified.map((m) => ({
        ID: m.id,
        Expected: m.expected,
        Predicted: m.predicted,
        Confidence: m.confidence,
        Snippet: m.replyText.slice(0, 64),
      })),
    );
  }

  console.log(`\nSaved JSON report to ${reportPath}`);

  if (accuracy < minAccuracy) {
    console.error(
      `Eval failed: accuracy ${(accuracy * 100).toFixed(1)}% is below threshold ${(minAccuracy * 100).toFixed(1)}%`,
    );
    process.exit(1);
  }
}

main().catch((err) => {
  console.error("Eval runner failed:", err);
  process.exit(1);
});
