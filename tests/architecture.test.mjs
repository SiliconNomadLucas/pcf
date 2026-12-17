import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = path.join(root, 'src');

function listTs(dir) {
  const abs = path.join(src, dir);
  if (!existsSync(abs)) return [];
  return readdirSync(abs)
    .filter((f) => f.endsWith('.ts'))
    .map((f) => ({ name: `${dir}/${f}`, code: readFileSync(path.join(abs, f), 'utf8') }));
}

const uiFiles = listTs('ui');
const coreFiles = [...listTs('core'), ...listTs('domain'), ...listTs('storage')];

test('工程目录分层清晰：core / domain / storage / ui 各自独立存在', () => {
  for (const dir of ['core', 'domain', 'storage', 'ui']) {
    assert.ok(existsSync(path.join(src, dir)), `缺少 src/${dir}`);
  }
  assert.ok(existsSync(path.join(src, 'main.ts')), '缺少插件入口 src/main.ts');
  assert.ok(uiFiles.length > 0, 'src/ui 至少包含一个视图模块');
});

test('UI 不直接读写文件：不 import fs、不调用 vault 文件 API、不联网', () => {
  const forbidden = [
    /\bfrom\s+['"](node:)?(fs|fs\/promises|child_process|http|https|net|tls)['"]/,
    /\brequire\s*\(/,
    /\bimport\s*\(/,
    /\bfetch\s*\(/,
    /\bXMLHttpRequest\b/,
    /\bWebSocket\b/,
    /\b(vault|app)\.(read|readBinary|cachedRead|modify|create|createBinary|delete|trash|process|rename)\b/,
    /\bvault\.adapter\b/,
  ];

  for (const file of uiFiles) {
    for (const pattern of forbidden) {
      assert.equal(
        pattern.test(file.code),
        false,
        `src/${file.name} 命中禁止项 ${pattern}（UI 必须经由 VaultFilePort/领域接口访问数据）`,
      );
    }
  }
});

test('UI 只依赖 core/domain 接口，不直接依赖 storage 实现', () => {
  for (const file of uiFiles) {
    const specifiers = [...file.code.matchAll(/from\s+['"]([^'"]+)['"]/g)].map((m) => m[1]);
    for (const spec of specifiers) {
      assert.equal(
        /(^|\/)storage(\/|$)/.test(spec),
        false,
        `src/${file.name} 不应 import 存储实现：${spec}`,
      );
    }
  }
});

test('core / domain / storage 不反向依赖 ui 或 Obsidian 运行时', () => {
  for (const file of coreFiles) {
    const specifiers = [...file.code.matchAll(/from\s+['"]([^'"]+)['"]/g)].map((m) => m[1]);
    for (const spec of specifiers) {
      assert.equal(/(^|\/)ui(\/|$)/.test(spec), false, `src/${file.name} 不应依赖 UI：${spec}`);
      assert.notEqual(spec, 'obsidian', `src/${file.name} 不应 import obsidian`);
    }
  }
});

test('main.ts 负责装配：注入 storage 实现并注册 UI 视图', () => {
  const main = readFileSync(path.join(src, 'main.ts'), 'utf8');
  assert.match(main, /from\s+['"]\.\/storage\/obsidian-vault-files['"]/);
  assert.match(main, /from\s+['"]\.\/core\/ports['"]/);
  assert.match(main, /from\s+['"]\.\/ui\/pfc-todo-view['"]/);
  assert.match(main, /new\s+ObsidianVaultFiles\(/);
  assert.match(main, /registerView\(/);
  assert.match(main, /from\s+['"]\.\/core\/paths['"]/);
});
