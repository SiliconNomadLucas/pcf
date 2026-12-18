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


if __name__ == "__main__":
    unittest.main(verbosity=2)