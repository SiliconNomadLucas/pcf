// 小米健康数据源：客户端请求语义 + 时间轴健康条（未连接 → 扫码 → 取消）。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { click, flush, openPlugin } from './helpers/plugin-harness.mjs';
import { loadTsModule } from './helpers/load-ts.mjs';

const ds = loadTsModule('src/core/data-source.ts');

const QR_PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==';

function localDate() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function timelinePayload(date) {
  return {
    date,
    generated_at: new Date().toISOString(),
    refresh_interval_minutes: 15,
    next_refresh_at: new Date(Date.now() + 15 * 60000).toISOString(),
    stale: false,
    summary: { sources: {}, sleep_minutes: 450 },
    items: [
      { id: 'i1', kind: 'sleep', title: '睡眠', summary: '睡眠 7 小时 30 分', start: `${date}T00:30:00+08:00`, end: `${date}T07:30:00+08:00` },
    ],
    gaps: [],
  };
}

function sourcesPayload({ configured = false, available = true, loggedIn = false } = {}) {
  return {
    sources: configured ? [{ source: 'health', status: 'ok', detail: 'mifit 3 天' }] : [],
    adapters: {
      xiaomi: {
        configured,
        status: configured ? 'ok' : 'missing',
        adapter: available ? 'mifit' : 'unavailable',
        last_sync_at: configured ? '2026-12-18T05:30:00+08:00' : null,
        mifit: { available, adapter: available ? 'mifit' : 'unavailable', logged_in: loggedIn, region: 'CN' },
      },
    },
  };
}

test('data-source：路径、Bearer、POST 体与错误透传', async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  try {
    globalThis.fetch = async (url, init = {}) => {
      calls.push({ url: String(url), init });
      if (String(url).includes('/sync')) return { ok: true, status: 200, json: async () => ({ ok: true, days: 3, events: 4, accepted: 4 }) };
      if (String(url).includes('/login/start')) return { ok: true, status: 200, json: async () => ({ login_id: 'xlog_1', status: 'pending', expires_at: '2026-12-18T21:05:00+08:00', qr_png_base64: QR_PNG }) };
      if (String(url).includes('/login/status')) return { ok: true, status: 200, json: async () => ({ login_id: 'xlog_1', status: 'pending', expires_at: '2026-12-18T21:05:00+08:00' }) };
      if (String(url).includes('/fail')) return { ok: false, status: 409, json: async () => ({ error: { message: '会话已失效' } }) };
      return { ok: true, status: 200, json: async () => sourcesPayload({ configured: true, loggedIn: true }) };
    };
    const sources = await ds.getSources('https://hub.example/pfc/', 'tok_1');
    assert.equal(sources.adapters.xiaomi.mifit.logged_in, true);
    assert.equal(calls[0].url, 'https://hub.example/pfc/api/v1/sources');
    assert.equal(calls[0].init.headers.Authorization, 'Bearer tok_1');

    const start = await ds.startXiaomiLogin('https://hub.example/pfc', 'tok_1');
    assert.equal(start.qr_png_base64, QR_PNG);
    assert.equal(calls[1].init.method, 'POST');
    assert.deepEqual(JSON.parse(calls[1].init.body), {});
    assert.equal(calls[1].init.headers['Content-Type'], 'application/json');

    const poll = await ds.pollXiaomiLogin('https://hub.example/pfc', 'tok_1', 'xlog 1');
    assert.equal(poll.login_id, 'xlog_1');
    assert.match(calls[2].url, /login\/status\?login_id=xlog%201$/);

    const sync = await ds.syncXiaomi('https://hub.example/pfc', 'tok_1', 2);
    assert.equal(sync.events, 4);
    assert.equal(JSON.parse(calls[3].init.body).days, 2);

    globalThis.fetch = async () => ({ ok: false, status: 409, json: async () => ({ error: { message: '会话已失效' } }) });
    await assert.rejects(() => ds.syncXiaomi('https://hub.example/fail', 'tok_1'), /会话已失效/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('时间轴健康条：未连接显示入口，扫码显示二维码，取消后收起', async () => {
  const date = localDate();
  const env = await openPlugin({
    files: { 'PFC/Todo.md': '' },
    pluginData: { hubUrl: 'http://hub.test', hubToken: 'pfc_test_token', hubAutoArchive: false },
  });
  const originalFetch = globalThis.fetch;
  let connected = false;
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.endsWith('/api/v1/sources')) {
      return { ok: true, status: 200, json: async () => sourcesPayload({ configured: connected, loggedIn: connected }) };
    }
    if (u.includes('/api/v1/sources/xiaomi/login/start')) {
      return { ok: true, status: 200, json: async () => ({ login_id: 'xlog_ui', status: 'pending', expires_at: '2026-12-18T21:05:00+08:00', qr_png_base64: QR_PNG, adapter: 'mifit' }) };
    }
    if (u.includes('/api/v1/days')) return { ok: true, status: 200, json: async () => ({ days: [] }) };
    return { ok: true, status: 200, json: async () => timelinePayload(date) };
  };
  let view;
  try {
    const factory = env.plugin._views.get('pfc-timeline-view');
    const leaf = env.app.workspace.getLeaf('tab');
    view = factory(leaf);
    await view.onOpen();
    await flush(6);
    const root = view.contentEl;
    const bar = root.querySelector('[data-role="tl-health"]');
    assert.ok(bar, '时间轴应显示小米健康条');
    assert.match(bar.textContent, /小米健康/);
    assert.match(bar.textContent, /未连接/);
    const connectBtn = bar.querySelector('[data-action="tl-health-connect"]');
    assert.ok(connectBtn, '未连接时应有连接按钮');

    click(connectBtn, env.win);
    await flush(6);
    const img = bar.querySelector('.pfc-tl-health__qr-img');
    assert.ok(img, '点击连接后应显示二维码');
    assert.match(img.getAttribute('src'), /^data:image\/png;base64,iVBOR/);
    assert.match(bar.textContent, /用手机扫码登录/);

    click(bar.querySelector('[data-action="tl-health-cancel"]'), env.win);
    await flush(2);
    assert.equal(bar.querySelector('.pfc-tl-health__qr-img'), null, '取消后二维码应收起');
    assert.match(bar.textContent, /已取消扫码登录/);
  } finally {
    globalThis.fetch = originalFetch;
    if (view) await view.onClose();
    await env.cleanup();
  }
});

test('时间轴健康条：已连接显示上次同步与立即同步', async () => {
  const date = localDate();
  const env = await openPlugin({
    files: { 'PFC/Todo.md': '' },
    pluginData: { hubUrl: 'http://hub.test', hubToken: 'pfc_test_token', hubAutoArchive: false },
  });
  const originalFetch = globalThis.fetch;
  let synced = 0;
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url);
    if (u.endsWith('/api/v1/sources')) {
      return { ok: true, status: 200, json: async () => sourcesPayload({ configured: true, loggedIn: true }) };
    }
    if (u.includes('/api/v1/sources/xiaomi/sync')) {
      synced += 1;
      assert.equal(init.method, 'POST');
      return { ok: true, status: 200, json: async () => ({ ok: true, days: 3, events: 2, accepted: 2 }) };
    }
    if (u.includes('/api/v1/days')) return { ok: true, status: 200, json: async () => ({ days: [] }) };
    return { ok: true, status: 200, json: async () => timelinePayload(date) };
  };
  let view;
  try {
    const factory = env.plugin._views.get('pfc-timeline-view');
    const leaf = env.app.workspace.getLeaf('tab');
    view = factory(leaf);
    await view.onOpen();
    await flush(6);
    const bar = view.contentEl.querySelector('[data-role="tl-health"]');
    assert.match(bar.textContent, /已连接/);
    assert.match(bar.textContent, /上次同步 05:30/);
    const syncBtn = bar.querySelector('[data-action="tl-health-sync"]');
    assert.ok(syncBtn);
    click(syncBtn, env.win);
    await flush(8);
    assert.equal(synced, 1, '点击立即同步应调用 Hub 同步接口');
    assert.match(bar.textContent, /已同步最近 3 天/);
  } finally {
    globalThis.fetch = originalFetch;
    if (view) await view.onClose();
    await env.cleanup();
  }
});