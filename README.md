# @openclaw/adaptive-model-router

Adaptive per-request model router plugin for **OpenClaw**.

`adaptive-model-router` 是一个独立的 OpenClaw 插件，用来在每次真正调用模型前，按当前请求内容和运行时上下文，为这一轮选择更合适的模型。

它只做一件事：模型路由。

- 不接管 agent 执行流程
- 插件自身不会为了模型路由创建子代理
- 不修改会话历史
- 不依赖 OpenClaw core 改动

## 它解决什么问题

当你同时配置了多个模型时，通常会遇到这些问题：

- 简单问题没必要一直调用高价模型
- 复杂问题又不能被便宜模型拖垮质量
- 某些请求必须要结构化输出、长上下文或更强推理
- 同一会话里，模型来回切换会导致体验不稳定
- 预算有限时，需要对高档模型做硬性约束

`adaptive-model-router` 就是为这些问题准备的。

## 核心能力

- 三档路由：`low / medium / high`
- 四种策略：`quality / balanced / cost / latency`
- 本地规则分类，按 prompt 信号、长度、结构判断请求复杂度
- 能力过滤，避免把需要 JSON、长上下文、强推理的请求发给不合适的模型
- 会话粘性，减少相邻消息来回切模型
- feedback 闭环，用户追问或重试时自动调整路由
- 预算护栏，限制高档模型使用
- health/cooldown，暂时避开失败模型
- 可选 remote judge，只处理边界样本
- 可选本地 learned router，从审计日志中持续学习
- 审计日志、计数器、评估、训练、校准命令

## 关于 `longContext` 的理解

`modelCatalog.longContext` 容易被误解。

这里更适合把它理解成：

- 这个模型是否推荐承接长会话、长日志、长文档请求

而不是：

- 厂商官方最大上下文窗口的逐字镜像

也就是说：

- 官方规格可能写这个模型支持很大的上下文窗口
- 但在你的生产路由策略里，你仍然可以把它标成 `longContext: false`
- 目的是避免长会话长期压在低档、低成本模型上

所以 `longContext` 是路由策略元数据，不只是规格说明。

## 安装

### 本地扩展方式

```bash
mkdir -p ~/.openclaw/extensions
cp -R extensions/adaptive-model-router ~/.openclaw/extensions/adaptive-model-router
```

说明：

- 迁移到 `plugin-sdk` 影响的是插件内部代码与导入方式
- 不改变这个插件作为本地独立扩展的安装方式
- 现在仍然按“复制到 `~/.openclaw/extensions/adaptive-model-router`，然后在 `openclaw.json` 中启用”的方式安装即可

修改配置后重启 Gateway。

### 在源码仓库中开发

如果你是在 OpenClaw 源码仓库里开发插件，通常工作目录是：

```bash
extensions/adaptive-model-router
```

开发完成后再同步到：

```bash
~/.openclaw/extensions/adaptive-model-router
```

## 快速开始

在 `openclaw.json` 中启用：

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

说明：

- 正式配置放在 `openclaw.json`
- 插件内部默认值只是推荐设定和安全兜底
- 如果你没有显式配置 `lanes`，插件会尽量从当前模型配置推导一个安全映射
- `lanes` 只定义要路由到哪个 `provider/model`，真正的鉴权和调用仍然复用你现有的 OpenClaw provider 配置
- 插件不会把 `agents` 下的默认模型配置写回磁盘，但在运行效果上，只要请求命中了路由链路，它就会在这一轮覆盖默认 agent 模型
- 所以对正常对话流来说，`agents` 中的默认模型更像“静态基线和兜底值”，而插件会成为长期的运行时主决策层

启用后建议先执行：

```bash
openclaw plugins info adaptive-model-router
openclaw router stats
openclaw router audit --type route_decision
```

## 工作方式

每轮请求大致按这个顺序处理：

1. 跳过系统流和不该路由的内部请求
2. 读取 prompt，提取信号词和结构特征
3. 推断策略 `quality / balanced / cost / latency`
4. 计算 lane `low / medium / high`
5. 推断能力需求：
   - `structuredOutput`
   - `deepReasoning`
   - `longContext`
6. 应用 session stickiness、feedback、learned router、remote judge
7. 应用 budget 与 health 护栏
8. 从 `lanes` 配置的候选模型中选出最终 `provider/model`

这里最容易误解的一点是：

- `lane` 主要回答“这条请求难不难”
- `policy` 主要回答“这条请求按什么风格选模型”

实际顺序是：

1. 先根据 prompt 复杂度、长度、结构、需求信号，判定 `low / medium / high`
2. 再根据 prompt 策略信号或默认策略，判定 `quality / balanced / cost / latency`
3. 最后再去 `lanes[lane][policy]` 里找真实候选模型

所以更接近真实实现的理解应该是：

- 简单问题先落到 `low`
- 然后再从 `low.quality / low.balanced / low.cost / low.latency` 里选最终目标

例如：

- 简单问题 + 默认策略 -> `lanes.low.balanced`
- 简单问题 + 明确要求快 -> `lanes.low.latency`
- 复杂问题 + 明确要求省钱 -> `lanes.high.cost`

## 推荐的验证方式

不要只测一种 prompt。至少覆盖这些类型：

- 极简问答：`只回答一个词：法国的首都？`
- 结构化输出：`只输出 JSON：{"sum":5}`
- 代码请求：`写一个 Python 函数对列表去重并保留顺序`
- 比较分析：`比较 SQLite 和 PostgreSQL 在单机博客场景的取舍`
- 架构分析：`设计一个跨地域高可用部署方案，并说明回滚风险`

判断“这一轮真实用了什么模型”时，以审计日志为准，不要只看界面 footer。

## OpenAI 选型案例

下面这些案例都使用插件默认推荐的 `openai/...` 模型命名方式，和插件内置默认值保持一致。你如果实际后端是 OpenRouter、Azure 或别的 provider，只需要把模型引用换成对应的 `provider/model` 即可。

### 1. 默认平衡型

适合大多数通用场景，简单问题便宜，复杂问题自动升档。

```jsonc
{
  "plugins": {
    "entries": {
      "adaptive-model-router": {
        "enabled": true,
        "config": {
          "lanes": {
            "low": {
              "quality": { "primary": "openai/gpt-5-mini", "fallbacks": ["openai/gpt-4o-mini"] },
              "balanced": { "primary": "openai/gpt-4o-mini", "fallbacks": [] },
              "cost": { "primary": "openai/gpt-4o-mini", "fallbacks": [] },
              "latency": { "primary": "openai/gpt-4o-mini", "fallbacks": [] }
            },
            "medium": {
              "quality": { "primary": "openai/gpt-5.1", "fallbacks": ["openai/gpt-5-mini"] },
              "balanced": { "primary": "openai/gpt-5-mini", "fallbacks": ["openai/gpt-4.1-mini"] },
              "cost": { "primary": "openai/gpt-4.1-mini", "fallbacks": ["openai/gpt-4o-mini"] },
              "latency": { "primary": "openai/gpt-5-mini", "fallbacks": ["openai/gpt-4o-mini"] }
            },
            "high": {
              "quality": { "primary": "openai/gpt-5.1", "fallbacks": ["openai/gpt-5-mini"] },
              "balanced": { "primary": "openai/gpt-5.1", "fallbacks": ["openai/gpt-5-mini", "openai/gpt-4o"] },
              "cost": { "primary": "openai/gpt-5-mini", "fallbacks": ["openai/gpt-4.1-mini"] },
              "latency": { "primary": "openai/gpt-5-mini", "fallbacks": ["openai/gpt-4o"] }
            }
          }
        }
      }
    }
  }
}
```

### 2. 低预算配置案例

适合预算敏感环境，把高档模型使用频率压住。

```jsonc
{
  "plugins": {
    "entries": {
      "adaptive-model-router": {
        "enabled": true,
        "config": {
          "policies": {
            "default": "balanced",
            "triggerDefaults": {
              "user": "balanced",
              "heartbeat": "cost",
              "cron": "cost",
              "memory": "cost"
            }
          },
          "lanes": {
            "low": {
              "quality": { "primary": "openai/gpt-4o-mini", "fallbacks": [] },
              "balanced": { "primary": "openai/gpt-4o-mini", "fallbacks": [] },
              "cost": { "primary": "openai/gpt-4o-mini", "fallbacks": [] },
              "latency": { "primary": "openai/gpt-4o-mini", "fallbacks": [] }
            },
            "medium": {
              "quality": { "primary": "openai/gpt-5-mini", "fallbacks": ["openai/gpt-4.1-mini"] },
              "balanced": { "primary": "openai/gpt-4.1-mini", "fallbacks": ["openai/gpt-4o-mini"] },
              "cost": { "primary": "openai/gpt-4.1-mini", "fallbacks": ["openai/gpt-4o-mini"] },
              "latency": { "primary": "openai/gpt-4o-mini", "fallbacks": [] }
            },
            "high": {
              "quality": { "primary": "openai/gpt-5-mini", "fallbacks": ["openai/gpt-4.1-mini"] },
              "balanced": { "primary": "openai/gpt-5-mini", "fallbacks": ["openai/gpt-4.1-mini"] },
              "cost": { "primary": "openai/gpt-4.1-mini", "fallbacks": ["openai/gpt-4o-mini"] },
              "latency": { "primary": "openai/gpt-4.1-mini", "fallbacks": ["openai/gpt-4o-mini"] }
            }
          },
          "budget": {
            "enabled": true,
            "maxHighLaneRequestsPerDay": 6,
            "maxHighLaneRequestsPerSession": 2,
            "preferCostPolicyWhenLimited": true,
            "maxLaneOnQuotaExceeded": "medium"
          }
        }
      }
    }
  }
}
```

### 3. 质量优先配置案例

适合你更看重复杂任务的完成质量，而不是价格。

```jsonc
{
  "plugins": {
    "entries": {
      "adaptive-model-router": {
        "enabled": true,
        "config": {
          "policies": {
            "default": "quality"
          },
          "lanes": {
            "low": {
              "quality": { "primary": "openai/gpt-5-mini", "fallbacks": ["openai/gpt-4o-mini"] },
              "balanced": { "primary": "openai/gpt-5-mini", "fallbacks": ["openai/gpt-4o-mini"] },
              "cost": { "primary": "openai/gpt-4o-mini", "fallbacks": [] },
              "latency": { "primary": "openai/gpt-4o-mini", "fallbacks": [] }
            },
            "medium": {
              "quality": { "primary": "openai/gpt-5.1", "fallbacks": ["openai/gpt-5-mini"] },
              "balanced": { "primary": "openai/gpt-5-mini", "fallbacks": ["openai/gpt-4.1-mini"] },
              "cost": { "primary": "openai/gpt-4.1-mini", "fallbacks": ["openai/gpt-4o-mini"] },
              "latency": { "primary": "openai/gpt-5-mini", "fallbacks": ["openai/gpt-4o-mini"] }
            },
            "high": {
              "quality": { "primary": "openai/gpt-5.1", "fallbacks": ["openai/gpt-5-mini"] },
              "balanced": { "primary": "openai/gpt-5.1", "fallbacks": ["openai/gpt-5-mini"] },
              "cost": { "primary": "openai/gpt-5-mini", "fallbacks": ["openai/gpt-4.1-mini"] },
              "latency": { "primary": "openai/gpt-5-mini", "fallbacks": ["openai/gpt-4o"] }
            }
          }
        }
      }
    }
  }
}
```

### 4. 结构化输出与长上下文优先

适合经常让模型输出 JSON、模板、清单，或者处理较长日志和文档。

```jsonc
{
  "plugins": {
    "entries": {
      "adaptive-model-router": {
        "enabled": true,
        "config": {
          "modelCatalog": {
            "openai/gpt-4o-mini": {
              "structuredOutput": true,
              "reasoningLevel": "low"
            },
            "openai/gpt-4.1-mini": {
              "structuredOutput": true,
              "reasoningLevel": "medium"
            },
            "openai/gpt-5-mini": {
              "structuredOutput": true,
              "longContext": true,
              "reasoningLevel": "medium"
            },
            "openai/gpt-5.1": {
              "structuredOutput": true,
              "longContext": true,
              "reasoningLevel": "high"
            }
          }
        }
      }
    }
  }
}
```

## 完整配置示例

完整、逐项注释的配置样例单独放在：

- `extensions/adaptive-model-router/examples/full-config.json5`
- `extensions/adaptive-model-router/examples/provider-profiles.md`

其中：

- `full-config.json5` 偏“完整参数说明模板”
- `provider-profiles.md` 偏“按 provider 选型的研究型案例库”

建议使用方式：

1. 复制这份文件内容到你的 `openclaw.json`
2. 删掉你暂时用不到的部分
3. 优先修改 `lanes` 和 `modelCatalog`
4. 再逐步打开 `budget`、`feedback`、`learnedRouter`、`remoteJudge`

要注意：

- `full-config.json5` 是“完整说明模板”，不是“必须逐项照抄”
- 如果某个参数你准备沿用插件默认值，就可以不写
- 真正建议显式写的，通常是 `lanes`、`modelCatalog`、`budget`

这里的“逐步打开”指的是：

- 这些能力不是基础路由必需项
- 它们会在基础分类结果之上继续改写或约束最终路由
- 如果一开始全部启用，新用户会很难判断“到底是哪一层改变了结果”

推荐理解方式：

- `budget`: 预算与配额护栏。它会在路由后期把结果压回更低成本的 lane/policy。
- `feedback`: 用户重试或要求更详细时，对下一轮进行升级或保留高档位。
- `learnedRouter`: 用历史审计样本对边界 prompt 做本地再分类。
- `remoteJudge`: 用外部 OpenAI 兼容接口对边界 prompt 做远程再分类。

推荐上线顺序：

1. 先只开基础路由、audit、counters
2. 先把 `lanes` 和 `modelCatalog` 调顺
3. 再开 `budget`
4. 再开 `feedback`
5. 有了足够审计样本后，再开 `learnedRouter`
6. 只有本地方案仍不够稳定时，再考虑 `remoteJudge`

## 主要配置项速览

- `debug`: 打印更多内部路由日志
- `preferHigherWhenUncertain`: 边界样本是否倾向上调
- `thresholds`: lane 评分阈值
- `policies`: 默认策略与 `agent/channel/trigger` 覆盖
- `sessionStickiness`: 会话粘性
- `shadow`: 影子比较，不改真实路由
- `skipRoutingPatterns`: 系统命令和系统提示跳过
- `routingScope`: 对特定 agent、channel、trigger、sessionKey 前缀禁用路由
- `forceLanePatterns`: 命中后直接强制 lane
- `signals`: 本地规则的主要信号词
- `lanes`: 每个 lane/policy 实际映射到哪些候选模型
- `modelCatalog`: 模型能力和可选价格信息
- `audit`: 审计日志
- `counters`: 路由计数器
- `remoteJudge`: 远程边界复判
- `learnedRouter`: 本地 learned router
- `health`: 模型冷却
- `feedback`: 重试和加深追问闭环
- `budget`: 配额与预算护栏

## `forceLanePatterns` 和 `signals` 的覆盖语义

`forceLanePatterns.*` 和 `signals.*` 都是数组配置，它们不会在默认值基础上做追加。

实际语义是：

- 字段缺失：继承插件内置默认值
- 字段存在且是数组：直接使用你提供的数组
- 空数组 `[]`：表示显式清空这一组默认值

例如：

- 不写 `signals.simpleLow`：继续使用默认的轻量请求词表
- `signals.simpleLow: ["只回答", "一个词"]`：完全覆盖默认词表
- `signals.simpleLow: []`：彻底禁用这组默认词表

`forceLanePatterns.low / medium / high` 的行为也是一样。

## `shadow`、`skipRoutingPatterns`、`routingScope` 的配置语义

这三组配置的合并方式并不完全相同：

- `routingScope.*`
  - 默认值本来就是空数组
  - 不写时等于 `[]`
  - 写数组时直接使用
  - 写 `[]` 也会生效
  - `enabledAgents` 非空时，先当作 allowlist 使用
  - 即使某个 agent 在 `enabledAgents` 里，只要它同时命中 `disabledAgents`，最终仍会被跳过

- `shadow.enabled`
  - 布尔覆盖
  - 不写时继承默认值 `false`

- `shadow.maxComparisons`
  - 正整数覆盖
  - 不写时继承默认值 `3`
  - 写 `0`、负数或非整数时回退默认值

- `shadow.comparePolicies`
  - 不写时继承默认值 `["quality", "cost", "latency"]`
  - 写非空有效数组时，只使用你提供的数组本身，并会对该数组内部去重
  - 它不会把你的数组和默认值做合并
  - 例如写 `["quality", "quality"]`，结果是 `["quality"]`
  - 例如写 `["balanced"]`，结果就是 `["balanced"]`，不会自动补回默认值里的 `cost` 和 `latency`
  - 当前写 `[]` 会回退默认值，不会清空

- `skipRoutingPatterns.systemCommands / systemPrompts`
  - 不写时继承默认值
  - 写非空数组时，只使用你提供的数组本身
  - 不会和默认值做追加或合并
  - 当前不会额外做去重，按你给出的顺序和内容使用
  - 例如写 `["/new"]`，结果就是只跳过 `"/new"`，不会自动补回 `"/reset" "/stop" "/help"`
  - 例如写 `["/new", "/new"]`，结果里也会保留这两个重复项
  - 当前写 `[]` 会回退默认值，不会清空

可以把它们理解成两类：

- `signals.*` / `forceLanePatterns.*`：支持显式清空
- `skipRoutingPatterns.*` / `shadow.comparePolicies`：默认更偏安全护栏，空数组会回退默认值

## `lanes.fallbacks` 和 `modelCatalog` 的配置语义

还有两处对象配置也值得特别注意：

- `lanes.<lane>.<policy>.fallbacks`
  - 不写时继承默认 fallback 列表
  - 写非空数组时只使用你提供的数组
  - 写 `[]` 时会显式清空这组 fallback
  - 也就是说，`[]` 在这里表示“不要任何回退候选”
  - 支持配置多个 fallback，插件会按你给出的顺序依次走这些候选
  - 但这里的 fallback 属于“路由选择阶段”的候选链，不是同一轮 API 请求失败后的自动重试链
  - 当前插件在 `before_model_resolve` 阶段只能返回一个最终 `providerOverride / modelOverride`
  - 所以如果 primary 真正发起请求后才失败，后续是否继续重试，取决于 OpenClaw 自身的模型 fallback 机制，而不是这组 lane fallback
  - 更具体地说，通常只有下面几种情况才会从 `primary` 切到 `fallbacks`
    - 当前请求需要 `structuredOutput`、`longContext` 或 `needsDeepReasoning`，而 `primary` 在 `modelCatalog` 里被显式标成不适合
    - `primary` 在上一轮失败后被 `health/cooldown` 标成暂时不可用，下一轮路由时会先跳过它
    - `primary` 和前面的 fallback 都不满足条件，插件会继续按顺序尝试后面的 fallback
  - 相反，如果 `primary` 当前可用、也没有被能力过滤掉，那么这一轮通常就直接返回 `primary`
  - 如果 `primary` 是在真正发起模型请求之后才失败，插件不会在这一轮里继续往下走 `fallbacks`

- `modelCatalog`
  - 顶层是按模型引用 key 合并，例如 `openai/gpt-5-mini`
  - 但进入某个 key 之后，当前实现更接近“整条记录重建”，不是字段级深合并
  - 如果你给一个默认已存在的模型只写部分字段，没写出来的字段不会继续继承那条默认记录里的旧值

例如，默认里 `openai/gpt-5-mini` 可能有：

```jsonc
{
  "structuredOutput": true,
  "longContext": true,
  "reasoningLevel": "medium"
}
```

如果你配置成：

```jsonc
{
  "modelCatalog": {
    "openai/gpt-5-mini": {
      "inputUsdPer1m": 0.25
    }
  }
}
```

那当前结果不会是“在默认能力信息上补一项价格”，而更接近：

```jsonc
{
  "inputUsdPer1m": 0.25
}
```

所以对已存在模型条目做修改时，更稳妥的写法是把你仍然需要保留的字段一起写出来。

## `modelCatalog` 和 `lanes` 是什么关系

它们不是同一个东西，但通常应该配套看：

- `lanes`
  - 定义“这一档、这一种 policy 最终应该尝试哪些模型”
  - 它决定真实候选模型列表

- `modelCatalog`
  - 定义“这些模型各自具备什么能力和价格信息”
  - 它本身不产生候选模型，只给候选模型补充元数据

可以把它们理解成：

- `lanes` 负责“选谁”
- `modelCatalog` 负责“这个模型有什么能力、价格大概多少”

实际运行时，两者的关系是：

- 如果 `lanes` 里引用了某个模型，而 `modelCatalog` 里没有它
  - 路由仍然可以正常工作
  - 但能力过滤会少掉这条模型的显式元数据
  - 美元预算估算也拿不到这条模型的价格信息
  - 这里的“引用”不只是 `primary`
  - 也包括同一条 `fallbacks` 里的所有候选

- 如果 `modelCatalog` 里定义了某个模型，但 `lanes` 从来没有引用它
  - 这条元数据通常不会参与当前路由
  - 更像是预留信息或未来候选

所以最实用的理解是：

- `lanes` 是必需的主配置
- `modelCatalog` 是增强配置
- 但如果你启用了能力过滤、长上下文判断、结构化输出判断、美元预算护栏，`modelCatalog` 最好和 `lanes` 里实际出现的模型保持一致
- 如果你没有显式配置 `modelCatalog`，插件会先使用内置默认 `modelCatalog`
- 但这份默认表只覆盖插件内置推荐的那组默认模型；如果你把 `lanes` 改成自己的模型引用，而 `modelCatalog` 没同步补齐，这些模型的能力/价格信息就会变成“未知”

可以把这条规则直接当成生产配置要求：

- 如果你自定义了 `lanes`，通常也应该同步补齐同一批模型的 `modelCatalog`
- 这里的“同一批模型”指的是每个 `lane/policy` 下的 `primary + fallbacks` 整条候选链
- 只改 `lanes` 而不补 `modelCatalog`，更适合临时测试，不适合长期正式配置
- 否则这些模型在插件眼里就是“能被选中，但能力未知”
- 这会让 `structuredOutput`、`longContext`、`reasoningLevel`、美元预算这些增强能力明显退化
- 当前实现不会自动为缺失模型猜测默认能力值，因为猜错往往比保守地保持未知更危险

`modelCatalog` 里目前最重要的字段有两类：

- 能力元数据
  - `structuredOutput`
  - `longContext`
  - `reasoningLevel`

- 价格元数据
  - `inputUsdPer1m`
  - `outputUsdPer1m`
  - `cacheReadUsdPer1m`
  - `cacheWriteUsdPer1m`

其中 `reasoningLevel` 不是展示字段，也不是“让模型自动切到 high lane”的开关。

它的真实作用是：

- 当插件判断当前请求 `needsDeepReasoning = true` 时
- 如果某个候选模型在 `modelCatalog` 里显式标成 `reasoningLevel: "low"`
- 这个候选就会在能力过滤阶段被优先排除

按当前实现，`reasoningLevel` 可选值仍然是：

- `low`
- `medium`
- `high`

可以把它理解成：

- `low`: 不适合深度推理型请求
- `medium`: 可以作为一般推理任务候选
- `high`: 适合更复杂推理任务

所以 `modelCatalog` 不是单纯“给 lanes 配价格”，而是：

- `lanes` 决定候选是谁
- `modelCatalog` 决定这些候选里谁更适合结构化输出、长上下文、深度推理，以及它们的大致价格

## `reasoningLevel` 未知时会怎样

如果某个实际候选模型没有出现在 `modelCatalog` 里，或者这条记录里没有写 `reasoningLevel`，当前实现不会自动猜测它的推理等级。

这时系统行为是：

- prompt 侧仍然会照常判断这条请求是否 `needsDeepReasoning`
- 这个信号仍然会参与本地打分和 lane 分类
- 但在候选模型能力过滤阶段，不会因为 “unknown reasoningLevel” 把该模型筛掉

也就是说，未知 `reasoningLevel` 的效果不是“按 low 处理”，也不是“按 high 处理”，而是：

- 不参与这一条能力过滤判断

因此：

- 如果你希望深度推理请求尽量避开某些弱模型
- 就需要在 `modelCatalog` 里为这些实际候选模型显式补上 `reasoningLevel`

## `policies.default` 是什么

`policies.default` 是默认路由策略。

它不是自定义模式名，而是插件内置的 4 个固定值之一：

- `quality`
- `balanced`
- `cost`
- `latency`

它的作用是：

- 当当前请求没有从 prompt、agent、channel、trigger 命中更具体的策略时
- 用它作为默认 policy

要注意，它不直接决定 `low / medium / high`，而是决定“在已经选出的 lane 下，优先用哪一组模型目标”。

可以把它理解成：

- `quality`: 默认更偏质量
- `balanced`: 默认更偏通用平衡
- `cost`: 默认更偏省钱
- `latency`: 默认更偏响应速度

## `agentDefaults` 能不能自己定义

可以。

`agentDefaults` 里的 key 不是插件预置常量，而是你自己运行环境中的 `agentId`。

例如：

```jsonc
{
  "policies": {
    "agentDefaults": {
      "main": "balanced",
      "ops-agent": "quality",
      "memory-worker": "cost"
    }
  }
}
```

它的含义是：

- 当前请求来自 `agentId = "main"` 时，默认 policy 用 `balanced`
- 当前请求来自 `agentId = "ops-agent"` 时，默认 policy 用 `quality`
- 当前请求来自 `agentId = "memory-worker"` 时，默认 policy 用 `cost`

前提是：

- 这些名字要和你运行时真实的 `agentId` 一致
- 如果 prompt 本身已经命中了更高优先级的策略提示词，prompt 仍然会覆盖它

同理：

- `channelDefaults` 的 key 也是你自己的 `channelId`
- `triggerDefaults` 才是固定内置枚举，因为 trigger 只有少数几个内置值

## `learnedRouter` 是什么

`learnedRouter` 不是另一个模型，也不是 embedding 服务。它是一个完全本地的、基于历史审计日志训练出来的轻量边界重分类器。

它的作用是：

- 只处理“本地规则已经判了，但置信度不高”的边界 prompt
- 从过往 `route_decision` 的 `promptPreview + lane` 样本里学习
- 对相似 prompt 给出一个更可能的 lane 建议
- 只改 lane，不直接改执行流程

它适合解决的问题是：

- 同类 prompt 经常重复出现
- 本地规则对某些边界请求容易反复误判
- 你不想为这些边界样本付出远程复判成本

它不适合解决的问题是：

- 完全没有历史样本的新请求
- 需要复杂语义理解的长 prompt
- 你希望它替代主路由逻辑

当前实现要点：

- 本地训练数据来源于插件自己的 audit 日志
- 运行时只在 `minConfidence ~ maxConfidence` 的区间里触发
- 它是轻量 kNN，相似度不够就不会生效
- `ignoreBudgetAdjusted = true` 时，会忽略那些已经被预算护栏改写过的样本，避免学到错误标签
- `autoTrain` 可以在累计足够新决策后自动重建本地模型

简单理解：

- 基础规则负责“大方向”
- `learnedRouter` 负责“修边界”

## `health` 是什么

`health` 是插件自己的本地冷却机制，用来暂时避开“刚刚失败过”的模型。

它不是健康检查服务，也不是主动探测 provider 状态。它的工作方式更简单：

1. 在 `llm_input` 时记住“这个会话刚刚实际用了哪个模型”
2. 如果后续 `agent_end` 失败，并且错误像是：
   - rate limit
   - overloaded
   - timeout
   - billing / quota
3. 就把这个具体模型标记进 cooldown
4. 下次选模型时，优先跳过还在 cooldown 里的候选

如果某个模型后续成功完成了请求，并且 `recordSuccessClearsCooldown = true`，这个 cooldown 还会被自动清掉。

所以可以把它理解成：

- `health` 不负责分类
- `health` 只负责“别马上再撞同一个坏模型”

它适合解决的问题是：

- 某个模型刚刚 429
- 某个模型短时间 overloaded
- 某个模型刚超额度
- 某个模型刚超时

## `remoteJudge` 不开时，怎么判定

如果 `remoteJudge` 不启用，插件仍然会完整工作。

这时的判定链路是：

1. 先走本地规则分类
2. 如果启用了 `learnedRouter`，再对边界样本做一次本地 learned 修正
3. 再应用 `feedback`
4. 再应用 `sessionStickiness`
5. 再应用 `budget`
6. 最后经过 `health` 和候选模型选择

也就是说：

- `remoteJudge` 不是主路由器
- 它只是“可选的外部边界复判层”
- 关闭它以后，主路由逻辑仍然是完整的

本地规则分类本身是确定性的，主要由这些信息组成：

- `forceLanePatterns`
- `signals.simpleLow / code / compare / risk / architecture / structuredOutput / recommendation`
- prompt 长度
- 结构连接词
- policy
- 推断出的 `needsStructuredOutput / needsDeepReasoning / needsLongContext`

对明显样本，本地规则通常是足够稳定的：

- 极简问答
- 明确代码请求
- 明确 JSON / 模板 / 清单请求
- 明确架构 / 风险 / 回滚分析

更容易依赖 `remoteJudge` 的，一般是这些边界样本：

- 词面上同时带多种信号，但真实复杂度一般
- 你业务里有很多本地词表没覆盖到的表达
- 单看关键词和长度，很难稳定判断的 prompt

## 不开 `remoteJudge` 时，准确度怎么样

从实现上看，它不是“语义理解型分类器”，而是“规则型分类器 + 可选本地 learned 修正器”。

所以更准确的说法不是“绝对高”或“绝对低”，而是：

- 对明显样本，准确度通常不错，而且可解释性很强
- 对边界样本，准确度取决于：
  - 你的 `signals`
  - 你的 `thresholds`
  - 你的 `lanes`
  - 你的真实 prompt 分布
  - 是否开启并训练了 `learnedRouter`

还有一个重要点：

- `confidence` 是插件内部的启发式分数
- 它不是严格统计意义上的概率
- 它主要用来决定是否触发 stickiness、learnedRouter 和 remoteJudge

所以如果你问“不开 remoteJudge 能不能用”，答案是：

- 可以，而且这是推荐起点
- 大多数部署应该先把本地规则跑顺，再决定要不要接远程复判

如果你问“不开 remoteJudge 准确度是不是一定足够”，答案是：

- 对明显样本通常足够
- 对边界样本不一定
- 这也是 `learnedRouter` 和 `remoteJudge` 都存在的原因

## `budget` 是什么

`budget` 是预算护栏，不是分类器。

它不会判断请求复杂不复杂，它只会在路由已经完成之后，根据预算或配额把结果往下压。

它实际上有两种独立机制：

### 1. 配额模式

这部分不依赖 `modelCatalog` 价格信息，配置后立即有效：

- `maxHighLaneRequestsPerDay`
- `maxHighLaneRequestsPerSession`

它的意思是：

- 每天最多允许多少次 `high lane`
- 每个 session 最多允许多少次 `high lane`

一旦超过，插件会把 lane 压到 `maxLaneOnQuotaExceeded`，并且通常把 policy 改成 `cost`。

### 2. 美元预算模式

这部分需要两样东西同时具备才真正有效：

1. `budget.dailyUsdLimit` 或 `budget.sessionUsdLimit` 大于 0
2. `modelCatalog` 中配置了对应模型的价格字段，例如：
   - `inputUsdPer1m`
   - `outputUsdPer1m`
   - `cacheReadUsdPer1m`
   - `cacheWriteUsdPer1m`

如果你只写了美元预算，但没有在 `modelCatalog` 里补价格，插件也不会报错，但它算不出实际美元消耗，这部分限制就基本不会真正触发。

所以最准确的理解是：

- 高档请求配额：不依赖价格信息
- 美元预算：依赖 `modelCatalog` 的价格信息

## `dir` 这些路径配置是什么意思

`dir` 就是对应状态文件或日志文件的存储目录。

当前实现里，默认行为并不完全一样：

- `audit.dir` 留空时，默认写到 `~/.openclaw/logs`
- `counters.dir` 留空时，默认写到插件状态目录
- `learnedRouter.dir` 留空时，默认写到插件状态目录
- `budget.dir` 留空时，默认写到插件状态目录

在常见本地安装里，插件状态目录通常会落到：

- `~/.openclaw/plugins/adaptive-model-router`

所以常见默认路径通常类似于：

- audit: `~/.openclaw/logs/adaptive-model-router.audit.jsonl`
- counters: `~/.openclaw/plugins/adaptive-model-router/route-counters.json`
- learnedRouter: `~/.openclaw/plugins/adaptive-model-router/learned-router.json`
- budget: `~/.openclaw/plugins/adaptive-model-router/budget-state.json`

另外，`health`、`feedback`、`session stickiness` 这些内部状态文件当前没有单独的 `dir` 配置项，它们固定写在插件状态目录里。

## `dir` 可以写绝对路径吗

可以。

当前实现支持：

- 绝对路径
- `~/...` 这种带家目录前缀的路径
- 留空，走默认路径

所以像下面这些都是可行的：

```jsonc
{
  "audit": {
    "dir": "/var/log/openclaw-router"
  },
  "counters": {
    "dir": "~/router-state"
  },
  "budget": {
    "dir": "/data/openclaw/router-budget"
  }
}
```

## `lanes` 和 `remoteJudge.model` 的区别

这两个字段很容易被误认为是一回事，但它们不是同一个层级：

- `lanes.*.*.primary / fallbacks`
  - 定义真实对话请求最终要路由到哪个 `provider/model`
  - 复用你现有 OpenClaw provider 的鉴权与调用能力

- `remoteJudge.model`
  - 只用于远程边界复判
  - 应该写成你配置的 `remoteJudge.endpoint` 所期望的模型名
  - 它不一定要和 `lanes` 里的模型引用形式完全一致

例如：

- 如果 `remoteJudge.endpoint` 指向 OpenAI 兼容接口，`remoteJudge.model` 要写那个接口实际接受的模型名
- 如果真实对话是通过 OpenRouter 跑的，`lanes` 里仍然可以写 `openrouter/...`

## `remoteJudge.endpoint`、`apiKey`、`apiKeyEnv` 应该怎么写

这几个字段也很容易混淆。

### `remoteJudge.endpoint`

这里通常应该写“完整的 OpenAI 兼容接口地址”，而不是只写到根路径。

更常见的正确形式是：

```jsonc
{
  "remoteJudge": {
    "endpoint": "https://example.com/v1/chat/completions"
  }
}
```

而不是：

```jsonc
{
  "remoteJudge": {
    "endpoint": "https://example.com/v1"
  }
}
```

当前插件会直接对 `remoteJudge.endpoint` 发起 `POST` 请求，所以如果服务端要求完整的 `chat/completions` 路径，你只写 `/v1` 往往会得到 `http_404`。

### `remoteJudge.apiKey`

这是直接内联 API Key 的方式。例如：

```jsonc
{
  "remoteJudge": {
    "apiKey": "${OPENCLAW_MODEL_ROUTER_JUDGE_API_KEY}"
  }
}
```

这走的是 OpenClaw 配置里的环境变量替换语义。

### `remoteJudge.apiKeyEnv`

这不是 `${VAR}` 形式的替换字符串，而是“环境变量名本身”。

正确写法是：

```jsonc
{
  "remoteJudge": {
    "apiKeyEnv": "OPENCLAW_MODEL_ROUTER_JUDGE_API_KEY"
  }
}
```

不是：

```jsonc
{
  "remoteJudge": {
    "apiKeyEnv": "${OPENCLAW_MODEL_ROUTER_JUDGE_API_KEY}"
  }
}
```

原因是当前插件会把 `apiKeyEnv` 当作变量名，再去读 `process.env[apiKeyEnv]`。

### Key 放在哪里

如果 Gateway 作为服务运行，推荐把 key 放到：

```bash
~/.openclaw/.env
```

例如：

```bash
OPENCLAW_MODEL_ROUTER_JUDGE_API_KEY=your-secret-key
```

然后在配置里写：

```jsonc
{
  "remoteJudge": {
    "enabled": true,
    "endpoint": "https://example.com/v1/chat/completions",
    "apiKeyEnv": "OPENCLAW_MODEL_ROUTER_JUDGE_API_KEY",
    "model": "openai/gpt-4o-mini"
  }
}
```

修改 `~/.openclaw/.env` 后，需要重启 Gateway，运行中的进程才会读到新的环境变量。

## `remoteJudge.minConfidence` 和 `maxConfidence` 是做什么的

这两个参数控制的不是“远程模型的置信度”，而是：

- 本地路由结果在什么置信度区间内，才允许交给 `remoteJudge` 再判一次

当前实现是：

- 如果本地 `confidence < minConfidence`
  - 不触发 `remoteJudge`
- 如果本地 `confidence > maxConfidence`
  - 也不触发 `remoteJudge`
- 只有当本地 `confidence` 落在这个区间里时
  - 才会发起远程复判

所以它本质上是一个“远程复判覆盖范围”的阈值开关。

更实用的理解是：

- 区间越窄
  - 越偏向“只让远程处理边界样本”
- 区间越宽
  - 越偏向“让远程更多介入主路由”

推荐这样用：

- 默认平衡模式
  - `minConfidence: 0.55`
  - `maxConfidence: 0.80`
  - 这是当前更适合长期使用的默认思路，本地判定负责大多数明显样本，远程补边界样本和一部分中间样本

- 更严格的边界样本模式
  - `minConfidence: 0.55`
  - `maxConfidence: 0.72`
  - 适合你已经比较信任本地规则，只想让远程处理更窄的一段边界样本

- 全量测试模式
  - `minConfidence: 0`
  - `maxConfidence: 1`
  - 这会让几乎所有普通请求都走 `remoteJudge`
  - 适合验证链路是否打通，不适合长期生产使用

还要注意：

- 即使设成 `0 ~ 1`
  - `force:*` 这类强制路由也不会走远程复判
- 如果你把 `signals` 和 `forceLanePatterns` 全部清空
  - 本地分类会明显变保守
  - 这时 `remoteJudge` 的影响会变大

## 这些功能之间有什么影响

当前决策顺序大致是：

1. 本地规则分类
2. `learnedRouter`
3. `feedback`
4. `remoteJudge`
5. `sessionStickiness`
6. `budget`
7. `health` + 候选模型选择

这意味着它们会互相影响，但影响方式不同：

- `learnedRouter` 会先于 `feedback` 和 `remoteJudge` 介入，所以它修正的是“本地基础分类”
- `feedback` 更像会话内行为修正，主要根据用户后续表达来升级或保留高档位
- `remoteJudge` 是外部二次判定，适合补本地规则和 learnedRouter 都不稳的边界样本
- `sessionStickiness` 不是重新分类，而是防止相邻轮次抖动
- `budget` 不负责“判断对不对”，只负责“超过预算时往下压”
- `health` 不负责“判 lane”，只负责避开当前不健康的候选模型

有两个特别容易混淆的点：

- 如果 `learnedRouter` 把 lane 抬高了，后面仍然可能被 `budget` 压回去
- 如果 `feedback` 或 `remoteJudge` 改了 lane，后面仍然可能因为 `health` 或能力过滤而落到别的具体模型

## 常用命令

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

## 审计与排查

最关键的两个事件是：

- `route_decision`
- `llm_input`

通常排查顺序是：

1. 看 `route_decision`
2. 看这轮的 `lane / policy / confidence / reason`
3. 看有没有 `budgetReason`
4. 看有没有 `stickyApplied`
5. 看有没有 `selectionFallback`
6. 再对照 `llm_input` 看最终实际发给了哪个模型

## 使用建议

建议按这个顺序上线：

1. 先只开基础路由、audit、counters
2. 明确写好 `lanes`
3. 补全 `modelCatalog`
4. 观察几天审计日志
5. 再开启 `budget`
6. 最后再考虑 `learnedRouter` 和 `remoteJudge`

## 限制与边界

- 它不是 provider 级负载均衡器
- 它不会替代 OpenClaw core 的失败恢复机制
- 它不会改写 prompt 历史
- `learnedRouter` 是轻量本地 kNN，不是 embedding 服务
- `remoteJudge` 默认关闭，避免引入额外成本和故障面

## 开发与测试

主要文件：

- `index.ts`
- `src/config.ts`
- `src/routing.ts`
- `src/text.ts`
- `src/remote-judge.ts`
- `src/learned-router.ts`
- `src/reports.ts`
- `DESIGN.md`

定向测试命令：

```bash
COREPACK_HOME=/tmp/corepack corepack pnpm vitest run extensions/adaptive-model-router/index.test.ts
```

真实验证建议：

1. 重启 Gateway
2. 开一个新会话
3. 连续测试几类不同风格的 prompt
4. 用 `openclaw router audit --type route_decision` 核对真实落模

## 英文文档

英文版见：

- `extensions/adaptive-model-router/README.en.md`
