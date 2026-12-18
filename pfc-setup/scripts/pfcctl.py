#!/usr/bin/env python3
"""pfcctl — 外置前额叶（PFC）部署与联通 CLI（零第三方依赖，Python 3.10+）。

只通过 PFC Hub 公开的 /api/v1 接口工作，不直接改 Hub 数据库或 Vault 任务正文。
配置默认保存在 ~/.pfc/config.json（可用 --config 或 PFC_CONFIG 覆盖）。
"""
from __future__ import annotations

import argparse
import json
import os
import shutil
import sys
import urllib.error
import urllib.parse
import urllib.request
import zipfile
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any

DEFAULT_HUB = os.environ.get("PFC_HUB_URL", "http://127.0.0.1:8765")
DEFAULT_CONFIG = Path(os.environ.get("PFC_CONFIG", str(Path.home() / ".pfc" / "config.json")))


class CliError(Exception):
    pass


def now_iso() -> str:
    return datetime.now().astimezone().isoformat(timespec="seconds")


def today_str(offset_days: int = 0, day_boundary_hour: int = 4) -> str:
    now = datetime.now()
    d = now.date()
    if now.hour < day_boundary_hour:
        d = d - timedelta(days=1)
    return (d + timedelta(days=offset_days)).isoformat()


def load_config(path: Path) -> dict[str, Any]:
    if not path.exists():
        return {}
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception as exc:
        raise CliError(f"配置文件无法读取：{path}（{exc}）")


def save_config(path: Path, data: dict[str, Any], private: bool = True) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    if private:
        try:
            os.chmod(path, 0o600)
        except OSError:
            pass


class HubClient:
    def __init__(self, base: str, token: str = "", timeout: float = 8.0):
        self.base = (base or DEFAULT_HUB).rstrip("/")
        self.token = (token or "").strip()
        self.timeout = timeout

    def request(self, method: str, path: str, body: Any = None, auth: bool = True, admin: bool = False) -> Any:
        headers = {"Accept": "application/json"}
        if body is not None:
            headers["Content-Type"] = "application/json"
        if auth:
            if not self.token:
                raise CliError("缺少 token：请先执行 pair 或在参数/环境变量/配置中提供 --token")
            headers["Authorization"] = f"Bearer {self.token}"
        data = None if body is None else json.dumps(body, ensure_ascii=False).encode("utf-8")
        req = urllib.request.Request(self.base + path, data=data, method=method, headers=headers)
        try:
            with urllib.request.urlopen(req, timeout=self.timeout) as resp:
                raw = resp.read().decode("utf-8")
                return json.loads(raw) if raw else {}
        except urllib.error.HTTPError as err:
            raw = err.read().decode("utf-8", errors="replace")
            try:
                payload = json.loads(raw)
                info = payload.get("error", {})
                msg = f"HTTP {err.code} {info.get('code', '')}: {info.get('message', '')}".strip()
            except Exception:
                msg = f"HTTP {err.code}: {raw[:200]}"
            if err.code == 403 and admin:
                msg += "（该命令需要 admin 令牌，设备令牌无权执行）"
            raise CliError(msg) from None
        except urllib.error.URLError as err:
            raise CliError(f"无法连接 Hub {self.base}：{err.reason}") from None
        except TimeoutError:
            raise CliError(f"连接 Hub 超时：{self.base}") from None


def resolve_ctx(args: argparse.Namespace) -> tuple[HubClient, dict[str, Any], Path]:
    cfg_path = Path(args.config).expanduser() if args.config else DEFAULT_CONFIG
    cfg = load_config(cfg_path)
    base = args.hub or os.environ.get("PFC_HUB_URL") or cfg.get("hub_url") or DEFAULT_HUB
    token = args.token or os.environ.get("PFC_DEVICE_TOKEN") or os.environ.get("PFC_TOKEN") or cfg.get("token") or ""
    return HubClient(base, token), cfg, cfg_path


def print_json(data: Any) -> None:
    print(json.dumps(data, ensure_ascii=False, indent=2))


def cmd_doctor(args: argparse.Namespace) -> int:
    client, cfg, cfg_path = resolve_ctx(args)
    result: dict[str, Any] = {
        "hub_url": client.base,
        "config_file": str(cfg_path),
        "config_exists": cfg_path.exists(),
        "ok": False,
        "checks": {},
    }
    try:
        health = client.request("GET", "/api/v1/health", auth=False)
        result["checks"]["health"] = health
        version = client.request("GET", "/api/v1/version", auth=False)
        result["checks"]["version"] = version
        if client.token:
            me = client.request("GET", "/api/v1/auth/me")
            result["checks"]["auth"] = me.get("auth", me)
        else:
            result["checks"]["auth"] = {"role": "none", "note": "未配置 token（部分命令不可用）"}
        result["ok"] = bool(health.get("ok"))
    except CliError as exc:
        result["error"] = str(exc)
    if args.json:
        print_json(result)
    else:
        print(f"Hub: {client.base}  {'在线' if result['ok'] else '不可用'}")
        for name, detail in result["checks"].items():
            print(f"- {name}: {json.dumps(detail, ensure_ascii=False) if not isinstance(detail, str) else detail}")
        if result.get("error"):
            print(f"- error: {result['error']}")
        print(f"配置文件: {cfg_path}（{'存在' if cfg_path.exists() else '不存在'}）")
    return 0 if result["ok"] else 1


def cmd_bootstrap(args: argparse.Namespace) -> int:
    client, cfg, cfg_path = resolve_ctx(args)
    secret = args.setup_secret or os.environ.get("PFC_SETUP_SECRET") or "pfc-demo-setup"
    try:
        res = client.request("POST", "/api/v1/bootstrap", {"setup_secret": secret}, auth=False)
    except CliError as exc:
        print(f"bootstrap 失败：{exc}", file=sys.stderr)
        return 1
    token = res.get("admin_token", "")
    if args.save and token:
        cfg.update({"hub_url": client.base, "admin_token": token, "updated_at": now_iso()})
        if not cfg.get("token"):
            cfg["token"] = token
        save_config(cfg_path, cfg)
    if args.json:
        print_json(res)
    else:
        print("Hub 初始化完成。")
        print(f"admin_token: {token}")
        print("请妥善保存；已写入配置" if args.save else "未写入配置（可加 --save）")
    return 0


def cmd_pair_code(args: argparse.Namespace) -> int:
    client, cfg, _ = resolve_ctx(args)
    admin_token = args.admin_token or cfg.get("admin_token") or client.token
    if not admin_token:
        print("缺少 admin 令牌：先执行 bootstrap --save 或传 --admin-token", file=sys.stderr)
        return 1
    client = HubClient(client.base, admin_token)
    try:
        res = client.request("POST", "/api/v1/pair/codes", {})
    except CliError as exc:
        print(f"生成配对码失败：{exc}", file=sys.stderr)
        return 1
    if args.json:
        print_json(res)
    else:
        print(f"配对码：{res.get('code')}  有效期至 {res.get('expires_at')}")
    return 0


def cmd_pair(args: argparse.Namespace) -> int:
    client, cfg, cfg_path = resolve_ctx(args)
    try:
        code = args.code
        if not code:
            admin_token = args.admin_token or cfg.get("admin_token") or args.token or cfg.get("token")
            if not admin_token:
                raise CliError("自动配对需要 admin 令牌或 --code；请先 bootstrap --save")
            admin_client = HubClient(client.base, admin_token)
            code = admin_client.request("POST", "/api/v1/pair/codes", {}).get("code")
        res = client.request(
            "POST",
            "/api/v1/pair/redeem",
            {"code": code, "device_name": args.device_name, "source": args.source},
            auth=False,
        )
    except CliError as exc:
        print(f"配对失败：{exc}", file=sys.stderr)
        return 1
    if not args.no_save and res.get("device_token"):
        cfg.update({
            "hub_url": client.base,
            "token": res["device_token"],
            "device_id": res.get("device_id"),
            "device_name": res.get("device_name"),
            "updated_at": now_iso(),
        })
        save_config(cfg_path, cfg)
    if args.json:
        print_json(res)
    else:
        print(f"配对成功：{res.get('device_name')}（{res.get('device_id')}）")
        print(f"device_token: {res.get('device_token')}")
        print("已保存到配置" if not args.no_save else "未保存到配置")
    return 0


def cmd_devices(args: argparse.Namespace) -> int:
    client, cfg, _ = resolve_ctx(args)
    if args.revoke:
        for device_id in args.revoke:
            res = client.request("DELETE", f"/api/v1/devices/{urllib.parse.quote(device_id, safe='')}")
            print(f"已撤销 {device_id}: {res.get('ok')}")
        return 0
    res = client.request("GET", "/api/v1/devices")
    if args.json:
        print_json(res)
    else:
        for d in res.get("devices", []):
            state = "已撤销" if d.get("revoked_at") else "有效"
            print(f"{d.get('id')}  {d.get('name')}  [{state}]  source={d.get('source')}  last_seen={d.get('last_seen_at') or '-'}")
    return 0


def cmd_status(args: argparse.Namespace) -> int:
    client, _, _ = resolve_ctx(args)
    try:
        health = client.request("GET", "/api/v1/health", auth=False)
        me = client.request("GET", "/api/v1/auth/me")
        days = client.request("GET", "/api/v1/days?limit=7").get("days", [])
        data_day = next((d for d in days if (d.get("items") or 0) > 0), days[0] if days else None)
        timeline = client.request("GET", f"/api/v1/timeline/{data_day['date']}") if data_day else None
        reminders = client.request("GET", "/api/v1/reminders").get("items", [])
        plan = client.request("GET", "/api/v1/plan-context")
        result = {
            "hub": client.base,
            "health": health,
            "auth": me.get("auth"),
            "days": len(days),
            "latest_data_day": data_day.get("date") if data_day else None,
            "summary": timeline.get("summary") if timeline else None,
            "items": len(timeline.get("items", [])) if timeline else 0,
            "reminders": len(reminders),
            "plan_context": bool(plan.get("plan_context")),
        }
    except CliError as exc:
        if args.json:
            print_json({"ok": False, "error": str(exc)})
        else:
            print(f"状态查询失败：{exc}", file=sys.stderr)
        return 1
    if args.json:
        print_json(result)
    else:
        s = result["summary"] or {}
        print(f"Hub {result['hub']} · {health.get('api_version')} · 身份 {result['auth'].get('role')}")
        print(f"最近有数据日期：{result['latest_data_day']} · 事件 {result['items']} 条")
        print(f"睡眠 {s.get('sleep_minutes')} 分钟 · 待办 {s.get('tasks_done')}/{s.get('tasks_total')} · 屏幕 {(s.get('pc_minutes') or 0) + (s.get('phone_minutes') or 0)} 分钟")
        print(f"提醒计划 {result['reminders']} 条 · plan-context {'已设置' if result['plan_context'] else '未设置'}")
    return 0


def cmd_brief(args: argparse.Namespace) -> int:
    client, _, _ = resolve_ctx(args)
    day = args.date
    if day in ("today", "yesterday", "tomorrow"):
        day = today_str({"yesterday": -1, "today": 0, "tomorrow": 1}[day], args.day_boundary_hour)
    try:
        res = client.request("POST", f"/api/v1/agent/brief/{day}", {"kind": args.kind})
    except CliError as exc:
        print(f"生成简报失败：{exc}", file=sys.stderr)
        return 1
    if args.json:
        print_json(res)
    else:
        print(f"{res.get('date')} 简报（{res.get('kind')}，仅建议不自动写入）")
        print(f"摘要：{res.get('summary')}")
        for sug in res.get("suggestions", []):
            print(f"- [{sug.get('confidence')}] {sug.get('title')}：{sug.get('detail')}（证据：{', '.join(sug.get('evidence') or []) or '无'}）")
    return 0


def cmd_backup(args: argparse.Namespace) -> int:
    client, _, _ = resolve_ctx(args)
    try:
        res = client.request("POST", "/api/v1/backup", {})
    except CliError as exc:
        print(f"备份失败：{exc}", file=sys.stderr)
        return 1
    print_json(res) if args.json else print(f"已备份：{res.get('backup')}（{res.get('bytes')} bytes）")
    return 0


def cmd_verify(args: argparse.Namespace) -> int:
    client, _, _ = resolve_ctx(args)
    checks: list[dict[str, Any]] = []

    def run(name: str, fn) -> Any:
        try:
            value = fn()
            checks.append({"name": name, "ok": True})
            return value
        except CliError as exc:
            checks.append({"name": name, "ok": False, "error": str(exc)})
            return None

    health = run("health", lambda: client.request("GET", "/api/v1/health", auth=False))
    me = run("auth", lambda: client.request("GET", "/api/v1/auth/me"))
    day = today_str(0, 0)
    tl = run("timeline", lambda: client.request("GET", f"/api/v1/timeline/{day}"))
    run("snapshot", lambda: client.request("GET", f"/api/v1/snapshots/{day}"))
    run("sources", lambda: client.request("GET", "/api/v1/sources"))
    run("plan_context", lambda: client.request("GET", "/api/v1/plan-context"))
    run("reminders", lambda: client.request("GET", "/api/v1/reminders"))
    brief = run("agent_brief_readonly", lambda: client.request("POST", f"/api/v1/agent/brief/{day}", {"kind": "verify"}))
    ok = all(c["ok"] for c in checks) and health is not None and bool(health.get("ok"))
    result = {"ok": ok, "hub": client.base, "role": (me or {}).get("auth", {}).get("role"), "timeline_stale": (tl or {}).get("stale"), "brief_suggestions": len((brief or {}).get("suggestions", [])), "checks": checks}
    if args.json:
        print_json(result)
    else:
        for c in checks:
            print(f"[{'ok' if c['ok'] else 'FAIL'}] {c['name']}" + (f" :: {c['error']}" if c.get("error") else ""))
        print(f"验证{'通过' if ok else '失败'} · 身份 {result['role']} · 建议 {result['brief_suggestions']} 条")
    return 0 if ok else 1


def _plugin_source_dir(repo: Path) -> Path | None:
    """优先使用 dist/ 构建产物；干净克隆没有 dist/ 时回退仓库根目录三件套。"""
    for candidate in (repo / "dist", repo):
        if all((candidate / name).exists() for name in ("main.js", "manifest.json", "styles.css")):
            return candidate
    return None


def cmd_install_plugin(args: argparse.Namespace) -> int:
    repo = Path(args.repo).resolve() if args.repo else Path(__file__).resolve().parents[2]
    vault = Path(args.vault).expanduser().resolve()
    if not vault.exists():
        print(f"Vault 目录不存在：{vault}", file=sys.stderr)
        return 1
    source = _plugin_source_dir(repo)
    if source is None:
        print(
            f"缺少插件产物：{repo} 下既没有 dist/（main.js、manifest.json、styles.css），也没有仓库根目录三件套。"
            "请克隆最新仓库，或运行 npm run build 后重试。",
            file=sys.stderr,
        )
        return 1
    target = vault / ".obsidian" / "plugins" / "pfc-obsidian"
    target.mkdir(parents=True, exist_ok=True)
    for name in ("main.js", "manifest.json", "styles.css"):
        shutil.copy2(source / name, target / name)
    # 保留既有 data.json，只按显式参数更新 Hub 配置
    write_token = bool(args.token) or bool(getattr(args, "write_token", False))
    if write_token and not args.token:
        print("--write-token 需要同时提供 --token <device_token>", file=sys.stderr)
        return 1
    if args.hub_url or write_token:
        data_path = target / "data.json"
        data: dict[str, Any] = {}
        if data_path.exists():
            try:
                data = json.loads(data_path.read_text(encoding="utf-8"))
            except Exception:
                data = {}
        if args.hub_url:
            data["hubUrl"] = args.hub_url.rstrip("/")
        if write_token and args.token:
            data["hubToken"] = args.token.strip()
        data_path.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"已安装插件到 {target}（保留既有 data.json{'，并写入 Hub 配置' if args.hub_url or write_token else ''}）")
    return 0


def cmd_ingest(args: argparse.Namespace) -> int:
    client, _, _ = resolve_ctx(args)
    if not args.file:
        print("需要 --file <events.json>（数组或 {events:[...]}）", file=sys.stderr)
        return 1
    raw = Path(args.file).expanduser().read_text(encoding="utf-8")
    payload = json.loads(raw)
    events = payload.get("events", payload) if isinstance(payload, dict) else payload
    if isinstance(events, dict):
        events = [events]
    try:
        res = client.request("POST", "/api/v1/ingest/batch", {"events": events})
        print_json(res) if args.json else print(f"入库：accepted={res.get('accepted')} duplicates={res.get('duplicates')} rejected={res.get('rejected')}")
        return 0
    except CliError as exc:
        print(f"入库失败：{exc}", file=sys.stderr)
        return 1


def cmd_plan(args: argparse.Namespace) -> int:
    """只读预检与部署计划：不修改 Hub、系统或 Vault。"""
    client, cfg, cfg_path = resolve_ctx(args)
    repo = Path(args.repo).resolve() if args.repo else Path(__file__).resolve().parents[2]
    checks: dict[str, Any] = {
        "python": sys.version.split()[0],
        "config_exists": cfg_path.exists(),
        "hub_url": client.base,
        "repo": str(repo),
    }
    try:
        health = client.request("GET", "/api/v1/health", auth=False)
        checks["hub_health"] = {"ok": bool(health.get("ok")), "api_version": health.get("api_version"), "retention_days": health.get("retention_days")}
        version = client.request("GET", "/api/v1/version", auth=False)
        checks["hub_version"] = version
        if client.token:
            me = client.request("GET", "/api/v1/auth/me")
            checks["auth"] = me.get("auth", me)
            try:
                checks["sources"] = client.request("GET", "/api/v1/sources").get("adapters", {})
            except CliError as exc:
                checks["sources"] = {"error": str(exc)}
        else:
            checks["auth"] = None
    except CliError as exc:
        checks["hub_error"] = str(exc)
    plugin_src = _plugin_source_dir(repo)
    checks["plugin_dist"] = {
        "source": str(plugin_src) if plugin_src else None,
        **{name: bool(plugin_src and (plugin_src / name).exists()) for name in ("main.js", "manifest.json", "styles.css")},
    }
    checks["desktop_agent"] = (repo / "desktop" / "pfc_desktop_agent.py").exists()
    checks["android_adb"] = bool(shutil.which("adb"))
    if args.vault:
        vault = Path(args.vault).expanduser().resolve()
        target = vault / ".obsidian" / "plugins" / "pfc-obsidian"
        checks["vault"] = {
            "path": str(vault),
            "exists": vault.exists(),
            "plugin_installed": (target / "manifest.json").exists(),
            "plugin_data_exists": (target / "data.json").exists(),
        }
    steps: list[str] = []
    if checks.get("hub_error"):
        steps.append("启动/部署 Hub（参考 templates/pfc-hub.service + Caddyfile/Tunnel），再执行 doctor")
    if not checks.get("auth"):
        steps.append("运行 pair（或 bootstrap --save 后 pair）获取设备令牌")
    if not all(checks["plugin_dist"].values()):
        steps.append("在仓库运行 npm run build 生成 dist 三产物")
    if args.vault and not checks.get("vault", {}).get("plugin_installed"):
        steps.append("运行 install-plugin --vault <Vault> 安装插件")
    if isinstance(checks.get("sources"), dict) and not checks.get("sources", {}).get("weread", {}).get("configured"):
        steps.append("可选：运行 sources weread-key --api-key <Key> 配置微信读书（Key 只进不出）")
    if not checks.get("android_adb"):
        steps.append("安卓真机交付需要 adb（或通过 Hub /m PWA 临时使用）")
    result = {"ok": not checks.get("hub_error"), "checks": checks, "next_steps": steps}
    if args.json:
        print_json(result)
    else:
        print(f"Hub {client.base}: {'在线' if not checks.get('hub_error') else '不可用'}")
        for key, val in checks.items():
            if key in ("hub_url", "repo"):
                continue
            print(f"- {key}: {json.dumps(val, ensure_ascii=False) if not isinstance(val, str) else val}")
        for i, step in enumerate(steps, 1):
            print(f"{i}. {step}")
        print("（只读预检，未修改任何系统/数据）")
    return 0 if result["ok"] else 1


def cmd_sources(args: argparse.Namespace) -> int:
    client, _, _ = resolve_ctx(args)
    action = args.action
    try:
        if action == "status":
            res = client.request("GET", "/api/v1/sources")
        elif action == "xiaomi-start":
            res = client.request("POST", "/api/v1/sources/xiaomi/login/start", {})
        elif action == "xiaomi-status":
            if not args.login_id:
                raise CliError("需要 --login-id")
            res = client.request("GET", f"/api/v1/sources/xiaomi/login/status?login_id={urllib.parse.quote(args.login_id)}")
        elif action == "xiaomi-confirm":
            if not args.login_id:
                raise CliError("需要 --login-id")
            res = client.request("POST", "/api/v1/sources/xiaomi/login/confirm", {"login_id": args.login_id})
        elif action == "weread-key":
            api_key = args.api_key or os.environ.get("PFC_WEREAD_KEY") or ""
            if not api_key:
                raise CliError("需要 --api-key 或环境变量 PFC_WEREAD_KEY")
            res = client.request("PUT", "/api/v1/sources/weread/key", {"api_key": api_key})
        elif action == "weread-test":
            res = client.request("POST", "/api/v1/sources/weread/test", {})
        else:
            raise CliError(f"未知 sources 动作：{action}")
    except CliError as exc:
        if args.json:
            print_json({"ok": False, "error": str(exc)})
        else:
            print(f"数据源操作失败：{exc}", file=sys.stderr)
        return 1
    if args.json:
        print_json(res)
    else:
        if action == "xiaomi-start":
            print(f"小米登录会话（demo）：{res.get('login_id')} 状态 {res.get('status')} 过期 {res.get('expires_at')}")
            print(f"二维码载荷：{res.get('qr_text')}")
            print(res.get("guidance", ""))
        elif action in ("xiaomi-status", "xiaomi-confirm"):
            print(f"登录会话 {res.get('login_id')}：{res.get('status')}（{res.get('detail')}）")
        elif action == "weread-key":
            print(f"WeRead Key 已保存（{res.get('masked')}），状态 {res.get('status')}，adapter={res.get('adapter')}")
        elif action == "weread-test":
            print(f"WeRead 连接测试：{res.get('status')}（{res.get('message')}）")
        else:
            adapters = res.get("adapters", {})
            print(f"数据源状态：xiaomi={'已配置' if adapters.get('xiaomi', {}).get('configured') else '未配置'} · weread={'已配置' if adapters.get('weread', {}).get('configured') else '未配置'}")
            for row in res.get("sources", []):
                print(f"- {row.get('source')}: {row.get('status')} {row.get('detail') or ''}")
    return 0


def cmd_rotate(args: argparse.Namespace) -> int:
    client, cfg, cfg_path = resolve_ctx(args)
    admin_token = args.admin_token or cfg.get("admin_token") or ""
    if not admin_token:
        print("需要 admin 令牌：--admin-token 或配置中的 admin_token", file=sys.stderr)
        return 1
    admin_client = HubClient(client.base, admin_token)
    try:
        res = admin_client.request("POST", "/api/v1/admin/rotate", {})
    except CliError as exc:
        print(f"轮换失败：{exc}", file=sys.stderr)
        return 1
    new_token = res.get("admin_token", "")
    if args.save and new_token:
        cfg["admin_token"] = new_token
        if not cfg.get("token") or cfg.get("token") == admin_token:
            cfg["token"] = new_token
        cfg["updated_at"] = now_iso()
        save_config(cfg_path, cfg)
    if args.json:
        print_json(res)
    else:
        print("admin 令牌已轮换，旧令牌立即失效。")
        print(f"new admin_token: {new_token}")
        print("已保存到配置" if args.save else "未保存（请加 --save 或立即妥善保存）")
    return 0


def cmd_restore(args: argparse.Namespace) -> int:
    """本地离线恢复：安全解压备份 zip 到空目录；不改运行中的 Hub。"""
    if not args.yes:
        print("恢复会覆盖/写入目标目录，必须显式加 --yes 确认", file=sys.stderr)
        return 1
    archive = Path(args.file).expanduser().resolve()
    target = Path(args.target).expanduser().resolve()
    if not archive.exists() or not zipfile.is_zipfile(archive):
        print(f"备份文件不存在或不是有效 zip：{archive}", file=sys.stderr)
        return 1
    if target.exists() and any(target.iterdir()):
        print(f"目标目录非空，拒绝覆盖：{target}（请先备份并清空/选择新目录）", file=sys.stderr)
        return 1
    target.mkdir(parents=True, exist_ok=True)
    extracted: list[str] = []
    try:
        with zipfile.ZipFile(archive) as zf:
            for info in zf.infolist():
                name = info.filename
                if name.startswith("/") or ".." in Path(name).parts or ":" in name:
                    raise CliError(f"非法备份路径：{name}")
                if info.is_dir():
                    (target / name).mkdir(parents=True, exist_ok=True)
                    continue
                dest = (target / name).resolve()
                if not str(dest).startswith(str(target) + os.sep):
                    raise CliError(f"路径越界：{name}")
                dest.parent.mkdir(parents=True, exist_ok=True)
                with zf.open(info) as src, open(dest, "wb") as dst:
                    shutil.copyfileobj(src, dst)
                extracted.append(name)
    except (zipfile.BadZipFile, OSError) as exc:
        print(f"解压失败：{exc}", file=sys.stderr)
        return 1
    result = {"ok": True, "archive": str(archive), "target": str(target), "files": extracted,
              "next_steps": "停止 pfc-hub 服务 → 用恢复目录替换 Hub 数据目录（保留权限）→ 启动服务 → pfcctl doctor/verify"}
    if args.json:
        print_json(result)
    else:
        print(f"已安全解压 {len(extracted)} 个文件到 {target}")
        print(result["next_steps"])
        print("注意：不要在 Hub 运行时直接替换数据目录；替换前请再做一次 backup。")
    return 0


def cmd_repair(args: argparse.Namespace) -> int:
    client, cfg, _ = resolve_ctx(args)
    checks: list[dict[str, Any]] = []

    def check(name: str, fn) -> Any:
        try:
            val = fn()
            checks.append({"name": name, "ok": True})
            return val
        except CliError as exc:
            checks.append({"name": name, "ok": False, "error": str(exc)})
            return None

    health = check("health", lambda: client.request("GET", "/api/v1/health", auth=False))
    check("version", lambda: client.request("GET", "/api/v1/version", auth=False))
    check("auth", lambda: client.request("GET", "/api/v1/auth/me"))
    check("sources", lambda: client.request("GET", "/api/v1/sources"))
    check("timeline_today", lambda: client.request("GET", f"/api/v1/timeline/{today_str(0, 0)}"))
    vault_info = None
    if args.vault:
        repo = Path(args.repo).resolve() if args.repo else Path(__file__).resolve().parents[2]
        dist = repo / "dist"
        vault = Path(args.vault).expanduser().resolve()
        target = vault / ".obsidian" / "plugins" / "pfc-obsidian"
        missing = [name for name in ("main.js", "manifest.json", "styles.css") if not (target / name).exists()]
        if missing and args.fix:
            try:
                if not vault.exists():
                    raise CliError(f"Vault 目录不存在：{vault}")
                for name in ("main.js", "manifest.json", "styles.css"):
                    if not (dist / name).exists():
                        raise CliError(f"缺少构建产物 {dist / name}（先 npm run build）")
                target.mkdir(parents=True, exist_ok=True)
                for name in ("main.js", "manifest.json", "styles.css"):
                    shutil.copy2(dist / name, target / name)
                missing = []
                checks.append({"name": "plugin_fix", "ok": True})
            except CliError as exc:
                checks.append({"name": "plugin_fix", "ok": False, "error": str(exc)})
        vault_info = {"path": str(vault), "installed": not missing, "missing": missing,
                      "hint": "在 Obsidian 中重新加载插件/重启 Obsidian" if not missing else "运行 repair --vault <Vault> --fix"}
        checks.append({"name": "plugin_files", "ok": not missing})
    ok = all(c["ok"] for c in checks) and health is not None and bool(health.get("ok"))
    result = {"ok": ok, "hub": client.base, "vault": vault_info, "checks": checks,
              "next_steps": [] if ok else ["按失败项处理：重新 pair / 部署 Hub / 重新 npm run build 后 repair --vault <Vault> --fix"]}
    if args.json:
        print_json(result)
    else:
        for c in checks:
            print(f"[{'ok' if c['ok'] else 'FAIL'}] {c['name']}" + (f" :: {c.get('error')}" if c.get("error") else ""))
        if vault_info:
            print(f"Vault 插件：{'已安装' if vault_info['installed'] else '缺失 ' + ', '.join(vault_info['missing'])}（{vault_info['path']}）")
        print(f"repair {'完成' if ok else '发现待修项'}")
    return 0 if ok else 1


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(prog="pfcctl", description="外置前额叶（PFC）部署/配对/验证 CLI")
    p.add_argument("--hub", help=f"Hub 地址（默认 env PFC_HUB_URL 或配置，内置 {DEFAULT_HUB}）")
    p.add_argument("--token", help="设备/管理员令牌（默认 env PFC_TOKEN/PFC_DEVICE_TOKEN 或配置）")
    p.add_argument("--config", help=f"配置文件路径（默认 {DEFAULT_CONFIG}）")
    p.add_argument("--json", action="store_true", help="输出 JSON")

    def common(sp: argparse.ArgumentParser) -> argparse.ArgumentParser:
        # 允许全局参数放在子命令之后（如 pfcctl doctor --hub ... --json）
        sp.add_argument("--hub", default=argparse.SUPPRESS)
        sp.add_argument("--token", default=argparse.SUPPRESS)
        sp.add_argument("--config", default=argparse.SUPPRESS)
        sp.add_argument("--json", action="store_true", default=argparse.SUPPRESS)
        return sp

    sub = p.add_subparsers(dest="command", required=True)

    common(sub.add_parser("doctor", help="预检 Hub 连通性与认证")).set_defaults(func=cmd_doctor)

    sp = common(sub.add_parser("bootstrap", help="首次初始化 Hub（setup secret）"))
    sp.add_argument("--setup-secret", help="初始化密钥（默认 env PFC_SETUP_SECRET）")
    sp.add_argument("--save", action="store_true", help="保存 admin token 到配置文件")
    sp.set_defaults(func=cmd_bootstrap)

    sp = common(sub.add_parser("pair-code", help="生成 6 位配对码（需 admin）"))
    sp.add_argument("--admin-token", help="admin 令牌（默认配置）")
    sp.set_defaults(func=cmd_pair_code)

    sp = common(sub.add_parser("pair", help="兑换配对码或自动生成并配对设备"))
    sp.add_argument("--code", help="6 位配对码（省略则用 admin 自动生成）")
    sp.add_argument("--admin-token", help="自动生成配对码所用 admin 令牌")
    sp.add_argument("--device-name", default="Obsidian 桌面", help="设备名称")
    sp.add_argument("--source", default="obsidian", choices=["obsidian", "desktop", "android", "client", "script"])
    sp.add_argument("--no-save", action="store_true", help="不写入配置文件")
    sp.set_defaults(func=cmd_pair)

    sp = common(sub.add_parser("devices", help="列出或撤销设备（撤销需 admin）"))
    sp.add_argument("--revoke", nargs="*", help="要撤销的设备 ID")
    sp.set_defaults(func=cmd_devices)

    common(sub.add_parser("status", help="查看最近有数据的一天/提醒/plan-context")).set_defaults(func=cmd_status)

    sp = common(sub.add_parser("brief", help="生成规则建议草稿（不自动写任务）"))
    sp.add_argument("--date", default="today", help="YYYY-MM-DD 或 today/yesterday/tomorrow")
    sp.add_argument("--kind", default="rule", choices=["rule", "morning", "weekly", "verify"])
    sp.add_argument("--day-boundary-hour", type=int, default=4)
    sp.set_defaults(func=cmd_brief)

    common(sub.add_parser("backup", help="触发 Hub SQLite+时间轴备份（需 admin）")).set_defaults(func=cmd_backup)
    common(sub.add_parser("verify", help="全链路只读验证（health/auth/timeline/plan/reminders/brief）")).set_defaults(func=cmd_verify)

    sp = common(sub.add_parser("install-plugin", help="把 dist 三产物复制到 Obsidian Vault 插件目录"))
    sp.add_argument("--vault", required=True, help="Obsidian Vault 根目录")
    sp.add_argument("--repo", help="源码仓库目录（默认从脚本位置推断）")
    sp.add_argument("--hub-url", help="同时把 Hub 地址写入插件 data.json")
    sp.add_argument("--write-token", action="store_true", help="同时把 --token 写入插件 data.json 的 hubToken（不写入 Markdown）")
    sp.set_defaults(func=cmd_install_plugin)

    sp = common(sub.add_parser("ingest", help="批量上报事件 JSON 文件到 Hub"))
    sp.add_argument("--file", required=True, help="事件 JSON 文件路径")
    sp.set_defaults(func=cmd_ingest)

    sp = common(sub.add_parser("plan", help="只读预检与部署/安装计划（不改系统/数据）"))
    sp.add_argument("--vault", help="Obsidian Vault 路径（检查插件安装状态，可选）")
    sp.add_argument("--repo", help="源码仓库目录（可选）")
    sp.set_defaults(func=cmd_plan)

    sp = common(sub.add_parser("sources", help="数据源状态与配置（小米登录 demo / WeRead Key）"))
    sp.add_argument("action", choices=["status", "xiaomi-start", "xiaomi-status", "xiaomi-confirm", "weread-key", "weread-test"])
    sp.add_argument("--login-id", help="小米登录会话 id（xiaomi-status/confirm 用）")
    sp.add_argument("--api-key", help="WeRead API Key（只进不出；也可用环境变量 PFC_WEREAD_KEY）")
    sp.set_defaults(func=cmd_sources)

    sp = common(sub.add_parser("rotate", help="轮换 admin 令牌（旧令牌立即失效，需 admin）"))
    sp.add_argument("--admin-token", help="当前 admin 令牌（默认配置）")
    sp.add_argument("--save", action="store_true", help="把新 admin token 写回配置文件")
    sp.set_defaults(func=cmd_rotate)

    sp = common(sub.add_parser("restore", help="本地离线恢复备份 zip 到空目录（需 --yes，不覆盖运行中 Hub）"))
    sp.add_argument("--file", required=True, help="备份 zip 文件路径")
    sp.add_argument("--target", required=True, help="恢复目标目录（必须为空或不存在）")
    sp.add_argument("--yes", action="store_true", help="确认写入目标目录")
    sp.set_defaults(func=cmd_restore)

    sp = common(sub.add_parser("repair", help="只读诊断并可修复 Vault 插件文件（不碰任务/Markdown）"))
    sp.add_argument("--vault", help="Obsidian Vault 路径（可选）")
    sp.add_argument("--repo", help="源码仓库目录（可选）")
    sp.add_argument("--fix", action="store_true", help="重新复制 dist 三产物到插件目录（保留 data.json）")
    sp.set_defaults(func=cmd_repair)
    return p


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    try:
        return int(args.func(args))
    except CliError as exc:
        print(f"错误：{exc}", file=sys.stderr)
        return 2
    except KeyboardInterrupt:
        return 130


if __name__ == "__main__":
    sys.exit(main())
