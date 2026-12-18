---
name: pfc-setup
description: 部署、配对、验证、备份与定时运行外置前额叶（PFC / pfc-obsidian）。当用户说“部署并连接外置前额叶”“启动 PFC Hub”“配对 PFC 设备”“检查 PFC 状态/行程时间轴/晨报”“配置 PFC 定时 Agent 规则”时使用。
---

# PFC 部署与联通（pfc-setup）

本 Skill 编排 4 个产物的联通：**Obsidian 插件 `pfc-obsidian`**、**Windows 采集器 `pfc-desktop`**、**移动端 PWA/安卓 `pfc-android`**、**PFC Hub**（ECS 内部服务）。所有脚本零第三方依赖（Python 3.10+），数据契约见仓库 `contracts/v0/CONTRACTS.md`。

> 原则：Hub 与采集端**永远不改 Vault 任务**；唯一写入任务/项目/标签/`PFC/trace` 的是 Obsidian 插件。Agent 只生成带 `evidence` 的建议草稿，不自动写 Todo/日程，必须由用户确认后再写回；底层 Markdown 保持人类与 Agent 可读。

## 路径约定

在本 Skill 目录（仓库内为 `pfc-setup/`）执行：

```bash
PFCCTL="python pfc-setup/scripts/pfcctl.py"
BRIEF="python pfc-setup/scripts/pfc_agent_brief.py"
```

配置默认保存到 `~/.pfc/config.json`（可用 `--config` 或 `PFC_CONFIG` 覆盖），包含 `hub_url`、`token`、`admin_token`、`device_id`。不要把 token 写入 Vault 或 Markdown。

## 1. 预检（doctor）

```bash
python pfc-setup/scripts/pfcctl.py doctor --hub http://127.0.0.1:8765
```

确认 Python 3、Hub `/api/v1/health`、`/api/v1/version`、token 认证。自托管部署还检查 80/443、Caddy、防火墙与磁盘空间。

## 2. 部署 PFC Hub（ECS Linux）

1. 复制仓库 `hub/`、`contracts/`、`desktop/`、`pfc-setup/` 到服务器 `/opt/pfc/`（或直接下载 GitHub 主分支 tarball 解压）。Hub 运行时需要 **Python 3.10+**（如 `/usr/bin/python3.11`）。
2. 创建数据目录 `/srv/pfc/{data,backups,logs,secrets}`；写环境文件 `/etc/pfc/pfc-hub.env`（权限 600，参考 `templates/pfc-hub.env.example`）：生产务必设置强随机 `PFC_SETUP_SECRET`，公网环境加 `--no-demo-mode`，数据目录 `/srv/pfc/data`，只监听 `127.0.0.1:8765`。
3. 安装 systemd 服务：复制 `templates/pfc-hub.service` 到 `/etc/systemd/system/pfc-hub.service`，`systemctl daemon-reload && systemctl enable --now pfc-hub`。
4. HTTPS 反代只反代到 `127.0.0.1:8765`，不直接暴露端口：
   - 有独立子域 DNS 时用 `templates/Caddyfile` 或 nginx。
   - 无子域 DNS 时挂到现有 HTTPS 站点的 `/pfc/` 子路径：参考 `templates/nginx-pfc-subpath.conf`，`nginx -t && systemctl reload nginx`，并确认原站点与同步服务不受影响。Hub 前端已用相对 `api/v1`，`/pfc/` 与 `/pfc/m` 可直接工作。
   - 修改 nginx 前先备份 `/etc/nginx/conf.d/siliconnomad.conf`；不要重复添加 server 块。
5. 初始化 owner：

```bash
PFC_SETUP_SECRET='<强随机密钥>' python pfc-setup/scripts/pfcctl.py bootstrap --hub https://pfc.example.com --save
```

返回的 admin token 仅保存在服务器 `/srv/pfc/secrets/admin_token` 与本机 `~/.pfc/config.json`，不要贴到聊天或 Markdown。
6. 生成设备令牌（每设备一个）：`POST /api/v1/pair/codes`（admin 或已配对的 Obsidian 主人设备可调用）后 `POST /api/v1/pair/redeem`，服务端将结果写入 `/srv/pfc/secrets/device_tokens.json`（600）；也可用 `pfcctl pair`、`pfcctl pair-code`、手机 `/m` 或在已配对 Obsidian 插件设置页生成 6 位码。配对码 10 分钟有效、只能使用一次，生成新码会让旧未使用码失效。

验证：`python pfc-setup/scripts/pfcctl.py doctor --hub https://pfc.example.com --json`，公网 `/pfc/api/v1/health` 返回 `bootstrapped:true`；同时验证主站/同步站点仍可访问。

## 3. 配对设备（pair）

- 自动配对（推荐，本地已有 admin token）：

```bash
python pfc-setup/scripts/pfcctl.py pair --hub http://127.0.0.1:8765 --device-name "Lucas Obsidian" --source obsidian
```

- 手机 / 电脑配对（人工输入 6 位码）：

```bash
python pfc-setup/scripts/pfcctl.py pair-code --hub https://pfc.example.com
# 在手机 /m、Android App 或 Windows 桌面程序的配对码输入框填 6 位码
```

- 新用户也可在已配对的 Obsidian 插件内生成配对码（无需 admin）：设置 → 行程时间轴（PFC Hub）→ 先「测试连接」→「生成配对码」。6 位码 10 分钟内有效、只能使用一次，生成新码后旧码立即失效。

设备令牌可用 `pfcctl devices` 查看，`pfcctl devices --revoke <device_id>` 立即吊销。

## 4. 安装 Obsidian 插件与配置 Hub

```bash
python pfc-setup/scripts/pfcctl.py install-plugin \
  --vault "/path/to/ObsidianVault" \
  --hub-url http://127.0.0.1:8765 \
  --token "<device_token>"
```

- 只复制 `dist/main.js`、`manifest.json`、`styles.css`（若仓库未构建，则回退复制仓库根目录的同名三件套）到 `.obsidian/plugins/pfc-obsidian/`；保留既有 `data.json`，只有传 `--hub-url/--token` 时才更新插件设置中的 Hub 地址与 Token（`--write-token` 是显式写入开关，需与 `--token` 同用；缺 `--token` 会明确报错）。注意 `--token` 同时也是全局 CLI 令牌参数。
- 插件内：侧栏「行程时间轴」或命令“打开行程时间轴”；从 Hub 拉取 15 分钟聚合并在成功后归档到 `PFC/trace/YYYYMMDD.md`（受管区块 + 用户备注）；配置 Hub 后任务变化会防抖自动推送 `reminders`/`plan-context`（白名单，不含备注/附件/转写）；按需 AI 默认关闭，开启后仅在用户手动生成时发请求且零自动写入；`PFC/` 下的 Todo/items/projects/tags 仍由插件按 schema v2 管理。
- 若插件未自动启用：Obsidian → 设置 → 第三方插件 → 启用 `pfc-obsidian`，并在插件设置 → 行程时间轴（PFC Hub）填写 Hub 地址/设备 Token；可点「测试连接」验证，点「生成配对码」给 Windows/Android 配对。只使用本地待办可留空，时间轴会显示三步连接引导卡。

## 5. 安装 Windows 桌面采集器（PFC Desktop 0.2.0）

提供源码运行与打包 exe 两种方式：`python desktop/pfc_desktop_agent.py ...` 或运行 `desktop/build_windows.ps1` 生成的 `PFC Desktop.exe`（支持单实例、托盘、暂停、配对、设置与开机自启）。

```bash
python desktop/pfc_desktop_agent.py --once --hub-url http://127.0.0.1:8765 --token "<device_token>" --json
# 常驻运行（每 10 秒采样窗口，60 秒内合并会话；可选 --ai-export-dir 指定 AI 导出目录）
python desktop/pfc_desktop_agent.py --hub-url http://127.0.0.1:8765 --token "<device_token>" --interval 10 --ai-export-dir "D:/AI导出"
```

采集范围：前台窗口/应用名/空闲（不截屏、不记键盘）、Chrome/Edge 历史只读副本、可选 AI 导出 `.md/.txt` 摘要。失败自动写入 `~/.pfc/queue.jsonl`，网络恢复后自动补传（即使当前没有新事件）。开机自启、配置与日志位置见 `desktop/README.md`；事件契约不变。

## 6. 移动端（PWA / Android APK 0.2.0）

Hub 自带移动端 PWA：`https://<hub-host>/m`（本地 `http://127.0.0.1:8765/m`）。Android 原生 APK（`release/PFC-Android-0.2.0.apk`，包名 `cn.siliconnomad.pfc`）支持 UsageStats、定位、通知白名单、离线队列、行程时间轴、设备配对码/预置令牌与提醒同步（AlarmManager 到点通知，支持取消过期/已完成任务闹钟）；不采集音频；构建与签名见 `android/README.md`。

## 7. 定时 Agent / 规则闭环（只出草稿）

- 生成规则建议（带 evidence，不自动写任务）：

```bash
python pfc-setup/scripts/pfcctl.py brief --hub http://127.0.0.1:8765 --date yesterday --kind morning
```

- 写入 Vault 可读晨报 `PFC/briefs/YYYYMMDD.md`（受管区块 + `## 用户备注`，可重复执行且无变化不重写）：

```bash
python pfc-setup/scripts/pfc_agent_brief.py \
  --hub http://127.0.0.1:8765 --token "<device_token>" \
  --date yesterday --kind morning \
  --vault "/path/to/ObsidianVault"
```

定时建议：
- 每日 07:10 生成昨日复盘晨报（cron/Windows 任务计划程序/Agent 定时任务均可；参考 `templates/cron.example` 与 `templates/register_windows_tasks.ps1`）。
- 周日 20:00 可对当周每天调用 `pfc_agent_brief.py --kind weekly` 汇总。
- Agent 管理待办/日程时：先读 `pfcctl status`、`pfcctl brief` 与 `PFC/trace/YYYYMMDD.md`，提出 1–2 条最小改动，列出 evidence 与将修改的 Markdown 行；**得到用户确认后**才以插件格式（复选框 + `%% pfc: {...} %%`）写入 `PFC/Todo.md` 或让用户在插件中修改。绝不在未经确认时重写任务文件。

## 8. 验证 / 备份 / 升级 / 卸载

```bash
# 全链路只读验证（health / auth / timeline / snapshot / sources / plan-context / reminders / agent brief）
python pfc-setup/scripts/pfcctl.py verify --hub http://127.0.0.1:8765 --json

# 只读预检与下一步计划（不改系统/数据；可检查 Vault 插件安装状态与 adb）
python pfc-setup/scripts/pfcctl.py plan --hub http://127.0.0.1:8765 --vault "/path/to/ObsidianVault"

# 数据源配置（demo 流程：Key 只进不出，响应仅返回 ***last4）
python pfc-setup/scripts/pfcctl.py sources status --hub http://127.0.0.1:8765
python pfc-setup/scripts/pfcctl.py sources xiaomi-start --hub http://127.0.0.1:8765
python pfc-setup/scripts/pfcctl.py sources xiaomi-confirm --hub http://127.0.0.1:8765 --login-id <login_id>
python pfc-setup/scripts/pfcctl.py sources weread-key --hub http://127.0.0.1:8765 --api-key "<Key>"
python pfc-setup/scripts/pfcctl.py sources weread-test --hub http://127.0.0.1:8765

# 轮换 admin 令牌（需 admin token；旧 token 立即失效，--save 写回 ~/.pfc/config.json）
python pfc-setup/scripts/pfcctl.py rotate --hub http://127.0.0.1:8765 --admin-token "<admin_token>" --save

# 备份（SQLite 一致性快照 + 时间轴 JSON，zip 到 hub/data/backups）
python pfc-setup/scripts/pfcctl.py backup --hub http://127.0.0.1:8765

# 离线恢复：安全解压备份到空目录（必须 --yes；不覆盖非空目录，不直接改运行中的 Hub）
python pfc-setup/scripts/pfcctl.py restore --file hub/data/backups/<backup>.zip --target /tmp/pfc-restore --yes

# 只读诊断与插件文件修复（--fix 只重拷 dist 三产物，保留 data.json 与所有 Markdown）
python pfc-setup/scripts/pfcctl.py repair --hub http://127.0.0.1:8765 --vault "/path/to/ObsidianVault"
python pfc-setup/scripts/pfcctl.py repair --hub http://127.0.0.1:8765 --vault "/path/to/ObsidianVault" --fix

# 查看状态
python pfc-setup/scripts/pfcctl.py status --hub http://127.0.0.1:8765

# 升级：git pull 后先 backup，再重启 pfc-hub，最后跑 verify/repair；bootstrap 不会重置（返回 409）
# 卸载 Hub：先 backup，再 systemctl disable --now pfc-hub，删除 /etc/pfc 与 /opt/pfc（确认后）；Vault 中 PFC/trace 与 Todo.md 由用户保留
```

## 故障排查

| 现象 | 处理 |
| --- | --- |
| 插件时间轴显示「Hub 不可达」但打开浏览器正常 | 确认 `hubUrl` 是 Obsidian 桌面可访问的地址（本地 `http://127.0.0.1:8765` 或 HTTPS 域名）；Hub 已允许 `app://obsidian.md` 的 CORS 预检；检查 Token 是否是有效设备令牌（`pfcctl devices`）。 |
| 时间轴显示「离线归档」 | Hub 不可达时插件会只读回退 `PFC/trace/YYYYMMDD.md`，这是预期；恢复 Hub 后点刷新。 |
| 今天没有事件但昨天有 | 插件会自动跳过 items=0 的空聚合日，回退到最近 7 天内有数据的日期；也可点「最近有数据」。 |
| 401/403 | 重新 `pfcctl pair`，或在已配对 Obsidian 插件设置页「生成配对码」；`pair-code` 可由 admin 或已配对的 Obsidian 主人设备调用，`devices --revoke`/`backup` 仍需 admin token。 |
| 端口占用/服务起不来 | `ss -ltnp`（Linux）或 `Get-NetTCPConnection -LocalPort 8765`（Windows）；查看 systemd/日志；确认 `--data` 目录可写。 |
| 用户手写备注被覆盖？ | 受管区块（`PFC/trace` 与 `PFC/briefs`）永不改 `## 用户备注`；哈希未变不重写。若异常，检查备份与 Markdown diff。 |

## 安全边界

- 不接收/不上传音频文件；`voice.segment` 只同步摘要/截断转写，Hub 二次脱敏。
- 数据源 Key 只保存在 Hub `secrets/`（chmod 600）并仅返回掩码；不要写入 Markdown、日志或聊天记录。admin token 轮换后旧 token 立即失效，请同步更新本机 `~/.pfc/config.json`。
- 不采集屏幕截图、键盘输入、剪贴板、通话、通讯录。
- `/api/v1/demo/session` 仅 loopback 且 `--no-demo-mode` 时关闭；公网必须 HTTPS + 强 setup secret。
- 所有会改 Vault 或删除数据的操作先向用户说明影响范围并确认；本 Skill 的默认动作只读/幂等。