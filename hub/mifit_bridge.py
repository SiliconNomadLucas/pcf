#!/usr/bin/env python3
"""mifit 桥：把小米运动健康（mifit）的二维码登录与数据导出，收敛成 Hub 可调的 JSON 命令。

由 Hub 用独立解释器调用（默认 /opt/pfc/venv-mifit/bin/python），不参与 Hub 主进程依赖：

  login-start  --state DIR                 生成登录二维码（PNG base64），把挑战写入 DIR/login.json（600）
  login-wait   --state DIR [--timeout 170] 长轮询等待扫码，成功后把会话写入 DIR/session.json（600）
  login-status --state DIR                 读取会话是否存在（不输出任何凭据）
  export       --state DIR [--days 3]      导出最近几天睡眠/步数/运动，输出 JSON

约束：stdout 只输出一行 JSON；任何日志走 stderr；绝不打印 passToken / serviceToken / ssecurity / lp_url。

mifit 是第三方非官方项目（MIT），要求 Python 3.12+；本桥在 3.11 上以 --ignore-requires-python 安装运行，
只用其公开 API，未使用 3.12 专属语法。
"""

from __future__ import annotations

import argparse
import base64
import json
import os
import sys
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

STATE_LOGIN = "login.json"
STATE_SESSION = "session.json"
STATE_RESULT = "login-result.json"


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _iso(value: datetime) -> str:
    return value.astimezone().isoformat(timespec="seconds")


def _write_private(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(text, encoding="utf-8")
    try:
        os.chmod(tmp, 0o600)
    except OSError:
        pass
    os.replace(tmp, path)


def _read_json(path: Path) -> dict:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (FileNotFoundError, ValueError):
        return {}


def _emit(payload: dict) -> None:
    sys.stdout.write(json.dumps(payload, ensure_ascii=False))
    sys.stdout.flush()


def cmd_login_start(args: argparse.Namespace) -> int:
    import qrcode
    from qrcode.image.pure import PyPNGImage

    from mifit.auth.qr import new_device_id, request_qr_login
    from mifit.region import SID

    state = Path(args.state)
    state.mkdir(parents=True, exist_ok=True)
    device_id = new_device_id()
    challenge = request_qr_login(sid=SID, device_id=device_id)
    expires = _now() + timedelta(minutes=5)
    _write_private(
        state / STATE_LOGIN,
        json.dumps(
            {
                "login_url": challenge.login_url,
                "lp_url": challenge.lp_url,
                "device_id": device_id,
                "created_at": _now().isoformat(timespec="seconds"),
                "expires_at": expires.isoformat(timespec="seconds"),
            },
            ensure_ascii=False,
        ),
    )
    code = qrcode.QRCode(error_correction=qrcode.constants.ERROR_CORRECT_L, border=2, image_factory=PyPNGImage)
    code.add_data(challenge.login_url)
    code.make(fit=True)
    buffer = __import__("io").BytesIO()
    code.make_image().save(buffer)
    (state / STATE_RESULT).unlink(missing_ok=True)
    _emit(
        {
            "ok": True,
            "status": "pending",
            "login_url": challenge.login_url,
            "qr_png_base64": base64.b64encode(buffer.getvalue()).decode("ascii"),
            "expires_at": expires.isoformat(timespec="seconds"),
        }
    )
    return 0


def cmd_login_wait(args: argparse.Namespace) -> int:
    import requests

    from mifit.auth.account_region import with_account_region
    from mifit.auth.qr import QrChallenge, exchange_sts, poll_qr_login
    from mifit.auth.session import save_session
    from mifit.errors import ApiError, NotificationRequiredError
    from mifit.region import SID

    state = Path(args.state)
    pending = _read_json(state / STATE_LOGIN)
    if not pending:
        _emit({"ok": False, "status": "idle", "message": "没有进行中的登录，请重新生成二维码"})
        return 0
    if _now() > datetime.fromisoformat(pending["expires_at"]):
        (state / STATE_LOGIN).unlink(missing_ok=True)
        _emit({"ok": True, "status": "expired", "message": "二维码已过期，请重新生成"})
        return 0

    challenge = QrChallenge(login_url=pending["login_url"], qr_payload="", lp_url=pending["lp_url"])
    try:
        result = poll_qr_login(challenge, timeout_s=float(args.timeout), device_id=pending["device_id"])
        session = exchange_sts(result, SID, device_id=pending["device_id"])
        try:
            session = with_account_region(session, country=args.country or "CN")
        except Exception:  # 区域探测失败不阻断：会话本身可用，导出时再暴露问题
            pass
        save_session(session, state / STATE_SESSION)
        payload = {
            "ok": True,
            "status": "success",
            "region": session.region or (args.country or "CN"),
            "saved_at": _iso(_now()),
        }
    except requests.exceptions.ReadTimeout:
        _emit({"ok": True, "status": "pending", "message": "等待扫码"})
        return 0
    except NotificationRequiredError:
        (state / STATE_LOGIN).unlink(missing_ok=True)
        payload = {
            "ok": False,
            "status": "confirmation_required",
            "message": "小米要求安全确认：请在服务器终端执行 `mifit login` 完成确认后重新扫码",
        }
    except ApiError as exc:
        payload = {"ok": False, "status": "failed", "message": f"登录失败：{exc}"}
    except Exception as exc:  # 网络等异常只给类型，避免把 URL/凭据带出去
        payload = {"ok": False, "status": "failed", "message": f"登录失败（{type(exc).__name__}）"}
    if payload.get("status") != "pending":
        (state / STATE_LOGIN).unlink(missing_ok=True)
    _write_private(state / STATE_RESULT, json.dumps(payload, ensure_ascii=False))
    _emit(payload)
    return 0 if payload.get("ok") else 1


def cmd_login_status(args: argparse.Namespace) -> int:
    from mifit.auth.session import load_session

    state = Path(args.state)
    try:
        session = load_session(state / STATE_SESSION)
    except ValueError:
        session = None
    pending = _read_json(state / STATE_LOGIN)
    _emit(
        {
            "ok": True,
            "logged_in": bool(session and session.is_valid()),
            "region": (session.region if session else "") or "",
            "pending": bool(pending),
            "pending_expires_at": pending.get("expires_at") if pending else None,
        }
    )
    return 0


def cmd_export(args: argparse.Namespace) -> int:
    from mifit import MiFit
    from mifit.auth.session import load_session
    from mifit.errors import AuthError

    state = Path(args.state)
    session = load_session(state / STATE_SESSION)
    if not session or not session.is_valid():
        _emit({"ok": False, "status": "auth_required", "message": "尚未登录小米账号"})
        return 1

    end = date.today()
    start = end - timedelta(days=max(1, int(args.days)) - 1)
    client = MiFit(session)
    sleep_rows = []
    steps_by_day = {}
    workouts = []
    notes = []
    try:
        steps = client.steps(start.isoformat(), end.isoformat())
        for row in steps.records:
            steps_by_day[row.date] = int(row.steps)
        sleep = client.sleep(start.isoformat(), end.isoformat())
        for row in sleep.records:
            sessions = []
            for s in row.sessions or []:
                sessions.append(
                    {
                        "start": datetime.fromtimestamp(s.start_epoch_s).astimezone().isoformat(timespec="seconds"),
                        "end": datetime.fromtimestamp(s.end_epoch_s).astimezone().isoformat(timespec="seconds"),
                        "asleep_min": s.asleep_min,
                    }
                )
            sleep_rows.append(
                {
                    "date": row.date,
                    "asleep_min": row.asleep_min,
                    "deep_min": row.deep_min,
                    "light_min": row.light_min,
                    "rem_min": row.rem_min,
                    "awake_min": row.awake_min,
                    "avg_hr_bpm": row.avg_hr_bpm,
                    "sessions": sessions,
                    "steps": steps_by_day.get(row.date),
                }
            )
        try:
            done = client.workouts(start.isoformat(), end.isoformat())
            for w in done.records:
                workouts.append(
                    {
                        "start": datetime.fromtimestamp(w.start_epoch_s).astimezone().isoformat(timespec="seconds"),
                        "end": datetime.fromtimestamp(w.end_epoch_s).astimezone().isoformat(timespec="seconds"),
                        "sport": getattr(w, "sport", None) or "运动",
                        "minutes": int(round((w.end_epoch_s - w.start_epoch_s) / 60)),
                    }
                )
        except Exception as exc:
            notes.append(f"workouts: {type(exc).__name__}")
        notes.extend(list(getattr(sleep, "notes", []) or [])[:5])
        notes.extend(list(getattr(steps, "notes", []) or [])[:5])
    except AuthError as exc:
        _emit({"ok": False, "status": "auth_required", "message": f"会话失效：{exc}"})
        return 1
    except Exception as exc:
        _emit({"ok": False, "status": "failed", "message": f"导出失败（{type(exc).__name__}）"})
        return 1

    _emit(
        {
            "ok": True,
            "status": "ok",
            "range": {"from": start.isoformat(), "to": end.isoformat()},
            "sleep": sleep_rows,
            "steps": steps_by_day,
            "workouts": workouts,
            "notes": notes,
        }
    )
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description="PFC mifit bridge")
    sub = parser.add_subparsers(dest="cmd", required=True)

    start = sub.add_parser("login-start")
    start.add_argument("--state", required=True)
    start.set_defaults(func=cmd_login_start)

    wait = sub.add_parser("login-wait")
    wait.add_argument("--state", required=True)
    wait.add_argument("--timeout", default="170")
    wait.add_argument("--country", default="CN")
    wait.set_defaults(func=cmd_login_wait)

    status = sub.add_parser("login-status")
    status.add_argument("--state", required=True)
    status.set_defaults(func=cmd_login_status)

    export = sub.add_parser("export")
    export.add_argument("--state", required=True)
    export.add_argument("--days", default="3")
    export.set_defaults(func=cmd_export)

    args = parser.parse_args()
    try:
        return args.func(args)
    except Exception as exc:  # 兜底：任何未捕获异常也必须是 JSON
        _emit({"ok": False, "status": "error", "message": f"{type(exc).__name__}: {exc}"[:300]})
        return 1


if __name__ == "__main__":
    raise SystemExit(main())