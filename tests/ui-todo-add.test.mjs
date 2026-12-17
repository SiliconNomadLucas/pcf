import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  click,
  flush,
  inputText,
  localTodayWithBoundary,
  mousedown,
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

function topTitles(root, groupId) {
  return Array.from(
    root.querySelectorAll(`.pfc-group[data-group="${groupId}"] .pfc-task[data-depth="0"] .pfc-task__title`),
  ).map((el) => el.textContent);
}

function rowTitles(root) {
  return Array.from(root.querySelectorAll('.pfc-task[data-depth="0"] .pfc-task__title')).map(
    (el) => el.textContent,
  );
}

test('Today 分组渲染：From previous days / Today / Done 折叠、无日期不进今天、展开 Done 与视图切换', async () => {
  const today = localTodayWithBoundary();
  const yest = shiftDate(today, -1);
  const tomorrow = shiftDate(today, 1);
  const rows = [
    { id: 't_today', title: '今日计划', scheduled: today },
    { id: 't_due', title: '截止今天', due: today },
    { id: 't_prev', title: '昨天遗留', scheduled: yest },
    { id: 't_undated', title: '无日期任务' },
    { id: 't_work', title: '工作任务', scheduled: today, project: '工作', tags: ['a'], priority: 'high' },
    { id: 't_done_today', title: '今日已完成', scheduled: today, done: true, completedAt: new Date().toISOString() },
    { id: 't_done_old', title: '很久前完成', done: true, completedAt: '2026-11-01T09:00:00.000Z' },
    { id: 't_inbox_done', title: '收件箱已完成', done: true, completedAt: '2026-11-02T09:00:00.000Z' },
  ];
  const env = await openPlugin({ files: { 'PFC/Todo.md': mdFile(rows) } });
  try {
    const { root, win } = env;
    assert.equal(root.querySelector('.pfc-toolbar__heading').textContent, '今天');
    assert.match(root.querySelector('.pfc-toolbar__sub').textContent, new RegExp(today));
    assert.equal(root.querySelector('.pfc-toolbar__sub').textContent.includes('Done'), false, '顶栏副标题不残留英文 Done');
    assert.deepEqual(Array.from(root.querySelectorAll('.pfc-group__title')).map((n) => n.textContent), ['今天', '往期未完成', '已完成'], '今天视图分组标题统一中文且今日在前');

    assert.deepEqual(topTitles(root, 'from-previous'), ['昨天遗留']);
    assert.deepEqual(topTitles(root, 'today'), ['今日计划', '截止今天', '工作任务']);
    assert.deepEqual(topTitles(root, 'done'), ['今日已完成'], 'Done 只含今天完成的任务');
    assert.equal(
      rowTitles(root).includes('无日期任务'),
      false,
      '无日期任务不进入今天视图',
    );
    assert.equal(rowTitles(root).includes('很久前完成'), false);

    // 组顺序与 Done 默认折叠 + 计数
    const groups = Array.from(root.querySelectorAll('.pfc-group')).map((g) => g.dataset.group);
    assert.deepEqual(groups, ['today', 'from-previous', 'done']);
    const doneGroup = root.querySelector('.pfc-group[data-group="done"]');
    assert.ok(doneGroup.classList.contains('is-collapsed'), 'Done 默认折叠');
    assert.equal(doneGroup.querySelector('.pfc-group__count').textContent, '1');
    assert.equal(doneGroup.querySelector('.pfc-group__header').getAttribute('aria-expanded'), 'false');
    // 折叠/展开不改变数据（点击后 class 与 aria 变化）
    click(doneGroup.querySelector('.pfc-group__header'), win);
    const expanded = root.querySelector('.pfc-group[data-group="done"]');
    assert.equal(expanded.classList.contains('is-collapsed'), false);
    assert.equal(expanded.querySelector('.pfc-group__header').getAttribute('aria-expanded'), 'true');
    assert.ok(expanded.querySelector('.pfc-task.is-done'), 'Done 中任务有 is-done（删除线样式）');

    // 任务行显示 chips：项目/标签/优先级/日期
    const workRow = root.querySelector('.pfc-task[data-task-id="t_work"]');
    assert.ok(workRow.querySelector('.pfc-chip--project').textContent === '工作');
    assert.ok(workRow.textContent.includes('#a'));
    assert.ok(workRow.querySelector('.pfc-chip--priority-high').textContent === '高');
    assert.ok(workRow.querySelector('.pfc-chip--scheduled').textContent.includes(today));

    // 收件箱
    click(root.querySelector('[data-action="set-scope"][data-scope="inbox"]'), win);
    assert.equal(root.querySelector('.pfc-toolbar__heading').textContent, '收件箱');
    assert.deepEqual(topTitles(root, 'inbox'), ['今日计划', '截止今天', '昨天遗留', '无日期任务']);
    assert.deepEqual(topTitles(root, 'done'), ['今日已完成', '很久前完成', '收件箱已完成'], '收件箱 Done 含所有无项目已完成任务');
    assert.equal(root.querySelector('[data-action="set-scope"][data-scope="inbox"]').getAttribute('aria-selected'), 'true');

    // 项目筛选：侧栏项目列表
    const projectItem = root.querySelector('[data-action="select-project"][data-project="工作"]');
    assert.ok(projectItem, '侧栏应列出任务中的项目');
    click(projectItem, win);
    assert.equal(root.querySelector('.pfc-toolbar__heading').textContent, '项目 · 工作');
    assert.deepEqual(topTitles(root, 'project'), ['工作任务']);
    assert.equal(root.querySelector('.pfc-toolbar__heading').textContent.includes('工作'), true);
    assert.ok(projectItem.classList.contains('is-active') || root.querySelector('[data-action="select-project"][data-project="工作"]').classList.contains('is-active'));

    // 点击标签对当前视图无影响（V010-47）
    click(root.querySelector('[data-action="set-scope"][data-scope="all"]'), win);
    assert.deepEqual(topTitles(root, 'open'), ['今日计划', '截止今天', '昨天遗留', '无日期任务', '工作任务']);
    const beforeTagTitles = topTitles(root, 'open');
    click(root.querySelector('[data-action="select-tag"][data-tag="a"]'), win);
    assert.deepEqual(topTitles(root, 'open'), beforeTagTitles, '点击标签不筛选任务');
    assert.equal(root.querySelector('.pfc-toolbar__tag-filter'), null);

    // 规划表视图（按未来日期分组）
    click(root.querySelector('[data-action="set-scope"][data-scope="planned"]'), win);
    assert.deepEqual(topTitles(root, `date:${today}`), ['今日计划', '截止今天', '工作任务']);
    assert.equal(root.querySelector(`.pfc-group[data-group="date:${today}"]`).querySelector('.pfc-group__title').textContent.includes(today), true);
    assert.equal(rowTitles(root).includes('无日期任务'), false);
    assert.equal(rowTitles(root).includes('昨天遗留'), false);
    assert.equal(tomorrow, shiftDate(today, 1));
  } finally {
    await env.cleanup();
  }
});

test('空态与项目/标签入口：显示说明 + 添加任务按钮并可打开 Add Task bar', async () => {
  const env = await openPlugin();
  try {
    const { root, win, doc } = env;
    const empty = root.querySelector('.pfc-empty');
    assert.ok(empty);
    assert.match(empty.textContent, /今天没有任务/);
    const button = empty.querySelector('.pfc-empty__action');
    assert.equal(button.textContent, '添加任务');
    click(button, win);
    assert.ok(root.querySelector('.pfc-add-bar'), '空态按钮应打开 Add Task bar');
    const input = root.querySelector('[data-role="add-input"]');
    assert.equal(doc.activeElement, input, '打开后自动聚焦输入框');
  } finally {
    await env.cleanup();
  }
});

test('Add Task bar：连续添加、空标题提示、Esc/外点关闭、Shift+A 打开', async () => {
  const env = await openPlugin();
  try {
    const { root, win, doc, app } = env;
    // 顶部 + 打开
    click(root.querySelector('.pfc-toolbar [data-action="open-add"]'), win);
    assert.ok(root.querySelector('.pfc-add-bar'));
    let input = root.querySelector('[data-role="add-input"]');
    assert.equal(doc.activeElement, input);

    // 空标题：不创建、轻提示、保持打开
    pressKey(input, win, 'Enter');
    await flush();
    assert.equal(root.querySelector('.pfc-add-bar__hint').textContent, '请输入任务标题');
    assert.equal(app._files.get('PFC/Todo.md'), undefined, '空标题不写入文件');

    // 连续添加：Enter 后保持打开并聚焦，输入清空
    input = root.querySelector('[data-role="add-input"]');
    input.value = '第一件事';
    input.dispatchEvent(new win.Event('input', { bubbles: true }));
    pressKey(input, win, 'Enter');
    await flush(3);
    input = root.querySelector('[data-role="add-input"]');
    assert.ok(input, 'Enter 后 Add bar 仍保持打开');
    assert.equal(input.value, '');
    assert.equal(doc.activeElement, input, '连续添加后仍聚焦输入框');
    assert.ok(root.querySelector('.pfc-add-bar__hint') === null, '提示已清除');
    let taskRows = root.querySelectorAll('.pfc-task');
    assert.equal(taskRows.length, 1);
    assert.ok(taskRows[0].classList.contains('is-new'), '新任务短暂高亮');
    assert.equal(taskRows[0].querySelector('.pfc-task__title').textContent, '第一件事');
    assert.equal(taskRows[0].querySelector('.pfc-chip--scheduled').textContent, localTodayWithBoundary(), 'Today 视图新增默认计划今天以保证可见');
    assert.equal(taskRows[0].querySelector('.pfc-chip--scheduled .pfc-chip__ico [data-icon]').dataset.icon, 'calendar-clock');

    input = root.querySelector('[data-role="add-input"]');
    input.value = '第二件事';
    input.dispatchEvent(new win.Event('input', { bubbles: true }));
    pressKey(input, win, 'Enter');
    await flush(3);
    input = root.querySelector('[data-role="add-input"]');
    input.value = '第三件事';
    input.dispatchEvent(new win.Event('input', { bubbles: true }));
    pressKey(input, win, 'Enter');
    await flush(3);
    assert.deepEqual(rowTitles(root), ['第一件事', '第二件事', '第三件事'], '默认添加到（底部），文件顺序即任务顺序');

    // Esc 关闭
    pressKey(root.querySelector('[data-role="add-input"]'), win, 'Escape');
    assert.equal(root.querySelector('.pfc-add-bar'), null);

    // V010-29 已移除快捷键：通过顶部添加按钮打开并聚焦
    click(root.querySelector('.pfc-toolbar [data-action="open-add"]'), win);
    await flush(2);
    assert.ok(root.querySelector('.pfc-add-bar'));
    assert.equal(doc.activeElement, root.querySelector('[data-role="add-input"]'));

    // 点击外部关闭
    mousedown(root.querySelector('.pfc-list'), win);
    assert.equal(root.querySelector('.pfc-add-bar'), null, '点击外部应关闭 Add Task bar');

    // 关闭按钮也关闭
    click(root.querySelector('.pfc-toolbar [data-action="open-add"]'), win);
    click(root.querySelector('[data-action="close-add"]'), win);
    assert.equal(root.querySelector('.pfc-add-bar'), null);
  } finally {
    await env.cleanup();
  }
});

test('短语法 + 属性 chips（含 × 清除）+ 顶部/底部切换并跨重开记住', async () => {
  const today = localTodayWithBoundary();
  const tomorrow = shiftDate(today, 1);
  const due = shiftDate(today, 3);
  const env = await openPlugin();
  try {
    const { root, win, doc, app } = env;
    click(root.querySelector('.pfc-toolbar [data-action="open-add"]'), win);

    // 短语法 #标签 @tomorrow !日期
    let input = root.querySelector('[data-role="add-input"]');
    input.value = `交房租 #家 @tomorrow !${due}`;
    input.dispatchEvent(new win.Event('input', { bubbles: true }));
    pressKey(input, win, 'Enter');
    await flush(3);

    const raw1 = app._files.get('PFC/Todo.md');
    assert.ok(raw1.includes('交房租 #家 ⏳ ' + tomorrow + ' 📅 ' + due));
    let metaMatch = raw1.match(/%% pfc: (\{.*\}) %%/);
    let meta = JSON.parse(metaMatch[1]);
    assert.deepEqual(meta.tags, ['家']);
    assert.equal(meta.scheduled, tomorrow);
    assert.equal(meta.due, due);

    // 属性按钮 → 面板 → chips
    click(root.querySelector('[data-action="toggle-panel"][data-prop="project"]'), win);
    let projectInput = root.querySelector('[data-add-project]');
    projectInput.value = '生活';
    projectInput.dispatchEvent(new win.Event('input', { bubbles: true }));
    pressKey(projectInput, win, 'Enter');
    assert.ok(root.querySelector('[data-action="clear-chip"][data-chip="project"]'), '设置项目后显示带 × 的 chip');
    assert.match(root.querySelector('.pfc-add-bar__props').textContent, /项目: 生活/);

    click(root.querySelector('[data-action="toggle-panel"][data-prop="priority"]'), win);
    click(root.querySelector('[data-action="set-priority"][data-value="high"]'), win);
    assert.match(root.querySelector('.pfc-add-bar__props').textContent, /优先级: 高/);

    click(root.querySelector('[data-action="toggle-panel"][data-prop="scheduled"]'), win);
    click(root.querySelector('[data-action="add-quick-date"][data-target="scheduled"][data-value="today"]'), win);
    assert.equal(root.querySelector('.pfc-add-bar__props .pfc-chip--scheduled .pfc-chip__text').textContent, today);
    assert.equal(root.querySelector('.pfc-add-bar__props .pfc-chip--scheduled .pfc-chip__ico [data-icon]').dataset.icon, 'calendar-clock');

    click(root.querySelector('[data-action="toggle-panel"][data-prop="due"]'), win);
    let dueInput = root.querySelector('[data-add-date="due"]');
    setInputValue(dueInput, shiftDate(today, 2), win, 'change');
    assert.equal(root.querySelector('.pfc-add-bar__props .pfc-chip--due .pfc-chip__text').textContent, shiftDate(today, 2));
    assert.equal(root.querySelector('.pfc-add-bar__props .pfc-chip--due .pfc-chip__ico [data-icon]').dataset.icon, 'calendar-check');

    click(root.querySelector('[data-action="toggle-panel"][data-prop="tags"]'), win);
    const tagInput = root.querySelector('[data-add-tag-input]');
    tagInput.value = '家务';
    tagInput.dispatchEvent(new win.Event('input', { bubbles: true }));
    pressKey(tagInput, win, 'Enter');
    assert.ok(root.querySelector('[data-action="clear-chip"][data-chip="tags"][data-tag="家务"]'));
    assert.match(root.querySelector('.pfc-add-bar__props').textContent, /#家务/);

    // 清除 project chip 与 tag chip
    click(root.querySelector('[data-action="clear-chip"][data-chip="project"]'), win);
    assert.equal(root.querySelector('[data-action="clear-chip"][data-chip="project"]'), null);
    click(root.querySelector('[data-action="clear-chip"][data-chip="tags"][data-tag="家务"]'), win);
    assert.equal(root.querySelector('[data-action="clear-chip"][data-chip="tags"][data-tag="家务"]'), null);
    // 清除 scheduled chip
    click(root.querySelector('[data-action="clear-chip"][data-chip="scheduled"]'), win);
    assert.equal(root.querySelector('[data-action="clear-chip"][data-chip="scheduled"]'), null);
    // 标签面板保持打开（清除 chip 不关闭属性面板），再加一个标签后提交
    const tagInput2 = root.querySelector('[data-add-tag-input]');
    assert.ok(tagInput2, '标签面板仍打开');
    tagInput2.value = '重要';
    tagInput2.dispatchEvent(new win.Event('input', { bubbles: true }));
    pressKey(tagInput2, win, 'Enter');

    input = root.querySelector('[data-role="add-input"]');
    input.value = '提交带属性任务 #额外 @today';
    input.dispatchEvent(new win.Event('input', { bubbles: true }));
    pressKey(input, win, 'Enter');
    await flush(3);

    const raw2 = app._files.get('PFC/Todo.md');
    const lastLine = raw2.trim().split('\n').at(-1);
    const lastMeta = JSON.parse(lastLine.match(/%% pfc: (\{.*\}) %%/)[1]);
    assert.equal(lastMeta.project, null, '已清除的项目 chip 不生效');
    assert.equal(lastMeta.priority, 'high');
    assert.equal(lastMeta.scheduled, today, '短语法 @today 生效');
    assert.equal(lastMeta.due, shiftDate(today, 2), '已设截止日期 chip 生效');
    assert.deepEqual(lastMeta.tags, ['重要', '额外'], 'chip 标签与短语法标签合并去重');

    // 切换添加到顶部，并记住
    click(root.querySelector('[data-action="toggle-position"]'), win);
    await flush(3);
    assert.equal(app._pluginData.addToBottom, false, '设置已持久化');
    assert.equal(root.querySelector('[data-action="toggle-position"]').textContent, '顶部');

    input = root.querySelector('[data-role="add-input"]');
    input.value = '置顶任务';
    input.dispatchEvent(new win.Event('input', { bubbles: true }));
    pressKey(input, win, 'Enter');
    await flush(3);
    const lines = app._files.get('PFC/Todo.md').trim().split('\n');
    assert.ok(lines[0].includes('置顶任务'), '顶部添加写入文件第一行');

    // 关闭重开：新任务仍在、添加位置记住为顶部
    const filesSnapshot = Object.fromEntries(app._files.entries());
    const pluginDataSnapshot = JSON.parse(JSON.stringify(app._pluginData));
    await env.cleanup();

    const env2 = await openPlugin({ files: filesSnapshot, pluginData: pluginDataSnapshot });
    try {
      const root2 = env2.root;
      assert.ok(rowTitles(root2).includes('置顶任务'));
      assert.ok(rowTitles(root2).includes('提交带属性任务'));
      click(root2.querySelector('.pfc-toolbar [data-action="open-add"]'), env2.win);
      const posBtn = root2.querySelector('[data-action="toggle-position"]');
      assert.equal(posBtn.textContent, '顶部', '重启后仍记住添加到顶部');
      assert.equal(posBtn.dataset.position, 'top');
      assert.equal(env2.doc.activeElement, root2.querySelector('[data-role="add-input"]'));
    } finally {
      await env2.cleanup();
    }
  } finally {
    try {
      await env.cleanup();
    } catch {
      // 已清理
    }
  }
});

test('短语法计划到未来/截止到未来时：Today 不可见但可通过视图筛选找到（检查元数据）', async () => {
  const today = localTodayWithBoundary();
  const future = shiftDate(today, 5);
  const env = await openPlugin();
  try {
    const { root, win, app } = env;
    click(root.querySelector('.pfc-toolbar [data-action="open-add"]'), win);
    const input = root.querySelector('[data-role="add-input"]');
    input.value = `未来任务 @${future}`;
    input.dispatchEvent(new win.Event('input', { bubbles: true }));
    pressKey(input, win, 'Enter');
    await flush(3);
    assert.equal(root.querySelectorAll('.pfc-task').length, 0, '未来计划任务不显示在 Today 组');
    assert.ok(root.querySelector('.pfc-empty'), 'Today 活动区域为空显示空态');
    click(root.querySelector('[data-action="set-scope"][data-scope="planned"]'), win);
    assert.deepEqual(topTitles(root, `date:${future}`), ['未来任务']);
    assert.ok(app._files.get('PFC/Todo.md').includes(`⏳ ${future}`));
  } finally {
    await env.cleanup();
  }
});
