#!/usr/bin/env python3
"""Desktop agent unit tests (stdlib unittest; no GUI required)."""
from __future__ import annotations

import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import pfc_desktop_agent as agent  # noqa: E402


class DesktopAgentTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        root = Path(self.tmp.name)
        self.patches = [
            mock.patch.object(agent, "STATE_DIR", root),
            mock.patch.object(agent, "STATE_FILE", root / "desktop_state.json"),
            mock.patch.object(agent, "QUEUE_FILE", root / "queue.jsonl"),
            mock.patch.object(agent, "CONFIG_FILE", root / "desktop_config.json"),
        ]
        for p in self.patches:
            p.start()

    def tearDown(self):
        for p in reversed(self.patches):
            p.stop()
        self.tmp.cleanup()

    def test_sanitize_url_strips_query_and_filters_sensitive_domains(self):
        domain, clean = agent.sanitize_url("https://www.example.com/doc?token=secret#part")
        self.assertEqual(domain, "example.com")
        self.assertEqual(clean, "https://www.example.com/doc")
        self.assertIsNone(agent.sanitize_url("https://mail.google.com/mail/u/0"))
        self.assertIsNone(agent.sanitize_url("https://sub.blocked.test/x", ["blocked.test"]))

    def test_sanitize_window_excludes_apps_and_masks_sensitive_titles(self):
        self.assertIsNone(agent.sanitize_window({"app": "KeePassXC", "title": "Vault"}, ["KeePass"]))
        masked = agent.sanitize_window({"app": "Chrome", "title": "招商银行 登录"})
        self.assertEqual(masked["title"], "（隐私窗口已脱敏）")

    def test_offline_queue_flushes_when_no_new_events(self):
        ev = {"event_id": "desktop-test-1", "type": "window", "ts": agent.now_iso(),
              "source": "desktop", "payload": {"app": "Obsidian", "title": "PFC", "minutes": 1}}
        with mock.patch.object(agent, "post_batch", side_effect=OSError("offline")):
            res = agent.send_or_queue("http://127.0.0.1:1", "tok", [ev])
        self.assertEqual(res["queued"], 1)
        self.assertTrue(agent.QUEUE_FILE.exists())

        sent = []
        def fake_post(base, token, events):
            sent.extend(events)
            return {"accepted": len(events)}

        with mock.patch.object(agent, "post_batch", side_effect=fake_post):
            res = agent.send_or_queue("http://127.0.0.1:1", "tok", [])
        self.assertEqual(res["flushed"], 1)
        self.assertEqual([e["event_id"] for e in sent], ["desktop-test-1"])
        self.assertFalse(agent.QUEUE_FILE.exists())

    def test_config_roundtrip_and_token_is_not_plaintext(self):
        cfg = agent.default_config()
        agent.set_config_token(cfg, "pfc_dev_unit_test_token")
        agent.save_config(cfg)
        raw = agent.CONFIG_FILE.read_text(encoding="utf-8")
        self.assertNotIn("pfc_dev_unit_test_token", raw)
        loaded = agent.load_config()
        self.assertEqual(agent.get_config_token(loaded), "pfc_dev_unit_test_token")

    def test_state_write_is_atomic(self):
        agent.save_state({"browser_last_visit": {"chrome:Default": 123}})
        self.assertEqual(agent.load_state()["browser_last_visit"]["chrome:Default"], 123)
        self.assertFalse(agent.STATE_FILE.with_suffix(".json.tmp").exists())


if __name__ == "__main__":
    unittest.main(verbosity=2)