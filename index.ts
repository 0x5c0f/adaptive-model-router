import fs from "node:fs/promises";
import path from "node:path";
import type { OpenClawPluginApi } from "openclaw/plugin-sdk/plugin-entry";
import { DEFAULT_CONFIG, laneRank, mergeConfig, resolveEffectiveConfig } from "./src/config.js";
import { applyLearnedRouterModel, buildLearnedRouterModel, emptyLearnedRouterModel } from "./src/learned-router.js";
import {
  calibrateAuditLog,
  formatAuditQuerySummary,
  formatCalibrationSummary,
  formatCountersReport,
  formatEvalSummary,
  parseLimit,
  queryAuditLog,
  summarizeAuditLog,
} from "./src/reports.js";
import { maybeApplyRemoteJudge } from "./src/remote-judge.js";
import {
  buildShadowComparisons,
  classifyPrompt,
  pickEligibleModel,
  pickEligibleModelRef,
  shouldSkipRouting,
  shouldSkipRoutingForContext,
  splitModelRef,
  inferPolicy,
} from "./src/routing.js";
import { clipText, extractRoutingPrompt, hasAny, normalizeText } from "./src/text.js";
import type {
  BudgetAdjustment,
  BudgetDayEntry,
  BudgetSessionEntry,
  BudgetStateFile,
  CounterEventPayload,
  FeedbackAdjustment,
  FeedbackSignalType,
  FeedbackStateFile,
  HealthReason,
  HealthStateFile,
  LearnedRouterModelFile,
  LearnedRouterResult,
  LearnedRouterTrainStateFile,
  ModelCapabilities,
  RouteCountersFile,
  RouteDecision,
  RouteLane,
  RoutePolicy,
  RouterConfig,
  SessionStateFile,
} from "./src/types.js";

export {
  DEFAULT_CONFIG,
  buildLearnedRouterModel,
  buildShadowComparisons,
  calibrateAuditLog,
  classifyPrompt,
  formatAuditQuerySummary,
  formatCalibrationSummary,
  formatCountersReport,
  formatEvalSummary,
  inferPolicy,
  mergeConfig,
  pickEligibleModelRef,
  shouldSkipRoutingForContext,
  queryAuditLog,
  resolveEffectiveConfig,
  summarizeAuditLog,
};

function resolvePluginStateDir(api: OpenClawPluginApi): string {
  return path.join(api.runtime.state.resolveStateDir(), "plugins", "adaptive-model-router");
}

function resolveAuditPath(cfg: RouterConfig): string {
  let dir = cfg.audit.dir.trim() || path.resolve(process.env.HOME || "", ".openclaw", "logs");
  if (dir.startsWith("~/")) {
    dir = path.resolve(process.env.HOME || "", dir.slice(2));
  }
  return path.join(dir, cfg.audit.file);
}

function resolveAuditArchivePath(target: string, index: number): string {
  return `${target}.${index}`;
}

function resolveCountersPath(api: OpenClawPluginApi, cfg: RouterConfig): string {
  let dir = cfg.counters.dir.trim() || resolvePluginStateDir(api);
  if (dir.startsWith("~/")) {
    dir = path.resolve(process.env.HOME || "", dir.slice(2));
  }
  return path.join(dir, cfg.counters.file);
}

function resolveLearnedRouterPath(api: OpenClawPluginApi, cfg: RouterConfig): string {
  let dir = cfg.learnedRouter.dir.trim() || resolvePluginStateDir(api);
  if (dir.startsWith("~/")) {
    dir = path.resolve(process.env.HOME || "", dir.slice(2));
  }
  return path.join(dir, cfg.learnedRouter.file);
}

function resolveLearnedRouterTrainStatePath(api: OpenClawPluginApi): string {
  return path.join(resolvePluginStateDir(api), "learned-router-train-state.json");
}

function resolveSessionStatePath(api: OpenClawPluginApi): string {
  return path.join(resolvePluginStateDir(api), "session-state.json");
}

function resolveHealthStatePath(api: OpenClawPluginApi): string {
  return path.join(resolvePluginStateDir(api), "health-state.json");
}

function resolveFeedbackStatePath(api: OpenClawPluginApi): string {
  return path.join(resolvePluginStateDir(api), "feedback-state.json");
}

function resolveBudgetStatePath(api: OpenClawPluginApi, cfg: RouterConfig): string {
  let dir = cfg.budget.dir.trim() || resolvePluginStateDir(api);
  if (dir.startsWith("~/")) {
    dir = path.resolve(process.env.HOME || "", dir.slice(2));
  }
  return path.join(dir, cfg.budget.file);
}

async function rotateAuditLogIfNeeded(target: string, cfg: RouterConfig, pendingBytes: number): Promise<void> {
  if (cfg.audit.maxBytes <= 0) {
    return;
  }
  let stats: { size: number } | null = null;
  try {
    stats = await fs.stat(target);
  } catch {
    return;
  }
  if (!stats || stats.size + pendingBytes <= cfg.audit.maxBytes) {
    return;
  }

  for (let index = cfg.audit.maxFiles; index >= 1; index -= 1) {
    const current = resolveAuditArchivePath(target, index);
    if (index === cfg.audit.maxFiles) {
      try {
        await fs.unlink(current);
      } catch {}
      continue;
    }
    const next = resolveAuditArchivePath(target, index + 1);
    try {
      await fs.rename(current, next);
    } catch {}
  }

  await fs.rename(target, resolveAuditArchivePath(target, 1));
}

async function writeAudit(
  cfg: RouterConfig,
  payload: Record<string, unknown>,
  logger: OpenClawPluginApi["logger"],
): Promise<void> {
  if (!cfg.audit.enabled) {
    return;
  }
  try {
    const target = resolveAuditPath(cfg);
    const line = `${JSON.stringify(payload)}\n`;
    await fs.mkdir(path.dirname(target), { recursive: true });
    await rotateAuditLogIfNeeded(target, cfg, Buffer.byteLength(line, "utf8"));
    await fs.appendFile(target, line, "utf8");
  } catch (error) {
    logger.warn(`[adaptive-model-router] audit write failed: ${String(error)}`);
  }
}

function sessionStateKey(sessionId?: string, sessionKey?: string): string {
  return String(sessionId || sessionKey || "").trim();
}

function nextLane(lane: RouteLane): RouteLane {
  return lane === "low" ? "medium" : lane === "medium" ? "high" : "high";
}

function currentBudgetDate(now = Date.now()): string {
  return new Date(now).toISOString().slice(0, 10);
}

function emptyFeedbackState(): FeedbackStateFile {
  return {
    version: 1,
    sessions: {},
  };
}

function emptyBudgetState(): BudgetStateFile {
  return {
    version: 1,
    days: {},
    sessions: {},
  };
}

function emptyHealthState(): HealthStateFile {
  return {
    version: 1,
    models: {},
    sessions: {},
  };
}

function emptyCounters(): RouteCountersFile {
  return {
    version: 1,
    updatedAt: "",
    totals: {
      decisions: 0,
      skipped: 0,
      llmInputs: 0,
      stickyApplied: 0,
      shadowComparisons: 0,
      cooldownSkips: 0,
      feedbackSignals: 0,
      budgetDowngrades: 0,
      learnedApplied: 0,
    },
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
}

function incrementCounter(bucket: Record<string, number>, key: string, amount = 1): void {
  const name = String(key || "").trim();
  if (!name) {
    return;
  }
  bucket[name] = (bucket[name] || 0) + amount;
}

function normalizeCounters(value: unknown): RouteCountersFile {
  const input = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  const defaults = emptyCounters();
  const totals = input.totals && typeof input.totals === "object" ? (input.totals as Record<string, unknown>) : {};
  const readNumber = (candidate: unknown, fallback: number): number =>
    typeof candidate === "number" && Number.isFinite(candidate) ? candidate : fallback;
  const readBucket = (bucket: unknown): Record<string, number> => {
    if (!bucket || typeof bucket !== "object" || Array.isArray(bucket)) {
      return {};
    }
    return Object.fromEntries(
      Object.entries(bucket)
        .filter(
          (entry): entry is [string, number] =>
            entry[0].trim() !== "" && typeof entry[1] === "number" && Number.isFinite(entry[1]),
        )
        .map(([key, count]) => [key, count]),
    );
  };
  const laneBucket = readBucket(input.byLane);
  const policyBucket = readBucket(input.byPolicy);
  const policySourceBucket = readBucket(input.byPolicySource);
  const healthBucket = readBucket(input.byHealthReason);
  const feedbackBucket = readBucket(input.byFeedbackSignal);
  const budgetBucket = readBucket(input.byBudgetReason);
  const learnedBucket = readBucket(input.byLearnedLane);
  return {
    version: 1,
    updatedAt: typeof input.updatedAt === "string" ? input.updatedAt : "",
    totals: {
      decisions: readNumber(totals.decisions, defaults.totals.decisions),
      skipped: readNumber(totals.skipped, defaults.totals.skipped),
      llmInputs: readNumber(totals.llmInputs, defaults.totals.llmInputs),
      stickyApplied: readNumber(totals.stickyApplied, defaults.totals.stickyApplied),
      shadowComparisons: readNumber(totals.shadowComparisons, defaults.totals.shadowComparisons),
      cooldownSkips: readNumber(totals.cooldownSkips, defaults.totals.cooldownSkips),
      feedbackSignals: readNumber(totals.feedbackSignals, defaults.totals.feedbackSignals),
      budgetDowngrades: readNumber(totals.budgetDowngrades, defaults.totals.budgetDowngrades),
      learnedApplied: readNumber(totals.learnedApplied, defaults.totals.learnedApplied),
    },
    byLane: {
      low: Number(laneBucket.low || defaults.byLane.low),
      medium: Number(laneBucket.medium || defaults.byLane.medium),
      high: Number(laneBucket.high || defaults.byLane.high),
    },
    byPolicy: {
      quality: Number(policyBucket.quality || defaults.byPolicy.quality),
      balanced: Number(policyBucket.balanced || defaults.byPolicy.balanced),
      cost: Number(policyBucket.cost || defaults.byPolicy.cost),
      latency: Number(policyBucket.latency || defaults.byPolicy.latency),
    },
    byPolicySource: {
      prompt: Number(policySourceBucket.prompt || defaults.byPolicySource.prompt),
      agent: Number(policySourceBucket.agent || defaults.byPolicySource.agent),
      channel: Number(policySourceBucket.channel || defaults.byPolicySource.channel),
      trigger: Number(policySourceBucket.trigger || defaults.byPolicySource.trigger),
      default: Number(policySourceBucket.default || defaults.byPolicySource.default),
    },
    byTrigger: readBucket(input.byTrigger),
    byModel: readBucket(input.byModel),
    bySkipReason: readBucket(input.bySkipReason),
    byHealthReason: {
      rate_limit: Number(healthBucket.rate_limit || defaults.byHealthReason.rate_limit),
      overloaded: Number(healthBucket.overloaded || defaults.byHealthReason.overloaded),
      timeout: Number(healthBucket.timeout || defaults.byHealthReason.timeout),
      billing: Number(healthBucket.billing || defaults.byHealthReason.billing),
    },
    byFeedbackSignal: {
      retry: Number(feedbackBucket.retry || defaults.byFeedbackSignal.retry),
      deepen: Number(feedbackBucket.deepen || defaults.byFeedbackSignal.deepen),
    },
    byBudgetReason: {
      daily_usd: Number(budgetBucket.daily_usd || defaults.byBudgetReason.daily_usd),
      session_usd: Number(budgetBucket.session_usd || defaults.byBudgetReason.session_usd),
      daily_high_lane: Number(budgetBucket.daily_high_lane || defaults.byBudgetReason.daily_high_lane),
      session_high_lane: Number(budgetBucket.session_high_lane || defaults.byBudgetReason.session_high_lane),
    },
    byLearnedLane: {
      low: Number(learnedBucket.low || defaults.byLearnedLane.low),
      medium: Number(learnedBucket.medium || defaults.byLearnedLane.medium),
      high: Number(learnedBucket.high || defaults.byLearnedLane.high),
    },
  };
}

async function readSessionState(api: OpenClawPluginApi): Promise<SessionStateFile> {
  try {
    const raw = await fs.readFile(resolveSessionStatePath(api), "utf8");
    const parsed = JSON.parse(raw) as SessionStateFile;
    if (parsed.version !== 1 || !parsed.sessions || typeof parsed.sessions !== "object") {
      return { version: 1, sessions: {} };
    }
    return parsed;
  } catch {
    return { version: 1, sessions: {} };
  }
}

async function writeSessionState(api: OpenClawPluginApi, state: SessionStateFile): Promise<void> {
  const target = resolveSessionStatePath(api);
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target, `${JSON.stringify(state, null, 2)}\n`, "utf8");
}

async function readFeedbackState(api: OpenClawPluginApi, cfg: RouterConfig): Promise<FeedbackStateFile> {
  try {
    const raw = await fs.readFile(resolveFeedbackStatePath(api), "utf8");
    const parsed = JSON.parse(raw) as FeedbackStateFile;
    if (parsed.version !== 1 || typeof parsed.sessions !== "object") {
      return emptyFeedbackState();
    }
    const now = Date.now();
    const active = Object.entries(parsed.sessions)
      .filter(([, entry]) => now - entry.updatedAt <= cfg.feedback.windowMs)
      .sort((a, b) => b[1].updatedAt - a[1].updatedAt)
      .slice(0, cfg.feedback.maxEntries);
    return {
      version: 1,
      sessions: Object.fromEntries(active),
    };
  } catch {
    return emptyFeedbackState();
  }
}

async function writeFeedbackState(api: OpenClawPluginApi, state: FeedbackStateFile): Promise<void> {
  const target = resolveFeedbackStatePath(api);
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target, `${JSON.stringify(state, null, 2)}\n`, "utf8");
}

function emptyBudgetDay(date: string, now: number): BudgetDayEntry {
  return {
    date,
    usd: 0,
    decisions: 0,
    highLaneDecisions: 0,
    byLane: { low: 0, medium: 0, high: 0 },
    byModel: {},
    updatedAt: now,
  };
}

function emptyBudgetSession(sessionKey: string, now: number): BudgetSessionEntry {
  return {
    sessionKey,
    usd: 0,
    decisions: 0,
    highLaneDecisions: 0,
    updatedAt: now,
  };
}

async function readBudgetState(api: OpenClawPluginApi, cfg: RouterConfig): Promise<BudgetStateFile> {
  try {
    const raw = await fs.readFile(resolveBudgetStatePath(api, cfg), "utf8");
    const parsed = JSON.parse(raw) as BudgetStateFile;
    if (parsed.version !== 1 || typeof parsed.days !== "object" || typeof parsed.sessions !== "object") {
      return emptyBudgetState();
    }
    return parsed;
  } catch {
    return emptyBudgetState();
  }
}

async function writeBudgetState(api: OpenClawPluginApi, cfg: RouterConfig, state: BudgetStateFile): Promise<void> {
  const target = resolveBudgetStatePath(api, cfg);
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target, `${JSON.stringify(state, null, 2)}\n`, "utf8");
}

function pruneHealthState(state: HealthStateFile, cfg: RouterConfig, now: number): HealthStateFile {
  const activeModels = Object.entries(state.models)
    .filter(([, entry]) => Number.isFinite(entry.cooldownUntil) && entry.cooldownUntil > now)
    .sort((a, b) => b[1].updatedAt - a[1].updatedAt)
    .slice(0, cfg.health.maxEntries);
  const activeSessions = Object.entries(state.sessions)
    .filter(([, entry]) => now - entry.updatedAt <= cfg.health.sessionTtlMs)
    .sort((a, b) => b[1].updatedAt - a[1].updatedAt)
    .slice(0, cfg.health.maxEntries);
  return {
    version: 1,
    models: Object.fromEntries(activeModels),
    sessions: Object.fromEntries(activeSessions),
  };
}

async function readHealthState(api: OpenClawPluginApi, cfg: RouterConfig): Promise<HealthStateFile> {
  try {
    const raw = await fs.readFile(resolveHealthStatePath(api), "utf8");
    const parsed = JSON.parse(raw) as HealthStateFile;
    if (parsed.version !== 1 || typeof parsed.models !== "object" || typeof parsed.sessions !== "object") {
      return emptyHealthState();
    }
    return pruneHealthState(parsed, cfg, Date.now());
  } catch {
    return emptyHealthState();
  }
}

async function writeHealthState(api: OpenClawPluginApi, state: HealthStateFile): Promise<void> {
  const target = resolveHealthStatePath(api);
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target, `${JSON.stringify(state, null, 2)}\n`, "utf8");
}

async function readRouteCounters(api: OpenClawPluginApi, cfg: RouterConfig): Promise<RouteCountersFile> {
  try {
    const raw = await fs.readFile(resolveCountersPath(api, cfg), "utf8");
    return normalizeCounters(JSON.parse(raw));
  } catch {
    return emptyCounters();
  }
}

async function writeRouteCounters(api: OpenClawPluginApi, cfg: RouterConfig, counters: RouteCountersFile): Promise<void> {
  const target = resolveCountersPath(api, cfg);
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target, `${JSON.stringify(counters, null, 2)}\n`, "utf8");
}

async function readLearnedRouterModel(api: OpenClawPluginApi, cfg: RouterConfig): Promise<LearnedRouterModelFile> {
  try {
    const raw = await fs.readFile(resolveLearnedRouterPath(api, cfg), "utf8");
    const parsed = JSON.parse(raw) as LearnedRouterModelFile;
    if (parsed.version !== 1 || !Array.isArray(parsed.examples)) {
      return emptyLearnedRouterModel();
    }
    return {
      version: 1,
      builtAt: typeof parsed.builtAt === "string" ? parsed.builtAt : "",
      sourceAudit: typeof parsed.sourceAudit === "string" ? parsed.sourceAudit : "",
      examples: parsed.examples.slice(0, cfg.learnedRouter.maxExamples),
    };
  } catch {
    return emptyLearnedRouterModel();
  }
}

async function writeLearnedRouterModel(
  api: OpenClawPluginApi,
  cfg: RouterConfig,
  model: LearnedRouterModelFile,
): Promise<void> {
  const target = resolveLearnedRouterPath(api, cfg);
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target, `${JSON.stringify(model, null, 2)}\n`, "utf8");
}

function emptyLearnedRouterTrainState(): LearnedRouterTrainStateFile {
  return {
    version: 1,
    lastAttemptAt: 0,
    lastSuccessAt: 0,
    lastTrainedDecisionCount: 0,
  };
}

async function readLearnedRouterTrainState(api: OpenClawPluginApi): Promise<LearnedRouterTrainStateFile> {
  try {
    const raw = await fs.readFile(resolveLearnedRouterTrainStatePath(api), "utf8");
    const parsed = JSON.parse(raw) as LearnedRouterTrainStateFile;
    if (parsed.version !== 1) {
      return emptyLearnedRouterTrainState();
    }
    return {
      version: 1,
      lastAttemptAt:
        typeof parsed.lastAttemptAt === "number" && Number.isFinite(parsed.lastAttemptAt) ? parsed.lastAttemptAt : 0,
      lastSuccessAt:
        typeof parsed.lastSuccessAt === "number" && Number.isFinite(parsed.lastSuccessAt) ? parsed.lastSuccessAt : 0,
      lastTrainedDecisionCount:
        typeof parsed.lastTrainedDecisionCount === "number" && Number.isFinite(parsed.lastTrainedDecisionCount)
          ? parsed.lastTrainedDecisionCount
          : 0,
    };
  } catch {
    return emptyLearnedRouterTrainState();
  }
}

async function writeLearnedRouterTrainState(
  api: OpenClawPluginApi,
  state: LearnedRouterTrainStateFile,
): Promise<void> {
  const target = resolveLearnedRouterTrainStatePath(api);
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target, `${JSON.stringify(state, null, 2)}\n`, "utf8");
}

async function maybeApplyLearnedRouter(
  api: OpenClawPluginApi,
  cfg: RouterConfig,
  prompt: string,
  decision: Omit<RouteDecision, "stickyApplied">,
): Promise<LearnedRouterResult> {
  const modelPath = resolveLearnedRouterPath(api, cfg);
  const model = await readLearnedRouterModel(api, cfg);
  return applyLearnedRouterModel(cfg, prompt, decision, model, modelPath);
}

let learnedRouterTrainQueue: Promise<void> = Promise.resolve();

async function maybeAutoTrainLearnedRouter(api: OpenClawPluginApi, cfg: RouterConfig): Promise<void> {
  if (!cfg.learnedRouter.enabled || !cfg.learnedRouter.autoTrain.enabled) {
    return;
  }
  const task = learnedRouterTrainQueue.then(async () => {
    const trainState = await readLearnedRouterTrainState(api);
    const now = Date.now();
    if (
      cfg.learnedRouter.autoTrain.cooldownMs > 0 &&
      now - trainState.lastAttemptAt < cfg.learnedRouter.autoTrain.cooldownMs
    ) {
      return;
    }

    const counters = cfg.counters.enabled ? await readRouteCounters(api, cfg) : emptyCounters();
    const decisionCount = counters.totals.decisions;
    const modelPath = resolveLearnedRouterPath(api, cfg);
    const modelExists = await fs
      .access(modelPath)
      .then(() => true)
      .catch(() => false);

    if (
      modelExists &&
      decisionCount > 0 &&
      decisionCount - trainState.lastTrainedDecisionCount < cfg.learnedRouter.autoTrain.minNewDecisions
    ) {
      return;
    }

    trainState.lastAttemptAt = now;
    await writeLearnedRouterTrainState(api, trainState);

    const auditPath = resolveAuditPath(cfg);
    const model = await buildLearnedRouterModel(auditPath, cfg, cfg.learnedRouter.autoTrain.maxAuditLines);
    if (model.examples.length === 0) {
      return;
    }
    await writeLearnedRouterModel(api, cfg, model);

    const successAt = Date.now();
    trainState.lastSuccessAt = successAt;
    trainState.lastAttemptAt = successAt;
    trainState.lastTrainedDecisionCount = decisionCount > 0 ? decisionCount : model.examples.length;
    await writeLearnedRouterTrainState(api, trainState);
    await writeAudit(
      cfg,
      {
        ts: new Date(successAt).toISOString(),
        type: "learned_router_train",
        trigger: "internal",
        path: modelPath,
        sourceAudit: auditPath,
        examples: model.examples.length,
        decisionCount,
      },
      api.logger,
    );
  });

  learnedRouterTrainQueue = task.catch(() => {});
  try {
    await task;
  } catch (error) {
    api.logger.warn(`[adaptive-model-router] learned-router auto-train failed: ${String(error)}`);
  }
}

async function rememberFeedbackDecision(
  api: OpenClawPluginApi,
  cfg: RouterConfig,
  params: { sessionId?: string; sessionKey?: string; lane: RouteLane; policy: RoutePolicy; modelRef: string },
): Promise<void> {
  if (!cfg.feedback.enabled) {
    return;
  }
  const key = sessionStateKey(params.sessionId, params.sessionKey);
  if (!key) {
    return;
  }
  const state = await readFeedbackState(api, cfg);
  state.sessions[key] = {
    sessionKey: params.sessionKey || key,
    lane: params.lane,
    policy: params.policy,
    modelRef: params.modelRef,
    updatedAt: Date.now(),
  };
  const entries = Object.entries(state.sessions).sort((a, b) => b[1].updatedAt - a[1].updatedAt);
  state.sessions = Object.fromEntries(entries.slice(0, cfg.feedback.maxEntries));
  await writeFeedbackState(api, state);
}

async function clearFeedbackSession(
  api: OpenClawPluginApi,
  cfg: RouterConfig,
  params: { sessionId?: string; sessionKey?: string },
): Promise<void> {
  if (!cfg.feedback.enabled) {
    return;
  }
  const key = sessionStateKey(params.sessionId, params.sessionKey);
  if (!key) {
    return;
  }
  const state = await readFeedbackState(api, cfg);
  delete state.sessions[key];
  await writeFeedbackState(api, state);
}

function normalizeUsageTotals(
  value: unknown,
): { input: number; output: number; cacheRead: number; cacheWrite: number; total: number } | null {
  if (!value || typeof value !== "object") {
    return null;
  }
  const raw = value as Record<string, unknown>;
  const pick = (...keys: string[]): number => {
    for (const key of keys) {
      const candidate = raw[key];
      if (typeof candidate === "number" && Number.isFinite(candidate) && candidate >= 0) {
        return candidate;
      }
    }
    return 0;
  };
  const input = pick("input", "inputTokens", "input_tokens");
  const output = pick("output", "outputTokens", "output_tokens", "completionTokens", "completion_tokens");
  const cacheRead = pick("cacheRead", "cacheReadTokens", "cache_read_tokens");
  const cacheWrite = pick("cacheWrite", "cacheWriteTokens", "cache_write_tokens");
  const total = pick("total", "totalTokens", "total_tokens") || input + output + cacheRead + cacheWrite;
  if (input <= 0 && output <= 0 && cacheRead <= 0 && cacheWrite <= 0 && total <= 0) {
    return null;
  }
  return { input, output, cacheRead, cacheWrite, total };
}

function estimateModelUsageCostUsd(
  meta: ModelCapabilities | undefined,
  usage: ReturnType<typeof normalizeUsageTotals>,
): number {
  if (!meta || !usage) {
    return 0;
  }
  const input = (usage.input / 1_000_000) * (meta.inputUsdPer1m ?? 0);
  const output = (usage.output / 1_000_000) * (meta.outputUsdPer1m ?? 0);
  const cacheRead = (usage.cacheRead / 1_000_000) * (meta.cacheReadUsdPer1m ?? 0);
  const cacheWrite = (usage.cacheWrite / 1_000_000) * (meta.cacheWriteUsdPer1m ?? 0);
  return Number((input + output + cacheRead + cacheWrite).toFixed(8));
}

function cappedLane(lane: RouteLane, maxLane: RouteLane): RouteLane {
  return laneRank(lane) <= laneRank(maxLane) ? lane : maxLane;
}

async function applyBudgetGuardrails(
  api: OpenClawPluginApi,
  cfg: RouterConfig,
  decision: Omit<RouteDecision, "stickyApplied">,
  params: { sessionId?: string; sessionKey?: string },
): Promise<BudgetAdjustment> {
  const base: BudgetAdjustment = {
    applied: false,
    previousLane: decision.lane,
    previousPolicy: decision.policy,
    decision,
    dailyUsd: 0,
    sessionUsd: 0,
    dayHighLaneDecisions: 0,
    sessionHighLaneDecisions: 0,
  };
  if (!cfg.budget.enabled) {
    return base;
  }
  const state = await readBudgetState(api, cfg);
  const now = Date.now();
  const today = currentBudgetDate(now);
  const day = state.days[today] ?? emptyBudgetDay(today, now);
  const key = sessionStateKey(params.sessionId, params.sessionKey);
  const session = key ? state.sessions[key] ?? emptyBudgetSession(params.sessionKey || key, now) : null;

  let lane = decision.lane;
  let policy = decision.policy;
  let reason: BudgetAdjustment["reason"];

  const dailyUsdExceeded = cfg.budget.dailyUsdLimit > 0 && day.usd >= cfg.budget.dailyUsdLimit;
  const sessionUsdExceeded = cfg.budget.sessionUsdLimit > 0 && (session?.usd ?? 0) >= cfg.budget.sessionUsdLimit;

  if (dailyUsdExceeded || sessionUsdExceeded) {
    lane = cappedLane(lane, cfg.budget.maxLaneOnBudgetExceeded);
    if (cfg.budget.preferCostPolicyWhenLimited) {
      policy = "cost";
    }
    reason = dailyUsdExceeded ? "daily_usd" : "session_usd";
  } else if (lane === "high") {
    const dayQuotaExceeded =
      cfg.budget.maxHighLaneRequestsPerDay > 0 && day.highLaneDecisions >= cfg.budget.maxHighLaneRequestsPerDay;
    const sessionQuotaExceeded =
      cfg.budget.maxHighLaneRequestsPerSession > 0 &&
      (session?.highLaneDecisions ?? 0) >= cfg.budget.maxHighLaneRequestsPerSession;
    if (dayQuotaExceeded || sessionQuotaExceeded) {
      lane = cappedLane(lane, cfg.budget.maxLaneOnQuotaExceeded);
      if (cfg.budget.preferCostPolicyWhenLimited) {
        policy = "cost";
      }
      reason = dayQuotaExceeded ? "daily_high_lane" : "session_high_lane";
    }
  }

  return {
    applied: lane !== decision.lane || policy !== decision.policy,
    reason,
    previousLane: decision.lane,
    previousPolicy: decision.policy,
    decision: lane === decision.lane && policy === decision.policy ? decision : { ...decision, lane, policy },
    dailyUsd: day.usd,
    sessionUsd: session?.usd ?? 0,
    dayHighLaneDecisions: day.highLaneDecisions,
    sessionHighLaneDecisions: session?.highLaneDecisions ?? 0,
  };
}

async function recordBudgetDecision(
  api: OpenClawPluginApi,
  cfg: RouterConfig,
  params: { sessionId?: string; sessionKey?: string; lane: RouteLane; ref: string },
): Promise<void> {
  if (!cfg.budget.enabled) {
    return;
  }
  const state = await readBudgetState(api, cfg);
  const now = Date.now();
  const today = currentBudgetDate(now);
  const day = state.days[today] ?? emptyBudgetDay(today, now);
  day.decisions += 1;
  day.byLane[params.lane] += 1;
  if (params.lane === "high") {
    day.highLaneDecisions += 1;
  }
  if (params.ref) {
    incrementCounter(day.byModel, params.ref);
  }
  day.updatedAt = now;
  state.days = { [today]: day };

  const key = sessionStateKey(params.sessionId, params.sessionKey);
  if (key) {
    const session = state.sessions[key] ?? emptyBudgetSession(params.sessionKey || key, now);
    session.decisions += 1;
    if (params.lane === "high") {
      session.highLaneDecisions += 1;
    }
    session.updatedAt = now;
    state.sessions[key] = session;
  }

  await writeBudgetState(api, cfg, state);
}

async function recordBudgetUsage(
  api: OpenClawPluginApi,
  cfg: RouterConfig,
  params: { sessionId?: string; sessionKey?: string; provider?: unknown; model?: unknown; usage?: unknown },
): Promise<void> {
  if (!cfg.budget.enabled) {
    return;
  }
  const usage = normalizeUsageTotals(params.usage);
  if (!usage) {
    return;
  }
  const provider = typeof params.provider === "string" && params.provider.trim() ? params.provider.trim() : "";
  const model = typeof params.model === "string" && params.model.trim() ? params.model.trim() : "";
  const ref = provider && model ? `${provider}/${model}` : model;
  const estimatedUsd = estimateModelUsageCostUsd(cfg.modelCatalog[ref], usage);
  if (estimatedUsd <= 0) {
    return;
  }

  const state = await readBudgetState(api, cfg);
  const now = Date.now();
  const today = currentBudgetDate(now);
  const day = state.days[today] ?? emptyBudgetDay(today, now);
  day.usd = Number((day.usd + estimatedUsd).toFixed(8));
  day.updatedAt = now;
  state.days = { [today]: day };

  const key = sessionStateKey(params.sessionId, params.sessionKey);
  if (key) {
    const session = state.sessions[key] ?? emptyBudgetSession(params.sessionKey || key, now);
    session.usd = Number((session.usd + estimatedUsd).toFixed(8));
    session.updatedAt = now;
    state.sessions[key] = session;
  }

  await writeBudgetState(api, cfg, state);
}

async function applyFeedbackLoop(
  api: OpenClawPluginApi,
  cfg: RouterConfig,
  prompt: string,
  decision: Omit<RouteDecision, "stickyApplied">,
  params: { sessionId?: string; sessionKey?: string; trigger?: string },
): Promise<FeedbackAdjustment> {
  const base: FeedbackAdjustment = { applied: false, decision };
  if (!cfg.feedback.enabled || params.trigger !== "user") {
    return base;
  }
  const key = sessionStateKey(params.sessionId, params.sessionKey);
  if (!key) {
    return base;
  }
  const state = await readFeedbackState(api, cfg);
  const previous = state.sessions[key];
  if (!previous || Date.now() - previous.updatedAt > cfg.feedback.windowMs) {
    return base;
  }

  const text = normalizeText(prompt);
  let signal: FeedbackSignalType | undefined;
  let matched = "";
  if (hasAny(text, cfg.feedback.retrySignals)) {
    signal = "retry";
    matched = cfg.feedback.retrySignals.find((item) => text.includes(normalizeText(item).trim())) || "";
  } else if (hasAny(text, cfg.feedback.deepenSignals)) {
    signal = "deepen";
    matched = cfg.feedback.deepenSignals.find((item) => text.includes(normalizeText(item).trim())) || "";
  }
  if (!signal) {
    return base;
  }

  let lane = decision.lane;
  if (signal === "retry") {
    const baseLane =
      cfg.feedback.preserveHigherLane && laneRank(previous.lane) > laneRank(lane) ? previous.lane : lane;
    lane = nextLane(baseLane);
  } else {
    lane = cfg.feedback.preserveHigherLane && laneRank(previous.lane) > laneRank(lane) ? previous.lane : nextLane(lane);
  }

  const policy = cfg.feedback.upgradePolicyToQuality ? "quality" : decision.policy;
  return {
    applied: true,
    signal,
    matched,
    previousLane: previous.lane,
    previousPolicy: previous.policy,
    decision: {
      ...decision,
      lane,
      policy,
      confidence: Math.max(decision.confidence, 0.8),
      reason: `${decision.reason}|feedback:${signal}`,
    },
  };
}

function classifyHealthReason(error: string): HealthReason | null {
  const text = normalizeText(error);
  if (!text) {
    return null;
  }
  if (
    /(payment required|insufficient_quota|credit balance too low|billing|quota|usage limit|monthly spend limit|plan)/.test(
      text,
    ) ||
    (text.includes("402") && !text.includes("429"))
  ) {
    return "billing";
  }
  if (/(rate limit|too many requests|429|tpm|rpm|retry after)/.test(text)) {
    return "rate_limit";
  }
  if (/(overloaded|engine overloaded|high demand|capacity|server is overloaded)/.test(text)) {
    return "overloaded";
  }
  if (
    /(timeout|timed out|deadline exceeded|fetch failed|connection error|econnreset|econnrefused|eai_again|gateway timeout|service unavailable|temporarily unavailable)/.test(
      text,
    )
  ) {
    return "timeout";
  }
  return null;
}

function resolveHealthCooldownMs(cfg: RouterConfig, reason: HealthReason): number {
  if (reason === "billing") {
    return cfg.health.cooldownMs.billing;
  }
  if (reason === "overloaded") {
    return cfg.health.cooldownMs.overloaded;
  }
  if (reason === "timeout") {
    return cfg.health.cooldownMs.timeout;
  }
  return cfg.health.cooldownMs.rateLimit;
}

async function recordSessionModel(
  api: OpenClawPluginApi,
  cfg: RouterConfig,
  params: { sessionId?: string; sessionKey?: string; provider?: string; model?: string },
): Promise<void> {
  if (!cfg.health.enabled) {
    return;
  }
  const key = sessionStateKey(params.sessionId, params.sessionKey);
  const provider = String(params.provider || "").trim();
  const model = String(params.model || "").trim();
  if (!key || !provider || !model) {
    return;
  }
  const state = await readHealthState(api, cfg);
  state.sessions[key] = {
    sessionKey: params.sessionKey || key,
    ref: `${provider}/${model}`,
    updatedAt: Date.now(),
  };
  await writeHealthState(api, pruneHealthState(state, cfg, Date.now()));
}

async function clearCooldownForSessionModel(
  api: OpenClawPluginApi,
  cfg: RouterConfig,
  params: { sessionId?: string; sessionKey?: string },
): Promise<void> {
  if (!cfg.health.enabled || !cfg.health.recordSuccessClearsCooldown) {
    return;
  }
  const key = sessionStateKey(params.sessionId, params.sessionKey);
  if (!key) {
    return;
  }
  const state = await readHealthState(api, cfg);
  const session = state.sessions[key];
  if (!session?.ref) {
    return;
  }
  delete state.models[session.ref];
  session.updatedAt = Date.now();
  await writeHealthState(api, pruneHealthState(state, cfg, Date.now()));
}

async function markCooldownForSessionModel(
  api: OpenClawPluginApi,
  cfg: RouterConfig,
  params: { sessionId?: string; sessionKey?: string; error?: string },
): Promise<void> {
  if (!cfg.health.enabled) {
    return;
  }
  const key = sessionStateKey(params.sessionId, params.sessionKey);
  const errorText = String(params.error || "").trim();
  const reason = classifyHealthReason(errorText);
  if (!key || !reason) {
    return;
  }
  const state = await readHealthState(api, cfg);
  const session = state.sessions[key];
  if (!session?.ref) {
    return;
  }
  const now = Date.now();
  const nextUntil = now + resolveHealthCooldownMs(cfg, reason);
  const existing = state.models[session.ref];
  state.models[session.ref] = {
    ref: session.ref,
    reason,
    cooldownUntil: Math.max(existing?.cooldownUntil || 0, nextUntil),
    updatedAt: now,
    lastError: clipText(errorText, 180),
  };
  session.updatedAt = now;
  await writeHealthState(api, pruneHealthState(state, cfg, now));
}

let counterWriteQueue: Promise<void> = Promise.resolve();

async function recordCounterEvent(
  api: OpenClawPluginApi,
  cfg: RouterConfig,
  payload: CounterEventPayload,
): Promise<void> {
  if (!cfg.counters.enabled) {
    return;
  }
  const update = async () => {
    const counters = await readRouteCounters(api, cfg);
    counters.updatedAt = new Date().toISOString();
    if (payload.trigger) {
      incrementCounter(counters.byTrigger, payload.trigger);
    }
    if (payload.type === "route_decision") {
      counters.totals.decisions += 1;
      counters.byLane[payload.lane] += 1;
      counters.byPolicy[payload.policy] += 1;
      counters.byPolicySource[payload.policySource] += 1;
      if (payload.selectedRef) {
        incrementCounter(counters.byModel, payload.selectedRef);
      }
      if (payload.stickyApplied) {
        counters.totals.stickyApplied += 1;
      }
      counters.totals.shadowComparisons += payload.shadowComparisons?.length || 0;
      counters.totals.cooldownSkips += payload.cooldownSkips?.length || 0;
      for (const skip of payload.cooldownSkips || []) {
        counters.byHealthReason[skip.reason] += 1;
      }
      if (payload.feedbackSignal) {
        counters.totals.feedbackSignals += 1;
        counters.byFeedbackSignal[payload.feedbackSignal] += 1;
      }
      if (payload.budgetReason) {
        counters.totals.budgetDowngrades += 1;
        counters.byBudgetReason[payload.budgetReason] += 1;
      }
      if (payload.learnedLane) {
        counters.totals.learnedApplied += 1;
        counters.byLearnedLane[payload.learnedLane] += 1;
      }
    } else if (payload.type === "route_skipped") {
      counters.totals.skipped += 1;
      incrementCounter(counters.bySkipReason, payload.reason || "unknown");
    } else if (payload.type === "llm_input") {
      counters.totals.llmInputs += 1;
    }
    await writeRouteCounters(api, cfg, counters);
  };

  const task = counterWriteQueue.then(update);
  counterWriteQueue = task.catch(() => {});
  try {
    await task;
  } catch (error) {
    api.logger.warn(`[adaptive-model-router] counter write failed: ${String(error)}`);
  }
}

async function applySessionStickiness(
  api: OpenClawPluginApi,
  cfg: RouterConfig,
  decision: Omit<RouteDecision, "stickyApplied">,
  params: { sessionId?: string; sessionKey?: string },
): Promise<RouteDecision> {
  if (!cfg.sessionStickiness.enabled) {
    return { ...decision, stickyApplied: false };
  }
  const key = sessionStateKey(params.sessionId, params.sessionKey);
  if (!key) {
    return { ...decision, stickyApplied: false };
  }

  const state = await readSessionState(api);
  const now = Date.now();
  const entry = state.sessions[key];
  let stickyApplied = false;
  let lane = decision.lane;

  if (entry && now - entry.updatedAt <= cfg.sessionStickiness.ttlMs) {
    const previousHigher = laneRank(entry.lane) > laneRank(decision.lane);
    const isBorderline = decision.confidence <= cfg.sessionStickiness.borderlineConfidenceMax;
    if (previousHigher && isBorderline && cfg.sessionStickiness.preserveHigherLane) {
      lane = entry.lane;
      stickyApplied = true;
    }
  }

  state.sessions[key] = {
    sessionKey: params.sessionKey || key,
    lane,
    policy: decision.policy,
    updatedAt: now,
  };

  const entries = Object.entries(state.sessions).sort((a, b) => b[1].updatedAt - a[1].updatedAt);
  state.sessions = Object.fromEntries(entries.slice(0, cfg.sessionStickiness.maxEntries));
  await writeSessionState(api, state);

  return { ...decision, lane, stickyApplied };
}

export function register(api: OpenClawPluginApi): void {
  api.registerCli(
    ({ program }) => {
      const router = program.command("router").description("Adaptive model router diagnostics");

      router
        .command("stats")
        .description("Show accumulated router counters")
        .option("--json", "Print JSON output")
        .action(async (opts: { json?: boolean }) => {
          const cfg = resolveEffectiveConfig(api);
          const counters = await readRouteCounters(api, cfg);
          console.log(opts.json ? JSON.stringify(counters, null, 2) : formatCountersReport(counters));
        });

      router
        .command("audit")
        .description("Query recent router audit events with filters")
        .option("--limit <n>", "Number of recent audit lines to scan", "200")
        .option("--type <list>", "Comma-separated event types to include")
        .option("--session <value>", "Match session key or session id")
        .option("--trigger <value>", "Filter by trigger")
        .option("--contains <text>", "Match raw audit JSON content")
        .option("--since <iso>", "Only include events at or after this ISO timestamp")
        .option("--archives", "Include rotated audit archives")
        .option("--json", "Print JSON output")
        .action(
          async (opts: {
            limit?: string;
            type?: string;
            session?: string;
            trigger?: string;
            contains?: string;
            since?: string;
            archives?: boolean;
            json?: boolean;
          }) => {
            const cfg = resolveEffectiveConfig(api);
            const summary = await queryAuditLog(resolveAuditPath(cfg), {
              limit: parseLimit(opts.limit || "", 200),
              types: String(opts.type || "")
                .split(",")
                .map((entry) => entry.trim())
                .filter(Boolean),
              session: String(opts.session || "").trim(),
              trigger: String(opts.trigger || "").trim(),
              contains: String(opts.contains || "").trim(),
              since: String(opts.since || "").trim(),
              includeArchives: opts.archives === true,
            });
            console.log(opts.json ? JSON.stringify(summary, null, 2) : formatAuditQuerySummary(summary));
          },
        );

      router
        .command("eval")
        .description("Summarize recent router audit events")
        .option("--limit <n>", "Number of recent audit lines to scan", "200")
        .option("--archives", "Include rotated audit archives")
        .option("--json", "Print JSON output")
        .action(async (opts: { limit?: string; archives?: boolean; json?: boolean }) => {
          const cfg = resolveEffectiveConfig(api);
          const summary = await summarizeAuditLog(
            resolveAuditPath(cfg),
            parseLimit(opts.limit || "", 200),
            opts.archives === true,
          );
          console.log(opts.json ? JSON.stringify(summary, null, 2) : formatEvalSummary(summary));
        });

      router
        .command("calibrate")
        .description("Suggest threshold tuning from recent audit and feedback signals")
        .option("--limit <n>", "Number of recent audit lines to scan", "500")
        .option("--json", "Print JSON output")
        .action(async (opts: { limit?: string; json?: boolean }) => {
          const cfg = resolveEffectiveConfig(api);
          const summary = await calibrateAuditLog(resolveAuditPath(cfg), cfg, parseLimit(opts.limit || "", 500));
          console.log(opts.json ? JSON.stringify(summary, null, 2) : formatCalibrationSummary(summary));
        });

      router
        .command("train")
        .description("Build the local learned-router model from recent audit lines")
        .option("--limit <n>", "Number of recent audit lines to scan", "800")
        .option("--json", "Print JSON output")
        .action(async (opts: { limit?: string; json?: boolean }) => {
          const cfg = resolveEffectiveConfig(api);
          const model = await buildLearnedRouterModel(resolveAuditPath(cfg), cfg, parseLimit(opts.limit || "", 800));
          await writeLearnedRouterModel(api, cfg, model);
          const payload = {
            path: resolveLearnedRouterPath(api, cfg),
            builtAt: model.builtAt,
            examples: model.examples.length,
            sourceAudit: model.sourceAudit,
          };
          console.log(
            opts.json
              ? JSON.stringify(payload, null, 2)
              : `Adaptive Model Router Train\nModel: ${payload.path}\nBuilt: ${payload.builtAt || "n/a"}\nExamples: ${payload.examples}\nAudit: ${payload.sourceAudit}`,
          );
        });
    },
    { commands: ["router"] },
  );

  api.on(
    "llm_input",
    async (event, ctx) => {
      const cfg = mergeConfig(api.pluginConfig);
      await recordSessionModel(api, cfg, {
        sessionId: ctx?.sessionId,
        sessionKey: ctx?.sessionKey,
        provider: event?.provider,
        model: event?.model,
      });
      await recordCounterEvent(api, cfg, {
        type: "llm_input",
        trigger: ctx?.trigger,
      });
      await writeAudit(
        cfg,
        {
          ts: new Date().toISOString(),
          type: "llm_input",
          agentId: ctx?.agentId || "",
          sessionKey: ctx?.sessionKey || "",
          sessionId: ctx?.sessionId || "",
          trigger: ctx?.trigger || "",
          provider: event?.provider || "",
          model: event?.model || "",
          runId: event?.runId || "",
          imagesCount: event?.imagesCount || 0,
          promptPreview: clipText(event?.prompt || "", cfg.audit.maxPromptChars),
        },
        api.logger,
      );
    },
    { priority: 1000 },
  );

  api.on(
    "llm_output",
    async (event, ctx) => {
      const cfg = mergeConfig(api.pluginConfig);
      await recordBudgetUsage(api, cfg, {
        sessionId: ctx?.sessionId,
        sessionKey: ctx?.sessionKey,
        provider: event?.provider,
        model: event?.model,
        usage: event?.usage,
      });
      await clearCooldownForSessionModel(api, cfg, {
        sessionId: ctx?.sessionId,
        sessionKey: ctx?.sessionKey,
      });
    },
    { priority: 1000 },
  );

  api.on(
    "agent_end",
    async (event, ctx) => {
      const cfg = mergeConfig(api.pluginConfig);
      if (event?.success === false) {
        await markCooldownForSessionModel(api, cfg, {
          sessionId: ctx?.sessionId,
          sessionKey: ctx?.sessionKey,
          error: event?.error,
        });
      }
    },
    { priority: 1000 },
  );

  api.on(
    "before_reset",
    async (_event, ctx) => {
      const cfg = mergeConfig(api.pluginConfig);
      await clearFeedbackSession(api, cfg, {
        sessionId: ctx?.sessionId,
        sessionKey: ctx?.sessionKey,
      });
    },
    { priority: 1000 },
  );

  api.on(
    "before_model_resolve",
    async (event, ctx) => {
      const cfg = resolveEffectiveConfig(api);
      const prompt = extractRoutingPrompt(event.prompt || "");
      const scopeSkip = shouldSkipRoutingForContext(cfg, {
        agentId: ctx?.agentId,
        channelId: ctx?.channelId,
        trigger: ctx?.trigger,
        sessionKey: ctx?.sessionKey,
      });
      if (scopeSkip) {
        await recordCounterEvent(api, cfg, {
          type: "route_skipped",
          trigger: ctx?.trigger,
          reason: scopeSkip.reason,
        });
        await writeAudit(
          cfg,
          {
            ts: new Date().toISOString(),
            type: "route_skipped",
            agentId: ctx?.agentId || "",
            sessionKey: ctx?.sessionKey || "",
            sessionId: ctx?.sessionId || "",
            trigger: ctx?.trigger || "",
            reason: scopeSkip.reason,
            matched: scopeSkip.matched,
            promptPreview: clipText(prompt, cfg.audit.maxPromptChars),
          },
          api.logger,
        );
        return undefined;
      }
      const skip = shouldSkipRouting(prompt, cfg, ctx?.sessionKey);
      if (skip) {
        await recordCounterEvent(api, cfg, {
          type: "route_skipped",
          trigger: ctx?.trigger,
          reason: skip.reason,
        });
        await writeAudit(
          cfg,
          {
            ts: new Date().toISOString(),
            type: "route_skipped",
            agentId: ctx?.agentId || "",
            sessionKey: ctx?.sessionKey || "",
            sessionId: ctx?.sessionId || "",
            trigger: ctx?.trigger || "",
            reason: skip.reason,
            matched: skip.matched,
            promptPreview: clipText(prompt, cfg.audit.maxPromptChars),
          },
          api.logger,
        );
        return undefined;
      }

      const base = classifyPrompt(prompt, cfg, {
        trigger: ctx?.trigger,
        agentId: ctx?.agentId,
        channelId: ctx?.channelId,
      });
      const learned = await maybeApplyLearnedRouter(api, cfg, prompt, base);
      if (learned.attempted) {
        await writeAudit(
          cfg,
          {
            ts: new Date().toISOString(),
            type: "learned_router",
            agentId: ctx?.agentId || "",
            sessionKey: ctx?.sessionKey || "",
            sessionId: ctx?.sessionId || "",
            trigger: ctx?.trigger || "",
            applied: learned.applied,
            predictedLane: learned.predictedLane || "",
            topSimilarity: learned.topSimilarity,
            neighbors: learned.neighbors,
            modelPath: learned.modelPath,
            error: learned.error || "",
          },
          api.logger,
        );
      }

      const feedback = await applyFeedbackLoop(api, cfg, prompt, learned.decision, {
        sessionId: ctx?.sessionId,
        sessionKey: ctx?.sessionKey,
        trigger: ctx?.trigger,
      });
      if (feedback.applied) {
        await writeAudit(
          cfg,
          {
            ts: new Date().toISOString(),
            type: "feedback_signal",
            agentId: ctx?.agentId || "",
            sessionKey: ctx?.sessionKey || "",
            sessionId: ctx?.sessionId || "",
            trigger: ctx?.trigger || "",
            signal: feedback.signal || "",
            matched: feedback.matched || "",
            previousLane: feedback.previousLane || "",
            previousPolicy: feedback.previousPolicy || "",
            localLane: base.lane,
            adjustedLane: feedback.decision.lane,
            adjustedPolicy: feedback.decision.policy,
          },
          api.logger,
        );
      }

      const remoteJudge = await maybeApplyRemoteJudge(cfg, prompt, feedback.decision);
      if (remoteJudge.attempted) {
        await writeAudit(
          cfg,
          {
            ts: new Date().toISOString(),
            type: "remote_judge",
            agentId: ctx?.agentId || "",
            sessionKey: ctx?.sessionKey || "",
            sessionId: ctx?.sessionId || "",
            trigger: ctx?.trigger || "",
            endpoint: remoteJudge.endpoint,
            model: remoteJudge.model,
            applied: remoteJudge.applied,
            localLane: feedback.decision.lane,
            localConfidence: Number(feedback.decision.confidence.toFixed(4)),
            remoteLane: remoteJudge.remoteLane || "",
            remoteConfidence:
              typeof remoteJudge.remoteConfidence === "number"
                ? Number(remoteJudge.remoteConfidence.toFixed(4))
                : undefined,
            reason: remoteJudge.reason || "",
            error: remoteJudge.error || "",
            rawResponse: remoteJudge.rawResponse || "",
          },
          api.logger,
        );
      }

      const stickyDecision = await applySessionStickiness(api, cfg, remoteJudge.decision, {
        sessionId: ctx?.sessionId,
        sessionKey: ctx?.sessionKey,
      });
      const budget = await applyBudgetGuardrails(api, cfg, stickyDecision, {
        sessionId: ctx?.sessionId,
        sessionKey: ctx?.sessionKey,
      });
      const decision: RouteDecision = {
        ...budget.decision,
        stickyApplied: stickyDecision.stickyApplied,
      };

      const healthState = await readHealthState(api, cfg);
      const selected = pickEligibleModel(cfg, decision.lane, decision.policy, decision.requirements, healthState);
      const ref = selected.ref;
      const override = splitModelRef(ref);
      const shadowComparisons = buildShadowComparisons(cfg, decision);

      await recordBudgetDecision(api, cfg, {
        sessionId: ctx?.sessionId,
        sessionKey: ctx?.sessionKey,
        lane: decision.lane,
        ref,
      });
      await recordCounterEvent(api, cfg, {
        type: "route_decision",
        lane: decision.lane,
        policy: decision.policy,
        policySource: decision.policySource,
        trigger: ctx?.trigger,
        selectedRef: ref,
        stickyApplied: decision.stickyApplied,
        shadowComparisons,
        cooldownSkips: selected.cooldownSkips,
        feedbackSignal: feedback.signal,
        budgetReason: budget.reason,
        learnedLane: learned.applied ? learned.predictedLane : undefined,
        selectionFallback: selected.selectionFallback,
      });

      await writeAudit(
        cfg,
        {
          ts: new Date().toISOString(),
          type: "route_decision",
          agentId: ctx?.agentId || "",
          sessionKey: ctx?.sessionKey || "",
          sessionId: ctx?.sessionId || "",
          trigger: ctx?.trigger || "",
          lane: decision.lane,
          policy: decision.policy,
          policySource: decision.policySource,
          confidence: Number(decision.confidence.toFixed(4)),
          source: decision.source,
          reason: decision.reason,
          requirements: decision.requirements,
          stickyApplied: decision.stickyApplied,
          remoteJudge:
            remoteJudge.attempted
              ? {
                  attempted: true,
                  applied: remoteJudge.applied,
                  endpoint: remoteJudge.endpoint,
                  model: remoteJudge.model,
                  localLane: feedback.decision.lane,
                  localConfidence: Number(feedback.decision.confidence.toFixed(4)),
                  remoteLane: remoteJudge.remoteLane || "",
                  remoteConfidence:
                    typeof remoteJudge.remoteConfidence === "number"
                      ? Number(remoteJudge.remoteConfidence.toFixed(4))
                      : undefined,
                  reason: remoteJudge.reason || "",
                  error: remoteJudge.error || "",
                }
              : undefined,
          feedbackSignal: feedback.signal,
          learnedLane: learned.applied ? learned.predictedLane : undefined,
          learnedRouter:
            learned.attempted
              ? {
                  applied: learned.applied,
                  predictedLane: learned.predictedLane || "",
                  topSimilarity: learned.topSimilarity,
                  neighbors: learned.neighbors,
                  modelPath: learned.modelPath,
                  error: learned.error || "",
                }
              : undefined,
          budgetReason: budget.reason,
          selectionFallback: selected.selectionFallback,
          budget:
            cfg.budget.enabled
              ? {
                  applied: budget.applied,
                  reason: budget.reason || "",
                  previousLane: budget.previousLane,
                  previousPolicy: budget.previousPolicy,
                  currentDailyUsd: Number(budget.dailyUsd.toFixed(8)),
                  currentSessionUsd: Number(budget.sessionUsd.toFixed(8)),
                  currentDailyHighLaneDecisions: budget.dayHighLaneDecisions,
                  currentSessionHighLaneDecisions: budget.sessionHighLaneDecisions,
                }
              : undefined,
          cooldownSkips: selected.cooldownSkips,
          shadowComparisons,
          providerOverride: override?.providerOverride || "",
          modelOverride: override?.modelOverride || "",
          promptPreview: clipText(prompt, cfg.audit.maxPromptChars),
        },
        api.logger,
      );

      await maybeAutoTrainLearnedRouter(api, cfg);

      await rememberFeedbackDecision(api, cfg, {
        sessionId: ctx?.sessionId,
        sessionKey: ctx?.sessionKey,
        lane: decision.lane,
        policy: decision.policy,
        modelRef: ref,
      });

      if (cfg.debug) {
        api.logger.info(
          `[adaptive-model-router] lane=${decision.lane} policy=${decision.policy} confidence=${decision.confidence.toFixed(2)} ref=${ref || "none"} sticky=${decision.stickyApplied} shadow=${shadowComparisons.length} budget=${budget.reason || "none"}`,
        );
      }

      return override || undefined;
    },
    { priority: 1000 },
  );
}

function definePluginEntry<T extends Record<string, unknown>>(entry: T): T {
  return entry;
}

export default definePluginEntry({
  id: "adaptive-model-router",
  name: "Adaptive Model Router",
  description: "Per-request model routing with lane, policy, capability filtering, and session stickiness.",
  register,
});
