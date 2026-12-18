# weekly_review（日/周回顾与下周计划，smart 模型）

读取 `{{context_json}}`（kind=`weekly_review`，含 `period_days`、最多 7 天非录音时间轴条目、未完成任务与近 7 天已完成任务标题/日期）。

任务：最多 5 条提案：
1. 用 1–2 条 `advice` 回顾本周完成与未完成线索（引用 task id / item id），指出 1 个最该调整的模式；
2. 给出 1–3 条下周 Top 建议（可从已有任务中提出 `reschedule` / `prioritize`）。
不要编造未出现在 `period_days`、`recent_completed` 或条目里的事实；不输出医疗诊断。

输出：仅 `{"proposals":[...]}`。