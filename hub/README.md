# PFC Hub（0.2.0）

单用户、零第三方依赖的 Python 3 标准库服务，实现 `contracts/v0` 的最小可用后端：

- 初始化 / 设备配对 / 设备令牌吊销
- 事件批量入库：幂等去重、二次脱敏、拒绝音频
- 每 15 分钟边界自动聚合；按需强制刷新；失败保留上次成功并标 `stale`
- 行程时间轴 / 日快照 / 历史日期 / 数据缺口 / 来源状态
- 提醒计划、白名单计划摘要、规则建议草稿（带 evidence，不自动写回）
- SQLite 数据库备份
- Web 仪表盘：`/`（我的一天 · 行程时间轴）；移动端 PWA 演示：`/m`

## 快速开始

```powershell
# 启动 Hub（本地默认只监听 127.0.0.1:8765，demo 模式允许 loopback 自动登录）
python hub\pfc_hub.py --data hub\data --port 8765

# 另开终端灌入昨天的演示数据（自动 bootstrap）
python hub\seed_demo.py --hub-url http://127.0.0.1:8765 --date 2026-12-17

# 打开仪表盘
# http://127.0.0.1:8765/?date=2026-12-17
```

环境变量：

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `PFC_SETUP_SECRET` | `pfc-demo-setup` | 首次 `/api/v1/bootstrap` 的一次性密钥；正式部署务必修改 |
| `PFC_HUB_HOST` / `PFC_HUB_PORT` | `127.0.0.1` / `8765` | 监听地址；公网部署应放在反代 HTTPS 后 |
| `PFC_HUB_DATA` | `hub/data` | SQLite、时间轴 JSON、备份与本地 secrets 目录（已 gitignore） |
| `PFC_DEMO_MODE` | 开启 | 允许 loopback 调用 `/api/v1/demo/session` 自动取 token；公网部署请加 `--no-demo-mode` |

## 测试

```powershell
python hub\tests\test_hub.py
```

## 说明

- Hub 不写 Vault、不生成 Markdown；Vault 的 `PFC/trace/YYYYMMDD.md` 由 Obsidian 插件归档。
- 录音/音频文件不经过 Hub；只接收 `voice.segment` 文本摘要。
- 生产部署请使用 HTTPS、设置强 `PFC_SETUP_SECRET`、加 `--no-demo-mode`，并定期调用备份接口（备份默认保留最近 30 份，可用 `PFC_BACKUP_KEEP` 调整）；`pfc-setup/templates/cron.example` 提供每日备份任务示例。