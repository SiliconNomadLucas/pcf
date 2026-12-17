// V010-46：移除项目/标签管理入口与列表窗口；改为侧栏项目/标签悬停显示编辑按钮，点击打开单实体编辑弹窗。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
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

test('V010-46 侧栏项目/标签：无管理按钮与列表窗口，悬停编辑按钮打开单实体编辑弹窗', async () => {
  const env = await openPlugin({
    files: {
      'PFC/Todo.md':
        taskLine('e1', '实体任务', { project: '工作', tags: ['阅读'] }) + '\n',
    },
    pluginData: {
      projectEntities: [
        { name: '工作', color: 'blue', archived: false, status: 'active', startDate: '2026-12-01', tags: ['旧'] },
        { name: '个人', color: 'green', archived: false, status: 'active' },
      ],
      tagEntities: [{ name: '阅读', color: 'purple', category: 'topic' }],
    },
  });
  try {
    const { root, win, app } = env;
    // 不再有管理项目 / 管理标签按钮
    assert.equal(root.querySelector('[data-action="open-entity-dialog"]'), null, '项目分区无管理按钮');
    const projectActions = root.querySelector('[data-sidebar-section="projects"] .pfc-sidebar__section-actions');
    assert.equal(projectActions.querySelector('[data-action="open-entity-dialog"]'), null);
    assert.ok(projectActions.querySelector('[data-action="open-create-project"]'), '仅保留新建按钮');
    const tagActions = root.querySelector('[data-sidebar-section="tags"] .pfc-sidebar__section-actions');
    assert.equal(tagActions.querySelector('[data-action="open-entity-dialog"]'), null);
    assert.ok(tagActions.querySelector('[data-action="open-create-tag"]'), '仅保留新建标签按钮');

    // 每个侧栏项目/标签行都有右侧编辑按钮
    const projEdit = root.querySelector('[data-action="open-edit-entity"][data-kind="project"][data-name="工作"]');
    assert.ok(projEdit, '项目行有编辑按钮');
    assert.ok(projEdit.closest('.pfc-sidebar__entity-row'), '编辑按钮位于项目行容器内');
    assert.equal(projEdit.getAttribute('aria-label'), '编辑项目 工作');
    assert.ok(projEdit.querySelector('.svg-icon[data-icon="pencil"]'), '编辑按钮使用 pencil 图标');
    const tagEdit = root.querySelector('[data-action="open-edit-entity"][data-kind="tag"][data-name="阅读"]');
    assert.ok(tagEdit, '标签行有编辑按钮');
    assert.equal(tagEdit.getAttribute('aria-label'), '编辑标签 #阅读');

    // 点击项目编辑按钮：只显示该项目的单实体弹窗，而非管理列表
    click(projEdit, win);
    await flush(2);
    let dialog = root.querySelector('[data-role="entity-dialog"][data-kind="project"]');
    assert.ok(dialog);
    assert.equal(dialog.dataset.mode, 'single');
    assert.equal(dialog.querySelector('.pfc-modal__title').textContent, '编辑项目');
    assert.equal(dialog.querySelectorAll('.pfc-entity-row').length, 1, '仅列出当前项目');
    assert.equal(dialog.querySelector('.pfc-entity-row').dataset.entityName, '工作');
    assert.equal(dialog.querySelector('.pfc-sp-dialog__header [data-action="open-create-project"]'), null, '编辑弹窗没有新建按钮');
    assert.equal(dialog.querySelector('.pfc-entity-row [data-action="entity-save"]'), null, '单实体编辑弹窗无保存按钮（自动保存）');
    assert.ok(dialog.querySelector('.pfc-entity-row [data-action="entity-delete"]'));
    assert.equal(dialog.querySelector('[data-action="entity-hide"]'), null, '单实体编辑不提供隐藏（避免无管理窗口无法恢复）');
    assert.equal(dialog.querySelector('[data-entity-start]').value, '2026-12-01');

    // 修改名称/颜色/日期：change 即自动保存，写回设置与 Markdown，弹窗保持打开
    const row = dialog.querySelector('.pfc-entity-row');
    const nameInput = row.querySelector('[data-entity-input]');
    nameInput.value = '工作新版';
    row.querySelector('[data-entity-color]').value = 'red';
    row.querySelector('[data-entity-start]').value = '2026-12-03';
    row.querySelector('[data-entity-tags]').value = '年度 复盘';
    nameInput.dispatchEvent(new win.Event('change', { bubbles: true }));
    await flush(6);
    assert.ok(root.querySelector('[data-role="entity-dialog"][data-mode="single"]'), '自动保存后弹窗保持打开');
    assert.equal(root.querySelector('[data-entity-name]').dataset.entityName, '工作新版', '重命名后弹窗指向新名称');
    const saved = app._settings().projectEntities.find((e) => e.name === '工作新版');
    assert.ok(saved);
    assert.equal(saved.color, 'red');
    assert.equal(saved.startDate, '2026-12-03');
    assert.deepEqual(saved.tags, ['年度', '复盘']);
    assert.equal(root.querySelector('[data-action="select-project"][data-project="工作新版"]') !== null, true);
    const mirror = app._files.get('PFC/projects/工作新版.md');
    assert.ok(mirror);
    assert.match(mirror, /start_date:\s*"2026-12-03"/);

    // 标签编辑弹窗：只显示当前标签，修改类型/颜色后保存并关闭
    click(root.querySelector('[data-action="open-edit-entity"][data-kind="tag"][data-name="阅读"]'), win);
    await flush(2);
    dialog = root.querySelector('[data-role="entity-dialog"][data-kind="tag"]');
    assert.ok(dialog);
    assert.equal(dialog.dataset.mode, 'single');
    assert.equal(dialog.querySelector('.pfc-modal__title').textContent, '编辑标签');
    assert.equal(dialog.querySelectorAll('.pfc-entity-row').length, 1);
    assert.equal(dialog.querySelector('.pfc-entity-row').dataset.entityName, '阅读');
    assert.equal(dialog.querySelector('.pfc-sp-dialog__header [data-action="open-create-tag"]'), null);
    const trow = dialog.querySelector('.pfc-entity-row');
    assert.equal(trow.querySelector('[data-action="entity-save"]'), null, '标签编辑弹窗无保存按钮');
    const tname = trow.querySelector('[data-entity-input]');
    tname.value = '深读';
    trow.querySelector('[data-entity-color]').value = 'orange';
    trow.querySelector('[data-entity-category]').value = 'domain';
    tname.dispatchEvent(new win.Event('change', { bubbles: true }));
    await flush(6);
    assert.ok(root.querySelector('[data-role="entity-dialog"][data-mode="single"]'), '标签自动保存后弹窗保持打开');
    const tsaved = app._settings().tagEntities.find((e) => e.name === '深读');
    assert.ok(tsaved);
    assert.equal(tsaved.color, 'orange');
    assert.equal(tsaved.category, 'domain');
    assert.ok(root.querySelector('[data-action="select-tag"][data-tag="深读"]'));
  } finally {
    await env.cleanup();
  }
});

test('V010-46 悬停显示编辑按钮的 CSS 契约与移动端常显', () => {
  const css = readFileSync(new URL('../styles.css', import.meta.url), 'utf8');
  assert.ok(css.includes('.pfc-app button.pfc-sidebar__entity-edit'), '编辑按钮样式存在');
  assert.match(css, /button\.pfc-sidebar__entity-edit\s*\{[^}]*opacity:\s*0;[^}]*pointer-events:\s*none;/s, '默认隐藏');
  assert.match(css, /\.pfc-sidebar__entity-row:hover button\.pfc-sidebar__entity-edit[\s\S]*?opacity:\s*0\.9;[\s\S]*?pointer-events:\s*auto;/, '悬停显示');
  assert.match(css, /@media \(hover: none\)\s*\{[\s\S]*?button\.pfc-sidebar__entity-edit[\s\S]*?opacity:\s*0\.85;/, '触屏常显');
});