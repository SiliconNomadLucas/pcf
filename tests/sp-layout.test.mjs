// V010-09 SP 界面布局与交互复刻：左侧导航、头部、居中任务列、侧栏项目/标签筛选、
// 分区折叠、侧栏收起/展开、页脚设置入口与占位提示（经真实 main.ts 装配）。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  click,
  flush,
  localTodayWithBoundary,
  mousedown,
  openPlugin,
  pressKey,
  setInputValue,
} from './helpers/plugin-harness.mjs';

function mdLine(o) {
  const meta = {
    pfc_id: o.id,
    project: o.project ?? null,
    priority: null,
    scheduled: o.scheduled ?? null,
    due: null,
    tags: o.tags ?? [],
    created: '2026-12-01T00:00:00.000Z',
    completedAt: null,
    parent: null,
  };
  const body = [o.title, ...(o.tags ?? []).map((t) => `#${t}`)]
    .concat(o.scheduled ? [`⏳ ${o.scheduled}`] : [])
    .join(' ');
  return `- [ ] ${body} %% pfc: ${JSON.stringify(meta)} %%`;
}

test('SP 布局：左侧栏导航/分区 + 头部标题与绿色添加按钮 + 居中主区', async () => {
  const today = localTodayWithBoundary();
  const env = await openPlugin({
    files: {
      'PFC/Todo.md': [mdLine({ id: 't1', title: '今日任务', scheduled: today }), ''].join('\n'),
    },
  });
  try {
    const { root, win, app } = env;

    // 三段式骨架：侧栏 + 主区
    const shell = root.querySelector('.pfc-shell');
    assert.ok(shell);
    const sidebar = shell.querySelector(':scope > .pfc-sidebar');
    const main = shell.querySelector(':scope > .pfc-main');
    assert.ok(sidebar && main);
    assert.ok(main.querySelector(':scope > .pfc-toolbar.pfc-toolbar'));
    assert.ok(main.querySelector(':scope > .pfc-list'));

    // 顶部主范围：今天 / 收件箱 / 规划表 / 日程 + 行程时间轴入口（不再有“习惯”占位入口）
    const primary = Array.from(sidebar.querySelectorAll('.pfc-nav > .pfc-nav-item'));
    assert.deepEqual(
      primary.map((b) => b.querySelector('.pfc-nav-item__label')?.textContent),
      ['今天', '收件箱', '规划表', '日程', '行程时间轴'],
    );
    assert.equal(primary[4].dataset.action, 'open-timeline');
    assert.equal(primary[0].getAttribute('aria-selected'), 'true');
    assert.equal(primary[0].classList.contains('is-active'), true);
    assert.equal(primary[1].querySelector('.pfc-nav-item__count').textContent, '1', '收件箱徽标显示无项目未完成任务数');
    assert.equal(primary[3].dataset.action, 'set-scope');
    assert.equal(primary[3].dataset.scope, 'schedule');
    assert.equal(sidebar.textContent.includes('习惯'), false, '侧栏不再有习惯入口');
    // 视图分区补齐真实入口：默认视图（艾森豪威尔矩阵 + 看板，标签规则驱动）与创建视图按钮
    const viewsSection = sidebar.querySelector('.pfc-sidebar__section[data-sidebar-section="views"]');
    assert.ok(viewsSection.querySelector('[data-action="open-create-board"]'), '视图分区含“创建视图”');
    const viewBoardIds = Array.from(viewsSection.querySelectorAll('[data-action="select-board"]')).map(
      (b) => b.dataset.boardId,
    );
    assert.deepEqual(viewBoardIds, ['EISENHOWER_MATRIX', 'KANBAN_DEFAULT']);

    // 头部：范围图标 + 标题 + 日期副标题 + 绿色圆添加按钮（带 SP tooltip）+ 工具图标
    const header = main.querySelector('.pfc-toolbar');
    assert.equal(header.querySelector('.pfc-toolbar__heading').textContent, '今天');
    assert.match(header.querySelector('.pfc-toolbar__sub').textContent, new RegExp(today));
    assert.ok(header.querySelector('.pfc-toolbar__icon .pfc-icon, .pfc-toolbar__icon .svg-icon'));
    const addBtn = header.querySelector('.pfc-icon-btn--primary[data-action="open-add"]');
    assert.ok(addBtn, '绿色圆形添加按钮');
    assert.equal(addBtn.getAttribute('data-tooltip'), '添加新任务');
    assert.ok(!/Shift\+A/.test(addBtn.getAttribute('aria-label') ?? ''), '不再残留已移除的 Shift+A 提示');
    assert.equal(header.querySelectorAll('[data-action="open-add"]').length, 1, '右上角只保留一个添加任务按钮');
    assert.equal(header.querySelector('.pfc-header__plus'), null, '不再有重复的加号添加按钮');
    const headerSoonIcons = Array.from(header.querySelectorAll('.pfc-header__action[data-action="open-soon"]'));
    assert.deepEqual(headerSoonIcons, [], '顶栏不再显示关联占位图标');
    assert.equal(header.querySelector('.pfc-header__action[data-action="open-task-notes"]'), null, '顶栏不再显示任务笔记图标');
    for (const action of ['open-focus', 'toggle-timer-selected', 'open-reminders']) {
      assert.ok(header.querySelector(`.pfc-header__action[data-action="${action}"]`), `顶栏应有真实入口 ${action}`);
    }
    const agentBtn = header.querySelector('[data-role="open-agent-panel-btn"]');
    const viewOptionsBtn = header.querySelector('[data-action="toggle-view-panel"]');
    assert.ok(agentBtn && viewOptionsBtn, '今天视图右上角应有 Agent 按钮与视图选项按钮');
    const toolbarButtons = [...header.querySelectorAll('.pfc-toolbar__actions > button')];
    assert.equal(
      toolbarButtons.indexOf(viewOptionsBtn),
      toolbarButtons.indexOf(agentBtn) + 1,
      'Agent 建议按钮紧挨视图选项图标',
    );

    // 视图/项目/标签分区（不再显示“即将推出”占位功能）
    const sectionTitles = Array.from(sidebar.querySelectorAll('.pfc-sidebar__section .pfc-sidebar__section-title')).map(
      (e) => e.textContent,
    );
    assert.deepEqual(sectionTitles, ['视图', '项目', '标签']);
    assert.ok(sidebar.querySelector('.pfc-sidebar__section[data-sidebar-section="views"] .pfc-nav-item[data-scope="all"]'), '视图分区含“全部”');
    assert.equal(sidebar.querySelectorAll('.pfc-sidebar__section[data-sidebar-section="projects"] .pfc-nav-item').length, 0);
    assert.equal(sidebar.querySelectorAll('.pfc-sidebar__section[data-sidebar-section="tags"] .pfc-nav-item').length, 0);
    assert.equal(sidebar.querySelector('.pfc-placeholders'), null, '侧栏不显示“即将推出”分区');
    assert.equal(sidebar.querySelectorAll('.pfc-placeholder-btn').length, 0);

    // 页脚：搜索 / 回收站 / 关于我 / 设置
    const footerLabels = Array.from(sidebar.querySelectorAll('.pfc-sidebar__footer .pfc-sidebar__footer-item')).map(
      (b) => b.querySelector('.pfc-nav-item__label').textContent,
    );
    assert.deepEqual(footerLabels, ['搜索', '回收站', '关于我', '设置']);

    // 绿色按钮打开底部悬浮 Add bar，Enter 仍可连续添加；提交按钮可点击
    click(root.querySelector('.pfc-header__add'), win);
    await flush(2);
    const bar = root.querySelector('.pfc-main > .pfc-add-bar');
    assert.ok(bar, 'Add bar 挂在主区（悬浮底部）');
    let input = bar.querySelector('[data-role="add-input"]');
    setInputValue(input, '新布局任务', win, 'input');
    click(bar.querySelector('[data-action="submit-add"]'), win);
    await flush(4);
    assert.ok(root.textContent.includes('新布局任务'));
    assert.ok(app._files.get('PFC/Todo.md').includes('新布局任务'));
    pressKey(root.querySelector('[data-role="add-input"]'), win, 'Escape');
    await flush(2);
  } finally {
    await env.cleanup();
  }
});

test('SP 侧栏交互：项目/标签列表筛选、分区折叠、侧栏收起/展开、页脚设置（无未开发占位入口）', async () => {
  const today = localTodayWithBoundary();
  const env = await openPlugin({
    files: {
      'PFC/Todo.md': [
        mdLine({ id: 'p1', title: '工作安排', scheduled: today, project: '工作', tags: ['a'] }),
        mdLine({ id: 'p2', title: '家里事务', scheduled: today, project: '生活', tags: ['b'] }),
        '',
      ].join('\n'),
    },
  });
  try {
    const { root, win, view } = env;

    // 项目列表（真实项目，动态列出）与点击筛选
    let projectItems = Array.from(root.querySelectorAll('[data-action="select-project"]'));
    assert.deepEqual(projectItems.map((b) => b.dataset.project), ['工作', '生活']);
    click(root.querySelector('[data-action="select-project"][data-project="工作"]'), win);
    await flush(2);
    assert.equal(root.querySelector('.pfc-toolbar__heading').textContent, '项目 · 工作');
    assert.ok(root.querySelector('[data-action="select-project"][data-project="工作"]').classList.contains('is-active'));
    assert.ok(root.textContent.includes('工作安排') && !root.textContent.includes('家里事务'));
    // 再点一次同一项目回到今天
    click(root.querySelector('[data-action="select-project"][data-project="工作"]'), win);
    await flush(2);
    assert.equal(root.querySelector('.pfc-toolbar__heading').textContent, '今天');

    // 标签列表仅展示；点击标签不影响当前视图（V010-47）
    let tagItems = Array.from(root.querySelectorAll('[data-action="select-tag"]'));
    assert.deepEqual(tagItems.map((b) => b.dataset.tag), ['a', 'b']);
    const headingBeforeTagClick = root.querySelector('.pfc-toolbar__heading').textContent;
    click(root.querySelector('[data-action="select-tag"][data-tag="b"]'), win);
    await flush(2);
    assert.equal(root.querySelector('.pfc-toolbar__tag-filter'), null, '点击标签不设置标签筛选');
    assert.equal(root.querySelector('.pfc-toolbar__heading').textContent, headingBeforeTagClick, '视图标题不变');
    assert.equal(
      root.querySelector('[data-action="select-tag"][data-tag="b"]').classList.contains('is-active'),
      false,
      '点击标签不高亮当前标签',
    );
    assert.ok(root.textContent.includes('工作安排') && root.textContent.includes('家里事务'), '当前视图任务不受影响');

    // 分区默认折叠（V010-29）；点击后展开，再点折叠
    const section = root.querySelector('.pfc-sidebar__section[data-sidebar-section="projects"]');
    assert.ok(section.classList.contains('is-collapsed'), '首次打开项目分区默认折叠');
    assert.equal(section.querySelector('.pfc-sidebar__section-toggle').getAttribute('aria-expanded'), 'false');
    click(section.querySelector('.pfc-sidebar__section-toggle'), win);
    await flush(2);
    assert.equal(root.querySelector('.pfc-sidebar__section[data-sidebar-section="projects"]').classList.contains('is-collapsed'), false);
    click(root.querySelector('.pfc-sidebar__section[data-sidebar-section="projects"] .pfc-sidebar__section-toggle'), win);
    await flush(2);
    assert.ok(root.querySelector('.pfc-sidebar__section[data-sidebar-section="projects"]').classList.contains('is-collapsed'));

    // 侧栏收起 → 头部菜单可恢复
    click(root.querySelector('.pfc-sidebar__collapse[data-action="toggle-sidebar"]'), win);
    await flush(2);
    assert.ok(root.classList.contains('is-sidebar-collapsed'));
    const menuBtn = root.querySelector('.pfc-header__menu[data-action="toggle-sidebar"]');
    assert.ok(menuBtn);
    click(menuBtn, win);
    await flush(2);
    assert.equal(root.classList.contains('is-sidebar-collapsed'), false);

    // 侧栏新建项目文件夹已是真实入口（V010-35）：打开创建弹窗，Esc 可关闭
    const folderBtn = root.querySelector('.pfc-sidebar__section[data-sidebar-section="projects"] [data-action="open-create-folder"]');
    assert.ok(folderBtn, '侧栏提供新建项目文件夹入口');
    click(folderBtn, win);
    await flush(2);
    const folderDialog = root.querySelector('[data-role="folder-dialog"]');
    assert.ok(folderDialog, '点击新建项目文件夹打开弹窗');
    assert.ok(folderDialog.querySelector('[data-folder-title]'));
    pressKey(root, win, 'Escape');
    await flush(2);
    assert.equal(root.querySelector('[data-role="folder-dialog"]'), null);

    // V010-29：已移除快捷键帮助入口与面板
    assert.equal(root.querySelector('.pfc-sidebar__footer-item[data-action="open-shortcut-help"]'), null);

    // 页脚“设置”调用宿主打开插件设置页
    let openedSettings = 0;
    view.services.openPluginSettings = () => {
      openedSettings += 1;
    };
    click(root.querySelector('.pfc-sidebar__footer-item[data-action="open-plugin-settings"]'), win);
    await flush(2);
    assert.equal(openedSettings, 1);

    // 界面不再显示“即将推出”占位入口
    assert.equal(root.querySelector('.pfc-placeholders'), null);
    assert.equal(root.querySelector('.pfc-placeholder-btn'), null);

    // 点击侧栏外区域不误触列表动作（但 mousedown 外部关闭 Add bar 仍正常）
    click(root.querySelector('.pfc-toolbar__heading'), win);
    mousedown(root.querySelector('.pfc-toolbar__heading'), win);
    await flush(1);
    assert.equal(root.querySelector('.pfc-drawer'), null);
  } finally {
    await env.cleanup();
  }
});

test('今天视图右上角 Agent 按钮：原地弹出 Agent 建议窗口，不切换视图', async () => {
  const env = await openPlugin({ files: { 'PFC/Todo.md': '' } });
  try {
    const { root, win } = env;
    const agentBtn = root.querySelector('.pfc-toolbar [data-role="open-agent-panel-btn"]');
    assert.ok(agentBtn, '今天视图顶栏应有 Agent 按钮');
    click(agentBtn, win);
    await flush(5);
    assert.equal(root.querySelector('[data-role="embedded-timeline"]'), null, '不切换到行程时间轴模块');
    const overlayHost = win.document.querySelector('.pfc-agent-overlay-host');
    assert.ok(overlayHost, '今天视图上以浮层方式挂载 Agent 弹窗');
    const agentModal = overlayHost.querySelector('[data-role="tl-agent-modal"]');
    assert.ok(agentModal && agentModal.hidden === false, 'Agent 建议窗口应直接弹出');
    assert.ok(agentModal.querySelector('[data-role="tl-agent-panel"]'));
    click(overlayHost.querySelector('[data-action="tl-agent-close"]'), win);
    await flush(2);
    assert.equal(win.document.querySelector('.pfc-agent-overlay-host'), null, '关闭后卸载浮层');
    // 再次打开后点击遮罩同样关闭
    click(root.querySelector('.pfc-toolbar [data-role="open-agent-panel-btn"]'), win);
    await flush(5);
    const hostAgain = win.document.querySelector('.pfc-agent-overlay-host');
    assert.ok(hostAgain, '可重复打开 Agent 浮层');
    const modalAgain = hostAgain.querySelector('[data-role="tl-agent-modal"]');
    click(modalAgain, win);
    await flush(2);
    assert.equal(win.document.querySelector('.pfc-agent-overlay-host'), null, '点击遮罩关闭浮层');
  } finally {
    await env.cleanup();
  }
});
