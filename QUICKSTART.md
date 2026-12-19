# PFC 零基础上手指南

PFC（外置前额叶）由四部分组成：**Obsidian 插件**（唯一写入 Vault Markdown 的入口）、**Windows 桌面采集器**、**Android 采集 App**、**PFC Hub 服务端**（可选）。

**只用本地待办不需要 Hub、不需要 Node、不需要配置任何 Token**；Hub 只是可选的增强，用来同步电脑/手机、查看行程时间轴、接小米健康数据和外部 Agent。

---

## 1. 只用本地待办（约 5 分钟）

### 1.1 安装插件（三选一）

**方式 A：用发布包（推荐给不写代码的用户）**

1. 下载仓库里的 `release/pfc-obsidian-0.2.0.zip`。
2. 解压到你的 Vault 的 `.obsidian/plugins/` 目录，使最终路径是：
   `你的Vault/.obsidian/plugins/pfc-obsidian/{main.js, manifest.json, styles.css}`。
3. 打开 Obsidian → **设置 → 第三方插件** → 关闭“安全模式”（如提示）→ 在“已安装插件”里找到 **外置前额叶（PFC）** → 打开开关 → 如弹出确认，选“信任仓库作者并启用插件”。

**方式 B：从仓库根目录直接复制（无需构建）**

仓库根目录已经放好可安装的三件套 `main.js`、`manifest.json`、`styles.css`。把它们复制到：

```text
你的Vault/.obsidian/plugins/pfc-obsidian/
  ├── main.js
  ├── manifest.json
  └── styles.css
```

**方式 C：一条命令安装（已有 Python 3）**

```bash
python pfc-setup/scripts/pfcctl.py install-plugin --vault "<你的Vault绝对路径>"
```

如果是从干净克隆运行且根目录三件套存在，不需要先运行 `npm run build`。

### 1.2 打开并添加第一条任务

1. 点击左侧栏的 **外置前额叶** 图标（或按 `Ctrl+P` 搜索“外置前额叶” → **打开本地 Todo**）。
2. 点右上角 **＋**，输入例如：`写周报 @今天 !周五 90m`，回车即可添加；也可以只写标题。
3. 首页出现“今天没有任务 → 点击‘添加任务’”说明；任务默认保存在 `PFC/Todo.md`，每条任务的独立 Markdown 在 `PFC/items/`。
4. 左侧栏可切换今天、收件箱、规划表、日程、看板、矩阵等视图；左下角依次是搜索、回收站、**关于我**、设置。

### 1.3 关于我（让 Agent 认识你）

左侧栏底部 **关于我** → 首次会初始化 `PFC/user/` 下的 Markdown 档案；直接编辑并保存即可。外部 Agent 读取的是这些档案的**小节摘要**，不含备注、长数字或坐标。

### 1.4 数据在哪、如何卸载

- 所有数据都在你的 Vault Markdown 里：`PFC/Todo.md`、`PFC/items/`、`PFC/user/`、`PFC/trace/`、`PFC/projects/`、`PFC/tags/`。
- 卸载插件只删除 `.obsidian/plugins/pfc-obsidian/`，Markdown 仍可被任何编辑器阅读。
- 第一次使用前建议先备份整个 Vault。

---

## 2. 可选：连接 Hub，同步电脑、手机与时间轴

### 2.1 前提

需要一个已经部署好的 PFC Hub（自托管或由 Agent 部署），拿到两个信息：

- **Hub 地址**：例如 `https://your-hub.example.com/pfc` 或 `http://127.0.0.1:8765`
- **Obsidian 主设备的设备 Token**：由部署者/Agent 在初始化 Hub 时生成，或通过命令行安装时自动写入：

```bash
python pfc-setup/scripts/pfcctl.py install-plugin \
  --vault "<你的Vault绝对路径>" \
  --hub-url "https://your-hub.example.com/pfc" \
  --token "<设备Token>" --write-token
```

> 没有部署过 Hub？让部署者或 Agent 按 `pfc-setup/SKILL.md` 在服务器上初始化一次即可（需要一台可访问的服务器/电脑）。只使用本地待办可以跳过整个第 2 节。

### 2.2 在 Obsidian 里连接并测试

1. 打开 Obsidian **设置 → 外置前额叶** → 切到 **数据与同步** 页签（或直接在设置搜索框搜 `Hub`）。
2. 在 **行程时间轴（PFC Hub）** 分区填入 `Hub 地址` 和 `设备 Token`（粘贴后失焦会自动保存）。
3. 点 **测试连接**：
   - 成功会显示 `连接成功 · 设备「你的设备名」 · obsidian · 可生成配对码`；
   - 失败会显示原因（如地址不对、Token 被撤销、网络超时）。
4. 点 **生成配对码**：会显示 **6 位数字一次性配对码**（10 分钟内有效，只能用一次；再生成新码会使旧码失效）。

### 2.3 把 Windows 电脑加进来

1. 下载 `release/PFC-Desktop-0.2.0.exe` 并运行。
2. 在程序的 **配对码** 输入框填入 Obsidian 设置页生成的 6 位码，点 **用配对码配对**。
3. 以后在 Obsidian 左下角 **设备在线** 里看到“电脑 · 在线”。

### 2.4 把 Android 手机加进来

1. 把 `release/PFC-Android-0.2.0.apk` 发送到手机并安装（允许安装未知来源应用）。
2. 启动后按引导授予通知、定位、附近设备等权限（只用于本机采集与时间轴，不上传音频）。
3. 进入 App **设置 → 6 位配对码**，输入 Obsidian 设置页生成的 6 位码完成绑定。
4. Obsidian 左下角 **设备在线** 会显示“手机 · 在线”。

### 2.5 查看时间轴与小米健康

- 点击左侧栏 **行程时间轴**，在**原标签页右侧主界面**查看当天睡眠、位置、设备、录音/待办时间轴，不会新开标签页。
- 首次未配置 Hub 时，时间轴会显示 **「先连接 PFC Hub，解锁多端同步与 Agent」** 三步引导卡，而不是报错页；点 **打开 Hub 设置** 即可回到设置连接。
- 连接 Hub 后，时间轴顶部出现 **小米健康** 条：点 **连接小米健康**，用小米运动健康 App 扫码登录一次，服务器每 15 分钟自动拉取睡眠/步数/运动。
- 想拉取微信读书阅读记录：在 **设置 → 数据与同步 → 微信读书（可选）** 粘贴微信读书 API Key（`wrk-` 开头，在 weread.qq.com/r/weread-skills 获取），点 **保存并测试**，成功后点 **立即同步** 即可把近 7 天每日阅读时长写入行程时间轴「阅读」事件；之后 Hub 每 60 分钟自动同步一次。Key 只保存在 Hub 服务器，不写入 Vault/data.json，也不回显。
- 时间轴可手动 **归档到 Vault**，写入 `PFC/trace/YYYYMMDD.md`（保留你的“用户备注”区）；归档数据只写本地。

### 2.6 左下角「设备在线」一直未连接？

1. 确认设置里的 Hub 地址、Token 已保存，并能点 **测试连接** 成功。
2. 确认服务器 `/api/v1/health` 可访问（浏览器或 `pfcctl doctor`）。
3. 点设备卡右上的刷新按钮；或重新打开一次插件/重启 Obsidian。

---

## 3. 可选：让豆包工作 / WorkBuddy 等外部 Agent 协助排期

1. 打开 **行程时间轴** → 右侧 **Agent 建议 → 外部 Agent 接入**。
2. 给 Agent 起个名字（如“豆包工作”），点 **生成专用令牌**，复制出现的一次性指令（里面包含接入说明、上下文读取顺序、提案格式和安全边界）。
3. 把指令粘贴给豆包工作/WorkBuddy，并要求它每天定时运行，例如“每天早上 7:30 执行一次”。
4. Agent 只会**提交提案**，不会直接改 Markdown；回到 Obsidian 时间轴逐条 **接受 / 拒绝** 后才写入。接受后如果发现不合适，可在“最近已应用”里安全撤销。
5. 随时可以在同一面板 **撤销** 某个客户端令牌，旧令牌立即失效。

---

## 4. 常见问题

| 现象 | 处理 |
| --- | --- |
| 第三方插件里找不到 PFC | 确认 `.obsidian/plugins/pfc-obsidian/` 下同时存在 `main.js`、`manifest.json`、`styles.css`，然后重启 Obsidian |
| 首页有“今天没有任务” | 正常空态，点右上角 ＋ 添加第一条任务即可 |
| 时间轴显示三步引导卡 | 正常：尚未连接 Hub 且无本地归档；只用本地待办可点 **返回本地待办**，需要时间轴就点 **打开 Hub 设置** |
| 配对码在哪里生成 | Obsidian 设置 → 外置前额叶 → 数据与同步 → 行程时间轴（PFC Hub）→ **生成配对码**（需先测试连接成功） |
| 手机/电脑配对码提示过期 | 配对码 10 分钟有效且只能用一次，回 Obsidian 重新生成 |
| Token 无效/已撤销 | 让部署者重新签发主设备 Token 或重新配对；撤销外部 Agent 不会影响主设备 |
| 只想导出/迁移数据 | 直接备份 Vault 里的 `PFC/` 目录即可，全部是 Markdown |

---

## 5. 开发者入口

```bash
npm install
npm run typecheck
npm run verify       # 构建 + 全部测试 + 产物校验
npm run build        # 生成 dist/ 三件套 + 根目录 main.js / styles.css
npm run deploy       # 复制到本机真实 Vault 插件目录
```

更多架构、契约与部署细节见 `README.md`、`CONTRACTS.md`、`pfc-setup/SKILL.md` 和 `acceptance/`。