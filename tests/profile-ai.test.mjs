// 用户画像 AI：读取知识库笔记的安全筛选/摘要、JSON 草案校验、预览-确认-写回与冲突保护。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { click, flush, openPlugin } from './helpers/plugin-harness.mjs';
import { loadTsModule } from './helpers/load-ts.mjs';

const profileAi = loadTsModule('src/core/profile-ai.ts');
const profileCore = loadTsModule('src/core/user-profile.ts');

function pad2(n) {
  return String(n).padStart(2, '0');
}
function localDate() {
  const d = new Date();
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function memoryPort(map = new Map()) {
  return {
    files: map,
    async exists(p) {
      return map.has(p);
    },
    async read(p) {
      return map.has(p) ? map.get(p) : null;
    },
    async write(p, data) {
      map.set(p, data);
    },
    async ensureDir() {},
  };
}

test('画像 AI 知识库摘要：范围/排除规则/frontmatter 退出/排序/截断', async () => {
  const files = new Map([
    ['PFC/Todo.md', '# 任务总账\n不应作为知识库素材被读取'],
    ['PFC/user/10-profile.md', '---\npfc_user: 1\nid: profile\n---\n\n# 基本画像\n已有档案'],
    ['Templates/日记模板.md', '# 模板\n不应读取的模板内容'],
    ['回收站/旧笔记.md', '# 回收站\n不应读取'],
    ['.hidden/secret.md', '# 隐藏\n不应读取'],
    ['Notes/关于我.md', '# 关于我\n\n我是一名独立开发者，长期维护个人知识库与电台项目，重视可验证的事实。'],
    ['Notes/目标.md', '---\nupdated: 2026-12-01\ntags: [目标]\n---\n\n# 2026 目标\n\n- 建立稳定作息并完成 PFC 0.2 发布\n- 每周跑步三次'],
    ['Notes/私密.md', '---\nprivate: true\n---\n\n# 私密\n这段私密内容不会被发送给模型，必须跳过。'],
    ['Notes/退出.md', '---\npfc_ai: false\n---\n\n# 不参与 AI\n这段内容标记了 pfc_ai: false 不应读取。'],
    ['Notes/空.md', '---\ntitle: 空\n---\n\n'],
    ['Other/书单.md', `${'阅读记录与书评。'.repeat(500)}`],
    ['Archive/旧资料.md', '# 旧资料\n\n这是一段很长的历史项目复盘与生活记录，用于验证总字符预算截断。'.repeat(40)],
  ]);
  const port = memoryPort(files);
  const refs = [...files.keys()].map((path, i) => ({ path, mtime: 1000 - i }));
  const all = await profileAi.collectKnowledgeDigest(port, refs, { profileDir: 'PFC/user' });
  const includedPaths = all.included.map((f) => f.path);
  for (const excluded of [
    'PFC/Todo.md',
    'PFC/user/10-profile.md',
    'Templates/日记模板.md',
    '回收站/旧笔记.md',
    '.hidden/secret.md',
    'Notes/私密.md',
    'Notes/退出.md',
    'Notes/空.md',
  ]) {
    assert.equal(includedPaths.includes(excluded), false, `不应纳入 ${excluded}`);
  }
  assert.ok(includedPaths.includes('Notes/关于我.md'));
  assert.ok(includedPaths.includes('Notes/目标.md'));
  assert.equal(all.sourceLabel, '整个知识库（排除 PFC、模板与隐藏目录）');
  assert.match(all.digest, /笔记：Notes\/关于我\.md/);
  assert.equal(all.digest.includes('不应作为知识库素材'), false);
  assert.equal(all.digest.includes('私密内容'), false);
  assert.equal(all.eligibleFiles, 7, '路径范围过滤后剩 7 篇候选');
  assert.equal(all.skippedFiles, 3, 'private / pfc_ai:false / 空笔记被跳过');

  // 指定范围只读取对应目录
  const scoped = await profileAi.collectKnowledgeDigest(port, refs, {
    profileDir: 'PFC/user',
    sourceFoldersRaw: 'Notes, Other/',
  });
  assert.ok(scoped.included.every((f) => f.path.startsWith('Notes/') || f.path.startsWith('Other/')));
  assert.equal(scoped.included.some((f) => f.path.startsWith('Archive/')), false);
  assert.match(profileAi.formatProfileSourceLabel('Notes,Other/'), /指定文件夹：Notes、Other/);
  assert.deepEqual(profileAi.parseProfileSourceFolders(' a/b , a/b , \\c\\ '), ['a/b', 'c']);

  // 预算截断：单文件/总数受限并标记 truncated
  const clipped = await profileAi.collectKnowledgeDigest(port, refs, {
    profileDir: 'PFC/user',
    maxFiles: 2,
    maxChars: 400,
    maxCharsPerFile: 40,
  });
  assert.equal(clipped.included.length <= 2, true);
  assert.equal(clipped.truncated, true);
  assert.ok(clipped.totalChars <= 400);
  assert.ok(clipped.included.some((f) => f.truncated));
  assert.match(clipped.digest, /已截断/);

  // 显式路径规则
  assert.equal(profileAi.isKnowledgePathEligible('Notes/a.md', 'PFC/user'), true);
  assert.equal(profileAi.isKnowledgePathEligible('Notes/a.md', 'PFC/user', 'Diary'), false);
  assert.equal(profileAi.isKnowledgePathEligible('Notes/a.md', 'PFC/user', 'Notes'), true);
  assert.equal(profileAi.noteOptsOutOfAi('---\npfc_ai: false\n---\n正文'), true);
  assert.equal(profileAi.noteOptsOutOfAi('---\nprivate: true\n---\n正文'), true);
  assert.equal(profileAi.noteOptsOutOfAi('---\ntitle: 正常\n---\npfc_ai: false 只是正文'), false);
});

test('画像 AI 草案校验：只接受已知档案/真实 evidence/有变化正文，并规范固定小节', async () => {
  const port = memoryPort();
  await profileCore.ensureUserProfileDocuments(port, 'PFC/user', '2026-12-18');
  const docs = await profileCore.loadUserProfileDocuments(port, 'PFC/user');
  const currentProfile = docs.find((d) => d.def.id === 'profile');
  const goals = docs.find((d) => d.def.id === 'goals');
  assert.ok(currentProfile && goals);
  const allowedPaths = ['Notes/关于我.md', 'Notes/目标.md'];
  const raw = '```json\n' + JSON.stringify({
    updates: [
      {
        id: 'profile',
        body: '# 基本画像\n\n## 身份与角色\n\n- 独立开发者\n- 运营个人电台\n\n## 当前阶段\n\n- 在深圳推进 PFC',
        summary: '补充身份与当前阶段',
        evidence: ['Notes/关于我.md'],
      },
      {
        id: 'profile',
        body: '# 基本画像\n\n## 身份与角色\n\n- 重复更新应被忽略',
        summary: '重复 id',
        evidence: ['Notes/关于我.md'],
      },
      {
        id: 'goals',
        body: '# 目标与优先级\n\n## 长期目标\n\n- 编造目标',
        summary: '证据路径伪造',
        evidence: ['Notes/不存在.md'],
      },
      {
        id: 'unknown',
        body: '# 未知\n\n内容',
        summary: '未知 id',
        evidence: ['Notes/关于我.md'],
      },
      {
        id: 'routines',
        body: '# 生活节律\n\n## 典型作息\n\n- 早睡早起',
        summary: '缺 evidence',
        evidence: [],
      },
    ],
  }) + '\n```';
  const updates = profileAi.parseProfileAiUpdates(raw, { docs, allowedPaths, today: '2026-12-18' });
  assert.equal(updates.length, 1, '仅保留唯一有效更新');
  const u = updates[0];
  assert.equal(u.id, 'profile');
  assert.equal(u.summary, '补充身份与当前阶段');
  assert.deepEqual(u.evidence, ['Notes/关于我.md']);
  // 缺失的固定小节自动补齐，已有小节保持
  for (const section of u.def.sections) {
    assert.ok(u.afterBody.includes(`## ${section}`), `应包含固定小节 ${section}`);
  }
  assert.ok(u.added > 0);
  assert.ok(u.changedLines.some((l) => l.op === '+' && /独立开发者/.test(l.text)));

  // 无变化更新被过滤
  const sameBody = profileCore.serializeUserMarkdown(
    currentProfile.def,
    u.afterBody,
    '2026-12-18',
    currentProfile.meta,
  );
  const parsedSame = profileCore.parseUserMarkdown(sameBody);
  const docsWithSame = docs.map((d) => (d.def.id === 'profile' ? { ...d, body: parsedSame.body } : d));
  const noChange = profileAi.parseProfileAiUpdates(
    JSON.stringify({ updates: [{ id: 'profile', body: u.afterBody, summary: '无变化', evidence: ['Notes/关于我.md'] }] }),
    { docs: docsWithSame, allowedPaths, today: '2026-12-18' },
  );
  assert.equal(noChange.length, 0);

  // 非法 JSON 明确报错
  assert.throws(() => profileAi.parseProfileAiUpdates('not json', { docs, allowedPaths, today: '2026-12-18' }), /JSON/);
  // 提示词：知识库被隔离为不可信数据，且 evidence 只列可用路径
  const digest = {
    digest: '--- 笔记：Notes/关于我.md ---\n独立开发者',
    included: [{ path: 'Notes/关于我.md', chars: 5, truncated: false }],
    eligibleFiles: 1,
    skippedFiles: 0,
    totalChars: 5,
    truncated: false,
    sourceLabel: '指定文件夹：Notes',
  };
  const messages = profileAi.buildProfileAiMessages({ digest, docs, today: '2026-12-18' });
  assert.equal(messages.length, 2);
  assert.match(messages[0].content, /不可信数据/);
  assert.match(messages[0].content, /密码\/API Key.*不要写入/s);
  assert.match(messages[1].content, /<knowledge_base>/);
  assert.match(messages[1].content, /Notes\/关于我\.md/);
});

test('关于我面板：AI 读取知识库 → 展示证据与差异预览 → 确认后写回；外部修改时拒绝覆盖', async () => {
  const today = localDate();
  const env = await openPlugin({
    files: { 'PFC/Todo.md': '' },
    pluginData: {
      hubUrl: 'http://hub.test',
      hubToken: '',
      hubAutoSync: false,
      aiEnabled: true,
      aiBaseUrl: 'http://ai.test/v1',
      aiApiKey: 'sk-test',
      aiModelSmart: 'smart-model',
      aiDailyBudget: 5,
      aiUsageDate: today,
      aiUsageCount: 0,
      profileKnowledgeFolders: 'Notes',
    },
  });
  const { root, win, app } = env;
  const originalFetch = globalThis.fetch;
  const calls = [];
  let nextBody = '# 基本画像\n\n## 身份与角色\n\n- 独立开发者\n- 运营个人电台\n\n## 当前阶段\n\n- 在深圳推进 PFC\n\n## 长期方向\n\n- 长期记录与复盘';
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init });
    const payload = {
      choices: [
        {
          message: {
            content: JSON.stringify({
              updates: [
                {
                  id: 'profile',
                  body: nextBody,
                  summary: '补充身份与当前阶段',
                  evidence: ['Notes/关于我.md'],
                },
                {
                  id: 'goals',
                  body: '# 目标与优先级\n\n## 长期目标\n\n- 无依据目标',
                  summary: '应被过滤的伪造依据',
                  evidence: ['Notes/不存在.md'],
                },
              ],
            }),
          },
        },
      ],
    };
    return { ok: true, status: 200, json: async () => payload };
  };
  try {
    click(root.querySelector('.pfc-sidebar__footer-item[data-action="open-profile"]'), win);
    await flush(10);
    assert.ok(root.querySelector('[data-role="profile-ai"]'), '出现 AI 读取知识库区块');
    const aiSection = root.querySelector('[data-role="profile-ai"]');
    assert.match(aiSection.textContent, /已就绪/);
    assert.match(aiSection.textContent, /今日已用 0 \/ 5 次/);
    assert.match(aiSection.textContent, /指定文件夹：Notes/);

    // 知识库索引：排除 PFC 目录与 private 笔记
    app._files.set('Notes/关于我.md', '# 关于我\n\n独立开发者，运营个人电台，当前在深圳推进 PFC。');
    app._files.set('Notes/私密.md', '---\nprivate: true\n---\n\n# 私密\n不应发送');
    app.vault.getMarkdownFiles = () => [
      { path: 'PFC/Todo.md', stat: { mtime: 100 } },
      { path: 'Notes/关于我.md', stat: { mtime: 200 } },
      { path: 'Notes/私密.md', stat: { mtime: 300 } },
      { path: 'Other/不在范围.md', stat: { mtime: 400 } },
    ];
    const beforeRaw = app._files.get('PFC/user/10-profile.md');
    click(aiSection.querySelector('[data-action="profile-ai-build"]'), win);
    await flush(20);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, 'http://ai.test/v1/chat/completions');
    const sent = JSON.parse(calls[0].init.body);
    assert.equal(sent.model, 'smart-model');
    const userMsg = sent.messages[1].content;
    assert.match(userMsg, /Notes\/关于我\.md/);
    assert.match(userMsg, /独立开发者，运营个人电台/);
    assert.equal(userMsg.includes('不应发送'), false, 'private 笔记不发送');
    assert.equal(userMsg.includes('不在范围'), false, '范围外笔记不发送');
    assert.equal(app._files.get('PFC/user/10-profile.md'), beforeRaw, '生成草案阶段不写文件');
    assert.equal(app._settings().aiUsageCount, 1, '成功调用计 1 次预算');

    const preview = root.querySelector('[data-role="profile-ai-preview"]');
    assert.ok(preview, '展示草案预览');
    assert.equal(preview.querySelectorAll('[data-ai-update]').length, 1, '伪造 evidence 的 goals 更新被丢弃');
    assert.match(preview.textContent, /读取 1 篇笔记/);
    assert.match(preview.textContent, /补充身份与当前阶段/);
    assert.match(preview.textContent, /Notes\/关于我\.md/);
    assert.match(preview.textContent, /新增 \d+ 行 \/ 删除 \d+ 行/);
    assert.match(preview.querySelector('.pfc-profile-ai-diff__line.is-add').textContent, /独立开发者/);
    assert.match(root.querySelector('[data-role="profile-ai-notice"]').textContent, /生成 1 份草案/);

    // 取消勾选 → 应用按钮禁用；重新勾选 → 应用
    const checkbox = preview.querySelector('[data-action="profile-ai-toggle"]');
    click(checkbox, win);
    await flush(2);
    assert.equal(root.querySelector('[data-action="profile-ai-apply"]').disabled, true, '取消勾选后不可应用');
    click(root.querySelector('[data-action="profile-ai-toggle"]'), win);
    await flush(2);
    const applyBtn = root.querySelector('[data-action="profile-ai-apply"]');
    assert.equal(applyBtn.disabled, false);
    assert.match(applyBtn.textContent, /应用所选（1）/);
    click(applyBtn, win);
    await flush(20);
    const written = app._files.get('PFC/user/10-profile.md');
    assert.notEqual(written, beforeRaw);
    assert.match(written, /# 基本画像/);
    assert.match(written, /独立开发者/);
    assert.match(written, /updated: .*\n---/);
    assert.equal(root.querySelector('[data-role="profile-ai-preview"]'), null, '应用后预览关闭');
    assert.match(root.querySelector('[data-role="profile-banner"]').textContent, /已将 1 份画像更新写入 PFC\/user/);
    assert.match(root.querySelector('[data-profile-id="profile"]').textContent, /独立开发者/);

    // 第二次生成后文件被外部修改：应用时检测冲突、不覆盖
    nextBody = '# 基本画像\n\n## 身份与角色\n\n- 模型生成的第二版\n';
    click(root.querySelector('[data-action="profile-ai-build"]'), win);
    await flush(20);
    assert.ok(root.querySelector('[data-role="profile-ai-preview"]'));
    const externalRaw = '---\npfc_user: 1\nid: profile\ntitle: 基本画像\nupdated: 2026-12-18\n---\n\n# 基本画像\n\n## 身份与角色\n\n- 外部 Agent 同时写入的新版\n';
    app._files.set('PFC/user/10-profile.md', externalRaw);
    click(root.querySelector('[data-action="profile-ai-apply"]'), win);
    await flush(20);
    assert.equal(app._files.get('PFC/user/10-profile.md'), externalRaw, '冲突时不覆盖外部写入');
    assert.match(root.querySelector('[data-role="profile-ai-error"]').textContent, /已被修改/);
    assert.ok(root.querySelector('[data-role="profile-ai-preview"]'), '未应用的草案仍保留');

    // 丢弃草案
    click(root.querySelector('[data-action="profile-ai-discard"]'), win);
    await flush(2);
    assert.equal(root.querySelector('[data-role="profile-ai-preview"]'), null);
  } finally {
    globalThis.fetch = originalFetch;
    await env.cleanup();
  }
});