// V010-43/44/45：规划表单击打开详情栏、搜索栏常驻关闭按钮、项目全部完成后底部「完成项目」一键归档。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { click, flush, inputText, localTodayWithBoundary, openPlugin } from './helpers/plugin-harness.mjs';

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
  return `- [${meta.done ? 'x' : ' '}] ${title} %% pfc: ${JSON.stringify(base)} %%`;
}

function mdFile(rows) {
  return rows
    .map((r) => {
      const { done, ...meta } = r;
      return taskLine(r.id, r.title, { ...meta, done });
    })
    .join('\n') + '\n';
}

test('V010-43 规划表：单击任务行直接打开任务详情栏，勾选完成不误弹详情', async () => {
  const today = localTodayWithBoundary('00:00');
  const env = await openPlugin({
    files: {
      'PFC/Todo.md': taskLine('pl1', '规划表任务', { scheduled: today }) + '\n',
    },
    pluginData: { dayBoundary: '00:00' },
  });
  try {
    const { root, win } = env;
    click(root.querySelector('[data-action="set-scope"][data-scope="planned"]'), win);
    await flush(3);
    const row = root.querySelector('.pfc-task--planner[data-task-id="pl1"]');
    assert.ok(row, '规划表任务行存在');
    click(row.querySelector('.pfc-task__main'), win);
    await flush(3);
    const drawer = root.querySelector('.pfc-drawer[data-task-id="pl1"]');
    assert.ok(drawer, '规划表单击任务打开详情栏');
    assert.equal(drawer.querySelector('[data-drawer-field="title"]')?.value, '规划表任务');

    // 关闭详情后，双击规划表标题不进入行内改标题，仍保持打开详情栏
    click(drawer.querySelector('.pfc-drawer__footer [data-action="close-drawer"]'), win);
    await flush(2);
    assert.equal(root.querySelector('.pfc-drawer'), null);
    const title = root.querySelector('.pfc-task--planner[data-task-id="pl1"] .pfc-task__title');
    assert.ok(title);
    title.dispatchEvent(new win.MouseEvent('dblclick', { bubbles: true, cancelable: true }));
    await flush(2);
    assert.ok(root.querySelector('.pfc-drawer[data-task-id="pl1"]'), '规划表双击后详情栏打开');
    assert.equal(root.querySelector('[data-inline-edit]'), null, '规划表不进入行内改标题');

    // 关闭详情后，勾选完成仍走完成动作且不弹出详情
    click(root.querySelector('.pfc-drawer__footer [data-action="close-drawer"]'), win);
    await flush(2);
    assert.equal(root.querySelector('.pfc-drawer'), null);
    click(root.querySelector('.pfc-task--planner[data-task-id="pl1"] [data-action="toggle-done"]'), win);
    await flush(4);
    assert.equal(root.querySelector('.pfc-drawer'), null, '勾选完成不误弹详情');
    assert.match(env.app._files.get('PFC/Todo.md'), /- \[x\] 规划表任务/);
  } finally {
    await env.cleanup();
  }
});

test('V010-44 搜索栏：始终显示关闭按钮（Lucide X），点击关闭搜索并清空查询', async () => {
  const env = await openPlugin({
    files: {
      'PFC/Todo.md': taskLine('s1', '写周报', { scheduled: '2026-12-17', tags: ['工作'] }) + '\n',
    },
    pluginData: { dayBoundary: '00:00' },
  });
  try {
    const { root, win } = env;
    click(root.querySelector('.pfc-sidebar__footer-item[data-action="open-search"]'), win);
    await flush(2);
    let bar = root.querySelector('[data-role="search-bar"]');
    assert.ok(bar);
    let closeBtn = bar.querySelector('[data-action="close-search"]');
    assert.ok(closeBtn, '空搜索时也显示关闭按钮');
    assert.ok(closeBtn.querySelector('.svg-icon'), '关闭按钮使用 Lucide 图标');
    assert.equal(closeBtn.getAttribute('aria-label'), '关闭搜索');

    const input = root.querySelector('[data-role="search-input"]');
    inputText(root, '[data-role="search-input"]', '工作', win);
    await flush(3);
    assert.equal(root.querySelector('.pfc-toolbar__heading').textContent, '搜索');
    closeBtn = root.querySelector('[data-role="search-bar"] [data-action="close-search"]');
    assert.ok(closeBtn, '有查询时仍显示关闭按钮');
    click(closeBtn, win);
    await flush(3);
    assert.equal(root.querySelector('[data-role="search-bar"]'), null, '关闭后搜索栏隐藏');
    assert.equal(root.querySelector('.pfc-toolbar__heading').textContent, '今天');
    assert.ok(root.querySelector('.pfc-task[data-task-id="s1"]'), '恢复普通列表');

    // 重新打开且不输入任何内容，也可用关闭按钮退出
    click(root.querySelector('.pfc-sidebar__footer-item[data-action="open-search"]'), win);
    await flush(2);
    bar = root.querySelector('[data-role="search-bar"]');
    assert.ok(bar);
    click(bar.querySelector('[data-action="close-search"]'), win);
    await flush(2);
    assert.equal(root.querySelector('[data-role="search-bar"]'), null, '空查询也能关闭搜索');
  } finally {
    await env.cleanup();
  }
});

test('V010-45 项目视图：所有任务（含子任务）完成后底部出现「完成项目」，一键完成并归档', async () => {
  const env = await openPlugin({
    files: {
      'PFC/Todo.md': mdFile([
        { id: 'p1', title: '写第一章', project: '写作', done: true, timeSpent: 30, scheduled: '2026-12-17' },
        { id: 'p2', title: '写第二章', project: '写作', done: true, timeSpent: 20, scheduled: '2026-12-17' },
        { id: 'ps1', title: '写作子任务', project: '写作', parent: 'p1', done: true },
        { id: 'q1', title: '学习主任务', project: '学习', done: true, scheduled: '2026-12-17' },
        { id: 'qs1', title: '学习子任务', project: '学习', parent: 'q1', done: false },
        { id: 'o1', title: '别的项目待办', project: null, done: false, scheduled: '2026-12-17' },
      ]),
    },
    pluginData: {
      dayBoundary: '00:00',
      projectEntities: [
        { name: '写作', color: 'blue', archived: false, status: 'active' },
        { name: '学习', color: 'green', archived: false, status: 'active' },
      ],
    },
  });
  try {
    const { root, win, app } = env;
    // 项目还有未完成子任务时，不显示完成项目入口
    click(root.querySelector('[data-action="select-project"][data-project="学习"]'), win);
    await flush(3);
    assert.equal(root.querySelector('[data-role="finish-project-bar"]'), null, '存在未完成子任务时不显示完成项目');

    click(root.querySelector('[data-action="select-project"][data-project="写作"]'), win);
    await flush(3);
    const bar = root.querySelector('[data-role="finish-project-bar"]');
    assert.ok(bar, '项目全部完成后底部出现完成项目');
    const btn = bar.querySelector('[data-action="open-finish-project"]');
    assert.ok(btn);
    assert.match(btn.textContent, /完成项目/);
    assert.ok(btn.querySelector('.svg-icon'), '完成项目按钮带图标');
    assert.match(btn.getAttribute('aria-label') ?? '', /完成项目「写作」并归档/);

    click(btn, win);
    await flush(10);
    assert.equal(root.querySelector('[data-role="project-complete-prompt"]'), null, '全部完成时不再弹未完成确认');
    const entity = app._settings().projectEntities.find((e) => e.name === '写作');
    assert.equal(entity.done, true, '项目标记已完成');
    assert.equal(entity.archived, true, '项目自动归档');
    assert.equal(entity.status, 'done');
    assert.ok(typeof entity.completedAt === 'string' && Number.isFinite(Date.parse(entity.completedAt)));
    const celebration = root.querySelector('[data-role="project-celebration"]');
    assert.ok(celebration, '弹出项目完成庆祝');
    assert.match(celebration.textContent, /太棒了，项目完成/);
    assert.match(celebration.textContent, /2\/2/, '统计 2 个顶层任务全部完成');
    assert.equal(root.querySelector('[data-action="select-project"][data-project="写作"]'), null, '完成后从侧栏活动项目隐藏');
    assert.ok(root.querySelector('[data-role="archived-projects"]'), '进入已归档分组');
    assert.equal(root.querySelector('[data-role="finish-project-bar"]'), null, '完成后入口消失');
  } finally {
    await env.cleanup();
  }
});