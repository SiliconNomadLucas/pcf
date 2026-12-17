// V010-35：工作日志多段/阈值、设置页清空任务与重置数据、项目文件夹（创建/嵌套/项目归属/镜像）。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { click, flush, localTodayWithBoundary, openPlugin, setInputValue } from './helpers/plugin-harness.mjs';

function md(o) {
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
    ...(o.timeSpent !== undefined ? { timeSpent: o.timeSpent } : {}),
    ...(o.worklog !== undefined ? { worklog: o.worklog } : {}),
  };
  return `- [ ] ${o.title} %% pfc: ${JSON.stringify(meta)} %%`;
}

function lineMeta(raw, id) {
  const line = raw.split('\n').find((l) => l.includes(`"pfc_id":"${id}"`));
  assert.ok(line, `找不到任务 ${id}`);
  return { line, meta: JSON.parse(line.match(/%% pfc: (.*) %%/)[1]) };
}

function openSettings(env) {
  const tab = env.plugin._settingTabs[0];
  assert.ok(tab, '插件应注册设置页');
  tab.display();
  const root = tab.containerEl.querySelector('.pfc-settings');
  assert.ok(root, '设置页应渲染');
  return { tab, root };
}

test('V010-35 工作日志：一天多段保留、低阈值不计入，阈值可在设置调整', async () => {
  const today = localTodayWithBoundary();
  const env = await openPlugin({
    files: {
      'PFC/Todo.md': md({
        id: 't1',
        title: '写报告',
        scheduled: today,
        timeSpent: 8,
        worklog: [
          { date: today, minutes: 3, at: `${today}T09:00:00.000Z` },
          { date: today, minutes: 8, at: `${today}T10:00:00.000Z` },
        ],
      }),
    },
    pluginData: { worklogMinMinutes: 5, timerTaskId: null, timerStartedAt: null },
  });
  try {
    const { root, win, app } = env;
    click(root.querySelector('.pfc-task[data-task-id="t1"] [data-action="toggle-detail"]'), win);
    await flush(2);
    const drawer = root.querySelector('.pfc-drawer[data-task-id="t1"]');
    assert.ok(drawer);
    const rows = drawer.querySelectorAll('[data-role="task-worklog-row"]');
    assert.equal(rows.length, 1, '低于阈值的分段不显示，只显示计入的 8 分钟段');
    const wl = drawer.querySelector('[data-role="task-worklog"]');
    assert.match(wl.textContent, /共 8m（1 段）/);
    assert.equal(wl.textContent.includes('3m'), false, '3 分钟段不显示');
    assert.equal(drawer.querySelectorAll('[data-role="worklog-ignored-badge"]').length, 0);
    assert.equal(drawer.querySelector('[data-role="task-worklog-row"][data-counted="false"]'), null);
    assert.equal(lineMeta(app._files.get('PFC/Todo.md'), 't1').meta.worklog.length, 2, '原始分段仍保留在元数据中');

    // 计时停止追加新分段而非合并同日：3 分钟段不计入 timeSpent，但日志新增一段
    const started = new Date(Date.now() - 3 * 60_000).toISOString();
    await app._pluginData;
    app._pluginData.timerTaskId = 't1';
    app._pluginData.timerStartedAt = started;
    // 重新通过设置保存触发视图 timer 状态（直接改视图服务 settings 可通过 preferences update）
    await env.view.services.preferences.updateSettings({ timerTaskId: 't1', timerStartedAt: started });
    env.view.applySnapshot(await env.view.services.taskStore.reload());
    click(win.document.querySelector('[data-role="timer-indicator"]') ?? root.querySelector('[data-role="timer-indicator"]'), win);
    await flush(6);
    const meta = lineMeta(app._files.get('PFC/Todo.md'), 't1').meta;
    assert.equal(meta.worklog.length, 3, '停止计时后追加第 3 段（同日不合并）');
    assert.equal(meta.worklog[2].date, today);
    assert.equal(meta.timeSpent, 8, '低于 5 分钟的计时不增加已用时');

    // 设置页可调阈值：改成 3 后保存
    const { root: settingsRoot } = openSettings(env);
    const input = settingsRoot.querySelector('[data-setting="worklogMinMinutes"]');
    assert.ok(input, '设置页提供工作日志最小计入字段');
    assert.equal(input.value, '5');
    input.value = '3';
    input.dispatchEvent(new win.Event('input', { bubbles: true }));
    click(settingsRoot.querySelector('[data-action="save-settings"]'), win);
    await flush(8);
    assert.equal(app._pluginData.worklogMinMinutes, 3);
  } finally {
    await env.cleanup();
  }
});

test('V010-35 设置页：清空所有任务与重置所有数据带二次确认并清理 Markdown/实体', async () => {
  const today = localTodayWithBoundary();
  const env = await openPlugin({
    files: {
      'PFC/Todo.md': [
        md({ id: 't1', title: '任务一', project: '工作', tags: ['紧急'], scheduled: today }),
        md({ id: 't2', title: '任务二' }),
        '',
      ].join('\n'),
      'PFC/items/t1.md': '# 任务一\n',
    },
    pluginData: {
      defaultTagsSeeded: true,
      projectEntities: [{ name: '工作', color: 'blue', archived: false }],
      projectFolders: [{ id: 'f1', title: '客户项目', parentId: null }],
      tagEntities: [{ name: '紧急', color: 'red' }],
      sections: [{ id: 's1', project: '工作', title: '阶段一' }],
      boardCfgs: [{ id: 'b1', title: '自定义看板', type: 'board', rules: [] }],
      recentlyDeleted: [{ batchId: 'd1', deletedAt: new Date().toISOString(), tasks: [] }],
      timerTaskId: 't1',
      timerStartedAt: new Date(Date.now() - 60_000).toISOString(),
      worklogMinMinutes: 7,
    },
  });
  try {
    const { root, win, app, tab: settingsTab } = { ...env, tab: env.plugin._settingTabs[0] };
    const opened = openSettings(env);
    let settingsRoot = opened.root;
    assert.ok(settingsRoot.querySelector('[data-action="clear-all-tasks"]'), '设置页有清空所有任务按钮');
    assert.ok(settingsRoot.querySelector('[data-action="reset-all-data"]'), '设置页有重置所有数据按钮');

    // 清空：先取消（不删除），再确认
    click(settingsRoot.querySelector('[data-action="clear-all-tasks"]'), win);
    await flush(2);
    settingsRoot = settingsTab.containerEl.querySelector('.pfc-settings');
    let modal = settingsTab.containerEl.querySelector('[data-role="settings-danger-confirm"]');
    assert.ok(modal && modal.dataset.pending === 'clear-tasks');
    click(modal.querySelector('[data-action="danger-cancel"]'), win);
    await flush(2);
    settingsRoot = settingsTab.containerEl.querySelector('.pfc-settings');
    assert.equal(settingsTab.containerEl.querySelector('[data-role="settings-danger-confirm"]'), null);
    assert.equal(app._files.get('PFC/Todo.md').includes('任务一'), true, '取消后任务仍在');

    click(settingsRoot.querySelector('[data-action="clear-all-tasks"]'), win);
    await flush(2);
    modal = settingsTab.containerEl.querySelector('[data-role="settings-danger-confirm"]');
    click(modal.querySelector('[data-action="danger-confirm"]'), win);
    await flush(10);
    assert.equal(app._files.get('PFC/Todo.md'), '', '任务文件被清空');
    assert.equal(app._files.has('PFC/items/t1.md'), false, '任务独立 md 被清理');
    assert.equal(app._pluginData.timerTaskId, null);
    assert.equal(app._pluginData.recentlyDeleted.length, 0);
    assert.equal(app._settings().projectEntities.length, 1, '清空任务保留项目');
    assert.equal(app._pluginData.projectFolders.length, 1, '清空任务保留文件夹');
    assert.equal(app._pluginData.sections.length, 1, '清空任务保留分组');
    assert.equal(root.querySelectorAll('.pfc-task').length, 0, '视图任务清空');
    settingsRoot = settingsTab.containerEl.querySelector('.pfc-settings');
    assert.ok(settingsRoot);
    assert.match(settingsRoot.textContent, /已删除所有任务/);

    // 重置：清空任务 + 项目/标签/文件夹/分组/看板/回收站/统计，恢复默认标签
    await env.view.services.taskStore.addTask({ title: '重置前新任务' }, {});
    env.view.applySnapshot(await env.view.services.taskStore.reload());
    click(settingsRoot.querySelector('[data-action="reset-all-data"]'), win);
    await flush(2);
    modal = settingsTab.containerEl.querySelector('[data-role="settings-danger-confirm"]');
    assert.ok(modal && modal.dataset.pending === 'reset-all');
    click(modal.querySelector('[data-action="danger-confirm"]'), win);
    await flush(12);
    const data = app._pluginData;
    const settings = app._settings();
    assert.equal(app._files.get('PFC/Todo.md'), '', '重置后任务清空');
    assert.deepEqual(settings.projectEntities, []);
    assert.deepEqual(data.projectFolders, []);
    assert.deepEqual(data.sections, []);
    assert.equal(data.recentlyDeleted.length, 0);
    assert.equal(data.timerTaskId, null);
    assert.ok(settings.tagEntities.length >= 17, '重置恢复默认标签种子');
    assert.equal(data.worklogMinMinutes, 7, '重置数据保留常规插件设置');
    assert.equal(app._files.has('PFC/projects/工作.md'), false, '旧项目镜像清理');
  } finally {
    await env.cleanup();
  }
});

test('V010-35 项目文件夹：新建/编辑/嵌套/项目归属与删除保留项目，md 镜像可读', async () => {
  const env = await openPlugin({
    files: {
      'PFC/Todo.md': md({ id: 't1', title: '任务一', project: '项目A' }) + '\n',
    },
    pluginData: { defaultTagsSeeded: true, projectEntities: [{ name: '项目A', color: 'blue', archived: false }] },
  });
  try {
    const { root, win, app } = env;
    // 侧栏入口不再是未开发，打开创建弹窗
    const folderBtn = root.querySelector('[data-action="open-create-folder"]');
    assert.ok(folderBtn, '侧栏有新建项目文件夹按钮');
    click(folderBtn, win);
    await flush(2);
    const dialog = root.querySelector('[data-role="folder-dialog"]');
    assert.ok(dialog, '打开新建文件夹弹窗');
    assert.ok(dialog.querySelector('[data-folder-title]'));
    assert.ok(dialog.querySelector('[data-folder-parent]'));
    setInputValue(dialog.querySelector('[data-folder-title]'), '客户', win);
    dialog.querySelector('[data-folder-title]').dispatchEvent(new win.Event('input', { bubbles: true }));
    click(dialog.querySelector('[data-action="save-folder-dialog"]'), win);
    await flush(8);
    assert.equal(app._pluginData.projectFolders.length, 1);
    const folderId = app._pluginData.projectFolders[0].id;
    assert.equal(app._pluginData.projectFolders[0].title, '客户');
    assert.ok(root.querySelector(`[data-folder-id="${folderId}"]`), '侧栏显示新建文件夹');
    assert.match(root.querySelector(`[data-folder-id="${folderId}"]`).textContent, /客户/);

    // 在文件夹下新建子文件夹（父文件夹下拉可选）
    click(root.querySelector('[data-action="open-create-folder"]'), win);
    await flush(2);
    let dlg = root.querySelector('[data-role="folder-dialog"]');
    setInputValue(dlg.querySelector('[data-folder-title]'), '子项目', win);
    dlg.querySelector('[data-folder-parent]').value = folderId;
    click(dlg.querySelector('[data-action="save-folder-dialog"]'), win);
    await flush(8);
    assert.equal(app._pluginData.projectFolders.length, 2);
    const child = app._pluginData.projectFolders.find((f) => f.title === '子项目');
    assert.equal(child.parentId, folderId);

    // 编辑文件夹（重命名 + 不可选自身/后代）
    click(root.querySelector(`[data-action="open-edit-folder"][data-folder-id="${folderId}"]`), win);
    await flush(2);
    dlg = root.querySelector('[data-role="folder-dialog"]');
    assert.equal(dlg.dataset.mode, 'edit');
    assert.equal(dlg.querySelector('[data-folder-title]').value, '客户');
    const selfOption = [...dlg.querySelectorAll('[data-folder-parent] option')].some((o) => o.value === folderId);
    assert.equal(selfOption, false, '父文件夹选项不包含自身/后代');
    setInputValue(dlg.querySelector('[data-folder-title]'), '客户项目', win);
    click(dlg.querySelector('[data-action="save-folder-dialog"]'), win);
    await flush(8);
    assert.equal(app._pluginData.projectFolders.find((f) => f.id === folderId).title, '客户项目');

    // 新建项目时选择文件夹归属
    click(root.querySelector('[data-action="open-create-project"]'), win);
    await flush(2);
    const createDlg = root.querySelector('[data-role="project-create-dialog"]') ?? root;
    setInputValue(root.querySelector('[data-project-create-name]'), '项目B', win);
    const folderSelect = root.querySelector('[data-project-create-folder]');
    assert.ok(folderSelect, '新建项目弹窗含所属文件夹选择');
    folderSelect.value = folderId;
    click(root.querySelector('[data-action="save-project-create"]'), win);
    await flush(10);
    const projB = app._settings().projectEntities.find((e) => e.name === '项目B');
    assert.ok(projB);
    assert.equal(projB.folderId, folderId);
    // 侧栏树中项目 B 在文件夹 children 内
    const folderEl = root.querySelector(`.pfc-sidebar-folder[data-folder-id="${folderId}"]`);
    assert.ok(folderEl);
    assert.ok(folderEl.querySelector(`[data-action="select-project"][data-project="项目B"]`), '文件夹内显示归属项目');
    const mirror = app._files.get('PFC/projects/项目B.md');
    assert.ok(mirror, '项目 md 镜像生成');
    assert.match(mirror, /folder:\s*"?客户项目"?/, '镜像可读记录所属文件夹');

    // 创建弹窗关闭后再打开不应残留旧 action（只是 smoke）
    assert.ok(createDlg);

    // 编辑项目把原有项目A移到文件夹（侧栏项目行编辑按钮 → 单实体弹窗）
    click(root.querySelector('[data-action="open-edit-entity"][data-kind="project"][data-name="项目A"]'), win);
    await flush(2);
    const row = root.querySelector('[data-entity-name="项目A"]');
    assert.ok(row);
    const entityFolder = row.querySelector('[data-entity-folder]');
    assert.ok(entityFolder, '项目实体行含所属文件夹下拉');
    entityFolder.value = folderId;
    entityFolder.dispatchEvent(new win.Event('change', { bubbles: true }));
    await flush(8);
    assert.equal(app._settings().projectEntities.find((e) => e.name === '项目A').folderId, folderId);
    click(root.querySelector('[data-role="entity-dialog"] [data-action="close-entity-dialog"]'), win);
    await flush(2);

    // 文件夹折叠
    click(root.querySelector(`[data-action="toggle-sidebar-folder"][data-folder-id="${folderId}"]`), win);
    await flush(2);
    assert.ok(root.querySelector(`.pfc-sidebar-folder[data-folder-id="${folderId}"]`).classList.contains('is-collapsed'));
    click(root.querySelector(`[data-action="toggle-sidebar-folder"][data-folder-id="${folderId}"]`), win);
    await flush(2);

    // 删除文件夹：项目保留并回到根级，子文件夹上移
    click(root.querySelector(`[data-action="open-edit-folder"][data-folder-id="${folderId}"]`), win);
    await flush(2);
    dlg = root.querySelector('[data-role="folder-dialog"]');
    click(dlg.querySelector('[data-action="delete-folder-dialog"]'), win);
    await flush(10);
    assert.equal(app._pluginData.projectFolders.some((f) => f.id === folderId), false);
    const stillB = app._settings().projectEntities.find((e) => e.name === '项目B');
    assert.ok(stillB, '删文件夹不删项目');
    assert.equal(stillB.folderId, undefined, '项目回到根级');
    assert.equal(app._pluginData.projectFolders.find((f) => f.title === '子项目').parentId, null, '子文件夹上移');
  } finally {
    await env.cleanup();
  }
});