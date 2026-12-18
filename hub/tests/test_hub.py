#!/usr/bin/env python3
"""Hub API tests (stdlib unittest; no external deps)."""
from __future__ import annotations

import json
import os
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
        self.assertIn("api/v1/health", mobile)
        self.assertIn('href="./styles.css"', index)
        self.assertIn('src="./app.js"', index)
        self.assertNotIn('src="/app.js"', index)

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

if __name__ == "__main__":
    unittest.main(verbosity=2)