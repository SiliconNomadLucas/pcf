// 服务端 Agent 提案收件箱：解析/校验、diff、时间轴「Agent 建议」面板接受/拒绝/重试/规则生成。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { click, flush, openPlugin, setInputValue } from './helpers/plugin-harness.mjs';
import { loadTsModule } from './helpers/load-ts.mjs';

const inbox = loadTsModule('src/core/agent-inbox.ts');

function pad2(n) {
  return String(n).padStart(2, '0');
}
function localDate() {
  const d = new Date();
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

const FUTURE = '2099-01-01T00:00:00+08:00';

test('Agent 提案核心：解析容错、diff 展示与过期判断', () => {
  assert.deepEqual(inbox.parseAgentInbox(null), { proposals: [], counts: { pending: 0, applied: 0, rejected: 0, expired: 0, undone: 0 }, server_time: '' });
  assert.deepEqual(inbox.parseAgentInbox({ date: '2026-12-19', items: [] }).proposals, [], '时间轴响应不会被误当成提案');
  const parsed = inbox.parseAgentInbox({
    proposals: [
      { id: 'prop_1', kind: 'reschedule', task_id: 't1', title: '改期', rationale: '理由', evidence: ['e1'],
        patch: { scheduled: '2026-12-20', scheduledTime: '09:30', priority: 'high', bogus: 'drop' }, source: 'agent',
        created_at: '2026-12-19T08:00:00+08:00', expires_at: FUTURE, status: 'pending' },
      { id: 'bad', kind: 'unknown' },
      { id: 'prop_2', kind: 'advice', title: '建议', rationale: '理由', evidence: [], patch: null, source: 'rule',
        expires_at: '2000-01-01T00:00:00+08:00', status: 'pending' },
    ],
    counts: { pending: 2, applied: 1 },
    server_time: '2026-12-19T09:00:00+08:00',
  });
  assert.equal(parsed.proposals.length, 2);
  assert.deepEqual(parsed.proposals[0].patch, { scheduled: '2026-12-20', scheduledTime: '09:30', priority: 'high' });
  assert.equal(parsed.proposals[0].task_id, 't1');
  assert.equal(parsed.counts.pending, 2);
  assert.equal(parsed.counts.applied, 1);
  assert.equal(parsed.counts.rejected, 0);
  assert.equal(inbox.isAgentProposalExpired(parsed.proposals[1]), true);
  assert.equal(inbox.isAgentProposalExpired(parsed.proposals[0]), false);

  const tasks = [
    { pfcId: 't1', title: '写周报', project: null, priority: null, scheduled: null, due: null, scheduledTime: null, dueTime: null, tags: [], done: false },
  ];
  const diff = inbox.buildAgentProposalDiff(parsed.proposals[0], tasks);
  assert.ok(diff.includes('计划日期：未设置 → 2026-12-20'));
  assert.ok(diff.includes('计划时刻：未设置 → 09:30'));
  assert.ok(diff.includes('优先级：未设置 → 高'));
  const createDiff = inbox.buildAgentProposalDiff({
    kind: 'create_task', task_id: null, title: '整理周报模板',
    patch: { title: '整理周报模板', scheduled: '2026-12-20', priority: 'medium', tags: ['工作'] },
  }, tasks);
  assert.match(createDiff[0], /新建任务：整理周报模板/);
  assert.match(createDiff[0], /优先级 中/);
  assert.deepEqual(inbox.buildAgentProposalDiff({ kind: 'advice', task_id: null, title: 'x', patch: null }, tasks), []);
  const missing = inbox.buildAgentProposalDiff({ kind: 'reschedule', task_id: 'gone', title: 'x', patch: { scheduled: '2026-12-21' } }, tasks);
  assert.match(missing[0], /当前任务列表中未找到/);
  assert.equal(inbox.agentKindLabel('prioritize'), '优先级');
  assert.equal(inbox.agentSourceLabel('rule'), '规则');
});

test('Agent 提案基线：解析 base、按基线展示 diff、冲突检测与归一化', () => {
  const full = inbox.normalizeAgentProposal({
    id: 'prop_base', kind: 'reschedule', task_id: 't1', title: '改期', rationale: '理由', evidence: ['e1'],
    patch: { scheduled: '2026-12-19', tags: ['focus'], priority: 'low' },
    base: { scheduled: null, tags: ['work', 'AI'], priority: 'high', bogus: 'drop', scheduledTime: 'bad' },
    source: 'rule', created_at: '2026-12-19T06:30:00+08:00', expires_at: FUTURE, status: 'pending',
  });
  assert.deepEqual(full.base, { scheduled: null, tags: ['work', 'AI'], priority: 'high' });
  const legacy = inbox.normalizeAgentProposal({
    id: 'prop_legacy', kind: 'reschedule', task_id: 't1', title: '旧提案', rationale: '理由', evidence: ['e1'],
    patch: { scheduled: '2026-12-19' }, source: 'rule', expires_at: FUTURE, status: 'pending',
  });
  assert.equal(legacy.base, null);

  const changedTask = {
    pfcId: 't1', title: '写周报', project: null, priority: 'medium', scheduled: '2026-12-20', due: null,
    scheduledTime: null, dueTime: null, tags: ['AI', 'work', 'AI'], timeEstimate: 30, done: false,
  };
  // diff 使用生成时基线，不随当前任务伪造
  const diff = inbox.buildAgentProposalDiff(full, [changedTask]);
  assert.ok(diff.includes('计划日期：未设置 → 2026-12-19'));
  assert.ok(diff.includes('标签：work、AI → focus'), '基线标签展示按原顺序');
  assert.ok(diff.includes('优先级：高 → 低'));
  // 冲突检测：计划日期、优先级冲突；标签集合顺序/重复归一化后不冲突
  const conflicts = inbox.findAgentProposalConflict(full, [changedTask]);
  assert.deepEqual(conflicts.map((c) => c.key), ['scheduled', 'priority']);
  assert.deepEqual(conflicts[0], { key: 'scheduled', label: '计划日期', base: '未设置', current: '2026-12-20' });
  assert.deepEqual(conflicts[1], { key: 'priority', label: '优先级', base: '高', current: '中' });
  // 与基线一致（含标签顺序不同）→ 无冲突
  const same = { ...changedTask, scheduled: null, priority: 'high', tags: ['work', 'AI'] };
  assert.deepEqual(inbox.findAgentProposalConflict(full, [same]), []);
  // 空串/undefined 与 null 归一化相等
  const emptyBase = inbox.normalizeAgentProposal({
    id: 'p', kind: 'reschedule', task_id: 't1', title: 'x', rationale: 'y', evidence: ['e'],
    patch: { project: 'PFC' }, base: { project: null }, expires_at: FUTURE, status: 'pending',
  });
  assert.deepEqual(inbox.findAgentProposalConflict(emptyBase, [{ ...changedTask, project: '' }]), []);
  // 旧提案无 base、非改期、任务不存在均不报冲突
  assert.deepEqual(inbox.findAgentProposalConflict(legacy, [changedTask]), []);
  assert.deepEqual(inbox.findAgentProposalConflict(full, []), []);
  const advice = inbox.normalizeAgentProposal({
    id: 'p2', kind: 'advice', title: '建议', rationale: 'y', evidence: ['e'], base: { scheduled: null }, expires_at: FUTURE, status: 'pending',
  });
  assert.deepEqual(inbox.findAgentProposalConflict(advice, [changedTask]), []);
});

test('Agent 提案撤销：恢复 base 的反向 patch、任务缺失/应用后再次修改拦截', () => {
  const applied = inbox.normalizeAgentProposal({
    id: 'prop_undo', kind: 'reschedule', task_id: 't1', title: '改期', rationale: '理由', evidence: ['e1'],
    patch: { scheduled: '2026-12-19', scheduledTime: '09:00', tags: ['focus', 'AI'] },
    base: { scheduled: null, scheduledTime: null, tags: ['work', 'AI'] },
    source: 'rule', expires_at: FUTURE, status: 'applied',
  });
  assert.equal(applied.status, 'applied');
  assert.equal(inbox.isAgentProposalUndoable(applied), true);
  assert.deepEqual(inbox.buildAgentUndoPatch(applied), { scheduled: null, scheduledTime: null, tags: ['work', 'AI'] });

  const matchingTask = {
    pfcId: 't1', title: '写周报', project: null, priority: null, scheduled: '2026-12-19', due: null,
    scheduledTime: '09:00', dueTime: null, tags: ['AI', 'focus', 'AI'], timeEstimate: 0, done: false,
  };
  const ok = inbox.assessAgentProposalUndo(applied, [matchingTask]);
  assert.equal(ok.ok, true);
  assert.equal(ok.reason, 'ok');
  assert.deepEqual(ok.patch, { scheduled: null, scheduledTime: null, tags: ['work', 'AI'] });

  // 应用后用户又把计划日期改到 2099-12-26 → 不允许自动撤销覆盖最新修改
  const changed = { ...matchingTask, scheduled: '2099-12-26' };
  const drift = inbox.assessAgentProposalUndo(applied, [changed]);
  assert.equal(drift.ok, false);
  assert.equal(drift.reason, 'task_changed');
  assert.deepEqual(drift.conflicts, [
    { key: 'scheduled', label: '计划日期', base: '2026-12-19', current: '2099-12-26' },
  ]);
  assert.equal(inbox.assessAgentProposalUndo(applied, []).reason, 'task_missing');

  // patch 某些字段缺少 base、旧提案、新建任务/建议均不可自动撤销
  const partial = inbox.normalizeAgentProposal({
    id: 'prop_partial', kind: 'prioritize', task_id: 't1', title: '调优先级', rationale: 'y', evidence: ['e'],
    patch: { priority: 'high', scheduled: '2026-12-19' }, base: { priority: 'high' }, expires_at: FUTURE, status: 'applied',
  });
  assert.equal(inbox.buildAgentUndoPatch(partial), null);
  assert.equal(inbox.isAgentProposalUndoable(partial), false);
  const legacy = inbox.normalizeAgentProposal({
    id: 'prop_old', kind: 'reschedule', task_id: 't1', title: '旧', rationale: 'y', evidence: ['e'],
    patch: { scheduled: '2026-12-19' }, base: null, expires_at: FUTURE, status: 'applied',
  });
  assert.equal(inbox.buildAgentUndoPatch(legacy), null);
  assert.equal(inbox.assessAgentProposalUndo(legacy, [matchingTask]).reason, 'not_undoable');
  const created = inbox.normalizeAgentProposal({
    id: 'prop_new', kind: 'create_task', task_id: null, title: '新建', rationale: 'y', evidence: ['e'],
    patch: { title: '新建', scheduled: '2026-12-19' }, base: { title: '新建' }, expires_at: FUTURE, status: 'applied',
  });
  assert.equal(inbox.buildAgentUndoPatch(created), null);
  // pending 状态的提案即便带 base 也不能撤销
  const pending = { ...applied, status: 'pending' };
  assert.equal(inbox.isAgentProposalUndoable(pending), false);
});

test('Agent 状态核心：解析调度配置与运行记录，请求失败返回 null', async () => {
  assert.equal(inbox.parseAgentStatus(null), null);
  assert.equal(inbox.parseAgentStatus({ date: '2026-12-19' }), null, '缺少 schedule 的对象不是状态响应');
  const parsed = inbox.parseAgentStatus({
    date: '2026-12-19', enabled: true,
    schedule: { enabled: true, hour: 6, minute: 30, label: '06:30', timezone: 'UTC+08:00' },
    next_run_at: FUTURE,
    today_run: { day: '2026-12-19', kind: 'auto_day_plan', trigger: 'schedule', ran_at: '2026-12-19T06:30:00+08:00',
      created: 2, deduped: 1, limited: false, proposal_ids: ['p1', 1, 'p2'] },
    pending_proposals: 3, server_time: '2026-12-19T07:00:00+08:00',
    profile: { available: true, documents: 2, updated_at: '2026-12-19T06:31:00+08:00' },
    day_budget: {
      date: '2026-12-19', capacity_minutes: 480, calendar_minutes: 180, scheduled_task_minutes: 90,
      scheduled_task_count: 2, untimed_scheduled_tasks: 1, remaining_minutes: 210,
      overdue_open_minutes: 150, unscheduled_open_minutes: 30, untimed_open_tasks: 1, default_task_minutes: 30,
    },
  });
  assert.equal(parsed.enabled, true);
  assert.equal(parsed.schedule.label, '06:30');
  assert.equal(parsed.schedule.timezone, 'UTC+08:00');
  assert.equal(parsed.next_run_at, FUTURE);
  assert.equal(parsed.today_run.created, 2);
  assert.equal(parsed.today_run.deduped, 1);
  assert.deepEqual(parsed.today_run.proposal_ids, ['p1', 'p2']);
  assert.equal(parsed.pending_proposals, 3);
  assert.deepEqual(parsed.profile, { available: true, documents: 2, updated_at: '2026-12-19T06:31:00+08:00' });
  assert.deepEqual(parsed.day_budget, {
    date: '2026-12-19', capacity_minutes: 480, calendar_minutes: 180, scheduled_task_minutes: 90,
    scheduled_task_count: 2, untimed_scheduled_tasks: 1, remaining_minutes: 210,
    overdue_open_minutes: 150, unscheduled_open_minutes: 30, untimed_open_tasks: 1, default_task_minutes: 30,
  });
  const fallback = inbox.parseAgentStatus({
    date: '2026-12-19', enabled: false,
    schedule: { enabled: false, hour: 'bad', minute: 99, label: '' },
    next_run_at: null, today_run: null, pending_proposals: -5,
  });
  assert.equal(fallback.enabled, false);
  assert.equal(fallback.schedule.enabled, false);
  assert.equal(fallback.schedule.hour, 6);
  assert.equal(fallback.schedule.minute, 30);
  assert.equal(fallback.schedule.label, '06:30');
  assert.equal(fallback.pending_proposals, 0);
  assert.equal(fallback.today_run, null);
  assert.equal(fallback.next_run_at, null);
  assert.deepEqual(fallback.profile, { available: false, documents: 0, updated_at: null });
  assert.equal(fallback.day_budget, null, '旧 Hub 缺少 day_budget 时为 null');
  assert.equal(inbox.parseAgentDayBudget(null), null);
  assert.equal(inbox.parseAgentDayBudget({ date: '2026-12-19' }), null, '缺少容量不是合法预算');
  const budgetFallback = inbox.parseAgentDayBudget({
    date: '2026-12-19', capacity_minutes: 360, calendar_minutes: 60, scheduled_task_minutes: -5,
    remaining_minutes: 'bad', default_task_minutes: 0,
  });
  assert.equal(budgetFallback.capacity_minutes, 360);
  assert.equal(budgetFallback.scheduled_task_minutes, 0);
  assert.equal(budgetFallback.remaining_minutes, 300, '缺失 remaining 时按容量与占用回算');
  assert.equal(budgetFallback.default_task_minutes, 30);
  const seen = [];
  const okStatus = await inbox.fetchAgentStatus('http://hub.test/', 'tok', async (url) => {
    seen.push(String(url));
    return { ok: true, status: 200, json: async () => ({
      date: '2026-12-19', enabled: true,
      schedule: { enabled: true, hour: 6, minute: 30, label: '06:30', timezone: 'UTC+08:00' },
      next_run_at: FUTURE, today_run: null, pending_proposals: 1, server_time: 'now',
    }) };
  }, '2026-12-19');
  assert.equal(seen[0], 'http://hub.test/api/v1/agent/status?date=2026-12-19');
  assert.equal(okStatus.pending_proposals, 1);
  const failed = await inbox.fetchAgentStatus('http://hub.test', 'tok', async () => ({ ok: false, status: 500, json: async () => ({}) }));
  assert.equal(failed, null, '状态接口失败不影响提案面板');
});

test('时间轴「Agent 建议」：加载、接受写入、拒绝、同步失败重试、新建任务与规则生成', async () => {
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
  const added = await env.plugin.services.taskStore.addTask({ title: '写周报' });
  const taskId = added.task.pfcId;
  const timeline = {
    date,
    schema_version: 1,
    generated_at: `${date}T10:00:00+08:00`,
    refresh_interval_minutes: 15,
    next_refresh_at: FUTURE,
    stale: false,
    summary: { sources: {} },
    items: [],
    gaps: [],
  };
  const mk = (id, kind, extra) => ({
    id, kind, task_id: null, title: '', rationale: '', evidence: [], patch: null,
    source: 'agent', created_at: `${date}T09:00:00+08:00`, expires_at: FUTURE, status: 'pending',
    ...extra,
  });
  const server = [
    mk('prop_aaa111', 'reschedule', {
      task_id: taskId, title: '把周报安排到今天上午', rationale: '昨晚睡眠不足，上午处理轻量任务',
      evidence: [`task:${taskId}`, 'timeline:sleep_minutes'],
      patch: { scheduled: date, scheduledTime: '10:00' },
    }),
    mk('prop_bbb222', 'prioritize', {
      task_id: taskId, title: '提高周报优先级', rationale: '截止日期临近', evidence: [`task:${taskId}`],
      patch: { priority: 'high' }, source: 'rule',
    }),
    mk('prop_ccc333', 'create_task', {
      title: '新建周报模板任务', rationale: '每周重复，先建模板', evidence: ['timeline:task-1'],
      patch: { title: '整理周报模板', scheduled: date, priority: 'medium', tags: ['工作'] }, source: 'rule',
    }),
    mk('prop_eee555', 'advice', {
      title: '上午先做轻量任务', rationale: '昨晚睡眠不足 6 小时', evidence: ['timeline:sleep_minutes'], source: 'rule',
    }),
  ];
  const decisionCalls = [];
  const decisionFailures = {};
  const dayPlanCalls = [];
  const originalFetch = globalThis.fetch;
  const ok = (body) => ({ ok: true, status: 200, json: async () => body });
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url);
    const method = String(init.method || 'GET').toUpperCase();
    if (u.includes('/api/v1/timeline/')) return ok(timeline);
    if (u.includes('/api/v1/days')) return ok({ days: [] });
    if (u.includes('/api/v1/sources')) return ok({ sources: [], adapters: {} });
    if (u.includes('/api/v1/map/')) return ok({ date, points: [], segments: [] });
    if (u.includes('/api/v1/agent/proposals/') && u.endsWith('/decision') && method === 'POST') {
      const id = decodeURIComponent(u.split('/proposals/')[1].split('/decision')[0]);
      const body = JSON.parse(String(init.body || '{}'));
      decisionCalls.push({ id, ...body });
      if ((decisionFailures[id] || 0) > 0) {
        decisionFailures[id] -= 1;
        return { ok: false, status: 503, json: async () => ({ error: { message: '网络错误（模拟）' } }) };
      }
      const target = server.find((p) => p.id === id);
      if (!target) return { ok: false, status: 404, json: async () => ({ error: { message: '提案不存在' } }) };
      target.status = body.decision;
      return ok({ proposal: { ...target } });
    }
    if (u.includes('/api/v1/agent/status')) {
      return ok({
        date, enabled: true,
        schedule: { enabled: true, hour: 6, minute: 30, label: '06:30', timezone: 'UTC+08:00' },
        next_run_at: FUTURE,
        today_run: { day: date, kind: 'auto_day_plan', trigger: 'schedule', ran_at: `${date}T06:30:00+08:00`,
          created: 2, deduped: 0, limited: false, proposal_ids: ['prop_aaa111', 'prop_bbb222'] },
        pending_proposals: server.filter((p) => p.status === 'pending').length,
        profile: { available: true, documents: 2, updated_at: `${date}T06:31:00+08:00` },
        day_budget: {
          date, capacity_minutes: 480, calendar_minutes: 120, scheduled_task_minutes: 150,
          scheduled_task_count: 2, untimed_scheduled_tasks: 1, remaining_minutes: 210,
          overdue_open_minutes: 60, unscheduled_open_minutes: 30, untimed_open_tasks: 1, default_task_minutes: 30,
        },
        server_time: `${date}T10:00:00+08:00`,
      });
    }
    if (u.includes('/api/v1/agent/proposals')) {
      const pending = server.filter((p) => p.status === 'pending');
      const count = (s) => server.filter((p) => p.status === s).length;
      return ok({
        proposals: pending.map((p) => ({ ...p })),
        counts: { pending: pending.length, applied: count('applied'), rejected: count('rejected'), expired: 0 },
        server_time: `${date}T10:00:00+08:00`,
      });
    }
    if (u.includes('/api/v1/agent/day-plan') && method === 'POST') {
      dayPlanCalls.push(JSON.parse(String(init.body || '{}')));
      const plan = mk('prop_ddd444', 'create_task', {
        title: '规则草案：整理周报模板', rationale: '今天还没有安排任务', evidence: ['task:plan'],
        patch: { title: '整理周报模板', scheduled: date, priority: 'medium' }, source: 'rule',
      });
      server.push(plan);
      return ok({ date, created: 1, deduped: 0, limited: false, proposals: [{ ...plan }] });
    }
    return ok({});
  };
  let view;
  try {
    const factory = env.plugin._views.get('pfc-timeline-view');
    assert.equal(typeof factory, 'function');
    view = factory(env.app.workspace.getLeaf('tab'));
    await view.onOpen();
    await flush(8);
    const root = view.contentEl;
    const panel = root.querySelector('[data-role="tl-agent-panel"]');
    assert.ok(panel, '时间轴侧栏出现 Agent 建议面板');
    assert.match(root.querySelector('[data-role="tl-agent-meta"]').textContent, /待确认 4 条/);
    assert.equal(root.querySelector('[data-role="tl-agent-count"]').textContent, '4');
    assert.match(root.querySelector('[data-role="tl-agent-schedule"]').textContent, /每天 06:30 自动生成今日安排/);
    assert.match(root.querySelector('[data-role="tl-agent-schedule"]').textContent, /今日已自动生成 2 条/);
    assert.match(root.querySelector('[data-role="tl-agent-schedule"]').textContent, /画像 2 篇/);
    const budgetText = root.querySelector('[data-role="tl-agent-budget"]').textContent;
    assert.match(budgetText, /今日剩余可安排约 3 小时 30 分/);
    assert.match(budgetText, /日程约 2 小时/);
    assert.match(budgetText, /已排任务约 2 小时 30 分/);
    assert.match(budgetText, /1 项今日任务无估时，按 30 分钟估算/);
    assert.equal(root.querySelector('[data-role="tl-agent-budget"]').getAttribute('data-remaining-minutes'), '210');
    assert.equal(root.querySelectorAll('[data-agent-proposal-id]').length, 4);
    assert.match(panel.textContent, /计划日期：未设置 → /);
    assert.match(panel.textContent, /新建任务：整理周报模板/);
    assert.match(panel.textContent, /来自|规则/);
    assert.equal(env.plugin.services.taskStore.snapshot().tasks.find((t) => t.pfcId === taskId).scheduled, null, '未接受前不写入');

    // 接受改期提案 → 写入 Markdown + 回写 Hub applied
    click(root.querySelector('[data-agent-proposal-id="prop_aaa111"] [data-action="tl-agent-accept"]'), env.win);
    await flush(8);
    const updated = env.plugin.services.taskStore.snapshot().tasks.find((t) => t.pfcId === taskId);
    assert.equal(updated.scheduled, date);
    assert.equal(updated.scheduledTime, '10:00');
    assert.match(env.app._files.get('PFC/Todo.md'), new RegExp(date));
    assert.ok(decisionCalls.some((c) => c.id === 'prop_aaa111' && c.decision === 'applied'));
    assert.match(root.querySelector('[data-role="tl-agent-body"]').textContent, /已应用提案并写入 Vault/);
    assert.equal(root.querySelectorAll('[data-agent-proposal-id]').length, 3);
    assert.match(root.querySelector('[data-role="tl-agent-meta"]').textContent, /待确认 3 条/);

    // 接受优先级提案：Hub 暂时不可达 → 本地已写入，提示稍后重试；刷新后自动重试成功
    decisionFailures.prop_bbb222 = 1;
    click(root.querySelector('[data-agent-proposal-id="prop_bbb222"] [data-action="tl-agent-accept"]'), env.win);
    await flush(8);
    assert.equal(env.plugin.services.taskStore.snapshot().tasks.find((t) => t.pfcId === taskId).priority, 'high');
    assert.equal(decisionCalls.filter((c) => c.id === 'prop_bbb222').length, 1);
    assert.match(root.querySelector('[data-role="tl-agent-body"]').textContent, /尚未同步到 Hub/);
    assert.equal(root.querySelectorAll('[data-agent-proposal-id]').length, 2);
    click(root.querySelector('[data-action="tl-agent-refresh"]'), env.win);
    await flush(10);
    assert.equal(decisionCalls.filter((c) => c.id === 'prop_bbb222').length, 2, '刷新时自动重试同步决定');
    assert.equal(decisionCalls.filter((c) => c.id === 'prop_bbb222')[1].decision, 'applied');
    assert.equal(root.querySelector('[data-role="tl-agent-body"]').textContent.includes('尚未同步到 Hub'), false);
    assert.match(root.querySelector('[data-role="tl-agent-meta"]').textContent, /待确认 2 条/);
    assert.equal(root.querySelectorAll('[data-agent-proposal-id]').length, 2);

    // 拒绝建议：不改任何文件，状态回写 rejected
    const taskCountBefore = env.plugin.services.taskStore.snapshot().tasks.length;
    click(root.querySelector('[data-agent-proposal-id="prop_eee555"] [data-action="tl-agent-reject"]'), env.win);
    await flush(8);
    assert.equal(env.plugin.services.taskStore.snapshot().tasks.length, taskCountBefore);
    assert.ok(decisionCalls.some((c) => c.id === 'prop_eee555' && c.decision === 'rejected'));
    assert.equal(root.querySelectorAll('[data-agent-proposal-id]').length, 1);

    // 接受新建任务提案 → 任务与 Markdown 新增
    click(root.querySelector('[data-agent-proposal-id="prop_ccc333"] [data-action="tl-agent-accept"]'), env.win);
    await flush(8);
    const createdTask = env.plugin.services.taskStore.snapshot().tasks.find((t) => t.title === '整理周报模板');
    assert.ok(createdTask, '新建任务已写入本地任务库');
    assert.equal(createdTask.scheduled, date);
    assert.equal(createdTask.priority, 'medium');
    assert.match(env.app._files.get('PFC/Todo.md'), /整理周报模板/);
    assert.equal(root.querySelectorAll('[data-agent-proposal-id]').length, 0);
    assert.match(root.querySelector('[data-role="tl-agent-body"]').textContent, /暂无待确认的提案/);

    // 规则生成今日安排 → 新提案出现在列表
    click(root.querySelector('[data-action="tl-agent-generate"]'), env.win);
    await flush(10);
    assert.deepEqual(dayPlanCalls, [{ date }]);
    assert.match(root.querySelector('[data-role="tl-agent-body"]').textContent, /已生成 1 条安排建议/);
    assert.equal(root.querySelectorAll('[data-agent-proposal-id]').length, 1);
    assert.ok(root.querySelector('[data-agent-proposal-id="prop_ddd444"]'));
    assert.match(root.querySelector('[data-role="tl-agent-body"]').textContent, /新建任务：整理周报模板/);
  } finally {
    globalThis.fetch = originalFetch;
    if (view) await view.onClose();
    await env.cleanup();
  }
});

test('时间轴「Agent 建议」：任务在提案生成后被修改 → 冲突提示阻止普通写入 → 仍然写入成功', async () => {
  const date = localDate();
  const env = await openPlugin({
    files: { 'PFC/Todo.md': '' },
    pluginData: { hubUrl: 'http://hub.test', hubToken: 'pfc_test_token', hubAutoArchive: false, hubAutoSync: false },
  });
  const added = await env.plugin.services.taskStore.addTask({ title: '写周报' });
  const taskId = added.task.pfcId;
  // 用户在提案生成后手动把任务改到了很远的日期
  await env.plugin.services.taskStore.updateTask(taskId, { scheduled: '2099-12-25' });
  const timeline = {
    date, schema_version: 1, generated_at: `${date}T10:00:00+08:00`, refresh_interval_minutes: 15,
    next_refresh_at: FUTURE, stale: false, summary: { sources: {} }, items: [], gaps: [],
  };
  const proposal = {
    id: 'prop_conflict1', kind: 'reschedule', task_id: taskId, title: '把周报安排到今天',
    rationale: '今天没有安排任务', evidence: [`task:${taskId}`, 'profile:goals'],
    patch: { scheduled: date }, base: { scheduled: null }, source: 'rule',
    created_at: `${date}T06:30:00+08:00`, expires_at: FUTURE, status: 'pending',
  };
  const decisionCalls = [];
  const originalFetch = globalThis.fetch;
  const ok = (body) => ({ ok: true, status: 200, json: async () => body });
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url);
    const method = String(init.method || 'GET').toUpperCase();
    if (u.includes('/api/v1/timeline/')) return ok(timeline);
    if (u.includes('/api/v1/days')) return ok({ days: [] });
    if (u.includes('/api/v1/sources')) return ok({ sources: [], adapters: {} });
    if (u.includes('/api/v1/map/')) return ok({ date, points: [], segments: [] });
    if (u.includes('/api/v1/agent/proposals/') && u.endsWith('/decision') && method === 'POST') {
      const body = JSON.parse(String(init.body || '{}'));
      decisionCalls.push(body);
      proposal.status = body.decision;
      return ok({ proposal: { ...proposal } });
    }
    if (u.includes('/api/v1/agent/status')) {
      return ok({
        date, enabled: true,
        schedule: { enabled: true, hour: 6, minute: 30, label: '06:30', timezone: 'UTC+08:00' },
        next_run_at: FUTURE, today_run: null, pending_proposals: proposal.status === 'pending' ? 1 : 0,
        profile: { available: false, documents: 0, updated_at: null }, server_time: `${date}T10:00:00+08:00`,
      });
    }
    if (u.includes('/api/v1/agent/proposals')) {
      const pending = proposal.status === 'pending' ? [{ ...proposal }] : [];
      return ok({
        proposals: pending,
        counts: { pending: pending.length, applied: proposal.status === 'applied' ? 1 : 0,
          rejected: proposal.status === 'rejected' ? 1 : 0, expired: 0 },
        server_time: `${date}T10:00:00+08:00`,
      });
    }
    return ok({});
  };
  let view;
  try {
    const factory = env.plugin._views.get('pfc-timeline-view');
    view = factory(env.app.workspace.getLeaf('tab'));
    await view.onOpen();
    await flush(8);
    const root = view.contentEl;
    const card = root.querySelector('[data-agent-proposal-id="prop_conflict1"]');
    assert.ok(card, '冲突提案仍显示在列表中让用户决定');
    const conflict = card.querySelector('[data-role="tl-agent-conflict"]');
    assert.ok(conflict, '卡片显示冲突警告');
    assert.match(conflict.textContent, /任务在提案生成后已被修改/);
    assert.match(conflict.textContent, /计划日期：生成时为 未设置，当前为 2099-12-25/);
    // diff 仍按生成时基线展示
    assert.match(card.textContent, /计划日期：未设置 → /);
    // 普通接受按钮被替换为显式「仍然写入」
    assert.equal(card.querySelector('[data-action="tl-agent-accept"]'), null);
    const forceBtn = card.querySelector('[data-action="tl-agent-force"]');
    assert.ok(forceBtn);
    assert.match(forceBtn.textContent, /仍然写入/);
    assert.equal(env.plugin.services.taskStore.snapshot().tasks.find((t) => t.pfcId === taskId).scheduled, '2099-12-25', '确认前不改写任务');
    assert.equal(decisionCalls.length, 0);

    click(forceBtn, env.win);
    await flush(8);
    const updated = env.plugin.services.taskStore.snapshot().tasks.find((t) => t.pfcId === taskId);
    assert.equal(updated.scheduled, date, '显式仍然写入后应用 patch');
    assert.equal(decisionCalls.length, 1);
    assert.equal(decisionCalls[0].decision, 'applied');
    assert.match(root.querySelector('[data-role="tl-agent-body"]').textContent, /已按你的确认覆盖写入 Vault/);
    assert.equal(root.querySelectorAll('[data-agent-proposal-id]').length, 0);
  } finally {
    globalThis.fetch = originalFetch;
    if (view) await view.onClose();
    await env.cleanup();
  }
});

test('时间轴「最近已应用」：接受改期后出现撤销 → 恢复原值并回写 Hub undone', async () => {
  const date = localDate();
  const env = await openPlugin({
    files: { 'PFC/Todo.md': '' },
    pluginData: { hubUrl: 'http://hub.test', hubToken: 'pfc_test_token', hubAutoArchive: false, hubAutoSync: false },
  });
  const added = await env.plugin.services.taskStore.addTask({ title: '写周报' });
  const taskId = added.task.pfcId;
  const timeline = {
    date, schema_version: 1, generated_at: `${date}T10:00:00+08:00`, refresh_interval_minutes: 15,
    next_refresh_at: FUTURE, stale: false, summary: { sources: {} }, items: [], gaps: [],
  };
  const proposal = {
    id: 'prop_undo1', kind: 'reschedule', task_id: taskId, title: '把周报安排到今天',
    rationale: '今天还没有安排重点任务', evidence: [`task:${taskId}`],
    patch: { scheduled: date }, base: { scheduled: null }, source: 'rule',
    created_at: `${date}T06:30:00+08:00`, expires_at: FUTURE, status: 'pending',
  };
  const decisionCalls = [];
  const originalFetch = globalThis.fetch;
  const ok = (body) => ({ ok: true, status: 200, json: async () => body });
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url);
    const method = String(init.method || 'GET').toUpperCase();
    if (u.includes('/api/v1/timeline/')) return ok(timeline);
    if (u.includes('/api/v1/days')) return ok({ days: [] });
    if (u.includes('/api/v1/sources')) return ok({ sources: [], adapters: {} });
    if (u.includes('/api/v1/map/')) return ok({ date, points: [], segments: [] });
    if (u.includes('/api/v1/agent/proposals/') && u.endsWith('/decision') && method === 'POST') {
      const body = JSON.parse(String(init.body || '{}'));
      decisionCalls.push({ id: proposal.id, ...body });
      proposal.status = body.decision;
      return ok({ proposal: { ...proposal } });
    }
    if (u.includes('/api/v1/agent/status')) {
      return ok({
        date, enabled: true,
        schedule: { enabled: true, hour: 6, minute: 30, label: '06:30', timezone: 'UTC+08:00' },
        next_run_at: FUTURE, today_run: null,
        pending_proposals: proposal.status === 'pending' ? 1 : 0,
        profile: { available: false, documents: 0, updated_at: null }, server_time: `${date}T10:00:00+08:00`,
      });
    }
    if (u.includes('/api/v1/agent/proposals')) {
      const status = new URL(u).searchParams.get('status') || 'pending';
      const list = status === 'all' ? [proposal] : [proposal].filter((p) => p.status === status);
      return ok({
        proposals: list.map((p) => ({ ...p })),
        counts: { pending: proposal.status === 'pending' ? 1 : 0, applied: proposal.status === 'applied' ? 1 : 0,
          rejected: 0, expired: 0, undone: proposal.status === 'undone' ? 1 : 0 },
        server_time: `${date}T10:00:00+08:00`,
      });
    }
    return ok({});
  };
  let view;
  try {
    const factory = env.plugin._views.get('pfc-timeline-view');
    view = factory(env.app.workspace.getLeaf('tab'));
    await view.onOpen();
    await flush(8);
    const root = view.contentEl;
    const taskValue = () => env.plugin.services.taskStore.snapshot().tasks.find((t) => t.pfcId === taskId).scheduled;
    assert.equal(taskValue(), null);
    assert.equal(root.querySelectorAll('[data-agent-proposal-id]').length, 1);

    click(root.querySelector('[data-agent-proposal-id="prop_undo1"] [data-action="tl-agent-accept"]'), env.win);
    await flush(8);
    assert.equal(taskValue(), date, '接受后写入计划日期');
    assert.equal(decisionCalls[0].decision, 'applied');
    assert.equal(root.querySelectorAll('[data-agent-proposal-id]').length, 0);
    const appliedCard = root.querySelector('[data-agent-applied-id="prop_undo1"]');
    assert.ok(appliedCard, '接受后立即出现在「最近已应用」');
    assert.match(root.querySelector('[data-role="tl-agent-body"]').textContent, /最近已应用/);
    const undoBtn = appliedCard.querySelector('[data-action="tl-agent-undo"]');
    assert.ok(undoBtn, '最近已应用卡片提供撤销按钮');
    assert.match(undoBtn.textContent, /撤销/);

    click(undoBtn, env.win);
    await flush(8);
    assert.equal(taskValue(), null, '撤销恢复 base 中的未设置');
    assert.ok(decisionCalls.some((c) => c.decision === 'undone'), '撤销决定回写 Hub undone');
    assert.equal(root.querySelector('[data-agent-applied-id="prop_undo1"]'), null, '撤销后从最近已应用移除');
    assert.match(root.querySelector('[data-role="tl-agent-body"]').textContent, /已撤销并恢复任务原值/);
    assert.equal(proposal.status, 'undone');
  } finally {
    globalThis.fetch = originalFetch;
    if (view) await view.onClose();
    await env.cleanup();
  }
});

test('时间轴「最近已应用」：任务在应用后再次被修改 → 显示警告并停用自动撤销', async () => {
  const date = localDate();
  const env = await openPlugin({
    files: { 'PFC/Todo.md': '' },
    pluginData: { hubUrl: 'http://hub.test', hubToken: 'pfc_test_token', hubAutoArchive: false, hubAutoSync: false },
  });
  const added = await env.plugin.services.taskStore.addTask({ title: '写周报' });
  const taskId = added.task.pfcId;
  await env.plugin.services.taskStore.updateTask(taskId, { scheduled: date });
  const timeline = {
    date, schema_version: 1, generated_at: `${date}T10:00:00+08:00`, refresh_interval_minutes: 15,
    next_refresh_at: FUTURE, stale: false, summary: { sources: {} }, items: [], gaps: [],
  };
  const appliedProposal = {
    id: 'prop_drift1', kind: 'reschedule', task_id: taskId, title: '把周报安排到今天',
    rationale: '今天还没有安排重点任务', evidence: [`task:${taskId}`],
    patch: { scheduled: date }, base: { scheduled: null }, source: 'rule',
    created_at: `${date}T06:30:00+08:00`, expires_at: FUTURE, status: 'applied',
  };
  const decisionCalls = [];
  const originalFetch = globalThis.fetch;
  const ok = (body) => ({ ok: true, status: 200, json: async () => body });
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url);
    if (u.includes('/api/v1/timeline/')) return ok(timeline);
    if (u.includes('/api/v1/days')) return ok({ days: [] });
    if (u.includes('/api/v1/sources')) return ok({ sources: [], adapters: {} });
    if (u.includes('/api/v1/map/')) return ok({ date, points: [], segments: [] });
    if (u.includes('/api/v1/agent/proposals/') && u.endsWith('/decision')) {
      decisionCalls.push(JSON.parse(String(init.body || '{}')));
      return ok({ proposal: { ...appliedProposal } });
    }
    if (u.includes('/api/v1/agent/status')) {
      return ok({
        date, enabled: true,
        schedule: { enabled: true, hour: 6, minute: 30, label: '06:30', timezone: 'UTC+08:00' },
        next_run_at: FUTURE, today_run: null, pending_proposals: 0,
        profile: { available: false, documents: 0, updated_at: null }, server_time: `${date}T10:00:00+08:00`,
      });
    }
    if (u.includes('/api/v1/agent/proposals')) {
      const status = new URL(u).searchParams.get('status') || 'pending';
      const list = status === 'applied' ? [appliedProposal] : [];
      return ok({ proposals: list.map((p) => ({ ...p })), counts: { pending: 0, applied: list.length, rejected: 0, expired: 0, undone: 0 }, server_time: `${date}T10:00:00+08:00` });
    }
    return ok({});
  };
  let view;
  try {
    const factory = env.plugin._views.get('pfc-timeline-view');
    view = factory(env.app.workspace.getLeaf('tab'));
    await view.onOpen();
    await flush(8);
    const root = view.contentEl;
    assert.ok(root.querySelector('[data-agent-applied-id="prop_drift1"] [data-action="tl-agent-undo"]'), '应用后未修改时可撤销');

    await env.plugin.services.taskStore.updateTask(taskId, { scheduled: '2099-12-26' });
    click(root.querySelector('[data-action="tl-agent-refresh"]'), env.win);
    await flush(8);
    const card = root.querySelector('[data-agent-applied-id="prop_drift1"]');
    assert.ok(card);
    const warn = card.querySelector('[data-role="tl-agent-undo-conflict"]');
    assert.ok(warn, '应用后再次修改显示停用撤销警告');
    assert.match(warn.textContent, /任务在应用后又被修改/);
    assert.match(warn.textContent, new RegExp(`计划日期：应用后为 ${date}，当前为 2099-12-26`));
    assert.equal(card.querySelector('[data-action="tl-agent-undo"]'), null, '不存在可点击的撤销按钮');
    const disabled = card.querySelector('[data-role="tl-agent-undo-disabled"]');
    assert.ok(disabled && /无法自动撤销/.test(disabled.textContent));
    assert.equal(env.plugin.services.taskStore.snapshot().tasks.find((t) => t.pfcId === taskId).scheduled, '2099-12-26', '不覆盖用户最新修改');
    assert.equal(decisionCalls.length, 0);
  } finally {
    globalThis.fetch = originalFetch;
    if (view) await view.onClose();
    await env.cleanup();
  }
});

test('侧栏行程时间轴入口：待确认 Agent 提案徽标显示、实时随决策更新与移除', async () => {
  const date = localDate();
  const originalFetch = globalThis.fetch;
  const ok = (body) => ({ ok: true, status: 200, json: async () => body });
  const mkAdvice = (i) => ({
    id: `prop_badge_${i}`, kind: 'advice', task_id: null, title: `建议 ${i}`, rationale: '理由',
    evidence: ['timeline:sleep'], patch: null, source: 'agent',
    created_at: `${date}T09:00:00+08:00`, expires_at: FUTURE, status: 'pending',
  });
  const server = [mkAdvice(0), mkAdvice(1)];
  const decisions = [];
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url);
    const method = String(init.method || 'GET').toUpperCase();
    if (u.includes('/api/v1/agent/proposals/') && u.endsWith('/decision') && method === 'POST') {
      const id = decodeURIComponent(u.split('/proposals/')[1].split('/decision')[0]);
      const target = server.find((p) => p.id === id);
      if (!target) return { ok: false, status: 404, json: async () => ({ error: { message: '提案不存在' } }) };
      const body = JSON.parse(String(init.body || '{}'));
      target.status = body.decision;
      decisions.push({ id, ...body });
      return ok({ proposal: { ...target } });
    }
    if (u.includes('/api/v1/agent/proposals')) {
      const pending = server.filter((p) => p.status === 'pending');
      return ok({ proposals: pending.map((p) => ({ ...p })), counts: { pending: pending.length, applied: 0, rejected: 0, expired: 0 }, server_time: `${date}T10:00:00+08:00` });
    }
    if (u.includes('/api/v1/agent/status')) {
      return ok({
        date, enabled: true, schedule: { enabled: true, hour: 6, minute: 30, label: '06:30', timezone: 'UTC+08:00' },
        next_run_at: FUTURE, today_run: null, pending_proposals: server.filter((p) => p.status === 'pending').length, server_time: `${date}T10:00:00+08:00`,
      });
    }
    if (u.includes('/api/v1/status')) return ok({ server: { status: 'online' }, devices: [] });
    return ok({});
  };
  let env = null;
  try {
    env = await openPlugin({
      files: { 'PFC/Todo.md': '' },
      pluginData: { hubUrl: 'http://hub.test', hubToken: 'pfc_test_token', hubAutoSync: false, hubAutoArchive: false },
    });
    await flush(10);
    const doc = env.dom.window.document;
    const badge = () => doc.querySelector('[data-action="open-timeline"] [data-role="timeline-agent-badge"]');
    assert.ok(badge(), '有待确认提案时侧栏时间轴入口显示徽标');
    assert.equal(badge().textContent, '2');

    click(doc.querySelector('[data-action="open-timeline"]'), env.win);
    await flush(14);
    assert.ok(doc.querySelector('[data-role="embedded-timeline"]'), '时间轴仍内嵌在当前标签页主界面');
    assert.equal(doc.querySelectorAll('[data-agent-proposal-id]').length, 2);

    click(doc.querySelector('[data-agent-proposal-id="prop_badge_0"] [data-action="tl-agent-reject"]'), env.win);
    await flush(12);
    assert.ok(decisions.some((d) => d.id === 'prop_badge_0' && d.decision === 'rejected'));
    assert.equal(badge()?.textContent, '1', '在时间轴内拒绝后侧栏徽标立即从 2 变 1');

    click(doc.querySelector('[data-agent-proposal-id="prop_badge_1"] [data-action="tl-agent-accept"]'), env.win);
    await flush(12);
    assert.ok(decisions.some((d) => d.id === 'prop_badge_1' && d.decision === 'applied'));
    assert.equal(badge(), null, '待确认清零后徽标立即移除');
  } finally {
    globalThis.fetch = originalFetch;
    if (env) await env.cleanup();
  }
});

test('时间轴「外部 Agent 接入」：生成专用令牌、复制定时任务指令、撤销后旧令牌随界面移除且不写入设置', async () => {
  const date = localDate();
  const timeline = {
    date, schema_version: 1, generated_at: `${date}T10:00:00+08:00`, refresh_interval_minutes: 15,
    next_refresh_at: FUTURE, stale: false, summary: { sources: {} }, items: [], gaps: [],
  };
  const serverClients = [];
  const createCalls = [];
  const revokeCalls = [];
  const originalFetch = globalThis.fetch;
  const ok = (body) => ({ ok: true, status: 200, json: async () => body });
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url);
    const method = String(init.method || 'GET').toUpperCase();
    if (u.includes('/api/v1/agent/clients')) {
      if (method === 'POST') {
        const body = JSON.parse(String(init.body || '{}'));
        const client = {
          id: 'dev_test001', name: body.name, source: 'agent',
          created_at: `${date}T10:05:00+08:00`, last_seen_at: null,
        };
        createCalls.push({ auth: init.headers?.Authorization, body });
        serverClients.push(client);
        return ok({ client, token: 'pfc_dev_e2e_fake_token', notice: '专用 Agent 令牌只显示这一次，请立即复制定时任务指令。' });
      }
      if (method === 'DELETE') {
        const id = decodeURIComponent(u.split('/agent/clients/')[1] || '');
        revokeCalls.push({ id, auth: init.headers?.Authorization });
        const idx = serverClients.findIndex((c) => c.id === id);
        if (idx >= 0) serverClients.splice(idx, 1);
        return ok({ ok: true, client_id: id, revoked: true });
      }
      return ok({ clients: serverClients.map((c) => ({ ...c })), count: serverClients.length, server_time: `${date}T10:05:00+08:00` });
    }
    if (u.includes('/api/v1/timeline/')) return ok(timeline);
    if (u.includes('/api/v1/days')) return ok({ days: [] });
    if (u.includes('/api/v1/sources')) return ok({ sources: [], adapters: {} });
    if (u.includes('/api/v1/map/')) return ok({ date, points: [], segments: [] });
    if (u.includes('/api/v1/agent/status')) {
      return ok({
        date, enabled: true,
        schedule: { enabled: true, hour: 6, minute: 30, label: '06:30', timezone: 'UTC+08:00' },
        next_run_at: FUTURE, today_run: null, pending_proposals: 0,
        profile: { available: false, documents: 0, updated_at: null }, server_time: `${date}T10:00:00+08:00`,
      });
    }
    if (u.includes('/api/v1/agent/proposals')) {
      return ok({ proposals: [], counts: { pending: 0, applied: 0, rejected: 0, expired: 0, undone: 0 }, server_time: `${date}T10:00:00+08:00` });
    }
    if (u.includes('/api/v1/status')) return ok({ server: { status: 'online' }, devices: [] });
    return ok({});
  };
  let view = null;
  let env = null;
  try {
    env = await openPlugin({
      files: { 'PFC/Todo.md': '' },
      pluginData: { hubUrl: 'http://hub.test', hubToken: 'pfc_test_obs_token', hubAutoSync: false, hubAutoArchive: false },
    });
    const factory = env.plugin._views.get('pfc-timeline-view');
    view = factory(env.app.workspace.getLeaf('tab'));
    await view.onOpen();
    await flush(10);
    const root = view.contentEl;
    let details = root.querySelector('[data-role="tl-agent-external"]');
    assert.ok(details, '时间轴 Agent 面板底部出现外部 Agent 接入区');
    assert.match(details.querySelector('summary').textContent, /外部 Agent 接入（豆包工作 \/ WorkBuddy）/);
    assert.match(details.querySelector('[data-role="tl-agent-clients"]').textContent, /尚未接入外部 Agent/);
    assert.equal(details.open, false, '没有客户端与令牌时默认折叠');

    details.open = true;
    const nameInput = details.querySelector('[data-role="tl-agent-client-name"]');
    assert.ok(nameInput);
    setInputValue(nameInput, '豆包工作', env.win);
    click(details.querySelector('[data-action="tl-agent-client-create"]'), env.win);
    await flush(14);

    assert.equal(createCalls.length, 1);
    assert.deepEqual(createCalls[0], { auth: 'Bearer pfc_test_obs_token', body: { name: '豆包工作' } });
    details = root.querySelector('[data-role="tl-agent-external"]');
    assert.equal(details.open, true, '生成令牌后自动展开');
    const notice = details.querySelector('[data-role="tl-agent-token-notice"]');
    assert.match(notice.textContent, /只显示这一次/);
    const promptBox = details.querySelector('[data-role="tl-agent-prompt"]');
    assert.ok(promptBox, '显示可复制的个人 Agent 指令文本框');
    assert.match(promptBox.value, /http:\/\/hub\.test\/api\/v1\/agent\/guide\?format=markdown/);
    assert.match(promptBox.value, /pfc_dev_e2e_fake_token/);
    assert.match(promptBox.value, /日常对话模式（默认）/);
    assert.match(promptBox.value, /提醒我/);
    assert.match(promptBox.value, /已放入 PFC 待确认建议/);
    assert.match(promptBox.value, /day_budget\.remaining_minutes/);
    assert.match(promptBox.value, /最多提交 5 条/);
    assert.match(promptBox.value, /不要调用 decision 接口/);
    assert.match(promptBox.value, /直接改 Vault/);
    const clientRow = details.querySelector('[data-agent-client-id="dev_test001"]');
    assert.ok(clientRow);
    assert.match(clientRow.textContent, /豆包工作/);
    assert.ok(clientRow.querySelector('[data-action="tl-agent-client-revoke"]'));

    let copied = '';
    env.win.document.execCommand = (cmd) => {
      if (cmd === 'copy') {
        copied = env.win.document.querySelector('[data-role="tl-agent-prompt"]').value;
        return true;
      }
      return false;
    };
    click(details.querySelector('[data-action="tl-agent-prompt-copy"]'), env.win);
    await flush(10);
    assert.equal(copied, promptBox.value, '复制按钮写入完整指令');
    details = root.querySelector('[data-role="tl-agent-external"]');
    assert.match(root.querySelector('.pfc-tl-ai-notice').textContent, /已复制个人 Agent 指令/);

    const saved = JSON.stringify(await env.plugin.loadData());
    assert.doesNotMatch(saved, /pfc_dev_e2e_fake_token/, '专用令牌不持久化到插件设置');
    assert.doesNotMatch(saved, /externalToken/, '外部 Agent 令牌只存在面板内存');

    click(details.querySelector('[data-agent-client-id="dev_test001"] [data-action="tl-agent-client-revoke"]'), env.win);
    await flush(14);
    assert.equal(revokeCalls.length, 1);
    assert.deepEqual(revokeCalls[0], { id: 'dev_test001', auth: 'Bearer pfc_test_obs_token' });
    details = root.querySelector('[data-role="tl-agent-external"]');
    assert.equal(details.querySelector('[data-role="tl-agent-prompt"]'), null, '撤销当前令牌后指令文本框移除');
    assert.equal(details.querySelector('[data-agent-client-id="dev_test001"]'), null);
    assert.match(details.querySelector('[data-role="tl-agent-clients"]').textContent, /尚未接入外部 Agent/);
    assert.match(root.querySelector('.pfc-tl-ai-notice').textContent, /已撤销外部 Agent「豆包工作」的令牌/);
  } finally {
    globalThis.fetch = originalFetch;
    if (view) await view.onClose();
    if (env) await env.cleanup();
  }
});