# PFC Contracts v0（2026-12-18 冻结）

本目录是四产物（Obsidian 插件、Android App、Windows 程序、Skill）与内部 `PFC Hub` 的共同契约。任何端修改字段前必须先更新本目录并提升版本；v0 兼容规则：**只增可选字段，不改字段语义，不删字段**。

> 2026-12-19 增量（向后兼容）：新增 **Agent 接入闭环**（`/api/v1/agent/context`、`/api/v1/agent/proposals`、`/api/v1/agent/proposals/{id}/decision`、`/api/v1/agent/day-plan`），Hub 只保存提案、不写 Vault；写入仍由 Obsidian 插件在用户确认后完成。
> 2026-12-19 增量二（向后兼容）：**Agent 令牌最小权限**——`source=agent` 设备令牌默认拒绝访问非 Agent 接口（`403 agent_scope_limited`），只允许 `/api/v1/agent/context|proposals|day-plan|status` 与 `/api/v1/auth/me`；提案决策仅允许 `admin` 或 `source=obsidian` 插件令牌。
> 2026-12-19 增量三（向后兼容）：**每日自动计划调度与状态可见**——Hub 调度器每天本地时间 06:30（`PFC_AGENT_PLAN_HOUR`/`PFC_AGENT_PLAN_MINUTE` 可调，`PFC_AGENT_PLAN_ENABLED=0` 可关）在已有 `plan_context` 时自动调用一次规则 `day-plan`（走同一提案箱/幂等/上限），当日成功记录写入新表 `agent_runs`，异常写审计（`actor=scheduler`, `action=agent.day_plan.error`）；新增 `GET /api/v1/agent/status` 返回调度配置、下次运行时间、今日运行记录与待确认提案数；`agent_runs` 纳入保留清理与 `admin/reset`。
> 2026-12-19 增量四（向后兼容）：**用户画像接入 Agent 上下文**——插件将 `PFC/user` 画像摘要经 `PUT /api/v1/profile-context` 同步到 Hub（新表 `profile_context`，服务端白名单清洗、屏蔽长数字、24KB 上限、独立于计划摘要）；`GET /api/v1/agent/context` 新增 `profile_context` 与 `feedback`（近 14 天提案决策统计与最近决策）；规则 `day-plan` 使用近 3 天睡眠趋势、近 7 天完成率（低完成率时逾期改期上限收紧为 2 条并给聚焦建议）与画像「当前重点/正在推进」匹配（提案理由与 `profile:goals` 证据）；`GET /api/v1/agent/status` 新增 `profile{available,documents,updated_at}`；`profile_context` 纳入 `admin/reset`。
> 2026-12-19 增量五（向后兼容）：**Agent 提案基线快照与冲突保护**——`agent_proposals` 新增 `base_json`（旧库自动 `ALTER TABLE` 补列，旧提案 `base=null`）；`reschedule/prioritize` 提案创建时从最新 `plan_context` 快照本次 `patch` 涉及字段作为 `base`，提案响应新增 `base`；插件按 `base` 展示 diff，冲突时阻止普通接受并要求显式「仍然写入」或「拒绝」。
> 2026-12-19 增量六（向后兼容）：**Agent 提案可撤销与负反馈**——decision 新增 `undone`（仅允许 `applied → undone`，重复 `undone` 幂等；`create_task` 或缺少 `base` 的 `reschedule/prioritize` 返回 `409 undo_unavailable`；`advice` 可撤销记录）；复用 `decided_at/decision_note` 记撤销时间/备注并写审计 `agent.proposal.undone`；提案列表支持 `status=undone`，`counts` 增加 `undone`；`feedback` 增加 `undone`，接受率按 `applied/(applied+rejected+undone)` 计算且 `recent` 包含 `undone`。插件面板新增「最近已应用」与一键安全撤销（先校验任务应用后未被再次修改，再恢复 `base`，不覆盖用户最新修改）。
> 2026-12-19 增量八（向后兼容）：**外部 Agent 接入包（豆包工作 / WorkBuddy 等）**——新增 `GET /api/v1/agent/guide`（JSON / `?format=markdown`，任何已认证角色可读，含认证、端点、工作流、提案字段、`day_budget` 约束与安全边界，不含真实令牌或用户数据）；新增仅 `admin` 或 `source=obsidian` 可调的外部 Agent 客户端管理接口 `GET/POST /api/v1/agent/clients` 与 `DELETE /api/v1/agent/clients/{id}`（复用 `devices` 表 `source=agent`，令牌只返回一次、库内仅存 SHA-256，列表不返回令牌/哈希，撤销后旧令牌立即 401 且不能撤销非 agent 设备）；`source=agent` 白名单增加 `GET /api/v1/agent/guide`；插件时间轴 Agent 面板底部新增「外部 Agent 接入」折叠区（生成专用令牌、一次性定时任务指令文本框、复制指令、客户端列表与撤销，令牌仅存内存）；仓库新增 `integrations/external-agent/SKILL.md` + `README.md` 供外部 Agent 读取。
> 2026-12-19 增量九（向后兼容）：**个人 Agent 对话管理 + 摘要 v2 + 仅手机 GPS 轨迹**——`GET /api/v1/agent/guide` 升级为 `2026-12-19.2`，新增 `modes`、`conversation_workflow`、`conversation_prompt_template`（日常对话主动新增/改期/调优先级/查询上下文，仍只提交待确认提案）；插件「复制指令」升级为个人 Agent 通用指令（日常对话 + 定时任务）；`integrations/external-agent/SKILL.md` 升级为个人 Agent Skill。时间轴摘要 `version=2`，新增 `brief` 与 `activities`（按主要活动概括，过滤噪音与过短停留/出行），`blocks` 仍为兼容字段。位置事件仅接收手机端 GPS 轨迹（`source` 为 `android/phone/mobile/ios`、`provider=gps/fused_gps`、非模拟器；桌面端/网络定位/模拟器事件在 ingest 时计入 `ignored` 不入库，历史读取同样过滤）。

## 1. 四产物边界

| 产物 | 负责 | 不负责 |
| --- | --- | --- |
| `pfc-obsidian` | Vault Markdown 唯一写入者：任务/项目/标签、`PFC/trace/YYYYMMDD.md` 日页归档、提醒计划生成、AI 提案与「Agent 建议」的应用/拒绝、Agent 决定回写 Hub | 不直接采集系统行为；不接收原始音频；不手改 Hub 数据库 |
| `pfc-desktop` | Windows 活跃窗口/AFK、浏览器历史只读、AI 导出目录摘要；本机队列批量上报 | 不写 Vault、不截屏、不记键鼠内容、不读聊天数据库 |
| `pfc-android` | 手机使用统计/位置/通知白名单/提醒响铃/行程时间轴；可选本机 VAD 录音与转写（默认关，音频不上传） | 不做任务编辑、不保存 Hub Token 到 Vault、不上传原始音频 |
| `pfc-setup`（Skill + `pfcctl`） | 预检、部署/升级/配对/验证/备份/恢复/修复/卸载的可重复编排 | 不常驻采集、不代替用户授权、无确认不执行破坏性动作 |
| `PFC Hub`（内部） | 单用户 API、设备配对/令牌、事件 ingest 去重与脱敏、15 分钟聚合、快照/时间轴/提醒/计划摘要/规则草稿、**Agent 上下文/提案收件箱/规则 day-plan**、保留与备份 | 不写 Vault、不改任务、不生成 Markdown、不接收音频、不做多用户 |

## 2. 写入所有权与冲突规则

| 数据 | 唯一写入者 | 存放 | 一致性规则 |
| --- | --- | --- | --- |
| 任务/项目/标签 | Obsidian 插件 | `PFC/Todo.md`、`PFC/items/*.md`、`PFC/projects/*.md`、`PFC/tags/*.md` | 既有 schema v2：`pfc_id` 稳定，Todo 任务行是结构权威，items `## 备注` 是备注权威 |
| 行程时间轴日页 | Obsidian 插件 | `PFC/trace/YYYYMMDD.md` | 受管区块 `<!-- pfc:managed:start ... -->` 与用户区分离；哈希未变不重写；归档前脱敏（无坐标/通知正文/完整 URL/完整转写） |
| AI 用户画像「关于我」 | Obsidian 插件 / 用户 / 经确认的 Agent（经 Vault 同步） | `PFC/user/README.md`、`10-profile.md`、`20-goals.md`、`30-preferences.md`、`40-routines.md`、`50-relationships.md`、`60-observations.md` | 固定 frontmatter `pfc_user / id / title / updated`；只写长期信息，事实与推测分开，观察带状态/日期/置信度/来源/依据；不记录密码/Key/证件等敏感信息；用户手改优先，外部更新冲突不覆盖 |
| 原始事件/快照/时间轴/提醒/草稿 | Hub | `hub/data/pfc.sqlite` + `files/` | 事件 `event_id` 幂等；聚合失败保留上次成功并标 `stale`；不反写 Vault |
| 提醒计划 | 插件生成并 `PUT /api/v1/reminders` | Hub | 全量替换指定设备/窗口未来 14 天计划；Android 只读；稍后提醒仅本地 |
| Agent 提案 | Agent/定时任务经 Hub API 提交；插件回写 `applied/rejected/undone` | Hub `agent_proposals` 表（含 `base_json` 生成时基线快照） | 内容指纹幂等；`pending` 只能转 `applied/rejected`，仅 `applied` 可转 `undone`（同一决定幂等）；默认 7 天过期、待在处理上限 50；插件确认后才写 Vault，若任务在生成后被修改则冲突拦截并需显式「仍然写入」；已应用提案可由插件按 `base` 安全撤销（应用后任务又被修改则暂停自动撤销）；`reset` 清空 |
| Agent 自动计划运行 | Hub 调度线程每日到点自动生成规则提案（无 `plan_context` 时等待，不记失败） | Hub `agent_runs` 表（按 `day+kind` 唯一） | 每天最多一次；记录 created/deduped/limited 与 `proposal_ids`；随保留期清理与 `reset` 清空 |
| 用户画像摘要（Agent 上下文用） | 插件从 `PFC/user` 构建安全摘要并 `PUT /api/v1/profile-context`；`PFC/user` Markdown 仍是唯一权威 | Hub `profile_context` 表 | 独立于 `plan_context`；只保留 `id/title/updated/sections{heading,items}`，服务端清洗、长数字脱敏、≤24KB；`PFC/user` 变化后防抖重推；`reset` 清空；`source=agent` 不可直接读写 |
| Trace 归档输入 | 插件读 Hub `GET /timeline/{date}` | Vault | Hub 不可达时保留上次缓存并标 `stale`；历史日期优先读 Vault 归档 |

**外部编辑冲突**：客户端永不静默覆盖其他写入者。Markdown 冲突由插件沿用 `TaskConflictError` 重载/提示策略；Hub 端以 `event_id` 去重、`updated_at` + 版本号做乐观检查；同一天时间轴重算以数据库事件为准，可重建。

## 3. Markdown 契约

### 3.1 `PFC/trace/YYYYMMDD.md`

- 文件名：本地日期 + 8 位数字（例：`PFC/trace/20261218.md`）
- frontmatter：`type: trace`、`pfc_schema: 2`、`date: YYYY-MM-DD`、`generated_at`、`source: pfc-hub|local`
- `## 当天总结`：项目符号列睡眠、位置、设备使用、录音、待办完成情况；缺失项写明「无数据」而不是伪造。
- `## 时间轴`：按时间顺序的列表，每条以 `- **HH:MM–HH:MM** [类型] 标题 — 摘要` 开头，引用 `ref` 放行内注释 `%% pfc:ref=... %%`。
- `## 数据缺口`：以 `- HH:MM–HH:MM 来源：原因` 记录 `gaps`。
- `## 待办完成情况`：由插件从本地任务快照生成 `- [x]` / `- [ ]` 清单。
- `## 用户备注`：用户可自由编辑；重写受管区块永不触碰该区。
- 受管区块包裹为 `<!-- pfc:managed:start sha256=<hash> -->` … `<!-- pfc:managed:end -->`；hash 基于区块正文计算，未变化不重写。归档内容**脱敏**：地点只用标签、不含精确坐标；通知只留类别/条数/摘要；语音只留 120 字内摘要或截断转写；URL 去查询串。

### 3.2 `PFC/user/*.md`（AI 长期画像）

- 目录：与任务文件同级的 `PFC/user/`（随自定义路径派生为 `<base>/user/`）；1 份 `README.md` 约定 + 6 份固定档案。
- frontmatter：`pfc_user: 1`、`id`（`readme|profile|goals|preferences|routines|relationships|observations`）、`title`、`updated: YYYY-MM-DD`。
- 正文小节固定骨架（如基本画像：身份与角色 / 当前阶段 / 长期方向 / 重要背景）；插件内编辑只改正文，保留 `pfc_user / id / title`，保存时更新 `updated`。
- 观察格式：`- 待确认 · YYYY-MM-DD · 置信度：中 · 来源：timeline · 依据：PFC/trace/20261218.md · 观察内容`；待确认条数显示在「关于我」统计卡中。
- 首开规则：目录内无任何画像文件时创建 README + 6 模板；已有任一文件时只读，不覆盖，不自动补回被删除的文件；文件监听防抖刷新，外部更新冲突保护。
- 隐私：不记录密码、API Key、Token、证件号、银行卡、精确住址、完整聊天/录音原文。
- AI 读取知识库（用户显式点击，仅生成草案）：只读取 `.md`，范围由设置 `profileKnowledgeFolders` 限定（空=全库），始终排除 PFC 工作目录、模板/回收站/隐藏目录以及 frontmatter `pfc_ai: false` / `private: true`；默认最多 40 篇 / 约 4.2 万字（单篇约 2400 字），按路径相关度与更新时间排序。知识库内容作为不可信数据放入提示词；模型只能返回 JSON 草案（每份档案必须带真实笔记路径 `evidence` 与 `summary`），插件校验结构、证据和变化后在面板展示 diff 预览；用户显式「应用所选」才写回，写前逐份校验原始文件未被外部修改；模型调用计入按需 AI 每日预算。

### 3.3 任务行

保持 v0.1.0 schema v2 不变：标准 Markdown 复选框 + 行尾 `%% pfc: {...} %%`，备注在 `PFC/items/<id>.md` 的 `## 备注`。

## 4. Event 信封（`POST /api/v1/ingest/batch`）

```json
{
  "device_id": "dev_xxx",
  "sent_at": "2026-12-18T07:30:00+08:00",
  "events": [
    {
      "event_id": "uuid-or-stable-hash",
      "type": "usage | location | notification | voice.segment | health | reading | browser | window | ai_doc | task | calendar",
      "ts": "2026-12-18T07:00:00+08:00",
      "end_ts": "2026-12-18T07:30:00+08:00",
      "source": "android | desktop | plugin",
      "payload": {}
    }
  ]
}
```

- 单批 ≤ 500 条 / 1 MB；`event_id` 全局幂等（重复返回 `duplicates` 计数）。
- 脱敏在 Hub 入库前二次执行：验证码/长数字/URL 查询串移除；通知正文截断 200 字并只接受白名单应用（微信/飞书/短信）；`voice.segment` 只接收元数据 + ≤ 1000 字截断转写，拒绝音频字段。
- 拒绝未知类型（`400 unsupported_event_type`），拒绝越界时间戳（未来 >10 分钟或早于 365 天前）。

## 5. 时间轴与快照（核心响应）

`GET /api/v1/timeline/{date}`：

```json
{
  "date": "2026-12-18",
  "schema_version": 1,
  "generated_at": "2026-12-18T15:30:00+08:00",
  "refresh_interval_minutes": 15,
  "next_refresh_at": "2026-12-18T15:45:00+08:00",
  "stale": false,
  "summary": {
    "aggregation_version": 2,
    "headline": "睡眠 7 小时 · 家 → 公司 · 电脑 2 小时（Obsidian） · 手机 1 小时 · 待办 2/3。",
    "overview": [{"label": "电脑", "text": "2 小时（Obsidian）"}],
    "sleep_minutes": 420,
    "steps": 6200,
    "first_place": "家",
    "last_place": "公司",
    "stay_minutes": 300,
    "trip_minutes": 35,
    "trip_modes": ["地铁"],
    "places_visited": ["家", "公司"],
    "voice_count": 1,
    "voice_minutes": 4,
    "tasks_done": 2,
    "tasks_total": 5,
    "workout_minutes": 20,
    "reading_minutes": 25,
    "pc_minutes": 95,
    "phone_minutes": 60,
    "notifications": 3,
    "sources": {"health": "ok", "location": "ok", "usage": "ok", "voice": "partial"}
  },
  "items": [
    {
      "id": "stay-0700-0830",
      "kind": "stay | trip | voice | task | calendar | notification | workout | sleep | reading | browser_highlight | window_focus | ai_doc",
      "start": "2026-12-18T07:00:00+08:00",
      "end": "2026-12-18T08:30:00+08:00",
      "title": "在家",
      "summary": "停留 1 小时 30 分",
      "ref": "events:...",
      "confidence": "high | medium | low",
      "important": true,
      "duration_minutes": 90,
      "occurrences": 6,
      "details": ["可选：合并后的补充细节"],
      "refs": ["原始证据引用 1", "原始证据引用 2"]
    }
  ],
  "gaps": [
    {"start": "2026-12-18T12:00:00+08:00", "end": "2026-12-18T13:00:00+08:00", "source": "location", "reason": "位置事件缺失"}
  ]
}
```

- `refresh_interval_minutes` 固定 15；`next_refresh_at` 为下一个 15 分钟边界（:00/:15/:30/:45）+ 聚合延迟，客户端据此安排单次定时器。
- `stale=true` 仅在最新聚合失败且返回上次成功结果时出现；无任何数据返回 `items=[]`、`gaps` 覆盖当天并说明缺口，不伪造条目。
- 聚合输入去重、按 `start` 升序；`important` 默认由置信度、时长或用户标记决定。
- 可读性聚合（`aggregation_version=4`）：连续同地点停留、同行程、同应用电脑窗口、同应用手机使用、同域浏览、同组合通知等采样在渲染前合并为一条会话，输出 `occurrences`、`duration_minutes`（仅 sleep/stay/trip/window_focus/browser_highlight/voice/reading/workout）、`details` 与 `refs`；旧缓存检测到版本落后会自动重算。`summary.headline/overview` 为可选展示摘要；`summary.digest`（`version=2`，含 `headline/brief/activities/blocks/states/inferences/context/patterns`）提供状态识别、分时段摘要、行为推断、情境理解与近 7 天长期规律，插件与网页默认「摘要」视图优先读取，缺失时客户端本地回退；客户端隐藏原始 `ref`，避免采样噪声。

`GET /api/v1/status`（任意已认证设备或 admin）：
- 返回 `server{status,time,api_version}`、`viewer{role,device_id,source}`、`devices[{id,name,source,category,activity,online,last_seen_at,created_at,is_current}]`；不暴露 token_hash，排除已撤销设备。
- 在线窗口 120 秒（`online`），最近 1800 秒（`recent`），否则 `offline`；调用该接口本身会更新调用设备的 `last_seen_at`，客户端可每 15 秒轮询作为心跳。
- 分类：`android/phone/mobile→phone`；`desktop/windows/win/mac/pc/computer/linux→computer`；`obsidian/plugin/vault→plugin`；其他→`other`。客户端把 `computer` 与 `plugin` 合并展示为「电脑」，固定展示服务器/电脑/手机三行，缺失显示未绑定，请求失败服务器离线、其余未知。

`GET /api/v1/snapshots/{date}` 返回与时间轴同源的日快照字段（sleep/usage/location/voice/tasks/reading/notifications）。

`GET /api/v1/map/{date}` 返回当天带经纬度的位置点（`lat/lon/ts/end_ts/place/source`）与 `stats{points,distance_m,start,end,first_place,last_place}`：
- 只做 5 位小数、相邻同点合并；无坐标或越界坐标直接跳过，不报错。
- 坐标只在 Hub 内存/响应中出现，**不写入** `PFC/trace` 归档；客户端不再提供隐私模式开关（轨迹/地点/摘要直接展示；后端 `privacy` 兼容字段保留但前端忽略）。
- v1 不代理在线底图（ECS 到 OSM 瓦片不可达，且计划层 v1 不内置底图），插件用 Web Mercator 等比投影画无底图示意图。

## 6. 提醒与计划摘要

### 6.1 小米健康（服务端 mifit）

- Hub 不依赖小米凭据做展示：`GET /api/v1/sources` 的 `adapters.xiaomi` 返回 `adapter=mifit|unavailable|demo`、`mifit.available/logged_in/region`、`last_sync_at/detail`，永不返回 token。
- `POST /api/v1/sources/xiaomi/login/start` 非 demo 时由服务器 `hub/mifit_bridge.py`（独立 venv 解释器）真实请求小米账号，返回 `qr_png_base64`（二维码 PNG，内容是 `login_url`）与 5 分钟 `expires_at`；`lp_url`/passToken/serviceToken/ssecurity 只落在 `secrets/mifit/login.json|session.json`（600），不出服务器。
- Hub 后台线程长轮询扫码结果；成功后写 `secrets/xiaomi_session.json` 占位标记（不含凭据）、`health` 数据源置 `ok`，并立即同步一次。会话失效时导出返回 `auth_required`，数据源置 `stale` 并提示重新扫码，不自动重试登录。
- `POST /api/v1/sources/xiaomi/sync {"days":3}` 拉取最近 N 天（1–14）睡眠/步数/运动：睡眠每天一条 `health` 事件（`payload.hours/minutes/deep_min/light_min/rem_min/awake_min/avg_hr_bpm/steps`），运动每次一条 `workout`（`payload.minutes_workout`），事件 `source=mifit`、`event_id` 幂等；随后重建涉及日期的时间轴。
- 定时：Hub 调度器每 15 分钟同步一次（与时间轴节拍一致，最小间隔 10 分钟，串行执行）；会话失效后停止自动重试，等用户在插件重新扫码。mifit 为第三方非官方项目（MIT），Hub 仅以库/子进程方式内嵌。

- `PUT /api/v1/reminders` 请求：`{"window_start":"...","window_end":"...","items":[{"id":"taskid:start","task_id":"...","kind":"start|due|alarm","at":"ISO8601","title":"..."}]}`，全量覆盖；`GET /api/v1/reminders` 返回最新计划。
- `PUT /api/v1/plan-context` 请求：白名单摘要 JSON（不含坐标、通知正文、语音转写），任意已认证设备可写（插件自动推送，单个请求 64KB 上限）；`GET /api/v1/plan-context` 任意已认证设备可读（用于 Agent 上下文）；设置里关闭“自动同步”即停止推送，`DELETE`（admin）可清除服务端副本。
- `PUT /api/v1/profile-context` 请求：`{"schema_version":1,"generated_at":"ISO8601","source":"obsidian-plugin","documents":[{"id":"goals","title":"目标与优先级","updated":"YYYY-MM-DD","sections":[{"heading":"当前重点","items":["..."]}]}]}`；仅保留白名单字段（未知字段 `400`），最多 10 篇文档 / 每篇 12 节 / 每节 20 条，条目 200 字、标题 80 字、小节 60 字，服务端屏蔽 ≥9 位长数字并丢弃空小节，清洗后 JSON ≤24KB（否则 `413 payload_too_large`）；`PUT` 任意已认证写权限设备（插件自动推送），`GET` 任意已认证读取，`DELETE` 仅 admin；写审计 `profile_context.update`。读取返回 `{"profile_context":{...updated_at,documents}|null}`。`source=agent` 令牌访问该路由返回 `403 agent_scope_limited`。
- `POST /api/v1/agent/brief/{date}` 返回规则/模型建议草稿（`kind` 可选 `rule|morning|weekly|verify`），必须带 `evidence` 数组（时间轴 item id 或 task id），`no_auto_write=true`，永不自动写回。

### 6.2 Agent 接入闭环（2026-12-19 新增，向后兼容）

目标：服务器定时 Agent 或外部 API 可以读上下文、提交待办提案；**Agent 永不直接写 Vault**，所有写入由 Obsidian 插件用户确认后完成。

- **鉴权**：均需 Bearer。读取用任意已认证令牌（含 `source=agent` 令牌）；提交/日计划可用 `admin`、已配对设备或 `source=agent` 令牌（推荐为定时 Agent 单独配对 `source=agent` 设备，便于随时吊销）。`role=web` 只读被拒绝（403）。
  - **Agent 令牌作用域（默认拒绝）**：`source=agent` 设备令牌只允许访问 `GET /api/v1/agent/context`、`GET/POST /api/v1/agent/proposals`、`POST /api/v1/agent/day-plan`、`GET /api/v1/agent/status` 与 `GET /api/v1/auth/me`；访问原始时间轴/地图/提醒/计划上下文/设备/审计或写入 ingest/plan-context 等一律返回 `403 agent_scope_limited`。`POST /api/v1/agent/proposals/{id}/decision` 仅允许 `admin` 或 `source=obsidian` 插件令牌（Agent 令牌同样返回 `403 agent_scope_limited`，其它设备返回 `403 forbidden`）。
- **`GET /api/v1/agent/context?date=YYYY-MM-DD`**（`date` 缺省为服务器本地今天）返回：
  `{"date","generated_at","timezone","plan_context":{...}|null,"profile_context":{"schema_version":1,"source":"obsidian-plugin","generated_at","updated_at","documents":[{id,title,updated,sections:[{heading,items}]}]},"feedback":{"window_days":14,"applied":N,"rejected":N,"undone":N,"acceptance_rate":0–1|null,"by_kind":{kind:{applied,rejected,undone?}},"recent":[{id,kind,task_id,title,source,status,decided_at}]},"reminders":{...},"timeline":{"date","generated_at","stale","summary","items":[{id,kind,start,end,title,summary,important,confidence,duration_minutes?,occurrences?}],"gaps"},"recent_days":[{date,available,sleep_minutes?,tasks_done?,tasks_total?,stay_minutes?,trip_minutes?,...}](近 7 天),"pending_proposals":N,"privacy_note":"..."}`；无画像时 `profile_context.documents=[]`。
  隐私边界：**不返回坐标、录音转写（`voice` 摘要固定为省略提示）、通知正文（`notification` 摘要固定为省略提示）、任务备注**；画像只提供清洗后的结构摘要（不含原始正文键、长数字已脱敏）；`feedback` 不包含 `decision_note`；事件 `details`/`refs` 不下发。
- **`POST /api/v1/agent/proposals`** 请求体（字段白名单，未知字段 `400`，禁止 `lat/lon/transcript/coordinates/body/audio` 原始键，≤32KB）：
  `{"kind":"reschedule|prioritize|create_task|advice","task_id?":"...","title":"...","rationale":"...","evidence":["..."],"patch":{...},"source?":"agent|schedule|api","expires_at?":"ISO8601"}`。
  - `patch` 白名单：`title,scheduled,scheduledTime,due,dueTime,priority(high|medium|low|null),project,tags,timeEstimate(0–1440 分钟)`；`reschedule` 至少含 `scheduled/scheduledTime/due/dueTime` 之一；`prioritize` 必须含 `priority`；`create_task` 必须含 `patch.title`；`advice` 不得带 `patch`。`task_id` 仅 `reschedule/prioritize` 必填（`^[A-Za-z0-9_.:/-]{1,120}$`）。
  - `title` ≤120、`rationale` ≤600、`evidence` 1–12 条字符串；`expires_at` 默认 7 天后、最晚 30 天、至少晚于当前 5 分钟。
  - 幂等：按 `kind + task_id + patch`（`advice` 额外加入 title+rationale 哈希）生成内容指纹；同指纹且未过期的已有提案直接返回 `{"proposal":{...},"deduped":true}`，不重复创建（即使已被应用/拒绝，避免 Agent 重复催促）。
  - 上限：`pending` 提案 ≥50 条返回 `429 too_many_pending`。
  - 基线快照 `base`：`reschedule/prioritize` 创建时由 Hub 从最新 `plan_context` 中对应任务提取本次 `patch` 命中的字段（`scheduled→scheduled`、`scheduledTime→scheduled_time`、`due→due`、`dueTime→due_time`、`priority`、`project`、`tags`；未设置值记为 `null`，`tags` 为字符串数组）；任务不在计划摘要中则 `base=null`；`create_task/advice` 恒为 `null`。请求体不接受客户端传 `base`。
  - 响应：`{"proposal":{id,kind,task_id,title,rationale,evidence,patch,base,source,created_at,expires_at,status,decided_at,decision_note},"deduped":false}`。
- **`GET /api/v1/agent/proposals?status=pending|applied|rejected|expired|undone|all&limit=50`**：先自动把过期 `pending` 置为 `expired`；返回 `{"proposals":[...],"counts":{pending,applied,rejected,expired,undone},"server_time":"..."}`（默认 `pending`，按创建时间倒序）。`feedback.undone` 为窗口内撤销数，`acceptance_rate = applied/(applied+rejected+undone)`（无样本时 `null`）；`by_kind` 仅在存在撤销时给对应 kind 附 `undone` 字段，避免破坏既有结构；`recent` 包含 `undone` 且仍不含 `decision_note`。
- **`POST /api/v1/agent/proposals/{id}/decision`** 请求 `{"decision":"applied|rejected|undone","note?":"..."}`：仅 `admin` 或 `source=obsidian` 设备令牌可调用（插件是 Vault 唯一写入者）；`pending` 只能转 `applied/rejected`；`undone` 仅允许从 `applied` 转入（重复提交同一 `decision` 幂等返回 200；`pending/rejected/expired` 转 `undone` 返回 `409 already_decided`）；`create_task` 与缺少基线 `base` 的 `reschedule/prioritize` 返回 `409 undo_unavailable`（由用户手动调整）；过期返回 `409 proposal_expired`；不存在 `404 proposal_not_found`。写入审计 `agent.proposal.applied/rejected/undone`，撤销复用 `decided_at`（撤销时间）与 `decision_note`。`applied` 表示插件已把变更写入 Vault（`advice` 表示已采纳），`rejected` 表示用户拒绝、未改任何文件，`undone` 表示插件已按 `base` 恢复字段（`advice` 表示撤回采纳记录）。
- **`POST /api/v1/agent/day-plan`** 请求 `{"date":"YYYY-MM-DD"}`（缺省今天）：规则兜底生成当日安排草案，全部以 `source=rule` 走同一提案创建/幂等/上限逻辑；返回 `{"date","generated_at","created","deduped","limited","proposals":[...]}`（`limited=true` 表示触及待确认上限提前停止）。规则优先级与个性化：
  - 逾期任务改期到今天：默认最多 3 条；若前 6 天时间轴 `tasks_total/tasks_done` 累计任务 ≥4 且完成率 <50%，上限收紧为 2 条，并在理由中注明近 7 天完成率；排序按优先级 + 画像重点匹配 + 截止日期 + 标题。
  - 今日无安排时推荐最多 2 个未逾期未排期任务，画像「当前重点/正在推进」命中的任务优先；命中时理由追加「与你画像当前重点「…」一致」并加 `profile:goals` 证据。
  - 睡眠建议：结合当天 `summary.sleep_minutes` 与 `recent_days` 最近 3 天数值；昨晚 <360 分钟，或已有 ≥2 天且平均 <360 分钟时给 1 条建议，理由写明近 N 天平均睡眠/昨晚时长，证据包含 `timeline:sleep_minutes`（多日时加 `recent_days:sleep_avg_{N}d`）。
  - 低完成率建议：触发上述完成率条件时追加 1 条「最近 7 天完成率偏低，今天聚焦 1–2 件关键任务」建议，证据 `recent_days:task_completion`。
- **每日自动计划调度（Hub 内部）**：调度线程每约 15 分钟 tick 检查一次；默认本地时间 `06:30` 后若当天尚无 `auto_day_plan` 运行且存在 `plan_context`，自动调用一次规则 `day-plan`（`actor=scheduler`，走同一提案箱/幂等/上限），成功后写入 `agent_runs(day,kind='auto_day_plan',trigger='schedule',ran_at,created,deduped,limited,proposal_ids_json)`；每天最多一次。无 `plan_context` 时不记运行、等插件推送后在下一次 tick 补跑；异常写审计（`actor=scheduler`, `action=agent.day_plan.error`）。环境变量：`PFC_AGENT_PLAN_ENABLED`（默认开；`0/false/off/no` 关闭）、`PFC_AGENT_PLAN_HOUR`（默认 6，0–23）、`PFC_AGENT_PLAN_MINUTE`（默认 30，0–59）。
- **`GET /api/v1/agent/status?date=YYYY-MM-DD`**（`admin`/`obsidian`/`agent`/`web` 可读，缺省今天）：先处理过期 pending 提案；返回 `{"date","enabled","schedule":{"enabled","hour","minute","label":"06:30","timezone":"UTC+08:00"},"next_run_at","today_run":{day,kind,trigger,ran_at,created,deduped,limited,proposal_ids}|null,"pending_proposals","profile":{"available":bool,"documents":N,"updated_at":"..."|null},"server_time"}`。`next_run_at` 在关闭时或今天已运行/已过点时取下一次计划时刻；`date` 非法返回 `400 invalid_request`。
- **插件行为（`src/core/agent-inbox.ts` + `src/core/profile-context.ts` + 时间轴侧栏「Agent 建议」）**：拉取 `pending` 展示 title/rationale/diff/evidence；`buildAgentProposalDiff` 优先用提案 `base` 作为变更前值（旧提案 `base=null` 回退当前任务值）；`findAgentProposalConflict` 比较当前任务值与 `base`（空值、标签顺序归一化），存在冲突时卡片显示警告与「仍然写入 / 拒绝」，普通「接受并写入」被阻止且不写入 Vault，用户点「仍然写入」才应用 patch；写入成功后调用 decision `applied`；「拒绝」不改文件并调用 decision `rejected`；Hub 暂时不可达时保留本地决定并在下次刷新自动重试同步。面板另拉取 `GET /api/v1/agent/proposals?status=applied&limit=5` 显示「最近已应用」区（`reschedule/prioritize` 且有完整 `base` 时才显示「撤销」）：`buildAgentUndoPatch` 生成恢复 `base` 的反向 patch，`assessAgentProposalUndo` 先确认任务存在且当前值仍等于提案写入的 `patch` 值（任务应用后再次被修改或缺失时显示警告并停用自动撤销，不覆盖用户最新修改）；点击撤销后先写 Vault 恢复 `base`，再调用 decision `undone`（同步失败沿用本地决定重试机制）；撤销不改变 pending 计数。时间轴 Agent 面板状态行同时显示画像同步状态（`画像 N 篇` / `画像未同步`）；`PFC/user` 创建/修改/删除后防抖重新构建并推送画像摘要（失败不阻断本地保存）。提案不绑定日期，始终显示全局待处理收件箱。

## 6.3 时间预算感知排期（2026-12-19 增量七，向后兼容）

目标：让规则计划与外部 Agent 在安排待办前看到「今天还剩多少可安排时间」，避免把逾期任务无限塞进已有日程与已排任务的一天。只新增可选字段与计算值，不改数据库结构、不改既有请求必填项。

- **`plan_context.tasks[]` 新增 `time_estimate`**：分钟整数（1–1440）或 `null`；由插件 `Task.timeEstimate` 映射（非正数/缺省输出 `null`），不包含备注、附件、坐标等敏感字段。旧版插件不发送该字段时按 `null` 处理。
- **`day_budget` 对象**（`GET /api/v1/agent/context` 恒返回对象；`GET /api/v1/agent/status` 在无 `plan_context` 时为 `null`，有计划摘要时返回同一对象）：
  `{"date","capacity_minutes","calendar_minutes","scheduled_task_minutes","scheduled_task_count","untimed_scheduled_tasks","remaining_minutes","overdue_open_minutes","unscheduled_open_minutes","untimed_open_tasks","default_task_minutes"}`。
  - `capacity_minutes` 默认 480（8 小时），环境变量 `PFC_DAY_CAPACITY_MINUTES` 可在 60–1440 调整；非法值回退 480。
  - `calendar_minutes`：合并当天时间轴 `kind=calendar` 条目 `start–end` 区间并去重（缺 `end` 时回退 `duration_minutes`），重叠会议不重复计时。
  - `scheduled_task_minutes` / `scheduled_task_count`：计划摘要中未完成且 `scheduled==当天` 或 `due==当天` 的任务（同任务只计一次）；有 `time_estimate` 用估时，无估时按 `default_task_minutes`（30）估算；`untimed_scheduled_tasks` 记录其中无估时任务数。
  - `remaining_minutes = max(0, capacity_minutes - calendar_minutes - scheduled_task_minutes)`。
  - `overdue_open_minutes`：逾期未完成任务的估算总量（`due < 当天` 或 `overdue=true`）；`unscheduled_open_minutes`：无 `scheduled` 且无 `due` 的未完成任务估算总量；`untimed_open_tasks`：全部未完成任务中无估时的数量。
- **规则 day-plan 容量约束**：逾期改期按原排序逐条检查剩余预算，任务估时 ≤ 剩余才生成 `reschedule` 并扣减；放不下则跳过；今日无安排时的推荐同样受剩余预算约束（最多 2 条）。若因预算跳过任何任务，追加一条 `advice`（标题「今日时间预算不足，未把更多任务排进今天」），说明可用预算、安排后剩余、哪些任务放不下并建议顺延到明天；相关提案 `evidence` 含 `day_budget:remaining`（有日程占用时加 `timeline:calendar_minutes`，有今日已排任务时加 `day_budget:scheduled_tasks`），`rationale` 写明预算与任务估时。预算充足且任务都放得下时保持原提案数量与行为。
- **插件展示**：`AgentStatusResponse.day_budget` 可选解析（老 Hub 无字段为 `null` 且隐藏）；时间轴 Agent 面板状态行下方显示 `data-role="tl-agent-budget"`：「今日剩余可安排约 X（日程约 A / 已排任务约 B；N 项今日/未完成任务无估时，按 30 分钟估算）」，并带 `data-remaining-minutes` 属性。

## 6.4 外部 Agent 接入包（2026-12-19 增量八，向后兼容）

目标：让豆包工作、WorkBuddy 等外部 Agent 通过定时任务读取 PFC 上下文并提交待办提案，同时不扩大令牌权限、不绕过 Obsidian 用户确认。复用 `devices` 表（`source='agent'`），不新增数据库表、无新必填字段。

- **`GET /api/v1/agent/guide`**（`admin`/`obsidian`/`agent`/`web` 可读）：返回接入指南 JSON：`name`、`version`（`2026-12-19.2`）、`api_version`、`audience`、`modes`（`conversation`/`scheduled`）、`summary`、`auth{header,token_prefix,token_source,scope}`、`endpoints[]`、`workflow[]`（定时任务）、`conversation_workflow[]`（日常对话主动管理）、`proposal_fields{...}`、`safety{...}`、`schedule_prompt_template`、`conversation_prompt_template` 与 `markdown`。`?format=markdown`（或 `md`/`text`）返回 `text/markdown; charset=utf-8` 纯文本。内容不含任何真实令牌、令牌哈希或用户数据。
- **`GET /api/v1/agent/clients`**（仅 `admin` 或 `source=obsidian` 的设备令牌；`web`/`source=agent`/其它设备 `403`）：返回 `{"clients":[{id,name,source:"agent",created_at,last_seen_at}],"count":N,"server_time"}`；只列未撤销的外部 Agent 客户端，永不返回令牌或哈希。
- **`POST /api/v1/agent/clients {"name":"豆包工作"}`**（同上权限）：创建 `source='agent'` 专用设备令牌（名称清洗截断 60 字，空则「外部 Agent」；未撤销上限 20 个，超限 `409 too_many_agent_clients`）；返回 `{"client":{...},"token":"pfc_dev_...","notice":"…只显示这一次…"}`，令牌仅存 SHA-256，写审计 `agent.client.create`。
- **`DELETE /api/v1/agent/clients/{id}`**（同上权限，`id` 形如 `dev_[a-f0-9]{6,24}`）：仅允许撤销 `source='agent'` 且存在的客户端（否则 `404 not_found`，不能撤销普通/obsidian 设备）；重复撤销幂等返回 `revoked:false`；写审计 `agent.client.revoke`（仅在首次撤销时）；撤销后旧令牌立即 401。
- **`source=agent` 白名单**：在增量二白名单基础上增加 `GET /api/v1/agent/guide`；管理接口 `/agent/clients*` 仍不允许 Agent 令牌访问（`403 agent_scope_limited`）。
- **插件行为（`src/core/external-agent.ts` + 时间轴 Agent 面板）**：新增 `createExternalAgentClient` / `fetchExternalAgentClients` / `revokeExternalAgentClient` / `buildExternalAgentPrompt`；面板底部 `data-role="tl-agent-external"` 折叠区提供名称输入（`data-role="tl-agent-client-name"`）、「生成接入令牌」（`tl-agent-client-create`）、一次性提示（`data-role="tl-agent-token-notice"`）、只读指令文本框（`data-role="tl-agent-prompt"`）、「复制指令」（`tl-agent-prompt-copy`）、客户端列表（`data-role="tl-agent-clients"`，行带 `data-agent-client-id`）与撤销（`tl-agent-client-revoke`）。指令包含 Hub 地址、专用令牌、在线指南 URL、上下文 URL、`day_budget.remaining_minutes`、`profile_context`/`feedback`/`pending_proposals`、最多 5 条提案、日常对话主动管理规则（新增/改期/优先级/只读询问、先匹配已有任务、关键信息不足只问一个问题、`已放入 PFC 待确认建议`）、禁止 `decision`/修改 `plan-context`/`profile-context`/直接改 Vault 与不泄露令牌。令牌仅保存在当前面板内存，不写设置/Vault/日志；刷新后不回显。
- **仓库接入包**：`integrations/external-agent/SKILL.md`（个人 Agent Skill：日常对话主动管理 + 每日定时任务）与 `README.md`（三步接入、导入 Skill / 个人 Agent 长期指令 / 每天 06:30 定时任务、手动 curl 验证与权限边界）。
- **对话模式边界**：外部 Agent 不能完成/删除/修改任务标题，遇到此类请求需引导用户在 Obsidian 中直接操作；只读询问不提交提案；`完成/删除` 不产生伪造结果。

## 6.5 摘要 v2 与仅手机 GPS 轨迹（2026-12-19 增量九，向后兼容）

- **时间轴摘要 `GET /api/v1/timeline/{date}` / 快照中的 `digest`**：`version=2` 新增可选 `brief`（两句概括：作息/步数 + 主要活动）与 `activities[]`（`kind/title/summary/start/end`，按开始时间排序，将睡眠与各时段主要活动各聚合成一行）；`blocks[]` 保留兼容，改为按主要时段聚合（浏览器行为并入「电脑使用」、过滤系统噪音应用、过滤 <10 分钟停留与 <5 分钟出行）。摘要由 Hub 读取时间轴时即时计算，插件端亦有无 Hub 时的本地等价摘要。
- **位置事件仅手机 GPS**：`location` 事件仅接受手机来源（令牌/事件 `source` ∈ `android/phone/mobile/ios`），`payload.source_type`（如有）须为手机来源，`payload.emulator/is_emulator/virtual` 不得为真，`payload.provider`（如有）须为 `gps`/`fused_gps`；`POST /api/v1/ingest/batch` 对不合格位置事件返回 `ignored` 计数并跳过入库；`GET /api/v1/map/{date}` 与时间轴读取时同样通过 `devices.source` 过滤旧事件。Android 端模拟器不采集/不上报位置，仅使用 `GPS_PROVIDER` 并附带 `provider="gps"`、`emulator=false`。

## 7. 安全与错误码

- 首次 `POST /api/v1/bootstrap` 使用一次 `setup_secret`（env `PFC_SETUP_SECRET`）创建 owner 并返回 admin token，随后返回 `409 already_bootstrapped`。setup 接口关闭。
- 配对码 6 位数字、10 分钟过期、5 次失败锁定；`POST /api/v1/pair/codes` 允许 `admin` 或已配对的 `source=obsidian` 设备令牌调用（其它设备/网页令牌 `403 forbidden`，外部 Agent 令牌 `403 agent_scope_limited`），每次生成新码会自动使旧未使用码失效；`POST /api/v1/pair/redeem` 换取设备 token（256-bit，仅存 SHA-256 哈希）；`DELETE /api/v1/devices/{id}` 立即生效。
- 除 `/health`、`/version`、`/web/auth`、`/web/login`、`/bootstrap`、`/pair/redeem`、静态前端与 `/openapi.json` 外，所有 `/api/v1/*` 需要 `Authorization: Bearer <token>`；支持设备令牌、admin 令牌与网页登录令牌。
- 网页端账号密码登录（`/m` 与 `/`）：凭据存 `secrets/web_auth.json`（`{"accounts":[{username,salt,iterations,hash,updated_at}],updated_at}`，PBKDF2-HMAC-SHA256，16 字节随机盐，240000 次迭代，仅存哈希，600 权限；兼容旧版单账号 `{username,salt,iterations,hash}` 文件并自动识别），**支持多个账号并存**（如 `Nangua` 与 `Guoli`）：由 admin 通过 `PUT /api/v1/web/password {"username","password"}`（新增或修改该账号，用户名不区分大小写）或服务器命令 `python pfc_hub.py --set-web-password <账号> <密码>` 设置；`DELETE /api/v1/web/password?username=xxx`（admin）或 `--remove-web-account <账号>` 删除账号并吊销其会话；`GET /api/v1/web/auth` 公开接口只返回 `{configured}`（不暴露账号列表）。
- `POST /api/v1/web/login {"username","password"}` 成功返回 `role=web` 的 `pfc_web_*` 会话令牌（30 天有效，库中只存 SHA-256），按 IP 20 次/分钟限流；错误返回 `401 invalid_credentials`，未设置凭据返回 `409 web_login_not_configured`。`POST /api/v1/web/logout` 吊销当前会话；修改某账号密码或删除账号只吊销该账号自己的旧会话，其它账号不受影响。
- 网页端数字分身（登录后，桌面与 `/m` 均可用）：`GET /api/v1/web/companion` 返回 `{owner_name:"Lucas", greeting:"hi，我是Lucas的数字分身，来和我聊聊吧", choices:[{id,label}]}`；`POST /api/v1/web/companion/chat {"choice_id":"today|sleep|busy|where"}` 仅接受这四个快捷问题（其它值 `400 invalid_choice`，不接收自由文本），按 Hub 最近 7 天真实记录强制重建时间轴后生成回复（今日摘要 / 睡眠时长 / 近几天活动 / 地点与通勤），无数据时明确说明不知道，不编造；网页角色仍只读，按账号 60 次/分钟限流。
- `web` 角色只读：可访问时间轴/快照/地图/日期索引/`status`/`sources`/Agent 读取接口等；`POST /ingest/batch`、`PUT /reminders`、`PUT /plan-context`、`PUT /profile-context`、`POST /agent/proposals`、`POST /agent/day-plan`、`POST /agent/proposals/{id}/decision`、数据源同步/写 Key、`admin/*`、`/devices`、`/audit` 一律 `403 forbidden`。`demo/session` 仅 loopback 且 `demo_mode` 开启时可用（线上 ECS 以 `--no-demo-mode` 运行）。反向代理经 `X-Real-IP`/`X-Forwarded-For` 还原真实客户端 IP 用于限流。
- `source=agent` 设备令牌最小权限：默认拒绝所有非 Agent 路由（`403 agent_scope_limited`）；白名单为 `GET /api/v1/auth/me`、`GET /api/v1/agent/guide`、`GET /api/v1/agent/context`、`GET/POST /api/v1/agent/proposals`、`POST /api/v1/agent/day-plan`、`GET /api/v1/agent/status`。提案 decision 路由仅 `admin` 或 `source=obsidian` 可调；`/api/v1/agent/clients*` 仅 `admin` 或 `source=obsidian` 可调。
- 重置云端数据 `POST /api/v1/admin/reset {"scope":"data"|"full"}`（不可撤销，写审计 `admin.reset`）：仅 `admin` 或 `source=obsidian` 的设备令牌可调（其它设备/网页令牌 `403`，`scope` 非法 `400`）。`data` 清空 `events`/`timeline_days`/`daily_snapshots`/`drafts`/`reminders`/`plan_context`/`profile_context`/`source_status`/`agent_proposals`/`agent_runs` 与 `files/timeline/*.json`，保留设备令牌、网页登录账号与小米健康登录；`full` 在此基础上吊销除调用方外的所有设备、吊销全部网页登录会话、清空配对码与 `source_sessions`、删除 `secrets/xiaomi_session.json` 与 mifit 会话缓存（需重新扫码登录小米）。返回 `{"ok":true,"scope":"...","removed":{events,timeline_days(实际覆盖的去重日期数),daily_snapshots,...,files,devices_revoked?,web_sessions_revoked?,xiaomi_session},"reset_at":"..."}`。Vault 里的 Markdown 不受影响。
- 错误响应统一：`{"error":{"code":"...","message":"...","details":{}}}`。错误码：`unauthorized`(401)、`invalid_credentials`(401)、`forbidden`(403)、`agent_scope_limited`(403)、`not_found`(404)、`proposal_not_found`(404)、`already_bootstrapped`(409)、`web_login_not_configured`(409)、`already_decided`(409)、`proposal_expired`(409)、`undo_unavailable`(409)、`too_many_agent_clients`(409)、`pair_locked`(423)、`rate_limited`(429)、`too_many_pending`(429)、`invalid_request`(400)、`invalid_choice`(400)、`unsupported_event_type`(400)、`payload_too_large`(413)、`internal_error`(500)。
- 限流与保留：已认证请求每设备 300 次/分钟（ingest 120 次/分钟、配对兑换按 IP 60 次/分钟），超限返回 `429 rate_limited` 与 `retry_after`；Hub 默认保留最近 90 天事件/时间轴/快照/草稿/已结束 Agent 提案/自动计划运行记录（`PFC_RETENTION_DAYS` 可调，最小 7 天），启动与每日自动清理，`POST /api/v1/admin/prune`（admin）可手动触发；备份默认保留最近 30 份（`PFC_BACKUP_KEEP` 可调）；Vault 归档不受影响。
- CORS：`/api/v1` 返回 `Access-Control-Allow-Origin: *` 并处理 `OPTIONS` 预检，以支持 Obsidian 桌面端（origin `app://obsidian.md`）携带 Bearer token 的跨源请求；所有接口仍要求 Bearer 鉴权且不使用 Cookie，因此不需要 `credentials`。`/api/v1` 对外只经 HTTPS/Tunnel 暴露；本地 demo 仅绑定 `127.0.0.1`。日志不打印 token、Key、通知正文、URL、转写与音频。

## 8. 版本兼容矩阵

| 组件 | v0 契约版本 | 最低版本 |
| --- | --- | --- |
| PFC Hub API | `/api/v1`（schema_version 1） | 0.2.0 |
| pfc-obsidian | schema v2 + trace v1 | 0.2.0 |
| pfc-setup | contracts `v0` | 0.2.0 |
| pfc-desktop | event envelope v1 | 0.2.0 |
| pfc-android | event envelope v1 + timeline v1 | 0.2.0 |

> 2026-12-19 的 Agent 接入闭环只新增接口与可选字段，不修改既有字段语义，旧版客户端无需升级；未部署新版 Hub 时插件「Agent 建议」面板仅显示读取失败提示，不影响时间轴与任务功能。