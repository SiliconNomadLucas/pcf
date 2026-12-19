// PFC/user 用户画像数据模型 + 「关于我」面板 + 行程时间轴内嵌主界面（不新开标签页）。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { click, flush, openPlugin } from './helpers/plugin-harness.mjs';
import { loadTsModule } from './helpers/load-ts.mjs';

const profileCore = loadTsModule('src/core/user-profile.ts');
const { resolvePfcPaths } = loadTsModule('src/core/paths.ts');

function pad2(n) {
  return String(n).padStart(2, '0');
}
function localDate() {
  const d = new Date();
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function memoryPort() {
  const files = new Map();
  const dirs = new Set();
  return {
    files,
    dirs,
    async exists(p) {
      return files.has(p) || dirs.has(p);
    },
    async read(p) {
      return files.has(p) ? files.get(p) : null;
    },
    async write(p, data) {
      files.set(p, data);
    },
    async ensureDir(p) {
      dirs.add(p);
    },
  };
}

test('PFC/user 数据模型：路径、初始模板、解析/序列化往返、待确认统计与不覆盖规则', async () => {
  const paths = resolvePfcPaths('PFC/Todo.md');
  assert.equal(paths.userDir, 'PFC/user');
  assert.equal(resolvePfcPaths('Work/Todo.md').userDir, 'Work/user');

  const port = memoryPort();
  const today = '2026-12-18';
  const res1 = await profileCore.ensureUserProfileDocuments(port, paths.userDir, today);
  assert.equal(res1.initialized, true);
  assert.equal(res1.files.length, 6, '创建 6 份固定画像');
  assert.equal(res1.created.length, 7, '6 份画像 + README');
  const expected = [
    'PFC/user/README.md',
    'PFC/user/10-profile.md',
    'PFC/user/20-goals.md',
    'PFC/user/30-preferences.md',
    'PFC/user/40-routines.md',
    'PFC/user/50-relationships.md',
    'PFC/user/60-observations.md',
  ];
  for (const p of expected) assert.ok(port.files.has(p), `应创建 ${p}`);
  const readme = port.files.get('PFC/user/README.md');
  assert.match(readme, /Agent 更新约定/);
  assert.match(readme, /不记录密码、API Key/);
  assert.match(readme, /60-observations\.md/);
  assert.match(readme, /置信度/);
  assert.match(port.files.get('PFC/user/10-profile.md'), /^---\npfc_user: 1\nid: profile\ntitle: "?基本画像"?\nupdated: 2026-12-18\n---/);

  const parsed = profileCore.parseUserMarkdown(port.files.get('PFC/user/20-goals.md'));
  assert.equal(parsed.meta.id, 'goals');
  assert.equal(parsed.meta.updated, today);
  assert.match(parsed.body, /## 长期目标/);
  assert.equal(profileCore.isTemplateOnlyBody(parsed.body), true, '纯模板骨架视为尚未归档');
  assert.equal(profileCore.isTemplateOnlyBody('## 长期目标\n\n- 建立稳定作息'), false);

  // 序列化保留旧 meta 扩展字段、更新 updated、去掉重复 H1
  const nextRaw = profileCore.serializeUserMarkdown(
    profileCore.USER_PROFILE_DEFS.find((d) => d.id === 'goals'),
    '## 长期目标\n\n- 建立稳定作息\n',
    '2026-12-19',
    { ...parsed.meta, source: 'agent:timeline' },
  );
  assert.match(nextRaw, /updated: 2026-12-19/);
  assert.match(nextRaw, /source: agent:timeline/);
  const reparsed = profileCore.parseUserMarkdown(nextRaw);
  assert.equal(reparsed.meta.id, 'goals');
  assert.equal(reparsed.body.trim(), '## 长期目标\n\n- 建立稳定作息');
  const stripped = profileCore.stripDuplicateHeading(parsed.body, '目标与优先级');
  assert.equal(stripped.startsWith('# 目标与优先级'), false, '去掉与卡片标题重复的 H1');
  assert.ok(stripped.includes('## 长期目标'));

  // 已有任何画像文件时不再自动补齐/覆盖，尊重用户删除
  port.files.set('PFC/user/10-profile.md', nextRaw.replace('目标与优先级', '基本画像'));
  port.files.delete('PFC/user/50-relationships.md');
  const res2 = await profileCore.ensureUserProfileDocuments(port, paths.userDir, today);
  assert.equal(res2.initialized, false);
  assert.equal(res2.created.length, 0);
  assert.equal(port.files.has('PFC/user/50-relationships.md'), false, '不自动补回被删除的档案');
  assert.equal(port.files.get('PFC/user/10-profile.md'), nextRaw.replace('目标与优先级', '基本画像'), '不覆盖已有内容');

  // 待确认观察按列表项统计
  const docs = [
    profileCore.parseUserProfileDocument(
      profileCore.USER_PROFILE_DEFS.find((d) => d.id === 'observations'),
      'PFC/user/60-observations.md',
      '---\npfc_user: 1\nid: observations\ntitle: 观察\nupdated: 2026-12-18\n---\n\n## 待确认\n\n- 待确认 · 2026-12-18 · 置信度：中 · 上午精力更好\n- 待确认 · 2026-12-18 · 晚间阅读更专注\n',
    ),
  ];
  assert.equal(profileCore.countPendingObservations(docs), 2);
});

async function openProfile(env) {
  click(env.root.querySelector('.pfc-sidebar__footer-item[data-action="open-profile"]'), env.win);
  await flush(10);
}

test('关于我面板：入口在回收站与设置之间，主区卡片展示、首次初始化 PFC/user、编辑保存与外部更新冲突保护', async () => {
  const env = await openPlugin({ files: { 'PFC/Todo.md': '' } });
  const { root, win, app } = env;
  try {
    const leavesBefore = app._leaves.length;
    assert.equal(app._files.has('PFC/user/README.md'), false, '打开前不自动写 PFC/user');
    await openProfile(env);

    // 停留在同一标签页，使用右侧主界面
    assert.equal(app._leaves.length, leavesBefore, '打开「关于我」不新建标签页');
    const main = root.querySelector('.pfc-main');
    assert.equal(main.dataset.mainModule, 'profile');
    assert.ok(main.querySelector('.pfc-profile-view'));
    assert.equal(main.querySelector('.pfc-toolbar'), null, '模块视图不渲染任务工具栏');
    assert.equal(root.querySelector('.pfc-sidebar__footer-item[data-action="open-profile"]').classList.contains('is-active'), true);
    assert.equal(root.querySelector('.pfc-timeline-entry').classList.contains('is-active'), false);
    assert.equal(root.querySelector('.pfc-nav-item[data-scope="today"]').classList.contains('is-active'), false, '任务范围在模块视图不显示激活态');

    // 首次打开初始化 README + 6 份档案
    assert.equal(app._files.size > 0 && app._files.has('PFC/user/README.md'), true);
    assert.equal(root.querySelectorAll('.pfc-profile-card').length, 6);
    assert.match(root.querySelector('[data-role="profile-status"]').textContent, /6 \/ 6 份档案/);
    assert.match(root.querySelector('[data-role="profile-banner"]').textContent, /已创建 PFC\/user 初始档案（7 个 Markdown 文件）/);
    assert.equal(root.querySelector('[data-profile-id="observations"]').classList.contains('is-wide'), true);
    assert.match(root.querySelector('[data-profile-id="profile"] .pfc-profile-card__empty').textContent, /尚未归档/);
    assert.match(root.querySelector('[data-role="profile-stats"]').textContent, /0 \/ 6|6 \/ 6/);

    // 编辑「目标与优先级」并保存：保留 frontmatter，更新正文与 updated
    click(root.querySelector('.pfc-profile-card[data-profile-id="goals"] [data-action="profile-edit"]'), win);
    await flush(2);
    const editor = root.querySelector('[data-role="profile-editor"]');
    assert.ok(editor, '出现内联编辑器');
    editor.value = '## 长期目标\n\n- 建立稳定作息\n\n## 当前重点\n\n- 完成 PFC 插件';
    editor.dispatchEvent(new win.Event('input', { bubbles: true }));
    click(root.querySelector('[data-action="profile-save"]'), win);
    await flush(8);
    const goalsRaw = app._files.get('PFC/user/20-goals.md');
    assert.match(goalsRaw, /id: goals/);
    assert.match(goalsRaw, new RegExp(`updated: ${localDate()}`));
    assert.match(goalsRaw, /建立稳定作息/);
    assert.match(goalsRaw, /## 当前重点/);
    assert.equal(root.querySelector('[data-role="profile-editor"]'), null);
    assert.match(root.querySelector('[data-profile-id="goals"]').textContent, /建立稳定作息/);
    assert.match(root.querySelector('[data-role="profile-banner"]').textContent, /已保存到 PFC\/user\/20-goals\.md/);
    assert.match(root.querySelector('[data-profile-id="goals"] .pfc-profile-updated').textContent, new RegExp(localDate()));

    // 编辑期间被外部修改：拒绝覆盖并保留草稿
    click(root.querySelector('.pfc-profile-card[data-profile-id="preferences"] [data-action="profile-edit"]'), win);
    await flush(2);
    const prefEditor = root.querySelector('[data-role="profile-editor"]');
    prefEditor.value = '## 沟通方式\n\n- 我覆盖了外部内容';
    prefEditor.dispatchEvent(new win.Event('input', { bubbles: true }));
    const externalRaw = '---\npfc_user: 1\nid: preferences\ntitle: 偏好与协作\nupdated: 2026-12-18\n---\n\n## 沟通方式\n\n- 外部 Agent 写入的偏好\n';
    app._files.set('PFC/user/30-preferences.md', externalRaw);
    click(root.querySelector('[data-action="profile-save"]'), win);
    await flush(8);
    assert.match(root.querySelector('.pfc-profile-edit-error').textContent, /外部更新/);
    assert.equal(app._files.get('PFC/user/30-preferences.md'), externalRaw, '冲突时不覆盖外部文件');
    assert.equal(root.querySelector('[data-role="profile-editor"]').value, '## 沟通方式\n\n- 我覆盖了外部内容', '保留用户草稿');
    click(root.querySelector('[data-action="profile-cancel"]'), win);
    await flush(2);
    click(root.querySelector('[data-action="profile-refresh"]'), win);
    await flush(6);
    assert.match(root.querySelector('[data-profile-id="preferences"]').textContent, /外部 Agent 写入的偏好/);

    // 外部同步/Agent 修改 PFC/user 时 watcher 防抖刷新（非编辑态）
    const profileRaw = '---\npfc_user: 1\nid: profile\ntitle: 基本画像\nupdated: 2026-12-18\n---\n\n# 基本画像\n\n## 身份与角色\n\n- 独立开发者\n';
    app._files.set('PFC/user/10-profile.md', profileRaw);
    app._emitVault('modify', { path: 'PFC/user/10-profile.md' });
    await new Promise((resolve) => setTimeout(resolve, 620));
    await flush(4);
    assert.match(root.querySelector('[data-profile-id="profile"]').textContent, /独立开发者/);
    assert.equal(root.querySelector('[data-profile-id="profile"] .pfc-note-line--h1'), null, '正文开头与卡片标题重复的 H1 不重复显示');
    assert.match(root.querySelector('[data-role="profile-banner"]').textContent, /已同步外部更新/);

    // 点任务范围回到任务主界面
    click(root.querySelector('.pfc-nav-item[data-scope="today"]'), win);
    await flush(2);
    assert.equal(root.querySelector('.pfc-main').dataset.mainModule, 'tasks');
    assert.ok(root.querySelector('.pfc-toolbar'));
    assert.equal(root.querySelector('.pfc-profile-view'), null);
    assert.equal(root.querySelector('.pfc-sidebar__footer-item[data-action="open-profile"]').classList.contains('is-active'), false);
  } finally {
    await env.cleanup();
  }
});

test('关于我面板：已有单个画像文件时只展示已有文件、不自动创建其余档案；空目录可手动初始化', async () => {
  const existing = '---\npfc_user: 1\nid: profile\ntitle: 基本画像\nupdated: 2026-12-17\n---\n\n## 身份与角色\n\n- 已有内容\n';
  const env = await openPlugin({ files: { 'PFC/Todo.md': '', 'PFC/user/10-profile.md': existing } });
  try {
    await openProfile(env);
    assert.equal(env.root.querySelectorAll('.pfc-profile-card').length, 1);
    assert.match(env.root.querySelector('[data-profile-id="profile"]').textContent, /已有内容/);
    assert.equal(env.app._files.has('PFC/user/20-goals.md'), false, '已有画像时不批量创建其他档案');
    assert.match(env.root.querySelector('[data-role="profile-status"]').textContent, /1 \/ 6 份档案/);
  } finally {
    await env.cleanup();
  }
});

function sampleTimeline(date) {
  return {
    date,
    schema_version: 1,
    generated_at: `${date}T10:00:00+08:00`,
    refresh_interval_minutes: 15,
    next_refresh_at: '2099-01-01T00:00:00+08:00',
    stale: false,
    summary: {
      sleep_minutes: 455,
      first_place: '深圳·家',
      last_place: '深圳·公司',
      places_visited: ['深圳·家', '深圳·公司'],
      stay_minutes: 420,
      trip_minutes: 35,
      trip_modes: ['地铁'],
      voice_count: 0,
      voice_minutes: 0,
      tasks_done: 0,
      tasks_total: 1,
      workout_minutes: 0,
      reading_minutes: 0,
      pc_minutes: 120,
      phone_minutes: 20,
      notifications: 0,
      sources: { health: 'ok', location: 'ok', usage: 'ok', voice: 'missing', reading: 'missing', notification: 'ok' },
    },
    items: [
      {
        id: 'i1',
        kind: 'stay',
        start: `${date}T08:00:00+08:00`,
        end: `${date}T09:00:00+08:00`,
        title: '深圳·家',
        summary: '停留 60 分钟',
        ref: 'hub:stay:1',
        confidence: 'high',
      },
    ],
    gaps: [],
  };
}

test('行程时间轴：嵌入当前 Todo 标签页右侧主界面，不新建标签页；命令/切换/旧独立标签回收均正确', async () => {
  const date = localDate();
  const env = await openPlugin({
    files: { 'PFC/Todo.md': '' },
    pluginData: { hubUrl: 'http://hub.test', hubToken: 'pfc_test_token', hubAutoSync: false },
  });
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    return { ok: true, status: 200, json: async () => sampleTimeline(date) };
  };
  const { root, win, app } = env;
  try {
    const leavesBefore = app._leaves.length;
    click(root.querySelector('.pfc-timeline-entry'), win);
    await flush(8);
    assert.equal(app._leaves.length, leavesBefore, '打开时间轴不新建 Obsidian 标签页');
    const main = root.querySelector('.pfc-main');
    assert.equal(main.dataset.mainModule, 'timeline');
    assert.ok(main.querySelector('.pfc-timeline-view.pfc-timeline-view--embedded'), '时间轴渲染在右侧主界面内');
    assert.equal(main.querySelector('.pfc-toolbar'), null, '不渲染任务工具栏');
    assert.equal(root.querySelector('.pfc-timeline-entry').classList.contains('is-active'), true);
    assert.equal(root.querySelector('.pfc-nav-item[data-scope="today"]').classList.contains('is-active'), false);
    assert.ok(main.querySelector('[data-role="tl-digest"]'), '时间轴默认展示摘要');
    click(main.querySelector('[data-action="tl-filter"][data-filter="all"]'), win);
    await flush(2);
    assert.equal(main.querySelectorAll('.pfc-tl-row').length, 1);
    assert.ok(app._files.has(`PFC/trace/${date.replace(/-/g, '')}.md`), '仍可自动归档到 PFC/trace');

    // 切到「关于我」再通过命令打开时间轴：仍复用同一 Todo 叶子
    await openProfile(env);
    assert.equal(root.querySelector('.pfc-main').dataset.mainModule, 'profile');
    env.plugin._commands.find((c) => c.id === 'open-timeline-view').callback();
    await flush(8);
    assert.equal(app._leaves.length, leavesBefore, '命令打开时间轴也不新建标签页');
    assert.equal(root.querySelector('.pfc-main').dataset.mainModule, 'timeline');
    assert.ok(root.querySelector('.pfc-timeline-view--embedded'));
    assert.equal(root.querySelector('.pfc-profile-view'), null, '离开关于我后销毁其面板');
    assert.equal(root.querySelector('[data-action="open-profile"]').classList.contains('is-active'), false);

    // 回到任务
    click(root.querySelector('.pfc-nav-item[data-scope="today"]'), win);
    await flush(2);
    assert.equal(root.querySelector('.pfc-main').dataset.mainModule, 'tasks');
    assert.ok(root.querySelector('.pfc-toolbar'));
    assert.equal(root.querySelector('.pfc-timeline-view'), null);
    assert.equal(root.querySelector('.pfc-timeline-entry').classList.contains('is-active'), false);
    assert.equal(root.querySelector('.pfc-nav-item[data-scope="today"]').classList.contains('is-active'), true);

    // 旧工作区残留的独立时间轴标签应可被回收关闭
    let detached = false;
    const legacy = {
      viewState: { type: 'pfc-timeline-view' },
      detach() {
        detached = true;
      },
    };
    const originalGet = app.workspace.getLeavesOfType;
    app.workspace.getLeavesOfType = (type) => (type === 'pfc-timeline-view' ? [legacy] : originalGet.call(app.workspace, type));
    env.plugin.closeLegacyTimelineLeaves();
    app.workspace.getLeavesOfType = originalGet;
    assert.equal(detached, true, '旧独立时间轴标签会被关闭回收');
  } finally {
    globalThis.fetch = originalFetch;
    await env.cleanup();
  }
});