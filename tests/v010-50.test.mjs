// V010-50：编辑项目/编辑标签弹窗移除“保存修改”按钮，字段/图标变更后直接自动保存且不关闭弹窗。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { click, flush, openPlugin } from './helpers/plugin-harness.mjs';

function taskLine(id, title, meta = {}) {
  const base = {
    pfc_id: id,
    project: null,
    priority: null,
    scheduled: null,
    due: null,
    tags: [],
    created: '2026-12-01T00:00:00.000Z',
    completedAt: null,
    parent: null,
    ...meta,
  };
  return `- [ ] ${title} %% pfc: ${JSON.stringify(base)} %%`;
}

test('V010-50 单实体编辑弹窗：无保存按钮，名称/图标/颜色/标签属性变更即保存', async () => {
  const env = await openPlugin({
    files: {
      'PFC/Todo.md':
        taskLine('a1', '任务一', { project: '工作', tags: ['阅读'] }) + '\n',
    },
    pluginData: {
      projectEntities: [
        { name: '工作', color: 'blue', archived: false, status: 'active', startDate: '2026-12-01' },
      ],
      tagEntities: [{ name: '阅读', color: 'purple', category: 'topic' }],
    },
  });
  try {
    const { root, win, app } = env;
    click(root.querySelector('[data-action="open-edit-entity"][data-kind="project"][data-name="工作"]'), win);
    await flush(2);
    let dialog = root.querySelector('[data-role="entity-dialog"][data-kind="project"][data-mode="single"]');
    assert.ok(dialog);
    assert.equal(dialog.querySelector('[data-action="entity-save"]'), null, '项目编辑弹窗无保存按钮');

    // 改颜色：change 即保存，弹窗保持打开
    let row = dialog.querySelector('.pfc-entity-row[data-entity-name="工作"]');
    row.querySelector('[data-entity-color]').value = 'green';
    row.querySelector('[data-entity-color]').dispatchEvent(new win.Event('change', { bubbles: true }));
    await flush(5);
    assert.equal(app._settings().projectEntities.find((e) => e.name === '工作').color, 'green');
    assert.ok(root.querySelector('[data-role="entity-dialog"][data-mode="single"]'), '自动保存不关闭弹窗');

    // 改名称 + 截止日期：一次 change 同时保存，弹窗指向新名称
    row = root.querySelector('.pfc-entity-row[data-entity-name="工作"]');
    const nameInput = row.querySelector('[data-entity-input]');
    nameInput.value = '新工作';
    row.querySelector('[data-entity-due]').value = '2026-12-31';
    nameInput.dispatchEvent(new win.Event('change', { bubbles: true }));
    await flush(6);
    const renamed = app._settings().projectEntities.find((e) => e.name === '新工作');
    assert.ok(renamed, '改名自动保存');
    assert.equal(renamed.dueDate, '2026-12-31');
    assert.equal(renamed.color, 'green', '未变的颜色保留');
    assert.equal(
      root.querySelector('.pfc-entity-row[data-entity-name]').dataset.entityName,
      '新工作',
      '弹窗行更新为新名称',
    );
    assert.ok(root.querySelector('[data-action="open-edit-entity"][data-kind="project"][data-name="新工作"]'), '侧栏同步新名称');

    // 选图标：选择后立即写入设置，无需保存按钮
    row = root.querySelector('.pfc-entity-row[data-entity-name="新工作"]');
    click(row.querySelector('[data-action="icon-picker-open"]'), win);
    await flush(2);
    click(root.querySelector('.pfc-icon-picker__item[data-icon="rocket"]'), win);
    await flush(6);
    assert.equal(app._settings().projectEntities.find((e) => e.name === '新工作').icon, 'rocket', '图标选完即保存');
    assert.ok(root.querySelector('[data-role="entity-dialog"][data-mode="single"]'), '选图标后弹窗仍打开');
    assert.ok(root.querySelector('[data-entity-name="新工作"] .pfc-entity-dot .svg-icon[data-icon="rocket"]'));

    // 关闭后重新打开仍是已保存状态
    click(root.querySelector('[data-role="entity-dialog"] [data-action="close-entity-dialog"]'), win);
    await flush(2);
    assert.equal(root.querySelector('[data-role="entity-dialog"]'), null);
    click(root.querySelector('[data-action="open-edit-entity"][data-kind="project"][data-name="新工作"]'), win);
    await flush(2);
    dialog = root.querySelector('[data-role="entity-dialog"][data-mode="single"]');
    assert.equal(dialog.querySelector('[data-entity-input]').value, '新工作');
    assert.equal(dialog.querySelector('[data-entity-color]').value, 'green');
    assert.equal(dialog.querySelector('[data-entity-due]').value, '2026-12-31');

    // 编辑标签：无保存按钮，改类型和颜色即保存
    click(root.querySelector('[data-action="open-edit-entity"][data-kind="tag"][data-name="阅读"]'), win);
    await flush(2);
    dialog = root.querySelector('[data-role="entity-dialog"][data-kind="tag"][data-mode="single"]');
    assert.ok(dialog);
    assert.equal(dialog.querySelector('[data-action="entity-save"]'), null, '标签编辑弹窗无保存按钮');
    row = dialog.querySelector('.pfc-entity-row[data-entity-name="阅读"]');
    row.querySelector('[data-entity-color]').value = 'orange';
    row.querySelector('[data-entity-category]').value = 'domain';
    row.querySelector('[data-entity-category]').dispatchEvent(new win.Event('change', { bubbles: true }));
    await flush(6);
    const tag = app._settings().tagEntities.find((e) => e.name === '阅读');
    assert.equal(tag.color, 'orange');
    assert.equal(tag.category, 'domain');
    assert.ok(root.querySelector('[data-role="entity-dialog"][data-mode="single"]'), '标签自动保存不关闭弹窗');
  } finally {
    await env.cleanup();
  }
});