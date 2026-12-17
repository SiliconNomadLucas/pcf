import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  click,
  flush,
  inputText,
  localTodayWithBoundary,
  openPlugin,
  setInputValue,
  shiftDate,
} from './helpers/plugin-harness.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const css = readFileSync(path.join(root, 'styles.css'), 'utf8');
const compactCss = css.replace(/[ \t\r\n]+/g, ' ');

const md = (o) => {
  const extra = {};
  for (const k of ['notes', 'timeEstimate', 'timeSpent']) {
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
    completedAt: o.done ? (o.completedAt ?? new Date().toISOString()) : null,
    archived: o.archived ?? false,
    parent: o.parent ?? null,
    ...extra,
  };
  return `- [${o.done ? 'x' : ' '}] ${o.title} %% pfc: ${JSON.stringify(meta)} %%`;
};
const mdFile = (rows) => rows.map(md).join('\n') + '\n';

test('V010-24 顶栏添加按钮为加号；Add 弹窗复位宽度居中；结束一天仅保留一个关闭按钮且不结束一天', async () => {
  const today = localTodayWithBoundary();
  const env = await openPlugin({
    files: { 'PFC/Todo.md': mdFile([{ id: 'a1', title: '今日任务', scheduled: today }]) },
    pluginData: { dayBoundary: '04:00' },
  });
  try {
    const { root: view, win } = env;
    const addBtn = view.querySelector('.pfc-header__add[data-action="open-add"]');
    assert.ok(addBtn);
    assert.ok(addBtn.querySelector('.svg-icon[data-icon="plus"]'), '右上角添加任务按钮改为加号图标');
    assert.equal(view.querySelector('.pfc-header__plus'), null);

    const addBarRules = Array.from(compactCss.matchAll(/\.pfc-app \.pfc-add-bar \{([^}]*)\}/g)).map((m) => m[1]);
    const overlayRule = addBarRules.find(
      (r) => r.includes('width: auto') && r.includes('max-width: none') && r.includes('margin: 0'),
    );
    assert.ok(overlayRule, '叠加层 Add 弹窗复位宽度/最大宽度/margin，不再沿用列表列宽偏移');

    click(addBtn, win);
    await flush(2);
    assert.ok(view.querySelector('.pfc-add-bar'), '点击加号打开添加任务栏');

    click(view.querySelector('[data-action="open-finish-day"]'), win);
    await flush(3);
    assert.ok(view.querySelector('[data-role="finish-day-dialog"]'), '打开每日摘要');
    const closeButtons = view.querySelectorAll('[data-action="close-finish-day"]');
    assert.equal(closeButtons.length, 1, '每日摘要只保留一个关闭按钮（不再同时有顶部/底部两个）');
    assert.ok(closeButtons[0].classList.contains('pfc-daily-summary__close'), '保留页面右上角关闭图标');
    assert.equal(view.querySelector('.pfc-daily-summary__close-btn'), null, '底部重复关闭按钮已移除');
    assert.equal(view.querySelector('.pfc-toolbar__back[data-action="close-finish-day"]'), null, '工具栏不再重复放置返回关闭按钮');

    click(closeButtons[0], win);
    await flush(3);
    assert.equal(view.querySelector('[data-role="finish-day-dialog"]'), null, '关闭后返回任务列表');
    assert.ok(view.querySelector('.pfc-task[data-task-id="a1"]'), '关闭不会结束一天/归档任务');
  } finally {
    await env.cleanup();
  }
});

test('V010-24 详情栏在正常宽窗口也同层挤压（全局 CSS 规则），内容按 SP 精简排序并折叠次要项', async () => {
  const today = localTodayWithBoundary();
  const baseStart = compactCss.indexOf('.pfc-app.is-drawer-open {');
  const baseEnd = compactCss.indexOf('}', baseStart);
  assert.ok(compactCss.slice(baseStart, baseEnd + 1).includes('flex-direction: row'));
  const layerStart = compactCss.indexOf('.pfc-app.is-drawer-open .pfc-drawer-layer {', baseStart);
  const layerRule = compactCss.slice(layerStart, compactCss.indexOf('}', layerStart) + 1);
  assert.ok(layerRule.includes('position: relative') && layerRule.includes('inset: auto'), '基础规则即为同层 relative');
  assert.ok(layerRule.includes('flex: 0 0 min(var(--pfc-drawer-width, 360px), 42cqw)'), '默认宽度 360px 且窄窗受 42cqw 限制');
  // 这些规则必须出现在 960 容器查询之前（即正常宽窗口也生效）
  const cqStart = compactCss.indexOf('@container pfc-pane (max-width: 960px)');
  assert.ok(cqStart >= 0 && layerStart < cqStart, '详情栏同层挤压规则不局限于窄窗口容器查询');

  const env = await openPlugin({
    files: {
      'PFC/Todo.md': mdFile([
        {
          id: 'd1',
          title: '详情任务',
          notes: '- 清单 A',
          scheduled: today,
          due: shiftDate(today, 1),
          priority: 'high',
          tags: ['工作'],
          timeEstimate: 30,
          timeSpent: 10,
        },
      ]),
    },
    pluginData: { dayBoundary: '04:00' },
  });
  try {
    const { root: view, win } = env;
    click(view.querySelector('.pfc-task[data-task-id="d1"] [data-action="toggle-detail"]'), win);
    await flush(2);
    const drawer = view.querySelector('.pfc-drawer[data-task-id="d1"]');
    assert.ok(drawer);
    assert.equal(drawer.querySelector('.pfc-drawer__header'), null, '移除顶部重复快捷按钮栏');
    assert.equal(drawer.querySelector('.pfc-drawer__title-input').value, '详情任务');

    const all = Array.from(drawer.querySelectorAll('*'));
    const orderOf = (sel) => all.indexOf(drawer.querySelector(sel));
    const titleIdx = orderOf('.pfc-drawer__title-input');
    const notesIdx = orderOf('.pfc-drawer__notes');
    const propsIdx = orderOf('.pfc-drawer__props');
    const subtasksIdx = orderOf('.pfc-drawer__section');
    const moreIdx = orderOf('.pfc-drawer__more');
    assert.ok(titleIdx >= 0 && propsIdx > titleIdx, '属性行紧跟标题');
    assert.ok(subtasksIdx > propsIdx, '子任务在属性之后');
    assert.ok(moreIdx > subtasksIdx, '次要属性折叠在底部');
    assert.ok(notesIdx > moreIdx, '备注纯文本框位于详情栏最底部');
    assert.equal(drawer.querySelector('[data-note-add-checklist]'), null, '不保留清单添加输入');
    assert.equal(drawer.querySelector('.pfc-notes-toolbar'), null, '不保留 Markdown 工具栏');
    assert.equal(drawer.querySelector('.pfc-notes-preview'), null, '不保留 Markdown 预览');
    assert.ok(drawer.querySelector('[data-action="open-task-markdown-file"]'), '保留打开任务 Markdown 文件按钮');
    assert.ok(drawer.querySelector('[data-role="time-progress"]').textContent.includes('剩余 20m'), '时间行精简显示剩余时长');
    assert.ok(drawer.querySelector('[data-role="time-progress"]').textContent.includes('%'), '时间进度保留百分比');

    const more = drawer.querySelector('.pfc-drawer__more');
    assert.equal(more.tagName, 'DETAILS');
    assert.equal(more.hasAttribute('open'), false, '次要属性默认折叠');
    assert.ok(more.querySelector('[data-drawer-field="remindAt"]'));
    assert.ok(more.querySelector('[data-drawer-field="sectionId"]'));
    assert.equal(more.querySelector('[data-action="attachment-pick-file"]'), null, '详情栏不再提供附件入口');
    assert.equal(drawer.querySelector('[data-role="attachments"]'), null, '详情栏不显示附件区');
    assert.ok(drawer.querySelector('[data-role="created-at"]'), '保留底部创建信息');
    // 标题修改仍能保存
    const titleInput = drawer.querySelector('[data-drawer-field="title"]');
    setInputValue(titleInput, '详情任务改名', win, 'change');
    await flush(4);
    assert.ok(env.app._files.get('PFC/Todo.md').includes('详情任务改名'));
  } finally {
    await env.cleanup();
  }
});

test('V010-24 规则编辑器：创建视图 → 添加规则分组菜单 → 所有项目/全部状态/排序 → 保存并实际过滤任务', async () => {
  const today = localTodayWithBoundary();
  const env = await openPlugin({
    files: {
      'PFC/Todo.md': mdFile([
        { id: 'hi', title: '高优先级任务', priority: 'high', scheduled: today, tags: ['工作'] },
        { id: 'lo', title: '低优先级任务', priority: 'low', scheduled: today, tags: ['工作'] },
        { id: 'dn', title: '已完成任务', priority: 'high', scheduled: today, tags: ['工作'], done: true },
      ]),
    },
    pluginData: { dayBoundary: '04:00' },
  });
  try {
    const { root: view, win, app } = env;
    click(view.querySelector('.pfc-sidebar [data-action="open-create-board"]'), win);
    await flush(2);
    assert.ok(view.querySelector('[data-role="board-editor"]'));
    inputText(view, '[data-board-editor-title]', '规则验收视图', win);
    click(view.querySelector('[data-action="board-editor-add-panel"]'), win);
    await flush(2);
    assert.equal(view.querySelectorAll('.pfc-board-panel-editor').length, 1);
    const panelId = view.querySelector('.pfc-board-panel-editor').dataset.panelId;
    assert.ok(panelId);

    // 添加规则：按钮 + 分组菜单（不再是空 native select）
    const addRuleBtn = view.querySelector('[data-action="board-editor-toggle-add-rule"]');
    assert.ok(addRuleBtn && addRuleBtn.textContent.includes('添加规则'));
    assert.equal(view.querySelector('[data-role="rule-add-menu"]'), null);
    click(addRuleBtn, win);
    await flush(2);
    const menu = view.querySelector('[data-role="rule-add-menu"]');
    assert.ok(menu, '点击添加规则展开分组菜单');
    assert.ok(menu.querySelectorAll('.pfc-rule-add-menu__group').length >= 2, '规则按分组展示');
    assert.equal(menu.querySelectorAll('[data-action="board-editor-add-rule"]').length > 5, true);

    // 优先级规则
    click(menu.querySelector('[data-action="board-editor-add-rule"][data-rule="priority"]'), win);
    await flush(2);
    let panelEl = view.querySelector('.pfc-board-panel-editor');
    const prioritySelect = panelEl.querySelector('.pfc-rule-row[data-rule="priority"] select[data-rule-field="priorityRule"]');
    assert.ok(prioritySelect, '添加优先级规则后立即渲染控件');
    assert.equal(prioritySelect.value, 'high');

    // 项目规则：提供“所有项目”，切回后不再触发旧的 __inbox__ 误写
    click(view.querySelector('[data-action="board-editor-toggle-add-rule"]'), win);
    await flush(2);
    click(view.querySelector('[data-role="rule-add-menu"] [data-rule="project"]'), win);
    await flush(2);
    panelEl = view.querySelector('.pfc-board-panel-editor');
    const projectSelect = panelEl.querySelector('.pfc-rule-row[data-rule="project"] select[data-rule-field="projectIds"]');
    assert.ok(projectSelect);
    assert.ok(Array.from(projectSelect.options).some((o) => o.value === '' && o.textContent === '所有项目'), '项目规则提供所有项目选项');
    setInputValue(projectSelect, '', win, 'change');
    await flush(2);
    // 选“所有项目”后规则等价于未设置，不应保留 __inbox__
    assert.equal(view.querySelector('.pfc-rule-row[data-rule="project"]'), null);

    // 完成状态规则：提供“全部”，切到全部后等价于不过滤完成状态
    click(view.querySelector('[data-action="board-editor-toggle-add-rule"]'), win);
    await flush(2);
    click(view.querySelector('[data-role="rule-add-menu"] [data-rule="done"]'), win);
    await flush(2);
    panelEl = view.querySelector('.pfc-board-panel-editor');
    const doneSelect = panelEl.querySelector('.pfc-rule-row[data-rule="done"] select[data-rule-field="taskDoneState"]');
    assert.ok(doneSelect);
    assert.ok(Array.from(doneSelect.options).some((o) => o.value === 'all' && o.textContent === '全部'));
    setInputValue(doneSelect, 'all', win, 'change');
    await flush(2);

    // 排序控件：选优先级并切换降序
    const sortSelect = view.querySelector('[data-board-panel-sort-key]');
    assert.ok(sortSelect, '每个面板有排序字段选择');
    assert.ok(sortSelect.querySelector('option[value="priority"]'));
    setInputValue(sortSelect, 'priority', win, 'change');
    await flush(2);
    const sortDirBtn = view.querySelector('[data-action="board-editor-toggle-sort-dir"]');
    assert.ok(sortDirBtn && sortDirBtn.textContent.includes('升序'));
    click(sortDirBtn, win);
    await flush(2);
    assert.ok(view.querySelector('[data-action="board-editor-toggle-sort-dir"]').textContent.includes('降序'));

    click(view.querySelector('[data-action="save-board-editor"]'), win);
    await flush(6);
    assert.equal(view.querySelector('[data-role="board-editor"]'), null, '保存后关闭编辑器');
    const saved = app._pluginData.boardCfgs.find((b) => b.title === '规则验收视图');
    assert.ok(saved, '视图保存到设置');
    const savedPanel = saved.panels[0];
    assert.equal(savedPanel.priorityRule, 'high');
    assert.deepEqual(savedPanel.projectIds, [''], '所有项目写回 [""] 而非 __inbox__');
    assert.equal(savedPanel.taskDoneState, 'all', '全部状态写回 all');
    assert.equal(savedPanel.sortKey, 'priority');
    assert.equal(savedPanel.sortDir, 'desc');

    // 视图实际过滤：优先级规则过滤低优先级；完成状态“全部”保留已完成任务
    assert.ok(view.querySelector('.pfc-task[data-task-id="hi"]') || view.querySelector('[data-task-id="hi"]'), '匹配规则的任务显示');
    assert.equal(view.querySelector('[data-task-id="lo"]'), null, '低优先级任务被优先级规则过滤');
    assert.ok(view.querySelector('[data-task-id="dn"]'), '完成状态“全部”生效：已完成任务也显示');
  } finally {
    await env.cleanup();
  }
});

test('V010-24 创建标签弹窗：SP 紧凑表单（标题/类型/颜色/图标快捷选择）并保存', async () => {
  const env = await openPlugin({
    files: { 'PFC/Todo.md': mdFile([{ id: 't1', title: '任务' }]) },
    pluginData: { defaultTagsSeeded: false },
  });
  try {
    const { root: view, win, app } = env;
    click(view.querySelector('.pfc-sidebar [data-action="open-create-tag"]'), win);
    await flush(2);
    const dialog = view.querySelector('[data-role="tag-dialog"]');
    assert.ok(dialog);
    assert.ok(dialog.querySelector('.pfc-sp-dialog--compact'));
    assert.equal(dialog.querySelector('.pfc-modal__title').textContent, '创建标签');
    assert.ok(dialog.querySelector('[data-tag-dialog-name]'));
    assert.equal(dialog.querySelectorAll('.pfc-tag-category-option').length, 3);
    assert.ok(dialog.querySelector('.pfc-color-swatches'));
    assert.ok(dialog.querySelector('[data-tag-dialog-icon]'));
    assert.ok(dialog.querySelectorAll('[data-action="tag-dialog-icon-pick"]').length >= 6);

    click(dialog.querySelector('[data-action="tag-dialog-category"][data-category="attribute"]'), win);
    await flush(2);
    click(view.querySelector('[data-action="tag-dialog-icon-pick"][data-icon="zap"]'), win);
    await flush(2);
    assert.ok(view.querySelector('[data-action="tag-dialog-icon-pick"][data-icon="zap"] [data-icon="zap"]'), '快捷图标使用 Lucide 图标');
    inputText(view, '[data-tag-dialog-name]', '快速标记', win);
    click(view.querySelector('[data-action="save-tag-dialog"]'), win);
    await flush(4);
    const created = app._settings().tagEntities.find((e) => e.name === '快速标记');
    assert.ok(created);
    assert.equal(created.category, 'attribute');
    assert.equal(created.icon, 'zap');
    assert.equal(view.querySelector('[data-role="tag-dialog"]'), null);
  } finally {
    await env.cleanup();
  }
});

test('V010-24 新建项目弹窗与管理弹窗：独立 SP 弹窗、图标行操作、不叠加，并支持新建项目', async () => {
  const env = await openPlugin({
    files: { 'PFC/Todo.md': mdFile([{ id: 't1', title: '任务', project: '读书' }]) },
    pluginData: { projectEntities: [{ name: '读书', color: 'blue', archived: false }] },
  });
  try {
    const { root: view, win, app } = env;
    // 侧栏 + 直接打开独立“创建项目”弹窗
    click(view.querySelector('.pfc-sidebar [data-action="open-create-project"]'), win);
    await flush(2);
    let createDialog = view.querySelector('[data-role="project-create-dialog"]');
    assert.ok(createDialog);
    assert.equal(createDialog.querySelector('.pfc-modal__title').textContent, '创建项目');
    assert.ok(createDialog.querySelector('.pfc-sp-dialog--compact'));
    assert.ok(createDialog.querySelector('[data-project-create-name]'));
    assert.ok(createDialog.querySelector('[data-action="project-create-color"][data-color="red"]'));
    // 空名称校验
    click(createDialog.querySelector('[data-action="save-project-create"]'), win);
    await flush(2);
    assert.ok(view.querySelector('[data-role="project-create-dialog"] .pfc-board-editor__error'));
    // 关闭不保存
    click(view.querySelector('[data-action="close-project-create"]'), win);
    await flush(2);
    assert.equal(view.querySelector('[data-role="project-create-dialog"]'), null);
    assert.equal(app._settings().projectEntities.some((p) => p.name === '工作'), false);

    // 重新打开并保存颜色 + 名称
    click(view.querySelector('.pfc-sidebar [data-action="open-create-project"]'), win);
    await flush(2);
    click(view.querySelector('[data-role="project-create-dialog"] [data-action="project-create-color"][data-color="red"]'), win);
    await flush(2);
    inputText(view, '[data-project-create-name]', '工作', win);
    click(view.querySelector('[data-action="save-project-create"]'), win);
    await flush(5);
    const created = app._settings().projectEntities.find((p) => p.name === '工作');
    assert.ok(created);
    assert.equal(created.color, 'red');
    assert.equal(created.archived, false);

    // 单实体编辑弹窗：SP 标题 + 图标操作按钮 + 无“（实体）”字样（不再有管理列表窗口）
    assert.equal(view.querySelector('.pfc-sidebar [data-action="open-entity-dialog"]'), null, '不再有管理项目按钮');
    click(view.querySelector('.pfc-sidebar [data-action="open-edit-entity"][data-kind="project"][data-name="工作"]'), win);
    await flush(2);
    const entityDialog = view.querySelector('[data-role="entity-dialog"][data-mode="single"]');
    assert.ok(entityDialog);
    assert.equal(entityDialog.querySelector('.pfc-sp-dialog__header .pfc-modal__title').textContent, '编辑项目');
    assert.equal(entityDialog.querySelector('.pfc-sp-dialog__header [data-action="open-create-project"]'), null, '编辑弹窗不内嵌新建按钮');
    assert.equal(entityDialog.textContent.includes('（实体）'), false);
    assert.equal(entityDialog.querySelectorAll('.pfc-entity-row').length, 1);
    const row = entityDialog.querySelector('.pfc-entity-row[data-entity-name="工作"]');
    assert.ok(row);
    assert.equal(row.querySelector('[data-entity-input]').value, '工作');
    const saveBtn = row.querySelector('[data-action="entity-save"]');
    assert.equal(saveBtn, null, '单实体编辑弹窗无保存按钮（字段变更自动保存）');
    const delBtn = row.querySelector('[data-action="entity-delete"]');
    assert.ok(delBtn);
    assert.ok(delBtn.getAttribute('aria-label') || delBtn.getAttribute('title'), '行操作使用图标按钮');

    // 从编辑弹窗状态直接点侧栏新建项目：切换为创建项目弹窗，不叠加
    click(view.querySelector('.pfc-sidebar [data-action="open-create-project"]'), win);
    await flush(3);
    assert.equal(view.querySelectorAll('[data-role="entity-dialog"]').length, 0, '编辑弹窗不叠加');
    assert.ok(view.querySelector('[data-role="project-create-dialog"]'));
  } finally {
    await env.cleanup();
  }
});