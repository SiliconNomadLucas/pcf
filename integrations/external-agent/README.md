# PFC 外部 Agent 接入包（豆包工作 / WorkBuddy）

这个目录让豆包工作、WorkBuddy 或其他支持 HTTP 与定时任务的 Agent 接管 PFC 的日程/待办规划，同时保留「Obsidian 用户确认后才写入 Vault」的安全边界。

## 三步接入

1. 在 Obsidian 打开 PFC 插件 →「行程时间轴」→「Agent 建议」面板底部 → 展开「外部 Agent 接入（豆包工作 / WorkBuddy）」。
2. 输入 Agent 名称（如「豆包工作」），点击「生成接入令牌」。令牌只显示这一次；面板会生成一段已包含 Hub 地址与令牌的中文指令。
3. 点击「复制指令」，粘贴到豆包工作 / WorkBuddy 的定时任务提示词中（建议北京时间每天 06:30）。先手动运行一次确认能提交待确认提案。

> 不要在公开群聊、截图或 Git 仓库中保存专用 Agent 令牌。令牌丢失或不再使用时，在插件同一区域点击「撤销」即可让旧令牌立即失效。

## 外部 Agent 会做什么

每次定时任务按以下顺序执行：

1. `GET /api/v1/agent/guide?format=markdown` 读取最新接入规范；
2. `GET /api/v1/agent/context?date=YYYY-MM-DD` 读取计划上下文、用户画像摘要、反馈、时间轴摘要与今日时间预算 `day_budget`；
3. 在 `day_budget.remaining_minutes` 内挑选高优先级、逾期且估时放得下的任务；
4. `POST /api/v1/agent/proposals` 最多提交 5 条待确认提案（改期 / 优先级 / 新建任务 / 建议）；
5. 回读 pending 列表并向用户汇报「已提交 N 条待确认提案」。

用户在 Obsidian 时间轴「Agent 建议」里逐条「接受并写入 / 拒绝」后才写 Vault；已应用提案支持冲突保护与撤销。

## 权限边界

- 专用 Agent 令牌由 Hub 以 `source=agent` 记录，只能访问 `/api/v1/agent/*` 的指南、上下文、状态与提案接口；
- 不能做提案决策（`decision` 仅 admin / Obsidian 插件）、不能修改 `plan-context` / `profile-context`、不能读取原始事件数据；
- 管理接口 `GET/POST /api/v1/agent/clients` 与 `DELETE /api/v1/agent/clients/{id}` 仅允许 admin 或 Obsidian 插件令牌调用；
- 列表接口只返回客户端 id、名称、来源、创建与最近活跃时间，不返回令牌或哈希；撤销后旧令牌立即 401。

## 在豆包工作 / WorkBuddy 中配置

- 如果平台支持粘贴**定时任务提示词**：直接粘贴插件「复制指令」得到的整段文本。
- 如果平台支持导入 **Skill**：把本目录的 `SKILL.md` 作为 Skill 提供给 Agent，并在任务提示词里填写 Hub 地址与专用 Agent 令牌（来自插件一次性展示）。
- 建议执行时间：每天 06:30（Asia/Shanghai），与 Hub 默认规则自动计划时间一致；时区不同请按用户本地时间调整。

## 手动验证

把下面占位符替换为你的 Hub 地址与专用 Agent 令牌后执行：

```bash
export PFC_HUB_URL="https://你的-pfc-hub"
export PFC_AGENT_TOKEN="pfc_dev_你的专用令牌"

# 1. 在线指南
curl -sS -H "Authorization: Bearer $PFC_AGENT_TOKEN" "$PFC_HUB_URL/api/v1/agent/guide?format=markdown" | head -30

# 2. 今日上下文（关注 day_budget 与 plan_context.tasks）
curl -sS -H "Authorization: Bearer $PFC_AGENT_TOKEN" "$PFC_HUB_URL/api/v1/agent/context?date=$(date +%F)"
```

随后可在 Obsidian「Agent 建议」看到待确认提案；撤销客户端后以上请求应返回 401。

## 相关文件

- `integrations/external-agent/SKILL.md`：给外部 Agent 阅读的完整 Skill / 协议说明。
- `hub/pfc_hub.py`：`/api/v1/agent/guide`、`/api/v1/agent/clients` 实现。
- `src/core/external-agent.ts`：插件侧令牌管理、一次性指令生成与复制逻辑。
- `contracts/v0/CONTRACTS.md`、`contracts/v0/openapi.yaml`：接口契约。