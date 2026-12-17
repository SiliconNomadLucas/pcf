#!/usr/bin/env python3
"""Seed a realistic PFC demo day into a running Hub (stdlib only)."""
from __future__ import annotations

import argparse
import json
import os
import sys
import urllib.error
import urllib.request
from datetime import date, datetime, timedelta, timezone
from pathlib import Path


def local_tz():
    return datetime.now().astimezone().tzinfo or timezone(timedelta(hours=8))


def call(base: str, method: str, path: str, body=None, token: str | None = None):
    data = None if body is None else json.dumps(body, ensure_ascii=False).encode("utf-8")
    req = urllib.request.Request(base.rstrip("/") + path, data=data, method=method)
    req.add_header("Content-Type", "application/json")
    if token:
        req.add_header("Authorization", f"Bearer {token}")
    try:
        with urllib.request.urlopen(req, timeout=10) as resp:
            return resp.status, json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as err:
        return err.code, json.loads(err.read().decode("utf-8"))


def get_token(base: str, admin_token: str | None, token_file: str | None) -> str:
    if admin_token:
        return admin_token
    if token_file and Path(token_file).exists():
        return Path(token_file).read_text(encoding="utf-8").strip()
    # try bootstrap with demo secret
    secret = os.environ.get("PFC_SETUP_SECRET", "pfc-demo-setup")
    st, body = call(base, "POST", "/api/v1/bootstrap", {"setup_secret": secret})
    if st == 200:
        return body["admin_token"]
    # try local demo session
    st, body = call(base, "GET", "/api/v1/demo/session")
    if st == 200:
        return body["admin_token"]
    raise SystemExit("无法获取 admin token：请传 --admin-token、--token-file 或设置 PFC_ADMIN_TOKEN")


def seed_events(day: str):
    tz = local_tz()

    def t(h: int, m: int = 0, s: int = 0):
        return datetime(day.year, day.month, day.day, h, m, s, tzinfo=tz).isoformat(timespec="seconds")

    def ev(eid, typ, h, m, payload, source="android", eh=None, em=None):
        item = {"event_id": f"demo-{day.strftime('%Y%m%d')}-{eid}", "type": typ, "ts": t(h, m), "source": source, "payload": payload}
        if eh is not None:
            item["end_ts"] = t(eh, em or 0)
        return item

    return [
        ev("health", "health", 7, 0, {"hours": 7.1, "steps": 6820}),
        ev("loc-home", "location", 7, 5, {"place": "家", "lat": 22.54, "lon": 114.05}, eh=8, em=20),
        ev("loc-subway", "location", 8, 20, {"mode": "地铁", "place": "公司"}, eh=8, em=55),
        ev("loc-office-am", "location", 8, 55, {"place": "公司"}, eh=12, em=0),
        ev("window-obsidian", "window", 9, 0, {"app": "Obsidian", "title": "PFC 实施计划", "minutes": 90}, source="desktop", eh=10, em=30),
        ev("window-feishu", "window", 10, 30, {"app": "飞书", "title": "设计评审与消息", "minutes": 55}, source="desktop", eh=11, em=25),
        ev("browser-doc", "browser", 11, 25, {"url": "https://example.com/pfc/contract?from=demo", "title": "PFC 契约 v0", "minutes": 15}, source="desktop"),
        ev("loc-lunch", "location", 12, 0, {"place": "公司楼下餐厅"}, eh=12, em=50),
        ev("usage-read", "usage", 12, 50, {"app": "微信读书", "minutes": 25, "source_type": "android"}),
        ev("voice-review", "voice.segment", 13, 0, {"duration_sec": 280, "summary": "下午三点设计评审，先确认时间轴首页的隐私开关与归档逻辑。", "transcript": "下午三点设计评审 先确认时间轴首页的隐私开关和归档逻辑 记得带电脑"}, eh=13, em=4),
        ev("noti-feishu", "notification", 13, 10, {"app_group": "飞书", "body": "评审提醒：15:00 开始，请提前 5 分钟入会 13800138000"}),
        ev("noti-feishu-2", "notification", 13, 12, {"app_group": "飞书", "body": "已收到周报链接 https://foo.test/a?token=secret"}),
        ev("noti-wechat", "notification", 13, 18, {"app_group": "微信", "body": "妈妈：今晚回家吃饭吗？"}),
        ev("task-weekly", "task", 14, 30, {"task_id": "demo-t1", "task_title": "写周报并发送", "task_done": True}, source="plugin"),
        ev("task-contract", "task", 15, 10, {"task_id": "demo-t2", "task_title": "确认 PFC 契约 v0", "task_done": True}, source="plugin"),
        ev("task-plan", "task", 16, 40, {"task_id": "demo-t3", "task_title": "整理行程时间轴验收清单", "task_done": False}, source="plugin"),
        ev("calendar-review", "calendar", 15, 0, {"title": "设计评审", "summary": "确认时间轴首页隐私开关与归档逻辑"}, eh=15, em=30),
        ev("window-doc", "window", 15, 30, {"app": "Obsidian", "title": "追踪契约与验收文档", "minutes": 70}, source="desktop", eh=16, em=40),
        ev("ai-summary", "ai_doc", 16, 45, {"provider": "豆包", "title": "今日复盘草稿", "summary": "汇总睡眠、任务完成与时间轴缺口"}, source="desktop"),
        ev("loc-office-pm", "location", 16, 50, {"place": "公司"}, eh=18, em=15),
        ev("workout", "workout", 18, 30, {"minutes_workout": 30}, eh=19, em=0),
        ev("loc-gym", "location", 18, 30, {"place": "健身房"}, eh=19, em=0),
        ev("loc-subway-back", "location", 19, 0, {"mode": "地铁", "place": "家"}, eh=19, em=35),
        ev("loc-home-pm", "location", 19, 35, {"place": "家"}, eh=23, em=0),
        ev("usage-phone", "usage", 20, 0, {"app": "播客", "minutes": 40, "source_type": "android"}),
        ev("read-book", "reading", 21, 0, {"title": "深度工作", "minutes_read": 30}),
    ]


def main():
    parser = argparse.ArgumentParser(description="Seed a PFC demo day")
    parser.add_argument("--hub-url", default=os.environ.get("PFC_HUB_URL", "http://127.0.0.1:8765"))
    parser.add_argument("--date", default=(date.today() - timedelta(days=1)).isoformat(), help="YYYY-MM-DD (default: yesterday)")
    parser.add_argument("--admin-token", default=os.environ.get("PFC_ADMIN_TOKEN"))
    parser.add_argument("--token-file", default=os.environ.get("PFC_TOKEN_FILE"))
    parser.add_argument("--force", action="store_true", help="delete existing demo events for that date first (not implemented in API; re-run aggregate)")
    args = parser.parse_args()
    day = date.fromisoformat(args.date)
    token = get_token(args.hub_url, args.admin_token, args.token_file)
    events = seed_events(day)
    st, res = call(args.hub_url, "POST", "/api/v1/ingest/batch", {"events": events, "device_id": "demo-seed"}, token)
    if st != 200:
        raise SystemExit(f"ingest failed: {st} {res}")
    st, tl = call(args.hub_url, "GET", f"/api/v1/timeline/{day.isoformat()}?refresh=1", token=token)
    if st != 200:
        raise SystemExit(f"timeline failed: {st} {tl}")
    st, brief = call(args.hub_url, "POST", f"/api/v1/agent/brief/{day.isoformat()}", {}, token)
    print(json.dumps({
        "ok": True, "date": day.isoformat(), "ingest": res,
        "items": len(tl.get("items", [])), "brief_suggestions": len(brief.get("suggestions", [])),
        "dashboard": f"{args.hub_url.rstrip('/')}/?date={day.isoformat()}",
    }, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()