// V010-47/48/49：点击标签不筛选当前视图；今日工作影响改为 1-5 星；侧栏项目/标签支持拖拽移动。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { click, flush, localTodayWithBoundary, openPlugin } from './helpers/plugin-harness.mjs';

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

function dragEvent(win, type, y = 0) {
  const ev = new win.Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(ev, 'clientY', { value: y });
  return ev;
}

test('V010-47 点击侧栏标签不影响当前视图、不设置标签筛选', async () => {
  const today = localTodayWithBoundary();
  const env = await openPlugin({
    files: {
      'PFC/Todo.md':
        taskLine('t1', '写报告', { scheduled: today, tags: ['工作'], project: '项目A' }) + '\n' +
        taskLine('t2', '买菜', { scheduled: today, tags: ['生活'], project: '项目B' }) + '\n',
    },
    pluginData: { dayBoundary: '00:00', defaultTagsSeeded: true, tagEntities: [
      { name: '生活', color: 'green', category: 'topic' },
      { name: '工作', color: 'blue', category: 'topic' },
    ] },
  });
  try {
    const { root, win } = env;
    const before = {
      heading: root.querySelector('.pfc-toolbar__heading')?.textContent,
      titles: [...root.querySelectorAll('.pfc-task__title')].map((e) => e.textContent),
    };
    click(root.querySelector('[data-action="select-tag"][data-tag="生活"]'), win);
    await flush(2);
    assert.equal(root.querySelector('.pfc-toolbar__heading')?.textContent, before.heading, '视图标题不变');
    assert.deepEqual([...root.querySelectorAll('.pfc-task__title')].map((e) => e.textContent), before.titles, '任务列表不变');
    assert.equal(root.querySelector('.pfc-toolbar__tag-filter'), null, '不显示标签筛选芯片');
    assert.equal(root.querySelector('[data-action="select-tag"][data-tag="生活"]').classList.contains('is-active'), false, '不高亮标签');
  } finally {
    await env.cleanup();
  }
});

test('V010-48 完成一天评估：今天的工作影响为 1-5 星并保存 5 星', async () => {
  const today = localTodayWithBoundary('00:00');
  const env = await openPlugin({
    files: { 'PFC/Todo.md': taskLine('i1', '今天的任务', { scheduled: today }) + '\n' },
    pluginData: { dayBoundary: '00:00' },
  });
  try {
    const { root, win, app } = env;
    click(root.querySelector('[data-action="open-finish-day"]'), win);
    await flush(3);
    click(root.querySelector('[data-action="finish-day-tab"][data-tab="eval"]'), win);
    await flush(3);
    const stars = [...root.querySelectorAll('[data-action="finish-day-impact"]')];
    assert.equal(stars.length, 5, '工作影响应有 5 颗星');
    assert.deepEqual(stars.map((s) => s.dataset.value), ['1', '2', '3', '4', '5']);
    assert.match(root.querySelector('.pfc-eval-stars').getAttribute('aria-label'), /1–5/);
    assert.match(root.querySelector('.pfc-daily-summary__eval').textContent, /5 = 影响很大/);
    click(stars[4], win);
    await flush(4);
    assert.equal(app._pluginData.dailyEvaluation[today]?.impact, 5, '可保存 5 星');
    assert.ok(root.querySelector('[data-action="finish-day-impact"][data-value="5"]').classList.contains('is-active'));
  } finally {
    await env.cleanup();
  }
});

test('V010-49 侧栏项目/标签拖拽移动：重排并写入顺序、项目跨文件夹、标签跨类型分组', async () => {
  const env = await openPlugin({
    files: {
      'PFC/Todo.md':
        taskLine('d1', '拖拽任务', { tags: ['甲'] }) + '\n' +
        taskLine('d2', '拖拽任务2', { tags: ['乙'] }) + '\n',
    },
    pluginData: {
      defaultTagsSeeded: true,
      projectFolders: [{ id: 'f1', title: '客户项目' }],
      projectEntities: [
        { name: '客户官网', color: 'blue', archived: false, status: 'active', folderId: 'f1' },
        { name: '个人', color: 'green', archived: false, status: 'active' },
        { name: '工作', color: 'blue', archived: false, status: 'active' },
      ],
      tagEntities: [
        { name: '甲', color: 'blue', category: 'domain' },
        { name: '乙', color: 'gray', category: 'topic' },
      ],
    },
  });
  try {
    const { root, win, app } = env;
    const row = (kind, name) =>
      root.querySelector(`.pfc-sidebar__entity-row[data-sidebar-entity-kind="${kind}"][data-sidebar-entity-name="${name}"]`);
    assert.ok(row('project', '个人').getAttribute('draggable') === 'true', '项目行可拖拽');
    assert.ok(row('tag', '乙').getAttribute('draggable') === 'true', '标签行可拖拽');

    // 项目：个人拖到 工作 之前 → 顺序生效
    const pSrc = row('project', '个人');
    const pTarget = row('project', '工作');
    pSrc.dispatchEvent(dragEvent(win, 'dragstart'));
    assert.ok(pSrc.classList.contains('is-dragging'));
    pTarget.dispatchEvent(dragEvent(win, 'dragover', 0));
    assert.ok(pTarget.classList.contains('is-drop-before'));
    pTarget.dispatchEvent(dragEvent(win, 'drop', 0));
    await flush(6);
    const order = app._pluginData.projectOrder;
    assert.deepEqual(order.slice(0, 2), ['个人', '工作'], '项目拖拽顺序持久化');
    const domProjects = [...root.querySelectorAll('[data-action="select-project"]')].map((b) => b.dataset.project);
    assert.ok(domProjects.indexOf('个人') < domProjects.indexOf('工作'), '侧栏 DOM 顺序更新');

    // 项目跨文件夹：工作拖到 客户官网 之前 → 进入客户项目文件夹
    const p2 = row('project', '工作');
    const p3 = row('project', '客户官网');
    p2.dispatchEvent(dragEvent(win, 'dragstart'));
    p3.dispatchEvent(dragEvent(win, 'dragover', 0));
    p3.dispatchEvent(dragEvent(win, 'drop', 0));
    await flush(6);
    assert.equal(app._settings().projectEntities.find((e) => e.name === '工作')?.folderId, 'f1', '拖到文件夹内项目 → 归入该文件夹');

    // 标签：乙拖到 甲 之前 → 顺序更新并归入 甲 的类型分组（domain）
    const tSrc = row('tag', '乙');
    const tTarget = row('tag', '甲');
    tSrc.dispatchEvent(dragEvent(win, 'dragstart'));
    tTarget.dispatchEvent(dragEvent(win, 'dragover', 0));
    tTarget.dispatchEvent(dragEvent(win, 'drop', 0));
    await flush(6);
    const tagOrder = app._pluginData.tagOrder;
    assert.ok(tagOrder.indexOf('乙') < tagOrder.indexOf('甲'), '标签拖拽顺序持久化');
    assert.equal(app._settings().tagEntities.find((e) => e.name === '乙')?.category, 'domain', '标签拖入目标类型分组');
    assert.equal(row('tag', '乙').closest('.pfc-tag-group')?.dataset.tagGroup, 'domain');
  } finally {
    await env.cleanup();
  }
});