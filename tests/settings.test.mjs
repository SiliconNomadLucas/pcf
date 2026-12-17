import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadTsModule } from './helpers/load-ts.mjs';
import {
  click,
  flush,
  localTodayWithBoundary,
  openPlugin,
  pressKey,
  setInputValue,
  shiftDate,
} from './helpers/plugin-harness.mjs';

const settingsMod = loadTsModule('src/core/settings.ts');
const { normalizeSettings, DEFAULT_SETTINGS, isValidDayBoundary, FILE_REFRESH_DEBOUNCE_MS } = settingsMod;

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
  const body = [o.title, ...(o.tags ?? []).map((t) => `#${t}`), o.scheduled ? `⏳ ${o.scheduled}` : '']
    .filter(Boolean)
    .join(' ');
  return `- [${o.done ? 'x' : ' '}] ${body} %% pfc: ${JSON.stringify(meta)} %%`;
}

function mdFile(rows) {
  return rows.map(mdLine).join('\n') + '\n';
}

function topRowTitles(root) {
  return Array.from(root.querySelectorAll('.pfc-task[data-depth="0"] .pfc-task__title')).map(
    (el) => el.textContent,
  );
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(predicate, timeoutMs = 1000, stepMs = 20) {
  const start = Date.now();
  for (;;) {
    if (predicate()) return Date.now() - start;
    if (Date.now() - start >= timeoutMs) {
      throw new Error(`等待条件超时（${timeoutMs}ms）`);
    }
    await sleep(stepMs);
  }
}

function openSettings(env) {
  const tab = env.plugin._settingTabs[0];
  assert.ok(tab, '插件应注册设置页 PfcSettingTab');
  tab.display();
  const root = tab.containerEl.querySelector('.pfc-settings');
  assert.ok(root, 'display 应渲染设置页');
  return { tab, root };
}

function field(root, key) {
  return root.querySelector(`[data-setting="${key}"]`);
}

function setCheckbox(input, checked, win) {
  input.checked = checked;
  input.dispatchEvent(new win.Event('change', { bubbles: true }));
}

test('设置模型：默认值与非法值回退（路径/日界线/布尔字段）', () => {
  assert.equal(FILE_REFRESH_DEBOUNCE_MS, 200);
  assert.equal(DEFAULT_SETTINGS.taskFilePath, 'PFC/Todo.md');
  assert.equal(DEFAULT_SETTINGS.dayBoundary, '04:00');
  assert.equal(DEFAULT_SETTINGS.addToBottom, true);
  assert.equal(DEFAULT_SETTINGS.confirmDelete, false);
  assert.equal(DEFAULT_SETTINGS.showPlaceholders, true);
  assert.equal(DEFAULT_SETTINGS.shortcutsEnabled, true);
  assert.equal(isValidDayBoundary('04:00'), true);
  assert.equal(isValidDayBoundary('24:00'), false);
  assert.equal(isValidDayBoundary('4:00'), false);

  const fixed = normalizeSettings({
    taskFilePath: '  ',
    defaultProject: '  工作  ',
    addToBottom: false,
    confirmDelete: 'yes',
    dayBoundary: '25:99',
    showPlaceholders: false,
    shortcutsEnabled: 0,
  });
  assert.equal(fixed.taskFilePath, 'PFC/Todo.md');
  assert.equal(fixed.defaultProject, '工作');
  assert.equal(fixed.addToBottom, false);
  assert.equal(fixed.confirmDelete, false);
  assert.equal(fixed.dayBoundary, '04:00');
  assert.equal(fixed.showPlaceholders, false);
  assert.equal(fixed.shortcutsEnabled, true);
});

test('设置页：字段齐全、备份提示、修改即保存并立即生效（默认项目/添加位置/删除确认/日界线/快捷键）', async () => {
  const env = await openPlugin();
  try {
    const { root, win, app, doc, plugin } = env;
    const { root: settingsRoot } = openSettings(env);

    // 备份提示
    const note = settingsRoot.querySelector('[data-role="backup-note"]');
    assert.ok(note, '应显示首次使用备份 Vault 提示');
    assert.match(note.textContent, /备份/);
    assert.match(note.textContent, /Vault/);

    // 默认值
    assert.equal(field(settingsRoot, 'taskFilePath').value, 'PFC/Todo.md');
    assert.equal(field(settingsRoot, 'defaultProject').value, '');
    assert.equal(field(settingsRoot, 'addToBottom').value, 'bottom');
    assert.equal(field(settingsRoot, 'confirmDelete').checked, false);
    assert.equal(field(settingsRoot, 'dayBoundary').value, '04:00');
    assert.equal(field(settingsRoot, 'showPlaceholders'), null, '界面不再提供未开发占位功能入口设置');
    assert.equal(field(settingsRoot, 'shortcutsEnabled'), null, 'V010-29：设置页已移除快捷键设置');
    assert.ok(settingsRoot.querySelector('[data-action="open-task-file"]'));
    assert.ok(settingsRoot.querySelector('[data-action="reload-task-file"]'));
    assert.ok(settingsRoot.querySelector('[data-action="save-settings"]'));
    const status = () => settingsRoot.querySelector('[data-role="settings-status"]').textContent;

    // 默认项目：保存并立即用于新任务
    setInputValue(field(settingsRoot, 'defaultProject'), '工作', win, 'change');
    await flush(4);
    assert.equal(app._pluginData.defaultProject, '工作');
    assert.equal(status(), '已保存并生效');
    click(root.querySelector('.pfc-toolbar [data-action="open-add"]'), win);
    let addInput = root.querySelector('[data-role="add-input"]');
    addInput.value = '带默认项目的任务';
    addInput.dispatchEvent(new win.Event('input', { bubbles: true }));
    pressKey(addInput, win, 'Enter');
    await flush(4);
    const rawAfterAdd = app._files.get('PFC/Todo.md');
    assert.ok(rawAfterAdd.includes('"project":"工作"'));
    pressKey(root.querySelector('[data-role="add-input"]'), win, 'Escape');

    // 添加到顶部
    setInputValue(field(settingsRoot, 'addToBottom'), 'top', win, 'change');
    await flush(4);
    assert.equal(app._pluginData.addToBottom, false);
    click(root.querySelector('.pfc-toolbar [data-action="open-add"]'), win);
    assert.equal(
      root.querySelector('[data-action="toggle-position"]').textContent,
      '顶部',
      '添加位置立即生效到 Add bar',
    );
    pressKey(root.querySelector('[data-role="add-input"]'), win, 'Escape');

    // 删除前确认：立即生效（触发确认弹窗）
    setCheckbox(field(settingsRoot, 'confirmDelete'), true, win);
    await flush(4);
    assert.equal(app._pluginData.confirmDelete, true);
    root.querySelector('.pfc-task[data-task-id="r1"]')?.dispatchEvent(new win.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 30, clientY: 30 }))
      || root.querySelector('.pfc-task').dispatchEvent(new win.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 30, clientY: 30 }));
    await flush(1);
    click(root.querySelector('[data-role="context-menu"] [data-ctx-action="delete"]'), win);
    await flush(2);
    assert.ok(root.querySelector('.pfc-modal[data-role="confirm"]'), '开启删除前确认后应弹确认框');
    click(root.querySelector('.pfc-modal [data-action="cancel-delete"]'), win);
    assert.equal(root.querySelector('.pfc-modal'), null);

    // 日界线
    setInputValue(field(settingsRoot, 'dayBoundary'), '06:30', win, 'change');
    await flush(4);
    assert.equal(app._pluginData.dayBoundary, '06:30');

    // V010-29：插件不再提供键盘快捷键（J / Shift+A 始终无效）
    const selectedBeforeCount = root.querySelectorAll('.pfc-task.is-selected').length;
    pressKey(root, win, 'j');
    assert.equal(root.querySelectorAll('.pfc-task.is-selected').length, selectedBeforeCount);
    pressKey(root, win, 'A', { shiftKey: true });
    assert.equal(root.querySelector('.pfc-add-bar'), null);

    // 界面不显示“即将推出”占位入口，也不注册占位命令
    assert.equal(root.querySelectorAll('.pfc-placeholder-btn').length, 0);
    assert.equal(root.querySelector('.pfc-placeholders'), null);
    assert.deepEqual(plugin._commands.map((c) => c.id), ['open-todo-view', 'open-timeline-view']);

    // “保存设置”按钮：收集全部字段一次保存
    field(settingsRoot, 'defaultProject').value = '生活';
    field(settingsRoot, 'addToBottom').value = 'bottom';
    click(settingsRoot.querySelector('[data-action="save-settings"]'), win);
    await flush(4);
    assert.equal(app._pluginData.defaultProject, '生活');
    assert.equal(app._pluginData.addToBottom, true);
    assert.equal(status(), '已保存并生效');

    // 非法日界线：页面侧校验失败不改设置
    const boundary = field(settingsRoot, 'dayBoundary');
    boundary.value = 'bad';
    boundary.dispatchEvent(new win.Event('change', { bubbles: true }));
    await flush(2);
    assert.equal(app._pluginData.dayBoundary, '06:30');
    assert.match(settingsRoot.querySelector('[data-role="settings-status"]').textContent, /日界线/);
    void doc;
  } finally {
    await env.cleanup();
  }
});

test('修改任务文件路径：已存在文件正确加载、不存在则创建嵌套目录与空文件，新任务写入新路径', async () => {
  const today = localTodayWithBoundary();
  const env = await openPlugin({
    files: {
      'PFC/Todo.md': mdFile([{ id: 'home1', title: '首页任务', scheduled: today }]),
      'Custom/Tasks.md': mdFile([{ id: 'custom1', title: '自定义任务', scheduled: today }]),
    },
  });
  try {
    const { root, win, app, plugin } = env;
    assert.deepEqual(topRowTitles(root), ['首页任务']);
    const { root: settingsRoot } = openSettings(env);
    const pathInput = () => field(settingsRoot, 'taskFilePath');

    // 切到已存在的自定义文件：加载其任务，旧文件不动
    setInputValue(pathInput(), 'Custom/Tasks.md', win, 'change');
    await flush(4);
    assert.equal(app._pluginData.taskFilePath, 'Custom/Tasks.md');
    assert.equal(plugin.services.taskStore.path, 'Custom/Tasks.md');
    assert.deepEqual(topRowTitles(root), ['自定义任务'], '切换路径后加载新文件内容');
    assert.ok(app._files.get('PFC/Todo.md').includes('首页任务'), '旧文件保持原样');
    assert.ok(app._files.get('Custom/Tasks.md').includes('自定义任务'), '已存在文件不被清空/覆盖');

    // 切到不存在的嵌套路径：创建目录与空文件，视图为空态
    setInputValue(pathInput(), 'Nested\\Dir\\New.md', win, 'change');
    await flush(4);
    assert.equal(app._pluginData.taskFilePath, 'Nested/Dir/New.md');
    assert.ok(app._dirs.has('Nested/Dir'), '应自动创建嵌套目录');
    assert.ok(app._files.has('Nested/Dir/New.md'), '应创建空任务文件');
    assert.equal(app._files.get('Nested/Dir/New.md'), '');
    assert.ok(root.querySelector('.pfc-empty'), '新空文件显示空态');
    assert.ok(app._files.get('Custom/Tasks.md').includes('自定义任务'), '切换后旧文件保持原样');

    // 在新路径添加任务：写入新文件
    click(root.querySelector('.pfc-toolbar [data-action="open-add"]'), win);
    const input = root.querySelector('[data-role="add-input"]');
    input.value = '新路径任务';
    input.dispatchEvent(new win.Event('input', { bubbles: true }));
    pressKey(input, win, 'Enter');
    await flush(4);
    assert.ok(app._files.get('Nested/Dir/New.md').includes('新路径任务'));
    assert.ok(!app._files.get('Custom/Tasks.md').includes('新路径任务'));

    // 空路径：拒绝保存并提示
    setInputValue(pathInput(), '   ', win, 'change');
    await flush(3);
    assert.equal(app._pluginData.taskFilePath, 'Nested/Dir/New.md', '空路径不得保存');
    assert.match(settingsRoot.querySelector('[data-role="settings-status"]').textContent, /路径不能为空/);
    void shiftDate;
  } finally {
    await env.cleanup();
  }
});

test('“打开任务文件”“重新加载”按钮与状态反馈', async () => {
  const today = localTodayWithBoundary();
  const env = await openPlugin({
    files: { 'PFC/Todo.md': mdFile([{ id: 'f1', title: '初始任务', scheduled: today }]) },
  });
  try {
    const { root, win, app, leaf } = env;
    const { root: settingsRoot } = openSettings(env);

    // 打开任务文件
    click(settingsRoot.querySelector('[data-action="open-task-file"]'), win);
    await flush(4);
    assert.equal(leaf.openedFile, 'PFC/Todo.md', '应请求编辑器打开任务文件');
    assert.equal(settingsRoot.querySelector('[data-role="settings-status"]').textContent, '已打开任务文件');

    // 外部手动修改后点“重新加载”：立即刷新视图
    app._files.set(
      'PFC/Todo.md',
      mdFile([
        { id: 'f1', title: '初始任务', scheduled: today },
        { id: 'f2', title: '外部手动新增', scheduled: today },
      ]),
    );
    click(settingsRoot.querySelector('[data-action="reload-task-file"]'), win);
    await flush(5);
    assert.deepEqual(topRowTitles(root), ['初始任务', '外部手动新增']);
    assert.equal(settingsRoot.querySelector('[data-role="settings-status"]').textContent, '已重新加载任务文件');
  } finally {
    await env.cleanup();
  }
});

test('文件监听：外部 modify 防抖 1 秒内刷新、自身写入不打断输入、rename 跟随新路径、delete 刷新为空', async () => {
  const today = localTodayWithBoundary();
  const path = 'PFC/Todo.md';
  const env = await openPlugin({
    files: { [path]: mdFile([{ id: 'w1', title: '初始任务', scheduled: today }]) },
  });
  try {
    const { root, win, app, doc, plugin } = env;
    assert.deepEqual(topRowTitles(root), ['初始任务']);

    // ---- 外部 modify：多次快速事件防抖后刷新（<1s） ----
    const externalContent = mdFile([
      { id: 'w1', title: '初始任务', scheduled: today },
      { id: 'w2', title: '外部任务', scheduled: today },
    ]);
    app._files.set(path, externalContent);
    const t0 = Date.now();
    app._emitVault('modify', { path });
    app._emitVault('modify', { path });
    app._emitVault('modify', { path });
    const elapsed = await waitFor(() => topRowTitles(root).includes('外部任务'), 1000);
    assert.ok(Date.now() - t0 < 1000, '外部编辑应在 1 秒内刷新');
    assert.ok(elapsed < 1000);
    assert.deepEqual(topRowTitles(root), ['初始任务', '外部任务'], '刷新后内容完整、不丢原内容');
    assert.equal(app._files.get(path), externalContent, '本地刷新不得回写/覆盖磁盘');

    // 非任务文件事件不触发刷新
    app._emitVault('modify', { path: 'Other/Note.md' });
    await sleep(260);
    assert.deepEqual(topRowTitles(root), ['初始任务', '外部任务']);

    // ---- 自身写入的 modify 事件不得打断 Add bar 输入（不重绘、不丢草稿） ----
    click(root.querySelector('.pfc-toolbar [data-action="open-add"]'), win);
    let addInput = root.querySelector('[data-role="add-input"]');
    addInput.value = '草稿内容';
    addInput.dispatchEvent(new win.Event('input', { bubbles: true }));
    assert.equal(doc.activeElement, addInput);
    await plugin.services.taskStore.addTask({ title: '后台写入任务' }, { placement: { at: 'bottom' } });
    await flush(2);
    app._emitVault('modify', { path });
    await sleep(300);
    addInput = root.querySelector('[data-role="add-input"]');
    assert.equal(addInput.value, '草稿内容', '自身写入事件不丢输入草稿');
    assert.equal(doc.activeElement, addInput, '自身写入事件不打断输入焦点');

    // ---- 外部再次修改：刷新时保留输入草稿，不丢内容 ----
    const external2 = app._files.get(path) + mdLine({ id: 'w3', title: '外部追加任务', scheduled: today }) + '\n';
    app._files.set(path, external2);
    app._emitVault('modify', { path });
    await waitFor(() => topRowTitles(root).includes('外部追加任务'), 1000);
    assert.equal(root.querySelector('[data-role="add-input"]').value, '草稿内容', '外部刷新不丢输入草稿');
    assert.ok(topRowTitles(root).includes('初始任务'));
    assert.ok(topRowTitles(root).includes('外部任务'));

    // ---- rename：任务文件被重命名 → 跟随新路径、持久化、视图保留任务 ----
    const oldRaw = app._files.get(path);
    const newPath = 'Archive/Renamed.md';
    app._files.delete(path);
    app._files.set(newPath, oldRaw);
    app._emitVault('rename', { path: newPath }, path);
    await flush(5);
    assert.equal(plugin.services.preferences.getSettings().taskFilePath, newPath, '重命名后设置跟随新路径');
    assert.equal(app._pluginData.taskFilePath, newPath, '新路径已持久化');
    assert.equal(plugin.services.taskStore.path, newPath);
    assert.ok(topRowTitles(root).includes('初始任务'));
    assert.ok(topRowTitles(root).includes('外部追加任务'));
    // 重命名后继续添加：写入新路径
    pressKey(root.querySelector('[data-role="add-input"]'), win, 'Escape');
    click(root.querySelector('.pfc-toolbar [data-action="open-add"]'), win);
    addInput = root.querySelector('[data-role="add-input"]');
    const beforeNew = app._files.get(newPath);
    addInput.value = '重命名后新增';
    addInput.dispatchEvent(new win.Event('input', { bubbles: true }));
    pressKey(addInput, win, 'Enter');
    await flush(4);
    assert.ok(app._files.get(newPath).includes('重命名后新增'));
    assert.ok(!app._files.has(path), '不得在旧路径重新创建文件');
    assert.ok(app._files.get(newPath).startsWith(beforeNew.slice(0, 50)));

    // ---- delete：任务文件被删除 → 防抖刷新为空态 ----
    app._files.delete(newPath);
    app._emitVault('delete', { path: newPath });
    await waitFor(() => root.querySelector('.pfc-empty') !== null && topRowTitles(root).length === 0, 1000);
    assert.equal(topRowTitles(root).length, 0);
    assert.equal(plugin.services.taskStore.snapshot().tasks.length, 0);
    assert.equal(app._files.has(newPath), false, '删除事件刷新不应自动重建文件');
  } finally {
    await env.cleanup();
  }
});
