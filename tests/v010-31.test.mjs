// V010-31：右键菜单原生紧凑风格 + 二级子菜单 + 视口回弹定位；详情栏去顶部重复按钮；单击任务不弹详情。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { click, flush, openPlugin } from './helpers/plugin-harness.mjs';

const TODAY = (() => {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
})();

function taskLine(id, title, meta = {}) {
  const base = {
    pfc_id: id,
    project: null,
    priority: null,
    scheduled: TODAY,
    due: null,
    tags: [],
    created: '2026-12-01T00:00:00.000Z',
    completedAt: null,
    parent: null,
    ...meta,
  };
  return `- [ ] ${title} %% pfc: ${JSON.stringify(base)} %%`;
}

test('V010-31 右键菜单：紧凑图标菜单 + 二级子菜单可展开 + 无快捷键提示 + 视口边缘回弹', async () => {
  const env = await openPlugin({
    files: { 'PFC/Todo.md': taskLine('t1', '菜单任务', { priority: 'high', tags: ['工作'] }) + '\n' },
    pluginData: { dayBoundary: '00:00' },
  });
  try {
    const { root, win } = env;
    const row = root.querySelector('.pfc-task[data-task-id="t1"]');
    row.dispatchEvent(new win.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 1270, clientY: 790 }));
    await flush(2);
    const menu = root.querySelector('[data-role="context-menu"]');
    assert.ok(menu, '右键菜单打开');
    // 视口边缘回弹：不会贴着右/下边缘溢出
    const left = parseInt(menu.style.left, 10);
    const top = parseInt(menu.style.top, 10);
    assert.ok(left <= 1280 - 232 - 8, `右边缘回弹 x=${left}`);
    assert.ok(top <= 800 - 360 - 8, `下边缘回弹 y=${top}`);
    assert.ok(left >= 8 && top >= 8);
    // 原生菜单项：带图标和文字，不再堆叠成表单
    const items = Array.from(menu.querySelectorAll('.pfc-context-menu__body > .pfc-context-menu__item'));
    assert.ok(items.length >= 10, '主菜单为单列菜单项');
    assert.ok(menu.querySelector('.pfc-context-menu__item[data-ctx-action="toggle-done"] .svg-icon'), '菜单项带图标');
    assert.equal(menu.querySelectorAll('.pfc-context-menu__shortcut').length, 0, '移除快捷键提示（本项目无快捷键）');
    assert.equal(menu.textContent.includes('Ctrl+D'), false);
    assert.equal(menu.textContent.includes('Backspace'), false);
    // 二级子菜单默认隐藏，点击后展开
    const scheduleTrigger = menu.querySelector('[data-ctx-submenu="schedule"]');
    assert.ok(scheduleTrigger);
    const schedulePanel = menu.querySelector('.pfc-context-menu__subpanel[data-panel="schedule"]');
    assert.ok(schedulePanel);
    assert.equal(schedulePanel.classList.contains('is-open'), false);
    click(scheduleTrigger, win);
    await flush(2);
    const menu2 = root.querySelector('[data-role="context-menu"]');
    const schedulePanel2 = menu2.querySelector('.pfc-context-menu__subpanel[data-panel="schedule"]');
    assert.equal(schedulePanel2.classList.contains('is-open'), true, '点击子菜单行展开计划面板');
    assert.equal(menu2.querySelector('[data-ctx-submenu="schedule"]').classList.contains('is-active'), true);
    assert.ok(schedulePanel2.querySelector('[data-ctx-action="set-date"][data-value="next-week"]'));
    // 再点一次收起
    click(menu2.querySelector('[data-ctx-submenu="schedule"]'), win);
    await flush(2);
    assert.equal(
      root.querySelector('.pfc-context-menu__subpanel[data-panel="schedule"]').classList.contains('is-open'),
      false,
    );
    // 其余子菜单保留原有动作
    const menu3 = root.querySelector('[data-role="context-menu"]');
    assert.ok(menu3.querySelector('[data-ctx-action="set-priority"][data-value="high"]'));
    assert.ok(menu3.querySelector('[data-ctx-action="toggle-tag"][data-tag="工作"]'));
    assert.ok(menu3.querySelector('[data-ctx-action="set-estimate"][data-value="30"]'));
    assert.ok(menu3.querySelector('[data-ctx-project]'));
    assert.ok(menu3.querySelector('[data-ctx-action="move-task"][data-value="bottom"]'));
    assert.ok(menu3.querySelector('[data-ctx-new-tag]'));
  } finally {
    await env.cleanup();
  }
});

test('V010-31 详情栏移除顶部重复按钮，单击任务不弹详情，仅行尾详情按钮/右键打开详情', async () => {
  const env = await openPlugin({
    files: { 'PFC/Todo.md': taskLine('t2', '任务二') + '\n' },
    pluginData: { dayBoundary: '00:00' },
  });
  try {
    const { root, win } = env;
    click(root.querySelector('.pfc-task[data-task-id="t2"] .pfc-task__main'), win);
    await flush(2);
    assert.equal(root.querySelector('.pfc-drawer'), null, '单击任务不弹出详情');
    click(root.querySelector('.pfc-task[data-task-id="t2"] [data-action="toggle-detail"]'), win);
    await flush(2);
    const drawer = root.querySelector('.pfc-drawer[data-task-id="t2"]');
    assert.ok(drawer, '行尾详情按钮打开详情');
    assert.equal(drawer.querySelector('.pfc-drawer__header'), null, '详情顶部无重复快捷按钮');
    assert.equal(drawer.querySelector('.pfc-drawer__actions'), null);
    assert.ok(drawer.querySelector('.pfc-drawer__footer [data-action="close-drawer"]'), '底部保留关闭按钮');
    assert.ok(drawer.querySelector('.pfc-drawer__footer [data-action="request-delete"]'), '底部保留删除按钮');
    click(drawer.querySelector('.pfc-drawer__footer [data-action="close-drawer"]'), win);
    await flush(2);
    assert.equal(root.querySelector('.pfc-drawer'), null);
    // 右键菜单「打开详情」仍可用
    root.querySelector('.pfc-task[data-task-id="t2"]').dispatchEvent(
      new win.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 40, clientY: 40 }),
    );
    await flush(2);
    click(root.querySelector('[data-role="context-menu"] [data-ctx-action="open-drawer"]'), win);
    await flush(2);
    assert.ok(root.querySelector('.pfc-drawer[data-task-id="t2"]'), '右键菜单打开详情');
  } finally {
    await env.cleanup();
  }
});