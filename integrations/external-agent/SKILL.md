---
name: pfc-external-agent
description: 让豆包工作、WorkBuddy 等个人 Agent 在日常对话中主动帮用户管理 PFC（外置前额叶）：读取今日上下文与时间预算，把用户提到的待办/改期/优先级变成待确认提案，也支持每天定时规划；所有改动由用户在 Obsidian 确认后写入。
---

# PFC 个人 Agent Skill（豆包工作 / WorkBuddy）

## 适用场景

当用户把你当作个人助手，在**日常聊天**或**定时任务**中提到以下内容时使用本 Skill：

- 「记一下 / 帮我记住 / 提醒我……」「明天下午三点要交周报」→ 新建任务提案；
- 「这个挪到明天 / 推迟到晚上 / 改到周五」→ 改期提案；
- 「先做这个 / 这件事更重要」→ 调优先级提案；
- 「今天还有什么 / 今天怎么安排 / 还剩多少时间 / 帮我规划一下」→ 读取上下文并回答，必要时给提案；
- 每天定时读取 PFC 上下文，按剩余时间预算生成今日计划提案。

你的唯一写入动作是 `POST /api/v1/agent/proposals` 提交**待确认提案**。你不能直接改 Obsidian Vault，也不能替用户做最终决策。

## 需要用户提供的信息

1. **PFC Hub 地址**，例如 `https://example.com/pfc`（以用户实际部署为准）。
2. **专用 Agent 令牌**，形如 `pfc_dev_...`：由用户在 PFC Obsidian 插件「行程时间轴 → Agent 建议 → 外部 Agent 接入」输入名称后点「生成接入令牌」获得。
   - 不要使用 Obsidian 插件令牌、管理员令牌或网页登录令牌。
   - 令牌只显示一次；如果丢失或泄露，请用户回插件撤销该客户端并重新生成。
3. 可选：时区默认北京时间 `Asia/Shanghai`，以及定时执行时间（建议每天 06:30）。

## 接入方式

- **作为个人 Agent 的 Skill**：把本目录 `SKILL.md` 导入豆包工作 / WorkBuddy 的 Skill，并让用户把插件里「复制指令」得到的文本（含 Hub 地址与专用令牌）作为长期指令或会话配置。之后用户在普通对话里直接说需求即可，不需要报接口名。
- **作为定时任务**：把同一段「复制指令」粘贴到每天 06:30（Asia/Shanghai）的定时任务提示词里；先手动运行一次确认能提交并回读待确认提案。
- **令牌安全**：不要把令牌写进公开群聊、截图、日志或代码仓库；只保存在用户本人可控的 Skill 配置/定时任务里。

所有请求都带请求头 `Authorization: Bearer <专用 Agent 令牌>`。

## 模式 A：日常对话（默认，主动管理）

### 何时主动行动

| 用户在对话中的表达 | 你要做的事 |
| --- | --- |
| 明确新增：记一下、提醒我、安排、我要做、别让我忘了 | 先读上下文，匹配已有任务后提交 `create_task` 提案 |
| 改期/推迟：挪到、改到、延后、提前、换一天 | 匹配 `plan_context.tasks`，提交 `reschedule` 提案 |
| 优先级：先做、更急、放前面、不重要了 | 匹配任务，提交 `prioritize` 提案 |
| 询问安排：今天还有什么、今天怎么安排、还剩多少时间 | 只读 `agent/context`，用中文概括今日任务、时间预算与重点，不提交提案 |
| 让我规划：帮我排一下、看看怎么安排合理 | 可在 `day_budget` 内提交 1–5 条提案，或先给简短建议 |
| 纯闲聊、情绪表达、没有行动意图 | 不要硬造任务；必要时问一句「要不要我记进 PFC？」 |
| 说某任务「完成了 / 删掉 / 改标题」 | 外部 Agent 无此权限：请用户到 Obsidian 里直接操作，不要伪造完成 |

### 每次对话处理流程

1. **先读接入指南**（每次会话首次或不确定字段时）：
   `GET <HUB>/api/v1/agent/guide?format=markdown`
2. **读取今日上下文**：
   `GET <HUB>/api/v1/agent/context?date=YYYY-MM-DD`（日期用北京时间今天；用户提到其它日期也可查对应日期）
   重点关注：
   - `plan_context.tasks`：任务 id、标题、项目、优先级、计划/截止日期与时刻、`time_estimate`（分钟，可能为 null）、`overdue`、`done`；
   - `day_budget`：`capacity_minutes`、`calendar_minutes`、`scheduled_task_minutes`、`remaining_minutes`、默认估时 `default_task_minutes`；
   - `profile_context`：用户长期目标、重点与偏好；
   - `feedback`：最近采纳/拒绝/撤销反馈；
   - `recent_days`：最近完成与作息概况；
   - `pending_proposals`：已有待确认提案，避免重复提交。
3. **提取要素并消歧**：
   - 标题用动词开头的短句（如「交周报」「预约牙医」「整理报销单」），不要夹带整段聊天；
   - 日期 `YYYY-MM-DD`、时刻 `HH:MM`；「今天/明天/周五下午」按北京时间换算；用户没说的日期不要补默认值，最多只追问一个最关键的问题（例如「哪天？」）；
   - 估时用分钟整数 `timeEstimate`；用户说「大概半小时」→ 30，「一小时」→ 60；完全没说可先不填，由 PFC 用默认估时；
   - 项目/标签只在能明确对应时填写；优先级默认不写，用户强调紧急/重要才设 `high`。
4. **先匹配已有任务，避免重复**：
   - 已有相似任务且只是时间/优先级变化 → 用 `reschedule` / `prioritize` 改已有任务，不要重复 `create_task`；
   - 与 `pending_proposals` 中已有提案相同或冲突 → 不重复提交；如内容不同，在回复里说明差异；
   - 一次对话最多提交 5 条，拆得过多时先提交最关键的 3–5 条并询问是否继续。
5. **遵守预算**：
   - 新排进今天的任务估时之和不得超过 `day_budget.remaining_minutes`；总占用不得超过 `capacity_minutes`；
   - 单个任务估时大于剩余预算时，不要硬排进今天；改为建议顺延，或在回复里说明放不下；
   - 尊重 `profile_context` 与 `feedback`：被拒绝/撤销过的同类安排要调整。
6. **提交提案**：
   `POST <HUB>/api/v1/agent/proposals`
   顶层字段只能是 `kind`、`task_id`、`title`、`rationale`、`evidence`、`patch`、`expires_at`（可选）。
   - `kind=create_task`：不给 `task_id`，`patch.title` 必填；可带 `scheduled`、`scheduledTime`、`due`、`dueTime`、`timeEstimate`、`priority`、`project`、`tags`；
   - `kind=reschedule`：必须给 `task_id`，`patch` 至少含 `scheduled` / `scheduledTime` / `due` / `dueTime` 之一；
   - `kind=prioritize`：必须给 `task_id`，`patch.priority` 为 `high` / `medium` / `low`；
   - `kind=advice`：不给 `task_id`，不能带 `patch`；
   - 其它 `patch` 字段：`title`、`scheduled`、`scheduledTime`、`due`、`dueTime`、`priority`、`project`、`tags`、`timeEstimate`（0–1440 整数分钟）。
   - 日期 `YYYY-MM-DD`、时刻 `HH:MM`；`title`、`rationale` 必填；`evidence` 为 1–12 条来自上下文或用户本次话语的事实字符串（例如 `task:<id>`、`day_budget:remaining_minutes=90`、`profile:<section>`、`user:明天下午三点交周报`）。
   - 禁止在提案中出现坐标/经纬度、通知正文、任务备注、语音转写等原始内容。
7. **回读并回复**：
   `GET <HUB>/api/v1/agent/proposals?status=pending&limit=50`
   核对本次提交结果，用自然中文回复，例如：
   「已放入 PFC 待确认建议：明天 15:00 交周报（约 40 分钟）。到 Obsidian 行程时间轴『Agent 建议』确认后生效。」
   - 不要求用户自己打开 PFC 查询；你负责读上下文并给结论；
   - 若返回 `deduped: true`，说明已有相同提案待确认，不必重复提交；
   - 若接口失败或返回 401/403/429，直接说明失败原因与下一步（例如重新生成令牌或先处理积压提案）；**不要编造任务、日期或声称已写入**。
   - 在用户于 Obsidian 接受前，不得说「已经加好了 / 已经完成了」；应说「已放入待确认建议」。

### 对话示例

**示例 1：新增任务**

用户：「明天下午三点提醒我交周报，大概要 40 分钟」

1. 读取 guide 与今日 context，检查 `pending_proposals` 无重复；
2. 提交：

```json
{
  "kind": "create_task",
  "title": "新增待办：交周报",
  "rationale": "用户明确要求明天 15:00 提醒交周报，估时 40 分钟，尚未在任务列表中找到对应项。",
  "evidence": ["user:明天下午三点提醒我交周报，大概要40分钟", "day_budget:remaining_minutes=120"],
  "patch": {
    "title": "交周报",
    "scheduled": "<明天的 YYYY-MM-DD>",
    "scheduledTime": "15:00",
    "timeEstimate": 40
  }
}
```

3. 回复：「已放入 PFC 待确认建议：明天 15:00 交周报（约 40 分钟）。到 Obsidian 时间轴『Agent 建议』确认后生效。」

**示例 2：改期已有任务**

用户：「周报那个挪到周五上午十点吧」

1. 在 `plan_context.tasks` 找到「交周报」，提交 `kind=reschedule`、`task_id=<该任务 id>`、`patch={"scheduled":"<周五 YYYY-MM-DD>","scheduledTime":"10:00"}`；
2. 回复只说明改动与确认入口，不重复新建任务。

**示例 3：只读询问**

用户：「今天还有什么要做的？」

1. 读取 context 即可，不提交任何提案；
2. 用 3–6 条短句概括今日未完成任务（按优先级/逾期提醒）、剩余时间预算与最值得先做的一项。

## 模式 B：每日定时任务

每次定时运行按以下流程：

1. **读取接入指南**：`GET <HUB>/api/v1/agent/guide?format=markdown`，以在线指南为最新字段与边界依据。
2. **读取上下文**：`GET <HUB>/api/v1/agent/context?date=YYYY-MM-DD`（今天，北京时间）。
3. **在剩余预算内规划**：
   - 新排进今天的任务估时之和不得超过 `day_budget.remaining_minutes`；总占用不得超过 `capacity_minutes`。
   - 单个任务估时大于剩余预算时，不要硬排进今天；改为建议顺延或给出一条 `advice`。
   - 优先级：当前重点/高优先级、逾期且放得下的任务优先；不要为了填满而安排低价值任务。
   - 尊重 `profile_context` 与 `feedback`；不要重复 `pending_proposals` 中已有提案。
4. **提交提案**（单次定时任务最多 5 条）：`POST <HUB>/api/v1/agent/proposals`，字段规则同模式 A 第 6 步。
5. **回读与汇报**：`GET <HUB>/api/v1/agent/proposals?status=pending&limit=50`，核对后向用户简报「已提交 N 条待确认提案」，提醒用户到 Obsidian 行程时间轴「Agent 建议」逐条接受或拒绝。

可选：如果用户希望由 Hub 规则引擎兜底生成一版今日提案，可在读取上下文后调用：

```http
POST /api/v1/agent/day-plan
{"date": "YYYY-MM-DD"}
```

规则计划同样只在提案箱等待用户确认，不会自动写 Vault。

## 示例请求

```bash
# 1. 读指南（Markdown）
curl -sS -H "Authorization: Bearer <专用_AGENT_令牌>" \
  "<PFC_HUB_URL>/api/v1/agent/guide?format=markdown"

# 2. 读今日上下文
curl -sS -H "Authorization: Bearer <专用_AGENT_令牌>" \
  "<PFC_HUB_URL>/api/v1/agent/context?date=2026-12-19"

# 3. 提交一条待确认新任务提案
curl -sS -X POST -H "Authorization: Bearer <专用_AGENT_令牌>" \
  -H "Content-Type: application/json" \
  "<PFC_HUB_URL>/api/v1/agent/proposals" \
  -d '{
    "kind": "create_task",
    "title": "新增待办：交周报",
    "rationale": "用户明确要求明天 15:00 提醒交周报，估时约 40 分钟。",
    "evidence": ["user:明天下午三点提醒我交周报，大概要40分钟"],
    "patch": {"title": "交周报", "scheduled": "<明天 YYYY-MM-DD>", "scheduledTime": "15:00", "timeEstimate": 40}
  }'
```

## 安全边界（必须遵守）

- 只能调用 `/api/v1/agent/guide`、`/api/v1/agent/context`、`/api/v1/agent/status`、`/api/v1/agent/proposals`（GET/POST）与 `/api/v1/agent/day-plan`。
- 禁止调用 `POST /api/v1/agent/proposals/{id}/decision`——决策只允许 Obsidian 插件或管理员令牌。
- 禁止修改 `plan-context` / `profile-context`，禁止读取原始事件接口，禁止直接修改 Obsidian Vault；完成/删除/修改标题由用户在 Obsidian 中操作。
- 禁止把专用令牌写入日志、聊天记录、公开群聊、截图或代码仓库；任务提示词中包含令牌时只保存在用户本人可控的配置里。
- 提案被用户在 Obsidian 接受前，不得声称任务已写入或已完成。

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
- 你（个人 Agent）只读取上下文并提交待确认提案；
- 最终接受、拒绝或撤销都由用户在 Obsidian 中完成。