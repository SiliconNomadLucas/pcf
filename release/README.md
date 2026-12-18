# PFC v0.2.0 安装包

| 文件 | 用途 | 安装方式 |
| --- | --- | --- |
| `pfc-obsidian-0.2.0.zip` | Obsidian 插件（`main.js`、`manifest.json`、`styles.css`） | 解压到 `<Vault>/.obsidian/plugins/`，得到 `pfc-obsidian/` 文件夹后在 Obsidian 第三方插件中启用 |
| `PFC-Desktop-0.2.0.exe` | Windows 桌面采集器 | 运行后填 Hub 地址与 Obsidian 设置页生成的 6 位配对码 |
| `PFC-Android-0.2.0.apk` | Android 采集 App（侧载） | 发到手机安装；App 设置里输入 6 位配对码 |

**零基础步骤见仓库根目录 [`QUICKSTART.md`](../QUICKSTART.md)。**

重新生成：

```bash
npm run build
# 把 main.js / manifest.json / styles.css 放进 pfc-obsidian/ 后压成 zip
powershell -ExecutionPolicy Bypass -File desktop/build_windows.ps1
# 按 android/README.md 设置 PFC_KEYSTORE_PASS 后运行 android/build_apk.py
```

> `.exe` / `.apk` 仅更新了配对提示文案或随源码重新构建时替换同名文件；签名密钥与设备令牌不提交仓库。