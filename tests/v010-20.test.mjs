// V010-20 界面布局与 UI 精修：全宽视图容器、日程时间槽添加、周视图全天区对齐、
// 右侧日期徽标、重绘后滚动位置保持。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  click,
  flush,
  localTodayWithBoundary,
  openPlugin,
  pressKey,
  setInputValue,
  shiftDate,
} from './helpers/plugin-harness.mjs';

function md(o) {
  const extra = {};
  for (const k of ['notes', 'timeEstimate', 'timeSpent', 'scheduledTime', 'dueTime']) {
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
    parent: null,
    ...extra,
  };
  const body = [
    o.title,
    ...(o.tags ?? []).map((t) => `#${t}`),
    o.scheduled ? `⏳ ${o.scheduled}` : '',
    o.due ? `📅 ${o.due}` : '',
  ]
    .filter(Boolean)
    .join(' ');
  return `- [${o.done ? 'x' : ' '}] ${body} %% pfc: ${JSON.stringify(meta)} %%`;
}
const mdFile = (rows) => rows.map(md).join('\n') + '\n';

test('V010-20 全宽工作区与右侧日期徽标：规划表/日程/看板/矩阵使用 pfc-list--full，普通列表保持居中列', async () => {
  const today = localTodayWithBoundary();
  const yesterday = shiftDate(today, -1);
  const env = await openPlugin({
    files: {
      'PFC/Todo.md': mdFile([
        { id: 'a', title: '有时刻任务', scheduled: today, scheduledTime: '09:30', timeEstimate: 30 },
        { id: 'b', title: '全天任务', scheduled: today },
        { id: 'c', title: '昨天截止', due: yesterday, notes: '- 清单项' },
        { id: 'd', title: '明天任务', scheduled: shiftDate(today, 1) },
      ]),
    },
  });
  try {
    const { root, win } = env;
    assert.equal(root.querySelector('.pfc-list').classList.contains('pfc-list--full'), false, '今天视图保持居中列');
    const rowA = root.querySelector('.pfc-task[data-task-id="a"]');
    assert.equal(rowA.querySelector('.pfc-task__when--scheduled .pfc-task__when-label').textContent, '今天');
    assert.equal(rowA.querySelector('.pfc-task__when--scheduled .pfc-task__when-time').textContent, '09:30');
    assert.ok(rowA.querySelector('.pfc-task__side'), '行右侧有日期徽标列');
    const rowC = root.querySelector('.pfc-task[data-task-id="c"]');
    assert.ok(rowC.querySelector('.pfc-task__when--due.is-overdue'), '过期截止有 is-overdue 标记');
    assert.equal(rowC.querySelector('.pfc-task__when--due .pfc-task__when-label').textContent, '昨天');
    assert.ok(rowC.querySelector('.pfc-task__note-ico'), '备注显示右侧小图标');

    // 规划表 / 日程 通过 set-scope 打开；看板通过选择默认视图（艾森豪威尔矩阵）打开
    for (const scope of ['planned', 'schedule']) {
      click(root.querySelector(`[data-action="set-scope"][data-scope="${scope}"]`), win);
      await flush(3);
      assert.ok(
        root.querySelector('.pfc-list').classList.contains('pfc-list--full'),
        `${scope} 使用全宽工作区容器`,
      );
    }
    click(root.querySelector('[data-action="select-board"][data-board-id="EISENHOWER_MATRIX"]'), win);
    await flush(3);
    assert.ok(root.querySelector('.pfc-list').classList.contains('pfc-list--full'), '看板/矩阵使用全宽工作区容器');
  } finally {
    await env.cleanup();
  }
});

test('V010-20 规划表：列内底部“+ 添加”，列标题紧凑显示且隐藏全日期仍保留可访问日期；容量文本不变', async () => {
  const today = localTodayWithBoundary();
  const env = await openPlugin({
    files: {
      'PFC/Todo.md': mdFile([
        { id: 'p1', title: '今日任务', scheduled: today, timeEstimate: 60 },
        { id: 'p2', title: '明日任务', scheduled: shiftDate(today, 1) },
      ]),
    },
    pluginData: { dailyCapacityMinutes: 120 },
  });
  try {
    const { root, win } = env;
    click(root.querySelector('[data-action="set-scope"][data-scope="planned"]'), win);
    await flush(3);
    const planner = root.querySelector('.pfc-planner[data-role="planner"]');
    assert.ok(planner);
    const col = root.querySelector(`.pfc-planner__col[data-planner-date="${today}"]`);
    const addBtn = col.querySelector('.pfc-planner__body > [data-action="planner-add"]');
    assert.ok(addBtn, '添加按钮在列内容区底部（空列紧随“没有任务”）');
    assert.equal(addBtn.textContent, '+ 添加');
    assert.equal(col.querySelector('.pfc-planner__capacity').textContent, '已计划 1h / 可用 2h');
    const title = col.querySelector('.pfc-group__title');
    assert.ok(title.textContent.includes(today), '视觉紧凑标题仍包含完整日期（供可访问/测试定位）');
    assert.ok(col.querySelector('.pfc-planner__title .pfc-planner__weekday'));
    assert.ok(col.querySelector('.pfc-planner__title .pfc-planner__date'));
  } finally {
    await env.cleanup();
  }
});

test('V010-20 日程时间槽点击创建：预填日期与时刻，Enter 保存到 Markdown', async () => {
  const today = localTodayWithBoundary();
  const env = await openPlugin({
    files: { 'PFC/Todo.md': mdFile([{ id: 's1', title: '已有任务', scheduled: today }]) },
  });
  try {
    const { root, win, app } = env;
    click(root.querySelector('[data-action="set-scope"][data-scope="schedule"]'), win);
    await flush(3);
    const slot = root.querySelector(`.pfc-schedule__slot[data-date="${today}"][data-time="10:00"]`);
    assert.ok(slot, '每个小时槽为可点击的创建入口');
    assert.ok(slot.querySelector('.pfc-schedule__slot-hint').textContent.includes('10:00'));
    click(slot, win);
    await flush(3);
    const input = root.querySelector('[data-role="add-input"]');
    assert.ok(input, '点击时间槽打开 Add bar');
    setInputValue(input, '时间槽新增', win, 'input');
    pressKey(input, win, 'Enter');
    await flush(5);
    const addedLine = app._files.get('PFC/Todo.md').split('\n').find((l) => l.includes('时间槽新增'));
    assert.ok(addedLine, '任务已写入 Markdown');
    const meta = JSON.parse(addedLine.match(/%% pfc: (\{.*\}) %%/)[1]);
    assert.equal(meta.scheduled, today);
    assert.equal(meta.scheduledTime, '10:00');
    const evTitle = root.querySelector('[data-hour="10"] .pfc-schedule__event-title');
    assert.equal(evTitle?.textContent, '时间槽新增');
    // 清除预填时刻：再次点击时间槽后关闭再重新打开添加栏，不会沿用上次 10:00
    assert.ok(!root.querySelector('.pfc-add-bar__props')?.textContent.includes('10:00'));
  } finally {
    await env.cleanup();
  }
});

test('V010-20 周视图全天区对齐：有全天任务时所有列与左侧时刻栏保留等高占位；无全天任务时不占位', async () => {
  const today = localTodayWithBoundary();
  const env = await openPlugin({
    files: {
      'PFC/Todo.md': mdFile([
        { id: 'w1', title: '全天一', scheduled: today },
        { id: 'w2', title: '全天天', scheduled: today },
        { id: 'w3', title: '时刻任务', scheduled: today, scheduledTime: '09:30' },
      ]),
    },
  });
  try {
    const { root, win } = env;
    click(root.querySelector('[data-action="set-scope"][data-scope="schedule"]'), win);
    await flush(3);
    click(root.querySelector('[data-action="schedule-mode"][data-mode="week"]'), win);
    await flush(3);
    const week = root.querySelector('.pfc-schedule__week');
    assert.ok(week.style.getPropertyValue('--pfc-week-allday-h') !== '', '周容器写入全天区高度变量');
    assert.equal(root.querySelectorAll('.pfc-schedule__week-allday').length, 7, '每一天列都保留等高全天区');
    assert.ok(root.querySelector('.pfc-schedule__week-gutter .pfc-schedule__week-allday-spacer'), '时刻栏同步占位保持网格对齐');
    const emptyCol = root.querySelector('.pfc-schedule__day-col:not(.is-today) .pfc-schedule__week-allday');
    assert.ok(emptyCol.classList.contains('is-empty'));
    assert.equal(root.querySelectorAll('.pfc-schedule__week-track').length, 7);
    assert.ok(root.querySelector('.pfc-schedule__week-track[data-date="' + today + '"] .pfc-schedule__now-line'));
    // 月视图：今天日期圆点 + 今日卡片
    click(root.querySelector('[data-action="schedule-mode"][data-mode="month"]'), win);
    await flush(3);
    assert.equal(root.querySelectorAll('.pfc-schedule__month-cell').length, 42);
    assert.ok(root.querySelector('.pfc-schedule__month-cell.is-today'));
    assert.ok(root.querySelector('.pfc-schedule__month-day.is-today'));
    assert.ok(root.querySelector('.pfc-schedule__title').textContent.includes(String(new Date().getFullYear())));
  } finally {
    await env.cleanup();
  }

  const env2 = await openPlugin({
    files: {
      'PFC/Todo.md': mdFile([{ id: 'x1', title: '只有时刻任务', scheduled: today, scheduledTime: '14:00' }]),
    },
  });
  try {
    const { root, win } = env2;
    click(root.querySelector('[data-action="set-scope"][data-scope="schedule"]'), win);
    await flush(3);
    click(root.querySelector('[data-action="schedule-mode"][data-mode="week"]'), win);
    await flush(3);
    assert.equal(root.querySelectorAll('.pfc-schedule__week-allday').length, 0);
    assert.equal(root.querySelector('.pfc-schedule__week-gutter .pfc-schedule__week-allday-spacer'), null);
  } finally {
    await env2.cleanup();
  }
});

test('V010-20 重绘后滚动位置：同一视图内完成/取消任务不跳回顶部；切换视图回到顶部', async () => {
  const today = localTodayWithBoundary();
  const rows = Array.from({ length: 30 }, (_, i) => ({
    id: `r${i}`,
    title: `滚动任务 ${i}`,
    scheduled: today,
  }));
  const env = await openPlugin({ files: { 'PFC/Todo.md': mdFile(rows) } });
  try {
    const { root, win } = env;
    const list = root.querySelector('.pfc-list');
    list.scrollTop = 140;
    click(root.querySelector('.pfc-task[data-task-id="r0"] .pfc-task__check'), win);
    await flush(5);
    const listAfter = root.querySelector('.pfc-list');
    assert.notEqual(listAfter, list, '列表重绘');
    assert.equal(listAfter.scrollTop, 140, '同一视图重绘保持滚动位置');
    click(root.querySelector('[data-action="set-scope"][data-scope="all"]'), win);
    await flush(4);
    assert.equal(root.querySelector('.pfc-list').scrollTop, 0, '切换视图后回到顶部');
  } finally {
    await env.cleanup();
  }
});
