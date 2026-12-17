// V010-41（已被 V010-46 取代）：侧栏项目分区不再有管理按钮，改为项目行右侧 pencil 编辑按钮。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { flush, openPlugin } from './helpers/plugin-harness.mjs';

test('V010-41 项目分区不再显示管理按钮，项目行提供 pencil 编辑入口', async () => {
  const env = await openPlugin({
    files: { 'PFC/Todo.md': '' },
    pluginData: { projectEntities: [{ name: '工作', color: 'blue', archived: false }] },
  });
  try {
    const { root } = env;
    await flush(2);
    assert.equal(root.querySelector('[data-action="open-entity-dialog"]'), null, '不再有管理项目按钮');
    const editBtn = root.querySelector('[data-action="open-edit-entity"][data-kind="project"][data-name="工作"]');
    assert.ok(editBtn, '项目行存在编辑按钮');
    assert.equal(editBtn.getAttribute('aria-label'), '编辑项目 工作');
    assert.equal(editBtn.getAttribute('title'), null, '统一由 aria-label 提供单一悬停提示');
    assert.ok(editBtn.querySelector('.svg-icon[data-icon="pencil"]'), '使用 pencil 编辑图标');
    assert.equal(editBtn.querySelector('.svg-icon[data-icon="eye"]'), null, '不再使用眼睛图标');
  } finally {
    await env.cleanup();
  }
});