// 04 第 13 项：插件端导入数据（PFC 备份 / 任务 JSON / Super Productivity 导出 / Markdown 清单 / 纯文本）。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { click, flush, openPlugin } from './helpers/plugin-harness.mjs';
import { loadTsModule } from './helpers/load-ts.mjs';

const di = loadTsModule('src/core/data-import.ts');

const TODO_MD =
  '- [ ] 已有任务 %% pfc: {"pfc_id":"t1","project":null,"priority":null,"scheduled":null,"due":null,"tags":[],"created":"2026-12-01T00:00:00.000Z","completedAt":null,"parent":null} %%\n';

test('parseImportText：Markdown 清单（复选框 / 短语法 / 忽略标题与说明）', () => {
  const md = [
    '---',
    'title: 待办',
    '---',
    '# 今天',
    '',
    '- [ ] 买牛奶 #生活 @2026-12-25',
    '- [x] 写周报 +工作 !2026-12-20 ~30m',
    '* 普通条目',
    '一些说明文字',
    '1. [ ] 编号任务',
    '```',
    '- [ ] 代码块里的行不导入',
    '```',
  ].join('\n');
  const parsed = di.parseImportText(md, '2026-12-18');
  assert.equal(parsed.kind, 'tasks');
  assert.equal(parsed.source, 'markdown');
  assert.equal(parsed.tasks.length, 4);
  assert.deepEqual(parsed.tasks[0], { title: '买牛奶', tags: ['生活'], scheduled: '2026-12-25' });
  assert.equal(parsed.tasks[1].title, '写周报');
  assert.equal(parsed.tasks[1].done, true);
  assert.equal(parsed.tasks[1].project, '工作');
  assert.equal(parsed.tasks[1].due, '2026-12-20');
  assert.equal(parsed.tasks[1].timeEstimate, 30);
  assert.equal(parsed.tasks[2].title, '普通条目');
  assert.equal(parsed.tasks[3].title, '编号任务');
  assert.ok(parsed.skipped >= 2, '标题/说明/代码块被忽略');
});

test('parseImportText：纯文本逐行导入；空内容与无法识别 JSON 报错', () => {
  const parsed = di.parseImportText('第一件事\n\n第二件事 #家', '2026-12-18');
  assert.equal(parsed.kind, 'tasks');
  assert.equal(parsed.source, 'text');
  assert.equal(parsed.tasks.length, 2);
  assert.equal(parsed.tasks[0].title, '第一件事');
  assert.deepEqual(parsed.tasks[1], { title: '第二件事', tags: ['家'] });

  assert.throws(() => di.parseImportText('   ', '2026-12-18'), /导入内容为空/);
  assert.throws(() => di.parseImportText('{bad json', '2026-12-18'), /JSON 解析失败/);
  assert.throws(() => di.parseImportText('{"foo":1}', '2026-12-18'), /无法识别的 JSON/);
  assert.throws(() => di.parseImportText('[]', '2026-12-18'), /没有可导入的任务/);
});

test('parseImportText：任务 JSON 数组 / {tasks} 与 PFC 备份识别', () => {
  const arr = di.parseImportText(
    JSON.stringify([
      { title: '任务 A', done: true, notes: '备注', due: '2026-12-30', project: '工作', tags: ['#x', 'y'], timeEstimate: 45, priority: 'high' },
      { task: '任务 B', completed: true, date: '2026-12-21' },
      { title: '' },
      '任务 C',
    ]),
    '2026-12-18',
  );
  assert.equal(arr.kind, 'tasks');
  assert.equal(arr.source, 'json');
  assert.equal(arr.tasks.length, 3);
  assert.equal(arr.skipped, 1);
  assert.deepEqual(arr.tasks[0], {
    title: '任务 A', done: true, notes: '备注', due: '2026-12-30', project: '工作', tags: ['x', 'y'], priority: 'high', timeEstimate: 45,
  });
  assert.equal(arr.tasks[1].title, '任务 B');
  assert.equal(arr.tasks[1].done, true);
  assert.equal(arr.tasks[1].scheduled, '2026-12-21');
  assert.equal(arr.tasks[2].title, '任务 C');

  const wrapped = di.parseImportText(JSON.stringify({ tasks: [{ title: 'W1' }] }), '2026-12-18');
  assert.equal(wrapped.tasks.length, 1);

  const backup = di.parseImportText(JSON.stringify({ format: 'pfc-backup', version: 1, settings: {}, tasksMarkdown: '' }), '2026-12-18');
  assert.equal(backup.kind, 'backup');
  assert.equal(backup.settingsIncluded, true);
});

test('parseImportText：Super Productivity 导出（任务/标签/项目/完成/删去/子任务备注）', () => {
  const sp = {
    data: {
      task: {
        entities: {
          p1: { id: 'p1', title: '父任务', isDone: false, notes: '父备注', tagIds: ['t1'], projectId: 'pr1', timeEstimate: 3600000, dueDay: '2026-12-24' },
          c1: { id: 'c1', title: '子任务', isDone: true, parentId: 'p1' },
          d1: { id: 'd1', title: '已删任务', isDeleted: true },
        },
      },
      tag: { entities: { t1: { id: 't1', title: '专注' } } },
      project: { entities: { pr1: { id: 'pr1', title: 'PFC' } } },
    },
  };
  const parsed = di.parseImportText(JSON.stringify(sp), '2026-12-18');
  assert.equal(parsed.kind, 'tasks');
  assert.equal(parsed.source, 'super-productivity');
  assert.equal(parsed.tasks.length, 2);
  assert.equal(parsed.skipped, 1);
  assert.equal(parsed.tasks[0].title, '父任务');
  assert.deepEqual(parsed.tasks[0].tags, ['专注']);
  assert.equal(parsed.tasks[0].project, 'PFC');
  assert.equal(parsed.tasks[0].timeEstimate, 60);
  assert.equal(parsed.tasks[0].due, '2026-12-24');
  assert.equal(parsed.tasks[1].title, '子任务');
  assert.equal(parsed.tasks[1].done, true);
  assert.match(parsed.tasks[1].notes, /父任务：父任务/);
});

test('planImportMerge：对现有任务与导入内容自身按规范化标题去重', () => {
  const drafts = [
    { title: '已有任务' },
    { title: '  新任务  ' },
    { title: '新任务' },
    { title: '另一条' },
  ];
  const plan = di.planImportMerge(['已有任务'], drafts);
  assert.equal(plan.toAdd.length, 2);
  assert.equal(plan.duplicates, 2);
  assert.deepEqual(plan.toAdd.map((t) => t.title), ['  新任务  ', '另一条']);
});

function openSettings(env) {
  const tab = env.plugin._settingTabs[0];
  assert.ok(tab, '插件应注册设置页');
  tab.display();
  const root = tab.containerEl.querySelector('.pfc-settings');
  assert.ok(root, '设置页应渲染');
  return { tab, root };
}

function setTextarea(env, tab, value) {
  const ta = tab.containerEl.querySelector('[data-role="import-data-text"]');
  assert.ok(ta, '导入弹窗应有文本框');
  ta.value = value;
  ta.dispatchEvent(new env.win.Event('input', { bubbles: true }));
  return ta;
}

test('设置页「导入数据」：预览、去重追加、不改已有任务、失败提示与取消', async () => {
  const env = await openPlugin({ files: { 'PFC/Todo.md': TODO_MD }, pluginData: {} });
  try {
  const { tab, root } = openSettings(env);
  const openBtn = root.querySelector('[data-action="open-import-data"]');
  assert.ok(openBtn, '设置页应有「导入数据…」按钮');
  click(openBtn, env.win);
  await flush(2);

  let dialog = tab.containerEl.querySelector('[data-role="import-data-dialog"]');
  assert.ok(dialog, '点击后打开导入弹窗');
  let confirm = dialog.querySelector('[data-action="import-data-confirm"]');
  assert.equal(confirm.disabled, true, '未输入内容时确认按钮禁用');
  assert.match(dialog.querySelector('[data-role="import-data-preview"]').textContent, /确认前不会改动任何数据/);

  // 1) 粘贴 Markdown 清单
  setTextarea(env, tab, '# 标题\n- [ ] 已有任务\n- [ ] 买牛奶 #生活 @2026-12-25\n- [x] 写周报 +工作 !2026-12-20\n- [ ] 买牛奶');
  let preview = dialog.querySelector('[data-role="import-data-preview"]');
  assert.match(preview.textContent, /Markdown 清单/);
  assert.match(preview.textContent, /共 4 条任务，将新增 2 条，跳过 2 条重复/);
  assert.equal(preview.querySelectorAll('.pfc-import__sample-item').length, 4);
  confirm = dialog.querySelector('[data-action="import-data-confirm"]');
  assert.equal(confirm.disabled, false, '有可导入任务时确认按钮可用');
  click(confirm, env.win);
  await flush(20);

  assert.equal(tab.containerEl.querySelector('[data-role="import-data-dialog"]'), null, '导入成功后弹窗关闭');
  const settingsRoot = tab.containerEl.querySelector('.pfc-settings');
  assert.match(settingsRoot.querySelector('[data-role="settings-status"]').textContent, /已导入 2 条任务（跳过 2 条重复）/);
  const todo = env.app._files.get('PFC/Todo.md');
  assert.match(todo, /已有任务/);
  assert.match(todo, /买牛奶/);
  assert.match(todo, /写周报/);
  assert.equal((todo.match(/买牛奶/g) || []).length, 1, '重复条目不重复写入');
  const snap = env.plugin.services.taskStore.snapshot();
  const milk = snap.tasks.find((t) => t.title === '买牛奶');
  assert.ok(milk, '任务是解析短语法后的标题');
  assert.deepEqual(milk.tags, ['生活']);
  assert.equal(milk.scheduled, '2026-12-25');
  assert.equal(milk.done, false);
  const weekly = snap.tasks.find((t) => t.title === '写周报');
  assert.equal(weekly.done, true);
  assert.equal(weekly.project, '工作');
  assert.equal(weekly.due, '2026-12-20');

  // 2) 再次打开：非法 JSON 显示错误并禁用确认
  click(settingsRoot.querySelector('[data-action="open-import-data"]'), env.win);
  await flush(2);
  dialog = tab.containerEl.querySelector('[data-role="import-data-dialog"]');
  setTextarea(env, tab, '{bad json');
  preview = dialog.querySelector('[data-role="import-data-preview"]');
  assert.match(preview.textContent, /无法导入：JSON 解析失败/);
  assert.equal(dialog.querySelector('[data-action="import-data-confirm"]').disabled, true);

  // 3) 改为任务 JSON 后恢复可用
  setTextarea(env, tab, JSON.stringify([{ title: '来自 JSON', done: true, due: '2026-12-31', tags: ['导入'] }]));
  preview = dialog.querySelector('[data-role="import-data-preview"]');
  assert.match(preview.textContent, /任务 JSON/);
  assert.match(preview.textContent, /共 1 条任务，将新增 1 条/);
  assert.equal(dialog.querySelector('[data-action="import-data-confirm"]').disabled, false);

  // 4) 取消：不改动任务
  click(dialog.querySelector('[data-action="import-data-cancel"]'), env.win);
  await flush(2);
  assert.equal(tab.containerEl.querySelector('[data-role="import-data-dialog"]'), null);
  assert.equal(env.plugin.services.taskStore.snapshot().tasks.some((t) => t.title === '来自 JSON'), false, '取消后不导入');

  // 5) PFC 全量备份：提示覆盖并恢复设置 + 任务文件
  click(tab.containerEl.querySelector('.pfc-settings [data-action="open-import-data"]'), env.win);
  await flush(2);
  dialog = tab.containerEl.querySelector('[data-role="import-data-dialog"]');
  const backupJson = JSON.stringify({
    format: 'pfc-backup',
    version: 1,
    settings: { taskFilePath: 'PFC/Todo.md', dayBoundary: '05:00' },
    tasksMarkdown: '- [ ] 备份里的任务\n',
  });
  setTextarea(env, tab, backupJson);
  preview = dialog.querySelector('[data-role="import-data-preview"]');
  assert.match(preview.textContent, /PFC 全量备份/);
  assert.match(preview.textContent, /覆盖当前任务文件/);
  click(dialog.querySelector('[data-action="import-data-confirm"]'), env.win);
  await flush(20);
  assert.equal(tab.containerEl.querySelector('[data-role="import-data-dialog"]'), null);
  const statusText = tab.containerEl.querySelector('.pfc-settings [data-role="settings-status"]').textContent;
  assert.match(statusText, /已导入备份：1 条任务，设置已恢复/);
  assert.equal(env.plugin.services.taskStore.snapshot().tasks.some((t) => t.title === '备份里的任务'), true);
  assert.equal(env.plugin.services.preferences.getSettings().dayBoundary, '05:00');

  // 6) Escape/遮罩点击关闭
  click(tab.containerEl.querySelector('.pfc-settings [data-action="open-import-data"]'), env.win);
  await flush(2);
  dialog = tab.containerEl.querySelector('[data-role="import-data-dialog"]');
  click(dialog, env.win);
  await flush(2);
  assert.equal(tab.containerEl.querySelector('[data-role="import-data-dialog"]'), null, '点击遮罩关闭弹窗');
  } finally {
    await env.cleanup();
  }
});