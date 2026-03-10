import type { OpenClawPluginApi } from "openclaw/plugin-sdk/core";
import type {
  AgentModelConfigValue,
  LaneConfig,
  LaneTarget,
  RouteLane,
  RoutePolicy,
  RouterConfig,
  Trigger,
} from "./types.js";
import { clamp } from "./text.js";

export const DEFAULT_CONFIG: RouterConfig = {
  debug: false,
  preferHigherWhenUncertain: true,
  thresholds: { lowMax: 1, mediumMax: 4 },
  policies: {
    default: "balanced",
    agentDefaults: {},
    channelDefaults: {},
    triggerDefaults: {
      heartbeat: "cost",
      cron: "cost",
      memory: "cost",
      user: "balanced",
    },
  },
  sessionStickiness: {
    enabled: true,
    ttlMs: 30 * 60 * 1000,
    borderlineConfidenceMax: 0.72,
    preserveHigherLane: true,
    maxEntries: 500,
  },
  shadow: {
    enabled: false,
    comparePolicies: ["quality", "cost", "latency"],
    maxComparisons: 3,
  },
  skipRoutingPatterns: {
    systemCommands: ["/new", "/reset", "/stop", "/help"],
    systemPrompts: [
      "A new session was started via /new or /reset.",
      "Execute your Session Startup sequence now",
    ],
  },
  routingScope: {
    enabledAgents: [],
    disabledAgents: [],
    disabledChannels: [],
    disabledTriggers: [],
    disabledSessionKeyPrefixes: [],
  },
  forceLanePatterns: {
    low: ["remember this", "记住", "回忆", "不要解释", "answer directly", "直接回答"],
    medium: ["写一个函数", "写一个脚本", "给示例", "按步骤"],
    high: ["架构设计", "trade-off", "迁移风险", "容灾", "回滚策略", "architecture"],
  },
  signals: {
    simpleLow: [
      "翻译",
      "同义词",
      "简短",
      "一句话",
      "一个词",
      "一个字",
      "只回答",
      "只输出",
      "只给答案",
      "只要答案",
      "rewrite",
      "translate",
      "synonym",
    ],
    latency: ["快速", "立刻", "简短回答", "brief", "quick", "fast"],
    cost: ["省钱", "低成本", "cheap", "budget", "cost-sensitive"],
    quality: ["仔细分析", "最佳方案", "best", "deeply", "reason carefully"],
    code: ["函数", "脚本", "代码", "sql", "regex", "正则", "python", "typescript"],
    compare: ["比较", "对比", "vs", "trade-off", "对照"],
    risk: ["风险", "迁移", "回滚", "故障", "稳定性", "成本", "risk", "rollback"],
    architecture: ["架构", "高可用", "容灾", "设计", "architecture", "ha", "dr"],
    structuredOutput: ["json", "模板", "步骤", "清单", "周报", "report", "template", "table"],
    recommendation: ["建议", "recommend", "推荐", "选型"],
    longContext: ["长日志", "完整日志", "全文", "full document", "large log", "long context"],
  },
  lanes: {
    low: {
      quality: { primary: "openai/gpt-5-mini", fallbacks: ["openai/gpt-4o-mini"] },
      balanced: { primary: "openai/gpt-4o-mini", fallbacks: [] },
      cost: { primary: "openai/gpt-4o-mini", fallbacks: [] },
      latency: { primary: "openai/gpt-4o-mini", fallbacks: [] },
    },
    medium: {
      quality: { primary: "openai/gpt-5.1", fallbacks: ["openai/gpt-5-mini"] },
      balanced: { primary: "openai/gpt-5-mini", fallbacks: ["openai/gpt-4.1-mini"] },
      cost: { primary: "openai/gpt-4.1-mini", fallbacks: ["openai/gpt-4o-mini"] },
      latency: { primary: "openai/gpt-5-mini", fallbacks: ["openai/gpt-4o-mini"] },
    },
    high: {
      quality: { primary: "openai/gpt-5.1", fallbacks: ["openai/gpt-5-mini"] },
      balanced: { primary: "openai/gpt-5.1", fallbacks: ["openai/gpt-5-mini", "openai/gpt-4o"] },
      cost: { primary: "openai/gpt-5-mini", fallbacks: ["openai/gpt-4.1-mini"] },
      latency: { primary: "openai/gpt-5-mini", fallbacks: ["openai/gpt-4o"] },
    },
  },
  modelCatalog: {
    "openai/gpt-4o-mini": { structuredOutput: true, reasoningLevel: "low" },
    "openai/gpt-4.1-mini": { structuredOutput: true, reasoningLevel: "medium" },
    "openai/gpt-4o": { structuredOutput: true, reasoningLevel: "medium" },
    "openai/gpt-5-mini": { structuredOutput: true, longContext: true, reasoningLevel: "medium" },
    "openai/gpt-5.1": { structuredOutput: true, longContext: true, reasoningLevel: "high" },
  },
  audit: {
    enabled: true,
    dir: "",
    file: "adaptive-model-router.audit.jsonl",
    maxPromptChars: 240,
    maxBytes: 0,
    maxFiles: 5,
  },
  counters: {
    enabled: true,
    dir: "",
    file: "route-counters.json",
  },
  remoteJudge: {
    enabled: false,
    endpoint: "",
    apiKey: "",
    apiKeyEnv: "OPENCLAW_MODEL_ROUTER_JUDGE_API_KEY",
    model: "openai/gpt-4o-mini",
    timeoutMs: 4000,
    maxPromptChars: 1200,
    minConfidence: 0.55,
    maxConfidence: 0.72,
    maxOutputTokens: 120,
    headers: {},
  },
  learnedRouter: {
    enabled: false,
    dir: "",
    file: "learned-router.json",
    minConfidence: 0.55,
    maxConfidence: 0.72,
    maxExamples: 400,
    k: 5,
    minSimilarity: 0.12,
    ignoreBudgetAdjusted: true,
    autoTrain: {
      enabled: false,
      minNewDecisions: 20,
      cooldownMs: 30 * 60 * 1000,
      maxAuditLines: 800,
    },
  },
  health: {
    enabled: true,
    maxEntries: 256,
    sessionTtlMs: 6 * 60 * 60 * 1000,
    recordSuccessClearsCooldown: true,
    cooldownMs: {
      rateLimit: 5 * 60 * 1000,
      overloaded: 3 * 60 * 1000,
      timeout: 60 * 1000,
      billing: 30 * 60 * 1000,
    },
  },
  feedback: {
    enabled: true,
    windowMs: 20 * 60 * 1000,
    maxEntries: 500,
    retrySignals: ["重试", "再试", "重新", "不对", "不太对", "不准确", "答错", "try again", "wrong", "retry"],
    deepenSignals: ["更详细", "深入", "继续分析", "展开", "详细一点", "trade-off", "补充风险", "deeper", "more detail"],
    preserveHigherLane: true,
    upgradePolicyToQuality: true,
  },
  budget: {
    enabled: false,
    dir: "",
    file: "budget-state.json",
    dailyUsdLimit: 0,
    sessionUsdLimit: 0,
    maxHighLaneRequestsPerDay: 0,
    maxHighLaneRequestsPerSession: 0,
    preferCostPolicyWhenLimited: true,
    maxLaneOnBudgetExceeded: "medium",
    maxLaneOnQuotaExceeded: "medium",
  },
};

function toArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string" && item.trim()) : [];
}

function mergeTarget(raw: unknown, defaults: LaneTarget): LaneTarget {
  const value = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  return {
    primary: typeof value.primary === "string" && value.primary.trim() ? value.primary.trim() : defaults.primary,
    fallbacks: Array.isArray(value.fallbacks)
      ? value.fallbacks.filter((item): item is string => typeof item === "string" && item.trim())
      : defaults.fallbacks,
  };
}

function mergeLaneConfig(raw: unknown, defaults: LaneConfig): LaneConfig {
  const value = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  return {
    quality: mergeTarget(value.quality, defaults.quality),
    balanced: mergeTarget(value.balanced, defaults.balanced),
    cost: mergeTarget(value.cost, defaults.cost),
    latency: mergeTarget(value.latency, defaults.latency),
  };
}

export function isLane(value: unknown): value is RouteLane {
  return value === "low" || value === "medium" || value === "high";
}

export function isPolicy(value: unknown): value is RoutePolicy {
  return value === "quality" || value === "balanced" || value === "cost" || value === "latency";
}

export function isTrigger(value: string): value is Trigger {
  return value === "user" || value === "heartbeat" || value === "cron" || value === "memory";
}

function normalizePolicyMap(value: unknown): Record<string, RoutePolicy> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return {};
  }
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key, policy]) => key.trim() && isPolicy(policy))
      .map(([key, policy]) => [key.trim(), policy as RoutePolicy]),
  );
}

function normalizePolicyList(value: unknown): RoutePolicy[] {
  const list = Array.isArray(value) ? value.filter(isPolicy) : [];
  return list.length > 0 ? [...new Set(list)] : DEFAULT_CONFIG.shadow.comparePolicies;
}

export function mergeConfig(raw: unknown): RouterConfig {
  const cfg = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const policies = cfg.policies && typeof cfg.policies === "object" ? (cfg.policies as Record<string, unknown>) : {};
  const sessionStickiness =
    cfg.sessionStickiness && typeof cfg.sessionStickiness === "object"
      ? (cfg.sessionStickiness as Record<string, unknown>)
      : {};
  const signals = cfg.signals && typeof cfg.signals === "object" ? (cfg.signals as Record<string, unknown>) : {};
  const lanes = cfg.lanes && typeof cfg.lanes === "object" ? (cfg.lanes as Record<string, unknown>) : {};
  const forceLanePatterns =
    cfg.forceLanePatterns && typeof cfg.forceLanePatterns === "object"
      ? (cfg.forceLanePatterns as Record<string, unknown>)
      : {};
  const skipRoutingPatterns =
    cfg.skipRoutingPatterns && typeof cfg.skipRoutingPatterns === "object"
      ? (cfg.skipRoutingPatterns as Record<string, unknown>)
      : {};
  const routingScope =
    cfg.routingScope && typeof cfg.routingScope === "object" ? (cfg.routingScope as Record<string, unknown>) : {};
  const modelCatalog =
    cfg.modelCatalog && typeof cfg.modelCatalog === "object" && !Array.isArray(cfg.modelCatalog)
      ? (cfg.modelCatalog as Record<string, unknown>)
      : {};
  const audit = cfg.audit && typeof cfg.audit === "object" ? (cfg.audit as Record<string, unknown>) : {};
  const counters = cfg.counters && typeof cfg.counters === "object" ? (cfg.counters as Record<string, unknown>) : {};
  const remoteJudge =
    cfg.remoteJudge && typeof cfg.remoteJudge === "object" ? (cfg.remoteJudge as Record<string, unknown>) : {};
  const remoteHeaders =
    remoteJudge.headers && typeof remoteJudge.headers === "object" && !Array.isArray(remoteJudge.headers)
      ? (remoteJudge.headers as Record<string, unknown>)
      : {};
  const learnedRouter =
    cfg.learnedRouter && typeof cfg.learnedRouter === "object"
      ? (cfg.learnedRouter as Record<string, unknown>)
      : {};
  const learnedRouterAutoTrain =
    learnedRouter.autoTrain && typeof learnedRouter.autoTrain === "object"
      ? (learnedRouter.autoTrain as Record<string, unknown>)
      : {};
  const health = cfg.health && typeof cfg.health === "object" ? (cfg.health as Record<string, unknown>) : {};
  const cooldownMs =
    health.cooldownMs && typeof health.cooldownMs === "object" ? (health.cooldownMs as Record<string, unknown>) : {};
  const feedback = cfg.feedback && typeof cfg.feedback === "object" ? (cfg.feedback as Record<string, unknown>) : {};
  const budget = cfg.budget && typeof cfg.budget === "object" ? (cfg.budget as Record<string, unknown>) : {};

  return {
    debug: typeof cfg.debug === "boolean" ? cfg.debug : DEFAULT_CONFIG.debug,
    preferHigherWhenUncertain:
      typeof cfg.preferHigherWhenUncertain === "boolean"
        ? cfg.preferHigherWhenUncertain
        : DEFAULT_CONFIG.preferHigherWhenUncertain,
    thresholds: {
      lowMax:
        Number.isInteger((cfg.thresholds as { lowMax?: unknown } | undefined)?.lowMax) &&
        Number((cfg.thresholds as { lowMax?: unknown }).lowMax) >= 0
          ? Number((cfg.thresholds as { lowMax?: unknown }).lowMax)
          : DEFAULT_CONFIG.thresholds.lowMax,
      mediumMax:
        Number.isInteger((cfg.thresholds as { mediumMax?: unknown } | undefined)?.mediumMax) &&
        Number((cfg.thresholds as { mediumMax?: unknown }).mediumMax) >= 0
          ? Number((cfg.thresholds as { mediumMax?: unknown }).mediumMax)
          : DEFAULT_CONFIG.thresholds.mediumMax,
    },
    policies: {
      default: isPolicy(policies.default) ? policies.default : DEFAULT_CONFIG.policies.default,
      agentDefaults: normalizePolicyMap(policies.agentDefaults),
      channelDefaults: normalizePolicyMap(policies.channelDefaults),
      triggerDefaults: {
        user: isPolicy((policies.triggerDefaults as Record<string, unknown> | undefined)?.user)
          ? ((policies.triggerDefaults as Record<string, unknown>).user as RoutePolicy)
          : DEFAULT_CONFIG.policies.triggerDefaults.user,
        heartbeat: isPolicy((policies.triggerDefaults as Record<string, unknown> | undefined)?.heartbeat)
          ? ((policies.triggerDefaults as Record<string, unknown>).heartbeat as RoutePolicy)
          : DEFAULT_CONFIG.policies.triggerDefaults.heartbeat,
        cron: isPolicy((policies.triggerDefaults as Record<string, unknown> | undefined)?.cron)
          ? ((policies.triggerDefaults as Record<string, unknown>).cron as RoutePolicy)
          : DEFAULT_CONFIG.policies.triggerDefaults.cron,
        memory: isPolicy((policies.triggerDefaults as Record<string, unknown> | undefined)?.memory)
          ? ((policies.triggerDefaults as Record<string, unknown>).memory as RoutePolicy)
          : DEFAULT_CONFIG.policies.triggerDefaults.memory,
      },
    },
    sessionStickiness: {
      enabled:
        typeof sessionStickiness.enabled === "boolean"
          ? sessionStickiness.enabled
          : DEFAULT_CONFIG.sessionStickiness.enabled,
      ttlMs:
        Number.isInteger(sessionStickiness.ttlMs) && Number(sessionStickiness.ttlMs) >= 1000
          ? Number(sessionStickiness.ttlMs)
          : DEFAULT_CONFIG.sessionStickiness.ttlMs,
      borderlineConfidenceMax:
        typeof sessionStickiness.borderlineConfidenceMax === "number"
          ? clamp(sessionStickiness.borderlineConfidenceMax, 0, 1)
          : DEFAULT_CONFIG.sessionStickiness.borderlineConfidenceMax,
      preserveHigherLane:
        typeof sessionStickiness.preserveHigherLane === "boolean"
          ? sessionStickiness.preserveHigherLane
          : DEFAULT_CONFIG.sessionStickiness.preserveHigherLane,
      maxEntries:
        Number.isInteger(sessionStickiness.maxEntries) && Number(sessionStickiness.maxEntries) > 0
          ? Number(sessionStickiness.maxEntries)
          : DEFAULT_CONFIG.sessionStickiness.maxEntries,
    },
    shadow: {
      enabled:
        typeof cfg.shadow === "object" && cfg.shadow && typeof (cfg.shadow as { enabled?: unknown }).enabled === "boolean"
          ? Boolean((cfg.shadow as { enabled?: unknown }).enabled)
          : DEFAULT_CONFIG.shadow.enabled,
      comparePolicies: normalizePolicyList((cfg.shadow as { comparePolicies?: unknown } | undefined)?.comparePolicies),
      maxComparisons:
        typeof cfg.shadow === "object" &&
        cfg.shadow &&
        Number.isInteger((cfg.shadow as { maxComparisons?: unknown }).maxComparisons) &&
        Number((cfg.shadow as { maxComparisons?: unknown }).maxComparisons) > 0
          ? Number((cfg.shadow as { maxComparisons?: unknown }).maxComparisons)
          : DEFAULT_CONFIG.shadow.maxComparisons,
    },
    skipRoutingPatterns: {
      systemCommands: toArray(skipRoutingPatterns.systemCommands).length
        ? toArray(skipRoutingPatterns.systemCommands)
        : DEFAULT_CONFIG.skipRoutingPatterns.systemCommands,
      systemPrompts: toArray(skipRoutingPatterns.systemPrompts).length
        ? toArray(skipRoutingPatterns.systemPrompts)
        : DEFAULT_CONFIG.skipRoutingPatterns.systemPrompts,
    },
    routingScope: {
      enabledAgents: toArray(routingScope.enabledAgents),
      disabledAgents: toArray(routingScope.disabledAgents),
      disabledChannels: toArray(routingScope.disabledChannels),
      disabledTriggers: toArray(routingScope.disabledTriggers),
      disabledSessionKeyPrefixes: toArray(routingScope.disabledSessionKeyPrefixes),
    },
    forceLanePatterns: {
      low: toArray(forceLanePatterns.low).length ? toArray(forceLanePatterns.low) : DEFAULT_CONFIG.forceLanePatterns.low,
      medium: toArray(forceLanePatterns.medium).length
        ? toArray(forceLanePatterns.medium)
        : DEFAULT_CONFIG.forceLanePatterns.medium,
      high: toArray(forceLanePatterns.high).length ? toArray(forceLanePatterns.high) : DEFAULT_CONFIG.forceLanePatterns.high,
    },
    signals: {
      simpleLow: toArray(signals.simpleLow).length ? toArray(signals.simpleLow) : DEFAULT_CONFIG.signals.simpleLow,
      latency: toArray(signals.latency).length ? toArray(signals.latency) : DEFAULT_CONFIG.signals.latency,
      cost: toArray(signals.cost).length ? toArray(signals.cost) : DEFAULT_CONFIG.signals.cost,
      quality: toArray(signals.quality).length ? toArray(signals.quality) : DEFAULT_CONFIG.signals.quality,
      code: toArray(signals.code).length ? toArray(signals.code) : DEFAULT_CONFIG.signals.code,
      compare: toArray(signals.compare).length ? toArray(signals.compare) : DEFAULT_CONFIG.signals.compare,
      risk: toArray(signals.risk).length ? toArray(signals.risk) : DEFAULT_CONFIG.signals.risk,
      architecture: toArray(signals.architecture).length
        ? toArray(signals.architecture)
        : DEFAULT_CONFIG.signals.architecture,
      structuredOutput: toArray(signals.structuredOutput).length
        ? toArray(signals.structuredOutput)
        : DEFAULT_CONFIG.signals.structuredOutput,
      recommendation: toArray(signals.recommendation).length
        ? toArray(signals.recommendation)
        : DEFAULT_CONFIG.signals.recommendation,
      longContext: toArray(signals.longContext).length ? toArray(signals.longContext) : DEFAULT_CONFIG.signals.longContext,
    },
    lanes: {
      low: mergeLaneConfig(lanes.low, DEFAULT_CONFIG.lanes.low),
      medium: mergeLaneConfig(lanes.medium, DEFAULT_CONFIG.lanes.medium),
      high: mergeLaneConfig(lanes.high, DEFAULT_CONFIG.lanes.high),
    },
    modelCatalog: Object.fromEntries(
      Object.entries({ ...DEFAULT_CONFIG.modelCatalog, ...modelCatalog }).map(([key, value]) => {
        const entry = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
        return [
          key,
          {
            structuredOutput: typeof entry.structuredOutput === "boolean" ? entry.structuredOutput : undefined,
            longContext: typeof entry.longContext === "boolean" ? entry.longContext : undefined,
            reasoningLevel: isLane(entry.reasoningLevel) ? entry.reasoningLevel : undefined,
            inputUsdPer1m:
              typeof entry.inputUsdPer1m === "number" && Number.isFinite(entry.inputUsdPer1m) && entry.inputUsdPer1m >= 0
                ? entry.inputUsdPer1m
                : undefined,
            outputUsdPer1m:
              typeof entry.outputUsdPer1m === "number" && Number.isFinite(entry.outputUsdPer1m) && entry.outputUsdPer1m >= 0
                ? entry.outputUsdPer1m
                : undefined,
            cacheReadUsdPer1m:
              typeof entry.cacheReadUsdPer1m === "number" &&
              Number.isFinite(entry.cacheReadUsdPer1m) &&
              entry.cacheReadUsdPer1m >= 0
                ? entry.cacheReadUsdPer1m
                : undefined,
            cacheWriteUsdPer1m:
              typeof entry.cacheWriteUsdPer1m === "number" &&
              Number.isFinite(entry.cacheWriteUsdPer1m) &&
              entry.cacheWriteUsdPer1m >= 0
                ? entry.cacheWriteUsdPer1m
                : undefined,
            notes: typeof entry.notes === "string" ? entry.notes : undefined,
          },
        ];
      }),
    ),
    audit: {
      enabled: typeof audit.enabled === "boolean" ? audit.enabled : DEFAULT_CONFIG.audit.enabled,
      dir: typeof audit.dir === "string" && audit.dir.trim() ? audit.dir.trim() : DEFAULT_CONFIG.audit.dir,
      file: typeof audit.file === "string" && audit.file.trim() ? audit.file.trim() : DEFAULT_CONFIG.audit.file,
      maxPromptChars:
        Number.isInteger(audit.maxPromptChars) && Number(audit.maxPromptChars) >= 32
          ? Number(audit.maxPromptChars)
          : DEFAULT_CONFIG.audit.maxPromptChars,
      maxBytes:
        Number.isInteger(audit.maxBytes) && Number(audit.maxBytes) >= 0
          ? Number(audit.maxBytes)
          : DEFAULT_CONFIG.audit.maxBytes,
      maxFiles:
        Number.isInteger(audit.maxFiles) && Number(audit.maxFiles) >= 1
          ? Number(audit.maxFiles)
          : DEFAULT_CONFIG.audit.maxFiles,
    },
    counters: {
      enabled: typeof counters.enabled === "boolean" ? counters.enabled : DEFAULT_CONFIG.counters.enabled,
      dir: typeof counters.dir === "string" && counters.dir.trim() ? counters.dir.trim() : DEFAULT_CONFIG.counters.dir,
      file:
        typeof counters.file === "string" && counters.file.trim() ? counters.file.trim() : DEFAULT_CONFIG.counters.file,
    },
    remoteJudge: {
      enabled: typeof remoteJudge.enabled === "boolean" ? remoteJudge.enabled : DEFAULT_CONFIG.remoteJudge.enabled,
      endpoint:
        typeof remoteJudge.endpoint === "string" && remoteJudge.endpoint.trim()
          ? remoteJudge.endpoint.trim()
          : DEFAULT_CONFIG.remoteJudge.endpoint,
      apiKey:
        typeof remoteJudge.apiKey === "string" && remoteJudge.apiKey.trim()
          ? remoteJudge.apiKey.trim()
          : DEFAULT_CONFIG.remoteJudge.apiKey,
      apiKeyEnv:
        typeof remoteJudge.apiKeyEnv === "string" && remoteJudge.apiKeyEnv.trim()
          ? remoteJudge.apiKeyEnv.trim()
          : DEFAULT_CONFIG.remoteJudge.apiKeyEnv,
      model:
        typeof remoteJudge.model === "string" && remoteJudge.model.trim()
          ? remoteJudge.model.trim()
          : DEFAULT_CONFIG.remoteJudge.model,
      timeoutMs:
        Number.isInteger(remoteJudge.timeoutMs) && Number(remoteJudge.timeoutMs) >= 500
          ? Number(remoteJudge.timeoutMs)
          : DEFAULT_CONFIG.remoteJudge.timeoutMs,
      maxPromptChars:
        Number.isInteger(remoteJudge.maxPromptChars) && Number(remoteJudge.maxPromptChars) >= 64
          ? Number(remoteJudge.maxPromptChars)
          : DEFAULT_CONFIG.remoteJudge.maxPromptChars,
      minConfidence:
        typeof remoteJudge.minConfidence === "number"
          ? clamp(remoteJudge.minConfidence, 0, 1)
          : DEFAULT_CONFIG.remoteJudge.minConfidence,
      maxConfidence:
        typeof remoteJudge.maxConfidence === "number"
          ? clamp(remoteJudge.maxConfidence, 0, 1)
          : DEFAULT_CONFIG.remoteJudge.maxConfidence,
      maxOutputTokens:
        Number.isInteger(remoteJudge.maxOutputTokens) && Number(remoteJudge.maxOutputTokens) >= 32
          ? Number(remoteJudge.maxOutputTokens)
          : DEFAULT_CONFIG.remoteJudge.maxOutputTokens,
      headers: Object.fromEntries(
        Object.entries(remoteHeaders)
          .filter(([key, value]) => key.trim() && typeof value === "string" && value.trim())
          .map(([key, value]) => [key.trim(), value.trim()]),
      ),
    },
    learnedRouter: {
      enabled:
        typeof learnedRouter.enabled === "boolean" ? learnedRouter.enabled : DEFAULT_CONFIG.learnedRouter.enabled,
      dir:
        typeof learnedRouter.dir === "string" && learnedRouter.dir.trim()
          ? learnedRouter.dir.trim()
          : DEFAULT_CONFIG.learnedRouter.dir,
      file:
        typeof learnedRouter.file === "string" && learnedRouter.file.trim()
          ? learnedRouter.file.trim()
          : DEFAULT_CONFIG.learnedRouter.file,
      minConfidence:
        typeof learnedRouter.minConfidence === "number"
          ? clamp(learnedRouter.minConfidence, 0, 1)
          : DEFAULT_CONFIG.learnedRouter.minConfidence,
      maxConfidence:
        typeof learnedRouter.maxConfidence === "number"
          ? clamp(learnedRouter.maxConfidence, 0, 1)
          : DEFAULT_CONFIG.learnedRouter.maxConfidence,
      maxExamples:
        Number.isInteger(learnedRouter.maxExamples) && Number(learnedRouter.maxExamples) > 0
          ? Number(learnedRouter.maxExamples)
          : DEFAULT_CONFIG.learnedRouter.maxExamples,
      k:
        Number.isInteger(learnedRouter.k) && Number(learnedRouter.k) > 0
          ? Number(learnedRouter.k)
          : DEFAULT_CONFIG.learnedRouter.k,
      minSimilarity:
        typeof learnedRouter.minSimilarity === "number"
          ? clamp(learnedRouter.minSimilarity, 0, 1)
          : DEFAULT_CONFIG.learnedRouter.minSimilarity,
      ignoreBudgetAdjusted:
        typeof learnedRouter.ignoreBudgetAdjusted === "boolean"
          ? learnedRouter.ignoreBudgetAdjusted
          : DEFAULT_CONFIG.learnedRouter.ignoreBudgetAdjusted,
      autoTrain: {
        enabled:
          typeof learnedRouterAutoTrain.enabled === "boolean"
            ? learnedRouterAutoTrain.enabled
            : DEFAULT_CONFIG.learnedRouter.autoTrain.enabled,
        minNewDecisions:
          Number.isInteger(learnedRouterAutoTrain.minNewDecisions) &&
          Number(learnedRouterAutoTrain.minNewDecisions) > 0
            ? Number(learnedRouterAutoTrain.minNewDecisions)
            : DEFAULT_CONFIG.learnedRouter.autoTrain.minNewDecisions,
        cooldownMs:
          Number.isInteger(learnedRouterAutoTrain.cooldownMs) && Number(learnedRouterAutoTrain.cooldownMs) >= 0
            ? Number(learnedRouterAutoTrain.cooldownMs)
            : DEFAULT_CONFIG.learnedRouter.autoTrain.cooldownMs,
        maxAuditLines:
          Number.isInteger(learnedRouterAutoTrain.maxAuditLines) &&
          Number(learnedRouterAutoTrain.maxAuditLines) > 0
            ? Number(learnedRouterAutoTrain.maxAuditLines)
            : DEFAULT_CONFIG.learnedRouter.autoTrain.maxAuditLines,
      },
    },
    health: {
      enabled: typeof health.enabled === "boolean" ? health.enabled : DEFAULT_CONFIG.health.enabled,
      maxEntries:
        Number.isInteger(health.maxEntries) && Number(health.maxEntries) > 0
          ? Number(health.maxEntries)
          : DEFAULT_CONFIG.health.maxEntries,
      sessionTtlMs:
        Number.isInteger(health.sessionTtlMs) && Number(health.sessionTtlMs) >= 60_000
          ? Number(health.sessionTtlMs)
          : DEFAULT_CONFIG.health.sessionTtlMs,
      recordSuccessClearsCooldown:
        typeof health.recordSuccessClearsCooldown === "boolean"
          ? health.recordSuccessClearsCooldown
          : DEFAULT_CONFIG.health.recordSuccessClearsCooldown,
      cooldownMs: {
        rateLimit:
          Number.isInteger(cooldownMs.rateLimit) && Number(cooldownMs.rateLimit) >= 1000
            ? Number(cooldownMs.rateLimit)
            : DEFAULT_CONFIG.health.cooldownMs.rateLimit,
        overloaded:
          Number.isInteger(cooldownMs.overloaded) && Number(cooldownMs.overloaded) >= 1000
            ? Number(cooldownMs.overloaded)
            : DEFAULT_CONFIG.health.cooldownMs.overloaded,
        timeout:
          Number.isInteger(cooldownMs.timeout) && Number(cooldownMs.timeout) >= 1000
            ? Number(cooldownMs.timeout)
            : DEFAULT_CONFIG.health.cooldownMs.timeout,
        billing:
          Number.isInteger(cooldownMs.billing) && Number(cooldownMs.billing) >= 1000
            ? Number(cooldownMs.billing)
            : DEFAULT_CONFIG.health.cooldownMs.billing,
      },
    },
    feedback: {
      enabled: typeof feedback.enabled === "boolean" ? feedback.enabled : DEFAULT_CONFIG.feedback.enabled,
      windowMs:
        Number.isInteger(feedback.windowMs) && Number(feedback.windowMs) >= 1000
          ? Number(feedback.windowMs)
          : DEFAULT_CONFIG.feedback.windowMs,
      maxEntries:
        Number.isInteger(feedback.maxEntries) && Number(feedback.maxEntries) > 0
          ? Number(feedback.maxEntries)
          : DEFAULT_CONFIG.feedback.maxEntries,
      retrySignals: toArray(feedback.retrySignals).length
        ? toArray(feedback.retrySignals)
        : DEFAULT_CONFIG.feedback.retrySignals,
      deepenSignals: toArray(feedback.deepenSignals).length
        ? toArray(feedback.deepenSignals)
        : DEFAULT_CONFIG.feedback.deepenSignals,
      preserveHigherLane:
        typeof feedback.preserveHigherLane === "boolean"
          ? feedback.preserveHigherLane
          : DEFAULT_CONFIG.feedback.preserveHigherLane,
      upgradePolicyToQuality:
        typeof feedback.upgradePolicyToQuality === "boolean"
          ? feedback.upgradePolicyToQuality
          : DEFAULT_CONFIG.feedback.upgradePolicyToQuality,
    },
    budget: {
      enabled: typeof budget.enabled === "boolean" ? budget.enabled : DEFAULT_CONFIG.budget.enabled,
      dir: typeof budget.dir === "string" && budget.dir.trim() ? budget.dir.trim() : DEFAULT_CONFIG.budget.dir,
      file: typeof budget.file === "string" && budget.file.trim() ? budget.file.trim() : DEFAULT_CONFIG.budget.file,
      dailyUsdLimit:
        typeof budget.dailyUsdLimit === "number" && Number.isFinite(budget.dailyUsdLimit) && budget.dailyUsdLimit >= 0
          ? budget.dailyUsdLimit
          : DEFAULT_CONFIG.budget.dailyUsdLimit,
      sessionUsdLimit:
        typeof budget.sessionUsdLimit === "number" &&
        Number.isFinite(budget.sessionUsdLimit) &&
        budget.sessionUsdLimit >= 0
          ? budget.sessionUsdLimit
          : DEFAULT_CONFIG.budget.sessionUsdLimit,
      maxHighLaneRequestsPerDay:
        Number.isInteger(budget.maxHighLaneRequestsPerDay) && Number(budget.maxHighLaneRequestsPerDay) >= 0
          ? Number(budget.maxHighLaneRequestsPerDay)
          : DEFAULT_CONFIG.budget.maxHighLaneRequestsPerDay,
      maxHighLaneRequestsPerSession:
        Number.isInteger(budget.maxHighLaneRequestsPerSession) && Number(budget.maxHighLaneRequestsPerSession) >= 0
          ? Number(budget.maxHighLaneRequestsPerSession)
          : DEFAULT_CONFIG.budget.maxHighLaneRequestsPerSession,
      preferCostPolicyWhenLimited:
        typeof budget.preferCostPolicyWhenLimited === "boolean"
          ? budget.preferCostPolicyWhenLimited
          : DEFAULT_CONFIG.budget.preferCostPolicyWhenLimited,
      maxLaneOnBudgetExceeded: isLane(budget.maxLaneOnBudgetExceeded)
        ? budget.maxLaneOnBudgetExceeded
        : DEFAULT_CONFIG.budget.maxLaneOnBudgetExceeded,
      maxLaneOnQuotaExceeded: isLane(budget.maxLaneOnQuotaExceeded)
        ? budget.maxLaneOnQuotaExceeded
        : DEFAULT_CONFIG.budget.maxLaneOnQuotaExceeded,
    },
  };
}

function hasExplicitLaneConfig(raw: unknown): boolean {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return false;
  }
  const lanes = (raw as { lanes?: unknown }).lanes;
  return Boolean(lanes && typeof lanes === "object" && !Array.isArray(lanes) && Object.keys(lanes).length > 0);
}

export function laneRank(lane: RouteLane): number {
  return lane === "low" ? 0 : lane === "medium" ? 1 : 2;
}

function normalizeModelSelection(value: AgentModelConfigValue | undefined): { primary: string; fallbacks: string[] } {
  if (typeof value === "string") {
    return { primary: value.trim(), fallbacks: [] };
  }
  const primary = typeof value?.primary === "string" ? value.primary.trim() : "";
  const fallbacks = Array.isArray(value?.fallbacks)
    ? value.fallbacks.filter((item): item is string => typeof item === "string" && item.trim())
    : [];
  return { primary, fallbacks };
}

function listConfiguredModelRefs(config: OpenClawPluginApi["config"]): string[] {
  const defaults = config?.agents?.defaults;
  const selection = normalizeModelSelection(defaults?.model as AgentModelConfigValue | undefined);
  const configured = defaults?.models && typeof defaults.models === "object" ? Object.keys(defaults.models) : [];
  return [...new Set([selection.primary, ...selection.fallbacks, ...configured].filter((item) => item.trim()))];
}

function classifyConfiguredModelRef(ref: string): RouteLane {
  const text = ref.toLowerCase();
  if (/(mini|nano|flash|haiku|3\.5|small|lite|auto)/.test(text)) {
    return "low";
  }
  if (/(opus|thinking|reasoning|pro\b|o1|o3|r1|gpt-5\.1|gpt-5\.2|gpt-5\.3|gpt-5\.4|sonnet-4-5)/.test(text)) {
    return "high";
  }
  return "medium";
}

function findFirstLane(refs: string[], lane: RouteLane): string | undefined {
  return refs.find((ref) => classifyConfiguredModelRef(ref) === lane);
}

function buildLaneTarget(primary: string, fallbacks: string[]): LaneTarget {
  return {
    primary,
    fallbacks: [...new Set(fallbacks.filter((item) => item.trim() && item !== primary))],
  };
}

function deriveLanesFromConfiguredModels(
  config: OpenClawPluginApi["config"],
  fallbackLanes: RouterConfig["lanes"],
): RouterConfig["lanes"] {
  const refs = listConfiguredModelRefs(config);
  if (refs.length === 0) {
    return fallbackLanes;
  }

  const selection = normalizeModelSelection(config?.agents?.defaults?.model as AgentModelConfigValue | undefined);
  const primary = selection.primary || refs[0] || fallbackLanes.medium.balanced.primary;
  const low = findFirstLane(refs, "low") || refs.at(-1) || primary;
  const medium = findFirstLane(refs, "medium") || primary;
  const high = findFirstLane(refs, "high") || primary;

  return {
    low: {
      quality: buildLaneTarget(medium || primary, [low, high, ...refs]),
      balanced: buildLaneTarget(low, [medium, primary, ...refs]),
      cost: buildLaneTarget(low, [medium, ...refs]),
      latency: buildLaneTarget(low, [medium, primary, ...refs]),
    },
    medium: {
      quality: buildLaneTarget(high, [medium, primary, ...refs]),
      balanced: buildLaneTarget(medium, [primary, low, ...refs]),
      cost: buildLaneTarget(low, [medium, primary, ...refs]),
      latency: buildLaneTarget(medium, [low, primary, ...refs]),
    },
    high: {
      quality: buildLaneTarget(high, [primary, medium, ...refs]),
      balanced: buildLaneTarget(high, [primary, medium, ...refs]),
      cost: buildLaneTarget(medium, [low, primary, high, ...refs]),
      latency: buildLaneTarget(medium, [high, primary, low, ...refs]),
    },
  };
}

export function resolveEffectiveConfig(api: OpenClawPluginApi): RouterConfig {
  const cfg = mergeConfig(api.pluginConfig);
  if (hasExplicitLaneConfig(api.pluginConfig)) {
    return cfg;
  }
  const runtimeConfig = api.runtime.config.loadConfig();
  return {
    ...cfg,
    lanes: deriveLanesFromConfiguredModels(runtimeConfig, cfg.lanes),
  };
}
