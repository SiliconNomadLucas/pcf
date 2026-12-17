// V010-59：清理已停用的快捷键帮助弹窗/旧文案/旧入口，确保界面与“插件不提供键盘快捷键”的现状一致
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { flush, openPlugin, pressKey } from './helpers/plugin-harness.mjs';

test('V010-59 快捷键帮助旧弹窗与旧文案已从产物移除', () => {
  const js = fs.readFileSync('dist/main.js', 'utf8');
  const css = fs.readFileSync('dist/styles.css', 'utf8');
  assert.ok(!js.includes('快捷键帮助'), '构建产物不再包含快捷键帮助弹窗文案/代码');
  assert.ok(!js.includes('可在插件设置 → 快捷键中自定义'), '不再声称可在设置中自定义快捷键');
  assert.ok(!js.includes('open-shortcut-help') && !js.includes('close-shortcut-help'), '不再保留快捷键帮助 action');
  assert.ok(!css.includes('.pfc-shortcut-list') && !css.includes('.pfc-shortcut-row'), '移除快捷键帮助专用样式');
});

test('V010-59 界面无快捷键帮助入口，按 ? 不会打开旧弹窗', async () => {
  const env = await openPlugin({ files: { 'PFC/Todo.md': '' } });
  try {
    const { root, doc, win } = env;
    assert.equal(root.querySelector('[data-action="open-shortcut-help"]'), null);
    assert.equal(root.querySelector('[data-role="shortcut-help"]'), null);
    pressKey(doc, win, '?', { shiftKey: true });
    await flush(3);
    assert.equal(root.querySelector('[data-role="shortcut-help"]'), null, '? 不再打开快捷键帮助');
    assert.ok(!root.textContent.includes('快捷键帮助'));
    assert.ok(!root.textContent.includes('可在插件设置 → 快捷键中自定义'));
  } finally {
    await env.cleanup();
  }
});