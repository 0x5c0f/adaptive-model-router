# @openclaw/adaptive-model-router

Adaptive per-request model router plugin for **OpenClaw**.

`adaptive-model-router` is a standalone OpenClaw plugin that selects a better model for each individual request before the real model call happens.

It only does one thing: model routing.

- It does not take over agent execution
- It does not spawn subagents
- It does not mutate session history
- It does not require any OpenClaw core changes

## What It Solves

When you have multiple models configured, you usually want:

- cheap models for simple prompts
- stronger models for harder prompts
- capability-aware routing for JSON, long context, or deep reasoning
- more stable behavior across a session
- budget guardrails for expensive models

That is exactly what `adaptive-model-router` is built for.

## Features

- three routing lanes: `low / medium / high`
- four route policies: `quality / balanced / cost / latency`
- local rule-based prompt classification
- capability-aware candidate filtering
- session stickiness to reduce model flapping
- feedback loop for retries and deeper follow-ups
- budget guardrails
- health/cooldown integration
- optional remote judge for borderline prompts
- optional local learned router trained from audit logs
- audit logs, counters, evaluation, calibration, and training commands

## Install

### Local extension install

```bash
mkdir -p ~/.openclaw/extensions
cp -R extensions/adaptive-model-router ~/.openclaw/extensions/adaptive-model-router
```

Restart the Gateway after updating config.

### Develop in the source repo

If you are working inside the OpenClaw source tree, the plugin usually lives at:

```bash
extensions/adaptive-model-router
```

Then sync it into:

```bash
~/.openclaw/extensions/adaptive-model-router
```

## Quick Start

Enable it in `openclaw.json`:

```json
{
  "plugins": {
    "allow": ["adaptive-model-router"],
    "entries": {
      "adaptive-model-router": {
        "enabled": true,
        "config": {}
      }
    }
  }
}
```

Notes:

- production settings belong in `openclaw.json`
- built-in defaults are recommendations and safe fallbacks
- if `lanes` is omitted, the plugin tries to derive a safe mapping from the currently configured models

Useful first checks:

```bash
openclaw plugins info adaptive-model-router
openclaw router stats
openclaw router audit --type route_decision
```

## How It Works

Each request follows roughly this pipeline:

1. skip internal or system flows
2. extract prompt signals and structural features
3. infer route policy
4. classify route lane
5. infer capability requirements
6. apply stickiness, feedback, learned router, and remote judge
7. apply budget and health guardrails
8. pick the final `provider/model` from configured lane candidates

## OpenAI Configuration Profiles

These examples intentionally use the plugin's built-in `openai/...` style references. If your deployment uses OpenRouter, Azure, or another provider, replace the model refs with your own `provider/model` values.

### 1. Balanced default profile

Good for general use. Simple prompts stay cheap, harder prompts upgrade automatically.

### 2. Low-budget profile

Good for cost-sensitive environments where premium model usage must stay limited.

### 3. Quality-first profile

Good when you care more about difficult-task quality than cost.

### 4. Structured-output and long-context profile

Good when JSON, checklists, reports, or long-document handling matter.

The Chinese README contains the full inline examples for these profiles.

## Full Config Example

The fully annotated config example lives here:

- `extensions/adaptive-model-router/examples/full-config.json5`

Use that file if you want every public config key documented inline.

## Main Config Areas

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
- `learnedRouter`
- `health`
- `feedback`
- `budget`

## `forceLanePatterns` and `signals` override semantics

`forceLanePatterns.*` and `signals.*` are array settings. They do not append to the built-in defaults.

The behavior is:

- missing field: inherit the built-in default list
- field present and array: use your array exactly as provided
- empty array `[]`: explicitly clear that default list

For example:

- omit `signals.simpleLow`: keep the built-in light-request vocabulary
- set `signals.simpleLow: ["answer directly", "one word"]`: fully replace the default list
- set `signals.simpleLow: []`: disable that default list entirely

## Useful Commands

```bash
openclaw plugins info adaptive-model-router
openclaw router stats
openclaw router stats --json
openclaw router audit
openclaw router audit --type route_decision
openclaw router audit --archives --type route_decision
openclaw router eval
openclaw router eval --archives
openclaw router calibrate
openclaw router train
openclaw router train --json
```

## Auditing and Troubleshooting

The two most important audit events are:

- `route_decision`
- `llm_input`

For most investigations:

1. inspect `route_decision`
2. check `lane / policy / confidence / reason`
3. check `budgetReason`
4. check `stickyApplied`
5. check `selectionFallback`
6. compare with `llm_input` to see the actual final model call

## Recommendations

Recommended rollout order:

1. enable base routing with audit and counters
2. explicitly configure `lanes`
3. fill in `modelCatalog`
4. observe audit logs for a while
5. enable `budget`
6. consider `learnedRouter` and `remoteJudge` later

## Limits

- not a provider-level load balancer
- does not replace OpenClaw core failure recovery
- does not rewrite prompt history
- `learnedRouter` is a lightweight local kNN model, not an embedding service
- `remoteJudge` is disabled by default to avoid extra cost and failure surface

## Development

Main files:

- `index.ts`
- `src/config.ts`
- `src/routing.ts`
- `src/text.ts`
- `src/remote-judge.ts`
- `src/learned-router.ts`
- `src/reports.ts`
- `DESIGN.md`

Targeted test command:

```bash
COREPACK_HOME=/tmp/corepack corepack pnpm vitest run extensions/adaptive-model-router/index.test.ts
```
