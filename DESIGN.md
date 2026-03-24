# Adaptive Model Router Design

## Summary

`adaptive-model-router` is an OpenClaw plugin for per-request model routing.

It provides a layered router with:

- lane routing: `low / medium / high`
- tradeoff policy: `quality / balanced / cost / latency`
- policy overrides by `agent / channel / trigger`
- capability-aware target selection
- session stickiness to reduce model flapping
- shadow comparisons for offline evaluation
- structured audit logs for offline evaluation
- persistent route counters and CLI evaluation reports
- optional remote judge for borderline prompts
- local health cooldowns for temporarily failing models
- feedback loops from user retries and deepen follow-ups

This design intentionally keeps the routing decision inside `before_model_resolve` so the plugin remains low-risk and easy to disable.

## Why This Plugin

This plugin focuses on production routing concerns that are often missing from simpler prompt routers:

- it mostly reasons about prompt complexity
- it does not model cost or latency tradeoffs explicitly
- it does not consider model capabilities in a structured way
- it does not stabilize decisions across a session
- it does not produce enough routing metadata for iterative tuning

It keeps the routing decision inside `before_model_resolve` while absorbing the strongest ideas from RouteLLM, Not Diamond, Martian, Portkey, LiteLLM, and OpenRouter.

## New Guardrails

The next operational layer after routing quality is cost control.

The plugin now adds a budget guardrail stage between route classification and final model resolution:

- request-count quotas for high-lane traffic
- optional USD-based limits when model pricing is configured
- automatic downgrade to a cheaper lane/policy when limits are exceeded
- structured audit and counters for every budget-triggered downgrade

This keeps the router usable in low-budget environments without hardcoding provider pricing into the plugin.

## External Lessons Incorporated

### RouteLLM

Useful idea:

- separate routing policy from the downstream model choice
- calibrate thresholds and evaluate cost-quality tradeoffs

What we keep:

- explicit routing thresholds
- audit-first design so we can build a calibration set from real usage

### Not Diamond

Useful idea:

- routing is not only about complexity; it is also about `quality`, `cost`, and `latency`

What we keep:

- explicit tradeoff policies
- future support for offline and shadow evaluation

### Martian

Useful idea:

- treat routing like an optimization problem with willingness-to-pay and cost limits

What we keep:

- policy layer as a first-class input
- room for future per-agent and per-surface policy defaults

### Portkey

Useful idea:

- metadata and request-parameter based routing is often just as important as prompt content

What we keep:

- routing context includes trigger, channel, agent, session
- config supports policy defaults by trigger

### LiteLLM and OpenRouter

Useful idea:

- semantic routing alone is insufficient in production; real systems need fallback and model/provider selection logic

What we keep:

- lane selects a target set, not just one model
- fallback candidates are part of the model selection path
- capability filtering happens before final selection

## Goals

- keep routing local, deterministic, and cheap by default
- let operators express `quality / balanced / cost / latency`
- support capability constraints like structured output and deep reasoning
- reduce route flapping across the same session
- emit logs that are useful for evaluation, not just debugging
- avoid taking over task execution or spawning subagents

## Non-Goals

- no learned router in phase 1
- no external dependency for basic routing
- no replacement for provider-level load balancing
- no dynamic health checks against providers in phase 1
- no mutation of prompt or session history

## Routing Model

The plugin uses a two-step decision:

1. infer routing intent
2. resolve an actual model target

Routing intent is:

- lane: `low`, `medium`, `high`
- policy: `quality`, `balanced`, `cost`, `latency`
- requirements:
  - `needsStructuredOutput`
  - `needsDeepReasoning`
  - `needsLongContext`

Actual model resolution is:

- choose the policy target for the selected lane
- expand primary and fallback candidates
- filter candidates by capability requirements
- keep session stickiness when confidence is borderline
- if lane targets are not explicitly configured, derive safe defaults from `agents.defaults.model` and `agents.defaults.models`
- return the first eligible `provider/model`

## Decision Pipeline

### 1. Skip Routing

Skip model override for:

- system commands such as `/new`
- startup/system prompt fragments
- internal temp sessions like `temp:*`

This preserves internal OpenClaw flows and avoids misrouting bootstrap prompts.

### 2. Extract Prompt Features

The router builds a light feature set from the current prompt:

- force-lane patterns
- simple/cheap/fast patterns
- code patterns
- comparison patterns
- risk patterns
- architecture patterns
- structured output patterns
- recommendation patterns
- long prompt length
- structural joiners such as `并且`, `then`, `finally`

This remains transparent and debuggable.

### 3. Infer Policy

Policy inference precedence:

1. explicit prompt hints
2. agent defaults
3. channel defaults
4. trigger defaults
5. plugin default policy

Examples:

- "直接回答", "quick", "brief" -> `latency`
- "省钱", "cheap", "budget" -> `cost`
- "best", "深入", "仔细分析" -> `quality`
- otherwise -> `balanced`

### 4. Score Lane

Lane scoring is still local and deterministic:

- force-lane wins immediately
- simple prompt with no complex signals -> `low`
- code, compare, risk, architecture, structured output, recommendation add weighted points
- prompt length and structural joiners add smaller weights
- `preferHigherWhenUncertain` bumps borderline cases upward

### 5. Infer Requirements

The router derives extra constraints:

- `needsStructuredOutput` when the prompt asks for JSON, templates, checklists, reports, or steps
- `needsDeepReasoning` when the prompt asks for comparison, risk, architecture, tradeoff, design, or recommendation
- `needsLongContext` when the prompt is very long or explicitly asks to process large logs or documents

### 6. Session Stickiness

If the current decision is low-confidence and the session already used a higher lane recently, keep the previous lane within a bounded TTL.

This reduces lane flapping on adjacent messages like:

- "继续"
- "顺便补一个回滚方案"
- "再给个表格版本"

Stickiness should preserve quality, not permanently over-upgrade every turn.

### 7. Capability Filter

The selected lane policy resolves to candidate model refs.

Each candidate can declare capability metadata:

- `structuredOutput`
- `longContext`
- `reasoningLevel`

If the prompt requires a capability and a candidate explicitly lacks it, the router skips that candidate and tries the next one.

### 8. Emit Audit Event

Each decision emits a structured JSONL event with:

- lane
- policy
- confidence
- source
- selected model
- requirements
- whether stickiness changed the decision
- shadow comparisons
- short prompt preview

This creates a dataset for later calibration and shadow evaluation.

### 9. Shadow Comparisons

When shadow mode is enabled, the router also computes alternative policy outputs for the same lane.

Phase 2 shadow mode does not change the real route. It only records:

- alternative policy
- alternative provider/model

This is intentionally cheap and safe. It gives us real traffic data for later calibration without increasing routing risk.

### 10. Optional Remote Judge

When enabled, a second-stage remote judge can reclassify only borderline local decisions.

Guardrails:

- disabled by default
- only runs for local decisions inside a bounded confidence range
- never runs for force-lane decisions
- only adjusts the lane, not the rest of the execution flow
- any timeout, auth failure, or malformed response falls back to the local decision

This keeps the common path cheap while allowing higher recall on ambiguous prompts.

## Configuration Model

Top-level config:

- `debug`
- `preferHigherWhenUncertain`
- `thresholds`
- `policies`
- `sessionStickiness`
- `shadow`
- `skipRoutingPatterns`
- `routingScope`
- `forceLanePatterns`
- `signals`
- `lanes`
- `modelCatalog`
- `audit`
- `counters`
- `remoteJudge`
- `health`
- `feedback`

### Policies

`policies.default` is one of:

- `quality`
- `balanced`
- `cost`
- `latency`

`policies.agentDefaults` and `policies.channelDefaults` allow operator overrides before trigger defaults.

`policies.triggerDefaults` can set defaults by trigger:

- `user`
- `heartbeat`
- `cron`
- `memory`

### Routing Scope

`routingScope` is an operator guardrail for coexistence with other plugins or special-purpose agents.

Fields:

- `enabledAgents`
- `disabledAgents`
- `disabledChannels`
- `disabledTriggers`
- `disabledSessionKeyPrefixes`

When a request matches one of these scope guards, the router skips itself and records a normal `route_skipped` audit event.

### Shadow

`shadow.enabled` turns on alternative route logging.

`shadow.comparePolicies` defines which policies to compare against the real decision.

`shadow.maxComparisons` bounds audit noise.

### Remote Judge

`remoteJudge` is an optional OpenAI-compatible HTTP call for borderline lane decisions.

Fields:

- `enabled`
- `endpoint`
- `apiKey`
- `apiKeyEnv`
- `model`
- `timeoutMs`
- `maxPromptChars`
- `minConfidence`
- `maxConfidence`
- `maxOutputTokens`
- `headers`

Recommended usage:

- keep it disabled until local routing is stable
- use a cheap fast classifier model
- use `0.55 - 0.80` as the default balanced window
- tighten to `0.55 - 0.72` only when you already trust local routing and want a narrower borderline slice
- point it at the same provider family you already trust operationally

### Learned Router

`learnedRouter` is a local borderline reclassifier trained from the plugin's own audit log.

Fields:

- `enabled`
- `dir`
- `file`
- `minConfidence`
- `maxConfidence`
- `maxExamples`
- `k`
- `minSimilarity`
- `ignoreBudgetAdjusted`

Behavior:

- `openclaw router train` builds a small local model file from recent `route_decision` audit entries
- runtime only applies it to borderline local decisions
- it uses token-overlap kNN over prior prompt previews and predicts a replacement lane
- it remains fully local and does not consume extra API budget
- optional `learnedRouter.autoTrain` can rebuild the local model after enough new routing decisions have accumulated

This is intentionally lightweight. It is not an embedding service and does not replace the remote judge. It only improves recurring edge-case prompts after enough local traffic has accumulated.

### Health

`health` adds a lightweight plugin-local cooldown layer on top of lane candidate selection.

Fields:

- `enabled`
- `maxEntries`
- `sessionTtlMs`
- `recordSuccessClearsCooldown`
- `cooldownMs.rateLimit`
- `cooldownMs.overloaded`
- `cooldownMs.timeout`
- `cooldownMs.billing`

Behavior:

- `llm_input` records which concrete `provider/model` a session actually used
- `agent_end` marks that model into cooldown when the error looks transient or billing-related
- `llm_output` can clear cooldown after a successful completion
- `before_model_resolve` skips cooled-down candidates first, but still falls back to the soonest-expiring candidate if every option is cooled down

This layer is intentionally local to the plugin. It does not replace OpenClaw core fallback logic.

### Feedback

`feedback` adds a lightweight in-session upgrade loop based on later user prompts.

Fields:

- `enabled`
- `windowMs`
- `maxEntries`
- `retrySignals`
- `deepenSignals`
- `preserveHigherLane`
- `upgradePolicyToQuality`

Behavior:

- each `route_decision` remembers the last lane, policy, and model for that session
- a later user prompt like "再试一次", "不对", "更详细一点", or "继续展开" can trigger a feedback signal
- retry signals push the next turn toward a stronger lane
- deepen signals preserve or raise the prior strong lane and prefer `quality`
- the signal is written to audit as `feedback_signal` and attached to the next `route_decision`

This is intentionally heuristic and local. It creates online feedback before any learned router exists.

### Lanes

Each lane contains targets for each policy.

Each target contains:

- `primary`
- `fallbacks`

This lets operators express:

- cheap low lane
- fast low lane
- best medium lane
- premium high lane

without changing the lane classification logic.

If operators do not configure `lanes`, the plugin derives them from the currently configured model set in `openclaw.json`.

This is a safety feature so the router does not override requests to models that the deployment has not actually configured.

### Model Catalog

`modelCatalog` is keyed by full ref such as `openai/gpt-5-mini`.

Metadata fields:

- `structuredOutput`
- `longContext`
- `reasoningLevel`
- `notes`

The catalog is operator-maintained and intentionally simple in phase 1.

## Default Behavior

Phase 1 defaults follow a conservative three-lane model:

- `low` favors a smaller low-cost model
- `medium` favors a mid-tier model
- `high` favors a stronger reasoning model

Defaults are examples, not product policy. Operators are expected to override them per deployment.

## Audit Format

Audit file default:

- `~/.openclaw/logs/adaptive-model-router.audit.jsonl`

Optional retention controls:

- `audit.maxBytes`
- `audit.maxFiles`

When `audit.maxBytes > 0`, the plugin rotates the current audit file into numbered archives such as:

- `adaptive-model-router.audit.jsonl.1`
- `adaptive-model-router.audit.jsonl.2`

Rotation is local, synchronous, and size-based. The main audit file always remains JSONL.

Event types:

- `route_skipped`
- `route_decision`
- `llm_input`
- `remote_judge`
- `feedback_signal`
- `learned_router`

`route_decision` fields:

- `ts`
- `agentId`
- `sessionKey`
- `sessionId`
- `trigger`
- `lane`
- `policy`
- `policySource`
- `confidence`
- `source`
- `reason`
- `requirements`
- `stickyApplied`
- `remoteJudge`
- `feedbackSignal`
- `cooldownSkips`
- `selectionFallback`
- `shadowComparisons`
- `providerOverride`
- `modelOverride`
- `promptPreview`

If the requested lane/policy cannot produce an eligible candidate, the router can fall back to an alternative target or relax capability filtering as a last resort. This is recorded in `selectionFallback` so degraded selections remain auditable.

## Counters And Evaluation

The plugin also maintains a lightweight counter snapshot under plugin state.

Default counter file:

- `state/plugins/adaptive-model-router/route-counters.json`

Counter fields:

- `totals`
- `byLane`
- `byPolicy`
- `byPolicySource`
- `byTrigger`
- `byModel`
- `bySkipReason`
- `byHealthReason`
- `byFeedbackSignal`

This snapshot is for fast operator checks. The audit log remains the source of truth for deeper offline analysis.

CLI commands:

- `openclaw router stats`
- `openclaw router stats --json`
- `openclaw router audit`
- `openclaw router audit --type route_decision --session agent:main:main`
- `openclaw router audit --archives --type route_decision`
- `openclaw router audit --contains retry --since 2026-03-10T08:00:00.000Z --json`
- `openclaw router eval`
- `openclaw router eval --archives`
- `openclaw router eval --limit 500 --json`
- `openclaw router train`
- `openclaw router calibrate`

`router stats` reads the persistent counter snapshot.

`router audit` queries raw audit events with lightweight filters and is the main operator-facing path for explaining route decisions without any core UI changes. Add `--archives` when you want to include rotated `.1/.2/...` files.

`router eval` summarizes the most recent audit lines and is intentionally lightweight. Add `--archives` to summarize the current log together with rotated history.

## Rollout Plan

### Phase 1

- [x] implement local lane + policy router
- [x] add capability-aware candidate selection
- [x] add session stickiness
- [x] add richer audit logs
- [x] add tests

### Phase 2

- [x] add shadow mode for offline comparison
- [x] add richer operator controls per agent/channel
- [x] add route counters and simple evaluation tooling
- [x] add optional remote judge for borderline cases

### Phase 3

- [x] add local provider health and cooldown integration
- [x] add feedback loops from user retries or follow-up prompts
- [x] add budget guardrails for low-budget deployments
- [x] add audit-based threshold calibration tooling
- [x] add learned router for borderline classification

## Test Strategy

Phase 1 tests must cover:

- low/medium/high lane classification
- policy inference
- skip behavior for system flows
- capability-aware fallback
- session stickiness for borderline prompts

## Open Questions

- should policy defaults be overrideable by agent id in phase 2
- should we persist per-session stickiness by `sessionId`, `sessionKey`, or both
- should low-confidence high-lane routing trigger remote judging in phase 2

## Implementation Status

- [x] design complete
- [x] phase 1 implementation
- [x] phase 2 shadow mode
- [x] phase 2 agent/channel policy overrides
- [x] runtime-safe lane derivation from configured models when `lanes` is omitted
- [x] phase 2 remote borderline judge
- [x] phase 2 route counters and evaluation tooling
- [x] phase 3 health cooldown integration
- [x] phase 3 feedback loops
- [x] phase 3 budget guardrails
- [x] phase 3 audit calibration tooling
- [x] phase 3 learned router
- [x] learned-router automatic incremental training
- [x] audit query CLI for filtered log inspection
- [x] audit log rotation with numbered archives
- [x] archived audit inclusion for `router audit` and `router eval`
- [x] routing scope guardrails for agent/channel/trigger/session isolation
- [x] candidate selection fallback for incomplete or over-constrained lane configs
- [x] structural refactor into `src/*` modules with `index.ts` reduced to plugin assembly and state orchestration
