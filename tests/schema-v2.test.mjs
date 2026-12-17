// Schema v2 数据模型测试：
// - Markdown（Todo.md + items/*.md + projects/*.md + tags/*.md）为事实权威，data.json 只存设置/UI/回收站；
// - 旧版 data.json 迁移幂等，不再双写备注/实体；
// - 外部编辑、新建、删除、改名项目/标签与任务备注时，权威文件驱动运行时状态。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { flush, openPlugin } from './helpers/plugin-harness.mjs';

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function legacyTaskLine({ id, title, project, tags, notes, scheduled }) {
  const meta = {
    pfc_id: id,
    project: project ?? null,
    priority: 2,
    scheduled: scheduled ?? null,
    due: null,
    tags: tags ?? [],
    created: '2026-12-01T00:00:00.000Z',
    completedAt: null,
    parent: null,
    ...(notes !== undefined ? { notes } : {}),
  };
  return `- [ ] ${title} %% pfc: ${JSON.stringify(meta)} %%`;
}

function projectEntity(overrides = {}) {
  return {
    name: '工作',
    color: 'blue',
    icon: 'briefcase',
    archived: false,
    done: false,
    status: 'active',
    startDate: '2026-12-01',
    dueDate: '2026-12-31',
    tags: ['高优先级'],
    notes: '项目初始备注',
    reviewGoal: null,
    reviewSatisfaction: null,
    ...overrides,
  };
}

test('schema v2 迁移：旧 data.json 实体与 Todo notes 收口到 Markdown，data.json 不再保存实体副本', async () => {
  const env = await openPlugin({
    files: {
      'PFC/Todo.md':
        legacyTaskLine({
          id: 't1',
          title: '迁移任务',
          project: '工作',
          tags: ['高优先级'],
          notes: '旧版备注\n- [ ] 跟进',
          scheduled: '2026-12-17',
        }) + '\n',
    },
    pluginData: {
      dayBoundary: '00:00',
      defaultTagsSeeded: true,
      priorityTagsMigrated: true,
      dataSchemaVersion: 0,
      projectEntities: [projectEntity()],
      tagEntities: [
        { name: '高优先级', color: 'red', category: 'attribute' },
        { name: '职业发展', color: 'blue', category: 'domain' },
        { name: '习惯', color: 'green', category: 'topic' },
      ],
      sections: [{ id: 'sec_1', project: '工作', title: '阶段一' }],
    },
  });
  const savedFiles = env.app._filesObject();
  try {
    const { app, plugin } = env;
    const persisted = app._pluginData;
    assert.equal(persisted.dataSchemaVersion, 2, 'schema 版本升级到 2');
    assert.equal('projectEntities' in persisted, false, 'data.json 不再保存项目实体');
    assert.equal('tagEntities' in persisted, false, 'data.json 不再保存标签实体');

    const settings = plugin.services.preferences.getSettings();
    assert.equal(settings.projectEntities.length, 1);
    assert.equal(settings.projectEntities[0].name, '工作');
    assert.equal(settings.tagEntities.some((t) => t.name === '高优先级'), true);

    const projectMd = app._files.get('PFC/projects/工作.md');
    assert.ok(projectMd, '迁移写入项目权威 Markdown');
    assert.match(projectMd, /pfc_schema:\s*2/);
    assert.match(projectMd, /type:\s*project/);
    assert.match(projectMd, /status:\s*"active"/);
    assert.match(projectMd, /start_date:\s*"2026-12-01"/);
    assert.match(projectMd, /项目初始备注/);
    assert.match(projectMd, /阶段一/);
    assert.match(app._files.get('PFC/tags/高优先级.md') ?? '', /type:\s*tag/);

    const itemMd = app._files.get('PFC/items/t1.md');
    assert.ok(itemMd, '写入任务独立 Markdown');
    assert.match(itemMd, /# 迁移任务/);
    assert.match(itemMd, /## 备注[\s\S]*旧版备注/);
    assert.match(itemMd, /owner:\s*PFC\/Todo\.md/);

    const todo = app._files.get('PFC/Todo.md');
    assert.ok(todo.includes('迁移任务'));
    assert.equal(todo.includes('"notes"'), false, 'Todo.md 不再双写备注');
    assert.equal(todo.includes('旧版备注'), false, 'Todo.md 不再包含备注正文');
    assert.equal(plugin.services.taskStore.snapshot().tasks[0].notes, '旧版备注\n- [ ] 跟进');
  } finally {
    await env.cleanup();
  }

  // 模拟换机/重新同步：只保留 Markdown 与新 data.json（没有任何实体副本）
  const env2 = await openPlugin({
    files: savedFiles,
    pluginData: {
      dataSchemaVersion: 2,
      dayBoundary: '00:00',
      defaultTagsSeeded: true,
      priorityTagsMigrated: true,
    },
  });
  try {
    const settings2 = env2.plugin.services.preferences.getSettings();
    const project = settings2.projectEntities.find((p) => p.name === '工作');
    assert.ok(project, '项目从 Markdown 恢复');
    assert.equal(project.status, 'active');
    assert.equal(project.startDate, '2026-12-01');
    assert.equal(project.notes, '项目初始备注');
    assert.equal(settings2.sections.some((s) => s.project === '工作' && s.title === '阶段一'), true);
    assert.equal(settings2.tagEntities.some((t) => t.name === '高优先级'), true, '标签从 Markdown 恢复');
    assert.equal(env2.plugin.services.taskStore.snapshot().tasks[0].notes, '旧版备注\n- [ ] 跟进', '备注从 items Markdown 恢复');
    assert.equal(env2.app._files.get('PFC/Todo.md').includes('旧版备注'), false);
    assert.ok(env2.app._files.get('PFC/items/t1.md')?.includes('旧版备注'));
  } finally {
    await env2.cleanup();
  }
});

test('schema v2 迁移合并：已有 Markdown 实体优先，旧 data.json 仅补全缺失项，避免覆盖外部编辑', async () => {
  const projectMd = [
    '---',
    'type: project',
    'pfc_schema: 2',
    'name: "工作"',
    'folder: ""',
    'color: "red"',
    'icon: "briefcase"',
    'status: "active"',
    'start_date: ""',
    'due_date: ""',
    'tags: []',
    'archived: false',
    'done: false',
    'completed_at: null',
    'review_goal: null',
    'review_satisfaction: null',
    'hidden: false',
    'sections: []',
    '---',
    '',
    '# 工作',
    '',
    '## 备注',
    '',
    '来自 Markdown 的项目备注',
    '',
  ].join('\n');
  // 旧版（schema v1，无 pfc_schema）的标签镜像格式，真实知识库升级时应优先保留其字段。
  const tagMd = ['---', 'type: tag', 'name: "外部标签"', 'color: "purple"', 'category: "topic"', 'icon: "star"', 'hidden: false', '---', '', '# #外部标签', ''].join('\n');
  const env = await openPlugin({
    files: {
      'PFC/Todo.md': legacyTaskLine({ id: 't1', title: '任务', project: '工作' }) + '\n',
      'PFC/projects/工作.md': projectMd,
      'PFC/tags/外部标签.md': tagMd,
    },
    pluginData: {
      dayBoundary: '00:00',
      defaultTagsSeeded: true,
      priorityTagsMigrated: true,
      projectEntities: [
        projectEntity({ color: 'blue', notes: '旧 data.json 备注' }),
        projectEntity({ name: '生活', color: 'green', notes: '', tags: [] }),
      ],
      tagEntities: [
        { name: '外部标签', color: 'gray', category: 'domain', icon: '' },
        { name: '习惯', color: 'green', category: 'topic' },
      ],
    },
  });
  try {
    const { app, plugin } = env;
    const settings = plugin.services.preferences.getSettings();
    const work = settings.projectEntities.find((p) => p.name === '工作');
    assert.equal(work.color, 'red', '同名实体以 Markdown 为准');
    assert.equal(work.notes, '来自 Markdown 的项目备注');
    assert.ok(settings.projectEntities.some((p) => p.name === '生活'), '旧 data.json 缺失实体补入');
    assert.ok(app._files.has('PFC/projects/生活.md'), '补全实体写入 Markdown');
    assert.equal(settings.tagEntities.some((t) => t.name === '外部标签' && t.color === 'purple'), true, '同名标签以 Markdown 为准');
    assert.equal(settings.tagEntities.some((t) => t.name === '习惯'), true, '旧标签补入');
    assert.ok(app._files.has('PFC/tags/习惯.md'));
    assert.match(app._files.get('PFC/tags/外部标签.md') ?? '', /pfc_schema:\s*2/, '升级后标签 md 规范为 schema 2');
    assert.equal('projectEntities' in app._pluginData, false);
    assert.equal('tagEntities' in app._pluginData, false);
  } finally {
    await env.cleanup();
  }
});

test('schema v2 迁移幂等：重开不重复写入/覆盖 Markdown，data.json 始终保持无实体副本', async () => {
  const env = await openPlugin({
    files: { 'PFC/Todo.md': legacyTaskLine({ id: 't1', title: '任务', project: '工作', notes: '备注' }) + '\n' },
    pluginData: {
      defaultTagsSeeded: true,
      priorityTagsMigrated: true,
      projectEntities: [projectEntity()],
      tagEntities: [{ name: '高优先级', color: 'red', category: 'attribute' }],
    },
  });
  const files = env.app._filesObject();
  const data = JSON.parse(JSON.stringify(env.app._pluginData));
  await env.cleanup();

  const env2 = await openPlugin({ files, pluginData: data });
  try {
    assert.equal(env2.app._pluginData.dataSchemaVersion, 2);
    assert.equal('projectEntities' in env2.app._pluginData, false);
    assert.equal('tagEntities' in env2.app._pluginData, false);
    assert.equal(env2.app._files.get('PFC/projects/工作.md'), files['PFC/projects/工作.md'], '项目 md 未被重写改变');
    assert.equal(env2.app._files.get('PFC/items/t1.md'), files['PFC/items/t1.md'], '任务 md 未被重写改变');
    assert.equal(env2.app._files.get('PFC/Todo.md'), files['PFC/Todo.md'], 'Todo.md 未被重写改变');
  } finally {
    await env2.cleanup();
  }
});

test('外部编辑任务独立 md：备注为权威内容，只更新运行时备注且不回写 Todo.md', async () => {
  const env = await openPlugin({
    files: {
      'PFC/Todo.md':
        legacyTaskLine({ id: 't1', title: '任务一', project: '工作', tags: ['习惯'], notes: '初始备注' }) + '\n',
    },
    pluginData: { dayBoundary: '00:00', defaultTagsSeeded: true, priorityTagsMigrated: true },
  });
  try {
    const { app, plugin } = env;
    const todoBefore = app._files.get('PFC/Todo.md');
    const itemPath = 'PFC/items/t1.md';
    const item = app._files.get(itemPath);
    assert.ok(item?.includes('初始备注'));
    app._files.set(itemPath, item.replace('初始备注', '外部编辑后的备注\n\n- 新清单项'));
    app._emitVault('modify', { path: itemPath });
    await wait(650);
    await flush(4);
    const task = plugin.services.taskStore.snapshot().tasks.find((t) => t.pfcId === 't1');
    assert.equal(task.notes, '外部编辑后的备注\n\n- 新清单项');
    assert.equal(app._files.get('PFC/Todo.md'), todoBefore, '备注编辑不改写 Todo.md');

    // 外部删除 items md：不删除任务，仅清空备注并重建镜像
    app._files.delete(itemPath);
    app._emitVault('delete', { path: itemPath });
    await wait(650);
    await flush(4);
    const after = plugin.services.taskStore.snapshot().tasks.find((t) => t.pfcId === 't1');
    assert.ok(after, '任务仍存在');
    assert.equal(after.notes ?? '', '');
    assert.ok(app._files.has(itemPath), '重新生成任务 md');
  } finally {
    await env.cleanup();
  }
});

test('外部编辑项目/标签 Markdown：修改字段、新建、改名、删除均驱动运行时状态并保持文件规范', async () => {
  const env = await openPlugin({
    files: {
      'PFC/Todo.md':
        legacyTaskLine({ id: 't1', title: '任务一', project: '工作', tags: ['习惯'] }) + '\n',
    },
    pluginData: {
      dayBoundary: '00:00',
      defaultTagsSeeded: true,
      priorityTagsMigrated: true,
      projectEntities: [projectEntity({ tags: [] })],
      tagEntities: [{ name: '习惯', color: 'green', category: 'topic' }],
    },
  });
  try {
    const { app, plugin } = env;
    const projectPath = 'PFC/projects/工作.md';
    let projectMd = app._files.get(projectPath);
    assert.ok(projectMd);
    projectMd = projectMd
      .replace(/color: "[^"]*"/, 'color: "red"')
      .replace('项目初始备注', '外部修改后的项目备注');
    app._files.set(projectPath, projectMd);
    app._emitVault('modify', { path: projectPath });
    await wait(650);
    await flush(4);
    let project = plugin.services.preferences.getSettings().projectEntities.find((p) => p.name === '工作');
    assert.equal(project.color, 'red', '项目颜色从 Markdown 同步');
    assert.equal(project.notes, '外部修改后的项目备注', '项目备注从 Markdown 同步');

    // 外部新建标签 md
    const newTagPath = 'PFC/tags/新标签.md';
    app._files.set(
      newTagPath,
      ['---', 'type: tag', 'pfc_schema: 2', 'name: "新标签"', 'color: "purple"', 'category: "topic"', 'icon: "star"', 'hidden: false', '---', '', '# 新标签', ''].join('\n'),
    );
    app._emitVault('create', { path: newTagPath });
    await wait(650);
    await flush(4);
    let tag = plugin.services.preferences.getSettings().tagEntities.find((t) => t.name === '新标签');
    assert.ok(tag, '外部新建标签出现在设置/侧栏');
    assert.equal(tag.color, 'purple');
    assert.equal(tag.icon, 'star');

    // 在标签 md 内直接改 name → 视作改名并同步任务引用
    const habitPath = 'PFC/tags/习惯.md';
    const habitMd = app._files.get(habitPath).replace('name: "习惯"', 'name: "日常习惯"').replace('# 习惯', '# 日常习惯');
    app._files.set(habitPath, habitMd);
    app._emitVault('modify', { path: habitPath });
    await wait(650);
    await flush(4);
    const renamedSettings = plugin.services.preferences.getSettings();
    assert.equal(renamedSettings.tagEntities.some((t) => t.name === '习惯'), false);
    assert.equal(renamedSettings.tagEntities.some((t) => t.name === '日常习惯'), true);
    const task = plugin.services.taskStore.snapshot().tasks.find((t) => t.pfcId === 't1');
    assert.deepEqual(task.tags, ['日常习惯'], '任务标签引用同步改名');
    assert.ok(app._files.has('PFC/tags/日常习惯.md'));
    assert.equal(app._files.has('PFC/tags/习惯.md'), false, '旧标签 md 清理');

    // 外部删除标签 md → 从设置与任务引用中移除
    const newTagCanonical = 'PFC/tags/新标签.md';
    app._files.delete(newTagCanonical);
    app._emitVault('delete', { path: newTagCanonical });
    await wait(650);
    await flush(4);
    assert.equal(plugin.services.preferences.getSettings().tagEntities.some((t) => t.name === '新标签'), false);
  } finally {
    await env.cleanup();
  }
});

test('外部重命名项目文件但内容不变：恢复规范文件名，不丢失实体', async () => {
  const env = await openPlugin({
    files: { 'PFC/Todo.md': legacyTaskLine({ id: 't1', title: '任务', project: '工作' }) + '\n' },
    pluginData: {
      dayBoundary: '00:00',
      defaultTagsSeeded: true,
      priorityTagsMigrated: true,
      projectEntities: [projectEntity({ tags: [] })],
      tagEntities: [{ name: '习惯', color: 'green', category: 'topic' }],
    },
  });
  try {
    const { app, plugin } = env;
    const oldPath = 'PFC/projects/工作.md';
    const newPath = 'PFC/projects/工作-副本.md';
    const content = app._files.get(oldPath);
    app._files.delete(oldPath);
    app._files.set(newPath, content);
    app._emitVault('rename', { path: newPath }, oldPath);
    await wait(650);
    await flush(6);
    assert.ok(app._files.has(oldPath), '恢复规范项目文件名');
    assert.equal(app._files.has(newPath), false, '移除偏离规范的文件名');
    assert.equal(plugin.services.preferences.getSettings().projectEntities.some((p) => p.name === '工作'), true);
  } finally {
    await env.cleanup();
  }
});