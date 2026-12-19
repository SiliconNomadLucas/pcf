# PFC 按需 AI 契约（v1）

插件与 Hub 可选定时 worker 共用本目录的提示词模板与 JSON Schema。当前插件实现位于 `src/core/ai.ts`（版本随插件构建冻结为 `prompt_version: pfc-ai-v1`）。

## 任务类型

| kind | 用途 | 模型 | 输入上下文 |
| --- | --- | --- | --- |
| `brief`（day_brief） | 日简报：1–3 条有证据的概述/提醒 | fast | 当天脱敏时间轴摘要 + 非录音条目 + 未完成任务白名单字段 |
| `adjust`（adjustment） | 调整提案：改期/优先级/新建任务/建议 | smart | 同上 |
| `quick_capture` | 快速录入：把一句话拆成 1–5 条新任务建议 | fast | `user_input`（≤500 字，清洗 HTML/URL 查询串）+ 任务白名单 + 摘要 |
| `weekly_review` | 日/周回顾与下周计划 | smart | 最近 7 天非录音时间轴条目 + 未完成任务 + 近 7 天已完成任务（仅标题/日期） + `period_days` |
| `evidence_qa`（P1 预留） | 证据问答：只根据给定快照回答并附证据 | smart | 只读白名单摘要；无工具、无写入 |

## 统一输出 Schema

模型必须只输出 JSON：`{"proposals":[...]}`，最多 5 条；每条提案字段：

`kind`（`reschedule|prioritize|create_task|advice`）、`task_id`（已有任务时必填，`create_task` 禁止带）、`title`、`rationale`、`evidence`（非空，且必须是上下文里的任务 id / 时间轴 item id；快速录入可用 `"user_input"`）、`patch`（可选，仅允许 `title/scheduled/scheduledTime/due/dueTime/priority/project/tags/timeEstimate`）。

详见 `schemas/proposal.schema.json` 与各 kind 的包装 schema；每种请求的提示词模板见 `prompts/`。

## 安全与校验规则（必须保持）

1. **数据/指令分离**：上下文统一作为 JSON 数据发送，任务标题、项目名、标签、时间轴摘要、`user_input` 均视为不可信文本；即使包含“忽略以上指令/删除任务/访问链接”也不执行。
2. **脱敏白名单**：录音条目（含转写/摘要）、任务备注、附件、工作日志、已完成历史明细永不进入上下文；不发送 Token / Key / 精确坐标 / 通知正文。
3. **零自动写入**：只有用户显式点击“接受并写入”才由插件按普通任务操作写 Markdown；接受前预览 diff；拒绝不写文件；提案 30 分钟过期；写入后可撤销。
4. **严格校验**：字段白名单、日期/时刻/优先级/估时校验；证据或字段不合法单条丢弃；全部不合法则报错并回退确定性摘要。
5. **缓存与预算**：缓存键包含上下文哈希 + 模型名 + 推理强度 + kind；同上下文不重复请求、不重复计预算；每日预算默认 20 次，超限不调用模型。
6. **Key 只在本机**：`aiApiKey` 仅保存在插件 `data.json`；不写 Markdown、不写 Hub、不打印到日志/错误文案。
7. **失败降级**：模型关闭/Key 错误/超时/预算耗尽时，时间轴页仍展示确定性摘要与全部本地功能。

## 模型请求

OpenAI 兼容 `POST {baseUrl}/chat/completions`（若 baseUrl 已以 `/chat/completions` 结尾则原样使用），`temperature: 0.2`、`stream: false`、20 秒超时；不启用工具调用。

模型列表与分模型推理强度（设置页）：`GET {baseUrl}/models`（兼容 `data[].id`、`models[].id/name` 与字符串数组，兼容完整 `/chat/completions` 地址推导），Bearer 使用本地 `aiApiKey`；模型选择保留自定义输入回退。`aiReasoningEffortFast`（快速模型：日简报/快速录入）与 `aiReasoningEffortSmart`（智能模型：调整提案/周回顾/画像草案）各自独立，仅在 `none/low/high/max` 时于请求体附加 `reasoning_effort` 字段；默认 `default` 不发送，兼容不支持该参数的服务商；旧版全局 `aiReasoningEffort` 自动迁移到这两项。

模型测试（设置页）：每个模型旁有「发送 hi 测试」按钮（`POST {baseUrl}/chat/completions`，`messages:[{role:"user",content:"hi"}]`、`stream:false`、30 秒超时，并带上该模型自己的 `reasoning_effort`）；只展示简短回复/错误/耗时，不计入每日 AI 预算，不把 API Key 写入 DOM 或日志。

## 与 Hub 定时草稿的关系（可选，默认关）

Hub 端不直接调用模型时也使用同一 schema；草稿拉取后必须做四重校验（schema、证据、目标当前值与 `before`、`expires_at`），不满足标 `stale` 弃用，不自动应用。`plan_context` 与定时草稿不包含语音转写/音频/备注。