import fs from "node:fs/promises";
import { isLane } from "./config.js";
import { clamp, sanitizePromptPreview, tokenizePrompt, jaccardSimilarity } from "./text.js";
import type {
  LearnedRouterModelExample,
  LearnedRouterModelFile,
  LearnedRouterResult,
  RouteDecision,
  RouterConfig,
} from "./types.js";

export function emptyLearnedRouterModel(auditPath = ""): LearnedRouterModelFile {
  return {
    version: 1,
    builtAt: "",
    sourceAudit: auditPath,
    examples: [],
  };
}

export async function buildLearnedRouterModel(
  auditPath: string,
  cfg: RouterConfig,
  limit = 800,
): Promise<LearnedRouterModelFile> {
  const model = emptyLearnedRouterModel(auditPath);
  try {
    const raw = await fs.readFile(auditPath, "utf8");
    const lines = raw
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean)
      .slice(-limit);
    const examples: LearnedRouterModelExample[] = [];
    for (const line of lines) {
      let parsed: Record<string, unknown>;
      try {
        parsed = JSON.parse(line) as Record<string, unknown>;
      } catch {
        continue;
      }
      if (parsed.type !== "route_decision" || !isLane(parsed.lane)) {
        continue;
      }
      if (
        cfg.learnedRouter.ignoreBudgetAdjusted &&
        (parsed.budgetReason === "daily_usd" ||
          parsed.budgetReason === "session_usd" ||
          parsed.budgetReason === "daily_high_lane" ||
          parsed.budgetReason === "session_high_lane")
      ) {
        continue;
      }
      const promptPreview = typeof parsed.promptPreview === "string" ? sanitizePromptPreview(parsed.promptPreview) : "";
      const tokens = tokenizePrompt(promptPreview);
      if (!promptPreview || tokens.length === 0) {
        continue;
      }
      let weight = 1;
      if (parsed.source === "remote") {
        weight += 0.2;
      }
      if (parsed.feedbackSignal === "retry" || parsed.feedbackSignal === "deepen") {
        weight += 0.1;
      }
      examples.push({
        promptPreview,
        lane: parsed.lane,
        weight,
        tokens,
      });
    }
    model.examples = examples.slice(-cfg.learnedRouter.maxExamples);
    model.builtAt = new Date().toISOString();
    return model;
  } catch {
    return model;
  }
}

export function shouldUseLearnedRouter(cfg: RouterConfig, decision: Omit<RouteDecision, "stickyApplied">): boolean {
  if (!cfg.learnedRouter.enabled) {
    return false;
  }
  if (decision.source !== "local" || decision.reason.startsWith("force:")) {
    return false;
  }
  return decision.confidence >= cfg.learnedRouter.minConfidence && decision.confidence <= cfg.learnedRouter.maxConfidence;
}

export function applyLearnedRouterModel(
  cfg: RouterConfig,
  prompt: string,
  decision: Omit<RouteDecision, "stickyApplied">,
  model: LearnedRouterModelFile,
  modelPath: string,
): LearnedRouterResult {
  const base: LearnedRouterResult = {
    attempted: false,
    applied: false,
    decision,
    neighbors: [],
    modelPath,
  };
  if (!shouldUseLearnedRouter(cfg, decision)) {
    return base;
  }
  if (model.examples.length === 0) {
    return { ...base, attempted: true, error: "empty_model" };
  }
  const tokens = tokenizePrompt(prompt);
  if (tokens.length === 0) {
    return { ...base, attempted: true, error: "empty_prompt" };
  }
  const scored = model.examples
    .map((example) => ({
      lane: example.lane,
      similarity: jaccardSimilarity(tokens, example.tokens),
      weight: example.weight,
    }))
    .filter((entry) => entry.similarity >= cfg.learnedRouter.minSimilarity)
    .sort((a, b) => b.similarity - a.similarity)
    .slice(0, cfg.learnedRouter.k);

  if (scored.length === 0) {
    return { ...base, attempted: true, error: "no_neighbors" };
  }
  const scores = { low: 0, medium: 0, high: 0 };
  for (const item of scored) {
    scores[item.lane] += item.similarity * item.weight;
  }
  const predictedLane = (["low", "medium", "high"] as const).sort((a, b) => scores[b] - scores[a])[0];
  const topSimilarity = scored[0]?.similarity ?? 0;
  const applied = predictedLane !== decision.lane && scores[predictedLane] > 0;
  return {
    attempted: true,
    applied,
    predictedLane,
    topSimilarity: Number(topSimilarity.toFixed(4)),
    neighbors: scored.map((item) => ({
      lane: item.lane,
      similarity: Number(item.similarity.toFixed(4)),
    })),
    modelPath,
    decision: applied
      ? {
          ...decision,
          lane: predictedLane,
          confidence: Math.max(decision.confidence, clamp(scores[predictedLane], 0, 0.9)),
          reason: `${decision.reason}|learned:${predictedLane}`,
        }
      : decision,
  };
}
