#!/usr/bin/env python3
"""Desktop agent unit tests (stdlib unittest; no GUI required)."""
from __future__ import annotations

import datetime
import os
import sqlite3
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

    def test_browser_history_paths_scans_all_profiles_and_skips_guest(self):
        root = Path(self.tmp.name)
        local = root / "local"
        appdata = root / "appdata"
        for rel in [
            "Microsoft/Edge/User Data/Default/History",
            "Microsoft/Edge/User Data/Profile 3/History",
            "Microsoft/Edge/User Data/Guest Profile/History",
            "Microsoft/Edge/User Data/System Profile/History",
            "Google/Chrome/User Data/Profile 1/History",
            "BraveSoftware/Brave-Browser/User Data/Default/History",
        ]:
            p = local / rel
            p.parent.mkdir(parents=True, exist_ok=True)
            p.write_bytes(b"")
        ff = appdata / "Mozilla/Firefox/Profiles/abc.default/places.sqlite"
        ff.parent.mkdir(parents=True, exist_ok=True)
        ff.write_bytes(b"")
        with mock.patch.object(agent, "is_windows", return_value=True), \
                mock.patch.dict(os.environ, {"LOCALAPPDATA": str(local), "APPDATA": str(appdata)}, clear=False):
            keys = [k for k, _ in agent.browser_history_paths()]
        self.assertIn("edge:Default", keys)
        self.assertIn("edge:Profile 3", keys)
        self.assertIn("chrome:Profile 1", keys)
        self.assertIn("brave:Default", keys)
        self.assertIn("firefox:abc.default", keys)
        self.assertNotIn("edge:Guest Profile", keys)
        self.assertNotIn("edge:System Profile", keys)

    def test_collect_browser_history_chrome_reads_copy_filters_and_tracks_watermark(self):
        db = Path(self.tmp.name) / "History"
        con = sqlite3.connect(str(db))
        con.execute("CREATE TABLE urls (url TEXT, title TEXT, last_visit_time INTEGER)")
        now = datetime.datetime.now(datetime.timezone.utc)
        t_recent = int((now - datetime.timedelta(minutes=5) - agent.CHROME_EPOCH).total_seconds() * 1_000_000)
        t_old = int((now - datetime.timedelta(hours=3) - agent.CHROME_EPOCH).total_seconds() * 1_000_000)
        con.executemany(
            "INSERT INTO urls VALUES (?, ?, ?)",
            [
                ("https://www.example.com/a?token=secret#x", "Example A", t_recent),
                ("https://mail.google.com/mail/u/0", "Gmail", t_recent + 1),
                ("https://old.example.org/", "旧记录（首次运行窗口外）", t_old),
            ],
        )
        con.commit()
        con.close()
        state = {}
        with mock.patch.object(agent, "browser_history_paths", return_value=[("edge:Default", db)]):
            events = agent.collect_browser_history(state, exclude_domains=["blocked.test"])
            self.assertEqual(len(events), 1, "只采集首次运行最近 30 分钟且过滤敏感域名")
            ev = events[0]
            self.assertEqual(ev["type"], "browser")
            self.assertEqual(ev["source"], "desktop")
            self.assertEqual(ev["payload"]["domain"], "example.com")
            self.assertEqual(ev["payload"]["url"], "https://www.example.com/a")
            self.assertEqual(ev["payload"]["title"], "Example A")
            self.assertEqual(ev["payload"]["minutes"], 1)
            self.assertEqual(state["browser_last_visit"]["edge:Default"], t_recent + 1, "水位推进到查询到的最新记录（含被过滤的）")
            # 第二次轮询无新记录 → 不重复上报
            self.assertEqual(agent.collect_browser_history(state), [])
            # 新增一条访问后只上报新增
            con = sqlite3.connect(str(db))
            t_new = t_recent + 60_000_000
            con.execute("INSERT INTO urls VALUES (?, ?, ?)", ("https://docs.python.org/3/", "Python Docs", t_new))
            con.commit()
            con.close()
            again = agent.collect_browser_history(state, exclude_domains=["blocked.test"])
            self.assertEqual([e["payload"]["domain"] for e in again], ["docs.python.org"])
            self.assertEqual(state["browser_last_visit"]["edge:Default"], t_new)

    def test_collect_browser_history_firefox_reads_places_db(self):
        db = Path(self.tmp.name) / "places.sqlite"
        con = sqlite3.connect(str(db))
        con.execute("CREATE TABLE moz_places (id INTEGER PRIMARY KEY, url TEXT, title TEXT)")
        con.execute("CREATE TABLE moz_historyvisits (place_id INTEGER, visit_date INTEGER)")
        now_us = int(datetime.datetime.now(datetime.timezone.utc).timestamp() * 1_000_000)
        con.execute("INSERT INTO moz_places VALUES (1, 'https://developer.mozilla.org/docs?q=1', 'MDN')")
        con.execute("INSERT INTO moz_historyvisits VALUES (1, ?)", (now_us - 60_000_000,))
        con.commit()
        con.close()
        state = {}
        with mock.patch.object(agent, "browser_history_paths", return_value=[("firefox:test", db)]):
            events = agent.collect_browser_history(state)
        self.assertEqual(len(events), 1)
        self.assertEqual(events[0]["payload"]["domain"], "developer.mozilla.org")
        self.assertEqual(events[0]["payload"]["url"], "https://developer.mozilla.org/docs")
        self.assertIn("firefox:test", state["browser_last_visit"])


if __name__ == "__main__":
    unittest.main(verbosity=2)