import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Command } from "commander";
import type { OpenClawPluginApi } from "openclaw/plugin-sdk/plugin-entry";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildShadowComparisons,
  buildLearnedRouterModel,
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
  register,
  summarizeAuditLog,
} from "./index.js";

function createApi(params: {
  stateDir: string;
  pluginConfig?: Record<string, unknown>;
  runtimeConfig?: Record<string, unknown>;
}): OpenClawPluginApi {
  const hooks: Record<string, (...args: unknown[]) => unknown> = {};
  const cliRegistrars: Array<(
    ctx: {
      program: Command;
      config: Record<string, unknown>;
      logger: OpenClawPluginApi["logger"];
      workspaceDir?: string;
    },
  ) => void | Promise<void>> = [];
  return {
    id: "adaptive-model-router",
    name: "adaptive-model-router",
    source: "test",
    config: (params.runtimeConfig ?? {}) as OpenClawPluginApi["config"],
    pluginConfig: params.pluginConfig ?? {},
    runtime: {
      config: {
        loadConfig: () => params.runtimeConfig ?? {},
      },
      state: {
        resolveStateDir: () => params.stateDir,
      },
    } as OpenClawPluginApi["runtime"],
    logger: { info() {}, warn() {}, error() {} },
    registerTool() {},
    registerHook() {},
    registerHttpRoute() {},
    registerChannel() {},
    registerGatewayMethod() {},
    registerCli(registrar) {
      cliRegistrars.push(
        registrar as (ctx: {
          program: Command;
          config: Record<string, unknown>;
          logger: OpenClawPluginApi["logger"];
          workspaceDir?: string;
        }) => void | Promise<void>,
      );
    },
    registerService() {},
    registerProvider() {},
    registerContextEngine() {},
    registerCommand() {},
    resolvePath(input: string) {
      return input;
    },
    on(name, handler) {
      hooks[name] = handler as (...args: unknown[]) => unknown;
    },
    __cliRegistrars: cliRegistrars,
  } as OpenClawPluginApi & {
    __cliRegistrars: Array<
      (ctx: {
        program: Command;
        config: Record<string, unknown>;
        logger: OpenClawPluginApi["logger"];
        workspaceDir?: string;
      }) => void | Promise<void>
    >;
  };
}

async function createBeforeModelResolveHook(params: {
  stateDir: string;
  pluginConfig?: Record<string, unknown>;
  runtimeConfig?: Record<string, unknown>;
}): Promise<(event: { prompt: string }, ctx?: Record<string, unknown>) => Promise<unknown>> {
  const api = createApi(params);
  const hooks: Record<string, (...args: unknown[]) => unknown> = {};
  api.on = (name, handler) => {
    hooks[name] = handler as (...args: unknown[]) => unknown;
  };
  register(api);
  return hooks.before_model_resolve as (event: { prompt: string }, ctx?: Record<string, unknown>) => Promise<unknown>;
}

async function createPluginHarness(params: {
  stateDir: string;
  pluginConfig?: Record<string, unknown>;
  runtimeConfig?: Record<string, unknown>;
}): Promise<{
  hooks: Record<string, (...args: unknown[]) => unknown>;
}> {
  const api = createApi(params);
  const hooks: Record<string, (...args: unknown[]) => unknown> = {};
  api.on = (name, handler) => {
    hooks[name] = handler as (...args: unknown[]) => unknown;
  };
  register(api);
  return { hooks };
}

async function createRouterCli(params: {
  stateDir: string;
  pluginConfig?: Record<string, unknown>;
  runtimeConfig?: Record<string, unknown>;
}): Promise<Command> {
  const api = createApi(params) as OpenClawPluginApi & {
    __cliRegistrars: Array<
      (ctx: {
        program: Command;
        config: Record<string, unknown>;
        logger: OpenClawPluginApi["logger"];
        workspaceDir?: string;
      }) => void | Promise<void>
    >;
  };
  register(api);
  const program = new Command();
  for (const registrar of api.__cliRegistrars) {
    await registrar({
      program,
      config: params.runtimeConfig ?? {},
      logger: api.logger,
    });
  }
  return program;
}

describe("adaptive-model-router", () => {
  let stateDir: string;

  beforeEach(async () => {
    stateDir = await fs.mkdtemp(path.join(os.tmpdir(), "openclaw-adaptive-router-test-"));
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("infers a latency policy from a direct short prompt", () => {
    const decision = classifyPrompt("快速给我一句话总结，不要解释", registerConfig() as any, { trigger: "user" });
    expect(decision.policy).toBe("latency");
    expect(decision.lane).toBe("low");
  });

  it("routes ultra-short direct-answer prompts to the low lane", () => {
    const decision = classifyPrompt("只回答一个词：法国的首都？", registerConfig() as any, { trigger: "user" });
    expect(decision.lane).toBe("low");
  });

  it("allows signals arrays to be explicitly cleared", () => {
    const cfg = mergeConfig({
      signals: {
        simpleLow: [],
      },
    });
    expect(cfg.signals.simpleLow).toEqual([]);
  });

  it("allows forceLanePatterns arrays to be explicitly cleared", () => {
    const cfg = mergeConfig({
      forceLanePatterns: {
        low: [],
      },
    });
    expect(cfg.forceLanePatterns.low).toEqual([]);
  });

  it("does not treat database names with sql substrings as code prompts", () => {
    const decision = classifyPrompt("用两句话比较 SQLite 和 PostgreSQL 在单机博客场景的取舍。", registerConfig() as any, {
      trigger: "user",
    });
    expect(decision.lane).toBe("medium");
    expect(decision.reason).toBe("score:3");
  });

  it("ignores sender metadata wrappers when routing prompts", async () => {
    const hook = await createBeforeModelResolveHook({
      stateDir,
      pluginConfig: registerConfig({
        audit: { enabled: true, dir: path.join(stateDir, "audit"), file: "adaptive-model-router.audit.jsonl" },
      }),
    });

    const out = (await hook(
      {
        prompt:
          'Sender (untrusted metadata): ```json {"label":"openclaw-tui","id":"gateway-client"}``` [Tue 2026-03-10 15:36 GMT+8] 只回答一个词：法国的首都？',
      },
      { sessionKey: "agent:main:wrapped", sessionId: "s-wrapped", trigger: "user" },
    )) as { providerOverride?: string; modelOverride?: string };

    expect(out.providerOverride).toBe("openai");
    expect(out.modelOverride).toBe("gpt-4o-mini");

    const auditRaw = await fs.readFile(path.join(stateDir, "audit", "adaptive-model-router.audit.jsonl"), "utf8");
    expect(auditRaw).toContain('"lane":"low"');
    expect(auditRaw).toContain('"promptPreview":"只回答一个词：法国的首都？"');
  });

  it("routes high-risk architecture prompts to the high lane", () => {
    const decision = classifyPrompt(
      "设计一个跨地域高可用架构，并分析迁移风险、故障切换和回滚策略",
      registerConfig() as any,
      { trigger: "user" },
    );
    expect(decision.lane).toBe("high");
    expect(decision.requirements.needsDeepReasoning).toBe(true);
  });

  it("falls back to a structured-output capable model", () => {
    const cfg = registerConfig({
      lanes: {
        medium: {
          balanced: {
            primary: "test/cheap-fast",
            fallbacks: ["test/structured-ok"],
          },
        },
      },
      modelCatalog: {
        "test/cheap-fast": { structuredOutput: false, reasoningLevel: "medium" },
        "test/structured-ok": { structuredOutput: true, reasoningLevel: "medium" },
      },
    });
    const ref = pickEligibleModelRef(cfg as any, "medium", "balanced", {
      needsStructuredOutput: true,
      needsDeepReasoning: false,
      needsLongContext: false,
    });
    expect(ref).toBe("test/structured-ok");
  });

  it("supports multiple fallbacks and walks them in order until one is eligible", () => {
    const cfg = registerConfig({
      lanes: {
        medium: {
          balanced: {
            primary: "test/plain-first",
            fallbacks: ["test/plain-second", "test/structured-third"],
          },
        },
      },
      modelCatalog: {
        "test/plain-first": { structuredOutput: false, reasoningLevel: "medium" },
        "test/plain-second": { structuredOutput: false, reasoningLevel: "medium" },
        "test/structured-third": { structuredOutput: true, reasoningLevel: "medium" },
      },
    });
    const ref = pickEligibleModelRef(cfg as any, "medium", "balanced", {
      needsStructuredOutput: true,
      needsDeepReasoning: false,
      needsLongContext: false,
    });
    expect(ref).toBe("test/structured-third");
  });

  it("falls back to an alternative lane target when the requested target has no eligible model", async () => {
    const hook = await createBeforeModelResolveHook({
      stateDir,
      pluginConfig: registerConfig({
        audit: { enabled: true, dir: path.join(stateDir, "audit"), file: "adaptive-model-router.audit.jsonl" },
        forceLanePatterns: {
          low: ["force-low"],
          medium: ["force-medium"],
          high: ["force-high"],
        },
        lanes: {
          medium: {
            quality: { primary: "test/plain-medium", fallbacks: [] },
            balanced: { primary: "test/plain-medium", fallbacks: [] },
            cost: { primary: "test/plain-medium", fallbacks: [] },
            latency: { primary: "test/plain-medium", fallbacks: [] },
          },
          high: {
            quality: { primary: "test/structured-high", fallbacks: [] },
            balanced: { primary: "test/structured-high", fallbacks: [] },
            cost: { primary: "test/structured-high", fallbacks: [] },
            latency: { primary: "test/structured-high", fallbacks: [] },
          },
        },
        modelCatalog: {
          "test/plain-medium": { structuredOutput: false, reasoningLevel: "medium" },
          "test/structured-high": { structuredOutput: true, reasoningLevel: "high" },
        },
      }),
    });

    const out = (await hook(
      { prompt: "force-medium 请输出 json 模板和步骤" },
      { sessionKey: "agent:main:main", sessionId: "s-fallback-target", trigger: "user" },
    )) as { providerOverride?: string; modelOverride?: string };

    expect(out.providerOverride).toBe("test");
    expect(out.modelOverride).toBe("structured-high");

    const auditRaw = await fs.readFile(path.join(stateDir, "audit", "adaptive-model-router.audit.jsonl"), "utf8");
    expect(auditRaw).toContain('"selectionFallback"');
    expect(auditRaw).toContain('"selectedLane":"high"');
    expect(auditRaw).toContain('"mode":"alternative_target"');
  });

  it("relaxes capability filtering instead of returning an empty route when no eligible model exists", async () => {
    const hook = await createBeforeModelResolveHook({
      stateDir,
      pluginConfig: registerConfig({
        audit: { enabled: true, dir: path.join(stateDir, "audit"), file: "adaptive-model-router.audit.jsonl" },
        forceLanePatterns: {
          low: ["force-low"],
          medium: ["force-medium"],
          high: ["force-high"],
        },
        lanes: {
          low: {
            quality: { primary: "test/plain-only", fallbacks: [] },
            balanced: { primary: "test/plain-only", fallbacks: [] },
            cost: { primary: "test/plain-only", fallbacks: [] },
            latency: { primary: "test/plain-only", fallbacks: [] },
          },
          medium: {
            quality: { primary: "test/plain-only", fallbacks: [] },
            balanced: { primary: "test/plain-only", fallbacks: [] },
            cost: { primary: "test/plain-only", fallbacks: [] },
            latency: { primary: "test/plain-only", fallbacks: [] },
          },
          high: {
            quality: { primary: "test/plain-only", fallbacks: [] },
            balanced: { primary: "test/plain-only", fallbacks: [] },
            cost: { primary: "test/plain-only", fallbacks: [] },
            latency: { primary: "test/plain-only", fallbacks: [] },
          },
        },
        modelCatalog: {
          "test/plain-only": { structuredOutput: false, reasoningLevel: "medium" },
        },
      }),
    });

    const out = (await hook(
      { prompt: "force-medium 请输出 json 模板和步骤" },
      { sessionKey: "agent:main:main", sessionId: "s-fallback-relaxed", trigger: "user" },
    )) as { providerOverride?: string; modelOverride?: string };

    expect(out.providerOverride).toBe("test");
    expect(out.modelOverride).toBe("plain-only");

    const auditRaw = await fs.readFile(path.join(stateDir, "audit", "adaptive-model-router.audit.jsonl"), "utf8");
    expect(auditRaw).toContain('"mode":"requirements_relaxed"');
  });

  it("skips system commands", async () => {
    const hook = await createBeforeModelResolveHook({
      stateDir,
      pluginConfig: {
        audit: { enabled: false },
      },
    });
    const out = await hook({ prompt: "/new" }, { sessionKey: "agent:main:main" });
    expect(out).toBeUndefined();
  });

  it("supports explicit routing scope filters for agents and channels", () => {
    const cfg = registerConfig({
      routingScope: {
        enabledAgents: ["main"],
        disabledAgents: ["memory-worker"],
        disabledChannels: ["telegram"],
        disabledTriggers: ["memory"],
        disabledSessionKeyPrefixes: ["hook:"],
      },
    });

    expect(
      shouldSkipRoutingForContext(cfg as any, {
        agentId: "worker",
        channelId: "web",
        trigger: "user",
        sessionKey: "agent:worker:main",
      }),
    ).toEqual({ reason: "scope-agent-not-enabled", matched: "worker" });
    expect(
      shouldSkipRoutingForContext(cfg as any, {
        agentId: "memory-worker",
        channelId: "web",
        trigger: "user",
        sessionKey: "agent:memory-worker:main",
      }),
    ).toEqual({ reason: "scope-agent-not-enabled", matched: "memory-worker" });
    expect(
      shouldSkipRoutingForContext(cfg as any, {
        agentId: "main",
        channelId: "telegram",
        trigger: "user",
        sessionKey: "agent:main:main",
      }),
    ).toEqual({ reason: "scope-channel-disabled", matched: "telegram" });
    expect(
      shouldSkipRoutingForContext(cfg as any, {
        agentId: "main",
        channelId: "web",
        trigger: "memory",
        sessionKey: "agent:main:main",
      }),
    ).toEqual({ reason: "scope-trigger-disabled", matched: "memory" });
    expect(
      shouldSkipRoutingForContext(cfg as any, {
        agentId: "main",
        channelId: "web",
        trigger: "user",
        sessionKey: "hook:gmail:123",
      }),
    ).toEqual({ reason: "scope-session-prefix", matched: "hook:" });
    expect(
      shouldSkipRoutingForContext(cfg as any, {
        agentId: "main",
        channelId: "web",
        trigger: "user",
        sessionKey: "agent:main:main",
      }),
    ).toBeNull();
  });

  it("skips routing from disabled scope and records an audit skip reason", async () => {
    const hook = await createBeforeModelResolveHook({
      stateDir,
      pluginConfig: registerConfig({
        audit: { enabled: true, dir: path.join(stateDir, "audit"), file: "adaptive-model-router.audit.jsonl" },
        routingScope: {
          enabledAgents: [],
          disabledAgents: [],
          disabledChannels: [],
          disabledTriggers: ["memory"],
          disabledSessionKeyPrefixes: [],
        },
      }),
    });

    const out = await hook(
      { prompt: "整理一下记忆摘要" },
      { sessionKey: "agent:main:main", sessionId: "s-scope-skip", trigger: "memory", agentId: "main" },
    );
    expect(out).toBeUndefined();

    const auditRaw = await fs.readFile(path.join(stateDir, "audit", "adaptive-model-router.audit.jsonl"), "utf8");
    expect(auditRaw).toContain('"type":"route_skipped"');
    expect(auditRaw).toContain('"reason":"scope-trigger-disabled"');
  });

  it("keeps the previous higher lane for borderline follow-up prompts", async () => {
    const hook = await createBeforeModelResolveHook({
      stateDir,
      pluginConfig: {
        audit: { enabled: false },
      },
    });

    const first = (await hook(
      { prompt: "比较 Docker Compose 和 Kubernetes 的迁移风险，并给建议" },
      { sessionKey: "agent:main:main", sessionId: "s1", trigger: "user" },
    )) as { modelOverride?: string };
    expect(first.modelOverride).toBe("gpt-5.1");

    const second = (await hook(
      { prompt: "顺便给个表格版本" },
      { sessionKey: "agent:main:main", sessionId: "s1", trigger: "user" },
    )) as { modelOverride?: string };
    expect(second.modelOverride).toBe("gpt-5.1");
  });

  it("uses trigger defaults for non-user flows when no explicit policy hint exists", () => {
    const policy = inferPolicy("整理这个记录", registerConfig() as any, { trigger: "heartbeat" });
    expect(policy.policy).toBe("cost");
    expect(policy.source).toBe("trigger");
  });

  it("prefers agent and channel policy defaults before trigger defaults", () => {
    const cfg = registerConfig({
      policies: {
        default: "balanced",
        agentDefaults: {
          reviewer: "quality",
        },
        channelDefaults: {
          telegram: "latency",
        },
        triggerDefaults: {
          heartbeat: "cost",
          cron: "cost",
          memory: "cost",
          user: "balanced",
        },
      },
    });
    const agentPolicy = inferPolicy("整理这个记录", cfg as any, {
      trigger: "heartbeat",
      agentId: "reviewer",
      channelId: "telegram",
    });
    expect(agentPolicy.policy).toBe("quality");
    expect(agentPolicy.source).toBe("agent");

    const channelPolicy = inferPolicy("整理这个记录", cfg as any, {
      trigger: "heartbeat",
      channelId: "telegram",
    });
    expect(channelPolicy.policy).toBe("latency");
    expect(channelPolicy.source).toBe("channel");
  });

  it("builds shadow comparisons without affecting the real route", async () => {
    const cfg = registerConfig({
      shadow: {
        enabled: true,
        comparePolicies: ["quality", "cost", "latency"],
        maxComparisons: 2,
      },
    });
    const base = classifyPrompt("写一个 Python 去重函数并给示例", cfg as any, { trigger: "user" });
    const decision = { ...base, stickyApplied: false };
    const comparisons = buildShadowComparisons(cfg as any, decision as any);
    expect(comparisons).toHaveLength(2);
    expect(comparisons[0]?.policy).toBe("quality");
    expect(comparisons[0]?.modelOverride).toBe("gpt-5.1");
    expect(comparisons[1]?.policy).toBe("cost");
    expect(comparisons[1]?.modelOverride).toBe("gpt-4.1-mini");
  });

  it("writes shadow comparisons into the audit log", async () => {
    const auditDir = path.join(stateDir, "audit");
    const hook = await createBeforeModelResolveHook({
      stateDir,
      pluginConfig: {
        shadow: {
          enabled: true,
          comparePolicies: ["quality", "cost"],
          maxComparisons: 2,
        },
        audit: {
          enabled: true,
          dir: auditDir,
          file: "adaptive-model-router.audit.jsonl",
          maxPromptChars: 240,
        },
      },
    });
    await hook(
      { prompt: "写一个 Python 去重函数并给示例" },
      { sessionKey: "agent:main:main", sessionId: "s2", trigger: "user" },
    );

    const auditRaw = await fs.readFile(path.join(auditDir, "adaptive-model-router.audit.jsonl"), "utf8");
    const auditEntries = auditRaw
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(auditEntries).toHaveLength(1);
    expect(auditEntries[0]?.type).toBe("route_decision");
    expect(auditEntries[0]?.shadowComparisons).toHaveLength(2);
  });

  it("rotates audit logs when the configured size limit is reached", async () => {
    const auditDir = path.join(stateDir, "audit");
    const hook = await createBeforeModelResolveHook({
      stateDir,
      pluginConfig: registerConfig({
        audit: {
          enabled: true,
          dir: auditDir,
          file: "adaptive-model-router.audit.jsonl",
          maxPromptChars: 240,
          maxBytes: 250,
          maxFiles: 2,
        },
      }),
    });

    await hook(
      { prompt: "写一个 Python 去重函数并给示例，另外补充两个边界条件和时间复杂度分析" },
      { sessionKey: "agent:main:main", sessionId: "s-rotate-1", trigger: "user" },
    );
    await hook(
      { prompt: "设计一个跨地域高可用架构，并分析迁移风险、故障切换和回滚策略" },
      { sessionKey: "agent:main:main", sessionId: "s-rotate-2", trigger: "user" },
    );
    await hook(
      { prompt: "再试一次，这次更详细一点，并补充风险和最终建议" },
      { sessionKey: "agent:main:main", sessionId: "s-rotate-3", trigger: "user" },
    );

    const currentPath = path.join(auditDir, "adaptive-model-router.audit.jsonl");
    const archive1 = `${currentPath}.1`;
    const archive2 = `${currentPath}.2`;
    const archive3 = `${currentPath}.3`;

    const current = await fs.readFile(currentPath, "utf8");
    const rotated1 = await fs.readFile(archive1, "utf8");
    const rotated2 = await fs.readFile(archive2, "utf8");

    expect(current).toContain('"sessionId":"s-rotate-3"');
    expect(rotated1).toContain('"sessionId":"s-rotate-2"');
    expect(rotated2).toContain('"sessionId":"s-rotate-1"');
    await expect(fs.stat(archive3)).rejects.toBeDefined();
  });

  it("derives lane targets from configured openrouter models when plugin lanes are not set", async () => {
    const hook = await createBeforeModelResolveHook({
      stateDir,
      pluginConfig: {
        audit: { enabled: false },
      },
      runtimeConfig: {
        agents: {
          defaults: {
            model: {
              primary: "openrouter/openai/gpt-4o",
              fallbacks: [
                "openrouter/openai/gpt-4o-mini",
                "openrouter/openai/gpt-5.1",
                "openrouter/auto",
              ],
            },
            models: {
              "openrouter/openai/gpt-4o": {},
              "openrouter/openai/gpt-4o-mini": {},
              "openrouter/openai/gpt-5.1": {},
              "openrouter/auto": {},
            },
          },
        },
      },
    });

    const out = (await hook(
      { prompt: "写一个 Python 去重函数并给示例" },
      { sessionKey: "agent:main:main", sessionId: "s3", trigger: "user" },
    )) as { providerOverride?: string; modelOverride?: string };
    expect(out.providerOverride).toBe("openrouter");
    expect(out.modelOverride).toBe("openai/gpt-4o");
  });

  it("records route counters and exposes them via router stats", async () => {
    const hook = await createBeforeModelResolveHook({
      stateDir,
      pluginConfig: registerConfig({
        audit: { enabled: false },
        counters: { enabled: true, dir: path.join(stateDir, "counters"), file: "route-counters.json" },
      }),
    });
    await hook(
      { prompt: "写一个 Python 去重函数并给示例" },
      { sessionKey: "agent:main:main", sessionId: "s4", trigger: "user" },
    );
    await hook({ prompt: "/new" }, { sessionKey: "agent:main:main", sessionId: "s4", trigger: "user" });

    const program = await createRouterCli({
      stateDir,
      pluginConfig: registerConfig({
        audit: { enabled: false },
        counters: { enabled: true, dir: path.join(stateDir, "counters"), file: "route-counters.json" },
      }),
    });

    const logs: string[] = [];
    const consoleSpy = vi.spyOn(console, "log").mockImplementation((value?: unknown) => {
      logs.push(String(value ?? ""));
    });
    try {
      await program.parseAsync(["router", "stats", "--json"], { from: "user" });
    } finally {
      consoleSpy.mockRestore();
    }

    const parsed = JSON.parse(logs[0] || "{}") as {
      totals?: { decisions?: number; skipped?: number };
      byLane?: { medium?: number };
    };
    expect(parsed.totals?.decisions).toBe(1);
    expect(parsed.totals?.skipped).toBe(1);
    expect(parsed.byLane?.medium).toBe(1);
  });

  it("summarizes recent audit events via router eval helpers", async () => {
    const auditPath = path.join(stateDir, "audit", "adaptive-model-router.audit.jsonl");
    await fs.mkdir(path.dirname(auditPath), { recursive: true });
    await fs.writeFile(
      auditPath,
      [
        JSON.stringify({
          ts: "2026-03-10T08:00:00.000Z",
          type: "route_decision",
          trigger: "user",
          lane: "high",
          policy: "quality",
          policySource: "prompt",
          stickyApplied: true,
          shadowComparisons: [{ policy: "cost", providerOverride: "openrouter", modelOverride: "openai/gpt-4o", ref: "openrouter/openai/gpt-4o" }],
          providerOverride: "openrouter",
          modelOverride: "openai/gpt-5.1",
        }),
        JSON.stringify({
          ts: "2026-03-10T08:01:00.000Z",
          type: "route_skipped",
          trigger: "user",
          reason: "system-command",
        }),
      ].join("\n"),
      "utf8",
    );

    const summary = await summarizeAuditLog(auditPath, 10);
    expect(summary.decisions).toBe(1);
    expect(summary.skipped).toBe(1);
    expect(summary.byModel["openrouter/openai/gpt-5.1"]).toBe(1);
    expect(summary.shadowDecisions).toBe(1);
    expect(formatEvalSummary(summary)).toContain("Adaptive Model Router Eval");
  });

  it("filters audit events by session, type, text, and timestamp", async () => {
    const auditPath = path.join(stateDir, "audit", "adaptive-model-router.audit.jsonl");
    await fs.mkdir(path.dirname(auditPath), { recursive: true });
    await fs.writeFile(
      auditPath,
      [
        JSON.stringify({
          ts: "2026-03-10T07:59:00.000Z",
          type: "route_decision",
          sessionKey: "agent:main:other",
          sessionId: "s-old",
          trigger: "user",
          lane: "low",
          policy: "latency",
          providerOverride: "openrouter",
          modelOverride: "openai/gpt-4o-mini",
        }),
        JSON.stringify({
          ts: "2026-03-10T08:02:00.000Z",
          type: "feedback_signal",
          sessionKey: "agent:main:focus",
          sessionId: "s-focus",
          trigger: "user",
          signal: "retry",
          matched: "再试一次",
          previousLane: "medium",
          adjustedLane: "high",
        }),
        JSON.stringify({
          ts: "2026-03-10T08:03:00.000Z",
          type: "route_decision",
          sessionKey: "agent:main:focus",
          sessionId: "s-focus",
          trigger: "user",
          lane: "high",
          policy: "quality",
          feedbackSignal: "retry",
          providerOverride: "openrouter",
          modelOverride: "openai/gpt-5.1",
        }),
      ].join("\n"),
      "utf8",
    );

    const summary = await queryAuditLog(auditPath, {
      limit: 20,
      types: ["route_decision"],
      session: "focus",
      trigger: "user",
      contains: "retry",
      since: "2026-03-10T08:00:00.000Z",
      includeArchives: false,
    });

    expect(summary.scannedLines).toBe(3);
    expect(summary.matchedLines).toBe(1);
    expect(summary.matches[0]?.type).toBe("route_decision");
    expect(summary.matches[0]?.sessionKey).toBe("agent:main:focus");
    expect(formatAuditQuerySummary(summary)).toContain("matched=1");
    expect(formatAuditQuerySummary(summary)).toContain("feedback=retry");
  });

  it("exposes filtered audit queries via router audit", async () => {
    const auditPath = path.join(stateDir, "audit", "adaptive-model-router.audit.jsonl");
    await fs.mkdir(path.dirname(auditPath), { recursive: true });
    await fs.writeFile(
      auditPath,
      [
        JSON.stringify({
          ts: "2026-03-10T08:00:00.000Z",
          type: "route_skipped",
          sessionKey: "agent:main:main",
          sessionId: "s-audit-cli",
          trigger: "user",
          reason: "system-command",
        }),
        JSON.stringify({
          ts: "2026-03-10T08:01:00.000Z",
          type: "route_decision",
          sessionKey: "agent:main:main",
          sessionId: "s-audit-cli",
          trigger: "user",
          lane: "medium",
          policy: "balanced",
          providerOverride: "openrouter",
          modelOverride: "openai/gpt-4o",
        }),
      ].join("\n"),
      "utf8",
    );

    const program = await createRouterCli({
      stateDir,
      pluginConfig: registerConfig({
        audit: { enabled: true, dir: path.join(stateDir, "audit"), file: "adaptive-model-router.audit.jsonl" },
      }),
    });

    const logs: string[] = [];
    const consoleSpy = vi.spyOn(console, "log").mockImplementation((value?: unknown) => {
      logs.push(String(value ?? ""));
    });
    try {
      await program.parseAsync(
        ["router", "audit", "--type", "route_decision", "--session", "main", "--json"],
        { from: "user" },
      );
    } finally {
      consoleSpy.mockRestore();
    }

    const parsed = JSON.parse(logs[0] || "{}") as {
      matchedLines?: number;
      matches?: Array<{ type?: string; lane?: string }>;
    };
    expect(parsed.matchedLines).toBe(1);
    expect(parsed.matches?.[0]?.type).toBe("route_decision");
    expect(parsed.matches?.[0]?.lane).toBe("medium");
  });

  it("includes rotated archives in audit queries when requested", async () => {
    const auditPath = path.join(stateDir, "audit", "adaptive-model-router.audit.jsonl");
    await fs.mkdir(path.dirname(auditPath), { recursive: true });
    await fs.writeFile(
      `${auditPath}.1`,
      `${JSON.stringify({
        ts: "2026-03-10T07:58:00.000Z",
        type: "route_decision",
        sessionKey: "agent:main:archive",
        sessionId: "s-archive-1",
        trigger: "user",
        lane: "high",
        policy: "quality",
        providerOverride: "openrouter",
        modelOverride: "openai/gpt-5.1",
      })}\n`,
      "utf8",
    );
    await fs.writeFile(
      auditPath,
      `${JSON.stringify({
        ts: "2026-03-10T08:05:00.000Z",
        type: "route_decision",
        sessionKey: "agent:main:current",
        sessionId: "s-current-1",
        trigger: "user",
        lane: "medium",
        policy: "balanced",
        providerOverride: "openrouter",
        modelOverride: "openai/gpt-4o",
      })}\n`,
      "utf8",
    );

    const currentOnly = await queryAuditLog(auditPath, {
      limit: 20,
      types: ["route_decision"],
      session: "",
      trigger: "",
      contains: "",
      since: "",
      includeArchives: false,
    });
    const withArchives = await queryAuditLog(auditPath, {
      limit: 20,
      types: ["route_decision"],
      session: "",
      trigger: "",
      contains: "",
      since: "",
      includeArchives: true,
    });

    expect(currentOnly.matchedLines).toBe(1);
    expect(withArchives.matchedLines).toBe(2);
    expect(withArchives.paths).toContain(`${auditPath}.1`);
    expect(formatAuditQuerySummary(withArchives)).toContain("archives=on");
  });

  it("includes rotated archives in router eval when requested", async () => {
    const auditPath = path.join(stateDir, "audit", "adaptive-model-router.audit.jsonl");
    await fs.mkdir(path.dirname(auditPath), { recursive: true });
    await fs.writeFile(
      `${auditPath}.1`,
      `${JSON.stringify({
        ts: "2026-03-10T07:58:00.000Z",
        type: "route_skipped",
        trigger: "user",
        reason: "system-command",
      })}\n`,
      "utf8",
    );
    await fs.writeFile(
      auditPath,
      `${JSON.stringify({
        ts: "2026-03-10T08:05:00.000Z",
        type: "route_decision",
        trigger: "user",
        lane: "medium",
        policy: "balanced",
        policySource: "default",
        providerOverride: "openrouter",
        modelOverride: "openai/gpt-4o",
      })}\n`,
      "utf8",
    );

    const currentOnly = await summarizeAuditLog(auditPath, 20);
    const withArchives = await summarizeAuditLog(auditPath, 20, true);

    expect(currentOnly.skipped).toBe(0);
    expect(withArchives.skipped).toBe(1);
    expect(withArchives.paths).toContain(`${auditPath}.1`);

    const program = await createRouterCli({
      stateDir,
      pluginConfig: registerConfig({
        audit: {
          enabled: true,
          dir: path.join(stateDir, "audit"),
          file: "adaptive-model-router.audit.jsonl",
          maxPromptChars: 240,
          maxBytes: 0,
          maxFiles: 5,
        },
      }),
    });

    const logs: string[] = [];
    const consoleSpy = vi.spyOn(console, "log").mockImplementation((value?: unknown) => {
      logs.push(String(value ?? ""));
    });
    try {
      await program.parseAsync(["router", "eval", "--archives", "--json"], { from: "user" });
    } finally {
      consoleSpy.mockRestore();
    }

    const parsed = JSON.parse(logs[0] || "{}") as { skipped?: number; paths?: string[] };
    expect(parsed.skipped).toBe(1);
    expect(parsed.paths).toContain(`${auditPath}.1`);
  });

  it("formats empty counter reports safely", () => {
    expect(
      formatCountersReport({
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
      }),
    ).toContain("Adaptive Model Router Stats");
  });

  it("uses the remote judge for borderline prompts when enabled", async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  lane: "high",
                  confidence: 0.88,
                  reason: "multi-step code task",
                }),
              },
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );
    vi.stubGlobal("fetch", fetchMock);

    const hook = await createBeforeModelResolveHook({
      stateDir,
      pluginConfig: registerConfig({
        audit: { enabled: true, dir: path.join(stateDir, "audit"), file: "adaptive-model-router.audit.jsonl" },
        remoteJudge: {
          enabled: true,
          endpoint: "https://router-judge.example/v1/chat/completions",
          apiKey: "test-key",
          model: "openrouter/openai/gpt-4o-mini",
          minConfidence: 0.55,
          maxConfidence: 0.72,
          maxPromptChars: 800,
          timeoutMs: 3000,
          maxOutputTokens: 120,
          headers: {
            "x-test-header": "router",
          },
        },
      }),
    });

    const out = (await hook(
      { prompt: "写一个 Python 去重函数" },
      { sessionKey: "agent:main:main", sessionId: "s5", trigger: "user" },
    )) as { modelOverride?: string };

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(out.modelOverride).toBe("gpt-5.1");

    const auditRaw = await fs.readFile(path.join(stateDir, "audit", "adaptive-model-router.audit.jsonl"), "utf8");
    expect(auditRaw).toContain('"type":"remote_judge"');
    expect(auditRaw).toContain('"source":"remote"');
  });

  it("falls back to local routing when remote judge response is invalid", async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: "not-json",
              },
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );
    vi.stubGlobal("fetch", fetchMock);

    const hook = await createBeforeModelResolveHook({
      stateDir,
      pluginConfig: registerConfig({
        audit: { enabled: true, dir: path.join(stateDir, "audit"), file: "adaptive-model-router.audit.jsonl" },
        remoteJudge: {
          enabled: true,
          endpoint: "https://router-judge.example/v1/chat/completions",
          apiKey: "test-key",
          model: "openrouter/openai/gpt-4o-mini",
          minConfidence: 0.55,
          maxConfidence: 0.72,
          maxPromptChars: 800,
          timeoutMs: 3000,
          maxOutputTokens: 120,
        },
      }),
    });

    const out = (await hook(
      { prompt: "写一个 Python 去重函数" },
      { sessionKey: "agent:main:main", sessionId: "s6", trigger: "user" },
    )) as { modelOverride?: string };

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(out.modelOverride).toBe("gpt-5-mini");

    const auditRaw = await fs.readFile(path.join(stateDir, "audit", "adaptive-model-router.audit.jsonl"), "utf8");
    expect(auditRaw).toContain('"type":"remote_judge"');
    expect(auditRaw).toContain('"error":"invalid_response"');
  });

  it("skips cooled-down models after a transient failure", async () => {
    const { hooks } = await createPluginHarness({
      stateDir,
      pluginConfig: registerConfig({
        audit: { enabled: false },
        health: {
          enabled: true,
          maxEntries: 64,
          sessionTtlMs: 60 * 60 * 1000,
          recordSuccessClearsCooldown: true,
          cooldownMs: {
            rateLimit: 300_000,
            overloaded: 180_000,
            timeout: 60_000,
            billing: 600_000,
          },
        },
      }),
    });

    const llmInput = hooks.llm_input as (event: Record<string, unknown>, ctx?: Record<string, unknown>) => Promise<void>;
    const agentEnd = hooks.agent_end as (event: Record<string, unknown>, ctx?: Record<string, unknown>) => Promise<void>;
    const beforeModelResolve = hooks.before_model_resolve as (
      event: { prompt: string },
      ctx?: Record<string, unknown>,
    ) => Promise<{ modelOverride?: string }>;

    await llmInput(
      {
        runId: "run-1",
        sessionId: "s7",
        provider: "openai",
        model: "gpt-5-mini",
        prompt: "写一个 Python 去重函数",
        historyMessages: [],
        imagesCount: 0,
      },
      { sessionKey: "agent:main:main", sessionId: "s7", trigger: "user" },
    );
    await agentEnd(
      {
        success: false,
        error: "429 Too Many Requests: rate limit exceeded",
        messages: [],
      },
      { sessionKey: "agent:main:main", sessionId: "s7", trigger: "user" },
    );

    const out = await beforeModelResolve(
      { prompt: "写一个 Python 去重函数" },
      { sessionKey: "agent:main:main", sessionId: "s8", trigger: "user" },
    );

    expect(out.modelOverride).toBe("gpt-4.1-mini");
  });

  it("clears cooldown after a successful llm output for the same model", async () => {
    const { hooks } = await createPluginHarness({
      stateDir,
      pluginConfig: registerConfig({
        audit: { enabled: false },
        health: {
          enabled: true,
          maxEntries: 64,
          sessionTtlMs: 60 * 60 * 1000,
          recordSuccessClearsCooldown: true,
          cooldownMs: {
            rateLimit: 300_000,
            overloaded: 180_000,
            timeout: 60_000,
            billing: 600_000,
          },
        },
      }),
    });

    const llmInput = hooks.llm_input as (event: Record<string, unknown>, ctx?: Record<string, unknown>) => Promise<void>;
    const llmOutput = hooks.llm_output as (event: Record<string, unknown>, ctx?: Record<string, unknown>) => Promise<void>;
    const agentEnd = hooks.agent_end as (event: Record<string, unknown>, ctx?: Record<string, unknown>) => Promise<void>;
    const beforeModelResolve = hooks.before_model_resolve as (
      event: { prompt: string },
      ctx?: Record<string, unknown>,
    ) => Promise<{ modelOverride?: string }>;

    await llmInput(
      {
        runId: "run-2",
        sessionId: "s9",
        provider: "openai",
        model: "gpt-5-mini",
        prompt: "写一个 Python 去重函数",
        historyMessages: [],
        imagesCount: 0,
      },
      { sessionKey: "agent:main:main", sessionId: "s9", trigger: "user" },
    );
    await agentEnd(
      {
        success: false,
        error: "429 Too Many Requests: rate limit exceeded",
        messages: [],
      },
      { sessionKey: "agent:main:main", sessionId: "s9", trigger: "user" },
    );
    await llmOutput(
      {
        runId: "run-2",
        sessionId: "s9",
        provider: "openai",
        model: "gpt-5-mini",
        assistantTexts: ["ok"],
      },
      { sessionKey: "agent:main:main", sessionId: "s9", trigger: "user" },
    );

    const out = await beforeModelResolve(
      { prompt: "写一个 Python 去重函数" },
      { sessionKey: "agent:main:main", sessionId: "s10", trigger: "user" },
    );

    expect(out.modelOverride).toBe("gpt-5-mini");
  });

  it("upgrades retry follow-up prompts to a stronger route", async () => {
    const { hooks } = await createPluginHarness({
      stateDir,
      pluginConfig: registerConfig({
        audit: { enabled: true, dir: path.join(stateDir, "audit"), file: "adaptive-model-router.audit.jsonl" },
      }),
    });

    const beforeModelResolve = hooks.before_model_resolve as (
      event: { prompt: string },
      ctx?: Record<string, unknown>,
    ) => Promise<{ modelOverride?: string }>;

    const first = await beforeModelResolve(
      { prompt: "写一个 Python 去重函数" },
      { sessionKey: "agent:main:main", sessionId: "s11", trigger: "user" },
    );
    expect(first.modelOverride).toBe("gpt-5-mini");

    const second = await beforeModelResolve(
      { prompt: "再试一次，这次更详细一点，并补充风险" },
      { sessionKey: "agent:main:main", sessionId: "s11", trigger: "user" },
    );
    expect(second.modelOverride).toBe("gpt-5.1");

    const auditRaw = await fs.readFile(path.join(stateDir, "audit", "adaptive-model-router.audit.jsonl"), "utf8");
    expect(auditRaw).toContain('"type":"feedback_signal"');
    expect(auditRaw).toContain('"feedbackSignal":"retry"');
  });

  it("escalates deepen follow-ups while keeping the stronger previous lane", async () => {
    const { hooks } = await createPluginHarness({
      stateDir,
      pluginConfig: registerConfig({
        audit: { enabled: false },
      }),
    });

    const beforeModelResolve = hooks.before_model_resolve as (
      event: { prompt: string },
      ctx?: Record<string, unknown>,
    ) => Promise<{ modelOverride?: string }>;

    await beforeModelResolve(
      { prompt: "比较 Docker Compose 和 Kubernetes 的迁移风险，并给建议" },
      { sessionKey: "agent:main:main", sessionId: "s12", trigger: "user" },
    );

    const followup = await beforeModelResolve(
      { prompt: "继续展开，给我更详细的 trade-off 分析" },
      { sessionKey: "agent:main:main", sessionId: "s12", trigger: "user" },
    );
    expect(followup.modelOverride).toBe("gpt-5.1");
  });

  it("downgrades repeated high-lane requests when the session high-lane quota is exhausted", async () => {
    const { hooks } = await createPluginHarness({
      stateDir,
      pluginConfig: registerConfig({
        audit: { enabled: true, dir: path.join(stateDir, "audit"), file: "adaptive-model-router.audit.jsonl" },
        budget: {
          enabled: true,
          dir: path.join(stateDir, "budget"),
          file: "budget-state.json",
          dailyUsdLimit: 0,
          sessionUsdLimit: 0,
          maxHighLaneRequestsPerDay: 0,
          maxHighLaneRequestsPerSession: 1,
          preferCostPolicyWhenLimited: true,
          maxLaneOnBudgetExceeded: "medium",
          maxLaneOnQuotaExceeded: "medium",
        },
      }),
    });

    const beforeModelResolve = hooks.before_model_resolve as (
      event: { prompt: string },
      ctx?: Record<string, unknown>,
    ) => Promise<{ modelOverride?: string }>;

    const first = await beforeModelResolve(
      { prompt: "设计一个跨地域高可用架构，并分析迁移风险、故障切换和回滚策略" },
      { sessionKey: "agent:main:main", sessionId: "s13", trigger: "user" },
    );
    expect(first.modelOverride).toBe("gpt-5.1");

    const second = await beforeModelResolve(
      { prompt: "再补充一个跨地域高可用架构的回滚策略和容灾 trade-off" },
      { sessionKey: "agent:main:main", sessionId: "s13", trigger: "user" },
    );
    expect(second.modelOverride).toBe("gpt-4.1-mini");

    const auditRaw = await fs.readFile(path.join(stateDir, "audit", "adaptive-model-router.audit.jsonl"), "utf8");
    expect(auditRaw).toContain('"budgetReason":"session_high_lane"');
  });

  it("tracks usage cost and downgrades after the session USD budget is exceeded", async () => {
    const { hooks } = await createPluginHarness({
      stateDir,
      pluginConfig: registerConfig({
        audit: { enabled: true, dir: path.join(stateDir, "audit"), file: "adaptive-model-router.audit.jsonl" },
        modelCatalog: {
          "openai/gpt-4o-mini": {
            structuredOutput: true,
            reasoningLevel: "low",
            inputUsdPer1m: 1,
            outputUsdPer1m: 1,
          },
          "openai/gpt-4.1-mini": {
            structuredOutput: true,
            reasoningLevel: "medium",
            inputUsdPer1m: 1,
            outputUsdPer1m: 1,
          },
          "openai/gpt-4o": {
            structuredOutput: true,
            reasoningLevel: "medium",
            inputUsdPer1m: 1,
            outputUsdPer1m: 1,
          },
          "openai/gpt-5-mini": {
            structuredOutput: true,
            longContext: true,
            reasoningLevel: "medium",
            inputUsdPer1m: 2,
            outputUsdPer1m: 2,
          },
          "openai/gpt-5.1": {
            structuredOutput: true,
            longContext: true,
            reasoningLevel: "high",
            inputUsdPer1m: 10,
            outputUsdPer1m: 10,
          },
        },
        budget: {
          enabled: true,
          dir: path.join(stateDir, "budget"),
          file: "budget-state.json",
          dailyUsdLimit: 0,
          sessionUsdLimit: 0.001,
          maxHighLaneRequestsPerDay: 0,
          maxHighLaneRequestsPerSession: 0,
          preferCostPolicyWhenLimited: true,
          maxLaneOnBudgetExceeded: "medium",
          maxLaneOnQuotaExceeded: "medium",
        },
      }),
    });

    const beforeModelResolve = hooks.before_model_resolve as (
      event: { prompt: string },
      ctx?: Record<string, unknown>,
    ) => Promise<{ modelOverride?: string }>;
    const llmOutput = hooks.llm_output as (event: Record<string, unknown>, ctx?: Record<string, unknown>) => Promise<void>;

    const first = await beforeModelResolve(
      { prompt: "设计一个跨地域高可用架构，并分析迁移风险、故障切换和回滚策略" },
      { sessionKey: "agent:main:main", sessionId: "s14", trigger: "user" },
    );
    expect(first.modelOverride).toBe("gpt-5.1");

    await llmOutput(
      {
        provider: "openai",
        model: "gpt-5.1",
        usage: {
          input: 100,
          output: 100,
        },
      },
      { sessionKey: "agent:main:main", sessionId: "s14", trigger: "user" },
    );

    const second = await beforeModelResolve(
      { prompt: "请继续详细分析这个高可用架构的多区域故障切换与回滚策略" },
      { sessionKey: "agent:main:main", sessionId: "s14", trigger: "user" },
    );
    expect(second.modelOverride).toBe("gpt-4.1-mini");

    const auditRaw = await fs.readFile(path.join(stateDir, "audit", "adaptive-model-router.audit.jsonl"), "utf8");
    expect(auditRaw).toContain('"budgetReason":"session_usd"');
  });

  it("suggests threshold calibration from feedback and budget pressure", async () => {
    const auditPath = path.join(stateDir, "audit", "adaptive-model-router.audit.jsonl");
    await fs.mkdir(path.dirname(auditPath), { recursive: true });
    await fs.writeFile(
      auditPath,
      [
        JSON.stringify({ type: "route_decision", lane: "low" }),
        JSON.stringify({ type: "route_decision", lane: "low" }),
        JSON.stringify({ type: "route_decision", lane: "medium" }),
        JSON.stringify({ type: "feedback_signal", signal: "retry", previousLane: "low" }),
        JSON.stringify({ type: "feedback_signal", signal: "deepen", previousLane: "medium" }),
        JSON.stringify({ type: "route_decision", lane: "medium", budgetReason: "session_high_lane" }),
      ].join("\n"),
      "utf8",
    );

    const summary = await calibrateAuditLog(auditPath, registerConfig() as any, 20);
    expect(summary.suggestedThresholds.lowMax).toBe(0);
    expect(summary.suggestedThresholds.mediumMax).toBe(3);
    expect(summary.recommendations.join(" ")).toContain("mediumMax");
    expect(formatCalibrationSummary(summary)).toContain("Adaptive Model Router Calibration");
  });

  it("builds a learned-router model from recent audit lines", async () => {
    const auditPath = path.join(stateDir, "audit", "adaptive-model-router.audit.jsonl");
    await fs.mkdir(path.dirname(auditPath), { recursive: true });
    await fs.writeFile(
      auditPath,
      [
        JSON.stringify({
          type: "route_decision",
          lane: "low",
          promptPreview: "快速一句话总结，不要解释 OpenClaw 是什么",
        }),
        JSON.stringify({
          type: "route_decision",
          lane: "high",
          promptPreview: "设计一个跨地域高可用架构并分析回滚风险",
        }),
      ].join("\n"),
      "utf8",
    );

    const model = await buildLearnedRouterModel(auditPath, registerConfig({ learnedRouter: { maxExamples: 10 } }) as any, 20);
    expect(model.examples).toHaveLength(2);
    expect(model.examples[1]?.lane).toBe("high");
    expect(model.examples[1]?.tokens.length).toBeGreaterThan(0);
  });

  it("auto-trains the learned router after enough new decisions", async () => {
    const auditDir = path.join(stateDir, "audit");
    const learnedStateDir = path.join(stateDir, "state");
    const hook = await createBeforeModelResolveHook({
      stateDir,
      pluginConfig: registerConfig({
        audit: { enabled: true, dir: auditDir, file: "adaptive-model-router.audit.jsonl" },
        learnedRouter: {
          enabled: true,
          dir: learnedStateDir,
          file: "learned-router.json",
          minConfidence: 0.55,
          maxConfidence: 0.72,
          maxExamples: 50,
          k: 3,
          minSimilarity: 0.1,
          ignoreBudgetAdjusted: true,
          autoTrain: {
            enabled: true,
            minNewDecisions: 1,
            cooldownMs: 0,
            maxAuditLines: 50,
          },
        },
      }),
    });

    await hook(
      { prompt: "写一个 Python 去重函数并给示例" },
      { sessionKey: "agent:main:main", sessionId: "s-auto-train", trigger: "user" },
    );

    const model = JSON.parse(await fs.readFile(path.join(learnedStateDir, "learned-router.json"), "utf8")) as {
      examples?: Array<unknown>;
    };
    expect(model.examples?.length).toBeGreaterThan(0);

    const auditRaw = await fs.readFile(path.join(auditDir, "adaptive-model-router.audit.jsonl"), "utf8");
    expect(auditRaw).toContain('"type":"learned_router_train"');
  });

  it("uses the learned router to upgrade borderline prompts after training", async () => {
    const auditPath = path.join(stateDir, "audit", "adaptive-model-router.audit.jsonl");
    await fs.mkdir(path.dirname(auditPath), { recursive: true });
    await fs.writeFile(
      auditPath,
      [
        JSON.stringify({
          type: "route_decision",
          lane: "high",
          source: "local",
          promptPreview: "比较 Kubernetes 与 Docker Compose 的迁移风险和架构 trade-off",
        }),
        JSON.stringify({
          type: "route_decision",
          lane: "high",
          source: "local",
          promptPreview: "设计一个跨地域高可用架构并分析回滚风险与容灾方案",
        }),
      ].join("\n"),
      "utf8",
    );

    const program = await createRouterCli({
      stateDir,
      pluginConfig: registerConfig({
        audit: { enabled: true, dir: path.join(stateDir, "audit"), file: "adaptive-model-router.audit.jsonl" },
        learnedRouter: {
          enabled: true,
          dir: path.join(stateDir, "state"),
          file: "learned-router.json",
          minConfidence: 0.55,
          maxConfidence: 0.72,
          maxExamples: 50,
          k: 3,
          minSimilarity: 0.1,
          ignoreBudgetAdjusted: true,
        },
      }),
    });

    const logs: string[] = [];
    const consoleSpy = vi.spyOn(console, "log").mockImplementation((value?: unknown) => {
      logs.push(String(value ?? ""));
    });
    try {
      await program.parseAsync(["router", "train", "--json"], { from: "user" });
    } finally {
      consoleSpy.mockRestore();
    }

    expect(JSON.parse(logs[0] || "{}").examples).toBe(2);

    const hook = await createBeforeModelResolveHook({
      stateDir,
      pluginConfig: registerConfig({
        audit: { enabled: true, dir: path.join(stateDir, "audit"), file: "adaptive-model-router.audit.jsonl" },
        learnedRouter: {
          enabled: true,
          dir: path.join(stateDir, "state"),
          file: "learned-router.json",
          minConfidence: 0.55,
          maxConfidence: 0.72,
          maxExamples: 50,
          k: 3,
          minSimilarity: 0.1,
          ignoreBudgetAdjusted: true,
        },
      }),
    });

    const out = (await hook(
      { prompt: "比较 Docker Compose 和 Kubernetes，并给建议" },
      { sessionKey: "agent:main:main", sessionId: "s15", trigger: "user" },
    )) as { modelOverride?: string };

    expect(out.modelOverride).toBe("gpt-5.1");

    const auditRaw = await fs.readFile(auditPath, "utf8");
    expect(auditRaw).toContain('"type":"learned_router"');
    expect(auditRaw).toContain('"predictedLane":"high"');
  });
});

function registerConfig(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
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
    thresholds: { lowMax: 1, mediumMax: 4 },
    preferHigherWhenUncertain: true,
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
      low: ["不要解释"],
      medium: ["给示例"],
      high: ["高可用架构"],
    },
    signals: {
      simpleLow: ["翻译", "同义词", "一句话", "一个词", "一个字", "只回答", "只输出", "只给答案", "只要答案"],
      latency: ["快速", "brief"],
      cost: ["省钱", "cheap"],
      quality: ["仔细分析", "best"],
      code: ["函数", "脚本", "代码"],
      compare: ["比较", "对比", "trade-off"],
      risk: ["风险", "迁移", "回滚"],
      architecture: ["架构", "高可用", "容灾"],
      structuredOutput: ["json", "表格", "模板", "步骤", "清单"],
      recommendation: ["建议", "推荐"],
      longContext: ["长日志", "完整日志", "全文"],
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
      enabled: false,
      file: "adaptive-model-router.audit.jsonl",
      maxPromptChars: 240,
      maxBytes: 0,
      maxFiles: 5,
    },
    counters: { enabled: true, file: "route-counters.json" },
    remoteJudge: {
      enabled: false,
      endpoint: "",
      apiKey: "",
      apiKeyEnv: "OPENCLAW_MODEL_ROUTER_JUDGE_API_KEY",
      model: "openai/gpt-4o-mini",
      timeoutMs: 4000,
      maxPromptChars: 1200,
      minConfidence: 0.55,
      maxConfidence: 0.80,
      maxOutputTokens: 120,
      headers: {},
    },
    learnedRouter: {
      enabled: false,
      file: "learned-router.json",
      minConfidence: 0.55,
      maxConfidence: 0.72,
      maxExamples: 400,
      k: 5,
      minSimilarity: 0.12,
      ignoreBudgetAdjusted: true,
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
      file: "budget-state.json",
      dailyUsdLimit: 0,
      sessionUsdLimit: 0,
      maxHighLaneRequestsPerDay: 0,
      maxHighLaneRequestsPerSession: 0,
      preferCostPolicyWhenLimited: true,
      maxLaneOnBudgetExceeded: "medium",
      maxLaneOnQuotaExceeded: "medium",
    },
    ...overrides,
  };
}
