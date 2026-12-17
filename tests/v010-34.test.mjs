// V010-34：顶栏移除任务笔记/关联、日程时间轴拖拽移动与拉伸、完成一天单关闭按钮与固定窗口尺寸。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { click, flush, localTodayWithBoundary, openPlugin } from './helpers/plugin-harness.mjs';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const compactCss = readFileSync(path.join(rootDir, 'styles.css'), 'utf8').replace(/[ \t\r\n]+/g, ' ');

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
    completedAt: null,
    parent: null,
    ...extra,
  };
  const body = [o.title, o.scheduled ? `⏳ ${o.scheduled}` : '', o.due ? `📅 ${o.due}` : '']
    .filter(Boolean)
    .join(' ');
  return `- [ ] ${body} %% pfc: ${JSON.stringify(meta)} %%`;
}

function lineMeta(raw, id) {
  const line = raw.split('\n').find((l) => l.includes(`"pfc_id":"${id}"`));
  assert.ok(line, `找不到任务 ${id}`);
  return { line, meta: JSON.parse(line.match(/%% pfc: (\{.*\}) %%/)[1]) };
}

function mouseDrag(win, startEl, fromX, fromY, toX, toY) {
  startEl.dispatchEvent(new win.MouseEvent('mousedown', {
    bubbles: true,
    cancelable: true,
    button: 0,
    clientX: fromX,
    clientY: fromY,
  }));
  win.document.dispatchEvent(new win.MouseEvent('mousemove', {
    bubbles: true,
    cancelable: true,
    button: 0,
    clientX: toX,
    clientY: toY,
  }));
  win.document.dispatchEvent(new win.MouseEvent('mouseup', {
    bubbles: true,
    cancelable: true,
    button: 0,
    clientX: toX,
    clientY: toY,
  }));
}

test('V010-34 顶栏不再显示任务笔记/关联；完成一天的窗口固定尺寸且只有一个关闭按钮', async () => {
  const today = localTodayWithBoundary();
  const env = await openPlugin({
    files: {
      'PFC/Todo.md': [
        md({ id: 'a1', title: '今日任务', scheduled: today }),
        md({ id: 'a2', title: '已完成任务', scheduled: today, done: true }),
      ].join('\n'),
    },
  });
  try {
    const { root, win } = env;
    const actions = root.querySelector('.pfc-toolbar__actions');
    assert.ok(actions);
    assert.equal(actions.querySelector('[data-action="open-task-notes"]'), null, '右上角不再有任务笔记图标');
    assert.equal(actions.querySelector('[data-action="open-soon"]'), null, '右上角不再有关联占位图标');
    assert.equal(actions.querySelector('.svg-icon[data-icon="sticky-note"]'), null);
    assert.equal(actions.querySelector('.svg-icon[data-icon="link"]'), null);
    const viewsBody = root.querySelector('.pfc-sidebar__section[data-sidebar-section="views"]');
    const firstView = viewsBody?.querySelector('.pfc-nav-item, .pfc-view-row__nav');
    assert.equal(firstView?.dataset.scope, 'all', '侧栏「全部」视图排在第一位（艾森豪威尔矩阵之前）');
    assert.equal(firstView?.querySelector('.pfc-nav-item__label')?.textContent, '全部');
    for (const action of ['open-add', 'open-focus', 'toggle-timer-selected', 'open-reminders']) {
      assert.ok(actions.querySelector(`[data-action="${action}"]`), `保留真实可用入口 ${action}`);
    }

    click(root.querySelector('[data-action="open-finish-day"]'), win);
    await flush(3);
    const page = root.querySelector('[data-role="finish-day-dialog"]');
    assert.ok(page);
    const closeButtons = root.querySelectorAll('[data-action="close-finish-day"]');
    assert.equal(closeButtons.length, 1, '完成一天页面只剩一个关闭按钮');
    assert.ok(closeButtons[0].classList.contains('pfc-daily-summary__close'));
    assert.equal(root.querySelector('.pfc-daily-summary__close-btn'), null);
    assert.equal(root.querySelector('.pfc-daily-summary__actions [data-action="close-finish-day"]'), null);
    assert.equal(root.querySelector('.pfc-toolbar__back[data-action="close-finish-day"]'), null);

    // 三个标签页使用同一个固定尺寸卡片，内容区独立滚动
    for (const tab of ['review', 'eval', 'tomorrow']) {
      click(root.querySelector(`[data-action="finish-day-tab"][data-tab="${tab}"]`), win);
      await flush(2);
      assert.ok(root.querySelector('[data-role="finish-day-dialog"] .pfc-daily-summary__inner'));
      assert.equal(root.querySelectorAll('[data-action="close-finish-day"]').length, 1, `${tab} 标签页仍只有一个关闭按钮`);
    }
    const innerRule = compactCss.match(/\.pfc-app \.pfc-daily-summary__inner \{([^}]*)\}/)?.[1] ?? '';
    assert.match(innerRule, /height: min\(88vh, 760px\)/, '固定窗口高度，不随标签页内容变化');
    assert.match(innerRule, /overflow: hidden/, '窗口本身不撑高');
    const contentRule = compactCss.match(/\.pfc-app \.pfc-daily-summary__content \{([^}]*)\}/)?.[1] ?? '';
    assert.match(contentRule, /flex: 1 1 auto/, '内容区占据剩余空间');
    assert.match(contentRule, /overflow-y: auto/, '内容过长时在内容区内部滚动');
  } finally {
    await env.cleanup();
  }
});

test('V010-34 日程时间轴：拖拽移动任务时间段、底部手柄拉伸时长并写回 Markdown', async () => {
  const today = localTodayWithBoundary();
  const env = await openPlugin({
    files: {
      'PFC/Todo.md': [
        md({ id: 't1', title: '晨会', scheduled: today, scheduledTime: '09:00', timeEstimate: 60 }),
        md({ id: 't2', title: '截止任务', due: today, dueTime: '18:00', timeEstimate: 30 }),
      ].join('\n'),
    },
  });
  try {
    const { root, win, app } = env;
    click(root.querySelector('[data-action="set-scope"][data-scope="schedule"]'), win);
    await flush(3);

    // 日视图：拖动移动 1 小时（56px）
    let ev = root.querySelector('.pfc-schedule__event[data-task-id="t1"]');
    assert.ok(ev, '日视图有时间块');
    assert.ok(ev.classList.contains('pfc-schedule__event--timed'));
    assert.ok(ev.querySelector('[data-schedule-resize]'), '时间块带底部缩放手柄');
    mouseDrag(win, ev.querySelector('.pfc-schedule__event-title'), 40, 100, 40, 156);
    await flush(6);
    let parsed = lineMeta(app._files.get('PFC/Todo.md'), 't1');
    assert.equal(parsed.meta.scheduledTime, '10:00', '下拖 56px → 09:00 变 10:00');
    assert.equal(parsed.meta.scheduled, today, '日内移动不改变日期');
    assert.equal(root.querySelector('[data-hour="10"] .pfc-schedule__event-title')?.textContent, '晨会', '重绘后移到 10:00 槽');
    assert.equal(root.querySelector('.pfc-drawer'), null, '拖动不应误触打开详情栏');

    // 日视图：拖动底部手柄拉伸 30 分钟（28px）
    ev = root.querySelector('.pfc-schedule__event[data-task-id="t1"]');
    mouseDrag(win, ev.querySelector('[data-schedule-resize]'), 40, 200, 40, 228);
    await flush(6);
    parsed = lineMeta(app._files.get('PFC/Todo.md'), 't1');
    assert.equal(parsed.meta.timeEstimate, 90, '拉伸 28px → 60 分钟变 90 分钟');
    assert.equal(parsed.meta.scheduledTime, '10:00');
    assert.equal(root.querySelector('.pfc-drawer'), null);
    ev = root.querySelector('.pfc-schedule__event[data-task-id="t1"]');
    assert.equal(ev.style.height, '84px', '日视图拖拽拉伸时时间块高度同步变化（90 分钟 = 84px）');

    // 截止日期锚点：移动截止任务时间只改 dueTime
    ev = root.querySelector('.pfc-schedule__event[data-task-id="t2"]');
    mouseDrag(win, ev.querySelector('.pfc-schedule__event-title'), 40, 300, 40, 356);
    await flush(6);
    parsed = lineMeta(app._files.get('PFC/Todo.md'), 't2');
    assert.equal(parsed.meta.dueTime, '19:00', '截止任务 18:00 下拖 1 小时变 19:00');
    assert.equal(parsed.meta.due, today);
    assert.equal(parsed.meta.scheduledTime, undefined);

    // 周视图：拖动 1 小时并拉伸 1 小时，位置/高度随数据更新
    click(root.querySelector('[data-action="schedule-mode"][data-mode="week"]'), win);
    await flush(3);
    ev = root.querySelector(`.pfc-schedule__week-track[data-date="${today}"] .pfc-schedule__event[data-task-id="t1"]`);
    assert.ok(ev);
    assert.equal(ev.style.top, '168px', '10:00 位于时间轴 168px（(10-7)*56）');
    mouseDrag(win, ev.querySelector('.pfc-schedule__event-title'), 40, 100, 40, 156);
    await flush(6);
    parsed = lineMeta(app._files.get('PFC/Todo.md'), 't1');
    assert.equal(parsed.meta.scheduledTime, '11:00');
    ev = root.querySelector(`.pfc-schedule__week-track[data-date="${today}"] .pfc-schedule__event[data-task-id="t1"]`);
    assert.equal(ev.style.top, '224px', '11:00 位于 224px');
    mouseDrag(win, ev.querySelector('[data-schedule-resize]'), 40, 260, 40, 316);
    await flush(6);
    parsed = lineMeta(app._files.get('PFC/Todo.md'), 't1');
    assert.equal(parsed.meta.timeEstimate, 150, '周视图下拖 56px → 90 分钟变 150 分钟');
    ev = root.querySelector(`.pfc-schedule__week-track[data-date="${today}"] .pfc-schedule__event[data-task-id="t1"]`);
    assert.equal(ev.style.height, '140px', '150 分钟按 56px/小时显示为 140px');
  } finally {
    await env.cleanup();
  }
});