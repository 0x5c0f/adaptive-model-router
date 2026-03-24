# Provider 选型案例

基于 2026-03-11 查到的官方资料与 OpenClaw 当前 provider 命名整理。

这个文件不是插件默认值，也不是“唯一正确答案”。它的目标是：

- 给 `adaptive-model-router` 提供更像“研究型选型”的案例库
- 让 `lanes` 和 `modelCatalog` 一起出现，减少配置缺口
- 把直连 provider 和网关 provider 分开看

使用时建议注意：

- 这里的代码块都是 `plugins.entries.adaptive-model-router.config` 下的片段
- `policies.default` 只是切换默认风格，真正的候选分层主要由 `lanes` 决定
- 如果某家 provider 的官方价格或模型命名变化很快，优先相信该 provider 的最新官方文档
- 对 OpenRouter、Vercel AI Gateway 这类网关，建议更看重稳定的模型引用和可复制性，价格字段可以晚一点再补
- 这里的 `modelCatalog.longContext` 表示“是否推荐让这个模型承接长会话/长文档请求”
- 它是路由策略元数据，不是对厂商官方最大上下文窗口的逐字镜像

## 推荐的正式生产配置

如果你不想一上来在每个 provider 之间反复比较，先从下面这几套里挑。

大多数用户优先看：

- `OpenAI` 直连平衡型
- `OpenRouter` 网关通用型
- `Vercel AI Gateway` 网关稳态型

如果你明确偏质量优先、复杂任务占比高，再看 `Anthropic` 直连方案。

### OpenAI 直连平衡型

适合：

- 想要一套最稳、最容易解释、价格梯度清晰的正式生产方案
- 希望 `cost / balanced / quality` 三档分层都比较自然
- 不想先引入额外网关变量

推荐理由：

- 当前价格梯度最清楚
- `gpt-4o-mini / gpt-4.1-mini / gpt-5-mini / gpt-5 / gpt-5.1` 的分层最容易做 lane 设计
- 也是最适合作为其他 provider 配置对照组的一套

建议直接用下方的 `OpenAI` 基准方案，并保持：

```jsonc
{
  "policies": { "default": "balanced" },
  "budget": {
    "enabled": true,
    "maxHighLaneRequestsPerDay": 20,
    "maxHighLaneRequestsPerSession": 3,
    "preferCostPolicyWhenLimited": true,
    "maxLaneOnQuotaExceeded": "medium"
  }
}
```

### Anthropic 质量优先型

适合：

- 复杂写作、规划、代码协作、Agent 型工作占比高
- 更看重高质量与稳定风格，而不是最低价格
- 能接受 `Opus` 高档位成本明显更高

推荐理由：

- `Haiku / Sonnet / Opus` 的心智模型非常清楚
- Sonnet 当前已经足够强，能覆盖绝大多数 `balanced` 与很多 `quality` 场景
- Opus 非常适合真正高价值的复杂任务

建议直接用下方的 `Anthropic` 基准方案，并把默认策略调成质量优先：

```jsonc
{
  "policies": { "default": "quality" },
  "budget": {
    "enabled": true,
    "maxHighLaneRequestsPerDay": 12,
    "maxHighLaneRequestsPerSession": 2,
    "preferCostPolicyWhenLimited": true,
    "maxLaneOnQuotaExceeded": "medium"
  }
}
```

### OpenRouter 网关通用型

适合：

- 大多数通过统一网关来接多家模型的场景
- 希望把上游 provider 波动、可用性、fallback 交给 OpenRouter
- 想让 `adaptive-model-router` 只负责“按请求内容分档”

推荐理由：

- OpenRouter 默认会在同一模型的多个上游提供商之间做可用性路由
- 对多数生产环境来说，比“自己手动配很多第三方 provider”更省维护成本
- 适合先用显式模型分层，再逐步补更细的 provider 策略

建议直接用下方的 `OpenRouter` 基准方案，并保持：

```jsonc
{
  "policies": { "default": "balanced" },
  "budget": {
    "enabled": true,
    "maxHighLaneRequestsPerDay": 12,
    "maxHighLaneRequestsPerSession": 2,
    "preferCostPolicyWhenLimited": true,
    "maxLaneOnQuotaExceeded": "medium"
  }
}
```

### Vercel AI Gateway 网关稳态型

适合：

- 已经使用 Vercel AI Gateway 做统一接入
- 更看重模型目录、价格可见性和网关级 failover
- 希望多数情况下直接使用 creator/model 形式的稳定引用

推荐理由：

- Vercel AI Gateway 对模型目录、价格和 provider 路由公开程度较高
- 免费额度和零加价路径对很多团队友好
- 很适合作为“统一网关 + 插件按内容分档”的正式生产底座

建议直接用下方的 `Vercel AI Gateway` 基准方案，并保持：

```jsonc
{
  "policies": { "default": "balanced" },
  "budget": {
    "enabled": true,
    "maxHighLaneRequestsPerDay": 12,
    "maxHighLaneRequestsPerSession": 2,
    "preferCostPolicyWhenLimited": true,
    "maxLaneOnQuotaExceeded": "medium"
  }
}
```

### 直连补充方案

如果你明确知道自己不会走网关：

- 更偏高质量任务：优先看上面的 `Anthropic`
- 更偏成本效率与长上下文：优先看下方 `Gemini`
- 更偏价格梯度清晰和稳定对照：优先看上面的 `OpenAI`

### Gemini 成本效率生产型

适合：

- 预算敏感，但又不想把复杂任务完全压到低档模型
- 希望 `cost / balanced / quality` 三档都比较自然
- 更看重长上下文、结构化输出和吞吐能力

推荐理由：

- `Flash-Lite / Flash / Pro` 的三档非常清晰
- 成本和吞吐表现很适合做正式生产默认方案
- 长上下文与 structured output 能力对路由器很友好

建议直接用下方的 `Gemini` 基准方案，并保持：

```jsonc
{
  "policies": { "default": "balanced" },
  "budget": {
    "enabled": true,
    "maxHighLaneRequestsPerDay": 20,
    "maxHighLaneRequestsPerSession": 3,
    "preferCostPolicyWhenLimited": true,
    "maxLaneOnQuotaExceeded": "medium"
  }
}
```

## 如何理解“模型版本代际”

这个问题值得单独说明。像 OpenAI 的 `GPT-3 / GPT-4 / GPT-5`，以及 Claude、Gemini、Kimi、MiniMax 的不同代际，并不适合简单按“数字越大越强”来写生产配置。

更实用的整理方式是：

- 只优先纳入当前仍在主文档、价格页、模型页里明确活跃的模型线
- 先按“当前主线 family”分层，再按 family 内部的快慢/大小/高低版本分层
- 不把已经明显退出主线的旧代际继续塞进正式生产案例

建议的整理原则：

- OpenAI
  - 正式生产优先看 `GPT-5 / GPT-5-mini / GPT-4.1 / GPT-4.1-mini / GPT-4o / GPT-4o-mini`
  - `GPT-3.5` 不再适合作为新的正式生产推荐主线
- Anthropic
  - 正式生产优先看 `Haiku / Sonnet / Opus`
  - family 比数字更重要
- Gemini
  - 正式生产优先看 `2.5 Flash-Lite / 2.5 Flash / 2.5 Pro`
  - 并注意 Google 的弃用节奏相对快，老版本不要长期固化进案例
- Moonshot / Kimi
  - 正式生产优先看 `K2.5 / Turbo / Thinking`
  - 重点不是旧代际，而是是否带 thinking / turbo 分支
- MiniMax
  - 正式生产优先看 `M2.5 / M2.5-highspeed`
  - 它更像“同代变体”而不是多代并行

所以结论是：

- 需要结合版本差异来整理
- 但更应该按“当前活跃主线 + 同代变体”来写
- 不建议把每一代历史模型都纳入正式生产案例

## OpenAI

调研结论：

- 成本优先：`gpt-4o-mini`、`gpt-4.1-mini`
- 平衡优先：`gpt-5-mini`
- 质量优先：`gpt-5`、`gpt-5.1`

```jsonc
{
  "policies": { "default": "balanced" },
  "lanes": {
    "low": {
      "quality": { "primary": "openai/gpt-4.1-mini", "fallbacks": ["openai/gpt-4o-mini"] },
      "balanced": { "primary": "openai/gpt-4o-mini", "fallbacks": [] },
      "cost": { "primary": "openai/gpt-4o-mini", "fallbacks": [] },
      "latency": { "primary": "openai/gpt-4o-mini", "fallbacks": [] }
    },
    "medium": {
      "quality": { "primary": "openai/gpt-5.1", "fallbacks": ["openai/gpt-5-mini"] },
      "balanced": { "primary": "openai/gpt-5-mini", "fallbacks": ["openai/gpt-4.1-mini"] },
      "cost": { "primary": "openai/gpt-4.1-mini", "fallbacks": ["openai/gpt-4o-mini"] },
      "latency": { "primary": "openai/gpt-4.1-mini", "fallbacks": ["openai/gpt-4o-mini"] }
    },
    "high": {
      "quality": { "primary": "openai/gpt-5.1", "fallbacks": ["openai/gpt-5"] },
      "balanced": { "primary": "openai/gpt-5", "fallbacks": ["openai/gpt-5-mini"] },
      "cost": { "primary": "openai/gpt-5-mini", "fallbacks": ["openai/gpt-4.1-mini"] },
      "latency": { "primary": "openai/gpt-5-mini", "fallbacks": ["openai/gpt-4.1-mini"] }
    }
  },
  "modelCatalog": {
    "openai/gpt-4o-mini": {
      "structuredOutput": true,
      "reasoningLevel": "low",
      "longContext": false,
      "inputUsdPer1m": 0.15,
      "outputUsdPer1m": 0.6
    },
    "openai/gpt-4.1-mini": {
      "structuredOutput": true,
      "reasoningLevel": "medium",
      "longContext": false,
      "inputUsdPer1m": 0.4,
      "outputUsdPer1m": 1.6
    },
    "openai/gpt-5-mini": {
      "structuredOutput": true,
      "reasoningLevel": "medium",
      "longContext": true,
      "inputUsdPer1m": 0.25,
      "outputUsdPer1m": 2
    },
    "openai/gpt-5": {
      "structuredOutput": true,
      "reasoningLevel": "high",
      "longContext": true,
      "inputUsdPer1m": 1.25,
      "outputUsdPer1m": 10
    },
    "openai/gpt-5.1": {
      "structuredOutput": true,
      "reasoningLevel": "high",
      "longContext": true,
      "inputUsdPer1m": 1.25,
      "outputUsdPer1m": 10
    }
  }
}
```

默认策略切换：

- 成本优先：`"policies": { "default": "cost" }`
- 平衡优先：`"policies": { "default": "balanced" }`
- 质量优先：`"policies": { "default": "quality" }`

## Anthropic

调研结论：

- 成本优先：`claude-haiku-*`
- 平衡优先：`claude-sonnet-*`
- 质量优先：`claude-opus-*`

说明：

- OpenClaw 当前文档和模型引用主要使用 `claude-haiku-4-5`、`claude-sonnet-4-6`、`claude-opus-4-6`
- 这套案例优先保证在 OpenClaw 当前 provider 命名下可直接抄用

```jsonc
{
  "policies": { "default": "balanced" },
  "lanes": {
    "low": {
      "quality": { "primary": "anthropic/claude-sonnet-4-6", "fallbacks": ["anthropic/claude-haiku-4-5"] },
      "balanced": { "primary": "anthropic/claude-haiku-4-5", "fallbacks": [] },
      "cost": { "primary": "anthropic/claude-haiku-4-5", "fallbacks": [] },
      "latency": { "primary": "anthropic/claude-haiku-4-5", "fallbacks": [] }
    },
    "medium": {
      "quality": { "primary": "anthropic/claude-sonnet-4-6", "fallbacks": ["anthropic/claude-haiku-4-5"] },
      "balanced": { "primary": "anthropic/claude-sonnet-4-6", "fallbacks": ["anthropic/claude-haiku-4-5"] },
      "cost": { "primary": "anthropic/claude-haiku-4-5", "fallbacks": [] },
      "latency": { "primary": "anthropic/claude-haiku-4-5", "fallbacks": [] }
    },
    "high": {
      "quality": { "primary": "anthropic/claude-opus-4-6", "fallbacks": ["anthropic/claude-sonnet-4-6"] },
      "balanced": { "primary": "anthropic/claude-sonnet-4-6", "fallbacks": ["anthropic/claude-opus-4-6"] },
      "cost": { "primary": "anthropic/claude-sonnet-4-6", "fallbacks": ["anthropic/claude-haiku-4-5"] },
      "latency": { "primary": "anthropic/claude-sonnet-4-6", "fallbacks": ["anthropic/claude-haiku-4-5"] }
    }
  },
  "modelCatalog": {
    "anthropic/claude-haiku-4-5": {
      "longContext": false,
      "reasoningLevel": "low",
      "notes": "lowest-cost Claude tier in current OpenClaw naming"
    },
    "anthropic/claude-sonnet-4-6": {
      "longContext": true,
      "reasoningLevel": "medium",
      "notes": "best general Claude tier"
    },
    "anthropic/claude-opus-4-6": {
      "longContext": true,
      "reasoningLevel": "high",
      "notes": "highest-capability Claude tier"
    }
  }
}
```

默认策略切换：

- 成本优先：`cost`
- 平衡优先：`balanced`
- 质量优先：`quality`

## Gemini

调研结论：

- 成本优先：`gemini-2.5-flash-lite`
- 平衡优先：`gemini-2.5-flash`
- 质量优先：`gemini-2.5-pro`

```jsonc
{
  "policies": { "default": "balanced" },
  "lanes": {
    "low": {
      "quality": { "primary": "google/gemini-2.5-flash", "fallbacks": ["google/gemini-2.5-flash-lite"] },
      "balanced": { "primary": "google/gemini-2.5-flash-lite", "fallbacks": [] },
      "cost": { "primary": "google/gemini-2.5-flash-lite", "fallbacks": [] },
      "latency": { "primary": "google/gemini-2.5-flash-lite", "fallbacks": [] }
    },
    "medium": {
      "quality": { "primary": "google/gemini-2.5-pro", "fallbacks": ["google/gemini-2.5-flash"] },
      "balanced": { "primary": "google/gemini-2.5-flash", "fallbacks": ["google/gemini-2.5-flash-lite"] },
      "cost": { "primary": "google/gemini-2.5-flash-lite", "fallbacks": [] },
      "latency": { "primary": "google/gemini-2.5-flash", "fallbacks": ["google/gemini-2.5-flash-lite"] }
    },
    "high": {
      "quality": { "primary": "google/gemini-2.5-pro", "fallbacks": ["google/gemini-2.5-flash"] },
      "balanced": { "primary": "google/gemini-2.5-pro", "fallbacks": ["google/gemini-2.5-flash"] },
      "cost": { "primary": "google/gemini-2.5-flash", "fallbacks": ["google/gemini-2.5-flash-lite"] },
      "latency": { "primary": "google/gemini-2.5-flash", "fallbacks": ["google/gemini-2.5-flash-lite"] }
    }
  },
  "modelCatalog": {
    "google/gemini-2.5-flash-lite": {
      "structuredOutput": true,
      "reasoningLevel": "low",
      "longContext": false
    },
    "google/gemini-2.5-flash": {
      "structuredOutput": true,
      "reasoningLevel": "medium",
      "longContext": true
    },
    "google/gemini-2.5-pro": {
      "structuredOutput": true,
      "reasoningLevel": "high",
      "longContext": true
    }
  }
}
```

默认策略切换：

- 成本优先：`cost`
- 平衡优先：`balanced`
- 质量优先：`quality`

## Moonshot / Kimi

调研结论：

- 成本/速度优先：`kimi-k2-turbo-preview`
- 平衡优先：`kimi-k2.5`
- 推理优先：`kimi-k2-thinking`

说明：

- Moonshot 当前官方资料在模型定价集中度上不如 OpenAI / Gemini 清晰
- 这套案例更适合按“速度 / 通用 / 推理增强”理解

```jsonc
{
  "policies": { "default": "balanced" },
  "lanes": {
    "low": {
      "quality": { "primary": "moonshot/kimi-k2.5", "fallbacks": ["moonshot/kimi-k2-turbo-preview"] },
      "balanced": { "primary": "moonshot/kimi-k2-turbo-preview", "fallbacks": [] },
      "cost": { "primary": "moonshot/kimi-k2-turbo-preview", "fallbacks": [] },
      "latency": { "primary": "moonshot/kimi-k2-turbo-preview", "fallbacks": [] }
    },
    "medium": {
      "quality": { "primary": "moonshot/kimi-k2-thinking-turbo", "fallbacks": ["moonshot/kimi-k2.5"] },
      "balanced": { "primary": "moonshot/kimi-k2.5", "fallbacks": ["moonshot/kimi-k2-turbo-preview"] },
      "cost": { "primary": "moonshot/kimi-k2-turbo-preview", "fallbacks": [] },
      "latency": { "primary": "moonshot/kimi-k2-turbo-preview", "fallbacks": [] }
    },
    "high": {
      "quality": { "primary": "moonshot/kimi-k2-thinking", "fallbacks": ["moonshot/kimi-k2-thinking-turbo"] },
      "balanced": { "primary": "moonshot/kimi-k2.5", "fallbacks": ["moonshot/kimi-k2-thinking-turbo"] },
      "cost": { "primary": "moonshot/kimi-k2.5", "fallbacks": ["moonshot/kimi-k2-turbo-preview"] },
      "latency": { "primary": "moonshot/kimi-k2-thinking-turbo", "fallbacks": ["moonshot/kimi-k2.5"] }
    }
  },
  "modelCatalog": {
    "moonshot/kimi-k2-turbo-preview": {
      "longContext": false,
      "reasoningLevel": "medium"
    },
    "moonshot/kimi-k2.5": {
      "longContext": true,
      "reasoningLevel": "medium"
    },
    "moonshot/kimi-k2-thinking-turbo": {
      "longContext": true,
      "reasoningLevel": "high"
    },
    "moonshot/kimi-k2-thinking": {
      "longContext": true,
      "reasoningLevel": "high"
    }
  }
}
```

默认策略切换：

- 成本优先：`cost`
- 平衡优先：`balanced`
- 质量优先：`quality`

## MiniMax

调研结论：

- 当前更像“两层产品线”：`MiniMax-M2.5` 与高速版本
- 它不太适合硬拆成三个明显不同的质量层
- 更适合写成：低成本 / 高速 / 复杂任务 fallback

```jsonc
{
  "policies": { "default": "balanced" },
  "lanes": {
    "low": {
      "quality": { "primary": "minimax/MiniMax-M2.5", "fallbacks": [] },
      "balanced": { "primary": "minimax/MiniMax-M2.5", "fallbacks": [] },
      "cost": { "primary": "minimax/MiniMax-M2.5", "fallbacks": [] },
      "latency": { "primary": "minimax/MiniMax-M2.5-highspeed", "fallbacks": ["minimax/MiniMax-M2.5"] }
    },
    "medium": {
      "quality": { "primary": "minimax/MiniMax-M2.5", "fallbacks": ["minimax/MiniMax-M2.5-highspeed"] },
      "balanced": { "primary": "minimax/MiniMax-M2.5", "fallbacks": ["minimax/MiniMax-M2.5-highspeed"] },
      "cost": { "primary": "minimax/MiniMax-M2.5", "fallbacks": [] },
      "latency": { "primary": "minimax/MiniMax-M2.5-highspeed", "fallbacks": ["minimax/MiniMax-M2.5"] }
    },
    "high": {
      "quality": { "primary": "minimax/MiniMax-M2.5", "fallbacks": ["minimax/MiniMax-M2.5-highspeed"] },
      "balanced": { "primary": "minimax/MiniMax-M2.5", "fallbacks": ["minimax/MiniMax-M2.5-highspeed"] },
      "cost": { "primary": "minimax/MiniMax-M2.5", "fallbacks": [] },
      "latency": { "primary": "minimax/MiniMax-M2.5-highspeed", "fallbacks": ["minimax/MiniMax-M2.5"] }
    }
  },
  "modelCatalog": {
    "minimax/MiniMax-M2.5": {
      "longContext": true,
      "reasoningLevel": "high",
      "notes": "main MiniMax coding/reasoning tier"
    },
    "minimax/MiniMax-M2.5-highspeed": {
      "longContext": false,
      "reasoningLevel": "high",
      "notes": "speed-oriented MiniMax tier; verify exact pricing on your endpoint"
    }
  }
}
```

默认策略切换：

- 成本优先：`cost`
- 平衡优先：`balanced`
- 质量优先：`quality`

## OpenRouter

说明：

- OpenRouter 本身已经有 provider routing 和 fallback 能力
- 为了让 `adaptive-model-router` 的行为可复现，这里优先使用显式模型引用，而不是 `openrouter/auto`
- 它更适合作为“网关型生产方案”，而不是所有用户的默认首选

```jsonc
{
  "policies": { "default": "balanced" },
  "lanes": {
    "low": {
      "quality": { "primary": "openrouter/openai/gpt-5-mini", "fallbacks": ["openrouter/openai/gpt-4o-mini"] },
      "balanced": { "primary": "openrouter/openai/gpt-4o-mini", "fallbacks": [] },
      "cost": { "primary": "openrouter/google/gemini-2.5-flash-lite", "fallbacks": [] },
      "latency": { "primary": "openrouter/google/gemini-2.5-flash-lite", "fallbacks": [] }
    },
    "medium": {
      "quality": { "primary": "openrouter/anthropic/claude-sonnet-4-6", "fallbacks": ["openrouter/openai/gpt-5-mini"] },
      "balanced": { "primary": "openrouter/openai/gpt-5-mini", "fallbacks": ["openrouter/google/gemini-2.5-flash"] },
      "cost": { "primary": "openrouter/google/gemini-2.5-flash", "fallbacks": ["openrouter/google/gemini-2.5-flash-lite"] },
      "latency": { "primary": "openrouter/google/gemini-2.5-flash", "fallbacks": ["openrouter/google/gemini-2.5-flash-lite"] }
    },
    "high": {
      "quality": { "primary": "openrouter/anthropic/claude-opus-4-6", "fallbacks": ["openrouter/openai/gpt-5.1"] },
      "balanced": { "primary": "openrouter/anthropic/claude-sonnet-4-6", "fallbacks": ["openrouter/openai/gpt-5.1"] },
      "cost": { "primary": "openrouter/openai/gpt-5-mini", "fallbacks": ["openrouter/google/gemini-2.5-flash"] },
      "latency": { "primary": "openrouter/google/gemini-2.5-flash", "fallbacks": ["openrouter/openai/gpt-5-mini"] }
    }
  },
  "modelCatalog": {
    "openrouter/openai/gpt-4o-mini": { "structuredOutput": true, "reasoningLevel": "low", "longContext": false },
    "openrouter/google/gemini-2.5-flash-lite": { "reasoningLevel": "low", "longContext": false },
    "openrouter/google/gemini-2.5-flash": { "structuredOutput": true, "reasoningLevel": "medium", "longContext": true },
    "openrouter/openai/gpt-5-mini": { "structuredOutput": true, "reasoningLevel": "medium", "longContext": true },
    "openrouter/openai/gpt-5.1": { "structuredOutput": true, "reasoningLevel": "high", "longContext": true },
    "openrouter/anthropic/claude-sonnet-4-6": { "reasoningLevel": "medium", "longContext": true },
    "openrouter/anthropic/claude-opus-4-6": { "reasoningLevel": "high", "longContext": true }
  }
}
```

默认策略切换：

- 成本优先：`cost`
- 平衡优先：`balanced`
- 质量优先：`quality`

## Vercel AI Gateway

说明：

- Vercel AI Gateway 的模型目录是动态的
- 下面这套案例优先使用 OpenClaw 当前文档里已经明确出现过的引用格式
- 这套更像“网关稳态生产方案”：尽量让 low/medium/high 的心智稳定，而不是极端追求最低价

```jsonc
{
  "policies": { "default": "balanced" },
  "lanes": {
    "low": {
      "quality": { "primary": "vercel-ai-gateway/openai/gpt-5-mini", "fallbacks": ["vercel-ai-gateway/openai/gpt-4o-mini"] },
      "balanced": { "primary": "vercel-ai-gateway/openai/gpt-4o-mini", "fallbacks": [] },
      "cost": { "primary": "vercel-ai-gateway/google/gemini-2.5-flash-lite", "fallbacks": [] },
      "latency": { "primary": "vercel-ai-gateway/google/gemini-2.5-flash-lite", "fallbacks": [] }
    },
    "medium": {
      "quality": { "primary": "vercel-ai-gateway/anthropic/claude-sonnet-4.6", "fallbacks": ["vercel-ai-gateway/openai/gpt-5-mini"] },
      "balanced": { "primary": "vercel-ai-gateway/openai/gpt-5-mini", "fallbacks": ["vercel-ai-gateway/google/gemini-2.5-flash"] },
      "cost": { "primary": "vercel-ai-gateway/google/gemini-2.5-flash", "fallbacks": ["vercel-ai-gateway/google/gemini-2.5-flash-lite"] },
      "latency": { "primary": "vercel-ai-gateway/google/gemini-2.5-flash", "fallbacks": ["vercel-ai-gateway/google/gemini-2.5-flash-lite"] }
    },
    "high": {
      "quality": { "primary": "vercel-ai-gateway/anthropic/claude-opus-4.6", "fallbacks": ["vercel-ai-gateway/openai/gpt-5.4"] },
      "balanced": { "primary": "vercel-ai-gateway/anthropic/claude-sonnet-4.6", "fallbacks": ["vercel-ai-gateway/openai/gpt-5.4"] },
      "cost": { "primary": "vercel-ai-gateway/openai/gpt-5-mini", "fallbacks": ["vercel-ai-gateway/google/gemini-2.5-flash"] },
      "latency": { "primary": "vercel-ai-gateway/google/gemini-2.5-flash", "fallbacks": ["vercel-ai-gateway/openai/gpt-5-mini"] }
    }
  },
  "modelCatalog": {
    "vercel-ai-gateway/openai/gpt-4o-mini": { "structuredOutput": true, "reasoningLevel": "low", "longContext": false },
    "vercel-ai-gateway/google/gemini-2.5-flash-lite": { "reasoningLevel": "low", "longContext": false },
    "vercel-ai-gateway/google/gemini-2.5-flash": { "structuredOutput": true, "reasoningLevel": "medium", "longContext": true },
    "vercel-ai-gateway/openai/gpt-5-mini": { "structuredOutput": true, "reasoningLevel": "medium", "longContext": true },
    "vercel-ai-gateway/openai/gpt-5.4": { "structuredOutput": true, "reasoningLevel": "high", "longContext": true },
    "vercel-ai-gateway/anthropic/claude-sonnet-4.6": { "reasoningLevel": "medium", "longContext": true },
    "vercel-ai-gateway/anthropic/claude-opus-4.6": { "reasoningLevel": "high", "longContext": true }
  }
}
```

默认策略切换：

- 成本优先：`cost`
- 平衡优先：`balanced`
- 质量优先：`quality`

## 实施建议

如果你只打算先用一套：

- OpenAI：从这份文件里的 OpenAI 基准方案开始
- Anthropic：用 Sonnet/Opus/Haiku 分层
- Gemini：用 2.5 Flash-Lite / Flash / Pro 分层
- Kimi：优先把它当“速度 / 通用 / thinking”三层看
- MiniMax：优先把它当“两层主力 + 高速变体”看，不要强行追求三层质量差异
- OpenRouter / Vercel：优先用于“统一入口 + 多 provider 混编”，不要和直连 provider 案例混在同一套心智模型里

## 参考来源

- OpenAI 定价：https://platform.openai.com/pricing
- OpenAI GPT-5 mini 模型页：https://platform.openai.com/docs/models/gpt-5-mini/
- Anthropic 模型概览：https://docs.anthropic.com/en/docs/models-overview
- Anthropic 定价：https://www.anthropic.com/pricing
- Gemini 模型页：https://ai.google.dev/gemini-api/docs/models
- Gemini 定价：https://ai.google.dev/pricing
- Moonshot Kimi API 更新：https://platform.moonshot.ai/blog/posts/Kimi_API_Newsletter
- Moonshot K2 Thinking 更新：https://platform.moonshot.ai/blog/posts/K2_Vendor_Verifier_Newsletter
- MiniMax M2.5 发布说明：https://www.minimax.io/news/minimax-m25
- OpenRouter Provider Routing：https://openrouter.ai/docs/guides/routing/provider-selection
- Vercel AI Gateway：https://vercel.com/docs/ai-gateway
- Vercel AI Gateway Models & Providers：https://vercel.com/docs/ai-gateway/models-and-providers
- Vercel AI Gateway Pricing：https://vercel.com/docs/ai-gateway/pricing
