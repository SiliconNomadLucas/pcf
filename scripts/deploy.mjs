// 把 dist/ 构建产物复制到 Obsidian Vault 的插件目录（供本地开发/验证加载）。
// 目标目录优先级：--target <dir> > 环境变量 PFC_OBSIDIAN_PLUGINS_DIR > 默认个人 Vault 路径。
import { cp, mkdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const distDir = path.join(root, 'dist');
const DEFAULT_VAULT_PLUGINS_DIR =
  'D:/0. 我的文件夹/0. 我的知识库/我的Obsidian知识库/.obsidian/plugins';

const FILES = ['main.js', 'manifest.json', 'styles.css'];

function resolveTarget() {
  const idx = process.argv.indexOf('--target');
  if (idx >= 0 && process.argv[idx + 1]) {
    return path.resolve(process.argv[idx + 1]);
  }
  const envDir = process.env.PFC_OBSIDIAN_PLUGINS_DIR;
  if (envDir && envDir.trim()) {
    return path.resolve(envDir.trim());
  }
  return DEFAULT_VAULT_PLUGINS_DIR;
}

async function main() {
  const manifest = JSON.parse(await readFile(path.join(distDir, 'manifest.json'), 'utf8'));
  const target = path.join(resolveTarget(), manifest.id);

  for (const name of FILES) {
    await stat(path.join(distDir, name)); // 缺失会在复制前直接报错
  }

  await mkdir(target, { recursive: true });
  for (const name of FILES) {
    await cp(path.join(distDir, name), path.join(target, name));
  }

  console.log(`[deploy] ${manifest.id} v${manifest.version} -> ${target}`);
  for (const name of FILES) {
    const info = await stat(path.join(target, name));
    console.log(`  ${name}  ${info.size} bytes`);
  }
  console.log('[deploy] 提示：未修改 community-plugins.json；启用/信任插件由用户在 Obsidian 中确认。');
}

main().catch((err) => {
  console.error('[deploy] 失败:', err.message ?? err);
  process.exit(1);
});
