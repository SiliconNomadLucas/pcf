// V010-55：重复任务在规划表与日程中预生成未来实例（参考 Plan-To-Day，仅视图投影不落盘）
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { click, flush, openPlugin, pressKey } from './helpers/plugin-harness.mjs';
import { loadTsModule } from './helpers/load-ts.mjs';

const repeat = loadTsModule('src/domain/repeat.ts');
const extra = loadTsModule('src/domain/views-extra.ts');

function shiftDate(dateStr, days) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
}

function localTodayWithBoundary() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

function dailyCfg(overrides = {}) {
  return {
    quickSetting: 'daily',
    repeatEvery: 1,
    repeatCycle: 'day',
    weekdays: [],
    monthlyWeekOfMonth: null,
    monthlyWeekday: null,
    startDate: null,
    repeatUntilDay: null,
    isPaused: false,
    resumeOnDay: null,
    fallBehind: 'KEEP',
    afterCompletion: false,
    priority: null,
    defaultEstimate: null,
    deadlineOffsetDays: null,
    notes: '',
    shouldInheritSubtasks: false,
    ...overrides,
  };
}

function taskLine(o) {
  const meta = {
    pfc_id: o.id,
    project: o.project ?? null,
    priority: o.priority ?? null,
    scheduled: o.scheduled ?? null,
    due: o.due ?? null,
    tags: o.tags ?? [],
    created: '2026-12-01T00:00:00.000Z',
    completedAt: null,
    parent: null,
    ...(o.meta ?? {}),
  };
  return `- [${o.done ? 'x' : ' '}] ${o.title} %% pfc: ${JSON.stringify(meta)} %%`;
}

test('V010-55 重复实例计算：每日/工作日/截止/暂停/完成后重复不预生成', () => {
  const base = { scheduled: '2026-12-17', due: null, repeat: 'daily', repeatCfg: dailyCfg() };
  const occ = repeat.listRepeatOccurrences(base, '2026-12-17', '2026-12-23');
  assert.deepEqual(occ.map((o) => o.date), ['2026-12-18', '2026-12-19', '2026-12-20', '2026-12-21', '2026-12-22', '2026-12-23']);
  assert.deepEqual(occ[0], { date: '2026-12-18', scheduled: '2026-12-18', due: null });

  // 截止日期重复 + 截止偏移
  const dueTask = { scheduled: null, due: '2026-12-17', repeat: 'daily', repeatCfg: dailyCfg({ deadlineOffsetDays: 2 }) };
  const dueOcc = repeat.listRepeatOccurrences(dueTask, '2026-12-17', '2026-12-19');
  assert.deepEqual(dueOcc[0], { date: '2026-12-18', scheduled: null, due: '2026-12-18' });

  // 计划与截止间隔保持不变
  const gapTask = { scheduled: '2026-12-17', due: '2026-12-19', repeat: 'daily', repeatCfg: dailyCfg() };
  assert.deepEqual(repeat.listRepeatOccurrences(gapTask, '2026-12-17', '2026-12-18')[0], { date: '2026-12-18', scheduled: '2026-12-18', due: '2026-12-20' });

  // 结束日期
  const limited = repeat.listRepeatOccurrences({ ...base, repeatCfg: dailyCfg({ repeatUntilDay: '2026-12-19' }) }, '2026-12-17', '2026-12-23');
  assert.deepEqual(limited.map((o) => o.date), ['2026-12-18', '2026-12-19']);

  // 暂停且无恢复日、完成后重复不预生成
  assert.deepEqual(repeat.listRepeatOccurrences({ ...base, repeatCfg: dailyCfg({ isPaused: true }) }, '2026-12-17', '2026-12-23'), []);
  assert.deepEqual(repeat.listRepeatOccurrences({ ...base, repeatCfg: dailyCfg({ afterCompletion: true }) }, '2026-12-17', '2026-12-23'), []);
  // 暂停但指定恢复日：只展示恢复日及之后
  const resumed = repeat.listRepeatOccurrences({ ...base, repeatCfg: dailyCfg({ isPaused: true, resumeOnDay: '2026-12-20' }) }, '2026-12-17', '2026-12-23');
  assert.deepEqual(resumed.map((o) => o.date), ['2026-12-20', '2026-12-21', '2026-12-22', '2026-12-23']);

  // 仅工作日
  const weekdaysCfg = dailyCfg({ quickSetting: 'weekdays', repeatCycle: 'week', weekdays: [1, 3] });
  const wd = repeat.listRepeatOccurrences({ scheduled: '2026-12-17', due: null, repeat: null, repeatCfg: weekdaysCfg }, '2026-12-17', '2026-12-24');
  assert.deepEqual(wd.map((o) => o.date), ['2026-12-21', '2026-12-23']);

  // 展开不修改原数组/任务，且虚拟实例带标记
  const tasks = [{ pfcId: 'r1', title: '每日复盘', project: null, priority: null, scheduled: '2026-12-17', due: null, tags: [], created: null, completedAt: null, parent: null, done: false, repeat: 'daily', repeatCfg: dailyCfg() }];
  const expanded = repeat.expandRepeatOccurrences(tasks, '2026-12-17', '2026-12-19');
  assert.equal(tasks.length, 1);
  assert.equal(expanded.filter((t) => t.repeatVirtual).length, 2);
  assert.equal(expanded[1].pfcId, 'r1');
  assert.equal(expanded[1].repeatVirtualDate, '2026-12-18');
  // 规划表 / 日程数据均可看到未来实例
  const cols = extra.buildPlannerColumns(expanded, '2026-12-17', 480, 7);
  const colDates = cols.filter((c) => c.tasks.length > 0).map((c) => c.date);
  assert.deepEqual(colDates.slice(0, 3), ['2026-12-17', '2026-12-18', '2026-12-19']);
  assert.equal(extra.buildScheduleDay(expanded, '2026-12-19').allDay.length, 1);
});

test('V010-55 UI：规划表显示未来 2–3 天重复任务预览，禁完成/拖拽；日程日周月均可见', async () => {
  const today = localTodayWithBoundary();
  const plus1 = shiftDate(today, 1);
  const plus2 = shiftDate(today, 2);
  const env = await openPlugin({
    files: {
      'PFC/Todo.md':
        taskLine({ id: 'r1', title: '每日复盘', scheduled: today, meta: { repeat: 'daily', repeatCfg: dailyCfg() } }) + '\n',
    },
    pluginData: { dayBoundary: '00:00' },
  });
  try {
    const { root, win, app } = env;
    click(root.querySelector('[data-action="set-scope"][data-scope="planned"]'), win);
    await flush(3);
    const col = (date) => root.querySelector(`.pfc-planner__col[data-planner-date="${date}"]`);
    assert.ok(col(today)?.querySelector('.pfc-task[data-task-id="r1"]'), '今天原任务显示');
    const row1 = col(plus1)?.querySelector('.pfc-task[data-task-id="r1"]');
    const row2 = col(plus2)?.querySelector('.pfc-task[data-task-id="r1"]');
    assert.ok(row1 && row1.classList.contains('pfc-task--repeat-preview'), '明天出现重复预览');
    assert.ok(row2 && row2.classList.contains('pfc-task--repeat-preview'), '后天出现重复预览');
    assert.equal(row1.dataset.repeatPreview, '1');
    assert.equal(row1.dataset.repeatDate, plus1);
    assert.match(row1.querySelector('.pfc-task__title').textContent, /每日复盘/);
    assert.equal(row1.querySelector('[data-action="toggle-done"]').getAttribute('aria-disabled'), 'true');

    // 点击未来实例的完成按钮不会完成原任务
    click(row1.querySelector('[data-action="toggle-done"]'), win);
    await flush(4);
    const line = app._files.get('PFC/Todo.md').split('\n').find((l) => l.includes('"pfc_id":"r1"'));
    assert.ok(line.startsWith('- [ ] 每日复盘'), '原任务仍为未完成');
    assert.match(root.querySelector('.pfc-snackbar')?.textContent ?? '', /预生成实例/);
    // 点击预览行打开原任务详情
    click(col(plus1).querySelector('.pfc-task[data-task-id="r1"] .pfc-task__title'), win);
    await flush(3);
    assert.ok(root.querySelector('.pfc-drawer[data-task-id="r1"]'));
    pressKey(root, win, 'Escape');
    await flush(2);

    // 日程：明天日视图出现重复预览
    click(root.querySelector('[data-action="set-scope"][data-scope="schedule"]'), win);
    await flush(3);
    click(root.querySelector('[data-action="schedule-next"]'), win);
    await flush(3);
    const wrap = root.querySelector('[data-role="schedule"]');
    const previewEv = wrap.querySelector('.pfc-schedule__event.is-repeat-preview[data-repeat-preview="1"]');
    assert.ok(previewEv, '明天日程出现重复实例');
    assert.equal(previewEv.dataset.repeatDate, plus1);
    assert.equal(previewEv.querySelector('[data-action="toggle-done"]').getAttribute('aria-disabled'), 'true');
    // 周视图 / 月视图
    click(wrap.querySelector('[data-action="schedule-mode"][data-mode="week"]'), win);
    await flush(3);
    const weekPreviews = [...root.querySelectorAll('.pfc-schedule__event.is-repeat-preview')];
    // 周视图为自然周（周一到周日）：周六只可见明天 1 天、周日当天无未来预览，其余日期可见 2–3 天
    const weekday = new Date(`${today}T00:00:00`).getDay();
    const daysLeftInWeek = (7 - weekday) % 7;
    const expectedVisible = [1, 2, 3].filter((d) => d <= daysLeftInWeek);
    assert.ok(
      weekPreviews.length >= expectedVisible.length,
      `周视图应展示本周内剩余的未来重复实例（期望 >= ${expectedVisible.length}，实际 ${weekPreviews.length}）`,
    );
    const weekDates = new Set(weekPreviews.map((el) => el.dataset.repeatDate));
    for (const d of expectedVisible) {
      assert.ok(weekDates.has(shiftDate(today, d)), `周视图应包含未来第 ${d} 天的重复实例`);
    }
    for (const d of weekDates) assert.ok([plus1, plus2, shiftDate(today, 3)].includes(d), `周视图只应展示未来 3 天内的预览：${d}`);
    click(root.querySelector('[data-action="schedule-mode"][data-mode="month"]'), win);
    await flush(3);
    const monthPreviews = root.querySelectorAll('.pfc-schedule__event.is-repeat-preview');
    assert.ok(monthPreviews.length >= 5, '月视图有多天重复实例');
  } finally {
    await env.cleanup();
  }
});