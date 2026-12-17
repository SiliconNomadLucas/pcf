# PFC Windows 桌面采集器（demo）

零第三方依赖 Python 3.10+ 最小采集端，事件契约与 `contracts/v0/CONTRACTS.md` 一致。正式生产形态为 Tauri 托盘程序；本 demo 先跑通采集→Hub→时间轴闭环。

## 采集范围（最小化、只读）

- **前台窗口**：应用名、窗口标题、空闲秒数（Windows `GetForegroundWindow` / `GetLastInputInfo`）；不截屏、不记录键盘输入、不读剪贴板。
- **浏览器历史**：Chrome / Edge `History` SQLite 只读副本（只取 URL、标题、最后访问时间，首次只取最近 30 分钟；不读 Cookie/密码/下载）。
- **AI 导出目录（可选）**：`--ai-export-dir` 指定文件夹，读取最近 1 小时内新增/变化的 `.md` / `.txt` 标题与截断正文（≤1000 字）。
- **空闲**：空闲超过 `--idle-threshold`（默认 300 秒）不上报窗口事件，在时间轴形成自然缺口。
- **离线队列**：Hub 不可达时写入 `%USERPROFILE%\.pfc\queue.jsonl`（可用 `PFC_STATE_DIR` 覆盖目录），恢复后自动重试。

## 运行

```powershell
# 单次验证（推荐先跑）
python desktop\pfc_desktop_agent.py --once --hub-url http://127.0.0.1:8765 --token <device_token> --json

# 持续运行（每 10 秒采样，同一窗口最多每 60 秒合并上报一次）
python desktop\pfc_desktop_agent.py --hub-url http://127.0.0.1:8765 --token <device_token> --interval 10
```

- Token 获取：`python pfc-setup\scripts\pfcctl.py pair --hub http://127.0.0.1:8765 --device-name "Lucas PC" --source desktop`（需已 bootstrap 并保存 admin token；或使用 `pair-code` 手动兑换）。
- 也可使用环境变量：`PFC_HUB_URL`、`PFC_TOKEN`、`PFC_STATE_DIR`。
- 开机自启：在“任务计划程序”创建登录时运行任务，程序 `python`，参数同上；或放入启动文件夹快捷方式。
- 隐私：`--once --mock-idle` 仅用于调试链路（忽略空闲阈值），日常运行不要加。

## 状态文件

- `~/.pfc/desktop_state.json`：浏览器历史水位、AI 导出文件 mtime（用于去重）。
- `~/.pfc/queue.jsonl`：离线待发送事件队列。