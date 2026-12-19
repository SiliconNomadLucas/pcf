// V010-07 构建检查：核对 package / manifest / versions / dist 产物的完整性与一致性。
// 由 `npm run verify` 在 build + 全部自动测试之后调用。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const failures = [];
function check(name, cond, detail = '') {
  if (cond) {
    console.log(`[ok] ${name}${detail ? ` :: ${detail}` : ''}`);
  } else {
    failures.push(`${name}${detail ? ` :: ${detail}` : ''}`);
    console.error(`[FAIL] ${name}${detail ? ` :: ${detail}` : ''}`);
  }
}
const read = (rel) => fs.readFileSync(path.join(root, rel));
const readJson = (rel) => JSON.parse(read(rel).toString('utf8'));
const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

const pkg = readJson('package.json');
const manifest = readJson('manifest.json');
const versions = readJson('versions.json');

check('插件 ID 稳定为 pfc-obsidian', manifest.id === 'pfc-obsidian', manifest.id);
check('版本号 package/manifest 一致且为 0.2.0', pkg.version === '0.2.0' && manifest.version === '0.2.0', `${pkg.version}/${manifest.version}`);
check('minAppVersion 合法且 versions.json 映射一致', /^\d+\.\d+\.\d+$/.test(manifest.minAppVersion) && versions[manifest.minAppVersion] === manifest.version, manifest.minAppVersion);
check('isDesktopOnly=false（桌面+移动可用）', manifest.isDesktopOnly === false);
check('manifest 名称/描述非空', typeof manifest.name === 'string' && manifest.name.length > 0 && typeof manifest.description === 'string' && manifest.description.length > 0);

const distMain = read('dist/main.js');
const distManifest = read('dist/manifest.json');
const distStyles = read('dist/styles.css');
check('dist 三产物存在且非空', distMain.length > 0 && distManifest.length > 0 && distStyles.length > 0, `main=${distMain.length}B styles=${distStyles.length}B manifest=${distManifest.length}B`);
check('dist/manifest.json 与源 manifest.json 逐字节一致', Buffer.compare(distManifest, read('manifest.json')) === 0);
check('dist/styles.css 与源 styles.css 逐字节一致', Buffer.compare(distStyles, read('styles.css')) === 0);
const rootMain = read('main.js');
check('根目录 main.js 存在且与 dist/main.js 逐字节一致（克隆仓库即可安装）', Buffer.compare(rootMain, distMain) === 0, `root=${rootMain.length}B`);

const mainText = distMain.toString('utf8');
check('dist/main.js 为 CommonJS 且 external obsidian', /require\(["']obsidian["']\)/.test(mainText) && /module\.exports|exports\./.test(mainText));
const forbidden = [/require\(["'](?:node:)?(?:fs|http|https|net|child_process|dgram|tls)["']\)/, /\bXMLHttpRequest\b/, /\bWebSocket\b/];
const hit = forbidden.filter((re) => re.test(mainText)).map(String);
check('dist/main.js 无文件系统/网络模块与浏览器网络 API', hit.length === 0, hit.join(','));
const urlHits = [...new Set(mainText.match(/https?:\/\/[^\s"'<>)\\]*/gi) ?? [])];
const allowedUrl = /^https?:\/\/(?:(?:127\.0\.0\.1|localhost)(?::\d+)?(?:[/?#]|$)|api\.openai\.com\/v1|your-hub\/pfc|docs\.obsidian\.md|www\.w3\.org\/2000\/svg\/?|server\.arcgisonline\.com(?:[/?#]|$))/i;
const unexpectedUrls = urlHits.filter((u) => !allowedUrl.test(u) && u !== 'http://' && u !== 'https://');
check('无硬编码生产 Hub/密钥地址（仅保留本地默认值与用户配置示例）', unexpectedUrls.length === 0 && !/siliconnomad\.cn/i.test(mainText), unexpectedUrls.slice(0, 5).join(', '));

const runtimeText = mainText.replace(/\/\*[\s\S]*?\*\//g, '');
check('构建产物保留可用的 URL 默认值与校验提示（未被 hxxp 改写）', /hubUrl:\s*"http:\/\/127\.0\.0\.1:8765"/.test(runtimeText) && !/hxxp:\/\//i.test(runtimeText));

const stylesText = distStyles.toString('utf8');
check('styles.css 使用 Obsidian 主题变量、无硬编码十六进制颜色', /var\(--interactive-accent\)|var\(--background-primary\)|var\(--text-normal\)|var\(--pfc-accent/.test(stylesText) && !/#[0-9a-fA-F]{3,8}\b/.test(stylesText));
check('styles.css 包含移动端适配媒体查询', /@media\s*\(max-width:\s*640px\)/.test(stylesText));
check('地图起终点标记样式作用域高于 Obsidian 按钮默认样式', /\.pfc-map__stage\s+\.pfc-map__marker--start/.test(stylesText) && /\.pfc-map__stage\s+\.pfc-map__marker--end/.test(stylesText));

console.log('\n产物哈希：');
for (const rel of ['dist/main.js', 'main.js', 'dist/manifest.json', 'dist/styles.css']) {
  console.log(`  ${rel}  ${sha(read(rel))}  (${read(rel).length} bytes)`);
}
if (failures.length > 0) {
  console.error(`\n构建检查失败：${failures.length} 项`);
  process.exit(1);
}
console.log('\n构建检查通过。');
