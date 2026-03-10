# Adaptive Model Router 冻结状态

- 版本：`v2026.3.10-r1`
- 形态：OpenClaw 全局插件
- 插件目录：`~/.openclaw/extensions/adaptive-model-router`
- 核心机制：`before_model_resolve`
- 当前定位：第二个正式归档版

## 当前能力

1. 每轮请求按当前 prompt 与上下文进行 lane 与 policy 路由。
2. 在模型解析前覆盖本轮实际使用的 `provider/model`。
3. 支持三档 lane：`low / medium / high`。
4. 支持四种 policy：`quality / balanced / cost / latency`。
5. 支持按 `agent / channel / trigger` 覆盖默认策略。
6. 支持 capability-aware 候选过滤：
   - `structuredOutput`
   - `longContext`
   - `reasoningLevel`
7. 支持 session stickiness，减少相邻消息来回切模型。
8. 支持 feedback 闭环：
   - retry 信号
   - deepen 信号
9. 支持 shadow mode，用于记录替代策略而不改真实路由。
10. 支持 budget guardrails：
   - 高档请求配额
   - 可选美元预算
11. 支持本地 health / cooldown。
12. 支持可选 remote judge，仅处理边界样本。
13. 支持本地 learned router 与自动增量训练。
14. 支持审计日志、counters、audit/eval/calibrate/train 命令。
15. 支持 audit 日志轮转与归档联查。
16. 支持 routing scope guardrails，用于隔离特定 agent、channel、trigger 或 session。
17. 支持候选模型选择兜底与 `selectionFallback` 审计。

## 默认推荐模型映射

当前插件内置推荐默认值使用 OpenAI 风格模型引用：

- `low.quality` -> `openai/gpt-5-mini`
- `low.balanced` -> `openai/gpt-4o-mini`
- `medium.balanced` -> `openai/gpt-5-mini`
- `high.quality` -> `openai/gpt-5.1`

说明：

- 这是插件的内置推荐默认值
- 正式生产配置仍建议写入 `openclaw.json`
- 如果实际部署使用 OpenRouter、Azure 或其他 provider，只需要把文档和配置中的模型引用换成对应的 `provider/model`

## 当前配置入口

- 插件开关与配置：`~/.openclaw/openclaw.json`
- 中文文档：`~/.openclaw/extensions/adaptive-model-router/README.md`
- 英文文档：`~/.openclaw/extensions/adaptive-model-router/README.en.md`
- 完整配置示例：`~/.openclaw/extensions/adaptive-model-router/examples/full-config.json5`

## 发布内容

本次归档包含：

- 插件源码
- 定向测试
- 设计文档
- 中英文 README
- 完整配置示例
- 版本文件
- 哈希锁定文件
- 发布压缩包

## 使用前提

1. `plugins.entries.adaptive-model-router.enabled = true`
2. 建议把 `adaptive-model-router` 加入 `plugins.allow`
3. 修改配置后重启 Gateway
4. 在新会话中进行真实对话验证

## 建议验证项

至少覆盖以下几类 prompt：

1. 极简问答
2. 结构化输出
3. 代码请求
4. 比较分析
5. 架构与风险分析

判断真实落模时，以审计日志中的 `route_decision` 和 `llm_input` 为准。
