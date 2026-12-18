# quick_capture（快速录入/拆分，fast 模型）

读取 `{{context_json}}`（kind=`quick_capture`，含 `user_input` ≤500 字与任务白名单；已清洗 HTML/URL 查询串）。

任务：把 `user_input` 整理为 1–5 条 `create_task` 提案（可拆分子任务/步骤），每条的 `evidence` 使用 `["user_input"]`（或已有任务 id）。可根据语义填写 `scheduled` / `scheduledTime` / `due` / `dueTime` / `priority` / `project` / `tags` / `timeEstimate`（1–600 分钟），不确定的字段不要猜。只出提案，不写入、不修改已有任务。

输出：仅 `{"proposals":[...]}`。