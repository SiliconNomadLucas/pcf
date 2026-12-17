import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function readJson(rel) {
  return JSON.parse(readFileSync(path.join(root, rel), 'utf8'));
}

test('manifest.json 满足 Obsidian 插件清单约束（V010-02 完成标准）', () => {
  const manifest = readJson('manifest.json');
  const pkg = readJson('package.json');

  assert.equal(manifest.id, 'pfc-obsidian');
  assert.equal(manifest.version, '0.1.0');
  assert.equal(manifest.version, pkg.version);
  assert.equal(typeof manifest.name, 'string');
  assert.ok(manifest.name.length > 0);
  assert.match(manifest.minAppVersion, /^\d+\.\d+\.\d+$/);
  assert.equal(manifest.isDesktopOnly, false, 'v0.1.0 需同时支持桌面与移动端 Obsidian');
  assert.equal(typeof manifest.description, 'string');
  assert.ok(manifest.description.length > 0);
});

test('versions.json 覆盖 manifest.minAppVersion', () => {
  const manifest = readJson('manifest.json');
  const versions = readJson('versions.json');
  assert.equal(versions[manifest.minAppVersion], manifest.version);
});

test('package.json 提供 build / test / typecheck 脚本与所需工具链', () => {
  const pkg = readJson('package.json');
  assert.ok(pkg.scripts.build, '缺少 build 脚本');
  assert.ok(pkg.scripts.test, '缺少 test 脚本');
  assert.ok(pkg.scripts.typecheck, '缺少 typecheck 脚本');
  const dev = pkg.devDependencies ?? {};
  assert.ok(dev.esbuild, '缺少 esbuild');
  assert.ok(dev.typescript, '缺少 typescript');
  assert.ok(dev.obsidian, '缺少 obsidian 类型包');
});
