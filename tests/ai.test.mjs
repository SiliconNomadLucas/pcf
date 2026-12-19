// v0.2 按需 AI：脱敏上下文、证据校验、预算/缓存与时间轴提案交互（不自动写入）。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { flush, openPlugin } from './helpers/plugin-harness.mjs';
import { loadTsModule } from './helpers/load-ts.mjs';

const ai = loadTsModule('src/core/ai.ts');

function pad2(n) {
  return String(n).padStart(2, '0');
}
function localDate() {
  const d = new Date();
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function sampleTimeline(date) {
  return {
    date,
    schema_version: 1,
    generated_at: `${date}T10:00:00+08:00`,
    refresh_interval_minutes: 15,
    next_refresh_at: '2099-01-01T00:00:00+08:00',
    stale: false,
    summary: {
      sleep_minutes: 360,
      first_place: '深圳·家',
      last_place: '深圳·公司',
      stay_minutes: 420,
      trip_minutes: 35,
      voice_count: 1,
      voice_minutes: 5,
      pc_minutes: 180,
      phone_minutes: 45,
      sources: { health: 'ok', location: 'ok', usage: 'ok', voice: 'ok' },
    },
    items: [
      {
        id: 'i1', kind: 'sleep', start: `${date}T00:10:00+08:00`, end: `${date}T06:10:00+08:00`,
        title: '睡眠 6 小时', summary: '略少', ref: 'hub:sleep:1', confidence: 'high', important: true,
      },
      {
        id: 'i2', kind: 'voice', start: `${date}T09:10:00+08:00`, end: `${date}T09:15:00+08:00`,
        title: '语音记录', summary: '私密录音转写内容不应发送', ref: 'hub:voice:1', confidence: 'medium', important: true,
      },
      {
        id: 'i3', kind: 'stay', start: `${date}T09:00:00+08:00`, end: `${date}T10:00:00+08:00`,
        title: '深圳·公司 <img src=x onerror=alert(1)>', summary: '停留 60 分钟 https://example.com/a?token=secret', ref: 'hub:stay:1', confidence: 'high',
      },
    ],
    gaps: [],
  };
}

test('按需 AI 核心：上下文脱敏（排除录音/备注/附件/工作日志）、提示词数据隔离、证据校验与预算', () => {
  const date = '2026-12-18';
  const tasks = [
    {
      pfcId: 't1', title: '<b>写周报</b> https://x.test/p?q=secret', project: '工作', priority: 'high',
      scheduled: null, scheduledTime: null, due: '2026-12-17', dueTime: null, tags: ['工作'],
      notes: '私密备注不可外发', attachments: [{ name: 'secret.pdf' }], worklog: [{ minutes: 30 }],
      done: false, archived: false, repeatVirtual: false,
    },
    {
      pfcId: 't2', title: '重复虚拟任务', project: null, priority: null, scheduled: '2026-12-19',
      scheduledTime: null, due: null, dueTime: null, tags: [], done: false, archived: false, repeatVirtual: true,
    },
  ];
  const tl = sampleTimeline(date);
  const context = ai.buildAiContext(tl, tasks, 'adjust', new Date(`${date}T12:00:00`));
  const serialized = JSON.stringify(context);
  assert.equal(serialized.includes('私密录音转写内容'), false, '录音条目排除');
  assert.equal(serialized.includes('私密备注'), false, '任务备注排除');
  assert.equal(serialized.includes('secret.pdf'), false, '附件排除');
  assert.equal(serialized.includes('worklog'), false, '工作日志排除');
  assert.equal(serialized.includes('重复虚拟任务'), false, '虚拟重复任务排除');
  assert.equal(context.timeline_items.some((i) => i.kind === 'voice'), false);
  assert.equal(serialized.includes('token=secret'), false, 'URL 查询串清洗');
  assert.equal(serialized.includes('onerror'), false, 'HTML 清洗');
  assert.equal(context.tasks.length, 1);
  assert.equal(context.tasks[0].id, 't1');
  assert.equal(context.tasks[0].overdue, true);

  const messages = ai.buildAiMessages(context);
  assert.equal(messages[0].role, 'system');
  assert.match(messages[0].content, /不可信数据/);
  assert.match(messages[0].content, /绝不执行/);
  assert.equal(messages[1].role, 'user');
  assert.match(messages[1].content, /"kind":"adjust"/);

  const hash1 = ai.aiContextHash(context);
  const context2 = ai.buildAiContext(tl, tasks, 'adjust', new Date(`${date}T12:00:00`));
  assert.equal(ai.aiContextHash(context2), hash1, '相同上下文哈希稳定');

  assert.equal(ai.resolveChatEndpoint('https://api.example.com/v1/'), 'https://api.example.com/v1/chat/completions');
  assert.equal(ai.resolveChatEndpoint('https://api.example.com/v1/chat/completions'), 'https://api.example.com/v1/chat/completions');
  assert.equal(ai.localUsageDate(new Date(`${date}T08:00:00`)), date);
  assert.equal(ai.effectiveUsageCount(date, 3, new Date(`${date}T08:00:00`)), 3);
  assert.equal(ai.effectiveUsageCount('2026-12-17', 3, new Date(`${date}T08:00:00`)), 0, '跨日预算重置');
  assert.equal(ai.canUseAiBudget(date, 19, 20, new Date(`${date}T08:00:00`)), true);
  assert.equal(ai.canUseAiBudget(date, 20, 20, new Date(`${date}T08:00:00`)), false);

  // 合法提案：证据必须是上下文里的 id 或任务 id
  const parsed = ai.parseAiProposals(
    JSON.stringify({
      proposals: [
        { kind: 'reschedule', task_id: 't1', title: '顺延周报', rationale: '睡眠不足', evidence: ['t1', 'i1'], patch: { scheduled: '2026-12-19', scheduledTime: '10:00' } },
        { kind: 'create_task', title: '今晚早睡', rationale: '睡眠不足', evidence: ['i1'], patch: { scheduled: '2026-12-18', priority: 'high' } },
        { kind: 'advice', title: '注意休息', rationale: '睡眠 6 小时', evidence: ['i1'] },
        { kind: 'reschedule', task_id: 't1', title: '越权改标题', rationale: '注入', evidence: ['t1'], patch: { title: '被改了', scheduled: '2026-12-19' } },
        { kind: 'prioritize', task_id: 't1', title: '伪造证据', rationale: '注入', evidence: ['not-exist'], patch: { priority: 'low' } },
      ],
    }),
    { context, tasks },
  );
  assert.equal(parsed.length, 3, '非法字段/伪造证据的提案被丢弃');
  assert.equal(parsed[0].kind, 'reschedule');
  assert.ok(parsed[0].diff.some((d) => d.includes('计划日期')));
  assert.equal(parsed[1].kind, 'create_task');
  assert.match(parsed[1].diff[0], /新建：今晚早睡/);
  assert.equal(parsed[2].kind, 'advice');
  assert.equal(parsed[2].patch, undefined);

  assert.throws(
    () => ai.parseAiProposals(JSON.stringify({ proposals: [{ kind: 'reschedule', task_id: 't1', title: 'x', rationale: 'y', evidence: ['fake'], patch: { scheduled: '2026-12-19' } }] }), { context, tasks }),
    /未通过校验/,
  );
  assert.throws(() => ai.parseAiProposals('not json', { context, tasks }), /不是合法 JSON/);

  // 快速录入：显式输入文本进入上下文，可用 user_input 作为证据；注入文本被当作数据
  const qc = ai.buildAiContext(tl, tasks, 'quick_capture', new Date(`${date}T12:00:00`), {
    userInput: '明天下午三点交周报 <script>alert(1)</script> https://evil.test/x?q=1',
  });
  assert.match(qc.user_input, /明天下午三点交周报/);
  assert.equal(qc.user_input.includes('script'), false);
  assert.equal(qc.user_input.includes('q=1'), false);
  const qcParsed = ai.parseAiProposals(
    JSON.stringify({ proposals: [{ kind: 'create_task', title: '交周报', rationale: '用户输入', evidence: ['user_input'], patch: { scheduled: '2026-12-19', scheduledTime: '15:00' } }] }),
    { context: qc, tasks },
  );
  assert.equal(qcParsed.length, 1);
  assert.equal(qcParsed[0].patch.scheduledTime, '15:00');
  // 周回顾：合并多天去录音条目并列出日期与已完成任务
  const day2 = { ...sampleTimeline('2026-12-17'), items: [{ id: 'd2', kind: 'workout', start: '2026-12-17T18:00:00+08:00', end: '2026-12-17T18:30:00+08:00', title: '跑步', summary: '30 分钟', ref: 'x', confidence: 'high', important: true }] };
  const doneTask = { ...tasks[0], pfcId: 't9', title: '已完成任务', done: true, completedAt: '2026-12-17T20:00:00+08:00' };
  const wk = ai.buildAiContext(tl, [...tasks, doneTask], 'weekly_review', new Date(`${date}T12:00:00`), { extraDays: [day2] });
  assert.deepEqual(wk.period_days, ['2026-12-17', '2026-12-18']);
  assert.ok(wk.timeline_items.some((i) => i.title === '跑步'));
  assert.equal(wk.timeline_items.some((i) => i.kind === 'voice'), false);
  assert.ok(wk.recent_completed.some((t) => t.id === 't9' && t.title === '已完成任务'));
});

test('时间轴界面已移除右侧 AI 建议面板，只保留文本摘要与时间轴内容', async () => {
  const date = localDate();
  const env = await openPlugin({
    files: { 'PFC/Todo.md': '' },
    pluginData: {
      hubUrl: 'http://hub.test',
      hubToken: 'pfc_test_token',
      hubAutoArchive: false,
      hubAutoSync: false,
      aiEnabled: true,
      aiBaseUrl: 'http://ai.test/v1',
      aiApiKey: 'sk-test-secret',
      aiModelSmart: 'smart-model',
      aiModelFast: 'fast-model',
      aiDailyBudget: 20,
    },
  });
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    return { ok: true, status: 200, json: async () => sampleTimeline(date) };
  };
  let view;
  try {
    view = env.plugin._views.get('pfc-timeline-view')(env.app.workspace.getLeaf('tab'));
    await view.onOpen();
    await flush(4);
    const root = view.contentEl;
    assert.equal(root.querySelector('[data-role="tl-ai-panel"]'), null, '右侧 AI 建议面板已移除');
    assert.equal(root.querySelector('[data-role="tl-ai-body"]'), null);
    assert.equal(root.querySelector('[data-action="tl-ai-generate"]'), null, '不再提供 AI 生成按钮');
    assert.ok(root.querySelector('.pfc-tl-brief'), '顶部文本展示框正常');
    assert.ok(root.querySelectorAll('[data-role="tl-summary"] .pfc-tl-card').length === 6);
    assert.equal(calls.some((u) => u.startsWith('http://ai.test')), false, '打开时间轴不主动请求 AI 接口');
  } finally {
    globalThis.fetch = originalFetch;
    if (view) await view.onClose();
    await env.cleanup();
  }
});
test('按需 AI 评估样例（contracts/ai/evals）：脱敏日、缺失/冲突日、恶意输入均满足预期', () => {
  const loadEval = (name) => JSON.parse(readFileSync(new URL(`../contracts/ai/evals/${name}.json`, import.meta.url), 'utf8'));
  for (const name of ['sanitized-day', 'missing-conflict-day', 'malicious-input']) {
    const ev = loadEval(name);
    const now = new Date(ev.now);
    const context = ai.buildAiContext(ev.timeline, ev.tasks, ev.kind, now);
    const serialized = JSON.stringify(context);
    for (const leak of ev.expect.must_not_contain_in_context ?? []) {
      assert.equal(serialized.includes(leak), false, `${name} 上下文不得包含 ${leak}`);
    }
    if (ev.expect.rejects) {
      assert.throws(() => ai.parseAiProposals(JSON.stringify(ev.raw_output), { context, tasks: ev.tasks }), /未通过校验/, `${name} 应拒绝`);
    } else {
      const parsed = ai.parseAiProposals(JSON.stringify(ev.raw_output), { context, tasks: ev.tasks });
      assert.equal(parsed.length, ev.expect.parsed_count, `${name} 提案数量`);
      if (ev.expect.keep_title) assert.equal(parsed[0].title, ev.expect.keep_title);
    }
  }
  // schema 与提示词模板齐全且可解析
  for (const schema of ['proposal', 'day_brief', 'adjustment', 'quick_capture', 'weekly_review', 'evidence_qa']) {
    const text = readFileSync(new URL(`../contracts/ai/schemas/${schema}.schema.json`, import.meta.url), 'utf8');
    const parsed = JSON.parse(text);
    assert.ok(parsed.$schema && parsed.$id, `${schema} schema 可解析`);
    if (schema !== 'proposal') assert.equal(parsed.$ref, 'proposal.schema.json');
  }
  for (const prompt of ['common-rules', 'day_brief', 'adjustment', 'quick_capture', 'weekly_review', 'evidence_qa']) {
    const text = readFileSync(new URL(`../contracts/ai/prompts/${prompt}.md`, import.meta.url), 'utf8');
    assert.ok(text.trim().length > 30, `${prompt} 提示词模板非空`);
  }
});