#!/usr/bin/env python3
"""PFC Windows 桌面程序：托盘 + 状态窗口 + 本地采集 + DPAPI 加密队列。

设计目标：
- 一个 exe 即可运行，无控制台窗口（打包 --windowed）；单实例、无需管理员权限。
- 采集前台窗口/AFK、Chrome/Edge/Firefox 历史只读副本、AI 导出目录摘要；不截屏、不记键鼠内容。
- 设备 token 与离线队列用当前 Windows 用户 DPAPI 加密；队列断网最多保留 7 天。
- 托盘菜单与窗口共享采集状态；关闭窗口隐藏到托盘，退出走托盘或按钮。
"""
from __future__ import annotations

import argparse
import os
import queue
import sys
import threading
import time
import webbrowser
from datetime import datetime
from pathlib import Path
from typing import Any

HERE = Path(__file__).resolve().parent
if str(HERE) not in sys.path:
    sys.path.insert(0, str(HERE))
import pfc_desktop_agent as agent  # noqa: E402

try:
    import tkinter as tk
    from tkinter import filedialog, messagebox, ttk
except Exception as exc:  # pragma: no cover
    tk = None  # type: ignore

try:
    from PIL import Image, ImageDraw
    import pystray
except Exception:  # pragma: no cover
    Image = None  # type: ignore
    pystray = None  # type: ignore


APP_NAME = "PFC Desktop"
APP_VERSION = "0.2.0"
GREEN = "#2f9e44"
BG = "#f4f6f8"
CARD = "#ffffff"
TEXT = "#1f2937"
MUTED = "#6b7280"
BORDER = "#e5e7eb"


class DesktopApp:
    def __init__(self, root: "tk.Tk", minimized: bool = False):
        self.root = root
        self.cfg = agent.load_config()
        self.status_queue: "queue.Queue[dict[str, Any]]" = queue.Queue()
        self.worker: threading.Thread | None = None
        self.stop_event = threading.Event()
        self.tray_icon: Any = None
        self.quitting = False
        self._last_health: str = "未检查"
        self._logs: list[str] = []

        self.root.title("PFC Desktop · 外置前额叶")
        self.root.configure(bg=BG)
        self.root.geometry("760x596+70+36")
        self.root.minsize(700, 560)
        self._build_ui()
        self._refresh_from_config()
        self.root.protocol("WM_DELETE_WINDOW", self.hide_window)
        self._start_worker()
        self._start_tray()
        self._poll_status()
        if minimized:
            self.root.after(200, self.hide_window)
        self.root.after(1000, self._initial_health_check)

    # ------------------------------------------------------------ UI
    def _card(self, parent: "tk.Widget", title: str) -> "tk.Frame":
        card = tk.Frame(parent, bg=CARD, highlightbackground=BORDER, highlightthickness=1)
        card.pack(fill="x", padx=14, pady=4)
        tk.Label(card, text=title, bg=CARD, fg=TEXT, font=("Microsoft YaHei UI", 9, "bold"), anchor="w").pack(
            fill="x", padx=12, pady=(6, 2)
        )
        body = tk.Frame(card, bg=CARD)
        body.pack(fill="x", padx=12, pady=(0, 7))
        return body

    def _build_ui(self) -> None:
        header = tk.Frame(self.root, bg="#1f2937")
        header.pack(fill="x")
        tk.Label(header, text="PFC Desktop", bg="#1f2937", fg="white", font=("Microsoft YaHei UI", 13, "bold")).pack(
            anchor="w", padx=16, pady=(7, 0)
        )
        self.sub_label = tk.Label(header, text=f"外置前额叶 · Windows 桌面采集器 · v{APP_VERSION}", bg="#1f2937", fg="#cbd5e1",
                                  font=("Microsoft YaHei UI", 8))
        self.sub_label.pack(anchor="w", padx=16, pady=(0, 7))

        main = tk.Frame(self.root, bg=BG)
        main.pack(fill="both", expand=True)

        # 状态卡
        status_card = self._card(main, "运行状态")
        row = tk.Frame(status_card, bg=CARD)
        row.pack(fill="x")
        self.pill = tk.Label(row, text="● 正在连接…", bg="#e9f7ed", fg=GREEN, font=("Microsoft YaHei UI", 9, "bold"),
                             padx=8, pady=2)
        self.pill.pack(side="left")
        self.device_label = tk.Label(row, text="未配对", bg=CARD, fg=MUTED, font=("Microsoft YaHei UI", 8))
        self.device_label.pack(side="left", padx=10)
        self.current_label = tk.Label(status_card, text="当前窗口：—", bg=CARD, fg=TEXT,
                                      font=("Microsoft YaHei UI", 8), anchor="w", justify="left")
        self.current_label.pack(fill="x", pady=(5, 0))
        self.stats_label = tk.Label(status_card, text="最近上传：— · 队列：0 · 暂停：否", bg=CARD, fg=MUTED,
                                    font=("Microsoft YaHei UI", 8), anchor="w")
        self.stats_label.pack(fill="x", pady=(2, 0))

        # 连接卡
        conn = self._card(main, "连接 PFC Hub")
        grid = tk.Frame(conn, bg=CARD)
        grid.pack(fill="x")
        tk.Label(grid, text="Hub 地址", bg=CARD, fg=TEXT, width=9, anchor="w", font=("Microsoft YaHei UI", 8)).grid(row=0, column=0, sticky="w")
        self.hub_var = tk.StringVar()
        self.hub_entry = tk.Entry(grid, textvariable=self.hub_var, font=("Microsoft YaHei UI", 9), relief="solid",
                                  bd=1, highlightthickness=0)
        self.hub_entry.grid(row=0, column=1, columnspan=3, sticky="ew", pady=2)
        tk.Label(grid, text="配对码", bg=CARD, fg=TEXT, width=9, anchor="w", font=("Microsoft YaHei UI", 8)).grid(row=1, column=0, sticky="w", pady=2)
        self.code_var = tk.StringVar()
        self.code_entry = tk.Entry(grid, textvariable=self.code_var, font=("Microsoft YaHei UI", 9), width=10,
                                   relief="solid", bd=1, highlightthickness=0)
        self.code_entry.grid(row=1, column=1, sticky="w", pady=2)
        self.pair_btn = tk.Button(grid, text="用配对码配对", command=self.pair_with_code, bg=GREEN, fg="white",
                                  activebackground="#268a39", activeforeground="white", relief="flat",
                                  font=("Microsoft YaHei UI", 8, "bold"), padx=10, pady=2, cursor="hand2")
        self.pair_btn.grid(row=1, column=2, sticky="w", padx=8)
        self.open_btn = tk.Button(grid, text="打开移动端时间轴", command=lambda: webbrowser.open(self._timeline_url()),
                                  bg="#eef2f7", fg=TEXT, relief="flat", font=("Microsoft YaHei UI", 8), padx=8, pady=2,
                                  cursor="hand2")
        self.open_btn.grid(row=1, column=3, sticky="e")
        grid.columnconfigure(3, weight=1)
        self.conn_hint = tk.Label(conn, text="设备令牌使用 Windows DPAPI 加密保存在本机；不写入日志。", bg=CARD,
                                  fg=MUTED, font=("Microsoft YaHei UI", 7), anchor="w")
        self.conn_hint.pack(fill="x", pady=(1, 0))

        # 采集设置卡
        pref = self._card(main, "采集与隐私")
        pgrid = tk.Frame(pref, bg=CARD)
        pgrid.pack(fill="x")
        tk.Label(pgrid, text="采样间隔(秒)", bg=CARD, fg=TEXT, width=12, anchor="w", font=("Microsoft YaHei UI", 8)).grid(row=0, column=0, sticky="w")
        self.interval_var = tk.StringVar(value="10")
        tk.Spinbox(pgrid, from_=2, to=120, textvariable=self.interval_var, width=7, relief="solid", bd=1, font=("Microsoft YaHei UI", 8)).grid(
            row=0, column=1, sticky="w", pady=1
        )
        self.auto_var = tk.BooleanVar(value=True)
        tk.Checkbutton(pgrid, text="登录时自动启动（无管理员权限）", variable=self.auto_var, bg=CARD, fg=TEXT,
                       activebackground=CARD, selectcolor=CARD, font=("Microsoft YaHei UI", 8)).grid(row=0, column=2, columnspan=2, sticky="w", padx=10)
        tk.Label(pgrid, text="AI 导出目录", bg=CARD, fg=TEXT, width=12, anchor="w", font=("Microsoft YaHei UI", 8)).grid(row=1, column=0, sticky="w")
        self.ai_var = tk.StringVar()
        tk.Entry(pgrid, textvariable=self.ai_var, font=("Microsoft YaHei UI", 8), relief="solid", bd=1, highlightthickness=0).grid(
            row=1, column=1, columnspan=2, sticky="ew", pady=1
        )
        tk.Button(pgrid, text="选择…", command=self.choose_ai_dir, bg="#eef2f7", fg=TEXT, relief="flat", padx=6,
                  font=("Microsoft YaHei UI", 8)).grid(row=1, column=3, sticky="e", padx=(6, 0))
        tk.Label(pgrid, text="排除应用", bg=CARD, fg=TEXT, width=12, anchor="w", font=("Microsoft YaHei UI", 8)).grid(row=2, column=0, sticky="w")
        self.exclude_apps_var = tk.StringVar()
        tk.Entry(pgrid, textvariable=self.exclude_apps_var, font=("Microsoft YaHei UI", 8), relief="solid", bd=1, highlightthickness=0).grid(
            row=2, column=1, columnspan=3, sticky="ew", pady=1
        )
        tk.Label(pgrid, text="排除域名", bg=CARD, fg=TEXT, width=12, anchor="w", font=("Microsoft YaHei UI", 8)).grid(row=3, column=0, sticky="w")
        self.exclude_domains_var = tk.StringVar()
        tk.Entry(pgrid, textvariable=self.exclude_domains_var, font=("Microsoft YaHei UI", 8), relief="solid", bd=1, highlightthickness=0).grid(
            row=3, column=1, columnspan=3, sticky="ew", pady=1
        )
        pgrid.columnconfigure(1, weight=1)
        pgrid.columnconfigure(2, weight=1)
        save_row = tk.Frame(pref, bg=CARD)
        save_row.pack(fill="x", pady=(2, 0))
        tk.Label(save_row, text="不截屏、不记键鼠；URL 去参数；敏感/排除项不采集。", bg=CARD, fg=MUTED,
                 font=("Microsoft YaHei UI", 7), anchor="w").pack(side="left", fill="x", expand=True)
        tk.Button(save_row, text="保存设置", command=self.save_settings, bg=GREEN, fg="white", relief="flat",
                  font=("Microsoft YaHei UI", 8, "bold"), padx=10, pady=2, cursor="hand2").pack(side="right")

        # 操作按钮
        controls = tk.Frame(main, bg=BG)
        controls.pack(fill="x", padx=14, pady=(1, 3))
        for text, cmd, bg in [
            ("暂停 1 小时", lambda: self.pause_for(3600), "#eef2f7"),
            ("暂停今天", self.pause_today, "#eef2f7"),
            ("恢复采集", self.resume, "#e9f7ed"),
            ("立即检查连接", self._initial_health_check, "#eef2f7"),
            ("打开数据目录", self.open_data_dir, "#eef2f7"),
            ("退出", self.quit_app, "#fdecec"),
        ]:
            tk.Button(controls, text=text, command=cmd, bg=bg, fg=TEXT, relief="flat",
                      font=("Microsoft YaHei UI", 8), padx=8, pady=3, cursor="hand2").pack(side="left", padx=(0, 5))

        # 日志卡
        log_card = self._card(main, "最近动态")
        self.log_label = tk.Label(log_card, text="启动中…", bg=CARD, fg=MUTED, font=("Consolas", 8), anchor="w",
                                  justify="left")
        self.log_label.pack(fill="x")

        footer = tk.Label(self.root, text="关闭窗口会隐藏到系统托盘，采集继续在后台运行 · 右键托盘图标可退出",
                          bg=BG, fg=MUTED, font=("Microsoft YaHei UI", 7))
        footer.pack(pady=(0, 4))

    # ------------------------------------------------------------ Config / actions
    def _timeline_url(self) -> str:
        base = (self.hub_var.get().strip() or self.cfg.get("hub_url") or "").rstrip("/")
        return f"{base}/m" if base else "https://siliconnomad.cn/pfc/m"

    def _refresh_from_config(self) -> None:
        self.cfg = agent.load_config()
        self.hub_var.set(str(self.cfg.get("hub_url") or ""))
        self.interval_var.set(str(self.cfg.get("interval") or 10))
        self.ai_var.set(str(self.cfg.get("ai_export_dir") or ""))
        self.auto_var.set(bool(self.cfg.get("auto_start", True)))
        self.exclude_apps_var.set(", ".join(self.cfg.get("exclude_apps") or []))
        self.exclude_domains_var.set(", ".join(self.cfg.get("exclude_domains") or []))
        token = agent.get_config_token(self.cfg)
        dev = self.cfg.get("device_id") or ""
        self.device_label.config(text=f"设备 {dev}" if token and dev else ("已配置令牌" if token else "未配对"))
        self._update_pause_label()

    def _collect_settings(self) -> dict[str, Any]:
        try:
            interval = max(2.0, float(self.interval_var.get() or 10))
        except ValueError:
            interval = 10.0
        return {
            "hub_url": self.hub_var.get().strip().rstrip("/"),
            "interval": interval,
            "ai_export_dir": self.ai_var.get().strip(),
            "auto_start": bool(self.auto_var.get()),
            "exclude_apps": [x.strip() for x in self.exclude_apps_var.get().split(",") if x.strip()],
            "exclude_domains": [x.strip() for x in self.exclude_domains_var.get().split(",") if x.strip()],
        }

    def save_settings(self) -> None:
        before = dict(self.cfg)
        self.cfg.update(self._collect_settings())
        agent.save_config(self.cfg)
        agent.set_auto_start(bool(self.cfg.get("auto_start", True)))
        # Hub/采集参数变化时重启采集线程以立即生效
        restart = any(before.get(k) != self.cfg.get(k)
                      for k in ("hub_url", "interval", "exclude_apps", "exclude_domains", "ai_export_dir"))
        self._refresh_from_config()
        if restart:
            self._restart_worker()
        self._log("设置已保存")

    def choose_ai_dir(self) -> None:
        path = filedialog.askdirectory(initialdir=self.ai_var.get() or str(Path.home()))
        if path:
            self.ai_var.set(path)
            Path(path).mkdir(parents=True, exist_ok=True)

    def pair_with_code(self) -> None:
        code = self.code_var.get().strip()
        if not (code.isdigit() and len(code) == 6):
            messagebox.showwarning(APP_NAME, "请输入 6 位数字配对码（在电脑运行 pfcctl pair-code 或由 Agent 生成）")
            return
        hub = self.hub_var.get().strip().rstrip("/")
        if not hub:
            messagebox.showwarning(APP_NAME, "请先填写 Hub 地址")
            return
        try:
            res = agent.pair_with_code(hub, code, str(self.cfg.get("device_name") or "Windows Desktop"))
        except Exception as exc:
            messagebox.showerror(APP_NAME, f"配对失败：{exc}")
            return
        self.cfg["hub_url"] = hub
        agent.set_config_token(self.cfg, res.get("device_token", ""))
        self.cfg["device_id"] = res.get("device_id", "")
        self.cfg["device_name"] = res.get("device_name", self.cfg.get("device_name") or "Windows Desktop")
        agent.save_config(self.cfg)
        self.code_var.set("")
        self._refresh_from_config()
        self._restart_worker()
        self._log(f"配对成功：{self.cfg['device_name']}（{self.cfg['device_id']}）")

    def pause_for(self, seconds: int) -> None:
        self.cfg = agent.load_config()
        self.cfg["paused_until"] = int(time.time() + seconds)
        agent.save_config(self.cfg)
        self._update_pause_label()
        self._log("采集已暂停（窗口/历史仍本地采样，上传排队）" if seconds >= 3600 else "采集已暂停")

    def pause_today(self) -> None:
        end = datetime.now().replace(hour=23, minute=59, second=59, microsecond=0)
        self.pause_for(max(60, int((end - datetime.now()).total_seconds())))

    def resume(self) -> None:
        self.cfg = agent.load_config()
        self.cfg["paused_until"] = 0
        agent.save_config(self.cfg)
        self._update_pause_label()
        self._log("采集已恢复")

    def _is_paused(self) -> bool:
        cfg = agent.load_config()
        return time.time() < float(cfg.get("paused_until") or 0)

    def _update_pause_label(self) -> None:
        if self._is_paused():
            until = datetime.fromtimestamp(float(agent.load_config().get("paused_until") or 0))
            self.stats_label.config(text=f"最近上传：— · 队列：— · 暂停至 {until.strftime('%H:%M')}")
        else:
            if self.status_queue.empty():
                self.stats_label.config(text="最近上传：— · 队列：0 · 暂停：否")

    def _make_args(self) -> argparse.Namespace:
        cfg = agent.load_config()
        token = agent.get_config_token(cfg)
        return argparse.Namespace(
            hub_url=str(cfg.get("hub_url") or agent.DEFAULT_HUB).rstrip("/"),
            token=token,
            interval=float(cfg.get("interval") or 10.0),
            idle_threshold=float(cfg.get("idle_threshold") or 300.0),
            once_span=2.0,
            max_session_seconds=float(cfg.get("max_session_seconds") or 60.0),
            ai_export_dir=cfg.get("ai_export_dir") or None,
            exclude_apps=cfg.get("exclude_apps") or [],
            exclude_domains=cfg.get("exclude_domains") or [],
            mock_idle=False,
        )

    def _initial_health_check(self) -> None:
        cfg = agent.load_config()
        hub = str(cfg.get("hub_url") or "").rstrip("/")
        token = agent.get_config_token(cfg)
        def work() -> None:
            try:
                health = agent.hub_health(hub)
                me = agent.hub_request(hub, "GET", "/api/v1/auth/me", token=token) if token else {}
                self._last_health = f"在线 · {health.get('api_version', '?')}"
                device_name = (me.get("auth") or {}).get("device_name") or str(cfg.get("device_name") or "")
                device_id = (me.get("auth") or {}).get("device_id") or str(cfg.get("device_id") or "")
                label = f"{device_name}（{device_id}）" if device_name and device_id else (device_name or device_id)
                def on_ok() -> None:
                    self._set_pill(True, f"● 已连接 · {health.get('api_version', '')}")
                    if label:
                        self.device_label.config(text=label)
                self.root.after(0, on_ok)
            except Exception as exc:
                self._last_health = f"连接失败"
                self.root.after(0, lambda: self._set_pill(False, "● 连接失败"))
                self.root.after(0, lambda: self._log(f"连接检查失败：{str(exc)[:80]}"))
        threading.Thread(target=work, daemon=True).start()

    def _set_pill(self, ok: bool, text: str) -> None:
        self.pill.config(text=text, bg="#e9f7ed" if ok else "#fdf1e3", fg=GREEN if ok else "#c76a15")

    def _start_worker(self) -> None:
        if self.worker and self.worker.is_alive():
            return
        self.stop_event = threading.Event()
        args = self._make_args()
        if not args.token:
            self._log("尚未配对：请输入 Hub 地址与 6 位配对码，或使用本机已配置的设备令牌")
            self._set_pill(False, "● 未配对")
            return

        def on_status(st: dict[str, Any]) -> None:
            self.status_queue.put(st)

        self.worker = threading.Thread(target=agent.run_loop, args=(args, self.stop_event, on_status, self._is_paused),
                                       daemon=True, name="pfc-collector")
        self.worker.start()

    def _restart_worker(self) -> None:
        self.stop_event.set()
        if self.worker:
            self.worker.join(timeout=1.5)
        self.worker = None
        self._start_worker()

    def _poll_status(self) -> None:
        latest = None
        while True:
            try:
                latest = self.status_queue.get_nowait()
            except queue.Empty:
                break
        if latest:
            paused = latest.get("paused")
            self.current_label.config(text=f"当前窗口：{latest.get('win', '—')}  {latest.get('title', '')[:80]}")
            q = latest.get("queue_size", 0)
            self.stats_label.config(
                text=f"最近采样：{latest.get('time', '—')} · 已上传 {latest.get('accepted', 0)} · 队列 {q} · 暂停：{'是' if paused else '否'}"
            )
            flushed = latest.get("flushed", 0)
            self._log(f"{latest.get('time', '')} {latest.get('win', '')} · 事件 {latest.get('events', 0)} · 入站 {latest.get('accepted', 0)} · 队列 {q}"
                      + (f" · 补传 {flushed}" if flushed else "")
                      + (f" · {latest['error']}" if latest.get("error") else ""))
            if latest.get("error"):
                self._set_pill(False, "● 离线排队")
            else:
                self._set_pill(True, "● 采集中" + ("（暂停上传）" if paused else ""))
        self.root.after(500, self._poll_status)

    def _log(self, text: str) -> None:
        stamp = datetime.now().strftime("%H:%M:%S")
        self._logs.insert(0, f"[{stamp}] {text}")
        self._logs = self._logs[:6]
        if hasattr(self, "log_label"):
            self.log_label.config(text="\n".join(self._logs))

    def open_data_dir(self) -> None:
        target = agent.STATE_DIR if agent.STATE_DIR.exists() else Path.home()
        os.startfile(str(target))  # type: ignore[attr-defined]

    # ------------------------------------------------------------ Tray / lifecycle
    def _start_tray(self) -> None:
        if pystray is None or Image is None:
            return
        image = Image.new("RGBA", (64, 64), (0, 0, 0, 0))
        draw = ImageDraw.Draw(image)
        draw.ellipse((4, 4, 60, 60), fill=GREEN)
        draw.text((21, 15), "P", fill="white")
        menu = pystray.Menu(
            pystray.MenuItem("显示主窗口", lambda icon, item: self.root.after(0, self.show_window), default=True),
            pystray.MenuItem("暂停 1 小时", lambda icon, item: self.root.after(0, lambda: self.pause_for(3600))),
            pystray.MenuItem("暂停今天", lambda icon, item: self.root.after(0, self.pause_today)),
            pystray.MenuItem("恢复采集", lambda icon, item: self.root.after(0, self.resume)),
            pystray.MenuItem("打开数据目录", lambda icon, item: self.root.after(0, self.open_data_dir)),
            pystray.MenuItem("退出", lambda icon, item: self.root.after(0, self.quit_app)),
        )
        self.tray_icon = pystray.Icon("pfc-desktop", image, "PFC Desktop", menu)
        threading.Thread(target=self.tray_icon.run, daemon=True, name="pfc-tray").start()

    def show_window(self) -> None:
        self.root.deiconify()
        self.root.lift()
        self.root.focus_force()

    def hide_window(self) -> None:
        if self.quitting:
            return
        self.root.withdraw()
        if self.tray_icon is None:
            # 没有托盘依赖时不能把窗口藏没，保持显示
            self.root.deiconify()

    def quit_app(self) -> None:
        self.quitting = True
        self.stop_event.set()
        if self.worker and self.worker.is_alive():
            self.worker.join(timeout=1.5)
        if self.tray_icon is not None:
            try:
                self.tray_icon.stop()
            except Exception:
                pass
        try:
            self.root.destroy()
        except Exception:
            pass


def acquire_single_instance() -> Any | None:
    if os.name != "nt":
        return True
    try:
        kernel32 = __import__("ctypes").windll.kernel32
        handle = kernel32.CreateMutexW(None, True, "Global\\PFCDesktopAgentSingleInstance")
        if kernel32.GetLastError() == 183:  # ERROR_ALREADY_EXISTS
            return None
        return handle
    except Exception:
        return True


def main() -> int:
    parser = argparse.ArgumentParser(description="PFC Windows Desktop App")
    parser.add_argument("--minimized", action="store_true", help="启动后隐藏到托盘")
    args = parser.parse_args()

    # 打包为 windowed 时 sys.stdout/stderr 可能为空，重定向到日志避免 print 抛错
    if sys.stdout is None or sys.stderr is None:
        agent.STATE_DIR.mkdir(parents=True, exist_ok=True)
        log_path = agent.STATE_DIR / "desktop.log"
        try:
            if log_path.exists() and log_path.stat().st_size > 1_000_000:
                backup_log = agent.STATE_DIR / "desktop.log.1"
                if backup_log.exists():
                    backup_log.unlink()
                log_path.replace(backup_log)
        except OSError:
            pass
        log_file = open(log_path, "a", encoding="utf-8", buffering=1)
        if sys.stdout is None:
            sys.stdout = log_file
        if sys.stderr is None:
            sys.stderr = log_file

    mutex = acquire_single_instance()
    if mutex is None:
        if tk is not None:
            tmp = tk.Tk()
            tmp.withdraw()
            messagebox.showinfo(APP_NAME, "PFC Desktop 已在运行（查看系统托盘图标）。")
            tmp.destroy()
        return 0
    if tk is None:
        print("缺少 tkinter，无法启动桌面窗口", file=sys.stderr)
        return 2
    root = tk.Tk()
    DesktopApp(root, minimized=args.minimized)
    root.mainloop()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())