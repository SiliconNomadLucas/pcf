// V010-42：项目属性（开始时间 / 截止时间 / 项目状态 / 项目标签），可读写入项目 md。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { click, flush, inputText, openPlugin, setInputValue } from './helpers/plugin-harness.mjs';
import { loadTsModule } from './helpers/load-ts.mjs';

test('V010-42 项目属性领域：日期归一化、标签清理、状态同步 archived/done', () => {
  const { normalizeProjectEntities, normalizeProjectDate, normalizeProjectTags, projectStatus } = loadTsModule(
    'src/domain/entities.ts',
  );
  assert.equal(normalizeProjectDate('2026-12-01'), '2026-12-01');
  assert.equal(normalizeProjectDate('2026-02-30'), '');
  assert.equal(normalizeProjectDate('not-a-date'), '');
  assert.deepEqual(normalizeProjectTags(['#工作', ' 设计 ', '工作', 'bad tag', '']), ['工作', '设计']);

  const paused = normalizeProjectEntities([
    { name: 'P', color: 'blue', archived: false, status: 'paused', startDate: '2026-12-01', dueDate: '2026-12-31', tags: ['工作'] },
  ])[0];
  assert.equal(paused.status, 'paused');
  assert.equal(paused.archived, false);
  assert.equal(projectStatus(paused), 'paused');
  assert.equal(paused.startDate, '2026-12-01');
  assert.equal(paused.dueDate, '2026-12-31');
  assert.deepEqual(paused.tags, ['工作']);

  const done = normalizeProjectEntities([
    { name: 'D', color: 'red', archived: false, status: 'done', completedAt: '2026-12-16T10:00:00.000Z' },
  ])[0];
  assert.equal(projectStatus(done), 'done');
  assert.equal(done.archived, true);
  assert.equal(done.done, true);
});

test('V010-42 创建项目：属性表单保存到设置与项目 md 可读 frontmatter，并在侧栏提示', async () => {
  const env = await openPlugin({
    files: { 'PFC/Todo.md': '' },
    pluginData: { defaultTagsSeeded: true, tagEntities: [{ name: '工作', color: 'blue' }] },
  });
  try {
    const { root, win, app } = env;
    click(root.querySelector('[data-action="open-create-project"]'), win);
    await flush(2);
    const dialog = root.querySelector('[data-role="project-create-dialog"]');
    assert.ok(dialog);
    assert.ok(dialog.querySelector('.pfc-sp-dialog__body'), '创建项目弹窗使用可滚动内容区');
    assert.ok(dialog.querySelector('[data-project-create-start]'), '开始时间字段');
    assert.ok(dialog.querySelector('[data-project-create-due]'), '截止时间字段');
    assert.ok(dialog.querySelector('[data-project-create-status]'), '状态字段');
    assert.ok(dialog.querySelector('[data-project-create-tags]'), '标签字段');
    inputText(root, '[data-project-create-name]', '带属性项目', win);
    inputText(root, '[data-project-create-start]', '2026-12-01', win);
    inputText(root, '[data-project-create-due]', '2026-12-31', win);
    setInputValue(dialog.querySelector('[data-project-create-status]'), 'paused', win, 'change');
    inputText(root, '[data-project-create-tags]', '工作 设计', win);
    click(root.querySelector('[data-action="save-project-create"]'), win);
    await flush(5);

    const entity = app._settings().projectEntities.find((e) => e.name === '带属性项目');
    assert.ok(entity, '项目已创建');
    assert.equal(entity.status, 'paused');
    assert.equal(entity.startDate, '2026-12-01');
    assert.equal(entity.dueDate, '2026-12-31');
    assert.deepEqual(entity.tags, ['工作', '设计']);
    assert.equal(entity.archived, false);

    const mirror = app._files.get('PFC/projects/带属性项目.md');
    assert.ok(mirror, '生成项目 md');
    assert.match(mirror, /status:\s*"paused"/);
    assert.match(mirror, /start_date:\s*"2026-12-01"/);
    assert.match(mirror, /due_date:\s*"2026-12-31"/);
    assert.match(mirror, /tags:\s*\n\s*- "\[\[PFC\/tags\/工作\|工作\]\]"\s*\n\s*- "\[\[PFC\/tags\/设计\|设计\]\]"/);

    const sidebarBtn = root.querySelector('[data-action="select-project"][data-project="带属性项目"]');
    assert.ok(sidebarBtn, '侧栏出现项目');
    assert.equal(sidebarBtn.getAttribute('data-project-status'), 'paused');
    assert.equal(sidebarBtn.getAttribute('data-project-due'), '2026-12-31');
    assert.equal(sidebarBtn.querySelector('.pfc-sidebar__item-badge').textContent, '暂停');
    const title = sidebarBtn.getAttribute('aria-label');
    assert.match(title, /暂停/);
    assert.match(title, /开始 2026-12-01/);
    assert.match(title, /截止 2026-12-31/);
    assert.match(title, /标签 #工作 #设计/);
  } finally {
    await env.cleanup();
  }
});

test('V010-42 项目编辑弹窗：项目行可编辑属性并保存，md 同步更新', async () => {
  const env = await openPlugin({
    files: { 'PFC/Todo.md': '' },
    pluginData: {
      projectEntities: [
        {
          name: '工作',
          color: 'blue',
          archived: false,
          status: 'active',
          startDate: '2026-12-01',
          dueDate: '2026-12-20',
          tags: ['旧标签'],
        },
      ],
    },
  });
  try {
    const { root, win, app } = env;
    click(root.querySelector('[data-action="open-edit-entity"][data-kind="project"][data-name="工作"]'), win);
    await flush(2);
    assert.equal(root.querySelector('[data-role="entity-dialog"]').dataset.mode, 'single');
    const row = root.querySelector('.pfc-entity-row[data-entity-name="工作"]');
    assert.ok(row);
    assert.ok(row.querySelector('[data-entity-attrs]'), '项目行含属性区');
    assert.equal(row.querySelector('[data-entity-start]').value, '2026-12-01');
    assert.equal(row.querySelector('[data-entity-due]').value, '2026-12-20');
    assert.equal(row.querySelector('[data-entity-tags]').value, '旧标签');
    setInputValue(row.querySelector('[data-entity-start]'), '2026-12-02', win);
    setInputValue(row.querySelector('[data-entity-due]'), '2026-12-28', win);
    row.querySelector('[data-entity-status-select]').value = 'paused';
    const tagsInput = row.querySelector('[data-entity-tags]');
    setInputValue(tagsInput, '复盘 年度', win);
    setInputValue(tagsInput, '复盘 年度', win, 'change');
    await flush(5);

    const saved = app._settings().projectEntities.find((e) => e.name === '工作');
    assert.equal(saved.status, 'paused');
    assert.equal(saved.startDate, '2026-12-02');
    assert.equal(saved.dueDate, '2026-12-28');
    assert.deepEqual(saved.tags, ['复盘', '年度']);
    const mirror = app._files.get('PFC/projects/工作.md');
    assert.match(mirror, /status:\s*"paused"/);
    assert.match(mirror, /start_date:\s*"2026-12-02"/);
    assert.match(mirror, /due_date:\s*"2026-12-28"/);
    assert.match(mirror, /tags:\s*\n\s*- "\[\[PFC\/tags\/复盘\|复盘\]\]"\s*\n\s*- "\[\[PFC\/tags\/年度\|年度\]\]"/);
    assert.ok(root.querySelector('[data-role="entity-dialog"][data-mode="single"]'), '自动保存后编辑弹窗保持打开');
    assert.equal(row.querySelector('[data-action="entity-save"]'), null, '自动保存弹窗无保存按钮');
  } finally {
    await env.cleanup();
  }
});