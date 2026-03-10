import fs from "node:fs/promises";
import type {
  AuditQueryOptions,
  AuditQuerySummary,
  CalibrationSummary,
  EvalSummary,
  FeedbackSignalType,
  RouteCountersFile,
  RouteLane,
  RoutePolicy,
  RouterConfig,
} from "./types.js";
import { isLane, isPolicy } from "./config.js";

function incrementCounter(bucket: Record<string, number>, key: string, amount = 1): void {
  const name = String(key || "").trim();
  if (!name) {
    return;
  }
  bucket[name] = (bucket[name] || 0) + amount;
}

function sortBucketEntries(bucket: Record<string, number>): Array<[string, number]> {
  return Object.entries(bucket).sort((a, b) => {
    if (b[1] !== a[1]) {
      return b[1] - a[1];
    }
    return a[0].localeCompare(b[0]);
  });
}

export function formatBucket(bucket: Record<string, number>, maxEntries = Number.POSITIVE_INFINITY): string {
  const entries = sortBucketEntries(bucket).slice(0, maxEntries);
  return entries.length > 0 ? entries.map(([key, value]) => `${key}=${value}`).join(", ") : "(none)";
}

export function parseLimit(value: string, fallback: number): number {
  const parsed = Number.parseInt(String(value || ""), 10);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

async function listAuditPaths(auditPath: string, includeArchives: boolean): Promise<string[]> {
  const paths = [auditPath];
  if (!includeArchives) {
    return paths;
  }
  for (let index = 1; ; index += 1) {
    const candidate = `${auditPath}.${index}`;
    try {
      await fs.stat(candidate);
      paths.push(candidate);
    } catch {
      break;
    }
  }
  return paths;
}

async function readRecentAuditLines(auditPath: string, limit: number, includeArchives: boolean): Promise<{
  paths: string[];
  lines: string[];
}> {
  const paths = await listAuditPaths(auditPath, includeArchives);
  const allLines: string[] = [];
  for (const currentPath of paths) {
    try {
      const raw = await fs.readFile(currentPath, "utf8");
      allLines.push(
        ...raw
          .split("\n")
          .map((line) => line.trim())
          .filter(Boolean),
      );
    } catch {}
  }
  return {
    paths,
    lines: allLines.slice(-limit),
  };
}

function normalizeFilterValue(value: string): string {
  return String(value || "").trim().toLowerCase();
}

function formatAuditMatchLine(entry: Record<string, unknown>): string {
  const ts = typeof entry.ts === "string" ? entry.ts : "n/a";
  const type = typeof entry.type === "string" ? entry.type : "unknown";
  const sessionKey = typeof entry.sessionKey === "string" ? entry.sessionKey : "";
  const sessionId = typeof entry.sessionId === "string" ? entry.sessionId : "";
  const scope = sessionKey || sessionId ? ` session=${sessionKey || sessionId}` : "";

  if (type === "route_decision") {
    const lane = typeof entry.lane === "string" ? entry.lane : "";
    const policy = typeof entry.policy === "string" ? entry.policy : "";
    const provider = typeof entry.providerOverride === "string" ? entry.providerOverride : "";
    const model = typeof entry.modelOverride === "string" ? entry.modelOverride : "";
    const feedback = typeof entry.feedbackSignal === "string" ? ` feedback=${entry.feedbackSignal}` : "";
    const budget = typeof entry.budgetReason === "string" ? ` budget=${entry.budgetReason}` : "";
    const learned = typeof entry.learnedLane === "string" ? ` learned=${entry.learnedLane}` : "";
    const sticky = entry.stickyApplied === true ? " sticky" : "";
    const selectionFallback =
      entry.selectionFallback && typeof entry.selectionFallback === "object"
        ? (entry.selectionFallback as Record<string, unknown>)
        : null;
    const fallback =
      selectionFallback &&
      typeof selectionFallback.selectedLane === "string" &&
      typeof selectionFallback.selectedPolicy === "string" &&
      typeof selectionFallback.mode === "string"
        ? ` fallback=${selectionFallback.selectedLane}/${selectionFallback.selectedPolicy}:${selectionFallback.mode}`
        : "";
    const modelRef = provider && model ? ` model=${provider}/${model}` : model ? ` model=${model}` : "";
    return `[${ts}] ${type}${scope} lane=${lane} policy=${policy}${modelRef}${feedback}${budget}${learned}${fallback}${sticky}`;
  }

  if (type === "route_skipped") {
    const reason = typeof entry.reason === "string" ? entry.reason : "unknown";
    return `[${ts}] ${type}${scope} reason=${reason}`;
  }

  if (type === "feedback_signal") {
    const signal = typeof entry.signal === "string" ? entry.signal : "";
    const previousLane = typeof entry.previousLane === "string" ? entry.previousLane : "";
    const adjustedLane = typeof entry.adjustedLane === "string" ? entry.adjustedLane : "";
    return `[${ts}] ${type}${scope} signal=${signal} previousLane=${previousLane} adjustedLane=${adjustedLane}`;
  }

  if (type === "remote_judge") {
    const applied = entry.applied === true ? "true" : "false";
    const remoteLane = typeof entry.remoteLane === "string" ? entry.remoteLane : "";
    const error = typeof entry.error === "string" ? entry.error : "";
    return `[${ts}] ${type}${scope} applied=${applied}${remoteLane ? ` remoteLane=${remoteLane}` : ""}${error ? ` error=${error}` : ""}`;
  }

  if (type === "learned_router") {
    const applied = entry.applied === true ? "true" : "false";
    const predictedLane = typeof entry.predictedLane === "string" ? entry.predictedLane : "";
    const error = typeof entry.error === "string" ? entry.error : "";
    return `[${ts}] ${type}${scope} applied=${applied}${predictedLane ? ` predictedLane=${predictedLane}` : ""}${error ? ` error=${error}` : ""}`;
  }

  if (type === "llm_input") {
    const provider = typeof entry.provider === "string" ? entry.provider : "";
    const model = typeof entry.model === "string" ? entry.model : "";
    const modelRef = provider && model ? ` model=${provider}/${model}` : model ? ` model=${model}` : "";
    return `[${ts}] ${type}${scope}${modelRef}`;
  }

  return `[${ts}] ${type}${scope}`;
}

export function formatCountersReport(counters: RouteCountersFile): string {
  return [
    "Adaptive Model Router Stats",
    `Updated: ${counters.updatedAt || "never"}`,
    `Totals: decisions=${counters.totals.decisions}, skipped=${counters.totals.skipped}, llmInputs=${counters.totals.llmInputs}, stickyApplied=${counters.totals.stickyApplied}, shadowComparisons=${counters.totals.shadowComparisons}, cooldownSkips=${counters.totals.cooldownSkips}, feedbackSignals=${counters.totals.feedbackSignals}, budgetDowngrades=${counters.totals.budgetDowngrades}, learnedApplied=${counters.totals.learnedApplied}`,
    `Lane: ${formatBucket(counters.byLane)}`,
    `Policy: ${formatBucket(counters.byPolicy)}`,
    `Policy source: ${formatBucket(counters.byPolicySource)}`,
    `Trigger: ${formatBucket(counters.byTrigger)}`,
    `Top models: ${formatBucket(counters.byModel, 5)}`,
    `Skip reasons: ${formatBucket(counters.bySkipReason)}`,
    `Health reasons: ${formatBucket(counters.byHealthReason)}`,
    `Feedback signals: ${formatBucket(counters.byFeedbackSignal)}`,
    `Budget reasons: ${formatBucket(counters.byBudgetReason)}`,
    `Learned lanes: ${formatBucket(counters.byLearnedLane)}`,
  ].join("\n");
}

export async function summarizeAuditLog(auditPath: string, limit = 200, includeArchives = false): Promise<EvalSummary> {
  const summary: EvalSummary = {
    path: auditPath,
    paths: [auditPath],
    scannedLines: 0,
    decisions: 0,
    skipped: 0,
    llmInputs: 0,
    stickyApplied: 0,
    shadowDecisions: 0,
    averageShadowComparisons: 0,
    firstTs: "",
    lastTs: "",
    byLane: { low: 0, medium: 0, high: 0 },
    byPolicy: { quality: 0, balanced: 0, cost: 0, latency: 0 },
    byPolicySource: { prompt: 0, agent: 0, channel: 0, trigger: 0, default: 0 },
    byTrigger: {},
    byModel: {},
    bySkipReason: {},
    byHealthReason: { rate_limit: 0, overloaded: 0, timeout: 0, billing: 0 },
    byFeedbackSignal: { retry: 0, deepen: 0 },
    byBudgetReason: { daily_usd: 0, session_usd: 0, daily_high_lane: 0, session_high_lane: 0 },
    byLearnedLane: { low: 0, medium: 0, high: 0 },
  };

  try {
    const { paths, lines } = await readRecentAuditLines(auditPath, limit, includeArchives);
    summary.paths = paths;
    summary.scannedLines = lines.length;
    let totalShadowComparisons = 0;

    for (const line of lines) {
      let parsed: Record<string, unknown>;
      try {
        parsed = JSON.parse(line) as Record<string, unknown>;
      } catch {
        continue;
      }
      const ts = typeof parsed.ts === "string" ? parsed.ts : "";
      if (ts) {
        if (!summary.firstTs) {
          summary.firstTs = ts;
        }
        summary.lastTs = ts;
      }
      const trigger = typeof parsed.trigger === "string" ? parsed.trigger : "";
      if (trigger) {
        incrementCounter(summary.byTrigger, trigger);
      }
      if (parsed.type === "route_decision") {
        summary.decisions += 1;
        if (isLane(parsed.lane)) {
          summary.byLane[parsed.lane] += 1;
        }
        if (isPolicy(parsed.policy)) {
          summary.byPolicy[parsed.policy] += 1;
        }
        if (
          parsed.policySource === "prompt" ||
          parsed.policySource === "agent" ||
          parsed.policySource === "channel" ||
          parsed.policySource === "trigger" ||
          parsed.policySource === "default"
        ) {
          summary.byPolicySource[parsed.policySource] += 1;
        }
        const provider = typeof parsed.providerOverride === "string" ? parsed.providerOverride : "";
        const model = typeof parsed.modelOverride === "string" ? parsed.modelOverride : "";
        incrementCounter(summary.byModel, provider && model ? `${provider}/${model}` : model);
        if (parsed.stickyApplied === true) {
          summary.stickyApplied += 1;
        }
        const shadowComparisons = Array.isArray(parsed.shadowComparisons) ? parsed.shadowComparisons : [];
        if (shadowComparisons.length > 0) {
          summary.shadowDecisions += 1;
          totalShadowComparisons += shadowComparisons.length;
        }
        const cooldownSkips = Array.isArray(parsed.cooldownSkips) ? parsed.cooldownSkips : [];
        for (const skip of cooldownSkips) {
          if (!skip || typeof skip !== "object") {
            continue;
          }
          const reason = (skip as { reason?: unknown }).reason;
          if (reason === "rate_limit" || reason === "overloaded" || reason === "timeout" || reason === "billing") {
            summary.byHealthReason[reason] += 1;
          }
        }
        const feedbackSignal =
          parsed.feedbackSignal === "retry" || parsed.feedbackSignal === "deepen" ? parsed.feedbackSignal : null;
        if (feedbackSignal) {
          summary.byFeedbackSignal[feedbackSignal] += 1;
        }
        const budgetReason =
          parsed.budgetReason === "daily_usd" ||
          parsed.budgetReason === "session_usd" ||
          parsed.budgetReason === "daily_high_lane" ||
          parsed.budgetReason === "session_high_lane"
            ? parsed.budgetReason
            : null;
        if (budgetReason) {
          summary.byBudgetReason[budgetReason] += 1;
        }
        if (isLane(parsed.learnedLane)) {
          summary.byLearnedLane[parsed.learnedLane] += 1;
        }
      } else if (parsed.type === "route_skipped") {
        summary.skipped += 1;
        incrementCounter(summary.bySkipReason, typeof parsed.reason === "string" ? parsed.reason : "unknown");
      } else if (parsed.type === "llm_input") {
        summary.llmInputs += 1;
      }
    }

    summary.averageShadowComparisons =
      summary.shadowDecisions > 0 ? Number((totalShadowComparisons / summary.shadowDecisions).toFixed(2)) : 0;
  } catch {
    return summary;
  }

  return summary;
}

export function formatEvalSummary(summary: EvalSummary): string {
  return [
    "Adaptive Model Router Eval",
    `Audit: ${summary.path}`,
    `Files: ${summary.paths.join(", ")}`,
    `Window: lines=${summary.scannedLines}, decisions=${summary.decisions}, skipped=${summary.skipped}, llmInputs=${summary.llmInputs}`,
    `Time: first=${summary.firstTs || "n/a"}, last=${summary.lastTs || "n/a"}`,
    `Lane: ${formatBucket(summary.byLane)}`,
    `Policy: ${formatBucket(summary.byPolicy)}`,
    `Policy source: ${formatBucket(summary.byPolicySource)}`,
    `Trigger: ${formatBucket(summary.byTrigger)}`,
    `Top models: ${formatBucket(summary.byModel, 5)}`,
    `Sticky applied: ${summary.stickyApplied}`,
    `Shadow: decisions=${summary.shadowDecisions}, avgComparisons=${summary.averageShadowComparisons}`,
    `Skip reasons: ${formatBucket(summary.bySkipReason)}`,
    `Health reasons: ${formatBucket(summary.byHealthReason)}`,
    `Feedback signals: ${formatBucket(summary.byFeedbackSignal)}`,
    `Budget reasons: ${formatBucket(summary.byBudgetReason)}`,
    `Learned lanes: ${formatBucket(summary.byLearnedLane)}`,
  ].join("\n");
}

export async function queryAuditLog(auditPath: string, options: AuditQueryOptions): Promise<AuditQuerySummary> {
  const summary: AuditQuerySummary = {
    path: auditPath,
    paths: [auditPath],
    scannedLines: 0,
    matchedLines: 0,
    firstTs: "",
    lastTs: "",
    filters: options,
    matches: [],
  };

  const typeFilters = options.types.map((entry) => normalizeFilterValue(entry)).filter(Boolean);
  const sessionFilter = normalizeFilterValue(options.session);
  const triggerFilter = normalizeFilterValue(options.trigger);
  const containsFilter = normalizeFilterValue(options.contains);
  const sinceValue = String(options.since || "").trim();
  const sinceTs = sinceValue ? Date.parse(sinceValue) : Number.NaN;

  try {
    const { paths, lines } = await readRecentAuditLines(auditPath, options.limit, options.includeArchives);
    summary.paths = paths;
    summary.scannedLines = lines.length;

    for (const line of lines) {
      let parsed: Record<string, unknown>;
      try {
        parsed = JSON.parse(line) as Record<string, unknown>;
      } catch {
        continue;
      }

      const ts = typeof parsed.ts === "string" ? parsed.ts : "";
      if (sinceValue && Number.isFinite(sinceTs)) {
        const currentTs = ts ? Date.parse(ts) : Number.NaN;
        if (!Number.isFinite(currentTs) || currentTs < sinceTs) {
          continue;
        }
      }

      const type = normalizeFilterValue(typeof parsed.type === "string" ? parsed.type : "");
      if (typeFilters.length > 0 && !typeFilters.includes(type)) {
        continue;
      }

      const trigger = normalizeFilterValue(typeof parsed.trigger === "string" ? parsed.trigger : "");
      if (triggerFilter && trigger !== triggerFilter) {
        continue;
      }

      if (sessionFilter) {
        const sessionKey = normalizeFilterValue(typeof parsed.sessionKey === "string" ? parsed.sessionKey : "");
        const sessionId = normalizeFilterValue(typeof parsed.sessionId === "string" ? parsed.sessionId : "");
        if (!sessionKey.includes(sessionFilter) && !sessionId.includes(sessionFilter)) {
          continue;
        }
      }

      if (containsFilter) {
        const haystack = normalizeFilterValue(JSON.stringify(parsed));
        if (!haystack.includes(containsFilter)) {
          continue;
        }
      }

      if (ts) {
        if (!summary.firstTs) {
          summary.firstTs = ts;
        }
        summary.lastTs = ts;
      }
      summary.matches.push(parsed);
    }
  } catch {
    return summary;
  }

  summary.matchedLines = summary.matches.length;
  return summary;
}

export function formatAuditQuerySummary(summary: AuditQuerySummary): string {
  const filters = [
    summary.filters.types.length > 0 ? `types=${summary.filters.types.join(",")}` : null,
    summary.filters.session ? `session=${summary.filters.session}` : null,
    summary.filters.trigger ? `trigger=${summary.filters.trigger}` : null,
    summary.filters.contains ? `contains=${summary.filters.contains}` : null,
    summary.filters.since ? `since=${summary.filters.since}` : null,
    summary.filters.includeArchives ? "archives=on" : null,
  ].filter(Boolean);

  const lines = [
    "Adaptive Model Router Audit",
    `Audit: ${summary.path}`,
    `Files: ${summary.paths.join(", ")}`,
    `Window: scanned=${summary.scannedLines}, matched=${summary.matchedLines}`,
    `Time: first=${summary.firstTs || "n/a"}, last=${summary.lastTs || "n/a"}`,
    `Filters: ${filters.length > 0 ? filters.join(", ") : "(none)"}`,
  ];

  if (summary.matches.length === 0) {
    lines.push("Matches: (none)");
    return lines.join("\n");
  }

  lines.push("Matches:");
  for (const entry of summary.matches) {
    lines.push(formatAuditMatchLine(entry));
  }
  return lines.join("\n");
}

export async function calibrateAuditLog(
  auditPath: string,
  cfg: RouterConfig,
  limit = 500,
): Promise<CalibrationSummary> {
  const summary: CalibrationSummary = {
    path: auditPath,
    scannedLines: 0,
    currentThresholds: {
      lowMax: cfg.thresholds.lowMax,
      mediumMax: cfg.thresholds.mediumMax,
    },
    suggestedThresholds: {
      lowMax: cfg.thresholds.lowMax,
      mediumMax: cfg.thresholds.mediumMax,
    },
    laneDecisions: { low: 0, medium: 0, high: 0 },
    feedbackSignals: { retry: 0, deepen: 0 },
    feedbackByPreviousLane: { low: 0, medium: 0, high: 0 },
    budgetReasons: { daily_usd: 0, session_usd: 0, daily_high_lane: 0, session_high_lane: 0 },
    recommendations: [],
  };

  try {
    const raw = await fs.readFile(auditPath, "utf8");
    const lines = raw
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean)
      .slice(-limit);
    summary.scannedLines = lines.length;

    for (const line of lines) {
      let parsed: Record<string, unknown>;
      try {
        parsed = JSON.parse(line) as Record<string, unknown>;
      } catch {
        continue;
      }
      if (parsed.type === "route_decision" && isLane(parsed.lane)) {
        summary.laneDecisions[parsed.lane] += 1;
        if (
          parsed.budgetReason === "daily_usd" ||
          parsed.budgetReason === "session_usd" ||
          parsed.budgetReason === "daily_high_lane" ||
          parsed.budgetReason === "session_high_lane"
        ) {
          summary.budgetReasons[parsed.budgetReason] += 1;
        }
      }
      if (parsed.type === "feedback_signal") {
        const signal =
          parsed.signal === "retry" || parsed.signal === "deepen" ? (parsed.signal as FeedbackSignalType) : null;
        const previousLane = isLane(parsed.previousLane) ? parsed.previousLane : null;
        if (signal) {
          summary.feedbackSignals[signal] += 1;
        }
        if (previousLane) {
          summary.feedbackByPreviousLane[previousLane] += 1;
        }
      }
    }
  } catch {
    return summary;
  }

  const lowRetryRatio =
    summary.laneDecisions.low > 0 ? summary.feedbackByPreviousLane.low / summary.laneDecisions.low : 0;
  const mediumRetryRatio =
    summary.laneDecisions.medium > 0 ? summary.feedbackByPreviousLane.medium / summary.laneDecisions.medium : 0;

  if (summary.feedbackByPreviousLane.low >= 2 || lowRetryRatio >= 0.2) {
    summary.suggestedThresholds.lowMax = Math.max(0, summary.suggestedThresholds.lowMax - 1);
    summary.recommendations.push("低档路由后的追问/重试偏多，建议将 lowMax 下调 1，减少把边界请求判到 low。");
  }
  if (summary.feedbackByPreviousLane.medium >= 2 || mediumRetryRatio >= 0.15) {
    summary.suggestedThresholds.mediumMax = Math.max(
      summary.suggestedThresholds.lowMax + 1,
      summary.suggestedThresholds.mediumMax - 1,
    );
    summary.recommendations.push("中档路由后的 deepen/retry 偏多，建议将 mediumMax 下调 1，让更多边界请求直接进入 high。");
  }
  if (summary.budgetReasons.daily_high_lane + summary.budgetReasons.session_high_lane >= 2) {
    summary.recommendations.push("高档配额护栏已多次触发，建议收紧高档入口词，或把 high/balanced 的 primary 调整为更便宜的模型。");
  }
  if (summary.budgetReasons.daily_usd + summary.budgetReasons.session_usd >= 1) {
    summary.recommendations.push("USD 预算护栏已经触发，建议为常用模型补充真实单价，并进一步收紧 sessionUsdLimit 或 high lane 配额。");
  }
  if (summary.recommendations.length === 0) {
    summary.recommendations.push("当前样本里没有明显的阈值偏移信号，先继续采集更多 audit 数据。");
  }

  return summary;
}

export function formatCalibrationSummary(summary: CalibrationSummary): string {
  return [
    "Adaptive Model Router Calibration",
    `Audit: ${summary.path}`,
    `Window: lines=${summary.scannedLines}`,
    `Current thresholds: lowMax=${summary.currentThresholds.lowMax}, mediumMax=${summary.currentThresholds.mediumMax}`,
    `Suggested thresholds: lowMax=${summary.suggestedThresholds.lowMax}, mediumMax=${summary.suggestedThresholds.mediumMax}`,
    `Lane decisions: ${formatBucket(summary.laneDecisions)}`,
    `Feedback signals: ${formatBucket(summary.feedbackSignals)}`,
    `Feedback by previous lane: ${formatBucket(summary.feedbackByPreviousLane)}`,
    `Budget reasons: ${formatBucket(summary.budgetReasons)}`,
    `Recommendations: ${summary.recommendations.join(" | ")}`,
  ].join("\n");
}
