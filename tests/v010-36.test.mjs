// V010-36：项目文件夹弹窗 UI 与整体 SP 弹窗风格统一（单层内边距、说明提示卡、底栏分隔与危险操作左置）。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { click, flush, openPlugin } from './helpers/plugin-harness.mjs';

test('V010-36 文件夹弹窗 UI：统一 SP 弹窗结构、说明提示卡与底栏危险按钮', async () => {
  const env = await openPlugin({
    files: { 'PFC/Todo.md': '' },
    pluginData: {
      defaultTagsSeeded: true,
      projectFolders: [{ id: 'f1', title: '客户项目', parentId: '' }],
    },
  });
  try {
    const { root, win } = env;
    click(root.querySelector('[data-action="open-create-folder"]'), win);
    await flush(2);
    let dlg = root.querySelector('[data-role="folder-dialog"]');
    assert.ok(dlg);
    assert.ok(dlg.querySelector('.pfc-sp-dialog__header'));
    assert.equal(dlg.querySelectorAll('[data-role="folder-dialog-note"]').length, 1, '说明区为独立提示卡而非裸段落');
    assert.match(dlg.querySelector('[data-role="folder-dialog-note"]').textContent, /文件夹只用于整理侧栏项目/);
    assert.ok(dlg.querySelector('[data-role="folder-dialog-note"] .pfc-folder-dialog__note-icon'));
    assert.equal(dlg.querySelector('[data-action="delete-folder-dialog"]'), null, '新建模式不显示删除');
    assert.ok(dlg.querySelector('.pfc-sp-dialog__footer [data-action="save-folder-dialog"]'));

    click(root.querySelector('[data-action="open-edit-folder"][data-folder-id="f1"]'), win);
    await flush(2);
    dlg = root.querySelector('[data-role="folder-dialog"]');
    const del = dlg.querySelector('[data-action="delete-folder-dialog"]');
    assert.ok(del);
    assert.ok(del.classList.contains('pfc-folder-dialog__delete'), '删除按钮带独立底栏样式');
  } finally {
    await env.cleanup();
  }
});

test('V010-36 文件夹弹窗 CSS：单层内边距、说明提示卡、底栏分隔与下拉箭头', () => {
  const css = readFileSync(new URL('../styles.css', import.meta.url), 'utf8');
  assert.match(css, /\.pfc-app \.pfc-folder-dialog \.pfc-modal__card\.pfc-sp-dialog \{[^}]*padding: 0 !important;/s);
  assert.match(css, /\.pfc-app \.pfc-folder-dialog select\.pfc-field__control \{[^}]*appearance: none/s);
  assert.match(css, /\.pfc-app \.pfc-folder-dialog__note \{/);
  assert.match(css, /\.pfc-app \.pfc-folder-dialog \.pfc-sp-dialog__footer \{[^}]*border-top: 1px solid/s);
  assert.match(css, /\.pfc-app \.pfc-folder-dialog \.pfc-sp-dialog__footer \.pfc-folder-dialog__delete \{[^}]*margin-right: auto/s);
});