#!/usr/bin/env python3
"""PFC Windows 桌面采集器（v0.2.0，零第三方依赖，Python 3.10+）。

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
import base64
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
import urllib.parse
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Callable

DEFAULT_HUB = os.environ.get("PFC_HUB_URL", "http://127.0.0.1:8765")
STATE_DIR = Path(os.environ.get("PFC_STATE_DIR", str(Path.home() / ".pfc")))
STATE_FILE = STATE_DIR / "desktop_state.json"
QUEUE_FILE = STATE_DIR / "queue.jsonl"
CONFIG_FILE = STATE_DIR / "desktop_config.json"

# 浏览器/窗口隐私：标题命中这些词的段直接丢弃；URL 只上报去掉查询串/片段的域名与路径。
SENSITIVE_TITLE_KEYWORDS = (
    "密码", "银行", "支付", "验证码", "身份证", "passport", "password", "1password",
    "bitwarden", "keepass", "登录银行", "网银", "支付宝", "微信支付",
)
SENSITIVE_DOMAINS = (
    "mail.google.com", "outlook.live.com", "outlook.office.com", "mail.qq.com", "mail.163.com",
    "alipay.com", "bank", "icbc.com.cn", "ccb.com", "cmbchina.com", "boc.cn", "abchina.com",
    "login.microsoftonline.com", "accounts.google.com", "passport.baidu.com", "paypal.com",
)
DEFAULT_AI_EXPORT_DIR = str(Path.home() / "Documents" / "PFC" / "AI Exports")


def now_iso() -> str:
    return datetime.now().astimezone().isoformat(timespec="seconds")


def stable_id(*parts: Any) -> str:
    h = hashlib.sha256("|".join(str(p) for p in parts).encode("utf-8")).hexdigest()[:24]
    return f"desk-{h}"


# ---------------------------------------------------------------- Config / DPAPI
class DATA_BLOB(ctypes.Structure):
    _fields_ = [("cbData", wt.DWORD), ("pbData", ctypes.POINTER(ctypes.c_char))]


def dpapi_protect(text: str) -> str:
    """用当前 Windows 用户的 DPAPI 加密文本，返回 base64；非 Windows 回退为明文。"""
    raw = text.encode("utf-8")
    if not is_windows():
        return "plain:" + base64.b64encode(raw).decode("ascii")
    try:
        crypt32 = ctypes.windll.crypt32
        kernel32 = ctypes.windll.kernel32
        buf = ctypes.create_string_buffer(raw, len(raw))
        blob_in = DATA_BLOB(len(raw), ctypes.cast(buf, ctypes.POINTER(ctypes.c_char)))
        blob_out = DATA_BLOB()
        if not crypt32.CryptProtectData(ctypes.byref(blob_in), None, None, None, None, 0x01, ctypes.byref(blob_out)):
            return "plain:" + base64.b64encode(raw).decode("ascii")
        try:
            protected = ctypes.string_at(blob_out.pbData, blob_out.cbData)
            return "dpapi:" + base64.b64encode(protected).decode("ascii")
        finally:
            kernel32.LocalFree(blob_out.pbData)
    except Exception:
        return "plain:" + base64.b64encode(raw).decode("ascii")


def dpapi_unprotect(value: str) -> str:
    if not value:
        return ""
    try:
        if value.startswith("plain:"):
            return base64.b64decode(value[6:]).decode("utf-8")
        if not value.startswith("dpapi:"):
            return value
        data = base64.b64decode(value[6:])
        if not is_windows():
            return ""
        crypt32 = ctypes.windll.crypt32
        kernel32 = ctypes.windll.kernel32
        buf = ctypes.create_string_buffer(data, len(data))
        blob_in = DATA_BLOB(len(data), ctypes.cast(buf, ctypes.POINTER(ctypes.c_char)))
        blob_out = DATA_BLOB()
        if not crypt32.CryptUnprotectData(ctypes.byref(blob_in), None, None, None, None, 0x01, ctypes.byref(blob_out)):
            return ""
        try:
            return ctypes.string_at(blob_out.pbData, blob_out.cbData).decode("utf-8")
        finally:
            kernel32.LocalFree(blob_out.pbData)
    except Exception:
        return ""


def default_config() -> dict[str, Any]:
    return {
        "hub_url": os.environ.get("PFC_HUB_URL", "https://siliconnomad.cn/pfc"),
        "token_enc": "",
        "device_id": "",
        "device_name": "Windows Desktop",
        "interval": 10.0,
        "idle_threshold": 300.0,
        "max_session_seconds": 60.0,
        "ai_export_dir": DEFAULT_AI_EXPORT_DIR,
        "exclude_apps": ["KeePass", "1Password", "Bitwarden"],
        "exclude_domains": [],
        "collect_browser_history": True,
        "auto_start": True,
        "paused_until": 0,
    }


def load_config(path: Path | None = None) -> dict[str, Any]:
    target = path or CONFIG_FILE
    cfg = default_config()
    try:
        raw = json.loads(target.read_text(encoding="utf-8"))
        if isinstance(raw, dict):
            cfg.update(raw)
    except Exception:
        pass
    return cfg


def save_config(cfg: dict[str, Any], path: Path | None = None) -> None:
    target = path or CONFIG_FILE
    target.parent.mkdir(parents=True, exist_ok=True)
    tmp = target.with_suffix(target.suffix + ".tmp")
    tmp.write_text(json.dumps(cfg, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    tmp.replace(target)


def get_config_token(cfg: dict[str, Any]) -> str:
    return dpapi_unprotect(str(cfg.get("token_enc") or "")).strip()


def set_config_token(cfg: dict[str, Any], token: str) -> None:
    cfg["token_enc"] = dpapi_protect(token.strip()) if token.strip() else ""


def set_auto_start(enabled: bool, exe_cmd: str | None = None) -> bool:
    """写/删 HKCU Run 键（无需管理员）。打包 exe 时用自身路径，开发模式用 pythonw + 脚本。"""
    if not is_windows():
        return False
    try:
        import winreg
        key_path = r"Software\Microsoft\Windows\CurrentVersion\Run"
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, key_path, 0, winreg.KEY_SET_VALUE) as key:
            if enabled:
                if exe_cmd is None:
                    exe_cmd = auto_start_command()
                winreg.SetValueEx(key, "PFC Desktop", 0, winreg.REG_SZ, exe_cmd)
            else:
                try:
                    winreg.DeleteValue(key, "PFC Desktop")
                except FileNotFoundError:
                    pass
        return True
    except Exception:
        return False


def auto_start_command() -> str:
    if getattr(sys, "frozen", False):
        return f'"{Path(sys.executable).resolve()}" --minimized'
    script = Path(__file__).resolve().parent / "pfc_desktop_app.py"
    py = Path(sys.executable)
    pyw = py.with_name("pythonw.exe")
    return f'"{pyw if pyw.exists() else py}" "{script}" --minimized'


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


def sanitize_window(win: dict[str, str] | None, exclude_apps: list[str] | None = None) -> dict[str, str] | None:
    if not win:
        return win
    app = win.get("app", "")
    title = win.get("title", "")
    for ex in exclude_apps or []:
        if ex and ex.lower() in app.lower():
            return None
    lower_title = title.lower()
    if any(word.lower() in lower_title for word in SENSITIVE_TITLE_KEYWORDS):
        return {"app": app, "title": "（隐私窗口已脱敏）"}
    return {"app": app, "title": title[:180]}


# ---------------------------------------------------------------- Browser history
CHROME_EPOCH = datetime(1601, 1, 1, tzinfo=timezone.utc)


def chrome_time_to_dt(value: int) -> datetime:
    return CHROME_EPOCH + timedelta(microseconds=int(value or 0))


def browser_history_paths() -> list[tuple[str, Path]]:
    """发现本机 Chromium 系（Edge/Chrome/Brave/Chromium）全部配置文件与 Firefox 的历史数据库。

    Chromium 的 User Data 下除 Default 外还可能有 Profile 1..N 等；统一扫描含 History 文件的子目录。
    """
    paths: list[tuple[str, Path]] = []
    if is_windows():
        local = Path(os.environ.get("LOCALAPPDATA", ""))
        candidates = [
            ("edge", local / "Microsoft" / "Edge" / "User Data"),
            ("chrome", local / "Google" / "Chrome" / "User Data"),
            ("brave", local / "BraveSoftware" / "Brave-Browser" / "User Data"),
            ("chromium", local / "Chromium" / "User Data"),
        ]
        for browser, root in candidates:
            if not root.exists():
                continue
            try:
                children = sorted(root.iterdir(), key=lambda p: p.name.lower())
            except OSError:
                continue
            for profile in children:
                if not profile.is_dir():
                    continue
                if profile.name in {"Guest Profile", "System Profile"} or profile.name.startswith("."):
                    continue
                db = profile / "History"
                if db.exists():
                    paths.append((f"{browser}:{profile.name}", db))
    # Firefox 历史（places.sqlite，只读副本）；未安装则跳过
    appdata = Path(os.environ.get("APPDATA", ""))
    ff_root = appdata / "Mozilla" / "Firefox" / "Profiles"
    if ff_root.exists():
        try:
            for profile in sorted(ff_root.iterdir()):
                db = profile / "places.sqlite"
                if db.exists():
                    paths.append((f"firefox:{profile.name}", db))
        except OSError:
            pass
    return paths


def sanitize_url(url: str, exclude_domains: list[str] | None = None) -> tuple[str, str] | None:
    """去掉查询串与片段；命中排除域名返回 None。"""
    try:
        parts = urllib.parse.urlsplit(url)
    except Exception:
        return None
    domain = (parts.hostname or "").lower()
    if domain.startswith("www."):
        domain = domain[4:]
    for ex in list(SENSITIVE_DOMAINS) + list(exclude_domains or []):
        ex = ex.strip().lower()
        if ex and (domain == ex or domain.endswith("." + ex) or ex in domain):
            return None
    clean = urllib.parse.urlunsplit((parts.scheme, parts.netloc, parts.path, "", ""))[:300]
    return domain, clean


def _firefox_rows(tmp_path: str, prev_ts_us: int, max_items: int) -> list[tuple[str, str, int]]:
    """Firefox places.sqlite: visit_date 是 Unix 微秒。返回 (url, title, visit_time_us)。"""
    con = sqlite3.connect(f"file:{tmp_path}?mode=ro", uri=True)
    try:
        return con.execute(
            "SELECT p.url, COALESCE(p.title, ''), v.visit_date FROM moz_places p "
            "JOIN moz_historyvisits v ON v.place_id = p.id "
            "WHERE v.visit_date > ? ORDER BY v.visit_date ASC LIMIT ?",
            (prev_ts_us, max_items),
        ).fetchall()
    finally:
        con.close()


def collect_browser_history(state: dict[str, Any], max_items: int = 12,
                            exclude_domains: list[str] | None = None) -> list[dict[str, Any]]:
    """读取浏览器历史 SQLite 副本；返回新增访问事件，并更新 state 中的水位。"""
    events: list[dict[str, Any]] = []
    last_visit = state.setdefault("browser_last_visit", {})
    now = datetime.now(timezone.utc)
    for key, db_path in browser_history_paths():
        is_firefox = key.startswith("firefox:")
        prev = int(last_visit.get(key) or 0)
        if prev <= 0:
            # 首次运行只采集最近 30 分钟，避免把整个历史灌入 Hub
            prev_epoch = now - timedelta(minutes=30)
            if is_firefox:
                prev_ts = int(prev_epoch.timestamp() * 1_000_000)
            else:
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
            if is_firefox:
                rows = _firefox_rows(tmp_path, prev_ts, max_items)
            else:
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
                if is_firefox:
                    dt = datetime.fromtimestamp(int(visit_time or 0) / 1_000_000, tz=timezone.utc)
                else:
                    dt = chrome_time_to_dt(visit_time)
                clean = sanitize_url(str(url or ""), exclude_domains)
                if not clean:
                    continue
                domain, clean_url = clean
                clean_title = (title or domain or "网页").strip()[:180]
                events.append({
                    "event_id": stable_id("browser", key, clean_url, visit_time),
                    "type": "browser",
                    "ts": dt.astimezone().isoformat(timespec="seconds"),
                    "end_ts": (dt + timedelta(minutes=1)).astimezone().isoformat(timespec="seconds"),
                    "source": "desktop",
                    "payload": {"domain": domain, "title": clean_title, "url": clean_url, "minutes": 1},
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


def hub_request(base: str, method: str, path: str, body: dict[str, Any] | None = None,
                token: str = "", timeout: float = 12.0) -> dict[str, Any]:
    data = None if body is None else json.dumps(body, ensure_ascii=False).encode("utf-8")
    headers = {"Accept": "application/json"}
    if body is not None:
        headers["Content-Type"] = "application/json"
    if token:
        headers["Authorization"] = f"Bearer {token}"
    req = urllib.request.Request(base.rstrip("/") + path, data=data, method=method, headers=headers)
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        raw = resp.read().decode("utf-8") or "{}"
        return json.loads(raw)


def pair_with_code(base: str, code: str, device_name: str = "Windows Desktop") -> dict[str, Any]:
    return hub_request(base, "POST", "/api/v1/pair/redeem", {
        "code": str(code).strip(), "device_name": device_name or "Windows Desktop", "source": "desktop",
    })


def hub_health(base: str) -> dict[str, Any]:
    return hub_request(base, "GET", "/api/v1/health")


def hub_status(base: str, token: str, timeout: float = 6.0) -> dict[str, Any]:
    """设备在线状态（也作为电脑端心跳）；只读 /api/v1/status，不触发上传。"""
    return hub_request(base, "GET", "/api/v1/status", token=token, timeout=timeout)


def _relative_seen(value: Any, now_ts: float) -> str:
    if not value:
        return "从未上线"
    try:
        text = str(value).replace("Z", "+00:00")
        then = datetime.fromisoformat(text).timestamp()
    except Exception:
        return "时间未知"
    diff = max(0, int(now_ts - then))
    minutes = diff // 60
    if minutes < 1:
        return "刚刚活跃"
    if minutes < 60:
        return f"{minutes} 分钟前活跃"
    hours = minutes // 60
    if hours < 24:
        return f"{hours} 小时前活跃"
    return f"{hours // 24} 天前活跃"


def _pick_pool_device(pool: list[dict[str, Any]], desired: str) -> dict[str, Any] | None:
    if not pool:
        return None
    act_score = {"online": 3, "recent": 2, "offline": 1}
    def rank(d: dict[str, Any]) -> tuple[int, float]:
        activity = "online" if d.get("online") else str(d.get("activity") or "")
        score = act_score.get(activity, 0) * 100
        if d.get("category") == desired:
            score += 50
        if d.get("is_current"):
            score += 20
        if d.get("online"):
            score += 5
        try:
            ts = datetime.fromisoformat(str(d.get("last_seen_at") or "").replace("Z", "+00:00")).timestamp()
        except Exception:
            ts = 0.0
        return score, ts
    return max(pool, key=rank)


def summarize_device_status(data: dict[str, Any] | None, *, failed: bool = False,
                            now: float | None = None) -> list[dict[str, Any]]:
    """把 /api/v1/status 收敛为 服务器 / 电脑 / 手机 三行（电脑池含桌面端与插件）。"""
    now_ts = time.time() if now is None else now
    if failed or not data or (data.get("server") or {}).get("status") != "online":
        reason = "无法连接 Hub"
        return [
            {"key": "server", "label": "服务器", "activity": "offline", "state": "离线", "detail": reason},
            {"key": "computer", "label": "电脑", "activity": "unknown", "state": "未知", "detail": reason},
            {"key": "phone", "label": "手机", "activity": "unknown", "state": "未知", "detail": reason},
        ]
    devices = data.get("devices") if isinstance(data.get("devices"), list) else []
    computer_pool = [d for d in devices if isinstance(d, dict) and d.get("category") in ("computer", "plugin")]
    phone_pool = [d for d in devices if isinstance(d, dict) and d.get("category") == "phone"]
    api_version = (data.get("server") or {}).get("api_version")
    server_detail = f"API {api_version}" if api_version else ""
    rows: list[dict[str, Any]] = [
        {"key": "server", "label": "服务器", "activity": "online", "state": "在线", "detail": server_detail},
    ]
    for key, label, desired, pool in (
        ("computer", "电脑", "computer", computer_pool),
        ("phone", "手机", "phone", phone_pool),
    ):
        dev = _pick_pool_device(pool, desired)
        if not dev:
            rows.append({"key": key, "label": label, "activity": "unknown", "state": "未绑定",
                         "detail": "未找到已配对设备"})
            continue
        activity = "online" if dev.get("online") or dev.get("activity") == "online" else (
            "recent" if dev.get("activity") == "recent" else "offline")
        state = "在线" if activity == "online" else ("最近在线" if activity == "recent" else "离线")
        origin = "Obsidian 插件" if dev.get("category") == "plugin" else str(dev.get("name") or label)
        if activity == "online":
            detail = origin
        else:
            seen = _relative_seen(dev.get("last_seen_at"), now_ts)
            detail = f"{origin} · {seen}" if seen else origin
        rows.append({"key": key, "label": label, "activity": activity, "state": state,
                     "detail": detail})
    return rows


def _decode_queue_line(line: str) -> dict[str, Any]:
    if line.startswith("dpapi:") or line.startswith("plain:"):
        raw = dpapi_unprotect(line)
    else:
        raw = line  # 兼容旧版明文队列
    return json.loads(raw)


def _encode_queue_line(event: dict[str, Any]) -> str:
    # 队列落盘即加密（DPAPI 绑定当前 Windows 用户）；不上报正文/截图/按键
    return dpapi_protect(json.dumps(event, ensure_ascii=False))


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
                events.append(_decode_queue_line(line))
            except Exception:
                bad.append(line)
        if not events:
            continue
        try:
            post_batch(base, token, events)
            sent += len(events)
        except Exception:
            remaining.extend(chunk)
    # 未成功发送的保留；超过 7 天的旧事件丢弃（保留期上限）
    cutoff = time.time() - 7 * 86400
    kept: list[str] = []
    for line in remaining:
        try:
            ev = _decode_queue_line(line)
            ts = str(ev.get("ts") or "")
            if ts:
                dt = datetime.fromisoformat(ts.replace("Z", "+00:00"))
                if dt.timestamp() < cutoff:
                    continue
        except Exception:
            pass
        kept.append(line)
    if kept:
        QUEUE_FILE.write_text("\n".join(kept) + "\n", encoding="utf-8")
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
            fh.write(_encode_queue_line(ev) + "\n")


def send_or_queue(base: str, token: str, events: list[dict[str, Any]]) -> dict[str, Any]:
    STATE_DIR.mkdir(parents=True, exist_ok=True)
    try:
        flushed = flush_queue(base, token)
    except Exception:
        # 离线队列损坏/不可读不能阻塞新事件上报
        flushed = 0
    if not events:
        # 即使本轮没有新事件，也尝试补传离线队列（例如网络恢复时处于空闲/暂停窗口）
        return {"accepted": 0, "queued": 0, "duplicates": 0, "flushed": flushed}
    try:
        res = post_batch(base, token, events)
        return {"accepted": res.get("accepted", len(events)), "queued": 0,
                "duplicates": res.get("duplicates", 0), "flushed": flushed, "response": res}
    except Exception as exc:
        enqueue(events)
        return {"accepted": 0, "queued": len(events), "duplicates": 0, "flushed": flushed, "error": str(exc)}


def load_state() -> dict[str, Any]:
    try:
        return json.loads(STATE_FILE.read_text(encoding="utf-8"))
    except Exception:
        return {}


def save_state(state: dict[str, Any]) -> None:
    STATE_DIR.mkdir(parents=True, exist_ok=True)
    tmp = STATE_FILE.with_suffix(STATE_FILE.suffix + ".tmp")
    tmp.write_text(json.dumps(state, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    tmp.replace(STATE_FILE)


def sample_once(args: argparse.Namespace) -> dict[str, Any]:
    state = load_state()
    idle = get_idle_seconds()
    events: list[dict[str, Any]] = []
    exclude_apps = getattr(args, "exclude_apps", None) or []
    exclude_domains = getattr(args, "exclude_domains", []) or []
    win = sanitize_window(get_foreground_window(), exclude_apps)
    if win and win.get("title") != "（隐私窗口已脱敏）" and (args.mock_idle or idle <= args.idle_threshold):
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
    if getattr(args, "collect_browser_history", True):
        events.extend(collect_browser_history(state, exclude_domains=exclude_domains))
    events.extend(collect_ai_exports(state, getattr(args, "ai_export_dir", None)))
    if args.mock_idle and win:
        events = [e for e in events if e["type"] == "window"]
    save_state(state)
    transport = send_or_queue(args.hub_url, args.token, events)
    return {"mode": "once", "idle_seconds": round(idle, 1), "foreground": win, "events": len(events), "transport": transport}


def run_loop(args: argparse.Namespace, stop_event: Any = None, on_status: Callable[[dict[str, Any]], None] | None = None,
             is_paused: Callable[[], bool] | None = None) -> None:
    state = load_state()
    current: dict[str, str] | None = None
    session_start = time.time()
    exclude_apps = getattr(args, "exclude_apps", []) or []
    exclude_domains = getattr(args, "exclude_domains", []) or []
    last_status: dict[str, Any] = {}
    while not (stop_event is not None and stop_event.is_set()):
        try:
            state = load_state()
            now = time.time()
            idle = get_idle_seconds()
            raw_win = get_foreground_window() if idle <= args.idle_threshold else None
            win = sanitize_window(raw_win, exclude_apps)
            # 隐私窗口/排除应用只显示占位，不进入活跃段
            if win and win.get("title") == "（隐私窗口已脱敏）":
                win = None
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
            events.extend(collect_browser_history(state, exclude_domains=exclude_domains))
            if getattr(args, "collect_browser_history", True):
                events.extend(collect_browser_history(state, exclude_domains=exclude_domains))
            events.extend(collect_ai_exports(state, getattr(args, "ai_export_dir", None)))
            paused = bool(is_paused and is_paused())
            if paused and events:
                enqueue(events)
                transport = {"accepted": 0, "queued": len(events), "duplicates": 0, "paused": True}
            elif paused:
                transport = {"accepted": 0, "queued": 0, "duplicates": 0, "paused": True}
            else:
                transport = send_or_queue(args.hub_url, args.token, events)
            save_state(state)
            stamp = datetime.now().strftime("%H:%M:%S")
            qsize = 0
            try:
                if QUEUE_FILE.exists():
                    qsize = sum(1 for line in QUEUE_FILE.read_text(encoding="utf-8").splitlines() if line.strip())
            except OSError:
                pass
            last_status = {
                "time": stamp, "win": current["app"] if current else "idle/afk",
                "title": current["title"] if current else "", "events": len(events),
                "accepted": transport.get("accepted", 0), "queued": transport.get("queued", 0),
                "flushed": transport.get("flushed", 0),
                "duplicates": transport.get("duplicates", 0), "paused": paused, "queue_size": qsize,
                "idle_seconds": round(idle, 1), "error": transport.get("error", ""),
            }
            if on_status:
                on_status(last_status)
            print(f"[{stamp}] win={last_status['win']} events={len(events)} accepted={last_status['accepted']} queued={last_status['queued']}" + (" paused" if paused else ""), flush=True)
        except Exception as exc:  # 常驻采集不因单次错误退出
            print(f"[warn] {exc}", file=sys.stderr, flush=True)
            if on_status:
                on_status({**last_status, "error": str(exc)})
        # 可中断睡眠
        deadline = time.time() + max(1.0, args.interval)
        while time.time() < deadline and not (stop_event is not None and stop_event.is_set()):
            time.sleep(0.25)


def main() -> int:
    p = argparse.ArgumentParser(description="PFC Windows 桌面采集器（v0.2.0）")
    p.add_argument("--hub-url", default=os.environ.get("PFC_HUB_URL", DEFAULT_HUB))
    p.add_argument("--token", default=os.environ.get("PFC_TOKEN", ""))
    p.add_argument("--once", action="store_true", help="采集一次并退出（用于验证/测试）")
    p.add_argument("--interval", type=float, default=10.0, help="持续模式轮询间隔秒")
    p.add_argument("--idle-threshold", type=float, default=300.0, help="空闲超过多少秒视为 AFK（不记窗口）")
    p.add_argument("--once-span", type=float, default=2.0, help="单次采样窗口事件跨度秒")
    p.add_argument("--max-session-seconds", type=float, default=60.0, help="同一窗口最长合并上报间隔秒")
    p.add_argument("--ai-export-dir", help="可选 AI 对话导出目录（只读 .md/.txt 摘要）")
    p.add_argument("--no-browser-history", dest="collect_browser_history", action="store_false",
                   default=True, help="不采集浏览器历史（Chrome/Edge/Brave/Chromium/Firefox 只读副本）")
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