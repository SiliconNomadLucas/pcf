# PFC Android 客户端（0.2.0）

原生 Java Android APK（minSdk 26 / targetSdk 34，无 GMS 依赖、无 Gradle 依赖），直接连接远程 PFC Hub。

界面与 Obsidian 插件统一风格：浅色背景 `#F8F7FC`、白色圆角卡片、淡紫强调色 `#6D5BD0`、脉冲图标块与版本胶囊、紫色主按钮 / 淡紫激活页签、与插件一致的四色统计数字；状态栏与导航栏使用浅色图标，启动图标同步为紫底白色脉冲。与桌面程序共享色板由 `desktop/tests/test_ui_style.py` 守卫。

## 已实现功能

- **设备配对**：支持 6 位配对码兑换设备令牌；令牌使用 Android Keystore AES-GCM 加密保存，不写日志；支持清除令牌。**设置页已配对时默认收起配对表单**，仅显示「已配对 · 设备名 · Hub 地址」摘要与「重新配对 / 更换设备」折叠入口；未配对或展开后才显示 Hub 地址、配对码、设备名与「清除令牌」。
- **今日时间轴**：原生渲染 `/api/v1/timeline/{date}`，支持前后日期切换、手动刷新、当日 15 分钟自动刷新、摘要（睡眠 / 手机使用 / 待办 / 录音）与缺失数据源提示。
- **手机使用采集**：`UsageStatsManager` 原生采集最近 15 分钟各应用前台时长，按 15 分钟桶幂等上报（`usage`，`source=android`）。
- **持续足迹（参考一生足迹式分段）**：`LocationTrackService` 前台服务只使用 GPS 定位（避免手机 VPN / 网络定位污染），每 20–60 秒采样；150 米内视为停留，每 5 分钟上报一段 `location`（含地名/经纬度/分钟数/provider）；离开 150 米判定出行，按平均速度识别 步行 / 骑行 / 驾车，静止 5 分钟视为到达并上报带 `mode` 的出行段（含起点/终点坐标与距离）；状态持久化，服务重启后续接；足迹服务运行时周期任务跳过单点定位避免重复。模拟器（运行在电脑上）不采集、不上报位置。
- **人声唤醒自动转写（默认关闭）**：`VoiceWakeService` 前台麦克风服务用 16kHz PCM 能量自适应阈值检测持续人声（约 300ms 触发，非特定唤醒词），触发后调用系统语音识别（Android 12+ 优先设备端离线识别，否则系统识别并声明离线优先，zh-CN，最长 20 秒），识别到的文字生成 `voice.segment` 事件上传（仅 summary/transcript 文本，不保存、不上传音频），冷却 2 秒后继续监听。
- **定位采集（基础）**：未启用持续足迹服务时，周期任务只读取 GPS 最近位置（6 小时内）或 GPS `getCurrentLocation` 兜底上报单点定位，反向地理编码为地点名；模拟器直接跳过。Hub 侧也只接收手机端 GPS 轨迹点，电脑端/模拟器/网络定位事件会被忽略。
- **通知采集**：`NotificationListenerService` 仅监听微信、飞书、短信；验证码 / 支付 / 银行 / 密码等敏感通知直接跳过；标题与正文在设备端脱敏并在 Hub 再次脱敏。
- **提醒与闹钟**：每 15 分钟拉取 `/api/v1/reminders`，按 `start` / `due` / `alarm` 用 `AlarmManager` 注册提醒并显示通知；任务删除/完成/改期后自动取消遗留旧闹钟；支持精确闹钟（未授权时自动降级近似闹钟）。
- **自动采集**：每 15 分钟后台采集并同步（`AlarmManager.setAndAllowWhileIdle`），重启后由 `BOOT_COMPLETED` 重排；可手动开关。
- **离线队列**：网络失败时事件用 Keystore AES-GCM 加密排队，最多 300 条，恢复后自动补传。
- **权限体检**：使用情况访问 / 定位 / 后台定位 / 麦克风 / 通知 / 通知监听 / 精确闹钟 / 电池优化共 8 项，逐项状态与系统设置跳转，返回自动复查。
- **隐私与安全**：不出网的调试 mock、不内置任何 AI key；APK 只通过 HTTPS 与配置的 Hub 通信。

## 当前版本范围

- 已覆盖计划 §4.2 的手机侧 MVP 与持续记录：配对、权限体检、使用情况、持续足迹（停留/出行分段）、人声唤醒离线优先转写、通知白名单、提醒、时间轴、离线队列。
- **尚未实现**：健康睡眠数据（Health Connect / 小米运动健康同步；当前由服务器侧 mifit 适配采集）、真实录音文件列表/回放（当前策略为不保存音频，仅上传转写文字）、任务开始/截止提醒中的闹铃全屏体验。时间轴中健康源缺失会如实显示“缺失数据源：睡眠/健康”，不会伪造数据。
- 人声唤醒默认关闭；开启后才申请麦克风权限，关闭开关立即停止服务并释放麦克风。锁屏持续记录需授予“后台定位（始终允许）”与关闭电池优化；Android 14 限制后台启动麦克风前台服务，重启后的人声服务会在下次打开 App 时自动恢复。

## 本地验收记录（2026-12-18，Android 14 / API 34 模拟器）

- 预置令牌 APK 冷启动：自动完成 Keystore 令牌写入并连接远程 Hub（`dev_7ed1c2f7cebf`），今日页显示“已连接”并成功加载远程时间轴。
- 手动采集：使用情况 + 定位事件上报成功；远程时间轴汇总 `phone_minutes` 计入、地点显示“深圳市 福田区”，时间轴出现“手机 · Settings / 停留 · 深圳市 福田区”条目。
- 配对码流程：清除令牌后显示“未配对”，输入 6 位配对码成功换取新设备令牌并连接 Hub；测试设备随后已在服务端撤销，App 重置回预置令牌状态。
- 离线队列：飞行模式下采集提示“网络不可用，无法连接 Hub”并加密排队 2 条；恢复网络后再次采集补传 2 条，待补传 0；顶栏状态随离线/在线刷新由“未连接”恢复为“已连接”。
- 权限与 UI：六项权限体检可全部显示“已开启”，通知监听服务在系统日志中已连接；今日 / 采集 / 设置三页真机分辨率截图检查无重叠、无截断、无占位“即将推出”。
- 2026-12-18 UI 统一复验：新紫色浅色主题安装升级后三页截图无重叠/截断；提醒同步显示“已安排 1 项 · 12-18 15:34:34”，到点 `dumpsys notification` 可见标题与正文通知；远程清空后同步显示“已安排 0 项 · 12-18 15:36:05”，`dumpsys alarm` 仅剩周期采集（无 REMINDER 残留）；日志无 FATAL。
- 尚未在实体手机上验收国产 ROM 后台保活、真实待办到点闹钟响铃与通知采集内容；提醒同步在服务端无待办窗口时验证为“已安排 0 项”。

## 本地验收记录（2026-12-19，Android 14 / API 34 模拟器，人声唤醒 + 持续足迹）

- 安装新版 APK 后采集页新增「持续记录」卡片：「持续记录足迹」（默认开启）与「人声唤醒自动转写」（默认关闭），权限体检扩展为 8 项（新增后台定位、麦克风），状态 6/8（使用情况、后台定位待授权）。
- `LocationTrackService` 以 `foregroundServiceType=location` 常驻前台（通知渠道 `pfc_location_track`），模拟器默认位置首次定位后状态显示「停留 · Ukiah」；通过 `adb emu geo fix` 移动约 10km 后自动切换为「出行中 · 已移动约 10296 米」，验证停留/出行状态机与状态持久化。
- 开启人声唤醒：先弹系统麦克风权限弹窗，授权后 `VoiceWakeService` 以 `foregroundServiceType=microphone` 前台运行（通知渠道 `pfc_voice_wake`），通知栏出现常驻「PFC 人声唤醒」；关闭开关后服务立即停止（dumpsys services 仅剩足迹与通知监听），无崩溃（logcat 无 FATAL EXCEPTION）。
- 截图：`acceptance/screenshots/android-05-collect-continuous.png`；静态回归测试 `tests/android-features.test.mjs`（5 项）全部通过，`npm run verify` 248/248。
- 仍待真机验证：真实人声触发与设备端中文识别质量（模拟器无语音服务/音频输入）、国产 ROM 后台保活与长时间停留/出行分段上报。

## 构建

要求：JDK 17、Android SDK（`platforms;android-34` + `build-tools;34.0.0` + `platform-tools`）、Python 3.10+；签名前设置 `$env:PFC_KEYSTORE_PASS`（本地签名 keystore 密码，不写入脚本或仓库）。

```powershell
# 签名密码只放当前 shell 环境变量
$env:PFC_KEYSTORE_PASS = "<本地 keystore 密码>"

# 构建未预置令牌的 APK（首次打开后在“设置”中输入 6 位配对码）
python android\build_apk.py --output release\PFC-Android-0.2.0.apk

# 构建预置远程设备令牌的 APK（个人侧载交付，不写入 git）
python android\build_apk.py --token-file "$env:TEMP\pfc-remote-device-tokens.json" --output release\PFC-Android-0.2.0.apk
```

脚本会：
1. 将源码/资源临时复制到 ASCII 路径（避免 Windows 下 `aapt2` 中文路径问题）；
2. `aapt2 compile/link` + `javac -source 8 -target 8` + `d8 --min-api 26`；
3. `zipalign` + `apksigner` 签名（本地 keystore 默认保存在 `~/.android/pfc-release.jks`，不提交仓库）；
4. 生成 `release/PFC-Android-0.2.0.apk` 并输出校验结果。

- 默认 Hub：`https://siliconnomad.cn/pfc`；构建时可 `--hub-url` 覆盖。
- 预置令牌仅用于个人侧载包：首次启动即写入 Keystore 加密存储。如需换设备或撤销，在 Hub 侧撤销对应设备，并在 App 内“清除令牌”后重新配对。

## 安装与权限

1. 安装 APK（允许未知来源）；首次打开自动连接 Hub 并加载今日时间轴。
2. 在“采集”页的“权限体检”中逐项开启：
   - 使用情况访问：允许 PFC 读取使用统计（用于手机使用时长聚合）。
   - 定位权限：允许最近位置。
   - 通知权限：Android 13+ 需要。
   - 通知监听：用于微信 / 飞书 / 短信摘要。
   - 精确闹钟：用于待办提醒准点触发（不开启时自动降级）。
   - 电池优化：设为不优化，避免国产 ROM 杀后台。
3. 国产 ROM 建议同时在系统设置中允许“自启动/后台运行”。