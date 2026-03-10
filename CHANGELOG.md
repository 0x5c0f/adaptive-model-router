# Changelog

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
