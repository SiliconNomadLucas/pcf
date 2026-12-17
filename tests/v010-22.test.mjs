// V010-22：回收站持久化 / 筛选对齐 / 项目完成与归档 / 设置项与设置页 / 窄窗布局契约。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createFixedClock, createSeqIds, loadTsModule, MemoryVaultFiles } from './helpers/load-ts.mjs';
import { click, flush, localTodayWithBoundary, openPlugin, pressKey } from './helpers/plugin-harness.mjs';

const storage = loadTsModule('src/storage/index.ts');
const trash = loadTsModule('src/core/trash.ts');
const settingsMod = loadTsModule('src/core/settings.ts');
const entitiesMod = loadTsModule('src/domain/entities.ts');
const spViews = loadTsModule('src/domain/sp-views.ts');
const viewsExtra = loadTsModule('src/domain/views-extra.ts');
const { TaskFileStore } = storage;
const {
  normalizeRecentlyDeleted,
  pruneRecentlyDeleted,
  RECENTLY_DELETED_RETENTION_DAYS,
  RECENTLY_DELETED_RETENTION_MS,
  RECENTLY_DELETED_MAX_ENTRIES,
} = trash;
const { DEFAULT_SETTINGS, normalizeSettings, DEFAULT_SCOPE_LABELS } = settingsMod;
const {
  completeProjectEntity,
  reopenProjectEntity,
  setProjectArchived,
  projectStatus,
  projectCompletionStats,
} = entitiesMod;

function md(o) {
  const extra = {};
  for (const k of ['notes', 'timeEstimate', 'timeSpent', 'scheduledTime', 'dueTime', 'sectionId', 'repeat', 'remindAt', 'wontDo']) {
    if (o[k] !== undefined) extra[k] = o[k];
  }
  const meta = {
    pfc_id: o.id,
    project: o.project ?? null,
    priority: o.priority ?? null,
    scheduled: o.scheduled ?? null,
    due: o.due ?? null,
    tags: o.tags ?? [],
    created: o.created ?? '2026-12-01T00:00:00.000Z',
    completedAt: o.done ? (o.completedAt ?? '2026-12-16T09:00:00.000Z') : null,
    parent: o.parent ?? null,
    ...extra,
  };
  const body = [o.title, ...(o.tags ?? []).map((t) => `#${t}`), o.scheduled ? `⏳ ${o.scheduled}` : '', o.due ? `📅 ${o.due}` : '']
    .filter(Boolean)
    .join(' ');
  return `${o.parent ? '  ' : ''}- [${o.done ? 'x' : ' '}] ${body} %% pfc: ${JSON.stringify(meta)} %%`;
}
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
const mdFile = (rows) => rows.map(md).join('\n') + '\n';

function metaOf(file, id) {
  const line = file.split('\n').find((l) => l.includes(`"pfc_id":"${id}"`));
  if (!line) throw new Error(`找不到任务行 ${id}`);
  return JSON.parse(line.match(/%% pfc: (\{.*\}) %%/)[1]);
}

// ---------------------------------------------------------------- 回收站持久化

test('回收站：删除/恢复/清空/撤销删除都会回调持久化；初始列表恢复并清理 30 天超期条目', async () => {
  const now = new Date('2026-12-16T08:00:00.000Z');
  const files = new MemoryVaultFiles({
    'PFC/Todo.md': mdFile([{ id: 't1', title: '写入周报' }, { id: 't2', title: '回顾本周' }]),
  });
  const persisted = [];
  const store = new TaskFileStore({
    files,
    now: createFixedClock(now.toISOString()),
    generateId: createSeqIds(),
    onRecentlyDeletedChange: (entries) => {
      persisted.push(entries.map((e) => ({ id: e.id, count: e.entryCount ?? e.taskCount, titles: [...e.titles] })));
    },
  });
  await store.load();
  await store.deleteTask('t1');
  assert.equal(store.listRecentlyDeleted().length, 1);
  assert.equal(store.listRecentlyDeleted()[0].taskCount, 1);
  assert.equal(persisted.at(-1)[0].titles[0], '写入周报', '删除后回调携带条目');

  const entryId = store.listRecentlyDeleted()[0].id;
  await store.restoreRecentlyDeleted(entryId);
  assert.equal(store.listRecentlyDeleted().length, 0, '恢复后从回收站移除');
  assert.equal(persisted.at(-1).length, 0, '恢复触发持久化空列表');
  assert.match(files.files.get('PFC/Todo.md'), /写入周报/);

  // 再删除一次并清空回收站：只清空记录，文件不变
  await store.deleteTask('t1');
  const before = files.files.get('PFC/Todo.md');
  await store.emptyRecentlyDeleted();
  await tick();
  assert.equal(store.listRecentlyDeleted().length, 0);
  assert.equal(persisted.at(-1).length, 0);
  assert.equal(files.files.get('PFC/Todo.md'), before, '清空回收站不改任务文件');

  // 删除后 undo：回收站条目同步移除并持久化
  await store.deleteTask('t2');
  assert.equal(store.listRecentlyDeleted().length, 1);
  await store.undo();
  await tick();
  assert.equal(store.listRecentlyDeleted().length, 0);
  assert.equal(persisted.at(-1).length, 0);

  // 新实例从 data.json 恢复列表：保留 30 天内条目、丢弃超期条目与坏数据
  const fixtureFiles = new MemoryVaultFiles({ 'PFC/Todo.md': mdFile([{ id: 't9', title: '写入周报' }]) });
  const created = await (async () => {
    const s2 = new TaskFileStore({
      files: fixtureFiles,
      now: createFixedClock(now.toISOString()),
      generateId: createSeqIds(),
    });
    await s2.load();
    await s2.deleteTask('t9');
    return s2.listRecentlyDeleted().map((e) => JSON.parse(JSON.stringify(e)));
  })();
  assert.equal(created.length, 1);
  const oldEntry = {
    ...created[0],
    id: 'old-entry',
    deletedAt: new Date(now.getTime() - (RECENTLY_DELETED_RETENTION_DAYS + 1) * 24 * 60 * 60 * 1000).toISOString(),
  };
  const restoredStore = new TaskFileStore({
    files: fixtureFiles,
    now: createFixedClock(now.toISOString()),
    generateId: createSeqIds(),
    initialRecentlyDeleted: [oldEntry, created[0], { bad: true }],
  });
  assert.equal(restoredStore.listRecentlyDeleted().length, 1, '超期与坏条目被清理');
  assert.equal(restoredStore.listRecentlyDeleted()[0].id, created[0].id);
  assert.equal(RECENTLY_DELETED_MAX_ENTRIES, 20);
  assert.equal(RECENTLY_DELETED_RETENTION_MS, 30 * 24 * 60 * 60 * 1000);

  const normalized = normalizeRecentlyDeleted([oldEntry, 'x', null, created[0], created[0]]);
  assert.equal(normalized.length, 2, 'normalize 去重并保留结构合法的条目');
  assert.equal(normalized[0].id, created[0].id, '按删除时间倒序');
  assert.equal(pruneRecentlyDeleted(normalized, now.getTime()).length, 1);
});

test('设置模型：新增字段默认值、规范化与容错；回收站字段随 data.json 往返', () => {
  const defaults = normalizeSettings({});
  assert.deepEqual(defaults.recentlyDeleted, []);
  assert.equal(defaults.defaultScope, 'today');
  assert.equal(defaults.finishDayArchiveDone, true);
  assert.equal(defaults.weekStartsOn, 1);
  assert.equal(defaults.filterTagMode, 'or');
  assert.equal(defaults.filterEstimate, 'all');
  assert.equal(defaults.filterSpent, 'all');
  assert.equal(DEFAULT_SETTINGS.defaultScope, 'today');
  assert.equal(DEFAULT_SCOPE_LABELS.inbox, '收件箱（无项目）');

  const normalized = normalizeSettings({
    defaultScope: 'planned',
    finishDayArchiveDone: false,
    weekStartsOn: 0,
    filterTagMode: 'and',
    filterEstimate: 'min30',
    filterSpent: 'none',
    recentlyDeleted: [{ id: 1 }],
  });
  assert.equal(normalized.defaultScope, 'planned');
  assert.equal(normalized.finishDayArchiveDone, false);
  assert.equal(normalized.weekStartsOn, 0);
  assert.equal(normalized.filterTagMode, 'and');
  assert.equal(normalized.filterEstimate, 'min30');
  assert.equal(normalized.filterSpent, 'none');
  assert.deepEqual(normalized.recentlyDeleted, [], '坏回收站数据被丢弃');

  const bad = normalizeSettings({ defaultScope: 'nope', weekStartsOn: 5, filterEstimate: 'min999' });
  assert.equal(bad.defaultScope, 'today');
  assert.equal(bad.weekStartsOn, 1);
  assert.equal(bad.filterEstimate, 'all');
});

// ---------------------------------------------------------------- 筛选对齐

test('筛选视图：多标签 OR/AND、预估时长、已用时间与组合过滤', () => {
  const today = '2026-12-16';
  const tasks = [
    { pfcId: 'a', title: 'A', project: null, priority: null, scheduled: today, due: null, tags: ['深读', '重要'], created: null, completedAt: null, parent: null, done: false, timeEstimate: 60, timeSpent: 45 },
    { pfcId: 'b', title: 'B', project: null, priority: null, scheduled: today, due: null, tags: ['深读'], created: null, completedAt: null, parent: null, done: false, timeEstimate: 15, timeSpent: 0 },
    { pfcId: 'c', title: 'C', project: null, priority: null, scheduled: today, due: null, tags: ['重要'], created: null, completedAt: null, parent: null, done: false, timeSpent: 90 },
    { pfcId: 'd', title: 'D', project: null, priority: null, scheduled: today, due: null, tags: [], created: null, completedAt: null, parent: null, done: false },
  ];
  const base = { ...spViews.DEFAULT_VIEW_PREFS, groupBy: 'none' };
  const view = { scope: 'today', project: null, tag: null };
  const built = spViews.buildSpView(tasks, view, today);
  const ids = (patch) => {
    const customized = spViews.customizeBuiltView(built, { ...base, ...patch }, today);
    return customized.groups.flatMap((g) => g.tasks.map((t) => t.pfcId)).sort();
  };

  assert.deepEqual(ids({ filterTags: ['深读', '重要'], filterTagMode: 'or' }), ['a', 'b', 'c'], 'OR：任一命中');
  assert.deepEqual(ids({ filterTags: ['深读', '重要'], filterTagMode: 'and' }), ['a'], 'AND：同时包含');
  assert.deepEqual(ids({ filterTags: ['深读', spViews.NO_TAG_FILTER], filterTagMode: 'or' }), ['a', 'b', 'd']);
  assert.deepEqual(ids({ filterTags: ['深读', spViews.NO_TAG_FILTER], filterTagMode: 'and' }), [], 'AND 下无标签与具体标签互斥');
  assert.deepEqual(ids({ filterEstimate: 'none' }), ['c', 'd'], '未评估时');
  assert.deepEqual(ids({ filterEstimate: 'min30' }), ['a'], '≥30 分钟');
  assert.deepEqual(ids({ filterEstimate: 'min60' }), ['a']);
  assert.deepEqual(ids({ filterSpent: 'none' }), ['b', 'd'], '未用时');
  assert.deepEqual(ids({ filterSpent: 'min60' }), ['c'], '已用 ≥60 分钟');
  assert.deepEqual(ids({ filterTags: ['深读'], filterEstimate: 'min30' }), ['a'], '标签 + 估时组合');

  // 旧 ViewPrefs 缺新字段：normalize 自动补默认
  const prefs = spViews.normalizeViewPrefs({ sortBy: 'title' });
  assert.equal(prefs.filterTagMode, 'or');
  assert.equal(prefs.filterEstimate, 'all');
  assert.equal(prefs.filterSpent, 'all');
  assert.equal(spViews.FILTER_TAG_MODE_LABELS.and, '同时包含（AND）');
  assert.equal(spViews.FILTER_TIME_LABELS.min60, '至少 1 小时');
});

test('周起始日设置：weekDatesOf / buildMonthGrid 支持周一首列（默认）与周日首列', () => {
  // 2026-12-16 是周三
  const mon = viewsExtra.weekDatesOf('2026-12-16');
  assert.equal(mon[0], '2026-12-14');
  assert.equal(mon[6], '2026-12-20');
  const sun = viewsExtra.weekDatesOf('2026-12-16', 0);
  assert.equal(sun[0], '2026-12-13');
  assert.equal(sun[6], '2026-12-19');
  assert.deepEqual(viewsExtra.weekDayHeaders(1), ['周一', '周二', '周三', '周四', '周五', '周六', '周日']);
  assert.deepEqual(viewsExtra.weekDayHeaders(0), ['周日', '周一', '周二', '周三', '周四', '周五', '周六']);
  // 2026-12-01 是周二
  assert.equal(viewsExtra.buildMonthGrid('2026-12-16')[0].date, '2026-11-30', '默认周一首列');
  assert.equal(viewsExtra.buildMonthGrid('2026-12-16', 0)[0].date, '2026-11-29', '周日首列');
  assert.equal(viewsExtra.buildMonthGrid('2026-12-16', 0).length, 42);
});

// ---------------------------------------------------------------- 项目完成 / 归档

test('项目完成语义：完成=done+archived+completedAt；重新打开清除；取消归档完成项目等同重开；统计正确', () => {
  let list = [{ name: '写作', color: 'blue', archived: false }];
  const iso = '2026-12-16T10:00:00.000Z';
  const completed = completeProjectEntity(list, '写作', 'blue', iso);
  assert.deepEqual(completed, [{ name: '写作', color: 'blue', archived: true, done: true, status: 'done', completedAt: iso }]);
  assert.equal(projectStatus(completed[0]), 'done');

  const archivedOnly = setProjectArchived(list, '写作', 'blue', true);
  assert.equal(projectStatus(archivedOnly[0]), 'archived');
  assert.equal(archivedOnly[0].done, undefined);

  const reopened = reopenProjectEntity(completed, '写作');
  assert.deepEqual(reopened, [{ name: '写作', color: 'blue', archived: false, status: 'active' }]);
  assert.equal('done' in reopenProjectEntity(completed, '写作')[0], false);
  assert.equal('completedAt' in reopenProjectEntity(completed, '写作')[0], false);

  const unarchivedDone = setProjectArchived(completed, '写作', 'blue', false);
  assert.equal(unarchivedDone[0].archived, false);
  assert.equal(unarchivedDone[0].done, undefined);

  const newlyDone = completeProjectEntity([], '新项目', 'red', iso);
  assert.deepEqual(newlyDone, [{ name: '新项目', color: 'red', archived: true, done: true, status: 'done', completedAt: iso }]);

  const tasks = [
    { pfcId: 'p1', title: '一', project: '写作', parent: null, done: true, timeSpent: 30, created: '2026-12-01T00:00:00.000Z', tags: [] },
    { pfcId: 'p2', title: '二', project: '写作', parent: null, done: false, timeSpent: 20, created: '2026-12-05T00:00:00.000Z', tags: [] },
    { pfcId: 'p3', title: '三', project: '写作', parent: null, done: false, created: '2026-12-02T00:00:00.000Z', tags: [] },
    { pfcId: 's1', title: '子任务', project: '写作', parent: 'p3', done: false, created: '2026-12-03T00:00:00.000Z', tags: [] },
    { pfcId: 'x1', title: '别的项目', project: '学习', parent: null, done: false, timeSpent: 99, created: '2026-11-01T00:00:00.000Z', tags: [] },
  ];
  const stats = projectCompletionStats(tasks, '写作');
  assert.equal(stats.total, 3);
  assert.equal(stats.done, 1);
  assert.equal(stats.open, 2);
  assert.equal(stats.openSubtasks, 1);
  assert.equal(stats.timeSpentMinutes, 50);
  assert.equal(stats.startedAt, '2026-12-01T00:00:00.000Z');
});

test('项目完成交互：有未完成任务先询问；一并标记完成→归档+庆祝弹窗+统计；侧栏已归档分组可重新打开', async () => {
  const today = localTodayWithBoundary();
  const env = await openPlugin({
    files: {
      'PFC/Todo.md': mdFile([
        { id: 'p1', title: '写第一章', project: '写作', scheduled: today, done: true },
        { id: 'p2', title: '写第二章', project: '写作', scheduled: today, timeSpent: 30 },
        { id: 'p3', title: '校对', project: '写作', scheduled: today },
      ]),
    },
    pluginData: { projectEntities: [{ name: '写作', color: 'blue', archived: false }] },
  });
  try {
    const { root, win, app } = env;
    click(root.querySelector('[data-action="open-edit-entity"][data-kind="project"][data-name="写作"]'), win);
    await flush(2);
    let dialog = root.querySelector('[data-role="entity-dialog"][data-mode="single"]');
    const row = dialog.querySelector('.pfc-entity-row[data-entity-name="写作"]');
    assert.ok(row.querySelector('[data-action="entity-complete"]'), '进行中项目显示“完成项目”');
    click(row.querySelector('[data-action="entity-complete"]'), win);
    await flush(3);
    const prompt = root.querySelector('[data-role="project-complete-prompt"]');
    assert.ok(prompt, '有未完成任务先弹确认');
    assert.match(prompt.textContent, /还有 2 个未完成任务/);
    assert.ok(prompt.querySelector('[data-action="project-complete-move-inbox"]'));
    assert.ok(prompt.querySelector('[data-action="project-complete-mark-done"]'));

    // 一并标记完成
    click(prompt.querySelector('[data-action="project-complete-mark-done"]'), win);
    await flush(8);
    const file = app._files.get('PFC/Todo.md');
    assert.equal(metaOf(file, 'p2').completedAt !== null, true, '未完成任务被标记完成');
    assert.equal(file.includes('- [x] 校对'), true);
    const entity = app._settings().projectEntities.find((e) => e.name === '写作');
    assert.equal(entity.done, true);
    assert.equal(entity.archived, true);
    assert.ok(typeof entity.completedAt === 'string' && Number.isFinite(Date.parse(entity.completedAt)));

    const celebration = root.querySelector('[data-role="project-celebration"]');
    assert.ok(celebration, '弹出庆祝弹窗');
    assert.match(celebration.textContent, /太棒了，项目完成/);
    assert.match(celebration.textContent, /3\/3/, '统计：已完成任务 3/3');
    assert.match(celebration.textContent, /累计用时/);
    click(celebration.querySelector('[data-action="close-project-celebration"]'), win);
    await flush(2);
    assert.equal(root.querySelector('[data-role="project-celebration"]'), null);

    // 侧栏：活动项目不再出现，已归档分组出现并带“已完成”徽标
    assert.equal(root.querySelector('[data-action="select-project"][data-project="写作"]'), null, '完成后侧栏活动项目隐藏');
    const archivedGroup = root.querySelector('[data-role="archived-projects"]');
    assert.ok(archivedGroup, '侧栏显示已归档分组');
    assert.match(archivedGroup.textContent, /已归档 \(1\)/);
    assert.match(archivedGroup.textContent, /已完成/);
    // 展开并点击重新打开
    click(archivedGroup.querySelector('[data-action="toggle-sidebar-section"]'), win);
    await flush(2);
    const reopenBtn = root.querySelector('[data-role="archived-projects"] [data-action="reopen-project"][data-project="写作"]');
    assert.ok(reopenBtn, '已归档项目有重新打开按钮');
    click(reopenBtn, win);
    await flush(5);
    const reopenedEntity = app._settings().projectEntities.find((e) => e.name === '写作');
    assert.equal(reopenedEntity.archived, false);
    assert.equal(reopenedEntity.done, undefined);
    assert.ok(root.querySelector('[data-action="select-project"][data-project="写作"]'), '重新打开后回到活动项目');

    // 无未完成任务时直接完成（不再弹确认）
    click(root.querySelector('[data-action="open-edit-entity"][data-kind="project"][data-name="写作"]'), win);
    await flush(2);
    dialog = root.querySelector('[data-role="entity-dialog"][data-mode="single"]');
    const row2 = dialog.querySelector('.pfc-entity-row[data-entity-name="写作"]');
    click(row2.querySelector('[data-action="entity-complete"]'), win);
    await flush(8);
    assert.equal(root.querySelector('[data-role="project-complete-prompt"]'), null);
    assert.ok(root.querySelector('[data-role="project-celebration"]'));
    pressKey(root, win, 'Escape');
    await flush(2);
    assert.equal(root.querySelector('[data-role="project-celebration"]'), null, 'Esc 关闭庆祝弹窗');
  } finally {
    await env.cleanup();
  }
});

test('项目完成交互：选择“移动到收件箱”把未完成任务移出项目后再完成', async () => {
  const env = await openPlugin({
    files: {
      'PFC/Todo.md': mdFile([
        { id: 'm1', title: '保留任务', project: '搬家', done: true },
        { id: 'm2', title: '待搬任务', project: '搬家' },
      ]),
    },
    pluginData: { projectEntities: [{ name: '搬家', color: 'orange', archived: false }] },
  });
  try {
    const { root, win, app } = env;
    click(root.querySelector('[data-action="open-edit-entity"][data-kind="project"][data-name="搬家"]'), win);
    await flush(2);
    click(root.querySelector('.pfc-entity-row [data-action="entity-complete"]'), win);
    await flush(3);
    click(root.querySelector('[data-action="project-complete-move-inbox"]'), win);
    await flush(8);
    const file = app._files.get('PFC/Todo.md');
    assert.equal(metaOf(file, 'm2').project, null, '未完成任务移到收件箱');
    assert.equal(metaOf(file, 'm2').completedAt, null, '移动到收件箱不标记完成');
    assert.equal(metaOf(file, 'm1').project, '搬家');
    const entity = app._settings().projectEntities.find((e) => e.name === '搬家');
    assert.equal(entity.done, true);
    assert.equal(entity.archived, true);
    assert.ok(root.querySelector('[data-role="project-celebration"]'));
  } finally {
    await env.cleanup();
  }
});

// ---------------------------------------------------------------- UI 细节复核

test('回收站弹窗：标题/保留天数说明/恢复按钮图标/清空二次确认/空态', async () => {
  const today = localTodayWithBoundary();
  const env = await openPlugin({
    files: { 'PFC/Todo.md': mdFile([{ id: 'r1', title: '待恢复任务', scheduled: today }]) },
  });
  try {
    const { root, win, app } = env;
    click(root.querySelector('[data-action="open-recently-deleted"]'), win);
    await flush(2);
    let dialog = root.querySelector('[data-role="recently-deleted-dialog"]');
    assert.match(dialog.querySelector('.pfc-modal__title').textContent, /回收站/);
    assert.match(dialog.textContent, /30 天/);
    assert.match(dialog.textContent, /暂无最近删除的任务/);
    assert.equal(dialog.querySelector('[data-action="empty-recent"]'), null, '空态不显示清空按钮');
    click(dialog.querySelector('[data-action="close-recently-deleted"]'), win);
    await flush(2);

    // 删除任务进入回收站（V010-29 无快捷键：右键菜单删除）
    const delRow = root.querySelector('.pfc-task[data-task-id="r1"]');
    delRow.dispatchEvent(new win.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 30, clientY: 30 }));
    await flush(1);
    click(root.querySelector('[data-role="context-menu"] [data-ctx-action="delete"]'), win);
    await flush(5);
    assert.equal(app._pluginData.recentlyDeleted.length, 1, '删除批次已写入 data.json');
    click(root.querySelector('[data-action="open-recently-deleted"]'), win);
    await flush(2);
    dialog = root.querySelector('[data-role="recently-deleted-dialog"]');
    assert.match(dialog.textContent, /待恢复任务/);
    assert.match(dialog.textContent, /删除于/);
    const restoreBtn = dialog.querySelector('[data-action="restore-recent"]');
    assert.ok(restoreBtn.querySelector('.pfc-icon'), '恢复按钮带图标');

    // 清空需二次确认
    click(dialog.querySelector('[data-action="empty-recent"]'), win);
    await flush(2);
    dialog = root.querySelector('[data-role="recently-deleted-dialog"]');
    const confirmBtn = dialog.querySelector('[data-action="empty-recent-confirm"]');
    assert.ok(confirmBtn, '首次点击“清空”变为确认态');
    assert.match(confirmBtn.textContent, /确认清空/);
    assert.equal(app._pluginData.recentlyDeleted.length, 1, '确认前不清空');
    click(confirmBtn, win);
    await flush(5);
    assert.equal(app._pluginData.recentlyDeleted.length, 0, '确认后清空并持久化');
    dialog = root.querySelector('[data-role="recently-deleted-dialog"]');
    assert.match(dialog.textContent, /暂无最近删除的任务/);
  } finally {
    await env.cleanup();
  }
});

test('回收站：恢复后 Snackbar 提示「已恢复」并可撤销（再次删除重新进入回收站）', async () => {
  const today = localTodayWithBoundary();
  const env = await openPlugin({
    files: { 'PFC/Todo.md': mdFile([{ id: 'r1', title: '待恢复任务', scheduled: today }]) },
  });
  try {
    const { root, win, app } = env;
    const delRow2 = root.querySelector('.pfc-task[data-task-id="r1"]');
    delRow2.dispatchEvent(new win.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 30, clientY: 30 }));
    await flush(1);
    click(root.querySelector('[data-role="context-menu"] [data-ctx-action="delete"]'), win);
    await flush(5);
    click(root.querySelector('[data-action="open-recently-deleted"]'), win);
    await flush(2);
    click(root.querySelector('[data-action="restore-recent"]'), win);
    await flush(6);
    assert.ok(app._files.get('PFC/Todo.md').includes('待恢复任务'));
    assert.equal(app._pluginData.recentlyDeleted.length, 0);
    const snackbar = root.querySelector('[data-role="snackbar"]');
    assert.ok(snackbar);
    assert.match(snackbar.textContent, /已恢复「待恢复任务」/);
    click(snackbar.querySelector('[data-action="snackbar-action"]'), win);
    await flush(6);
    assert.equal(app._files.get('PFC/Todo.md').includes('待恢复任务'), false, '撤销后任务再次删除');
    assert.equal(app._pluginData.recentlyDeleted.length, 1, '撤销删除后重新进入回收站并持久化');
  } finally {
    await env.cleanup();
  }
});

test('详情栏与右键菜单复核：头部完成/计时按钮、子任务父任务链接、右键开始计时', async () => {
  const today = localTodayWithBoundary();
  const env = await openPlugin({
    files: {
      'PFC/Todo.md': mdFile([
        { id: 'p1', title: '父任务', scheduled: today },
        { id: 'c1', title: '子任务', parent: 'p1', scheduled: today },
      ]),
    },
  });
  try {
    const { root, win } = env;
    // 单击任务行不弹出详情；点击行尾详情按钮打开子任务详情
    click(root.querySelector('.pfc-task[data-task-id="c1"] .pfc-task__main'), win);
    await flush(2);
    assert.equal(root.querySelector('.pfc-drawer'), null, '单击任务不弹出详情');
    click(root.querySelector('.pfc-task[data-task-id="c1"] [data-action="toggle-detail"]'), win);
    await flush(3);
    let drawer = root.querySelector('.pfc-drawer');
    assert.ok(drawer, '详情栏打开');
    assert.equal(drawer.querySelector('.pfc-drawer__header'), null, '顶部快捷按钮已移除');
    assert.ok(drawer.querySelector('.pfc-drawer__footer [data-action="close-drawer"]'), '底部保留关闭按钮');
    const parentLink = drawer.querySelector('[data-role="parent-task"] [data-action="drawer-open-task"]');
    assert.ok(parentLink, '子任务显示父任务入口');
    assert.match(parentLink.textContent, /父任务/);
    click(parentLink, win);
    await flush(3);
    drawer = root.querySelector('.pfc-drawer');
    assert.equal(drawer.dataset.taskId, 'p1', '点击父任务链接切换到父任务详情');
    assert.equal(drawer.querySelector('[data-role="parent-task"]'), null, '顶层任务无父任务行');

    // 通过任务行复选框完成父任务（顶部重复按钮已移除）
    const parentDone = root.querySelector('.pfc-task[data-task-id="p1"] .pfc-task__check');
    click(parentDone, win);
    await flush(5);
    assert.match(env.app._files.get('PFC/Todo.md'), /- \[x\] 父任务/);
    // 关闭详情后右键菜单包含开始计时
    pressKey(root, win, 'Escape');
    await flush(2);
    const row = root.querySelector('.pfc-task[data-task-id="p1"]');
    row.dispatchEvent(new win.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 120, clientY: 120 }));
    await flush(2);
    const menu = root.querySelector('[data-role="context-menu"]');
    assert.ok(menu);
    assert.ok(menu.querySelector('[data-ctx-action="toggle-timer"]'), '右键菜单含开始计时');
  } finally {
    await env.cleanup();
  }
});

test('设置页：分组卡片包含新增设置项与存储位置说明；视图面板含匹配方式/估时/已用时控件', async () => {
  const env = await openPlugin({
    files: { 'PFC/Todo.md': mdFile([]) },
  });
  try {
    const { root, win, app, plugin } = env;
    const settingTab = plugin.settingTab;
    assert.ok(settingTab && typeof settingTab.display === 'function', '插件注册了设置页实例');
    settingTab.display();
    const settingsEl = settingTab.containerEl;
    assert.ok(settingsEl.querySelector('[data-role="settings"]'));
    for (const key of ['defaultScope', 'finishDayArchiveDone', 'weekStartsOn']) {
      assert.ok(settingsEl.querySelector(`[data-setting="${key}"]`), `设置项 ${key} 存在`);
    }
    const hint = settingsEl.querySelector('[data-role="task-path-hint"]');
    assert.ok(hint && /PFC\/Todo\.md/.test(hint.textContent) && /PFC\/items\//.test(hint.textContent));
    assert.equal(settingsEl.querySelectorAll('.pfc-settings__section-icon[data-icon]').length >= 5, true, '分组带图标');
    assert.equal(settingsEl.querySelectorAll('.pfc-settings__section').length, 9, '9 个设置分组卡片（新增行程时间轴 PFC Hub）');
    // 修改默认视图并保存
    const scope = settingsEl.querySelector('[data-setting="defaultScope"]');
    scope.value = 'planned';
    scope.dispatchEvent(new win.Event('change', { bubbles: true }));
    await flush(4);
    assert.equal(app._pluginData.defaultScope, 'planned');
    const week = settingsEl.querySelector('[data-setting="weekStartsOn"]');
    week.value = '0';
    week.dispatchEvent(new win.Event('change', { bubbles: true }));
    await flush(4);
    assert.equal(app._pluginData.weekStartsOn, 0);
    const archive = settingsEl.querySelector('[data-setting="finishDayArchiveDone"]');
    archive.checked = false;
    archive.dispatchEvent(new win.Event('change', { bubbles: true }));
    await flush(4);
    assert.equal(app._pluginData.finishDayArchiveDone, false);
    settingTab.hide();

    // 视图选项面板：选择两个标签后出现匹配方式切换，含预估/已用时间下拉
    click(root.querySelector('[data-action="toggle-view-panel"]'), win);
    await flush(2);
    const panel = root.querySelector('[data-role="view-panel"], .pfc-popover');
    assert.ok(panel, '视图面板可见');
    assert.ok(panel.querySelector('[data-view-setting="filterEstimate"]'), '预估时长筛选');
    assert.ok(panel.querySelector('[data-view-setting="filterSpent"]'), '已用时间筛选');
    assert.equal(panel.querySelector('[data-action="set-tag-filter-mode"]'), null, '标签不足 2 个不显示匹配方式');
  } finally {
    await env.cleanup();
  }
});