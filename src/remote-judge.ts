import { clipText, clamp } from "./text.js";
import { isLane } from "./config.js";
import type { RemoteJudgeResult, RouteDecision, RouterConfig } from "./types.js";

function resolveRemoteJudgeApiKey(cfg: RouterConfig): string {
  if (cfg.remoteJudge.apiKey) {
    return cfg.remoteJudge.apiKey;
  }
  const envName = cfg.remoteJudge.apiKeyEnv.trim();
  return envName ? process.env[envName]?.trim() || "" : "";
}

function shouldUseRemoteJudge(cfg: RouterConfig, prompt: string, decision: Omit<RouteDecision, "stickyApplied">): boolean {
  if (!cfg.remoteJudge.enabled) {
    return false;
  }
  if (!cfg.remoteJudge.endpoint || !cfg.remoteJudge.model) {
    return false;
  }
  if (decision.source !== "local") {
    return false;
  }
  if (decision.reason.startsWith("force:")) {
    return false;
  }
  if (decision.confidence < cfg.remoteJudge.minConfidence || decision.confidence > cfg.remoteJudge.maxConfidence) {
    return false;
  }
  return prompt.trim().length > 0;
}

function extractMessageText(value: unknown): string {
  if (typeof value === "string") {
    return value;
  }
  if (Array.isArray(value)) {
    return value
      .map((item) => {
        if (typeof item === "string") {
          return item;
        }
        if (!item || typeof item !== "object") {
          return "";
        }
        const record = item as Record<string, unknown>;
        return typeof record.text === "string" ? record.text : "";
      })
      .join("\n");
  }
  return "";
}

function parseFirstJsonObject(text: string): Record<string, unknown> | null {
  const raw = String(text || "").trim();
  if (!raw) {
    return null;
  }
  try {
    return JSON.parse(raw) as Record<string, unknown>;
  } catch {
    const match = raw.match(/\{[\s\S]*\}/);
    if (!match) {
      return null;
    }
    try {
      return JSON.parse(match[0]) as Record<string, unknown>;
    } catch {
      return null;
    }
  }
}

export async function maybeApplyRemoteJudge(
  cfg: RouterConfig,
  prompt: string,
  decision: Omit<RouteDecision, "stickyApplied">,
): Promise<RemoteJudgeResult> {
  const baseResult: RemoteJudgeResult = {
    attempted: false,
    applied: false,
    decision,
    model: cfg.remoteJudge.model,
    endpoint: cfg.remoteJudge.endpoint,
  };
  if (!shouldUseRemoteJudge(cfg, prompt, decision)) {
    return baseResult;
  }

  const apiKey = resolveRemoteJudgeApiKey(cfg);
  if (!apiKey) {
    return {
      ...baseResult,
      attempted: true,
      error: "missing_api_key",
    };
  }

  const clippedPrompt = clipText(prompt, cfg.remoteJudge.maxPromptChars);
  const requestBody = {
    model: cfg.remoteJudge.model,
    temperature: 0,
    max_tokens: cfg.remoteJudge.maxOutputTokens,
    messages: [
      {
        role: "system",
        content:
          'You are a model-routing judge. Classify only the difficulty lane for the user prompt. Return strict JSON: {"lane":"low|medium|high","confidence":0.0,"reason":"short"}',
      },
      {
        role: "user",
        content: JSON.stringify({
          prompt: clippedPrompt,
          localDecision: {
            lane: decision.lane,
            policy: decision.policy,
            confidence: Number(decision.confidence.toFixed(4)),
            reason: decision.reason,
          },
          requirements: decision.requirements,
        }),
      },
    ],
  };

  try {
    const response = await fetch(cfg.remoteJudge.endpoint, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${apiKey}`,
        ...cfg.remoteJudge.headers,
      },
      body: JSON.stringify(requestBody),
      signal: AbortSignal.timeout(cfg.remoteJudge.timeoutMs),
    });
    const raw = await response.text();
    if (!response.ok) {
      return {
        ...baseResult,
        attempted: true,
        rawResponse: clipText(raw, 240),
        error: `http_${response.status}`,
      };
    }

    const payload = parseFirstJsonObject(
      extractMessageText((JSON.parse(raw) as { choices?: Array<{ message?: { content?: unknown } }> }).choices?.[0]?.message?.content),
    );
    if (!payload || !isLane(payload.lane)) {
      return {
        ...baseResult,
        attempted: true,
        rawResponse: clipText(raw, 240),
        error: "invalid_response",
      };
    }

    const remoteConfidence =
      typeof payload.confidence === "number" && Number.isFinite(payload.confidence)
        ? clamp(payload.confidence, 0, 1)
        : decision.confidence;
    const remoteReason = typeof payload.reason === "string" && payload.reason.trim() ? payload.reason.trim() : "remote-judge";
    const applied = payload.lane !== decision.lane;
    return {
      attempted: true,
      applied,
      model: cfg.remoteJudge.model,
      endpoint: cfg.remoteJudge.endpoint,
      rawResponse: clipText(raw, 240),
      remoteLane: payload.lane,
      remoteConfidence,
      reason: remoteReason,
      decision: applied
        ? {
            ...decision,
            lane: payload.lane,
            confidence: remoteConfidence,
            source: "remote",
            reason: `remote:${remoteReason}`,
          }
        : {
            ...decision,
            confidence: Math.max(decision.confidence, remoteConfidence),
          },
    };
  } catch (error) {
    return {
      ...baseResult,
      attempted: true,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}
