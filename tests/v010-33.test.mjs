// V010-33：独立 md 文件（任务/项目）使用可读的「## 备注」区域保存备注，去掉复杂 %% pfc JSON；在 Obsidian 中编辑备注区可回写任务/项目。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadTsModule } from './helpers/load-ts.mjs';
import { flush, openPlugin, shiftDate } from './helpers/plugin-harness.mjs';

const notesUtil = loadTsModule('src/storage/notes-section.ts');
const entityMirror = loadTsModule('src/storage/entity-mirror.ts');
const { extractNotesSection, extractProjectReviewSection, readFrontmatterField } = notesUtil;

function taskLine(id, title, meta = {}) {
  const base = {
    pfc_id: id,
    project: null,
    priority: null,
    scheduled: null,
    due: null,
    tags: [],
    created: '2026-12-17T07:18:49.899Z',
    completedAt: null,
    parent: null,
    ...meta,
  };
  return `- [ ] ${title} %% pfc: ${JSON.stringify(base)} %%`;
}
function lineMeta(raw, id) {
  const line = raw.split('\n').find((l) => l.includes(`"pfc_id":"${id}"`));
  assert.ok(line, `找到任务 ${id}`);
  return JSON.parse(line.match(/%% pfc: (\{.*\}) %%/)[1]);
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test('V010-33 备注区工具：提取/读 frontmatter 支持 Markdown 代码块与多行备注', () => {
  const md = ['---', 'id: "t1"', 'name: "工作"', '---', '', '# 测试', '', '## 备注', '', '第一行', '- [ ] 清单', '```md', '## 不是标题', '```', '最后一行', '', '## 其他', '忽略'].join('\n');
  assert.equal(extractNotesSection(md), '第一行\n- [ ] 清单\n```md\n## 不是标题\n```\n最后一行\n\n## 其他\n忽略');
  assert.equal(extractNotesSection('# 无备注区'), null);
  assert.equal(readFrontmatterField(md, 'id'), 't1');
  assert.equal(readFrontmatterField(md, 'name'), '工作');
});

test('V010-33 任务独立 md：不含 %% pfc JSON，备注在「## 备注」区域；编辑该区域会回写任务 notes', async () => {
  const env = await openPlugin({
    files: {
      'PFC/Todo.md': taskLine('t1', '测试', { notes: '备注文字', scheduled: shiftDate(new Date().toISOString().slice(0, 10), 1), tags: ['工作'], timeSpent: 0.05, worklog: [{ date: '2026-12-17', minutes: 0.05, at: '2026-12-17T07:23:52.791Z' }] }) + '\n',
    },
    pluginData: { dayBoundary: '00:00' },
  });
  try {
    const { plugin, app } = env;
    await flush(3);
    const path = 'PFC/items/t1.md';
    const content = app._files.get(path);
    assert.ok(content, '生成任务独立 md');
    assert.ok(!content.includes('%% pfc'), '不再出现复杂 %% pfc JSON 元数据');
    assert.ok(!content.includes('"notes"'), '备注不再塞进 JSON 元数据');
    assert.ok(content.includes('## 备注'), '包含专门的备注区域');
    assert.ok(content.includes('备注文字'), '备注正文可读');
    assert.ok(content.includes('- [ ] 测试'), '任务行可读且无元数据尾巴');
    assert.equal(readFrontmatterField(content, 'id'), 't1');
    assert.equal(readFrontmatterField(content, 'title'), '测试');

    // 模拟用户在 Obsidian 中编辑独立 md 的备注区
    const edited = content.replace('备注文字', '## 新想法\n\n- 记下第一条\n\n继续编辑后的备注');
    app._files.set(path, edited);
    app._emitVault('modify', { path });
    await wait(1400);
    await flush(6);
    const meta = lineMeta(app._files.get('PFC/Todo.md'), 't1');
    assert.equal(meta.notes, undefined, '备注不再双写 Todo.md 元数据，任务独立 md 为唯一权威');
    const after = app._files.get(path);
    assert.ok(!after.includes('%% pfc'), '回写后仍不出现 %% pfc 元数据');
    assert.ok(after.includes('## 备注') && after.includes('继续编辑后的备注'));
    // 其他字段未被备注编辑破坏
    assert.ok(app._files.get('PFC/Todo.md').includes('测试'), '任务标题未被破坏');
    assert.deepEqual(meta.tags, ['工作']);
    assert.equal(plugin.services.taskStore.snapshot().tasks[0].title, '测试');
    assert.equal(plugin.services.taskStore.snapshot().tasks[0].notes, '## 新想法\n\n- 记下第一条\n\n继续编辑后的备注');
  } finally {
    await env.cleanup();
  }
});

test('V010-33 项目 md：包含「## 备注」区域；编辑后同步回项目设置且镜像保持一致', async () => {
  const env = await openPlugin({
    files: { 'PFC/Todo.md': '' },
    pluginData: {
      dayBoundary: '00:00',
      projectEntities: [{ name: '工作', color: 'blue', archived: false, notes: '项目初始备注' }],
    },
  });
  try {
    const { plugin, app } = env;
    await flush(2);
    const path = 'PFC/projects/工作.md';
    const content = app._files.get(path);
    assert.ok(content, '生成项目 md');
    assert.ok(!content.includes('%% pfc'), '项目 md 不含复杂元数据');
    assert.ok(content.includes('## 备注'), '项目 md 含备注区域');
    assert.ok(content.includes('项目初始备注'));
    assert.equal(readFrontmatterField(content, 'name'), '工作');

    app._files.set(path, content.replace('项目初始备注', '项目新备注\n- 下一步计划'));
    app._emitVault('modify', { path });
    await wait(750);
    await flush(4);
    const saved = plugin.services.preferences.getSettings().projectEntities.find((p) => p.name === '工作');
    assert.equal(saved.notes, '项目新备注\n- 下一步计划');
    assert.ok(app._files.get(path).includes('项目新备注\n- 下一步计划'), '镜像保留用户项目备注');

    // 直接调用实体镜像也应输出可读备注区（且不覆盖清空）
    await entityMirror.syncEntityMarkdown(plugin.services.vaultFiles, plugin.services.preferences.getSettings());
    await flush(2);
    assert.ok(app._files.get(path).includes('## 备注'));
    assert.ok(app._files.get(path).includes('项目新备注'));
  } finally {
    await env.cleanup();
  }
});

test('V010-33 备注与项目复盘允许任意级别 Markdown 标题（含一级标题）并完整往返', () => {
  const md = [
    '---',
    'id: "t1"',
    '---',
    '',
    '# 测试任务',
    '',
    '## 备注',
    '',
    '# 会议纪要',
    '- [ ] 跟进',
    '',
    '## 结论',
    '正常',
    '',
    '## 项目复盘',
    '',
    '# 复盘重点',
    '继续保持',
  ].join('\n');
  assert.equal(
    extractNotesSection(md),
    '# 会议纪要\n- [ ] 跟进\n\n## 结论\n正常',
    '备注中的一级标题不会被当作区域结束标记',
  );
  assert.equal(
    extractProjectReviewSection(md),
    '# 复盘重点\n继续保持',
    '项目复盘中的一级标题同样保留',
  );
  assert.equal(extractNotesSection('# 无备注区'), null);
  assert.equal(extractProjectReviewSection('# 无复盘区'), null);
});
