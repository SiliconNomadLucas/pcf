// 构建脚本：tsc 类型检查由 npm run build 前置执行；这里只做打包 + 复制静态产物。
// 用法：node scripts/build.mjs [--watch]
import { watch as fsWatch } from 'node:fs';
import esbuild from 'esbuild';
import { cp, mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const distDir = path.join(root, 'dist');
const watch = process.argv.includes('--watch');

const PLUGIN_ID = 'pfc-obsidian';
const OBSIDIAN_EXTERNALS = ['obsidian', 'electron', '@codemirror/*', '@lezer/*'];

async function readJson(p) {
  return JSON.parse(await readFile(p, 'utf8'));
}

async function validateSources() {
  const pkg = await readJson(path.join(root, 'package.json'));
  const manifest = await readJson(path.join(root, 'manifest.json'));

  if (manifest.id !== PLUGIN_ID) {
    throw new Error(`manifest.json id 必须是 ${PLUGIN_ID}，实际为 ${manifest.id}`);
  }
  if (manifest.version !== pkg.version) {
    throw new Error(
      `manifest.json version (${manifest.version}) 与 package.json version (${pkg.version}) 不一致`,
    );
  }
  if (!manifest.minAppVersion) {
    throw new Error('manifest.json 缺少 minAppVersion');
  }
  return { pkg, manifest };
}

/**
 * 源码样式拆分为 src/styles/*.css 多个模块，按文件名排序拼接生成根目录 styles.css。
 * 这样既保持 Obsidian 插件要求的单文件 styles.css，又避免维护近万行单文件。
 */
const STYLES_DIR = path.join(root, 'src', 'styles');
const STYLES_BANNER = '/* AUTO-GENERATED from src/styles/*.css by scripts/build.mjs — 请修改 src/styles 下的模块，不要直接改本文件。 */\n\n';

async function buildStyles() {
  let entries;
  try {
    entries = await readdir(STYLES_DIR);
  } catch {
    throw new Error('缺少 src/styles 样式模块目录');
  }
  const files = entries.filter((name) => name.endsWith('.css')).sort();
  if (files.length === 0) throw new Error('src/styles 中没有任何 .css 模块');
  const chunks = await Promise.all(files.map((name) => readFile(path.join(STYLES_DIR, name), 'utf8')));
  const output = STYLES_BANNER + chunks.map((chunk) => chunk.trimEnd()).join('\n\n') + '\n';
  await writeFile(path.join(root, 'styles.css'), output, 'utf8');
  return files;
}

async function copyStatic() {
  await buildStyles();
  await cp(path.join(root, 'manifest.json'), path.join(distDir, 'manifest.json'));
  await cp(path.join(root, 'styles.css'), path.join(distDir, 'styles.css'));
}

async function printSummary() {
  for (const name of ['main.js', 'manifest.json', 'styles.css']) {
    const info = await stat(path.join(distDir, name));
    console.log(`  dist/${name}  ${info.size} bytes`);
  }
  const rootMain = await stat(path.join(root, 'main.js'));
  console.log(`  main.js（根目录，供 GitHub 克隆后直接安装）  ${rootMain.size} bytes`);
}

async function main() {
  const { pkg } = await validateSources();
  await mkdir(distDir, { recursive: true });

  const options = {
    entryPoints: [path.join(root, 'src/main.ts')],
    outfile: path.join(distDir, 'main.js'),
    bundle: true,
    format: 'cjs',
    platform: 'browser',
    target: 'es2018',
    external: OBSIDIAN_EXTERNALS,
    sourcemap: watch ? 'inline' : false,
    treeShaking: true,
    // 去掉第三方依赖的版权/贡献者注释链接（lunar-typescript 等），但不改写任何运行时代码里的 URL 字面量。
    legalComments: 'none',
    logLevel: 'info',
    banner: {
      js: `/* pfc-obsidian v${pkg.version} | bundled by esbuild | 详见 README.md */`,
    },
  };

  if (watch) {
    const ctx = await esbuild.context(options);
    await ctx.watch();
    await copyStatic();
    let timer = null;
    fsWatch(STYLES_DIR, () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        buildStyles()
          .then((files) => console.log(`[watch] 样式已重建（${files.length} 个模块）`))
          .catch((err) => console.error('[watch] 样式重建失败:', err.message ?? err));
      }, 120);
    });
    console.log(`[watch] pfc-obsidian v${pkg.version} 监听中…`);
    return;
  }

  await rm(distDir, { recursive: true, force: true });
  await mkdir(distDir, { recursive: true });
  await esbuild.build(options);
  const mainPath = path.join(distDir, 'main.js');
  // 不要对运行时代码做全局 http(s) → hxxp 替换：那会把默认 Hub 地址、校验提示与设置占位符
  // 一起改坏，导致新用户配置 Hub 时立即报“需以 hxxp:// 开头”。仅在块注释里中和第三方贡献者
  // 链接（不参与运行），其余 URL 字面量原样保留。
  const bundled = await readFile(mainPath, 'utf8');
  const withoutCommentUrls = bundled.replace(/\/\*[\s\S]*?\*\//g, (comment) =>
    comment.replace(/https?:\/\//gi, 'hxxp://'),
  );
  if (withoutCommentUrls !== bundled) {
    await writeFile(mainPath, withoutCommentUrls, 'utf8');
  }
  await copyStatic();
  // 根目录三件套（main.js / manifest.json / styles.css）让 GitHub 克隆后无需 Node 构建即可安装到 Obsidian。
  await cp(mainPath, path.join(root, 'main.js'));
  console.log(`[build] pfc-obsidian v${pkg.version} 构建完成：`);
  await printSummary();
}

main().catch((err) => {
  console.error('[build] 失败:', err.message ?? err);
  process.exit(1);
});
