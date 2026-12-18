// 设备在线状态：响应收敛（服务器/电脑/手机）、短超时请求、侧栏卡片与失败降级。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { click, flush, openPlugin } from './helpers/plugin-harness.mjs';
import { loadTsModule } from './helpers/load-ts.mjs';

const ds = loadTsModule('src/core/device-status.ts');

test('设备在线收敛：未配置 / 请求失败 / 三端设备语义', () => {
  const unconfigured = ds.summarizeDeviceStatus(null, 'plugin', { unconfigured: true });
  assert.deepEqual(unconfigured.map((s) => `${s.label}:${s.stateText}`), ['服务器:未连接', '电脑:未连接', '手机:未连接']);

  const failed = ds.summarizeDeviceStatus(null, 'plugin', { failed: true });
  assert.equal(failed[0].stateText, '离线');
  assert.equal(failed[1].stateText, '未知');
  assert.equal(failed[2].stateText, '未知');

  const now = Date.parse('2026-12-18T10:00:00+08:00');
  const ok = ds.summarizeDeviceStatus(
    {
      server: { status: 'online', api_version: '0.2.0' },
      devices: [
        { id: 'd1', name: 'Windows Desktop', source: 'desktop', category: 'computer', activity: 'online', online: true, last_seen_at: '2026-12-18T09:59:30+08:00' },
        { id: 'd2', name: 'Obsidian 插件', source: 'plugin', category: 'plugin', activity: 'recent', online: false, last_seen_at: '2026-12-18T09:40:00+08:00', is_current: true },
        { id: 'd3', name: 'Redmi', source: 'android', category: 'phone', activity: 'recent', online: false, last_seen_at: '2026-12-18T09:30:00+08:00' },
      ],
    },
    'plugin',
    { nowMs: now },
  );
  assert.equal(ok[0].stateText, '在线');
  assert.match(ok[0].detail, /API 0\.2\.0/);
  assert.equal(ok[1].stateText, '在线');
  assert.match(ok[1].detail, /Windows Desktop/);
  assert.equal(ok[2].stateText, '最近在线');
  assert.match(ok[2].detail, /Redmi · 30 分钟前活跃/);

  // 只有插件在线时归入电脑池；没有手机则未绑定
  const pluginOnly = ds.summarizeDeviceStatus(
    {
      server: { status: 'online' },
      devices: [
        { id: 'd2', name: 'Obsidian', source: 'plugin', category: 'plugin', activity: 'online', online: true, last_seen_at: '2026-12-18T09:59:30+08:00', is_current: true },
      ],
    },
    'plugin',
    { nowMs: now },
  );
  assert.equal(pluginOnly[1].stateText, '在线');
  assert.match(pluginOnly[1].detail, /Obsidian 插件 · 本机 · 当前在线/);
  assert.equal(pluginOnly[2].stateText, '未绑定');

  assert.equal(ds.formatRelativeSeen(null, now), '从未上线');
  assert.equal(ds.formatRelativeSeen('2026-12-18T09:59:50+08:00', now), '刚刚活跃');
  assert.equal(ds.formatRelativeSeen('2026-12-18T07:00:00+08:00', now), '3 小时前活跃');
  assert.equal(ds.formatRelativeSeen('2026-12-16T10:00:00+08:00', now), '2 天前活跃');
});

test('requestHubStatus 使用 Bearer 令牌并透传 HTTP 错误', async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  try {
    globalThis.fetch = async (url, init = {}) => {
      calls.push({ url: String(url), init });
      if (String(url).includes('/fail/')) return { ok: false, status: 401, json: async () => ({ error: { message: '令牌无效' } }) };
      return { ok: true, status: 200, json: async () => ({ server: { status: 'online' }, devices: [] }) };
    };
    const data = await ds.requestHubStatus('https://hub.example/pfc/', 'tok_123');
    assert.equal(data.server.status, 'online');
    assert.equal(calls[0].url, 'https://hub.example/pfc/api/v1/status');
    assert.equal(calls[0].init.headers.Authorization, 'Bearer tok_123');
    await assert.rejects(() => ds.requestHubStatus('https://hub.example/fail', 'tok_123'), /令牌无效/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('插件侧栏设备卡片：加载展示三行，失败降级，手动刷新重新请求', async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  let fail = false;
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url);
    calls.push({ url: u, init });
    if (u.includes('/api/v1/status')) {
      if (fail) return { ok: false, status: 503, json: async () => ({ error: { message: 'down' } }) };
      return {
        ok: true,
        status: 200,
        json: async () => ({
          server: { status: 'online', api_version: '0.2.0' },
          devices: [
            { id: 'd1', name: 'Windows Desktop', source: 'desktop', category: 'computer', activity: 'online', online: true, last_seen_at: new Date().toISOString(), is_current: true },
            { id: 'd2', name: 'Redmi', source: 'android', category: 'phone', activity: 'offline', online: false, last_seen_at: '2026-12-18T01:00:00+08:00' },
          ],
        }),
      };
    }
    return { ok: true, status: 200, json: async () => ({ ok: true, items: [], devices: [] }) };
  };
  let env = null;
  try {
    env = await openPlugin({
      pluginData: {
        hubUrl: 'https://hub.example/pfc',
        hubToken: 'pfc_test_token',
        hubAutoSync: false,
      },
    });
    await flush();
    const box = env.dom.window.document.querySelector('.pfc-sidebar [data-role="device-status"]');
    assert.ok(box, '侧栏应显示设备在线卡片');
    const rows = () => [...box.querySelectorAll('.pfc-device-status__row')].map((r) => `${r.dataset.device}:${r.querySelector('.pfc-device-status__state')?.textContent}`);
    assert.deepEqual(rows(), ['server:在线', 'computer:在线', 'phone:离线']);
    assert.match(box.textContent, /设备在线/);
    assert.ok(calls.some((c) => c.url.endsWith('/api/v1/status')));

    const before = calls.filter((c) => c.url.endsWith('/api/v1/status')).length;
    fail = true;
    click(box.querySelector('.pfc-device-status__refresh'), env.win);
    await flush();
    const after = calls.filter((c) => c.url.endsWith('/api/v1/status')).length;
    assert.ok(after > before, '点击刷新应再次请求 /api/v1/status');
    assert.deepEqual(rows(), ['server:离线', 'computer:未知', 'phone:未知']);
  } finally {
    if (env) await env.cleanup();
    globalThis.fetch = originalFetch;
  }
});