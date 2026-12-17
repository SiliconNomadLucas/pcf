import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'dist');

test('npm run build 产出 dist/main.js、dist/manifest.json、dist/styles.css', () => {
  for (const name of ['main.js', 'manifest.json', 'styles.css']) {
    const file = path.join(dist, name);
    assert.ok(existsSync(file), `缺少构建产物 dist/${name}`);
    assert.ok(statSync(file).size > 0, `dist/${name} 为空`);
  }
});

test('dist/manifest.json 与源 manifest.json 完全一致', () => {
  const src = JSON.parse(readFileSync(path.join(root, 'manifest.json'), 'utf8'));
  const out = JSON.parse(readFileSync(path.join(dist, 'manifest.json'), 'utf8'));
  assert.deepEqual(out, src);
});

test('dist/styles.css 与源 styles.css 一致，且包含 SP 风格组件与主题变量', () => {
  const src = readFileSync(path.join(root, 'styles.css'), 'utf8');
  const out = readFileSync(path.join(dist, 'styles.css'), 'utf8');
  assert.equal(out, src);

  // 只使用 Obsidian 主题变量适配明/暗（不写死 hex 颜色）
  assert.match(out, /var\(--background-primary\)/);
  assert.match(out, /var\(--text-normal\)/);
  assert.match(out, /var\(--interactive-accent\)/);
  assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(out), false, 'styles.css 不应写死十六进制颜色');

  // 关键组件样式：紧凑列表、Add bar / chips、分组、详情抽屉、Snackbar、空态、移动端适配
  for (const selector of [
    '.pfc-app',
    '.pfc-toolbar',
    '.pfc-add-bar',
    '.pfc-chip',
    '.pfc-chip__clear',
    '.pfc-group',
    '.pfc-task',
    '.pfc-task__check',
    '.pfc-subtasks',
    '.pfc-drawer',
    '.pfc-snackbar',
    '.pfc-snackbar__action',
    '.pfc-empty',
    '.pfc-shell',
    '.pfc-sidebar',
    '.pfc-nav-item',
    '.pfc-header__add',
  ]) {
    assert.ok(out.includes(selector), `styles.css 缺少 ${selector}`);
  }
  assert.match(out, /@media\s*\(max-width:\s*640px\)/);
  // 回归：顶栏工具图标的 tooltip 伪元素必须绝对定位，否则会把图标挤出按钮造成右上角重叠
  // 回归：顶栏工具图标的 tooltip 伪元素必须绝对定位，否则会把图标挤出按钮造成右上角重叠
  const actionTooltipRuleStart = out.indexOf('.pfc-app .pfc-header__action::after');
  assert.ok(actionTooltipRuleStart >= 0, 'styles.css 缺少顶栏工具图标 tooltip 规则');
  const actionTooltipRule = out.slice(actionTooltipRuleStart, out.indexOf('}', actionTooltipRuleStart) + 1);
  assert.ok(actionTooltipRule.includes('position: absolute'), '顶栏工具图标 tooltip 必须绝对定位');
  assert.match(out, /--pfc-row-height:\s*44px/, '移动端行高/触控目标需 >= 44px');

  // 粗略括号平衡检查
  const opens = (out.match(/\{/g) ?? []).length;
  const closes = (out.match(/\}/g) ?? []).length;
  assert.equal(opens, closes, 'styles.css 花括号不平衡');
});

test('dist/main.js 为 CommonJS、external obsidian，且不包含文件系统/网络依赖', () => {
  const code = readFileSync(path.join(dist, 'main.js'), 'utf8');

  assert.match(code, /require\("obsidian"\)/, 'obsidian 应保持 external');
  assert.match(code, /module\.exports/, '插件入口应以 CommonJS 导出');

  // v0.1.0 不联网、不直接触碰文件系统
  for (const forbidden of [
    /require\("(node:)?fs"\)/,
    /require\("(node:)?child_process"\)/,
    /require\("(node:)?https?"\)/,
    /\bfetch\s*\(/,
    /XMLHttpRequest/,
    /new\s+WebSocket/,
  ]) {
    assert.equal(forbidden.test(code), false, `dist/main.js 出现禁止项：${forbidden}`);
  }
});
