// v0.2 插件 -> Hub 计划同步：提醒/计划摘要白名单、窗口过滤、推送请求与失败传播。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadTsModule } from './helpers/load-ts.mjs';

const sync = loadTsModule('src/core/hub-sync.ts');

function task(overrides = {}) {
  return {
    pfcId: 't_base',
    title: '基础任务',
    project: null,
    priority: null,
    scheduled: null,
    due: null,
    tags: [],
    created: null,
    completedAt: null,
    parent: null,
    done: false,
    notes: '敏感备注：不应出现在 plan-context',
    ...overrides,
  };
}

test('buildRemindersPayload：未来 14 天 alarm/start/due，跳过完成/归档/虚拟/过期任务', () => {
  const now = new Date(2026, 11, 18, 10, 0, 0);
  const laterToday = new Date(2026, 11, 18, 14, 30, 0);
  const past = new Date(2026, 11, 17, 9, 0, 0);
  const tooFar = '2027-02-01';
  const tasks = [
    task({ pfcId: 't1', title: '写周报', scheduled: '2026-12-18', scheduledTime: '11:00', due: '2026-12-19', remindAt: laterToday.toISOString() }),
    task({ pfcId: 't2', title: '今天截止', due: '2026-12-18' }),
    task({ pfcId: 't3', title: '已完成', scheduled: '2026-12-18', done: true }),
    task({ pfcId: 't4', title: '已归档', scheduled: '2026-12-18', archived: true }),
    task({ pfcId: 't5', title: '虚拟实例', scheduled: '2026-12-18', repeatVirtual: true }),
    task({ pfcId: 't6', title: '已过期', scheduled: '2026-12-17', due: '2026-12-17' }),
    task({ pfcId: 't7', title: '太远', scheduled: tooFar }),
    task({ pfcId: 't8', title: '已完成2', scheduled: '2026-12-18', archived: true }),
  ];
  const payload = sync.buildRemindersPayload(tasks, now);
  const ids = payload.items.map((i) => i.id);
  assert.deepEqual(ids, ['t1:start', 't1:alarm', 't2:due', 't1:due']);
  assert.equal(payload.items[1].kind, 'alarm');
  assert.equal(payload.items[0].kind, 'start');
  assert.equal(payload.items[0].at, new Date(2026, 11, 18, 11, 0, 0).toISOString());
  assert.equal(payload.items[2].kind, 'due');
  // due 默认 18:00
  assert.equal(payload.items[2].at, new Date(2026, 11, 18, 18, 0, 0).toISOString());
  assert.equal(payload.items[0].title, '写周报');
  assert.equal(JSON.parse(JSON.stringify(payload)).window_end, new Date(now.getTime() + 14 * 86400000).toISOString());
  // 过期任务被排除（10:00 之前今天 09:00 的 start 不推）
  assert.ok(!payload.items.some((i) => i.task_id === 't6'));
});

test('buildPlanContextPayload：白名单字段、汇总统计、不含备注/附件/敏感字段且限制体积', () => {
  const now = new Date(2026, 11, 18, 10, 0, 0);
  const tasks = [
    task({ pfcId: 'a', title: '重要任务', priority: 'high', due: '2026-12-17', project: '工作', tags: ['urgent'], timeEstimate: 45 }),
    task({ pfcId: 'b', title: '今日任务', scheduled: '2026-12-18', project: '工作' }),
    task({ pfcId: 'c', title: '未来任务', scheduled: '2026-12-22' }),
    task({ pfcId: 'd', title: '已完成任务', done: true }),
    task({ pfcId: 'e', title: '虚拟重复', done: false, repeatVirtual: true, scheduled: '2026-12-18' }),
    task({ pfcId: 'f', title: '无日期', timeEstimate: 0 }),
  ];
  const payload = sync.buildPlanContextPayload(tasks, {
    projects: ['工作', '生活'],
    tags: ['urgent', 'home'],
    now,
  });
  assert.equal(payload.source, 'obsidian-plugin');
  assert.deepEqual(payload.summary, {
    total: 5, open: 4, done: 1, overdue: 1, today: 1, upcoming_7d: 1, high_priority_open: 1,
  });
  assert.equal(payload.tasks.length, 4);
  assert.ok(payload.tasks.some((t) => t.id === 'a' && t.overdue && t.priority === 'high'));
  assert.equal(payload.tasks.find((t) => t.id === 'a').time_estimate, 45, '任务估时应随计划上下文同步');
  assert.equal(payload.tasks.find((t) => t.id === 'b').time_estimate, null, '未设置估时输出 null');
  assert.equal(payload.tasks.find((t) => t.id === 'f').time_estimate, null, '0 分钟归一为 null');
  assert.ok(payload.tasks.every((t) => 'time_estimate' in t));
  assert.equal(payload.projects.includes('工作'), true);
  assert.equal(payload.tags.includes('urgent'), true);
  const blob = JSON.stringify(payload);
  assert.equal(blob.includes('敏感备注'), false);
  assert.equal(blob.includes('"notes"'), false);
  assert.equal(blob.includes('"lat"'), false);
  assert.equal(blob.includes('"lon"'), false);
  assert.equal(blob.includes('"transcript"'), false);
  assert.equal(blob.includes('"body"'), false);

  // 大量任务时应裁剪到 60 条，且 < 64KB
  const many = Array.from({ length: 200 }, (_, i) =>
    task({ pfcId: `m${i}`, title: `任务 ${i} `.repeat(20), due: '2026-12-20' }),
  );
  const big = sync.buildPlanContextPayload(many, { now });
  assert.ok(big.tasks.length <= 60);
  assert.ok(new TextEncoder().encode(JSON.stringify(big)).length < 64 * 1024);
});

test('pushHubPlanSync：带画像摘要时按 reminders → plan-context → profile-context 推送，失败抛错', async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), method: init.method, auth: init.headers.Authorization, body: JSON.parse(init.body) });
    return { ok: true, status: 200, json: async () => ({ ok: true }) };
  };
  const now = new Date(2026, 11, 19, 10, 0, 0);
  const tasks = [task({ pfcId: 't1', title: '任务1', scheduled: '2026-12-19', scheduledTime: '11:00' })];
  const profileContext = {
    schema_version: 1,
    generated_at: now.toISOString(),
    source: 'obsidian-plugin',
    documents: [{ id: 'goals', title: '目标与优先级', updated: '2026-12-19', sections: [{ heading: '当前重点', items: ['PFC Agent 接入'] }] }],
  };
  try {
    const res = await sync.pushHubPlanSync('http://hub.test/', 'pfc_dev_x', {
      reminders: sync.buildRemindersPayload(tasks, now),
      planContext: sync.buildPlanContextPayload(tasks, { now }),
      profileContext,
    });
    assert.deepEqual(res, { reminders: 1, plan_context_tasks: 1, profile_documents: 1 });
    assert.deepEqual(calls.map((c) => c.url), [
      'http://hub.test/api/v1/reminders',
      'http://hub.test/api/v1/plan-context',
      'http://hub.test/api/v1/profile-context',
    ]);
    assert.equal(calls[2].method, 'PUT');
    assert.equal(calls[2].auth, 'Bearer pfc_dev_x');
    assert.equal(calls[2].body.documents[0].sections[0].items[0], 'PFC Agent 接入');
  } finally {
    globalThis.fetch = originalFetch;
  }

  globalThis.fetch = async (url) => {
    if (String(url).endsWith('/api/v1/profile-context')) {
      return { ok: false, status: 413, json: async () => ({ error: { code: 'payload_too_large', message: '画像过大' } }) };
    }
    return { ok: true, status: 200, json: async () => ({ ok: true }) };
  };
  try {
    const now = new Date(2026, 11, 19, 10, 0, 0);
    await assert.rejects(
      () => sync.pushHubPlanSync('http://hub.test', 'pfc_dev_x', {
        reminders: sync.buildRemindersPayload([], now),
        planContext: sync.buildPlanContextPayload([], { now }),
        profileContext,
      }),
      /画像过大/,
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('pushHubPlanSync：PUT reminders + plan-context 带 Bearer，失败抛错', async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), method: init.method, auth: init.headers.Authorization, body: JSON.parse(init.body) });
    return { ok: true, status: 200, json: async () => ({ ok: true }) };
  };
  try {
    const now = new Date(2026, 11, 18, 10, 0, 0);
    const tasks = [task({ pfcId: 't1', title: '任务1', scheduled: '2026-12-18', scheduledTime: '11:00' })];
    const res = await sync.pushHubPlanSync('http://hub.test/', 'pfc_dev_x', {
      reminders: sync.buildRemindersPayload(tasks, now),
      planContext: sync.buildPlanContextPayload(tasks, { now }),
    });
    assert.deepEqual(res, { reminders: 1, plan_context_tasks: 1 });
    assert.equal(calls.length, 2);
    assert.equal(calls[0].url, 'http://hub.test/api/v1/reminders');
    assert.equal(calls[1].url, 'http://hub.test/api/v1/plan-context');
    assert.equal(calls[0].method, 'PUT');
    assert.equal(calls[1].method, 'PUT');
    assert.equal(calls[0].auth, 'Bearer pfc_dev_x');
    assert.equal(calls[1].body.tasks[0].title, '任务1');
  } finally {
    globalThis.fetch = originalFetch;
  }

  globalThis.fetch = async () => ({
    ok: false, status: 403, json: async () => ({ error: { code: 'forbidden', message: '没有权限' } }),
  });
  try {
    const now = new Date(2026, 11, 18, 10, 0, 0);
    await assert.rejects(
      () => sync.pushHubPlanSync('http://hub.test', 'pfc_dev_x', {
        reminders: sync.buildRemindersPayload([], now),
        planContext: sync.buildPlanContextPayload([], { now }),
      }),
      /没有权限/,
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});