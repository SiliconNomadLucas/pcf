#!/usr/bin/env python3
"""PFC Hub server (Python 3 stdlib only).

Single-user local/ECS service implementing contracts/v0:
- bootstrap + device pairing + bearer auth
- idempotent event ingest with redaction
- 15-minute timeline/snapshot aggregation + gaps/stale
- reminders, plan-context, rule-based brief drafts, backups
- static web dashboard (我的一天 / 行程时间轴)
"""
from __future__ import annotations

import argparse
import hashlib
from contextlib import closing, contextmanager
import hmac
import json
import math
import os
import re
import secrets
import sqlite3
import subprocess
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
import zipfile
from datetime import date as date_cls, datetime, timedelta, timezone
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

SCHEMA_VERSION = 1
API_VERSION = "0.2.0"
REFRESH_MINUTES = 15
TIMELINE_AGG_VERSION = 4
DEVICE_ONLINE_WINDOW_SECONDS = 120
DEVICE_RECENT_WINDOW_SECONDS = 1800
EVENT_TYPES = {
    "usage", "location", "notification", "voice.segment", "health", "workout",
    "reading", "browser", "window", "ai_doc", "task", "calendar",
}
FORBIDDEN_PAYLOAD_KEYS = {"audio", "audio_bytes", "audio_base64", "audio_path", "audioData"}
NOTIFICATION_WHITELIST = {"微信", "飞书", "短信"}
MAX_BODY = 1024 * 1024
MIFIT_BRIDGE = Path(__file__).with_name("mifit_bridge.py")
MIFIT_PYTHON_DEFAULT = "/opt/pfc/venv-mifit/bin/python"
WEREAD_GATEWAY_DEFAULT = "https://i.weread.qq.com/api/agent/gateway"
WEREAD_SKILL_VERSION = "1.0.7"
WEREAD_TIMEOUT = 15
WEREAD_AUTO_SYNC_SECONDS = 60 * 60
AGENT_PROPOSAL_KINDS = {"reschedule", "prioritize", "create_task", "advice"}
AGENT_PATCH_KEYS = {"title", "scheduled", "scheduledTime", "due", "dueTime", "priority", "project", "tags", "timeEstimate"}
AGENT_BASE_FIELDS = {
    "scheduled": "scheduled",
    "scheduledTime": "scheduled_time",
    "due": "due",
    "dueTime": "due_time",
    "priority": "priority",
    "project": "project",
    "tags": "tags",
}
AGENT_PRIORITIES = {"high", "medium", "low"}
AGENT_MAX_PENDING = 50
AGENT_MAX_TTL_DAYS = 30
AGENT_DEFAULT_TTL_DAYS = 7
AGENT_PLAN_DEFAULT_HOUR = 6
AGENT_PLAN_DEFAULT_MINUTE = 30
AGENT_AUTO_PLAN_KIND = "auto_day_plan"
AGENT_DEFAULT_TASK_MINUTES = 30
AGENT_DAY_CAPACITY_DEFAULT_MINUTES = 480
AGENT_DAY_CAPACITY_ENV = "PFC_DAY_CAPACITY_MINUTES"
AGENT_GUIDE_VERSION = "2026-12-19.2"
AGENT_CLIENT_MAX = 20
AGENT_FORBIDDEN_RAW = ("\"lat\"", "\"lon\"", "\"transcript\"", "\"coordinates\"", "\"body\"", "\"audio\"")
PROFILE_MAX_DOCS = 10
PROFILE_MAX_SECTIONS = 12
PROFILE_MAX_ITEMS_PER_SECTION = 20
PROFILE_CONTEXT_MAX_BYTES = 24 * 1024
AGENT_TASK_ID_RE = re.compile(r"^[A-Za-z0-9_.:/-]{1,120}$")
AGENT_PROPOSAL_ID_RE = re.compile(r"^prop_[a-f0-9]{6,24}$")


def local_tz() -> timezone:
    return datetime.now().astimezone().tzinfo or timezone(timedelta(hours=8))


def now_iso() -> str:
    return datetime.now(local_tz()).isoformat(timespec="seconds")


def parse_dt(value: str) -> datetime:
    if not isinstance(value, str) or not value:
        raise ValueError("invalid datetime")
    text = value.replace("Z", "+00:00")
    dt = datetime.fromisoformat(text)
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=local_tz())
    return dt.astimezone(local_tz())


def day_capacity_minutes() -> int:
    """每日可安排专注时间预算（分钟）：默认 480，可用 PFC_DAY_CAPACITY_MINUTES 在 60–1440 调整。"""
    raw = os.environ.get(AGENT_DAY_CAPACITY_ENV)
    if raw is not None and str(raw).strip() != "":
        try:
            val = int(str(raw).strip())
            if 60 <= val <= 1440:
                return val
        except (TypeError, ValueError):
            pass
    return AGENT_DAY_CAPACITY_DEFAULT_MINUTES


def task_estimate_minutes(task: Any) -> int | None:
    """从 plan_context 任务读取有效估时（1–1440 分钟）；缺失/非法返回 None。"""
    if not isinstance(task, dict):
        return None
    raw = task.get("time_estimate")
    if isinstance(raw, bool) or not isinstance(raw, (int, float)):
        return None
    if not math.isfinite(float(raw)):
        return None
    minutes = int(round(float(raw)))
    return minutes if 1 <= minutes <= 1440 else None


def calendar_busy_minutes(items: Any) -> int:
    """合并当天时间轴 calendar 条目的时间区间，返回去重后的固定日程占用分钟数。"""
    if not isinstance(items, list):
        return 0
    intervals: list[tuple[float, float]] = []
    for item in items:
        if not isinstance(item, dict) or str(item.get("kind") or "") != "calendar":
            continue
        start = end = None
        try:
            start = parse_dt(item.get("start")).timestamp()
        except Exception:
            start = None
        try:
            end = parse_dt(item.get("end")).timestamp()
        except Exception:
            end = None
        if start is not None and end is not None and end > start:
            intervals.append((start, end))
            continue
        dur = item.get("duration_minutes")
        if start is not None and isinstance(dur, (int, float)) and not isinstance(dur, bool) and dur > 0:
            intervals.append((start, start + float(dur) * 60.0))
    if not intervals:
        return 0
    intervals.sort()
    total_sec = 0.0
    cur_start, cur_end = intervals[0]
    for start, end in intervals[1:]:
        if start <= cur_end:
            cur_end = max(cur_end, end)
        else:
            total_sec += cur_end - cur_start
            cur_start, cur_end = start, end
    total_sec += cur_end - cur_start
    return int(round(total_sec / 60.0))


def compute_day_budget(
    day: str,
    timeline: dict[str, Any] | None,
    plan_context: dict[str, Any] | None,
    capacity_minutes: int | None = None,
) -> dict[str, Any]:
    """计算某日时间预算：固定日程 + 今日已排任务占用后的剩余可安排分钟数。"""
    capacity = capacity_minutes if isinstance(capacity_minutes, int) and 60 <= capacity_minutes <= 1440 else day_capacity_minutes()
    items = timeline.get("items") if isinstance(timeline, dict) else []
    calendar_minutes = calendar_busy_minutes(items)
    raw_tasks = plan_context.get("tasks") if isinstance(plan_context, dict) else None
    tasks = [
        t for t in (raw_tasks if isinstance(raw_tasks, list) else [])
        if isinstance(t, dict) and not t.get("done") and t.get("id") and t.get("title")
    ]
    scheduled_task_minutes = 0
    scheduled_task_count = 0
    untimed_scheduled_tasks = 0
    overdue_open_minutes = 0
    unscheduled_open_minutes = 0
    untimed_open_tasks = 0
    seen_today: set[str] = set()
    for task in tasks:
        est = task_estimate_minutes(task)
        effective = est if est is not None else AGENT_DEFAULT_TASK_MINUTES
        if est is None:
            untimed_open_tasks += 1
        tid = str(task.get("id") or "")
        is_today = str(task.get("scheduled") or "") == day or str(task.get("due") or "") == day
        if is_today and tid not in seen_today:
            seen_today.add(tid)
            scheduled_task_minutes += effective
            scheduled_task_count += 1
            if est is None:
                untimed_scheduled_tasks += 1
        due = str(task.get("due") or "")
        if (due and due < day) or bool(task.get("overdue")):
            overdue_open_minutes += effective
        if not task.get("scheduled") and not task.get("due"):
            unscheduled_open_minutes += effective
    remaining = max(0, capacity - calendar_minutes - scheduled_task_minutes)
    return {
        "date": day,
        "capacity_minutes": capacity,
        "calendar_minutes": calendar_minutes,
        "scheduled_task_minutes": scheduled_task_minutes,
        "scheduled_task_count": scheduled_task_count,
        "untimed_scheduled_tasks": untimed_scheduled_tasks,
        "remaining_minutes": remaining,
        "overdue_open_minutes": overdue_open_minutes,
        "unscheduled_open_minutes": unscheduled_open_minutes,
        "untimed_open_tasks": untimed_open_tasks,
        "default_task_minutes": AGENT_DEFAULT_TASK_MINUTES,
    }


def date_of(value: str) -> str:
    return parse_dt(value).date().isoformat()


def next_refresh_at(now: datetime | None = None) -> str:
    current = now or datetime.now(local_tz())
    minute = (current.minute // REFRESH_MINUTES + 1) * REFRESH_MINUTES
    base = current.replace(second=0, microsecond=0)
    if minute >= 60:
        base = base + timedelta(hours=1)
        minute -= 60
    return base.replace(minute=minute).isoformat(timespec="seconds")


def sha256_hex(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def clean_text(value: Any, limit: int = 200) -> str:
    text = "" if value is None else str(value)
    text = re.sub(r"\s+", " ", text).strip()
    # hide verification codes and long digit runs
    text = re.sub(r"\b\d{4,8}\b", "[已脱敏]", text)
    text = re.sub(r"\b\d{11,}\b", "[已脱敏]", text)
    if len(text) > limit:
        text = text[:limit] + "…"
    return text


def agent_text(value: Any, limit: int = 200) -> str:
    """Agent 提案/上下文用的温和清洗：合并空白并按长度截断，只遮罩 ≥9 位长数字（保留年份等普通数字）。"""
    text = "" if value is None else str(value)
    text = re.sub(r"\s+", " ", text).strip()
    text = re.sub(r"\d{9,}", "[已脱敏]", text)
    if len(text) > limit:
        text = text[:limit] + "…"
    return text


def strip_url(raw: Any) -> tuple[str, str]:
    text = "" if raw is None else str(raw)
    try:
        parsed = urllib.parse.urlsplit(text)
        host = parsed.netloc or parsed.path.split("/")[0]
        clean = urllib.parse.urlunsplit((parsed.scheme, parsed.netloc, parsed.path, "", ""))
        return clean[:300], strip_url_domain(host)
    except Exception:
        return clean_text(text, 300), ""


def strip_url_domain(host: str) -> str:
    host = (host or "").lower().strip()
    if host.startswith("www."):
        host = host[4:]
    return host[:120]


def redact_payload(event_type: str, payload: dict[str, Any]) -> dict[str, Any]:
    data = dict(payload or {})
    if any(key in data for key in FORBIDDEN_PAYLOAD_KEYS):
        raise ValueError("audio_not_allowed")
    if "title" in data:
        data["title"] = clean_text(data.get("title"), 200)
    if "task_title" in data:
        data["task_title"] = clean_text(data.get("task_title"), 120)
    if event_type == "notification":
        body = clean_text(data.get("body"), 200)
        body = re.sub(r"https?://\S+", "[链接已脱敏]", body)
        data["body"] = body
        group = str(data.get("app_group") or "")
        if group not in NOTIFICATION_WHITELIST:
            data["app_group"] = "其他"
    elif event_type == "voice.segment":
        data["summary"] = clean_text(data.get("summary"), 300)
        data["transcript"] = clean_text(data.get("transcript"), 1000)
        data.pop("audio_path", None)
    elif event_type in {"browser", "ai_doc"}:
        if data.get("url"):
            clean_url, host = strip_url(data.get("url"))
            data["url"] = clean_url
            if not data.get("domain"):
                data["domain"] = host
        data["title"] = clean_text(data.get("title"), 200)
    elif event_type == "window":
        data["title"] = clean_text(data.get("title"), 200)
    elif event_type == "location":
        if data.get("place"):
            data["place"] = clean_text(data.get("place"), 60)
    return data


def fmt_minutes(total: float | int) -> str:
    mins = max(0, int(round(float(total or 0))))
    if mins < 60:
        return f"{mins} 分钟"
    hours, rest = divmod(mins, 60)
    return f"{hours} 小时 {rest} 分" if rest else f"{hours} 小时"


def _haversine_m(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    from math import asin, cos, radians, sin, sqrt

    dlat = radians(lat2 - lat1)
    dlon = radians(lon2 - lon1)
    a = sin(dlat / 2) ** 2 + cos(radians(lat1)) * cos(radians(lat2)) * sin(dlon / 2) ** 2
    return 2 * 6371008.8 * asin(sqrt(a))


def _interval_union_minutes(intervals: list[tuple[datetime, datetime]]) -> int:
    valid = sorted((s, e) for s, e in intervals if e >= s)
    total = 0.0
    cur_s: datetime | None = None
    cur_e: datetime | None = None
    for s, e in valid:
        if cur_s is None or cur_e is None:
            cur_s, cur_e = s, e
            continue
        if s <= cur_e:
            if e > cur_e:
                cur_e = e
        else:
            total += (cur_e - cur_s).total_seconds()
            cur_s, cur_e = s, e
    if cur_s is not None and cur_e is not None:
        total += (cur_e - cur_s).total_seconds()
    return max(1, int(round(total / 60))) if valid else 0


def _unique_texts(values: list[str], limit: int = 4) -> list[str]:
    out: list[str] = []
    for value in values:
        text = clean_text(value, 120)
        if text and text not in out:
            out.append(text)
        if len(out) >= limit:
            break
    return out


def _compress_timeline_items(raw_items: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Merge repetitive sampler events into readable sessions.

    Raw window/usage samples arrive every minute or 15 minutes; render each
    continuous session (same app/place/notification group) as one timeline row
    while keeping exact start/end, active minutes and source refs.
    """
    clusters: list[list[dict[str, Any]]] = []
    active: dict[str, list[dict[str, Any]]] = {}
    for entry in sorted(raw_items, key=lambda x: (x["_start"], x["_end"], x["kind"])):
        key = entry.get("_merge_key")
        if key and key in active:
            prev = active[key][-1]
            gap = (entry["_start"] - prev["_end"]).total_seconds()
            if gap <= float(entry.get("_merge_gap") or 0):
                active[key].append(entry)
                continue
        cluster = [entry]
        clusters.append(cluster)
        if key:
            active[key] = cluster

    clusters.sort(key=lambda c: (c[0]["_start"], c[-1]["_end"]))
    out: list[dict[str, Any]] = []
    for idx, cluster in enumerate(clusters, start=1):
        first = cluster[0]
        start: datetime = first["_start"]
        end: datetime = max(x["_end"] for x in cluster)
        kind = first["kind"]
        count = len(cluster)
        duration = _interval_union_minutes([(x["_start"], x["_end"]) for x in cluster])
        active_sum = int(round(sum(float(x.get("_active") or 0) for x in cluster)))
        # Stay/trip use wall-clock union; screen sessions use measured active minutes.
        measured = active_sum if active_sum > 0 and kind in {"window_focus", "browser_highlight", "reading", "workout"} else duration
        if kind == "window_focus" and first.get("_platform") == "手机" and active_sum > 0:
            measured = active_sum
        details = _unique_texts([x.get("_detail") or "" for x in cluster])
        title = first["title"]
        summary = first["summary"]
        if kind == "stay":
            summary = f"停留约 {fmt_minutes(duration)}"
        elif kind == "trip":
            place = first.get("_place") or ""
            summary = f"前往{place}，约 {fmt_minutes(duration)}" if place else f"约 {fmt_minutes(duration)}"
        elif kind == "window_focus":
            platform = first.get("_platform") or "电脑"
            app = first.get("_app") or ""
            if platform == "手机":
                detail_suffix = f"（{count} 段采样）" if count > 1 else ""
                summary = f"活跃约 {fmt_minutes(measured)}{detail_suffix}"
            else:
                pieces = [f"共约 {fmt_minutes(measured)}" if count > 1 else f"约 {fmt_minutes(measured)}"]
                if details and not (len(details) == 1 and details[0] == app):
                    if len(details) == 1:
                        pieces.append(f"窗口：{details[0]}")
                    else:
                        pieces.append("窗口：" + "、".join(details[:2]) + (f" 等 {len(details)} 个" if len(details) > 2 else ""))
                summary = " · ".join(pieces)
        elif kind == "browser_highlight":
            domain = first.get("_domain") or ""
            pieces = [f"共约 {fmt_minutes(measured)}" if count > 1 else f"约 {fmt_minutes(measured)}"]
            if details and not (len(details) == 1 and details[0] == domain):
                pieces.append("页面：" + "、".join(details[:2]) + (f" 等 {len(details)} 个" if len(details) > 2 else ""))
            summary = " · ".join(pieces)
        elif kind == "notification":
            group = first.get("_group") or "通知"
            title = f"{group}消息" + (f" · {count} 条" if count > 1 else "")
            body = "；".join(details)
            summary = clean_text(body, 180) if body else "收到通知"
        elif kind == "reading":
            summary = f"阅读约 {fmt_minutes(measured)}"
        elif kind == "workout":
            summary = f"运动约 {fmt_minutes(measured)}"

        refs: list[str] = []
        for x in cluster:
            ref = str(x.get("ref") or "")
            if ref and ref not in refs:
                refs.append(ref)
        importance = any(bool(x.get("important")) for x in cluster) or measured >= 25
        confidence_rank = {"low": 0, "medium": 1, "high": 2}
        confidence = max((str(x.get("confidence") or "medium") for x in cluster), key=lambda c: confidence_rank.get(c, 1))
        item: dict[str, Any] = {
            "id": f"{kind}-{idx:03d}-{start.strftime('%H%M')}",
            "kind": kind,
            "start": start.isoformat(timespec="seconds"),
            "end": end.isoformat(timespec="seconds"),
            "title": title,
            "summary": summary,
            "ref": refs[0] if refs else first.get("ref", ""),
            "confidence": confidence,
            "important": importance,
        }
        if kind in {"sleep", "stay", "trip", "window_focus", "browser_highlight", "voice", "reading", "workout"}:
            item["duration_minutes"] = max(1, duration if kind in {"sleep", "stay", "trip"} else measured)
        if count > 1:
            item["occurrences"] = count
            item["refs"] = refs[:12]
        if details and kind in {"window_focus", "browser_highlight", "notification"}:
            item["details"] = details if kind != "window_focus" or len(details) <= 3 else details[:3] + [f"等 {len(details)} 个"]
        out.append(item)
    return out


def _timeline_overview(summary: dict[str, Any], items: list[dict[str, Any]]) -> tuple[str, list[dict[str, str]]]:
    """Build a compact human-readable overview plus headline from merged items."""
    overview: list[dict[str, str]] = []
    headline_parts: list[str] = []
    sleep_min = summary.get("sleep_minutes")
    sleep_item = next((i for i in items if i["kind"] == "sleep"), None)
    if isinstance(sleep_min, (int, float)) and sleep_min > 0:
        wake = ""
        if sleep_item:
            try:
                wake = parse_dt(sleep_item["end"]).strftime("%H:%M") + " 醒来 · "
            except Exception:
                wake = ""
        detail = str(sleep_item.get("summary") if sleep_item else "").strip()
        overview.append({"label": "睡眠", "text": f"{wake}{detail or f'睡眠 {fmt_minutes(sleep_min)}'}"})
        headline_parts.append(f"睡眠 {fmt_minutes(sleep_min)}")
    places = [str(p) for p in (summary.get("places_visited") or []) if p]
    if places:
        if len(places) > 1:
            route = " → ".join(places[:6]) + (" → …" if len(places) > 6 else "")
        else:
            route = f"主要在 {places[0]}"
        extra = []
        if summary.get("stay_minutes"):
            extra.append(f"停留 {fmt_minutes(summary['stay_minutes'])}")
        if summary.get("trip_minutes"):
            modes = "、".join(summary.get("trip_modes") or [])
            extra.append(f"出行 {fmt_minutes(summary['trip_minutes'])}" + (f"（{modes}）" if modes else ""))
        overview.append({"label": "行程", "text": route + (" · " + " · ".join(extra) if extra else "")})
        if len(places) >= 2:
            headline_parts.append(f"{places[0]} → {places[-1]}")
        else:
            headline_parts.append(places[0])
    pc_items = [i for i in items if i["kind"] == "window_focus" and not str(i["title"]).startswith("手机")]
    phone_items = [i for i in items if i["kind"] == "window_focus" and str(i["title"]).startswith("手机")]

    def rank_apps(group: list[dict[str, Any]]) -> list[tuple[str, int]]:
        totals: dict[str, int] = {}
        for it in group:
            name = str(it["title"]).split(" · ", 1)[-1]
            totals[name] = totals.get(name, 0) + int(it.get("duration_minutes") or 0)
        return sorted(totals.items(), key=lambda kv: (-kv[1], kv[0]))

    if summary.get("pc_minutes"):
        apps = rank_apps(pc_items)
        top = "、".join(f"{name} {fmt_minutes(mins)}" for name, mins in apps[:3])
        overview.append({"label": "电脑", "text": f"使用 {fmt_minutes(summary['pc_minutes'])}" + (f" · 主要：{top}" if top else "")})
        headline_parts.append(f"电脑 {fmt_minutes(summary['pc_minutes'])}" + (f"（{apps[0][0]}）" if apps else ""))
    if summary.get("phone_minutes"):
        apps = rank_apps(phone_items)
        top = "、".join(f"{name} {fmt_minutes(mins)}" for name, mins in apps[:2])
        overview.append({"label": "手机", "text": f"使用 {fmt_minutes(summary['phone_minutes'])}" + (f" · 主要：{top}" if top else "")})
        headline_parts.append(f"手机 {fmt_minutes(summary['phone_minutes'])}")
    if summary.get("tasks_total") is not None:
        done, total = summary.get("tasks_done") or 0, summary.get("tasks_total") or 0
        overview.append({"label": "待办", "text": f"完成 {done}/{total}" + ("，全部完成" if total and done >= total else "")})
        headline_parts.append(f"待办 {done}/{total}")
    health_bits = []
    if summary.get("workout_minutes"):
        health_bits.append(f"运动 {fmt_minutes(summary['workout_minutes'])}")
    if summary.get("reading_minutes"):
        health_bits.append(f"阅读 {fmt_minutes(summary['reading_minutes'])}")
    if health_bits:
        overview.append({"label": "健康", "text": " · ".join(health_bits)})
        headline_parts.append(" · ".join(health_bits))
    if summary.get("voice_count"):
        overview.append({"label": "语音", "text": f"{summary['voice_count']} 条记录 · 约 {fmt_minutes(summary.get('voice_minutes') or 0)}"})
    if not headline_parts:
        headline = "当天已有多源数据，但暂未形成足够的事件；可在下方时间轴查看明细。"
    else:
        headline = " · ".join(headline_parts[:5]) + "。"
    return headline, overview


def _timeline_item_minutes(item: dict[str, Any]) -> int:
    raw = item.get("duration_minutes")
    if isinstance(raw, (int, float)) and raw > 0:
        return int(round(raw))
    try:
        start = parse_dt(str(item.get("start") or ""))
        end = parse_dt(str(item.get("end") or ""))
        if end > start:
            return max(1, int(round((end - start).total_seconds() / 60)))
    except Exception:
        pass
    return 0


def _timeline_activity(item: dict[str, Any]) -> tuple[str, str, int]:
    """Return (category label, detail label, minutes) for a compressed timeline item."""
    kind = str(item.get("kind") or "")
    title = str(item.get("title") or "")
    detail = title.split(" · ", 1)[-1] if " · " in title else title
    minutes = _timeline_item_minutes(item)
    if kind == "sleep":
        return "睡眠", detail, minutes
    if kind == "stay":
        place = detail
        label = "居家停留" if place in {"家", "宿舍", "住处", "酒店"} else f"在{place}停留"
        return label, place, minutes
    if kind == "trip":
        return "外出/通勤", detail or title, minutes
    if kind == "window_focus":
        platform = "手机" if title.startswith("手机") else "电脑"
        return f"{platform}使用", detail or platform, minutes
    if kind == "browser_highlight":
        return "浏览网页", detail, minutes
    if kind == "reading":
        return "阅读", detail, minutes
    if kind == "workout":
        return "运动", detail, minutes
    if kind == "voice":
        return "录音记录", detail, 0
    if kind == "task":
        return "处理待办", detail, 0
    if kind == "calendar":
        return "日程", detail, 0
    if kind == "notification":
        return "消息通知", detail, 0
    if kind == "ai_doc":
        return "AI 对话", detail, 0
    return "活动", detail, minutes


def _rank_item_values(items: list[dict[str, Any]], *, phone: bool | None = None) -> list[tuple[str, int]]:
    totals: dict[str, int] = {}
    for item in items:
        if item.get("kind") != "window_focus":
            continue
        title = str(item.get("title") or "")
        is_phone = title.startswith("手机")
        if phone is True and not is_phone:
            continue
        if phone is False and is_phone:
            continue
        app = title.split(" · ", 1)[-1] if " · " in title else title
        totals[app] = totals.get(app, 0) + _timeline_item_minutes(item)
    return sorted(totals.items(), key=lambda kv: (-kv[1], kv[0]))


_DIGEST_NOISE_APPS = {
    "explorer", "shellhost", "startmenuexperiencehost", "searchhost", "taskbar",
    "applicationframehost", "textinputhost", "widgets", "lockapp", "progman",
    "clash verge", "pfc desktop", "systemsettings", "taskmgr",
}
_DIGEST_APP_NAMES = {
    "doubao": "豆包", "obsidian": "Obsidian", "baidunetdisk": "百度网盘",
    "baidunetdiskunite": "百度网盘", "weixin": "微信", "wechat": "微信",
    "msedge": "Edge", "chrome": "Chrome", "firefox": "Firefox", "code": "VS Code",
}


def _digest_friendly_app(raw: str) -> str:
    name = str(raw or "").strip()
    key = name.lower()
    if not name or key in _DIGEST_NOISE_APPS:
        return ""
    return _DIGEST_APP_NAMES.get(key, name[:20])


def _clip_dt_span(start: datetime, end: datetime, blocked: tuple[datetime, datetime] | None) -> tuple[datetime, datetime] | None:
    """Clip a timestamp span against the sleep interval so late-night windows cannot swallow sleep."""
    if blocked is None:
        return start, end
    b_start, b_end = blocked
    if end <= b_start or start >= b_end:
        return start, end
    if start < b_start:
        return start, b_start
    if end > b_end:
        return b_end, end
    return None


def _digest_item_group(item: dict[str, Any]) -> tuple[str, str, int]:
    """Group item into a coarse summary activity; browser windows are folded into computer use."""
    kind = str(item.get("kind") or "")
    label, detail, minutes = _timeline_activity(item)
    if kind == "browser_highlight":
        return "电脑使用", "浏览网页", minutes
    if kind == "window_focus":
        platform = "手机" if str(item.get("title") or "").startswith("手机") else "电脑"
        app = _digest_friendly_app(detail)
        return f"{platform}使用", app, minutes
    if kind in {"voice", "task", "calendar"}:
        return label, str(item.get("summary") or detail or item.get("title") or "").strip(), minutes
    return label, detail, minutes


def _digest_time_blocks(
    non_sleep: list[dict[str, Any]],
    sleep_item: dict[str, Any] | None,
) -> list[dict[str, Any]]:
    windows = (("凌晨", 0, 6), ("上午", 6, 12), ("下午", 12, 18), ("晚上", 18, 24))
    blocked: tuple[datetime, datetime] | None = None
    if sleep_item:
        try:
            s_start = parse_dt(str(sleep_item.get("start") or ""))
            s_end = parse_dt(str(sleep_item.get("end") or sleep_item.get("start") or ""))
            if s_end > s_start:
                blocked = (s_start, s_end)
        except Exception:
            blocked = None
    blocks: list[dict[str, Any]] = []
    for period, start_h, end_h in windows:
        entries: list[dict[str, Any]] = []
        for it in non_sleep:
            if it.get("kind") == "notification":
                continue
            try:
                s_dt = parse_dt(str(it.get("start") or ""))
                e_dt = parse_dt(str(it.get("end") or it.get("start") or ""))
                if e_dt < s_dt:
                    e_dt = s_dt
            except Exception:
                continue
            clipped = _clip_dt_span(s_dt, e_dt, blocked)
            if clipped is None:
                continue
            c_start, c_end = clipped
            if not (start_h <= c_start.hour < end_h):
                continue
            label, detail, minutes = _digest_item_group(it)
            entries.append({
                "item": it, "start": c_start, "end": c_end, "label": label,
                "detail": detail, "minutes": max(0, int(minutes)),
                "summary": str(it.get("summary") or "").strip(),
            })
        if not entries:
            continue
        totals: dict[str, int] = {}
        counts: dict[str, int] = {}
        details: dict[str, dict[str, int]] = {}
        for entry in entries:
            label = entry["label"]
            totals[label] = totals.get(label, 0) + entry["minutes"]
            counts[label] = counts.get(label, 0) + 1
            detail = entry["detail"]
            if detail:
                details.setdefault(label, {})
                details[label][detail] = details[label].get(detail, 0) + max(entry["minutes"], 1)
        top_label = max(totals, key=lambda key: (totals[key], counts.get(key, 0), key))
        top_minutes = totals[top_label]
        detail_rank = sorted(details.get(top_label, {}).items(), key=lambda kv: (-kv[1], kv[0]))
        detail_names = [name for name, _ in detail_rank[:4] if name]
        extra_parts: list[str] = []
        extra_labels: list[str] = []
        for label in sorted(totals, key=lambda k: (-totals[k], -counts.get(k, 0), k)):
            if label == top_label:
                continue
            if label.endswith("停留") and totals[label] < 10:
                continue
            if label == "外出/通勤" and totals[label] < 5:
                continue
            if label in {"处理待办", "录音记录", "消息通知", "日程", "AI 对话"}:
                label_details = [n for n, _ in sorted(details.get(label, {}).items(), key=lambda kv: (-kv[1], kv[0])) if n][:1]
                if label == "录音记录" and label_details:
                    part = f"录音记录：{label_details[0]}"
                else:
                    part = f"{label} {counts.get(label, 1)} 条"
            elif totals[label] > 0:
                part = f"{label} {fmt_minutes(totals[label])}"
            else:
                part = f"{label} {counts.get(label, 1)} 条"
            extra_parts.append(part)
            extra_labels.append(label)
            if len(extra_parts) >= 2:
                break
        if top_label in {"电脑使用", "手机使用"}:
            core = f"{top_label}（{'、'.join(detail_names)}）" if detail_names else top_label
            activity_summary = "、".join(detail_names) or fmt_minutes(top_minutes)
        elif top_label.endswith("停留"):
            core = top_label
            activity_summary = f"停留 {fmt_minutes(top_minutes)}" if top_minutes > 0 else top_label
        elif top_label == "外出/通勤":
            core = f"外出/通勤（{detail_names[0]}）" if detail_names else "外出/通勤"
            activity_summary = "、".join(detail_names[:2]) or fmt_minutes(top_minutes)
        else:
            core = f"{top_label}（{'、'.join(detail_names[:2])}）" if detail_names else top_label
            activity_summary = "、".join(detail_names[:2]) or f"{counts.get(top_label, 1)} 条"
        if extra_parts:
            activity_summary = f"{activity_summary} · {'，'.join(extra_parts)}"
        text = core + (f"；另有 {'、'.join(extra_parts)}" if extra_parts else "")
        first_dt = min(e["start"] for e in entries)
        last_dt = max(e["end"] for e in entries)
        kind_map = {
            "电脑使用": "window_focus", "手机使用": "window_focus", "外出/通勤": "trip",
            "阅读": "reading", "运动": "workout", "录音记录": "voice",
            "处理待办": "task", "日程": "calendar", "AI 对话": "ai_doc",
        }
        out_kind = kind_map.get(top_label, "stay" if top_label.endswith("停留") else "summary")
        blocks.append({
            "period": period,
            "range": f"{first_dt.strftime('%H:%M')}–{last_dt.strftime('%H:%M')}",
            "label": top_label,
            "text": clean_text(text, 120),
            "details": detail_names,
            "start": first_dt.isoformat(timespec="seconds"),
            "end": last_dt.isoformat(timespec="seconds"),
            "kind": out_kind,
            "summary": clean_text(activity_summary, 110),
        })
    return blocks


def _timeline_digest(
    day: str,
    summary: dict[str, Any],
    items: list[dict[str, Any]],
    history: list[dict[str, Any]],
) -> dict[str, Any]:
    """Build a glanceable daily digest: state recognition, time blocks, behavioral inference,
    context understanding and long-term pattern discovery. Pure function over timeline data."""
    ordered = sorted(items, key=lambda it: str(it.get("start") or ""))
    sleep_item = next((it for it in ordered if it.get("kind") == "sleep"), None)
    non_sleep = [it for it in ordered if it.get("kind") != "sleep"]

    states: list[dict[str, str]] = []
    wake_time = ""
    sleep_time = ""
    if sleep_item:
        try:
            wake_time = parse_dt(str(sleep_item.get("end") or "")).strftime("%H:%M")
            sleep_time = parse_dt(str(sleep_item.get("start") or "")).strftime("%H:%M")
        except Exception:
            pass
    if wake_time:
        states.append({"label": "起床", "value": wake_time})
    elif isinstance(summary.get("sleep_minutes"), (int, float)) and summary.get("sleep_minutes"):
        states.append({"label": "睡眠", "value": fmt_minutes(summary["sleep_minutes"])})
    if sleep_time:
        states.append({"label": "入睡", "value": sleep_time})

    contributions: list[tuple[str, int]] = []
    for label, key in (
        ("电脑使用", "pc_minutes"),
        ("手机使用", "phone_minutes"),
        ("外出/通勤", "trip_minutes"),
        ("阅读", "reading_minutes"),
        ("运动", "workout_minutes"),
    ):
        value = summary.get(key)
        if isinstance(value, (int, float)) and value > 0:
            contributions.append((label, int(round(value))))
    if isinstance(summary.get("stay_minutes"), (int, float)) and summary["stay_minutes"] > 0:
        contributions.append(("固定场所停留", int(round(summary["stay_minutes"]))))
    if contributions:
        top_label, top_value = max(contributions, key=lambda kv: kv[1])
        states.append({"label": "主要状态", "value": f"{top_label} {fmt_minutes(top_value)}"})
    elif non_sleep:
        top_label, _, _ = _timeline_activity(non_sleep[0])
        states.append({"label": "主要状态", "value": top_label})

    last_item = next((it for it in reversed(non_sleep) if it.get("kind") != "notification"), None)
    if last_item:
        last_label, last_detail, _ = _timeline_activity(last_item)
        suffix = last_detail if last_detail and last_detail not in last_label else ""
        states.append({
            "label": "末次状态",
            "value": f"{last_label}{(' · ' + suffix) if suffix else ''}",
        })

    # Time blocks: summary-oriented rows with noise apps filtered and sleep-overlap clipped.
    raw_blocks = _digest_time_blocks(non_sleep, sleep_item)
    blocks: list[dict[str, Any]] = []
    activities: list[dict[str, Any]] = []
    for block in raw_blocks:
        blocks.append({
            "period": block["period"],
            "range": block["range"],
            "label": block["label"],
            "text": block["text"],
        })
        activities.append({
            "kind": block["kind"],
            "title": block["label"],
            "summary": block["summary"],
            "start": block["start"],
            "end": block["end"],
        })
    sleep_min_val = summary.get("sleep_minutes")
    if sleep_item:
        try:
            s_start = parse_dt(str(sleep_item.get("start") or ""))
            s_end = parse_dt(str(sleep_item.get("end") or sleep_item.get("start") or ""))
            if s_end > s_start:
                summary_parts = [fmt_minutes(sleep_min_val) if isinstance(sleep_min_val, (int, float)) and sleep_min_val > 0
                                 else str(sleep_item.get("summary") or "睡眠").strip()]
                if wake_time:
                    summary_parts.append(f"{wake_time} 起床")
                steps_val = summary.get("steps")
                if isinstance(steps_val, (int, float)) and steps_val > 0:
                    summary_parts.append(f"步数 {int(round(steps_val))}")
                activities.append({
                    "kind": "sleep",
                    "title": "睡眠",
                    "summary": " · ".join(part for part in summary_parts if part),
                    "start": s_start.isoformat(timespec="seconds"),
                    "end": s_end.isoformat(timespec="seconds"),
                })
        except Exception:
            pass
    activities.sort(key=lambda row: str(row.get("start") or ""))

    inferences: list[str] = []
    pc_min = int(summary.get("pc_minutes") or 0)
    phone_min = int(summary.get("phone_minutes") or 0)
    if pc_min >= 30 or phone_min >= 30:
        pc_apps = _rank_item_values(ordered, phone=False)
        phone_apps = _rank_item_values(ordered, phone=True)
        if pc_min >= phone_min and pc_min >= 30:
            app_text = f"，以 {pc_apps[0][0]} 为主" if pc_apps else ""
            inferences.append(f"电脑使用 {fmt_minutes(pc_min)}{app_text}，推断以桌面工作/学习为主。")
        else:
            app_text = f"，以 {phone_apps[0][0]} 为主" if phone_apps else ""
            inferences.append(f"手机使用 {fmt_minutes(phone_min)}{app_text}，推断以移动端沟通或碎片浏览为主。")
    places = [str(p) for p in (summary.get("places_visited") or []) if p]
    trip_min = int(summary.get("trip_minutes") or 0)
    if len(places) >= 2 or trip_min >= 20:
        route = " → ".join(places[:4]) if places else "起点 → 终点"
        modes = "、".join(summary.get("trip_modes") or [])
        inferences.append(
            f"{route}，出行 {fmt_minutes(trip_min)}" + (f"（{modes}）" if modes else "") + "，推断当天有通勤或外出安排。"
        )
    elif len(places) == 1 and int(summary.get("stay_minutes") or 0) >= 120:
        inferences.append(f"主要停留在 {places[0]}，推断以固定场所活动为主。")
    if int(summary.get("workout_minutes") or 0) or int(summary.get("reading_minutes") or 0):
        bits = []
        if summary.get("workout_minutes"):
            bits.append(f"运动 {fmt_minutes(summary['workout_minutes'])}")
        if summary.get("reading_minutes"):
            bits.append(f"阅读 {fmt_minutes(summary['reading_minutes'])}")
        inferences.append("、".join(bits) + "，推断有主动健康或学习安排。")
    if summary.get("tasks_total") is not None:
        done, total = int(summary.get("tasks_done") or 0), int(summary.get("tasks_total") or 0)
        if total:
            inferences.append(f"待办完成 {done}/{total}，推断当天有计划执行记录。")
    if int(summary.get("voice_count") or 0):
        inferences.append(f"录音 {summary['voice_count']} 条，推断包含会议、备忘或灵感记录。")
    if not inferences:
        inferences.append("当天记录较少，暂不足以判断稳定行为模式。")

    context: list[str] = []
    try:
        dt = date_cls.fromisoformat(day)
        weekday = "一二三四五六日"[dt.weekday()]
        context.append(f"周{weekday}{'（周末）' if dt.weekday() >= 5 else '（工作日）'}")
    except Exception:
        pass
    if summary.get("first_place") or summary.get("last_place"):
        start_place = summary.get("first_place") or "未知"
        end_place = summary.get("last_place") or "未知"
        context.append(f"活动范围：{start_place} → {end_place}" + (f"（{len(places)} 个地点）" if places else ""))
    source_labels = {"health": "健康", "location": "位置", "usage": "使用"}
    sources = summary.get("sources") if isinstance(summary.get("sources"), dict) else {}
    missing = [label for key, label in source_labels.items() if sources.get(key) != "ok"]
    if missing and sources:
        context.append(f"缺少{'、'.join(missing)}数据，判断仅基于已有记录。")
    elif sources:
        context.append("健康、位置、使用数据齐全。")

    patterns: list[str] = []
    history_days = [entry for entry in history if isinstance(entry.get("summary"), dict)]
    hist_sleep = []
    hist_wake: list[int] = []
    hist_places: dict[str, int] = {}
    hist_apps: dict[str, int] = {}
    for entry in history_days:
        hs = entry.get("summary") or {}
        val = hs.get("sleep_minutes")
        if isinstance(val, (int, float)) and val > 0:
            hist_sleep.append(float(val))
        for it in entry.get("items") or []:
            if not isinstance(it, dict):
                continue
            if it.get("kind") == "sleep":
                try:
                    d = parse_dt(str(it.get("end") or "")).astimezone(local_tz())
                    hist_wake.append(d.hour * 60 + d.minute)
                except Exception:
                    pass
            elif it.get("kind") == "window_focus":
                app = str(it.get("title") or "").split(" · ", 1)[-1]
                if app:
                    hist_apps[app] = hist_apps.get(app, 0) + _timeline_item_minutes(it)
        fp = str(hs.get("first_place") or "")
        if fp:
            hist_places[fp] = hist_places.get(fp, 0) + 1
    if len(hist_sleep) >= 2:
        avg_sleep = sum(hist_sleep) / len(hist_sleep)
        line = f"近 {len(hist_sleep)} 天平均睡眠 {fmt_minutes(avg_sleep)}"
        today_sleep = summary.get("sleep_minutes")
        if isinstance(today_sleep, (int, float)) and today_sleep > 0:
            diff = float(today_sleep) - avg_sleep
            if abs(diff) >= 15:
                line += f"，今天{'多' if diff > 0 else '少'} {fmt_minutes(abs(diff))}"
        patterns.append(line + "。")
    if len(hist_wake) >= 2:
        avg_wake = int(round(sum(hist_wake) / len(hist_wake)))
        patterns.append(f"近 {len(hist_wake)} 天平均 {avg_wake // 60:02d}:{avg_wake % 60:02d} 起床。")
    if len(history_days) >= 2 and hist_places:
        place, count = max(hist_places.items(), key=lambda kv: (kv[1], kv[0]))
        if count >= 2:
            patterns.append(f"近 {len(history_days)} 天有 {count} 天主要在 {place}。")
    if len(history_days) >= 2 and hist_apps:
        app, minutes = max(hist_apps.items(), key=lambda kv: (kv[1], kv[0]))
        if minutes >= 30:
            patterns.append(f"近期最常用应用：{app}（累计 {fmt_minutes(minutes)}）。")
    if not history_days:
        patterns.append("暂无历史数据；连续记录 3 天后可识别长期规律。")
    elif len(patterns) < 2 and len(history_days) < 2:
        patterns.append(f"已有 {len(history_days)} 天历史记录，继续积累可识别更稳定的长期规律。")
    if not patterns:
        patterns.append("已有历史记录，暂未发现明显规律。")

    headline = ""
    brief = ""
    if ordered:
        pieces: list[str] = []
        if wake_time:
            pieces.append(f"{wake_time} 起床")
        labels = [b["label"] for b in blocks]
        if labels and len(set(labels)) == 1:
            pieces.append(f"全天以{labels[0]}为主")
        else:
            for block in blocks[:2]:
                pieces.append(f"{block['period']}以{block['label']}为主")
        if sleep_time and sleep_item:
            pieces.append(f"{sleep_time} 入睡")
        if not pieces:
            pieces.append(str(ordered[0].get("title") or "当天有活动记录"))
        headline = clean_text("，".join(pieces) + "。", 160)

        first_parts: list[str] = []
        if wake_time:
            first_parts.append(f"{wake_time} 起床")
        if sleep_time:
            first_parts.append(f"{sleep_time} 入睡")
        sleep_val = summary.get("sleep_minutes")
        if isinstance(sleep_val, (int, float)) and sleep_val > 0:
            first_parts.append(f"睡眠 {fmt_minutes(sleep_val)}")
        steps_val = summary.get("steps")
        if isinstance(steps_val, (int, float)) and steps_val > 0:
            first_parts.append(f"步数 {int(round(steps_val))}")
        second_parts: list[str] = []
        if blocks:
            label_counts: dict[str, int] = {}
            for block in blocks:
                label_counts[block["label"]] = label_counts.get(block["label"], 0) + 1
            main_label = max(label_counts, key=lambda k: (label_counts[k], k))
            main_periods = [b["period"] for b in blocks if b["label"] == main_label]
            period_text = "、".join(main_periods)
            if main_label in {"电脑使用", "手机使用"}:
                seen_apps: list[str] = []
                for act in activities:
                    if act.get("title") != main_label:
                        continue
                    head = str(act.get("summary") or "").split(" · ", 1)[0]
                    for name in head.split("、"):
                        if name and name not in seen_apps:
                            seen_apps.append(name)
                app_suffix = f"（{'、'.join(seen_apps[:4])}）" if seen_apps else ""
                second_parts.append(f"{period_text}以{main_label}为主{app_suffix}")
            elif main_label.endswith("停留"):
                second_parts.append(f"{period_text}{main_label}")
            else:
                second_parts.append(f"{period_text}以{main_label}为主")
        trip_min = int(summary.get("trip_minutes") or 0)
        stay_min = int(summary.get("stay_minutes") or 0)
        if len(places) >= 2 or trip_min >= 20:
            second_parts.append(f"活动范围 {places[0] if places else summary.get('first_place') or '起点'} → {places[-1] if places else summary.get('last_place') or '终点'}")
        elif len(places) == 1 and stay_min >= 30:
            second_parts.append(f"主要在 {places[0]} 活动")
        if summary.get("tasks_total"):
            second_parts.append(f"待办完成 {int(summary.get('tasks_done') or 0)}/{int(summary.get('tasks_total') or 0)}")
        health_bits: list[str] = []
        if summary.get("workout_minutes"):
            health_bits.append(f"运动 {fmt_minutes(summary['workout_minutes'])}")
        if summary.get("reading_minutes"):
            health_bits.append(f"阅读 {fmt_minutes(summary['reading_minutes'])}")
        if summary.get("voice_count"):
            health_bits.append(f"录音 {summary['voice_count']} 条")
        if health_bits:
            second_parts.append("、".join(health_bits))
        sentence_one = "，".join(first_parts) + "。" if first_parts else ""
        sentence_two = "，".join(second_parts) + "。" if second_parts else ""
        brief = clean_text((sentence_one + sentence_two).strip(), 220)
    else:
        headline = "当天暂无事件记录。"
        brief = "当天暂无事件记录。"

    return {
        "version": 2,
        "headline": headline,
        "brief": brief,
        "states": states,
        "blocks": blocks,
        "activities": activities,
        "inferences": inferences[:4],
        "context": context[:3],
        "patterns": patterns[:3],
    }


PHONE_LOCATION_SOURCES = {"android", "phone", "mobile", "ios"}


def _is_phone_location_event(
    source: Any,
    payload: Any,
    *,
    device_source: Any = None,
    auth_source: Any = None,
) -> bool:
    """轨迹点只认手机端同步的数据；电脑端、模拟器和非 GPS 定位一律忽略。

    - 设备令牌的授权来源必须是手机（admin 手工导入时回退看事件 source）
    - 事件 source 与 payload.source_type（若有）必须是手机来源
    - payload.emulator/virtual 为真、或明确使用 network 等非 GPS provider 时忽略
    """
    source_text = str(source or "").strip().lower()
    device_text = str(device_source or "").strip().lower()
    auth_text = str(auth_source or "").strip().lower()
    if device_text and device_text != "admin" and device_text not in PHONE_LOCATION_SOURCES:
        return False
    if auth_text and auth_text != "admin" and auth_text not in PHONE_LOCATION_SOURCES:
        return False
    if source_text not in PHONE_LOCATION_SOURCES:
        return False
    data = payload if isinstance(payload, dict) else {}
    payload_source = str(data.get("source_type") or "").strip().lower()
    if payload_source and payload_source not in PHONE_LOCATION_SOURCES:
        return False
    if data.get("emulator") is True or data.get("is_emulator") is True or data.get("virtual") is True:
        return False
    provider = str(data.get("provider") or "").strip().lower()
    if provider and provider not in {"gps", "fused_gps"}:
        return False
    return True


def classify_device_category(source: Any) -> str:
    text = str(source or "").lower()
    if any(k in text for k in ("android", "phone", "mobile", "ios")):
        return "phone"
    if any(k in text for k in ("desktop", "windows", "win", "macos", "mac", "pc", "computer", "linux")):
        return "computer"
    if any(k in text for k in ("obsidian", "plugin", "vault")):
        return "plugin"
    return "other"


class HttpError(Exception):
    def __init__(self, status: int, code: str, message: str, details: dict[str, Any] | None = None):
        super().__init__(message)
        self.status = status
        self.code = code
        self.message = message
        self.details = details or {}


class PfcHub:
    def __init__(self, data_dir: str | Path, setup_secret: str | None = None, demo_mode: bool = True):
        self.data_dir = Path(data_dir).resolve()
        self.files_dir = self.data_dir / "files" / "timeline"
        self.backups_dir = self.data_dir / "backups"
        self.secrets_dir = self.data_dir / "secrets"
        self.mifit_dir = self.secrets_dir / "mifit"
        for folder in (self.data_dir, self.files_dir, self.backups_dir, self.secrets_dir, self.mifit_dir):
            folder.mkdir(parents=True, exist_ok=True)
        self.db_path = self.data_dir / "pfc.sqlite"
        self.setup_secret = setup_secret or os.environ.get("PFC_SETUP_SECRET") or "pfc-demo-setup"
        self.demo_mode = demo_mode
        self._mifit_threads: dict[str, threading.Thread] = {}
        self._mifit_lock = threading.RLock()
        self._mifit_last_attempt = 0.0
        self._mifit_auth_failed = False
        self._weread_lock = threading.RLock()
        self._weread_last_attempt = 0.0
        self._weread_auth_failed = False
        try:
            self.retention_days = max(7, int(os.environ.get("PFC_RETENTION_DAYS") or 90))
        except ValueError:
            self.retention_days = 90
        try:
            self.backup_keep = max(1, int(os.environ.get("PFC_BACKUP_KEEP") or 30))
        except ValueError:
            self.backup_keep = 30
        self._rate_lock = threading.Lock()
        self._rate_buckets: dict[str, list[float]] = {}
        self._lock = threading.RLock()
        self._last_prune_day: str | None = None
        self._init_db()
        self.prune_old_data(self.retention_days)

    @contextmanager
    def _connect(self):
        conn = sqlite3.connect(self.db_path, timeout=15, check_same_thread=False)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA journal_mode=WAL")
        conn.execute("PRAGMA foreign_keys=ON")
        try:
            yield conn
            conn.commit()
        except Exception:
            conn.rollback()
            raise
        finally:
            conn.close()

    def _init_db(self) -> None:
        with self._connect() as conn:
            conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS owners (
                  id INTEGER PRIMARY KEY CHECK (id = 1),
                  admin_token_hash TEXT NOT NULL,
                  created_at TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS devices (
                  id TEXT PRIMARY KEY,
                  name TEXT NOT NULL,
                  source TEXT NOT NULL DEFAULT 'client',
                  token_hash TEXT NOT NULL UNIQUE,
                  created_at TEXT NOT NULL,
                  revoked_at TEXT,
                  last_seen_at TEXT
                );
                CREATE TABLE IF NOT EXISTS pairing_codes (
                  code TEXT PRIMARY KEY,
                  expires_at TEXT NOT NULL,
                  used_at TEXT,
                  attempts INTEGER NOT NULL DEFAULT 0,
                  created_at TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS events (
                  event_id TEXT PRIMARY KEY,
                  type TEXT NOT NULL,
                  ts TEXT NOT NULL,
                  end_ts TEXT,
                  source TEXT NOT NULL,
                  device_id TEXT,
                  payload_json TEXT NOT NULL,
                  day TEXT NOT NULL,
                  received_at TEXT NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_events_day ON events(day, ts);
                CREATE INDEX IF NOT EXISTS idx_events_type ON events(type, day);
                CREATE TABLE IF NOT EXISTS source_status (
                  source TEXT PRIMARY KEY,
                  last_event_at TEXT,
                  status TEXT NOT NULL DEFAULT 'ok',
                  detail TEXT,
                  updated_at TEXT
                );
                CREATE TABLE IF NOT EXISTS timeline_days (
                  date TEXT PRIMARY KEY,
                  generated_at TEXT NOT NULL,
                  payload_json TEXT NOT NULL,
                  stale INTEGER NOT NULL DEFAULT 0,
                  error TEXT
                );
                CREATE TABLE IF NOT EXISTS daily_snapshots (
                  date TEXT PRIMARY KEY,
                  generated_at TEXT NOT NULL,
                  payload_json TEXT NOT NULL,
                  stale INTEGER NOT NULL DEFAULT 0
                );
                CREATE TABLE IF NOT EXISTS reminders (
                  id INTEGER PRIMARY KEY CHECK (id = 1),
                  updated_at TEXT NOT NULL,
                  payload_json TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS plan_context (
                  id INTEGER PRIMARY KEY CHECK (id = 1),
                  updated_at TEXT NOT NULL,
                  payload_json TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS profile_context (
                  id INTEGER PRIMARY KEY CHECK (id = 1),
                  updated_at TEXT NOT NULL,
                  payload_json TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS drafts (
                  id INTEGER PRIMARY KEY AUTOINCREMENT,
                  date TEXT NOT NULL,
                  kind TEXT NOT NULL,
                  created_at TEXT NOT NULL,
                  payload_json TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS audit (
                  id INTEGER PRIMARY KEY AUTOINCREMENT,
                  ts TEXT NOT NULL,
                  actor TEXT,
                  action TEXT NOT NULL,
                  detail TEXT
                );
                CREATE TABLE IF NOT EXISTS source_sessions (
                  id TEXT PRIMARY KEY,
                  kind TEXT NOT NULL,
                  status TEXT NOT NULL DEFAULT 'pending',
                  expires_at TEXT NOT NULL,
                  created_at TEXT NOT NULL,
                  updated_at TEXT,
                  detail TEXT
                );
                CREATE TABLE IF NOT EXISTS web_sessions (
                  token_hash TEXT PRIMARY KEY,
                  username TEXT NOT NULL,
                  created_at TEXT NOT NULL,
                  expires_at TEXT NOT NULL,
                  revoked_at TEXT
                );
                CREATE TABLE IF NOT EXISTS agent_proposals (
                  id TEXT PRIMARY KEY,
                  kind TEXT NOT NULL,
                  task_id TEXT,
                  title TEXT NOT NULL,
                  rationale TEXT NOT NULL DEFAULT '',
                  evidence_json TEXT NOT NULL DEFAULT '[]',
                  patch_json TEXT NOT NULL DEFAULT '{}',
                  base_json TEXT,
                  source TEXT NOT NULL DEFAULT 'agent',
                  fingerprint TEXT NOT NULL,
                  created_at TEXT NOT NULL,
                  expires_at TEXT NOT NULL,
                  status TEXT NOT NULL DEFAULT 'pending',
                  decided_at TEXT,
                  decision_note TEXT
                );
                CREATE INDEX IF NOT EXISTS idx_agent_proposals_status ON agent_proposals(status, created_at);
                CREATE INDEX IF NOT EXISTS idx_agent_proposals_fp ON agent_proposals(fingerprint, created_at);
                CREATE TABLE IF NOT EXISTS agent_runs (
                  id INTEGER PRIMARY KEY AUTOINCREMENT,
                  day TEXT NOT NULL,
                  kind TEXT NOT NULL,
                  trigger TEXT NOT NULL DEFAULT 'schedule',
                  ran_at TEXT NOT NULL,
                  created INTEGER NOT NULL DEFAULT 0,
                  deduped INTEGER NOT NULL DEFAULT 0,
                  limited INTEGER NOT NULL DEFAULT 0,
                  proposal_ids_json TEXT NOT NULL DEFAULT '[]',
                  UNIQUE(day, kind)
                );
                CREATE INDEX IF NOT EXISTS idx_agent_runs_day ON agent_runs(day);
                """
            )
            # 兼容旧库：agent_proposals 增加生成时基线快照 base_json（旧提案保持 NULL）
            cols = {row["name"] for row in conn.execute("PRAGMA table_info(agent_proposals)").fetchall()}
            if "base_json" not in cols:
                conn.execute("ALTER TABLE agent_proposals ADD COLUMN base_json TEXT")

    # ---------------- auth / audit ----------------
    def check_rate(self, key: str, limit: int, window_sec: float = 60.0) -> None:
        now = time.monotonic()
        with self._rate_lock:
            bucket = [t for t in self._rate_buckets.get(key, []) if now - t < window_sec]
            if len(bucket) >= limit:
                retry = max(1, int(window_sec - (now - bucket[0])))
                self._rate_buckets[key] = bucket
                raise HttpError(429, "rate_limited", "请求过于频繁，请稍后再试", {"retry_after": retry})
            bucket.append(now)
            self._rate_buckets[key] = bucket
            # 防止公网扫描/一次性 IP 使内存桶无限增长
            if len(self._rate_buckets) > 2048:
                stale = [k for k, vals in self._rate_buckets.items()
                         if not vals or now - vals[-1] >= window_sec]
                for k in stale:
                    self._rate_buckets.pop(k, None)

    def prune_old_data(self, days: int | None = None) -> dict[str, int]:
        """删除超过保留期的原始事件/时间轴/快照/草稿/审计；Vault 归档由插件保留。"""
        keep = max(7, int(days or self.retention_days))
        cutoff_day = (datetime.now(local_tz()).date() - timedelta(days=keep)).isoformat()
        counts: dict[str, int] = {}
        with self._connect() as conn:
            for table, col in (("events", "day"), ("timeline_days", "date"),
                               ("daily_snapshots", "date"), ("drafts", "date")):
                cur = conn.execute(f"DELETE FROM {table} WHERE {col} < ?", (cutoff_day,))
                counts[table] = cur.rowcount if cur.rowcount and cur.rowcount > 0 else 0
            cur = conn.execute("DELETE FROM audit WHERE ts < ?", (cutoff_day + "T00:00:00",))
            counts["audit"] = cur.rowcount if cur.rowcount and cur.rowcount > 0 else 0
            cutoff_ts = (datetime.now(local_tz()) - timedelta(days=keep)).isoformat(timespec="seconds")
            cur = conn.execute("DELETE FROM agent_proposals WHERE status<>'pending' AND created_at < ?", (cutoff_ts,))
            counts["agent_proposals"] = cur.rowcount if cur.rowcount and cur.rowcount > 0 else 0
            cur = conn.execute("DELETE FROM agent_runs WHERE day < ?", (cutoff_day,))
            counts["agent_runs"] = cur.rowcount if cur.rowcount and cur.rowcount > 0 else 0
            conn.execute("DELETE FROM web_sessions WHERE expires_at < ? OR revoked_at IS NOT NULL", (now_iso(),))
        removed_files = 0
        for f in self.files_dir.glob("*.json"):
            stem = f.stem.replace("-", "")
            if len(stem) == 8 and stem.isdigit() and f"{stem[:4]}-{stem[4:6]}-{stem[6:]}" < cutoff_day:
                try:
                    f.unlink()
                    removed_files += 1
                except OSError:
                    pass
        counts["files"] = removed_files
        self._last_prune_day = datetime.now(local_tz()).date().isoformat()
        if sum(counts.values()) > 0:
            self.audit("system", "retention.prune", json.dumps(counts, ensure_ascii=False))
        return counts

    def audit(self, actor: str, action: str, detail: str = "") -> None:
        with self._connect() as conn:
            conn.execute(
                "INSERT INTO audit(ts, actor, action, detail) VALUES (?,?,?,?)",
                (now_iso(), actor, action, detail[:500]),
            )

    def has_owner(self) -> bool:
        with self._connect() as conn:
            return conn.execute("SELECT COUNT(*) c FROM owners").fetchone()["c"] > 0

    def bootstrap(self, setup_secret: str) -> dict[str, Any]:
        if self.has_owner():
            raise HttpError(409, "already_bootstrapped", "Hub 已完成初始化，setup 接口已关闭")
        if not setup_secret or not hmac.compare_digest(setup_secret, self.setup_secret):
            raise HttpError(403, "forbidden", "setup_secret 不正确")
        token = "pfc_admin_" + secrets.token_hex(24)
        token_file = self.secrets_dir / "admin_token"
        token_file.write_text(token, encoding="utf-8")
        try:
            os.chmod(token_file, 0o600)
        except OSError:
            pass
        with self._connect() as conn:
            conn.execute(
                "INSERT INTO owners(id, admin_token_hash, created_at) VALUES (1, ?, ?)",
                (sha256_hex(token), now_iso()),
            )
        self.audit("admin", "bootstrap")
        return {"ok": True, "admin_token": token, "api_version": API_VERSION}

    def rotate_admin_token(self, actor: str) -> dict[str, Any]:
        if not self.has_owner():
            raise HttpError(409, "not_bootstrapped", "Hub 尚未初始化")
        token = "pfc_admin_" + secrets.token_hex(24)
        with self._connect() as conn:
            conn.execute("UPDATE owners SET admin_token_hash=? WHERE id=1", (sha256_hex(token),))
        token_file = self.secrets_dir / "admin_token"
        token_file.write_text(token, encoding="utf-8")
        try:
            os.chmod(token_file, 0o600)
        except OSError:
            pass
        self.audit(actor or "admin", "admin.rotate", "admin token rotated")
        return {"ok": True, "admin_token": token, "rotated_at": now_iso()}

    def _admin_token_hash(self) -> str | None:
        with self._connect() as conn:
            row = conn.execute("SELECT admin_token_hash FROM owners WHERE id=1").fetchone()
            return row["admin_token_hash"] if row else None

    def _device_by_token(self, token: str) -> dict[str, Any] | None:
        if not token:
            return None
        th = sha256_hex(token)
        with self._connect() as conn:
            row = conn.execute(
                "SELECT * FROM devices WHERE token_hash=? AND revoked_at IS NULL", (th,)
            ).fetchone()
        return dict(row) if row else None

    def authenticate(self, token: str) -> dict[str, str]:
        token = (token or "").strip()
        if token.startswith("Bearer "):
            token = token[7:].strip()
        admin_hash = self._admin_token_hash()
        if admin_hash and token and hmac.compare_digest(sha256_hex(token), admin_hash):
            return {"role": "admin", "device_id": "admin"}
        if token.startswith("pfc_web_"):
            web = self._web_session_by_token(token)
            if web:
                return {"role": "web", "device_id": "web:" + web["username"], "username": web["username"], "source": "web"}
            raise HttpError(401, "unauthorized", "网页登录已过期，请重新登录")
        dev = self._device_by_token(token)
        if dev:
            with self._connect() as conn:
                conn.execute("UPDATE devices SET last_seen_at=? WHERE id=?", (now_iso(), dev["id"]))
            return {"role": "device", "device_id": dev["id"], "device_name": dev["name"], "source": dev["source"]}
        raise HttpError(401, "unauthorized", "缺少或无效的设备令牌")

    # ---------------- 网页端账号密码登录 ----------------
    def _web_auth_file(self) -> Path:
        return self.secrets_dir / "web_auth.json"

    @staticmethod
    def _normalize_web_accounts(data: Any) -> list[dict[str, Any]]:
        """兼容旧版单账号 ``{username, salt, iterations, hash}`` 与新版 ``{accounts: [...]}``。"""
        if not isinstance(data, dict):
            return []
        raw = data.get("accounts")
        if not isinstance(raw, list):
            if data.get("username") and data.get("hash") and data.get("salt"):
                raw = [{"username": data.get("username"), "salt": data.get("salt"),
                        "iterations": data.get("iterations") or 240_000,
                        "hash": data.get("hash"), "updated_at": data.get("updated_at")}]
            else:
                raw = []
        accounts: list[dict[str, Any]] = []
        seen: set[str] = set()
        for item in raw:
            if not isinstance(item, dict):
                continue
            name = str(item.get("username") or "").strip()
            key = name.lower()
            if not name or key in seen or not item.get("hash") or not item.get("salt"):
                continue
            seen.add(key)
            accounts.append({
                "username": name,
                "salt": str(item.get("salt")),
                "iterations": int(item.get("iterations") or 240_000),
                "hash": str(item.get("hash")),
                "updated_at": item.get("updated_at"),
            })
        return accounts

    def _load_web_auth(self) -> dict[str, Any] | None:
        f = self._web_auth_file()
        if not f.exists():
            return None
        try:
            data = json.loads(f.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            return None
        accounts = self._normalize_web_accounts(data)
        if not accounts:
            return None
        updated = (data.get("updated_at") if isinstance(data, dict) else None) or max(
            (a.get("updated_at") or "" for a in accounts), default="")
        return {"accounts": accounts, "updated_at": updated}

    def _save_web_accounts(self, accounts: list[dict[str, Any]]) -> str:
        updated_at = now_iso()
        record = {"accounts": accounts, "updated_at": updated_at}
        f = self._web_auth_file()
        tmp = f.with_name(f.name + ".tmp")
        tmp.write_text(json.dumps(record, ensure_ascii=False), encoding="utf-8")
        try:
            os.chmod(tmp, 0o600)
        except OSError:
            pass
        os.replace(tmp, f)
        return updated_at

    def _web_session_by_token(self, token: str) -> dict[str, Any] | None:
        with self._connect() as conn:
            row = conn.execute(
                "SELECT * FROM web_sessions WHERE token_hash=?", (sha256_hex(token),)
            ).fetchone()
        if not row or row["revoked_at"]:
            return None
        try:
            if parse_dt(row["expires_at"]) <= datetime.now(local_tz()):
                return None
        except Exception:
            return None
        return dict(row)

    @staticmethod
    def _hash_web_password(password: str, salt_hex: str, iterations: int) -> str:
        return hashlib.pbkdf2_hmac(
            "sha256", password.encode("utf-8"), bytes.fromhex(salt_hex), iterations
        ).hex()

    def web_auth_status(self) -> dict[str, Any]:
        stored = self._load_web_auth()
        accounts = (stored or {}).get("accounts") or []
        names = [a["username"] for a in accounts]
        return {
            "configured": bool(accounts),
            "username": names[0] if names else None,
            "usernames": names,
            "updated_at": (stored or {}).get("updated_at"),
            "login_url": "/m",
        }

    def set_web_password(self, username: str, password: str, actor: str = "admin") -> dict[str, Any]:
        """新增或修改一个网页端账号（可多个账号并存，用户名不区分大小写）。"""
        username = str(username or "").strip()
        password = str(password or "")
        if not re.fullmatch(r"[A-Za-z0-9_.@\-]{1,32}", username):
            raise HttpError(400, "invalid_request", "用户名需为 1-32 位字母、数字或 . _ - @")
        if not (8 <= len(password) <= 128):
            raise HttpError(400, "invalid_request", "密码长度需为 8-128 位")
        salt = secrets.token_bytes(16).hex()
        iterations = 240_000
        record = {
            "username": username,
            "salt": salt,
            "iterations": iterations,
            "hash": self._hash_web_password(password, salt, iterations),
            "updated_at": now_iso(),
        }
        stored = self._load_web_auth()
        accounts = [a for a in ((stored or {}).get("accounts") or []) if a["username"].lower() != username.lower()]
        accounts.append(record)
        accounts.sort(key=lambda a: a["username"].lower())
        updated_at = self._save_web_accounts(accounts)
        # 改密只吊销该账号的旧会话，其它账号不受影响
        with self._connect() as conn:
            conn.execute("UPDATE web_sessions SET revoked_at=? WHERE revoked_at IS NULL AND lower(username)=lower(?)",
                         (now_iso(), username))
        self.audit(actor, "web.password.set", f"username={username}")
        return {"ok": True, "configured": True, "username": username,
                "usernames": [a["username"] for a in accounts], "updated_at": updated_at}

    def remove_web_account(self, username: str, actor: str = "admin") -> dict[str, Any]:
        """删除一个网页端账号并吊销其会话（至少保留一个账号可直接再 PUT 设置）。"""
        username = str(username or "").strip()
        if not username:
            raise HttpError(400, "invalid_request", "缺少 username")
        stored = self._load_web_auth()
        accounts = (stored or {}).get("accounts") or []
        remaining = [a for a in accounts if a["username"].lower() != username.lower()]
        if len(remaining) == len(accounts):
            raise HttpError(404, "not_found", "账号不存在")
        updated_at = self._save_web_accounts(remaining)
        with self._connect() as conn:
            conn.execute("UPDATE web_sessions SET revoked_at=? WHERE revoked_at IS NULL AND lower(username)=lower(?)",
                         (now_iso(), username))
        self.audit(actor, "web.account.remove", f"username={username}")
        return {"ok": True, "configured": bool(remaining), "usernames": [a["username"] for a in remaining],
                "updated_at": updated_at}

    def web_login(self, username: str, password: str, client_ip: str = "") -> dict[str, Any]:
        self.check_rate("web-login:" + (client_ip or "unknown"), 20)
        stored = self._load_web_auth()
        accounts = (stored or {}).get("accounts") or []
        if not accounts:
            raise HttpError(409, "web_login_not_configured", "服务器尚未设置网页登录账号密码，请先执行 pfc_hub.py --set-web-password 或调用 PUT /api/v1/web/password")
        username = str(username or "").strip()
        password = str(password or "")
        matched = next((a for a in accounts if username and a["username"].lower() == username.lower()), None)
        user_ok = matched is not None
        pass_ok = False
        if matched is not None:
            iterations = int(matched.get("iterations") or 240_000)
            candidate = self._hash_web_password(password, str(matched["salt"]), iterations)
            pass_ok = hmac.compare_digest(candidate, str(matched["hash"]))
        if not (user_ok and pass_ok):
            self.audit("web", "web.login.fail", f"user={username[:32]}")
            raise HttpError(401, "invalid_credentials", "账号或密码不正确")
        canonical = matched["username"]
        token = "pfc_web_" + secrets.token_hex(24)
        created = datetime.now(local_tz())
        expires = created + timedelta(days=30)
        with self._connect() as conn:
            conn.execute(
                "INSERT INTO web_sessions(token_hash, username, created_at, expires_at, revoked_at) VALUES (?,?,?,?,NULL)",
                (sha256_hex(token), canonical, created.isoformat(timespec="seconds"), expires.isoformat(timespec="seconds")),
            )
        self.audit("web:" + canonical, "web.login.ok")
        return {"ok": True, "token": token, "username": canonical, "role": "web",
                "expires_at": expires.isoformat(timespec="seconds")}

    def web_logout(self, token: str) -> dict[str, Any]:
        if token.startswith("Bearer "):
            token = token[7:].strip()
        with self._connect() as conn:
            conn.execute("UPDATE web_sessions SET revoked_at=? WHERE token_hash=? AND revoked_at IS NULL",
                         (now_iso(), sha256_hex(token)))
        return {"ok": True}

    def web_companion_bootstrap(self) -> dict[str, Any]:
        """网页端数字分身入口：只提供固定的快捷输入，不开放自由输入框。"""
        return {
            "owner_name": "Lucas",
            "greeting": "hi，我是Lucas的数字分身，来和我聊聊吧",
            "choices": [
                {"id": "today", "label": "今天过得怎么样？"},
                {"id": "sleep", "label": "最近睡得好吗？"},
                {"id": "busy", "label": "最近都在忙什么？"},
                {"id": "where", "label": "最近去过哪里？"},
            ],
        }

    def _companion_recent_days(self, limit: int = 7) -> list[dict[str, Any]]:
        today = datetime.now(local_tz()).date()
        days: list[dict[str, Any]] = []
        for offset in range(limit):
            day = (today - timedelta(days=offset)).isoformat()
            try:
                # 聊天回复以当前事件为准：强制重建缓存，避免刚同步的数据还停留在旧缓存里。
                tl = self.get_timeline(day, force=True)
            except Exception:
                continue
            summary = tl.get("summary") or {}
            items = tl.get("items") or []
            has_data = bool(items) or any(int(summary.get(k) or 0) > 0 for k in (
                "sleep_minutes", "pc_minutes", "phone_minutes", "trip_minutes", "stay_minutes",
                "reading_minutes", "workout_minutes", "voice_count", "total_events",
            ))
            if not has_data:
                continue
            days.append({
                "date": day,
                "items": items,
                "summary": summary,
                "digest": summary.get("digest") if isinstance(summary.get("digest"), dict) else {},
            })
        return days

    @staticmethod
    def _companion_day_label(day: str) -> str:
        try:
            d = datetime.strptime(day, "%Y-%m-%d")
        except ValueError:
            return day
        return f"{d.month}月{d.day}日"

    def web_companion_reply(self, choice_id: Any) -> dict[str, Any]:
        """按固定快捷问题生成基于 Hub 真实记录的回复；无数据时明确说不知道。"""
        choice = str(choice_id or "").strip()
        allowed = {"today", "sleep", "busy", "where"}
        if choice not in allowed:
            raise HttpError(400, "invalid_choice", "仅支持页面提供的快捷问题")
        days = self._companion_recent_days(7)
        today = datetime.now(local_tz()).date().isoformat()
        reply = ""
        if choice == "today":
            cur = next((d for d in days if d["date"] == today), None)
            if not cur:
                reply = "今天这边还没有记录到活动，可能数据还没同步，晚点再问我一次吧。"
            else:
                digest = cur["digest"]
                headline = str(digest.get("headline") or cur["summary"].get("overview") or "今天有一些活动记录").strip()
                brief = str(digest.get("brief") or "").strip()
                text = headline.rstrip("。")
                if brief and brief.rstrip("。") not in text:
                    text += "。" + brief.rstrip("。")
                reply = f"从今天的记录看，{text}。"
                if int(cur["summary"].get("sleep_minutes") or 0) >= 420:
                    reply += "睡得也还算充足。"
        elif choice == "sleep":
            nights: list[int] = []
            for d in days:
                mins = int(d["summary"].get("sleep_minutes") or 0)
                if mins <= 0:
                    for it in d["items"]:
                        if it.get("kind") == "sleep" and it.get("duration_minutes"):
                            mins = int(it.get("duration_minutes") or 0)
                            break
                if mins > 0:
                    nights.append(mins)
            if not nights:
                reply = "最近 7 天还没有同步到睡眠记录，我暂时没法判断睡得好不好，不想瞎猜。"
            else:
                avg = round(sum(nights) / len(nights))
                latest = nights[0]
                if avg >= 420:
                    comment = "从时长看睡得挺充足的"
                elif avg >= 360:
                    comment = "从时长看还算够用"
                else:
                    comment = "从时长看有点偏少，记得早点休息"
                reply = f"最近 7 天里有 {len(nights)} 天记录到睡眠，平均约 {fmt_minutes(avg)}，最近一次约 {fmt_minutes(latest)}，{comment}。"
        elif choice == "busy":
            parts: list[str] = []
            for d in days:
                digest = d["digest"]
                brief = str(digest.get("brief") or "").strip()
                if not brief:
                    headline = str(digest.get("headline") or "").strip()
                    if headline and "暂无事件" not in headline:
                        brief = headline
                if brief:
                    parts.append(f"{self._companion_day_label(d['date'])}，{brief.rstrip('。')}")
                if len(parts) >= 3:
                    break
            if not parts:
                reply = "最近 7 天还没有同步到足够的活动记录，我这边暂时说不上来你在忙什么，不想瞎猜。"
            else:
                reply = "最近几天我这边记录到的是：" + "；".join(parts) + "。"
        else:  # where
            places: list[tuple[str, str]] = []
            seen: set[str] = set()
            trip_total = 0
            any_location = False
            for d in days:
                summary = d["summary"]
                sources = summary.get("sources") if isinstance(summary.get("sources"), dict) else {}
                if sources.get("location") in ("ok", "partial", "stale"):
                    any_location = True
                trip_total += int(summary.get("trip_minutes") or 0)
                for p in (summary.get("places_visited") or []):
                    name = str(p or "").strip()
                    if not name or name in seen:
                        continue
                    if name in ("路上", "移动中", "未知地点"):
                        continue
                    seen.add(name)
                    any_location = True
                    places.append((name, d["date"]))
            if not places:
                if any_location:
                    reply = "最近 7 天没有记录到明确的地点，位置数据可能还不够完整。"
                else:
                    reply = "最近 7 天还没有同步到位置记录，我没法确定去了哪里，不想乱猜。"
            else:
                home_words = ("家", "住处", "宿舍", "酒店")
                non_home = [(p, d) for p, d in places if not any(w in p for w in home_words)]
                picked = non_home if non_home else places
                shown = "、".join(f"{p}（{self._companion_day_label(d)}）" for p, d in picked[:6])
                if non_home:
                    reply = f"最近 7 天记录到的地点有：{shown}。"
                else:
                    reply = f"最近 7 天记录里主要在家附近活动（{shown}），没有明显外出的地点。"
                if trip_total > 0:
                    reply += f"外出和通勤累计约 {fmt_minutes(trip_total)}。"
        return {
            "choice_id": choice,
            "reply": clean_text(reply, 500),
            "generated_at": now_iso(),
            "grounded_days": len(days),
        }

    def demo_session(self, client_ip: str) -> dict[str, Any]:
        if not self.demo_mode:
            raise HttpError(403, "forbidden", "demo session disabled")
        if client_ip not in ("127.0.0.1", "::1", "::ffff:127.0.0.1"):
            raise HttpError(403, "forbidden", "demo session only available on loopback")
        token_file = self.secrets_dir / "admin_token"
        if not token_file.exists():
            raise HttpError(409, "not_bootstrapped", "请先调用 /api/v1/bootstrap 初始化")
        return {"admin_token": token_file.read_text(encoding="utf-8").strip(), "api_version": API_VERSION}

    def create_pair_code(self, actor: str) -> dict[str, Any]:
        code = f"{secrets.randbelow(1_000_000):06d}"
        created = datetime.now(local_tz())
        expires = created + timedelta(minutes=10)
        created_iso = created.isoformat(timespec="seconds")
        with self._connect() as conn:
            # 生成新配对码后让旧的未使用配对码立即失效，避免页面上残留多个有效码造成误用。
            conn.execute("UPDATE pairing_codes SET used_at=? WHERE used_at IS NULL", (created_iso,))
            conn.execute(
                "INSERT OR REPLACE INTO pairing_codes(code, expires_at, used_at, attempts, created_at) VALUES (?,?,NULL,0,?)",
                (code, expires.isoformat(timespec="seconds"), created_iso),
            )
        self.audit(actor, "pair.code.create")
        return {"code": code, "expires_at": expires.isoformat(timespec="seconds")}

    def redeem_pair_code(self, code: str, device_name: str, source: str = "client") -> dict[str, Any]:
        code = str(code or "").strip()
        device_name = clean_text(device_name, 60) or "未命名设备"
        source = clean_text(source, 20) or "client"
        with self._connect() as conn:
            row = conn.execute("SELECT * FROM pairing_codes WHERE code=?", (code,)).fetchone()
            latest = row or conn.execute(
                "SELECT * FROM pairing_codes WHERE used_at IS NULL ORDER BY created_at DESC LIMIT 1"
            ).fetchone()
            if not row:
                if latest and latest["attempts"] + 1 >= 5:
                    conn.execute("UPDATE pairing_codes SET attempts=attempts+1 WHERE code=?", (latest["code"],))
                    conn.commit()
                    raise HttpError(423, "pair_locked", "配对失败次数过多，配对码已锁定")
                if latest:
                    conn.execute("UPDATE pairing_codes SET attempts=attempts+1 WHERE code=?", (latest["code"],))
                    conn.commit()
                raise HttpError(400, "invalid_request", "配对码无效")
            if row["used_at"] or parse_dt(row["expires_at"]) < datetime.now(local_tz()):
                raise HttpError(400, "invalid_request", "配对码已过期或已使用")
            if row["attempts"] >= 5:
                raise HttpError(423, "pair_locked", "配对失败次数过多，配对码已锁定")
            device_id = "dev_" + secrets.token_hex(6)
            token = "pfc_dev_" + secrets.token_hex(32)
            now = now_iso()
            conn.execute(
                "INSERT INTO devices(id, name, source, token_hash, created_at) VALUES (?,?,?,?,?)",
                (device_id, device_name, source, sha256_hex(token), now),
            )
            conn.execute("UPDATE pairing_codes SET used_at=? WHERE code=?", (now, code))
        self.audit("pair", "pair.redeem", f"{device_id}:{device_name}")
        return {"device_id": device_id, "device_name": device_name, "device_token": token}

    def list_devices(self) -> list[dict[str, Any]]:
        with self._connect() as conn:
            rows = conn.execute(
                "SELECT id, name, source, created_at, revoked_at, last_seen_at FROM devices ORDER BY created_at DESC"
            ).fetchall()
        return [dict(row) for row in rows]

    def device_status(self, auth: dict[str, str]) -> dict[str, Any]:
        """Return safe online state for server and active paired devices.

        Devices are classified into phone/computer/plugin so each client can show
        a consistent 服务器 / 电脑 / 手机 status card. No token hashes are exposed.
        """
        now = datetime.now(local_tz())
        with self._connect() as conn:
            rows = conn.execute(
                "SELECT id, name, source, created_at, last_seen_at FROM devices "
                "WHERE revoked_at IS NULL ORDER BY created_at ASC"
            ).fetchall()
        devices: list[dict[str, Any]] = []
        viewer_id = auth.get("device_id") if auth.get("role") == "device" else None
        for row in rows:
            age: float | None = None
            if row["last_seen_at"]:
                try:
                    age = max(0.0, (now - parse_dt(row["last_seen_at"])).total_seconds())
                except Exception:
                    age = None
            if age is None:
                activity = "offline"
            elif age <= DEVICE_ONLINE_WINDOW_SECONDS:
                activity = "online"
            elif age <= DEVICE_RECENT_WINDOW_SECONDS:
                activity = "recent"
            else:
                activity = "offline"
            devices.append({
                "id": row["id"],
                "name": row["name"],
                "source": row["source"],
                "category": classify_device_category(row["source"]),
                "activity": activity,
                "online": activity == "online",
                "last_seen_at": row["last_seen_at"],
                "created_at": row["created_at"],
                "is_current": bool(viewer_id and row["id"] == viewer_id),
            })
        return {
            "server": {"status": "online", "time": now.isoformat(timespec="seconds"), "api_version": API_VERSION},
            "online_window_seconds": DEVICE_ONLINE_WINDOW_SECONDS,
            "recent_window_seconds": DEVICE_RECENT_WINDOW_SECONDS,
            "viewer": {"role": auth.get("role"), "device_id": viewer_id, "source": auth.get("source")},
            "devices": devices,
        }

    def revoke_device(self, device_id: str, actor: str) -> dict[str, Any]:
        with self._connect() as conn:
            row = conn.execute("SELECT id FROM devices WHERE id=?", (device_id,)).fetchone()
            if not row:
                raise HttpError(404, "not_found", "设备不存在")
            conn.execute("UPDATE devices SET revoked_at=? WHERE id=?", (now_iso(), device_id))
        self.audit(actor, "device.revoke", device_id)
        return {"ok": True, "device_id": device_id}

    # ---------------- external agents (豆包工作 / WorkBuddy 等) ----------------
    def create_agent_client(self, name: Any, actor: str) -> dict[str, Any]:
        """为外部 Agent 签发专用 source=agent 令牌；明文只返回这一次，库内仅存哈希。"""
        client_name = agent_text(name, 60) or "外部 Agent"
        with self._lock:
            with self._connect() as conn:
                active = conn.execute(
                    "SELECT COUNT(*) AS n FROM devices WHERE source='agent' AND revoked_at IS NULL"
                ).fetchone()["n"]
                if active >= AGENT_CLIENT_MAX:
                    raise HttpError(409, "too_many_agent_clients", f"外部 Agent 客户端已达上限 {AGENT_CLIENT_MAX} 个，请先撤销不用的客户端")
                device_id = "dev_" + secrets.token_hex(6)
                token = "pfc_dev_" + secrets.token_hex(32)
                created = now_iso()
                conn.execute(
                    "INSERT INTO devices(id, name, source, token_hash, created_at) VALUES (?,?,?,?,?)",
                    (device_id, client_name, "agent", sha256_hex(token), created),
                )
        self.audit(actor, "agent.client.create", f"{device_id}:{client_name}")
        client = {
            "id": device_id,
            "name": client_name,
            "source": "agent",
            "created_at": created,
            "last_seen_at": None,
        }
        return {
            "client": client,
            "token": token,
            "notice": "专用 Agent 令牌只显示这一次，请立即复制个人 Agent 指令；如泄露或不再使用，请在插件中撤销。",
        }

    def list_agent_clients(self) -> list[dict[str, Any]]:
        with self._connect() as conn:
            rows = conn.execute(
                "SELECT id, name, source, created_at, last_seen_at FROM devices "
                "WHERE source='agent' AND revoked_at IS NULL ORDER BY created_at DESC, id DESC"
            ).fetchall()
        return [dict(row) for row in rows]

    def revoke_agent_client(self, client_id: str, actor: str) -> dict[str, Any]:
        with self._lock:
            with self._connect() as conn:
                row = conn.execute(
                    "SELECT id, source, revoked_at FROM devices WHERE id=?", (client_id,)
                ).fetchone()
                if not row or row["source"] != "agent":
                    raise HttpError(404, "not_found", "外部 Agent 客户端不存在")
                changed = row["revoked_at"] is None
                if changed:
                    conn.execute("UPDATE devices SET revoked_at=? WHERE id=?", (now_iso(), client_id))
        if changed:
            self.audit(actor, "agent.client.revoke", client_id)
        return {"ok": True, "client_id": client_id, "revoked": bool(changed)}

    def get_agent_guide(self) -> dict[str, Any]:
        """返回给豆包工作/WorkBuddy 等外部 Agent 阅读的机器可读接入规范（无任何真实令牌或用户数据）。"""
        endpoints = [
            {"method": "GET", "path": "/api/v1/agent/guide", "query": "format=markdown 可返回纯文本",
             "purpose": "阅读最新接入规范"},
            {"method": "GET", "path": "/api/v1/agent/context", "query": "date=YYYY-MM-DD（可选，默认今天）",
             "purpose": "读取 plan_context、profile_context、feedback、timeline、recent_days、day_budget、pending_proposals"},
            {"method": "GET", "path": "/api/v1/agent/status", "query": "date=YYYY-MM-DD（可选）",
             "purpose": "查看每日自动计划状态与今日时间预算"},
            {"method": "GET", "path": "/api/v1/agent/proposals", "query": "status=pending|applied|rejected|expired|undone|all&limit=50",
             "purpose": "查看已有提案与计数，避免重复提交"},
            {"method": "POST", "path": "/api/v1/agent/proposals",
             "purpose": "提交 1 条待用户确认的提案（单次定时任务最多提交 5 条）"},
            {"method": "POST", "path": "/api/v1/agent/day-plan", "body": {"date": "YYYY-MM-DD"},
             "purpose": "可选：让 Hub 规则引擎按上下文与时间预算生成今日规则提案"},
        ]
        workflow = [
            "读取本指南：GET /api/v1/agent/guide?format=markdown（每次执行先读，字段以最新指南为准）。",
            "读取上下文：GET /api/v1/agent/context?date=YYYY-MM-DD，重点关注 plan_context.tasks、day_budget、profile_context、feedback、recent_days、pending_proposals。",
            "在 day_budget 内规划：新安排任务估时合计不得超过 remaining_minutes；单个任务估时大于剩余时间时不要排进今天，改为建议顺延或给出 advice。",
            "遵循画像与反馈：优先当前重点、高优先级与逾期任务；参考 profile_context 的长期目标/偏好与 feedback 中的正负反馈；不要重复 pending_proposals 中已有提案。",
            "提交提案：POST /api/v1/agent/proposals，单次最多 5 条；kind 只能为 reschedule / prioritize / create_task / advice；evidence 必须来自上下文事实（如 task:<id>、day_budget:remaining_minutes、profile:<section>、timeline:...）。",
            "回读确认并汇报：GET /api/v1/agent/proposals?status=pending 核对已提交结果，向用户用中文简报「已提交 N 条待确认提案」，提醒用户打开 Obsidian 行程时间轴「Agent 建议」逐条确认。",
        ]
        conversation_workflow = [
            "识别意图：日常对话里只要出现「记一下 / 提醒我 / 安排 / 改期 / 推迟 / 先做 / 优先级 / 今天还有什么」等与计划相关的表达，就主动读取上下文帮用户管理 PFC；纯闲聊或没有行动意图时不要硬造任务。",
            "先读指南与上下文：GET /api/v1/agent/guide?format=markdown，再 GET /api/v1/agent/context?date=YYYY-MM-DD（未特别说明按北京时间今天）。",
            "提取要素并匹配已有任务：标题、日期 YYYY-MM-DD、时刻 HH:MM、估时（分钟）、项目/标签、优先级；相对日期按北京时间换算；能从 plan_context.tasks 找到对应任务时优先改期或调优先级，不要重复新建；关键信息不足时只追问一个最关键的问题。",
            "遵循预算与去重：新排进今天的任务估时合计不得超过 day_budget.remaining_minutes；参考 profile_context 与 feedback；不重复 pending_proposals 中已有提案；单次对话最多提交 5 条。",
            "只读询问（如「今天还有什么」「还剩多少时间」）：读取上下文后用中文概括今日任务、时间预算与重点即可，不提交提案。",
            "提交提案：POST /api/v1/agent/proposals，kind 只能为 reschedule / prioritize / create_task / advice；evidence 使用 task:<id>、day_budget:remaining_minutes 等上下文事实。",
            "回读并回复：GET /api/v1/agent/proposals?status=pending 确认后，用中文说明「已放入 PFC 待确认建议：…」，提醒用户到 Obsidian 行程时间轴「Agent 建议」确认；确认前不要声称已写入或已完成。完成/删除/改标题请让用户在 Obsidian 中直接操作。",
        ]
        proposal_fields = {
            "allowed_top_level": ["kind", "task_id", "title", "rationale", "evidence", "patch", "expires_at"],
            "kind_rules": {
                "reschedule": "必须提供 task_id，patch 至少包含 scheduled / scheduledTime / due / dueTime 之一",
                "prioritize": "必须提供 task_id，patch.priority 为 high / medium / low",
                "create_task": "task_id 必须为空，patch.title 必填",
                "advice": "task_id 必须为空，且不能携带 patch",
            },
            "patch_keys": ["title", "scheduled", "scheduledTime", "due", "dueTime", "priority", "project", "tags", "timeEstimate"],
            "date_format": "scheduled / due 为 YYYY-MM-DD 或 null；scheduledTime / dueTime 为 HH:MM 或 null",
            "time_estimate": "patch.timeEstimate 为 0–1440 的整数分钟",
            "evidence": "1–12 条字符串；rationale 必填；title 必填",
            "forbidden": ["坐标/经纬度", "通知正文", "任务备注", "语音转写", "原始事件数据"],
        }
        safety = {
            "boundary": "只提交待确认提案，不直接写入 Vault；所有写入由用户在 Obsidian 插件确认。插件会检测提案基线冲突，并支持撤销最近已应用提案。",
            "forbidden_actions": [
                "调用 POST /api/v1/agent/proposals/{id}/decision（仅 Obsidian/admin 可决策）",
                "修改 plan-context / profile-context 或读取原始事件接口",
                "把令牌写入日志、公开聊天或外部仓库",
                "在提案未确认时声称任务已写入或已完成",
            ],
            "rate_limit": "单次任务最多提交 5 条提案；待确认提案上限 50 条；触发限流（429）时停止本次执行并告知用户。",
            "errors": {
                "401": "令牌无效或已被撤销，请用户回到 Obsidian「Agent 建议 → 外部 Agent 接入」重新生成令牌并更新个人 Agent 指令。",
                "403 agent_scope_limited": "该令牌为专用 Agent 令牌，只能访问 /api/v1/agent 下的指南、上下文、状态与提案接口。",
            },
        }
        version = AGENT_GUIDE_VERSION
        md: list[str] = [
            "# PFC 外部 Agent 接入指南",
            "",
            f"版本：{version}（PFC API v{API_VERSION}）。本指南由 Hub 在线提供，字段与边界以最新版本为准。",
            "",
            "## 你是谁、能做什么",
            "",
            "你可以由豆包工作、WorkBuddy 或其他支持 HTTP 与定时任务的 Agent 调用。你的职责是读取用户授权提供的 PFC 上下文，在日常对话中主动帮用户管理任务与日程，并在今日时间预算内提交**待确认提案**；你不能替用户做最终决定，也不能直接修改 Vault。",
            "",
            "## 认证",
            "",
            "- 请求头：`Authorization: Bearer <专用 Agent 令牌>`。",
            "- 专用令牌由用户在 PFC Obsidian 插件「行程时间轴 → Agent 建议 → 外部 Agent 接入」生成（形如 `pfc_dev_...`）。**不要使用 Obsidian 插件令牌、管理员令牌或网页登录令牌**。",
            "- 专用 Agent 令牌仅可访问 `/api/v1/agent/*` 下的指南、上下文、状态、提案接口；不能决策、不能修改画像或计划上下文、不能读取原始事件数据。",
            "",
            "## 端点",
            "",
        ]
        for ep in endpoints:
            extra = ""
            if ep.get("query"):
                extra += f"（query: {ep['query']}）"
            if ep.get("body"):
                extra += f"（body: `{json.dumps(ep['body'], ensure_ascii=False)}`）"
            md.append(f"- `{ep['method']} {ep['path']}`{extra}：{ep['purpose']}。")
        md += [
            "",
            "## 个人对话模式（主动管理 PFC）",
            "",
            "当用户在日常聊天中提到要记任务、提醒、安排时间、改期、推迟、调整优先级、问今天安排等，按下面流程主动管理 PFC，不要等用户说出接口名：",
            "",
        ]
        for idx, step in enumerate(conversation_workflow, 1):
            md.append(f"{idx}. {step}")
        md += [
            "",
            "对话示例：用户说「明天下午三点提醒我交周报，大概 40 分钟」→ 读取上下文后提交 `create_task` 提案：`patch.title=交周报`、`patch.scheduled=明天日期`、`patch.scheduledTime=15:00`、`patch.timeEstimate=40`，回复「已放入 PFC 待确认建议：明天 15:00 交周报（约 40 分钟），到 Obsidian 时间轴『Agent 建议』确认后生效。」",
            "",
            "如果用户说某任务「做完了」「删掉」或要改标题：外部 Agent 没有直接完成/删除权限，请告诉用户在 Obsidian 中操作，不要伪造已完成。",
            "",
            "## 每次定时任务的标准流程",
            "",
        ]
        for idx, step in enumerate(workflow, 1):
            md.append(f"{idx}. {step}")
        md += [
            "",
            "## 提案字段与约束",
            "",
            "- 允许的顶层字段：" + "、".join(f"`{x}`" for x in proposal_fields["allowed_top_level"]) + "。",
        ]
        for kind, rule in proposal_fields["kind_rules"].items():
            md.append(f"- `{kind}`：{rule}。")
        md += [
            "- `patch` 允许字段：" + "、".join(f"`{x}`" for x in proposal_fields["patch_keys"]) + "。",
            "- 日期时间：" + proposal_fields["date_format"] + "。",
            "- 估时：" + proposal_fields["time_estimate"] + "。",
            "- 证据：" + proposal_fields["evidence"] + "。",
            "- 禁止出现在提案中的原始内容：" + "、".join(proposal_fields["forbidden"]) + "。",
            "",
            "## 安全边界",
            "",
            f"- {safety['boundary']}",
            "- 禁止事项：",
        ]
        for item in safety["forbidden_actions"]:
            md.append(f"  - {item}")
        md += [
            f"- 频率与上限：{safety['rate_limit']}",
            "- 鉴权错误：401 表示令牌无效或已撤销，请让用户回插件重新生成；403 `agent_scope_limited` 表示试图访问专用令牌范围之外的接口。",
            "",
            "## 可复制的个人对话指令模板",
            "",
            "导入 Skill 后，也可以把下面这段作为个人 Agent 的长期指令（替换占位符）：",
            "",
            "```text",
            "你是我授权的 PFC 个人 Agent，负责在日常对话和每日计划中帮我管理任务、日程与待办建议。",
            "1. 每次先读接入规范：GET <PFC_HUB_URL>/api/v1/agent/guide?format=markdown（请求头 Authorization: Bearer <专用_AGENT_令牌>）。",
            "2. 当我在对话里提到「记一下 / 提醒我 / 安排 / 改期 / 推迟 / 先做 / 今天还有什么」等计划相关内容时，主动读取 GET <PFC_HUB_URL>/api/v1/agent/context?date=YYYY-MM-DD（北京时间今天），不要等我报接口名。",
            "3. 从对话提取任务标题、日期、时刻、估时、项目、优先级；相对日期按北京时间换算；先匹配 plan_context.tasks，能改期或调优先级就不要重复新建；关键信息不足只问一个最关键的问题。",
            "4. 新排进今天的任务估时合计不超过 day_budget.remaining_minutes；参考 profile_context、feedback；不要重复 pending_proposals 中已有提案；单次对话最多提交 5 条。",
            "5. 需要改动时用 POST <PFC_HUB_URL>/api/v1/agent/proposals 提交待确认提案（kind 仅限 reschedule / prioritize / create_task / advice），只读询问则直接概括今日安排与剩余预算。",
            "6. 提交后回读 pending 列表并告诉我「已放入 PFC 待确认建议：…」，提醒我到 Obsidian 时间轴「Agent 建议」确认；确认前不要声称已写入，也不要伪造完成/删除。",
            "7. 只提交提案，不调用 decision，不修改 plan-context / profile-context，不读取原始事件接口，不直接改 Vault，不输出或记录令牌；接口失败或上下文缺失时直接说明原因，不编造任务和日期。",
            "```",
            "",
            "## 可复制的定时任务指令模板",
            "",
            "把下面整段粘贴到豆包工作 / WorkBuddy 的定时任务提示词中，并替换 `<PFC_HUB_URL>` 与 `<专用_AGENT_令牌>`：",
            "",
            "```text",
            "你是我授权的 PFC 外部规划 Agent。请按以下步骤执行本次定时任务：",
            "1. 先阅读接入规范：GET <PFC_HUB_URL>/api/v1/agent/guide?format=markdown（请求头 Authorization: Bearer <专用_AGENT_令牌>）。",
            "2. 读取今日上下文：GET <PFC_HUB_URL>/api/v1/agent/context?date=YYYY-MM-DD（日期用今天，北京时间）。",
            "3. 在 day_budget.remaining_minutes 内安排；优先高优先级、逾期且估时放得下的任务；参考 profile_context 的重点与偏好、feedback 的正负反馈；不要重复 pending_proposals。",
            "4. 最多提交 5 条待确认提案：POST <PFC_HUB_URL>/api/v1/agent/proposals，每条包含 kind、task_id、title、rationale、evidence 与合法 patch。",
            "5. 只提交提案，不要调用 decision、不要修改 plan-context/profile-context、不要直接改 Vault；不要输出或记录令牌。",
            "6. 用中文向我简报：「已提交 N 条待确认提案」，并提醒我到 Obsidian 行程时间轴「Agent 建议」确认。",
            "如果接口失败或上下文缺失，请直接告诉我失败原因，不要编造任务和日期。",
            "```",
            "",
            "## 示例提案",
            "",
            "```json",
            json.dumps({
                "kind": "reschedule",
                "task_id": "<来自 plan_context.tasks 的 task id>",
                "title": "把周报整理安排到今天 15:00 前",
                "rationale": "该任务已逾期且估时 45 分钟；今日剩余预算约 90 分钟，安排后仍留有余量。",
                "evidence": ["task:<id>", "day_budget:remaining_minutes=90"],
                "patch": {"scheduled": "YYYY-MM-DD", "scheduledTime": "14:15"},
            }, ensure_ascii=False, indent=2),
            "```",
        ]
        return {
            "name": "PFC 外部 Agent 接入指南",
            "version": version,
            "api_version": API_VERSION,
            "audience": ["豆包工作", "WorkBuddy", "个人 Agent", "其他支持 HTTP 与定时任务的 Agent"],
            "modes": ["conversation", "scheduled"],
            "summary": "个人 Agent 可在日常对话中主动管理 PFC 待办与日程，也可定时生成计划；所有改动以提案形式送交用户在 Obsidian 确认。",
            "conversation_workflow": conversation_workflow,
            "auth": {
                "header": "Authorization: Bearer <专用 Agent 令牌>",
                "token_prefix": "pfc_dev_",
                "token_source": "由 PFC Obsidian 插件「Agent 建议 → 外部 Agent 接入」生成",
                "scope": "仅限 /api/v1/agent 下的指南、上下文、状态、提案接口",
            },
            "endpoints": endpoints,
            "workflow": workflow,
            "proposal_fields": proposal_fields,
            "safety": safety,
            "schedule_prompt_template": "\n".join(md[md.index("```text", md.index("## 可复制的定时任务指令模板")) + 1:md.index("```", md.index("```text", md.index("## 可复制的定时任务指令模板"))) ]),
            "conversation_prompt_template": "\n".join(md[md.index("```text") + 1:md.index("```", md.index("```text") + 1)]),
            "markdown": "\n".join(md) + "\n",
        }

    # ---------------- ingest ----------------
    def ingest_batch(self, auth: dict[str, str], body: dict[str, Any]) -> dict[str, Any]:
        events = body.get("events")
        if not isinstance(events, list):
            raise HttpError(400, "invalid_request", "events 必须为数组")
        if len(events) > 500:
            raise HttpError(413, "payload_too_large", "单批事件不能超过 500 条")
        if auth.get("role") == "device":
            device_id = auth.get("device_id")
        else:
            device_id = body.get("device_id") or auth.get("device_id")
        accepted, duplicates, ignored = 0, 0, 0
        now = datetime.now(local_tz())
        auth_source = auth.get("source")
        with self._connect() as conn:
            for ev in events:
                if not isinstance(ev, dict):
                    raise HttpError(400, "invalid_request", "event 必须是对象")
                event_id = str(ev.get("event_id") or "").strip()
                event_type = str(ev.get("type") or "").strip()
                ts = str(ev.get("ts") or "").strip()
                source = str(ev.get("source") or "").strip() or auth.get("source", "client")
                if not event_id or len(event_id) > 128 or not ts:
                    raise HttpError(400, "invalid_request", "event_id 与 ts 必填")
                if event_type not in EVENT_TYPES:
                    raise HttpError(400, "unsupported_event_type", f"不支持的事件类型：{event_type}")
                try:
                    dt = parse_dt(ts)
                    end_ts = str(ev.get("end_ts") or "").strip() or None
                    if end_ts:
                        parse_dt(end_ts)
                except Exception:
                    raise HttpError(400, "invalid_request", "ts/end_ts 必须是 ISO 8601 时间")
                if dt > now + timedelta(minutes=10) or dt < now - timedelta(days=365):
                    raise HttpError(400, "invalid_request", "事件时间超出允许范围")
                payload = ev.get("payload")
                if not isinstance(payload, dict):
                    raise HttpError(400, "invalid_request", "payload 必须是对象")
                try:
                    payload = redact_payload(event_type, payload)
                except ValueError as exc:
                    raise HttpError(400, "invalid_request", str(exc))
                if event_type == "location" and not _is_phone_location_event(source, payload, auth_source=auth_source):
                    ignored += 1
                    continue
                day = dt.date().isoformat()
                cur = conn.execute(
                    """INSERT OR IGNORE INTO events(event_id,type,ts,end_ts,source,device_id,payload_json,day,received_at)
                       VALUES (?,?,?,?,?,?,?,?,?)""",
                    (event_id, event_type, ts, end_ts, source, device_id,
                     json.dumps(payload, ensure_ascii=False), day, now_iso()),
                )
                if cur.rowcount:
                    accepted += 1
                    conn.execute(
                        """INSERT INTO source_status(source,last_event_at,status,detail,updated_at) VALUES (?,?,?,?,?)
                           ON CONFLICT(source) DO UPDATE SET last_event_at=excluded.last_event_at,
                           status='ok', detail=excluded.detail, updated_at=excluded.updated_at""",
                        (source, ts, "ok", event_type, now_iso()),
                    )
                else:
                    duplicates += 1
        self.audit(str(device_id), "ingest.batch", f"accepted={accepted},duplicates={duplicates},ignored={ignored}")
        return {"ok": True, "accepted": accepted, "duplicates": duplicates, "ignored": ignored, "received": len(events)}

    # ---------------- timeline ----------------
    def _load_events(self, day: str) -> list[dict[str, Any]]:
        with self._connect() as conn:
            rows = conn.execute(
                "SELECT e.*, d.source AS device_source FROM events e "
                "LEFT JOIN devices d ON d.id = e.device_id WHERE e.day=? ORDER BY e.ts ASC",
                (day,),
            ).fetchall()
        result = []
        for row in rows:
            item = dict(row)
            item["payload"] = json.loads(item.pop("payload_json"))
            device_source = item.pop("device_source", None)
            if item.get("type") == "location" and not _is_phone_location_event(
                item.get("source"), item["payload"], device_source=device_source
            ):
                continue
            result.append(item)
        return result

    def _recent_timelines(self, day: str, days: int = 7) -> list[dict[str, Any]]:
        """Previous daily timelines within the window, oldest first (for long-term patterns)."""
        try:
            base = date_cls.fromisoformat(day)
            since = (base - timedelta(days=days)).isoformat()
            with self._connect() as conn:
                rows = conn.execute(
                    "SELECT payload_json FROM timeline_days WHERE date < ? AND date >= ? ORDER BY date ASC",
                    (day, since),
                ).fetchall()
            out: list[dict[str, Any]] = []
            for row in rows:
                try:
                    payload = json.loads(row["payload_json"])
                except Exception:
                    continue
                if isinstance(payload, dict):
                    out.append(payload)
            return out
        except Exception:
            return []

    def _build_timeline(self, day: str) -> dict[str, Any]:
        events = self._load_events(day)
        tz = local_tz()
        day_start = datetime.fromisoformat(day + "T00:00:00").replace(tzinfo=tz)
        day_end = day_start + timedelta(days=1)
        items: list[dict[str, Any]] = []
        gaps: list[dict[str, Any]] = []
        summary: dict[str, Any] = {
            "sleep_minutes": None, "steps": None, "first_place": None, "last_place": None,
            "stay_minutes": 0, "trip_minutes": 0, "trip_modes": [], "places_visited": [],
            "voice_count": 0, "voice_minutes": 0, "tasks_done": None, "tasks_total": None,
            "workout_minutes": 0, "reading_minutes": 0, "pc_minutes": 0, "phone_minutes": 0,
            "notifications": 0, "sources": {}, "aggregation_version": TIMELINE_AGG_VERSION,
        }
        seen_types: dict[str, int] = {}
        places_seen: list[str] = []
        trip_modes: set[str] = set()

        def add_item(kind: str, start: datetime, end: datetime, title: str, text: str,
                     ref: str, confidence: str = "high", important: bool | None = None,
                     merge_key: str | None = None, merge_gap: int = 0,
                     active_minutes: float | None = None, detail: str | None = None,
                     platform: str | None = None, app: str | None = None,
                     place: str | None = None, domain: str | None = None,
                     group: str | None = None) -> None:
            if start < day_start:
                start = day_start
            if end > day_end:
                end = day_end
            if end < start:
                end = start
            items.append({
                "kind": kind,
                "start": start.isoformat(timespec="seconds"),
                "end": end.isoformat(timespec="seconds"),
                "title": title,
                "summary": text,
                "ref": ref,
                "confidence": confidence,
                "important": bool(important if important is not None else kind in {"voice", "task", "sleep", "workout"}),
                "_start": start,
                "_end": end,
                "_merge_key": merge_key,
                "_merge_gap": merge_gap,
                "_active": active_minutes,
                "_detail": detail,
                "_platform": platform,
                "_app": app,
                "_place": place,
                "_domain": domain,
                "_group": group,
            })

        # Track durations from consecutive location points
        loc_events = [e for e in events if e["type"] == "location"]
        for i, e in enumerate(events):
            p = e["payload"]
            ts = parse_dt(e["ts"])
            end = parse_dt(e["end_ts"]) if e["end_ts"] else None
            t = e["type"]
            seen_types[t] = seen_types.get(t, 0) + 1
            ref = f"event:{e['event_id']}"
            if t == "health":
                hours = p.get("hours")
                sleep_min = int(round(float(hours) * 60)) if isinstance(hours, (int, float)) else None
                if sleep_min:
                    summary["sleep_minutes"] = sleep_min
                detail = []
                if sleep_min:
                    detail.append(f"睡眠 {sleep_min // 60} 小时 {sleep_min % 60} 分")
                if p.get("steps"):
                    detail.append(f"步数 {int(p['steps'])}")
                    try:
                        step_val = int(float(p["steps"]))
                    except (TypeError, ValueError):
                        step_val = 0
                    if step_val > 0:
                        summary["steps"] = max(int(summary.get("steps") or 0), step_val)
                wake = end or ts
                start = wake - timedelta(minutes=sleep_min or 0)
                add_item("sleep", start, wake, "睡眠", " · ".join(detail) or "健康数据", ref)
            elif t == "location":
                mode = p.get("mode")
                place = p.get("place") or "未知地点"
                dur_min = p.get("minutes")
                if end:
                    minutes = int(round((end - ts).total_seconds() / 60))
                elif isinstance(dur_min, (int, float)):
                    minutes = int(round(float(dur_min)))
                else:
                    # derive from next event time, cap 180 min
                    next_ts = parse_dt(events[i + 1]["ts"]) if i + 1 < len(events) else ts + timedelta(minutes=30)
                    minutes = max(5, min(180, int(round((next_ts - ts).total_seconds() / 60))))
                finish = end or (ts + timedelta(minutes=minutes))
                if mode:
                    trip_modes.add(str(mode))
                    summary["trip_minutes"] += minutes
                    add_item("trip", ts, finish, f"出行 · {mode}",
                             f"前往{place}，约 {minutes} 分钟", ref, "medium", False,
                             merge_key=f"trip:{mode}:{place}", merge_gap=300, place=place)
                else:
                    summary["stay_minutes"] += minutes
                    if place not in places_seen:
                        places_seen.append(place)
                    add_item("stay", ts, finish, f"停留 · {place}",
                             f"停留约 {minutes} 分钟", ref, "high", minutes >= 45,
                             merge_key=f"stay:{place}", merge_gap=600, place=place)
            elif t == "usage":
                minutes = int(round(float(p.get("minutes") or 0)))
                app = p.get("app") or "未知应用"
                if e["source"] == "android" or p.get("source_type") == "android":
                    summary["phone_minutes"] += minutes
                    platform = "手机"
                else:
                    summary["pc_minutes"] += minutes
                    platform = "电脑"
                add_item("window_focus", ts, end or ts + timedelta(minutes=minutes),
                         f"{platform} · {app}", f"使用约 {minutes} 分钟", ref, "high", minutes >= 25,
                         merge_key=f"window:{platform}:{app}", merge_gap=1200,
                         active_minutes=minutes, platform=platform, app=app)
            elif t == "window":
                title = p.get("title") or p.get("app") or "桌面窗口"
                app = p.get("app") or "电脑"
                minutes = int(round(float(p.get("minutes") or 0)))
                summary["pc_minutes"] += minutes
                add_item("window_focus", ts, end or ts + timedelta(minutes=max(minutes, 1)),
                         f"电脑 · {app}", title, ref, "high", minutes >= 25,
                         merge_key=f"window:电脑:{app}", merge_gap=480,
                         active_minutes=minutes, detail=title, platform="电脑", app=app)
            elif t == "browser":
                domain = p.get("domain") or ""
                title = p.get("title") or domain or "网页"
                minutes = max(int(p.get("minutes") or 1), 1)
                summary["pc_minutes"] += minutes
                add_item("browser_highlight", ts, end or ts + timedelta(minutes=minutes),
                         f"浏览 · {domain or '网页'}", title, ref, "medium", False,
                         merge_key=f"browser:{domain}", merge_gap=300,
                         active_minutes=minutes, detail=title, domain=domain)
            elif t == "voice.segment":
                seconds = int(round(float(p.get("duration_sec") or 0)))
                summary["voice_count"] += 1
                summary["voice_minutes"] += int(round(seconds / 60))
                snippet = p.get("summary") or p.get("transcript") or "语音记录"
                add_item("voice", ts, end or ts + timedelta(seconds=max(seconds, 30)),
                         "录音记录", clean_text(snippet, 160), ref, "high", True)
            elif t == "notification":
                summary["notifications"] += 1
                group = p.get("app_group") or "通知"
                body = p.get("body") or p.get("title") or ""
                add_item("notification", ts, end or ts, f"{group}消息", clean_text(body, 120), ref, "medium", False,
                         merge_key=f"notif:{group}", merge_gap=600, detail=clean_text(body, 120), group=group)
            elif t == "reading":
                minutes = int(round(float(p.get("minutes_read") or 0)))
                summary["reading_minutes"] += minutes
                title = p.get("title") or p.get("app") or "阅读"
                add_item("reading", ts, end or ts + timedelta(minutes=max(minutes, 1)),
                         f"阅读 · {title}", f"阅读约 {minutes} 分钟", ref, "high", minutes >= 20,
                         merge_key=f"reading:{title}", merge_gap=600, active_minutes=minutes)
            elif t == "workout":
                minutes = int(round(float(p.get("minutes_workout") or 0)))
                summary["workout_minutes"] += minutes
                add_item("workout", ts, end or ts + timedelta(minutes=max(minutes, 1)),
                         "运动", f"运动约 {minutes} 分钟", ref, "high", True,
                         merge_key="workout", merge_gap=900, active_minutes=minutes)
            elif t == "task":
                done = bool(p.get("task_done"))
                title = p.get("task_title") or "任务"
                if summary["tasks_total"] is None:
                    summary["tasks_total"] = 0
                    summary["tasks_done"] = 0
                summary["tasks_total"] += 1
                if done:
                    summary["tasks_done"] += 1
                add_item("task", ts, ts, ("已完成 · " if done else "任务 · ") + title,
                         "任务" + ("完成" if done else "进行中"), ref, "high", True)
            elif t == "calendar":
                add_item("calendar", ts, end or ts + timedelta(minutes=30),
                         p.get("title") or "日历事件", clean_text(p.get("summary") or "", 160), ref, "high", True)
            elif t == "ai_doc":
                title = p.get("title") or "AI 对话"
                add_item("ai_doc", ts, end or ts, f"AI · {title}",
                         clean_text(p.get("summary") or "", 160), ref, "medium", False)

        # location endpoints
        if loc_events:
            first = loc_events[0]["payload"]
            last = loc_events[-1]["payload"]
            if first.get("mode"):
                summary["first_place"] = "出行中"
            else:
                summary["first_place"] = first.get("place")
            if last.get("mode"):
                summary["last_place"] = "出行中"
            else:
                summary["last_place"] = last.get("place")
            if not places_seen:
                places_seen = sorted({str(e["payload"].get("place")) for e in loc_events
                                      if not e["payload"].get("mode") and e["payload"].get("place")})
        summary["places_visited"] = places_seen
        summary["trip_modes"] = sorted(trip_modes)

        # gaps for missing sources
        source_groups = {
            "health": {"health"},
            "location": {"location"},
            "usage": {"usage", "window", "browser"},
            "voice": {"voice.segment"},
            "reading": {"reading"},
            "notification": {"notification"},
        }
        statuses: dict[str, str] = {}
        present_types = {e["type"] for e in events}
        for name, types in source_groups.items():
            ok = bool(types & present_types)
            statuses[name] = "ok" if ok else "missing"
            if not ok and name in {"health", "location", "usage"}:
                gaps.append({
                    "start": day_start.isoformat(timespec="seconds"),
                    "end": day_end.isoformat(timespec="seconds"),
                    "source": name,
                    "reason": {"health": "当天无睡眠/健康数据", "location": "当天无位置事件",
                               "usage": "当天无电脑/手机使用数据"}[name],
                })
        summary["sources"] = statuses
        if events:
            # coarse event gaps > 4 hours between adjacent events (09:00-21:00)
            pass

        merged_items = _compress_timeline_items(items)
        digest = _timeline_digest(day, summary, merged_items, self._recent_timelines(day, 7))
        headline, overview = _timeline_overview(summary, merged_items)
        summary["headline"] = digest.get("headline") or headline
        summary["overview"] = overview
        summary["digest"] = digest
        gen = datetime.now(local_tz())
        return {
            "date": day,
            "schema_version": SCHEMA_VERSION,
            "generated_at": gen.isoformat(timespec="seconds"),
            "refresh_interval_minutes": REFRESH_MINUTES,
            "next_refresh_at": next_refresh_at(gen),
            "stale": False,
            "summary": summary,
            "items": merged_items,
            "gaps": gaps,
        }

    def rebuild_day(self, day: str) -> dict[str, Any]:
        validate_date(day)
        with self._lock:
            prev = self._get_stored_timeline(day)
            try:
                tl = self._build_timeline(day)
                snap = {"date": day, "generated_at": tl["generated_at"], "summary": tl["summary"], "sources": tl["summary"]["sources"]}
                with self._connect() as conn:
                    conn.execute(
                        "INSERT OR REPLACE INTO timeline_days(date, generated_at, payload_json, stale, error) VALUES (?,?,?,0,NULL)",
                        (day, tl["generated_at"], json.dumps(tl, ensure_ascii=False)),
                    )
                    conn.execute(
                        "INSERT OR REPLACE INTO daily_snapshots(date, generated_at, payload_json, stale) VALUES (?,?,?,0)",
                        (day, tl["generated_at"], json.dumps(snap, ensure_ascii=False)),
                    )
                (self.files_dir / f"{day}.json").write_text(
                    json.dumps(tl, ensure_ascii=False, indent=2), encoding="utf-8"
                )
                return tl
            except Exception as exc:
                if prev is not None:
                    prev["stale"] = True
                    with self._connect() as conn:
                        conn.execute(
                            "UPDATE timeline_days SET stale=1, error=? WHERE date=?", (str(exc)[:300], day)
                        )
                    return prev
                raise

    def _get_stored_timeline(self, day: str) -> dict[str, Any] | None:
        with self._connect() as conn:
            row = conn.execute("SELECT * FROM timeline_days WHERE date=?", (day,)).fetchone()
        if not row:
            return None
        payload = json.loads(row["payload_json"])
        payload["stale"] = bool(row["stale"])
        if row["error"]:
            payload["error"] = row["error"]
        return payload

    def get_timeline(self, day: str, force: bool = False) -> dict[str, Any]:
        validate_date(day)
        existing = self._get_stored_timeline(day)
        if force or existing is None:
            return self.rebuild_day(day)
        # Rebuild older aggregation payloads once so all clients get merged sessions and overview text.
        if existing.get("summary", {}).get("aggregation_version") != TIMELINE_AGG_VERSION:
            return self.rebuild_day(day)
        # if today and next_refresh boundary passed, rebuild
        if day == datetime.now(local_tz()).date().isoformat():
            try:
                if datetime.now(local_tz()) >= parse_dt(existing["next_refresh_at"]):
                    return self.rebuild_day(day)
            except Exception:
                return self.rebuild_day(day)
        return existing

    def get_snapshot(self, day: str) -> dict[str, Any]:
        tl = self.get_timeline(day)
        return {
            "date": day,
            "generated_at": tl["generated_at"],
            "stale": tl["stale"],
            "summary": tl["summary"],
            "sources": tl["summary"]["sources"],
        }

    def get_map_trace(self, day: str) -> dict[str, Any]:
        """当天带坐标的位置点（仅内存返回，不落盘到 Vault，保护精确位置）。"""
        with self._connect() as conn:
            rows = conn.execute(
                "SELECT e.ts, e.end_ts, e.payload_json, e.source, d.source AS device_source "
                "FROM events e LEFT JOIN devices d ON d.id = e.device_id "
                "WHERE e.day=? AND e.type='location' ORDER BY e.ts",
                (day,),
            ).fetchall()
        points: list[dict[str, Any]] = []
        for row in rows:
            try:
                payload = json.loads(row["payload_json"] or "{}")
            except json.JSONDecodeError:
                continue
            if not _is_phone_location_event(row["source"], payload, device_source=row["device_source"]):
                continue
            try:
                lat = float(payload.get("lat"))
                lon = float(payload.get("lon"))
            except (TypeError, ValueError):
                continue
            if not (-90 <= lat <= 90 and -180 <= lon <= 180):
                continue
            if points and abs(points[-1]["lat"] - lat) < 1e-5 and abs(points[-1]["lon"] - lon) < 1e-5:
                points[-1]["end_ts"] = row["end_ts"] or row["ts"]
                continue
            points.append({
                "lat": round(lat, 5),
                "lon": round(lon, 5),
                "ts": row["ts"],
                "end_ts": row["end_ts"] or row["ts"],
                "place": str(payload.get("place") or "")[:80],
                "source": str(payload.get("source_type") or "android"),
            })
        distance = 0.0
        for prev, cur in zip(points, points[1:]):
            distance += _haversine_m(prev["lat"], prev["lon"], cur["lat"], cur["lon"])
        return {
            "date": day,
            "points": points,
            "stats": {
                "points": len(points),
                "distance_m": round(distance),
                "start": points[0]["ts"] if points else None,
                "end": points[-1]["end_ts"] if points else None,
                "first_place": points[0]["place"] if points else "",
                "last_place": points[-1]["place"] if points else "",
            },
            "privacy": "坐标只经 Hub 返回，不写入 Obsidian 归档",
        }

    def list_days(self, limit: int = 30) -> list[dict[str, Any]]:
        with self._connect() as conn:
            rows = conn.execute(
                "SELECT date, generated_at, payload_json, stale FROM timeline_days ORDER BY date DESC LIMIT ?",
                (max(1, min(limit, 90)),),
            ).fetchall()
        result = []
        for row in rows:
            payload = json.loads(row["payload_json"])
            result.append({
                "date": row["date"],
                "generated_at": row["generated_at"],
                "stale": bool(row["stale"]),
                "items": len(payload.get("items", [])),
                "summary": payload.get("summary", {}),
            })
        return result

    # ---------------- data source adapters (Stage 1 demo flows) ----------------
    def _upsert_source_status(self, source: str, status: str, detail: str = "") -> None:
        with self._connect() as conn:
            conn.execute(
                "INSERT INTO source_status(source, last_event_at, status, detail, updated_at) VALUES (?,?,?,?,?) "
                "ON CONFLICT(source) DO UPDATE SET status=excluded.status, detail=excluded.detail, updated_at=excluded.updated_at",
                (source, None, status, detail, now_iso()),
            )

    def get_source_adapters(self) -> dict[str, Any]:
        xiaomi_session = self.secrets_dir / "xiaomi_session.json"
        with self._connect() as conn:
            latest = conn.execute(
                "SELECT * FROM source_sessions WHERE kind='xiaomi' ORDER BY created_at DESC LIMIT 1"
            ).fetchone()
            health_row = conn.execute("SELECT * FROM source_status WHERE source='health'").fetchone()
            weread_row = conn.execute("SELECT * FROM source_status WHERE source='weread'").fetchone()
        mifit = {"available": False, "logged_in": False, "adapter": "demo" if self.demo_mode else "unavailable"}
        if not self.demo_mode:
            mifit = self.mifit_status()
            if xiaomi_session.exists() and not mifit.get("logged_in"):
                mifit["logged_in"] = True  # 兼容旧标记文件
        key_text = self._weread_key()
        meta = self._weread_meta()
        weread_configured = bool(key_text)
        if self.demo_mode:
            weread_status = "ok" if weread_configured else "missing"
        elif weread_row:
            weread_status = str(weread_row["status"] or ("partial" if weread_configured else "missing"))
        else:
            weread_status = "partial" if weread_configured else "missing"
        return {
            "xiaomi": {
                "configured": xiaomi_session.exists() or bool(mifit.get("logged_in")),
                "status": "ok" if (xiaomi_session.exists() or mifit.get("logged_in")) else "missing",
                "adapter": "demo" if self.demo_mode else ("mifit" if mifit.get("available") else "unavailable"),
                "latest_login": self._session_dict(latest) if latest else None,
                "mifit": mifit,
                "last_sync_at": dict(health_row)["updated_at"] if health_row else None,
                "last_sync_detail": (dict(health_row)["detail"] if health_row else "") or "",
            },
            "weread": {
                "configured": weread_configured,
                "status": weread_status,
                "adapter": "demo" if self.demo_mode else "weread",
                "masked": ("***" + key_text[-4:]) if weread_configured else "",
                "nickname": meta.get("name") or "",
                "last_sync_at": (dict(weread_row)["updated_at"] if weread_row else None) or meta.get("last_sync_at"),
                "last_sync_detail": (dict(weread_row)["detail"] if weread_row else "") or "",
                "note": "Key 只保存在 Hub 服务器且只进不出；每日阅读时长来自微信读书官方 Agent Gateway",
            },
        }

    def _session_dict(self, row: sqlite3.Row) -> dict[str, Any]:
        data = {
            "login_id": row["id"],
            "adapter": "demo" if self.demo_mode else "unavailable",
            "status": row["status"],
            "expires_at": row["expires_at"],
            "created_at": row["created_at"],
            "detail": row["detail"] or "",
        }
        return data

    def confirm_xiaomi_login(self, login_id: str, actor: str) -> dict[str, Any]:
        if not self.demo_mode:
            raise HttpError(501, "adapter_unavailable", "非 demo 模式不允许模拟确认登录")
        if not login_id:
            raise HttpError(400, "invalid_request", "缺少 login_id")
        with self._connect() as conn:
            row = conn.execute("SELECT * FROM source_sessions WHERE id=? AND kind='xiaomi'", (login_id,)).fetchone()
            if not row:
                raise HttpError(404, "not_found", "登录会话不存在")
            session = self._session_dict(row)
            if session["status"] == "expired":
                raise HttpError(400, "login_expired", "登录会话已过期，请重新发起")
            if session["status"] == "success":
                return session
            updated = now_iso()
            conn.execute(
                "UPDATE source_sessions SET status='success', updated_at=?, detail=? WHERE id=?",
                (updated, "demo 登录成功（未连接真实小米云）", login_id),
            )
            row = conn.execute("SELECT * FROM source_sessions WHERE id=?", (login_id,)).fetchone()
        marker = {"adapter": "demo", "login_id": login_id, "created_at": updated, "note": "占位会话，不含任何真实凭据"}
        target = self.secrets_dir / "xiaomi_session.json"
        target.write_text(json.dumps(marker, ensure_ascii=False, indent=2), encoding="utf-8")
        try:
            os.chmod(target, 0o600)
        except OSError:
            pass
        self._upsert_source_status("health", "ok", "demo session")
        self.audit(actor, "sources.xiaomi.login.confirm", f"login_id={login_id}")
        return self._session_dict(row)

    # ---------------- mifit adapter (Xiaomi Mi Fitness cloud) ----------------
    def mifit_python(self) -> str:
        return os.environ.get("PFC_MIFIT_PYTHON") or MIFIT_PYTHON_DEFAULT

    def mifit_available(self) -> bool:
        return MIFIT_BRIDGE.exists() and Path(self.mifit_python()).exists()

    def _mifit_run(self, args: list[str], timeout: int = 90) -> dict[str, Any]:
        """调用 hub/mifit_bridge.py（独立解释器），只返回它的一行 JSON。"""
        if not MIFIT_BRIDGE.exists():
            raise HttpError(503, "adapter_unavailable", "缺少 hub/mifit_bridge.py")
        python = self.mifit_python()
        if not Path(python).exists():
            raise HttpError(503, "adapter_unavailable", "服务器未安装 mifit 运行环境（venv-mifit）")
        try:
            proc = subprocess.run(
                [python, str(MIFIT_BRIDGE), *args],
                capture_output=True,
                text=True,
                timeout=timeout,
                cwd=str(MIFIT_BRIDGE.parent),
            )
        except subprocess.TimeoutExpired:
            raise HttpError(504, "adapter_timeout", "mifit 调用超时，请稍后重试")
        raw = (proc.stdout or "").strip().splitlines()
        if not raw:
            raise HttpError(502, "adapter_error", f"mifit 无输出（exit {proc.returncode}）")
        try:
            data = json.loads(raw[-1])
        except ValueError:
            raise HttpError(502, "adapter_error", "mifit 返回了无法解析的结果")
        if not isinstance(data, dict):
            raise HttpError(502, "adapter_error", "mifit 返回格式不正确")
        return data

    def mifit_status(self) -> dict[str, Any]:
        if not self.mifit_available():
            return {"available": False, "logged_in": False, "adapter": "unavailable"}
        try:
            data = self._mifit_run(["login-status", "--state", str(self.mifit_dir)], timeout=20)
        except HttpError as exc:
            return {"available": True, "logged_in": False, "adapter": "mifit", "error": exc.message}
        return {
            "available": True,
            "adapter": "mifit",
            "logged_in": bool(data.get("logged_in")),
            "region": data.get("region") or "",
            "pending": bool(data.get("pending")),
            "pending_expires_at": data.get("pending_expires_at"),
        }

    def _mifit_events(self, export: dict[str, Any]) -> list[dict[str, Any]]:
        """把 mifit 导出结果转成 Hub 事件：每天一条 health（睡眠 + 步数）、每次运动一条 workout。"""
        events: list[dict[str, Any]] = []
        for row in export.get("sleep") or []:
            if not isinstance(row, dict):
                continue
            minutes = int(row.get("asleep_min") or 0)
            if minutes <= 0:
                continue
            sessions = [s for s in (row.get("sessions") or []) if isinstance(s, dict) and s.get("end")]
            wake = sessions[-1]["end"] if sessions else f"{row.get('date')}T08:00:00+08:00"
            payload: dict[str, Any] = {
                "hours": round(minutes / 60, 2),
                "minutes": minutes,
                "source": "mifit",
            }
            for key in ("deep_min", "light_min", "rem_min", "awake_min", "avg_hr_bpm", "steps"):
                if row.get(key) is not None:
                    payload[key] = row[key]
            if len(sessions) > 1:
                payload["sessions"] = len(sessions)
            events.append(
                {
                    "event_id": f"mifit-sleep-{row.get('date')}",
                    "type": "health",
                    "ts": wake,
                    "end_ts": wake,
                    "source": "mifit",
                    "payload": payload,
                }
            )
        for workout in export.get("workouts") or []:
            if not isinstance(workout, dict) or not workout.get("start") or not workout.get("end"):
                continue
            minutes = int(workout.get("minutes") or 0)
            if minutes <= 0:
                continue
            try:
                stamp = int(parse_dt(workout["start"]).timestamp())
            except Exception:
                continue
            events.append(
                {
                    "event_id": f"mifit-workout-{stamp}",
                    "type": "workout",
                    "ts": workout["start"],
                    "end_ts": workout["end"],
                    "source": "mifit",
                    "payload": {"minutes_workout": minutes, "sport": workout.get("sport") or "运动"},
                }
            )
        return events

    def mifit_sync(self, actor: str, days: int = 3) -> dict[str, Any]:
        with self._mifit_lock:
            return self._mifit_sync_locked(actor, days)

    def _mifit_sync_locked(self, actor: str, days: int = 3) -> dict[str, Any]:
        """拉取最近 N 天睡眠/运动并写入事件库；失败只标 stale，不影响其他数据源。"""
        days = max(1, min(14, int(days)))
        data = self._mifit_run(["export", "--state", str(self.mifit_dir), "--days", str(days)], timeout=240)
        if not data.get("ok"):
            status = str(data.get("status") or "failed")
            message = str(data.get("message") or "导出失败")[:200]
            if status == "auth_required":
                self._mifit_auth_failed = True
                self._upsert_source_status("health", "stale", "mifit 会话失效，请在插件重新扫码")
                raise HttpError(409, "auth_required", "小米健康会话已失效，请重新扫码登录")
            self._upsert_source_status("health", "partial", message)
            raise HttpError(502, "adapter_error", message)
        events = self._mifit_events(data)
        accepted = 0
        if events:
            result = self.ingest_batch({"role": "admin", "device_id": "hub-mifit", "source": "mifit"}, {"events": events})
            accepted = int(result.get("accepted") or 0)
        days_touched = sorted({str(e["ts"])[:10] for e in events})
        for day in days_touched:
            try:
                self.rebuild_day(day)
            except Exception as exc:  # pragma: no cover - best effort
                self.audit("mifit", "aggregate.error", f"{day}:{exc}")
        detail = f"mifit {days} 天 · 睡眠 {len([e for e in events if e['type'] == 'health'])} 天 · 运动 {len([e for e in events if e['type'] == 'workout'])} 次"
        self._upsert_source_status("health", "ok" if events else "partial", detail)
        self._mifit_auth_failed = False
        self._mifit_last_attempt = time.monotonic()
        self.audit(actor, "sources.mifit.sync", detail)
        return {
            "ok": True,
            "days": days,
            "events": len(events),
            "accepted": accepted,
            "range": data.get("range"),
            "notes": (data.get("notes") or [])[:5],
        }

    def _mifit_login_worker(self, login_id: str) -> None:
        """后台长轮询扫码结果；成功后落会话标记并立即同步一次。"""
        key = "login:" + login_id
        with self._connect() as conn:
            row = conn.execute("SELECT status FROM source_sessions WHERE id=? AND kind='xiaomi'", (login_id,)).fetchone()
        if not row or row["status"] != "pending":
            return
        try:
            data = self._mifit_run(["login-wait", "--state", str(self.mifit_dir), "--timeout", "175"], timeout=200)
        except HttpError as exc:
            data = {"ok": False, "status": "failed", "message": exc.message}
        status = str(data.get("status") or "failed")
        mapped = {"success": "success", "expired": "expired", "confirmation_required": "failed", "failed": "failed"}.get(status, "failed")
        detail = str(data.get("message") or ("登录成功" if status == "success" else "登录失败"))[:180]
        if status == "success":
            # 先写会话标记与数据源状态，再把 source_sessions 置为 success：
            # 客户端看到 success 时不会读到还没更新的 source_status（避免竞态）。
            marker = {
                "adapter": "mifit",
                "saved_at": data.get("saved_at") or now_iso(),
                "region": data.get("region") or "",
                "note": "会话文件在 secrets/mifit/session.json（600），此处仅占位标记",
            }
            target = self.secrets_dir / "xiaomi_session.json"
            target.write_text(json.dumps(marker, ensure_ascii=False, indent=2), encoding="utf-8")
            try:
                os.chmod(target, 0o600)
            except OSError:
                pass
            self._upsert_source_status("health", "ok", "mifit 已登录，等待首次同步")
            self._mifit_auth_failed = False
        with self._connect() as conn:
            conn.execute(
                "UPDATE source_sessions SET status=?, updated_at=?, detail=? WHERE id=? AND status='pending'",
                (mapped, now_iso(), detail, login_id),
            )
        self._mifit_threads.pop(key, None)
        if status == "success":
            try:
                self.mifit_sync("mifit-login", 3)
            except HttpError as exc:
                self.audit("mifit-login", "sync.error", exc.message)

    def start_xiaomi_login(self, actor: str) -> dict[str, Any]:
        if self.demo_mode:
            login_id = "xlog_" + uuid.uuid4().hex[:16]
            created = now_iso()
            expires = (datetime.now(local_tz()) + timedelta(minutes=10)).isoformat(timespec="seconds")
            detail = "等待扫码（demo 适配器：不连接小米云端，不发起真实登录）"
            with self._connect() as conn:
                conn.execute(
                    "INSERT INTO source_sessions(id, kind, status, expires_at, created_at, updated_at, detail) VALUES (?,?,?,?,?,?,?)",
                    (login_id, "xiaomi", "pending", expires, created, created, detail),
                )
                row = conn.execute("SELECT * FROM source_sessions WHERE id=?", (login_id,)).fetchone()
            self.audit(actor, "sources.xiaomi.login.start", f"login_id={login_id}")
            out = self._session_dict(row)
            out["qr_text"] = f"pfc-demo://xiaomi-login/{login_id}"
            out["guidance"] = "demo 流程占位：不发起真实登录"
            return out
        if not self.mifit_available():
            raise HttpError(503, "adapter_unavailable", "服务器未安装 mifit 运行环境，无法发起小米登录")
        data = self._mifit_run(["login-start", "--state", str(self.mifit_dir)], timeout=40)
        if not data.get("ok"):
            raise HttpError(502, "adapter_error", str(data.get("message") or "生成二维码失败")[:200])
        login_id = "xlog_" + uuid.uuid4().hex[:16]
        created = now_iso()
        expires = str(data.get("expires_at") or (datetime.now(local_tz()) + timedelta(minutes=5)).isoformat(timespec="seconds"))
        with self._connect() as conn:
            conn.execute(
                "INSERT INTO source_sessions(id, kind, status, expires_at, created_at, updated_at, detail) VALUES (?,?,?,?,?,?,?)",
                (login_id, "xiaomi", "pending", expires, created, created, "等待扫码（mifit）"),
            )
            row = conn.execute("SELECT * FROM source_sessions WHERE id=?", (login_id,)).fetchone()
        thread = threading.Thread(target=self._mifit_login_worker, args=(login_id,), name="pfc-mifit-login", daemon=True)
        self._mifit_threads["login:" + login_id] = thread
        thread.start()
        self.audit(actor, "sources.xiaomi.login.start", f"login_id={login_id} adapter=mifit")
        out = self._session_dict(row)
        out["adapter"] = "mifit"
        out["qr_png_base64"] = data.get("qr_png_base64") or ""
        out["login_url"] = data.get("login_url") or ""
        out["guidance"] = "用小米运动健康 / 小米账号 App 扫描二维码并确认登录"
        return out

    def get_xiaomi_login(self, login_id: str) -> dict[str, Any]:
        if not login_id:
            raise HttpError(400, "invalid_request", "缺少 login_id")
        with self._connect() as conn:
            row = conn.execute("SELECT * FROM source_sessions WHERE id=? AND kind='xiaomi'", (login_id,)).fetchone()
        if not row:
            raise HttpError(404, "not_found", "登录会话不存在")
        if self.demo_mode:
            return self._session_dict(row)
        out = self._session_dict(row)
        out["adapter"] = "mifit"
        if out["status"] == "pending":
            key = "login:" + login_id
            thread = self._mifit_threads.get(key)
            if thread is None or not thread.is_alive():
                try:
                    still_valid = parse_dt(out["expires_at"]) > datetime.now(local_tz())
                except Exception:
                    still_valid = True
                if still_valid:
                    restarted = threading.Thread(target=self._mifit_login_worker, args=(login_id,), name="pfc-mifit-login", daemon=True)
                    self._mifit_threads[key] = restarted
                    restarted.start()
                else:
                    with self._connect() as conn:
                        conn.execute("UPDATE source_sessions SET status='expired', updated_at=?, detail=? WHERE id=?", (now_iso(), "二维码已过期，请重新生成", login_id))
                    out["status"] = "expired"
        return out

    def put_weread_key(self, api_key: Any, actor: str) -> dict[str, Any]:
        key = str(api_key or "").strip()
        if len(key) < 8 or len(key) > 256 or any(ch.isspace() for ch in key):
            raise HttpError(400, "invalid_request", "WeRead Key 格式不合法（8–256 字符且不含空白）")
        target = self.secrets_dir / "weread_key"
        target.write_text(key, encoding="utf-8")
        try:
            os.chmod(target, 0o600)
        except OSError:
            pass
        self._weread_auth_failed = False
        self._upsert_source_status("weread", "ok" if self.demo_mode else "partial", "demo" if self.demo_mode else "Key 已保存，待测试连接")
        self.audit(actor, "sources.weread.key", "configured")
        return {
            "ok": True,
            "configured": True,
            "status": "ok" if self.demo_mode else "partial",
            "masked": "***" + key[-4:],
            "adapter": "demo" if self.demo_mode else "weread",
        }

    def _weread_key(self) -> str:
        target = self.secrets_dir / "weread_key"
        if not target.exists():
            return ""
        try:
            return target.read_text(encoding="utf-8").strip()
        except OSError:
            return ""

    def _weread_meta(self) -> dict[str, Any]:
        target = self.secrets_dir / "weread_meta.json"
        if not target.exists():
            return {}
        try:
            data = json.loads(target.read_text(encoding="utf-8"))
            return data if isinstance(data, dict) else {}
        except Exception:
            return {}

    def _write_weread_meta(self, meta: dict[str, Any]) -> None:
        target = self.secrets_dir / "weread_meta.json"
        try:
            target.write_text(json.dumps(meta, ensure_ascii=False, indent=2), encoding="utf-8")
            os.chmod(target, 0o600)
        except OSError:
            pass

    def _weread_call(self, api_key: str, api_name: str, params: dict[str, Any] | None = None) -> dict[str, Any]:
        """调用微信读书官方 Agent Gateway；只把错误摘要抛给上层，日志/响应绝不回显 Key。"""
        url = (os.environ.get("PFC_WEREAD_GATEWAY") or WEREAD_GATEWAY_DEFAULT).strip()
        version = (os.environ.get("PFC_WEREAD_SKILL_VERSION") or WEREAD_SKILL_VERSION).strip()
        payload: dict[str, Any] = {"api_name": api_name, "skill_version": version}
        if params:
            payload.update(params)
        request = urllib.request.Request(
            url,
            data=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
            headers={
                "Authorization": f"Bearer {api_key}",
                "Content-Type": "application/json",
                "Accept": "application/json",
                "User-Agent": "pfc-hub/" + API_VERSION,
            },
            method="POST",
        )
        raw = ""
        try:
            with urllib.request.urlopen(request, timeout=WEREAD_TIMEOUT) as resp:
                raw = resp.read().decode("utf-8", errors="replace")
        except urllib.error.HTTPError as exc:
            try:
                raw = exc.read().decode("utf-8", errors="replace")
            except Exception:
                raw = ""
            detail = self._weread_error_text(raw)
            if exc.code in (401, 403):
                raise HttpError(401, "weread_auth_failed", "微信读书 API Key 无效或已过期")
            raise HttpError(502, "weread_error", f"微信读书接口失败（HTTP {exc.code}）" + (f"：{detail}" if detail else ""))
        except Exception:
            raise HttpError(502, "weread_error", "无法连接微信读书接口，请稍后重试")
        try:
            data = json.loads(raw) if raw else {}
        except ValueError:
            raise HttpError(502, "weread_error", "微信读书接口返回了无法解析的结果")
        if not isinstance(data, dict):
            raise HttpError(502, "weread_error", "微信读书接口返回格式不正确")
        for code_key in ("errCode", "errcode", "code"):
            if code_key in data and data.get(code_key) not in (None, 0, "0", "ok", "success"):
                detail = self._weread_error_text(raw) or f"错误码 {data.get(code_key)}"
                lower = detail.lower()
                if any(token in lower for token in ("unauthorized", "invalid key", "api key", "token", "鉴权", "未登录", "失效")):
                    raise HttpError(401, "weread_auth_failed", "微信读书 API Key 无效或已过期")
                raise HttpError(502, "weread_error", f"微信读书接口失败：{detail[:160]}")
        if data.get("error"):
            raise HttpError(502, "weread_error", f"微信读书接口失败：{self._weread_error_text(raw)[:160]}")
        return data

    @staticmethod
    def _weread_error_text(raw: str) -> str:
        try:
            data = json.loads(raw) if raw else {}
        except ValueError:
            return ""
        if not isinstance(data, dict):
            return ""
        err = data.get("errMsg") or data.get("errmsg") or data.get("message")
        if not err and isinstance(data.get("error"), dict):
            err = data["error"].get("message")
        if not err and isinstance(data.get("error"), str):
            err = data["error"]
        return clean_text(err or "", 160)

    def test_weread(self, actor: str) -> dict[str, Any]:
        key = self._weread_key()
        if not key:
            raise HttpError(400, "weread_not_configured", "尚未提交 WeRead Key")
        if self.demo_mode:
            self._upsert_source_status("weread", "ok", "demo connection test")
            self.audit(actor, "sources.weread.test", "ok")
            return {"ok": True, "status": "ok", "adapter": "demo", "message": "demo 连接测试通过（未访问微信读书官方接口）"}
        try:
            user = self._weread_call(key, "/user")
            stats = self._weread_call(key, "/readdata/detail", {"mode": "weekly", "baseTime": 0})
        except HttpError as exc:
            if exc.code == "weread_auth_failed":
                self._weread_auth_failed = True
                self._upsert_source_status("weread", "stale", exc.message)
            else:
                self._upsert_source_status("weread", "partial", exc.message[:180])
            self.audit(actor, "sources.weread.test", "error:" + str(exc.code))
            raise
        name = clean_text(user.get("name") or "", 40) or "微信读书用户"
        week_seconds = stats.get("totalReadTime")
        if not isinstance(week_seconds, (int, float)) or isinstance(week_seconds, bool) or week_seconds < 0:
            week_seconds = 0
        week_minutes = int(round(float(week_seconds) / 60))
        read_days = stats.get("readDays")
        if not isinstance(read_days, (int, float)) or isinstance(read_days, bool) or read_days < 0:
            read_days = 0
        checked = now_iso()
        meta = self._weread_meta()
        meta.update({"name": name, "last_checked_at": checked})
        self._write_weread_meta(meta)
        self._weread_auth_failed = False
        detail = f"已连接 {name} · 本周阅读 {fmt_minutes(week_minutes)}"
        self._upsert_source_status("weread", "ok", detail)
        self.audit(actor, "sources.weread.test", "ok")
        return {
            "ok": True,
            "status": "ok",
            "adapter": "weread",
            "message": detail,
            "nickname": name,
            "week_read_minutes": week_minutes,
            "week_read_days": int(round(float(read_days))),
        }

    @staticmethod
    def _weread_bucket_day(raw_key: Any) -> str:
        text = str(raw_key or "").strip()
        if re.fullmatch(r"\d{4}-\d{2}-\d{2}.*", text):
            return text[:10]
        try:
            stamp = float(text)
            if stamp > 1e12:
                stamp /= 1000.0
            return datetime.fromtimestamp(stamp, tz=local_tz()).date().isoformat()
        except Exception:
            return ""

    def _weread_daily_seconds(self, data: dict[str, Any], out: dict[str, float]) -> None:
        buckets = data.get("readTimes")
        if not isinstance(buckets, dict) or not buckets:
            buckets = data.get("dailyReadTimes")
        if not isinstance(buckets, dict):
            return
        for raw_key, raw_value in buckets.items():
            if isinstance(raw_value, bool):
                continue
            try:
                seconds = float(raw_value)
            except (TypeError, ValueError):
                continue
            if seconds <= 0:
                continue
            day = self._weread_bucket_day(raw_key)
            if day:
                out[day] = max(out.get(day, 0.0), seconds)

    def weread_sync(self, actor: str, days: int = 7) -> dict[str, Any]:
        with self._weread_lock:
            return self._weread_sync_locked(actor, days)

    def _weread_sync_locked(self, actor: str, days: int = 7) -> dict[str, Any]:
        """按自然周调用 /readdata/detail，取近 N 天逐日阅读时长写入 reading 事件并重建时间轴。"""
        try:
            days = max(1, min(30, int(days)))
        except (TypeError, ValueError):
            days = 7
        key = self._weread_key()
        if not key:
            raise HttpError(400, "weread_not_configured", "请先填写并保存微信读书 API Key")
        today = datetime.now(local_tz()).date()
        start = today - timedelta(days=days - 1)
        if self.demo_mode:
            detail = f"demo 模式未访问微信读书接口（{days} 天）"
            self._upsert_source_status("weread", "ok", detail)
            return {
                "ok": True, "days": days, "events": 0, "accepted": 0, "days_read": 0,
                "total_minutes": 0, "message": detail, "adapter": "demo",
                "range": {"start": start.isoformat(), "end": today.isoformat()},
            }
        daily: dict[str, float] = {}
        week = start - timedelta(days=start.weekday())
        try:
            while week <= today:
                base_dt = datetime(week.year, week.month, week.day, 12, 0, tzinfo=local_tz())
                data = self._weread_call(key, "/readdata/detail", {"mode": "weekly", "baseTime": int(base_dt.timestamp())})
                self._weread_daily_seconds(data, daily)
                week = week + timedelta(days=7)
        except HttpError as exc:
            if exc.code == "weread_auth_failed":
                self._weread_auth_failed = True
                self._upsert_source_status("weread", "stale", exc.message)
            else:
                self._upsert_source_status("weread", "partial", exc.message[:180])
            self.audit(actor, "sources.weread.sync", "error:" + str(exc.code))
            raise
        now = datetime.now(local_tz())
        events: list[dict[str, Any]] = []
        event_ids: list[str] = []
        total_minutes = 0
        days_read = 0
        for offset in range(days):
            day = (start + timedelta(days=offset)).isoformat()
            event_id = f"weread-reading-{day}"
            event_ids.append(event_id)
            seconds = daily.get(day, 0.0)
            minutes = int(round(seconds / 60.0))
            if minutes <= 0:
                continue
            days_read += 1
            total_minutes += minutes
            day_obj = date_cls.fromisoformat(day)
            noon = datetime(day_obj.year, day_obj.month, day_obj.day, 12, 0, tzinfo=local_tz())
            ts_dt = noon if noon <= now + timedelta(minutes=5) else now
            day_end = datetime(day_obj.year, day_obj.month, day_obj.day, tzinfo=local_tz()) + timedelta(days=1)
            end_dt = min(ts_dt + timedelta(minutes=minutes), day_end)
            events.append({
                "event_id": event_id,
                "type": "reading",
                "ts": ts_dt.isoformat(timespec="seconds"),
                "end_ts": end_dt.isoformat(timespec="seconds"),
                "source": "weread",
                "payload": {
                    "minutes_read": minutes,
                    "title": "微信读书",
                    "source": "weread",
                    "time_granularity": "day",
                },
            })
        removed = 0
        with self._connect() as conn:
            for event_id in event_ids:
                cur = conn.execute("DELETE FROM events WHERE event_id=? AND source='weread'", (event_id,))
                removed += cur.rowcount if cur.rowcount and cur.rowcount > 0 else 0
        accepted = 0
        if events:
            result = self.ingest_batch({"role": "admin", "device_id": "hub-weread", "source": "weread"}, {"events": events})
            accepted = int(result.get("accepted") or 0)
        for event in events:
            day = str(event["ts"])[:10]
            try:
                self.rebuild_day(day)
            except Exception as exc:  # pragma: no cover - best effort
                self.audit("weread", "aggregate.error", f"{day}:{exc}")
        for event_id in event_ids:
            day = event_id[-10:]
            if removed and not any(str(e["event_id"]) == event_id for e in events):
                try:
                    self.rebuild_day(day)
                except Exception:
                    pass
        detail = (
            f"近 {days} 天：阅读 {days_read} 天 · 共 {fmt_minutes(total_minutes)}"
            if days_read > 0 else f"近 {days} 天暂无阅读记录"
        )
        self._upsert_source_status("weread", "ok" if days_read > 0 else "partial", detail)
        meta = self._weread_meta()
        meta.update({"last_sync_at": now_iso(), "last_days": days, "last_days_read": days_read, "last_total_minutes": total_minutes})
        self._write_weread_meta(meta)
        self._weread_auth_failed = False
        self._weread_last_attempt = time.monotonic()
        self.audit(actor, "sources.weread.sync", detail)
        return {
            "ok": True,
            "adapter": "weread",
            "days": days,
            "events": len(events),
            "accepted": accepted,
            "days_read": days_read,
            "total_minutes": total_minutes,
            "range": {"start": start.isoformat(), "end": today.isoformat()},
            "message": detail,
        }

    # ---------------- reminders / plan / brief ----------------
    def put_reminders(self, payload: dict[str, Any]) -> dict[str, Any]:
        items = payload.get("items")
        if not isinstance(items, list):
            raise HttpError(400, "invalid_request", "items 必须为数组")
        import re as _re
        id_re = _re.compile(r"^[A-Za-z0-9_.:/-]{1,120}$")
        def safe_id(raw: Any) -> str:
            val = str(raw or "").strip()
            return val if id_re.match(val) else ""
        def safe_iso(raw: Any) -> str:
            val = str(raw or "").strip()
            if not val:
                return ""
            try:
                datetime.fromisoformat(val.replace("Z", "+00:00"))
                return val
            except ValueError:
                return ""
        clean_items = []
        for item in items[:500]:
            if not isinstance(item, dict):
                continue
            clean_items.append({
                "id": safe_id(item.get("id")),
                "task_id": safe_id(item.get("task_id")),
                "kind": item.get("kind") if item.get("kind") in ("start", "due", "alarm") else "start",
                "at": safe_iso(item.get("at")),
                "title": clean_text(item.get("title"), 120),
            })
        stored = {"window_start": safe_iso(payload.get("window_start")), "window_end": safe_iso(payload.get("window_end")),
                  "items": clean_items, "updated_at": now_iso()}
        with self._connect() as conn:
            conn.execute(
                "INSERT OR REPLACE INTO reminders(id, updated_at, payload_json) VALUES (1,?,?)",
                (stored["updated_at"], json.dumps(stored, ensure_ascii=False)),
            )
        return stored

    def get_reminders(self) -> dict[str, Any]:
        with self._connect() as conn:
            row = conn.execute("SELECT payload_json FROM reminders WHERE id=1").fetchone()
        if not row:
            return {"window_start": None, "window_end": None, "items": [], "updated_at": None}
        return json.loads(row["payload_json"])

    def put_plan_context(self, payload: dict[str, Any]) -> dict[str, Any]:
        raw = json.dumps(payload, ensure_ascii=False)
        forbidden = ("\"lat\"", "\"lon\"", "\"transcript\"", "\"coordinates\"", "\"body\"")
        if any(key in raw for key in forbidden):
            raise HttpError(400, "invalid_request", "plan_context 不允许包含坐标、通知正文或语音转写")
        if len(raw.encode("utf-8")) > 64 * 1024:
            raise HttpError(413, "payload_too_large", "plan_context 超过 64KB")
        with self._connect() as conn:
            conn.execute(
                "INSERT OR REPLACE INTO plan_context(id, updated_at, payload_json) VALUES (1,?,?)",
                (now_iso(), raw),
            )
        return {"ok": True, "updated_at": now_iso()}

    def clear_plan_context(self) -> dict[str, Any]:
        with self._connect() as conn:
            conn.execute("DELETE FROM plan_context")
        return {"ok": True}

    def put_profile_context(self, payload: dict[str, Any]) -> dict[str, Any]:
        """保存 PFC/user 画像安全摘要（白名单结构 + 长度限制，独立于计划摘要）。"""
        if not isinstance(payload, dict):
            raise HttpError(400, "invalid_request", "请求体必须为 JSON 对象")
        raw_payload = json.dumps(payload, ensure_ascii=False)
        if len(raw_payload.encode("utf-8")) > 64 * 1024:
            raise HttpError(413, "payload_too_large", "profile_context 原始请求超过 64KB")
        allowed_top = {"schema_version", "generated_at", "source", "documents"}
        unknown = sorted(set(payload.keys()) - allowed_top)
        if unknown:
            raise HttpError(400, "invalid_request", f"profile_context 含不支持的字段：{', '.join(unknown)}")
        schema_version = payload.get("schema_version", 1)
        if schema_version != 1:
            raise HttpError(400, "invalid_request", "profile_context.schema_version 仅支持 1")
        source = str(payload.get("source") or "obsidian-plugin").strip().lower()
        if source != "obsidian-plugin":
            raise HttpError(400, "invalid_request", "profile_context.source 仅支持 obsidian-plugin")
        raw_docs = payload.get("documents")
        if not isinstance(raw_docs, list):
            raise HttpError(400, "invalid_request", "profile_context.documents 必须为数组")
        if len(raw_docs) > PROFILE_MAX_DOCS:
            raise HttpError(400, "invalid_request", f"profile_context 最多 {PROFILE_MAX_DOCS} 篇文档")
        clean_docs: list[dict[str, Any]] = []
        for raw_doc in raw_docs:
            if not isinstance(raw_doc, dict):
                raise HttpError(400, "invalid_request", "profile_context 文档必须为对象")
            unknown_doc = sorted(set(raw_doc.keys()) - {"id", "title", "updated", "sections"})
            if unknown_doc:
                raise HttpError(400, "invalid_request", f"profile_context 文档含不支持的字段：{', '.join(unknown_doc)}")
            doc_id = re.sub(r"[^a-z0-9_-]", "", str(raw_doc.get("id") or "").strip().lower())[:40]
            if not doc_id:
                raise HttpError(400, "invalid_request", "profile_context 文档 id 不能为空")
            title = agent_text(raw_doc.get("title"), 80)
            if not title:
                raise HttpError(400, "invalid_request", "profile_context 文档 title 不能为空")
            updated = agent_text(raw_doc.get("updated"), 20)
            raw_sections = raw_doc.get("sections", [])
            if not isinstance(raw_sections, list):
                raise HttpError(400, "invalid_request", "profile_context 文档 sections 必须为数组")
            sections: list[dict[str, Any]] = []
            for raw_sec in raw_sections[:PROFILE_MAX_SECTIONS]:
                if not isinstance(raw_sec, dict):
                    raise HttpError(400, "invalid_request", "profile_context 小节必须为对象")
                unknown_sec = sorted(set(raw_sec.keys()) - {"heading", "items"})
                if unknown_sec:
                    raise HttpError(400, "invalid_request", f"profile_context 小节含不支持的字段：{', '.join(unknown_sec)}")
                heading = agent_text(raw_sec.get("heading"), 60)
                raw_items = raw_sec.get("items", [])
                if not isinstance(raw_items, list):
                    raise HttpError(400, "invalid_request", "profile_context 小节 items 必须为数组")
                items: list[str] = []
                for raw_item in raw_items[:PROFILE_MAX_ITEMS_PER_SECTION]:
                    if not isinstance(raw_item, str):
                        continue
                    clean_item = agent_text(raw_item, 200)
                    if clean_item and clean_item not in items:
                        items.append(clean_item)
                if heading and items:
                    sections.append({"heading": heading, "items": items})
            clean_docs.append({
                "id": doc_id,
                "title": title,
                "updated": updated,
                "sections": sections,
            })
        generated_raw = payload.get("generated_at")
        try:
            generated_at = parse_dt(str(generated_raw)).isoformat(timespec="seconds") if generated_raw else now_iso()
        except Exception:
            generated_at = now_iso()
        updated_at = now_iso()
        stored = {
            "schema_version": 1,
            "generated_at": generated_at,
            "source": "obsidian-plugin",
            "updated_at": updated_at,
            "documents": clean_docs,
        }
        blob = json.dumps(stored, ensure_ascii=False)
        if len(blob.encode("utf-8")) > PROFILE_CONTEXT_MAX_BYTES:
            raise HttpError(413, "payload_too_large", "profile_context 清洗后仍超过 24KB")
        with self._connect() as conn:
            conn.execute(
                "INSERT OR REPLACE INTO profile_context(id, updated_at, payload_json) VALUES (1,?,?)",
                (updated_at, blob),
            )
        return {"ok": True, "updated_at": updated_at, "documents": len(clean_docs)}

    def get_profile_context(self) -> dict[str, Any] | None:
        with self._connect() as conn:
            row = conn.execute("SELECT payload_json FROM profile_context WHERE id=1").fetchone()
        return json.loads(row["payload_json"]) if row else None

    def profile_context_status(self) -> dict[str, Any]:
        ctx = self.get_profile_context()
        docs = ctx.get("documents") if isinstance(ctx, dict) else None
        count = len(docs) if isinstance(docs, list) else 0
        return {
            "available": count > 0,
            "documents": count,
            "updated_at": ctx.get("updated_at") if isinstance(ctx, dict) else None,
        }

    def clear_profile_context(self) -> dict[str, Any]:
        with self._connect() as conn:
            conn.execute("DELETE FROM profile_context")
        return {"ok": True}

    def reset_cloud_data(self, scope: str = "data", actor: str = "admin", keep_device_id: str | None = None) -> dict[str, Any]:
        """重置云端数据（不可撤销）。

        scope='data'：清空事件、时间轴、快照、AI 草稿、提醒/计划摘要、数据源状态与归档文件；
        保留设备令牌、网页登录账号与小米健康登录。
        scope='full'：在 data 基础上再吊销其它设备（保留调用方）、吊销全部网页登录会话、清空配对码，
        并退出小米健康（删除小米会话与占位标记，需要重新扫码）。
        """
        scope = str(scope or "data").strip().lower()
        if scope not in ("data", "full"):
            raise HttpError(400, "invalid_request", "scope 只能是 data 或 full")
        counts: dict[str, int] = {}
        now = now_iso()
        touched_days: set[str] = set()
        for f in self.files_dir.glob("*.json"):
            touched_days.add(f.stem)
        with self._connect() as conn:
            for sql, col in (("SELECT DISTINCT day FROM events", "day"),
                             ("SELECT date FROM timeline_days", "date"),
                             ("SELECT date FROM daily_snapshots", "date")):
                for row in conn.execute(sql).fetchall():
                    if row[col]:
                        touched_days.add(str(row[col]))
            for table in ("events", "timeline_days", "daily_snapshots", "drafts",
                          "reminders", "plan_context", "profile_context", "source_status",
                          "agent_proposals", "agent_runs"):
                cur = conn.execute(f"DELETE FROM {table}")
                counts[table] = cur.rowcount if cur.rowcount and cur.rowcount > 0 else 0
            if scope == "full":
                cur = conn.execute("UPDATE web_sessions SET revoked_at=? WHERE revoked_at IS NULL", (now,))
                counts["web_sessions_revoked"] = cur.rowcount if cur.rowcount and cur.rowcount > 0 else 0
                cur = conn.execute("DELETE FROM pairing_codes")
                counts["pairing_codes"] = cur.rowcount if cur.rowcount and cur.rowcount > 0 else 0
                cur = conn.execute("DELETE FROM source_sessions")
                counts["source_sessions"] = cur.rowcount if cur.rowcount and cur.rowcount > 0 else 0
                if keep_device_id:
                    cur = conn.execute(
                        "UPDATE devices SET revoked_at=? WHERE revoked_at IS NULL AND id<>?", (now, keep_device_id))
                else:
                    cur = conn.execute("UPDATE devices SET revoked_at=? WHERE revoked_at IS NULL", (now,))
                counts["devices_revoked"] = cur.rowcount if cur.rowcount and cur.rowcount > 0 else 0
        removed_files = 0
        for f in self.files_dir.glob("*.json"):
            try:
                f.unlink()
                removed_files += 1
            except OSError:
                pass
        counts["files"] = removed_files
        # 面向用户展示的「清除了多少天时间轴」：取事件 / 已生成时间轴 / 快照 / 归档文件覆盖的去重日期数，
        # 避免只统计 timeline_days 表导致「事件已清但时间轴显示 0 天」的误导。
        counts["timeline_days"] = len(touched_days)
        counts["xiaomi_session"] = 0
        if scope == "full":
            marker = self.secrets_dir / "xiaomi_session.json"
            try:
                if marker.exists():
                    marker.unlink()
                    counts["xiaomi_session"] = 1
            except OSError:
                pass
            for name in ("login.json", "session.json", "login-result.json"):
                p = self.mifit_dir / name
                try:
                    if p.exists():
                        p.unlink()
                except OSError:
                    pass
            with self._mifit_lock:
                self._mifit_auth_failed = False
                self._mifit_last_attempt = 0.0
        with self._weread_lock:
            self._weread_auth_failed = False
            self._weread_last_attempt = 0.0
        self.audit(actor, "admin.reset", json.dumps({"scope": scope, "removed": counts}, ensure_ascii=False))
        return {"ok": True, "scope": scope, "removed": counts, "reset_at": now}

    def get_plan_context(self) -> dict[str, Any] | None:
        with self._connect() as conn:
            row = conn.execute("SELECT * FROM plan_context WHERE id=1").fetchone()
        return json.loads(row["payload_json"]) if row else None

    def make_brief(self, day: str, kind: str = "rule") -> dict[str, Any]:
        tl = self.get_timeline(day)
        s = tl["summary"]
        items = tl["items"]
        suggestions: list[dict[str, Any]] = []
        evidence = []

        def add(title: str, detail: str, refs: list[str], confidence: str = "medium") -> None:
            suggestions.append({
                "id": f"sug-{len(suggestions) + 1}",
                "title": title, "detail": detail, "evidence": refs, "confidence": confidence,
                "auto_apply": False,
            })
            evidence.extend(refs)

        sleep_item = next((i for i in items if i["kind"] == "sleep"), None)
        if s.get("sleep_minutes") is not None and s["sleep_minutes"] < 360:
            refs = [sleep_item["id"]] if sleep_item else []
            add("上午安排轻量任务", f"昨晚睡眠约 {s['sleep_minutes']} 分钟，低于 6 小时。建议把高专注任务放到午后。", refs, "high")
        totals = (s.get("pc_minutes") or 0) + (s.get("phone_minutes") or 0)
        usage_items = [i["id"] for i in items if i["kind"] in ("window_focus", "browser_highlight")][:3]
        if totals >= 480:
            add("安排屏幕休息", f"当日屏幕使用约 {totals} 分钟，建议每 90 分钟起身活动 10 分钟。", usage_items, "medium")
        if s.get("tasks_total") and (s.get("tasks_done") or 0) < s["tasks_total"]:
            task_items = [i["id"] for i in items if i["kind"] == "task" and "已完成" not in i["title"]]
            add("优先处理未完成任务", f"还有 {s['tasks_total'] - (s['tasks_done'] or 0)} 个任务未完成，建议只保留最重要的 1–2 项。", task_items, "high")
        voice_item = next((i for i in items if i["kind"] == "voice"), None)
        if voice_item:
            add("整理语音记录", f"今天有 {s.get('voice_count', 0)} 条录音记录，可从中提取待办提案（需你确认后才写入）。", [voice_item["id"]], "medium")
        if not suggestions:
            add("保持当前节奏", "当天数据暂无明显风险，建议按计划推进并回顾完成情况。", [i["id"] for i in items[:2]], "low")
        brief = {
            "date": day, "kind": kind, "generated_at": now_iso(),
            "summary": f"睡眠 {s.get('sleep_minutes') or 0} 分钟 · 完成任务 {s.get('tasks_done') or 0}/{s.get('tasks_total') or 0} · 屏幕 {(s.get('pc_minutes') or 0) + (s.get('phone_minutes') or 0)} 分钟",
            "suggestions": suggestions,
            "evidence": sorted(set(evidence)),
            "no_auto_write": True,
        }
        with self._connect() as conn:
            conn.execute(
                "INSERT INTO drafts(date, kind, created_at, payload_json) VALUES (?,?,?,?)",
                (day, kind, brief["generated_at"], json.dumps(brief, ensure_ascii=False)),
            )
        return brief

    # ---------------- Agent context + proposal inbox ----------------
    @staticmethod
    def _proposal_from_row(row: sqlite3.Row) -> dict[str, Any]:
        try:
            evidence = json.loads(row["evidence_json"] or "[]")
        except Exception:
            evidence = []
        try:
            patch = json.loads(row["patch_json"] or "{}")
        except Exception:
            patch = {}
        try:
            raw_base = row["base_json"] if "base_json" in row.keys() else None
            base = json.loads(raw_base) if raw_base else None
        except Exception:
            base = None
        return {
            "id": row["id"],
            "kind": row["kind"],
            "task_id": row["task_id"] or None,
            "title": row["title"],
            "rationale": row["rationale"],
            "evidence": evidence if isinstance(evidence, list) else [],
            "patch": patch if isinstance(patch, dict) and patch else None,
            "base": base if isinstance(base, dict) and base else None,
            "source": row["source"],
            "created_at": row["created_at"],
            "expires_at": row["expires_at"],
            "status": row["status"],
            "decided_at": row["decided_at"],
            "decision_note": row["decision_note"],
        }

    @staticmethod
    def _expire_agent_proposals(conn: sqlite3.Connection) -> None:
        now_dt = datetime.now(local_tz())
        rows = conn.execute("SELECT id, expires_at FROM agent_proposals WHERE status='pending'").fetchall()
        for row in rows:
            try:
                exp = parse_dt(row["expires_at"])
            except Exception:
                exp = now_dt - timedelta(seconds=1)
            if exp <= now_dt:
                conn.execute("UPDATE agent_proposals SET status='expired' WHERE id=? AND status='pending'", (row["id"],))

    def _clean_agent_patch(self, kind: str, raw: Any) -> dict[str, Any]:
        if raw is None:
            raw = {}
        if not isinstance(raw, dict):
            raise HttpError(400, "invalid_request", "patch 必须为对象")
        unknown = sorted(set(raw.keys()) - AGENT_PATCH_KEYS)
        if unknown:
            raise HttpError(400, "invalid_request", f"patch 含不支持的字段：{', '.join(unknown)}")
        patch: dict[str, Any] = {}
        if "title" in raw:
            if not isinstance(raw["title"], str) or not raw["title"].strip():
                raise HttpError(400, "invalid_request", "patch.title 必须为非空字符串")
            patch["title"] = agent_text(raw["title"], 200)
        for key in ("scheduled", "due"):
            if key in raw:
                val = raw[key]
                if val in (None, ""):
                    patch[key] = None
                    continue
                if not isinstance(val, str) or not re.fullmatch(r"\d{4}-\d{2}-\d{2}", val.strip()):
                    raise HttpError(400, "invalid_request", f"patch.{key} 必须为 YYYY-MM-DD 或 null")
                try:
                    date_cls.fromisoformat(val.strip())
                except ValueError:
                    raise HttpError(400, "invalid_request", f"patch.{key} 不是有效日期")
                patch[key] = val.strip()
        for key in ("scheduledTime", "dueTime"):
            if key in raw:
                val = raw[key]
                if val in (None, ""):
                    patch[key] = None
                    continue
                if not isinstance(val, str) or not re.fullmatch(r"(?:[01]\d|2[0-3]):[0-5]\d", val.strip()):
                    raise HttpError(400, "invalid_request", f"patch.{key} 必须为 HH:MM 或 null")
                patch[key] = val.strip()
        if "priority" in raw:
            val = raw["priority"]
            if val in (None, ""):
                patch["priority"] = None
            elif isinstance(val, str) and val in AGENT_PRIORITIES:
                patch["priority"] = val
            else:
                raise HttpError(400, "invalid_request", "patch.priority 只能是 high / medium / low / null")
        if "project" in raw:
            val = raw["project"]
            if val in (None, ""):
                patch["project"] = None
            elif isinstance(val, str):
                patch["project"] = agent_text(val, 80)
            else:
                raise HttpError(400, "invalid_request", "patch.project 必须为字符串或 null")
        if "tags" in raw:
            val = raw["tags"]
            if val is None:
                patch["tags"] = []
            elif isinstance(val, list) and len(val) <= 20 and all(isinstance(t, str) for t in val):
                tags: list[str] = []
                for tag in val:
                    c = agent_text(tag, 40)
                    if c and c not in tags:
                        tags.append(c)
                patch["tags"] = tags
            else:
                raise HttpError(400, "invalid_request", "patch.tags 必须为最多 20 个字符串的数组")
        if "timeEstimate" in raw:
            val = raw["timeEstimate"]
            if isinstance(val, bool) or not isinstance(val, int) or val < 0 or val > 1440:
                raise HttpError(400, "invalid_request", "patch.timeEstimate 必须为 0–1440 的整数（分钟）")
            patch["timeEstimate"] = val
        if kind == "advice" and patch:
            raise HttpError(400, "invalid_request", "advice 提案不应携带 patch")
        if kind == "reschedule" and not any(k in patch for k in ("scheduled", "scheduledTime", "due", "dueTime")):
            raise HttpError(400, "invalid_request", "reschedule 提案至少需要 scheduled / scheduledTime / due / dueTime 之一")
        if kind == "prioritize" and "priority" not in patch:
            raise HttpError(400, "invalid_request", "prioritize 提案必须包含 patch.priority")
        if kind == "create_task" and not patch.get("title"):
            raise HttpError(400, "invalid_request", "create_task 提案必须在 patch.title 给出任务标题")
        return patch

    def _agent_proposal_base(self, task_id: str, patch: dict[str, Any]) -> dict[str, Any] | None:
        """从最新 plan_context 提取提案生成时相关字段的快照（用于插件端冲突检测）。"""
        plan = self.get_plan_context()
        raw_tasks = plan.get("tasks") if isinstance(plan, dict) else None
        if not isinstance(raw_tasks, list):
            return None
        task = next((t for t in raw_tasks if isinstance(t, dict) and str(t.get("id") or "") == task_id), None)
        if task is None:
            return None
        base: dict[str, Any] = {}
        for key, src_key in AGENT_BASE_FIELDS.items():
            if key not in patch:
                continue
            val = task.get(src_key)
            if key == "tags":
                base[key] = [agent_text(x, 40) for x in val if isinstance(x, str)][:8] if isinstance(val, list) else []
            else:
                if isinstance(val, (int, float)) and not isinstance(val, bool):
                    val = str(val)
                base[key] = val if isinstance(val, str) and val else None
        return base or None

    def create_agent_proposal(self, payload: dict[str, Any], actor: str = "agent",
                              default_source: str = "agent") -> dict[str, Any]:
        if not isinstance(payload, dict):
            raise HttpError(400, "invalid_request", "请求体必须为 JSON 对象")
        raw_text = json.dumps(payload, ensure_ascii=False)
        if any(key in raw_text for key in AGENT_FORBIDDEN_RAW):
            raise HttpError(400, "invalid_request", "提案不允许包含坐标、通知正文、任务备注或语音转写")
        if len(raw_text.encode("utf-8")) > 32 * 1024:
            raise HttpError(413, "payload_too_large", "提案内容超过 32KB")
        allowed_top = {"kind", "task_id", "title", "rationale", "evidence", "patch", "source", "expires_at"}
        unknown = sorted(set(payload.keys()) - allowed_top)
        if unknown:
            raise HttpError(400, "invalid_request", f"不支持的字段：{', '.join(unknown)}")
        kind = str(payload.get("kind") or "").strip().lower()
        if kind not in AGENT_PROPOSAL_KINDS:
            raise HttpError(400, "invalid_request", "kind 只能是 reschedule / prioritize / create_task / advice")
        task_id: str | None = None
        raw_task_id = payload.get("task_id")
        if raw_task_id not in (None, ""):
            if not isinstance(raw_task_id, str) or not AGENT_TASK_ID_RE.match(raw_task_id.strip()):
                raise HttpError(400, "invalid_request", "task_id 格式不合法")
            task_id = raw_task_id.strip()
        if kind in ("reschedule", "prioritize") and not task_id:
            raise HttpError(400, "invalid_request", f"{kind} 提案必须提供 task_id")
        if kind in ("create_task", "advice"):
            task_id = None
        patch = self._clean_agent_patch(kind, payload.get("patch"))
        base = self._agent_proposal_base(task_id, patch) if kind in ("reschedule", "prioritize") and task_id else None
        title_in = payload.get("title")
        if kind == "create_task" and title_in in (None, ""):
            title_in = patch.get("title")
        title = agent_text(title_in, 120)
        if not title:
            raise HttpError(400, "invalid_request", "title 不能为空")
        rationale = agent_text(payload.get("rationale"), 600)
        if not rationale:
            raise HttpError(400, "invalid_request", "rationale 不能为空")
        raw_evidence = payload.get("evidence")
        if (not isinstance(raw_evidence, list) or not (1 <= len(raw_evidence) <= 12)
                or not all(isinstance(x, str) for x in raw_evidence)):
            raise HttpError(400, "invalid_request", "evidence 必须为 1–12 条字符串的数组")
        evidence = [agent_text(x, 160) for x in raw_evidence if agent_text(x, 160)]
        if not evidence:
            raise HttpError(400, "invalid_request", "evidence 不能为空")
        source = str(payload.get("source") or default_source).strip().lower()
        if source not in ("agent", "schedule", "api", "rule"):
            raise HttpError(400, "invalid_request", "source 只能是 agent / schedule / api / rule")
        now_dt = datetime.now(local_tz())
        raw_expires = payload.get("expires_at")
        if raw_expires in (None, ""):
            exp_dt = now_dt + timedelta(days=AGENT_DEFAULT_TTL_DAYS)
        else:
            try:
                exp_dt = parse_dt(str(raw_expires))
            except Exception:
                raise HttpError(400, "invalid_request", "expires_at 必须为 ISO-8601 时间")
            if exp_dt <= now_dt + timedelta(minutes=5):
                raise HttpError(400, "invalid_request", "expires_at 至少需晚于当前时间 5 分钟")
            if exp_dt > now_dt + timedelta(days=AGENT_MAX_TTL_DAYS):
                raise HttpError(400, "invalid_request", f"expires_at 最多 {AGENT_MAX_TTL_DAYS} 天")
        expires_at = exp_dt.isoformat(timespec="seconds")
        fp_payload: dict[str, Any] = {"kind": kind, "task_id": task_id, "patch": patch}
        if kind == "advice":
            fp_payload["advice"] = sha256_hex(title + "\n" + rationale)[:16]
        fingerprint = sha256_hex(json.dumps(fp_payload, ensure_ascii=False, sort_keys=True, separators=(",", ":")))
        created_at = now_dt.isoformat(timespec="seconds")
        with self._lock:
            with self._connect() as conn:
                self._expire_agent_proposals(conn)
                for row in conn.execute(
                    "SELECT * FROM agent_proposals WHERE fingerprint=? ORDER BY created_at DESC, id DESC LIMIT 5",
                    (fingerprint,),
                ).fetchall():
                    try:
                        row_exp = parse_dt(row["expires_at"])
                    except Exception:
                        row_exp = now_dt - timedelta(seconds=1)
                    if row_exp > now_dt and row["status"] != "expired":
                        return {"proposal": self._proposal_from_row(row), "deduped": True}
                pending = conn.execute(
                    "SELECT COUNT(*) AS n FROM agent_proposals WHERE status='pending'"
                ).fetchone()["n"]
                if pending >= AGENT_MAX_PENDING:
                    raise HttpError(429, "too_many_pending", f"待确认提案已达上限 {AGENT_MAX_PENDING} 条，请先在插件中处理")
                pid = "prop_" + secrets.token_hex(6)
                conn.execute(
                    "INSERT INTO agent_proposals(id, kind, task_id, title, rationale, evidence_json, patch_json, base_json,"
                    " source, fingerprint, created_at, expires_at, status) VALUES (?,?,?,?,?,?,?,?,?,?,?,?, 'pending')",
                    (pid, kind, task_id, title, rationale, json.dumps(evidence, ensure_ascii=False),
                     json.dumps(patch, ensure_ascii=False),
                     json.dumps(base, ensure_ascii=False) if base is not None else None,
                     source, fingerprint, created_at, expires_at),
                )
                row = conn.execute("SELECT * FROM agent_proposals WHERE id=?", (pid,)).fetchone()
                proposal = self._proposal_from_row(row)
        self.audit(actor, "agent.proposal.create", f"{pid} {kind} {source}")
        return {"proposal": proposal, "deduped": False}

    def list_agent_proposals(self, status: str = "pending", limit: int = 50) -> dict[str, Any]:
        status = str(status or "pending").strip().lower()
        if status not in ("pending", "applied", "rejected", "expired", "undone", "all"):
            raise HttpError(400, "invalid_request", "status 只能是 pending / applied / rejected / expired / undone / all")
        try:
            lim = max(1, min(int(limit), 100))
        except (TypeError, ValueError):
            raise HttpError(400, "invalid_request", "limit 必须为整数")
        with self._lock:
            with self._connect() as conn:
                self._expire_agent_proposals(conn)
                if status == "all":
                    rows = conn.execute(
                        "SELECT * FROM agent_proposals ORDER BY created_at DESC, id DESC LIMIT ?", (lim,)).fetchall()
                else:
                    rows = conn.execute(
                        "SELECT * FROM agent_proposals WHERE status=? ORDER BY created_at DESC, id DESC LIMIT ?",
                        (status, lim)).fetchall()
                counts = {"pending": 0, "applied": 0, "rejected": 0, "expired": 0, "undone": 0}
                for row in conn.execute("SELECT status, COUNT(*) AS n FROM agent_proposals GROUP BY status").fetchall():
                    counts[row["status"]] = row["n"]
        return {
            "proposals": [self._proposal_from_row(r) for r in rows],
            "counts": counts,
            "server_time": now_iso(),
        }

    def decide_agent_proposal(self, proposal_id: str, decision: str, note: str = "",
                              actor: str = "agent") -> dict[str, Any]:
        decision = str(decision or "").strip().lower()
        if decision not in ("applied", "rejected", "undone"):
            raise HttpError(400, "invalid_request", "decision 只能是 applied / rejected / undone")
        if not AGENT_PROPOSAL_ID_RE.match(str(proposal_id or "")):
            raise HttpError(404, "proposal_not_found", "提案不存在")
        note_clean = agent_text(note, 200)
        result: dict[str, Any] | None = None
        changed = False
        with self._lock:
            with self._connect() as conn:
                self._expire_agent_proposals(conn)
                row = conn.execute("SELECT * FROM agent_proposals WHERE id=?", (proposal_id,)).fetchone()
                if not row:
                    raise HttpError(404, "proposal_not_found", "提案不存在")
                current = row["status"]
                if current == decision:
                    result = {"proposal": self._proposal_from_row(row)}
                elif current == "expired":
                    raise HttpError(409, "proposal_expired", "提案已过期，请让 Agent 重新生成")
                elif decision == "undone":
                    if current != "applied":
                        raise HttpError(409, "already_decided", f"只有已应用的提案可以撤销（当前为 {current}）")
                    kind = row["kind"]
                    if kind == "create_task":
                        raise HttpError(409, "undo_unavailable", "新建任务提案无法自动撤销，请在任务列表中手动删除或调整")
                    if kind in ("reschedule", "prioritize"):
                        try:
                            raw_base = row["base_json"] if "base_json" in row.keys() else None
                            base = json.loads(raw_base) if raw_base else None
                        except Exception:
                            base = None
                        if not isinstance(base, dict) or not base:
                            raise HttpError(409, "undo_unavailable", "该提案生成时未保存基线快照，无法自动撤销，请手动调整任务")
                    ts = datetime.now(local_tz()).isoformat(timespec="seconds")
                    conn.execute(
                        "UPDATE agent_proposals SET status='undone', decided_at=?, decision_note=? WHERE id=? AND status='applied'",
                        (ts, note_clean, proposal_id),
                    )
                    updated = conn.execute("SELECT * FROM agent_proposals WHERE id=?", (proposal_id,)).fetchone()
                    result = {"proposal": self._proposal_from_row(updated)}
                    changed = True
                elif current != "pending":
                    raise HttpError(409, "already_decided", f"提案已处于 {current} 状态，不能改为 {decision}")
                else:
                    ts = datetime.now(local_tz()).isoformat(timespec="seconds")
                    conn.execute(
                        "UPDATE agent_proposals SET status=?, decided_at=?, decision_note=? WHERE id=? AND status='pending'",
                        (decision, ts, note_clean, proposal_id),
                    )
                    updated = conn.execute("SELECT * FROM agent_proposals WHERE id=?", (proposal_id,)).fetchone()
                    result = {"proposal": self._proposal_from_row(updated)}
                    changed = True
        if changed:
            self.audit(actor, f"agent.proposal.{decision}", proposal_id)
        return result or {"proposal": None}

    def _agent_decision_feedback(self, window_days: int = 14) -> dict[str, Any]:
        """最近 N 天提案决策反馈摘要，供 Agent 了解用户接受/拒绝偏好（不含决策备注）。"""
        cutoff = (datetime.now(local_tz()) - timedelta(days=window_days)).isoformat(timespec="seconds")
        with self._connect() as conn:
            rows = conn.execute(
                "SELECT kind, status, COUNT(*) AS n FROM agent_proposals"
                " WHERE status IN ('applied','rejected','undone') AND decided_at IS NOT NULL AND decided_at>=?"
                " GROUP BY kind, status",
                (cutoff,),
            ).fetchall()
            recent_rows = conn.execute(
                "SELECT id, kind, task_id, title, source, status, decided_at FROM agent_proposals"
                " WHERE status IN ('applied','rejected','undone') AND decided_at IS NOT NULL"
                " ORDER BY decided_at DESC, id DESC LIMIT 10"
            ).fetchall()
        applied = 0
        rejected = 0
        undone = 0
        by_kind: dict[str, dict[str, int]] = {}
        for row in rows:
            kind = str(row["kind"] or "")
            n = int(row["n"] or 0)
            entry = by_kind.setdefault(kind, {"applied": 0, "rejected": 0})
            if row["status"] == "applied":
                applied += n
                entry["applied"] += n
            elif row["status"] == "rejected":
                rejected += n
                entry["rejected"] += n
            elif row["status"] == "undone":
                undone += n
                entry["undone"] = int(entry.get("undone") or 0) + n
        total = applied + rejected + undone
        return {
            "window_days": window_days,
            "applied": applied,
            "rejected": rejected,
            "undone": undone,
            "acceptance_rate": round(applied / total, 2) if total else None,
            "by_kind": by_kind,
            "recent": [
                {
                    "id": str(r["id"]),
                    "kind": str(r["kind"] or ""),
                    "task_id": r["task_id"],
                    "title": agent_text(r["title"], 80),
                    "source": str(r["source"] or ""),
                    "status": str(r["status"] or ""),
                    "decided_at": r["decided_at"],
                }
                for r in recent_rows
            ],
        }

    def get_agent_context(self, day: str) -> dict[str, Any]:
        validate_date(day)
        plan_context = self.get_plan_context()
        profile_context = self.get_profile_context()
        feedback = self._agent_decision_feedback()
        reminders = self.get_reminders()
        tl = self.get_timeline(day)
        raw_summary = tl.get("summary") or {}
        summary_keys = (
            "sleep_minutes", "first_place", "last_place", "stay_minutes", "trip_minutes", "trip_modes",
            "places_visited", "voice_count", "voice_minutes", "tasks_done", "tasks_total",
            "workout_minutes", "reading_minutes", "pc_minutes", "phone_minutes", "notifications",
            "sources", "headline", "overview",
        )
        summary = {k: raw_summary[k] for k in summary_keys if k in raw_summary}
        sensitive_summary = {
            "voice": "录音转写已省略（仅保留条数与时长）",
            "notification": "通知正文已省略（仅保留条数）",
        }
        items: list[dict[str, Any]] = []
        for item in (tl.get("items") or [])[:80]:
            if not isinstance(item, dict):
                continue
            kind = str(item.get("kind") or "")
            entry: dict[str, Any] = {
                "id": str(item.get("id") or ""),
                "kind": kind,
                "start": item.get("start"),
                "end": item.get("end"),
                "title": agent_text(item.get("title"), 100),
                "summary": sensitive_summary.get(kind) or agent_text(item.get("summary"), 160),
                "important": bool(item.get("important")),
                "confidence": item.get("confidence"),
            }
            if item.get("duration_minutes") is not None:
                entry["duration_minutes"] = item.get("duration_minutes")
            if item.get("occurrences") is not None:
                entry["occurrences"] = item.get("occurrences")
            items.append(entry)
        gaps = [
            {
                "start": g.get("start"), "end": g.get("end"), "source": g.get("source"),
                "reason": agent_text(g.get("reason"), 120),
            }
            for g in (tl.get("gaps") or [])[:20] if isinstance(g, dict)
        ]
        trend_keys = (
            "sleep_minutes", "tasks_done", "tasks_total", "stay_minutes", "trip_minutes",
            "voice_count", "voice_minutes", "workout_minutes", "reading_minutes",
            "pc_minutes", "phone_minutes", "notifications",
        )
        recent_days: list[dict[str, Any]] = []
        base_day = date_cls.fromisoformat(day)
        for offset in range(6, -1, -1):
            d = (base_day - timedelta(days=offset)).isoformat()
            entry = {"date": d, "available": False}
            day_tl = tl if d == day else self._get_stored_timeline(d)
            if day_tl:
                ds = day_tl.get("summary") or {}
                entry["available"] = True
                for key in trend_keys:
                    if key in ds:
                        entry[key] = ds[key]
            recent_days.append(entry)
        with self._connect() as conn:
            pending = conn.execute("SELECT COUNT(*) AS n FROM agent_proposals WHERE status='pending'").fetchone()["n"]
        return {
            "date": day,
            "generated_at": now_iso(),
            "timezone": str(local_tz()),
            "plan_context": plan_context,
            "profile_context": profile_context or {
                "schema_version": 1,
                "source": "obsidian-plugin",
                "generated_at": None,
                "updated_at": None,
                "documents": [],
            },
            "feedback": feedback,
            "reminders": reminders,
            "timeline": {
                "date": tl.get("date", day),
                "generated_at": tl.get("generated_at"),
                "stale": bool(tl.get("stale")),
                "summary": summary,
                "items": items,
                "gaps": gaps,
            },
            "recent_days": recent_days,
            "day_budget": compute_day_budget(day, tl, plan_context),
            "pending_proposals": pending,
            "privacy_note": "仅提供计划摘要、提醒、时间轴摘要与统计、PFC/user 画像摘要、提案决策反馈与时间预算摘要；不含坐标、录音转写、通知正文与任务备注。Agent 只能提交提案，由用户在插件确认后写入 Markdown。",
        }

    @staticmethod
    def _profile_focus_items(profile_context: dict[str, Any] | None) -> list[str]:
        """从画像 goals 文档提取「当前重点 / 正在推进」条目，用于规则计划的任务匹配。"""
        if not isinstance(profile_context, dict):
            return []
        docs = profile_context.get("documents")
        if not isinstance(docs, list):
            return []
        out: list[str] = []
        for doc in docs:
            if not isinstance(doc, dict) or str(doc.get("id") or "") != "goals":
                continue
            for sec in doc.get("sections") or []:
                if not isinstance(sec, dict):
                    continue
                heading = str(sec.get("heading") or "")
                if not any(key in heading for key in ("当前重点", "正在推进")):
                    continue
                for item in sec.get("items") or []:
                    if not isinstance(item, str):
                        continue
                    text = agent_text(item, 60)
                    if text and text not in out:
                        out.append(text)
        return out[:8]

    @staticmethod
    def _focus_keywords(item: str) -> list[str]:
        stop = {
            "完成", "推进", "今天", "本周", "本月", "这个", "继续", "坚持", "每天",
            "安排", "处理", "重点", "当前", "进行", "做好", "保持", "开始", "一下",
        }
        text = str(item or "").lower()
        keys: list[str] = []
        for token in re.findall(r"[a-z0-9_]{2,}|[\u4e00-\u9fff]+", text):
            if re.fullmatch(r"[a-z0-9_]{2,}", token):
                if token not in stop and token not in keys:
                    keys.append(token)
                continue
            if 2 <= len(token) <= 6 and token not in stop and token not in keys:
                keys.append(token)
            for i in range(len(token) - 1):
                bigram = token[i:i + 2]
                if bigram not in stop and bigram not in keys:
                    keys.append(bigram)
        return keys[:12]

    def generate_rule_day_plan(self, day: str, actor: str = "rule") -> dict[str, Any]:
        validate_date(day)
        context = self.get_agent_context(day)
        plan_context = context.get("plan_context") or {}
        raw_tasks = plan_context.get("tasks") if isinstance(plan_context, dict) else None
        tasks = [t for t in (raw_tasks or []) if isinstance(t, dict) and not t.get("done") and t.get("id") and t.get("title")]
        prio_rank = {"high": 0, "medium": 1, "low": 2}

        profile_focus = self._profile_focus_items(context.get("profile_context"))
        focus_keywords = [(item, self._focus_keywords(item)) for item in profile_focus]
        focus_hits: dict[str, str] = {}

        def focus_hit(task: dict[str, Any]) -> str | None:
            tid = str(task.get("id") or "")
            if tid in focus_hits:
                return focus_hits[tid] or None
            raw_tags = task.get("tags")
            tags = " ".join(str(x) for x in raw_tags) if isinstance(raw_tags, list) else ""
            haystack = f"{task.get('title') or ''} {task.get('project') or ''} {tags}".lower()
            hit = ""
            for item, keys in focus_keywords:
                if keys and any(key in haystack for key in keys):
                    hit = item
                    break
            focus_hits[tid] = hit
            return hit or None

        def with_focus(spec: dict[str, Any], task: dict[str, Any]) -> dict[str, Any]:
            hit = focus_hit(task)
            if hit:
                rationale = str(spec.get("rationale") or "").rstrip("。")
                spec["rationale"] = f"{rationale}；与你画像当前重点「{agent_text(hit, 28)}」一致。"
                evidence = spec.get("evidence")
                if isinstance(evidence, list) and "profile:goals" not in evidence:
                    evidence.append("profile:goals")
            return spec

        def task_key(t: dict[str, Any], use_focus_first: bool = False) -> tuple[Any, ...]:
            prio = prio_rank.get(str(t.get("priority") or ""), 3)
            focus_rank = 0 if focus_hit(t) else 1
            due = str(t.get("due") or t.get("scheduled") or "9999-99-99")
            title = str(t.get("title") or "")
            return (focus_rank, prio, due, title) if use_focus_first else (prio, focus_rank, due, title)

        summary = context.get("timeline", {}).get("summary", {})
        recent_days = [d for d in (context.get("recent_days") or []) if isinstance(d, dict)]

        # 近 3 天睡眠趋势：结合当天时间轴与 recent_days，避免只看单日。
        sleep_values: list[float] = []
        for entry in recent_days[-3:]:
            val: Any = entry.get("sleep_minutes")
            if entry.get("date") == day:
                val = summary.get("sleep_minutes", val)
            if isinstance(val, (int, float)) and not isinstance(val, bool):
                sleep_values.append(float(val))
        sleep_last = summary.get("sleep_minutes")
        if not isinstance(sleep_last, (int, float)) or isinstance(sleep_last, bool):
            sleep_last = None
        sleep_n = len(sleep_values)
        sleep_avg = (sum(sleep_values) / sleep_n) if sleep_n else None
        low_sleep = (
            (sleep_last is not None and sleep_last < 360)
            or (sleep_n >= 2 and sleep_avg is not None and sleep_avg < 360)
        )

        # 近 7 天（前 6 天）任务完成率：低完成率时收紧逾期改期上限并只给聚焦建议。
        history_total = 0
        history_done = 0
        for entry in recent_days:
            if entry.get("date") == day or not entry.get("available"):
                continue
            total_val = entry.get("tasks_total")
            if isinstance(total_val, (int, float)) and not isinstance(total_val, bool) and total_val > 0:
                history_total += int(total_val)
                done_val = entry.get("tasks_done")
                if isinstance(done_val, (int, float)) and not isinstance(done_val, bool):
                    history_done += int(done_val)
        history_done = min(history_done, history_total)
        completion_rate = (history_done / history_total) if history_total > 0 else None
        low_completion = history_total >= 4 and completion_rate is not None and completion_rate < 0.5
        completion_pct = int(round((completion_rate or 0) * 100))
        overdue_limit = 2 if low_completion else 3

        budget = context.get("day_budget") if isinstance(context.get("day_budget"), dict) else {}

        def _budget_int(key: str, fallback: int = 0) -> int:
            val = budget.get(key)
            if isinstance(val, (int, float)) and not isinstance(val, bool) and val >= 0:
                return int(round(val))
            return fallback

        capacity_minutes = _budget_int("capacity_minutes", day_capacity_minutes())
        calendar_minutes = _budget_int("calendar_minutes", 0)
        scheduled_task_minutes = _budget_int("scheduled_task_minutes", 0)
        budget_remaining = _budget_int(
            "remaining_minutes",
            max(0, capacity_minutes - calendar_minutes - scheduled_task_minutes),
        )

        def _task_minutes(task: dict[str, Any]) -> int:
            est = task_estimate_minutes(task)
            return est if est is not None else AGENT_DEFAULT_TASK_MINUTES

        def _budget_evidence() -> list[str]:
            ev = ["day_budget:remaining"]
            if calendar_minutes > 0:
                ev.append("timeline:calendar_minutes")
            if scheduled_task_minutes > 0:
                ev.append("day_budget:scheduled_tasks")
            return ev

        def _budget_rationale(est: int, remaining_minutes: int, already_today: bool = False) -> str:
            bits = []
            if calendar_minutes > 0:
                bits.append(f"日程占用约 {fmt_minutes(calendar_minutes)}")
            if scheduled_task_minutes > 0:
                bits.append(f"今日已排任务约 {fmt_minutes(scheduled_task_minutes)}")
            occupied = f"（{'，'.join(bits)}）" if bits else ""
            if already_today:
                return f"今日可用预算约 {fmt_minutes(capacity_minutes)}{occupied}，该任务已在今日安排中，不重复占用预算。"
            return (
                f"今日可用预算约 {fmt_minutes(capacity_minutes)}{occupied}，"
                f"当前剩余约 {fmt_minutes(remaining_minutes)}，该任务预计约 {fmt_minutes(est)}。"
            )

        specs: list[dict[str, Any]] = []
        picked: set[str] = set()
        capacity_skips: list[dict[str, Any]] = []
        capacity_skip_count = 0

        def note_capacity_skip(task: dict[str, Any], est: int) -> None:
            nonlocal capacity_skip_count
            capacity_skip_count += 1
            if len(capacity_skips) < 2:
                capacity_skips.append({"title": agent_text(task.get("title"), 18), "minutes": est})

        overdue = [t for t in tasks if (t.get("due") and str(t.get("due")) < day) or bool(t.get("overdue"))]
        overdue_ids = {str(t.get("id")) for t in overdue}
        for task in sorted(overdue, key=task_key)[:overdue_limit]:
            tid = str(task["id"])
            est = _task_minutes(task)
            already_today = str(task.get("scheduled") or "") == day or str(task.get("due") or "") == day
            consume = 0 if already_today else est
            if consume > budget_remaining:
                note_capacity_skip(task, est)
                continue
            rem_before = budget_remaining
            budget_remaining = rem_before - consume
            picked.add(tid)
            patch: dict[str, Any] = {"scheduled": day}
            due = str(task.get("due") or "")
            if due and due < day:
                patch["due"] = day
            short_title = agent_text(task.get("title"), 40)
            reason_bits = []
            if task.get("priority") == "high":
                reason_bits.append("高优先级")
            if due:
                reason_bits.append(f"原截止 {due}")
            if low_completion:
                rationale = (
                    f"该任务{'、'.join(reason_bits) or '仍未完成'}，已逾期；"
                    f"近 7 天完成率约 {completion_pct}%，今天先保留最关键的任务并安排到今天处理。"
                )
            else:
                rationale = f"该任务{'、'.join(reason_bits) or '仍未完成'}，已逾期；结合今天的计划，建议优先安排到今天处理。"
            rationale += _budget_rationale(est, rem_before, already_today=already_today)
            spec = {
                "kind": "reschedule",
                "task_id": tid,
                "title": f"把逾期任务「{short_title}」安排到今天",
                "rationale": rationale,
                "evidence": [f"task:{tid}"] + ([f"due:{due}"] if due else []) + _budget_evidence(),
                "patch": patch,
            }
            specs.append(with_focus(spec, task))
        scheduled_today = any(str(t.get("scheduled") or "") == day or str(t.get("due") or "") == day for t in tasks)
        if tasks and not scheduled_today:
            candidates = [t for t in tasks if str(t["id"]) not in picked and str(t["id"]) not in overdue_ids]
            recommended = 0
            for task in sorted(candidates, key=lambda t: task_key(t, use_focus_first=True)):
                if recommended >= 2:
                    break
                tid = str(task["id"])
                est = _task_minutes(task)
                if est > budget_remaining:
                    note_capacity_skip(task, est)
                    continue
                rem_before = budget_remaining
                budget_remaining = rem_before - est
                recommended += 1
                picked.add(tid)
                short_title = agent_text(task.get("title"), 40)
                due = str(task.get("due") or "")
                why = "高优先级" if task.get("priority") == "high" else ("有明确截止日期" if due else "尚未安排日期")
                spec = {
                    "kind": "reschedule",
                    "task_id": tid,
                    "title": f"今天还没有安排任务：建议先做「{short_title}」",
                    "rationale": f"今天的计划里还没有任务；该任务{why}，建议安排到今天推进。" + _budget_rationale(est, rem_before),
                    "evidence": [f"task:{tid}"] + ([f"due:{due}"] if due else []) + _budget_evidence(),
                    "patch": {"scheduled": day},
                }
                specs.append(with_focus(spec, task))
        if capacity_skip_count > 0:
            skip_names = "、".join(
                f"「{s['title']}」约 {fmt_minutes(s['minutes'])}" for s in capacity_skips
            )
            if capacity_skip_count > len(capacity_skips):
                skip_names += f" 等共 {capacity_skip_count} 项"
            occ_bits = []
            if calendar_minutes > 0:
                occ_bits.append(f"日程占用约 {fmt_minutes(calendar_minutes)}")
            if scheduled_task_minutes > 0:
                occ_bits.append(f"今日已排任务约 {fmt_minutes(scheduled_task_minutes)}")
            occ = f"（{'，'.join(occ_bits)}）" if occ_bits else ""
            specs.append({
                "kind": "advice",
                "title": "今日时间预算不足，未把更多任务排进今天",
                "rationale": (
                    f"今日可用预算约 {fmt_minutes(capacity_minutes)}{occ}，安排后剩余约 {fmt_minutes(budget_remaining)}；"
                    f"{skip_names}无法放进今天剩余预算，建议顺延到明天，避免今日清单超载。"
                ),
                "evidence": ["day_budget:remaining"] + (["timeline:calendar_minutes"] if calendar_minutes > 0 else []),
            })
        if low_sleep:
            if sleep_n >= 2 and sleep_avg is not None:
                last_bits = f"，昨晚约 {fmt_minutes(sleep_last)}" if sleep_last is not None else ""
                sleep_title = "近期睡眠不足，上午先安排轻量任务"
                sleep_rationale = (
                    f"近 {sleep_n} 天平均睡眠约 {fmt_minutes(sleep_avg)}{last_bits}，低于 6 小时；"
                    "建议上午处理轻量任务，把高专注任务放到午后。"
                )
                sleep_evidence = ["timeline:sleep_minutes", f"recent_days:sleep_avg_{sleep_n}d"]
            else:
                sleep_title = "昨晚睡眠不足，上午先安排轻量任务"
                sleep_rationale = (
                    f"昨晚睡眠约 {fmt_minutes(sleep_last)}，低于 6 小时；"
                    "建议上午处理轻量任务，把高专注任务放到午后。"
                )
                sleep_evidence = ["timeline:sleep_minutes"]
            specs.append({
                "kind": "advice",
                "title": sleep_title,
                "rationale": sleep_rationale,
                "evidence": sleep_evidence,
            })
        if low_completion and completion_rate is not None:
            specs.append({
                "kind": "advice",
                "title": "最近 7 天完成率偏低，今天聚焦 1–2 件关键任务",
                "rationale": (
                    f"过去 7 天共记录 {history_total} 项任务，完成 {history_done} 项（{completion_pct}%）；"
                    "今天建议只安排 1–2 件最重要的事，避免继续堆积。"
                ),
                "evidence": ["recent_days:task_completion"],
            })
        results: list[dict[str, Any]] = []
        created = 0
        limited = False
        for spec in specs:
            try:
                res = self.create_agent_proposal(spec, actor=actor, default_source="rule")
            except HttpError as exc:
                if exc.code == "too_many_pending":
                    limited = True
                    break
                raise
            results.append(res)
            if not res["deduped"]:
                created += 1
        self.audit(actor, "agent.day_plan", f"date={day} created={created} total={len(results)}")
        return {
            "date": day,
            "generated_at": now_iso(),
            "created": created,
            "deduped": len(results) - created,
            "limited": limited,
            "proposals": [r["proposal"] for r in results],
        }

    @staticmethod
    def _agent_run_from_row(row: sqlite3.Row) -> dict[str, Any]:
        try:
            ids = json.loads(row["proposal_ids_json"] or "[]")
        except Exception:
            ids = []
        return {
            "day": row["day"],
            "kind": row["kind"],
            "trigger": row["trigger"],
            "ran_at": row["ran_at"],
            "created": int(row["created"] or 0),
            "deduped": int(row["deduped"] or 0),
            "limited": bool(row["limited"]),
            "proposal_ids": ids if isinstance(ids, list) else [],
        }

    def agent_plan_schedule(self) -> dict[str, Any]:
        """每日自动计划调度配置（环境变量可调；默认每天 06:30 本地时间开启）。"""
        raw_enabled = os.environ.get("PFC_AGENT_PLAN_ENABLED")
        enabled = True if raw_enabled is None else raw_enabled.strip().lower() not in ("0", "false", "off", "no", "")
        try:
            hour = int(os.environ.get("PFC_AGENT_PLAN_HOUR") or AGENT_PLAN_DEFAULT_HOUR)
        except (TypeError, ValueError):
            hour = AGENT_PLAN_DEFAULT_HOUR
        if not 0 <= hour <= 23:
            hour = AGENT_PLAN_DEFAULT_HOUR
        try:
            minute = int(os.environ.get("PFC_AGENT_PLAN_MINUTE") or AGENT_PLAN_DEFAULT_MINUTE)
        except (TypeError, ValueError):
            minute = AGENT_PLAN_DEFAULT_MINUTE
        if not 0 <= minute <= 59:
            minute = AGENT_PLAN_DEFAULT_MINUTE
        offset = int((datetime.now(local_tz()).utcoffset() or timedelta(0)).total_seconds())
        sign = "+" if offset >= 0 else "-"
        offset = abs(offset)
        return {
            "enabled": enabled,
            "hour": hour,
            "minute": minute,
            "label": f"{hour:02d}:{minute:02d}",
            "timezone": f"UTC{sign}{offset // 3600:02d}:{(offset % 3600) // 60:02d}",
        }

    def get_agent_status(self, day: str) -> dict[str, Any]:
        validate_date(day)
        schedule = self.agent_plan_schedule()
        now = datetime.now(local_tz())
        today = now.date().isoformat()
        with self._lock:
            with self._connect() as conn:
                self._expire_agent_proposals(conn)
                row = conn.execute(
                    "SELECT * FROM agent_runs WHERE day=? AND kind=? ORDER BY ran_at DESC, id DESC LIMIT 1",
                    (day, AGENT_AUTO_PLAN_KIND),
                ).fetchone()
                today_row = conn.execute(
                    "SELECT 1 FROM agent_runs WHERE day=? AND kind=? LIMIT 1",
                    (today, AGENT_AUTO_PLAN_KIND),
                ).fetchone()
                pending = conn.execute(
                    "SELECT COUNT(*) AS n FROM agent_proposals WHERE status='pending'"
                ).fetchone()["n"]
        next_run_at: str | None = None
        if schedule["enabled"]:
            target_today = now.replace(hour=schedule["hour"], minute=schedule["minute"], second=0, microsecond=0)
            if today_row is not None or now >= target_today:
                target_today = target_today + timedelta(days=1)
            next_run_at = target_today.isoformat(timespec="seconds")
        plan_context = self.get_plan_context()
        day_budget = (
            compute_day_budget(day, self.get_timeline(day), plan_context)
            if isinstance(plan_context, dict) else None
        )
        return {
            "date": day,
            "enabled": schedule["enabled"],
            "schedule": schedule,
            "next_run_at": next_run_at,
            "today_run": self._agent_run_from_row(row) if row else None,
            "pending_proposals": int(pending or 0),
            "profile": self.profile_context_status(),
            "day_budget": day_budget,
            "server_time": now_iso(),
        }

    def _maybe_auto_agent_plan(self, now: datetime | None = None) -> dict[str, Any] | None:
        """调度器调用的每日自动计划：到点且存在 plan_context 时每天最多生成一次规则提案。"""
        schedule = self.agent_plan_schedule()
        if not schedule["enabled"]:
            return None
        current = now or datetime.now(local_tz())
        if current.tzinfo is None:
            current = current.replace(tzinfo=local_tz())
        else:
            current = current.astimezone(local_tz())
        day = current.date().isoformat()
        target = current.replace(hour=schedule["hour"], minute=schedule["minute"], second=0, microsecond=0)
        if current < target:
            return None
        with self._connect() as conn:
            if conn.execute("SELECT 1 FROM agent_runs WHERE day=? AND kind=? LIMIT 1",
                            (day, AGENT_AUTO_PLAN_KIND)).fetchone():
                return None
        if self.get_plan_context() is None:
            return None
        try:
            result = self.generate_rule_day_plan(day, actor="scheduler")
        except Exception as exc:
            self.audit("scheduler", "agent.day_plan.error", str(exc)[:200])
            return None
        ids = [p["id"] for p in (result.get("proposals") or [])
               if isinstance(p, dict) and isinstance(p.get("id"), str)]
        with self._lock:
            with self._connect() as conn:
                cur = conn.execute(
                    "INSERT OR IGNORE INTO agent_runs(day, kind, trigger, ran_at, created, deduped, limited, proposal_ids_json)"
                    " VALUES (?,?,?,?,?,?,?,?)",
                    (day, AGENT_AUTO_PLAN_KIND, "schedule", now_iso(),
                     int(result.get("created") or 0), int(result.get("deduped") or 0),
                     1 if result.get("limited") else 0, json.dumps(ids, ensure_ascii=False)),
                )
                row = conn.execute("SELECT * FROM agent_runs WHERE day=? AND kind=?",
                                   (day, AGENT_AUTO_PLAN_KIND)).fetchone()
        return self._agent_run_from_row(row) if row else None

    def backup(self) -> dict[str, Any]:
        stamp = datetime.now(local_tz()).strftime("%Y%m%d-%H%M%S")
        dest = self.backups_dir / f"pfc-backup-{stamp}.zip"
        suffix = 2
        while dest.exists():
            dest = self.backups_dir / f"pfc-backup-{stamp}-{suffix}.zip"
            suffix += 1
        tmp = self.data_dir / f".backup-{stamp}-{secrets.token_hex(4)}.sqlite"
        try:
            with zipfile.ZipFile(dest, "w", zipfile.ZIP_DEFLATED) as zf:
                if self.db_path.exists():
                    # use sqlite backup for consistent snapshot
                    with self._connect() as src, closing(sqlite3.connect(tmp)) as dst:
                        src.backup(dst)
                    zf.write(tmp, arcname="data/pfc.sqlite")
                for f in self.files_dir.glob("*.json"):
                    zf.write(f, arcname=f"data/files/timeline/{f.name}")
        except Exception:
            dest.unlink(missing_ok=True)
            raise
        finally:
            tmp.unlink(missing_ok=True)
        # 只保留最近 N 份（默认 30），避免每日 cron 备份无限占用磁盘
        backups = sorted(self.backups_dir.glob("pfc-backup-*.zip"),
                         key=lambda p: (p.stat().st_mtime_ns, p.name))
        for old in backups[:-self.backup_keep] if len(backups) > self.backup_keep else []:
            try:
                old.unlink()
            except OSError:
                pass
        self.audit("admin", "backup", dest.name)
        return {"ok": True, "backup": str(dest), "bytes": dest.stat().st_size}

    def health(self) -> dict[str, Any]:
        return {"ok": True, "service": "pfc-hub", "api_version": API_VERSION,
                "schema_version": SCHEMA_VERSION, "bootstrapped": self.has_owner(),
                "retention_days": self.retention_days, "time": now_iso()}

    # ---------------- scheduler ----------------
    def run_aggregation_once(self) -> None:
        today = datetime.now(local_tz()).date()
        for day in ((today - timedelta(days=1)).isoformat(), today.isoformat()):
            try:
                with self._connect() as conn:
                    has_events = conn.execute("SELECT 1 FROM events WHERE day=? LIMIT 1", (day,)).fetchone()
                if has_events:
                    self.rebuild_day(day)
            except Exception as exc:  # pragma: no cover - scheduler best effort
                self.audit("scheduler", "aggregate.error", f"{day}:{exc}")
        if self._last_prune_day != today.isoformat():
            try:
                self.prune_old_data(self.retention_days)
            except Exception as exc:  # pragma: no cover
                self.audit("scheduler", "retention.error", str(exc)[:200])
        self._maybe_mifit_sync()
        self._maybe_weread_sync()

    def _maybe_weread_sync(self) -> None:
        """配置 Key 后每 60 分钟同步近 7 天微信读书阅读时长；失败只更新数据源状态。"""
        if self.demo_mode or not self._weread_key():
            return
        if self._weread_auth_failed:
            return
        now = time.monotonic()
        if now - self._weread_last_attempt < WEREAD_AUTO_SYNC_SECONDS:
            return
        if not self._weread_lock.acquire(blocking=False):
            return
        try:
            self._weread_last_attempt = now
            self.weread_sync("scheduler", 7)
        except HttpError as exc:
            if exc.code == "weread_auth_failed":
                self._weread_auth_failed = True
            self.audit("scheduler", "weread.error", str(exc.message or exc.code)[:200])
        except Exception as exc:
            self.audit("scheduler", "weread.error", str(exc)[:200])
        finally:
            self._weread_lock.release()

    def _maybe_mifit_sync(self) -> None:
        """每 15 分钟同步一次小米健康（与时间轴刷新同节拍）；失效后等重新扫码。"""
        if self.demo_mode or not self.mifit_available():
            return
        if not (self.mifit_dir / "session.json").exists():
            return
        if self._mifit_auth_failed:
            return
        now = time.monotonic()
        if now - self._mifit_last_attempt < 10 * 60:
            return
        if not self._mifit_lock.acquire(blocking=False):
            return
        try:
            self._mifit_last_attempt = now
            self.mifit_sync("scheduler", 2)
        except HttpError as exc:
            if exc.code == "auth_required":
                self._mifit_auth_failed = True
            self.audit("scheduler", "mifit.error", str(exc.message or exc.code)[:200])
        except Exception as exc:
            self.audit("scheduler", "mifit.error", str(exc)[:200])
        finally:
            self._mifit_lock.release()

    def start_scheduler(self) -> threading.Thread:
        def loop() -> None:
            while True:
                now = datetime.now(local_tz())
                nxt = parse_dt(next_refresh_at(now))
                wait = max(1.0, (nxt - datetime.now(local_tz())).total_seconds() + 5)
                time.sleep(min(wait, 60))
                now2 = datetime.now(local_tz())
                if now2 >= nxt:
                    self.run_aggregation_once()
                    self._maybe_auto_agent_plan(now2)
        t = threading.Thread(target=loop, name="pfc-scheduler", daemon=True)
        t.start()
        return t


def validate_date(day: str) -> None:
    try:
        parsed = date_cls.fromisoformat(day)
        if parsed.isoformat() != day:
            raise ValueError
    except Exception:
        raise HttpError(400, "invalid_request", "date 必须为 YYYY-MM-DD")


class HubHandler(BaseHTTPRequestHandler):
    server_version = "PFCHub/" + API_VERSION
    hub: PfcHub
    web_dir: Path

    def log_message(self, fmt: str, *args: Any) -> None:  # quiet default logs (no payloads)
        return

    @property
    def client_ip(self) -> str:
        """真实客户端 IP：本机反代（nginx）会带 X-Real-IP / X-Forwarded-For，用于按 IP 限流与 demo 判定。"""
        peer = str(self.client_address[0])
        if peer in ("127.0.0.1", "::1", "::ffff:127.0.0.1"):
            real = (self.headers.get("X-Real-IP") or "").strip()
            if real:
                return real[:64]
            fwd = (self.headers.get("X-Forwarded-For") or "").split(",")[0].strip()
            if fwd:
                return fwd[:64]
        return peer

    def _send(self, status: int, body: bytes, content_type: str = "application/json; charset=utf-8") -> None:
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Cache-Control", "no-store")
        # Obsidian 桌面端页面 origin 为 app://obsidian.md，带 Authorization 的 fetch 会触发 CORS 预检。
        # 所有 API 都要求 Bearer token（无 Cookie 会话），因此允许任意 origin 读取响应是安全的。
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Headers", "Authorization, Content-Type")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS")
        self.send_header("Access-Control-Max-Age", "600")
        self.end_headers()
        try:
            self.wfile.write(body)
        except BrokenPipeError:
            pass

    def do_OPTIONS(self) -> None:
        self.send_response(204)
        self.send_header("Content-Length", "0")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Headers", "Authorization, Content-Type")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS")
        self.send_header("Access-Control-Max-Age", "600")
        self.send_header("Access-Control-Allow-Private-Network", "true")
        self.end_headers()

    def _json(self, status: int, payload: Any) -> None:
        self._send(status, json.dumps(payload, ensure_ascii=False).encode("utf-8"))

    def _error(self, err: HttpError) -> None:
        self._json(err.status, {"error": {"code": err.code, "message": err.message, "details": err.details}})

    def _bearer(self) -> str:
        return self.headers.get("Authorization", "")

    def _auth(self, admin: bool = False, write: bool = False, allow_agent: bool = False) -> dict[str, str]:
        try:
            a = self.hub.authenticate(self._bearer())
        except HttpError:
            raise
        if a.get("role") == "device" and a.get("source") == "agent" and not allow_agent:
            raise HttpError(
                403, "agent_scope_limited",
                "Agent 令牌仅可访问 /api/v1/agent 的上下文、提案与状态接口，不能读取原始数据或替用户决策",
            )
        if admin and a.get("role") != "admin":
            raise HttpError(403, "forbidden", "需要 admin 令牌")
        if write and a.get("role") == "web":
            raise HttpError(403, "forbidden", "网页端登录仅可查看，不能修改数据")
        key = "api:" + str(a.get("device_id") or a.get("role") or "unknown")
        self.hub.check_rate(key, 300)
        return a

    def _require_agent_owner(self, auth: dict[str, str]) -> None:
        """外部 Agent 客户端管理仅允许 admin 或 Obsidian 插件设备令牌；web/agent/其它设备一律 403。"""
        self._require_owner(auth, "外部 Agent 管理仅允许 admin 或 Obsidian 插件设备令牌")

    def _require_owner(self, auth: dict[str, str], message: str = "仅允许 admin 或 Obsidian 插件设备令牌") -> None:
        """管理操作（配对码、外部 Agent 客户端）仅允许 admin 或已配对的 Obsidian 插件设备。"""
        role = auth.get("role")
        if role != "admin" and not (role == "device" and auth.get("source") == "obsidian"):
            raise HttpError(403, "forbidden", message)

    def _read_json(self) -> dict[str, Any]:
        try:
            length = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            raise HttpError(400, "invalid_request", "Content-Length 无效")
        if length < 0:
            raise HttpError(400, "invalid_request", "Content-Length 无效")
        if length > MAX_BODY:
            raise HttpError(413, "payload_too_large", "请求体超过 1MB")
        if length <= 0:
            return {}
        raw = self.rfile.read(length)
        try:
            data = json.loads(raw.decode("utf-8"))
        except Exception:
            raise HttpError(400, "invalid_request", "JSON 格式错误")
        if not isinstance(data, dict):
            raise HttpError(400, "invalid_request", "请求体必须为 JSON 对象")
        return data

    def _serve_static(self, rel: str) -> None:
        target = (self.web_dir / rel).resolve()
        if not str(target).startswith(str(self.web_dir.resolve())) or not target.is_file():
            self._json(404, {"error": {"code": "not_found", "message": "not found", "details": {}}})
            return
        ctype = {
            ".html": "text/html; charset=utf-8",
            ".js": "application/javascript; charset=utf-8",
            ".css": "text/css; charset=utf-8",
            ".svg": "image/svg+xml",
        }.get(target.suffix.lower(), "application/octet-stream")
        self._send(200, target.read_bytes(), ctype)

    def do_GET(self) -> None:
        try:
            parsed = urllib.parse.urlsplit(self.path)
            path = parsed.path
            qs = urllib.parse.parse_qs(parsed.query)
            if path == "/" or path == "/index.html":
                return self._serve_static("index.html")
            if path == "/m" or path == "/mobile.html":
                return self._serve_static("mobile.html")
            if path in ("/app.js", "/styles.css", "/map.js", "/map.css"):
                return self._serve_static(path[1:])
            if path == "/api/v1/health":
                return self._json(200, self.hub.health())
            if path == "/api/v1/demo/session":
                return self._json(200, self.hub.demo_session(self.client_ip))
            if path == "/api/v1/version":
                return self._json(200, {"api_version": API_VERSION, "contract": "v0"})
            if path == "/api/v1/web/auth":
                return self._json(200, {"configured": self.hub.web_auth_status()["configured"]})
            if path == "/api/v1/web/companion":
                self._auth()
                return self._json(200, self.hub.web_companion_bootstrap())
            if path == "/api/v1/auth/me":
                return self._json(200, {"auth": self._auth(allow_agent=True)})
            if path == "/api/v1/status":
                return self._json(200, self.hub.device_status(self._auth()))
            if path == "/api/v1/devices":
                self._auth(admin=True)
                return self._json(200, {"devices": self.hub.list_devices()})
            if path == "/api/v1/reminders":
                self._auth()
                return self._json(200, self.hub.get_reminders())
            if path == "/api/v1/plan-context":
                self._auth()
                return self._json(200, {"plan_context": self.hub.get_plan_context()})
            if path == "/api/v1/profile-context":
                self._auth()
                return self._json(200, {"profile_context": self.hub.get_profile_context()})
            if path == "/api/v1/agent/guide":
                self._auth(allow_agent=True)
                guide = self.hub.get_agent_guide()
                fmt = (qs.get("format") or ["json"])[0].strip().lower()
                if fmt in ("markdown", "md", "text"):
                    return self._send(200, guide["markdown"].encode("utf-8"), "text/markdown; charset=utf-8")
                return self._json(200, guide)
            if path == "/api/v1/agent/clients":
                auth = self._auth()
                self._require_agent_owner(auth)
                clients = self.hub.list_agent_clients()
                return self._json(200, {"clients": clients, "count": len(clients), "server_time": now_iso()})
            if path == "/api/v1/agent/context":
                self._auth(allow_agent=True)
                day = (qs.get("date") or [datetime.now(local_tz()).date().isoformat()])[0]
                return self._json(200, self.hub.get_agent_context(day))
            if path == "/api/v1/agent/proposals":
                self._auth(allow_agent=True)
                status = (qs.get("status") or ["pending"])[0]
                try:
                    limit = int((qs.get("limit") or ["50"])[0])
                except ValueError:
                    raise HttpError(400, "invalid_request", "limit 必须为整数")
                return self._json(200, self.hub.list_agent_proposals(status, limit))
            if path == "/api/v1/agent/status":
                self._auth(allow_agent=True)
                day = (qs.get("date") or [datetime.now(local_tz()).date().isoformat()])[0]
                return self._json(200, self.hub.get_agent_status(day))
            if path == "/api/v1/days":
                self._auth()
                try:
                    limit = int((qs.get("limit") or ["30"])[0])
                except ValueError:
                    raise HttpError(400, "invalid_request", "limit 必须为整数")
                return self._json(200, {"days": self.hub.list_days(limit)})
            m = re.fullmatch(r"/api/v1/timeline/(\d{4}-\d{2}-\d{2})", path)
            if m:
                self._auth()
                force = (qs.get("refresh") or ["0"])[0] in ("1", "true")
                return self._json(200, self.hub.get_timeline(m.group(1), force))
            m = re.fullmatch(r"/api/v1/map/(\d{4}-\d{2}-\d{2})", path)
            if m:
                self._auth()
                return self._json(200, self.hub.get_map_trace(m.group(1)))
            m = re.fullmatch(r"/api/v1/snapshots/(\d{4}-\d{2}-\d{2})", path)
            if m:
                self._auth()
                return self._json(200, self.hub.get_snapshot(m.group(1)))
            if path == "/api/v1/sources":
                self._auth()
                with self.hub._connect() as conn:
                    rows = [dict(r) for r in conn.execute("SELECT * FROM source_status ORDER BY source").fetchall()]
                return self._json(200, {"sources": rows, "adapters": self.hub.get_source_adapters()})
            if path == "/api/v1/sources/xiaomi/login/status":
                self._auth()
                login_id = (qs.get("login_id") or [""])[0]
                return self._json(200, self.hub.get_xiaomi_login(login_id))
            if path == "/api/v1/audit":
                self._auth(admin=True)
                with self.hub._connect() as conn:
                    rows = [dict(r) for r in conn.execute("SELECT ts,actor,action,detail FROM audit ORDER BY id DESC LIMIT 50").fetchall()]
                return self._json(200, {"audit": rows})
            if path == "/openapi.json":
                contract = self.web_dir.parent.parent / "contracts" / "v0" / "openapi.yaml"
                return self._json(200, {"openapi": "3.1.0", "info": {"title": "PFC Hub API", "version": API_VERSION},
                                        "contract_file": str(contract.name) if contract.exists() else "contracts/v0/openapi.yaml"})
            raise HttpError(404, "not_found", "路径不存在")
        except HttpError as exc:
            self._error(exc)
        except Exception as exc:  # pragma: no cover
            self._json(500, {"error": {"code": "internal_error", "message": str(exc)[:200], "details": {}}})

    def do_POST(self) -> None:
        try:
            path = urllib.parse.urlsplit(self.path).path
            body = self._read_json()
            if path == "/api/v1/bootstrap":
                return self._json(200, self.hub.bootstrap(str(body.get("setup_secret") or "")))
            if path == "/api/v1/pair/redeem":
                self.hub.check_rate("pair-ip:" + self.client_ip, 60)
                return self._json(200, self.hub.redeem_pair_code(
                    body.get("code", ""), body.get("device_name", ""), body.get("source", "client")))
            if path == "/api/v1/web/login":
                return self._json(200, self.hub.web_login(
                    str(body.get("username") or ""), str(body.get("password") or ""), self.client_ip))
            if path == "/api/v1/web/logout":
                self._auth()
                return self._json(200, self.hub.web_logout(self._bearer()))
            if path == "/api/v1/web/companion/chat":
                auth = self._auth()
                actor = str(auth.get("username") or auth.get("device_id") or auth.get("role") or "web")
                self.hub.check_rate("companion:" + actor, 60)
                return self._json(200, self.hub.web_companion_reply(body.get("choice_id")))
            if path == "/api/v1/pair/codes":
                auth = self._auth(write=True)
                self._require_owner(auth, "生成配对码仅允许 admin 或已配对的 Obsidian 插件设备令牌")
                return self._json(200, self.hub.create_pair_code(str(auth.get("device_id") or auth.get("role") or "admin")))
            if path == "/api/v1/ingest/batch":
                auth = self._auth(write=True)
                self.hub.check_rate("ingest:" + str(auth.get("device_id") or auth.get("role") or "unknown"), 120)
                return self._json(200, self.hub.ingest_batch(auth, body))
            if path == "/api/v1/admin/prune":
                self._auth(admin=True)
                days = body.get("days")
                counts = self.hub.prune_old_data(int(days) if isinstance(days, int) else None)
                return self._json(200, {"ok": True, "removed": counts})
            if path == "/api/v1/admin/reset":
                auth = self._auth(write=True)
                role = auth.get("role")
                if role != "admin" and not (role == "device" and auth.get("source") == "obsidian"):
                    raise HttpError(403, "forbidden", "重置云端数据仅允许 admin 或 Obsidian 插件设备令牌")
                keep = str(auth.get("device_id") or "") if role == "device" else None
                actor = str(auth.get("device_id") or role or "admin")
                return self._json(200, self.hub.reset_cloud_data(
                    str(body.get("scope") or "data"), actor=actor, keep_device_id=keep))
            if path == "/api/v1/admin/rotate":
                auth = self._auth(admin=True)
                actor = str(auth.get("device_id") or auth.get("actor") or "admin")
                return self._json(200, self.hub.rotate_admin_token(actor))
            m = re.fullmatch(r"/api/v1/aggregate/(\d{4}-\d{2}-\d{2})", path)
            if m:
                self._auth(admin=True)
                return self._json(200, self.hub.rebuild_day(m.group(1)))
            m = re.fullmatch(r"/api/v1/agent/brief/(\d{4}-\d{2}-\d{2})", path)
            if m:
                self._auth()
                return self._json(200, self.hub.make_brief(m.group(1), str(body.get("kind") or "rule")))
            if path == "/api/v1/agent/clients":
                auth = self._auth(write=True)
                self._require_agent_owner(auth)
                actor = str(auth.get("device_id") or auth.get("actor") or auth.get("role") or "admin")
                self.hub.check_rate("agent-clients:" + actor, 30)
                return self._json(200, self.hub.create_agent_client(body.get("name"), actor))
            if path == "/api/v1/agent/proposals":
                auth = self._auth(write=True, allow_agent=True)
                actor = str(auth.get("device_id") or auth.get("actor") or auth.get("role") or "agent")
                self.hub.check_rate("agent-proposals:" + actor, 60)
                return self._json(200, self.hub.create_agent_proposal(body, actor=actor))
            if path == "/api/v1/agent/day-plan":
                auth = self._auth(write=True, allow_agent=True)
                actor = str(auth.get("device_id") or auth.get("actor") or auth.get("role") or "agent")
                self.hub.check_rate("agent-day-plan:" + actor, 30)
                day = str(body.get("date") or datetime.now(local_tz()).date().isoformat())
                return self._json(200, self.hub.generate_rule_day_plan(day, actor=actor))
            m = re.fullmatch(r"/api/v1/agent/proposals/(prop_[a-f0-9]{6,24})/decision", path)
            if m:
                auth = self._auth(write=True)
                role = auth.get("role")
                if role != "admin" and not (role == "device" and auth.get("source") == "obsidian"):
                    raise HttpError(403, "forbidden", "提案决策仅允许 admin 或 Obsidian 插件设备令牌")
                actor = str(auth.get("device_id") or auth.get("actor") or auth.get("role") or "agent")
                self.hub.check_rate("agent-decision:" + actor, 120)
                return self._json(200, self.hub.decide_agent_proposal(
                    m.group(1), str(body.get("decision") or body.get("status") or ""),
                    str(body.get("note") or ""), actor=actor))
            if path == "/api/v1/backup":
                self._auth(admin=True)
                return self._json(200, self.hub.backup())
            if path == "/api/v1/sources/xiaomi/login/start":
                auth = self._auth(write=True)
                actor = str(auth.get("device_id") or auth.get("actor") or "")
                self.hub.check_rate("sources:" + actor, 60)
                return self._json(200, self.hub.start_xiaomi_login(actor))
            if path == "/api/v1/sources/xiaomi/login/confirm":
                auth = self._auth(write=True)
                actor = str(auth.get("device_id") or auth.get("actor") or "")
                return self._json(200, self.hub.confirm_xiaomi_login(str(body.get("login_id") or ""), actor))
            if path == "/api/v1/sources/xiaomi/sync":
                auth = self._auth(write=True)
                actor = str(auth.get("device_id") or auth.get("actor") or "")
                self.hub.check_rate("mifit-sync:" + actor, 30)
                days = body.get("days")
                return self._json(200, self.hub.mifit_sync(actor, int(days) if isinstance(days, int) else 3))
            if path == "/api/v1/sources/weread/test":
                auth = self._auth(write=True)
                actor = str(auth.get("device_id") or auth.get("actor") or "")
                return self._json(200, self.hub.test_weread(actor))
            if path == "/api/v1/sources/weread/sync":
                auth = self._auth(write=True)
                actor = str(auth.get("device_id") or auth.get("actor") or "")
                self.hub.check_rate("weread-sync:" + actor, 20)
                days = body.get("days")
                return self._json(200, self.hub.weread_sync(actor, int(days) if isinstance(days, int) else 7))
            raise HttpError(404, "not_found", "路径不存在")
        except HttpError as exc:
            self._error(exc)
        except Exception as exc:  # pragma: no cover
            self._json(500, {"error": {"code": "internal_error", "message": str(exc)[:200], "details": {}}})

    def do_PUT(self) -> None:
        try:
            path = urllib.parse.urlsplit(self.path).path
            body = self._read_json()
            if path == "/api/v1/reminders":
                self._auth(write=True)
                return self._json(200, self.hub.put_reminders(body))
            if path == "/api/v1/web/password":
                auth = self._auth(admin=True)
                actor = str(auth.get("device_id") or auth.get("actor") or "admin")
                return self._json(200, self.hub.set_web_password(
                    str(body.get("username") or ""), str(body.get("password") or ""), actor))
            if path == "/api/v1/plan-context":
                auth = self._auth(write=True)
                stored = self.hub.put_plan_context(body)
                self.hub.audit(str(auth.get("device_id") or auth.get("actor") or ""), "plan_context.update",
                               f"tasks={len(body.get('tasks') or [])}")
                return self._json(200, stored)
            if path == "/api/v1/profile-context":
                auth = self._auth(write=True)
                stored = self.hub.put_profile_context(body)
                doc_count = int(stored.get("documents") or 0)
                self.hub.audit(str(auth.get("device_id") or auth.get("actor") or ""), "profile_context.update",
                               f"documents={doc_count}")
                return self._json(200, stored)
            if path == "/api/v1/sources/weread/key":
                auth = self._auth(write=True)
                actor = str(auth.get("device_id") or auth.get("actor") or "")
                return self._json(200, self.hub.put_weread_key(body.get("api_key"), actor))
            raise HttpError(404, "not_found", "路径不存在")
        except HttpError as exc:
            self._error(exc)
        except Exception as exc:  # pragma: no cover
            self._json(500, {"error": {"code": "internal_error", "message": str(exc)[:200], "details": {}}})

    def do_DELETE(self) -> None:
        try:
            path = urllib.parse.urlsplit(self.path).path
            if path == "/api/v1/web/password":
                auth = self._auth(admin=True)
                actor = str(auth.get("device_id") or auth.get("actor") or "admin")
                q = urllib.parse.parse_qs(urllib.parse.urlsplit(self.path).query)
                username = (q.get("username") or [""])[0]
                return self._json(200, self.hub.remove_web_account(username, actor))
            if path == "/api/v1/plan-context":
                self._auth(admin=True)
                return self._json(200, self.hub.clear_plan_context())
            if path == "/api/v1/profile-context":
                self._auth(admin=True)
                return self._json(200, self.hub.clear_profile_context())
            m = re.fullmatch(r"/api/v1/agent/clients/(dev_[a-f0-9]{6,24})", path)
            if m:
                auth = self._auth(write=True)
                self._require_agent_owner(auth)
                actor = str(auth.get("device_id") or auth.get("actor") or auth.get("role") or "admin")
                return self._json(200, self.hub.revoke_agent_client(m.group(1), actor))
            m = re.fullmatch(r"/api/v1/devices/([A-Za-z0-9_\-]+)", path)
            if m:
                auth = self._auth(admin=True)
                return self._json(200, self.hub.revoke_device(m.group(1), auth["device_id"]))
            raise HttpError(404, "not_found", "路径不存在")
        except HttpError as exc:
            self._error(exc)
        except Exception as exc:  # pragma: no cover
            self._json(500, {"error": {"code": "internal_error", "message": str(exc)[:200], "details": {}}})


def create_server(host: str, port: int, data_dir: str | Path, setup_secret: str | None = None,
                  demo_mode: bool = True) -> tuple[ThreadingHTTPServer, PfcHub]:
    hub = PfcHub(data_dir, setup_secret=setup_secret, demo_mode=demo_mode)
    handler_cls = type("BoundHubHandler", (HubHandler,), {
        "hub": hub,
        "web_dir": Path(__file__).parent / "web",
    })
    httpd = ThreadingHTTPServer((host, port), handler_cls)
    httpd.daemon_threads = True
    return httpd, hub


def main() -> None:
    parser = argparse.ArgumentParser(description="PFC Hub server (v0.2.0)")
    parser.add_argument("--host", default=os.environ.get("PFC_HUB_HOST", "127.0.0.1"))
    parser.add_argument("--port", type=int, default=int(os.environ.get("PFC_HUB_PORT", "8765")))
    parser.add_argument("--data", default=os.environ.get("PFC_HUB_DATA", str(Path(__file__).parent / "data")))
    parser.add_argument("--setup-secret", default=os.environ.get("PFC_SETUP_SECRET", "pfc-demo-setup"))
    parser.add_argument("--no-demo-mode", action="store_true")
    parser.add_argument("--no-scheduler", action="store_true")
    parser.add_argument("--set-web-password", nargs=2, metavar=("USERNAME", "PASSWORD"),
                        help="新增/修改一个网页端登录账号后退出（写入 DATA/secrets/web_auth.json，可多次执行配置多个账号）")
    parser.add_argument("--remove-web-account", metavar="USERNAME",
                        help="删除一个网页端登录账号并吊销其会话后退出")
    args = parser.parse_args()
    if args.set_web_password:
        hub = PfcHub(args.data, setup_secret=args.setup_secret, demo_mode=True)
        result = hub.set_web_password(args.set_web_password[0], args.set_web_password[1], actor="cli")
        print(json.dumps(result, ensure_ascii=False))
        return
    if args.remove_web_account:
        hub = PfcHub(args.data, setup_secret=args.setup_secret, demo_mode=True)
        result = hub.remove_web_account(args.remove_web_account, actor="cli")
        print(json.dumps(result, ensure_ascii=False))
        return
    httpd, hub = create_server(args.host, args.port, args.data, args.setup_secret, not args.no_demo_mode)
    web_user = os.environ.get("PFC_WEB_USER", "").strip()
    web_pass = os.environ.get("PFC_WEB_PASSWORD", "")
    if web_user and web_pass and not hub.web_auth_status()["configured"]:
        hub.set_web_password(web_user, web_pass, actor="env")
    if not args.no_scheduler:
        hub.start_scheduler()
    print(f"[pfc-hub] listening on http://{args.host}:{args.port} data={hub.data_dir}", flush=True)
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()