#!/usr/bin/env python3
"""网页端数字分身快捷聊天测试：固定快捷输入、真实数据依据、无数据不编造。"""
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


class CompanionChatTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        cls.httpd, cls.hub = pfc_hub.create_server("127.0.0.1", 0, cls.tmp.name, "test-secret", False)
        cls.base = f"http://127.0.0.1:{cls.httpd.server_address[1]}"
        cls.thread = threading.Thread(target=cls.httpd.serve_forever, daemon=True)
        cls.thread.start()
        st, body = cls.req("POST", "/api/v1/bootstrap", {"setup_secret": "test-secret"})
        assert st == 200, body
        cls.admin = body["admin_token"]
        st, body = cls.req("PUT", "/api/v1/web/password", {"username": "Guoli", "password": "Pfc-Web-2026!"}, cls.admin)
        assert st == 200, body

    @classmethod
    def tearDownClass(cls):
        cls.httpd.shutdown()
        cls.httpd.server_close()
        cls.tmp.cleanup()

    @classmethod
    def req(cls, method, path, body=None, token=None):
        data = None if body is None else json.dumps(body).encode("utf-8")
        req = urllib.request.Request(cls.base + path, data=data, method=method)
        req.add_header("Content-Type", "application/json")
        if token:
            req.add_header("Authorization", f"Bearer {token}")
        try:
            with urllib.request.urlopen(req, timeout=10) as resp:
                return resp.status, json.loads(resp.read().decode("utf-8"))
        except urllib.error.HTTPError as err:
            return err.code, json.loads(err.read().decode("utf-8"))

    def _seed(self):
        tz = pfc_hub.local_tz()
        today = datetime.now(tz).date()
        day0 = today.isoformat()
        day1 = (today - timedelta(days=1)).isoformat()
        b0 = datetime.fromisoformat(day0 + "T00:00:00").astimezone(tz)
        b1 = datetime.fromisoformat(day1 + "T00:00:00").astimezone(tz)
        events = [
            {"event_id": "c-health-0", "type": "health", "ts": (b0 + timedelta(hours=7)).isoformat(),
             "source": "android", "payload": {"hours": 7.5, "steps": 5200}},
            {"event_id": "c-loc-0a", "type": "location", "ts": (b0 + timedelta(hours=8)).isoformat(),
             "end_ts": (b0 + timedelta(hours=8, minutes=45)).isoformat(), "source": "android",
             "payload": {"place": "家", "lat": 22.54, "lon": 114.05, "source_type": "android", "provider": "gps"}},
            {"event_id": "c-loc-0b", "type": "location", "ts": (b0 + timedelta(hours=9)).isoformat(),
             "end_ts": (b0 + timedelta(hours=12)).isoformat(), "source": "android",
             "payload": {"place": "公司", "lat": 22.55, "lon": 114.06, "source_type": "android", "provider": "gps"}},
            {"event_id": "c-win-0", "type": "window", "ts": (b0 + timedelta(hours=10)).isoformat(),
             "end_ts": (b0 + timedelta(hours=11)).isoformat(), "source": "desktop",
             "payload": {"app": "Obsidian", "title": "PFC 迭代", "minutes": 60}},
            {"event_id": "c-use-0", "type": "usage", "ts": (b0 + timedelta(hours=11, minutes=10)).isoformat(),
             "source": "android", "payload": {"app": "微信读书", "minutes": 25, "source_type": "android"}},
            {"event_id": "c-health-1", "type": "health", "ts": (b1 + timedelta(hours=7)).isoformat(),
             "source": "android", "payload": {"hours": 6.0, "steps": 3100}},
            {"event_id": "c-loc-1a", "type": "location", "ts": (b1 + timedelta(hours=8)).isoformat(),
             "end_ts": (b1 + timedelta(hours=10)).isoformat(), "source": "android",
             "payload": {"place": "家", "lat": 22.54, "lon": 114.05, "source_type": "android", "provider": "gps"}},
            {"event_id": "c-loc-1b", "type": "location", "ts": (b1 + timedelta(hours=15)).isoformat(),
             "end_ts": (b1 + timedelta(hours=17)).isoformat(), "source": "android",
             "payload": {"place": "深圳湾公园", "lat": 22.51, "lon": 113.95, "mode": "公交", "source_type": "android", "provider": "gps"}},
            {"event_id": "c-loc-1c", "type": "location", "ts": (b1 + timedelta(hours=17)).isoformat(),
             "end_ts": (b1 + timedelta(hours=17, minutes=30)).isoformat(), "source": "android",
             "payload": {"place": "深圳湾公园", "lat": 22.51, "lon": 113.95, "source_type": "android", "provider": "gps"}},
        ]
        st, res = self.req("POST", "/api/v1/ingest/batch", {"events": events}, self.admin)
        self.assertEqual(st, 200, res)
        self.assertEqual(res.get("accepted"), len(events), res)
        for day in (day0, day1):
            st, tl = self.req("GET", f"/api/v1/timeline/{day}", token=self.admin)
            self.assertEqual(st, 200, tl)

    def test_companion_choices_data_grounded_and_honest_fallback(self):
        # 未登录不可访问
        st, _ = self.req("GET", "/api/v1/web/companion")
        self.assertEqual(st, 401)
        st, _ = self.req("POST", "/api/v1/web/companion/chat", {"choice_id": "today"})
        self.assertEqual(st, 401)

        st, login = self.req("POST", "/api/v1/web/login", {"username": "guoli", "password": "Pfc-Web-2026!"})
        self.assertEqual(st, 200, login)
        token = login["token"]

        st, boot = self.req("GET", "/api/v1/web/companion", token=token)
        self.assertEqual(st, 200)
        self.assertEqual(boot["greeting"], "hi，我是Lucas的数字分身，来和我聊聊吧")
        self.assertEqual([c["id"] for c in boot["choices"]], ["today", "sleep", "busy", "where"])

        # 仅接受页面给出的快捷选项，自由文本/未知 choice 一律拒绝
        st, bad = self.req("POST", "/api/v1/web/companion/chat", {"choice_id": "free-chat", "message": "你好"}, token)
        self.assertEqual(st, 400)
        self.assertEqual(bad["error"]["code"], "invalid_choice")
        st, empty = self.req("POST", "/api/v1/web/companion/chat", {"message": "hi"}, token)
        self.assertEqual(st, 400)

        # 未有任何数据时明确说明不知道
        for choice in ("today", "sleep", "busy", "where"):
            st, body = self.req("POST", "/api/v1/web/companion/chat", {"choice_id": choice}, token)
            self.assertEqual(st, 200, body)
            self.assertGreaterEqual(body["grounded_days"], 0)
            self.assertRegex(body["reply"], r"还没有|暂时没法|暂时说不上来|暂时没|没法确定")
        st, body = self.req("POST", "/api/v1/web/companion/chat", {"choice_id": "today"}, token)
        self.assertIn("还没有记录到活动", body["reply"])
        st, body = self.req("POST", "/api/v1/web/companion/chat", {"choice_id": "sleep"}, token)
        self.assertIn("不想瞎猜", body["reply"])
        st, body = self.req("POST", "/api/v1/web/companion/chat", {"choice_id": "where"}, token)
        self.assertIn("不想乱猜", body["reply"])

        self._seed()
        st, today = self.req("POST", "/api/v1/web/companion/chat", {"choice_id": "today"}, token)
        self.assertEqual(st, 200, today)
        self.assertIn("从今天的记录看", today["reply"])
        self.assertRegex(today["reply"], r"停留|电脑|Obsidian|阅读|微信读书|通勤")
        self.assertEqual(today["choice_id"], "today")
        self.assertIn("generated_at", today)

        st, sleep = self.req("POST", "/api/v1/web/companion/chat", {"choice_id": "sleep"}, token)
        self.assertEqual(st, 200, sleep)
        self.assertIn("2 天记录到睡眠", sleep["reply"])
        self.assertIn("平均约 6 小时 45 分", sleep["reply"])
        self.assertIn("最近一次约 7 小时 30 分", sleep["reply"])
        self.assertIn("还算够用", sleep["reply"])

        st, busy = self.req("POST", "/api/v1/web/companion/chat", {"choice_id": "busy"}, token)
        self.assertEqual(st, 200, busy)
        self.assertIn("最近几天我这边记录到的是", busy["reply"])
        self.assertRegex(busy["reply"], r"停留|通勤|电脑|Obsidian|微信读书|阅读")

        st, where = self.req("POST", "/api/v1/web/companion/chat", {"choice_id": "where"}, token)
        self.assertEqual(st, 200, where)
        self.assertIn("深圳湾公园", where["reply"])
        self.assertIn("公司", where["reply"])
        self.assertNotIn("22.54", where["reply"])
        self.assertNotIn("114.05", where["reply"])
        self.assertIn("外出和通勤累计", where["reply"])

        # 网页会话仍保持只读：不能借聊天接口写数据
        st, _ = self.req("POST", "/api/v1/ingest/batch", {"events": []}, token)
        self.assertEqual(st, 403)
        st, _ = self.req("POST", "/api/v1/web/logout", {}, token)
        self.assertEqual(st, 200)
        st, _ = self.req("POST", "/api/v1/web/companion/chat", {"choice_id": "today"}, token)
        self.assertEqual(st, 401)


if __name__ == "__main__":
    unittest.main()