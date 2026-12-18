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

    def test_device_status_summary_matches_plugin_semantics(self):
        now = 1_800_000_000.0
        recent_iso = agent.datetime.fromtimestamp(now - 600, agent.timezone.utc).isoformat()
        data = {
            "server": {"status": "online", "api_version": "0.2.0"},
            "devices": [
                {"id": "d1", "name": "Windows Desktop", "category": "computer", "activity": "online",
                 "online": True, "is_current": True, "last_seen_at": recent_iso},
                {"id": "p1", "name": "Obsidian 插件", "category": "plugin", "activity": "online",
                 "online": True, "is_current": False, "last_seen_at": recent_iso},
                {"id": "m1", "name": "Lucas 手机", "category": "phone", "activity": "recent",
                 "online": False, "last_seen_at": recent_iso},
            ],
        }
        rows = {r["key"]: r for r in agent.summarize_device_status(data, now=now)}
        self.assertEqual(rows["server"]["state"], "在线")
        self.assertIn("API 0.2.0", rows["server"]["detail"])
        self.assertEqual(rows["computer"]["state"], "在线")
        self.assertIn("Windows Desktop", rows["computer"]["detail"])
        self.assertIn("本机", rows["computer"]["detail"])
        self.assertEqual(rows["phone"]["state"], "最近在线")
        self.assertIn("10 分钟前活跃", rows["phone"]["detail"])

        failed = {r["key"]: r for r in agent.summarize_device_status(None, failed=True)}
        self.assertEqual(failed["server"]["state"], "离线")
        self.assertEqual(failed["computer"]["state"], "未知")
        self.assertEqual(failed["phone"]["activity"], "unknown")

        empty = {r["key"]: r for r in agent.summarize_device_status({"server": {"status": "online"}, "devices": []})}
        self.assertEqual(empty["computer"]["state"], "未绑定")
        self.assertEqual(empty["phone"]["state"], "未绑定")

    def test_hub_status_calls_status_endpoint(self):
        with mock.patch.object(agent, "hub_request", return_value={"server": {"status": "online"}, "devices": []}) as req:
            out = agent.hub_status("http://hub.test/", "tok")
            self.assertEqual(out["server"]["status"], "online")
            req.assert_called_once_with("http://hub.test/", "GET", "/api/v1/status", token="tok", timeout=6.0)

    def test_state_write_is_atomic(self):
        agent.save_state({"browser_last_visit": {"chrome:Default": 123}})
        self.assertEqual(agent.load_state()["browser_last_visit"]["chrome:Default"], 123)
        self.assertFalse(agent.STATE_FILE.with_suffix(".json.tmp").exists())


if __name__ == "__main__":
    unittest.main(verbosity=2)