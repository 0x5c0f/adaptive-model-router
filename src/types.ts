export type RouteLane = "low" | "medium" | "high";
export type RoutePolicy = "quality" | "balanced" | "cost" | "latency";
export type Trigger = "user" | "heartbeat" | "cron" | "memory";
export type RoutePolicySource = "prompt" | "agent" | "channel" | "trigger" | "default";

export type LaneTarget = {
  primary: string;
  fallbacks: string[];
};

export type LaneConfig = Record<RoutePolicy, LaneTarget>;

export type ModelCapabilities = {
  structuredOutput?: boolean;
  longContext?: boolean;
  reasoningLevel?: RouteLane;
  inputUsdPer1m?: number;
  outputUsdPer1m?: number;
  cacheReadUsdPer1m?: number;
  cacheWriteUsdPer1m?: number;
  notes?: string;
};

export type RouterConfig = {
  debug: boolean;
  preferHigherWhenUncertain: boolean;
  thresholds: {
    lowMax: number;
    mediumMax: number;
  };
  policies: {
    default: RoutePolicy;
    agentDefaults: Record<string, RoutePolicy>;
    channelDefaults: Record<string, RoutePolicy>;
    triggerDefaults: Partial<Record<Trigger, RoutePolicy>>;
  };
  sessionStickiness: {
    enabled: boolean;
    ttlMs: number;
    borderlineConfidenceMax: number;
    preserveHigherLane: boolean;
    maxEntries: number;
  };
  shadow: {
    enabled: boolean;
    comparePolicies: RoutePolicy[];
    maxComparisons: number;
  };
  skipRoutingPatterns: {
    systemCommands: string[];
    systemPrompts: string[];
  };
  routingScope: {
    enabledAgents: string[];
    disabledAgents: string[];
    disabledChannels: string[];
    disabledTriggers: string[];
    disabledSessionKeyPrefixes: string[];
  };
  forceLanePatterns: Record<RouteLane, string[]>;
  signals: {
    simpleLow: string[];
    latency: string[];
    cost: string[];
    quality: string[];
    code: string[];
    compare: string[];
    risk: string[];
    architecture: string[];
    structuredOutput: string[];
    recommendation: string[];
    longContext: string[];
  };
  lanes: Record<RouteLane, LaneConfig>;
  modelCatalog: Record<string, ModelCapabilities>;
  audit: {
    enabled: boolean;
    dir: string;
    file: string;
    maxPromptChars: number;
    maxBytes: number;
    maxFiles: number;
  };
  counters: {
    enabled: boolean;
    dir: string;
    file: string;
  };
  remoteJudge: {
    enabled: boolean;
    endpoint: string;
    apiKey: string;
    apiKeyEnv: string;
    model: string;
    timeoutMs: number;
    maxPromptChars: number;
    minConfidence: number;
    maxConfidence: number;
    maxOutputTokens: number;
    headers: Record<string, string>;
  };
  learnedRouter: {
    enabled: boolean;
    dir: string;
    file: string;
    minConfidence: number;
    maxConfidence: number;
    maxExamples: number;
    k: number;
    minSimilarity: number;
    ignoreBudgetAdjusted: boolean;
    autoTrain: {
      enabled: boolean;
      minNewDecisions: number;
      cooldownMs: number;
      maxAuditLines: number;
    };
  };
  health: {
    enabled: boolean;
    maxEntries: number;
    sessionTtlMs: number;
    recordSuccessClearsCooldown: boolean;
    cooldownMs: {
      rateLimit: number;
      overloaded: number;
      timeout: number;
      billing: number;
    };
  };
  feedback: {
    enabled: boolean;
    windowMs: number;
    maxEntries: number;
    retrySignals: string[];
    deepenSignals: string[];
    preserveHigherLane: boolean;
    upgradePolicyToQuality: boolean;
  };
  budget: {
    enabled: boolean;
    dir: string;
    file: string;
    dailyUsdLimit: number;
    sessionUsdLimit: number;
    maxHighLaneRequestsPerDay: number;
    maxHighLaneRequestsPerSession: number;
    preferCostPolicyWhenLimited: boolean;
    maxLaneOnBudgetExceeded: RouteLane;
    maxLaneOnQuotaExceeded: RouteLane;
  };
};

export type RouteRequirements = {
  needsStructuredOutput: boolean;
  needsDeepReasoning: boolean;
  needsLongContext: boolean;
};

export type RouteDecision = {
  lane: RouteLane;
  policy: RoutePolicy;
  policySource: RoutePolicySource;
  confidence: number;
  source: "local" | "remote";
  reason: string;
  requirements: RouteRequirements;
  stickyApplied: boolean;
};

export type LearnedRouterModelExample = {
  promptPreview: string;
  lane: RouteLane;
  weight: number;
  tokens: string[];
};

export type LearnedRouterModelFile = {
  version: 1;
  builtAt: string;
  sourceAudit: string;
  examples: LearnedRouterModelExample[];
};

export type LearnedRouterResult = {
  attempted: boolean;
  applied: boolean;
  decision: Omit<RouteDecision, "stickyApplied">;
  predictedLane?: RouteLane;
  topSimilarity?: number;
  neighbors: Array<{ lane: RouteLane; similarity: number }>;
  modelPath: string;
  error?: string;
};

export type LearnedRouterTrainStateFile = {
  version: 1;
  lastAttemptAt: number;
  lastSuccessAt: number;
  lastTrainedDecisionCount: number;
};

export type ShadowComparison = {
  policy: RoutePolicy;
  providerOverride: string;
  modelOverride: string;
  ref: string;
};

export type PolicyContext = {
  trigger?: string;
  agentId?: string;
  channelId?: string;
};

export type AgentModelConfigValue =
  | string
  | {
      primary?: string;
      fallbacks?: string[];
    };

export type SessionStateEntry = {
  sessionKey: string;
  lane: RouteLane;
  policy: RoutePolicy;
  updatedAt: number;
};

export type SessionStateFile = {
  version: 1;
  sessions: Record<string, SessionStateEntry>;
};

export type FeedbackSignalType = "retry" | "deepen";

export type FeedbackStateEntry = {
  sessionKey: string;
  lane: RouteLane;
  policy: RoutePolicy;
  modelRef: string;
  updatedAt: number;
};

export type FeedbackStateFile = {
  version: 1;
  sessions: Record<string, FeedbackStateEntry>;
};

export type FeedbackAdjustment = {
  applied: boolean;
  signal?: FeedbackSignalType;
  matched?: string;
  previousLane?: RouteLane;
  previousPolicy?: RoutePolicy;
  decision: Omit<RouteDecision, "stickyApplied">;
};

export type BudgetReason = "daily_usd" | "session_usd" | "daily_high_lane" | "session_high_lane";

export type BudgetDayEntry = {
  date: string;
  usd: number;
  decisions: number;
  highLaneDecisions: number;
  byLane: Record<RouteLane, number>;
  byModel: Record<string, number>;
  updatedAt: number;
};

export type BudgetSessionEntry = {
  sessionKey: string;
  usd: number;
  decisions: number;
  highLaneDecisions: number;
  updatedAt: number;
};

export type BudgetStateFile = {
  version: 1;
  days: Record<string, BudgetDayEntry>;
  sessions: Record<string, BudgetSessionEntry>;
};

export type BudgetAdjustment = {
  applied: boolean;
  reason?: BudgetReason;
  previousLane: RouteLane;
  previousPolicy: RoutePolicy;
  decision: Omit<RouteDecision, "stickyApplied">;
  dailyUsd: number;
  sessionUsd: number;
  dayHighLaneDecisions: number;
  sessionHighLaneDecisions: number;
};

export type CounterTotals = {
  decisions: number;
  skipped: number;
  llmInputs: number;
  stickyApplied: number;
  shadowComparisons: number;
  cooldownSkips: number;
  feedbackSignals: number;
  budgetDowngrades: number;
  learnedApplied: number;
};

export type RouteCountersFile = {
  version: 1;
  updatedAt: string;
  totals: CounterTotals;
  byLane: Record<RouteLane, number>;
  byPolicy: Record<RoutePolicy, number>;
  byPolicySource: Record<RoutePolicySource, number>;
  byTrigger: Record<string, number>;
  byModel: Record<string, number>;
  bySkipReason: Record<string, number>;
  byHealthReason: Record<HealthReason, number>;
  byFeedbackSignal: Record<FeedbackSignalType, number>;
  byBudgetReason: Record<BudgetReason, number>;
  byLearnedLane: Record<RouteLane, number>;
};

export type CounterEventPayload =
  | {
      type: "route_decision";
      lane: RouteLane;
      policy: RoutePolicy;
      policySource: RoutePolicySource;
      trigger?: string;
      selectedRef?: string;
      stickyApplied?: boolean;
      shadowComparisons?: ShadowComparison[];
      cooldownSkips?: CooldownSkip[];
      feedbackSignal?: FeedbackSignalType;
      budgetReason?: BudgetReason;
      learnedLane?: RouteLane;
      selectionFallback?: SelectionFallback;
    }
  | {
      type: "route_skipped";
      trigger?: string;
      reason?: string;
    }
  | {
      type: "llm_input";
      trigger?: string;
    };

export type EvalSummary = {
  path: string;
  paths: string[];
  scannedLines: number;
  decisions: number;
  skipped: number;
  llmInputs: number;
  stickyApplied: number;
  shadowDecisions: number;
  averageShadowComparisons: number;
  firstTs: string;
  lastTs: string;
  byLane: Record<RouteLane, number>;
  byPolicy: Record<RoutePolicy, number>;
  byPolicySource: Record<RoutePolicySource, number>;
  byTrigger: Record<string, number>;
  byModel: Record<string, number>;
  bySkipReason: Record<string, number>;
  byHealthReason: Record<HealthReason, number>;
  byFeedbackSignal: Record<FeedbackSignalType, number>;
  byBudgetReason: Record<BudgetReason, number>;
  byLearnedLane: Record<RouteLane, number>;
};

export type AuditQueryOptions = {
  limit: number;
  types: string[];
  session: string;
  trigger: string;
  contains: string;
  since: string;
  includeArchives: boolean;
};

export type AuditQuerySummary = {
  path: string;
  paths: string[];
  scannedLines: number;
  matchedLines: number;
  firstTs: string;
  lastTs: string;
  filters: AuditQueryOptions;
  matches: Array<Record<string, unknown>>;
};

export type CalibrationSummary = {
  path: string;
  scannedLines: number;
  currentThresholds: {
    lowMax: number;
    mediumMax: number;
  };
  suggestedThresholds: {
    lowMax: number;
    mediumMax: number;
  };
  laneDecisions: Record<RouteLane, number>;
  feedbackSignals: Record<FeedbackSignalType, number>;
  feedbackByPreviousLane: Record<RouteLane, number>;
  budgetReasons: Record<BudgetReason, number>;
  recommendations: string[];
};

export type RemoteJudgeResult = {
  attempted: boolean;
  applied: boolean;
  decision: Omit<RouteDecision, "stickyApplied">;
  model: string;
  endpoint: string;
  rawResponse?: string;
  remoteLane?: RouteLane;
  remoteConfidence?: number;
  reason?: string;
  error?: string;
};

export type HealthReason = "rate_limit" | "overloaded" | "timeout" | "billing";

export type HealthStateEntry = {
  ref: string;
  reason: HealthReason;
  cooldownUntil: number;
  updatedAt: number;
  lastError?: string;
};

export type SessionModelEntry = {
  sessionKey: string;
  ref: string;
  updatedAt: number;
};

export type HealthStateFile = {
  version: 1;
  models: Record<string, HealthStateEntry>;
  sessions: Record<string, SessionModelEntry>;
};

export type CooldownSkip = {
  ref: string;
  reason: HealthReason;
  cooldownUntil: number;
};

export type SelectionFallback = {
  requestedLane: RouteLane;
  requestedPolicy: RoutePolicy;
  selectedLane: RouteLane;
  selectedPolicy: RoutePolicy;
  mode: "alternative_target" | "cooled_candidate" | "requirements_relaxed";
};

export type PickResult = {
  ref: string;
  cooldownSkips: CooldownSkip[];
  selectedLane: RouteLane;
  selectedPolicy: RoutePolicy;
  selectionFallback?: SelectionFallback;
};
