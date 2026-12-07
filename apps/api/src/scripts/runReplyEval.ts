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
  let correctCount = 0;
  let totalInputTokens = 0;
  let totalOutputTokens = 0;
  let totalLatencyMs = 0;
  let totalCostUsd = 0;
  let modelUsed = "";

  for (let i = 0; i < dataset.length; i += 1) {
    const item = dataset[i];
    const started = Date.now();
    const output = await classifyReply({ replyText: item.replyText });
    const latencyMs = Date.now() - started;

    modelUsed = output.model;
    totalLatencyMs += latencyMs;
    totalInputTokens += output.inputTokens;
    totalOutputTokens += output.outputTokens;
    totalCostUsd += output.estimatedCostUsd;

    perClassTotals[item.expectedLabel].total += 1;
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

    if (i < dataset.length - 1) {
      await sleep(300);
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

  const report = {
    timestamp: new Date().toISOString(),
    model: modelUsed,
    totalCases,
    correctCount,
    accuracy: Number(accuracy.toFixed(4)),
    minAccuracyThreshold: minAccuracy,
    passed: accuracy >= minAccuracy,
    perClass: perClassSummary,
    misclassified,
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
  console.log(`Model:            ${report.model}`);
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
