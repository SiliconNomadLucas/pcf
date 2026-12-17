#!/usr/bin/env python3
"""PFC Windows 桌面采集器（demo，零第三方依赖，Python 3.10+）。

采集范围（只读、最小化、可解释）：
- 前台窗口 + 应用名 + 空闲检测（Windows API；不截屏、不记键盘内容）
- Chrome / Edge 浏览器历史 SQLite 只读副本（仅 URL/标题/访问时间，最近时间窗；不读 cookie/密码）
- 可选 AI 导出目录监听（--ai-export-dir，读取新增 .md/.txt 的标题与截断正文）

上报：POST /api/v1/ingest/batch（Bearer 设备令牌）；失败时进本机 queue.jsonl，网络恢复后重试。
运行：python desktop/pfc_desktop_agent.py --once --hub-url http://127.0.0.1:8765 --token pfc_dev_...
说明：正式计划为 Tauri 托盘程序；这是单夜可运行的最小采集演示，接口与事件契约一致。
"""
from __future__ import annotations

import argparse
import ctypes
import ctypes.wintypes as wt
import hashlib
import json
import os
import shutil
import sqlite3
import sys
import tempfile
import time
import urllib.error
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

DEFAULT_HUB = os.environ.get("PFC_HUB_URL", "http://127.0.0.1:8765")
STATE_DIR = Path(os.environ.get("PFC_STATE_DIR", str(Path.home() / ".pfc")))
STATE_FILE = STATE_DIR / "desktop_state.json"
QUEUE_FILE = STATE_DIR / "queue.jsonl"


def now_iso() -> str:
    return datetime.now().astimezone().isoformat(timespec="seconds")


def stable_id(*parts: Any) -> str:
    h = hashlib.sha256("|".join(str(p) for p in parts).encode("utf-8")).hexdigest()[:24]
    return f"desk-{h}"


# ---------------------------------------------------------------- Windows APIs
class LASTINPUTINFO(ctypes.Structure):
    _fields_ = [("cbSize", wt.UINT), ("dwTime", wt.DWORD)]


def is_windows() -> bool:
    return os.name == "nt"


def get_idle_seconds() -> float:
    if not is_windows():
        return 0.0
    info = LASTINPUTINFO()
    info.cbSize = ctypes.sizeof(LASTINPUTINFO)
    if not ctypes.windll.user32.GetLastInputInfo(ctypes.byref(info)):
        return 0.0
    ctypes.windll.kernel32.GetTickCount64.restype = ctypes.c_ulonglong
    tick = int(ctypes.windll.kernel32.GetTickCount64() & 0xFFFFFFFF)
    diff = tick - info.dwTime
    if diff < 0:
        diff += 0x100000000
    return max(0.0, diff / 1000.0)


def get_foreground_window() -> dict[str, str] | None:
    if not is_windows():
        return None
    user32 = ctypes.windll.user32
    hwnd = user32.GetForegroundWindow()
    if not hwnd:
        return None
    length = user32.GetWindowTextLengthW(hwnd)
    buf = ctypes.create_unicode_buffer(length + 1)
    user32.GetWindowTextW(hwnd, buf, length + 1)
    pid = wt.DWORD()
    user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
    app = ""
    try:
        PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
        kernel32 = ctypes.windll.kernel32
        kernel32.OpenProcess.restype = wt.HANDLE
        kernel32.OpenProcess.argtypes = [wt.DWORD, wt.BOOL, wt.DWORD]
        kernel32.QueryFullProcessImageNameW.argtypes = [wt.HANDLE, wt.DWORD, wt.LPWSTR, ctypes.POINTER(wt.DWORD)]
        kernel32.CloseHandle.argtypes = [wt.HANDLE]
        handle = kernel32.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, False, pid.value)
        if handle:
            try:
                size = wt.DWORD(1024)
                path_buf = ctypes.create_unicode_buffer(size.value)
                if kernel32.QueryFullProcessImageNameW(handle, 0, path_buf, ctypes.byref(size)):
                    app = Path(path_buf.value).stem
            finally:
                kernel32.CloseHandle(handle)
    except Exception:
        app = ""
    title = (buf.value or "").strip()[:180]
    if not app and not title:
        return None
    return {"app": app or "未知应用", "title": title or app or "桌面窗口"}


# ---------------------------------------------------------------- Browser history
CHROME_EPOCH = datetime(1601, 1, 1, tzinfo=timezone.utc)


def chrome_time_to_dt(value: int) -> datetime:
    return CHROME_EPOCH + timedelta(microseconds=int(value or 0))


def browser_history_paths() -> list[tuple[str, Path]]:
    paths: list[tuple[str, Path]] = []
    if is_windows():
        local = Path(os.environ.get("LOCALAPPDATA", ""))
        candidates = [
            ("edge", local / "Microsoft" / "Edge" / "User Data"),
            ("chrome", local / "Google" / "Chrome" / "User Data"),
        ]
        for browser, root in candidates:
            if not root.exists():
                continue
            for profile in ["Default", "Profile 1", "Profile 2"]:
                db = root / profile / "History"
                if db.exists():
                    paths.append((f"{browser}:{profile}", db))
    return paths


def collect_browser_history(state: dict[str, Any], max_items: int = 12) -> list[dict[str, Any]]:
    """读取浏览器历史 SQLite 副本；返回新增访问事件，并更新 state 中的水位。"""
    events: list[dict[str, Any]] = []
    last_visit = state.setdefault("browser_last_visit", {})
    now = datetime.now(timezone.utc)
    for key, db_path in browser_history_paths():
        prev = int(last_visit.get(key) or 0)
        if prev <= 0:
            # 首次运行只采集最近 30 分钟，避免把整个历史灌入 Hub
            prev_epoch = now - timedelta(minutes=30)
            prev_ts = int((prev_epoch - CHROME_EPOCH).total_seconds() * 1_000_000)
        else:
            prev_ts = prev
        tmp_path = None
        try:
            fd, tmp_path = tempfile.mkstemp(prefix="pfc-hist-", suffix=".sqlite")
            os.close(fd)
            shutil.copy2(db_path, tmp_path)
            for suffix in ("-wal", "-shm"):
                side = Path(str(db_path) + suffix)
                if side.exists():
                    try:
                        shutil.copy2(side, tmp_path + suffix)
                    except OSError:
                        pass
            con = sqlite3.connect(f"file:{tmp_path}?mode=ro", uri=True)
            try:
                rows = con.execute(
                    "SELECT url, title, last_visit_time FROM urls "
                    "WHERE last_visit_time > ? ORDER BY last_visit_time ASC LIMIT ?",
                    (prev_ts, max_items),
                ).fetchall()
            finally:
                con.close()
            newest = prev_ts
            for url, title, visit_time in rows:
                newest = max(newest, int(visit_time or 0))
                domain = ""
                try:
                    from urllib.parse import urlsplit
                    domain = urlsplit(url).hostname or ""
                    if domain.startswith("www."):
                        domain = domain[4:]
                except Exception:
                    pass
                dt = chrome_time_to_dt(visit_time)
                clean_title = (title or domain or "网页").strip()[:180]
                events.append({
                    "event_id": stable_id("browser", key, url, visit_time),
                    "type": "browser",
                    "ts": dt.astimezone().isoformat(timespec="seconds"),
                    "end_ts": (dt + timedelta(minutes=1)).astimezone().isoformat(timespec="seconds"),
                    "source": "desktop",
                    "payload": {"domain": domain, "title": clean_title, "url": url[:300], "minutes": 1},
                })
            if rows:
                last_visit[key] = newest
        except Exception:
            # 浏览器未安装/数据库损坏/被锁定：跳过，不影响窗口采集
            continue
        finally:
            if tmp_path:
                for suffix in ("", "-wal", "-shm"):
                    try:
                        os.remove(tmp_path + suffix)
                    except OSError:
                        pass
    return events


# ---------------------------------------------------------------- AI export folder
def collect_ai_exports(state: dict[str, Any], folder: str | None, max_items: int = 5) -> list[dict[str, Any]]:
    if not folder:
        return []
    root = Path(folder).expanduser()
    if not root.exists():
        return []
    seen = state.setdefault("ai_seen", {})
    cutoff = time.time() - 3600
    events: list[dict[str, Any]] = []
    try:
        files = sorted((p for p in root.rglob("*") if p.is_file() and p.suffix.lower() in {".md", ".txt"}),
                       key=lambda p: p.stat().st_mtime, reverse=True)
    except OSError:
        return []
    for file in files[:50]:
        try:
            st = file.stat()
            if st.st_mtime < cutoff:
                continue
            key = str(file.resolve())
            if seen.get(key) == int(st.st_mtime):
                continue
            raw = file.read_text(encoding="utf-8", errors="replace")[:4000]
            title = file.stem
            for line in raw.splitlines():
                if line.strip().startswith("#"):
                    title = line.strip().lstrip("#").strip()[:180] or title
                    break
            seen[key] = int(st.st_mtime)
            events.append({
                "event_id": stable_id("ai_doc", key, int(st.st_mtime)),
                "type": "ai_doc",
                "ts": datetime.fromtimestamp(st.st_mtime).astimezone().isoformat(timespec="seconds"),
                "source": "desktop",
                "payload": {"title": title, "body": raw[:1000]},
            })
            if len(events) >= max_items:
                break
        except OSError:
            continue
    return events


# ---------------------------------------------------------------- Transport / queue
def post_batch(base: str, token: str, events: list[dict[str, Any]]) -> dict[str, Any]:
    body = json.dumps({"sent_at": now_iso(), "events": events}, ensure_ascii=False).encode("utf-8")
    req = urllib.request.Request(
        base.rstrip("/") + "/api/v1/ingest/batch",
        data=body,
        method="POST",
        headers={"Content-Type": "application/json", "Authorization": f"Bearer {token}"},
    )
    with urllib.request.urlopen(req, timeout=10) as resp:
        return json.loads(resp.read().decode("utf-8") or "{}")


def flush_queue(base: str, token: str) -> int:
    if not QUEUE_FILE.exists():
        return 0
    lines = [line for line in QUEUE_FILE.read_text(encoding="utf-8").splitlines() if line.strip()]
    if not lines:
        return 0
    remaining: list[str] = []
    sent = 0
    for chunk_start in range(0, len(lines), 200):
        chunk = lines[chunk_start : chunk_start + 200]
        events = []
        bad: list[str] = []
        for line in chunk:
            try:
                events.append(json.loads(line))
            except Exception:
                bad.append(line)
        if not events:
            continue
        try:
            post_batch(base, token, events)
            sent += len(events)
        except Exception:
            remaining.extend(chunk)
    # 未成功发送的保留
    if remaining:
        QUEUE_FILE.write_text("\n".join(remaining) + "\n", encoding="utf-8")
    else:
        try:
            QUEUE_FILE.unlink()
        except OSError:
            pass
    return sent


def enqueue(events: list[dict[str, Any]]) -> None:
    STATE_DIR.mkdir(parents=True, exist_ok=True)
    with QUEUE_FILE.open("a", encoding="utf-8") as fh:
        for ev in events:
            fh.write(json.dumps(ev, ensure_ascii=False) + "\n")


def send_or_queue(base: str, token: str, events: list[dict[str, Any]]) -> dict[str, Any]:
    if not events:
        return {"accepted": 0, "queued": 0, "duplicates": 0}
    STATE_DIR.mkdir(parents=True, exist_ok=True)
    flush_queue(base, token)
    try:
        res = post_batch(base, token, events)
        return {"accepted": res.get("accepted", len(events)), "queued": 0, "duplicates": res.get("duplicates", 0), "response": res}
    except Exception as exc:
        enqueue(events)
        return {"accepted": 0, "queued": len(events), "error": str(exc)}


def load_state() -> dict[str, Any]:
    try:
        return json.loads(STATE_FILE.read_text(encoding="utf-8"))
    except Exception:
        return {}


def save_state(state: dict[str, Any]) -> None:
    STATE_DIR.mkdir(parents=True, exist_ok=True)
    STATE_FILE.write_text(json.dumps(state, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def sample_once(args: argparse.Namespace) -> dict[str, Any]:
    state = load_state()
    idle = get_idle_seconds()
    events: list[dict[str, Any]] = []
    win = get_foreground_window()
    if win and (args.mock_idle or idle <= args.idle_threshold):
        # 单次采样只证明链路；持续模式按真实停留时长累计
        ts = datetime.now().astimezone() - timedelta(seconds=args.once_span)
        events.append({
            "event_id": stable_id("window", win["app"], win["title"], now_iso()),
            "type": "window",
            "ts": ts.isoformat(timespec="seconds"),
            "end_ts": now_iso(),
            "source": "desktop",
            "payload": {"app": win["app"], "title": win["title"], "minutes": max(0.02, round(args.once_span / 60.0, 2))},
        })
    events.extend(collect_browser_history(state))
    events.extend(collect_ai_exports(state, args.ai_export_dir))
    if args.mock_idle and win:
        events = [e for e in events if e["type"] == "window"]
    save_state(state)
    transport = send_or_queue(args.hub_url, args.token, events)
    return {"mode": "once", "idle_seconds": round(idle, 1), "foreground": win, "events": len(events), "transport": transport}


def run_loop(args: argparse.Namespace) -> None:
    state = load_state()
    current: dict[str, str] | None = None
    session_start = time.time()
    last_sample = time.time()
    while True:
        try:
            state = load_state()
            now = time.time()
            idle = get_idle_seconds()
            win = get_foreground_window() if idle <= args.idle_threshold else None
            key = (win["app"] + "|" + win["title"]) if win else None
            cur_key = (current["app"] + "|" + current["title"]) if current else None
            events: list[dict[str, Any]] = []
            if current and (key != cur_key or now - session_start >= args.max_session_seconds):
                minutes = round(max(0.02, (now - session_start) / 60.0), 2)
                events.append({
                    "event_id": stable_id("window", current["app"], current["title"], int(session_start)),
                    "type": "window",
                    "ts": datetime.fromtimestamp(session_start).astimezone().isoformat(timespec="seconds"),
                    "end_ts": datetime.fromtimestamp(now).astimezone().isoformat(timespec="seconds"),
                    "source": "desktop",
                    "payload": {"app": current["app"], "title": current["title"], "minutes": minutes},
                })
                current = None
            if win and not current:
                current = win
                session_start = now
            events.extend(collect_browser_history(state))
            events.extend(collect_ai_exports(state, args.ai_export_dir))
            transport = send_or_queue(args.hub_url, args.token, events)
            save_state(state)
            stamp = datetime.now().strftime("%H:%M:%S")
            print(f"[{stamp}] win={current['app'] if current else 'idle/afk'} events={len(events)} accepted={transport.get('accepted', 0)} queued={transport.get('queued', 0)}", flush=True)
        except Exception as exc:  # 常驻采集不因单次错误退出
            print(f"[warn] {exc}", file=sys.stderr, flush=True)
        time.sleep(max(1.0, args.interval))


def main() -> int:
    p = argparse.ArgumentParser(description="PFC Windows 桌面采集器（demo）")
    p.add_argument("--hub-url", default=os.environ.get("PFC_HUB_URL", DEFAULT_HUB))
    p.add_argument("--token", default=os.environ.get("PFC_TOKEN", ""))
    p.add_argument("--once", action="store_true", help="采集一次并退出（用于验证/测试）")
    p.add_argument("--interval", type=float, default=10.0, help="持续模式轮询间隔秒")
    p.add_argument("--idle-threshold", type=float, default=300.0, help="空闲超过多少秒视为 AFK（不记窗口）")
    p.add_argument("--once-span", type=float, default=2.0, help="单次采样窗口事件跨度秒")
    p.add_argument("--max-session-seconds", type=float, default=60.0, help="同一窗口最长合并上报间隔秒")
    p.add_argument("--ai-export-dir", help="可选 AI 对话导出目录（只读 .md/.txt 摘要）")
    p.add_argument("--mock-idle", action="store_true", help="调试：忽略空闲阈值，强制采样当前窗口")
    p.add_argument("--json", action="store_true")
    args = p.parse_args()
    if not args.token:
        print("缺少 token：--token 或环境变量 PFC_TOKEN（先运行 pfcctl pair）", file=sys.stderr)
        return 2
    if args.once:
        result = sample_once(args)
        print(json.dumps(result, ensure_ascii=False, indent=2) if args.json else f"一次采集完成：事件 {result['events']} 条，{result['transport']}")
        return 0 if result["transport"].get("accepted", 0) + result["transport"].get("queued", 0) >= result["events"] else 1
    try:
        run_loop(args)
    except KeyboardInterrupt:
        print("已停止采集。")
    return 0


if __name__ == "__main__":
    sys.exit(main())