#!/usr/bin/env python3
"""微信读书官方 Agent Gateway 适配器测试（本地 mock HTTP，不访问外网）。"""
from __future__ import annotations

import json
import os
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from datetime import datetime, time as dtime, timedelta
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from unittest import mock
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import pfc_hub  # noqa: E402


class WereadMockGateway:
    def __init__(self):
        self.calls = []
        self.today_minutes = 15
        gw = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def do_POST(self):
                length = int(self.headers.get("Content-Length") or 0)
                body = json.loads(self.rfile.read(length).decode("utf-8") or "{}")
                auth = self.headers.get("Authorization") or ""
                gw.calls.append({"path": self.path, "api_name": body.get("api_name"), "body": body, "auth": auth})
                if auth != "Bearer wrk-good-123456":
                    return self._send(401, {"errMsg": "invalid api key"})
                api = body.get("api_name")
                if api == "/user":
                    return self._send(200, {"userVid": "vid-1", "name": "南瓜"})
                if api == "/readdata/detail":
                    base = datetime.fromtimestamp(int(body.get("baseTime") or 0), tz=pfc_hub.local_tz()).date()
                    monday = base - timedelta(days=base.weekday())
                    now = datetime.now(pfc_hub.local_tz()).date()
                    buckets = {}
                    for i in range(7):
                        day = monday + timedelta(days=i)
                        seconds = 0
                        if day == now:
                            seconds = gw.today_minutes * 60
                        elif day == now - timedelta(days=1):
                            seconds = 30 * 60
                        elif day == now - timedelta(days=3):
                            seconds = 61
                        elif day == now - timedelta(days=4):
                            seconds = 20  # 不足 1 分钟，不应生成事件
                        if seconds:
                            ts = int(datetime.combine(day, dtime.min, tzinfo=pfc_hub.local_tz()).timestamp())
                            buckets[str(ts)] = seconds
                    total = (gw.today_minutes + 30 + 1 + 0) * 60
                    return self._send(200, {
                        "baseTime": int(datetime.combine(monday, dtime.min, tzinfo=pfc_hub.local_tz()).timestamp()),
                        "readTimes": buckets,
                        "totalReadTime": total,
                        "readDays": 3,
                    })
                return self._send(200, {"errCode": 1001, "errMsg": "unknown api"})

            def _send(self, status, obj):
                raw = json.dumps(obj, ensure_ascii=False).encode("utf-8")
                self.send_response(status)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(raw)))
                self.end_headers()
                self.wfile.write(raw)

        self.httpd = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.thread = threading.Thread(target=self.httpd.serve_forever, daemon=True)
        self.thread.start()
        self.url = f"http://127.0.0.1:{self.httpd.server_address[1]}/gateway"

    def stop(self):
        self.httpd.shutdown()
        self.httpd.server_close()


class WereadSourceTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.gateway = WereadMockGateway()
        cls.env = mock.patch.dict(os.environ, {"PFC_WEREAD_GATEWAY": cls.gateway.url, "PFC_WEREAD_SKILL_VERSION": "1.0.7"})
        cls.env.start()
        cls.tmp = tempfile.TemporaryDirectory()
        cls.httpd, cls.hub = pfc_hub.create_server("127.0.0.1", 0, cls.tmp.name, "test-secret", False)
        cls.base = f"http://127.0.0.1:{cls.httpd.server_address[1]}"
        cls.thread = threading.Thread(target=cls.httpd.serve_forever, daemon=True)
        cls.thread.start()
        status, body = cls.req("POST", "/api/v1/bootstrap", {"setup_secret": "test-secret"})
        assert status == 200, body
        cls.admin = body["admin_token"]

    @classmethod
    def tearDownClass(cls):
        cls.httpd.shutdown()
        cls.httpd.server_close()
        cls.gateway.stop()
        cls.env.stop()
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

    def test_01_key_test_sync_and_timeline(self):
        # 未配置 Key 时同步给出明确错误
        st, body = self.req("POST", "/api/v1/sources/weread/sync", {"days": 7}, self.admin)
        self.assertEqual(st, 400, body)
        self.assertEqual(body["error"]["code"], "weread_not_configured")

        secret = "wrk-good-123456"
        st, saved = self.req("PUT", "/api/v1/sources/weread/key", {"api_key": secret}, self.admin)
        self.assertEqual(st, 200, saved)
        self.assertTrue(saved["configured"])
        self.assertEqual(saved["masked"], "***3456")
        self.assertNotIn(secret, json.dumps(saved))

        st, tested = self.req("POST", "/api/v1/sources/weread/test", {}, self.admin)
        self.assertEqual(st, 200, tested)
        self.assertEqual(tested["status"], "ok")
        self.assertEqual(tested["adapter"], "weread")
        self.assertEqual(tested["nickname"], "南瓜")
        self.assertEqual(tested["week_read_minutes"], 46)
        self.assertEqual(tested["week_read_days"], 3)
        self.assertNotIn(secret, json.dumps(tested))
        # 官方 Agent Gateway 契约：POST + Bearer + api_name + skill_version
        call = next(c for c in self.gateway.calls if c["api_name"] == "/user")
        self.assertEqual(call["path"], "/gateway")
        self.assertEqual(call["auth"], f"Bearer {secret}")
        self.assertEqual(call["body"]["skill_version"], "1.0.7")
        detail_call = next(c for c in self.gateway.calls if c["api_name"] == "/readdata/detail")
        self.assertEqual(detail_call["body"]["mode"], "weekly")

        st, synced = self.req("POST", "/api/v1/sources/weread/sync", {"days": 7}, self.admin)
        self.assertEqual(st, 200, synced)
        self.assertEqual(synced["events"], 3)
        self.assertEqual(synced["days_read"], 3)
        self.assertEqual(synced["total_minutes"], 46)
        self.assertNotIn(secret, json.dumps(synced))

        today = datetime.now(pfc_hub.local_tz()).date()
        st_tl, tl = self.req("GET", f"/api/v1/timeline/{today.isoformat()}", token=self.admin)
        self.assertEqual(st_tl, 200)
        self.assertEqual(tl["summary"]["reading_minutes"], 15)
        reading_items = [it for it in tl["items"] if it["kind"] == "reading"]
        self.assertEqual(len(reading_items), 1)
        self.assertEqual(reading_items[0]["title"], "阅读 · 微信读书")
        self.assertIn("15 分钟", reading_items[0]["summary"])
        # 3 天前 61 秒 → 1 分钟；4 天前 20 秒未成事件
        day3 = (today - timedelta(days=3)).isoformat()
        st3, tl3 = self.req("GET", f"/api/v1/timeline/{day3}", token=self.admin)
        self.assertEqual(st3, 200)
        self.assertEqual(tl3["summary"]["reading_minutes"], 1)
        day4 = (today - timedelta(days=4)).isoformat()
        st4, tl4 = self.req("GET", f"/api/v1/timeline/{day4}", token=self.admin)
        self.assertEqual(st4, 200)
        self.assertEqual(tl4["summary"]["reading_minutes"], 0)

        st_src, sources = self.req("GET", "/api/v1/sources", token=self.admin)
        self.assertEqual(st_src, 200)
        info = sources["adapters"]["weread"]
        self.assertTrue(info["configured"])
        self.assertEqual(info["status"], "ok")
        self.assertEqual(info["masked"], "***3456")
        self.assertEqual(info["nickname"], "南瓜")
        self.assertIn("近 7 天", info["last_sync_detail"])
        self.assertNotIn(secret, json.dumps(sources))
        # 密钥文件权限 600
        key_file = Path(self.tmp.name) / "secrets" / "weread_key"
        self.assertEqual(key_file.read_text(encoding="utf-8"), secret)

        # 当天阅读分钟增加后再次同步：覆盖旧事件而非重复/保留旧值
        self.gateway.today_minutes = 22
        st, synced2 = self.req("POST", "/api/v1/sources/weread/sync", {"days": 7}, self.admin)
        self.assertEqual(st, 200, synced2)
        st_again, tl_again = self.req("GET", f"/api/v1/timeline/{today.isoformat()}", token=self.admin)
        self.assertEqual(st_again, 200)
        self.assertEqual(tl_again["summary"]["reading_minutes"], 22)
        reading_again = [it for it in tl_again["items"] if it["kind"] == "reading"]
        self.assertEqual(len(reading_again), 1)
        self.assertIn("22 分钟", reading_again[0]["summary"])
        with self.hub._connect() as conn:
            count = conn.execute("SELECT COUNT(*) FROM events WHERE source='weread'").fetchone()[0]
        self.assertEqual(count, 3)

    def test_02_bad_key_and_auth_failure(self):
        st, bad = self.req("PUT", "/api/v1/sources/weread/key", {"api_key": "wrk-bad-key-9999"}, self.admin)
        self.assertEqual(st, 200, bad)
        st, body = self.req("POST", "/api/v1/sources/weread/test", {}, self.admin)
        self.assertEqual(st, 401, body)
        self.assertEqual(body["error"]["code"], "weread_auth_failed")
        self.assertNotIn("wrk-bad-key-9999", json.dumps(body))
        st_src2, sources = self.req("GET", "/api/v1/sources", token=self.admin)
        self.assertEqual(st_src2, 200)
        self.assertEqual(sources["adapters"]["weread"]["status"], "stale")
        self.assertNotIn("wrk-bad-key-9999", json.dumps(sources))

    def test_03_scheduler_auto_sync(self):
        st, _ = self.req("PUT", "/api/v1/sources/weread/key", {"api_key": "wrk-good-123456"}, self.admin)
        self.assertEqual(st, 200)
        self.hub._weread_last_attempt = 0.0
        self.hub._weread_auth_failed = False
        self.hub._maybe_weread_sync()
        today = datetime.now(pfc_hub.local_tz()).date().isoformat()
        tl = self.hub.get_timeline(today)
        self.assertEqual(tl["summary"]["reading_minutes"], 22)
        sources = self.hub.get_source_adapters()
        self.assertEqual(sources["weread"]["status"], "ok")
        self.assertTrue(sources["weread"]["last_sync_at"])


if __name__ == "__main__":
    unittest.main()