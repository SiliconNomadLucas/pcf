#!/usr/bin/env python3
"""Hub API tests (stdlib unittest; no external deps)."""
from __future__ import annotations

import json
import os
import sqlite3
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
import zipfile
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

    def test_03b_map_trace(self):
        day = "2026-12-16"
        base = datetime.fromisoformat(day + "T00:00:00").astimezone()
        events = [
            {"event_id": "map-1", "type": "location", "ts": (base + timedelta(hours=8)).isoformat(),
             "end_ts": (base + timedelta(hours=8, minutes=30)).isoformat(), "source": "android",
             "payload": {"place": "家", "lat": 22.54000, "lon": 114.05000}},
            {"event_id": "map-2", "type": "location", "ts": (base + timedelta(hours=9)).isoformat(),
             "end_ts": (base + timedelta(hours=9, minutes=30)).isoformat(), "source": "android",
             "payload": {"place": "公司", "lat": 22.55000, "lon": 114.06000}},
            {"event_id": "map-3", "type": "location", "ts": (base + timedelta(hours=10)).isoformat(),
             "source": "android", "payload": {"place": "无坐标"}},
        ]
        st, res = self.req("POST", "/api/v1/ingest/batch", {"events": events}, self.admin)
        self.assertEqual(st, 200, res)
        st, trace = self.req("GET", f"/api/v1/map/{day}", token=self.admin)
        self.assertEqual(st, 200, trace)
        self.assertEqual(len(trace["points"]), 2)
        self.assertEqual(trace["points"][0]["place"], "家")
        self.assertGreater(trace["stats"]["distance_m"], 1000)
        self.assertLess(trace["stats"]["distance_m"], 3000)
        st, _ = self.req("GET", f"/api/v1/map/{day}")
        self.assertEqual(st, 401)

    def test_03c_location_phone_gps_only(self):
        day = "2026-12-15"
        base = datetime.fromisoformat(day + "T00:00:00").astimezone()
        events = [
            {"event_id": "phone-gps-1", "type": "location", "ts": (base + timedelta(hours=8)).isoformat(),
             "end_ts": (base + timedelta(hours=8, minutes=20)).isoformat(), "source": "android",
             "payload": {"place": "深圳·家", "lat": 22.54, "lon": 114.05, "source_type": "android", "provider": "gps"}},
            {"event_id": "desktop-loc-1", "type": "location", "ts": (base + timedelta(hours=9)).isoformat(),
             "source": "desktop", "payload": {"place": "Ukiah", "lat": 39.23725, "lon": -123.15003, "source_type": "desktop"}},
            {"event_id": "emu-loc-1", "type": "location", "ts": (base + timedelta(hours=10)).isoformat(),
             "source": "android", "payload": {"place": "Ukiah", "lat": 39.23725, "lon": -123.15003, "source_type": "android", "provider": "gps", "emulator": True}},
            {"event_id": "net-loc-1", "type": "location", "ts": (base + timedelta(hours=11)).isoformat(),
             "source": "android", "payload": {"place": "Ukiah", "lat": 39.23725, "lon": -123.15003, "source_type": "android", "provider": "network"}},
        ]
        st, res = self.req("POST", "/api/v1/ingest/batch", {"events": events}, self.admin)
        self.assertEqual(st, 200, res)
        self.assertEqual(res["accepted"], 1, res)
        self.assertEqual(res["ignored"], 3, res)
        # 桌面设备令牌即使伪造 source=android 也不能写入轨迹点
        st, code_body = self.req("POST", "/api/v1/pair/codes", {}, self.admin)
        st, dev = self.req("POST", "/api/v1/pair/redeem", {"code": code_body["code"], "device_name": "PC 测试", "source": "desktop"})
        forged = [{"event_id": "desktop-token-loc", "type": "location", "ts": (base + timedelta(hours=12)).isoformat(),
                   "source": "android", "payload": {"place": "Ukiah", "lat": 39.2, "lon": -123.1, "source_type": "android", "provider": "gps"}}]
        st, res2 = self.req("POST", "/api/v1/ingest/batch", {"events": forged}, token=dev["device_token"])
        self.assertEqual(st, 200, res2)
        self.assertEqual(res2["accepted"], 0)
        self.assertEqual(res2["ignored"], 1)
        st, trace = self.req("GET", f"/api/v1/map/{day}", token=self.admin)
        self.assertEqual(st, 200)
        self.assertEqual([p["place"] for p in trace["points"]], ["深圳·家"])
        st, tl = self.req("GET", f"/api/v1/timeline/{day}?refresh=1", token=self.admin)
        self.assertEqual(st, 200)
        self.assertEqual(tl["summary"]["first_place"], "深圳·家")
        self.assertNotIn("Ukiah", json.dumps(tl, ensure_ascii=False))

    def test_04_gaps_when_missing(self):
        day = "2026-12-19"
        st, tl = self.req("GET", f"/api/v1/timeline/{day}", token=self.admin)
        self.assertEqual(st, 200)
        self.assertEqual(tl["items"], [])
        sources = {g["source"] for g in tl["gaps"]}
        self.assertTrue({"health", "location", "usage"} <= sources)

    def test_05_reminders_plan_backup(self):
        st, code_body = self.req("POST", "/api/v1/pair/codes", {}, self.admin)
        self.assertEqual(st, 200)
        st, dev = self.req("POST", "/api/v1/pair/redeem", {"code": code_body["code"], "device_name": "Obsidian", "source": "obsidian"})
        self.assertEqual(st, 200)
        device_token = dev["device_token"]
        rem = {"window_start": "2026-12-18T00:00:00+08:00", "window_end": "2026-12-31T00:00:00+08:00",
               "items": [{"id": "pfc_4928c786-0619-45d5-8680-dc1e8904c82b:due", "task_id": "pfc_4928c786-0619-45d5-8680-dc1e8904c82b",
                          "kind": "due", "at": "2026-12-18T18:00:00+08:00", "title": "写周报 13800138000"}]}
        # 插件使用设备令牌推送提醒与计划摘要
        st, saved = self.req("PUT", "/api/v1/reminders", rem, device_token)
        self.assertEqual(st, 200, saved)
        st, got = self.req("GET", "/api/v1/reminders", token=device_token)
        self.assertEqual(got["items"][0]["title"], "写周报 [已脱敏]")
        # 结构化 ID 与 ISO 时间必须原样保留（不能被验证码脱敏规则误伤）
        self.assertEqual(got["items"][0]["task_id"], "pfc_4928c786-0619-45d5-8680-dc1e8904c82b")
        self.assertEqual(got["items"][0]["id"], "pfc_4928c786-0619-45d5-8680-dc1e8904c82b:due")
        self.assertEqual(got["items"][0]["at"], "2026-12-18T18:00:00+08:00")
        self.assertEqual(got["window_start"], "2026-12-18T00:00:00+08:00")
        st, bad = self.req("PUT", "/api/v1/plan-context", {"items": [{"transcript": "secret"}]}, device_token)
        self.assertEqual(st, 400)
        plan = {
            "generated_at": "2026-12-18T10:00:00+08:00", "source": "obsidian-plugin",
            "summary": {"open": 1, "today": 1},
            "tasks": [{"id": "t1", "title": "写周报", "due": "2026-12-18"}],
            "projects": ["工作"], "tags": ["urgent"],
        }
        st, ok = self.req("PUT", "/api/v1/plan-context", plan, device_token)
        self.assertEqual(st, 200, ok)
        st, ctx = self.req("GET", "/api/v1/plan-context", token=device_token)
        self.assertEqual(st, 200)
        self.assertEqual(ctx["plan_context"]["tasks"][0]["title"], "写周报")
        st, cleared = self.req("DELETE", "/api/v1/plan-context", token=self.admin)
        self.assertEqual(st, 200)
        # 设备令牌不允许清除/管理设备
        st, denied = self.req("DELETE", "/api/v1/plan-context", token=device_token)
        self.assertEqual(st, 403)
        st, backup = self.req("POST", "/api/v1/backup", {}, self.admin)
        self.assertEqual(st, 200)
        self.assertTrue(Path(backup["backup"]).exists())
        st, _ = self.req("DELETE", f"/api/v1/devices/{dev['device_id']}", token=self.admin)
        self.assertEqual(st, 200)

    def test_06_retention_and_rate_limit(self):
        old_day = (datetime.now().astimezone() - timedelta(days=120)).date().isoformat()
        old_ts = old_day + "T10:00:00+08:00"
        events = [{"event_id": "old-1", "type": "task", "ts": old_ts, "source": "script",
                   "payload": {"task_id": "old", "task_title": "旧事件", "task_done": True}}]
        st, res = self.req("POST", "/api/v1/ingest/batch", {"events": events}, self.admin)
        self.assertEqual(st, 200, res)
        st, _ = self.req("GET", f"/api/v1/timeline/{old_day}", token=self.admin)
        self.assertEqual(st, 200)
        with self.hub._connect() as conn:
            self.assertEqual(conn.execute("SELECT COUNT(*) c FROM events WHERE day=?", (old_day,)).fetchone()["c"], 1)
        st, pruned = self.req("POST", "/api/v1/admin/prune", {"days": 90}, self.admin)
        self.assertEqual(st, 200, pruned)
        self.assertGreaterEqual(pruned["removed"]["events"], 1)
        self.assertGreaterEqual(pruned["removed"]["timeline_days"], 1)
        with self.hub._connect() as conn:
            self.assertEqual(conn.execute("SELECT COUNT(*) c FROM events WHERE day=?", (old_day,)).fetchone()["c"], 0)
        self.assertFalse((Path(self.tmp.name) / "files" / "timeline" / f"{old_day}.json").exists())
        # 内存速率桶：同一 key 第 3 次在窗口内触发 429
        self.hub.check_rate("unit-rate-key", 2)
        self.hub.check_rate("unit-rate-key", 2)
        with self.assertRaises(pfc_hub.HttpError) as ctx:
            self.hub.check_rate("unit-rate-key", 2)
        self.assertEqual(ctx.exception.status, 429)
        self.assertEqual(ctx.exception.code, "rate_limited")
        st, health = self.req("GET", "/api/v1/health")
        self.assertEqual(health["retention_days"], 90)

    def test_07_source_adapter_flows(self):
        # 未授权不可发起
        st, _ = self.req("POST", "/api/v1/sources/xiaomi/login/start", {})
        self.assertEqual(st, 401)
        # 小米登录 demo：start → pending → confirm → success → sources 可见
        st, started = self.req("POST", "/api/v1/sources/xiaomi/login/start", {}, self.admin)
        self.assertEqual(st, 200, started)
        self.assertEqual(started["status"], "pending")
        self.assertEqual(started["adapter"], "demo")
        login_id = started["login_id"]
        self.assertIn("pfc-demo://xiaomi-login/", started["qr_text"])
        st, status = self.req("GET", f"/api/v1/sources/xiaomi/login/status?login_id={login_id}", token=self.admin)
        self.assertEqual(st, 200)
        self.assertEqual(status["status"], "pending")
        st, confirmed = self.req("POST", "/api/v1/sources/xiaomi/login/confirm", {"login_id": login_id}, self.admin)
        self.assertEqual(st, 200, confirmed)
        self.assertEqual(confirmed["status"], "success")
        st, status2 = self.req("GET", f"/api/v1/sources/xiaomi/login/status?login_id={login_id}", token=self.admin)
        self.assertEqual(status2["status"], "success")
        # 错误 login_id 404
        st, _ = self.req("GET", "/api/v1/sources/xiaomi/login/status?login_id=nope", token=self.admin)
        self.assertEqual(st, 404)
        # WeRead Key：格式校验；Key 只进不出（响应与 GET sources 都不回显完整 Key）
        st, bad = self.req("PUT", "/api/v1/sources/weread/key", {"api_key": "bad key with spaces"}, self.admin)
        self.assertEqual(st, 400)
        secret_key = "wr_secret_key_1234567890"
        st, saved = self.req("PUT", "/api/v1/sources/weread/key", {"api_key": secret_key}, self.admin)
        self.assertEqual(st, 200, saved)
        self.assertTrue(saved["configured"])
        self.assertEqual(saved["masked"], "***7890")
        self.assertNotIn(secret_key, json.dumps(saved))
        st, tested = self.req("POST", "/api/v1/sources/weread/test", {}, self.admin)
        self.assertEqual(st, 200, tested)
        self.assertEqual(tested["status"], "ok")
        st, sources = self.req("GET", "/api/v1/sources", token=self.admin)
        self.assertEqual(st, 200)
        self.assertNotIn(secret_key, json.dumps(sources))
        self.assertTrue(sources["adapters"]["xiaomi"]["configured"])
        self.assertTrue(sources["adapters"]["weread"]["configured"])
        # 设备可填写 Key（插件/手机配置入口），但错误 token 仍拒绝
        st, _ = self.req("PUT", "/api/v1/sources/weread/key", {"api_key": secret_key})
        self.assertEqual(st, 401)
        # 密钥文件权限尽量为 600
        key_file = Path(self.tmp.name) / "secrets" / "weread_key"
        self.assertTrue(key_file.exists())
        self.assertEqual(key_file.read_text(encoding="utf-8"), secret_key)

    def test_08_rotate_admin_token(self):
        old = self.admin
        st, _ = self.req("POST", "/api/v1/admin/rotate", {})
        self.assertEqual(st, 401)
        st, rotated = self.req("POST", "/api/v1/admin/rotate", {}, old)
        self.assertEqual(st, 200, rotated)
        new_token = rotated["admin_token"]
        self.assertTrue(new_token.startswith("pfc_admin_"))
        self.assertNotEqual(new_token, old)
        st, _ = self.req("GET", "/api/v1/devices", token=old)
        self.assertEqual(st, 401, "旧 admin token 立即失效")
        st, devices = self.req("GET", "/api/v1/devices", token=new_token)
        self.assertEqual(st, 200)
        self.assertTrue(devices["devices"] is not None)
        type(self).admin = new_token
        st, audit = self.req("GET", "/api/v1/audit", token=new_token)
        self.assertEqual(st, 200)
        self.assertTrue(any(a.get("action") == "admin.rotate" for a in audit["audit"]))

    def test_09_mobile_pwa_auto_refresh_and_contract(self):
        with urllib.request.urlopen(self.base + "/m", timeout=5) as resp:
            html = resp.read().decode("utf-8")
        self.assertIn("scheduleAutoRefresh", html)
        self.assertIn("visibilitychange", html)
        self.assertIn("pfc_mobile_tl_cache_v1", html)
        self.assertIn("离线缓存", html)
        self.assertIn("document.visibilityState", html)
        root = Path(__file__).resolve().parents[2]
        openapi = (root / "contracts" / "v0" / "openapi.yaml").read_text(encoding="utf-8")
        for path in ("/api/v1/sources:", "/api/v1/sources/xiaomi/login/start:", "/api/v1/sources/weread/key:",
                     "/api/v1/sources/weread/test:", "/api/v1/sources/weread/sync:",
                     "/api/v1/admin/rotate:", "/api/v1/admin/prune:"):
            self.assertIn(path, openapi)

    def test_10_web_assets_support_reverse_proxy_subpath(self):
        root = Path(__file__).resolve().parents[1] / "web"
        app_js = (root / "app.js").read_text(encoding="utf-8")
        mobile = (root / "mobile.html").read_text(encoding="utf-8")
        index = (root / "index.html").read_text(encoding="utf-8")
        # 相对路径才能同时支持根部署与 /pfc/ 子路径反代
        self.assertNotIn("'/api/v1", app_js)
        self.assertNotIn("`/api/v1", app_js)
        self.assertNotIn("'/api/v1", mobile)
        self.assertNotIn("`/api/v1", mobile)
        self.assertIn("api/v1/health", app_js)
        self.assertIn("api/v1/web/auth", mobile)
        self.assertIn("api/v1/timeline/", mobile)
        self.assertIn("resolveDigest", mobile)
        self.assertNotIn("privacy: false", mobile)
        self.assertIn('href="./styles.css"', index)
        self.assertIn('href="./map.css"', index)
        self.assertIn('src="./map.js"', index)
        self.assertIn('src="./app.js"', index)
        self.assertNotIn('src="/app.js"', index)
        self.assertIn('href="./map.css"', mobile)
        self.assertIn('src="./map.js"', mobile)
        self.assertIn("api/v1/map/", app_js)
        self.assertIn("api/v1/map/", mobile)
        self.assertIn("PfcTraceMap.render", app_js)
        map_js = (root / "map.js").read_text(encoding="utf-8")
        self.assertIn("World_Light_Gray_Base", map_js)
        self.assertIn("fitViewport", map_js)
        for path in ("/map.js", "/map.css"):
            with urllib.request.urlopen(self.base + path, timeout=5) as resp:
                self.assertEqual(resp.status, 200)
                self.assertIn("javascript" if path.endswith(".js") else "text/css", resp.headers.get("Content-Type", ""))

    def test_11_backup_restore_and_retention(self):
        st, backup = self.req("POST", "/api/v1/backup", {}, self.admin)
        self.assertEqual(st, 200, backup)
        zip_path = Path(backup["backup"])
        self.assertTrue(zip_path.exists())
        with zipfile.ZipFile(zip_path) as zf:
            names = zf.namelist()
            self.assertIn("data/pfc.sqlite", names)
            restored_dir = Path(tempfile.mkdtemp(prefix="pfc-restore-"))
            zf.extractall(restored_dir)
        try:
            restored = pfc_hub.PfcHub(restored_dir / "data", setup_secret="test-secret", demo_mode=False)
            self.assertTrue(restored.health()["bootstrapped"])
            tl = restored.get_timeline("2026-12-17")
            self.assertEqual(tl["summary"]["sleep_minutes"], 420)
            self.assertEqual(tl["summary"]["tasks_done"], 1)
        finally:
            import shutil
            shutil.rmtree(restored_dir, ignore_errors=True)
        # 备份保留上限：超过 keep 的旧备份自动清理
        old_keep = self.hub.backup_keep
        try:
            self.hub.backup_keep = 2
            for i in range(3):
                dummy = self.hub.backups_dir / f"pfc-backup-20200101-00000{i}.zip"
                dummy.write_bytes(b"old")
                old_ts = datetime(2020, 1, 1).timestamp()
                os.utime(dummy, (old_ts, old_ts))
            st, _ = self.req("POST", "/api/v1/backup", {}, self.admin)
            self.assertEqual(st, 200)
            kept = sorted(self.hub.backups_dir.glob("pfc-backup-*.zip"))
            self.assertLessEqual(len(kept), 2)
            self.assertFalse(any(p.name.startswith("pfc-backup-20200101") for p in kept))
        finally:
            self.hub.backup_keep = old_keep

    def test_12_device_cannot_spoof_device_id(self):
        st, code_body = self.req("POST", "/api/v1/pair/codes", {}, self.admin)
        self.assertEqual(st, 200)
        st, dev = self.req("POST", "/api/v1/pair/redeem", {
            "code": code_body["code"], "device_name": "绑定校验", "source": "android"})
        self.assertEqual(st, 200)
        now = datetime.now().astimezone().isoformat(timespec="seconds")
        event = {"event_id": "spoof-check-1", "type": "task", "ts": now, "source": "android",
                 "payload": {"task_id": "t", "task_title": "设备绑定校验", "task_done": True}}
        st, res = self.req("POST", "/api/v1/ingest/batch",
                           {"events": [event], "device_id": "dev_spoofed_other"}, dev["device_token"])
        self.assertEqual(st, 200, res)
        with self.hub._connect() as conn:
            row = conn.execute("SELECT device_id FROM events WHERE event_id=?", ("spoof-check-1",)).fetchone()
        self.assertEqual(row["device_id"], dev["device_id"])
        st, _ = self.req("DELETE", f"/api/v1/devices/{dev['device_id']}", token=self.admin)
        self.assertEqual(st, 200)

    def test_13_device_status_online_semantics(self):
        created = []
        for name, source in (("在线手机", "android"), ("在线电脑", "desktop"), ("在线插件", "obsidian")):
            st, code = self.req("POST", "/api/v1/pair/codes", {}, self.admin)
            self.assertEqual(st, 200)
            st, dev = self.req("POST", "/api/v1/pair/redeem",
                               {"code": code["code"], "device_name": name, "source": source})
            self.assertEqual(st, 200, dev)
            created.append(dev)
        try:
            phone, desktop, plugin = created
            # First status call authenticates desktop and records its last_seen.
            st, status = self.req("GET", "/api/v1/status", token=desktop["device_token"])
            self.assertEqual(st, 200, status)
            self.assertEqual(status["server"]["status"], "online")
            self.assertEqual(status["viewer"]["device_id"], desktop["device_id"])
            by_id = {d["id"]: d for d in status["devices"]}
            self.assertEqual(by_id[desktop["device_id"]]["category"], "computer")
            self.assertTrue(by_id[desktop["device_id"]]["online"])
            self.assertTrue(by_id[desktop["device_id"]]["is_current"])
            self.assertEqual(by_id[phone["device_id"]]["category"], "phone")
            self.assertEqual(by_id[phone["device_id"]]["activity"], "offline")
            self.assertEqual(by_id[plugin["device_id"]]["category"], "plugin")
            self.assertNotIn("token_hash", json.dumps(status))
            # Phone heartbeat -> online for other viewers.
            self.req("GET", "/api/v1/auth/me", token=phone["device_token"])
            st, status = self.req("GET", "/api/v1/status", token=plugin["device_token"])
            by_id = {d["id"]: d for d in status["devices"]}
            self.assertTrue(by_id[phone["device_id"]]["online"])
            self.assertTrue(by_id[plugin["device_id"]]["is_current"])
            # Recent and stale transitions.
            with self.hub._connect() as conn:
                old = (datetime.now().astimezone() - timedelta(minutes=10)).isoformat(timespec="seconds")
                conn.execute("UPDATE devices SET last_seen_at=? WHERE id=?", (old, phone["device_id"]))
            st, status = self.req("GET", "/api/v1/status", token=desktop["device_token"])
            by_id = {d["id"]: d for d in status["devices"]}
            self.assertEqual(by_id[phone["device_id"]]["activity"], "recent")
            self.assertFalse(by_id[phone["device_id"]]["online"])
            with self.hub._connect() as conn:
                old = (datetime.now().astimezone() - timedelta(hours=2)).isoformat(timespec="seconds")
                conn.execute("UPDATE devices SET last_seen_at=? WHERE id=?", (old, phone["device_id"]))
            st, status = self.req("GET", "/api/v1/status", token=self.admin)
            by_id = {d["id"]: d for d in status["devices"]}
            self.assertEqual(by_id[phone["device_id"]]["activity"], "offline")
            self.assertEqual(status["viewer"]["role"], "admin")
            # Revoked devices disappear.
            self.req("DELETE", f"/api/v1/devices/{plugin['device_id']}", token=self.admin)
            st, status = self.req("GET", "/api/v1/status", token=self.admin)
            self.assertNotIn(plugin["device_id"], [d["id"] for d in status["devices"]])
        finally:
            for dev in created:
                self.req("DELETE", f"/api/v1/devices/{dev['device_id']}", token=self.admin)

    def test_14_timeline_aggregation_merges_sampler_noise(self):
        day = "2026-12-16"
        base = datetime.fromisoformat(day + "T00:00:00").astimezone()
        events = []
        # 3 consecutive 1-minute desktop window samples of the same app -> one session.
        for minute in range(3):
            events.append({
                "event_id": f"agg-win-{minute}", "type": "window",
                "ts": (base + timedelta(hours=10, minutes=minute)).isoformat(),
                "end_ts": (base + timedelta(hours=10, minutes=minute + 1)).isoformat(),
                "source": "desktop",
                "payload": {"app": "Obsidian", "title": "PFC" if minute < 2 else "周报", "minutes": 1},
            })
        # Two overlapping 15-minute Android usage windows of the same app -> one merged row, 2 active min.
        for idx, start_min in enumerate((0, 5)):
            events.append({
                "event_id": f"agg-phone-{idx}", "type": "usage",
                "ts": (base + timedelta(hours=9, minutes=start_min)).isoformat(),
                "end_ts": (base + timedelta(hours=9, minutes=start_min + 15)).isoformat(),
                "source": "android",
                "payload": {"app": "Settings", "minutes": 1, "source_type": "android"},
            })
        # Two notifications within 10 minutes from the same group -> one summary item.
        for idx, minute in enumerate((10, 12)):
            events.append({
                "event_id": f"agg-noti-{idx}", "type": "notification",
                "ts": (base + timedelta(hours=13, minutes=minute)).isoformat(),
                "source": "android", "payload": {"app_group": "飞书", "body": f"提醒 {idx + 1}"},
            })
        st, res = self.req("POST", "/api/v1/ingest/batch", {"events": events, "device_id": "dev_agg"}, self.admin)
        self.assertEqual(st, 200, res)
        st, tl = self.req("GET", f"/api/v1/timeline/{day}", token=self.admin)
        self.assertEqual(st, 200, tl)
        self.assertEqual(tl["summary"]["aggregation_version"], pfc_hub.TIMELINE_AGG_VERSION)
        self.assertTrue(tl["summary"]["headline"])
        self.assertTrue(any(row["label"] == "电脑" for row in tl["summary"]["overview"]))
        digest = tl["summary"].get("digest")
        self.assertIsInstance(digest, dict, "summary 应带当日摘要 digest")
        self.assertEqual(digest.get("version"), 2)
        self.assertEqual(digest.get("headline"), tl["summary"]["headline"])
        self.assertTrue(digest.get("headline"))
        self.assertTrue(digest.get("brief"))
        self.assertIsInstance(digest.get("activities"), list)
        self.assertTrue(any(a.get("title") for a in digest["activities"]))
        self.assertIsInstance(digest.get("states"), list)
        self.assertTrue(any(s.get("label") in {"主要状态", "末次状态"} for s in digest["states"]), digest["states"])
        self.assertTrue(any(b.get("period") == "上午" and b.get("text") for b in digest["blocks"]), digest["blocks"])
        self.assertTrue(all(isinstance(b.get("range"), str) for b in digest["blocks"]), digest["blocks"])
        self.assertIsInstance(digest.get("inferences"), list)
        self.assertTrue(digest["inferences"])
        self.assertIsInstance(digest.get("context"), list)
        self.assertIsInstance(digest.get("patterns"), list)
        self.assertTrue(digest["patterns"])
        win = [i for i in tl["items"] if i["kind"] == "window_focus" and i["title"] == "电脑 · Obsidian"]
        self.assertEqual(len(win), 1, tl["items"])
        self.assertEqual(win[0]["occurrences"], 3)
        self.assertEqual(win[0]["duration_minutes"], 3)
        self.assertEqual(win[0]["start"][11:16], "10:00")
        self.assertEqual(win[0]["end"][11:16], "10:03")
        self.assertIn("窗口", win[0]["summary"])
        phone = [i for i in tl["items"] if i["kind"] == "window_focus" and i["title"] == "手机 · Settings"]
        self.assertEqual(len(phone), 1, tl["items"])
        self.assertEqual(phone[0]["occurrences"], 2)
        self.assertEqual(phone[0]["duration_minutes"], 2)
        noti = [i for i in tl["items"] if i["kind"] == "notification"]
        self.assertEqual(len(noti), 1)
        self.assertEqual(noti[0]["occurrences"], 2)
        self.assertIn("2 条", noti[0]["title"])
        self.assertIn("提醒 1", noti[0]["summary"])


    def test_23_agent_context_and_proposal_inbox(self):
            """Agent 接入闭环：上下文白名单、提案校验/幂等/过期/上限/决策、规则 day-plan、审计与重置清理。"""
            with self.hub._connect() as conn:
                conn.execute("DELETE FROM agent_proposals")
            st, _ = self.req("GET", "/api/v1/agent/context")
            self.assertEqual(st, 401)
            st, _ = self.req("GET", "/api/v1/agent/proposals")
            self.assertEqual(st, 401)
            st, code_body = self.req("POST", "/api/v1/pair/codes", {}, self.admin)
            st, agent_dev = self.req("POST", "/api/v1/pair/redeem", {
                "code": code_body["code"], "device_name": "测试 Agent", "source": "agent"})
            self.assertEqual(st, 200, agent_dev)
            agent = agent_dev["device_token"]
            st, code_body = self.req("POST", "/api/v1/pair/codes", {}, self.admin)
            self.assertEqual(st, 200, code_body)
            st, obs_dev = self.req("POST", "/api/v1/pair/redeem", {
                "code": code_body["code"], "device_name": "测试 Obsidian", "source": "obsidian"})
            self.assertEqual(st, 200, obs_dev)
            obs = obs_dev["device_token"]

            today = datetime.now().date()
            day = (today - timedelta(days=1)).isoformat()
            overdue_due = (today - timedelta(days=2)).isoformat()

            # 0) Agent 令牌最小权限：只能访问 Agent 白名单接口，不能读取原始数据/写非 Agent 接口
            st, me = self.req("GET", "/api/v1/auth/me", token=agent)
            self.assertEqual(st, 200, me)
            self.assertEqual(me["auth"]["source"], "agent")
            for method, path, payload in (
                ("GET", f"/api/v1/timeline/{day}", None),
                ("GET", f"/api/v1/map/{day}", None),
                ("GET", f"/api/v1/reminders", None),
                ("GET", "/api/v1/plan-context", None),
                ("GET", "/api/v1/profile-context", None),
                ("PUT", "/api/v1/profile-context", {"documents": []}),
                ("GET", "/api/v1/status", None),
                ("GET", "/api/v1/devices", None),
                ("GET", "/api/v1/audit", None),
                ("PUT", "/api/v1/plan-context", {"summary": {}, "tasks": []}),
                ("POST", "/api/v1/ingest/batch", {"events": []}),
            ):
                st, err = self.req(method, path, payload, agent)
                self.assertEqual(st, 403, f"{method} {path} -> {st} {err}")
                self.assertEqual(err["error"]["code"], "agent_scope_limited", f"{method} {path}")
            base = datetime(today.year, today.month, today.day, 0, 5) - timedelta(days=1)
            events = [
                {"event_id": "agent-health-1", "type": "health", "ts": (base + timedelta(minutes=1)).isoformat(),
                 "source": "android", "payload": {"hours": 5.5, "steps": 1200}},
                {"event_id": "agent-loc-1", "type": "location", "ts": (base + timedelta(minutes=10)).isoformat(),
                 "end_ts": (base + timedelta(minutes=40)).isoformat(), "source": "android",
                 "payload": {"place": "家", "lat": 22.54321, "lon": 114.05787}},
                {"event_id": "agent-voice-1", "type": "voice.segment", "ts": (base + timedelta(minutes=20)).isoformat(),
                 "end_ts": (base + timedelta(minutes=22)).isoformat(), "source": "android",
                 "payload": {"duration_sec": 120, "summary": "秘密转写摘要 今晚交周报", "transcript": "秘密转写全文 13800138000"}},
                {"event_id": "agent-noti-1", "type": "notification", "ts": (base + timedelta(minutes=30)).isoformat(),
                 "source": "android", "payload": {"app_group": "飞书", "body": "私密通知正文 验证码 123456"}},
            ]
            st, res = self.req("POST", "/api/v1/ingest/batch", {"events": events, "device_id": "dev_x"}, self.admin)
            self.assertEqual(st, 200, res)
            st, _ = self.req("GET", f"/api/v1/timeline/{day}?refresh=1", token=self.admin)
            self.assertEqual(st, 200)
            self.req("PUT", "/api/v1/plan-context", {
                "generated_at": day + "T08:00:00+08:00", "source": "obsidian-plugin",
                "summary": {"total": 3, "open": 2, "done": 1, "overdue": 1, "today": 0, "upcoming_7d": 0, "high_priority_open": 1},
                "tasks": [
                    {"id": "tsk_overdue", "title": "写周报", "project": "工作", "priority": "high", "scheduled": None,
                     "due": overdue_due, "scheduled_time": None, "due_time": None, "tags": [], "done": False, "overdue": True},
                    {"id": "tsk_open", "title": "整理读书笔记", "project": None, "priority": "medium", "scheduled": None,
                     "due": None, "scheduled_time": None, "due_time": None, "tags": ["阅读"], "done": False, "overdue": False},
                    {"id": "tsk_done", "title": "已完成任务", "project": None, "priority": None, "scheduled": None,
                     "due": None, "scheduled_time": None, "due_time": None, "tags": [], "done": True, "overdue": False},
                ],
                "projects": ["工作"], "tags": ["阅读"],
            }, self.admin)
            self.req("PUT", "/api/v1/reminders", {
                "window_start": day + "T00:00:00+08:00", "window_end": day + "T23:59:59+08:00",
                "items": [{"id": "tsk_overdue:due", "task_id": "tsk_overdue", "kind": "due",
                           "at": overdue_due + "T18:00:00+08:00", "title": "写周报"}],
            }, self.admin)

            # 1) Agent 上下文：汇总计划/提醒/时间轴/近 7 天，且不泄露敏感内容
            st, ctx = self.req("GET", f"/api/v1/agent/context?date={day}", token=agent)
            self.assertEqual(st, 200, ctx)
            self.assertEqual(ctx["date"], day)
            self.assertEqual(ctx["plan_context"]["tasks"][0]["id"], "tsk_overdue")
            self.assertEqual(ctx["reminders"]["items"][0]["task_id"], "tsk_overdue")
            self.assertEqual(ctx["timeline"]["summary"]["sleep_minutes"], 330)
            kinds = {i["kind"] for i in ctx["timeline"]["items"]}
            self.assertIn("voice", kinds)
            self.assertIn("notification", kinds)
            self.assertEqual(len(ctx["recent_days"]), 7)
            self.assertEqual(ctx["recent_days"][-1]["date"], day)
            self.assertTrue(ctx["recent_days"][-1]["available"])
            self.assertEqual(ctx["pending_proposals"], 0)
            raw_ctx = json.dumps(ctx, ensure_ascii=False)
            for secret in ("秘密转写摘要", "秘密转写全文", "13800138000", "私密通知正文", "22.54321", "114.05787"):
                self.assertNotIn(secret, raw_ctx)
            self.assertNotIn('"transcript"', raw_ctx)
            self.assertNotIn('"lat"', raw_ctx)
            self.assertNotIn('"lon"', raw_ctx)

            # 2) 提案校验：鉴权、敏感字段、类型/字段白名单
            self.assertEqual(self.req("POST", "/api/v1/agent/proposals", {"kind": "advice"}, None)[0], 401)
            base_prop = {"task_id": "tsk_overdue", "title": "改期周报",
                         "rationale": "昨天睡眠不足，安排今天上午处理。", "evidence": ["task:tsk_overdue", "timeline:sleep_minutes"]}
            st, _ = self.req("POST", "/api/v1/agent/proposals", {**base_prop, "kind": "reschedule",
                                                              "patch": {"scheduled": day}}, None)
            self.assertEqual(st, 401)
            st, err = self.req("POST", "/api/v1/agent/proposals", {**base_prop, "kind": "unknown", "patch": {}}, agent)
            self.assertEqual(st, 400)
            self.assertEqual(err["error"]["code"], "invalid_request")
            no_task = {k: v for k, v in base_prop.items() if k != "task_id"}
            st, _ = self.req("POST", "/api/v1/agent/proposals", {**no_task, "kind": "reschedule",
                                                               "patch": {"scheduled": day}}, agent)
            self.assertEqual(st, 400)
            bad_patch = {**base_prop, "kind": "reschedule", "patch": {"scheduled": day, "notes": "不允许"}}
            st, _ = self.req("POST", "/api/v1/agent/proposals", bad_patch, agent)
            self.assertEqual(st, 400)
            bad_kind_patch = {**base_prop, "kind": "prioritize", "patch": {"scheduled": day}}
            st, _ = self.req("POST", "/api/v1/agent/proposals", bad_kind_patch, agent)
            self.assertEqual(st, 400)
            bad_sensitive = {**base_prop, "kind": "reschedule", "patch": {"scheduled": day}, "lat": 22.5}
            st, _ = self.req("POST", "/api/v1/agent/proposals", bad_sensitive, agent)
            self.assertEqual(st, 400)
            st, _ = self.req("POST", "/api/v1/agent/proposals", {
                "kind": "create_task", "title": "新建", "rationale": "缺少 patch.title", "evidence": ["x"], "patch": {"scheduled": day}}, agent)
            self.assertEqual(st, 400)
            st, _ = self.req("POST", "/api/v1/agent/proposals", {
                "kind": "advice", "title": "建议", "rationale": "advice 不应带 patch", "evidence": ["x"], "patch": {"priority": "high"}}, agent)
            self.assertEqual(st, 400)
            st, _ = self.req("POST", "/api/v1/agent/proposals", {**base_prop, "kind": "reschedule",
                                                               "patch": {"scheduled": "2026/12/19"}}, agent)
            self.assertEqual(st, 400)

            # 3) 创建 + 内容指纹幂等
            reschedule_payload = {**base_prop, "kind": "reschedule", "patch": {"scheduled": day, "due": day}}
            st, created = self.req("POST", "/api/v1/agent/proposals", reschedule_payload, agent)
            self.assertEqual(st, 200, created)
            self.assertFalse(created["deduped"])
            p1 = created["proposal"]
            self.assertTrue(p1["id"].startswith("prop_"))
            self.assertEqual(p1["status"], "pending")
            self.assertEqual(p1["source"], "agent")
            self.assertEqual(p1["patch"], {"scheduled": day, "due": day})
            st, dup = self.req("POST", "/api/v1/agent/proposals", reschedule_payload, agent)
            self.assertEqual(st, 200, dup)
            self.assertTrue(dup["deduped"])
            self.assertEqual(dup["proposal"]["id"], p1["id"])
            st, created2 = self.req("POST", "/api/v1/agent/proposals", {
                "kind": "prioritize", "task_id": "tsk_open", "title": "提高读书笔记优先级",
                "rationale": "本周阅读目标落后。", "evidence": ["task:tsk_open"], "patch": {"priority": "high"}}, agent)
            self.assertEqual(st, 200, created2)
            p2 = created2["proposal"]
            st, created3 = self.req("POST", "/api/v1/agent/proposals", {
                "kind": "create_task", "title": "整理周报模板", "rationale": "每周重复，先建模板。",
                "evidence": ["timeline:task-1"], "patch": {"title": "整理周报模板", "scheduled": day, "priority": "medium", "tags": ["工作"]}}, agent)
            self.assertEqual(st, 200, created3)
            p3 = created3["proposal"]
            advice_payload = {"kind": "advice", "title": "上午先做轻量任务",
                              "rationale": "昨晚睡眠不足 6 小时。", "evidence": ["timeline:sleep_minutes"]}
            st, created4 = self.req("POST", "/api/v1/agent/proposals", advice_payload, agent)
            self.assertEqual(st, 200, created4)
            p4 = created4["proposal"]
            st, dup_advice = self.req("POST", "/api/v1/agent/proposals", advice_payload, agent)
            self.assertTrue(dup_advice["deduped"])
            self.assertEqual(dup_advice["proposal"]["id"], p4["id"])

            st, listed = self.req("GET", "/api/v1/agent/proposals?status=pending", token=agent)
            self.assertEqual(st, 200, listed)
            self.assertEqual(listed["counts"]["pending"], 4)
            self.assertEqual({p["id"] for p in listed["proposals"]}, {p1["id"], p2["id"], p3["id"], p4["id"]})

            # 4) 决策状态机 + 审计：Agent 令牌不能决策，仅 Obsidian/Admin 可决策
            st, denied = self.req("POST", f"/api/v1/agent/proposals/{p1['id']}/decision", {"decision": "applied"}, agent)
            self.assertEqual(st, 403, denied)
            self.assertEqual(denied["error"]["code"], "agent_scope_limited")
            st, bad = self.req("POST", f"/api/v1/agent/proposals/{p1['id']}/decision", {"decision": "maybe"}, obs)
            self.assertEqual(st, 400)
            self.assertEqual(self.req("POST", "/api/v1/agent/proposals/prop_deadbeef/decision",
                                      {"decision": "applied"}, obs)[0], 404)
            st, dec = self.req("POST", f"/api/v1/agent/proposals/{p1['id']}/decision", {"decision": "applied", "note": "已写入"}, obs)
            self.assertEqual(st, 200, dec)
            self.assertEqual(dec["proposal"]["status"], "applied")
            self.assertIsNotNone(dec["proposal"]["decided_at"])
            self.assertEqual(dec["proposal"]["decision_note"], "已写入")
            st, again = self.req("POST", f"/api/v1/agent/proposals/{p1['id']}/decision", {"decision": "applied"}, obs)
            self.assertEqual(st, 200)
            self.assertEqual(again["proposal"]["status"], "applied")
            st, conflict = self.req("POST", f"/api/v1/agent/proposals/{p1['id']}/decision", {"decision": "rejected"}, obs)
            self.assertEqual(st, 409)
            self.assertEqual(conflict["error"]["code"], "already_decided")
            st, rej = self.req("POST", f"/api/v1/agent/proposals/{p2['id']}/decision", {"decision": "rejected"}, obs)
            self.assertEqual(st, 200)
            self.assertEqual(rej["proposal"]["status"], "rejected")
            with self.hub._connect() as conn:
                actions = [r["action"] for r in conn.execute("SELECT action FROM audit WHERE action LIKE 'agent.%'").fetchall()]
            self.assertIn("agent.proposal.create", actions)
            self.assertIn("agent.proposal.applied", actions)
            self.assertIn("agent.proposal.rejected", actions)

            # 5) 过期与待处理上限
            st, exp_created = self.req("POST", "/api/v1/agent/proposals", {
                "kind": "advice", "title": "即将过期的建议", "rationale": "用于过期测试。", "evidence": ["test:expire"]}, agent)
            self.assertEqual(st, 200, exp_created)
            exp_id = exp_created["proposal"]["id"]
            with self.hub._connect() as conn:
                conn.execute("UPDATE agent_proposals SET expires_at=? WHERE id=?",
                             ((datetime.now() - timedelta(days=1)).isoformat(timespec="seconds"), exp_id))
            st, listed = self.req("GET", "/api/v1/agent/proposals?status=pending", token=agent)
            self.assertEqual(st, 200)
            self.assertNotIn(exp_id, {p["id"] for p in listed["proposals"]})
            self.assertGreaterEqual(listed["counts"]["expired"], 1)
            st, err = self.req("POST", f"/api/v1/agent/proposals/{exp_id}/decision", {"decision": "applied"}, obs)
            self.assertEqual(st, 409)
            self.assertEqual(err["error"]["code"], "proposal_expired")
            old_cap = pfc_hub.AGENT_MAX_PENDING
            try:
                pfc_hub.AGENT_MAX_PENDING = 3  # 当前 pending：p3、p4 共 2 条
                st, cap_prop = self.req("POST", "/api/v1/agent/proposals", {
                    "kind": "advice", "title": "第三条待确认", "rationale": "占满上限。", "evidence": ["test:cap"]}, agent)
                self.assertEqual(st, 200, cap_prop)
                st, capped = self.req("POST", "/api/v1/agent/proposals", {
                    "kind": "advice", "title": "第四条待确认", "rationale": "应被上限拒绝。", "evidence": ["test:cap"]}, agent)
                self.assertEqual(st, 429, capped)
                self.assertEqual(capped["error"]["code"], "too_many_pending")
            finally:
                pfc_hub.AGENT_MAX_PENDING = old_cap

            # 6) 规则 day-plan：生成可去重、走同一提案箱
            with self.hub._connect() as conn:
                conn.execute("DELETE FROM agent_proposals")
            st, plan = self.req("POST", "/api/v1/agent/day-plan", {"date": day}, agent)
            self.assertEqual(st, 200, plan)
            self.assertEqual(plan["created"], 3, plan)
            self.assertEqual(plan["deduped"], 0)
            by_kind = {}
            for p in plan["proposals"]:
                by_kind.setdefault(p["kind"], []).append(p)
                self.assertEqual(p["source"], "rule")
            self.assertEqual(len(by_kind.get("reschedule", [])), 2)
            overdue_prop = next(p for p in by_kind["reschedule"] if p["task_id"] == "tsk_overdue")
            self.assertEqual(overdue_prop["patch"], {"scheduled": day, "due": day})
            open_prop = next(p for p in by_kind["reschedule"] if p["task_id"] == "tsk_open")
            self.assertEqual(open_prop["patch"], {"scheduled": day})
            self.assertEqual(len(by_kind.get("advice", [])), 1)
            st, plan2 = self.req("POST", "/api/v1/agent/day-plan", {"date": day}, agent)
            self.assertEqual(st, 200, plan2)
            self.assertEqual(plan2["created"], 0)
            self.assertEqual(plan2["deduped"], 3)

            # 7) 云端重置清理提案
            st, reset = self.req("POST", "/api/v1/admin/reset", {"scope": "data"}, self.admin)
            self.assertEqual(st, 200, reset)
            self.assertGreaterEqual(reset["removed"]["agent_proposals"], 3)
            with self.hub._connect() as conn:
                self.assertEqual(conn.execute("SELECT COUNT(*) AS n FROM agent_proposals").fetchone()["n"], 0)

    def test_24_agent_auto_day_plan_and_status(self):
        """每日自动计划：环境变量调度、无 plan_context 跳过、每天一次、agent_runs 记录、/agent/status、重置清理。"""
        today_date = datetime.now().date()
        today = today_date.isoformat()
        overdue = (today_date - timedelta(days=2)).isoformat()
        st, code_body = self.req("POST", "/api/v1/pair/codes", {}, self.admin)
        self.assertEqual(st, 200, code_body)
        st, dev = self.req("POST", "/api/v1/pair/redeem", {
            "code": code_body["code"], "device_name": "自动计划测试 Agent", "source": "agent"})
        self.assertEqual(st, 200, dev)
        agent = dev["device_token"]
        keys = ("PFC_AGENT_PLAN_ENABLED", "PFC_AGENT_PLAN_HOUR", "PFC_AGENT_PLAN_MINUTE")
        saved = {k: os.environ.get(k) for k in keys}
        try:
            for k in keys:
                os.environ.pop(k, None)
            with self.hub._connect() as conn:
                conn.execute("DELETE FROM agent_runs")
                conn.execute("DELETE FROM agent_proposals")
                conn.execute("DELETE FROM plan_context")
            sched = self.hub.agent_plan_schedule()
            self.assertTrue(sched["enabled"])
            self.assertEqual((sched["hour"], sched["minute"], sched["label"]), (6, 30, "06:30"))
            self.assertTrue(sched["timezone"].startswith("UTC"))

            # Agent 令牌可读 /agent/status（最小权限白名单内）
            st, status0 = self.req("GET", f"/api/v1/agent/status?date={today}", token=agent)
            self.assertEqual(st, 200, status0)
            self.assertEqual(status0["date"], today)
            self.assertTrue(status0["enabled"])
            self.assertEqual(status0["schedule"]["label"], "06:30")
            self.assertIsNone(status0["today_run"])
            self.assertEqual(status0["pending_proposals"], 0)
            self.assertTrue(status0["next_run_at"])
            st, _ = self.req("GET", "/api/v1/agent/status?date=bad-date", token=agent)
            self.assertEqual(st, 400)

            before = datetime.fromisoformat(f"{today}T05:00:00").replace(tzinfo=pfc_hub.local_tz())
            after = datetime.fromisoformat(f"{today}T07:00:00").replace(tzinfo=pfc_hub.local_tz())
            self.assertIsNone(self.hub._maybe_auto_agent_plan(before), "未到 06:30 不应运行")
            self.assertIsNone(self.hub._maybe_auto_agent_plan(after), "没有 plan_context 时跳过且不记 run")
            with self.hub._connect() as conn:
                self.assertEqual(conn.execute("SELECT COUNT(*) AS n FROM agent_runs").fetchone()["n"], 0)

            st, _ = self.req("PUT", "/api/v1/plan-context", {
                "generated_at": f"{today}T06:00:00+08:00", "source": "obsidian-plugin",
                "summary": {"total": 1, "open": 1, "done": 0, "overdue": 1, "today": 0,
                            "upcoming_7d": 0, "high_priority_open": 1},
                "tasks": [{"id": "tsk_auto_overdue", "title": "自动计划逾期任务", "project": None,
                           "priority": "high", "scheduled": None, "due": overdue, "scheduled_time": None,
                           "due_time": None, "tags": [], "done": False, "overdue": True}],
                "projects": [], "tags": [],
            }, self.admin)
            self.assertEqual(st, 200)
            run = self.hub._maybe_auto_agent_plan(after)
            self.assertIsNotNone(run)
            self.assertEqual(run["day"], today)
            self.assertEqual(run["kind"], "auto_day_plan")
            self.assertEqual(run["trigger"], "schedule")
            self.assertEqual(run["created"], 1, run)
            self.assertEqual(len(run["proposal_ids"]), 1)
            self.assertIsNone(self.hub._maybe_auto_agent_plan(after), "当天第二次调用应直接跳过")
            with self.hub._connect() as conn:
                self.assertEqual(conn.execute("SELECT COUNT(*) AS n FROM agent_runs").fetchone()["n"], 1)
                audit_rows = [(r["actor"], r["action"]) for r in conn.execute("SELECT actor, action FROM audit").fetchall()]
            self.assertIn(("scheduler", "agent.day_plan"), audit_rows)

            st, status1 = self.req("GET", f"/api/v1/agent/status?date={today}", token=agent)
            self.assertEqual(st, 200, status1)
            self.assertIsNotNone(status1["today_run"])
            self.assertEqual(status1["today_run"]["created"], 1)
            self.assertEqual(status1["today_run"]["proposal_ids"], run["proposal_ids"])
            self.assertEqual(status1["pending_proposals"], 1)

            # 关闭开关与自定义时间
            os.environ["PFC_AGENT_PLAN_ENABLED"] = "0"
            self.assertFalse(self.hub.agent_plan_schedule()["enabled"])
            st, status_off = self.req("GET", f"/api/v1/agent/status?date={today}", token=agent)
            self.assertEqual(st, 200)
            self.assertFalse(status_off["enabled"])
            self.assertIsNone(status_off["next_run_at"])
            self.assertIsNone(self.hub._maybe_auto_agent_plan(before))
            os.environ["PFC_AGENT_PLAN_ENABLED"] = "1"
            os.environ["PFC_AGENT_PLAN_HOUR"] = "7"
            os.environ["PFC_AGENT_PLAN_MINUTE"] = "15"
            self.assertEqual(self.hub.agent_plan_schedule()["label"], "07:15")

            # 云端重置清理 agent_runs 与提案
            st, reset = self.req("POST", "/api/v1/admin/reset", {"scope": "data"}, self.admin)
            self.assertEqual(st, 200, reset)
            self.assertGreaterEqual(reset["removed"]["agent_runs"], 1)
            self.assertGreaterEqual(reset["removed"]["agent_proposals"], 1)
            st, status2 = self.req("GET", f"/api/v1/agent/status?date={today}", token=agent)
            self.assertEqual(st, 200)
            self.assertIsNone(status2["today_run"])
            self.assertEqual(status2["pending_proposals"], 0)
        finally:
            for k, v in saved.items():
                if v is None:
                    os.environ.pop(k, None)
                else:
                    os.environ[k] = v

    def test_25_profile_context_and_personalized_day_plan(self):
        """画像同步：白名单清洗/大小限制/权限；上下文含画像与决策反馈；规则计划用近 3 天睡眠、近 7 天完成率与画像重点。"""
        today_date = datetime.now().date()
        day = today_date.isoformat()
        recent_dates = [(today_date - timedelta(days=1)).isoformat(), (today_date - timedelta(days=2)).isoformat()]
        now_iso = datetime.now().astimezone().isoformat(timespec="seconds")
        with self.hub._connect() as conn:
            for table in ("agent_proposals", "plan_context", "profile_context", "agent_runs"):
                conn.execute(f"DELETE FROM {table}")
            for d in [day] + recent_dates:
                conn.execute("DELETE FROM timeline_days WHERE date=?", (d,))

        def insert_day_timeline(d, summary):
            payload = {
                "date": d,
                "generated_at": now_iso,
                "next_refresh_at": (datetime.now().astimezone() + timedelta(hours=1)).isoformat(timespec="seconds"),
                "summary": {"aggregation_version": pfc_hub.TIMELINE_AGG_VERSION, **summary},
                "items": [],
                "gaps": [],
            }
            with self.hub._connect() as conn:
                conn.execute(
                    "INSERT OR REPLACE INTO timeline_days(date, generated_at, payload_json, stale, error) VALUES (?,?,?,0,NULL)",
                    (d, now_iso, json.dumps(payload, ensure_ascii=False)),
                )

        insert_day_timeline(day, {"sleep_minutes": 340, "tasks_total": 2, "tasks_done": 0})
        insert_day_timeline(recent_dates[0], {"sleep_minutes": 300, "tasks_total": 3, "tasks_done": 1})
        insert_day_timeline(recent_dates[1], {"sleep_minutes": 330, "tasks_total": 3, "tasks_done": 1})

        st, code_body = self.req("POST", "/api/v1/pair/codes", {}, self.admin)
        self.assertEqual(st, 200, code_body)
        st, agent_dev = self.req("POST", "/api/v1/pair/redeem", {
            "code": code_body["code"], "device_name": "画像测试 Agent", "source": "agent"})
        self.assertEqual(st, 200, agent_dev)
        agent = agent_dev["device_token"]
        st, code_body = self.req("POST", "/api/v1/pair/codes", {}, self.admin)
        self.assertEqual(st, 200, code_body)
        st, obs_dev = self.req("POST", "/api/v1/pair/redeem", {
            "code": code_body["code"], "device_name": "画像测试 Obsidian", "source": "obsidian"})
        self.assertEqual(st, 200, obs_dev)
        obs = obs_dev["device_token"]
        try:
            # 1) 空画像读取 + 画像权限边界
            st, empty = self.req("GET", "/api/v1/profile-context", token=obs)
            self.assertEqual(st, 200, empty)
            self.assertIsNone(empty["profile_context"])
            st, err = self.req("GET", "/api/v1/profile-context", token=agent)
            self.assertEqual(st, 403, err)
            self.assertEqual(err["error"]["code"], "agent_scope_limited")
            st, err = self.req("PUT", "/api/v1/profile-context", {"documents": []}, agent)
            self.assertEqual(st, 403, err)
            self.assertEqual(err["error"]["code"], "agent_scope_limited")
            st, _ = self.req("DELETE", "/api/v1/profile-context", token=obs)
            self.assertEqual(st, 403, "DELETE 仅 admin 可用")

            # 2) 白名单校验：未知字段/非法结构拒绝
            st, err = self.req("PUT", "/api/v1/profile-context", {
                "schema_version": 1, "source": "obsidian-plugin", "documents": [], "body": "秘密"}, obs)
            self.assertEqual(st, 400, err)
            st, err = self.req("PUT", "/api/v1/profile-context", {
                "documents": [{"id": "goals", "title": "目标", "updated": day,
                               "sections": [{"heading": "当前重点", "items": ["PFC"], "body": "秘密"}]}]}, obs)
            self.assertEqual(st, 400, err)
            st, err = self.req("PUT", "/api/v1/profile-context", {
                "documents": [{"id": "goals", "title": "目标", "sections": "bad"}]}, obs)
            self.assertEqual(st, 400, err)
            too_many_docs = [{"id": f"d{i}", "title": f"文档{i}", "sections": []} for i in range(pfc_hub.PROFILE_MAX_DOCS + 1)]
            st, err = self.req("PUT", "/api/v1/profile-context", {"documents": too_many_docs}, obs)
            self.assertEqual(st, 400, err)
            # 清洗后超过 24KB：10 篇 × 1 节 × 20 条 × 150 字 ≈ 30KB（原始 < 64KB）
            big_docs = [
                {
                    "id": f"d{i}", "title": f"文档{i}", "updated": day,
                    "sections": [{
                        "heading": "当前重点",
                        "items": [f"{i:02d}-{j:02d}-" + "a" * 144 for j in range(20)],
                    }],
                }
                for i in range(10)
            ]
            st, err = self.req("PUT", "/api/v1/profile-context", {"documents": big_docs}, obs)
            self.assertEqual(st, 413, err)
            self.assertEqual(err["error"]["code"], "payload_too_large")

            # 3) 正常写入：清洗空白、删空小节、屏蔽长数字、截断超长条目
            profile_payload = {
                "schema_version": 1,
                "generated_at": day + "T06:00:00+08:00",
                "source": "obsidian-plugin",
                "documents": [
                    {
                        "id": "goals", "title": "目标与优先级", "updated": day,
                        "sections": [
                            {"heading": "当前重点", "items": ["  PFC Agent 接入 ", "整理读书笔记", "手机号 13800138000 不应泄露"]},
                            {"heading": "暂不安排", "items": ["   ", "长期搁置"]},
                        ],
                    },
                    {
                        "id": "preferences", "title": "偏好与协作", "updated": day,
                        "sections": [
                            {"heading": "提醒与节奏", "items": []},
                            {"heading": "沟通方式", "items": ["简洁直接"]},
                        ],
                    },
                ],
            }
            st, saved = self.req("PUT", "/api/v1/profile-context", profile_payload, obs)
            self.assertEqual(st, 200, saved)
            self.assertTrue(saved["ok"])
            self.assertEqual(saved["documents"], 2)
            st, got = self.req("GET", "/api/v1/profile-context", token=obs)
            self.assertEqual(st, 200, got)
            stored_profile = got["profile_context"]
            self.assertEqual(stored_profile["schema_version"], 1)
            self.assertEqual(len(stored_profile["documents"]), 2)
            goals = stored_profile["documents"][0]
            self.assertEqual([s["heading"] for s in goals["sections"]], ["当前重点", "暂不安排"])
            self.assertEqual(goals["sections"][0]["items"][0], "PFC Agent 接入")
            self.assertNotIn("13800138000", json.dumps(stored_profile, ensure_ascii=False))
            self.assertIn("[已脱敏]", goals["sections"][0]["items"][2])
            prefs = stored_profile["documents"][1]
            self.assertEqual([s["heading"] for s in prefs["sections"]], ["沟通方式"], "空小节应被丢弃")
            with self.hub._connect() as conn:
                actions = [r["action"] for r in conn.execute("SELECT action FROM audit").fetchall()]
            self.assertIn("profile_context.update", actions)

            # 4) 决策反馈样本：agent 提交，obs 分别接受/拒绝
            st, p_app = self.req("POST", "/api/v1/agent/proposals", {
                "kind": "advice", "title": "反馈样本 A", "rationale": "用于反馈统计 A。", "evidence": ["test:fb"]}, agent)
            self.assertEqual(st, 200, p_app)
            st, p_rej = self.req("POST", "/api/v1/agent/proposals", {
                "kind": "advice", "title": "反馈样本 B", "rationale": "用于反馈统计 B。", "evidence": ["test:fb"]}, agent)
            self.assertEqual(st, 200, p_rej)
            st, _ = self.req("POST", f"/api/v1/agent/proposals/{p_app['proposal']['id']}/decision", {"decision": "applied"}, obs)
            self.assertEqual(st, 200)
            st, _ = self.req("POST", f"/api/v1/agent/proposals/{p_rej['proposal']['id']}/decision", {"decision": "rejected"}, obs)
            self.assertEqual(st, 200)

            # 5) Agent 上下文包含画像与反馈，且不泄露原始敏感内容
            st, ctx = self.req("GET", f"/api/v1/agent/context?date={day}", token=agent)
            self.assertEqual(st, 200, ctx)
            self.assertEqual(len(ctx["profile_context"]["documents"]), 2)
            ctx_blob = json.dumps(ctx, ensure_ascii=False)
            self.assertNotIn("13800138000", ctx_blob)
            self.assertNotIn("body", ctx["profile_context"])
            self.assertEqual(ctx["feedback"]["window_days"], 14)
            self.assertEqual(ctx["feedback"]["applied"], 1, ctx["feedback"])
            self.assertEqual(ctx["feedback"]["rejected"], 1, ctx["feedback"])
            self.assertEqual(ctx["feedback"]["acceptance_rate"], 0.5)
            self.assertEqual(ctx["feedback"]["by_kind"]["advice"], {"applied": 1, "rejected": 1})
            self.assertGreaterEqual(len(ctx["feedback"]["recent"]), 2)
            self.assertIn("画像摘要", ctx["privacy_note"])

            # 6) 规则 day-plan：近 3 天睡眠 + 近 7 天完成率 33% + 画像重点匹配
            overdue_due = (today_date - timedelta(days=2)).isoformat()
            st, _ = self.req("PUT", "/api/v1/plan-context", {
                "generated_at": day + "T06:00:00+08:00", "source": "obsidian-plugin",
                "summary": {"total": 7, "open": 7, "done": 0, "overdue": 3, "today": 0, "upcoming_7d": 0, "high_priority_open": 1},
                "tasks": [
                    {"id": "t_ov_1", "title": "逾期A", "project": None, "priority": "high", "scheduled": None,
                     "due": overdue_due, "tags": [], "done": False, "overdue": True},
                    {"id": "t_ov_2", "title": "逾期B", "project": None, "priority": "medium", "scheduled": None,
                     "due": overdue_due, "tags": [], "done": False, "overdue": True},
                    {"id": "t_ov_3", "title": "逾期C", "project": None, "priority": "medium", "scheduled": None,
                     "due": overdue_due, "tags": [], "done": False, "overdue": True},
                    {"id": "t_focus_1", "title": "完善 PFC Agent 接入", "project": "PFC", "priority": "medium",
                     "scheduled": None, "due": None, "tags": ["AI"], "done": False, "overdue": False},
                    {"id": "t_focus_2", "title": "整理读书笔记", "project": None, "priority": "low",
                     "scheduled": None, "due": None, "tags": ["阅读"], "done": False, "overdue": False},
                    {"id": "t_other", "title": "买牛奶", "project": "生活", "priority": "high",
                     "scheduled": None, "due": None, "tags": [], "done": False, "overdue": False},
                ],
                "projects": ["PFC", "生活"], "tags": ["AI", "阅读"],
            }, obs)
            self.assertEqual(st, 200)
            st, plan = self.req("POST", "/api/v1/agent/day-plan", {"date": day}, agent)
            self.assertEqual(st, 200, plan)
            self.assertEqual(plan["created"], 6, plan)
            props = plan["proposals"]
            reschedules = [p for p in props if p["kind"] == "reschedule"]
            advices = [p for p in props if p["kind"] == "advice"]
            overdue_ids = {p["task_id"] for p in reschedules if str(p["task_id"]).startswith("t_ov_")}
            self.assertEqual(overdue_ids, {"t_ov_1", "t_ov_2"}, "低完成率下逾期改期上限收紧为 2 条")
            self.assertEqual({p["task_id"] for p in reschedules if str(p["task_id"]).startswith("t_focus_")},
                             {"t_focus_1", "t_focus_2"})
            self.assertNotIn("t_other", {p["task_id"] for p in reschedules}, "画像当前重点命中的任务应优先")
            focus_props = [p for p in reschedules if str(p["task_id"]).startswith("t_focus_")]
            for p in focus_props:
                self.assertIn("profile:goals", p["evidence"], p)
                self.assertIn("画像当前重点", p["rationale"], p)
            sleep_advice = next((p for p in advices if "睡眠" in p["title"]), None)
            self.assertIsNotNone(sleep_advice, advices)
            self.assertIn("近 3 天平均睡眠", sleep_advice["rationale"])
            self.assertIn("recent_days:sleep_avg_3d", sleep_advice["evidence"])
            completion_advice = next((p for p in advices if "完成率" in p["title"]), None)
            self.assertIsNotNone(completion_advice, advices)
            self.assertIn("6 项任务", completion_advice["rationale"])
            self.assertIn("33%", completion_advice["rationale"])
            self.assertIn("recent_days:task_completion", completion_advice["evidence"])
            for p in reschedules:
                if str(p["task_id"]).startswith("t_ov_"):
                    self.assertIn("近 7 天完成率", p["rationale"])
            st, again = self.req("POST", "/api/v1/agent/day-plan", {"date": day}, agent)
            self.assertEqual(st, 200)
            self.assertEqual(again["created"], 0)
            self.assertEqual(again["deduped"], 6)

            # 7) /agent/status 暴露画像同步元数据
            st, status = self.req("GET", f"/api/v1/agent/status?date={day}", token=agent)
            self.assertEqual(st, 200, status)
            self.assertEqual(status["profile"]["available"], True)
            self.assertEqual(status["profile"]["documents"], 2)
            self.assertTrue(status["profile"]["updated_at"])

            # 8) 删除仅 admin 可用；云端重置清理 profile_context
            st, cleared = self.req("DELETE", "/api/v1/profile-context", token=self.admin)
            self.assertEqual(st, 200, cleared)
            st, empty2 = self.req("GET", "/api/v1/profile-context", token=obs)
            self.assertIsNone(empty2["profile_context"])
            self.req("PUT", "/api/v1/profile-context", profile_payload, obs)
            st, reset = self.req("POST", "/api/v1/admin/reset", {"scope": "data"}, self.admin)
            self.assertEqual(st, 200, reset)
            self.assertGreaterEqual(reset["removed"]["profile_context"], 1)
            st, status_after = self.req("GET", f"/api/v1/agent/status?date={day}", token=agent)
            self.assertEqual(st, 200)
            self.assertEqual(status_after["profile"], {"available": False, "documents": 0, "updated_at": None})
        finally:
            with self.hub._connect() as conn:
                for d in [day] + recent_dates:
                    conn.execute("DELETE FROM timeline_days WHERE date=?", (d,))
                for table in ("agent_proposals", "plan_context", "profile_context", "agent_runs"):
                    conn.execute(f"DELETE FROM {table}")

    def test_26_agent_proposal_base_snapshot(self):
        """提案基线快照：reschedule/prioritize 从 plan_context 快照 patch 命中字段；缺任务/建议/新建任务为 null；旧库自动补列。"""
        day = datetime.now().date().isoformat()
        with self.hub._connect() as conn:
            conn.execute("DELETE FROM agent_proposals")
            conn.execute("DELETE FROM plan_context")
        st, code_body = self.req("POST", "/api/v1/pair/codes", {}, self.admin)
        self.assertEqual(st, 200, code_body)
        st, dev = self.req("POST", "/api/v1/pair/redeem", {
            "code": code_body["code"], "device_name": "基线测试 Agent", "source": "agent"})
        self.assertEqual(st, 200, dev)
        agent = dev["device_token"]
        st, code_body = self.req("POST", "/api/v1/pair/codes", {}, self.admin)
        self.assertEqual(st, 200, code_body)
        st, obs_dev = self.req("POST", "/api/v1/pair/redeem", {
            "code": code_body["code"], "device_name": "基线测试 Obsidian", "source": "obsidian"})
        self.assertEqual(st, 200, obs_dev)
        obs = obs_dev["device_token"]
        plan = {
            "generated_at": day + "T06:30:00+08:00",
            "source": "obsidian-plugin",
            "summary": {"total": 2, "open": 2, "done": 0, "overdue": 1, "today": 0, "upcoming_7d": 1, "high_priority_open": 1},
            "tasks": [
                {"id": "t_one", "title": "任务一", "project": "PFC", "priority": "high", "scheduled": None,
                 "due": "2026-12-18", "scheduled_time": None, "due_time": None, "tags": ["AI", "work"],
                 "done": False, "overdue": True},
                {"id": "t_two", "title": "任务二", "project": "生活", "priority": "medium", "scheduled": "2026-12-20",
                 "due": None, "scheduled_time": None, "due_time": None, "tags": ["AI", "work"],
                 "done": False, "overdue": False},
            ],
            "projects": ["PFC", "生活"],
            "tags": ["AI", "work"],
        }
        try:
            st, body = self.req("PUT", "/api/v1/plan-context", plan, obs)
            self.assertEqual(st, 200, body)

            def propose(payload):
                st2, body2 = self.req("POST", "/api/v1/agent/proposals", payload, agent)
                self.assertEqual(st2, 200, body2)
                return body2["proposal"]

            p1 = propose({"kind": "reschedule", "task_id": "t_one", "title": "把逾期任务安排到今天",
                          "rationale": "已逾期", "evidence": ["task:t_one"], "patch": {"scheduled": day, "due": day}})
            self.assertEqual(p1["base"], {"scheduled": None, "due": "2026-12-18"})
            p2 = propose({"kind": "prioritize", "task_id": "t_one", "title": "降低优先级",
                          "rationale": "先做别的", "evidence": ["task:t_one"], "patch": {"priority": "medium"}})
            self.assertEqual(p2["base"], {"priority": "high"})
            p3 = propose({"kind": "reschedule", "task_id": "t_two", "title": "调整时间与标签",
                          "rationale": "改到上午", "evidence": ["task:t_two"],
                          "patch": {"scheduledTime": "09:00", "tags": ["focus"]}})
            self.assertEqual(p3["base"], {"scheduledTime": None, "tags": ["AI", "work"]})
            # 只快照 patch 命中的字段，不包含未修改的 scheduled/priority/project
            self.assertNotIn("scheduled", p3["base"])
            self.assertNotIn("priority", p3["base"])
            p4 = propose({"kind": "reschedule", "task_id": "t_missing", "title": "未知任务",
                          "rationale": "任务不在摘要", "evidence": ["task:t_missing"], "patch": {"scheduled": day}})
            self.assertIsNone(p4["base"])
            p5 = propose({"kind": "advice", "title": "早点睡", "rationale": "睡眠不足", "evidence": ["timeline:sleep_minutes"]})
            self.assertIsNone(p5["base"])
            p6 = propose({"kind": "create_task", "title": "新建任务", "rationale": "录入", "evidence": ["user_input"],
                          "patch": {"title": "新建任务", "scheduled": day}})
            self.assertIsNone(p6["base"])
            st, inbox = self.req("GET", "/api/v1/agent/proposals?status=pending&limit=50", token=agent)
            self.assertEqual(st, 200, inbox)
            by_id = {p["id"]: p for p in inbox["proposals"]}
            self.assertEqual(by_id[p1["id"]]["base"]["due"], "2026-12-18")
            self.assertIsNone(by_id[p5["id"]]["base"])
        finally:
            with self.hub._connect() as conn:
                conn.execute("DELETE FROM agent_proposals")
                conn.execute("DELETE FROM plan_context")

        # 旧库迁移：已有 agent_proposals 表无 base_json，初始化自动 ALTER 补列，旧行 base 为 null
        legacy_tmp = tempfile.TemporaryDirectory()
        try:
            legacy_dir = Path(legacy_tmp.name)
            conn = sqlite3.connect(legacy_dir / "pfc.sqlite")
            conn.execute(
                "CREATE TABLE agent_proposals (id TEXT PRIMARY KEY, kind TEXT NOT NULL, task_id TEXT, title TEXT NOT NULL,"
                " rationale TEXT NOT NULL DEFAULT '', evidence_json TEXT NOT NULL DEFAULT '[]', patch_json TEXT NOT NULL DEFAULT '{}',"
                " source TEXT NOT NULL DEFAULT 'agent', fingerprint TEXT NOT NULL, created_at TEXT NOT NULL, expires_at TEXT NOT NULL,"
                " status TEXT NOT NULL DEFAULT 'pending', decided_at TEXT, decision_note TEXT)"
            )
            conn.execute(
                "INSERT INTO agent_proposals(id, kind, task_id, title, rationale, evidence_json, patch_json, source, fingerprint,"
                " created_at, expires_at, status) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
                ("prop_legacy", "reschedule", "t_old", "旧提案", "旧理由", '["task:t_old"]',
                 '{"scheduled":"2026-12-19"}', "rule", "fp_old", "2026-12-19T06:30:00+08:00",
                 "2026-12-26T06:30:00+08:00", "pending"),
            )
            conn.commit()
            conn.close()
            legacy_hub = pfc_hub.PfcHub(legacy_dir, "legacy-secret", demo_mode=False)
            with legacy_hub._connect() as c:
                cols = {r["name"] for r in c.execute("PRAGMA table_info(agent_proposals)").fetchall()}
                self.assertIn("base_json", cols)
                row = c.execute("SELECT * FROM agent_proposals WHERE id='prop_legacy'").fetchone()
                prop = legacy_hub._proposal_from_row(row)
                self.assertEqual(prop["id"], "prop_legacy")
                self.assertEqual(prop["patch"], {"scheduled": "2026-12-19"})
                self.assertIsNone(prop["base"])
        finally:
            legacy_tmp.cleanup()

    def test_27_agent_proposal_undo_and_feedback(self):
            """已应用提案可撤销：仅 applied→undone、幂等、权限、缺基线/新建任务不可撤销，反馈把撤销计为负向。"""
            day = datetime.now().date().isoformat()
            with self.hub._connect() as conn:
                conn.execute("DELETE FROM agent_proposals")
                conn.execute("DELETE FROM plan_context")
            st, code_body = self.req("POST", "/api/v1/pair/codes", {}, self.admin)
            self.assertEqual(st, 200, code_body)
            st, dev = self.req("POST", "/api/v1/pair/redeem", {
                "code": code_body["code"], "device_name": "撤销测试 Agent", "source": "agent"})
            self.assertEqual(st, 200, dev)
            agent = dev["device_token"]
            st, code_body = self.req("POST", "/api/v1/pair/codes", {}, self.admin)
            self.assertEqual(st, 200, code_body)
            st, obs_dev = self.req("POST", "/api/v1/pair/redeem", {
                "code": code_body["code"], "device_name": "撤销测试 Obsidian", "source": "obsidian"})
            self.assertEqual(st, 200, obs_dev)
            obs = obs_dev["device_token"]
            plan = {
                "generated_at": day + "T06:30:00+08:00", "source": "obsidian-plugin",
                "summary": {"total": 1, "open": 1, "done": 0, "overdue": 0, "today": 0, "upcoming_7d": 0, "high_priority_open": 1},
                "tasks": [{"id": "t_one", "title": "任务一", "project": "PFC", "priority": "high", "scheduled": None,
                           "due": None, "scheduled_time": None, "due_time": None, "tags": ["AI"],
                           "done": False, "overdue": False}],
                "projects": ["PFC"], "tags": ["AI"],
            }
            try:
                st, body = self.req("PUT", "/api/v1/plan-context", plan, obs)
                self.assertEqual(st, 200, body)

                def propose(payload):
                    st2, body2 = self.req("POST", "/api/v1/agent/proposals", payload, agent)
                    self.assertEqual(st2, 200, body2)
                    return body2["proposal"]

                p_res = propose({"kind": "reschedule", "task_id": "t_one", "title": "改到今天",
                                 "rationale": "今天空", "evidence": ["task:t_one"], "patch": {"scheduled": day}})
                p_pri = propose({"kind": "prioritize", "task_id": "t_one", "title": "降低优先级",
                                 "rationale": "先做别的", "evidence": ["task:t_one"], "patch": {"priority": "medium"}})
                p_create = propose({"kind": "create_task", "title": "新建任务", "rationale": "录入",
                                    "evidence": ["user_input"], "patch": {"title": "新建任务", "scheduled": day}})
                p_advice = propose({"kind": "advice", "title": "早点睡", "rationale": "睡眠不足", "evidence": ["timeline:sleep_minutes"]})
                p_nobase = propose({"kind": "reschedule", "task_id": "t_missing", "title": "旧式提案",
                                    "rationale": "无基线", "evidence": ["task:t_missing"], "patch": {"scheduled": day}})
                self.assertIsNone(p_nobase["base"])
                self.assertEqual(p_res["base"], {"scheduled": None})

                # 仅 admin/obsidian 可调用 decision
                st, denied = self.req("POST", f"/api/v1/agent/proposals/{p_res['id']}/decision",
                                      {"decision": "undone"}, agent)
                self.assertEqual(st, 403, denied)
                self.assertEqual(denied["error"]["code"], "agent_scope_limited")

                # pending 不能直接 undone
                st, err = self.req("POST", f"/api/v1/agent/proposals/{p_res['id']}/decision",
                                   {"decision": "undone"}, obs)
                self.assertEqual(st, 409, err)
                self.assertEqual(err["error"]["code"], "already_decided")

                # applied → undone；重复 undone 幂等
                st, applied = self.req("POST", f"/api/v1/agent/proposals/{p_res['id']}/decision",
                                       {"decision": "applied", "note": "已写入"}, obs)
                self.assertEqual(st, 200, applied)
                st, undone = self.req("POST", f"/api/v1/agent/proposals/{p_res['id']}/decision",
                                      {"decision": "undone", "note": "误触撤销"}, obs)
                self.assertEqual(st, 200, undone)
                self.assertEqual(undone["proposal"]["status"], "undone")
                self.assertEqual(undone["proposal"]["decision_note"], "误触撤销")
                self.assertIsNotNone(undone["proposal"]["decided_at"])
                st, again = self.req("POST", f"/api/v1/agent/proposals/{p_res['id']}/decision",
                                     {"decision": "undone"}, obs)
                self.assertEqual(st, 200, again)
                self.assertEqual(again["proposal"]["status"], "undone")

                # 已拒绝/已过期不能改 undone；不存在的提案 404
                st, bad_dec = self.req("POST", f"/api/v1/agent/proposals/{p_res['id']}/decision",
                                       {"decision": "maybe"}, obs)
                self.assertEqual(st, 400, bad_dec)
                self.assertEqual(self.req("POST", "/api/v1/agent/proposals/prop_deadbeef/decision",
                                          {"decision": "undone"}, obs)[0], 404)

                # create_task 与缺 base 的 reschedule 不可自动撤销
                for prop, expected_code in ((p_create, "undo_unavailable"), (p_nobase, "undo_unavailable")):
                    st, app2 = self.req("POST", f"/api/v1/agent/proposals/{prop['id']}/decision",
                                        {"decision": "applied"}, obs)
                    self.assertEqual(st, 200, app2)
                    st, err2 = self.req("POST", f"/api/v1/agent/proposals/{prop['id']}/decision",
                                        {"decision": "undone"}, obs)
                    self.assertEqual(st, 409, err2)
                    self.assertEqual(err2["error"]["code"], expected_code)

                # prioritize 与 advice 可 undone
                for prop in (p_pri, p_advice):
                    st, app3 = self.req("POST", f"/api/v1/agent/proposals/{prop['id']}/decision",
                                        {"decision": "applied"}, obs)
                    self.assertEqual(st, 200, app3)
                    st, un3 = self.req("POST", f"/api/v1/agent/proposals/{prop['id']}/decision",
                                       {"decision": "undone"}, obs)
                    self.assertEqual(st, 200, un3)
                    self.assertEqual(un3["proposal"]["status"], "undone")

                # 列表支持 status=undone，counts 含 undone；pending 不含已处理项
                st, listed = self.req("GET", "/api/v1/agent/proposals?status=undone", token=obs)
                self.assertEqual(st, 200, listed)
                self.assertEqual({p["id"] for p in listed["proposals"]}, {p_res["id"], p_pri["id"], p_advice["id"]})
                self.assertEqual(listed["counts"]["undone"], 3)
                self.assertEqual(listed["counts"]["applied"], 2)
                self.assertEqual(listed["counts"]["pending"], 0)
                st, pend = self.req("GET", "/api/v1/agent/proposals?status=pending", token=obs)
                self.assertEqual(st, 200, pend)
                self.assertEqual(pend["proposals"], [])
                self.assertEqual(self.req("GET", "/api/v1/agent/proposals?status=nope", token=obs)[0], 400)

                # 反馈：undone 单独统计且进入拒绝侧分母；applied=2, undone=3 => 接受率 0.4；最近含 undone
                st, ctx = self.req("GET", f"/api/v1/agent/context?date={day}", token=agent)
                self.assertEqual(st, 200, ctx)
                fb = ctx["feedback"]
                self.assertEqual(fb["applied"], 2, fb)
                self.assertEqual(fb["undone"], 3, fb)
                self.assertEqual(fb["rejected"], 0, fb)
                self.assertEqual(fb["acceptance_rate"], 0.4, fb)
                self.assertEqual(fb["by_kind"]["reschedule"], {"applied": 1, "rejected": 0, "undone": 1})
                self.assertEqual(fb["by_kind"]["advice"], {"applied": 0, "rejected": 0, "undone": 1})
                statuses = {r["id"]: r["status"] for r in fb["recent"]}
                self.assertEqual(statuses[p_res["id"]], "undone")
                self.assertIn("undone", statuses.values())
            finally:
                with self.hub._connect() as conn:
                    conn.execute("DELETE FROM agent_proposals")
                    conn.execute("DELETE FROM plan_context")

    def test_28_day_budget_and_capacity_aware_day_plan(self):
        """时间预算：合并日程占用、任务估时、无估时按 30 分钟、环境变量容量、上下文/状态暴露与排满降级。"""
        day = datetime.now().date().isoformat()
        overdue_d1 = (datetime.now().date() - timedelta(days=3)).isoformat()
        overdue_d2 = (datetime.now().date() - timedelta(days=2)).isoformat()
        tz = pfc_hub.local_tz()

        def iso_at(hhmm: str) -> str:
            h, m = [int(x) for x in hhmm.split(":")]
            return datetime.fromisoformat(f"{day}T{h:02d}:{m:02d}:00").replace(tzinfo=tz).isoformat(timespec="seconds")

        now_iso = datetime.now(tz).isoformat(timespec="seconds")
        calendar_items = [
            {"id": "cal_1", "kind": "calendar", "start": iso_at("09:00"), "end": iso_at("10:30"), "title": "评审会"},
            {"id": "cal_2", "kind": "calendar", "start": iso_at("10:00"), "end": iso_at("11:00"), "title": "重叠会议"},
            {"id": "cal_3", "kind": "calendar", "start": iso_at("14:00"), "end": iso_at("15:00"), "title": "复盘会"},
            {"id": "task_item", "kind": "task", "start": iso_at("16:00"), "end": iso_at("18:00"), "title": "非日程不计入固定占用"},
        ]
        payload = {
            "date": day,
            "generated_at": now_iso,
            "next_refresh_at": (datetime.now(tz) + timedelta(hours=1)).isoformat(timespec="seconds"),
            "summary": {"aggregation_version": pfc_hub.TIMELINE_AGG_VERSION},
            "items": calendar_items,
            "gaps": [],
        }
        with self.hub._connect() as conn:
            for table in ("agent_proposals", "plan_context", "profile_context", "agent_runs"):
                conn.execute(f"DELETE FROM {table}")
            conn.execute("DELETE FROM timeline_days WHERE date=?", (day,))
            conn.execute(
                "INSERT OR REPLACE INTO timeline_days(date, generated_at, payload_json, stale, error) VALUES (?,?,?,0,NULL)",
                (day, now_iso, json.dumps(payload, ensure_ascii=False)),
            )

        # 直接校验：重叠日程区间合并去重 = 90 + 30 + 60 = 180 分钟；缺 end 的 duration_minutes 可回退
        self.assertEqual(pfc_hub.calendar_busy_minutes(calendar_items), 180)
        self.assertEqual(pfc_hub.calendar_busy_minutes([
            {"kind": "calendar", "start": iso_at("09:00"), "duration_minutes": 45},
        ]), 45)
        self.assertEqual(pfc_hub.task_estimate_minutes({"time_estimate": 90}), 90)
        self.assertIsNone(pfc_hub.task_estimate_minutes({"time_estimate": 0}))
        self.assertIsNone(pfc_hub.task_estimate_minutes({"time_estimate": "90"}))

        old_cap = os.environ.get(pfc_hub.AGENT_DAY_CAPACITY_ENV)
        os.environ[pfc_hub.AGENT_DAY_CAPACITY_ENV] = "360"
        try:
            self.assertEqual(pfc_hub.day_capacity_minutes(), 360)
            os.environ[pfc_hub.AGENT_DAY_CAPACITY_ENV] = "10"
            self.assertEqual(pfc_hub.day_capacity_minutes(), 480, "超出 60–1440 时回退默认 480")
            os.environ[pfc_hub.AGENT_DAY_CAPACITY_ENV] = "360"

            st, code_body = self.req("POST", "/api/v1/pair/codes", {}, self.admin)
            self.assertEqual(st, 200, code_body)
            st, agent_dev = self.req("POST", "/api/v1/pair/redeem", {
                "code": code_body["code"], "device_name": "预算测试 Agent", "source": "agent"})
            self.assertEqual(st, 200, agent_dev)
            agent = agent_dev["device_token"]
            st, code_body = self.req("POST", "/api/v1/pair/codes", {}, self.admin)
            self.assertEqual(st, 200, code_body)
            st, obs_dev = self.req("POST", "/api/v1/pair/redeem", {
                "code": code_body["code"], "device_name": "预算测试 Obsidian", "source": "obsidian"})
            self.assertEqual(st, 200, obs_dev)
            obs = obs_dev["device_token"]

            # 无 plan_context 时状态不臆造预算
            st, status0 = self.req("GET", f"/api/v1/agent/status?date={day}", token=agent)
            self.assertEqual(st, 200, status0)
            self.assertIsNone(status0["day_budget"])

            plan = {
                "generated_at": now_iso, "source": "obsidian-plugin",
                "summary": {"total": 6, "open": 5, "done": 1, "overdue": 2, "today": 2, "upcoming_7d": 0,
                            "high_priority_open": 1},
                "tasks": [
                    {"id": "t_today", "title": "今日评审", "project": "PFC", "priority": "high",
                     "scheduled": day, "due": None, "scheduled_time": "09:00", "due_time": None,
                     "tags": [], "done": False, "overdue": False, "time_estimate": 60},
                    {"id": "t_due_today", "title": "今天截止的未估时任务", "project": None, "priority": "medium",
                     "scheduled": None, "due": day, "scheduled_time": None, "due_time": "18:00",
                     "tags": [], "done": False, "overdue": False, "time_estimate": None},
                    {"id": "t_overdue_fit", "title": "逾期小任务", "project": "PFC", "priority": "high",
                     "scheduled": None, "due": overdue_d1, "scheduled_time": None, "due_time": None,
                     "tags": [], "done": False, "overdue": True, "time_estimate": 60},
                    {"id": "t_overdue_big", "title": "逾期大任务", "project": "PFC", "priority": "medium",
                     "scheduled": None, "due": overdue_d2, "scheduled_time": None, "due_time": None,
                     "tags": [], "done": False, "overdue": True, "time_estimate": 90},
                    {"id": "t_unsched_small", "title": "未排期小任务", "project": None, "priority": "low",
                     "scheduled": None, "due": None, "scheduled_time": None, "due_time": None,
                     "tags": [], "done": False, "overdue": False, "time_estimate": 30},
                    {"id": "t_done", "title": "已完成的今日任务", "project": None, "priority": "low",
                     "scheduled": day, "due": None, "scheduled_time": None, "due_time": None,
                     "tags": [], "done": True, "overdue": False, "time_estimate": 120},
                ],
                "projects": ["PFC"], "tags": [],
            }
            st, body = self.req("PUT", "/api/v1/plan-context", plan, obs)
            self.assertEqual(st, 200, body)

            expected_budget = {
                "date": day,
                "capacity_minutes": 360,
                "calendar_minutes": 180,
                "scheduled_task_minutes": 90,
                "scheduled_task_count": 2,
                "untimed_scheduled_tasks": 1,
                "remaining_minutes": 90,
                "overdue_open_minutes": 150,
                "unscheduled_open_minutes": 30,
                "untimed_open_tasks": 1,
                "default_task_minutes": 30,
            }
            st, ctx = self.req("GET", f"/api/v1/agent/context?date={day}", token=agent)
            self.assertEqual(st, 200, ctx)
            self.assertEqual(ctx["day_budget"], expected_budget)
            self.assertEqual(ctx["plan_context"]["tasks"][0]["time_estimate"], 60)
            self.assertEqual(ctx["plan_context"]["tasks"][1]["time_estimate"], None)
            st, status = self.req("GET", f"/api/v1/agent/status?date={day}", token=agent)
            self.assertEqual(st, 200, status)
            self.assertEqual(status["day_budget"], expected_budget)

            # 规则 day-plan：360 - 180 - 90 = 剩余 90；逾期小任务 60 放得下，逾期大任务 90 放不下 → 顺延建议
            st, plan_res = self.req("POST", "/api/v1/agent/day-plan", {"date": day}, agent)
            self.assertEqual(st, 200, plan_res)
            props = plan_res["proposals"]
            reschedules = [p for p in props if p["kind"] == "reschedule"]
            self.assertEqual([p["task_id"] for p in reschedules], ["t_overdue_fit"], props)
            fit = reschedules[0]
            self.assertEqual(fit["patch"], {"scheduled": day, "due": day})
            self.assertIn("当前剩余约 1 小时 30 分", fit["rationale"])
            self.assertIn("该任务预计约 1 小时", fit["rationale"])
            self.assertIn("day_budget:remaining", fit["evidence"])
            self.assertIn("timeline:calendar_minutes", fit["evidence"])
            self.assertIn("day_budget:scheduled_tasks", fit["evidence"])
            capacity_advice = next((p for p in props if p["kind"] == "advice" and "时间预算不足" in p["title"]), None)
            self.assertIsNotNone(capacity_advice, props)
            self.assertIn("今日可用预算约 6 小时", capacity_advice["rationale"])
            self.assertIn("逾期大任务", capacity_advice["rationale"])
            self.assertIn("无法放进今天剩余预算", capacity_advice["rationale"])
            self.assertIn("建议顺延到明天", capacity_advice["rationale"])
            self.assertIn("day_budget:remaining", capacity_advice["evidence"])
            self.assertNotIn("t_overdue_big", {p.get("task_id") for p in reschedules})
            self.assertNotIn("t_unsched_small", {p.get("task_id") for p in props}, "今天已有已排任务，不再推荐新任务")

            # 清理 plan_context 后状态回到 null
            with self.hub._connect() as conn:
                conn.execute("DELETE FROM plan_context")
            st, status_after = self.req("GET", f"/api/v1/agent/status?date={day}", token=agent)
            self.assertEqual(st, 200, status_after)
            self.assertIsNone(status_after["day_budget"])
        finally:
            if old_cap is None:
                os.environ.pop(pfc_hub.AGENT_DAY_CAPACITY_ENV, None)
            else:
                os.environ[pfc_hub.AGENT_DAY_CAPACITY_ENV] = old_cap
            with self.hub._connect() as conn:
                conn.execute("DELETE FROM timeline_days WHERE date=?", (day,))
                for table in ("agent_proposals", "plan_context", "profile_context", "agent_runs"):
                    conn.execute(f"DELETE FROM {table}")

    def test_29_external_agent_onboarding_guide_and_managed_clients(self):
        """外部 Agent 接入包：仅 admin/obsidian 签发/列表/撤销专用令牌，guide 可读，撤销立即 401，旧权限不放宽。"""
        day = datetime.now().date().isoformat()

        def redeem(name: str, source: str) -> dict:
            st, code_body = self.req("POST", "/api/v1/pair/codes", {}, self.admin)
            self.assertEqual(st, 200, code_body)
            st, dev = self.req("POST", "/api/v1/pair/redeem", {
                "code": code_body["code"], "device_name": name, "source": source})
            self.assertEqual(st, 200, dev)
            return dev

        phone = redeem("外部接入测试手机", "android")
        obs = redeem("外部接入测试 Obsidian", "obsidian")
        phone_token, obs_token = phone["device_token"], obs["device_token"]

        # 未认证 401；普通设备（非 admin/obsidian）403；agent 令牌访问管理接口 403 agent_scope_limited
        st, _ = self.req("GET", "/api/v1/agent/clients")
        self.assertEqual(st, 401)
        st, _ = self.req("GET", "/api/v1/agent/clients", token=phone_token)
        self.assertEqual(st, 403)
        st, _ = self.req("POST", "/api/v1/agent/clients", {"name": "不应该成功"}, token=phone_token)
        self.assertEqual(st, 403)
        st, _ = self.req("GET", "/api/v1/agent/clients", token=self.admin)
        self.assertEqual(st, 200)

        # Obsidian 插件令牌可为豆包工作签发专用 source=agent 令牌（明文只返回一次）
        st, created = self.req("POST", "/api/v1/agent/clients", {"name": "豆包工作"}, token=obs_token)
        self.assertEqual(st, 200, created)
        self.assertEqual(created["client"]["name"], "豆包工作")
        self.assertEqual(created["client"]["source"], "agent")
        self.assertTrue(created["token"].startswith("pfc_dev_"))
        self.assertIn("只显示这一次", created["notice"])
        self.assertIn("个人 Agent 指令", created["notice"])
        self.assertNotIn("token_hash", created["client"])
        agent_token = created["token"]
        client_id = created["client"]["id"]

        # admin 亦可签发另一个外部 Agent（WorkBuddy）
        st, created2 = self.req("POST", "/api/v1/agent/clients", {"name": "WorkBuddy"}, token=self.admin)
        self.assertEqual(st, 200, created2)
        client2_id = created2["client"]["id"]
        self.assertEqual(created2["client"]["name"], "WorkBuddy")

        # 列表不泄露任何明文令牌或哈希
        st, listing = self.req("GET", "/api/v1/agent/clients", token=obs_token)
        self.assertEqual(st, 200, listing)
        self.assertIn(client_id, [c["id"] for c in listing["clients"]])
        self.assertIn(client2_id, [c["id"] for c in listing["clients"]])
        raw_listing = json.dumps(listing, ensure_ascii=False)
        self.assertNotIn(agent_token, raw_listing)
        self.assertNotIn(created2["token"], raw_listing)
        self.assertNotIn("token_hash", raw_listing)
        for c in listing["clients"]:
            self.assertEqual(set(c.keys()), {"id", "name", "source", "created_at", "last_seen_at"})

        # Agent 令牌访问管理接口仍被最小权限拦截
        st, err = self.req("GET", "/api/v1/agent/clients", token=agent_token)
        self.assertEqual(st, 403)
        self.assertEqual(err["error"]["code"], "agent_scope_limited")
        st, err = self.req("POST", "/api/v1/agent/clients", {"name": "自扩容"}, token=agent_token)
        self.assertEqual(st, 403)
        self.assertEqual(err["error"]["code"], "agent_scope_limited")

        # 指南：任何已认证角色可读，JSON/Markdown 均可用，且不含真实令牌/用户数据
        st, _ = self.req("GET", "/api/v1/agent/guide")
        self.assertEqual(st, 401)
        st, guide = self.req("GET", "/api/v1/agent/guide", token=agent_token)
        self.assertEqual(st, 200, guide)
        self.assertEqual(guide["name"], "PFC 外部 Agent 接入指南")
        self.assertEqual(guide["api_version"], pfc_hub.API_VERSION)
        paths = {e["path"] for e in guide["endpoints"]}
        self.assertIn("/api/v1/agent/guide", paths)
        self.assertIn("/api/v1/agent/context", paths)
        self.assertIn("/api/v1/agent/proposals", paths)
        self.assertIn("/api/v1/agent/day-plan", paths)
        workflow_text = "\n".join(guide["workflow"])
        self.assertIn("day_budget", workflow_text)
        self.assertIn("最多 5 条", workflow_text)
        self.assertIn("pending", workflow_text)
        conversation_text = "\n".join(guide["conversation_workflow"])
        self.assertIn("提醒我", conversation_text)
        self.assertIn("待确认建议", conversation_text)
        self.assertIn("不要重复新建", conversation_text)
        self.assertIn("只读询问", conversation_text)
        self.assertIn("个人对话模式", guide["markdown"])
        self.assertIn("<PFC_HUB_URL>", guide["conversation_prompt_template"])
        self.assertIn("提醒我", guide["conversation_prompt_template"])
        self.assertIn("decision", "\n".join(guide["safety"]["forbidden_actions"]))
        self.assertIn("Vault", guide["safety"]["boundary"])
        self.assertIn("<PFC_HUB_URL>", guide["schedule_prompt_template"])
        self.assertIn("<专用_AGENT_令牌>", guide["schedule_prompt_template"])
        self.assertIn("timeEstimate", "\n".join(guide["proposal_fields"]["patch_keys"]))
        self.assertTrue(guide["markdown"].startswith("# PFC 外部 Agent 接入指南"))
        self.assertIn("/api/v1/agent/guide?format=markdown", guide["markdown"])
        self.assertIn("remaining_minutes", guide["markdown"])
        self.assertIn("decision", guide["markdown"])
        serialized_guide = json.dumps(guide, ensure_ascii=False)
        self.assertNotIn(agent_token, serialized_guide)
        self.assertNotIn(created2["token"], serialized_guide)

        # Markdown 格式返回纯文本
        md_req = urllib.request.Request(self.base + "/api/v1/agent/guide?format=markdown")
        md_req.add_header("Authorization", f"Bearer {agent_token}")
        with urllib.request.urlopen(md_req, timeout=5) as resp:
            self.assertEqual(resp.status, 200)
            self.assertIn("text/markdown", resp.headers.get("Content-Type", ""))
            md = resp.read().decode("utf-8")
        self.assertTrue(md.startswith("# PFC 外部 Agent 接入指南"))
        self.assertIn("## 每次定时任务的标准流程", md)
        self.assertIn("## 个人对话模式（主动管理 PFC）", md)
        self.assertIn("<PFC_HUB_URL>", guide["schedule_prompt_template"])

        # 专用 Agent 令牌：guide/context/proposals/status 的正常路径可用，原始数据仍 403
        st, ctx = self.req("GET", f"/api/v1/agent/context?date={day}", token=agent_token)
        self.assertEqual(st, 200, ctx)
        self.assertIn("day_budget", ctx)
        st, st_body = self.req("GET", f"/api/v1/agent/status?date={day}", token=agent_token)
        self.assertEqual(st, 200, st_body)
        st, err = self.req("GET", f"/api/v1/timeline/{day}", token=agent_token)
        self.assertEqual(st, 403)
        self.assertEqual(err["error"]["code"], "agent_scope_limited")

        st, prop = self.req("POST", "/api/v1/agent/proposals", {
            "kind": "advice",
            "title": "外部 Agent 测试建议",
            "rationale": "读取 day_budget 后提醒用户留出余量。",
            "evidence": ["day_budget:remaining_minutes"],
        }, agent_token)
        self.assertEqual(st, 200, prop)
        self.assertEqual(prop["proposal"]["source"], "agent")
        self.assertEqual(prop["proposal"]["status"], "pending")
        prop_id = prop["proposal"]["id"]
        # agent 不能替用户决策
        st, err = self.req("POST", f"/api/v1/agent/proposals/{prop_id}/decision", {"decision": "applied"}, agent_token)
        self.assertEqual(st, 403)

        # 撤销：仅可撤销 source=agent 的客户端；不得误伤其他设备
        st, err = self.req("DELETE", f"/api/v1/agent/clients/{phone['device_id']}", token=obs_token)
        self.assertEqual(st, 404, err)
        st, _ = self.req("GET", "/api/v1/auth/me", token=phone_token)
        self.assertEqual(st, 200, "撤销外部 Agent 不得影响普通设备")
        st, rev = self.req("DELETE", f"/api/v1/agent/clients/{client_id}", token=obs_token)
        self.assertEqual(st, 200, rev)
        self.assertEqual(rev["client_id"], client_id)
        self.assertTrue(rev["revoked"])
        st, rev_again = self.req("DELETE", f"/api/v1/agent/clients/{client_id}", token=obs_token)
        self.assertEqual(st, 200, rev_again)
        self.assertFalse(rev_again["revoked"])
        st, listing2 = self.req("GET", "/api/v1/agent/clients", token=obs_token)
        self.assertEqual(st, 200)
        self.assertNotIn(client_id, [c["id"] for c in listing2["clients"]])
        self.assertIn(client2_id, [c["id"] for c in listing2["clients"]])
        # 旧令牌立即失效
        st, _ = self.req("GET", f"/api/v1/agent/context?date={day}", token=agent_token)
        self.assertEqual(st, 401)
        st, _ = self.req("GET", "/api/v1/agent/guide", token=agent_token)
        self.assertEqual(st, 401)
        st, _ = self.req("POST", "/api/v1/agent/proposals", {
            "kind": "advice", "title": "撤销后的请求", "rationale": "应失败", "evidence": ["x"]}, agent_token)
        self.assertEqual(st, 401)
        # 另一个外部客户端不受影响；清理测试提案与客户端
        st, _ = self.req("GET", "/api/v1/agent/context", token=created2["token"])
        self.assertEqual(st, 200)
        st, _ = self.req("DELETE", f"/api/v1/agent/clients/{client2_id}", token=self.admin)
        self.assertEqual(st, 200)
        st, _ = self.req("POST", f"/api/v1/agent/proposals/{prop_id}/decision", {"decision": "rejected"}, self.admin)
        self.assertEqual(st, 200)
        with self.hub._connect() as conn:
            conn.execute("DELETE FROM agent_proposals WHERE id=?", (prop_id,))
            conn.execute("DELETE FROM devices WHERE id IN (?,?,?,?)", (
                phone["device_id"], obs["device_id"], client_id, client2_id))

    def test_30_obsidian_owner_can_create_pair_code_for_onboarding(self):
            """已配对的 Obsidian 主人设备可在插件内生成配对码给电脑/手机；旧码作废；普通设备和 Agent 令牌无权生成。"""
            def redeem(name: str, source: str) -> dict:
                st, code_body = self.req("POST", "/api/v1/pair/codes", {}, self.admin)
                self.assertEqual(st, 200, code_body)
                st, dev = self.req("POST", "/api/v1/pair/redeem", {
                    "code": code_body["code"], "device_name": name, "source": source})
                self.assertEqual(st, 200, dev)
                return dev

            obs = redeem("新用户 Obsidian", "obsidian")
            phone = redeem("新用户手机", "android")
            obs_token, phone_token = obs["device_token"], phone["device_token"]

            # 未认证 401；普通设备 403；Obsidian 主人设备可生成
            st, _ = self.req("POST", "/api/v1/pair/codes", {})
            self.assertEqual(st, 401)
            st, _ = self.req("POST", "/api/v1/pair/codes", {}, phone_token)
            self.assertEqual(st, 403)
            st, code1 = self.req("POST", "/api/v1/pair/codes", {}, obs_token)
            self.assertEqual(st, 200, code1)
            self.assertRegex(code1["code"], r"^\d{6}$")
            self.assertTrue(code1["expires_at"])
            st, code2 = self.req("POST", "/api/v1/pair/codes", {}, obs_token)
            self.assertEqual(st, 200, code2)
            self.assertRegex(code2["code"], r"^\d{6}$")
            if code2["code"] == code1["code"]:
                st, code2 = self.req("POST", "/api/v1/pair/codes", {}, obs_token)
                self.assertEqual(st, 200, code2)
            # 生成新码后旧码立即失效，只有最新码可兑换
            st, err = self.req("POST", "/api/v1/pair/redeem", {"code": code1["code"], "device_name": "旧码设备"})
            self.assertEqual(st, 400, err)
            st, desktop = self.req("POST", "/api/v1/pair/redeem", {
                "code": code2["code"], "device_name": "新用户 Windows 电脑", "source": "desktop"})
            self.assertEqual(st, 200, desktop)
            self.assertEqual(desktop["device_name"], "新用户 Windows 电脑")
            self.assertTrue(desktop["device_token"].startswith("pfc_dev_"))

            # admin 仍可生成；agent 专用令牌仍被最小权限拦截
            st, admin_code = self.req("POST", "/api/v1/pair/codes", {}, self.admin)
            self.assertEqual(st, 200, admin_code)
            st, agent_created = self.req("POST", "/api/v1/agent/clients", {"name": "不该能配对的 Agent"}, token=obs_token)
            self.assertEqual(st, 200, agent_created)
            st, err = self.req("POST", "/api/v1/pair/codes", {}, agent_created["token"])
            self.assertEqual(st, 403, err)
            self.assertEqual(err["error"]["code"], "agent_scope_limited")


class MifitAdapterTests(unittest.TestCase):
    """非 demo 模式下，用假 mifit 桥验证二维码登录状态机与导出入库。"""

    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        cls.fake = Path(cls.tmp.name) / "fake_bridge.py"
        cls.fake.write_text(FAKE_BRIDGE, encoding="utf-8")
        cls.orig_bridge = pfc_hub.MIFIT_BRIDGE
        pfc_hub.MIFIT_BRIDGE = cls.fake
        os.environ["PFC_MIFIT_PYTHON"] = sys.executable
        cls.httpd, cls.hub = pfc_hub.create_server(
            "127.0.0.1", 0, str(Path(cls.tmp.name) / "data"), "mifit-secret", False
        )
        cls.base = f"http://127.0.0.1:{cls.httpd.server_address[1]}"
        cls.thread = threading.Thread(target=cls.httpd.serve_forever, daemon=True)
        cls.thread.start()
        status, body = cls.req("POST", "/api/v1/bootstrap", {"setup_secret": "mifit-secret"})
        assert status == 200, body
        cls.admin = body["admin_token"]

    @classmethod
    def tearDownClass(cls):
        cls.httpd.shutdown()
        cls.httpd.server_close()
        pfc_hub.MIFIT_BRIDGE = cls.orig_bridge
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

    def test_15_mifit_login_state_machine(self):
        st, body = self.req("GET", "/api/v1/sources", token=self.admin)
        self.assertEqual(st, 200, body)
        self.assertEqual(body["adapters"]["xiaomi"]["adapter"], "mifit")
        self.assertTrue(body["adapters"]["xiaomi"]["mifit"]["available"])
        self.assertFalse(body["adapters"]["xiaomi"]["mifit"]["logged_in"])

        st, start = self.req("POST", "/api/v1/sources/xiaomi/login/start", {}, self.admin)
        self.assertEqual(st, 200, start)
        login_id = start["login_id"]
        self.assertTrue(start["qr_png_base64"].startswith("iVBOR"))
        self.assertNotIn("lp_url", json.dumps(start))

        session = {}
        for _ in range(60):
            st, session = self.req("GET", f"/api/v1/sources/xiaomi/login/status?login_id={login_id}", token=self.admin)
            self.assertEqual(st, 200, session)
            if session["status"] != "pending":
                break
            threading.Event().wait(0.1)
        self.assertEqual(session["status"], "success", session)
        self.assertTrue((self.hub.secrets_dir / "xiaomi_session.json").exists())
        marker = json.loads((self.hub.secrets_dir / "xiaomi_session.json").read_text(encoding="utf-8"))
        self.assertEqual(marker["adapter"], "mifit")
        self.assertEqual(marker["region"], "CN")
        self.assertNotIn("passToken", json.dumps(marker))

        st, body = self.req("GET", "/api/v1/sources", token=self.admin)
        self.assertEqual(st, 200, body)
        self.assertTrue(body["adapters"]["xiaomi"]["mifit"]["logged_in"])
        health = [row for row in body["sources"] if row["source"] == "health"]
        self.assertTrue(health and health[0]["status"] == "ok", body["sources"])

    def test_16_mifit_export_ingests_sleep_and_workout(self):
        (self.hub.mifit_dir / "session.json").write_text("{}", encoding="utf-8")
        day = (datetime.now() - timedelta(days=1)).date().isoformat()
        st, res = self.req("POST", "/api/v1/sources/xiaomi/sync", {"days": 3}, self.admin)
        self.assertEqual(st, 200, res)
        self.assertGreaterEqual(res["events"], 2, res)
        with self.hub._connect() as conn:
            rows = [dict(r) for r in conn.execute("SELECT * FROM events WHERE source='mifit'").fetchall()]
        types = {r["type"] for r in rows}
        self.assertEqual(types, {"health", "workout"})
        health = [r for r in rows if r["type"] == "health"][0]
        payload = json.loads(health["payload_json"])
        self.assertEqual(payload["hours"], 7.5)
        self.assertEqual(payload["steps"], 8123)
        st, tl = self.req("GET", f"/api/v1/timeline/{day}", token=self.admin)
        self.assertEqual(st, 200, tl)
        sleep = [i for i in tl["items"] if i["kind"] == "sleep"]
        self.assertTrue(sleep, tl["items"])
        self.assertIn("7 小时 30 分", sleep[0]["summary"])
        self.assertIn("步数 8123", sleep[0]["summary"])
        self.assertEqual(tl["summary"]["steps"], 8123)
        workout = [i for i in tl["items"] if i["kind"] == "workout"]
        self.assertTrue(workout, tl["items"])

    def test_17_mifit_auth_required_marks_stale(self):
        session_file = self.hub.mifit_dir / "session.json"
        session_file.unlink(missing_ok=True)
        st, res = self.req("POST", "/api/v1/sources/xiaomi/sync", {"days": 2}, self.admin)
        self.assertEqual(st, 409, res)
        self.assertEqual(res["error"]["code"], "auth_required")
        st, body = self.req("GET", "/api/v1/sources", token=self.admin)
        health = [row for row in body["sources"] if row["source"] == "health"][0]
        self.assertEqual(health["status"], "stale")

    def test_18_mifit_pending_expiry_uses_absolute_time(self):
        login_id = "xlog_expired_utc"
        with self.hub._connect() as conn:
            conn.execute(
                "INSERT INTO source_sessions(id, kind, status, expires_at, created_at, updated_at, detail) VALUES (?,?,?,?,?,?,?)",
                (login_id, "xiaomi", "pending", "2020-01-01T00:00:00+00:00", "2020-01-01T00:00:00+00:00", "2020-01-01T00:00:00+00:00", "test"),
            )
        out = self.hub.get_xiaomi_login(login_id)
        self.assertEqual(out["status"], "expired")
        with self.hub._connect() as conn:
            row = conn.execute("SELECT status FROM source_sessions WHERE id=?", (login_id,)).fetchone()
        self.assertEqual(row["status"], "expired")

    def test_19_mifit_scheduler_runs_at_most_every_ten_minutes(self):
        (self.hub.mifit_dir / "session.json").write_text("{}", encoding="utf-8")
        log = self.hub.mifit_dir / "export.log"
        log.unlink(missing_ok=True)
        self.hub._mifit_last_attempt = 0.0
        self.hub._mifit_auth_failed = False
        self.hub._maybe_mifit_sync()
        self.assertEqual(len(log.read_text(encoding="utf-8").splitlines()), 1)
        self.hub._maybe_mifit_sync()
        self.assertEqual(len(log.read_text(encoding="utf-8").splitlines()), 1, "10 分钟内不应重复拉取")
        self.hub._mifit_last_attempt = 0.0
        self.hub._mifit_auth_failed = True
        self.hub._maybe_mifit_sync()
        self.assertEqual(len(log.read_text(encoding="utf-8").splitlines()), 1, "会话失效后不再自动重试")

    def test_20_web_login_with_username_password(self):
        st, body = self.req("GET", "/api/v1/web/auth")
        self.assertEqual(st, 200)
        self.assertFalse(body["configured"])
        st, body = self.req("POST", "/api/v1/web/login", {"username": "lucas", "password": "whatever123"})
        self.assertEqual(st, 409)
        self.assertEqual(body["error"]["code"], "web_login_not_configured")
        # 仅 admin 可设置；弱密码拒绝
        st, _ = self.req("PUT", "/api/v1/web/password", {"username": "lucas", "password": "Password123"}, None)
        self.assertEqual(st, 401)
        st, body = self.req("PUT", "/api/v1/web/password", {"username": "lucas", "password": "short"}, self.admin)
        self.assertEqual(st, 400)
        st, body = self.req("PUT", "/api/v1/web/password", {"username": "lucas", "password": "Pfc-Web-2026!"}, self.admin)
        self.assertEqual(st, 200, body)
        self.assertTrue(body["configured"])
        st, body = self.req("GET", "/api/v1/web/auth")
        self.assertTrue(body["configured"])
        # 凭据文件不存明文密码
        auth_file = self.hub.secrets_dir / "web_auth.json"
        raw = auth_file.read_text(encoding="utf-8")
        self.assertNotIn("Pfc-Web-2026!", raw)
        stored = json.loads(raw)
        self.assertGreaterEqual(stored["accounts"][0]["iterations"], 100000)
        # 错误密码
        st, body = self.req("POST", "/api/v1/web/login", {"username": "lucas", "password": "wrong-password"})
        self.assertEqual(st, 401)
        self.assertEqual(body["error"]["code"], "invalid_credentials")
        # 正确登录
        st, body = self.req("POST", "/api/v1/web/login", {"username": "lucas", "password": "Pfc-Web-2026!"})
        self.assertEqual(st, 200, body)
        token = body["token"]
        self.assertTrue(token.startswith("pfc_web_"))
        self.assertEqual(body["role"], "web")
        st, me = self.req("GET", "/api/v1/auth/me", token=token)
        self.assertEqual(st, 200)
        self.assertEqual(me["auth"]["role"], "web")
        self.assertEqual(me["auth"]["username"], "lucas")
        # 可读
        day = datetime.now().astimezone().date().isoformat()
        st, tl = self.req("GET", f"/api/v1/timeline/{day}", token=token)
        self.assertEqual(st, 200)
        st, status = self.req("GET", "/api/v1/status", token=token)
        self.assertEqual(st, 200)
        st, days = self.req("GET", "/api/v1/days?limit=5", token=token)
        self.assertEqual(st, 200)
        # 只读：管理操作/上报/写操作拒绝
        st, _ = self.req("GET", "/api/v1/devices", token=token)
        self.assertEqual(st, 403)
        st, _ = self.req("POST", "/api/v1/ingest/batch", {"events": []}, token)
        self.assertEqual(st, 403)
        st, _ = self.req("PUT", "/api/v1/reminders", {"window_start": day + "T00:00:00+08:00",
                                                     "window_end": day + "T23:59:59+08:00", "items": []}, token)
        self.assertEqual(st, 403)
        # 过期会话无效
        with self.hub._connect() as conn:
            conn.execute("UPDATE web_sessions SET expires_at=? WHERE token_hash=?",
                         ("2020-01-01T00:00:00+08:00", pfc_hub.sha256_hex(token)))
        st, _ = self.req("GET", "/api/v1/auth/me", token=token)
        self.assertEqual(st, 401)
        # 重新登录后登出即失效
        st, body = self.req("POST", "/api/v1/web/login", {"username": "lucas", "password": "Pfc-Web-2026!"})
        self.assertEqual(st, 200)
        token2 = body["token"]
        st, _ = self.req("GET", "/api/v1/auth/me", token=token2)
        self.assertEqual(st, 200)
        st, _ = self.req("POST", "/api/v1/web/logout", {}, token2)
        self.assertEqual(st, 200)
        st, _ = self.req("GET", "/api/v1/auth/me", token=token2)
        self.assertEqual(st, 401)
        # 改密后旧会话全部吊销
        st, body = self.req("POST", "/api/v1/web/login", {"username": "lucas", "password": "Pfc-Web-2026!"})
        token3 = body["token"]
        self.req("PUT", "/api/v1/web/password", {"username": "lucas", "password": "Pfc-Web-2027!"}, self.admin)
        st, _ = self.req("GET", "/api/v1/auth/me", token=token3)
        self.assertEqual(st, 401)
        st, _ = self.req("POST", "/api/v1/web/login", {"username": "lucas", "password": "Pfc-Web-2026!"})
        self.assertEqual(st, 401)
        st, body = self.req("POST", "/api/v1/web/login", {"username": "lucas", "password": "Pfc-Web-2027!"})
        self.assertEqual(st, 200)

    def test_21_reset_cloud_data(self):
        def pair(name, source):
            st, code = self.req("POST", "/api/v1/pair/codes", {}, self.admin)
            self.assertEqual(st, 200, code)
            st, dev = self.req("POST", "/api/v1/pair/redeem",
                               {"code": code["code"], "device_name": name, "source": source})
            self.assertEqual(st, 200, dev)
            return dev

        vault_dev = pair("测试 Obsidian", "obsidian")
        phone_dev = pair("测试手机", "android")
        now = datetime.now().astimezone()
        day = now.date().isoformat()
        events = [
            {"event_id": f"rst-{i}", "type": "location", "ts": (now - timedelta(minutes=30 - i)).isoformat(),
             "source": "android", "payload": {"place": "家", "lat": 22.54, "lon": 114.05}}
            for i in range(3)
        ]
        st, res = self.req("POST", "/api/v1/ingest/batch", {"events": events}, self.admin)
        self.assertEqual(st, 200, res)
        st, _ = self.req("GET", f"/api/v1/timeline/{day}", token=self.admin)
        self.assertEqual(st, 200)
        st, _ = self.req("PUT", "/api/v1/reminders",
                         {"window_start": day + "T00:00:00+08:00", "window_end": day + "T23:59:59+08:00", "items": []},
                         self.admin)
        self.assertEqual(st, 200)
        st, _ = self.req("PUT", "/api/v1/plan-context", {"tasks": [], "projects": [], "tags": []}, self.admin)
        self.assertEqual(st, 200)
        st, _ = self.req("POST", f"/api/v1/agent/brief/{day}", {"kind": "rule"}, self.admin)
        self.assertEqual(st, 200)
        # 网页会话 + 小米健康会话
        st, _ = self.req("PUT", "/api/v1/web/password", {"username": "lucas", "password": "Reset-Check-2026!"}, self.admin)
        self.assertEqual(st, 200)
        st, wlogin = self.req("POST", "/api/v1/web/login", {"username": "lucas", "password": "Reset-Check-2026!"})
        self.assertEqual(st, 200, wlogin)
        web_token = wlogin["token"]
        (self.hub.secrets_dir / "xiaomi_session.json").write_text(json.dumps({"adapter": "mifit"}), encoding="utf-8")
        (self.hub.mifit_dir / "session.json").write_text("{}", encoding="utf-8")
        self.assertTrue(list(self.hub.files_dir.glob("*.json")), "时间轴归档文件已生成")

        def rows(table):
            with self.hub._connect() as conn:
                return conn.execute(f"SELECT COUNT(*) c FROM {table}").fetchone()["c"]

        # 权限：无效/手机/web 令牌都拒绝；非法 scope 400
        st, _ = self.req("POST", "/api/v1/admin/reset", {"scope": "data"})
        self.assertEqual(st, 401)
        st, _ = self.req("POST", "/api/v1/admin/reset", {"scope": "data"}, phone_dev["device_token"])
        self.assertEqual(st, 403)
        st, _ = self.req("POST", "/api/v1/admin/reset", {"scope": "data"}, web_token)
        self.assertEqual(st, 403)
        st, _ = self.req("POST", "/api/v1/admin/reset", {"scope": "everything"}, vault_dev["device_token"])
        self.assertEqual(st, 400)
        self.assertGreater(rows("events"), 0, "非法请求不应清数据")

        # scope=data：清空事件与衍生数据；设备/网页会话/小米会话保留
        st, body = self.req("POST", "/api/v1/admin/reset", {"scope": "data"}, vault_dev["device_token"])
        self.assertEqual(st, 200, body)
        self.assertTrue(body["ok"])
        self.assertEqual(body["scope"], "data")
        for table in ("events", "timeline_days", "daily_snapshots", "drafts", "reminders", "plan_context", "source_status"):
            self.assertEqual(rows(table), 0, f"{table} 应被清空")
        self.assertEqual(list(self.hub.files_dir.glob("*.json")), [])
        self.assertGreaterEqual(body["removed"]["events"], 3)
        self.assertGreaterEqual(body["removed"]["timeline_days"], 1)
        self.assertGreaterEqual(body["removed"]["files"], 1)
        self.assertTrue((self.hub.secrets_dir / "xiaomi_session.json").exists())
        self.assertTrue((self.hub.mifit_dir / "session.json").exists())
        st, me = self.req("GET", "/api/v1/auth/me", token=web_token)
        self.assertEqual(st, 200, me)
        st, me = self.req("GET", "/api/v1/auth/me", token=phone_dev["device_token"])
        self.assertEqual(st, 200, me)
        st, tl = self.req("GET", f"/api/v1/timeline/{day}", token=vault_dev["device_token"])
        self.assertEqual(st, 200, tl)
        self.assertEqual(tl["items"], [], "重置后时间轴为空")
        st, devs = self.req("GET", "/api/v1/devices", token=self.admin)
        self.assertEqual([d["revoked_at"] for d in devs["devices"] if d["id"] in (vault_dev["device_id"], phone_dev["device_id"])],
                         [None, None])

        # 再写入一些数据，然后用 scope=full
        st, res = self.req("POST", "/api/v1/ingest/batch", {"events": events}, self.admin)
        self.assertEqual(st, 200, res)
        st, _ = self.req("POST", "/api/v1/pair/codes", {}, self.admin)
        self.assertEqual(st, 200)
        self.req("POST", f"/api/v1/agent/brief/{day}", {"kind": "rule"}, self.admin)
        st, body = self.req("POST", "/api/v1/admin/reset", {"scope": "full"}, vault_dev["device_token"])
        self.assertEqual(st, 200, body)
        self.assertEqual(body["scope"], "full")
        self.assertGreaterEqual(body["removed"]["devices_revoked"], 1)
        self.assertGreaterEqual(body["removed"]["web_sessions_revoked"], 1)
        self.assertEqual(body["removed"]["xiaomi_session"], 1)
        for table in ("events", "timeline_days", "daily_snapshots", "drafts", "reminders", "plan_context",
                      "source_status", "pairing_codes", "source_sessions"):
            self.assertEqual(rows(table), 0, f"{table} 应被清空")
        self.assertFalse((self.hub.secrets_dir / "xiaomi_session.json").exists())
        self.assertFalse((self.hub.mifit_dir / "session.json").exists())
        # 调用方（Obsidian 插件）令牌仍有效，其它设备与网页会话被吊销
        st, me = self.req("GET", "/api/v1/auth/me", token=vault_dev["device_token"])
        self.assertEqual(st, 200, me)
        self.assertEqual(me["auth"]["role"], "device")
        st, _ = self.req("GET", "/api/v1/auth/me", token=phone_dev["device_token"])
        self.assertEqual(st, 401)
        st, _ = self.req("GET", "/api/v1/timeline/" + day, token=web_token)
        self.assertEqual(st, 401)
        st, me = self.req("GET", "/api/v1/auth/me", token=self.admin)
        self.assertEqual(st, 200, me)
        # admin 也可调用；审计记录存在
        st, body = self.req("POST", "/api/v1/admin/reset", {"scope": "data"}, self.admin)
        self.assertEqual(st, 200, body)
        with self.hub._connect() as conn:
            audits = conn.execute("SELECT action, detail FROM audit WHERE action='admin.reset' ORDER BY id DESC LIMIT 1").fetchone()
        self.assertIsNotNone(audits)
        self.assertIn('"scope": "data"', audits["detail"])

    def test_22_web_multi_accounts(self):
        """网页端支持多个账号（Nangua / Guoli 场景）：新增、各自登录、改密只吊销自己、删除即失效、兼容旧单账号文件。"""
        for existing in ("lucas", "legacy"):
            self.req("DELETE", f"/api/v1/web/password?username={existing}", None, self.admin)
        st, body = self.req("PUT", "/api/v1/web/password", {"username": "Nangua", "password": "guaguaguoguo1998"}, self.admin)
        self.assertEqual(st, 200, body)
        self.assertEqual(body["usernames"], ["Nangua"])
        st, body = self.req("PUT", "/api/v1/web/password", {"username": "Guoli", "password": "guaguaguoguo1998"}, self.admin)
        self.assertEqual(st, 200, body)
        self.assertEqual(sorted(body["usernames"]), ["Guoli", "Nangua"])
        raw = (self.hub.secrets_dir / "web_auth.json").read_text(encoding="utf-8")
        self.assertNotIn("guaguaguoguo1998", raw)
        self.assertEqual(len(json.loads(raw)["accounts"]), 2)
        st, status = self.req("GET", "/api/v1/web/auth")
        self.assertTrue(status["configured"])
        self.assertNotIn("Nangua", json.dumps(status, ensure_ascii=False))
        # 两个账号都能登录（用户名大小写不敏感），各自会话独立
        st, a = self.req("POST", "/api/v1/web/login", {"username": "Nangua", "password": "guaguaguoguo1998"})
        self.assertEqual(st, 200, a)
        self.assertEqual(a["username"], "Nangua")
        st, b = self.req("POST", "/api/v1/web/login", {"username": "guoli", "password": "guaguaguoguo1998"})
        self.assertEqual(st, 200, b)
        self.assertEqual(b["username"], "Guoli")
        self.assertNotEqual(a["token"], b["token"])
        st, me = self.req("GET", "/api/v1/auth/me", token=b["token"])
        self.assertEqual(me["auth"]["username"], "Guoli")
        # 改 Nangua 密码：只吊销 Nangua 的旧会话，Guoli 仍有效
        st, _ = self.req("PUT", "/api/v1/web/password", {"username": "Nangua", "password": "NewPass-2026!"}, self.admin)
        self.assertEqual(st, 200)
        st, _ = self.req("GET", "/api/v1/auth/me", token=a["token"])
        self.assertEqual(st, 401)
        st, _ = self.req("GET", "/api/v1/auth/me", token=b["token"])
        self.assertEqual(st, 200)
        st, _ = self.req("POST", "/api/v1/web/login", {"username": "Nangua", "password": "NewPass-2026!"})
        self.assertEqual(st, 200)
        # 删除 Guoli：其会话立即失效，无法再登录，Nangua 仍在
        st, body = self.req("DELETE", "/api/v1/web/password?username=Guoli", None, self.admin)
        self.assertEqual(st, 200, body)
        self.assertEqual(body["usernames"], ["Nangua"])
        st, _ = self.req("GET", "/api/v1/auth/me", token=b["token"])
        self.assertEqual(st, 401)
        st, _ = self.req("POST", "/api/v1/web/login", {"username": "Guoli", "password": "guaguaguoguo1998"})
        self.assertEqual(st, 401)
        st, _ = self.req("DELETE", "/api/v1/web/password?username=Guoli", None, self.admin)
        self.assertEqual(st, 404)
        st, _ = self.req("DELETE", "/api/v1/web/password?username=Nangua", None, None)
        self.assertEqual(st, 401)
        # 旧版单账号 web_auth.json 直接可用（自动兼容）
        legacy_salt = "ab" * 16
        legacy_hash = pfc_hub.PfcHub._hash_web_password("LegacyPass-1", legacy_salt, 1000)
        (self.hub.secrets_dir / "web_auth.json").write_text(json.dumps(
            {"username": "legacy", "salt": legacy_salt, "iterations": 1000, "hash": legacy_hash, "updated_at": "2026-12-18T00:00:00+08:00"}),
            encoding="utf-8")
        st, leg = self.req("POST", "/api/v1/web/login", {"username": "legacy", "password": "LegacyPass-1"})
        self.assertEqual(st, 200, leg)
        self.assertEqual(leg["username"], "legacy")



FAKE_BRIDGE = r'''
import argparse, json, sys
from datetime import date, timedelta
from pathlib import Path
p = argparse.ArgumentParser(); sub = p.add_subparsers(dest="cmd", required=True)
s = sub.add_parser("login-start"); s.add_argument("--state", required=True)
w = sub.add_parser("login-wait"); w.add_argument("--state", required=True); w.add_argument("--timeout", default="170")
q = sub.add_parser("login-status"); q.add_argument("--state", required=True)
e = sub.add_parser("export"); e.add_argument("--state", required=True); e.add_argument("--days", default="3")
a = p.parse_args(); state = Path(getattr(a, "state", "."))
if a.cmd == "login-start":
    (state / "login.json").write_text(json.dumps({"lp_url": "https://example.invalid/lp", "expires_at": "2099-01-01T00:00:00+00:00"}), encoding="utf-8")
    print(json.dumps({"ok": True, "status": "pending", "login_url": "https://example.invalid/qr", "qr_png_base64": "iVBORw0KGgoAAAANSUhEUg==", "expires_at": "2099-01-01T00:00:00+08:00"}))
elif a.cmd == "login-wait":
    (state / "session.json").write_text("{}", encoding="utf-8")
    print(json.dumps({"ok": True, "status": "success", "region": "CN", "saved_at": "2026-12-18T20:00:00+08:00"}))
elif a.cmd == "login-status":
    print(json.dumps({"ok": True, "logged_in": (state / "session.json").exists(), "region": "CN", "pending": False}))
elif a.cmd == "export":
    (state / "export.log").open("a", encoding="utf-8").write("x\n")
    if not (state / "session.json").exists():
        print(json.dumps({"ok": False, "status": "auth_required", "message": "尚未登录"})); sys.exit(1)
    day = (date.today() - timedelta(days=1)).isoformat()
    print(json.dumps({"ok": True, "status": "ok", "range": {"from": day, "to": day},
        "sleep": [{"date": day, "asleep_min": 450, "deep_min": 90, "light_min": 300, "rem_min": 60, "awake_min": 20,
                   "avg_hr_bpm": 58, "steps": 8123,
                   "sessions": [{"start": day + "T00:30:00+08:00", "end": day + "T07:30:00+08:00", "asleep_min": 450}]}],
        "workouts": [{"start": day + "T18:00:00+08:00", "end": day + "T18:40:00+08:00", "sport": "running", "minutes": 40}],
        "notes": []}))
'''

class TimelineDigestTests(unittest.TestCase):
    def test_digest_states_blocks_inferences_context_and_patterns(self):
        day = "2026-12-19"
        items = [
            {"kind": "sleep", "title": "睡眠", "start": f"{day}T00:30:00+08:00", "end": f"{day}T07:30:00+08:00"},
            {"kind": "stay", "title": "深圳·家", "start": f"{day}T08:00:00+08:00", "end": f"{day}T09:00:00+08:00", "duration_minutes": 60},
            {"kind": "window_focus", "title": "电脑 · Obsidian", "start": f"{day}T09:00:00+08:00", "end": f"{day}T11:00:00+08:00", "duration_minutes": 120},
            {"kind": "window_focus", "title": "手机 · 微信", "start": f"{day}T13:00:00+08:00", "end": f"{day}T13:40:00+08:00", "duration_minutes": 40},
        ]
        summary = {
            "sleep_minutes": 420, "pc_minutes": 120, "phone_minutes": 40, "stay_minutes": 60,
            "first_place": "深圳·家", "last_place": "深圳·公司", "places_visited": ["深圳·家", "深圳·公司"],
            "trip_minutes": 35, "trip_modes": ["地铁"], "tasks_total": 3, "tasks_done": 2, "voice_count": 1,
            "sources": {"health": "ok", "location": "ok", "usage": "ok"},
        }
        history = [
            {"date": "2026-12-17", "summary": {"sleep_minutes": 360, "first_place": "深圳·家"}, "items": [
                {"kind": "sleep", "title": "睡眠", "start": "2026-12-17T00:10:00+08:00", "end": "2026-12-17T07:00:00+08:00"},
                {"kind": "window_focus", "title": "电脑 · Obsidian", "duration_minutes": 40},
            ]},
            {"date": "2026-12-18", "summary": {"sleep_minutes": 400, "first_place": "深圳·家"}, "items": [
                {"kind": "sleep", "title": "睡眠", "start": "2026-12-18T00:20:00+08:00", "end": "2026-12-18T07:20:00+08:00"},
            ]},
        ]
        d = pfc_hub._timeline_digest(day, summary, items, history)
        self.assertEqual(d["version"], 2)
        self.assertIn("07:30 起床", d["headline"])
        self.assertIn("入睡", d["headline"])
        self.assertIn("睡眠 7 小时", d["brief"])
        self.assertTrue(d.get("brief"))
        self.assertEqual([a["kind"] for a in d["activities"]], ["sleep", "window_focus", "window_focus"])
        self.assertIn("Obsidian", d["activities"][1]["summary"])
        states = {s["label"]: s["value"] for s in d["states"]}
        self.assertEqual(states.get("起床"), "07:30")
        self.assertEqual(states.get("入睡"), "00:30")
        self.assertIn("电脑使用", states.get("主要状态", ""))
        self.assertIn("手机使用", states.get("末次状态", ""))
        morning = next(b for b in d["blocks"] if b["period"] == "上午")
        self.assertIn("电脑使用", morning["text"])
        self.assertIn("Obsidian", morning["text"])
        afternoon = next(b for b in d["blocks"] if b["period"] == "下午")
        self.assertIn("手机使用", afternoon["text"])
        joined_inf = " ".join(d["inferences"])
        self.assertIn("电脑使用", joined_inf)
        self.assertIn("Obsidian", joined_inf)
        self.assertIn("深圳·家 → 深圳·公司", joined_inf)
        self.assertIn("地铁", joined_inf)
        self.assertIn("待办完成 2/3", joined_inf)
        joined_ctx = " ".join(d["context"])
        self.assertIn("周六（周末）", joined_ctx)
        self.assertIn("活动范围：深圳·家 → 深圳·公司", joined_ctx)
        self.assertIn("健康、位置、使用数据齐全", joined_ctx)
        joined_pat = " ".join(d["patterns"])
        self.assertIn("近 2 天平均睡眠", joined_pat)
        self.assertIn("今天多 40 分钟", joined_pat)
        self.assertIn("07:10 起床", joined_pat)
        self.assertIn("深圳·家", joined_pat)

    def test_digest_empty_day(self):
        d = pfc_hub._timeline_digest("2026-12-19", {}, [], [])
        self.assertEqual(d["headline"], "当天暂无事件记录。")
        self.assertEqual(d["states"], [])
        self.assertEqual(d["blocks"], [])
        self.assertIn("暂不足以判断", " ".join(d["inferences"]))
        self.assertIn("连续记录 3 天后", " ".join(d["patterns"]))
        self.assertEqual(d["context"], ["周六（周末）"], "无数据源时不应堆叠缺失数据说明")

    def test_digest_stay_text_has_no_duplicate_prefix(self):
        day = "2026-12-19"
        items = [{"kind": "stay", "title": "深圳湾·公司", "start": f"{day}T09:00:00+08:00", "end": f"{day}T12:00:00+08:00", "duration_minutes": 180}]
        d = pfc_hub._timeline_digest(day, {"stay_minutes": 180}, items, [])
        text = d["blocks"][0]["text"]
        self.assertEqual(text, "在深圳湾·公司停留")
        self.assertNotIn("主要在在", text)
        self.assertIn("在深圳湾·公司停留", d["headline"])
        self.assertNotIn("在在", d["headline"])


if __name__ == "__main__":
    unittest.main(verbosity=2)
