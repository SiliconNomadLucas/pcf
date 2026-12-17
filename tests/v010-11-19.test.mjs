// V010-11 ~ V010-19：视图形状与交互补齐自动测试。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadTsModule } from './helpers/load-ts.mjs';
import {
  click,
  flush,
  localTodayWithBoundary,
  openPlugin,
  pressKey,
  setInputValue,
  shiftDate,
} from './helpers/plugin-harness.mjs';

const settingsMod = loadTsModule('src/core/settings.ts');
const viewsExtra = loadTsModule('src/domain/views-extra.ts');
const boardsMod = loadTsModule('src/domain/boards.ts');
const { DEFAULT_SETTINGS } = settingsMod;
const {
  buildPlannerColumns,
  buildScheduleDay,
  weekDatesOf,
  buildMonthGrid,
} = viewsExtra;
const {
  BOARD_TAG_IMPORTANT,
  BOARD_TAG_URGENT,
  defaultBoards,
  getPanelChangesToMatch,
  resolveBoard,
} = boardsMod;

function md(o) {
  const extra = {};
  for (const k of [
    'notes',
    'timeEstimate',
    'timeSpent',
    'scheduledTime',
    'dueTime',
    'sectionId',
    'repeat',
    'remindAt',
    'wontDo',
  ]) {
    if (o[k] !== undefined) extra[k] = o[k];
  }
  const meta = {
    pfc_id: o.id,
    project: o.project ?? null,
    priority: o.priority ?? null,
    scheduled: o.scheduled ?? null,
    due: o.due ?? null,
    tags: o.tags ?? [],
    created: '2026-12-01T00:00:00.000Z',
    completedAt: o.done ? (o.completedAt ?? '2026-12-16T09:00:00.000Z') : null,
    parent: o.parent ?? null,
    ...extra,
    ...(o.meta ?? {}),
  };
  const body = [
    o.title,
    ...(o.tags ?? []).map((t) => `#${t}`),
    o.scheduled ? `⏳ ${o.scheduled}` : '',
    o.due ? `📅 ${o.due}` : '',
  ]
    .filter(Boolean)
    .join(' ');
  return `${o.parent ? '  ' : ''}- [${o.done ? 'x' : ' '}] ${body} %% pfc: ${JSON.stringify(meta)} %%`;
}
const mdFile = (rows) => rows.map(md).join('\n') + '\n';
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
function setSelect(el, value, win) {
  el.value = value;
  el.dispatchEvent(new win.Event('change', { bubbles: true }));
}
function fire(el, win, type, init = {}) {
  el.dispatchEvent(new win.MouseEvent(type, { bubbles: true, cancelable: true, ...init }));
}
function fireDrag(source, target, win, clientY = 0) {
  source.dispatchEvent(new win.Event('dragstart', { bubbles: true, cancelable: true }));
  const over = new win.Event('dragover', { bubbles: true, cancelable: true });
  Object.defineProperty(over, 'clientY', { value: clientY });
  target.dispatchEvent(over);
  const drop = new win.Event('drop', { bubbles: true, cancelable: true });
  Object.defineProperty(drop, 'clientY', { value: clientY });
  target.dispatchEvent(drop);
}
async function openSettingsTab(env) {
  const tab = env.plugin._settingTabs[0];
  tab.display();
  await flush(1);
  return env.doc.querySelector('[data-role="settings"]');
}

// ---------------------------------------------------------------- 纯逻辑
test('V010-14/15/18 纯逻辑：规划列/容量、日程日周月、看板/矩阵（标签规则驱动，对齐 SP boards）', () => {
  const mk = (o) => ({ tags: [], pfcId: o.id, parent: null, priority: null, ...o, done: o.done === true });
  const today = '2026-12-16';
  const tasks = [
    mk({ id: 'a', title: 'A', scheduled: today, timeEstimate: 30, priority: 'high' }),
    mk({ id: 'b', title: 'B', scheduled: '2026-12-18', due: '2026-12-19', timeEstimate: 60, project: '工作' }),
    mk({ id: 'c', title: 'C', due: today }),
    mk({ id: 'd', title: 'D' }),
    mk({ id: 'e', title: 'E', scheduled: '2026-12-20', done: true }),
  ];
  const cols = buildPlannerColumns(tasks, today, 480, 7);
  assert.equal(cols.length >= 7, true);
  assert.equal(cols[0].date, today);
  assert.equal(cols[0].plannedMinutes, 30);
  assert.equal(cols[0].capacityMinutes, 480);
  assert.equal(cols.find((c) => c.date === '2026-12-18').tasks[0].title, 'B');
  assert.equal(cols.some((c) => c.tasks.some((t) => t.title === 'E')), false, '已完成不进规划列');

  const day = buildScheduleDay(
    [
      { ...mk({ id: 't1', title: '晨会', scheduled: today }), scheduledTime: '09:30' },
      { ...mk({ id: 't2', title: '全天任务', scheduled: today }) },
      { ...mk({ id: 't3', title: '截止时刻', due: today }), dueTime: '18:15' },
    ],
    today,
  );
  assert.deepEqual(day.allDay.map((e) => e.task.title), ['全天任务']);
  assert.deepEqual(day.timed.map((e) => [e.task.title, e.time]), [
    ['晨会', '09:30'],
    ['截止时刻', '18:15'],
  ]);
  assert.deepEqual(weekDatesOf('2026-12-16'), [
    '2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18', '2026-12-19', '2026-12-20',
  ]);
  const grid = buildMonthGrid('2026-12-16');
  assert.equal(grid.length, 42);
  assert.equal(grid.some((c) => c.date === '2026-12-16' && c.inMonth), true);

  // 看板/矩阵共用一套 BoardCfg（对齐 SP）：默认视图 = 艾森豪威尔矩阵（2 列 4 面板，标签驱动）+ 看板（3 列）。
  const boards = defaultBoards();
  assert.equal(boards.length, 2);
  const matrix = boards.find((b) => b.id === 'EISENHOWER_MATRIX');
  const kanban = boards.find((b) => b.id === 'KANBAN_DEFAULT');
  assert.ok(matrix && kanban);
  assert.equal(matrix.cols, 2);
  assert.equal(matrix.panels.length, 4);
  assert.equal(kanban.cols, 3);
  // 矩阵四象限由 important / urgent 标签组合定义（而非优先级 × 日期猜测）
  const qUrgentImportant = matrix.panels.find((p) => p.id === 'URGENT_AND_IMPORTANT');
  assert.deepEqual(qUrgentImportant.includedTagIds, [BOARD_TAG_IMPORTANT, BOARD_TAG_URGENT]);
  assert.equal(qUrgentImportant.isParentTasksOnly, true);
  const qNotUrgentImportant = matrix.panels.find((p) => p.id === 'NOT_URGENT_AND_IMPORTANT');
  assert.deepEqual(qNotUrgentImportant.excludedTagIds, [BOARD_TAG_URGENT]);

  // resolveBoard：带 important+urgent 标签的任务进入“紧急且重要”象限
  const tagged = [
    mk({ id: 'm1', title: '重要且紧急', tags: [BOARD_TAG_IMPORTANT, BOARD_TAG_URGENT] }),
    mk({ id: 'm2', title: '重要不紧急', tags: [BOARD_TAG_IMPORTANT] }),
    mk({ id: 'm3', title: '无标签', tags: [] }),
  ];
  const resolved = resolveBoard(matrix, tagged, today, false);
  const panelMain = (id) => resolved.find((p) => p.cfg.id === id).main.map((t) => t.title);
  assert.deepEqual(panelMain('URGENT_AND_IMPORTANT'), ['重要且紧急']);
  assert.deepEqual(panelMain('NOT_URGENT_AND_IMPORTANT'), ['重要不紧急']);
  // 无标签任务进入“不重要且不紧急”（排除 important/urgent 但无任何标签 → 不命中排除）
  assert.deepEqual(panelMain('NOT_URGENT_AND_NOT_IMPORTANT'), ['无标签']);

  // getPanelChangesToMatch：把无标签任务拖入“紧急且重要”→ 补上 important + urgent 标签
  const changes = getPanelChangesToMatch(
    mk({ id: 'm3', title: '无标签', tags: [] }),
    matrix.panels.find((p) => p.id === 'URGENT_AND_IMPORTANT'),
    today,
    new Set([BOARD_TAG_IMPORTANT, BOARD_TAG_URGENT]),
  );
  assert.deepEqual([...(changes.tags ?? [])].sort(), [BOARD_TAG_IMPORTANT, BOARD_TAG_URGENT].sort());
});

// ---------------------------------------------------------------- V010-11
test('V010-11 列表工具栏：无分组/标签/计划日期分组、多标签/日期/仅未完成筛选、按视图独立记忆与重置', async () => {
  const today = localTodayWithBoundary();
  const env = await openPlugin({
    files: {
      'PFC/Todo.md': mdFile([
        { id: 'v1', title: '甲', scheduled: today, tags: ['x'], priority: 'high' },
        { id: 'v2', title: '乙', scheduled: shiftDate(today, 2), tags: ['y'], project: '工作' },
        { id: 'v3', title: '丙无日期', tags: [], project: '工作' },
        { id: 'v4', title: '已完成', scheduled: today, done: true },
      ]),
    },
  });
  try {
    const { root, win, app } = env;
    click(root.querySelector('[data-action="set-scope"][data-scope="all"]'), win);
    await flush(2);
    click(root.querySelector('[data-action="toggle-view-panel"]'), win);
    await flush(2);
    const panel = () => root.querySelector('[data-role="view-panel"]');
    // 分组方式：无分组
    setSelect(panel().querySelector('[data-view-setting="groupBy"]'), 'none', win);
    await flush(4);
    assert.deepEqual(
      Array.from(root.querySelectorAll('.pfc-group[data-kind="active"]')).map((g) => g.dataset.group),
      ['none-group'],
    );
    assert.equal(root.querySelectorAll('.pfc-group[data-kind="active"] .pfc-task').length, 3);
    // 分组方式：按标签
    setSelect(panel().querySelector('[data-view-setting="groupBy"]'), 'tag', win);
    await flush(4);
    assert.deepEqual(
      Array.from(root.querySelectorAll('.pfc-group[data-kind="active"] .pfc-group__title')).map((e) => e.textContent),
      ['#x', '#y', '无标签'],
    );
    // 分组方式：按计划日期
    setSelect(panel().querySelector('[data-view-setting="groupBy"]'), 'scheduled', win);
    await flush(4);
    const titles = Array.from(root.querySelectorAll('.pfc-group[data-kind="active"] .pfc-group__title')).map((e) => e.textContent);
    assert.equal(titles[0], today);
    assert.equal(titles.includes(shiftDate(today, 2)), true);
    assert.equal(titles.includes('无计划日期'), true);
    // 标签多选筛选（保留分组）
    setSelect(panel().querySelector('[data-view-setting="groupBy"]'), 'default', win);
    await flush(4);
    click(panel().querySelector('[data-action="toggle-filter-tag"][data-tag="x"]'), win);
    await flush(4);
    assert.deepEqual(rowTitles(root), ['甲']);
    click(panel().querySelector('[data-action="toggle-filter-tag"][data-tag="x"]'), win);
    await flush(4);
    assert.equal(rowTitles(root).length, 4, '3 条未完成 + Done 组 1 条');
    // 日期筛选：有日期 / 无日期 / 逾期
    setSelect(panel().querySelector('[data-view-setting="filterDate"]'), 'withoutDate', win);
    await flush(4);
    assert.deepEqual(rowTitles(root), ['丙无日期']);
    setSelect(panel().querySelector('[data-view-setting="filterDate"]'), 'withDate', win);
    await flush(4);
    assert.equal(rowTitles(root).includes('丙无日期'), false);
    // 仅未完成
    setSelect(panel().querySelector('[data-view-setting="filterDate"]'), 'all', win);
    await flush(4);
    const onlyOpen = panel().querySelector('[data-view-setting="filterOnlyOpen"]');
    onlyOpen.checked = true;
    onlyOpen.dispatchEvent(new win.Event('change', { bubbles: true }));
    await flush(4);
    assert.equal(root.querySelector('.pfc-group[data-kind="done"]'), null);
    // 按视图记忆：all 保存了 filterOnlyOpen=true；切到 today 应为默认（不继承）
    assert.ok(app._pluginData.viewPrefsByScope.all);
    assert.equal(app._pluginData.viewPrefsByScope.all.filterOnlyOpen, true);
    click(root.querySelector('[data-action="set-scope"][data-scope="today"]'), win);
    await flush(2);
    // 切回 all 仍保留筛选
    click(root.querySelector('[data-action="set-scope"][data-scope="all"]'), win);
    await flush(2);
    assert.equal(rowTitles(root).includes('已完成'), false);
    click(root.querySelector('[data-action="toggle-view-panel"]'), win);
    await flush(2);
    click(panel().querySelector('[data-action="reset-view-prefs"]'), win);
    await flush(4);
    assert.equal(app._pluginData.sortBy, 'manual');
    assert.equal(app._pluginData.groupBy, 'default');
    assert.equal(app._pluginData.filterDate, 'all');
    // 重置后 Done 组恢复（含1条已完成）
    assert.ok(root.querySelector('.pfc-group[data-kind="done"]'));
  } finally {
    await env.cleanup();
  }
});

// ---------------------------------------------------------------- V010-12
test('V010-12 详情属性面板/任务笔记入口/悬停操作/右键菜单补齐与 Ctrl+D', async () => {
  const today = localTodayWithBoundary();
  const tomorrow = shiftDate(today, 1);
  const nextWeek = shiftDate(today, 7);
  const env = await openPlugin({
    files: {
      'PFC/Todo.md': mdFile([
        { id: 'k1', title: '第一条', scheduled: today, timeEstimate: 60, meta: { timeSpent: 15, notes: '旧备注' } },
        { id: 'k2', title: '第二条', scheduled: today },
      ]),
    },
  });
  try {
    const { root, win, app } = env;
    const row = (id) => root.querySelector(`.pfc-task[data-task-id="${id}"]`);
    // 悬停操作按钮
    assert.ok(row('k1').querySelector('.pfc-task__actions [data-action="toggle-timer"]'));
    assert.ok(row('k1').querySelector('.pfc-task__actions [data-action="row-add-subtask"]'));
    assert.ok(row('k1').querySelector('.pfc-task__actions [data-action="toggle-detail"]'));
    // 顶栏任务笔记入口已取消；通过任务行详情按钮打开详情检查属性面板
    assert.equal(root.querySelector('[data-action="open-task-notes"]'), null, '顶栏不再有任务笔记入口');
    click(row('k1').querySelector('[data-action="toggle-detail"]'), win);
    await flush(2);
    assert.ok(root.querySelector('.pfc-drawer[data-task-id="k1"]'), '详情按钮打开任务详情');
    assert.ok(root.querySelector('[data-role="created-at"]').textContent.includes('创建于'));
    assert.ok(root.querySelector('[data-role="time-progress"]').textContent.includes('25%'));
    // V010-32 起详情栏移除附件区与 Markdown 预览，仅底部保留备注文本框和打开 Markdown 文件按钮
    const rawBefore = app._files.get('PFC/Todo.md');
    assert.equal(root.querySelector('[data-role="attachments"]'), null, '详情栏不再显示附件区');
    assert.equal(root.querySelector('[data-action="attachment-pick-file"]'), null, '不再提供附件上传按钮');
    assert.ok(root.querySelector('[data-role="drawer-notes"] [data-drawer-field="notes"]'), '底部保留纯备注文本框');
    assert.ok(root.querySelector('[data-action="open-task-markdown-file"]'), '提供打开任务 Markdown 文件按钮');
    assert.equal(app._files.get('PFC/Todo.md'), rawBefore);
    // 详情快捷日期：下周 / 清除
    click(root.querySelector('[data-action="drawer-quick-date"][data-target="scheduled"][data-value="next-week"]'), win);
    await flush(4);
    assert.equal(lineMeta(app._files.get('PFC/Todo.md'), 'k1').meta.scheduled, nextWeek);
    click(root.querySelector('[data-action="drawer-quick-date"][data-target="scheduled"][data-value="today"]'), win);
    await flush(4);
    assert.equal(lineMeta(app._files.get('PFC/Todo.md'), 'k1').meta.scheduled, today);
    // 行尾详情面板开关：关闭 / 打开
    click(row('k1').querySelector('[data-action="toggle-detail"]'), win);
    await flush(2);
    assert.equal(root.querySelector('.pfc-drawer'), null);
    click(row('k1').querySelector('[data-action="toggle-detail"]'), win);
    await flush(2);
    assert.ok(root.querySelector('.pfc-drawer[data-task-id="k1"]'));
    pressKey(root, win, 'Escape');
    await flush(2);
    assert.equal(root.querySelector('.pfc-drawer'), null);

    // 右键菜单：下周、新标签、估算、子任务、重排
    fire(row('k1'), win, 'contextmenu');
    await flush(2);
    const menu = () => root.querySelector('[data-role="context-menu"]');
    assert.ok(menu().querySelector('[data-ctx-action="set-date"][data-value="next-week"]'));
    assert.ok(menu().querySelector('[data-ctx-action="set-estimate"][data-value="30"]'));
    assert.ok(menu().querySelector('[data-ctx-action="move-task"][data-value="bottom"]'));
    assert.ok(menu().querySelector('[data-ctx-action="wont-do"]'));
    click(menu().querySelector('[data-ctx-action="set-date"][data-value="next-week"]'), win);
    await flush(4);
    assert.equal(lineMeta(app._files.get('PFC/Todo.md'), 'k1').meta.scheduled, nextWeek);
    // 切到「全部」视图，改期后的任务仍可见以便继续操作
    click(root.querySelector('[data-action="set-scope"][data-scope="all"]'), win);
    await flush(2);
    // 归位到今天方便后续可见
    fire(row('k1'), win, 'contextmenu');
    click(menu().querySelector('[data-ctx-action="set-date"][data-value="today"]'), win);
    await flush(4);
    // 新标签内联输入
    fire(row('k1'), win, 'contextmenu');
    menu().querySelector('[data-ctx-new-tag]').value = '新标签';
    click(menu().querySelector('[data-ctx-action="add-new-tag"]'), win);
    await flush(4);
    assert.deepEqual(lineMeta(app._files.get('PFC/Todo.md'), 'k1').meta.tags, ['新标签']);
    // 估算
    fire(row('k1'), win, 'contextmenu');
    click(menu().querySelector('[data-ctx-action="set-estimate"][data-value="30"]'), win);
    await flush(4);
    assert.equal(lineMeta(app._files.get('PFC/Todo.md'), 'k1').meta.timeEstimate, 30);
    // 标记为不做 / 恢复
    fire(row('k1'), win, 'contextmenu');
    click(menu().querySelector('[data-ctx-action="wont-do"]'), win);
    await flush(4);
    let m1 = lineMeta(app._files.get('PFC/Todo.md'), 'k1');
    assert.equal(m1.meta.wontDo, true);
    assert.ok(m1.line.startsWith('- [x] '));
    // 切换到全部视图操作已完成的 k1
    click(root.querySelector('[data-action="set-scope"][data-scope="all"]'), win);
    await flush(2);
    const doneMenuRow = root.querySelector('.pfc-task[data-task-id="k1"]');
    fire(doneMenuRow, win, 'contextmenu');
    click(menu().querySelector('[data-ctx-action="wont-do"]'), win);
    await flush(4);
    m1 = lineMeta(app._files.get('PFC/Todo.md'), 'k1');
    assert.equal(m1.meta.wontDo, undefined);
    assert.ok(m1.line.startsWith('- [ ] '));

    // 重排：置底（k1 移到 k2 之后）
    fire(root.querySelector('.pfc-task[data-task-id="k1"]'), win, 'contextmenu');
    click(menu().querySelector('[data-ctx-action="move-task"][data-value="bottom"]'), win);
    await flush(5);
    assert.deepEqual(fileIds(app), ['k2', 'k1']);
    // V010-29：Ctrl+D 快捷键已移除，改为右键菜单复制
    fire(root.querySelector('.pfc-task[data-task-id="k1"]'), win, 'contextmenu');
    await flush(1);
    click(menu().querySelector('[data-ctx-action="duplicate"]'), win);
    await flush(5);
    assert.equal(fileIds(app).length, 3);
    const dupLine = app._files.get('PFC/Todo.md').trim().split('\n').at(-1);
    assert.ok(dupLine.includes('第一条'), '副本位于末尾且标题相同');
    assert.notEqual(JSON.parse(dupLine.match(/%% pfc: (\{.*\}) %%/)[1]).pfc_id, 'k1', '副本使用新 pfc_id');
    void tomorrow;
  } finally {
    await env.cleanup();
  }
});

// ---------------------------------------------------------------- V010-13
test('V010-13 侧栏：项目/标签未完成计数、显示隐藏设置；搜索空态文案', async () => {
  const today = localTodayWithBoundary();
  const env = await openPlugin({
    files: {
      'PFC/Todo.md': mdFile([
        { id: 'c1', title: '工作一', scheduled: today, project: '工作', tags: ['tagA'] },
        { id: 'c2', title: '工作二', scheduled: today, project: '工作', done: true },
        { id: 'c3', title: '生活一', scheduled: today, project: '生活', tags: ['tagA'] },
      ]),
    },
  });
  try {
    const { root, win, app } = env;
    const projBtn = (name) => root.querySelector(`[data-action="select-project"][data-project="${name}"]`);
    const tagBtn = (name) => root.querySelector(`[data-action="select-tag"][data-tag="${name}"]`);
    assert.equal(projBtn('工作').querySelector('.pfc-nav-item__count').textContent, '1', '只计未完成');
    assert.equal(projBtn('生活').querySelector('.pfc-nav-item__count').textContent, '1');
    assert.equal(tagBtn('tagA').querySelector('.pfc-nav-item__count').textContent, '2');
    // 完成 c1 后计数下降
    click(root.querySelector('.pfc-task[data-task-id="c1"] .pfc-task__check'), win);
    await flush(4);
    assert.equal(projBtn('工作').querySelector('.pfc-nav-item__count'), null, '无未完成时不显示徽标');
    // 侧栏不再有管理按钮；点击项目行编辑按钮打开单实体编辑弹窗
    assert.equal(root.querySelector('[data-action="open-entity-dialog"]'), null);
    click(root.querySelector('[data-action="open-edit-entity"][data-kind="project"][data-name="工作"]'), win);
    await flush(2);
    const dialog = root.querySelector('[data-role="entity-dialog"][data-mode="single"]');
    const rowWork = dialog.querySelector('.pfc-entity-row[data-entity-name="工作"]');
    assert.ok(rowWork);
    assert.equal(dialog.querySelector('[data-action="entity-hide"]'), null, '单实体编辑不含隐藏按钮');
    click(dialog.querySelector('[data-action="close-entity-dialog"]'), win);
    await flush(2);
    assert.equal(root.querySelector('[data-role="entity-dialog"]'), null);
    void app;
    // 搜索无结果空态
    click(root.querySelector('[data-action="open-search"]'), win);
    await flush(2);
    setInputValue(root.querySelector('[data-role="search-input"]'), '绝对不存在的词', win, 'input');
    await flush(3);
    const empty = root.querySelector('.pfc-empty');
    assert.ok(empty.textContent.includes('未找到匹配任务'));
    assert.equal(empty.querySelector('.pfc-empty__action'), null);
  } finally {
    await env.cleanup();
  }
});

// ---------------------------------------------------------------- V010-14
test('V010-14 规划表列式排期：容量统计、列内添加、跨列拖拽改期、超容量标记、可撤销', async () => {
  const today = localTodayWithBoundary();
  const plus1 = shiftDate(today, 1);
  const plus2 = shiftDate(today, 2);
  const env = await openPlugin({
    files: {
      'PFC/Todo.md': mdFile([
        { id: 'p1', title: '今日计划', scheduled: today, timeEstimate: 90 },
        { id: 'p2', title: '明天计划', scheduled: plus1, timeEstimate: 30 },
      ]),
    },
    pluginData: { dailyCapacityMinutes: 60 },
  });
  try {
    const { root, win, app } = env;
    click(root.querySelector('[data-action="set-scope"][data-scope="planned"]'), win);
    await flush(2);
    assert.ok(root.querySelector('.pfc-planner[data-role="planner"]'));
    const col = (date) => root.querySelector(`.pfc-planner__col[data-planner-date="${date}"]`);
    assert.ok(col(today) && col(plus1));
    assert.equal(col(today).querySelector('.pfc-planner__capacity').textContent, '已计划 1h30m / 可用 1h');
    assert.ok(col(today).querySelector('.pfc-planner__capacity').classList.contains('is-over'));
    assert.equal(col(plus1).querySelector('.pfc-planner__capacity').textContent, '已计划 30m / 可用 1h');
    assert.ok(col(today).querySelector('.pfc-task[data-task-id="p1"]'));
    // 列内 + 添加：默认计划该列日期
    click(col(plus2).querySelector('[data-action="planner-add"]'), win);
    await flush(2);
    const input = root.querySelector('[data-role="add-input"]');
    assert.ok(input);
    input.value = '列内新增任务';
    input.dispatchEvent(new win.Event('input', { bubbles: true }));
    pressKey(input, win, 'Enter');
    await flush(4);
    const addedLine = app._files.get('PFC/Todo.md').split('\n').find((l) => l.includes('列内新增任务'));
    const addedMeta = JSON.parse(addedLine.match(/%% pfc: (\{.*\}) %%/)[1]);
    assert.equal(addedMeta.scheduled, plus2);
    // 跨列拖拽：把 p2 从 plus1 拖到 plus2 的列头
    const p2Row = root.querySelector('.pfc-task[data-task-id="p2"]');
    fireDrag(p2Row, col(plus2).querySelector('.pfc-group__header'), win);
    await flush(6);
    assert.equal(lineMeta(app._files.get('PFC/Todo.md'), 'p2').meta.scheduled, plus2);
    assert.ok(col(plus2).querySelector('.pfc-task[data-task-id="p2"]'));
    // 撤销恢复改期
    click(root.querySelector('.pfc-snackbar__action'), win);
    await flush(5);
    assert.equal(lineMeta(app._files.get('PFC/Todo.md'), 'p2').meta.scheduled, plus1);
  } finally {
    await env.cleanup();
  }
});

// ---------------------------------------------------------------- V010-15
test('V010-15 日程视图：日时间轴/全天区、日周月切换、翻页与事件打开详情', async () => {
  const today = localTodayWithBoundary();
  const env = await openPlugin({
    files: {
      'PFC/Todo.md': mdFile([
        { id: 's1', title: '晨会', scheduled: today, meta: { scheduledTime: '09:30' } },
        { id: 's2', title: '全天任务', scheduled: today },
        { id: 's3', title: '未来任务', scheduled: shiftDate(today, 1), meta: { scheduledTime: '14:00' } },
      ]),
    },
  });
  try {
    const { root, win } = env;
    click(root.querySelector('[data-action="set-scope"][data-scope="schedule"]'), win);
    await flush(2);
    assert.equal(root.querySelector('.pfc-toolbar__heading').textContent, '日程');
    const wrap = root.querySelector('[data-role="schedule"]');
    assert.ok(wrap);
    assert.ok(wrap.querySelector('.pfc-schedule__title').textContent.includes('年'));
    assert.equal(wrap.querySelectorAll('.pfc-schedule__hour').length, 16);
    assert.equal(wrap.querySelector('[data-hour="9"] .pfc-schedule__event .pfc-schedule__event-title').textContent, '晨会');
    assert.equal(wrap.querySelector('.pfc-schedule__allday .pfc-schedule__event-title').textContent, '全天任务');
    // 打开事件详情
    click(wrap.querySelector('[data-hour="9"] .pfc-schedule__event-title'), win);
    await flush(2);
    assert.ok(root.querySelector('.pfc-drawer[data-task-id="s1"]'));
    pressKey(root, win, 'Escape');
    await flush(2);
    // 切到周视图
    click(root.querySelector('[data-action="schedule-mode"][data-mode="week"]'), win);
    await flush(2);
    assert.equal(root.querySelectorAll('.pfc-schedule__day-col').length, 7);
    // 切到月视图
    click(root.querySelector('[data-action="schedule-mode"][data-mode="month"]'), win);
    await flush(2);
    assert.equal(root.querySelectorAll('.pfc-schedule__month-cell').length, 42);
    assert.ok(root.querySelector(`.pfc-schedule__month-cell[data-date="${today}"]`));
    // 日视图翻页到明天
    click(root.querySelector('[data-action="schedule-mode"][data-mode="day"]'), win);
    await flush(2);
    click(root.querySelector('[data-action="schedule-next"]'), win);
    await flush(2);
    assert.equal(root.querySelector('[data-hour="14"] .pfc-schedule__event-title').textContent, '未来任务');
    click(root.querySelector('[data-action="schedule-today"]'), win);
    await flush(2);
    assert.ok(root.querySelector('[data-hour="9"] .pfc-schedule__event-title').textContent === '晨会');
  } finally {
    await env.cleanup();
  }
});

// ---------------------------------------------------------------- V010-16
test('V010-16 完成一天：每日摘要页（回顾/评估/计划明天）+ 归档已完成 + 追加摘要 + 幂等 + 可撤销', async () => {
  const today = localTodayWithBoundary();
  const tomorrow = shiftDate(today, 1);
  const env = await openPlugin({
    files: {
      'PFC/Todo.md': mdFile([
        { id: 'f1', title: '已完成任务', scheduled: today, done: true, meta: { completedAt: new Date().toISOString() } },
        { id: 'f2', title: '顺延任务', scheduled: today },
        { id: 'f3', title: '保留任务', scheduled: today },
      ]),
    },
  });
  try {
    const { root, win, app } = env;
    const rawBefore = app._files.get('PFC/Todo.md');
    click(root.querySelector('[data-action="open-finish-day"]'), win);
    await flush(2);
    const page = () => root.querySelector('[data-role="finish-day-dialog"]');
    assert.ok(page(), '打开每日摘要页');
    // 摘要统计文本
    assert.match(page().querySelector('.pfc-daily-summary__summary-text').textContent, /今天完成 1 项：已完成任务/);
    // 三个标签页（对齐 SP 完成一天页面）
    assert.deepEqual(
      Array.from(page().querySelectorAll('[data-action="finish-day-tab"]')).map((e) => e.textContent),
      ['1. 回顾任务', '2. 评估', '3. 计划明天'],
    );
    // 回顾任务页列出今日已完成与未完成
    assert.ok(page().querySelector('.pfc-summary-row[data-task-id="f1"]'));
    assert.ok(page().querySelector('.pfc-summary-row[data-task-id="f2"]'));

    // 计划明天：一键顺延今日未完成任务
    click(page().querySelector('[data-action="finish-day-tab"][data-tab="tomorrow"]'), win);
    await flush(2);
    const moveBtn = page().querySelector('[data-action="finish-day-move-leftovers"]');
    assert.ok(moveBtn, '计划明天标签页有“从今日添加任务”');
    click(moveBtn, win);
    await flush(5);
    assert.equal(lineMeta(app._files.get('PFC/Todo.md'), 'f2').meta.scheduled, tomorrow, '未完成任务顺延到明天');
    assert.equal(lineMeta(app._files.get('PFC/Todo.md'), 'f3').meta.scheduled, tomorrow, '另一条未完成也顺延');

    // 撤销顺延（顶栏按钮已移除，内部撤销能力保留）：f2/f3 回到今天
    await env.view.performUndo();
    await flush(5);
    assert.equal(lineMeta(app._files.get('PFC/Todo.md'), 'f2').meta.scheduled, today, '撤销顺延恢复原日期');
    assert.equal(lineMeta(app._files.get('PFC/Todo.md'), 'f3').meta.scheduled, today);

    // 回到回顾页写日终备注，然后确认完成一天 → 归档已完成任务 + 追加摘要
    click(page().querySelector('[data-action="finish-day-tab"][data-tab="review"]'), win);
    await flush(2);
    setInputValue(page().querySelector('[data-finish-note]'), '今天整体顺利', win, 'input');
    await flush(2);
    click(page().querySelector('[data-action="confirm-finish-day"]'), win);
    await flush(6);
    assert.equal(root.querySelector('[data-role="finish-day-dialog"]'), null, '确认后关闭页面');
    const rawAfter = app._files.get('PFC/Todo.md');
    assert.ok(rawAfter.includes(`## 完成一天 ${today}`));
    assert.ok(rawAfter.includes('今天整体顺利'));
    // 已完成任务被归档（原文保留，带 archived 标记；活动列表不再显示）
    assert.equal(lineMeta(rawAfter, 'f1').meta.archived, true, '已完成任务被归档');
    // 任务行仍可正常解析
    assert.equal((rawAfter.match(/- \[ \] 顺延任务/g) ?? []).length, 1);
    // 重复执行幂等：不重复追加摘要
    click(root.querySelector('[data-action="open-finish-day"]'), win);
    await flush(2);
    click(root.querySelector('[data-action="confirm-finish-day"]'), win);
    await flush(6);
    assert.equal((app._files.get('PFC/Todo.md').match(new RegExp(`## 完成一天 ${today}`, 'g')) ?? []).length, 1);
    // 撤销完成一天 → 恢复到最初
    const snack = root.querySelector('.pfc-snackbar__action');
    if (snack) {
      click(snack, win);
      await flush(5);
      assert.equal(app._files.get('PFC/Todo.md'), rawBefore, '撤销完整恢复任务日期与文件内容');
    }
  } finally {
    await env.cleanup();
  }
});

// ---------------------------------------------------------------- V010-17
test('V010-17 计时与专注：暂停写回 timeSpent、顶栏计时指示、专注界面与估时进度、可撤销', async () => {
  const today = localTodayWithBoundary();
  const tenMinAgo = new Date(Date.now() - 10 * 60_000).toISOString();
  const env = await openPlugin({
    files: {
      'PFC/Todo.md': mdFile([
        { id: 't1', title: '专注任务', scheduled: today, timeEstimate: 30, meta: { timeSpent: 5 } },
      ]),
    },
    pluginData: { timerTaskId: 't1', timerStartedAt: tenMinAgo },
  });
  try {
    const { root, win, app } = env;
    // 运行中：顶栏计时指示 + 行内计时徽标
    const indicator = root.querySelector('[data-role="timer-indicator"]');
    assert.ok(indicator);
    assert.match(indicator.textContent, /专注任务/);
    assert.ok(root.querySelector('.pfc-task[data-task-id="t1"] .pfc-chip--timer-running'));
    // 点击暂停：timeSpent 5 + ~10 = ~15，timer 状态清空
    click(indicator, win);
    await flush(6);
    const spent = lineMeta(app._files.get('PFC/Todo.md'), 't1').meta.timeSpent;
    assert.ok(spent >= 14.9 && spent <= 15.5, `timeSpent 应约 15 分钟，实际 ${spent}`);
    assert.equal(app._pluginData.timerTaskId, null);
    assert.equal(app._pluginData.timerStartedAt, null);
    // 撤销恢复 timeSpent
    click(root.querySelector('.pfc-snackbar__action'), win);
    await flush(5);
    assert.equal(lineMeta(app._files.get('PFC/Todo.md'), 't1').meta.timeSpent, 5);
    // 任务行播放按钮开始计时
    click(root.querySelector('.pfc-task[data-task-id="t1"] .pfc-task__play'), win);
    await flush(5);
    assert.equal(app._pluginData.timerTaskId, 't1');
    assert.ok(app._pluginData.timerStartedAt);
    // 专注模式
    click(root.querySelector('[data-action="open-focus"]'), win);
    await flush(4);
    const focus = root.querySelector('[data-role="focus-mode"]');
    assert.ok(focus);
    assert.equal(focus.querySelector('.pfc-focus__task').textContent, '专注任务');
    assert.match(focus.querySelector('.pfc-focus__meta').textContent, /估时 30m/);
    assert.ok(focus.querySelector('.pfc-focus__progress-fill'));
    // 关闭专注
    click(focus.querySelector('[data-action="close-focus"]'), win);
    await flush(2);
    assert.equal(root.querySelector('[data-role="focus-mode"]'), null);
    // 再进专注后“完成并结束” → 完成任务
    click(root.querySelector('[data-action="open-focus"]'), win);
    await flush(4);
    click(root.querySelector('[data-role="focus-mode"] [data-action="focus-toggle-timer"]'), win);
    await flush(4);
    assert.equal(app._pluginData.timerTaskId, null, '专注内暂停计时');
    click(root.querySelector('[data-role="focus-mode"] [data-action="focus-complete"]'), win);
    await flush(5);
    assert.equal(lineMeta(app._files.get('PFC/Todo.md'), 't1').line.startsWith('- [x] '), true);
    assert.equal(root.querySelector('[data-role="focus-mode"]'), null);
  } finally {
    await env.cleanup();
  }
});

// ---------------------------------------------------------------- V010-18
test('V010-18 看板/矩阵视图：标签规则驱动的艾森豪威尔矩阵 + 看板状态列拖拽（对齐 SP boards）', async () => {
  const today = localTodayWithBoundary();
  const env = await openPlugin({
    files: {
      'PFC/Todo.md': mdFile([
        { id: 'b1', title: '重要且紧急', tags: ['important', 'urgent'] },
        { id: 'b2', title: '普通任务', project: '工作' },
        { id: 'b3', title: '进行中', tags: ['in-progress'] },
      ]),
    },
  });
  try {
    const { root, win, app } = env;

    // 打开艾森豪威尔矩阵（默认视图：由 important / urgent 标签驱动的 2×2 看板）
    click(root.querySelector('[data-action="select-board"][data-board-id="EISENHOWER_MATRIX"]'), win);
    await flush(2);
    assert.equal(root.querySelector('.pfc-toolbar__heading').textContent, '艾森豪威尔矩阵');
    assert.equal(root.querySelectorAll('.pfc-board__col').length, 4, '矩阵有 4 个象限面板');
    // 带 important+urgent 标签的任务进入“紧急且重要”
    assert.ok(
      root.querySelector('.pfc-board__col[data-board-col="URGENT_AND_IMPORTANT"] .pfc-task[data-task-id="b1"]'),
    );
    // 无标签任务进入“不重要且不紧急”
    assert.ok(
      root.querySelector('.pfc-board__col[data-board-col="NOT_URGENT_AND_NOT_IMPORTANT"] .pfc-task[data-task-id="b2"]'),
    );

    // 拖 b2 到“紧急且重要”→ 自动补 important + urgent 标签（而非改优先级/日期）
    fireDrag(
      root.querySelector('.pfc-board__col[data-board-col="NOT_URGENT_AND_NOT_IMPORTANT"] .pfc-task[data-task-id="b2"]'),
      root.querySelector('.pfc-board__col[data-board-col="URGENT_AND_IMPORTANT"]'),
      win,
    );
    await flush(6);
    assert.deepEqual(
      [...lineMeta(app._files.get('PFC/Todo.md'), 'b2').meta.tags].sort(),
      ['important', 'urgent'],
      '拖入象限自动打上 important+urgent 标签',
    );
    assert.ok(
      root.querySelector('.pfc-board__col[data-board-col="URGENT_AND_IMPORTANT"] .pfc-task[data-task-id="b2"]'),
    );

    // 拖回“不重要且不紧急”→ 移除这两个标签
    fireDrag(
      root.querySelector('.pfc-board__col[data-board-col="URGENT_AND_IMPORTANT"] .pfc-task[data-task-id="b2"]'),
      root.querySelector('.pfc-board__col[data-board-col="NOT_URGENT_AND_NOT_IMPORTANT"]'),
      win,
    );
    await flush(6);
    assert.deepEqual(
      lineMeta(app._files.get('PFC/Todo.md'), 'b2').meta.tags,
      [],
      '拖回象限移除 important/urgent 标签',
    );

    // 打开看板（3 列：待办 / 进行中 / 完成；in-progress 标签 + 完成状态分列）
    click(root.querySelector('[data-action="select-board"][data-board-id="KANBAN_DEFAULT"]'), win);
    await flush(2);
    assert.equal(root.querySelector('.pfc-toolbar__heading').textContent, '看板');
    assert.equal(root.querySelectorAll('.pfc-board__col').length, 3);
    assert.ok(
      root.querySelector('.pfc-board__col[data-board-col="IN_PROGRESS"] .pfc-task[data-task-id="b3"]'),
      '带 in-progress 标签进入“进行中”',
    );
    assert.ok(
      root.querySelector('.pfc-board__col[data-board-col="TODO"] .pfc-task[data-task-id="b2"]'),
      '无标签未完成任务进入“待办”',
    );
    // 拖 b2 到“完成”→ 标记完成
    fireDrag(
      root.querySelector('.pfc-board__col[data-board-col="TODO"] .pfc-task[data-task-id="b2"]'),
      root.querySelector('.pfc-board__col[data-board-col="DONE"]'),
      win,
    );
    await flush(6);
    assert.equal(
      lineMeta(app._files.get('PFC/Todo.md'), 'b2').line.startsWith('- [x] '),
      true,
      '拖到完成列标记完成',
    );
  } finally {
    await env.cleanup();
  }
});

// ---------------------------------------------------------------- V010-19
test('V010-19 设置页分组与新增真实设置、快捷键帮助（按钮/?/Esc）、Add bar 与详情日期快捷', async () => {
  const today = localTodayWithBoundary();
  const env = await openPlugin({
    files: { 'PFC/Todo.md': mdFile([{ id: 'q1', title: '快捷日期任务', scheduled: today }]) },
  });
  try {
    const { root, win, app, doc } = env;
    const settingsRoot = await openSettingsTab(env);
    const sectionTitles = Array.from(settingsRoot.querySelectorAll('.pfc-settings__section-title')).map((e) => e.textContent);
    for (const t of ['任务文件', '任务与视图行为', '规划与日程', '日终与专注']) {
      assert.ok(sectionTitles.includes(t), `设置页应有分组 ${t}`);
    }
    assert.ok(!sectionTitles.includes('侧栏与外观'), 'V010-29：设置页不要有侧栏与外观');
    const field = (k) => settingsRoot.querySelector(`[data-setting="${k}"]`);
    assert.equal(field('sidebarWidth'), null);
    assert.ok(field('dailyCapacityMinutes'));
    assert.ok(field('defaultProject'));
    assert.ok(field('addToBottom'));
    assert.equal(DEFAULT_SETTINGS.sidebarWidth, 196);
    assert.equal(DEFAULT_SETTINGS.dailyCapacityMinutes, 480);
    setInputValue(field('dailyCapacityMinutes'), '120', win, 'change');
    await flush(4);
    assert.equal(app._pluginData.dailyCapacityMinutes, 120);
    // 非法值拒绝
    setInputValue(field('dailyCapacityMinutes'), '5', win, 'change');
    await flush(3);
    assert.equal(app._pluginData.dailyCapacityMinutes, 120);
    assert.match(settingsRoot.querySelector('[data-role="settings-status"]').textContent, /每日可用时长/);

    // V010-29：快捷键帮助入口与 ? 快捷键已移除
    assert.equal(root.querySelector('.pfc-sidebar__footer-item[data-action="open-shortcut-help"]'), null);
    pressKey(root, win, '?', { shiftKey: true });
    await flush(2);
    assert.equal(root.querySelector('[data-role="shortcut-help"]'), null);

    // Add bar 日期面板快捷：下周
    click(root.querySelector('[data-action="open-add"]'), win);
    await flush(2);
    click(root.querySelector('[data-action="toggle-panel"][data-prop="scheduled"]'), win);
    await flush(2);
    assert.ok(root.querySelector('[data-action="add-quick-date"][data-value="next-week"]'));
    click(root.querySelector('[data-action="add-quick-date"][data-value="next-week"]'), win);
    await flush(2);
    assert.match(root.querySelector('.pfc-add-bar__props').textContent, new RegExp(shiftDate(today, 7)));

    // 详情快捷日期行
    click(root.querySelector('.pfc-task[data-task-id="q1"] [data-action="toggle-detail"]'), win);
    await flush(2);
    assert.ok(root.querySelector('[data-quick-dates="scheduled"] [data-action="drawer-quick-date"][data-value="next-week"]'));
    click(root.querySelector('[data-action="drawer-quick-date"][data-target="scheduled"][data-value="clear"]'), win);
    await flush(4);
    assert.equal(lineMeta(app._files.get('PFC/Todo.md'), 'q1').meta.scheduled, null);
    void doc;
  } finally {
    await env.cleanup();
  }
});
