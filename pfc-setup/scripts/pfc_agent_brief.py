#!/usr/bin/env python3
"""定时规则闭环：读取 Hub 时间轴与规则建议，生成人类/Agent 可读的 Markdown 简报（不自动改任务）。

设计约束：
- 只读 Hub，不自动修改 Obsidian 任务/日程；所有建议带 evidence，等待用户或 Agent 确认后才由插件/Agent 写回。
- 输出到 Vault 的 `PFC/briefs/YYYYMMDD.md`，使用受管区块 + sha256，保留 `## 用户备注`。
- 无第三方依赖，可由 Windows 任务计划程序 / cron / Agent 定时任务调用。
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import sys
import urllib.error
import urllib.request
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any

DEFAULT_HUB = os.environ.get("PFC_HUB_URL", "http://127.0.0.1:8765")
START = "<!-- pfc:agent:start sha256={hash} -->"
END = "<!-- pfc:agent:end -->"


def req(base: str, token: str, method: str, path: str, body: Any = None) -> Any:
    headers = {"Accept": "application/json"}
    if body is not None:
        headers["Content-Type"] = "application/json"
    if token:
        headers["Authorization"] = f"Bearer {token}"
    data = None if body is None else json.dumps(body, ensure_ascii=False).encode("utf-8")
    request = urllib.request.Request(base.rstrip("/") + path, data=data, method=method, headers=headers)
    try:
        with urllib.request.urlopen(request, timeout=10) as resp:
            raw = resp.read().decode("utf-8")
            return json.loads(raw) if raw else {}
    except urllib.error.HTTPError as err:
        raw = err.read().decode("utf-8", errors="replace")
        raise SystemExit(f"HTTP {err.code}: {raw[:300]}") from None
    except urllib.error.URLError as err:
        raise SystemExit(f"无法连接 Hub：{err.reason}") from None


def resolve_date(value: str, boundary_hour: int = 4) -> str:
    if value in ("yesterday", "today", "tomorrow"):
        now = datetime.now()
        d = now.date()
        if now.hour < boundary_hour:
            d -= timedelta(days=1)
        d += timedelta(days={"yesterday": -1, "today": 0, "tomorrow": 1}[value])
        return d.isoformat()
    datetime.strptime(value, "%Y-%m-%d")
    return value


def fmt_min(v: Any) -> str:
    if v is None:
        return "无数据"
    try:
        total = int(round(float(v)))
    except Exception:
        return str(v)
    if total < 60:
        return f"{total} 分钟"
    h, m = divmod(total, 60)
    return f"{h} 小时 {m} 分" if m else f"{h} 小时"


def build_managed(day: str, brief: dict[str, Any], days: list[dict[str, Any]], recent_timelines: list[dict[str, Any]]) -> str:
    s = recent_timelines[0].get("summary", {}) if recent_timelines else {}
    lines: list[str] = [
        f"# {day} PFC 晨报 / 规则建议",
        "",
        "> 由 PFC Hub 规则生成；**仅建议，不自动写入任务或日程**。每条建议带 evidence（时间轴 item/task id），确认后才可修改。",
        "",
        "## 当天摘要",
        f"- {brief.get('summary') or '无摘要'}",
        f"- 睡眠：{fmt_min(s.get('sleep_minutes'))}；屏幕：电脑 {fmt_min(s.get('pc_minutes') or 0)} / 手机 {fmt_min(s.get('phone_minutes') or 0)}",
        f"- 出行：{fmt_min(s.get('trip_minutes') or 0)}；停留：{fmt_min(s.get('stay_minutes') or 0)}；录音：{s.get('voice_count') or 0} 条",
        "",
        "## 建议草案（待确认）",
    ]
    suggestions = brief.get("suggestions") or []
    if not suggestions:
        lines.append("- 暂无建议")
    for i, sug in enumerate(suggestions, 1):
        refs = ", ".join(sug.get("evidence") or []) or "无"
        lines.append(f"{i}. **{sug.get('title')}**（置信度 {sug.get('confidence', 'medium')}）")
        lines.append(f"   - 建议：{sug.get('detail')}")
        lines.append(f"   - 证据：`{refs}`")
        lines.append("   - 状态：待确认（Agent/用户确认后才可写入 Todo/日程）")
    lines += ["", "## 近 7 天时间轴概览"]
    if not days:
        lines.append("- 暂无历史数据")
    for d in days[:7]:
        sm = d.get("summary") or {}
        lines.append(
            f"- {d.get('date')}：事件 {d.get('items', 0)} 条 · 睡眠 {fmt_min(sm.get('sleep_minutes'))} · 待办 {sm.get('tasks_done') or 0}/{sm.get('tasks_total') or 0} · 屏幕 {fmt_min((sm.get('pc_minutes') or 0) + (sm.get('phone_minutes') or 0))}"
        )
    lines += ["", "## 下一步（由 Agent 执行前需确认）", "- [ ] 审阅以上建议，选择 1–2 条应用到今天的任务/日程", "- [ ] 更新 `PFC/trace/` 用户备注（可选）", ""]
    return "\n".join(lines)


def extract_notes(existing: str) -> str:
    idx = existing.search("## 用户备注") if hasattr(existing, "search") else existing.find("## 用户备注")
    if idx >= 0:
        after = existing[idx:]
        nl = after.find("\n")
        return after[nl + 1 :].strip() if nl >= 0 else ""
    if existing.strip() and "<!-- pfc:agent:start" not in existing:
        return existing.strip()
    return ""


def write_brief(path: Path, day: str, body: str, brief: dict[str, Any]) -> bool:
    digest = hashlib.sha256(body.encode("utf-8")).hexdigest()
    start = START.format(hash=digest)
    existing = path.read_text(encoding="utf-8") if path.exists() else None
    if existing:
        s_idx = existing.find("<!-- pfc:agent:start")
        e_idx = existing.find(END)
        if s_idx >= 0 and e_idx > s_idx and f"sha256={digest}" in existing[s_idx : s_idx + 120]:
            return False
    notes = extract_notes(existing or "")
    content = "\n".join([
        "---",
        "type: pfc-brief",
        "pfc_schema: 1",
        f"date: {day}",
        f"generated_at: {brief.get('generated_at', '')}",
        "source: pfc-hub-rule-draft",
        "no_auto_write: true",
        "---",
        "",
        start,
        body.rstrip(),
        END,
        "",
        "## 用户备注",
        "",
        notes,
        "",
    ])
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(content, encoding="utf-8")
    return True


def main() -> int:
    p = argparse.ArgumentParser(description="生成 PFC 规则建议晨报到 Vault PFC/briefs/YYYYMMDD.md")
    p.add_argument("--hub", default=os.environ.get("PFC_HUB_URL", DEFAULT_HUB))
    p.add_argument("--token", default=os.environ.get("PFC_TOKEN", ""))
    p.add_argument("--date", default="yesterday", help="YYYY-MM-DD / today / yesterday（默认昨日复盘）")
    p.add_argument("--kind", default="morning", choices=["morning", "weekly", "rule"])
    p.add_argument("--vault", help="Obsidian Vault 根目录；省略则只打印到 stdout")
    p.add_argument("--out", help="直接指定输出 Markdown 路径（优先于 --vault）")
    p.add_argument("--day-boundary-hour", type=int, default=4)
    p.add_argument("--json", action="store_true")
    args = p.parse_args()
    if not args.token:
        print("缺少 token：使用 --token 或设置环境变量 PFC_TOKEN", file=sys.stderr)
        return 2
    day = resolve_date(args.date, args.day_boundary_hour)
    brief = req(args.hub, args.token, "POST", f"/api/v1/agent/brief/{day}", {"kind": args.kind})
    days_payload = req(args.hub, args.token, "GET", "/api/v1/days?limit=7&from_today=1")
    days = days_payload.get("days", [])
    data_days = [d for d in days if (d.get("items") or 0) > 0][:3]
    timelines = [req(args.hub, args.token, "GET", f"/api/v1/timeline/{d['date']}") for d in data_days[:1]]
    body = build_managed(day, brief, days, timelines)
    out_path: Path | None = None
    if args.out:
        out_path = Path(args.out).expanduser()
    elif args.vault:
        out_path = Path(args.vault).expanduser() / "PFC" / "briefs" / f"{day.replace('-', '')}.md"
    if out_path:
        changed = write_brief(out_path, day, body, brief)
        result = {"ok": True, "date": day, "path": str(out_path), "changed": changed, "suggestions": len(brief.get("suggestions") or []), "no_auto_write": True}
        print(json.dumps(result, ensure_ascii=False) if args.json else f"已生成 {out_path}（{'已更新' if changed else '无变化跳过'}，建议 {result['suggestions']} 条，不自动写任务）")
        return 0
    if args.json:
        print(json.dumps({"date": day, "brief": brief, "body": body}, ensure_ascii=False, indent=2))
    else:
        print(body)
    return 0


if __name__ == "__main__":
    sys.exit(main())
