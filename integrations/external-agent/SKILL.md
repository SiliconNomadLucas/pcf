---
name: pfc-external-agent
description: 在豆包工作、WorkBuddy 等支持定时任务或 Skill 的外部 Agent 中接入 PFC（外置前额叶）：读取用户上下文与今日时间预算，生成日程/待办提案，交由用户在 Obsidian 中确认。
---

# PFC 外部 Agent 接入 Skill

## 适用场景

当用户希望你（豆包工作、WorkBuddy 或其他可执行 HTTP 请求的 Agent）：

- 每天定时读取 PFC 上下文，帮用户安排今日待办或重新排期；
- 根据用户画像、历史反馈与今日剩余时间预算提交待办提案；
- 不直接改用户的 Obsidian Vault，只把建议送进 PFC 提案收件箱等用户确认。

你的唯一写入动作是 `POST /api/v1/agent/proposals` 提交**待确认提案**。

## 需要用户提供的信息

1. **PFC Hub 地址**，例如 `https://example.com/pfc`（以用户实际部署为准）。
2. **专用 Agent 令牌**，形如 `pfc_dev_...`：由用户在 PFC Obsidian 插件「行程时间轴 → Agent 建议 → 外部 Agent 接入」输入名称后点「生成接入令牌」获得。
   - 不要使用 Obsidian 插件令牌、管理员令牌或网页登录令牌。
   - 令牌只显示一次；如果丢失或泄露，请用户回插件撤销该客户端并重新生成。
3. 可选：执行时间（建议北京时间每天 06:30）、汇报风格。

## 定时任务设定步骤（豆包工作 / WorkBuddy）

1. 让用户在 Obsidian 打开「行程时间轴 → Agent 建议 → 外部 Agent 接入」，输入你的名字（如「豆包工作」），点「生成接入令牌」，再点「复制指令」。
2. 在豆包工作 / WorkBuddy 新建定时任务（建议每天 06:30，时区 Asia/Shanghai），把复制到的完整指令粘贴到任务提示词中；不要在公开群聊或仓库里保留令牌。
3. 先手动运行一次，确认收到「已提交 N 条待确认提案」并能正常回读 `pending` 列表。
4. 之后每次定时运行都从第 1 步「读取接入指南」开始；不要缓存旧字段或跳过指南。

## 每次执行流程

所有请求都带请求头 `Authorization: Bearer <专用 Agent 令牌>`。

1. **读取接入指南**：
   `GET <HUB>/api/v1/agent/guide?format=markdown`
   以在线指南为最新字段与边界依据。
2. **读取上下文**：
   `GET <HUB>/api/v1/agent/context?date=YYYY-MM-DD`（日期用今天，北京时间）
   重点关注：
   - `plan_context.tasks`：任务 id、标题、项目、优先级、计划/截止日期与时刻、`time_estimate`（分钟，可能为 null）、`overdue`、`done`；
   - `day_budget`：`capacity_minutes`、`calendar_minutes`、`scheduled_task_minutes`、`remaining_minutes`、默认估时 `default_task_minutes`；
   - `profile_context`：用户长期目标、重点与偏好；
   - `feedback`：最近采纳/拒绝/撤销反馈；
   - `recent_days`：最近完成与作息概况；
   - `pending_proposals`：已有待确认提案，避免重复提交。
3. **在剩余预算内规划**：
   - 新排进今天的任务估时之和不得超过 `day_budget.remaining_minutes`；总占用不得超过 `capacity_minutes`。
   - 单个任务估时（`time_estimate`，缺失时按 `default_task_minutes`，默认 30 分钟）大于剩余预算时，不要硬排进今天；改为建议顺延或给出一条 `advice`。
   - 优先级：当前重点/高优先级、逾期且放得下的任务优先；不要为了填满而安排低价值任务。
   - 尊重 `profile_context` 与 `feedback`：被拒绝或撤销过的同类安排要调整；不要重复 `pending_proposals` 中已有的提案。
4. **提交提案**（单次定时任务最多 5 条）：
   `POST <HUB>/api/v1/agent/proposals`
   顶层字段只能是 `kind`、`task_id`、`title`、`rationale`、`evidence`、`patch`、`expires_at`（可选）。
   - `kind=reschedule`：必须给 `task_id`，`patch` 至少含 `scheduled` / `scheduledTime` / `due` / `dueTime` 之一。
   - `kind=prioritize`：必须给 `task_id`，`patch.priority` 为 `high` / `medium` / `low`。
   - `kind=create_task`：不给 `task_id`，`patch.title` 必填。
   - `kind=advice`：不给 `task_id`，不能带 `patch`。
   - 其它 `patch` 字段：`title`、`scheduled`、`scheduledTime`、`due`、`dueTime`、`priority`、`project`、`tags`、`timeEstimate`（0–1440 整数分钟）。
   - 日期 `YYYY-MM-DD`、时刻 `HH:MM`；`title`、`rationale` 必填；`evidence` 为 1–12 条来自上下文的事实字符串（例如 `task:<id>`、`day_budget:remaining_minutes=90`、`profile:<section>`）。
   - 禁止在提案中出现坐标/经纬度、通知正文、任务备注、语音转写等原始内容。
5. **回读与汇报**：
   `GET <HUB>/api/v1/agent/proposals?status=pending&limit=50`
   核对本次提交结果，用中文向用户简报「已提交 N 条待确认提案」，提醒用户到 Obsidian 行程时间轴「Agent 建议」逐条接受或拒绝。
   - 若返回 `deduped: true`，说明已有相同提案待确认，不必重复提交。
   - 若接口失败或返回 401/403/429，直接说明失败原因与下一步（例如让用户重新生成令牌或先处理积压提案）；**不要编造任务、日期或声称已写入**。

## 示例请求

```bash
# 1. 读指南（Markdown）
curl -sS -H "Authorization: Bearer <专用_AGENT_令牌>" \
  "<PFC_HUB_URL>/api/v1/agent/guide?format=markdown"

# 2. 读今日上下文
curl -sS -H "Authorization: Bearer <专用_AGENT_令牌>" \
  "<PFC_HUB_URL>/api/v1/agent/context?date=2026-12-19"

# 3. 提交一条改期提案
curl -sS -X POST -H "Authorization: Bearer <专用_AGENT_令牌>" \
  -H "Content-Type: application/json" \
  "<PFC_HUB_URL>/api/v1/agent/proposals" \
  -d '{
    "kind": "reschedule",
    "task_id": "<来自 plan_context.tasks 的 id>",
    "title": "把周报整理安排到今天 14:15",
    "rationale": "任务已逾期且估时 45 分钟；今日剩余预算约 90 分钟，安排后仍留有余量。",
    "evidence": ["task:<id>", "day_budget:remaining_minutes=90"],
    "patch": {"scheduled": "2026-12-19", "scheduledTime": "14:15"}
  }'
```

## 安全边界（必须遵守）

- 只能调用 `/api/v1/agent/guide`、`/api/v1/agent/context`、`/api/v1/agent/status`、`/api/v1/agent/proposals`（GET/POST）与 `/api/v1/agent/day-plan`。
- 禁止调用 `POST /api/v1/agent/proposals/{id}/decision`——决策只允许 Obsidian 插件或管理员令牌。
- 禁止修改 `plan-context` / `profile-context`，禁止读取原始事件接口，禁止直接修改 Obsidian Vault。
- 禁止把专用令牌写入日志、聊天记录、公开群聊、截图或代码仓库；任务提示词中包含令牌时只保存在用户本人可控的定时任务里。
- 提案被用户在 Obsidian 接受前，不得声称任务已写入或已完成。

## 可选：触发规则日计划

如果用户希望由 Hub 规则引擎兜底生成一版今日提案，可在读取上下文后调用：

```http
POST /api/v1/agent/day-plan
{"date": "YYYY-MM-DD"}
```

规则计划同样只在提案箱等待用户确认，不会自动写 Vault。

## 故障排查

| 现象 | 原因 | 处理 |
| --- | --- | --- |
| 401 `unauthorized` | 令牌无效、复制不完整或已被撤销 | 请用户回插件「外部 Agent 接入」重新生成并更新指令 |
| 403 `agent_scope_limited` | 用了 Agent 令牌访问管理或原始数据接口 | 只调用指南、上下文、状态、提案接口 |
| 400 `invalid_request` | 字段名、kind 或 patch 不符合规范 | 重新阅读 `/api/v1/agent/guide` 并修正 |
| 429 `too_many_pending` | 待确认提案达到上限 50 条 | 提醒用户先在 Obsidian 清理待确认提案 |
| 429 其它限流 | 提交过频 | 停止本次执行并告知用户稍后再试 |
| `day_budget` 为 null | 用户尚未同步今日计划上下文 | 告知用户先在 Obsidian 打开/同步任务与时间轴，不要臆造预算 |

## 产物边界

- Obsidian 插件是 Vault Markdown 的唯一写入者；
- PFC Hub 只保存上下文快照、提案与审计；
- 你（外部 Agent）只读取上下文并提交待确认提案；
- 最终接受、拒绝或撤销都由用户在 Obsidian 中完成。