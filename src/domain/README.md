# src/domain — 领域层

- 职责：任务/子任务、字段校验、完成语义、一层父子规则、顺序移动与删除级联等纯逻辑；不依赖 Obsidian API、无网络、无文件 IO。
- 文件：
  - `task.ts`：`Task` 模型、`createTask`、日期 `isValidDateString`、优先级/标签/标题/项目规范化。
  - `task-ops.ts`：`applyDone`（completedAt 语义）、`applyTaskPatch`、`insertTask`、`moveTask`（顶层块整块移动）、`deleteTaskSubtree`（删父级联子）、`assertValidHierarchy`。
  - `errors.ts`：`TaskValidationError` / `TaskNotFoundError` / `TaskConflictError` / `TaskWriteError`。
  - `sp-views.ts`：`getTodayDate`（日界线默认 04:00）、`parseQuickAdd`（`#tag`/`@today`/`@tomorrow`/`@YYYY-MM-DD`/`!YYYY-MM-DD`）、`buildSpView`（Today/收件箱/项目/标签/计划/全部分组 + Done 组）、`collectProjects`/`collectTags`。
  - `index.ts`：领域层统一出口。
- 归属任务：**V010-03**、**V010-04**（已完成）。
- 约束：领域层只依赖自身与 `src/core/ports.ts` 类型；不得 import `obsidian`、`storage` 实现或 `src/ui/*`（由 `tests/architecture.test.mjs` 检查）。
