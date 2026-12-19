#!/usr/bin/env python3
"""Guard: desktop and Android UIs keep the same light palette as the Obsidian plugin."""
from __future__ import annotations

import unittest
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
DESKTOP = REPO / "desktop" / "pfc_desktop_app.py"
ANDROID = REPO / "android" / "src" / "cn" / "siliconnomad" / "pfc" / "MainActivity.java"

SHARED_TOKENS = ["#F8F7FC", "#1D1B2C", "#77738A", "#E8E5F0", "#6D5BD0", "#EFEAFF"]


class UiStyleParityTests(unittest.TestCase):
    def test_desktop_and_android_share_unified_palette(self):
        desktop = DESKTOP.read_text(encoding="utf-8")
        android = ANDROID.read_text(encoding="utf-8")
        for token in SHARED_TOKENS:
            self.assertIn(token, desktop, f"desktop missing token {token}")
            self.assertIn(token, android, f"android missing token {token}")

    def test_old_dark_green_header_removed(self):
        desktop = DESKTOP.read_text(encoding="utf-8")
        android = ANDROID.read_text(encoding="utf-8")
        self.assertNotIn("#1f2937", desktop.lower())
        self.assertNotIn("C_GREEN_DARK", android)
        self.assertNotIn("#143D28", android)

    def test_desktop_uses_customtkinter_and_android_light_status_bar(self):
        desktop = DESKTOP.read_text(encoding="utf-8")
        android = ANDROID.read_text(encoding="utf-8")
        self.assertIn("import customtkinter as ctk", desktop)
        self.assertIn("SYSTEM_UI_FLAG_LIGHT_STATUS_BAR", android)

    def test_android_settings_pairing_collapses_when_paired(self):
        android = ANDROID.read_text(encoding="utf-8")
        self.assertIn("private void refreshPairingSection()", android)
        self.assertIn("boolean showForm = !paired || pairExpanded;", android)
        self.assertIn("pairFormContainer.setVisibility(showForm ? View.VISIBLE : View.GONE);", android)
        self.assertIn("pairSummary.setVisibility(paired && !pairExpanded ? View.VISIBLE : View.GONE);", android)
        self.assertIn("pairToggle.setVisibility(paired ? View.VISIBLE : View.GONE);", android)
        self.assertIn("已配对 · ", android)
        self.assertIn("重新配对 / 更换设备", android)

    def test_desktop_online_status_card_matches_plugin_three_slots(self):
        desktop = DESKTOP.read_text(encoding="utf-8")
        self.assertIn("设备在线", desktop)
        self.assertIn('(("server", "服务器"), ("computer", "电脑"), ("phone", "手机"))', desktop)
        self.assertIn("_refresh_device_status", desktop)
        self.assertIn("hub_status", desktop)

    def test_desktop_pairing_form_collapses_when_paired(self):
        desktop = DESKTOP.read_text(encoding="utf-8")
        self.assertIn("def _refresh_pairing_section(self)", desktop)
        self.assertIn("show_form = (not paired) or self.pair_expanded", desktop)
        self.assertIn("self.conn_form.pack_forget()", desktop)
        self.assertIn("已配对 · ", desktop)
        self.assertIn("重新配对 / 更换设备", desktop)

    def test_desktop_ui_copy_is_concise(self):
        desktop = DESKTOP.read_text(encoding="utf-8")
        for removed in [
            "外置前额叶 · Windows 桌面采集器",
            "设备令牌使用 Windows DPAPI 加密保存在本机",
            "不截屏、不记键鼠；URL 去参数",
            "关闭窗口会隐藏到系统托盘，采集继续在后台运行",
            "最近采样：",
            "等待 Hub 状态",
            "Edge / Chrome / Brave / Chromium / Firefox，仅域名与标题",
        ]:
            self.assertNotIn(removed, desktop, f"desktop 界面仍残留解释性小字：{removed}")
        self.assertIn('text="窗口：—"', desktop)
        self.assertIn('text="记录浏览器历史"', desktop)
        self.assertIn("已上传 0 · 队列 0 · 暂停：否", desktop)


if __name__ == "__main__":
    unittest.main(verbosity=2)