# PFC Windows 桌面采集器（0.2.0）

Windows 桌面托盘程序，事件契约与 `contracts/v0/CONTRACTS.md` 一致。已实现：桌面 GUI + 系统托盘、DPAPI 加密保存设备令牌、离线队列加密与 7 天保留、窗口隐私过滤、Chrome / Edge / Firefox 历史只读采集、开机自启。

界面与 Obsidian 插件统一风格：浅色底 `#F8F7FC`、白色圆角卡片、淡紫强调色 `#6D5BD0`、脉冲图标块、状态胶囊与浅色输入框/按钮；使用 CustomTkinter 实现，支持系统 DPI 缩放与滚动。桌面与 Android 的共享色板由 `desktop/tests/test_ui_style.py` 守卫。

## 特点

- **前台窗口**：应用名、窗口标题、空闲秒数（`GetForegroundWindow` / `GetLastInputInfo`）；不截屏、不记录键盘输入、不读剪贴板。
- **隐私过滤**：标题命中密码、银行、支付、验证码、1Password、Bitwarden 等关键词时脱敏或跳过；URL 自动去掉查询串/片段，支持排除应用与排除域名。
- **浏览器历史**：Chrome / Edge / Firefox 的 History / places SQLite 只读副本（只取 URL、标题、最后访问时间，首次只取最近 30 分钟；不读 Cookie/密码/下载）。
- **AI 导出目录（可选）**：读取最近 1 小时内新增/变化的 `.md` / `.txt` 标题与截断正文（≤1000 字）。
- **空闲**：空闲超过阈值（默认 300 秒）不上报窗口事件，在时间轴形成自然缺口。
- **加密存储**：设备令牌使用 Windows DPAPI（CurrentUser）加密后写入 `~/.pfc/desktop_config.json` 的 `token_enc`；离线队列 `~/.pfc/queue.jsonl` 逐行 DPAPI 加密，保留 7 天。
- **托盘与自启**：关闭窗口隐藏到托盘；支持登录时自启（`--minimized` 直接进托盘）。

## 运行

图形界面（源码运行）：

```powershell
python desktop\pfc_desktop_app.py
python desktop\pfc_desktop_app.py --minimized
```

首次使用可在界面里填写 Hub 地址与 6 位配对码完成配对；已配对设备直接启动后台采集，并默认收起连接卡中的配对表单，仅显示「已配对 · 设备名 · Hub 地址」摘要与「重新配对 / 更换设备」入口（未配对时自动展开，配对成功后自动收起）。

单次 CLI 验证（调试链路用）：

```powershell
python desktop\pfc_desktop_agent.py --once --hub-url https://siliconnomad.cn/pfc --token <device_token> --json
```

- Token 获取：在已配置 Hub 的机器执行 `python pfc-setup\scripts\pfcctl.py pair-code` 生成 6 位配对码，在桌面程序中兑换；或由部署脚本生成设备令牌。
- 环境变量：`PFC_HUB_URL`、`PFC_TOKEN`、`PFC_STATE_DIR`。
- 隐私：`--once --mock-idle` 仅用于调试链路，日常运行不要加。

## 打包 Windows 单文件 exe

要求：Windows + Python 3.12（需包含 Tk）+ `pip install -r desktop\requirements-desktop.txt`（已包含 `customtkinter>=5.2`，PyInstaller 需 `--collect-all customtkinter`，构建脚本已配置）。

```powershell
python -m pip install -r desktop\requirements-desktop.txt
powershell -ExecutionPolicy Bypass -File desktop\build_windows.ps1 -Python "C:\Path\To\python.exe"
```

产物：`desktop\dist\PFC Desktop.exe`。安装脚本或手动复制到 `%LOCALAPPDATA%\PFC\PFC Desktop.exe`，并在
`HKCU:\Software\Microsoft\Windows\CurrentVersion\Run` 写入 `"C:\Users\<用户>\AppData\Local\PFC\PFC Desktop.exe" --minimized` 即可登录自启。

## 状态文件

- `~/.pfc/desktop_config.json`：Hub 地址、DPAPI 加密 token、采样间隔、排除列表、自启设置。
- `~/.pfc/desktop_state.json`：浏览器历史水位、AI 导出文件 mtime（用于去重）。
- `~/.pfc/queue.jsonl`：DPAPI 加密的离线待发送事件队列（7 天过期）。
- `~/.pfc/desktop.log`：windowed 打包运行日志（不含 token / 通知正文；超过 1MB 自动轮转为 `desktop.log.1`）。

## 测试

```powershell
python -m unittest discover -s desktop\tests -v
```