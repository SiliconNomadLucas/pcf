// V010-57：月视图每日重复显示开关、回收站/搜索入口调整、收件箱任务归类项目后移出收件箱
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { click, flush, openPlugin } from './helpers/plugin-harness.mjs';
import { loadTsModule } from './helpers/load-ts.mjs';

const repeat = loadTsModule('src/domain/repeat.ts');

function shiftDate(dateStr, days) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
}
function localToday() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}
function cfg(quickSetting, repeatCycle, extra = {}) {
  return {
    quickSetting,
    repeatEvery: 1,
    repeatCycle,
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
    ...extra,
  };
}
function taskLine(o) {
  const meta = {
    pfc_id: o.id,
    project: o.project ?? null,
    priority: null,
    scheduled: o.scheduled ?? null,
    due: null,
    tags: [],
    created: '2026-12-01T00:00:00.000Z',
    completedAt: null,
    parent: null,
    ...(o.meta ?? {}),
  };
  return `- [ ] ${o.title} %% pfc: ${JSON.stringify(meta)} %%`;
}

test('V010-57 每日重复判断与设置默认值：仅每 1 天算每日重复', () => {
  assert.equal(repeat.isDailyRepeatTask({ repeat: 'daily' }), true);
  assert.equal(repeat.isDailyRepeatTask({ repeat: null, repeatCfg: cfg('daily', 'day') }), true);
  assert.equal(repeat.isDailyRepeatTask({ repeat: null, repeatCfg: cfg('custom', 'day', { repeatEvery: 2 }) }), false);
  assert.equal(repeat.isDailyRepeatTask({ repeat: 'weekly' }), false);
  assert.equal(repeat.isDailyRepeatTask({ repeat: null }), false);
});

test('V010-57 设置页：规划与日程新增「月视图显示每日重复任务」开关，关闭后月视图隐藏每日重复预览、保留其他重复与原任务', async () => {
  const today = localToday();
  const env = await openPlugin({
    files: {
      'PFC/Todo.md': [
        taskLine({ id: 'r-daily', title: '每日复盘', scheduled: today, meta: { repeat: 'daily', repeatCfg: cfg('daily', 'day') } }),
        taskLine({ id: 'r-weekly', title: '每周例会', scheduled: today, meta: { repeat: 'weekly', repeatCfg: cfg('weekly', 'week') } }),
      ].join('\n') + '\n',
    },
  });
  try {
    const { root, win, app, plugin } = env;
    // 设置页开关存在且默认开启
    const tab = plugin._settingTabs[0];
    assert.ok(tab, '设置页已注册');
    tab.display();
    await flush(2);
    const settingsEl = tab.containerEl.querySelector('.pfc-settings');
    assert.ok(settingsEl, '设置页渲染');
    const toggle = settingsEl.querySelector('[data-setting="showDailyRepeatInMonth"]');
    assert.ok(toggle, '设置页有月视图每日重复开关');
    assert.equal(toggle.checked, true, '默认开启');
    const text = toggle.closest('.pfc-setting')?.textContent ?? settingsEl.textContent;
    assert.match(text, /月视图显示每日重复任务/);

    // 月视图：每日与每周重复预览都存在
    click(root.querySelector('[data-action="set-scope"][data-scope="schedule"]'), win);
    await flush(3);
    click(root.querySelector('[data-action="schedule-mode"][data-mode="month"]'), win);
    await flush(3);
    const monthDailyBefore = root.querySelectorAll('.pfc-schedule__event.is-repeat-preview[data-task-id="r-daily"]').length;
    const monthWeeklyBefore = root.querySelectorAll('.pfc-schedule__event.is-repeat-preview[data-task-id="r-weekly"]').length;
    assert.ok(monthDailyBefore >= 5, `默认月视图应显示每日重复预览（实际 ${monthDailyBefore}）`);
    assert.ok(monthWeeklyBefore >= 2, `月视图显示每周重复预览（实际 ${monthWeeklyBefore}）`);

    // 关闭开关：设置保存且月视图只隐藏每日重复预览
    toggle.checked = false;
    toggle.dispatchEvent(new win.Event('change', { bubbles: true }));
    await flush(6);
    assert.equal(app._pluginData.showDailyRepeatInMonth, false, '设置持久化');
    assert.equal(toggle.checked, false);
    const dailyPreviewsAfter = root.querySelectorAll('.pfc-schedule__event.is-repeat-preview[data-task-id="r-daily"]').length;
    const weeklyPreviewsAfter = root.querySelectorAll('.pfc-schedule__event.is-repeat-preview[data-task-id="r-weekly"]').length;
    assert.equal(dailyPreviewsAfter, 0, '关闭后月视图不再显示每日重复实例');
    assert.equal(weeklyPreviewsAfter, monthWeeklyBefore, '每周重复实例不受影响');
    const originalDaily = root.querySelector(`.pfc-schedule__month-cell[data-date="${today}"] .pfc-schedule__event[data-task-id="r-daily"]:not(.is-repeat-preview)`);
    assert.ok(originalDaily, '每日重复任务本身仍在原日期显示');
    // 月视图中有每日任务标题的只剩原任务 1 处（无未来实例）
    const dailyTitlesInMonth = [...root.querySelectorAll('.pfc-schedule__event[data-task-id="r-daily"]')].length;
    assert.equal(dailyTitlesInMonth, 1);

    // 再打开：预览恢复
    toggle.checked = true;
    toggle.dispatchEvent(new win.Event('change', { bubbles: true }));
    await flush(6);
    assert.equal(app._pluginData.showDailyRepeatInMonth, true);
    assert.ok(root.querySelectorAll('.pfc-schedule__event.is-repeat-preview[data-task-id="r-daily"]').length >= 5, '重新开启后预览恢复');
    tab.hide();
  } finally {
    await env.cleanup();
  }
});

test('V010-57 顶栏移除搜索与回收站；回收站移到左下角侧栏页脚（搜索/回收站/设置）并可打开', async () => {
  const env = await openPlugin({ files: { 'PFC/Todo.md': '' } });
  try {
    const { root, win } = env;
    const headerUtils = [...root.querySelectorAll('.pfc-header__util')].map((b) => b.dataset.action);
    assert.ok(!headerUtils.includes('toggle-search'), '顶栏不再有重复的搜索按钮');
    assert.ok(!headerUtils.includes('open-recently-deleted'), '顶栏不再有回收站按钮');
    const footer = root.querySelector('.pfc-sidebar__footer');
    const items = [...footer.querySelectorAll('.pfc-sidebar__footer-item')];
    assert.deepEqual(items.map((b) => b.dataset.action), ['open-search', 'open-recently-deleted', 'open-profile', 'open-plugin-settings']);
    assert.deepEqual(
      items.map((b) => b.querySelector('.pfc-nav-item__label').textContent),
      ['搜索', '回收站', '关于我', '设置'],
      '「关于我」入口位于回收站与设置之间',
    );
    const trashItem = footer.querySelector('.pfc-sidebar__footer-item[data-action="open-recently-deleted"]');
    assert.equal(trashItem.querySelector('.pfc-nav-item__label').textContent, '回收站');
    assert.ok(trashItem.querySelector('.svg-icon[data-icon="trash-2"]'), '回收站图标使用 trash-2');
    // 点击左下角回收站打开弹窗
    click(trashItem, win);
    await flush(2);
    assert.ok(root.querySelector('[role="dialog"][aria-label="回收站（最近删除）"]'), '回收站弹窗打开');
    click(root.querySelector('[data-action="close-recently-deleted"]'), win);
    await flush(2);
    // 左下角搜索仍可用
    click(root.querySelector('.pfc-sidebar__footer-item[data-action="open-search"]'), win);
    await flush(2);
    assert.ok(root.querySelector('[data-role="search-input"]'), '搜索栏可打开');
  } finally {
    await env.cleanup();
  }
});

test('V010-57 收件箱：任务归类到项目后立即移出收件箱并更新徽标，项目视图可见', async () => {
  const env = await openPlugin({
    files: {
      'PFC/Todo.md': [
        taskLine({ id: 'i1', title: '无项目待办' }),
        taskLine({ id: 'i2', title: '项目待办', project: '工作' }),
      ].join('\n') + '\n',
    },
    pluginData: {
      defaultTagsSeeded: true,
      projectEntities: [{ name: '工作', color: 'blue', archived: false, status: 'active' }],
      tagEntities: [],
    },
  });
  try {
    const { root, win, app } = env;
    const inboxBtn = root.querySelector('[data-action="set-scope"][data-scope="inbox"]');
    click(inboxBtn, win);
    await flush(3);
    const titles = () => [...root.querySelectorAll('.pfc-task .pfc-task__title')].map((e) => e.textContent.trim());
    assert.deepEqual(titles(), ['无项目待办'], '收件箱仅显示无项目任务');
    assert.equal(root.querySelector('[data-action="set-scope"][data-scope="inbox"] .pfc-nav-item__count').textContent, '1');

    // 打开详情栏把 i1 归类到项目「工作」
    click(root.querySelector('.pfc-task[data-task-id="i1"] [data-action="toggle-detail"]'), win);
    await flush(3);
    const projectInput = root.querySelector('[data-drawer-field="project"]');
    assert.ok(projectInput);
    projectInput.value = '工作';
    projectInput.dispatchEvent(new win.Event('change', { bubbles: true }));
    await flush(6);
    assert.equal(titles().includes('无项目待办'), false, '归类项目后从收件箱列表移除');
    assert.equal(root.querySelector('.pfc-task[data-task-id="i1"]'), null, '收件箱不再显示该任务');
    assert.equal(root.querySelector('[data-action="set-scope"][data-scope="inbox"] .pfc-nav-item__count'), null, '收件箱徽标清空');
    const line = app._files.get('PFC/Todo.md').split('\n').find((l) => l.includes('"pfc_id":"i1"'));
    assert.match(line, /"project":"工作"/, '项目写入任务 Markdown');
    // 项目视图可见
    click(root.querySelector('[data-action="select-project"][data-project="工作"]'), win);
    await flush(3);
    assert.ok(root.querySelector('.pfc-task[data-task-id="i1"]'), '项目视图中可见');
  } finally {
    await env.cleanup();
  }
});

test('V010-57 收件箱：把待办拖到侧栏项目即归类并移出收件箱', async () => {
  const env = await openPlugin({
    files: { 'PFC/Todo.md': taskLine({ id: 'd1', title: '拖拽归类待办' }) + '\n' },
    pluginData: {
      defaultTagsSeeded: true,
      projectEntities: [{ name: '工作', color: 'blue', archived: false, status: 'active' }],
      tagEntities: [],
    },
  });
  try {
    const { root, win, app } = env;
    click(root.querySelector('[data-action="set-scope"][data-scope="inbox"]'), win);
    await flush(3);
    assert.ok(root.querySelector('.pfc-task[data-task-id="d1"]'), '收件箱显示待办');
    const source = root.querySelector('.pfc-task[data-task-id="d1"]');
    const target = root.querySelector('[data-action="select-project"][data-project="工作"]');
    assert.ok(target, '侧栏有项目入口');
    const fireDrag = (el, type, y = 0) => {
      const ev = new win.Event(type, { bubbles: true, cancelable: true });
      Object.defineProperty(ev, 'clientY', { value: y });
      el.dispatchEvent(ev);
    };
    fireDrag(source, 'dragstart');
    fireDrag(target, 'dragover', 0);
    fireDrag(target, 'drop', 0);
    await flush(8);
    assert.equal(root.querySelector('.pfc-task[data-task-id="d1"]'), null, '拖拽归类后收件箱不再显示');
    const line = app._files.get('PFC/Todo.md').split('\n').find((l) => l.includes('"pfc_id":"d1"'));
    assert.match(line, /"project":"工作"/, '项目写入任务 Markdown');
    click(root.querySelector('[data-action="select-project"][data-project="工作"]'), win);
    await flush(3);
    assert.ok(root.querySelector('.pfc-task[data-task-id="d1"]'), '项目视图出现该待办');
  } finally {
    await env.cleanup();
  }
});