// 第三轮：PFC/user 画像安全摘要（清洗/过滤/体积/隐私） + 插件自动同步 PUT /api/v1/profile-context。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadTsModule } from './helpers/load-ts.mjs';
import { openPlugin } from './helpers/plugin-harness.mjs';

const profileContext = loadTsModule('src/core/profile-context.ts');
const userProfile = loadTsModule('src/core/user-profile.ts');

function profileDoc(id, body, updated = '2026-12-19') {
  const def = userProfile.USER_PROFILE_DEFS.find((d) => d.id === id);
  assert.ok(def, `missing profile def: ${id}`);
  return {
    def,
    path: `PFC/user/${def.fileName}`,
    raw: '',
    meta: { id, title: def.title, updated },
    body,
    updated,
  };
}

test('cleanProfileItem：去 Markdown 修饰/链接/HTML，屏蔽长数字并截断', () => {
  const cleaned = profileContext.cleanProfileItem(
    '- **重点** [PFC 文档](https://example.com/x) `code` <b>标签</b> 联系 13800138000',
  );
  assert.equal(cleaned, '重点 PFC 文档 code 标签 联系 [已脱敏]');
  assert.equal(profileContext.cleanProfileItem('  - [x] 已完成的事情 '), '已完成的事情');
  assert.equal(profileContext.cleanProfileItem('12345678 是短号，123456789 是长号'), '12345678 是短号，[已脱敏] 是长号');
  assert.ok(profileContext.cleanProfileItem('a'.repeat(500)).length <= profileContext.PROFILE_MAX_ITEM_CHARS);
  assert.ok(profileContext.cleanProfileItem('a'.repeat(500)).endsWith('…'));
});

test('parseProfileSections：忽略 H1/引用/注释/占位项，按小节归并并去重', () => {
  const body = [
    '# 目标与优先级',
    '> 这是模板说明，不应进入摘要',
    '',
    '## 当前重点',
    '- **PFC Agent 接入**',
    '- ',
    '- 待补充',
    '- 整理读书笔记',
    '1. 整理读书笔记',
    '- 手机号 13800138000',
    '',
    '## 空小节',
    '',
    '- ',
    '',
    '## 长期目标',
    '建立稳定作息',
  ].join('\n');
  const sections = profileContext.parseProfileSections(body);
  assert.deepEqual(sections, [
    { heading: '当前重点', items: ['PFC Agent 接入', '整理读书笔记', '手机号 [已脱敏]'] },
    { heading: '长期目标', items: ['建立稳定作息'] },
  ]);
});

test('buildProfileContextPayload：按固定文档顺序输出非模板内容，过滤模板空项且不含敏感键', () => {
  const docs = [
    profileDoc('preferences', '## 沟通方式\n\n- 简洁直接\n\n## 提醒与节奏\n\n- '),
    profileDoc('goals', '## 当前重点\n\n- PFC Agent 接入\n- 手机号 13800138000\n\n## 暂不安排\n\n- '),
    profileDoc('profile', userProfile.buildTemplateBody(userProfile.USER_PROFILE_DEFS[0])),
  ];
  const payload = profileContext.buildProfileContextPayload(docs, { now: new Date('2026-12-19T06:00:00.000Z') });
  assert.equal(payload.schema_version, 1);
  assert.equal(payload.source, 'obsidian-plugin');
  assert.equal(payload.generated_at, '2026-12-19T06:00:00.000Z');
  assert.deepEqual(payload.documents.map((d) => d.id), ['goals', 'preferences'], '空模板文档跳过，顺序按固定文档定义');
  assert.deepEqual(payload.documents[0].sections, [{ heading: '当前重点', items: ['PFC Agent 接入', '手机号 [已脱敏]'] }]);
  assert.deepEqual(payload.documents[1].sections, [{ heading: '沟通方式', items: ['简洁直接'] }]);
  const raw = JSON.stringify(payload);
  assert.equal(raw.includes('13800138000'), false);
  assert.equal(raw.includes('"body"'), false);
  assert.equal(raw.includes('"transcript"'), false);
  assert.equal(raw.includes('"lat"'), false);
  assert.equal(raw.includes('"lon"'), false);
});

test('buildProfileContextPayload：小节/条目/总字节上限生效', () => {
  const lines = ['# 目标与优先级'];
  for (let s = 0; s < 12; s += 1) {
    lines.push('', `## 小节 ${s}`);
    for (let i = 0; i < 25; i += 1) lines.push(`- ${s}-${i}-${'长内容'.repeat(35)}`);
  }
  const payload = profileContext.buildProfileContextPayload([profileDoc('goals', lines.join('\n'))]);
  const bytes = new TextEncoder().encode(JSON.stringify(payload)).length;
  assert.ok(bytes <= profileContext.PROFILE_CONTEXT_MAX_BYTES, `payload ${bytes} <= 24KB`);
  assert.equal(payload.documents.length, 1);
  assert.ok(payload.documents[0].sections.length > 0 && payload.documents[0].sections.length <= profileContext.PROFILE_MAX_SECTIONS_PER_DOC);
  for (const section of payload.documents[0].sections) {
    assert.ok(section.items.length <= profileContext.PROFILE_MAX_ITEMS_PER_SECTION);
  }
  assert.ok(payload.documents[0].sections[0].items.length > 0, '保留前面的核心内容');

  const empty = profileContext.buildProfileContextPayload([]);
  assert.deepEqual(empty.documents, []);
});

test('插件：启动与 PFC/user 修改后自动推送画像摘要，顺序为 reminders → plan-context → profile-context', async () => {
  const goalsPath = 'PFC/user/20-goals.md';
  const initialGoals = '---\npfc_user: 1\nid: goals\ntitle: 目标与优先级\nupdated: 2026-12-19\n---\n\n# 目标与优先级\n\n## 当前重点\n\n- PFC Agent 接入\n- 整理读书笔记\n';
  const originalFetch = globalThis.fetch;
  const puts = [];
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url);
    const method = String(init.method || 'GET').toUpperCase();
    if (method === 'PUT') puts.push({ url: u, body: JSON.parse(String(init.body || '{}')) });
    return { ok: true, status: 200, json: async () => ({ ok: true }) };
  };
  const env = await openPlugin({
    files: { 'PFC/Todo.md': '', [goalsPath]: initialGoals },
    pluginData: {
      hubAutoSync: true,
      hubUrl: 'http://hub.test',
      hubToken: 'pfc_test_token',
      hubAutoArchive: false,
    },
  });
  try {
    await new Promise((resolve) => setTimeout(resolve, 1450));
    const firstPaths = puts.map((p) => p.url.replace('http://hub.test', ''));
    assert.deepEqual(firstPaths.slice(0, 3), ['/api/v1/reminders', '/api/v1/plan-context', '/api/v1/profile-context']);
    const firstProfile = puts.find((p) => p.url.endsWith('/api/v1/profile-context'));
    assert.ok(firstProfile, '启动后推送画像摘要');
    assert.equal(firstProfile.body.documents.length, 1);
    assert.equal(firstProfile.body.documents[0].id, 'goals');
    assert.deepEqual(firstProfile.body.documents[0].sections[0].items, ['PFC Agent 接入', '整理读书笔记']);

    const before = puts.length;
    const updatedGoals = '---\npfc_user: 1\nid: goals\ntitle: 目标与优先级\nupdated: 2026-12-19\n---\n\n# 目标与优先级\n\n## 当前重点\n\n- 学习英语\n';
    env.app._files.set(goalsPath, updatedGoals);
    env.app._emitVault('modify', { path: goalsPath });
    await new Promise((resolve) => setTimeout(resolve, 1450));
    const afterPuts = puts.slice(before).filter((p) => p.url.endsWith('/api/v1/profile-context'));
    assert.ok(afterPuts.length >= 1, 'PFC/user 修改后重新推送画像摘要');
    const latest = afterPuts[afterPuts.length - 1];
    assert.deepEqual(latest.body.documents[0].sections[0].items, ['学习英语']);
  } finally {
    await env.cleanup();
    globalThis.fetch = originalFetch;
  }
});