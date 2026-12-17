// V010-30：项目 / 标签图标（对齐 Plan-To-Day：Lucide 图标选择器 + 搜索 + 写入 Markdown 镜像）。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { click, flush, inputText, openPlugin } from './helpers/plugin-harness.mjs';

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

test('V010-30 实体图标规范化：仅使用 Lucide 名称，旧 emoji 自动映射为 Lucide', async () => {
  const { normalizeProjectEntities, normalizeTagEntities, projectIcon, tagIcon } = await import(
    '../src/domain/entities.ts'
  );
  const projects = normalizeProjectEntities([
    { name: 'P1', color: 'blue', archived: false, icon: 'calendar-check' },
    { name: 'P2', color: 'red', archived: false, icon: '🚀' },
  ]);
  assert.equal(projectIcon('P1', projects), 'calendar-check');
  assert.equal(projectIcon('P2', projects), 'rocket');
  const tags = normalizeTagEntities([
    { name: 'T1', color: 'green', icon: 'book-open' },
    { name: 'T2', color: 'red', icon: '⭐' },
  ]);
  assert.equal(tagIcon('T1', tags), 'book-open');
  assert.equal(tagIcon('T2', tags), 'star');
});

test('V010-30 创建项目：图标选择器搜索筛选、选中写入设置与 PFC/projects Markdown 镜像', async () => {
  const env = await openPlugin({ files: { 'PFC/Todo.md': taskLine('t1', '任务一', { project: '旧项目' }) + '\n' } });
  try {
    const { root, win, app } = env;
    click(root.querySelector('[data-action="open-create-project"]'), win);
    await flush(2);
    assert.ok(root.querySelector('[data-role="project-create-dialog"]'), '创建项目弹窗打开');
    click(root.querySelector('[data-action="icon-picker-open"][data-target="project-create"]'), win);
    await flush(2);
    assert.ok(root.querySelector('[data-role="icon-picker"]'), '图标选择器打开');
    assert.ok(root.querySelectorAll('.pfc-icon-picker__item').length >= 60, '展示完整图标库');
    const search = root.querySelector('[data-role="icon-picker-search"]');
    assert.equal(search.getAttribute('placeholder'), '搜索图标...');
    // 搜索过滤：只剩包含 calendar 的图标
    search.value = 'calendar';
    search.dispatchEvent(new win.Event('input', { bubbles: true }));
    await flush(1);
    const visible = Array.from(root.querySelectorAll('.pfc-icon-picker__item')).filter(
      (el) => el.style.display !== 'none',
    );
    assert.ok(visible.length > 0);
    assert.ok(visible.every((el) => (el.dataset.icon ?? '').includes('calendar')));
    // 无匹配提示
    search.value = 'zzz-not-exist';
    search.dispatchEvent(new win.Event('input', { bubbles: true }));
    await flush(1);
    assert.ok(root.querySelector('.pfc-icon-picker__empty'), '无匹配时显示空态');
    // 选中 calendar-check
    click(root.querySelector('.pfc-icon-picker__item[data-icon="calendar-check"]'), win);
    await flush(2);
    assert.equal(root.querySelector('[data-role="icon-picker"]'), null, '选择后关闭选择器');
    assert.ok(root.querySelector('.pfc-icon-field__preview .svg-icon'), '预览区渲染图标');
    setInput(root, win, '[data-project-create-name]', '带图标项目');
    click(root.querySelector('[data-action="save-project-create"]'), win);
    await flush(5);
    const settings = app._settings();
    const proj = settings.projectEntities.find((e) => e.name === '带图标项目');
    assert.ok(proj, '项目已保存');
    assert.equal(proj.icon, 'calendar-check', '图标持久化到设置');
    const mirror = app._files.get('PFC/projects/带图标项目.md');
    assert.ok(mirror, '生成项目 Markdown 镜像');
    assert.match(mirror, /icon:\s*"?calendar-check"?/, 'Markdown frontmatter 可读地记录 icon');
    // 侧栏显示图标 SVG
    const sidebarBtn = root.querySelector('[data-action="select-project"][data-project="带图标项目"]');
    assert.ok(sidebarBtn.querySelector('.svg-icon[data-icon="calendar-check"]'), '侧栏项目显示所选图标');
  } finally {
    await env.cleanup();
  }
});

function setInput(root, win, selector, value) {
  const el = root.querySelector(selector);
  assert.ok(el, `找到 ${selector}`);
  el.value = value;
  el.dispatchEvent(new win.Event('input', { bubbles: true }));
}

test('V010-30 创建标签：图标库选图标写回 Markdown 镜像并在侧栏/任务芯片显示', async () => {
  const env = await openPlugin({
    files: { 'PFC/Todo.md': taskLine('t1', '读书', { tags: ['书籍'] }) + '\n' },
  });
  try {
    const { root, win, app } = env;
    click(root.querySelector('[data-action="open-create-tag"]'), win);
    await flush(2);
    assert.ok(root.querySelector('[data-role="tag-dialog"]'), '创建标签弹窗打开');
    inputText(root, '[data-tag-dialog-name]', '测试标签', win);
    click(root.querySelector('[data-action="icon-picker-open"][data-target="tag-dialog"]'), win);
    await flush(2);
    assert.ok(root.querySelector('[data-role="icon-picker"]'));
    click(root.querySelector('.pfc-icon-picker__item[data-icon="book-open"]'), win);
    await flush(2);
    assert.equal(root.querySelector('[data-tag-dialog-icon]').value, 'book-open', '输入框同步图标名');
    click(root.querySelector('[data-action="save-tag-dialog"]'), win);
    await flush(5);
    const tag = app._settings().tagEntities.find((e) => e.name === '测试标签');
    assert.ok(tag);
    assert.equal(tag.icon, 'book-open');
    const mirror = app._files.get('PFC/tags/测试标签.md');
    assert.ok(mirror, '生成标签 Markdown 镜像');
    assert.match(mirror, /icon:\s*"?book-open"?/);
    assert.ok(!/undefined/.test(mirror), 'frontmatter 不输出 undefined');
    const sidebarBtn = root.querySelector('[data-action="select-tag"][data-tag="测试标签"]');
    assert.ok(sidebarBtn.querySelector('.svg-icon[data-icon="book-open"]'), '侧栏标签显示 Lucide 图标');
  } finally {
    await env.cleanup();
  }
});

test('V010-30 单实体编辑弹窗：为已有项目/标签换图标，保存后写回设置', async () => {
  const env = await openPlugin({ files: { 'PFC/Todo.md': taskLine('t1', '任务一', { tags: ['书籍'] }) + '\n' } });
  try {
    const { root, win, app } = env;
    click(root.querySelector('[data-action="open-edit-entity"][data-kind="tag"][data-name="书籍"]'), win);
    await flush(2);
    assert.ok(root.querySelector('[data-role="entity-dialog"][data-kind="tag"][data-mode="single"]'));
    const row = root.querySelector('[data-entity-name="书籍"]');
    assert.ok(row, '找到书籍标签行');
    click(row.querySelector('[data-action="icon-picker-open"]'), win);
    await flush(2);
    click(root.querySelector('.pfc-icon-picker__item[data-icon="library"]'), win);
    await flush(5);
    assert.ok(
      root.querySelector('[data-entity-name="书籍"] .pfc-entity-dot .svg-icon[data-icon="library"]'),
      '行内圆点预览新图标',
    );
    const saved = app._settings().tagEntities.find((e) => e.name === '书籍');
    assert.equal(saved.icon, 'library', '标签图标选完即自动保存');
    assert.ok(root.querySelector('[data-role="entity-dialog"][data-mode="single"]'), '选图标后弹窗保持打开');

    // 创建带图标项目，再从侧栏项目行编辑按钮换图标
    click(root.querySelector('[data-action="open-create-project"]'), win);
    await flush(2);
    setInput(root, win, '[data-project-create-name]', '临时项目');
    click(root.querySelector('[data-action="icon-picker-open"][data-target="project-create"]'), win);
    await flush(2);
    click(root.querySelector('.pfc-icon-picker__item[data-icon="rocket"]'), win);
    await flush(2);
    click(root.querySelector('[data-action="save-project-create"]'), win);
    await flush(5);
    click(root.querySelector('[data-action="open-edit-entity"][data-kind="project"][data-name="临时项目"]'), win);
    await flush(2);
    const projectRow = root.querySelector('[data-entity-name="临时项目"]');
    click(projectRow.querySelector('[data-action="icon-picker-open"]'), win);
    await flush(2);
    click(root.querySelector('.pfc-icon-picker__item[data-icon="briefcase"]'), win);
    await flush(5);
    const proj = app._settings().projectEntities.find((e) => e.name === '临时项目');
    assert.equal(proj.icon, 'briefcase', '项目图标选完即自动保存');
    assert.ok(root.querySelector('[data-role="entity-dialog"][data-mode="single"]'), '选图标后弹窗保持打开');
  } finally {
    await env.cleanup();
  }
});