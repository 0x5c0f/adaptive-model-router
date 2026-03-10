import { isTrigger, laneRank } from "./config.js";
import { clamp, containsStructuralJoiners, hasAny, normalizeText } from "./text.js";
import type {
  HealthStateFile,
  PickResult,
  PolicyContext,
  RouteDecision,
  RouteLane,
  RoutePolicy,
  RouteRequirements,
  RouterConfig,
  SelectionFallback,
  ShadowComparison,
} from "./types.js";

export function shouldSkipRouting(prompt: string, cfg: RouterConfig, sessionKey?: string): { reason: string; matched: string } | null {
  const raw = String(prompt || "").trim();
  const key = String(sessionKey || "").trim();
  if (key.startsWith("temp:")) {
    return { reason: "temp-session", matched: key };
  }
  for (const prefix of cfg.routingScope.disabledSessionKeyPrefixes) {
    const needle = String(prefix || "").trim();
    if (needle && key.startsWith(needle)) {
      return { reason: "scope-session-prefix", matched: prefix };
    }
  }
  if (!raw) return null;
  const text = normalizeText(raw);
  for (const item of cfg.skipRoutingPatterns.systemCommands) {
    const needle = normalizeText(item).trim();
    if (!needle) continue;
    if (text === needle || (text.startsWith(`${needle} `) && raw.length <= 64)) {
      return { reason: "system-command", matched: item };
    }
  }
  for (const item of cfg.skipRoutingPatterns.systemPrompts) {
    const needle = normalizeText(item).trim();
    if (needle && text.includes(needle)) {
      return { reason: "system-prompt", matched: item };
    }
  }
  return null;
}

export function shouldSkipRoutingForContext(
  cfg: RouterConfig,
  context: { agentId?: string; channelId?: string; trigger?: string; sessionKey?: string } = {},
): { reason: string; matched: string } | null {
  const agentId = String(context.agentId || "").trim();
  const channelId = String(context.channelId || "").trim();
  const trigger = String(context.trigger || "").trim();
  const sessionKey = String(context.sessionKey || "").trim();

  if (cfg.routingScope.enabledAgents.length > 0 && (!agentId || !cfg.routingScope.enabledAgents.includes(agentId))) {
    return { reason: "scope-agent-not-enabled", matched: agentId || "(missing)" };
  }
  if (agentId && cfg.routingScope.disabledAgents.includes(agentId)) {
    return { reason: "scope-agent-disabled", matched: agentId };
  }
  if (channelId && cfg.routingScope.disabledChannels.includes(channelId)) {
    return { reason: "scope-channel-disabled", matched: channelId };
  }
  if (trigger && cfg.routingScope.disabledTriggers.includes(trigger)) {
    return { reason: "scope-trigger-disabled", matched: trigger };
  }
  for (const prefix of cfg.routingScope.disabledSessionKeyPrefixes) {
    const needle = String(prefix || "").trim();
    if (needle && sessionKey.startsWith(needle)) {
      return { reason: "scope-session-prefix", matched: prefix };
    }
  }
  return null;
}

export function inferPolicy(
  prompt: string,
  cfg: RouterConfig,
  context: PolicyContext = {},
): { policy: RoutePolicy; source: RouteDecision["policySource"] } {
  const text = normalizeText(prompt);
  if (hasAny(text, cfg.signals.latency)) return { policy: "latency", source: "prompt" };
  if (hasAny(text, cfg.signals.cost)) return { policy: "cost", source: "prompt" };
  if (hasAny(text, cfg.signals.quality)) return { policy: "quality", source: "prompt" };
  if (context.agentId && cfg.policies.agentDefaults[context.agentId]) {
    return { policy: cfg.policies.agentDefaults[context.agentId], source: "agent" };
  }
  if (context.channelId && cfg.policies.channelDefaults[context.channelId]) {
    return { policy: cfg.policies.channelDefaults[context.channelId], source: "channel" };
  }
  if (context.trigger && isTrigger(context.trigger) && cfg.policies.triggerDefaults[context.trigger]) {
    return { policy: cfg.policies.triggerDefaults[context.trigger] as RoutePolicy, source: "trigger" };
  }
  return { policy: cfg.policies.default, source: "default" };
}

export function inferRequirements(prompt: string, cfg: RouterConfig): RouteRequirements {
  const text = normalizeText(prompt);
  return {
    needsStructuredOutput: hasAny(text, cfg.signals.structuredOutput),
    needsDeepReasoning:
      hasAny(text, cfg.signals.compare) ||
      hasAny(text, cfg.signals.risk) ||
      hasAny(text, cfg.signals.architecture) ||
      hasAny(text, cfg.signals.recommendation),
    needsLongContext: prompt.length >= 3000 || hasAny(text, cfg.signals.longContext),
  };
}

export function classifyPrompt(prompt: string, cfg: RouterConfig, context: PolicyContext = {}): Omit<RouteDecision, "stickyApplied"> {
  const text = normalizeText(prompt);
  const policyDecision = inferPolicy(prompt, cfg, context);
  const policy = policyDecision.policy;
  const requirements = inferRequirements(prompt, cfg);

  if (hasAny(text, cfg.forceLanePatterns.low)) {
    return {
      lane: "low",
      policy,
      policySource: policyDecision.source,
      confidence: 0.95,
      source: "local",
      reason: "force:low",
      requirements,
    };
  }
  if (hasAny(text, cfg.forceLanePatterns.high)) {
    return {
      lane: "high",
      policy,
      policySource: policyDecision.source,
      confidence: 0.95,
      source: "local",
      reason: "force:high",
      requirements,
    };
  }
  if (hasAny(text, cfg.forceLanePatterns.medium)) {
    return {
      lane: "medium",
      policy,
      policySource: policyDecision.source,
      confidence: 0.9,
      source: "local",
      reason: "force:medium",
      requirements,
    };
  }

  const groups = {
    simpleLow: hasAny(text, cfg.signals.simpleLow),
    code: hasAny(text, cfg.signals.code),
    compare: hasAny(text, cfg.signals.compare),
    risk: hasAny(text, cfg.signals.risk),
    architecture: hasAny(text, cfg.signals.architecture),
    structuredOutput: hasAny(text, cfg.signals.structuredOutput),
    recommendation: hasAny(text, cfg.signals.recommendation),
  };
  const complexHit =
    groups.code || groups.compare || groups.risk || groups.architecture || groups.structuredOutput || groups.recommendation;

  if (groups.simpleLow && !complexHit) {
    return {
      lane: "low",
      policy,
      policySource: policyDecision.source,
      confidence: 0.82,
      source: "local",
      reason: "strict-low",
      requirements,
    };
  }

  let score = 0;
  if (groups.code) score += 2;
  if (groups.compare) score += 2;
  if (groups.risk) score += 2;
  if (groups.architecture) score += 2;
  if (groups.structuredOutput) score += 1;
  if (groups.recommendation) score += 1;
  if (prompt.length >= 120) score += 1;
  if (prompt.length >= 240) score += 1;
  if (prompt.length >= 1200) score += 1;
  if (containsStructuralJoiners(prompt)) score += 1;
  if (policy === "quality") score += 1;
  if (requirements.needsLongContext) score += 1;
  if (requirements.needsDeepReasoning) score += 1;

  let lane: RouteLane = "high";
  let dist = 0;
  if (score <= cfg.thresholds.lowMax) {
    lane = "low";
    dist = cfg.thresholds.lowMax - score;
  } else if (score <= cfg.thresholds.mediumMax) {
    lane = "medium";
    dist = Math.min(score - (cfg.thresholds.lowMax + 1), cfg.thresholds.mediumMax - score);
  } else {
    lane = "high";
    dist = score - (cfg.thresholds.mediumMax + 1);
  }

  if (cfg.preferHigherWhenUncertain && dist <= 0) {
    if (lane === "low" && complexHit) lane = "medium";
    else if (lane === "medium" && (groups.architecture || (groups.compare && groups.risk))) lane = "high";
  }

  if (lane === "low" && groups.code) {
    lane = "medium";
  }
  if (lane !== "high" && requirements.needsDeepReasoning) {
    lane = lane === "low" ? "medium" : lane;
  }

  return {
    lane,
    policy,
    policySource: policyDecision.source,
    confidence: clamp(0.55 + 0.12 * Math.max(0, dist), 0.55, 0.95),
    source: "local",
    reason: `score:${score}`,
    requirements,
  };
}

export function splitModelRef(ref: string): { providerOverride?: string; modelOverride?: string } | null {
  const trimmed = String(ref || "").trim();
  if (!trimmed) return null;
  const slash = trimmed.indexOf("/");
  if (slash <= 0) {
    return { modelOverride: trimmed };
  }
  return {
    providerOverride: trimmed.slice(0, slash),
    modelOverride: trimmed.slice(slash + 1),
  };
}

function resolveCandidates(cfg: RouterConfig, lane: RouteLane, policy: RoutePolicy): string[] {
  const target = cfg.lanes[lane][policy] ?? cfg.lanes[lane].balanced;
  return [target.primary, ...target.fallbacks].filter((item) => item.trim());
}

function fallbackPolicyOrder(requested: RoutePolicy): RoutePolicy[] {
  return [...new Set([requested, "balanced", "quality", "latency", "cost"])];
}

function fallbackLaneOrder(requested: RouteLane): RouteLane[] {
  if (requested === "high") {
    return ["high", "medium", "low"];
  }
  if (requested === "medium") {
    return ["medium", "high", "low"];
  }
  return ["low", "medium", "high"];
}

function buildTargetSearchOrder(requestedLane: RouteLane, requestedPolicy: RoutePolicy): Array<{
  lane: RouteLane;
  policy: RoutePolicy;
}> {
  const order: Array<{ lane: RouteLane; policy: RoutePolicy }> = [];
  for (const lane of fallbackLaneOrder(requestedLane)) {
    for (const policy of fallbackPolicyOrder(requestedPolicy)) {
      order.push({ lane, policy });
    }
  }
  return order;
}

function buildSelectionFallback(
  requestedLane: RouteLane,
  requestedPolicy: RoutePolicy,
  selectedLane: RouteLane,
  selectedPolicy: RoutePolicy,
  mode: SelectionFallback["mode"],
): SelectionFallback | undefined {
  if (requestedLane === selectedLane && requestedPolicy === selectedPolicy && mode === "alternative_target") {
    return undefined;
  }
  return {
    requestedLane,
    requestedPolicy,
    selectedLane,
    selectedPolicy,
    mode,
  };
}

function activeCooldownForRef(healthState: HealthStateFile | undefined, ref: string, now: number) {
  if (!healthState) {
    return null;
  }
  const entry = healthState.models[ref];
  if (!entry || !Number.isFinite(entry.cooldownUntil) || entry.cooldownUntil <= now) {
    return null;
  }
  return entry;
}

export function pickEligibleModel(
  cfg: RouterConfig,
  lane: RouteLane,
  policy: RoutePolicy,
  requirements: RouteRequirements,
  healthState?: HealthStateFile,
): PickResult {
  const now = Date.now();
  const cooledEligible: Array<{
    ref: string;
    lane: RouteLane;
    policy: RoutePolicy;
    cooldown: NonNullable<ReturnType<typeof activeCooldownForRef>>;
  }> = [];
  const cooldownSkips: PickResult["cooldownSkips"] = [];
  let relaxedFallback: { ref: string; lane: RouteLane; policy: RoutePolicy } | null = null;

  for (const target of buildTargetSearchOrder(lane, policy)) {
    const candidates = resolveCandidates(cfg, target.lane, target.policy);
    for (const ref of candidates) {
      const meta = cfg.modelCatalog[ref];
      const capabilityOk =
        !(requirements.needsStructuredOutput && meta?.structuredOutput === false) &&
        !(requirements.needsLongContext && meta?.longContext === false) &&
        !(requirements.needsDeepReasoning && meta?.reasoningLevel && laneRank(meta.reasoningLevel) < 1);
      if (!capabilityOk) {
        if (!relaxedFallback) {
          relaxedFallback = { ref, lane: target.lane, policy: target.policy };
        }
        continue;
      }
      const cooldown = activeCooldownForRef(healthState, ref, now);
      if (cooldown) {
        cooledEligible.push({ ref, lane: target.lane, policy: target.policy, cooldown });
        cooldownSkips.push({
          ref,
          reason: cooldown.reason,
          cooldownUntil: cooldown.cooldownUntil,
        });
        continue;
      }
      return {
        ref,
        cooldownSkips,
        selectedLane: target.lane,
        selectedPolicy: target.policy,
        selectionFallback: buildSelectionFallback(lane, policy, target.lane, target.policy, "alternative_target"),
      };
    }
  }
  if (cooledEligible.length > 0) {
    const selected = cooledEligible.toSorted((a, b) => a.cooldown.cooldownUntil - b.cooldown.cooldownUntil)[0];
    return {
      ref: selected?.ref || "",
      cooldownSkips,
      selectedLane: selected?.lane || lane,
      selectedPolicy: selected?.policy || policy,
      selectionFallback: selected
        ? buildSelectionFallback(lane, policy, selected.lane, selected.policy, "cooled_candidate")
        : undefined,
    };
  }
  if (relaxedFallback) {
    return {
      ref: relaxedFallback.ref,
      cooldownSkips,
      selectedLane: relaxedFallback.lane,
      selectedPolicy: relaxedFallback.policy,
      selectionFallback: buildSelectionFallback(
        lane,
        policy,
        relaxedFallback.lane,
        relaxedFallback.policy,
        "requirements_relaxed",
      ),
    };
  }
  return {
    ref: "",
    cooldownSkips,
    selectedLane: lane,
    selectedPolicy: policy,
  };
}

export function pickEligibleModelRef(
  cfg: RouterConfig,
  lane: RouteLane,
  policy: RoutePolicy,
  requirements: RouteRequirements,
  healthState?: HealthStateFile,
): string {
  return pickEligibleModel(cfg, lane, policy, requirements, healthState).ref;
}

export function buildShadowComparisons(cfg: RouterConfig, decision: RouteDecision): ShadowComparison[] {
  if (!cfg.shadow.enabled) {
    return [];
  }
  const comparisons: ShadowComparison[] = [];
  for (const policy of cfg.shadow.comparePolicies) {
    if (policy === decision.policy) {
      continue;
    }
    const ref = pickEligibleModelRef(cfg, decision.lane, policy, decision.requirements);
    const override = splitModelRef(ref);
    comparisons.push({
      policy,
      ref,
      providerOverride: override?.providerOverride || "",
      modelOverride: override?.modelOverride || "",
    });
    if (comparisons.length >= cfg.shadow.maxComparisons) {
      break;
    }
  }
  return comparisons;
}
