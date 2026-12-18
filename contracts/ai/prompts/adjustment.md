# adjustment（调整提案，smart 模型）

读取 `{{context_json}}`（kind=`adjust`，当天脱敏摘要/非录音条目/未完成任务白名单）。

任务：给出最多 5 条可执行提案，优先 `reschedule` / `prioritize` / `create_task`，可用 `advice` 补充。每条提案必须有 `rationale` 与非空 `evidence`；patch 只能包含白名单字段；`reschedule` 只改日期/时刻；`prioritize` 只改 priority；禁止建议修改备注/附件/工作日志/完成状态。

输出：仅 `{"proposals":[...]}`。