import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  click,
  dblclick,
  flush,
  localTodayWithBoundary,
  openPlugin,
  pressKey,
  setInputValue,
  shiftDate,
} from './helpers/plugin-harness.mjs';

function mdLine(o) {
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
  };
  const indent = o.parent ? '  ' : '';
  const body = [
    o.title,
    ...(o.tags ?? []).map((t) => `#${t}`),
    o.scheduled ? `⏳ ${o.scheduled}` : '',
    o.due ? `📅 ${o.due}` : '',
  ]
    .filter(Boolean)
    .join(' ');
  return `${indent}- [${o.done ? 'x' : ' '}] ${body} %% pfc: ${JSON.stringify(meta)} %%`;
}

function mdFile(rows) {
  return rows.map(mdLine).join('\n') + '\n';
}

function lineMeta(file, id) {
  const line = file
    .split('\n')
    .find((l) => l.includes(`"pfc_id":"${id}"`));
  if (!line) throw new Error(`找不到任务行 ${id}`);
  return { line, meta: JSON.parse(line.match(/%% pfc: (\{.*\}) %%/)[1]) };
}

function topRowTitles(root) {
  return Array.from(root.querySelectorAll('.pfc-task[data-depth="0"] .pfc-task__title')).map(
    (el) => el.textContent,
  );
}

function subtaskTitles(root, parentId) {
  return Array.from(
    root.querySelectorAll(`.pfc-subtasks[data-parent-id="${parentId}"] .pfc-task .pfc-task__title`),
  ).map((el) => el.textContent);
}

function field(root, name) {
  return root.querySelector(`[data-drawer-field="${name}"]`);
}

test('详情侧栏：字段编辑写回、空标题校验、子任务增删/完成不联动父、折叠展开、行内编辑与单击延迟打开', async () => {
  const today = localTodayWithBoundary();
  const tomorrow = shiftDate(today, 1);
  const due = shiftDate(today, 2);
  const rows = [
    { id: 'p1', title: '项目计划', scheduled: today, project: '工作', tags: ['a'], priority: 'low' },
    { id: 't2', title: '第二任务', scheduled: today },
  ];
  const env = await openPlugin({
    files: { 'PFC/Todo.md': mdFile(rows) },
    pluginData: {
      defaultTagsSeeded: true,
      tagEntities: [
        { name: 'a', color: 'blue', category: 'domain' },
        { name: 'x', color: 'green', category: 'topic' },
        { name: 'y', color: 'orange', category: 'topic' },
      ],
    },
  });
  try {
    const { root, win, doc, app } = env;

    // 单击任务行仅选中，不弹出详情；点击行尾详情按钮才打开详情侧栏
    click(root.querySelector('.pfc-task[data-task-id="p1"] .pfc-task__main'), win);
    assert.equal(root.querySelector('.pfc-drawer'), null, '点击任务不应自动弹出详情');
    click(root.querySelector('.pfc-task[data-task-id="p1"] [data-action="toggle-detail"]'), win);
    let drawer = root.querySelector('.pfc-drawer[data-task-id="p1"]');
    assert.ok(drawer, '点击行尾详情按钮应打开详情抽屉');
    assert.ok(root.querySelector('.pfc-drawer-backdrop'));
    assert.equal(field(root, 'title').value, '项目计划');
    assert.equal(field(root, 'project').value, '工作');
    assert.equal(field(root, 'priority').value, 'low');
    assert.equal(field(root, 'scheduled').value, today);
    assert.ok(root.querySelector('.pfc-drawer .pfc-tag-chip')?.textContent.includes('#a'), '抽屉标签以 chip 显示');

    // 切到「全部」视图，确保修改计划日期到明天后任务行仍可见（用于断言 chips）
    click(root.querySelector('[data-action="set-scope"][data-scope="all"]'), win);
    assert.ok(root.querySelector('.pfc-drawer[data-task-id="p1"]'), '切换视图后详情仍打开');

    // 字段编辑写回
    setInputValue(field(root, 'title'), '项目计划改', win, 'change');
    await flush(3);
    assert.ok(lineMeta(app._files.get('PFC/Todo.md'), 'p1').line.includes('项目计划改'));
    assert.ok(root.querySelector('.pfc-drawer[data-task-id="p1"]'), '变更后抽屉保持打开');

    setInputValue(field(root, 'project'), '生活', win, 'change');
    await flush(3);
    setInputValue(field(root, 'priority'), 'high', win, 'change');
    await flush(3);
    setInputValue(field(root, 'scheduled'), tomorrow, win, 'change');
    await flush(3);
    setInputValue(field(root, 'due'), due, win, 'change');
    await flush(3);
    click(root.querySelector('.pfc-drawer [data-action="open-drawer-tag-picker"]'), win);
    await flush(2);
    assert.ok(root.querySelector('[data-role="drawer-tag-picker"]'), '点击标签按钮打开选择标签弹窗');
    click(root.querySelector('[data-role="drawer-tag-picker"] [data-action="toggle-drawer-tag"][data-tag="x"]'), win);
    await flush(3);
    click(root.querySelector('[data-role="drawer-tag-picker"] [data-action="toggle-drawer-tag"][data-tag="y"]'), win);
    await flush(3);
    click(root.querySelector('[data-role="drawer-tag-picker"] .pfc-tag-picker__footer [data-action="close-drawer-tag-picker"]'), win);
    await flush(2);

    let p1 = lineMeta(app._files.get('PFC/Todo.md'), 'p1');
    assert.equal(p1.meta.project, '生活');
    assert.equal(p1.meta.priority, 'high');
    assert.equal(p1.meta.scheduled, tomorrow);
    assert.equal(p1.meta.due, due);
    assert.deepEqual(p1.meta.tags, ['a', 'x', 'y']);

    // 行内反映 chips（详情打开时底层列表仍更新）
    const p1Row = root.querySelector('.pfc-task[data-task-id="p1"]');
    assert.equal(p1Row.querySelector('.pfc-chip--project').textContent, '生活');
    assert.equal(p1Row.querySelector('.pfc-chip--priority-high').textContent, '高');
    assert.equal(p1Row.querySelector('.pfc-chip--scheduled').textContent, tomorrow);
    assert.equal(p1Row.querySelector('.pfc-chip--due').textContent, due);
    assert.equal(p1Row.querySelector('.pfc-chip--scheduled .pfc-chip__ico [data-icon]').dataset.icon, 'calendar-clock');
    assert.equal(p1Row.querySelector('.pfc-chip--due .pfc-chip__ico [data-icon]').dataset.icon, 'calendar-check');

    // 空标题校验：不写盘、显示错误提示、抽屉恢复旧值
    const beforeRaw = app._files.get('PFC/Todo.md');
    setInputValue(field(root, 'title'), '   ', win, 'change');
    await flush(3);
    assert.equal(app._files.get('PFC/Todo.md'), beforeRaw, '非法输入不得改写文件');
    assert.ok(root.querySelector('.pfc-snackbar--error'), '显示错误反馈');
    assert.match(root.querySelector('.pfc-snackbar__message').textContent, /标题/);
    assert.equal(field(root, 'title').value, '项目计划改', '抽屉恢复已保存标题');

    // 抽屉内添加子任务（仅一层）
    let subInput = root.querySelector('[data-drawer-subtask-input]');
    subInput.value = '子任务A';
    subInput.dispatchEvent(new win.Event('input', { bubbles: true }));
    pressKey(subInput, win, 'Enter');
    await flush(4);
    subInput = root.querySelector('[data-drawer-subtask-input]');
    subInput.value = '子任务B';
    subInput.dispatchEvent(new win.Event('input', { bubbles: true }));
    pressKey(subInput, win, 'Enter');
    await flush(4);

    assert.deepEqual(
      Array.from(root.querySelectorAll('.pfc-drawer-subtask__title')).map((e) => e.textContent),
      ['子任务A', '子任务B'],
    );
    let raw = app._files.get('PFC/Todo.md');
    const childLines = raw.split('\n').filter((l) => l.startsWith('  - '));
    assert.equal(childLines.length, 2);
    const childAId = JSON.parse(childLines[0].match(/%% pfc: (\{.*\}) %%/)[1]).pfc_id;
    const childBId = JSON.parse(childLines[1].match(/%% pfc: (\{.*\}) %%/)[1]).pfc_id;
    assert.equal(JSON.parse(childLines[0].match(/%% pfc: (\{.*\}) %%/)[1]).parent, 'p1');
    assert.deepEqual(subtaskTitles(root, 'p1'), ['子任务A', '子任务B'], '子任务随父任务缩进显示');
    assert.ok(root.querySelector('.pfc-task[data-task-id="p1"] .pfc-task__toggle'), '父任务有折叠按钮');
    assert.equal(root.querySelector(`.pfc-task[data-task-id="${childAId}"]`).dataset.depth, '1');
    assert.equal(root.querySelector(`.pfc-task[data-task-id="${childAId}"] .pfc-task__toggle`), null, '一层子任务无子级');

    // 子任务只支持一层：子任务 drawer 不显示添加子任务输入
    // 先在详情抽屉内完成子任务A（父任务不应联动）
    click(root.querySelector('.pfc-drawer__subtasks .pfc-task__check'), win);
    await flush(4);
    raw = app._files.get('PFC/Todo.md');
    assert.equal(lineMeta(raw, childAId).line.startsWith('  - [x] '), true);
    assert.equal(lineMeta(raw, 'p1').line.startsWith('- [ ] '), true, '子任务完成不联动父任务');
    assert.equal(lineMeta(raw, childBId).line.startsWith('  - [ ] '), true);

    // 关闭抽屉
    click(root.querySelector('.pfc-drawer__footer [data-action="close-drawer"]'), win);
    assert.equal(root.querySelector('.pfc-drawer'), null);

    // 切回今天视图前，在「全部」视图把 p1 的计划日期改回今天，以便验证完成移入 Today 的 Done 组
    click(root.querySelector('.pfc-task[data-task-id="p1"] [data-action="toggle-detail"]'), win);
    setInputValue(field(root, 'scheduled'), today, win, 'change');
    await flush(4);
    click(root.querySelector('.pfc-drawer__footer [data-action="close-drawer"]'), win);
    click(root.querySelector('[data-action="set-scope"][data-scope="today"]'), win);
    assert.ok(root.querySelector('.pfc-group[data-group="today"] .pfc-task[data-task-id="p1"]'));

    // 折叠/展开子任务
    click(root.querySelector('.pfc-task[data-task-id="p1"] .pfc-task__toggle'), win);
    assert.equal(root.querySelector('.pfc-subtasks[data-parent-id="p1"]'), null, '折叠后不渲染子任务');
    assert.equal(
      root.querySelector('.pfc-task[data-task-id="p1"] .pfc-task__toggle').getAttribute('aria-expanded'),
      'false',
    );
    click(root.querySelector('.pfc-task[data-task-id="p1"] .pfc-task__toggle'), win);
    assert.deepEqual(subtaskTitles(root, 'p1'), ['子任务A', '子任务B']);

    // 完成父任务：移入 Done 组，子任务完成状态不被联动
    click(root.querySelector('.pfc-task[data-task-id="p1"] .pfc-task__check'), win);
    await flush(4);
    raw = app._files.get('PFC/Todo.md');
    assert.equal(lineMeta(raw, 'p1').line.startsWith('- [x] '), true);
    assert.notEqual(lineMeta(raw, 'p1').meta.completedAt, null);
    assert.equal(lineMeta(raw, childBId).line.startsWith('  - [ ] '), true, '完成父任务不自动完成未完成子任务');
    assert.equal(root.querySelector('.pfc-group[data-group="done"] .pfc-group__count').textContent, '1');
    assert.equal(root.querySelector('.pfc-group[data-group="today"] [data-task-id="p1"]'), null, '父任务移出 Today 组');
    // 展开 Done 能看到已完成父任务及嵌套子任务（子任务B仍未完成）
    click(root.querySelector('.pfc-group[data-group="done"] .pfc-group__header'), win);
    assert.ok(root.querySelector('.pfc-group[data-group="done"] .pfc-task[data-task-id="p1"]'));
    const childBRowDone = root.querySelector(`.pfc-task[data-task-id="${childBId}"]`);
    assert.equal(childBRowDone.classList.contains('is-done'), false);
    // 取消完成回到 Today 原位
    click(root.querySelector('.pfc-task[data-task-id="p1"] .pfc-task__check'), win);
    await flush(4);
    assert.ok(root.querySelector('.pfc-group[data-group="today"] .pfc-task[data-task-id="p1"]'));
    assert.equal(lineMeta(app._files.get('PFC/Todo.md'), 'p1').meta.completedAt, null, '取消完成清空 completedAt');

    // 行内编辑：双击标题 → Enter 保存
    const t2Title = root.querySelector('.pfc-task[data-task-id="t2"] .pfc-task__title');
    dblclick(t2Title, win);
    let inline = root.querySelector('[data-inline-edit]');
    assert.ok(inline, '双击标题进入行内编辑');
    assert.equal(inline.value, '第二任务');
    inline.value = '第二任务改';
    inline.dispatchEvent(new win.Event('input', { bubbles: true }));
    pressKey(inline, win, 'Enter');
    await flush(4);
    assert.ok(lineMeta(app._files.get('PFC/Todo.md'), 't2').line.includes('第二任务改'));
    assert.equal(root.querySelector('.pfc-task[data-task-id="t2"] .pfc-task__title').textContent, '第二任务改');

    // 行内编辑：Esc 取消不保存
    dblclick(root.querySelector('.pfc-task[data-task-id="t2"] .pfc-task__title'), win);
    inline = root.querySelector('[data-inline-edit]');
    inline.value = '不应保存';
    inline.dispatchEvent(new win.Event('input', { bubbles: true }));
    pressKey(inline, win, 'Escape');
    await flush(2);
    assert.equal(root.querySelector('.pfc-task[data-task-id="t2"] .pfc-task__title').textContent, '第二任务改');
    assert.ok(!app._files.get('PFC/Todo.md').includes('不应保存'));

    // 单击标题不再打开详情；Esc 关闭详情；点击行尾详情按钮打开
    click(root.querySelector('.pfc-task[data-task-id="t2"] .pfc-task__title'), win);
    await new Promise((r) => setTimeout(r, 280));
    await flush(2);
    assert.equal(root.querySelector('.pfc-drawer'), null, '单击标题不弹出详情');
    click(root.querySelector('.pfc-task[data-task-id="t2"] [data-action="toggle-detail"]'), win);
    await flush(2);
    assert.ok(root.querySelector('.pfc-drawer[data-task-id="t2"]'), '点击行尾详情按钮打开详情');
    pressKey(root, win, 'Escape');
    assert.equal(root.querySelector('.pfc-drawer'), null);
    // 点击遮罩关闭
    click(root.querySelector('.pfc-task[data-task-id="t2"] [data-action="toggle-detail"]'), win);
    await flush(2);
    assert.ok(root.querySelector('.pfc-drawer'));
    click(root.querySelector('.pfc-drawer-backdrop'), win);
    assert.equal(root.querySelector('.pfc-drawer'), null);
    void doc;
  } finally {
    await env.cleanup();
  }
});

test('删除确认设置、Snackbar 撤销完整恢复（父+子/元数据/原顺序）、子任务原位恢复', async () => {
  const today = localTodayWithBoundary();
  const rows = [
    { id: 'p1', title: '项目计划', scheduled: today, project: '工作', tags: ['a'], priority: 'high' },
    { id: 'c1', title: '子任务1', scheduled: today, parent: 'p1' },
    { id: 'c2', title: '子任务2', scheduled: today, parent: 'p1' },
    { id: 't2', title: '第二任务', scheduled: today },
  ];
  const file = mdFile(rows);

  // confirmDelete = true：先确认再删除
  const env = await openPlugin({ files: { 'PFC/Todo.md': file }, pluginData: { confirmDelete: true } });
  try {
    const { root, win, app } = env;
    click(root.querySelector('.pfc-task[data-task-id="p1"] [data-action="toggle-detail"]'), win);
    click(root.querySelector('.pfc-drawer__footer [data-action="request-delete"]'), win);
    let modal = root.querySelector('.pfc-modal');
    assert.ok(modal, '开启删除前确认时显示确认弹窗');
    assert.match(modal.querySelector('.pfc-modal__desc').textContent, /子任务/);
    assert.match(modal.querySelector('.pfc-modal__desc').textContent, /2 个子任务/);
    click(modal.querySelector('.pfc-modal__actions [data-action="cancel-delete"]'), win);
    assert.equal(root.querySelector('.pfc-modal'), null, '取消后关闭弹窗');
    assert.equal(app._files.get('PFC/Todo.md'), file, '取消不删数据');

    // 再次删除并确认
    click(root.querySelector('.pfc-drawer__footer [data-action="request-delete"]'), win);
    click(root.querySelector('.pfc-modal [data-action="confirm-delete"]'), win);
    await flush(4);
    assert.deepEqual(topRowTitles(root), ['第二任务'], '父任务连同子任务一起删除');
    assert.equal(app._files.get('PFC/Todo.md').trim().split('\n').length, 1);
    assert.ok(!app._files.get('PFC/Todo.md').includes('pfc_id":"p1"'));
    assert.equal(root.querySelector('.pfc-drawer'), null, '被删任务详情关闭');
    const snackbar = root.querySelector('.pfc-snackbar');
    assert.ok(snackbar, '删除后显示 Snackbar');
    assert.match(snackbar.querySelector('.pfc-snackbar__message').textContent, /已删除「项目计划」/);
    assert.equal(snackbar.querySelector('.pfc-snackbar__action').textContent, '撤销');

    // 点击撤销：任务/子任务/元数据/原顺序完整恢复
    click(snackbar.querySelector('.pfc-snackbar__action'), win);
    await flush(4);
    assert.equal(root.querySelector('.pfc-snackbar'), null, '撤销后 Snackbar 消失');
    assert.deepEqual(topRowTitles(root), ['项目计划', '第二任务']);
    const restored = app._files.get('PFC/Todo.md');
    const restoredLines = restored.trim().split('\n');
    assert.equal(restoredLines.length, 4);
    assert.deepEqual(
      restoredLines.map((l) => JSON.parse(l.match(/%% pfc: (\{.*\}) %%/)[1]).pfc_id),
      ['p1', 'c1', 'c2', 't2'],
      '恢复原文件顺序',
    );
    const p1Line = lineMeta(restored, 'p1');
    assert.equal(p1Line.meta.project, '工作');
    assert.equal(p1Line.meta.priority, 'high');
    assert.deepEqual(p1Line.meta.tags, ['a']);
    const c1Meta = lineMeta(restored, 'c1').meta;
    assert.equal(c1Meta.parent, 'p1');
    assert.equal(restoredLines[1].startsWith('  - [ ] 子任务1'), true);
    assert.equal(c1Meta.scheduled, today);
  } finally {
    await env.cleanup();
  }

  // 默认 confirmDelete=false：直接删除 + 撤销；子任务删除后原位恢复
  const env2 = await openPlugin({ files: { 'PFC/Todo.md': file } });
  try {
    const { root, win, app } = env2;
    // V010-29 已移除快捷键：通过任务右键菜单删除
    root.querySelector('.pfc-task[data-task-id="p1"]').dispatchEvent(new win.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 30, clientY: 30 }));
    await flush(1);
    click(root.querySelector('[data-role="context-menu"] [data-ctx-action="delete"]'), win);
    await flush(4);
    assert.equal(root.querySelector('.pfc-modal'), null, '默认不弹确认');
    assert.deepEqual(topRowTitles(root), ['第二任务']);
    assert.ok(root.querySelector('.pfc-snackbar__action'));
    // 撤销
    click(root.querySelector('.pfc-snackbar__action'), win);
    await flush(4);
    assert.deepEqual(
      app._files.get('PFC/Todo.md').trim().split('\n').map((l) => JSON.parse(l.match(/%% pfc: (\{.*\}) %%/)[1]).pfc_id),
      ['p1', 'c1', 'c2', 't2'],
    );

    // 删除中间子任务并在原位置恢复
    click(root.querySelector('.pfc-task[data-task-id="p1"] [data-action="toggle-detail"]'), win);
    const deleteChildBtn = root.querySelector(
      '.pfc-drawer__subtasks [data-action="request-delete"][data-task-id="c2"]',
    );
    assert.ok(deleteChildBtn, '详情内有删除子任务按钮');
    click(deleteChildBtn, win);
    await flush(4);
    assert.deepEqual(
      app._files.get('PFC/Todo.md').trim().split('\n').map((l) => JSON.parse(l.match(/%% pfc: (\{.*\}) %%/)[1]).pfc_id),
      ['p1', 'c1', 't2'],
    );
    assert.ok(root.querySelector('.pfc-drawer'), '删除子任务后父任务详情仍打开');
    click(root.querySelector('.pfc-snackbar__action'), win);
    await flush(4);
    assert.deepEqual(
      app._files.get('PFC/Todo.md').trim().split('\n').map((l) => JSON.parse(l.match(/%% pfc: (\{.*\}) %%/)[1]).pfc_id),
      ['p1', 'c1', 'c2', 't2'],
      '子任务恢复到原兄弟位置',
    );
  } finally {
    await env2.cleanup();
  }
});

test('SP 快捷键子集：J/K、D、A、Enter、Ctrl+Shift+↑/↓、Backspace、Shift+A、Escape；可关闭', async () => {
  const today = localTodayWithBoundary();
  const rows = [
    { id: 'ka', title: '任务A', scheduled: today },
    { id: 'kb', title: '任务B', scheduled: today },
    { id: 'kc', title: '任务C', scheduled: today },
  ];
  const env = await openPlugin({ files: { 'PFC/Todo.md': mdFile(rows) } });
  try {
    const { root, win, app } = env;
    const before = app._files.get('PFC/Todo.md');
    // V010-29：所有列表快捷键（J/K/D/A/Shift+A）均已移除，只保留 Esc 关闭弹窗
    pressKey(root, win, 'j');
    pressKey(root, win, 'd');
    pressKey(root, win, 'a');
    pressKey(root, win, 'A', { shiftKey: true });
    await flush(3);
    assert.equal(root.querySelector('.pfc-task.is-selected'), null);
    assert.equal(root.querySelector('.pfc-add-bar'), null);
    assert.equal(app._files.get('PFC/Todo.md'), before);
  } finally {
    await env.cleanup();
  }
  return;
  try {
    const { root, win, app } = env;
    const selectedId = () => root.querySelector('.pfc-task.is-selected')?.dataset.taskId ?? null;

    // J/K 选择
    pressKey(root, win, 'j');
    assert.equal(selectedId(), 'ka');
    pressKey(root, win, 'j');
    assert.equal(selectedId(), 'kb');
    pressKey(root, win, 'k');
    assert.equal(selectedId(), 'ka');
    pressKey(root, win, 'k');
    assert.equal(selectedId(), 'ka', '已在最前不越界');

    // D 完成 / 取消完成
    pressKey(root, win, 'd');
    await flush(4);
    assert.equal(lineMeta(app._files.get('PFC/Todo.md'), 'ka').line.startsWith('- [x] '), true);
    assert.equal(root.querySelector('.pfc-group[data-group="done"] .pfc-group__count').textContent, '1');
    pressKey(root, win, 'd');
    await flush(4);
    assert.equal(lineMeta(app._files.get('PFC/Todo.md'), 'ka').line.startsWith('- [ ] '), true);
    assert.equal(root.querySelector('.pfc-group[data-group="done"]'), null);

    // Shift+A 打开添加栏，Esc 关闭
    pressKey(root, win, 'A', { shiftKey: true });
    assert.ok(root.querySelector('.pfc-add-bar'));
    pressKey(root.querySelector('[data-role="add-input"]'), win, 'Escape');
    assert.equal(root.querySelector('.pfc-add-bar'), null);

    // A 为选中任务添加子任务（仅一层）
    pressKey(root, win, 'A', { shiftKey: true });
    pressKey(root.querySelector('[data-role="add-input"]'), win, 'Escape');
    // 当前选中 ka
    pressKey(root, win, 'a');
    let subInput = root.querySelector('[data-subtask-input="ka"]');
    assert.ok(subInput, 'A 应在选中任务下打开子任务输入');
    subInput.value = '子任务X';
    subInput.dispatchEvent(new win.Event('input', { bubbles: true }));
    pressKey(subInput, win, 'Enter');
    await flush(4);
    assert.deepEqual(subtaskTitles(root, 'ka'), ['子任务X']);
    const rawAfterChild = app._files.get('PFC/Todo.md');
    const subLine = rawAfterChild.split('\n').find((l) => l.includes('子任务X'));
    const subId = JSON.parse(subLine.match(/%% pfc: (\{.*\}) %%/)[1]).pfc_id;
    assert.equal(subLine.startsWith('  - [ ] '), true);

    // 选中子任务后再按 A：提示仅一层，不出现输入框
    const visible = () => Array.from(root.querySelectorAll('.pfc-task')).map((r) => r.dataset.taskId);
    void visible;
    // ka 后面紧跟子任务X（DOM 顺序）
    pressKey(root, win, 'j');
    assert.equal(selectedId(), subId);
    pressKey(root, win, 'a');
    assert.ok(root.querySelector('.pfc-snackbar--error'));
    assert.match(root.querySelector('.pfc-snackbar__message').textContent, /仅支持一层/);
    assert.equal(root.querySelector('[data-subtask-input]'), null);

    // Enter 行内编辑选中任务（B）
    pressKey(root, win, 'j');
    assert.equal(selectedId(), 'kb');
    pressKey(root, win, 'Enter');
    let inline = root.querySelector('[data-inline-edit="kb"]');
    assert.ok(inline, 'Enter 进入行内编辑');
    inline.value = '不要保存';
    inline.dispatchEvent(new win.Event('input', { bubbles: true }));
    pressKey(inline, win, 'Escape');
    await flush(2);
    assert.equal(root.querySelector('.pfc-task[data-task-id="kb"] .pfc-task__title').textContent, '任务B');
    pressKey(root, win, 'Enter');
    inline = root.querySelector('[data-inline-edit="kb"]');
    inline.value = '任务B改';
    inline.dispatchEvent(new win.Event('input', { bubbles: true }));
    pressKey(inline, win, 'Enter');
    await flush(4);
    assert.ok(lineMeta(app._files.get('PFC/Todo.md'), 'kb').line.includes('任务B改'));

    // Ctrl+Shift+ArrowUp/Down 移动选中任务（顶层整块移动）
    // 当前顺序：ka(子X), kb, kc；kb 上移与 ka 块交换 → kb, ka(子X), kc
    pressKey(root, win, 'ArrowUp', { ctrlKey: true, shiftKey: true });
    await flush(4);
    let fileIds = app._files
      .get('PFC/Todo.md')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l.match(/%% pfc: (\{.*\}) %%/)[1]).pfc_id);
    assert.deepEqual(fileIds, ['kb', 'ka', subId, 'kc'], '上移顶层任务整块（父+子）');
    assert.equal(root.querySelector('.pfc-task.is-selected').dataset.taskId, 'kb');
    pressKey(root, win, 'ArrowDown', { ctrlKey: true, shiftKey: true });
    await flush(4);
    fileIds = app._files
      .get('PFC/Todo.md')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l.match(/%% pfc: (\{.*\}) %%/)[1]).pfc_id);
    assert.deepEqual(fileIds, ['ka', subId, 'kb', 'kc']);

    // Backspace 删除选中任务 + 撤销
    // 选中 kc：先 K/J 导航（当前 kb；j → kc）
    pressKey(root, win, 'j');
    assert.equal(selectedId(), 'kc');
    pressKey(root, win, 'Backspace');
    await flush(4);
    assert.ok(!app._files.get('PFC/Todo.md').includes('"pfc_id":"kc"'));
    click(root.querySelector('.pfc-snackbar__action'), win);
    await flush(4);
    assert.ok(app._files.get('PFC/Todo.md').includes('"pfc_id":"kc"'));
    assert.ok(topRowTitles(root).includes('任务C'));
  } finally {
    await env.cleanup();
  }

  // shortcutsEnabled=false：列表快捷键无效
  const env2 = await openPlugin({
    files: { 'PFC/Todo.md': mdFile([{ id: 'k1', title: '任务1', scheduled: today }]) },
    pluginData: { shortcutsEnabled: false },
  });
  try {
    const { root, win, app } = env2;
    const before = app._files.get('PFC/Todo.md');
    pressKey(root, win, 'j');
    assert.equal(root.querySelector('.pfc-task.is-selected'), null);
    pressKey(root, win, 'd');
    await flush(2);
    pressKey(root, win, 'A', { shiftKey: true });
    assert.equal(root.querySelector('.pfc-add-bar'), null);
    assert.equal(app._files.get('PFC/Todo.md'), before);
  } finally {
    await env2.cleanup();
  }
});

test('写入失败回滚报错不丢内容；外部改动冲突不静默覆盖并重新加载', async () => {
  const today = localTodayWithBoundary();
  const rows = [{ id: 't1', title: '原始任务', scheduled: today }];
  const env = await openPlugin({ files: { 'PFC/Todo.md': mdFile(rows) } });
  try {
    const { root, win, app } = env;
    const originalRaw = app._files.get('PFC/Todo.md');
    assert.ok(root.querySelector('.pfc-task[data-task-id="t1"]'), '任务已渲染');

    // 写失败：报错、状态不变成已完成、磁盘不变（点击复选框完成）
    app._state.failNextWrite = true;
    click(root.querySelector('.pfc-task[data-task-id="t1"] .pfc-task__check'), win);
    await flush(4);
    assert.ok(root.querySelector('.pfc-snackbar--error'), '写失败显示错误 Snackbar');
    assert.match(root.querySelector('.pfc-snackbar__message').textContent, /保存失败/);
    assert.equal(app._files.get('PFC/Todo.md'), originalRaw, '写失败不改磁盘');
    assert.equal(root.querySelector('.pfc-task[data-task-id="t1"]').classList.contains('is-done'), false);
    assert.equal(root.querySelector('.pfc-group[data-group="done"]'), null);

    // 重试成功
    click(root.querySelector('.pfc-task[data-task-id="t1"] .pfc-task__check'), win);
    await flush(4);
    assert.equal(lineMeta(app._files.get('PFC/Todo.md'), 't1').line.startsWith('- [x] '), true);
    assert.equal(root.querySelector('.pfc-snackbar'), null, '成功后清除错误提示');

    // 外部改动：旧快照写入被拒绝，不覆盖外部内容，随后重新加载显示外部任务
    const externalLine = mdLine({ id: 'ext', title: '外部新增任务', scheduled: today });
    const externalRaw = app._files.get('PFC/Todo.md') + externalLine + '\n';
    app._files.set('PFC/Todo.md', externalRaw);
    click(root.querySelector('.pfc-task[data-task-id="t1"] .pfc-task__check'), win);
    await flush(4);
    assert.equal(app._files.get('PFC/Todo.md'), externalRaw, '冲突时不得覆盖磁盘');
    assert.ok(root.querySelector('.pfc-snackbar--error'));
    assert.match(root.querySelector('.pfc-snackbar__message').textContent, /已被外部修改/);
    assert.equal(
      root.querySelector('.pfc-group[data-group="done"] .pfc-group__count').textContent,
      '1',
      '原任务仍保持已完成（取消完成未生效）',
    );
    assert.deepEqual(topRowTitles(root), ['外部新增任务', '原始任务'], '重新加载后显示外部新增任务，原任务状态未被覆盖');
  } finally {
    await env.cleanup();
  }
});

test('300 条任务渲染与操作性能：无崩溃、行数正确、耗时在合理范围', async () => {
  const today = localTodayWithBoundary();
  const rows = [];
  for (let i = 0; i < 300; i += 1) {
    rows.push({
      id: `perf_${i}`,
      title: `性能任务-${String(i).padStart(3, '0')}`,
      scheduled: i < 200 ? today : shiftDate(today, -2),
      project: i % 3 === 0 ? '工作' : null,
      tags: i % 5 === 0 ? ['p'] : [],
    });
  }
  const start = Date.now();
  const env = await openPlugin({ files: { 'PFC/Todo.md': mdFile(rows) } });
  try {
    const { root, win, app } = env;
    const openElapsed = Date.now() - start;
    assert.equal(root.querySelectorAll('.pfc-task').length, 300);
    assert.equal(root.querySelector('.pfc-group[data-group="today"] .pfc-group__count').textContent, '200');
    assert.equal(root.querySelector('.pfc-group[data-group="from-previous"] .pfc-group__count').textContent, '100');

    // 切换全部视图 + 完成一条任务
    const opStart = Date.now();
    click(root.querySelector('[data-action="set-scope"][data-scope="all"]'), win);
    assert.equal(root.querySelectorAll('.pfc-task').length, 300);
    click(root.querySelector('.pfc-task[data-task-id="perf_0"] .pfc-task__check'), win);
    await flush(4);
    const opElapsed = Date.now() - opStart;
    assert.equal(root.querySelector('.pfc-group[data-group="done"] .pfc-group__count').textContent, '1');
    assert.ok(app._files.get('PFC/Todo.md').includes('"pfc_id":"perf_0"'));
    assert.ok(openElapsed < 6000, `打开并渲染 300 条耗时过长：${openElapsed}ms`);
    assert.ok(opElapsed < 3000, `300 条任务交互耗时过长：${opElapsed}ms`);
  } finally {
    await env.cleanup();
  }
});

void dblclick;
void shiftDate;
