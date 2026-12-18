#!/usr/bin/env python3
"""PFC Windows 桌面程序：托盘 + 状态窗口 + 本地采集 + DPAPI 加密队列。

设计目标：
- 一个 exe 即可运行，无控制台窗口（打包 --windowed）；单实例、无需管理员权限。
- 采集前台窗口/AFK、Chrome/Edge/Firefox 历史只读副本、AI 导出目录摘要；不截屏、不记键鼠内容。
- 设备 token 与离线队列用当前 Windows 用户 DPAPI 加密；队列断网最多保留 7 天。
- 托盘菜单与窗口共享采集状态；关闭窗口隐藏到托盘，退出走托盘或按钮。
- 界面视觉与 Obsidian 插件统一：浅色底、白色圆角卡片、淡紫强调色与中性文字层级。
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
    from tkinter import filedialog, messagebox
except Exception:  # pragma: no cover
    tk = None  # type: ignore

try:
    import customtkinter as ctk
except Exception:  # pragma: no cover
    ctk = None  # type: ignore

try:
    from PIL import Image, ImageDraw
    import pystray
except Exception:  # pragma: no cover
    Image = None  # type: ignore
    pystray = None  # type: ignore


APP_NAME = "PFC Desktop"
APP_VERSION = "0.2.0"

# 与 Obsidian 插件一致的设计 token（浅色主题）
BG = "#F8F7FC"
CARD = "#FFFFFF"
TEXT = "#1D1B2C"
MUTED = "#77738A"
FAINT = "#A29EB3"
BORDER = "#E8E5F0"
DIVIDER = "#EFECF5"
SUBTLE = "#F5F3FA"
ACCENT = "#6D5BD0"
ACCENT_HOVER = "#5C4AC0"
ACCENT_SOFT = "#EFEAFF"
ACCENT_HOVER_SOFT = "#E5DEFF"
SUCCESS = "#17945B"
SUCCESS_SOFT = "#E8F7EE"
WARN = "#C27A1A"
WARN_SOFT = "#FCF1E4"
DANGER = "#C24156"
DANGER_SOFT = "#FDECEE"
DANGER_HOVER = "#FADDE2"
FONT_FAMILY = "Microsoft YaHei UI"


class DesktopApp:
    def __init__(self, root: "ctk.CTk", minimized: bool = False):
        self.root = root
        self.cfg = agent.load_config()
        self.status_queue: "queue.Queue[dict[str, Any]]" = queue.Queue()
        self.worker: threading.Thread | None = None
        self.stop_event = threading.Event()
        self.tray_icon: Any = None
        self.quitting = False
        self._last_health: str = "未检查"
        self._logs: list[str] = []
        self._online_busy = False
        self._online_cells: dict[str, dict[str, Any]] = {}

        if ctk is not None:
            ctk.set_appearance_mode("light")
            self.f_title = ctk.CTkFont(family=FONT_FAMILY, size=21, weight="bold")
            self.f_subtitle = ctk.CTkFont(family=FONT_FAMILY, size=12)
            self.f_card_title = ctk.CTkFont(family=FONT_FAMILY, size=14, weight="bold")
            self.f_body = ctk.CTkFont(family=FONT_FAMILY, size=13)
            self.f_body_bold = ctk.CTkFont(family=FONT_FAMILY, size=13, weight="bold")
            self.f_label = ctk.CTkFont(family=FONT_FAMILY, size=12)
            self.f_small = ctk.CTkFont(family=FONT_FAMILY, size=11)
            self.f_small_bold = ctk.CTkFont(family=FONT_FAMILY, size=11, weight="bold")
            self.f_button = ctk.CTkFont(family=FONT_FAMILY, size=12, weight="bold")
            self.f_button_small = ctk.CTkFont(family=FONT_FAMILY, size=11, weight="bold")
            self.f_mono = ctk.CTkFont(family="Consolas", size=10)

        self.root.title("PFC Desktop · 外置前额叶")
        self.root.configure(fg_color=BG)
        self.root.geometry("800x780+60+12")
        self.root.minsize(720, 640)
        self.pair_expanded = False
        self._build_ui()
        self._refresh_from_config()
        self.root.protocol("WM_DELETE_WINDOW", self.hide_window)
        self._start_worker()
        self._start_tray()
        self._poll_status()
        self._refresh_device_status()
        self.root.after(15000, self._device_status_tick)
        if minimized:
            self.root.after(200, self.hide_window)
        self.root.after(1000, self._initial_health_check)

    # ------------------------------------------------------------ UI helpers
    def _pulse_image(self, size: int = 44) -> Any:
        """绘制与插件时间轴图标一致的脉冲线（透明底）。"""
        if Image is None:
            return None
        scale = 4
        w = size * scale
        img = Image.new("RGBA", (w, w), (0, 0, 0, 0))
        draw = ImageDraw.Draw(img)
        pts = [(0.18, 0.52), (0.34, 0.52), (0.43, 0.30), (0.55, 0.72), (0.65, 0.46), (0.82, 0.46)]
        draw.line([(x * w, y * w) for x, y in pts], fill=ACCENT, width=scale * 2, joint="curve")
        return img.resize((size * 2, size * 2), Image.Resampling.LANCZOS)

    def _card(self, parent: "ctk.CTkFrame", title: str) -> "ctk.CTkFrame":
        card = ctk.CTkFrame(parent, fg_color=CARD, corner_radius=14, border_width=1, border_color=BORDER)
        card.pack(fill="x", pady=(0, 6))
        head = ctk.CTkFrame(card, fg_color="transparent")
        head.pack(fill="x", padx=16, pady=(8, 4))
        ctk.CTkLabel(head, text=title, font=self.f_card_title, text_color=TEXT, anchor="w").pack(side="left")
        body = ctk.CTkFrame(card, fg_color="transparent")
        body.pack(fill="x", padx=16, pady=(0, 8))
        return body

    def _label(self, parent: "ctk.CTkFrame", text: str, *, muted: bool = False,
               bold: bool = False, small: bool = False, anchor: str = "w") -> "ctk.CTkLabel":
        font = self.f_small_bold if (bold and small) else self.f_small if small else self.f_body_bold if bold else self.f_body
        lbl = ctk.CTkLabel(parent, text=text, font=font, text_color=MUTED if muted else TEXT, anchor=anchor)
        return lbl

    def _entry(self, parent: "ctk.CTkFrame", var: "tk.StringVar", *, width: int = 140) -> "ctk.CTkEntry":
        return ctk.CTkEntry(
            parent, textvariable=var, width=width, height=32, corner_radius=8,
            fg_color=CARD, border_color=BORDER, border_width=1,
            text_color=TEXT, placeholder_text_color=FAINT, font=self.f_body,
        )

    def _button(self, parent: "ctk.CTkFrame", text: str, command: Any, kind: str = "secondary",
                width: int = 0, height: int = 34, font: Any = None) -> "ctk.CTkButton":
        palette = {
            "primary": dict(fg_color=ACCENT, hover_color=ACCENT_HOVER, text_color="#FFFFFF", border_width=0),
            "outline": dict(fg_color=CARD, hover_color=ACCENT_SOFT, text_color=ACCENT, border_width=1,
                            border_color=ACCENT),
            "secondary": dict(fg_color=CARD, hover_color=SUBTLE, text_color=TEXT, border_width=1,
                              border_color=BORDER),
            "soft": dict(fg_color=SUBTLE, hover_color="#ECE8F6", text_color=TEXT, border_width=0),
            "success": dict(fg_color=SUCCESS_SOFT, hover_color="#DDF2E4", text_color=SUCCESS, border_width=0),
            "danger": dict(fg_color=DANGER_SOFT, hover_color=DANGER_HOVER, text_color=DANGER, border_width=0),
            "chip": dict(fg_color=ACCENT_SOFT, hover_color="#E4DCFF", text_color=ACCENT, border_width=0),
        }[kind]
        return ctk.CTkButton(
            parent, text=text, command=command, width=width or 96, height=height,
            corner_radius=9, font=font or self.f_button, **palette,
        )

    def _build_ui(self) -> None:
        self.scroll = ctk.CTkScrollableFrame(
            self.root, fg_color=BG, corner_radius=0,
            scrollbar_button_color="#D9D4E8", scrollbar_button_hover_color="#BEB6D8",
        )
        self.scroll.pack(fill="both", expand=True)
        page = ctk.CTkFrame(self.scroll, fg_color="transparent")
        page.pack(fill="x", padx=24, pady=(14, 14))

        # 顶部标题区（对齐插件时间轴 header：图标块 + 标题/副标题 + 右侧状态胶囊）
        header = ctk.CTkFrame(page, fg_color="transparent")
        header.pack(fill="x", pady=(0, 8))
        icon = self._pulse_image(40)
        if icon is not None and ctk is not None:
            tile_img = ctk.CTkImage(light_image=icon, dark_image=icon, size=(22, 22))
            ctk.CTkLabel(header, text="", image=tile_img, width=40, height=40,
                         fg_color=ACCENT_SOFT, corner_radius=11).pack(side="left")
        title_col = ctk.CTkFrame(header, fg_color="transparent")
        title_col.pack(side="left", padx=(12, 0))
        ctk.CTkLabel(title_col, text="PFC Desktop", font=self.f_title, text_color=TEXT, anchor="w").pack(anchor="w")
        self.sub_label = ctk.CTkLabel(title_col, text=f"外置前额叶 · Windows 桌面采集器 · v{APP_VERSION}",
                                      font=self.f_subtitle, text_color=MUTED, anchor="w")
        self.sub_label.pack(anchor="w", pady=(1, 0))
        self.pill = ctk.CTkLabel(header, text="● 正在连接…", width=148, height=28, corner_radius=14,
                                 fg_color=ACCENT_SOFT, text_color=ACCENT, font=self.f_small_bold)
        self.pill.pack(side="right", padx=(12, 0))

        # 状态卡
        status_card = self._card(page, "运行状态")
        self.device_label = ctk.CTkLabel(status_card, text="未配对", font=self.f_body_bold,
                                         text_color=TEXT, anchor="w")
        self.device_label.pack(fill="x")
        self.current_label = ctk.CTkLabel(status_card, text="当前窗口：—", font=self.f_body,
                                          text_color=TEXT, anchor="w", justify="left")
        self.current_label.pack(fill="x", pady=(5, 0))
        self.stats_label = ctk.CTkLabel(status_card, text="最近采样：— · 已上传 0 · 队列 0 · 暂停：否",
                                        font=self.f_small, text_color=MUTED, anchor="w", justify="left")
        self.stats_label.pack(fill="x", pady=(2, 0))

        # 设备在线卡：与插件侧栏一致，固定展示 服务器 / 电脑 / 手机；每 15 秒刷新并作为电脑端心跳
        online_card = self._card(page, "设备在线")
        online_row = ctk.CTkFrame(online_card, fg_color="transparent")
        online_row.pack(fill="x")
        for idx, (key, label) in enumerate((("server", "服务器"), ("computer", "电脑"), ("phone", "手机"))):
            online_row.grid_columnconfigure(idx, weight=1, uniform="device")
            cell = ctk.CTkFrame(online_row, fg_color=SUBTLE, corner_radius=10)
            cell.grid(row=0, column=idx, sticky="ew", padx=(0, 8) if idx < 2 else 0)
            top = ctk.CTkFrame(cell, fg_color="transparent")
            top.pack(fill="x", padx=10, pady=(7, 1))
            dot = ctk.CTkLabel(top, text="●", width=12, font=self.f_small, text_color=FAINT)
            dot.pack(side="left")
            ctk.CTkLabel(top, text=label, font=self.f_small_bold, text_color=TEXT, anchor="w").pack(
                side="left", padx=(4, 0))
            state = ctk.CTkLabel(top, text="读取中…", font=self.f_small, text_color=MUTED, anchor="e")
            state.pack(side="right")
            detail = ctk.CTkLabel(cell, text="等待 Hub 状态", font=self.f_small, text_color=FAINT,
                                  anchor="w", justify="left", wraplength=196)
            detail.pack(fill="x", padx=10, pady=(0, 7))
            self._online_cells[key] = {"dot": dot, "state": state, "detail": detail}

        # 连接卡：已配对时默认收起配对表单，仅保留状态摘要与“重新配对 / 更换设备”入口
        conn_card = ctk.CTkFrame(page, fg_color=CARD, corner_radius=14, border_width=1, border_color=BORDER)
        conn_card.pack(fill="x", pady=(0, 6))
        conn_head = ctk.CTkFrame(conn_card, fg_color="transparent")
        conn_head.pack(fill="x", padx=16, pady=(8, 4))
        ctk.CTkLabel(conn_head, text="连接 PFC Hub", font=self.f_card_title, text_color=TEXT, anchor="w").pack(side="left")
        self.pair_toggle = self._button(conn_head, "重新配对 / 更换设备 ›", self._toggle_pair_form, "chip",
                                        width=158, height=26, font=self.f_button_small)

        self.conn_dynamic = ctk.CTkFrame(conn_card, fg_color="transparent")
        self.conn_dynamic.pack(fill="x", padx=16)
        self.pair_summary = ctk.CTkLabel(self.conn_dynamic, text="", font=self.f_small, text_color=MUTED,
                                         anchor="w", justify="left")
        self.conn_form = ctk.CTkFrame(self.conn_dynamic, fg_color="transparent")
        self.conn_form.pack(fill="x")
        grid = ctk.CTkFrame(self.conn_form, fg_color="transparent")
        grid.pack(fill="x", pady=(0, 4))
        grid.grid_columnconfigure(1, weight=1)
        grid.grid_columnconfigure(2, weight=1)
        grid.grid_columnconfigure(3, weight=0)
        ctk.CTkLabel(grid, text="Hub 地址", width=88, anchor="w", font=self.f_label, text_color=TEXT).grid(
            row=0, column=0, sticky="w", padx=(0, 8), pady=(0, 4))
        self.hub_var = tk.StringVar()
        self.hub_entry = self._entry(grid, self.hub_var, width=240)
        self.hub_entry.grid(row=0, column=1, columnspan=3, sticky="ew", pady=(0, 4))
        ctk.CTkLabel(grid, text="配对码", width=88, anchor="w", font=self.f_label, text_color=TEXT).grid(
            row=1, column=0, sticky="w", padx=(0, 8))
        self.code_var = tk.StringVar()
        self.code_entry = self._entry(grid, self.code_var, width=124)
        self.code_entry.grid(row=1, column=1, sticky="w")
        pair_row = ctk.CTkFrame(grid, fg_color="transparent")
        pair_row.grid(row=1, column=2, columnspan=2, sticky="e")
        self.pair_btn = self._button(pair_row, "用配对码配对", self.pair_with_code, "primary", width=126, height=34)
        self.pair_btn.pack(side="left")
        conn_footer = ctk.CTkFrame(conn_card, fg_color="transparent")
        conn_footer.pack(fill="x", padx=16, pady=(0, 8))
        self.conn_hint = ctk.CTkLabel(conn_footer, text="设备令牌使用 Windows DPAPI 加密保存在本机；不写入日志。",
                                      font=self.f_small, text_color=MUTED, anchor="w")
        self.conn_hint.pack(side="left", fill="x", expand=True)
        self.open_btn = self._button(conn_footer, "打开移动端时间轴", lambda: webbrowser.open(self._timeline_url()),
                                     "secondary", width=132, height=32, font=self.f_button_small)
        self.open_btn.pack(side="right", padx=(8, 0))

        # 采集与隐私卡
        pref = self._card(page, "采集与隐私")
        pgrid = ctk.CTkFrame(pref, fg_color="transparent")
        pgrid.pack(fill="x")
        pgrid.grid_columnconfigure(1, weight=1)
        pgrid.grid_columnconfigure(2, weight=1)
        pgrid.grid_columnconfigure(3, weight=0)
        ctk.CTkLabel(pgrid, text="采样间隔（秒）", width=96, anchor="w", font=self.f_label, text_color=TEXT).grid(
            row=0, column=0, sticky="w", padx=(0, 8), pady=(0, 4))
        self.interval_var = tk.StringVar(value="10")
        interval_entry = self._entry(pgrid, self.interval_var, width=74)
        interval_entry.grid(row=0, column=1, sticky="w", pady=(0, 4))
        self.auto_var = tk.BooleanVar(value=True)
        self.auto_switch = ctk.CTkSwitch(
            pgrid, text="登录时自动启动（无管理员权限）", variable=self.auto_var,
            font=self.f_label, text_color=TEXT, fg_color="#DDD8EA", progress_color=ACCENT,
            button_color="#FFFFFF", button_hover_color="#FFFFFF", switch_width=36, switch_height=19,
        )
        self.auto_switch.grid(row=0, column=2, columnspan=2, sticky="w", padx=(10, 0), pady=(0, 4))
        ctk.CTkLabel(pgrid, text="AI 导出目录", width=96, anchor="w", font=self.f_label, text_color=TEXT).grid(
            row=1, column=0, sticky="w", padx=(0, 8), pady=(0, 4))
        self.ai_var = tk.StringVar()
        ai_entry = self._entry(pgrid, self.ai_var, width=200)
        ai_entry.grid(row=1, column=1, columnspan=2, sticky="ew", pady=(0, 4))
        self._button(pgrid, "选择…", self.choose_ai_dir, "secondary", width=64, height=32,
                     font=self.f_button_small).grid(row=1, column=3, sticky="e", padx=(8, 0), pady=(0, 4))
        ctk.CTkLabel(pgrid, text="排除应用", width=96, anchor="w", font=self.f_label, text_color=TEXT).grid(
            row=2, column=0, sticky="w", padx=(0, 8), pady=(0, 4))
        self.exclude_apps_var = tk.StringVar()
        self._entry(pgrid, self.exclude_apps_var, width=200).grid(row=2, column=1, columnspan=3, sticky="ew", pady=(0, 4))
        ctk.CTkLabel(pgrid, text="排除域名", width=96, anchor="w", font=self.f_label, text_color=TEXT).grid(
            row=3, column=0, sticky="w", padx=(0, 8))
        self.exclude_domains_var = tk.StringVar()
        self._entry(pgrid, self.exclude_domains_var, width=200).grid(row=3, column=1, columnspan=3, sticky="ew")
        self.browser_var = tk.BooleanVar(value=True)
        self.browser_switch = ctk.CTkSwitch(
            pgrid, text="记录浏览器历史（Edge / Chrome / Brave / Chromium / Firefox，仅域名与标题）",
            variable=self.browser_var, font=self.f_label, text_color=TEXT, fg_color="#DDD8EA",
            progress_color=ACCENT, button_color="#FFFFFF", button_hover_color="#FFFFFF",
            switch_width=36, switch_height=19,
        )
        self.browser_switch.grid(row=4, column=0, columnspan=4, sticky="w", pady=(6, 0))
        save_row = ctk.CTkFrame(pref, fg_color="transparent")
        save_row.pack(fill="x", pady=(8, 0))
        ctk.CTkLabel(save_row, text="不截屏、不记键鼠；URL 去参数；敏感/排除项不采集。",
                     font=self.f_small, text_color=MUTED, anchor="w").pack(side="left", fill="x", expand=True)
        self._button(save_row, "保存设置", self.save_settings, "primary", width=92, height=34).pack(side="right")

        # 操作按钮
        controls = ctk.CTkFrame(page, fg_color="transparent")
        controls.pack(fill="x", pady=(1, 3))
        for text, cmd, kind in [
            ("暂停 1 小时", lambda: self.pause_for(3600), "soft"),
            ("暂停今天", self.pause_today, "soft"),
            ("恢复采集", self.resume, "success"),
            ("立即检查连接", self._initial_health_check, "secondary"),
            ("打开数据目录", self.open_data_dir, "secondary"),
            ("退出", self.quit_app, "danger"),
        ]:
            self._button(controls, text, cmd, kind, width=0, height=30,
                         font=self.f_button_small).pack(side="left", padx=(0, 8))

        # 日志卡
        log_card = self._card(page, "最近动态")
        log_box = ctk.CTkFrame(log_card, fg_color=SUBTLE, corner_radius=10)
        log_box.pack(fill="x")
        self.log_label = ctk.CTkLabel(log_box, text="启动中…", font=self.f_mono, text_color=MUTED,
                                      anchor="w", justify="left")
        self.log_label.pack(fill="x", padx=12, pady=6)

        footer = ctk.CTkLabel(page, text="关闭窗口会隐藏到系统托盘，采集继续在后台运行 · 右键托盘图标可退出",
                              font=self.f_small, text_color=MUTED)
        footer.pack(pady=(2, 0))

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
        self.browser_var.set(bool(self.cfg.get("collect_browser_history", True)))
        token = agent.get_config_token(self.cfg)
        dev = self.cfg.get("device_id") or ""
        self.device_label.configure(text=f"设备 {dev}" if token and dev else ("已配置令牌" if token else "未配对"))
        self._refresh_pairing_section()
        self._update_pause_label()

    def _toggle_pair_form(self) -> None:
        self.pair_expanded = not self.pair_expanded
        self._refresh_pairing_section()

    def _refresh_pairing_section(self) -> None:
        """已配对默认折叠配对表单；未配对直接展开，配对后自动回到收起态。"""
        if not hasattr(self, "conn_form") or self.conn_form is None:
            return
        token = agent.get_config_token(self.cfg)
        paired = bool(token)
        show_form = (not paired) or self.pair_expanded
        self.conn_form.pack_forget()
        self.pair_summary.pack_forget()
        if show_form:
            self.conn_form.pack(fill="x")
        else:
            name = self.cfg.get("device_name") or "Windows Desktop"
            hub = self.hub_var.get().strip() or str(self.cfg.get("hub_url") or "")
            self.pair_summary.configure(text=f"已配对 · {name} · Hub {hub}")
            self.pair_summary.pack(fill="x")
        self.pair_toggle.pack_forget()
        if paired:
            self.pair_toggle.configure(text="收起 ›" if self.pair_expanded else "重新配对 / 更换设备 ›")
            self.pair_toggle.pack(side="right")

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
            "collect_browser_history": bool(self.browser_var.get()),
        }

    def save_settings(self) -> None:
        before = dict(self.cfg)
        self.cfg.update(self._collect_settings())
        agent.save_config(self.cfg)
        agent.set_auto_start(bool(self.cfg.get("auto_start", True)))
        # Hub/采集参数变化时重启采集线程以立即生效
        restart = any(before.get(k) != self.cfg.get(k)
                      for k in ("hub_url", "interval", "exclude_apps", "exclude_domains", "ai_export_dir", "collect_browser_history"))
        self._refresh_from_config()
        if restart:
            self._restart_worker()
        self._refresh_device_status()
        self._log("设置已保存")

    def choose_ai_dir(self) -> None:
        path = filedialog.askdirectory(initialdir=self.ai_var.get() or str(Path.home()))
        if path:
            self.ai_var.set(path)
            Path(path).mkdir(parents=True, exist_ok=True)

    def pair_with_code(self) -> None:
        code = self.code_var.get().strip()
        if not (code.isdigit() and len(code) == 6):
            messagebox.showwarning(APP_NAME, "请输入 6 位数字配对码（在 Obsidian 插件：设置 → 行程时间轴（PFC Hub）→ 生成配对码）")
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
        self.pair_expanded = False
        self._refresh_from_config()
        self._restart_worker()
        self._refresh_device_status()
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
            self.stats_label.configure(text=f"最近上传：— · 队列：— · 暂停至 {until.strftime('%H:%M')}")
        else:
            if self.status_queue.empty():
                self.stats_label.configure(text="最近上传：— · 队列：0 · 暂停：否")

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
            collect_browser_history=bool(cfg.get("collect_browser_history", True)),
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
                        self.device_label.configure(text=label)

                self.root.after(0, on_ok)
            except Exception as exc:
                self._last_health = "连接失败"
                self.root.after(0, lambda: self._set_pill(False, "● 连接失败"))
                self.root.after(0, lambda: self._log(f"连接检查失败：{str(exc)[:80]}"))

        threading.Thread(target=work, daemon=True).start()

    def _device_status_tick(self) -> None:
        if self.quitting:
            return
        self._refresh_device_status()
        self.root.after(15000, self._device_status_tick)

    def _apply_device_status(self, rows: list[dict[str, Any]]) -> None:
        colors = {"online": SUCCESS, "recent": WARN, "offline": DANGER, "unknown": FAINT}
        for row in rows:
            cell = self._online_cells.get(str(row.get("key") or ""))
            if not cell:
                continue
            color = colors.get(str(row.get("activity") or "unknown"), FAINT)
            cell["dot"].configure(text_color=color)
            cell["state"].configure(text=str(row.get("state") or "未知"), text_color=color)
            cell["detail"].configure(text=str(row.get("detail") or ""))

    def _refresh_device_status(self) -> None:
        if self._online_busy or self.quitting:
            return
        cfg = agent.load_config()
        hub = str(cfg.get("hub_url") or "").rstrip("/")
        token = agent.get_config_token(cfg)
        if not hub or not token:
            self._apply_device_status([
                {"key": "server", "activity": "unknown", "state": "未连接", "detail": "请先配对并连接 Hub"},
                {"key": "computer", "activity": "unknown", "state": "未连接", "detail": "请先配对并连接 Hub"},
                {"key": "phone", "activity": "unknown", "state": "未连接", "detail": "请先配对并连接 Hub"},
            ])
            return
        self._online_busy = True

        def work() -> None:
            try:
                data = agent.hub_status(hub, token)
                rows = agent.summarize_device_status(data)
            except Exception:
                rows = agent.summarize_device_status(None, failed=True)

            def on_done() -> None:
                self._online_busy = False
                if not self.quitting:
                    self._apply_device_status(rows)

            try:
                self.root.after(0, on_done)
            except Exception:
                self._online_busy = False

        threading.Thread(target=work, daemon=True, name="pfc-status").start()

    def _set_pill(self, ok: bool, text: str, neutral: bool = False) -> None:
        if neutral:
            fg, tc = ACCENT_SOFT, ACCENT
        elif ok:
            fg, tc = SUCCESS_SOFT, SUCCESS
        else:
            fg, tc = WARN_SOFT, WARN
        self.pill.configure(text=text, fg_color=fg, text_color=tc)

    def _start_worker(self) -> None:
        if self.worker and self.worker.is_alive():
            return
        self.stop_event = threading.Event()
        args = self._make_args()
        if not args.token:
            self._log("尚未配对：请输入 Hub 地址与 6 位配对码，或使用本机已配置的设备令牌")
            self._set_pill(False, "● 未配对", neutral=True)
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
            self.current_label.configure(text=f"当前窗口：{latest.get('win', '—')}  {latest.get('title', '')[:80]}")
            q = latest.get("queue_size", 0)
            self.stats_label.configure(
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
        self._logs = self._logs[:3]
        if hasattr(self, "log_label"):
            self.log_label.configure(text="\n".join(self._logs))

    def open_data_dir(self) -> None:
        target = agent.STATE_DIR if agent.STATE_DIR.exists() else Path.home()
        os.startfile(str(target))  # type: ignore[attr-defined]

    # ------------------------------------------------------------ Tray / lifecycle
    def _start_tray(self) -> None:
        if pystray is None or Image is None:
            return
        image = Image.new("RGBA", (64, 64), (0, 0, 0, 0))
        draw = ImageDraw.Draw(image)
        draw.rounded_rectangle((4, 4, 60, 60), radius=16, fill=ACCENT)
        pts = [(0.20, 0.52), (0.36, 0.52), (0.44, 0.32), (0.55, 0.70), (0.64, 0.48), (0.80, 0.48)]
        draw.line([(x * 64, y * 64) for x, y in pts], fill="#FFFFFF", width=5, joint="curve")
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
    if ctk is None or tk is None:
        print("缺少 customtkinter / tkinter，无法启动桌面窗口", file=sys.stderr)
        return 2
    root = ctk.CTk()
    DesktopApp(root, minimized=args.minimized)
    root.mainloop()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())