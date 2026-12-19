# pfc-obsidian（外置前额叶 PFC）

> **PFC v0.2.0**：Obsidian 插件、Windows 桌面程序、Android APK 与 PFC Hub 统一为 **0.2.0**。任务、项目、标签、用户画像与时间轴归档全部是 Vault 内的 Markdown；Obsidian 插件是唯一写入者，Hub 为可选增强，AI 默认关闭，Agent 只能提交提案、必须由你确认后才落盘。

## 我是新用户，从哪里开始？

**先看 [`QUICKSTART.md`](QUICKSTART.md)** —— 按“本地待办 → 连接 Hub/配对电脑手机 → 外部 Agent”三步从零开始，不需要先读下面的开发文档。

| 我只想… | 最短路径 |
| --- | --- |
| 在 Obsidian 里用待办、规划表、日程、关于我 | 下载 `release/pfc-obsidian-0.2.0.zip` 解压到 `<Vault>/.obsidian/plugins/`，在 Obsidian 设置 → 第三方插件启用 **外置前额叶（PFC）**。**不需要 Hub、Node 或 Token。** |
| 从源码库直接安装插件 | 仓库根目录已含可安装三件套 `main.js`、`manifest.json`、`styles.css`；复制到 `<Vault>/.obsidian/plugins/pfc-obsidian/` 即可。或运行 `python pfc-setup/scripts/pfcctl.py install-plugin --vault "<Vault路径>"`。 |
| 同步 Windows 电脑 / Android 手机、看时间轴、小米健康与微信读书阅读记录 | 先让部署者或 Agent 准备好 Hub 地址与设备 Token；在 Obsidian **设置 → 数据与同步 → 行程时间轴（PFC Hub）** 填好后点 **测试连接**，再点 **生成配对码**，在 `release/PFC-Desktop-0.2.0.exe` 或 `release/PFC-Android-0.2.0.apk` 里输入 6 位码。微信读书阅读记录在同一「数据与同步」页的 **微信读书（可选）** 填入 API Key 并点 **保存并测试 / 立即同步**，之后 Hub 每 60 分钟自动同步近 7 天阅读时长。详见 `QUICKSTART.md` 第 2 节。 |
| 让豆包工作 / WorkBuddy 等外部 Agent 帮我排期待办 | 时间轴 → **Agent 建议 → 外部 Agent 接入** → 生成专用令牌并复制一次性定时任务指令。详见 `QUICKSTART.md` 第 3 节。 |
| 自己部署/维护 Hub 与服务器 | 看 `pfc-setup/SKILL.md`、`hub/README.md`、`acceptance/` 与本文下方历史交付记录。 |

## 快速命令（开发者）

```bash
npm install        # 安装开发依赖（esbuild / typescript / obsidian 类型）
npm run typecheck  # tsc --noEmit 严格类型检查
npm run build      # 类型检查 + esbuild 打包 -> dist/ 三件套 + 根目录 main.js / styles.css
npm run dev        # esbuild watch 模式（内联 sourcemap）
npm test           # 先 build，再运行 node --test "tests/*.test.mjs" 全部测试
npm run verify     # build + 全部测试 + scripts/verify.mjs 产物一致性/无联网检查
npm run deploy     # 把 dist/ 三个产物复制到 Vault 插件目录
npm run acceptance:obsidian  # 真实 Obsidian 桌面端 E2E（自动创建隔离 Vault + 独立用户数据目录；先设 CDP_PORT）
```

`npm run deploy` 默认目标：`D:\0. 我的文件夹\0. 我的知识库\我的Obsidian知识库\.obsidian\plugins\pfc-obsidian`；可用 `PFC_OBSIDIAN_PLUGINS_DIR` 或 `--target <pluginsDir>` 覆盖。**交付约定（用户要求）：以后每次功能/修复完成都必须执行 `npm run deploy` 部署到该插件库并校验三文件 SHA-256 与 `dist/` 一致；不修改 `community-plugins.json`，不覆盖 `PFC/Todo.md` 用户数据。** 部署只复制文件；在 Obsidian「设置 → 第三方插件」中启用/信任一次后，重载/重启 Obsidian 加载新版本。

## 工程结构

```text
pfc-obsidian/
  manifest.json          # id pfc-obsidian / version 0.2.0 / minAppVersion 1.5.0 / isDesktopOnly false
  main.js                # 构建产物：GitHub 克隆后免构建安装（与 dist/main.js 一致）
  QUICKSTART.md          # 新用户零基础上手指南
  versions.json
  package.json
  tsconfig.json
  styles.css             # 构建产物：由 src/styles/*.css 拼接，勿手改
  scripts/
    build.mjs            # 类型检查后 esbuild 打包 + buildStyles() 拼接样式模块 + 复制 manifest
    deploy.mjs           # 复制 dist -> Vault 插件目录
    verify.mjs           # 构建检查：manifest/versions/dist 一致性、无 fs/网络、样式主题约束
    acceptance-obsidian.mjs  # 真实 Obsidian 桌面端 E2E（55 项，输出 acceptance/real-obsidian-result.json 与截图）
    e2e/obsidian-harness.mjs # 隔离 Vault + 独立 user-data-dir 启动真实 Obsidian、CDP 连接、截图与清理
  src/
    styles/              # 样式源模块 01-foundation.css … 08-late-iterations.css（单模块 ≤1750 行）
    main.ts              # 插件生命周期装配：注册视图/命令/ribbon，注入 storage 实现
    core/
      constants.ts       # 稳定 ID：PLUGIN_ID、VIEW_TYPE_TODO、COMMAND_OPEN_TODO
      ports.ts           # VaultFilePort / TaskStorePort / PreferencesPort / PluginServices
      settings.ts        # PfcSettings 默认值（路径/默认项目/添加位置/删除确认/日界线/占位入口开关/快捷键开关）
      settings-host.ts   # 设置页宿主接口（只读设置/更新设置/打开或重载任务文件，纯接口）
      placeholders.ts    # 未开发占位入口稳定命名（commandId/futureViewType）与统一文案
    domain/              # 领域层（纯逻辑，无 Obsidian / 无 IO / 无网络）
      task.ts            # Task 模型、默认值、日期/优先级/标签/标题校验
      task-ops.ts        # 完成/取消、字段修改、增删、上/下移动、一层父子规则
      sp-views.ts        # Today/收件箱/项目/标签/计划/全部分组 + Add Task 短语法 + 日界线
      errors.ts          # TaskValidationError / TaskNotFoundError / TaskConflictError / TaskWriteError
      index.ts           # 领域层公开出口
    storage/
      obsidian-vault-files.ts  # VaultFilePort 的 Obsidian DataAdapter 适配器（含逐级 mkdir）
      markdown-codec.ts        # 任务 Markdown 解析/序列化（保留非任务行、代码围栏、frontmatter）
      task-file-store.ts       # TaskFileStore：加载/重载/增删改/移动/撤销/冲突与写失败保护
      plugin-preferences.ts    # 设置持久化（Obsidian data.json，纯设置无密钥）
      index.ts                 # 存储层公开出口
    ui/
      pfc-todo-view.ts   # SP 对齐的本地 Todo 主视图（视图装配与交互）
      view-types.ts      # 主视图类型与外部依赖接口
      format-helpers.ts  # 日期/时长/标签等纯格式化 helper（无 obsidian 依赖）
      dom-helpers.ts     # DOM 创建/事件/样式纯 helper（无 obsidian 依赖）
      view-helpers.ts    # 视图筛选/排序/派生数据纯 helper
      notes-renderer.ts  # 备注 Markdown 安全渲染（主视图与笔记编辑器共用）
      pfc-setting-tab.ts # 设置页（PluginSettingTab：全部设置字段、打开/重新加载、备份提示）
  tests/                 # node:test：架构/构建/端口/领域/Markdown 存储/sp-views/UI 集成（jsdom）/占位入口/设置与文件监听
                         #         + V010-07：sp-acceptance（核心/分组/容错/端到端回归）、test-vault-uninstall（真实临时 Vault 卸载可读）
                         #         + V010-09：sp-layout（SP 侧栏/顶栏/主区骨架与交互）
                         #         + V010-60：maintainability（主视图拆分/纯 helper/CSS 源模块与产物一致性、备注安全渲染）
  acceptance/            # v0.1.0-sp-acceptance.md、real-obsidian-result.json、current-01…07.png、v0.1.0-release-notes.md、screenshots/
  dist/                  # 构建产物（gitignore）
```

依赖方向：`ui -> core/domain 接口`；`storage/domain -> core 端口`；`main.ts` 负责装配。`src/ui` 禁止 import `fs`、禁止调用 `vault.read/modify/create/adapter`、禁止网络请求（由 `tests/architecture.test.mjs` 强制检查）。

## 任务 Markdown 格式（V010-03）

- 默认文件：`PFC/Todo.md`（路径可设，嵌套目录自动创建）；文件行顺序即任务顺序，子任务紧跟在父任务后并用 2 空格缩进。
- 规范行：

```md
- [ ] 买菜 #生活 ⏳ 2026-12-16 📅 2026-12-18 %% pfc: {"pfc_id":"pfc_...","project":"家","priority":"high","scheduled":"2026-12-16","due":"2026-12-18","tags":["生活"],"created":"2026-12-16T08:00:00.000Z","completedAt":null,"parent":null} %%
  - [ ] 一层子任务 %% pfc: {"pfc_id":"pfc_...","project":null,"priority":null,"scheduled":null,"due":null,"tags":[],"created":"...","completedAt":null,"parent":"<父任务 pfc_id>"} %%
```

- 完成状态只看复选框 `- [ ]` / `- [x]`；完成写 `completedAt`，取消完成清空 `completedAt`；完成父任务不联动子任务（仅一层子任务）。
- 行内 `#标签`、`⏳ 计划`、`📅 截止` 是可读镜像：日期以行内 emoji 为准（缺省回退 JSON），标签以 JSON `tags` 为准（无 JSON 时回退行尾 `#标签`）。
- 非任务行（frontmatter、标题、段落、代码围栏内部、用户手写区）逐字节原样保留；未修改的任务行原样保留。
- 遗留无 `pfc_id` / 无元数据 / 元数据损坏 / 重复 ID 的任务可正常读取；仅在被修改时回填 `pfc_id`、`created` 与完整 JSON 元数据。
- 事务写入：每次修改先比对磁盘内容与上次加载/提交快照，不一致抛 `TaskConflictError`（不静默覆盖）；写入失败或回读不一致抛 `TaskWriteError` 并尽力回滚磁盘、保持内存上一次成功快照。

## v0.1.0 任务映射

| 任务 | 内容 | 状态 |
| --- | --- | --- |
| V010-02 | 工程骨架、构建、测试、样式基座 | 已完成 |
| V010-03 | Markdown 任务存储与领域逻辑（`src/domain`、`src/storage`） | 已完成 |
| V010-04 | SP 对齐 Todo 主视图、Add bar、详情面板、Snackbar、快捷键 | 已完成 |
| V010-05 | 未开发功能占位入口与统一提示 | 已完成 |
| V010-06 | 设置页、文件路径与文件监听 | 已完成 |
| V010-07 | 自动测试、SP 逻辑回归与验收 | 已完成（当时真实验收 61/61、自动测试 69/69） |
| V010-08 | 使用交接与 v0.1.0 发布记录 | 已完成（`acceptance/v0.1.0-release-notes.md`） |
| V010-09 | SP 界面布局与交互复刻（反馈修订：侧栏/顶栏/居中列/底部 Add bar） | 本次完成（真实验收 62/62、自动测试 71/71） |

## 交互说明（V010-04，SP 对齐）

- 视图（V010-09 布局）：左侧栏 `今天`（`From previous days` / `Today` / `Done` 底部折叠带计数）、`收件箱`（隐藏重复组头、数量徽标）、`规划表`（未来日期分组）、`日程`（V010-23 起不再有「习惯」占位入口）；分区 `视图`（含 `全部`）、`项目`（真实项目列表点击筛选，再点返回今天）、`标签`（按领域/属性/主题分组，点击筛选/再点取消）；底部 `搜索`/`回收站`/`设置`（打开插件设置页）。顶栏：范围图标 + 标题/日期 + 标签筛选 chip + 绿色圆形添加按钮（tooltip“添加新任务 [Shift+A]”，V010-23 起只保留这一个添加按钮）与专注/计时/提醒/视图选项。任务列居中 640px、圆角任务行；Add Task bar 为底部悬浮卡片；侧栏可收起（桌面）/移动端抽屉化。日界线默认 04:00。
- Add Task bar：`+` 或 `Shift+A` 打开并聚焦；Enter 连续添加；Esc/点击外部关闭；`Shift+A` 全局只在列表焦点且快捷键启用时生效。
- 短语法：`#标签`、`@today`、`@tomorrow`、`@YYYY-MM-DD`（计划/⏳）、`!YYYY-MM-DD`（截止/📅）；属性按钮（项目/计划/截止/标签/优先级）设值后为带 `×` 的 chip。
- 在 `今天`/`计划` 视图添加且未指定任何日期时，新任务默认计划今天，保证添加后可见、可高亮。
- 详情：点击任务行正文/标题（单击标题延迟 220ms）/详情按钮打开右侧抽屉（移动端全屏）；字段 change 即写回；空标题等校验失败显示错误 Snackbar 并恢复旧值。
- 子任务：仅一层；父任务整块移动；完成父任务不联动子任务；删除父任务级联删除子任务；Snackbar“撤销”按原位置/原顺序/原元数据恢复。
- 快捷键（可在设置关闭）：`Shift+A`、`Enter`（行内编辑）、`D`、`A`、`Backspace`、`K`/`J`、`Ctrl+Shift+ArrowUp/Down`、`Escape`。
- 未开发占位入口（V010-05，**V010-62 起已从界面与命令面板移除**）：侧栏不再显示 `即将推出` 分区、占位按钮或占位弹窗，命令面板不再注册占位命令；旧配置字段 `showPlaceholders` 仅保留兼容读取，不再影响界面。
- 设置页与文件监听（V010-06）：`PluginSettingTab` 对齐 SP 风格，字段：任务文件路径（默认 `PFC/Todo.md`，切换后自动创建嵌套目录/加载或创建文件）、默认项目、添加到顶部/底部、删除前确认、日界线（默认 04:00）、启用插件快捷键；任一字段变更自动保存并立即生效；提供“打开任务文件”“重新加载”“保存设置”按钮与状态反馈；顶部提示首次使用前备份 Vault。监听 Vault `modify/create/delete/rename`：仅对当前任务文件防抖 200ms 刷新（1 秒内生效）；自身写入事件不重绘、不打断 Add bar 输入；外部刷新保留输入草稿与界面状态；任务文件被重命名时设置与存储自动跟随新路径；删除时刷新为空态。
- V010-07 验收：`npm run verify` 覆盖构建检查 + 69 项自动测试；真实 Obsidian 1.15.1 桌面端在隔离测试 Vault 中经 `npm run acceptance:obsidian` 完成 61 项逐项验收（61/61，0 异常/0 控制台错误/0 外部网络），证据与截图见 `acceptance/v0.1.0-sp-acceptance.md`。移动端真机未执行（无可用设备），统一在说明中列为未覆盖项。
- v0.1.0 收尾（V010-08）：使用交接与发布记录见 `acceptance/v0.1.0-release-notes.md`（安装/启用步骤、30 秒自检、SP 子集与不包含项、卸载回滚、阶段 2 升级说明、发布证据）；真实 Vault 已由本人启用 `pfc-obsidian` 且已有 `PFC/Todo.md` 数据未改动。
- V010-09 反馈修订：按 `app.super-productivity.com` 参考截图复刻 SP 布局与交互；`npm run verify` 通过（构建检查 + **71/71** 测试，新增 `tests/sp-layout.test.mjs` 2 项）；真实 Obsidian 1.15.1 隔离测试 Vault 验收 **62/62**（含 0.5b 布局骨架检查；0 异常/0 控制台错误/0 外部网络）；`npm run deploy` 更新真实 Vault（main `b1d7b7ba…` 157265B、manifest `8ff8fb2f…` 338B、styles `311a115f…` 53391B）。v0.1.0 的 **9 项**任务全部完成，下一步进入阶段 0 `P0-01`。

## 扩展补齐（V010-10：拖拽/右键/多选、撤销与回收站、任务模型扩展、搜索/视图定制/Sections）

在保持 v0.1.0 插件 ID / 视图类型 / 命令 / Markdown 兼容格式不变的前提下，本次补齐四项能力（旧任务行与旧元数据**不新增字段、逐字节兼容**；新字段仅在非默认值时写入 JSON 元数据）：

- **交互手感**：
  - 拖拽：任务行可拖拽重排（顶层任务整块移动；子任务仅同父兄弟内移动）；拖到日期分组标题/另一日期分组任务行 → 改期（`scheduled`）；拖到侧栏项目/标签 → 改项目或加标签；拖到项目分组（Sections）标题 → 归组。跨层级排序会被拒绝并提示。
  - 右键快捷菜单：任务行右键 → 今天/明天/日期输入/清除计划、优先级（无/高/中/低）、快捷标签切换、项目选择、分组选择、完成/取消完成、复制任务、打开详情、删除任务。
  - 多选批量：`Ctrl/Cmd+点击` 增删选择、`Shift+点击` 范围选择；出现批量条（已选 N 项）：完成/取消完成/今天/明天/高/中/低/清除优先级/删除/取消选择；批量写回为单次事务单次写盘。
- **撤销与回收站**：
  - 所有任务写操作进入撤销栈（单次写盘 = 一个撤销粒度，最多 50 步）：新增、编辑、完成/取消、改期、排序、拖拽、批量、删除、重复任务生成、最近删除恢复、实体重命名/删除同步；工具栏撤销按钮 / `Ctrl/Cmd+Z`（非输入焦点）或 Snackbar「撤销」（除完成/取消完成外均弹出）触发；写入失败/冲突仍走原有回滚与冲突重载。
  - 删除（单条/批量）进入**最近删除（回收站）**（本次会话最多 20 批）：工具栏垃圾桶按钮打开弹窗可恢复任意批次；撤销删除时自动移除对应最近删除记录。
- **任务模型扩展**：
  - 新字段（均为可选，缺省旧形状）：`notes`（Markdown 备注，支持 `- [ ]` 清单，可在详情中预览并勾选/添加清单项）、`timeEstimate`/`timeSpent`（分钟）、`scheduledTime`/`dueTime`（`HH:MM`，行内镜像 `⏳ YYYY-MM-DD HH:MM` / `📅 YYYY-MM-DD HH:MM`）、`repeat`（`daily/weekdays/weekly/monthly/yearly`：完成时自动生成下一次，保持计划-截止间隔并重置完成/已用时/提醒）、`remindAt`（ISO；到期在视图内显示提醒横幅：完成/稍后/清除提醒，并在视图打开时每 30 秒检查一次）、`sectionId`（项目内分组）。
  - 项目/标签实体：元数据（`projectEntities: {name,color,archived,done?}`、`tagEntities: {name,color,category?}`，`category` = `domain`/`attribute`/`topic`）存插件 `data.json`；侧栏「+」打开实体管理弹窗：新建、9 色（主题变量派生，无写死颜色）、重命名（同步改写任务 Markdown 引用）、项目归档/取消归档（归档从侧栏隐藏）、标签类型选择（领域/属性/主题）、删除（同步清空任务项目/标签，可撤销任务写入）。首次加载按 `defaultTagsSeeded` 一次性写入 18 个默认标签（领域 8 / 属性 3 / 主题 7），之后可自由删除且不自动补回。
  - Add Task bar 短语法扩展：`+项目`、`@HH:mm`（今天该时刻）、`@today|@tomorrow|@YYYY-MM-DD` 后可跟 `HH:mm`、`!today|!tomorrow|!YYYY-MM-DD` 后可跟 `HH:mm`、`~30m` / `~1h30m` 估时、`@daily|@weekdays|@weekly|@monthly|@yearly` 重复。
- **搜索 + 视图定制 + 项目内分组**：
  - 搜索：侧栏页脚「搜索」/ 工具栏搜索图标 / `Ctrl/Cmd+K` 打开搜索栏，跨标题/备注/项目/标签匹配（大小写不敏感），结果单独成组并保留 Done；`Esc` 或 × 清空关闭。
  - 视图定制（保存在设置中，跨重开生效）：排序（手动/优先级/计划/截止/标题/创建时间 + 升/降序）、分组（默认/按项目/按优先级）、优先级筛选（全部/仅高/仅中/仅低）、隐藏已完成；工具栏视图选项面板可一键重置。
  - 项目内分组（Sections）：项目视图 → 视图选项 →「管理项目分组」新建/重命名/删除；分组按定义顺序显示（空分组也保留为拖拽目标），未归属任务进「未分组」；拖拽或右键菜单归组；删除分组后任务保留且显示为未分组。分组定义存 `data.json` 的 `sections`，任务仅存 `sectionId`。
- **导航栏宽度与窄屏布局**：
  - 侧栏右边缘提供拖拽手柄（`.pfc-sidebar__resizer`）：拖拽实时调整宽度（160–480px），松手持久化到 `data.json` 的 `sidebarWidth`；双击或 `Home` 重置为默认 196px；聚焦手柄后 `←/→` 每次 8px、`Shift+←/→` 32px。
  - （V010-10 初版；**V010-22 起断点改为面板容器查询 `@container pfc-pane` + `cqw`**，**V010-24 起同层挤压规则全局生效**，见下文 V010-22/V010-24）窗口 `<=760px` 时侧栏不再 absolute/translateX 覆盖任务列，改为同层 flex 挤压布局（展开时主区仍然可见并可操作），宽度上限 `46vw`（主区保留约一半以上宽度）；顶部菜单按钮开关侧栏。
  - （V010-10 初版；**V010-22 起改为 `@container pfc-pane (max-width: 960px)` + `42cqw`**；**V010-24 起全局同层挤压**）：任务详情栏改为与任务列**同层横向挤压**：根容器加 `is-drawer-open` 状态类切为横向分栏，详情层 `position: relative`（宽度上限 `min(360px, 42cqw)`）、隐藏遮罩、侧栏在详情打开时压缩到 `30vw`，三栏互不覆盖；任务列仍保持可见可操作。
- **验证**：`npm run verify` → 93/93 自动测试（原 71 项全部保持通过 + `tests/pfc-extended.test.mjs` 17 项 + `tests/sidebar-resize.test.mjs` 5 项）+ 构建检查通过（无网络/无 fs/无写死颜色/移动端媒体查询与触控尺寸）；扩展样式仅使用 Obsidian 主题变量与 `color-mix`。
- **已知边界**：最近删除自 V010-22 起持久化在 `data.json`（30 天/最多 20 批，重载插件后仍在；旧会话内存数据不迁移）；撤销栈为会话级内存；循环提醒为视图内提示（Obsidian 未打开或视图未激活时不弹系统通知）；项目/标签实体与分组定义存插件 `data.json`（不随 `PFC/Todo.md` 迁移，卸载插件会重置这些元数据但保留任务文件）。

## V010-11 ~ V010-19 参考截图补齐（v0.1.x 完善组）

按 27 张 Super Productivity 参考截图逐项补齐（仍为纯本地 Markdown/data.json；不联网、不申请密钥/权限；未实现入口明确占位不放假数据）：

- **V010-11 列表工具栏与视图定制**：排序（手动/计划/截止/优先级/标题/创建时间 + 升降序）、分组方式（无分组/默认/项目/标签/计划日期/截止日期/优先级）、筛选方式（优先级、日期：全部/有日期/无日期/已逾期、仅未完成、标签多选含“无标签”可叠加）、重置全部；视图偏好按视图键（today/inbox/planned/all/project:x/tag:x/schedule/board/matrix）独立保存，未设置视图回退默认。
- **V010-12 任务详情与右键菜单**：详情属性面板新增创建时间/完成时间/不做徽标、时间进度条（已用/估时/剩余/百分比）、快捷日期行（今天/明天/下周/清除）、附件占位提示；顶栏「任务笔记」打开选中任务备注并聚焦；任务行悬停操作（播放计时/添加子任务/显示隐藏详情面板）；右键菜单补齐下周、内联新标签、估算（15m/30m/1h/2h/清除）、开始专注时段、添加子任务、重新排序（置顶/上移/下移/置底）、复制（Ctrl+D）、标记为不做/恢复（`wontDo` 仍计入完成但可区分）、删除与快捷键提示。
- **V010-13 侧栏与列表细节**：项目/标签显示未完成计数徽标；侧栏操作入口对齐（显示/隐藏设置、新建项目文件夹占位、新建/管理、标签分组占位）；视图分区补齐「看板」「艾森豪威尔矩阵」真实入口；空态/搜索无结果文案对齐。
- **V010-14 规划表列式排期**：按天列（默认今起 7 天，任务更远日期自动追加列），列头显示日期+星期、`已计划 X / 可用 Y`（每日容量默认 480 分钟可设）、数量与 `+ 添加`；列内添加默认计划该日；跨列拖拽改期（复用 dragTask/撤销）；超容量高亮；窄屏纵向堆叠。
- **V010-15 日程视图**：日/周/月切换；日视图 07:00–22:00 小时时间轴 + 当前时间线，带时刻任务进时段、无时刻/仅日期任务进全天区；周视图 7 天列；月视图 6×7 月历（每格最多 3 条 + 更多）；事件可打开详情/勾选完成；不接外部日历、不联网（CalDAV/ICS 留阶段 2）。
- **V010-16 完成一天（Finish Day）**：今日底部「完成一天」打开**每日摘要页**（对齐 SP `pages/daily-summary`）：顶部统计（完成 / 用时估时 / 进度）+ 三个标签页「回顾任务 / 评估 / 计划明天」；回顾页列出今日已完成与未完成（可写日终备注），评估页打工作影响星级（1–4）与精力状态并写反思笔记，计划明天页一键把今日未完成任务顺延到明天并可在明天添加新任务；「结束一天的工作」归档当日已完成任务（`archived` 标记、原文保留、活动列表隐藏）+ 向 `PFC/Todo.md` 末尾追加非任务 Markdown 摘要（`## 完成一天 YYYY-MM-DD`）；同日重复执行幂等；单次写入可整体撤销。
- **V010-17 计时与专注**：任务行播放按钮/顶栏时间追踪/右键「开始专注时段」开始/暂停正计时；`timeSpent` 在暂停时写回并进撤销栈；计时中状态（任务 ID/开始时间）存 `data.json`，重开恢复；顶栏显示计时指示器，专注模式界面显示任务/计时器/估时进度与完成百分比，可暂停/继续、完成并结束。
- **V010-18 看板 / 艾森豪威尔矩阵 / 自定义视图**：三者共用一套 **视图（Board）模型**（对齐 SP `features/boards`：面板 + 规则筛选），而非按“优先级 × 日期”硬编码。默认视图两个：**艾森豪威尔矩阵**（2 列 4 象限，由内置标签 `important` / `urgent` 的组合规则驱动，拖拽任务进象限即自动打/移除这两个标签）、**看板**（待办 / 进行中 / 完成 3 列，`in-progress` 标签 + 完成状态分列）；拖拽跨面板按目标面板规则计算任务所需字段变化（标签/完成/项目/优先级/日期）并写入、可撤销。侧栏「视图」分区 + 创建视图，视图编辑器可配置标题、列表/看板布局与列数、面板的规则（项目 / 必需标签 / 排除标签 / 无标签 / 计划日期 / 截止日期 / 完成状态 / 仅父任务 / 优先级 / 估时 / 已用时）；引用不存在的标签时顶部提示一键创建。
- **V010-19 设置分组、快捷键帮助与日期快捷**：设置页分组（任务文件/任务与视图行为/规划与日程/侧栏与外观/日终与专注），新增侧栏宽度、每日可用时长、矩阵紧急阈值、看板分列字段、完成一天默认顺延等真实生效设置；侧栏「帮助」/`?` 打开快捷键帮助面板（列出现有快捷键，Esc/遮罩/按钮关闭）；Add bar 与详情统一“今天/明天/下周/清除”快捷日期并可用键盘。
- **验证**：`npm run verify` → 103/103 自动测试（新增 `tests/v010-11-19.test.mjs` 10 项 + 既有全部保持通过）+ 构建检查通过。

## V010-20 第二轮参考截图：界面布局与 UI 精修

按追加的 7 张 Super Productivity 参考截图（收件箱 / 今天 / 规划表×2 / 日程 日·周·月）完善布局与视觉，不改变任务 Markdown 格式、设置结构与离线约束：

- **全宽满高工作区**：规划表、日程、看板、艾森豪威尔矩阵使用 `.pfc-list--full`（不再受居中任务列 640px 限制）；普通列表列宽调整为 `--pfc-list-width: 720px`。
- **规划表**：列宽 236px 起自适应拉伸，列头居中显示「周三 12/16」+ 容量行（`已计划 X / 可用 Y`，超容量高亮），列内滚动，列内底部「+ 添加」，空列显示「没有任务」；当天列淡强调底色；标题内含视觉隐藏的完整日期供可访问/测试。
- **日程**：次级工具条改为图标式日/周/月切换（`list`/`kanban`/`calendar`）+ 上一页 / 今天(太阳) / 下一页 + 右侧日期标题（日：`YYYY年M月D日 周X`；周：`第 N 周 · M月D日 – D日`；月：`十二月 2026`）。日视图带居中日期圆点、07:00–22:00 时间轴、当前时间线+圆点；悬停时间槽出现「+ 添加任务 HH:00」虚线占位，点击槽直接打开 Add bar 并预填当天日期与时刻（写入 `scheduledTime`）；周视图为左时刻栏 + 7 天列，共享小时网格，包含全天区等高占位（多列对齐）、按计划/估时定位的定时事件块（重叠自动分道）、当天当前时间线；月视图 6×7 满高卡片、今日蓝圆点与浅色强调、悬停白卡高亮、每格最多 3 条 + `+N`。打开日程/切换视图后自动滚动到当前时刻。
- **任务行与侧栏/顶栏**：列表分组改为连续面板（1px 分隔、46px 行高）；项目 chip 前加实体颜色点，emoji 图标灰阶弱化；行右侧新增 `.pfc-task__side` 相对日期徽标（今天/明天/昨天/后天/周X/M月D日 + 时刻，过期截止红色）与备注小图标，原 `.pfc-chip--scheduled/--due/--notes` 仍保留在 DOM（隐藏显示）；悬停操作按钮浮层定位不挤压内容；侧栏导航选中淡强调底+强调色图标、计数纯文本右对齐、分区标题更轻、折叠按钮描边、页脚分隔线；顶栏工具分组分隔线、主按钮圆形阴影、图标悬停态。页面/侧栏/面板背景与分隔线通过 `color-mix` 从 Obsidian 主题变量派生，适配明暗主题。
- **滚动保持**：列表重绘前后按视图键保持 `.pfc-list` 与 `.pfc-schedule__body` 滚动位置；切换范围/视图/日期时才复位或自动定位当前时刻。
- **移动端**：保留 `<=760px` 侧栏同层挤压、`<=960px` 详情栏同层挤压；精修段补充移动端 44px 触控目标、规划表纵向堆叠、日程横向滚动网格、看板纵向堆叠、矩阵单列等规则。
- **验证**：`npm run verify` → **108/108** 自动测试（新增 `tests/v010-20.test.mjs` 5 项：全宽工作区与右侧日期徽标/过期标记、规划表列内底部添加与紧凑标题、日程时间槽点击创建写入 `scheduledTime`、周视图全天区对齐与月视图今日标记、重绘滚动保持/切视图复位）+ 构建检查通过（无网络/无 fs/无写死颜色/移动端媒体查询）。

## V010-21 代码路径对齐 Super Productivity：视图/矩阵/完成一天/标签

对照 `super-productivity` 源码逐项校正实现路径，把“凭界面猜测”的看板/矩阵/完成一天改为与 SP 相同的**领域模型**（`src/domain/boards.ts` 对齐 `features/boards`，完成一天页对齐 `pages/daily-summary`，标签对话框/快捷标签对齐 `tag`）：

- **艾森豪威尔矩阵不再是“优先级 × 日期”猜测**：改为 SP 同款——2 列 4 象限的**看板（Board）**，四个象限由内置标签 `important` / `urgent` 的组合规则定义（`includedTagIds`/`excludedTagIds`），拖拽任务进象限只切换这两个标签；默认还内置「看板」视图（`in-progress` 标签 + 完成状态三列）。
- **自定义视图 = 视图编辑器**：侧栏「视图」分区列出所有视图 +「创建视图」；编辑器可配置列表/看板布局与列数、每个面板的规则（项目 / 必需标签 / 排除标签 / 无标签 / 计划日期 / 截止日期 / 完成状态 / 仅父任务 / 优先级 / 估时 / 已用时，标签可用 AND/OR）；视图复制 / 删除；引用缺失标签时顶部一键创建。
- **添加标签 = 标签对话框**：右键菜单「＋ 添加新标签」、详情抽屉「＋ 添加标签」、Add bar 与视图规则编辑器均可**就地新建标签**（名称 + 9 色 + 可选 emoji 图标），对齐 SP 的 create-tag 对话框；任务标签在详情/右键以可移除 chip 呈现。
- **完成一天 = 每日摘要页**（回顾 / 评估 / 计划明天 + 归档已完成，替代旧的弹窗+勾选顺延）。
- **Add bar 对齐 SP add-task-bar**：底部悬浮卡片 + 背景遮罩，输入框下为一排动作按钮（项目 / 安排 / 截止日期 / 标签 / 优先级 / 估时 / 重复），已设值显示为可清除 chip。
- **移除旧“瞎猜”逻辑**：删除 `views-extra` 中 `buildBoardColumns`/`buildMatrixQuadrants` 与设置项 `boardField`/`matrixUrgentDays`/`finishDayAutoMove`，改为 `boardCfgs`（含 `defaultBoards()`）驱动；`allTagNames()` 恒含内置视图标签，保证矩阵/看板拖拽立即可用。
- **验证**：`npm run verify` → **108/108** 自动测试（重写 `tests/v010-11-19` 的 V010-16/18/19 与纯逻辑用例、`sp-layout` 视图分区断言、`v010-20` 全宽断言；新增 `src/domain/boards.ts` 领域层测试覆盖）+ 构建检查通过。

## V010-22 交接反馈七项：回收站持久化 / 筛选与详情补齐 / 窄窗容器查询 / 存储位置说明 / 设置页精修 / 项目完成归档

按 `05. 交接提示词.md` 的 7 项待办逐项对照 Super Productivity（SP）源码补齐（插件 ID / 视图类型 / Markdown 兼容格式不变，仍纯本地无网络）：

- **回收站（最近删除）持久化（对齐 SP `recently-deleted`）**：新增 `src/core/trash.ts`（`DeletedTaskBlock`/`RecentlyDeletedEntry`/`normalizeRecentlyDeleted`/`pruneRecentlyDeleted`/`isRecentlyDeletedExpired`），删除批次存入插件 `data.json` 的 `recentlyDeleted` 字段（**不是 Markdown 任务文件**）；固定保留 **30 天**、最多 **20 批**，过期自动清理；重载插件/重启 Obsidian 后仍在。弹窗「最近删除」：每行显示标题、`删除于 MM-DD HH:mm · +N 个子任务`，恢复按钮带图标；「清空」需二次确认（首次点击变为「确认清空（不可恢复）」）；恢复后 Snackbar「已恢复「标题」· 撤销」，撤销 = 再次删除回回收站（SP 语义）；`TaskFileStore` 新增 `emptyRecentlyDeleted()` 与持久化回调，`main.ts` 在初始/路径切换/外部重命名三处同步写回 `data.json`。**迁移说明**：旧版最近删除仅会话内存，升级后从 `data.json` 读取，无旧数据时为空。
- **筛选视图 / 详情栏 / 右键菜单补齐**：视图选项新增「预估时长」「已用时间」筛选（不限 / 未指定 / 至少 10·30·60·120 分钟，`matchesTimeFilter`），标签多选新增匹配方式「任一命中（OR）/ 同时包含（AND）」（AND 下“无标签”与具体标签互斥）；详情栏头部新增 `.pfc-drawer__actions`（开始/暂停计时、完成、关闭），子任务详情显示「父任务」链接可跳转；右键菜单新增「开始计时 / 暂停计时」。
- **窄窗布局（容器查询 `@container pfc-pane`）**：断点从窗口宽度 `@media` 改为**插件面板自身宽度**（`.view-content` 声明 `container-type: inline-size; container-name: pfc-pane`），宽度用 `cqw`，修复 Obsidian 左侧栏/文件树占位时“窗口 ≤960px 但面板已被压窄”导致任务列被压成 16px 的问题：面板 ≤960px 时详情栏与任务列同层横向挤压（`42cqw`，侧栏压到 `26cqw`，不覆盖任务列）；≤760px 时侧栏为同层开关抽屉（`46cqw`），打开详情时隐藏侧栏、详情 `46cqw`；≤520px 详情 `46cqw`、隐藏行内悬停操作/拖拽柄并紧凑任务行；窄面板顶栏隐藏未开发占位动作、工具栏可横向滚动不溢出；视图选项「仅未完成」复选行左对齐修正。
- **任务文件存储位置澄清（两个文件夹）**：插件**只读写一个任务文件**（默认 `PFC/Todo.md`，路径可在设置改）和插件界面状态 `.obsidian/plugins/pfc-obsidian/data.json`；Vault 里已有的 `todo/` 文件夹是另一插件 plan-to-day 的目录（`type: plan-to-day/task`），不是本插件创建。设置页「任务文件」卡片新增只读说明行「存储位置说明」（`data-role="task-path-hint"`）：任务只写入上面的任务文件（默认 `PFC/Todo.md`，Markdown 纯文本），项目/标签颜色、视图偏好、回收站等界面状态存 `data.json`，**不会创建其他任务文件夹**；「数据与隐私」组同步说明三类数据与回收站 30 天保留策略。
- **设置项补充**：`settings.ts` 新增并规范化 `defaultScope`（首次打开默认范围：今天/收件箱/规划表/全部，默认 `today`）、`weekStartsOn`（每周起始日 周一/周日，默认 1=周一，驱动日程周/月视图与 `weekDayHeaders()`）、`finishDayArchiveDone`（完成一天时归档已完成任务，默认 true），以及 `filterTagMode`/`filterEstimate`/`filterSpent`；均进入 `DEFAULT_SETTINGS` + `normalizeSettings` + 设置页 + 校验 + 测试。
- **设置页 UI 精修（对照 SP 设置页卡片分组）**：`pfc-setting-tab.ts` 重写为 6 个卡片分组（任务文件 / 任务与视图行为 / 规划与日程 / 侧栏与外观 / 日终与专注 / 数据与隐私），每组带图标方块 + 标题 + 说明，字段行带标题/描述/控件，分隔线行距对齐 SP；顶部 PFC logo 标题与备份提醒；底部保存栏 sticky 贴底（`bottom:-64px` 抵消 Obsidian 设置页 64px 底部内边距）；全部只用主题变量/`color-mix`。
- **项目完成与归档（对齐 SP `isDone` + `doneOn` + `isArchived`）**：`ProjectEntity` 新增 `done?: boolean`、`completedAt?: string|null`（`done ⇒ archived=true`）；实体管理弹窗项目行显示状态徽标（已完成/已归档）与「完成项目 / 重新打开」按钮；完成时若有未完成任务弹确认（取消 / 移动到收件箱 / 一并标记完成）；完成后弹庆祝弹窗（奖杯 + 完成统计：已完成任务 x/y、累计用时、历时 N 天、完成日期）；侧栏新增默认折叠的「已归档 (n)」分组，已完成项目带「已完成」徽标并可一键重新打开；取消归档已完成项目 = 重开。新增领域函数 `projectStatus`/`completeProjectEntity`/`reopenProjectEntity`/`setProjectArchived`/`projectCompletionStats`。
- **验证**：`npm run verify` → **119/119** 自动测试（新增 `tests/v010-22.test.mjs` 11 项：回收站持久化、设置模型、筛选 OR/AND/估时/已用、周起始日、项目完成语义、完成交互 mark-done/inbox、回收站弹窗、恢复 Snackbar 撤销、详情栏与右键、设置页与视图面板）+ 更新 `tests/sidebar-resize.test.mjs` 窄面板容器查询契约；构建检查通过（无网络/无 fs/无写死 hex）。真实 Obsidian 1.15.1 隔离实例自查（`%TEMP%\pfc-e2e` 独立 user-data-dir，不触碰用户运行中的 Obsidian）：宽屏（面板 1032）与窄面板（856/656/544/404）详情栏/侧栏均为同层挤压不覆盖任务列，回收站/恢复撤销/清空确认、筛选面板、详情父任务链接与头部按钮、右键开始计时、实体弹窗、项目完成确认与庆祝、设置页卡片与保存栏均逐项截图核查。`npm run deploy` 已同步真实 Vault 插件目录，三文件 SHA-256 与 `dist/` 一致（main `f1bf6cd9…` 542756B、manifest `b67a5ca6…` 624B、styles `d1730a0b…` 161157B）；未改 `community-plugins.json` 与 `PFC/Todo.md`。
- **说明**：Obsidian 1.15 的设置页在独立弹出窗口打开，插件 CSS 由 Obsidian 在加载插件时读取，更新 `styles.css` 后需重载/重启 Obsidian 生效。

## V010-23 待办三项：默认标签三类 / 移除习惯入口 / 顶栏单个添加按钮

按 `04. 待办.md` 剩余三项完成（插件 ID / 视图类型 / Markdown 兼容格式不变，仍纯本地无网络）：

- **默认标签与三种类型**：`TagEntity` 新增可选 `category: 'domain' | 'attribute' | 'topic'`（领域标签 / 属性标签 / 主题标签；待办标题“事件标签”按子项统一为“属性标签”）。`DEFAULT_TAG_DEFINITIONS` 预置 18 个：领域 8（职业发展、个人事业、学习认知、健康生活、财务管理、人际关系、生活管理、休闲娱乐）、属性 3（重要、紧急、优先级）、主题 7（习惯、纪念日、生日、购物车、书籍、电影、旅行）。`main.ts` 首次加载用 `data.json` 的 `defaultTagsSeeded` 标记一次性写入（已有同名标签保留颜色/隐藏等并补类型，不重复）；默认标签与普通标签一样可删除/隐藏/改名/改类型，删除后不会再次自动补回。
- **标签类型 UI**：侧栏「标签」分区按 领域标签 / 属性标签 / 主题标签 可折叠分组（无类型标签兜底「其他标签」）；「管理标签」弹窗按类型分组，每行有类型下拉（未分类/领域/属性/主题），新建行也可选类型；「创建标签」弹窗新增三类胶囊按钮（默认主题标签）。
- **导航与顶栏精简**：移除侧栏主导航「习惯」占位入口；右上角删除重复的 `.pfc-header__plus` 加号，只保留绿色圆形「添加新任务」按钮，并清理相关死 CSS。
- **验证**：`npm run verify` → **123/123** 自动测试（新增 `tests/v010-23.test.mjs` 4 项：首次初始化 18 个默认标签与分组计数、默认标签可删除且重载不补回、改类型/创建标签选类型、单添加按钮且无习惯入口；`tests/sp-layout.test.mjs` 与 `tests/helpers/plugin-harness.mjs` 默认夹具同步）；隔离 Obsidian 1.15.1 实例截图核查主界面、管理标签弹窗、创建标签弹窗及 760 窄宽换行无溢出。`npm run deploy` 已同步真实 Vault 插件目录，三文件 SHA-256 与 `dist/` 一致（main `586a1c6b…` 551762B、manifest `b67a5ca6…` 624B、styles `282b3f49…` 162716B）；未改 `community-plugins.json` 与 `PFC/Todo.md`。**升级说明**：首次加载会把 18 个默认标签写入插件 `data.json` 的 `tagEntities`；删除的默认标签因 `defaultTagsSeeded=true` 不会补回。

## V010-24 待办七项：添加任务弹窗 / 结束一天关闭 / 详情挤压与精简 / 规则编辑 / SP 弹窗

按 `04. 待办.md` 新增七项完成（插件 ID / 视图类型 / Markdown 兼容格式不变，仍纯本地无网络）：

- **顶栏加号与 Add 弹窗居中**：右上角绿色圆形添加按钮图标改为 `plus`；修复叠加层 `.pfc-app .pfc-add-bar` 残留旧列表列宽（`width: min(...)` + 左对齐导致 836 主区内卡片只有 720 宽、相对任务列左偏约 58px）的问题，叠加层重置 `width:auto; max-width:none; margin:0`，隔离实测卡片与任务列/主区中心对齐。
- **结束一天可关闭**：每日摘要顶部增加 X 按钮、底部操作区增加「关闭（不结束）」（均 `data-action="close-finish-day"`）；仅关闭页面返回任务列表，不归档、不结束一天；仍保留「结束一天的工作」主按钮。
- **详情栏在正常窗口也同层挤压**：把 `is-drawer-open` 根容器横向分栏、`.pfc-shell` 收缩、`.pfc-drawer-layer` 同层 `position: relative` 等规则移出 `@container pfc-pane (max-width:960px)` 全局生效；详情宽度 `min(var(--pfc-drawer-width, 360px), 42cqw)`；容器查询只保留侧栏压缩与 ≤760/≤520 窄窗规则。1400 窗口隔离实测主区 476 + 详情 360 无覆盖，900 窗口主区 287 + 详情 245 无覆盖。
- **详情内容精简对齐 SP**：去掉冗余「任务详情」标题；顺序改为父任务链接 → 无标签大标题输入 → 备注/预览/添加清单 → 属性行（项目、优先级、标签、计划日期+时间+快捷、截止日期+时间+快捷、重复、时间估时/已用同排+进度/剩余/百分比）→ 子任务区 → `<details>` 折叠「更多（提醒 / 项目分组 / 附件）」→ 底部创建/完成信息；原有 `data-drawer-field`/`data-role` 测试钩子保留。
- **列表/看板规则编辑真正可操作并生效**：添加规则改「+ 添加规则」按钮 + 分组菜单（位置/标签/时间/状态/工作量），不再像空白的原生下拉框；项目规则新增「所有项目」、完成状态新增「全部」，修复切回空值时 `projectIds` 被误写 `__inbox__`；每个面板新增排序字段选择与升/降序按钮；保存后写入 `boardCfgs` 并实际按规则过滤任务。顺带修复凌晨 0–4 点 `completedAt` 只按本地自然日导致 Done 组/每日摘要统计异常的日界线归属问题。
- **标签与项目弹窗对齐 SP**：管理标签/管理项目改为紧凑设置列表（标题 + 右上新建按钮 + X，标签按类型分组，行内圆点/输入/颜色/类型 + 图标操作按钮带 title/aria-label，去掉「（实体）」与底部内联新增行）；创建标签改为标题/标签类型胶囊/颜色/图标（含常用 emoji 快捷选择）紧凑弹窗；新建项目为独立紧凑弹窗（标题/颜色/取消保存，空名与重名校验）；管理弹窗内新建不叠加。
- **验证**：`npm run verify` → **128/128** 自动测试（新增 `tests/v010-24.test.mjs` 5 项；更新 `pfc-extended`/`v010-11-19`/`sidebar-resize` 的弹窗流程、图标按钮文案与全局挤压 CSS 契约）；隔离实例真实 Obsidian 1.15.1 截图自查加号、Add 弹窗居中、宽窄详情挤压、结束一天关闭、规则菜单/规则行/排序保存过滤、创建标签/管理标签/管理项目/创建项目弹窗。`npm run deploy` 已同步真实 Vault 插件目录，三文件 SHA-256 与 `dist/` 一致（main `2dcb5523…` 565052B、manifest `b67a5ca6…` 624B、styles `1580e683…` 174607B）；未改 `community-plugins.json` 与 `PFC/Todo.md`。

## V010-25：对照 SP 补齐五项（2026-12-16）

- **SP 级重复任务**：`RepeatCfg` 支持每 N 天/周/月/年、星期 chips、每月第 n 个星期、起止日期、暂停/恢复、落后处理 KEEP/LATEST/WAIT、完成后推进、优先级/估时/截止偏移/备注模板、继承子任务；详情栏「⚙」打开重复设置弹窗并预览下一次；配置只写入任务行 `%% pfc: {...} %%` 元数据，Markdown 正文保持可读。
- **专注/休息/空闲/工作日志**：专注模式支持正计时/番茄钟/倒计时、短休/长休倒计时卡、周期与今日/本周统计、提示音；空闲横幅可选保留并继续/停止并保存/丢弃空闲（正确扣除空闲时段）；提醒倒计时横幅；停止计时按日累计 `worklog` 并在详情底部展示。
- **快速添加短语法升级**：支持中文自然语言日期/时间/重复（如「明天 下午3点 每周一 提醒10分钟」）、英文 `every 2 weeks`/`next monday`/`remind 10m`、`!high` 优先级、估时、URL 保护、多行粘贴批量创建；解析预览显示可点击移除的 token chips，支持 mention 自动补全；`shortSyntax` 各开关（含 naturalLanguage/urls）真实生效。
- **附件与 Markdown 备注**：图片/文件上传到 `PFC/attachments/<taskId>/`、链接附件、拖放/粘贴、预览/打开/删除；备注工具栏支持加粗/斜体/标题/列表/清单/链接/默认模板/预览切换。
- **设置页补齐**：10 个分组、37 个嵌套字段（专注/休息/空闲/提醒/快捷键/短语法/任务行为）；快捷键可自定义并校验冲突；数据与隐私区支持备份 JSON 导出、任务 Markdown 导出与导入恢复。
- **验证**：`npm run verify` → **132/132** 自动测试通过（新增 `tests/v010-25.test.mjs` 4 项，更新旧断言）；隔离实例真实 Obsidian 1.15.1 截图自查 Add 预览、重复弹窗、番茄钟与短休息、详情备注/附件/工作日志、设置页；`npm run deploy` 三文件哈希与 `dist/` 一致（main `7fec39dd…` 685299B、manifest `b67a5ca6…` 624B、styles `72550318…` 183580B），未改 `community-plugins.json` 与 `PFC/Todo.md`。

## V010-26：继续对照 SP 补齐五项（2026-12-17）

- **设置页 SP 风格导航**：顶部搜索框（实时过滤、结果计数、空态、清除）、4 分类图标页签（通用/任务/时间与追踪/数据与隐私）、分组可折叠/展开，保留原 10 分组与全部 `data-setting` 字段；底部保存栏改为静态不遮挡。
- **时间估算弹窗**：详情栏时间行「调整…」打开双滑块（估时/今日已用）+ 快捷预设（15m/30m/1h/2h）+ 其他日期 worklog 列表增删，保存写回 `timeEstimate`/`timeSpent`/`worklog`。
- **截止/日期时间弹窗**：计划/截止行「选择…」打开日期、时间、提醒（不提醒/准时/提前 5/10/30/60 分钟）、快捷今天/明天/下周一/清除、移除操作，写回 `scheduled`/`due`/时刻/`remindAt`。
- **提醒中心与真实稍后**：顶栏铃铛带过期数量徽标；弹窗按「截止提醒 / 计划提醒」分组，每项可完成/稍后 10、30、60 分钟/清除，底部全部稍后 10 分钟/清除全部；稍后真实更新任务行 `remindAt`，不再只是内存隐藏。
- **全屏 Markdown 备注与工作日志统计**：备注「⛶ 全屏」编辑器含 H1-H3、粗体/斜体/删除线、无序/有序列表、清单、引用、代码、链接、模板，支持编辑/分栏/预览（富文本 strong/em/del/quote/hr/code/link）并保存写回 `notes`；工作日志「统计 / 导出」支持今天/本周/全部/自定义范围、总时长/活跃天数/日均/记录数、按日期与任务汇总、导出 CSV（date,task,minutes）。
- **验证**：`npm run verify` → **138/138** 自动测试通过（新增 `tests/v010-26.test.mjs` 6 项，旧 132 项无回归）；隔离实例真实 Obsidian 1.15.1 截图自查设置弹窗、时间弹窗、截止弹窗、提醒中心、全屏备注分栏、工作日志弹窗，无横向溢出；`npm run deploy` 三文件哈希与 `dist/` 一致（main `83e94953…` 745988B、manifest `b67a5ca6…` 624B、styles `42221b7c…` 194314B），未改 `community-plugins.json` 与 `PFC/Todo.md`。

## V010-27：今天视图文案统一中文（2026-12-17）

- **中文分组与提示**：今天视图分组标题由 From previous days / Today / Done 改为「往期未完成 / 今天 / 已完成」；顶栏副标题 Done 改为「已完成」；视图选项「隐藏已完成（Done）」改为「隐藏已完成」；自定义分组与搜索结果视图的已完成组同步为中文，不改变 Markdown 数据格式与短语法输入 token。
- **验证**：`npm run verify` → **138/138** 自动测试通过（更新分组与 UI 中文断言，修正固定日期已完成夹具）+ 构建检查通过；隔离实例真实 Obsidian 1.15.1 截图自查今天视图「往期未完成 / 已完成」、视图选项「隐藏已完成」无英文残留、无横向溢出；`npm run deploy` 三文件哈希与 `dist/` 一致（main `375b5ae1…` 746061B、manifest `b67a5ca6…` 624B、styles `42221b7c…` 194314B）；未改 `community-plugins.json` / `PFC/Todo.md`。

## V010-28：SP 今天视图排序与折叠 UI 对齐（2026-12-17）

- **分组顺序对齐 SP**：对照 SP `work-view.component.html`（主列表 undone 在前，overdue 面板在后），今天视图顺序改为「今天 → 往期未完成 → 已完成」。
- **折叠头部对齐 SP**：对照 SP `ui/collapsible` task-section 样式，分组头部改为 48px 最小高度、左对齐、18px chevron-down 图标（展开旋转 180°）、12px/600 标题与括号计数紧随、展开底部细分隔线、透明背景并覆盖 Obsidian 默认按钮白底/居中。
- **验证**：`npm run verify` → **138/138** 自动测试通过（更新今天视图顺序与中文断言）+ 构建检查通过；隔离实例真实 Obsidian 1.15.1 截图核查分组顺序、折叠/展开样式与无横向溢出；`npm run deploy` 三文件哈希与 `dist/` 一致（main `a856af2e…` 746055B、manifest `b67a5ca6…` 624B、styles `39bb747f…` 195238B）；未改 `community-plugins.json` / `PFC/Todo.md`。
## V010-29：对照 SP / Plan-To-Day 深度对齐（2026-12-17）

- **提示与快捷键**：悬停提示统一只保留 Obsidian 原生 `aria-label` 单提示（移除 title，禁用自定义 data-tooltip 伪元素）；移除全部列表快捷键与设置页「快捷键」分组、侧栏帮助入口，仅保留 Esc 关闭当前弹层。
- **计时与专注模式**：计时中完成任务/切换任务自动落账 timeSpent 与 worklog；专注模式对照 SP focus-mode 重做为全屏布局——顶部模式切换、任务行、圆环进度大时钟、±1 分钟、周期/估时进度、底部 FAB 与开始休息/完成任务；休息态自动进入/跳过。
- **详情栏与侧栏**：任务详情栏对齐 SP task-detail-panel（17px 标题 + 2px 主色底线、紧凑属性行、子任务/更多分组）；保持右侧同层挤压打开；侧栏分区首次/重载默认折叠；设置页移除「侧栏与外观」「快捷键」分组（保留 8 组）。
- **回收站与农历**：回收站命名/空态/恢复/清空二次确认体验对齐 Plan-To-Day；引入 lunar-typescript，新增「显示农历与节气」设置，日程日/月视图显示农历、节日与节气。
- **按事项 Markdown**：在保留 `PFC/Todo.md` 汇总索引兼容的同时，按事项生成独立 Markdown 文件：`PFC/items/<id>.md`（每个任务/待办/日程一个，YAML frontmatter + 标准任务行）、`PFC/projects/<项目>.md`、`PFC/tags/<标签>.md`，随任务/设置写入自动同步，用户与 agent 可直接阅读。
- **统一弹窗风格**：所有弹窗卡片/按钮/输入框/图标按钮统一圆角、边框、阴影与聚焦态；`npm run verify` → **138/138** 自动测试通过 + 构建检查通过；隔离实例真实 Obsidian 1.15.1 自查主界面、详情栏、专注模式、日程农历、设置页无溢出；已部署三文件（main `8dc49910…`、styles `2922e765…`），未改 `community-plugins.json` / `PFC/Todo.md`。

## V010-30：项目 / 标签图标与设置页贴顶（2026-12-17）

- **Lucide 图标选择器**：新增「选择图标」弹窗（77 个图标、搜索过滤、空结果提示、选中高亮、清除），交互对齐 Plan-To-Day；创建项目、创建标签、管理项目与管理标签行内均可选图标，兼容原有 emoji 输入/快捷选择。
- **渲染与存储**：`ProjectEntity` 新增 `icon`，Tag/Project 图标字段放宽至 40 字符保留 `calendar-check` 等 Lucide 名称；侧栏项目/已归档项目、任务标签芯片与详情标签均渲染 SVG 图标；图标存入设置并同步写入 `PFC/projects/*.md`、`PFC/tags/*.md` 的 YAML frontmatter（同时修复镜像 `category: undefined` 并让设置保存后实时同步镜像）。
- **设置页贴顶固定**：设置弹窗顶部页签/搜索导航滚动时紧贴内容区顶端（full-bleed 铺白底/底线/投影），无缝隙、不漏出下方卡片内容。
- **验证**：`npm run verify` → **142/142** 通过（新增 `tests/v010-30.test.mjs` 4 项）+ 构建检查通过；隔离实例真实 Obsidian 1.15.1 截图自查选择器/创建弹窗/标签弹窗/管理弹窗/侧栏图标/设置滚动 gap 0px；`npm run deploy` 三文件哈希与 `dist/` 一致（main `74671889…` 1210082B、manifest `b67a5ca6…` 624B、styles `b30a43ac…` 217500B），未改 `community-plugins.json` 与 `PFC/Todo.md`。

## 约束备忘

- 不发起网络请求、不请求 Hub 地址/token/AI Key/系统权限。
- 不写死明暗颜色：`styles.css` 只通过 Obsidian CSS 变量与 `color-mix` 适配主题。
- 不伪造未实现功能：附件使用真实文件上传/链接（无服务时 data URL 兜底）；v0.1.x 已实现的计时/估时/重复/看板/矩阵等见上文各章节。

## V010-31：右键菜单重构 / 详情栏精简 / 单击不弹详情（2026-12-17）

- **右键菜单**：由表单堆叠改为 232px 紧凑单列图标菜单 + 右侧二级子菜单（计划日期 / 优先级 / 标签 / 预估时长 / 项目 / 分组 / 排序），移除所有快捷键提示；按视口与插件区域夹取位置并用实际 rect 二次校正，右下角自动回弹，真实 Obsidian 实测点击 (889,223) → 菜单矩形 (889,223) 232x514，子菜单选项左对齐、日期框 32px 紧凑单行。
- **详情栏**：移除顶部重复的头部动作按钮，仅保留底部「删除任务 / 关闭」。
- **打开详情方式**：单击任务只选中不弹详情；经行尾详情按钮、右键「打开详情」或双击标题进入。
- **验证**：`npm run verify` → **144/144** 通过（新增 `tests/v010-31.test.mjs` 2 项，更新 7 个旧测试的打开详情方式）+ 构建检查通过；隔离实例真实 Obsidian 1.15.1 截图与坐标自查菜单定位/子菜单/回弹/详情栏/单击行为；`npm run deploy` 三文件哈希与 `dist/` 一致（main `808c5be1…` 1210875B、manifest `b67a5ca6…` 624B、styles `ae40e03d…` 223740B），未改 `community-plugins.json` 与 `PFC/Todo.md`。

## V010-32：重复自定义/农历年 + 详情栏备注简化（2026-12-17）

- **自定义重复**：详情栏「重复」下拉新增「自定义重复…」，选中即打开高级重复设置弹窗；切换回任一本周期规则会同步重写 `repeatCfg`，不再被旧自定义配置覆盖。
- **农历年重复**：下拉与弹窗快捷项新增「农历年」，重复频率新增「按农历年（每年同农历月日）」。按 `fromDate` 对应农历月日推进并换算公历；闰月生日在无同闰月年份自动回落平月，小月无三十自动取月末。Markdown 元数据保持可读：`repeat: "lunarYearly"`、`repeatCfg.repeatCycle: "lunarYear"`。
- **详情栏备注简化**：移除任务附件区、添加附件入口、Markdown 工具栏/预览/清单追加与全屏备注；在最底部仅保留一个纯备注文本框 + 「打开 Markdown 文件」按钮，按钮通过 Obsidian 打开 `PFC/items/<任务id>.md`，更长想法可直接在该文件中书写。
- **一任务一 md**：核查“测试”待办出现的两个 md 分别对应两个真实任务（`测试`、`111`），并非重复创建；镜像写入改为内容未变化时跳过，孤儿 md 自动清理，并补自动测试保证新建一个任务只新增一个 md。
- **验证**：`npm run verify` → **148/148** 通过（新增 `tests/v010-32.test.mjs` 4 项，更新 4 个旧测试适配详情栏）+ 构建检查通过；隔离实例真实 Obsidian 1.15.1 截图/交互核查底部备注、重复弹窗与打开任务 md；`npm run deploy` 三文件哈希与 `dist/` 一致（main `536be4d1…` 1212556B、manifest `b67a5ca6…` 624B、styles `ba9957b7…` 224380B），未改 `community-plugins.json`、`PFC/Todo.md` 与 `PFC/items`。

## V010-33：Markdown 备注可读区域 + 隐藏 pfc 元数据（2026-12-17）

- **任务 md**：`PFC/items/<id>.md` 不再写入 `%% pfc: {...} %%` JSON 元数据与 `"notes"` 字段；文件改为 YAML frontmatter（id/type/title/status/project/parent/priority/tags/scheduled/due/created/completed_at/time_estimate_min/time_spent_min/archived）+ `# 标题` + 人读标准任务行 `- [ ] 标题 ⏳ 计划 📅 截止 #标签` + 文末「## 备注」正文区域，用户与 agent 可直接阅读、编辑。
- **项目 md**：`PFC/projects/*.md` 在标题下增加「## 备注」正文区域，内容同步自项目设置，未变化时跳过写入。
- **备注双向同步**：详情栏保存备注会同步更新任务 md 的「## 备注」；直接在 Obsidian 中编辑任务 md 或项目 md 的备注区并保存，500ms 防抖后自动回写 `PFC/Todo.md` 元数据或项目设置；支持备注中写普通 Markdown 子标题与代码块。
- **验证**：`npm run verify` → **151/151** 通过（新增 `tests/v010-33.test.mjs` 3 项：备注区提取/Frontmatter 读取、任务 md 无 pfc 元数据且修改备注区回写 Todo、项目 md 备注区与回写）+ 构建检查通过；隔离实例真实 Obsidian 1.15.1 实测详情栏改备注写入任务 md「## 备注」、打开任务 md 无 `%% pfc`/`"notes"`、在 Obsidian 编辑备注保存后自动回写 `PFC/Todo.md`；`npm run deploy` 三文件哈希与 `dist/` 一致（main `295b404b…` 1218630B、manifest `b67a5ca6…` 624B、styles `ba9957b7…` 224380B），未改 `community-plugins.json` 与 `PFC/Todo.md`。

## V010-34：顶栏精简 / 日程时间轴拖拽 / 完成一天窗口统一 / 全部视图置顶（2026-12-17）

- **顶栏图标**：移除「任务笔记」按钮与「关联（未开发）」占位按钮，顶栏只保留添加、专注模式、时间追踪、提醒中心等真实入口。
- **日程时间轴拖拽**：日/周视图时间块可拖拽上下移动（5 分钟步进，底部手柄拉伸时长），日/周视图实时预览时间/时长并更新块高度；周视图支持水平拖到其他日期。计划任务写 `scheduledTime`/`scheduled`，截止任务写 `dueTime`/`due`，拉伸写 `timeEstimate`；结果写入 `PFC/Todo.md` 并支持撤销。
- **完成一天窗口**：全页面只保留右上角一个关闭按钮；卡片固定 `height: min(88vh, 760px)`、内容区独立滚动，切换回顾任务/评估/计划明天不再改变窗口大小。
- **侧栏视图顺序**：视图分区把「全部」固定放在第一位，艾森豪威尔矩阵与看板排在其后。
- **验证**：`npm run verify` → **153/153** 通过（新增 `tests/v010-34.test.mjs` 2 项并更新旧断言）+ 构建检查通过；隔离实例真实 Obsidian 1.15.1 截图/交互实测顶栏图标、完成一天三标签 624×757 且仅 1 个关闭按钮、日程日/周视图拖拽移动与拉伸写回 Markdown；`npm run deploy` 三文件哈希与 `dist/` 一致（main `3d79ac17…` 1225560B、manifest `b67a5ca6…` 624B、styles `0ea17530…` 225939B），未改 `community-plugins.json` 与 `PFC/Todo.md`。
## V010-35：工作日志多段阈值 / 清空与重置数据 / 项目文件夹（2026-12-17）

- **工作日志多段与最小计入**：计时停止时在当天追加独立分段（不再合并同日），详情栏与时间弹窗逐段显示「日期 时:分」；低于阈值（默认 5 分钟，可在设置 → 时间与追踪调整 0–240）的分段保留记录并标注「不计入」，不计入已用时、今日/本周统计、工作日志统计与 CSV 导出；任务独立 md 增加可读「## 工作日志」列表。
- **清空所有任务 / 重置所有数据**：设置 → 数据与隐私新增两个危险操作按钮与二次确认弹窗。清空任务删除全部任务（`PFC/Todo.md`、`PFC/items` 镜像、回收站、计时），保留项目/标签/文件夹/分组/设置；全部重置再清空项目、标签、文件夹、分组、看板、统计并恢复默认标签，保留常规插件设置（如阈值/路径/日界线）。
- **项目文件夹**：对齐 SP 项目树，支持创建/编辑/删除与嵌套父子文件夹、侧栏折叠；新建项目和管理项目时可选择所属文件夹，删除文件夹会把项目移回根级而不删项目。项目镜像 `PFC/projects/*.md` 的 frontmatter 增加可读 `folder` 字段。
- **验证**：`npm run verify` → **156/156** 通过（新增 `tests/v010-35.test.mjs` 3 项，并更新 sp-layout 旧占位断言）+ 构建检查通过；隔离实例真实 Obsidian 1.15.1 实测工作日志两段（3 分钟标不计入、共 18m）、项目文件夹树与编辑弹窗、设置页阈值输入与危险确认弹窗；`npm run deploy` 三文件哈希与 `dist/` 一致（main `9ab214ed…` 1258852B、manifest `b67a5ca6…` 624B、styles `ad013444…` 229245B），未改 `community-plugins.json` 与 `PFC/Todo.md`。

## V010-36：项目文件夹弹窗 UI 统一（2026-12-17）

- **单层内边距与卡片规格**：文件夹弹窗使用 420px SP 风格卡片、`padding: 0`，标题/字段/说明/底栏按统一 20px 水平节奏排版，修复通用卡片 `padding` 与弹窗内部 padding 叠加导致的臃肿。
- **等高控件与下拉箭头**：文件夹名称输入框与父文件夹下拉统一 36px 高、9px 圆角、浅色边框；下拉使用自绘 chevron 箭头，明暗主题下均清晰可见。
- **说明提示卡与底栏**：说明文字改为带文件夹图标的浅色圆角提示卡；底栏增加顶部细分隔线，编辑态「删除文件夹」为左置红色幽灵按钮，取消/保存右对齐；校验错误提示改为浅红底条。
- **验证**：`npm run verify` → **158/158** 通过（新增 `tests/v010-36.test.mjs` 2 项：弹窗统一结构与说明提示卡、文件夹弹窗 CSS 规则）；隔离实例真实 Obsidian 1.15.1 实测编辑态、创建态（含空名称校验错误）与项目创建弹窗对照，截图核查；`npm run deploy` 三文件哈希与 `dist/` 一致（main `be769d89…` 1259261B、manifest `b67a5ca6…` 624B、styles `77d5ea70…` 232797B），未改 `community-plugins.json` 与 `PFC/Todo.md`。

## V010-37：不计入的工作日志不显示（2026-12-17）

- 低于「工作日志最小计入（分钟）」阈值的分段从任务详情栏、时间弹窗、工作日志统计/CSV 导出与任务独立 md 的「## 工作日志」中完全隐藏，不再显示「不计入」徽标。
- 原始 `worklog` 数据继续保留在任务元数据中；调低阈值后历史分段会重新显示。详情标题只显示「工作日志 · 共 Xm（N 段）」。

## V010-38：所有图标统一 Lucide，禁用 emoji（2026-12-17）

- 看板默认标签、标签创建弹窗快捷图标与输入校验、任务 chips、提醒中心、完成一天星级/能量、设置备份提示等全部改为 Lucide SVG 图标。
- `normalizeEntityIcon` 仅接受 Lucide 名称：旧 emoji 自动映射为等价 Lucide（如 `🚀→rocket`），未知 emoji 置空；标签弹窗输入未知 emoji 会拒绝并提示。Markdown 行内的 ⏳/📅 数据记号保持兼容不变。

## V010-39：视图「更多操作」与浮层定位修正（2026-12-17）

- 修复侧栏视图「更多操作」菜单因 fixed 包含块坐标叠加而跑到左上角的问题；菜单按实测尺寸紧贴触发按钮右侧并顶边对齐，右侧不足翻到左侧、两侧都不足落到按钮下方，并夹在视口内。

## V010-40：全弹窗 UI 风格统一（2026-12-17）

- 通用弹窗统一为 20px 内边距、14px 圆角、17px·650 标题与底栏分隔线；SP 弹窗（标签/项目/文件夹）修复双层内边距，由标题/字段/底栏负责 20px 水平内边距。
- 验证：`npm run verify` → **164/164** 通过（新增 V010-37/38/39/40 测试共 6 项并更新既有断言）；隔离实例真实 Obsidian 1.15.1 实测截图核查；`npm run deploy` 三文件哈希与 `dist/` 一致（main `6f15b1e5…` 1263259B、manifest `b67a5ca6…` 624B、styles `e8d9c1ae…` 234724B），未改 `community-plugins.json` 与 `PFC/Todo.md`。

## V010-41 ~ V010-42：项目管理按钮修正 + 项目属性（2026-12-17）

- **项目管理按钮**：侧栏「项目」分区右侧按钮由眼睛图标改为 `sliders-horizontal` 管理图标，悬停提示改为「管理项目（编辑 / 隐藏 / 重命名 / 删除）」。
- **项目属性**：项目新增开始时间、截止时间、状态（进行中/暂停/已完成/已归档）与标签；创建项目弹窗和管理项目弹窗均可编辑。状态与旧 `archived/done` 字段同步，兼容已完成/归档与重新打开逻辑。
- **Markdown 可读**：`PFC/projects/<项目>.md` frontmatter 新增可读字段 `status`、`start_date`、`due_date`、`tags`（YAML 列表）。
- **侧栏提示**：项目按钮附带状态/开始/截止/标签提示，暂停项目显示「暂停」小徽标。
- **验证**：`npm run verify` → **168/168** 通过（新增 `tests/v010-41.test.mjs` 1 项、`tests/v010-42.test.mjs` 3 项，并更新旧项目实体断言）；隔离实例真实 Obsidian 1.15.1 实测创建/编辑项目属性、项目 md 输出、侧栏提示与徽标、弹窗与实体列表无横向溢出；`npm run deploy` 三文件哈希与 `dist/` 一致（main `8A6D1FFE…` 1275912B、manifest `b67a5ca6…` 624B、styles `7ADF0F6C…` 237016B），未改 `community-plugins.json` 与 `PFC/Todo.md`。

## V010-43 ~ V010-49：规划表详情 / 搜索关闭 / 项目完成入口 / 悬停编辑 / 拖拽移动 / 1-5 星 / 标签不筛选（2026-12-17）

- **规划表详情（V010-43）**：规划表视图单击任务行直接打开右侧任务详情栏；规划表内双击标题不再进入行内改标题，勾选完成、拖拽与行内按钮不误触发详情。
- **搜索关闭（V010-44）**：搜索栏右侧常驻 Lucide X 关闭按钮（空查询/有查询都显示）；点击关闭搜索、清空查询并恢复当前视图，工具栏搜索按钮变为真正的开/关切换。
- **完成项目入口（V010-45）**：项目视图内所有任务（含子任务）完成且项目未归档/未完成时，底部显示与「完成一天」同款「完成项目」按钮，一键走现有完成项目/庆祝/归档流程，无需进入管理窗口。
- **悬停编辑（V010-46）**：移除项目/标签分区的管理按钮与管理列表窗口；侧栏项目/标签行鼠标悬停（触屏常显）右侧显示 pencil 编辑按钮，点击打开只含该实体的「编辑项目 / 编辑标签」弹窗，保存后关闭。为避免无恢复入口，单实体编辑不提供隐藏按钮。
- **拖拽移动（V010-49）**：侧栏项目/标签行支持拖拽重排，顺序写入设置 `projectOrder` / `tagOrder` 并即时生效；项目拖到文件夹内项目会归入该文件夹，标签拖到其他类型标签会归入该类型分组。
- **工作影响 1–5 星（V010-48）**：完成一天评估的「今天的工作影响」由 1–4 星改为 1–5 星，校验、保存与摘要文案同步为 `/5`。
- **标签不筛选（V010-47）**：点击侧栏标签不再对当前视图做筛选、不高亮、不显示筛选芯片，仅用于展示与悬停编辑。
- **验证**：`npm run verify` → **176/176** 通过（新增 `tests/v010-43-45.test.mjs` 3 项、`tests/v010-46.test.mjs` 2 项、`tests/v010-47-49.test.mjs` 3 项，并同步更新旧实体管理/标签筛选测试）；隔离实例真实 Obsidian 1.15.1 实测全部交互与截图核查无横向溢出；`npm run deploy` 三文件哈希与 `dist/` 一致（main `D052A69E…` 1285752B、manifest `b67a5ca6…` 624B、styles `63675D99…` 238899B），未改 `community-plugins.json` 与 `PFC/Todo.md`。Markdown 数据格式保持可读（项目属性仍写 frontmatter，任务元数据格式未变）。


## V010-50 ~ V010-54：自动保存 / 项目回顾评估 / 标签选择弹窗 / Markdown 文件链接 / 唯一文件名（2026-12-17）

- **单实体自动保存（V010-50）**：编辑项目/标签弹窗不再有「保存修改」按钮；名称、颜色、图标、类型、日期、标签等字段 change 即保存并保持弹窗打开，图标选中立即写入；重命名后侧栏与弹窗同步且不会出现重复行。
- **项目完成回顾与评估（V010-51）**：项目完成庆祝弹窗新增「项目回顾与评估」——目标达成度 1–5 星、项目满意度 1–5 星、项目复盘文本框；保存到设置 `reviewGoal/reviewSatisfaction/reviewNote`，项目 md 写入 frontmatter `review_goal`/`review_satisfaction` 与 `## 项目复盘` 区域（人和 agent 可直接阅读/编辑，编辑后自动反向回写设置）。回顾弹窗卡片宽 540px，两组星级两列排布不溢出。
- **标签选择弹窗（V010-52）**：任务详情标签区改为「添加标签」按钮，打开「选择标签」弹窗：搜索框、按领域/属性/主题/其他分组、2 列标签网格；点击即时多选/取消并写回任务 Markdown，底部显示已选数量与「完成」。
- **Markdown 文件链接（V010-53）**：任务独立 md 的 `project`/`parent`/`tags` 与项目 md 的 `tags` 引用其他 md 时写为 Obsidian wikilink `[[路径|名称]]`（如 `project: "[[PFC/projects/写作|写作]]"`、`parent: "[[PFC/items/<id>|父任务标题]]"`、`tags: ["[[PFC/tags/工作|工作]]"]`）；使用显式路径避免同名歧义，在 Obsidian 中可直接点击跳转。
- **唯一文件名（V010-54）**：设置层禁止同名项目重复；镜像层对清理非法字符后同 slug 的项目/标签自动分配 `-2`/`-3` 后缀文件名，任务 md 链接指向实际文件，避免 Obsidian 重名覆盖。
- **验证**：`npm run verify` → **182/182** 通过（新增 `tests/v010-50.test.mjs`、`tests/v010-51-52.test.mjs`、`tests/v010-53-54.test.mjs`）；隔离真实 Obsidian 1.15.1 实测自动保存、项目回顾弹窗、标签选择弹窗与截图核查，修复回顾弹窗星级溢出；`npm run deploy` 三文件哈希与 `dist/` 一致（main `13888073…` 1313122B、manifest `b67a5ca6…` 624B、styles `dc365ddb…` 242666B），未改 `community-plugins.json` 与 `PFC/Todo.md`。


## V010-55：重复任务在规划表 / 日程中显示未来实例（2026-12-17）

- 参考 Plan-To-Day 预生成实例思路，但**只在视图层投影、不向 Markdown 复制重复行**：规划表按 7 天窗口、日程按当前日/周/月可见范围，把重复任务的第 2、3 天及后续实例显示出来；Today 列表仍只显示一条原任务，底层 `PFC/Todo.md` 保持可读。
- 支持每日/每周/工作日/每月/每年/农历及高级 RepeatCfg：保持计划-截止间隔、`deadlineOffsetDays`、`repeatUntilDay`、`startDate`、暂停与 `resumeOnDay`；`afterCompletion`（完成后重复）不预生成；新建重复任务若没有计划/截止日期默认以今天为基准日（与 Plan-To-Day 一致）。
- 规划表未来卡片带「重复」徽标与虚线边框，日程事件带「· 重复」与虚线样式；未来实例为只读预览，完成按钮无效并提示「这是重复任务的预生成实例，请在原任务上完成」，规划表拖拽也被拦截；点击预览仍打开原任务详情。
- 验证：`npm run verify` → **184/184** 通过（新增 `tests/v010-55.test.mjs` 2 项）；隔离真实 Obsidian 1.15.1 实测规划表与日程明日视图 + 截图核查；`npm run deploy` 三文件与 dist 一致（main `3399E661…` 1318401B、styles `A97A126F…` 244016B、manifest `b67a5ca6…` 624B），未改 `community-plugins.json` 与 `PFC/Todo.md`。

## V010-56：项目标签改多选网格（2026-12-17）

- 参考 Plan-To-Day「列表标签」交互：编辑项目与创建项目弹窗的标签字段从手输文本框改为标签多选网格（标签实体 + 当前项目已有自定义标签，选中高亮 + 勾选图标，最多 150px 高度内滚动，无标签时提示去侧栏新建）。
- 点击标签即切换选中/取消并自动保存：编辑项目弹窗保持打开，设置与项目 md `tags` 的 Obsidian wikilink 即时更新；创建项目弹窗同步隐藏字段并随保存写入。
- 验证：`npm run verify` → **186/186** 通过（新增 `tests/v010-56.test.mjs` 2 项）；隔离真实 Obsidian 1.15.1 实测编辑/创建项目弹窗标签网格布局、点击即时保存与 Markdown 同步 + 截图核查；`npm run deploy` 三文件与 dist 一致（main `2334359E…` 1323628B、styles `169B3326…` 244995B、manifest `b67a5ca6…` 624B），未改 `community-plugins.json` 与 `PFC/Todo.md`。

## V010-57：月视图每日重复开关与顶栏入口精简（2026-12-17）

- 设置页「规划与日程」新增「月视图显示每日重复任务」开关（默认开启）：关闭后日程月视图不显示每日重复任务的未来实例，保留任务本身与其他重复规则的实例；同时补全农历/该开关的配置读写。
- 顶栏右上角移除重复的搜索图标与回收站图标，顶栏只保留撤销与视图选项；回收站移到左下角侧栏页脚，与搜索、设置并排。
- 收件箱仅保留无项目任务：在详情栏修改项目，或把待办拖到侧栏项目后，任务立即移出收件箱、更新徽标，并在项目视图可见。
- 验证：`npm run verify` → **191/191** 通过（新增 `tests/v010-57.test.mjs` 5 项）；隔离真实 Obsidian 1.15.1 实测页脚/回收站/设置页开关/月视图隐藏/收件箱归类 + 截图核查；`npm run deploy` 三文件与 dist 一致（main `1A50B5F6…` 1325085B、styles `169B3326…` 244995B、manifest `b67a5ca6…` 624B），未改 `community-plugins.json` 与 `PFC/Todo.md`。

## V010-58：顶栏精简与优先级标签（2026-12-17）

- 顶栏右上角移除撤销按钮（内部撤销栈保留）；规划表与日程视图不再显示视图选项按钮，已打开的视图选项面板在切换后自动隐藏。
- 默认属性标签改为「高优先级 / 中优先级 / 低优先级」（红/橙/蓝）：旧数据中的单个「优先级」在加载时一次性迁移，已有同名标签保留用户颜色，迁移后删除不会自动补回。
- 顶栏功能图标与视图选项图标统一 28×28px 与同一文字色，悬停反馈一致。
- 验证：`npm run verify` → **195/195** 通过（新增 `tests/v010-58.test.mjs` 4 项）；隔离真实 Obsidian 1.15.1 实测旧数据迁移、侧栏属性标签、顶栏四图标同色、规划表/日程无视图选项 + 截图核查；`npm run deploy` 三文件与 dist 一致（main `cab4347d…` 1326973B、styles `b82ba612…` 244713B、manifest `b67a5ca6…` 624B），未改 `community-plugins.json` 与 `PFC/Todo.md`，Markdown 结构未变。

## V010-58 补记：清理已停用快捷键帮助遗留（2026-12-17）

- 插件已不提供键盘快捷键（仅保留 Esc 关闭弹层），本次删除不可达的快捷键帮助弹窗、旧文案「可在设置 → 快捷键中自定义」、失效 action/`?` 死代码及专用 CSS，并清理设置页死校验分支。
- 设置数据中的历史快捷键字段保留以兼容旧 `data.json`，不影响现有配置。
- 验证：`npm run verify` → **197/197** 通过（新增 `tests/v010-59.test.mjs` 2 项）；隔离真实 Obsidian 1.15.1 实测主界面无帮助入口、按 `?` 无旧弹窗、设置页四个 tab 无「快捷键」文字/输入项 + 截图核查；`npm run deploy` 三文件与 dist 一致（main `b37661c6…` 1321227B、styles `612bb181…` 243778B、manifest `b67a5ca6…` 624B），未改 `community-plugins.json` 与 `PFC/Todo.md`。

## V010-60：工程可维护性与真实桌面端完整 E2E（2026-12-17）

- **样式模块化**：`styles.css` 拆为 `src/styles/01-foundation.css` … `08-late-iterations.css`；`scripts/build.mjs` 的 `buildStyles()` 负责拼接并同步根 `styles.css` 与 `dist/styles.css`，`--watch` 同步监听样式模块。
- **主视图拆分（行为保持）**：`src/ui/pfc-todo-view.ts` 抽出 `view-types.ts` / `format-helpers.ts` / `dom-helpers.ts` / `view-helpers.ts` / `notes-renderer.ts`，纯 helper 不依赖 Obsidian 与主视图。
- **护栏测试**：新增 `tests/maintainability.test.mjs` 4 项（主视图行数与拆分约束、纯 helper 依赖方向、CSS 源模块与产物一致且单模块 ≤1750 行、格式化与备注安全渲染）。
- **真实桌面端 E2E**：新增 `scripts/e2e/obsidian-harness.mjs`（隔离临时 Vault + 独立 user-data-dir 启动真实 Obsidian，CDP 驱动并清理）；重写 `scripts/acceptance-obsidian.mjs`，55 项覆盖启动空态、任务/项目/文件夹/标签 Markdown 镜像、Add bar 短语法、各视图、详情栏、备注写回、子任务、行内编辑、右键菜单、删除撤销、看板/矩阵/自定义视图、重复/时间/截止/提醒、工作日志 CSV、专注模式、完成一天、设置页四页签、外部修改刷新、禁用重启用持久化与卸载后 Markdown 完整；全程 0 运行时/控制台错误、0 外部 HTTP(S) 请求。
- **验收中发现并修复**：① 备注/项目复盘内的一级标题曾被误判为区块结束导致回读截断（`src/storage/notes-section.ts`，补回归测试）；② 空态与顶栏添加按钮残留已移除的 `Shift+A` 文案；③ 详情栏子任务已完成勾选不可见（补 CSS 与 computed style 断言）。
- 验证：`npm run verify` → **202/202** 通过；真实 Obsidian 1.15.1 桌面端 `$env:CDP_PORT='9347'; node scripts\acceptance-obsidian.mjs` → **55/55、0 失败**，截图见 `acceptance/screenshots/current-01…07.png`；`npm run deploy` 三文件与 dist 一致（main `8166f676…` 1321085B、styles `0b85cd20…` 245177B、manifest `b67a5ca6…` 624B），`community-plugins.json` 与空 `PFC/Todo.md` 哈希未变。移动端按用户要求未执行真机验收。

## V010-61：数据模型收口（schema v2，Markdown-first，2026-12-17）

按“事实所有权”收口多份表示并存与备注单向同步问题（本次不新增功能）：

- **`PFC/Todo.md`**：任务结构字段（`pfc_id`/标题/状态/顺序/父子/日期/优先级/项目与标签引用/重复/估时/工作日志等）唯一权威；不再写入 `meta.notes`，备注只保留引用关系，不再双写。
- **`PFC/items/<taskId>.md`**：任务备注唯一权威，用户/Agent 直接编辑 `## 备注` 正文即可；YAML frontmatter 与标准任务行由 `Todo.md` 生成并标识 `owner: PFC/Todo.md`、`pfc_schema: 2`；旧版 `Todo.md` 内 `meta.notes` 在首次启动时迁移到对应任务 Markdown 并从 `Todo.md` 行中剥离。
- **`PFC/projects/*.md`、`PFC/tags/*.md`**：项目/标签实体唯一权威存储（`type: project|tag`、`pfc_schema: 2`），包含名称/颜色/图标/状态/起止日期/标签 wikilink/文件夹/分组/回顾评分/备注与标签分类等字段。
- **`.obsidian/plugins/pfc-obsidian/data.json`**：仅保存插件设置、UI 状态与回收站缓存；`dataSchemaVersion: 2` 起持久化时剥离 `projectEntities`/`tagEntities` 副本（内存中仍保留运行时投影供界面使用）。
- **统一路径**：新增 `src/core/paths.ts` 的 `resolvePfcPaths()` 从任务文件路径统一推导 `baseDir`、`Todo.md`、`items/`、`projects/`、`tags/` 目录。
- **迁移（幂等、可重试）**：启动发现 `dataSchemaVersion < 2` 时，将已有 Markdown 实体与旧 `data.json` 实体按名称合并（Markdown 优先、旧数据补全缺失项），完成默认标签种子与旧「优先级」标签迁移，合并项目分组后单次保存切到 schema v2；保存后同步写入权威 Markdown 并剥离 `data.json` 实体。迁移失败保留旧数据，下次启动重试。重开不重复改写未变化的 Markdown。
- **外部编辑监听**：`PFC/items/*.md` 修改备注/删除、`PFC/projects|tags/*.md` 修改字段/外部新建/删除/文件内改名/文件重命名均经防抖同步到运行时状态与任务引用（外部删除 items md 仅清空备注并重建镜像，不删除任务）；仅文件改名内容未变时恢复规范文件名。
- **验证**：`npm run verify` → **208/208** 通过（新增 `tests/schema-v2.test.mjs` 6 项与适配旧测试的权威存储断言）；隔离真实 Obsidian 1.15.1 桌面端 E2E → **57/57、0 失败**（新增 B5/H5b：data.json 无实体副本、重启后从 Markdown 恢复；E5：备注只写任务 md，Todo 无双写）；`npm run deploy` 三文件与 dist 一致（main `0e3cc7dd…` 1341582B、styles `0b85cd20…` 245177B、manifest `b67a5ca6…` 624B），部署前后真实库 `community-plugins.json`、`PFC/Todo.md`、`data.json` 均未改动（真实库旧 `data.json` 将在重载/重启 Obsidian 首次加载时自动完成 v2 迁移）。移动端按用户要求未测试验收。

## V010-62：界面移除「即将推出」占位功能（2026-12-17）

- 侧栏不再渲染「即将推出」分区与 5 个未开发占位按钮，点击占位弹窗逻辑一并删除；界面无「即将推出/未开发」文案。
- 命令面板不再注册 `open-my-day`/`open-timeline`/`open-suggestions`/`open-sources`/`open-ai-settings` 占位命令，只保留 `open-todo-view`。
- 设置页移除「显示未开发功能入口」复选框及其保存逻辑；旧 `data.json` 的 `showPlaceholders` 字段保留兼容读取，设为任意值也不会恢复占位界面。
- 验证：`npm run verify` → **206/206** 通过（`tests/placeholders.test.mjs` 重写为“无占位 UI/无占位命令”断言并更新布局/设置/架构测试）；隔离真实 Obsidian 1.15.1 桌面端 E2E → **58/58、0 失败**（新增 A8 断言无占位入口与「即将推出」文案），截图 `current-01-startup.png` 人工确认侧栏清爽无占位区；`npm run deploy` 三文件与 dist 一致（main `06570683…` 1329903B、styles `0b85cd20…` 245177B、manifest `b67a5ca6…` 624B）。

## PFC 四产物 demo（2026-12-18）

目标：在不破坏 v0.1.0 本地 Todo 与 schema v2 Markdown 数据模型的前提下，跑通“采集 → 15 分钟聚合 → 行程时间轴 → 规则建议草稿 → 人类/Agent 可读 Markdown”的最小闭环。**所有写入分工固定**：任务/项目/标签与 `PFC/trace` 只能由 Obsidian 插件写入；Hub 与采集端不改 Vault；规则草稿 `no_auto_write=true`。

| 产物 | 位置 | 本次 demo 状态 |
| --- | --- | --- |
| 契约 v0 | `contracts/v0/CONTRACTS.md`、`openapi.yaml`、`schemas/` | 已冻结：事件信封、时间轴、security、兼容矩阵；已补 `workout` 与 CORS（支持 Obsidian `app://obsidian.md`）。 |
| PFC Hub | `hub/pfc_hub.py`、`hub/web/`、`hub/seed_demo.py`、`hub/tests/test_hub.py` | 零第三方依赖 Python 3 服务：bootstrap/配对/吊销、Bearer 鉴权、批量 ingest 幂等与二次脱敏、拒绝音频字段、15 分钟聚合、时间轴/快照/缺口/来源状态、提醒计划、plan-context 白名单校验、规则 brief、SQLite+JSON 备份、Dashboard 与移动 PWA `/m`；5 项 API 测试全通过。 |
| Obsidian 插件 | `src/core/trace.ts`、`src/ui/pfc-timeline-view.ts`、`src/styles/10-timeline.css`、设置页 | 新增「行程时间轴」视图与命令 `open-timeline-view`：从 Hub 拉取、跳过空聚合日回退最近有数据日期、隐私模式、来源状态/缺口/事件过滤、手动刷新；自动归档 `PFC/trace/YYYYMMDD.md`（受管区块 sha256 + 保留 `## 用户备注`，未变化不重写）；Hub 不可达只读回退本地归档。设置页新增「行程时间轴（PFC Hub）」分组（Hub 地址/设备 Token/归档目录/自动归档）。 |
| Windows 桌面采集器 | `desktop/pfc_desktop_agent.py`、`desktop/README.md` | Python 3 零依赖 demo：前台窗口/应用名/空闲检测（不截屏不记键盘）、Chrome/Edge 历史只读副本、可选 AI 导出 `.md/.txt` 摘要；离线 `~/.pfc/queue.jsonl` 重试。正式 Tauri 托盘形态为后续生产化项，事件契约不变。 |
| 移动端 | `hub/web/mobile.html`（`/m`） | PWA 原型：设备配对、手动上报睡眠/使用/地点/语音摘要、查看时间轴、数字分身快捷聊天；正式 Android APK（UsageStats/定位/通知白名单/本地转写）需 Android SDK 打包，本次不覆盖真机验收。 |
| 网页端数字分身 | `hub/web/index.html`、`hub/web/app.js`、`hub/web/mobile.html`、`GET /api/v1/web/companion`、`POST /api/v1/web/companion/chat` | 网页登录后显示「hi，我是Lucas的数字分身，来和我聊聊吧」与 4 个快捷问题（今天过得怎么样 / 最近睡得好吗 / 最近都在忙什么 / 最近去过哪里）；只允许点击快捷按钮，不提供自由输入框；回复按 Hub 最近 7 天真实时间轴、睡眠、地点与通勤记录生成，强制刷新当天缓存，无数据时明确说不知道、不编造；桌面与移动网页均接入。 |
| Skill / 自动规则 | `pfc-setup/SKILL.md`、`pfc-setup/scripts/pfcctl.py`、`pfc_agent_brief.py`、`pfc-setup/templates/` | `pfcctl` 支持 doctor/plan/bootstrap/pair/status/brief/sources/backup/restore/verify/repair/rotate/install-plugin；`pfc_agent_brief.py` 定时生成 `PFC/briefs/YYYYMMDD.md`（受管区块+用户备注，不自动改任务）；提供 systemd/Caddy/cron/Windows 计划任务模板。 |
| 按需 AI（阶段 3，默认关闭） | `src/core/ai.ts`、`src/ui/pfc-timeline-view.ts`、`contracts/ai/`、`tests/ai.test.mjs` | 时间轴 AI 面板支持调整建议/日简报/快速录入/周回顾；上下文白名单（不含录音/备注/附件/工作日志）、HTML/URL 清洗、证据与 JSON schema 校验、缓存/预算/30 分钟过期、接受写入 Markdown 后可撤销、拒绝仅记录；设置页可一键 `GET /models` 获取可用模型并下拉选择快速/智能模型（保留「自定义模型…」手填）；快速模型与智能模型各自独立选择推理强度 `reasoning_effort`（默认不传，支持 `none/low/high/max`；时间轴快速/智能链路与「关于我」画像草案分别使用对应设置）；每个模型都有「发送 hi 测试」按钮，用当前模型与推理强度发送最小请求并展示回复/错误。 |
| 数据源与自动同步 | `hub/pfc_hub.py`、`src/core/data-source.ts`、`src/core/hub-sync.ts`、`pfc-setup/scripts/pfcctl.py` | 插件任务变化防抖推送 reminders/plan-context（白名单、≤60 条/64KB、不含备注/转写）；Hub 数据源适配器：小米运动健康 demo（登录 start/status/confirm、二维码）与真实 mifit 桥接；微信读书官方 Agent Gateway 真实接入（`/user` 测试、`/readdata/detail` 按自然周取近 1–30 天逐日阅读时长、写入/覆盖当日 `reading` 事件、配置 Key 后每 60 分钟自动同步）；WeRead Key 只保存在 Hub 服务器（chmod 600、只进不出仅 `***last4` 掩码），Obsidian 设置页「微信读书（可选）」提供密码框输入、保存并测试、立即同步与状态提示，不把 Key 写入 Vault/data.json 或显示在 DOM；reminders 结构化 ID/ISO 时间不被脱敏误伤。 |

### 本地快速体验

```powershell
# 1) 启动 Hub（本地 demo，数据在 hub/data）
python hub\pfc_hub.py --host 127.0.0.1 --port 8765 --data hub\data --setup-secret pfc-demo-setup

# 2) 灌入演示日 2026-12-17（26 条事件，含睡眠/位置/窗口/浏览器/录音/通知/任务/阅读/运动）
python hub\seed_demo.py --hub-url http://127.0.0.1:8765 --date 2026-12-17

# 3) 看板 / 移动 PWA
#    http://127.0.0.1:8765/?date=2026-12-17
#    http://127.0.0.1:8765/m

# 4) 配对设备 / 验证 / 生成晨报草稿
python pfc-setup\scripts\pfcctl.py --hub http://127.0.0.1:8765 bootstrap --setup-secret pfc-demo-setup --save
python pfc-setup\scripts\pfcctl.py pair --hub http://127.0.0.1:8765 --device-name "Obsidian 桌面" --source obsidian
python pfc-setup\scripts\pfcctl.py doctor --hub http://127.0.0.1:8765 --json
python pfc-setup\scripts\pfcctl.py verify --hub http://127.0.0.1:8765 --json
python pfc-setup\scripts\pfcctl.py brief --hub http://127.0.0.1:8765 --date yesterday --kind morning
python pfc-setup\scripts\pfc_agent_brief.py --hub http://127.0.0.1:8765 --token <device_token> --date yesterday --kind morning --vault "<Vault路径>"

# 5) 桌面采集器单次验证（持续运行去掉 --once；--ai-export-dir 可选）
python desktop\pfc_desktop_agent.py --once --hub-url http://127.0.0.1:8765 --token <device_token> --json
```

### Markdown 数据格式

- **`PFC/trace/YYYYMMDD.md`**：`type: trace` frontmatter + 受管区块 `<!-- pfc:managed:start sha256=... --> ... <!-- pfc:managed:end -->` + `## 用户备注`；受管区含当天总结、时间轴、来源状态、缺口。Agent 可直接读取 frontmatter、表格化/列表化受管区；用户手写备注永不被覆盖。
- **`PFC/briefs/YYYYMMDD.md`**：`type: pfc-brief` + `no_auto_write: true` + 受管区块 + `## 用户备注`；包含当天摘要、带 evidence 的建议草案、近 7 天概览与待确认清单。
- **插件设置 `data.json`**：新增 `hubUrl`、`hubToken`、`traceFolder`、`hubAutoArchive`（Token 不写入 Markdown）；`dataSchemaVersion: 2` 的实体剥离策略不变。

### 验证记录（2026-12-18）

- 验收证据（2026-12-18 阶段 3 补齐）：`npm run verify` **218/218** 通过（含 `tests/ai.test.mjs` 4 项、`tests/hub-sync.test.mjs` 3 项与刷新契约）；真实 Obsidian 桌面端隔离 E2E **62/62、0 运行/控制台错误**（J1–J4：时间轴拉取/归档保留备注/隐私过滤/自动推送白名单且不含备注）；`python hub\tests\test_hub.py` **9/9**；`pfcctl plan/sources/rotate/restore/repair` 本地实测通过并部署真实知识库。未完成边界与 ECS/Tauri/Android/定时 AI worker 说明见 `acceptance/v0.2-demo-acceptance.md`。
- 真实 Obsidian 1.15.1 桌面端隔离 Vault E2E：**63/63、0 运行错误、0 控制台错误**；仅允许本地 Hub `127.0.0.1:8765` 请求（新增 J1 打开时间轴、J2 自动归档保留手写备注、J3 隐私模式与过滤）；截图 `acceptance/screenshots/current-08-timeline.png`；移动端未测试。
- Hub：`python hub\tests\test_hub.py` → **5/5** 通过（含 CORS 预检断言）。
- 工具链路：`pfcctl doctor/verify/status/brief/backup` 与 `pfc_agent_brief.py` 实测通过（重复运行幂等、用户备注保留）；桌面采集器对临时 Hub 真实采集当前前台窗口并 `ingest/batch` 成功（`window_focus` 进入时间轴，摘要 `usage=ok`）。
- **尚未完成/明确边界**：ECS 公网部署与 HTTPS 远程实测（模板已备，本地 loopback 实测通过）；正式 Tauri 托盘程序；正式 Android APK；插件自动向 Hub 推送 plan-context/reminders 与真实 Agent 定时任务接入；移动端真机验收。这些不影响当前本地 demo 闭环，后续按 `01. 实施计划.md` 生产化。

## v0.2.0 稳定版交付（2026-12-18）

> 完整验收记录与已知边界见 `acceptance/v0.2.0-stable-acceptance.md`。

| 产物 | 版本 / 位置 | 关键结果 |
| --- | --- | --- |
| Obsidian 插件 | `0.2.0`；已部署真实 Vault（`main.js` `d6ca6481…`、`styles.css` `30fe5c8c…`、`manifest.json` `bd560051…`） | `npm run verify` **218/218**；真实 Obsidian 1.15.1 隔离 E2E **62/62**，0 运行/控制台错误；任务/项目/标签/备注/时间轴归档 Markdown-first |
| PFC Hub（ECS） | `0.2.0`；`https://siliconnomad.cn/pfc/`；`/opt/pfc/hub/pfc_hub.py` `9e92776c…` | 单测 **12/12**；`pfcctl verify` 8/8；修复 `/pfc/` 子路径脚本 404；每日 03:30 cron 备份 + 保留 30 份；备份恢复验证通过；服务重启恢复通过 |
| Windows 桌面程序 | `0.2.0`；`C:\Users\Lucas\AppData\Local\PFC\PFC Desktop.exe`（20,252,823 B，`14cb95e3…`） | 单测 **8/8**；UI 统一为 CustomTkinter 浅色紫色主题（脉冲图标、卡片、胶囊、主题日志）；修复设置变更不重启采集、设备标签被覆盖、空闲不补传离线队列、状态非原子写、日志无限增长；真实 exe UI 与远程上报 `accepted=1` |
| Android APK | `0.2.0`；`release/PFC-Android-0.2.0.apk`（62,093 B，`ac691b73…`；versionCode 3） | 签名校验通过；UI 统一为浅色紫色主题（紫色主按钮/页签/Switch、四色统计、浅色状态栏、紫色脉冲启动图标）；模拟器 API 34 实测连接、权限 6/6、手动采集、提醒安排（到点通知）→清空 0 项无残留、无 FATAL |

稳定版重点修复：远程看板子路径资源、Hub 每日备份与恢复、设备 ID 绑定、桌面配置/队列/状态/日志健壮性、Android 过期闹钟取消与版本统一。随后完成桌面与 Android UI 风格统一，对齐插件的浅色紫色卡片体系（详见验收记录第 4 节）。所有界面不显示“即将推出”占位；AI 仍默认关闭、零自动写入；Markdown 数据格式保持兼容。实体手机/国产 ROM 保活、Android 真实第三方通知正文采集、健康睡眠与自动录音仍为后续计划，详见验收记录第 4 节。

## 2026-12-18 补充：AI 用户画像「关于我」与时间轴内嵌（版本仍为 0.2.0）

- **关于我（`PFC/user`）**：新增长期画像模块，Markdown 固定为 `README.md`（Agent 更新约定）与 6 份档案：`10-profile.md` 基本画像、`20-goals.md` 目标与优先级、`30-preferences.md` 偏好与协作、`40-routines.md` 生活节律、`50-relationships.md` 关系与协作、`60-observations.md` 观察与待确认；frontmatter 固定 `pfc_user / id / title / updated`。首次打开且目录为空时创建模板；已有文件只读取不覆盖、不自动补回用户删除的文件；外部同步或 Agent 修改通过 Vault watcher 防抖刷新，编辑中不覆盖草稿，保存前检测外部更新冲突。
- **入口与布局**：左侧栏页脚顺序为 搜索 → 回收站 → 关于我 → 设置；点击「关于我」停留在当前 Todo 标签页，由右侧主界面展示画像卡片（统计：已归档档案 x/6、最近更新、待确认观察），支持内联编辑保存与从磁盘刷新。
- **行程时间轴内嵌**：点击侧栏「行程时间轴」不再新建 Obsidian 标签页，而是停在当前 Todo 标签页并切换右侧主界面；旧的独立时间轴标签会在布局就绪时自动关闭，兼容旧布局与既有测试的 `PfcTimelineView` 仅作薄包装保留。
- **验证记录**：`npm run verify` **222/222** 通过 + 构建检查通过；真实 Obsidian 1.15.1 桌面端隔离 E2E **65/65、0 失败、0 运行/控制台错误**（K1–K2 覆盖关于我入口/同标签页/6 卡片/初始化/外部写入刷新/内联编辑写回；J1–J4 覆盖内嵌时间轴/归档/隐私/自动推送；H7 覆盖卸载后 `PFC/user` 仍保留）；截图 `acceptance/screenshots/current-08-timeline.png`（内嵌时间轴）与 `current-09-profile.png`（关于我）；详见 `acceptance/v0.2.0-stable-acceptance.md` 第 5 节。
- **已配对设备的设置收起**：Android 设置页与 Windows 桌面端「连接 PFC Hub」在已配对时默认只显示「已配对 · 设备名 · Hub 地址」摘要与「重新配对 / 更换设备 ›」折叠入口，未配对自动展开；桌面 exe 20,256,559 B 与 Android APK 62,093 B 已重建并安装（版本保持 0.2.0）。
