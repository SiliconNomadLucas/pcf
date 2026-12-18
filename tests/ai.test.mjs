// v0.2 按需 AI：脱敏上下文、证据校验、预算/缓存与时间轴提案交互（不自动写入）。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { click, flush, inputText, openPlugin } from './helpers/plugin-harness.mjs';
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

test('按需 AI 时间轴交互：生成提案、缓存命中、接受写入、撤销、新建任务与撤销、Markdown 可读', async () => {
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
  const added = await env.plugin.services.taskStore.addTask({ title: '写周报', notes: '私密备注不可外发' });
  const taskId = added.task.pfcId;
  const originalFetch = globalThis.fetch;
  const calls = [];
  const aiBodies = [];
  let aiCallCount = 0;
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url);
    calls.push(u);
    if (u.startsWith('http://ai.test/v1/chat/completions')) {
      aiCallCount += 1;
      aiBodies.push(String(init.body || ''));
      const content = JSON.stringify({
        proposals: [
          {
            kind: 'reschedule', task_id: taskId, title: '把周报顺延到明天', rationale: '今天睡眠只有 6 小时，建议顺延',
            evidence: [taskId, 'i1'], patch: { scheduled: '2026-12-19', scheduledTime: '10:00' },
          },
          {
            kind: 'create_task', title: '今晚 22:30 前入睡', rationale: '补足睡眠',
            evidence: ['i1'], patch: { scheduled: date, scheduledTime: '22:30', priority: 'high' },
          },
        ],
      });
      return {
        ok: true,
        status: 200,
        json: async () => ({ choices: [{ message: { content } }] }),
      };
    }
    return { ok: true, status: 200, json: async () => sampleTimeline(date) };
  };
  let view;
  try {
    const factory = env.plugin._views.get('pfc-timeline-view');
    assert.equal(typeof factory, 'function');
    view = factory(env.app.workspace.getLeaf('tab'));
    await view.onOpen();
    await flush(4);
    const root = view.contentEl;
    assert.match(root.querySelector('[data-role="tl-ai-meta"]').textContent, /今日已用 0\/20 次/);
    assert.match(root.querySelector('[data-role="tl-ai-body"]').textContent, /生成调整建议/);

    click(root.querySelector('[data-action="tl-ai-generate"]'), env.win);
    await flush(5);
    assert.equal(aiCallCount, 1);
    assert.equal(calls.filter((u) => u.startsWith('http://ai.test')).length, 1);
    assert.match(root.querySelector('[data-role="tl-ai-panel"]').textContent, /把周报顺延到明天/);
    assert.equal(root.querySelectorAll('.pfc-tl-ai-item').length, 2);
    const sent = aiBodies[0];
    assert.match(sent, /"model":"smart-model"/);
    assert.equal(sent.includes('私密录音转写内容'), false, '录音转写不发送');
    assert.equal(sent.includes('私密备注不可外发'), false, '备注不发送');
    assert.match(root.querySelector('[data-role="tl-ai-meta"]').textContent, /今日已用 1\/20 次/);
    assert.equal(env.plugin.services.preferences.getSettings().aiUsageCount, 1);
    // 用户未点接受前不得有任何写入
    assert.equal(env.plugin.services.taskStore.snapshot().tasks.find((t) => t.pfcId === taskId).scheduled, null);

    // 同一上下文再次生成：命中缓存，不再请求模型、不增加预算
    click(root.querySelector('[data-action="tl-ai-generate"]'), env.win);
    await flush(4);
    assert.equal(aiCallCount, 1, '缓存命中不重复请求 AI');
    assert.match(root.querySelector('[data-role="tl-ai-meta"]').textContent, /缓存命中/);
    assert.equal(env.plugin.services.preferences.getSettings().aiUsageCount, 1);

    // 接受改期提案 → 写入 Markdown
    const firstAccept = root.querySelector('[data-action="tl-ai-accept"]');
    assert.ok(firstAccept);
    click(firstAccept, env.win);
    await flush(6);
    const updated = env.plugin.services.taskStore.snapshot().tasks.find((t) => t.pfcId === taskId);
    assert.equal(updated.scheduled, '2026-12-19');
    assert.equal(updated.scheduledTime, '10:00');
    const mdAfterAccept = env.app._files.get('PFC/Todo.md');
    assert.match(mdAfterAccept, /写周报/);
    assert.match(mdAfterAccept, /2026-12-19/);
    assert.match(root.querySelector('[data-role="tl-ai-panel"]').textContent, /已应用提案并写入 Vault/);

    // 撤销改期 → 恢复原值
    click(root.querySelector('[data-action="tl-ai-undo"]'), env.win);
    await flush(6);
    const undone = env.plugin.services.taskStore.snapshot().tasks.find((t) => t.pfcId === taskId);
    assert.equal(undone.scheduled, null);
    assert.equal(undone.scheduledTime, null);

    // 接受新建任务 → 文件新增可读任务；撤销后删除
    const acceptButtons = [...root.querySelectorAll('[data-action="tl-ai-accept"]')];
    const createAccept = acceptButtons.find((b) => {
      const node = b.closest('.pfc-tl-ai-item');
      return node && node.textContent.includes('今晚 22:30 前入睡');
    });
    assert.ok(createAccept, '存在新建任务接受按钮');
    const beforeCount = env.plugin.services.taskStore.snapshot().tasks.length;
    click(createAccept, env.win);
    await flush(6);
    const afterCreate = env.plugin.services.taskStore.snapshot().tasks;
    assert.equal(afterCreate.length, beforeCount + 1);
    assert.ok(afterCreate.some((t) => t.title === '今晚 22:30 前入睡' && t.scheduled === date && t.priority === 'high'));
    assert.match(env.app._files.get('PFC/Todo.md'), /今晚 22:30 前入睡/);
    const createUndo = root.querySelector('[data-action="tl-ai-undo"]');
    assert.ok(createUndo);
    click(createUndo, env.win);
    await flush(6);
    assert.equal(env.plugin.services.taskStore.snapshot().tasks.length, beforeCount, '撤销新建任务');

    // 快速录入：输入一句话，用 fast 模型，只出提案；不点接受不写文件
    click(root.querySelector('[data-action="tl-ai-kind"][data-kind="quick_capture"]'), env.win);
    await flush(3);
    const input = root.querySelector('[data-role="tl-ai-input"]');
    assert.ok(input, '快速录入有输入框');
    inputText(root, '[data-role="tl-ai-input"]', '明天下午三点前交周报，顺便把下周计划拆出来', env.win);
    const beforeQuick = env.plugin.services.taskStore.snapshot().tasks.length;
    click(root.querySelector('[data-action="tl-ai-generate"]'), env.win);
    await flush(6);
    assert.equal(aiCallCount, 2, '快速录入使用新上下文触发请求');
    assert.match(aiBodies[1], /"model":"fast-model"/);
    assert.match(aiBodies[1], /明天下午三点前交周报/);
    assert.equal(env.plugin.services.taskStore.snapshot().tasks.length, beforeQuick, '快速录入只出建议不自动写入');
  } finally {
    globalThis.fetch = originalFetch;
    if (view) await view.onClose();
    await env.cleanup();
  }
});

test('按需 AI 时间轴交互：默认关闭不联网，预算耗尽回退确定性摘要', async () => {
  const date = localDate();
  const env = await openPlugin({
    files: { 'PFC/Todo.md': '' },
    pluginData: {
      hubUrl: 'http://hub.test',
      hubToken: 'pfc_test_token',
      hubAutoArchive: false,
      hubAutoSync: false,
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
    assert.match(root.querySelector('[data-role="tl-ai-meta"]').textContent, /未启用/);
    assert.match(root.querySelector('[data-role="tl-ai-body"]').textContent, /按需 AI 默认关闭/);
    assert.equal(root.querySelector('[data-action="tl-ai-generate"]'), null, '未启用时无生成按钮');
    assert.equal(calls.some((u) => u.includes('ai.test')), false);
    // 确定性摘要仍在
    assert.ok(root.querySelectorAll('.pfc-tl-fact').length >= 6);

    await env.plugin.services.preferences.updateSettings({
      aiEnabled: true,
      aiBaseUrl: 'http://ai.test/v1',
      aiApiKey: 'sk-test-secret',
      aiDailyBudget: 1,
      aiUsageDate: date,
      aiUsageCount: 1,
    });
    // 重新打开/渲染时间轴以读取新设置
    await view.onClose();
    view = env.plugin._views.get('pfc-timeline-view')(env.app.workspace.getLeaf('tab'));
    await view.onOpen();
    await flush(4);
    const root2 = view.contentEl;
    click(root2.querySelector('[data-action="tl-ai-generate"]'), env.win);
    await flush(4);
    assert.match(root2.querySelector('[data-role="tl-ai-body"]').textContent, /今日 AI 预算已用完（1\/1 次）/);
    assert.equal(calls.some((u) => u.includes('ai.test')), false, '预算耗尽不请求模型');
    assert.ok(root2.querySelectorAll('.pfc-tl-fact').length >= 6, '确定性摘要保留');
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