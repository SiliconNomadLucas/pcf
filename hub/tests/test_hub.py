#!/usr/bin/env python3
"""Hub API tests (stdlib unittest; no external deps)."""
from __future__ import annotations

import json
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from datetime import datetime, timedelta
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import pfc_hub  # noqa: E402


class HubApiTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        cls.httpd, cls.hub = pfc_hub.create_server("127.0.0.1", 0, cls.tmp.name, "test-secret", True)
        cls.port = cls.httpd.server_address[1]
        cls.base = f"http://127.0.0.1:{cls.port}"
        cls.thread = threading.Thread(target=cls.httpd.serve_forever, daemon=True)
        cls.thread.start()
        status, body = cls.req("POST", "/api/v1/bootstrap", {"setup_secret": "test-secret"})
        assert status == 200, body
        cls.admin = body["admin_token"]

    @classmethod
    def tearDownClass(cls):
        cls.httpd.shutdown()
        cls.httpd.server_close()
        cls.tmp.cleanup()

    @classmethod
    def req(cls, method: str, path: str, body=None, token: str | None = None):
        data = None if body is None else json.dumps(body).encode("utf-8")
        req = urllib.request.Request(cls.base + path, data=data, method=method)
        req.add_header("Content-Type", "application/json")
        if token:
            req.add_header("Authorization", f"Bearer {token}")
        try:
            with urllib.request.urlopen(req, timeout=5) as resp:
                return resp.status, json.loads(resp.read().decode("utf-8"))
        except urllib.error.HTTPError as err:
            return err.code, json.loads(err.read().decode("utf-8"))

    def test_01_health_and_auth(self):
        st, body = self.req("GET", "/api/v1/health")
        self.assertEqual(st, 200)
        self.assertTrue(body["bootstrapped"])
        st, body = self.req("POST", "/api/v1/bootstrap", {"setup_secret": "test-secret"})
        self.assertEqual(st, 409)
        self.assertEqual(body["error"]["code"], "already_bootstrapped")
        st, _ = self.req("GET", "/api/v1/timeline/2026-12-18")
        self.assertEqual(st, 401)
        st, body = self.req("GET", "/api/v1/demo/session")
        self.assertEqual(st, 200)
        self.assertEqual(body["admin_token"], self.admin)
        # Obsidian (origin app://obsidian.md) 带 Authorization 的 fetch 会先发 CORS 预检
        preflight = urllib.request.Request(self.base + "/api/v1/timeline/2026-12-18", method="OPTIONS")
        preflight.add_header("Origin", "app://obsidian.md")
        preflight.add_header("Access-Control-Request-Method", "GET")
        preflight.add_header("Access-Control-Request-Headers", "authorization")
        with urllib.request.urlopen(preflight, timeout=5) as resp:
            self.assertEqual(resp.status, 204)
            self.assertEqual(resp.headers.get("Access-Control-Allow-Origin"), "*")
            self.assertIn("Authorization", resp.headers.get("Access-Control-Allow-Headers", ""))
        with urllib.request.urlopen(urllib.request.Request(self.base + "/api/v1/health"), timeout=5) as resp:
            self.assertEqual(resp.headers.get("Access-Control-Allow-Origin"), "*")

    def test_02_pair_and_revoke(self):
        st, code_body = self.req("POST", "/api/v1/pair/codes", {}, self.admin)
        self.assertEqual(st, 200)
        code = code_body["code"]
        st, dev = self.req("POST", "/api/v1/pair/redeem", {"code": code, "device_name": "测试手机", "source": "android"})
        self.assertEqual(st, 200)
        self.assertTrue(dev["device_token"].startswith("pfc_dev_"))
        st, me = self.req("GET", "/api/v1/auth/me", token=dev["device_token"])
        self.assertEqual(me["auth"]["role"], "device")
        # code reuse fails
        st, _ = self.req("POST", "/api/v1/pair/redeem", {"code": code, "device_name": "重复"})
        self.assertEqual(st, 400)
        st, devices = self.req("GET", "/api/v1/devices", token=self.admin)
        self.assertEqual(len(devices["devices"]), 1)
        st, _ = self.req("DELETE", f"/api/v1/devices/{dev['device_id']}", token=self.admin)
        self.assertEqual(st, 200)
        st, _ = self.req("GET", "/api/v1/auth/me", token=dev["device_token"])
        self.assertEqual(st, 401)

    def test_03_ingest_redaction_timeline(self):
        day = "2026-12-17"
        base = datetime.fromisoformat(day + "T00:00:00").astimezone()
        events = [
            {"event_id": "health-1", "type": "health", "ts": (base + timedelta(hours=7)).isoformat(),
             "source": "android", "payload": {"hours": 7.0, "steps": 6200}},
            {"event_id": "loc-1", "type": "location", "ts": (base + timedelta(hours=8)).isoformat(),
             "end_ts": (base + timedelta(hours=8, minutes=45)).isoformat(), "source": "android",
             "payload": {"place": "家", "lat": 22.54, "lon": 114.05}},
            {"event_id": "loc-2", "type": "location", "ts": (base + timedelta(hours=8, minutes=45)).isoformat(),
             "end_ts": (base + timedelta(hours=9, minutes=20)).isoformat(), "source": "android",
             "payload": {"mode": "地铁", "place": "公司"}},
            {"event_id": "loc-3", "type": "location", "ts": (base + timedelta(hours=9, minutes=20)).isoformat(),
             "end_ts": (base + timedelta(hours=12)).isoformat(), "source": "android",
             "payload": {"place": "公司"}},
            {"event_id": "usage-1", "type": "usage", "ts": (base + timedelta(hours=9, minutes=30)).isoformat(),
             "source": "android", "payload": {"app": "微信读书", "minutes": 25, "source_type": "android"}},
            {"event_id": "win-1", "type": "window", "ts": (base + timedelta(hours=10)).isoformat(),
             "end_ts": (base + timedelta(hours=11)).isoformat(), "source": "desktop",
             "payload": {"app": "Obsidian", "title": "PFC 计划", "minutes": 60}},
            {"event_id": "browser-1", "type": "browser", "ts": (base + timedelta(hours=11)).isoformat(),
             "source": "desktop", "payload": {"url": "https://example.com/doc?token=secret", "title": "示例文章", "minutes": 5}},
            {"event_id": "voice-1", "type": "voice.segment", "ts": (base + timedelta(hours=13)).isoformat(),
             "end_ts": (base + timedelta(hours=13, minutes=4)).isoformat(), "source": "android",
             "payload": {"duration_sec": 240, "summary": "下午三点和设计评审，确认首页时间轴交互", "transcript": "下午三点和设计评审 13800138000"}},
            {"event_id": "noti-1", "type": "notification", "ts": (base + timedelta(hours=13, minutes=10)).isoformat(),
             "source": "android", "payload": {"app_group": "飞书", "body": "验证码 123456 请查看 https://foo.test/a?x=1"}},
            {"event_id": "task-1", "type": "task", "ts": (base + timedelta(hours=14)).isoformat(),
             "source": "plugin", "payload": {"task_id": "t1", "task_title": "写周报", "task_done": True}},
            {"event_id": "read-1", "type": "reading", "ts": (base + timedelta(hours=15)).isoformat(),
             "source": "android", "payload": {"title": "深度工作", "minutes_read": 25}},
            {"event_id": "work-1", "type": "workout", "ts": (base + timedelta(hours=18)).isoformat(),
             "end_ts": (base + timedelta(hours=18, minutes=30)).isoformat(), "source": "android",
             "payload": {"minutes_workout": 30}},
        ]
        st, res = self.req("POST", "/api/v1/ingest/batch", {"events": events, "device_id": "dev_x"}, self.admin)
        self.assertEqual(st, 200, res)
        self.assertEqual(res["accepted"], 12)
        st, res2 = self.req("POST", "/api/v1/ingest/batch", {"events": events[:2]}, self.admin)
        self.assertEqual(res2["duplicates"], 2)
        # audio rejected
        bad = [{"event_id": "voice-bad", "type": "voice.segment", "ts": base.isoformat(), "source": "android",
                "payload": {"audio_path": "/tmp/a.opus"}}]
        st, res3 = self.req("POST", "/api/v1/ingest/batch", {"events": bad}, self.admin)
        self.assertEqual(st, 400)
        st, tl = self.req("GET", f"/api/v1/timeline/{day}", token=self.admin)
        self.assertEqual(st, 200, tl)
        self.assertEqual(tl["refresh_interval_minutes"], 15)
        self.assertFalse(tl["stale"])
        s = tl["summary"]
        self.assertEqual(s["sleep_minutes"], 420)
        self.assertEqual(s["first_place"], "家")
        self.assertEqual(s["last_place"], "公司")
        self.assertIn("地铁", s["trip_modes"])
        self.assertEqual(s["voice_count"], 1)
        self.assertEqual(s["tasks_done"], 1)
        self.assertEqual(s["reading_minutes"], 25)
        self.assertEqual(s["pc_minutes"], 65)
        self.assertEqual(s["phone_minutes"], 25)
        kinds = {i["kind"] for i in tl["items"]}
        self.assertTrue({"stay", "trip", "voice", "task", "notification", "sleep", "reading", "workout", "window_focus", "browser_highlight"} <= kinds)
        # redaction
        blob = json.dumps(tl, ensure_ascii=False)
        self.assertNotIn("secret", blob)
        self.assertNotIn("13800138000", blob)
        self.assertNotIn("123456", blob)
        self.assertNotIn("22.54", blob)
        # snapshot / days
        st, snap = self.req("GET", f"/api/v1/snapshots/{day}", token=self.admin)
        self.assertEqual(st, 200)
        self.assertEqual(snap["summary"]["tasks_done"], 1)
        st, days = self.req("GET", "/api/v1/days?limit=10", token=self.admin)
        self.assertIn(day, [d["date"] for d in days["days"]])
        # brief evidence
        st, brief = self.req("POST", f"/api/v1/agent/brief/{day}", {}, token=self.admin)
        self.assertEqual(st, 200, brief)
        self.assertTrue(brief["no_auto_write"])
        self.assertTrue(brief["suggestions"])
        self.assertTrue(all("auto_apply" in x and not x["auto_apply"] for x in brief["suggestions"]))

    def test_04_gaps_when_missing(self):
        day = "2026-12-19"
        st, tl = self.req("GET", f"/api/v1/timeline/{day}", token=self.admin)
        self.assertEqual(st, 200)
        self.assertEqual(tl["items"], [])
        sources = {g["source"] for g in tl["gaps"]}
        self.assertTrue({"health", "location", "usage"} <= sources)

    def test_05_reminders_plan_backup(self):
        rem = {"window_start": "2026-12-18T00:00:00+08:00", "window_end": "2026-12-31T00:00:00+08:00",
               "items": [{"id": "t1:due", "task_id": "t1", "kind": "due", "at": "2026-12-18T18:00:00+08:00", "title": "写周报"}]}
        st, saved = self.req("PUT", "/api/v1/reminders", rem, self.admin)
        self.assertEqual(st, 200)
        st, got = self.req("GET", "/api/v1/reminders", token=self.admin)
        self.assertEqual(got["items"][0]["title"], "写周报")
        st, bad = self.req("PUT", "/api/v1/plan-context", {"items": [{"transcript": "secret"}]}, self.admin)
        self.assertEqual(st, 400)
        st, ok = self.req("PUT", "/api/v1/plan-context", {"date": "2026-12-18", "tasks": ["写周报"]}, self.admin)
        self.assertEqual(st, 200)
        st, cleared = self.req("DELETE", "/api/v1/plan-context", token=self.admin)
        self.assertEqual(st, 200)
        st, backup = self.req("POST", "/api/v1/backup", {}, self.admin)
        self.assertEqual(st, 200)
        self.assertTrue(Path(backup["backup"]).exists())


if __name__ == "__main__":
    unittest.main(verbosity=2)