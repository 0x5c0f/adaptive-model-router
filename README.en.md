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

Notes:

- the move to `plugin-sdk` changes the plugin's internal code and imports
- it does not change how this plugin is installed as a standalone local plugin
- keep using the same flow: copy it into `~/.openclaw/extensions/adaptive-model-router` and enable it from `openclaw.json`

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
- `extensions/adaptive-model-router/examples/provider-profiles.md`

Use `full-config.json5` when you want every public config key documented inline.
Use `provider-profiles.md` when you want research-oriented provider selection presets.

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

## `shadow`, `skipRoutingPatterns`, and `routingScope` semantics

These groups do not all merge the same way:

- `routingScope.*`
  - defaults are already empty arrays
  - omit the field and it stays `[]`
  - provide an array and it is used directly
  - `[]` is valid and effective
  - when `enabledAgents` is non-empty, it acts like an allowlist first
  - even then, an agent that also matches `disabledAgents` is still skipped

- `shadow.enabled`
  - simple boolean override
  - omitted means the default `false`

- `shadow.maxComparisons`
  - positive integer override
  - omitted means the default `3`
  - `0`, negatives, or non-integers fall back to the default

- `shadow.comparePolicies`
  - omitted means the default `["quality", "cost", "latency"]`
  - a non-empty valid array uses only the array you provided, with deduplication inside that array
  - it does not merge your array with the defaults
  - for example, `["quality", "quality"]` becomes `["quality"]`
  - for example, `["balanced"]` stays `["balanced"]`; it does not add back `cost` or `latency`
  - `[]` currently falls back to the default instead of clearing it

- `skipRoutingPatterns.systemCommands / systemPrompts`
  - omitted means the built-in defaults
  - a non-empty array uses only the array you provided
  - it does not append to or merge with the defaults
  - it is not additionally deduplicated
  - for example, `["/new"]` means only `"/new"` is skipped
  - for example, `["/new", "/new"]` keeps both duplicate entries
  - `[]` currently falls back to the defaults instead of clearing them

## `lanes.fallbacks` and `modelCatalog` semantics

Two more object-based settings are easy to misread:

- `lanes.<lane>.<policy>.fallbacks`
  - omitted means inherit the default fallback list
  - a non-empty array uses only the array you provided
  - `[]` explicitly clears the fallback list
  - in other words, `[]` here means "no fallback candidates"
  - multiple fallback entries are supported, and the plugin walks them in the order you configured
  - however, these fallbacks belong to the routing-selection phase, not to same-request API retry behavior
  - at `before_model_resolve` time the plugin can only return one final `providerOverride / modelOverride`
  - if the chosen primary model fails after the request starts, any later retry depends on OpenClaw's own model fallback machinery, not on this lane fallback list
  - more concretely, the plugin normally switches from `primary` to `fallbacks` only when one of these happens:
    - the request needs `structuredOutput`, `longContext`, or `needsDeepReasoning`, and `primary` is explicitly marked as unsuitable in `modelCatalog`
    - `primary` was put into `health/cooldown` after a previous failure, so the next request skips it
    - `primary` and earlier fallback entries are all ineligible, so the plugin keeps walking the list in order
  - by contrast, if `primary` is eligible and not cooled down, that request usually returns `primary`
  - if `primary` fails only after the real model request has already started, the plugin does not continue walking this fallback list inside the same request

- `modelCatalog`
  - the top level merges by model ref key, such as `openai/gpt-5-mini`
  - but once a key is present, the current implementation behaves more like rebuilding that record than deep-merging its fields
  - if you provide only part of an existing default model entry, unspecified fields do not keep the old default values for that same entry

## How `modelCatalog` relates to `lanes`

They are related, but they are not the same layer:

- `lanes`
  - defines which models are actually tried for each lane and policy
  - this is the real candidate list

- `modelCatalog`
  - defines capability and optional pricing metadata for model refs
  - it does not create candidates by itself

In practice:

- if `lanes` references a model that does not exist in `modelCatalog`
  - routing still works
  - but capability filtering has less explicit metadata to work with
  - USD budget estimation also lacks pricing for that model
  - and "references" here includes both the lane `primary` and every entry in that lane target's `fallbacks`

- if `modelCatalog` defines a model that is never referenced by `lanes`
  - that metadata usually stays unused for the current routing setup

- if you do not configure `modelCatalog` explicitly
  - the plugin starts from its built-in default catalog
  - but that default catalog only covers the plugin's built-in recommended default model refs
  - if your `lanes` use different model refs, those models can end up with unknown capability and pricing metadata

Treat this as a practical production rule:

- if you customize `lanes`, you should usually add the same model refs to `modelCatalog`
- and "the same model refs" means the full `primary + fallbacks` candidate chain for each lane/policy target
- changing only `lanes` without updating `modelCatalog` is better suited for temporary testing than for long-term production use
- otherwise those models become "selectable, but capability-unknown" to the plugin
- that weakens `structuredOutput`, `longContext`, `reasoningLevel`, and USD-budget behavior
- the current implementation intentionally does not guess default capability values for missing models, because a wrong guess is riskier than keeping them explicitly unknown

The most important `modelCatalog` fields fall into two groups:

- capability metadata
  - `structuredOutput`
  - `longContext`
  - `reasoningLevel`

- pricing metadata
  - `inputUsdPer1m`
  - `outputUsdPer1m`
  - `cacheReadUsdPer1m`
  - `cacheWriteUsdPer1m`

`longContext` is easy to misunderstand.

Here it should usually be read as:

- whether this model is recommended to carry long-running chat sessions, large logs, or long documents

not as:

- a literal mirror of the provider's maximum official context window

That means a model can have a large official context window and still be marked `longContext: false` in your production routing policy if you do not want long sessions to stay on that low-cost tier.

`reasoningLevel` is not just descriptive metadata.

Its real job is:

- when the plugin infers `needsDeepReasoning = true`
- a candidate explicitly marked as `reasoningLevel: "low"`
- can be filtered out during capability filtering

Current values are:

- `low`
- `medium`
- `high`

## What happens when `reasoningLevel` is unknown

If a real candidate model is missing from `modelCatalog`, or its entry does not define `reasoningLevel`, the plugin does not try to infer that reasoning level automatically.

In that case:

- the prompt can still be classified as `needsDeepReasoning`
- that signal still affects local scoring and lane classification
- but the candidate is not filtered out on the basis of an unknown `reasoningLevel`

So unknown does not mean "treat it as low" or "treat it as high".

It means:

- this specific capability filter has no explicit metadata to apply

## `remoteJudge.endpoint`, `apiKey`, and `apiKeyEnv`

These fields are also easy to confuse.

- `remoteJudge.endpoint`
  - should usually be the full OpenAI-compatible request URL
  - for example: `https://example.com/v1/chat/completions`
  - not just `https://example.com/v1`

- `remoteJudge.apiKey`
  - is the actual API key value
  - if you want OpenClaw config-time env substitution, you can write:
    - `"apiKey": "${OPENCLAW_MODEL_ROUTER_JUDGE_API_KEY}"`

- `remoteJudge.apiKeyEnv`
  - is the env var name itself
  - correct: `"apiKeyEnv": "OPENCLAW_MODEL_ROUTER_JUDGE_API_KEY"`
  - incorrect: `"apiKeyEnv": "${OPENCLAW_MODEL_ROUTER_JUDGE_API_KEY}"`

If the Gateway runs as a service, put the key in `~/.openclaw/.env` and restart the Gateway after editing that file.

## `remoteJudge.minConfidence` and `maxConfidence`

These two fields do not describe the remote model's confidence.

They describe when the local decision is eligible for remote re-judging:

- if local `confidence < minConfidence`, skip `remoteJudge`
- if local `confidence > maxConfidence`, skip `remoteJudge`
- only decisions inside that interval trigger remote re-classification

So these fields are really a control for remote-judge coverage:

- narrower range
  - remote judge only handles borderline cases
- wider range
  - remote judge participates in more of the main routing path

Recommended patterns:

- default balanced mode
  - `minConfidence: 0.55`
  - `maxConfidence: 0.80`
  - this is the current default and a better long-term balance for most setups

- stricter borderline-only mode
  - `minConfidence: 0.55`
  - `maxConfidence: 0.72`
  - useful when you already trust local rules and only want remote help on a narrower borderline slice

- full-chain test mode
  - `minConfidence: 0`
  - `maxConfidence: 1`
  - almost every normal request goes through `remoteJudge`
  - good for integration testing, not ideal as a long-term production setting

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
