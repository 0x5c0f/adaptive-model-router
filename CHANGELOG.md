# Changelog

## 2026.3.24

### Changes

- Migrated `adaptive-model-router` from the legacy extension API shape to the current plugin SDK-compatible entry pattern.
- Revalidated the plugin in the real `~/.openclaw` environment and confirmed low / medium / high routing against the configured runtime models.
- Updated the default `remoteJudge` guidance around the `0.55 ~ 0.80` balanced window and clarified strict-borderline and full-chain test modes.
- Expanded the README, full configuration example, and provider profile examples to better explain `modelCatalog`, `longContext`, `remoteJudge.endpoint`, `apiKeyEnv`, and production-ready provider presets.

## 2026.3.10-r1

### Changes

- Archived a second formal release after clarifying ambiguous configuration semantics in the documentation.
- Expanded README guidance for `learnedRouter`, `health`, `budget`, `remoteJudge`, `policies.default`, and `agentDefaults`.
- Added clearer explanations for `dir` path defaults, absolute path support, and the difference between `lanes` model refs and `remoteJudge.model`.
- Refined `examples/full-config.json5` so new users can distinguish between required production settings and optional defaults.

## 2026.3.10

### Changes

- First formal archived release of `adaptive-model-router`.
- Added standalone Chinese and English README documents for installation, configuration, and operations.
- Added a fully annotated `examples/full-config.json5` sample for production configuration.
- Finalized lane and policy routing, capability-aware model selection, session stickiness, budget guardrails, health cooldowns, feedback loops, audit tooling, remote judge, and local learned-router support.
