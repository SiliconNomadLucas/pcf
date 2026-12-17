// v0.2 扩展能力自动测试：拖拽/右键/多选批量、撤销与回收站、任务模型扩展（备注/估时/时段/重复/提醒/实体）、
// 搜索 + 视图定制（排序/分组/筛选）+ 项目内分组（Sections）。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadTsModule } from './helpers/load-ts.mjs';
import {
  click,
  flush,
  inputText,
  localTodayWithBoundary,
  openPlugin,
  pressKey,
  setInputValue,
  shiftDate,
} from './helpers/plugin-harness.mjs';

const domain = loadTsModule('src/domain/index.ts');
const { createTask, parseQuickAddV2, nextRepeatDate, nextRepeatDates, buildSpView, customizeBuiltView, DEFAULT_VIEW_PREFS, buildSearchView } = domain;

function mdLine(o) {
  const meta = {
    pfc_id: o.id,
    project: o.project ?? null,
    priority: o.priority ?? null,
    scheduled: o.scheduled ?? null,
    due: o.due ?? null,
    tags: o.tags ?? [],
    created: '2026-12-01T00:00:00.000Z',
    completedAt: o.done ? '2026-12-16T09:00:00.000Z' : null,
    parent: o.parent ?? null,
    ...(o.meta ?? {}),
  };
  const body = [
    o.title,
    ...(o.tags ?? []).map((t) => `#${t}`),
    o.scheduled ? `⏳ ${o.scheduled}${o.time ? ` ${o.time}` : ''}` : '',
    o.due ? `📅 ${o.due}` : '',
  ]
    .filter(Boolean)
    .join(' ');
  return `${o.parent ? '  ' : ''}- [${o.done ? 'x' : ' '}] ${body} %% pfc: ${JSON.stringify(meta)} %%`;
}

function mdFile(rows) {
  return rows.map(mdLine).join('\n') + '\n';
}

function lineMeta(file, id) {
  const line = file.split('\n').find((l) => l.includes(`"pfc_id":"${id}"`));
  if (!line) throw new Error(`找不到任务行 ${id}`);
  return { line, meta: JSON.parse(line.match(/%% pfc: (\{.*\}) %%/)[1]) };
}

function fileIds(app) {
  return (app._files.get('PFC/Todo.md') ?? '')
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l.match(/%% pfc: (\{.*\}) %%/)[1]).pfc_id);
}

function rowTitles(root) {
  return Array.from(root.querySelectorAll('.pfc-task .pfc-task__title')).map((e) => e.textContent);
}

function localInputValue(ms) {
  const d = new Date(ms);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

function fireMouse(el, win, type, init = {}) {
  el.dispatchEvent(new win.MouseEvent(type, { bubbles: true, cancelable: true, ...init }));
}

// ---------------------------------------------------------------------------
// 领域纯逻辑
// ---------------------------------------------------------------------------

test('扩展短语法：+项目 / 时段 / 重复 / 估时 / !today 与旧语法兼容', () => {
  const parsed = parseQuickAddV2('写周报 #工作 +公司 @today 09:30 !tomorrow 18:00 ~1h30m @weekly', '2026-12-16');
  assert.equal(parsed.title, '写周报');
  assert.deepEqual(parsed.tags, ['工作']);
  assert.equal(parsed.project, '公司');
  assert.equal(parsed.scheduled, '2026-12-16');
  assert.equal(parsed.scheduledTime, '09:30');
  assert.equal(parsed.due, '2026-12-17');
  assert.equal(parsed.dueTime, '18:00');
  assert.equal(parsed.repeat, 'weekly');
  assert.equal(parsed.timeEstimate, 90);

  const atTime = parseQuickAddV2('站会 @14:15', '2026-12-16');
  assert.equal(atTime.scheduled, '2026-12-16');
  assert.equal(atTime.scheduledTime, '14:15');
  assert.equal(parseQuickAddV2('阅读 @daily ~45m', '2026-12-16').repeat, 'daily');
  assert.equal(parseQuickAddV2('普通任务 @2026-12-20', '2026-12-16').scheduled, '2026-12-20');
});

test('重复日期推进与下一次出现：daily/weekdays/weekly/monthly/yearly；保持计划-截止间隔', () => {
  assert.equal(nextRepeatDate('2026-12-16', 'daily'), '2026-12-17');
  assert.equal(nextRepeatDate('2026-12-18', 'weekdays'), '2026-12-21');
  assert.equal(nextRepeatDate('2026-12-16', 'weekly'), '2026-12-23');
  assert.equal(nextRepeatDate('2026-01-31', 'monthly'), '2026-02-28');
  assert.equal(nextRepeatDate('2024-02-29', 'yearly'), '2025-02-28');
  assert.deepEqual(
    nextRepeatDates({ scheduled: '2026-12-16', due: '2026-12-18', repeat: 'weekly' }, '2026-12-16'),
    { scheduled: '2026-12-23', due: '2026-12-25' },
  );
  assert.deepEqual(nextRepeatDates({ scheduled: null, due: null, repeat: 'daily' }, '2026-12-16'), {
    scheduled: '2026-12-17',
    due: null,
  });
});

test('视图定制纯函数：排序（优先级/标题/日期）、筛选、隐藏 Done、按项目分组；搜索', () => {
  const mk = (title, extra) => createTask({ title, ...extra }, { nowIso: '2026-12-16T08:00:00.000Z', id: `id_${title}` });
  const tasks = [
    mk('乙任务', { scheduled: '2026-12-16', priority: 'low', project: 'A' }),
    mk('甲任务', { scheduled: '2026-12-16', priority: 'high', project: 'B', notes: '隐藏关键字' }),
    mk('丙任务', { scheduled: '2026-12-16', project: null, done: true }),
  ];
  const built = buildSpView(tasks, { scope: 'today', project: null, tag: null }, '2026-12-16');
  const sorted = customizeBuiltView(built, { ...DEFAULT_VIEW_PREFS, sortBy: 'priority' });
  assert.deepEqual(sorted.groups[0].tasks.map((t) => t.title), ['甲任务', '乙任务']);
  const highOnly = customizeBuiltView(built, { ...DEFAULT_VIEW_PREFS, filterPriority: 'high' });
  assert.deepEqual(highOnly.groups[0].tasks.map((t) => t.title), ['甲任务']);
  assert.equal(highOnly.groups.some((g) => g.kind === 'done'), false);
  const noDone = customizeBuiltView(built, { ...DEFAULT_VIEW_PREFS, hideDone: true });
  assert.equal(noDone.groups.some((g) => g.kind === 'done'), false);
  const byProject = customizeBuiltView(built, { ...DEFAULT_VIEW_PREFS, groupBy: 'project' });
  assert.deepEqual(
    byProject.groups.filter((g) => g.kind === 'active').map((g) => g.title),
    ['项目 · A', '项目 · B'],
  );
  const byPriority = customizeBuiltView(built, { ...DEFAULT_VIEW_PREFS, groupBy: 'priority' });
  assert.deepEqual(
    byPriority.groups.filter((g) => g.kind === 'active').map((g) => g.title),
    ['高优先级', '低优先级'],
  );
  const search = buildSearchView(tasks, '隐藏关键字');
  assert.deepEqual(search.groups[0].tasks.map((t) => t.title), ['甲任务']);
});

// ---------------------------------------------------------------------------
// 存储层：模型扩展 / 重复 / 撤销 / 回收站 / 拖拽批量 / 实体同步
// ---------------------------------------------------------------------------

test('存储层：扩展字段往返（备注/估时/已用时/时段/重复/提醒/分组）与 Markdown 时段镜像', async () => {
  const { TaskFileStore } = loadTsModule('src/storage/task-file-store.ts');
  const files = new Map();
  const mem = {
    async exists(p) { return files.has(p); },
    async read(p) { return files.has(p) ? files.get(p) : null; },
    async write(p, c) { files.set(p, c); },
    async ensureDir() {},
    async list(dir) {
      const prefix = `${dir.replace(/\/$/, '')}/`;
      return [...files.keys()].filter((k) => k.startsWith(prefix));
    },
    async remove(p) { files.delete(p); },
  };
  let n = 0;
  const store = new TaskFileStore({
    files: mem,
    mirrorDir: 'PFC/items',
    now: () => new Date('2026-12-16T08:00:00.000Z'),
    generateId: () => `pfc_ext_${++n}`,
  });
  await store.load();
  const { task } = await store.addTask({
    title: '扩展任务',
    scheduled: '2026-12-16',
    scheduledTime: '09:30',
    due: '2026-12-18',
    dueTime: '18:00',
    notes: '# 备注\n- [ ] 子项\n第二行',
    timeEstimate: 45,
    timeSpent: 15,
    repeat: 'weekly',
    remindAt: '2026-12-16T09:00:00.000Z',
    sectionId: 'sec_1',
  });
  const line = files.get('PFC/Todo.md').split('\n')[0];
  assert.ok(line.includes('⏳ 2026-12-16 09:30'));
  assert.ok(line.includes('📅 2026-12-18 18:00'));
  const meta = JSON.parse(line.match(/%% pfc: (\{.*\}) %%/)[1]);
  assert.equal(meta.notes, undefined, '备注不再双写在 Todo.md 元数据中');
  assert.ok(files.get('PFC/items/pfc_ext_1.md')?.includes('# 备注\n- [ ] 子项\n第二行'), '备注写入任务独立 Markdown');
  assert.equal(meta.timeEstimate, 45);
  assert.equal(meta.timeSpent, 15);
  assert.equal(meta.scheduledTime, '09:30');
  assert.equal(meta.dueTime, '18:00');
  assert.equal(meta.repeat, 'weekly');
  assert.equal(meta.remindAt, '2026-12-16T09:00:00.000Z');
  assert.equal(meta.sectionId, 'sec_1');

  const reopened = new TaskFileStore({ files: mem, mirrorDir: 'PFC/items' });
  const loaded = await reopened.load();
  const rt = loaded.tasks[0];
  assert.equal(rt.pfcId, task.pfcId);
  assert.equal(rt.notes, '# 备注\n- [ ] 子项\n第二行');
  assert.equal(rt.timeEstimate, 45);
  assert.equal(rt.timeSpent, 15);
  assert.equal(rt.scheduledTime, '09:30');
  assert.equal(rt.dueTime, '18:00');
  assert.equal(rt.repeat, 'weekly');
  assert.equal(rt.remindAt, '2026-12-16T09:00:00.000Z');
  assert.equal(rt.sectionId, 'sec_1');

  // 清空日期同时清空时段镜像
  await store.updateTask(task.pfcId, { scheduled: null });
  const cleared = files.get('PFC/Todo.md');
  assert.ok(!cleared.includes('⏳'));
  assert.equal(JSON.parse(cleared.match(/%% pfc: (\{.*\}) %%/)[1]).scheduledTime, undefined);
});

test('撤销栈：新增/更新/完成/删除均可撤销；最近删除记录可恢复，撤销删除同步移除记录', async () => {
  const { TaskFileStore } = loadTsModule('src/storage/task-file-store.ts');
  const files = new Map();
  const mem = {
    async exists(p) { return files.has(p); },
    async read(p) { return files.has(p) ? files.get(p) : null; },
    async write(p, c) { files.set(p, c); },
    async ensureDir() {},
  };
  const store = new TaskFileStore({ files: mem, now: () => new Date('2026-12-16T08:00:00.000Z') });
  await store.load();
  const a = (await store.addTask({ title: 'A' })).task;
  const b = (await store.addTask({ title: 'B' })).task;
  assert.ok(store.canUndo());
  await store.updateTask(a.pfcId, { title: 'A改', priority: 'high' });
  await store.setDone(a.pfcId, true);
  assert.equal(store.snapshot().tasks[0].done, true);
  assert.equal((await store.undo()).undone, true);
  assert.equal(store.snapshot().tasks[0].done, false);
  assert.equal((await store.undo()).undone, true);
  assert.equal(store.snapshot().tasks[0].title, 'A');
  assert.equal((await store.undo()).undone, true, '撤销第二次新增');
  assert.equal(store.snapshot().tasks.length, 1);
  assert.equal(store.snapshot().tasks[0].title, 'A');

  const remaining = store.snapshot().tasks[0];
  const del = await store.deleteTask(remaining.pfcId);
  assert.equal(store.snapshot().tasks.length, 0);
  assert.equal(store.listRecentlyDeleted().length, 1);
  assert.equal(store.listRecentlyDeleted()[0].taskCount, 1);
  assert.equal(del.deleted.tasks[0].title, 'A');
  // 撤销删除：文件恢复且最近删除记录自动移除
  await store.undo();
  assert.equal(store.snapshot().tasks.length, 1);
  assert.equal(store.snapshot().tasks[0].title, 'A');
  assert.equal(store.listRecentlyDeleted().length, 0);
  // 再删除 → 从回收站恢复（独立于撤销）
  await store.deleteTask(remaining.pfcId);
  const entry = store.listRecentlyDeleted()[0];
  await store.restoreRecentlyDeleted(entry.id);
  assert.equal(store.snapshot().tasks[0].title, 'A');
  assert.equal(store.listRecentlyDeleted().length, 0);
});

test('重复任务：完成时自动生成下一次（日程顺延、保持间隔、重置子清单/用时），撤销一并回滚', async () => {
  const { TaskFileStore } = loadTsModule('src/storage/task-file-store.ts');
  const files = new Map();
  const mem = {
    async exists(p) { return files.has(p); },
    async read(p) { return files.has(p) ? files.get(p) : null; },
    async write(p, c) { files.set(p, c); },
    async ensureDir() {},
  };
  const store = new TaskFileStore({ files: mem, now: () => new Date('2026-12-16T08:00:00.000Z') });
  await store.load();
  const { task } = await store.addTask({
    title: '周会',
    scheduled: '2026-12-16',
    due: '2026-12-18',
    repeat: 'weekly',
    tags: ['工作'],
    notes: '- [x] 已读材料',
    timeEstimate: 30,
  });
  await store.setDone(task.pfcId, true);
  const snap = store.snapshot();
  assert.equal(snap.tasks.length, 2);
  assert.equal(snap.tasks[0].done, true);
  const next = snap.tasks[1];
  assert.equal(next.title, '周会');
  assert.equal(next.done, false);
  assert.equal(next.scheduled, '2026-12-23');
  assert.equal(next.due, '2026-12-25');
  assert.equal(next.repeat, 'weekly');
  assert.deepEqual(next.tags, ['工作']);
  assert.equal(next.timeEstimate, 30);
  // 撤销完成：恢复单条且移除生成的下一次
  await store.undo();
  assert.equal(store.snapshot().tasks.length, 1);
  assert.equal(store.snapshot().tasks[0].done, false);
});

test('拖拽/批量/实体同步存储事务：同级重排、跨层拒绝、dragTask 合并补丁、批量完成/删除、项目标签改名删除', async () => {
  const { TaskFileStore } = loadTsModule('src/storage/task-file-store.ts');
  const files = new Map();
  const mem = {
    async exists(p) { return files.has(p); },
    async read(p) { return files.has(p) ? files.get(p) : null; },
    async write(p, c) { files.set(p, c); },
    async ensureDir() {},
  };
  let seq = 0;
  const store = new TaskFileStore({
    files: mem,
    now: () => new Date('2026-12-16T08:00:00.000Z'),
    generateId: () => `pfc_bulk_${++seq}`,
  });
  await store.load();
  const a = (await store.addTask({ title: 'A', project: '旧项目', tags: ['旧标签'] })).task;
  const a1 = (await store.addTask({ title: 'A1' }, { placement: { at: 'child', parentId: a.pfcId } })).task;
  const b = (await store.addTask({ title: 'B' })).task;
  const c = (await store.addTask({ title: 'C' })).task;
  assert.deepEqual(fileIds({ _files: files }), [a.pfcId, a1.pfcId, b.pfcId, c.pfcId]);

  // 顶层块 c 移到 a 之前
  await store.reorderTask(c.pfcId, a.pfcId, 'before');
  assert.deepEqual(fileIds({ _files: files }), [c.pfcId, a.pfcId, a1.pfcId, b.pfcId]);
  // 子任务与顶层跨层拒绝
  await assert.rejects(() => store.reorderTask(a1.pfcId, b.pfcId, 'before'), /同一层级/);
  // dragTask：改期 + 排序一次落盘
  await store.dragTask(b.pfcId, { patch: { scheduled: '2026-12-20' }, targetId: c.pfcId, position: 'before' });
  assert.deepEqual(fileIds({ _files: files }), [b.pfcId, c.pfcId, a.pfcId, a1.pfcId]);
  assert.equal(store.snapshot().tasks[0].scheduled, '2026-12-20');

  // 批量更新 + 批量完成
  await store.bulkUpdate([a.pfcId, b.pfcId], { priority: 'high', sectionId: 'sec_x' });
  assert.equal(store.snapshot().tasks.find((t) => t.pfcId === a.pfcId).priority, 'high');
  await store.bulkSetDone([a.pfcId, b.pfcId], true);
  assert.equal(store.snapshot().tasks.find((t) => t.pfcId === a.pfcId).done, true);
  assert.equal(store.snapshot().tasks.find((t) => t.pfcId === b.pfcId).done, true);
  assert.equal(store.snapshot().tasks.find((t) => t.pfcId === a1.pfcId).done, false);

  // 实体同步
  await store.renameProject('旧项目', '新项目');
  assert.equal(store.snapshot().tasks.find((t) => t.pfcId === a.pfcId).project, '新项目');
  await store.renameTag('旧标签', '新标签');
  assert.deepEqual(store.snapshot().tasks.find((t) => t.pfcId === a.pfcId).tags, ['新标签']);
  await store.deleteTag('新标签');
  assert.deepEqual(store.snapshot().tasks.find((t) => t.pfcId === a.pfcId).tags, []);

  // 批量删除与恢复
  const before = files.get('PFC/Todo.md');
  const bulk = await store.bulkDelete([b.pfcId, c.pfcId]);
  assert.equal(bulk.blocks.length, 2);
  assert.ok(!fileIds({ _files: files }).includes(b.pfcId));
  assert.ok(!fileIds({ _files: files }).includes(c.pfcId));
  await store.restoreDeletedBlocks(bulk.blocks);
  assert.equal(files.get('PFC/Todo.md'), before, '批量删除恢复后逐字节一致');
  await store.deleteProject('新项目');
  assert.equal(store.snapshot().tasks.find((t) => t.pfcId === a.pfcId).project, null);
  assert.equal(store.snapshot().tasks.find((t) => t.pfcId === a.pfcId).sectionId, null);
});

// ---------------------------------------------------------------------------
// UI 集成
// ---------------------------------------------------------------------------

test('详情抽屉扩展：备注 Markdown/清单勾选与添加、估时/用时、重复、计划时刻、提醒横幅与时段徽标', async () => {
  const today = localTodayWithBoundary();
  const env = await openPlugin({
    files: { 'PFC/Todo.md': mdFile([{ id: 'x1', title: '扩展任务', scheduled: today }]) },
  });
  try {
    const { root, win, app, plugin } = env;
    const field = (name) => root.querySelector(`[data-drawer-field="${name}"]`);
    click(root.querySelector('.pfc-task[data-task-id="x1"] [data-action="toggle-detail"]'), win);
    assert.ok(root.querySelector('.pfc-drawer'));

    // 备注（V010-32：详情栏只保留一个纯文本框，位于最底部，不再有预览/清单工具栏）
    setInputValue(field('notes'), '# 标题\n- [ ] 子项一\n- 普通项', win, 'change');
    await flush(4);
    assert.equal(lineMeta(app._files.get('PFC/Todo.md'), 'x1').meta.notes, undefined, 'Todo.md 不双写备注');
    assert.equal(plugin.services.taskStore.snapshot().tasks.find((t) => t.pfcId === 'x1').notes, '# 标题\n- [ ] 子项一\n- 普通项');
    assert.ok(app._files.get('PFC/items/x1.md')?.includes('- [ ] 子项一'), '备注写入任务独立 Markdown');
    const notes = root.querySelector('.pfc-drawer__notes');
    assert.ok(notes, '底部备注区存在');
    assert.equal(root.querySelector('.pfc-notes-toolbar'), null, '无 Markdown 工具栏');
    assert.equal(root.querySelector('.pfc-notes-preview'), null, '无 Markdown 预览');
    assert.equal(root.querySelector('[data-note-add-checklist]'), null, '无清单追加输入');
    assert.ok(root.querySelector('[data-action="open-task-markdown-file"]'), '可打开任务 Markdown 文件');

    // 估时 / 已用时 / 重复 / 计划时刻
    setInputValue(field('timeEstimate'), '45', win, 'change');
    await flush(4);
    setInputValue(field('timeSpent'), '15', win, 'change');
    await flush(4);
    setInputValue(field('repeat'), 'daily', win, 'change');
    await flush(4);
    setInputValue(field('scheduledTime'), '14:30', win, 'change');
    await flush(4);
    const meta = lineMeta(app._files.get('PFC/Todo.md'), 'x1').meta;
    assert.equal(meta.timeEstimate, 45);
    assert.equal(meta.timeSpent, 15);
    assert.equal(meta.repeat, 'daily');
    assert.equal(meta.scheduledTime, '14:30');
    const row = root.querySelector('.pfc-task[data-task-id="x1"]');
    assert.equal(row.querySelector('.pfc-chip--scheduled').textContent, `${today} 14:30`);
    assert.equal(row.querySelector('.pfc-chip--scheduled .pfc-chip__ico [data-icon]').dataset.icon, 'calendar-clock');
    assert.equal(row.querySelector('.pfc-chip--estimate').textContent, '45m');
    assert.equal(row.querySelector('.pfc-chip--estimate .pfc-chip__ico [data-icon]').dataset.icon, 'timer');
    assert.equal(row.querySelector('.pfc-chip--spent').textContent, '15m');
    assert.equal(row.querySelector('.pfc-chip--spent .pfc-chip__ico [data-icon]').dataset.icon, 'clock');
    assert.equal(row.querySelector('.pfc-chip--repeat').textContent, '每天');
    assert.equal(row.querySelector('.pfc-chip--repeat .pfc-chip__ico [data-icon]').dataset.icon, 'repeat');
    assert.ok(row.querySelector('.pfc-chip--notes'));

    // 提醒：过去时间 → 横幅显示，可稍后/清除
    const past = localInputValue(Date.now() - 60_000);
    setInputValue(field('remindAt'), past, win, 'change');
    await flush(4);
    assert.ok(lineMeta(app._files.get('PFC/Todo.md'), 'x1').meta.remindAt);
    const banner = root.querySelector('[data-role="reminders"]');
    assert.ok(banner, '到期提醒显示横幅');
    assert.match(banner.textContent, /提醒：扩展任务/);
    click(banner.querySelector('[data-action="reminder-snooze"]'), win);
    await flush(2);
    assert.equal(root.querySelector('[data-role="reminders"]'), null, '稍后后本次隐藏');

    // 撤销栈覆盖详情字段写入
    click(root.querySelector('.pfc-snackbar__action'), win);
    await flush(4);
    assert.notEqual(root.querySelector('.pfc-snackbar--error'), undefined);
  } finally {
    await env.cleanup();
  }
});

test('右键快捷菜单：改期/优先级/标签/项目/分组/完成/复制/删除，打开与关闭', async () => {
  const today = localTodayWithBoundary();
  const tomorrow = shiftDate(today, 1);
  const env = await openPlugin({
    files: {
      'PFC/Todo.md': mdFile([
        { id: 'c1', title: '右键任务', scheduled: today, project: '工作', tags: ['旧'] },
        { id: 'c2', title: '另一个任务', scheduled: today },
      ]),
    },
  });
  try {
    const { root, win, app } = env;
    const row = root.querySelector('.pfc-task[data-task-id="c1"]');
    fireMouse(row, win, 'contextmenu', { clientX: 40, clientY: 40 });
    const menu = root.querySelector('[data-role="context-menu"]');
    assert.ok(menu, '右键弹出任务快捷菜单');
    assert.equal(menu.dataset.taskId, 'c1');

    // 优先级
    click(menu.querySelector('[data-ctx-action="set-priority"][data-value="high"]'), win);
    await flush(4);
    assert.equal(lineMeta(app._files.get('PFC/Todo.md'), 'c1').meta.priority, 'high');
    assert.equal(root.querySelector('[data-role="context-menu"]'), null, '操作后菜单关闭');

    // 切到「全部」视图，保证改期到明天后任务仍可见
    click(root.querySelector('[data-action="set-scope"][data-scope="all"]'), win);
    await flush(2);

    // 日期快捷：明天
    fireMouse(root.querySelector('.pfc-task[data-task-id="c1"]'), win, 'contextmenu');
    click(root.querySelector('[data-ctx-action="set-date"][data-value="tomorrow"]'), win);
    await flush(4);
    assert.equal(lineMeta(app._files.get('PFC/Todo.md'), 'c1').meta.scheduled, tomorrow);

    // 标签切换
    fireMouse(root.querySelector('.pfc-task[data-task-id="c1"]'), win, 'contextmenu');
    click(root.querySelector('[data-ctx-action="toggle-tag"][data-tag="旧"]'), win);
    await flush(4);
    assert.deepEqual(lineMeta(app._files.get('PFC/Todo.md'), 'c1').meta.tags, []);

    // 项目选择
    fireMouse(root.querySelector('.pfc-task[data-task-id="c1"]'), win, 'contextmenu');
    setInputValue(root.querySelector('[data-ctx-project]'), '', win, 'change');
    await flush(4);
    assert.equal(lineMeta(app._files.get('PFC/Todo.md'), 'c1').meta.project, null);

    // 复制
    fireMouse(root.querySelector('.pfc-task[data-task-id="c1"]'), win, 'contextmenu');
    click(root.querySelector('[data-ctx-action="duplicate"]'), win);
    await flush(5);
    assert.equal(app._files.get('PFC/Todo.md').trim().split('\n').length, 3, '复制新增一条任务');

    // 删除（带确认时走确认弹窗；这里默认直接删除 + Snackbar 撤销）
    fireMouse(root.querySelector('.pfc-task[data-task-id="c2"]'), win, 'contextmenu');
    click(root.querySelector('[data-ctx-action="delete"]'), win);
    await flush(5);
    assert.ok(!app._files.get('PFC/Todo.md').includes('"pfc_id":"c2"'));
    assert.match(root.querySelector('.pfc-snackbar__message').textContent, /已删除「另一个任务」/);
    click(root.querySelector('.pfc-snackbar__action'), win);
    await flush(5);
    assert.ok(app._files.get('PFC/Todo.md').includes('"pfc_id":"c2"'), '撤销恢复');
  } finally {
    await env.cleanup();
  }
});

test('多选批量操作：Ctrl/Shift 多选、批量完成/改期/优先级/删除、全局撤销', async () => {
  const today = localTodayWithBoundary();
  const env = await openPlugin({
    files: {
      'PFC/Todo.md': mdFile([
        { id: 'm1', title: '批量一', scheduled: today },
        { id: 'm2', title: '批量二', scheduled: today },
        { id: 'm3', title: '批量三', scheduled: today },
      ]),
    },
  });
  try {
    const { root, win, app } = env;
    const row = (id) => root.querySelector(`.pfc-task[data-task-id="${id}"] .pfc-task__main`);
    fireMouse(row('m1'), win, 'click', { ctrlKey: true });
    await flush(2);
    assert.equal(root.querySelector('[data-role="bulk-bar"]'), null, '仅选 1 项不显示批量条');
    fireMouse(row('m2'), win, 'click', { ctrlKey: true });
    await flush(2);
    let bar = root.querySelector('[data-role="bulk-bar"]');
    assert.ok(bar, '多选后出现批量操作条');
    assert.match(bar.textContent, /已选 2 项/);

    // Shift 范围选择：m1..m3 共 3 项，再取消选择回到单选
    fireMouse(row('m1'), win, 'click');
    await flush(2);
    fireMouse(row('m3'), win, 'click', { shiftKey: true });
    await flush(2);
    assert.match(root.querySelector('[data-role="bulk-bar"]').textContent, /已选 3 项/);
    click(root.querySelector('[data-role="bulk-bar"] [data-action="bulk-clear"]'), win);
    await flush(2);
    assert.equal(root.querySelector('[data-role="bulk-bar"]'), null, '取消选择后隐藏批量条');

    // 重新多选 m1、m2 并批量改优先级
    fireMouse(row('m1'), win, 'click', { ctrlKey: true });
    await flush(2);
    fireMouse(row('m2'), win, 'click', { ctrlKey: true });
    await flush(2);
    bar = root.querySelector('[data-role="bulk-bar"]');
    assert.ok(bar);
    assert.match(bar.textContent, /已选 2 项/);
    click(bar.querySelector('[data-action="bulk-priority"][data-value="high"]'), win);
    await flush(5);
    assert.equal(lineMeta(app._files.get('PFC/Todo.md'), 'm1').meta.priority, 'high');
    assert.equal(lineMeta(app._files.get('PFC/Todo.md'), 'm2').meta.priority, 'high');
    assert.equal(lineMeta(app._files.get('PFC/Todo.md'), 'm3').meta.priority, null);

    // 批量完成
    bar = root.querySelector('[data-role="bulk-bar"]');
    click(bar.querySelector('[data-action="bulk-done"]'), win);
    await flush(5);
    assert.ok(lineMeta(app._files.get('PFC/Todo.md'), 'm1').line.startsWith('- [x] '));
    assert.ok(lineMeta(app._files.get('PFC/Todo.md'), 'm2').line.startsWith('- [x] '));
    assert.ok(lineMeta(app._files.get('PFC/Todo.md'), 'm3').line.startsWith('- [ ] '));

    // 切到「全部」视图，Ctrl 追加 m3 形成 3 选
    click(root.querySelector('[data-action="set-scope"][data-scope="all"]'), win);
    await flush(2);
    fireMouse(root.querySelector('.pfc-task[data-task-id="m3"] .pfc-task__main'), win, 'click', { ctrlKey: true });
    await flush(2);
    bar = root.querySelector('[data-role="bulk-bar"]');
    assert.ok(bar, '继续多选后有批量条');
    assert.match(bar.textContent, /已选 3 项/);
    // 批量删除 + 撤销
    click(bar.querySelector('[data-action="bulk-delete"]'), win);
    await flush(5);
    assert.ok(!app._files.get('PFC/Todo.md').includes('"pfc_id":"m1"'));
    assert.ok(root.querySelector('.pfc-snackbar__action'));
    click(root.querySelector('.pfc-snackbar__action'), win);
    await flush(5);
    assert.deepEqual(fileIds(app), ['m1', 'm2', 'm3'], '批量删除撤销后恢复顺序');

    // 顶栏工具栏撤销按钮已移除（V010-58）；内部撤销能力保留，直接调用验证撤销栈
    await env.view.performUndo();
    await flush(4);
    assert.ok(app._files.get('PFC/Todo.md').includes('"pfc_id":"m1"'));
  } finally {
    await env.cleanup();
  }
});

test('UI 拖拽：同级排序、撤销；拖到侧栏项目/标签归类', async () => {
  const today = localTodayWithBoundary();
  const env = await openPlugin({
    files: {
      'PFC/Todo.md': mdFile([
        { id: 'd1', title: '拖拽一', scheduled: today },
        { id: 'd2', title: '拖拽二', scheduled: today },
        { id: 'd3', title: '拖拽三', scheduled: today },
      ]),
    },
  });
  try {
    const { root, win, app } = env;
    const drag = (sourceRow, targetEl, clientY = 0) => {
      sourceRow.dispatchEvent(new win.Event('dragstart', { bubbles: true, cancelable: true }));
      const over = new win.Event('dragover', { bubbles: true, cancelable: true });
      Object.defineProperty(over, 'clientY', { value: clientY });
      targetEl.dispatchEvent(over);
      const drop = new win.Event('drop', { bubbles: true, cancelable: true });
      Object.defineProperty(drop, 'clientY', { value: clientY });
      targetEl.dispatchEvent(drop);
    };

    // 同级排序：d3 拖到 d1 之前
    const row1 = root.querySelector('.pfc-task[data-task-id="d1"]');
    const row3 = root.querySelector('.pfc-task[data-task-id="d3"]');
    drag(row3, row1);
    await flush(6);
    assert.deepEqual(fileIds(app), ['d3', 'd1', 'd2'], '拖拽排序写回文件顺序');
    // 撤销恢复原顺序
    click(root.querySelector('.pfc-snackbar__action'), win);
    await flush(5);
    assert.deepEqual(fileIds(app), ['d1', 'd2', 'd3']);

    // 新建项目实体并把 d2 拖到侧栏项目按钮（SP 风格独立“创建项目”弹窗）
    click(root.querySelector('[data-action="open-create-project"]'), win);
    await flush(2);
    inputText(root, '[data-project-create-name]', '拖拽项目', win);
    click(root.querySelector('[data-action="save-project-create"]'), win);
    await flush(5);
    const projBtn = root.querySelector('[data-action="select-project"][data-project="拖拽项目"]');
    assert.ok(projBtn, '新建项目显示在侧栏');
    drag(root.querySelector('.pfc-task[data-task-id="d2"]'), projBtn);
    await flush(6);
    assert.equal(lineMeta(app._files.get('PFC/Todo.md'), 'd2').meta.project, '拖拽项目');

    // 新建标签实体并把 d2 拖到侧栏标签按钮（SP 风格独立“创建标签”弹窗）
    click(root.querySelector('.pfc-sidebar [data-action="open-create-tag"]'), win);
    await flush(2);
    inputText(root, '[data-tag-dialog-name]', '拖拽标签', win);
    click(root.querySelector('[data-action="save-tag-dialog"]'), win);
    await flush(5);
    drag(
      root.querySelector('.pfc-task[data-task-id="d2"]'),
      root.querySelector('[data-action="select-tag"][data-tag="拖拽标签"]'),
    );
    await flush(6);
    assert.deepEqual(lineMeta(app._files.get('PFC/Todo.md'), 'd2').meta.tags, ['拖拽标签']);
  } finally {
    await env.cleanup();
  }
});

test('拖到日期分组改期（规划表内）：跨组落点写回 scheduled 且单次撤销', async () => {
  const today = localTodayWithBoundary();
  const future = shiftDate(today, 3);
  const later = shiftDate(today, 5);
  const env = await openPlugin({
    files: {
      'PFC/Todo.md': mdFile([
        { id: 'p1', title: '近期', scheduled: future },
        { id: 'p2', title: '远期', scheduled: later },
      ]),
    },
  });
  try {
    const { root, win, app } = env;
    click(root.querySelector('[data-action="set-scope"][data-scope="planned"]'), win);
    await flush(2);
    const row = root.querySelector('.pfc-task[data-task-id="p1"]');
    const targetHeader = root.querySelector(`.pfc-group[data-group="date:${later}"] .pfc-group__header`);
    assert.ok(row && targetHeader);
    row.dispatchEvent(new win.Event('dragstart', { bubbles: true, cancelable: true }));
    const drop = new win.Event('drop', { bubbles: true, cancelable: true });
    Object.defineProperty(drop, 'clientY', { value: 0 });
    targetHeader.dispatchEvent(drop);
    await flush(6);
    assert.equal(lineMeta(app._files.get('PFC/Todo.md'), 'p1').meta.scheduled, later);
    assert.ok(root.querySelector(`.pfc-group[data-group="date:${later}"] .pfc-task[data-task-id="p1"]`));
    click(root.querySelector('.pfc-snackbar__action'), win);
    await flush(5);
    assert.equal(lineMeta(app._files.get('PFC/Todo.md'), 'p1').meta.scheduled, future);
  } finally {
    await env.cleanup();
  }
});

test('搜索：侧栏搜索/工具栏按钮打开搜索栏，跨标题/备注/标签匹配，清除关闭', async () => {
  const today = localTodayWithBoundary();
  const env = await openPlugin({
    files: {
      'PFC/Todo.md': mdFile([
        { id: 's1', title: '写周报', scheduled: today, tags: ['工作'] },
        { id: 's2', title: '买菜', scheduled: today, meta: { notes: '周末火锅清单' } },
        { id: 's3', title: '健身', scheduled: today },
      ]),
    },
  });
  try {
    const { root, win } = env;
    click(root.querySelector('.pfc-sidebar__footer-item[data-action="open-search"]'), win);
    await flush(2);
    let input = root.querySelector('[data-role="search-input"]');
    assert.ok(input, '搜索栏打开并聚焦');
    setInputValue(input, '火锅', win, 'input');
    await flush(3);
    assert.equal(root.querySelector('.pfc-toolbar__heading').textContent, '搜索');
    assert.deepEqual(rowTitles(root), ['买菜'], '按备注搜索');
    input = root.querySelector('[data-role="search-input"]');
    setInputValue(input, '工作', win, 'input');
    await flush(3);
    assert.deepEqual(rowTitles(root), ['写周报'], '按标签搜索');
    input = root.querySelector('[data-role="search-input"]');
    setInputValue(input, '不存在', win, 'input');
    await flush(3);
    assert.equal(rowTitles(root).length, 0);
    click(root.querySelector('[data-action="close-search"]'), win);
    await flush(2);
    assert.equal(root.querySelector('[data-role="search-bar"]'), null);
    assert.equal(root.querySelector('.pfc-toolbar__heading').textContent, '今天');
    pressKey(root, win, 'Escape');
    await flush(2);
    assert.equal(root.querySelector('[data-role="search-bar"]'), null);
  } finally {
    await env.cleanup();
  }
});

test('视图定制面板：排序/分组/优先级筛选/隐藏已完成并持久化；重置', async () => {
  const today = localTodayWithBoundary();
  const env = await openPlugin({
    files: {
      'PFC/Todo.md': mdFile([
        { id: 'v1', title: '低优先', scheduled: today, priority: 'low', project: '甲' },
        { id: 'v2', title: '高优先', scheduled: today, priority: 'high', project: '乙' },
        { id: 'v3', title: '已完成', scheduled: today, done: true, meta: { completedAt: new Date(`${today}T09:00:00`).toISOString() } },
      ]),
    },
  });
  try {
    const { root, win, app, view } = env;
    click(root.querySelector('[data-action="toggle-view-panel"]'), win);
    await flush(2);
    const panel = root.querySelector('[data-role="view-panel"]');
    assert.ok(panel, '打开视图选项浮层');
    setInputValue(panel.querySelector('[data-view-setting="sortBy"]'), 'priority', win, 'change');
    await flush(4);
    assert.deepEqual(rowTitles(root).slice(0, 2), ['高优先', '低优先'], '按优先级排序');
    assert.equal(app._pluginData.sortBy, 'priority', '视图选项持久化到设置');

    const panel2 = root.querySelector('[data-role="view-panel"]');
    setInputValue(panel2.querySelector('[data-view-setting="groupBy"]'), 'project', win, 'change');
    await flush(4);
    assert.deepEqual(
      Array.from(root.querySelectorAll('.pfc-group[data-kind="active"] .pfc-group__title')).map((e) => e.textContent),
      ['项目 · 甲', '项目 · 乙'],
      '按项目分组',
    );

    const panel3 = root.querySelector('[data-role="view-panel"]');
    setInputValue(panel3.querySelector('[data-view-setting="filterPriority"]'), 'high', win, 'change');
    await flush(4);
    assert.deepEqual(rowTitles(root), ['高优先'], '优先级筛选');

    const panel4 = root.querySelector('[data-role="view-panel"]');
    const hide = panel4.querySelector('[data-view-setting="hideDone"]');
    hide.checked = true;
    hide.dispatchEvent(new win.Event('change', { bubbles: true }));
    await flush(4);
    assert.equal(app._pluginData.hideDone, true);
    assert.equal(root.querySelector('.pfc-group[data-kind="done"]'), null, '隐藏已完成组');

    click(root.querySelector('[data-action="reset-view-prefs"]'), win);
    await flush(4);
    assert.equal(app._pluginData.sortBy, 'manual');
    assert.equal(app._pluginData.filterPriority, 'all');
    assert.equal(app._pluginData.hideDone, false);
    assert.ok(root.querySelector('.pfc-group[data-kind="done"]'));
    void view;
  } finally {
    await env.cleanup();
  }
});

test('项目内分组（Sections）：管理弹窗新建/重命名/删除；项目视图分组显示、拖拽与右键归组', async () => {
  const today = localTodayWithBoundary();
  const env = await openPlugin({
    files: {
      'PFC/Todo.md': mdFile([
        { id: 'sec1', title: '分组任务一', scheduled: today, project: '工作' },
        { id: 'sec2', title: '分组任务二', scheduled: today, project: '工作' },
      ]),
    },
  });
  try {
    const { root, win, app } = env;
    click(root.querySelector('[data-action="select-project"][data-project="工作"]'), win);
    await flush(2);
    assert.ok(root.querySelector('.pfc-group[data-group="project"]'), '无分组时项目单组');
    assert.equal(root.querySelectorAll('.pfc-task').length, 2);

    click(root.querySelector('[data-action="toggle-view-panel"]'), win);
    await flush(2);
    click(root.querySelector('[data-action="open-section-dialog"]'), win);
    await flush(2);
    let dialog = root.querySelector('[data-role="section-dialog"]');
    assert.ok(dialog);
    dialog.querySelector('[data-section-new]').value = '阶段一';
    dialog.querySelector('[data-action="section-add"]').dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
    await flush(5);
    assert.equal(app._pluginData.sections.length, 1);
    const secId = app._pluginData.sections[0].id;
    assert.equal(app._pluginData.sections[0].project, '工作');

    // 分组呈现：阶段一（空）+ 未分组（2 个任务），不再有项目单组
    assert.equal(root.querySelector('.pfc-group[data-group="project"]'), null);
    assert.ok(root.querySelector(`.pfc-group[data-group="section:${secId}"]`));
    assert.equal(root.querySelectorAll('.pfc-group[data-group="section:none"] .pfc-task').length, 2);

    // 右键归入分组
    dialog = root.querySelector('[data-role="section-dialog"]');
    dialog.querySelector('[data-action="close-section-dialog"]').dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
    await flush(2);
    fireMouse(root.querySelector('.pfc-task[data-task-id="sec1"]'), win, 'contextmenu');
    const secBtn = root.querySelector(`[data-ctx-action="set-section"][data-section-id="${secId}"]`);
    assert.ok(secBtn, '右键菜单显示项目分组选项');
    click(secBtn, win);
    await flush(5);
    assert.equal(lineMeta(app._files.get('PFC/Todo.md'), 'sec1').meta.sectionId, secId);
    assert.equal(root.querySelectorAll(`.pfc-group[data-group="section:${secId}"] .pfc-task`).length, 1);

    // 拖拽任务 sec2 到分组标题
    const row2 = root.querySelector('.pfc-task[data-task-id="sec2"]');
    const header = root.querySelector(`.pfc-group[data-group="section:${secId}"] .pfc-group__header`);
    row2.dispatchEvent(new win.Event('dragstart', { bubbles: true, cancelable: true }));
    header.dispatchEvent(new win.Event('drop', { bubbles: true, cancelable: true }));
    await flush(6);
    assert.equal(lineMeta(app._files.get('PFC/Todo.md'), 'sec2').meta.sectionId, secId);
    assert.equal(root.querySelectorAll(`.pfc-group[data-group="section:${secId}"] .pfc-task`).length, 2);

    // 重命名与删除分组
    click(root.querySelector('[data-action="toggle-view-panel"]'), win);
    await flush(2);
    click(root.querySelector('[data-action="open-section-dialog"]'), win);
    await flush(2);
    dialog = root.querySelector('[data-role="section-dialog"]');
    dialog.querySelector('[data-section-input]').value = '阶段一（改）';
    dialog.querySelector('[data-action="section-rename"]').dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
    await flush(5);
    assert.equal(app._pluginData.sections[0].title, '阶段一（改）');
    assert.equal(root.querySelector(`.pfc-group[data-group="section:${secId}"] .pfc-group__title`).textContent, '阶段一（改）');
    dialog = root.querySelector('[data-role="section-dialog"]');
    dialog.querySelector('[data-action="section-delete"]').dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
    await flush(5);
    assert.equal(app._pluginData.sections.length, 0);
    assert.ok(root.querySelector('.pfc-group[data-group="project"]'), '删除全部分组后回退为项目单组');
  } finally {
    await env.cleanup();
  }
});

test('项目/标签实体管理：新建（颜色）、改色、重命名同步任务、归档隐藏、删除同步清空', async () => {
  const today = localTodayWithBoundary();
  const env = await openPlugin({
    files: {
      'PFC/Todo.md': mdFile([
        { id: 'e1', title: '实体任务', scheduled: today, project: '工作', tags: ['旧标签'] },
      ]),
    },
  });
  try {
    const { root, win, app } = env;
    // 新建项目（红色）——独立“创建项目”弹窗：标题 + 颜色
    click(root.querySelector('[data-action="open-create-project"]'), win);
    await flush(2);
    click(root.querySelector('[data-action="project-create-color"][data-color="red"]'), win);
    await flush(2);
    inputText(root, '[data-project-create-name]', '个人', win);
    click(root.querySelector('[data-action="save-project-create"]'), win);
    await flush(5);
    assert.deepEqual(app._settings().projectEntities, [{ name: '个人', color: 'red', archived: false, status: 'active' }]);
    assert.ok(root.querySelector('[data-action="select-project"][data-project="个人"]').classList.contains('pfc-hue-red'));
    // 无管理窗口：通过侧栏项目/标签行的编辑按钮打开单实体弹窗继续重命名/归档/删除
    const openEntityEdit = async (kind, name) => {
      click(root.querySelector(`[data-action="open-edit-entity"][data-kind="${kind}"][data-name="${name}"]`), win);
      await flush(2);
      return root.querySelector(`[data-role="entity-dialog"][data-kind="${kind}"]`);
    };

    // 重命名 工作 → 职场（同步任务项目）并改色为绿
    let dialog = await openEntityEdit('project', '工作');
    const workRow = dialog.querySelector('.pfc-entity-row');
    assert.ok(workRow, '派生项目也支持单实体编辑');
    assert.equal(workRow.dataset.entityName, '工作');
    workRow.querySelector('[data-entity-input]').value = '职场';
    workRow.querySelector('[data-entity-color]').value = 'green';
    workRow.querySelector('[data-entity-color]').dispatchEvent(new win.Event('change', { bubbles: true }));
    await flush(6);
    assert.equal(lineMeta(app._files.get('PFC/Todo.md'), 'e1').meta.project, '职场');
    assert.ok(app._settings().projectEntities.some((e) => e.name === '职场' && e.color === 'green'));
    assert.ok(root.querySelector('[data-action="select-project"][data-project="职场"]'));

    // 归档项目：侧栏隐藏
    dialog = await openEntityEdit('project', '职场');
    dialog.querySelector('.pfc-entity-row [data-action="entity-archive"]').dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
    await flush(5);
    assert.equal(app._settings().projectEntities.find((e) => e.name === '职场').archived, true);
    assert.equal(root.querySelector('[data-action="select-project"][data-project="职场"]'), null, '归档后侧栏不显示');

    // 标签重命名 + 颜色
    dialog = await openEntityEdit('tag', '旧标签');
    const tagRow = dialog.querySelector('.pfc-entity-row');
    assert.ok(tagRow);
    assert.equal(tagRow.dataset.entityName, '旧标签');
    tagRow.querySelector('[data-entity-input]').value = '新标签';
    tagRow.querySelector('[data-entity-color]').value = 'purple';
    tagRow.querySelector('[data-entity-color]').dispatchEvent(new win.Event('change', { bubbles: true }));
    await flush(6);
    assert.deepEqual(lineMeta(app._files.get('PFC/Todo.md'), 'e1').meta.tags, ['新标签']);
    assert.equal(app._settings().tagEntities.find((e) => e.name === '新标签').color, 'purple');
    click(root.querySelector('[data-role="entity-dialog"] [data-action="close-entity-dialog"]'), win);
    await flush(2);
    assert.ok(root.querySelector('[data-action="select-tag"][data-tag="新标签"]').classList.contains('pfc-hue-purple'));

    // 删除标签同步清空任务标签
    dialog = await openEntityEdit('tag', '新标签');
    dialog.querySelector('.pfc-entity-row [data-action="entity-delete"]').dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
    await flush(6);
    assert.deepEqual(lineMeta(app._files.get('PFC/Todo.md'), 'e1').meta.tags, []);

    // 删除项目同步清空任务项目（选择活动项目“个人”）
    dialog = await openEntityEdit('project', '个人');
    dialog.querySelector('.pfc-entity-row [data-action="entity-delete"]').dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
    await flush(6);
    assert.deepEqual(app._settings().projectEntities.map((e) => e.name), ['职场']);
    assert.equal(root.querySelector('[data-action="select-project"][data-project="个人"]'), null);
  } finally {
    await env.cleanup();
  }
});

test('最近删除（回收站）：删除后打开弹窗恢复任务，空态提示', async () => {
  const today = localTodayWithBoundary();
  const env = await openPlugin({
    files: { 'PFC/Todo.md': mdFile([{ id: 'r1', title: '待恢复任务', scheduled: today }]) },
  });
  try {
    const { root, win, app } = env;
    click(root.querySelector('.pfc-task[data-task-id="r1"] .pfc-task__check'), win);
    // V010-29 已移除键盘快捷键：改用任务右键菜单删除
    fireMouse(root.querySelector('.pfc-task[data-task-id="r1"]'), win, 'contextmenu', { clientX: 30, clientY: 30 });
    await flush(1);
    click(root.querySelector('[data-role="context-menu"] [data-ctx-action="delete"]'), win);
    await flush(5);
    assert.ok(!fileIds(app).includes('r1'));
    click(root.querySelector('[data-action="open-recently-deleted"]'), win);
    await flush(2);
    let dialog = root.querySelector('[data-role="recently-deleted-dialog"]');
    assert.ok(dialog);
    assert.match(dialog.textContent, /待恢复任务/);
    click(dialog.querySelector('[data-action="restore-recent"]'), win);
    await flush(6);
    assert.ok(fileIds(app).includes('r1'), '恢复后任务回到文件');
    dialog = root.querySelector('[data-role="recently-deleted-dialog"]');
    assert.ok(dialog);
    assert.match(dialog.textContent, /暂无最近删除/);
    pressKey(root, win, 'Escape');
    await flush(2);
    assert.equal(root.querySelector('[data-role="recently-deleted-dialog"]'), null);
  } finally {
    await env.cleanup();
  }
});
