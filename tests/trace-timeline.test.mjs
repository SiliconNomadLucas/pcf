// v0.2 行程时间轴：受管 Markdown 归档、用户备注保留、隐私模式与 Hub/离线归档视图。
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { click, flush, openPlugin } from './helpers/plugin-harness.mjs';
import { loadTsModule } from './helpers/load-ts.mjs';

const trace = loadTsModule('src/core/trace.ts');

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
      sleep_minutes: 455,
      steps: 6200,
      first_place: '深圳·家',
      last_place: '深圳·公司',
      places_visited: ['深圳·家', '深圳·公司'],
      stay_minutes: 420,
      trip_minutes: 35,
      trip_modes: ['地铁'],
      voice_count: 2,
      voice_minutes: 6,
      tasks_done: 1,
      tasks_total: 3,
      workout_minutes: 30,
      reading_minutes: 20,
      pc_minutes: 180,
      phone_minutes: 45,
      notifications: 4,
      sources: { health: 'ok', location: 'ok', usage: 'ok', voice: 'ok', reading: 'missing', notification: 'ok' },
    },
    items: [
      {
        id: 'i1',
        kind: 'sleep',
        start: `${date}T00:10:00+08:00`,
        end: `${date}T07:45:00+08:00`,
        title: '睡眠 7 小时 35 分',
        summary: '深睡 1 小时 50 分',
        ref: 'hub:sleep:1',
        confidence: 'high',
        important: true,
      },
      {
        id: 'i2',
        kind: 'stay',
        start: `${date}T08:00:00+08:00`,
        end: `${date}T09:00:00+08:00`,
        title: '深圳·家',
        summary: '停留 60 分钟',
        ref: 'hub:stay:1',
        confidence: 'high',
      },
      {
        id: 'i3',
        kind: 'voice',
        start: `${date}T09:10:00+08:00`,
        end: `${date}T09:15:00+08:00`,
        title: '语音记录',
        summary: '复盘今天的计划',
        ref: 'hub:voice:1',
        confidence: 'medium',
        important: true,
      },
    ],
    gaps: [{ start: `${date}T12:00:00+08:00`, end: `${date}T13:00:00+08:00`, source: 'location', reason: '位置服务关闭' }],
  };
}

test('trace 归档：路径/哈希/受管区块与用户备注保留，哈希未变不重写，解析可往返', async () => {
  const date = '2026-12-17';
  assert.equal(trace.tracePathFor('PFC/trace', date), 'PFC/trace/20261217.md');
  assert.equal(trace.sha256Hex('abc'), createHash('sha256').update('abc').digest('hex'));
  assert.equal(trace.sha256Hex('行程时间轴 😀'), createHash('sha256').update('行程时间轴 😀').digest('hex'));

  const tl = sampleTimeline(date);
  const first = trace.upsertTraceMarkdown(null, date, tl, [
    { id: 't1', title: '写周报', done: true, completedAt: `${date}T18:00:00+08:00`, parent: null },
  ]);
  assert.equal(first.changed, true);
  assert.match(first.content, /^---\ntype: trace\npfc_schema: 2\ndate: 2026-12-17/);
  assert.match(first.content, /## 当天总结/);
  assert.match(first.content, /- 睡眠：7 小时 35 分/);
  assert.match(first.content, /- 待办：1\/1（来自 Obsidian 任务快照）/);
  assert.match(first.content, /## 用户备注/);

  // 用户在外面补了备注：重新归档必须保留
  const withNotes = first.content.replace('## 用户备注\n\n', '## 用户备注\n\n今天状态不错，晚上跑步。\n');
  const second = trace.upsertTraceMarkdown(withNotes, date, tl, [
    { id: 't1', title: '写周报', done: true, completedAt: `${date}T18:00:00+08:00`, parent: null },
  ]);
  assert.equal(second.changed, false, '受管区块哈希未变化时不重写');
  assert.equal(second.content, withNotes);

  const parsed = trace.parseTraceMarkdown(withNotes, date);
  assert.equal(parsed.date, date);
  assert.equal(parsed.items.length, 3);
  assert.equal(parsed.items[0].kind, 'sleep');
  assert.equal(parsed.items[1].title, '深圳·家');
  assert.equal(parsed.gaps.length, 1);
  assert.match(parsed.userNotes, /晚上跑步/);
  assert.ok(parsed.facts.some((f) => f.includes('睡眠：7 小时 35 分')));

  // 归档读取失败或目录缺失时回退
  const writes = [];
  const vaultFiles = {
    async read(p) {
      return writes.length ? writes[writes.length - 1].content : null;
    },
    async ensureDir(dir) {
      writes.push({ dir });
    },
    async write(p, content) {
      writes.push({ path: p, content });
    },
  };
  const res = await trace.writeTraceArchive(vaultFiles, 'PFC/trace', date, tl);
  assert.equal(res.path, 'PFC/trace/20261217.md');
  assert.equal(res.changed, true);

  assert.equal(trace.latestTraceDateFromFiles(['PFC/trace/20261216.md', 'PFC/trace/20261217.md', 'PFC/trace/readme.md'], 'PFC/trace'), '2026-12-17');
});

test('行程时间轴视图：从 Hub 拉取、默认摘要与分类筛选、无隐私模式、自动归档保留备注', async () => {
  const date = localDate();
  const path = `PFC/trace/${date.replace(/-/g, '')}.md`;
  const env = await openPlugin({
    files: { 'PFC/Todo.md': '', [path]: '# 旧记录\n\n## 用户备注\n\n手动写的备注\n' },
    pluginData: { hubUrl: 'http://hub.test', hubToken: 'pfc_test_token' },
  });
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    return { ok: true, status: 200, json: async () => sampleTimeline(date) };
  };
  let view;
  try {
    const factory = env.plugin._views.get('pfc-timeline-view');
    assert.equal(typeof factory, 'function', '插件注册了时间轴视图');
    const leaf = env.app.workspace.getLeaf('tab');
    view = factory(leaf);
    await view.onOpen();
    await flush(4);
    const root = view.contentEl;
    assert.ok(root.querySelector('.pfc-timeline-view'));
    assert.equal(calls[0], `http://hub.test/api/v1/timeline/${date}`);
    assert.match(root.querySelector('[data-role="tl-status"]').textContent, /Hub 在线/);
    assert.equal(root.querySelectorAll('[data-role="tl-summary"] .pfc-tl-card').length, 6);
    const cardText = root.querySelector('[data-role="tl-summary"]').textContent;
    assert.match(cardText, /睡眠/);
    assert.match(cardText, /步数/);
    assert.match(cardText, /6200 步/);
    assert.match(cardText, /位置/);
    assert.match(cardText, /屏幕使用/);
    assert.ok(root.querySelector('.pfc-tl-brief'), '应有顶部文本展示框');
    assert.match(root.querySelector('.pfc-tl-brief').textContent, /起床/);
    assert.ok(root.querySelector('[data-role="tl-overview"] [data-role="tl-summary"]'), '信息卡与地图同处一行区域');
    assert.ok(root.querySelector('[data-role="tl-overview"] [data-role="tl-map"]'), '轨迹地图在信息卡右侧区域');
    assert.equal(root.querySelector('.pfc-tl-side'), null, '右侧栏已移除');
    assert.equal(root.querySelector('[data-role="tl-facts"]'), null, '右侧当天总结已移除');
    assert.equal(root.querySelector('[data-role="tl-sources"]'), null, '右侧数据来源已移除');
    assert.equal(root.querySelector('[data-role="tl-gaps"]'), null, '右侧数据缺口已移除');
    assert.equal(root.querySelector('[data-role="tl-ai-panel"]'), null, '右侧 AI 建议已移除');
    assert.equal(root.querySelector('[data-role="tl-archive-info"]'), null, '右侧归档信息已移除');
    assert.equal(root.querySelector('[data-action="tl-archive"]'), null, '顶部归档按钮已移除');
    assert.equal(root.querySelector('[data-role="tl-date-sub"]'), null, '日期副标题已移除');
    // 顶部三段顺序：日期区 -> 文本框 -> 卡片与地图区域 -> 时间轴
    const topBlocks = [...(root.querySelector('.pfc-timeline-view')?.children ?? [])].filter((el) => ['tl-brief', 'tl-overview', 'tl-datebar', 'tl-body'].includes(el.getAttribute('data-role')));
    assert.deepEqual(topBlocks.map((el) => el.dataset.role), ['tl-datebar', 'tl-brief', 'tl-overview', 'tl-body']);
    const chips = [...root.querySelectorAll('[data-action="tl-filter"]')];
    assert.equal(chips[0].dataset.filter, 'summary', '「摘要」应排在筛选第一位');
    assert.match(chips[0].textContent, /摘要/);
    assert.equal(chips[1].dataset.filter, 'all');
    assert.equal(root.querySelector('[data-filter="important"]'), null, '「重要」筛选已改名/移除');
    assert.equal(chips[0].classList.contains('is-active'), true, '默认选中摘要');
    assert.equal(root.querySelector('[data-role="tl-count"]').textContent, '今日摘要');
    const digest = root.querySelector('[data-role="tl-digest"]');
    assert.ok(digest, '默认展示时间轴');
    assert.equal(digest.querySelectorAll('.pfc-tl-row').length, 2, '默认按时间顺序展示凝练后的摘要行（睡眠 + 上午活动）');
    assert.match(digest.textContent, /睡眠/);
    assert.match(digest.textContent, /7 小时 35 分/);
    assert.match(digest.textContent, /复盘今天的计划/);
    assert.match(digest.textContent, /07:45/);
    assert.match(digest.textContent, /09:15/);
    assert.doesNotMatch(digest.textContent, /行为推断|情境理解|长期规律/, '时间轴不展示推断/情境/规律标签');
    assert.match(root.querySelector('.pfc-tl-brief').textContent, /睡眠 7 小时 35 分/);
    assert.match(root.querySelector('.pfc-tl-brief').textContent, /步数 6200/);
    // Agent 建议改为弹窗入口
    const agentModal = root.querySelector('[data-role="tl-agent-modal"]');
    assert.ok(agentModal && agentModal.hidden, 'Agent 建议默认隐藏为弹窗');
    click(root.querySelector('[data-action="tl-agent-open"]'), env.win);
    assert.equal(agentModal.hidden, false, '点击按钮弹出 Agent 建议');
    assert.ok(agentModal.querySelector('[data-role="tl-agent-panel"]'));
    click(agentModal.querySelector('[data-action="tl-agent-close"]'), env.win);
    assert.equal(agentModal.hidden, true, '点击关闭隐藏 Agent 弹窗');
    // 自动归档已写入 Markdown，且保留用户备注
    const archived = env.app._files.get(path);
    assert.match(archived, /<!-- pfc:managed:start sha256=[0-9a-f]{64} -->/);
    assert.match(archived, /手动写的备注/);

    // 无隐私模式：全部行直接展示地点与录音摘要
    assert.equal(root.querySelector('[data-action="tl-privacy"]'), null, '隐私按钮已移除');
    click(root.querySelector('[data-action="tl-filter"][data-filter="all"]'), env.win);
    await flush(2);
    assert.equal(root.querySelectorAll('.pfc-tl-row').length, 3);
    const allText = root.querySelector('[data-role="tl-list"]').textContent;
    assert.equal(allText.includes('深圳·家'), true);
    assert.equal(allText.includes('复盘今天的计划'), true);
    assert.equal(allText.includes('隐私'), false);
    assert.equal(root.querySelector('[data-role="tl-count"]').textContent, '共 3 条');
    // 过滤：录音
    click(root.querySelector('[data-action="tl-filter"][data-filter="voice"]'), env.win);
    await flush(2);
    assert.equal(root.querySelectorAll('.pfc-tl-row').length, 1);
    assert.equal(root.querySelector('.pfc-tl-row').dataset.kind, 'voice');
    // 切回摘要
    click(root.querySelector('[data-action="tl-filter"][data-filter="summary"]'), env.win);
    await flush(2);
    assert.ok(root.querySelector('[data-role="tl-digest"]'));
  } finally {
    globalThis.fetch = originalFetch;
    if (view) await view.onClose();
    await env.cleanup();
  }
});

test('行程时间轴视图：今天为空聚合时跳过 0 事件日期，自动回退到最近有数据的一天', async () => {
  const today = localDate();
  const yesterday = (() => {
    const [y, m, d] = today.split('-').map(Number);
    const dt = new Date(y, m - 1, d - 1);
    return `${dt.getFullYear()}-${pad2(dt.getMonth() + 1)}-${pad2(dt.getDate())}`;
  })();
  const empty = { ...sampleTimeline(today), items: [], gaps: [], summary: { sources: {} } };
  const env = await openPlugin({
    files: { 'PFC/Todo.md': '' },
    pluginData: { hubUrl: 'http://hub.test', hubToken: 'pfc_test_token' },
  });
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url) => {
    const u = String(url);
    calls.push(u);
    if (u.includes('/api/v1/days')) {
      return { ok: true, status: 200, json: async () => ({ days: [{ date: today, items: 0 }, { date: yesterday, items: 3 }] }) };
    }
    if (u.endsWith(`/api/v1/timeline/${yesterday}`)) {
      return { ok: true, status: 200, json: async () => sampleTimeline(yesterday) };
    }
    return { ok: true, status: 200, json: async () => empty };
  };
  let view;
  try {
    const factory = env.plugin._views.get('pfc-timeline-view');
    const leaf = env.app.workspace.getLeaf('tab');
    view = factory(leaf);
    await view.onOpen();
    await flush(4);
    const root = view.contentEl;
    const [yy, mm, dd] = yesterday.split('-').map(Number);
    assert.match(root.querySelector('[data-role="tl-date-title"]').textContent, new RegExp(`${mm} 月 ${dd} 日`));
    assert.doesNotMatch(root.querySelector('[data-role="tl-date-title"]').textContent, /^今天/);
    assert.ok(root.querySelector('[data-role="tl-digest"]'), '回退后默认展示摘要');
    click(root.querySelector('[data-action="tl-filter"][data-filter="all"]'), env.win);
    await flush(2);
    assert.equal(root.querySelectorAll('.pfc-tl-row').length, 3, '自动回退后展示昨天事件');
    assert.ok(calls.some((u) => u.includes('/api/v1/days?limit=7')), '查询最近 7 天寻找有数据日期');
    assert.ok(env.app._files.has(`PFC/trace/${yesterday.replace(/-/g, '')}.md`), '归档写入实际有数据的日期');
  } finally {
    globalThis.fetch = originalFetch;
    if (view) await view.onClose();
    await env.cleanup();
  }
});

test('行程时间轴刷新：同 generated_at 不重绘、后台不请求、失败保留旧数据+筛选、手动刷新 ?refresh=1', async () => {
  const date = localDate();
  const tlDue = { ...sampleTimeline(date), next_refresh_at: '2000-01-01T00:00:00+08:00' };
  const tlNew = {
    ...sampleTimeline(date),
    generated_at: `${date}T12:00:00+08:00`,
    next_refresh_at: '2099-01-01T00:00:00+08:00',
    items: [
      ...sampleTimeline(date).items,
      {
        id: 'i4', kind: 'voice', start: `${date}T10:00:00+08:00`, end: `${date}T10:05:00+08:00`,
        title: '语音记录 2', summary: '下午去跑步', ref: 'hub:voice:2', confidence: 'medium',
      },
    ],
  };
  const env = await openPlugin({
    files: { 'PFC/Todo.md': '' },
    pluginData: { hubUrl: 'http://hub.test', hubToken: 'pfc_test_token', hubAutoSync: false, hubAutoArchive: true },
  });
  const originalFetch = globalThis.fetch;
  const calls = [];
  let mode = 'due';
  globalThis.fetch = async (url) => {
    const u = String(url);
    calls.push(u);
    if (mode === 'fail') {
      return { ok: false, status: 500, json: async () => ({ error: { message: '内部错误' } }) };
    }
    return { ok: true, status: 200, json: async () => (mode === 'new' ? tlNew : tlDue) };
  };
  let view;
  const doc = env.win.document;
  let visibility = 'visible';
  Object.defineProperty(doc, 'visibilityState', { configurable: true, get: () => visibility });
  try {
    const factory = env.plugin._views.get('pfc-timeline-view');
    const leaf = env.app.workspace.getLeaf('tab');
    view = factory(leaf);
    await view.onOpen();
    await flush(4);
    const root = view.contentEl;
    const timelineCalls = () => calls.filter((u) => u.includes('/api/v1/timeline/'));
    assert.equal(timelineCalls().length, 1);

    // 用户筛选到“录音”，抓取当前行元素用于判断是否重绘
    click(root.querySelector('[data-action="tl-filter"][data-filter="voice"]'), env.win);
    await flush(2);
    assert.equal(root.querySelectorAll('.pfc-tl-row').length, 1);
    const rowBefore = root.querySelector('.pfc-tl-row');

    // 后台时不请求；回到前台且已过 next_refresh_at 时拉取；响应 generated_at 未变 -> 不重绘
    visibility = 'hidden';
    doc.dispatchEvent(new env.win.Event('visibilitychange'));
    await flush(2);
    assert.equal(timelineCalls().length, 1);
    visibility = 'visible';
    doc.dispatchEvent(new env.win.Event('visibilitychange'));
    await flush(4);
    assert.equal(timelineCalls().length, 2);
    assert.equal(root.querySelector('.pfc-tl-row'), rowBefore, '同 generated_at 不重绘，避免闪烁');
    assert.equal(root.querySelectorAll('.pfc-tl-row').length, 1, '刷新后保留用户筛选');

    // 手动刷新失败：保留上次成功时间轴与筛选，并显示刷新失败提示
    mode = 'fail';
    click(root.querySelector('[data-action="tl-refresh"]'), env.win);
    await flush(4);
    assert.ok(timelineCalls()[2].endsWith(`/api/v1/timeline/${date}?refresh=1`), '手动刷新带 ?refresh=1');
    assert.equal(root.querySelector('.pfc-tl-row'), rowBefore, '失败时不清空/替换旧数据');
    assert.match(root.querySelector('[data-role="tl-status"]').textContent, /Hub 在线/);
    assert.match(root.querySelector('[data-role="tl-banner"]').textContent, /刷新失败：内部错误.*保留上次数据/);

    // 手动刷新成功：更新为新的 generated_at，仍保留“录音”筛选
    mode = 'new';
    click(root.querySelector('[data-action="tl-refresh"]'), env.win);
    await flush(4);
    assert.equal(root.querySelectorAll('.pfc-tl-row').length, 2);
    assert.equal(root.querySelector('[data-action="tl-filter"][data-filter="voice"]').classList.contains('is-active'), true);
    assert.equal(root.querySelector('[data-role="tl-banner"]').classList.contains('is-visible'), false);
  } finally {
    globalThis.fetch = originalFetch;
    if (view) await view.onClose();
    await env.cleanup();
  }
});

test('行程时间轴视图：Hub 不可达时回退读取本地 PFC/trace 归档（只读离线）', async () => {
  const date = localDate();
  const path = `PFC/trace/${date.replace(/-/g, '')}.md`;
  const seed = trace.upsertTraceMarkdown(null, date, sampleTimeline(date));
  const env = await openPlugin({
    files: { 'PFC/Todo.md': '', [path]: seed.content },
    pluginData: { hubUrl: '', hubToken: '' },
  });
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    throw new Error('network should not be called');
  };
  let view;
  try {
    const factory = env.plugin._views.get('pfc-timeline-view');
    const leaf = env.app.workspace.getLeaf('tab');
    view = factory(leaf);
    await view.onOpen();
    await flush(4);
    const root = view.contentEl;
    assert.match(root.querySelector('[data-role="tl-status"]').textContent, /离线归档/);
    assert.ok(root.querySelector('[data-role="tl-digest"]'), '离线归档默认也展示时间轴');
    assert.equal(root.querySelector('[data-role="tl-count"]').textContent, '今日摘要');
    assert.equal(root.querySelectorAll('[data-role="tl-digest"] .pfc-tl-row').length, 2);
    click(root.querySelector('[data-action="tl-filter"][data-filter="all"]'), env.win);
    await flush(2);
    assert.equal(root.querySelectorAll('.pfc-tl-row').length, 3);
    assert.match(root.querySelector('[data-role="tl-count"]').textContent, /共 3 条/);
    assert.equal(root.querySelector('[data-role="tl-archive-info"]'), null);
    assert.match(root.querySelector('[data-role="tl-brief"]').textContent, /起床/);
    assert.match(root.querySelector('[data-role="tl-banner"]').textContent, /未配置 Hub/);
  } finally {
    globalThis.fetch = originalFetch;
    if (view) await view.onClose();
    await env.cleanup();
  }
});