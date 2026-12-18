// 04 第 9 项：插件端重置云端数据（Hub /api/v1/admin/reset 客户端 + 设置页二次确认弹窗）。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { click, flush, openPlugin } from './helpers/plugin-harness.mjs';
import { loadTsModule } from './helpers/load-ts.mjs';

const ds = loadTsModule('src/core/data-source.ts');

function openSettings(env) {
  const tab = env.plugin._settingTabs[0];
  assert.ok(tab, '插件应注册设置页');
  tab.display();
  const root = tab.containerEl.querySelector('.pfc-settings');
  assert.ok(root, '设置页应渲染');
  return { tab, root };
}

const TODO_MD =
  '- [ ] 本地任务 %% pfc: {"pfc_id":"t1","project":null,"priority":null,"scheduled":null,"due":null,"tags":[],"created":"2026-12-01T00:00:00.000Z","completedAt":null,"parent":null} %%\n';

test('data-source.resetCloudData：POST /api/v1/admin/reset，带 Bearer 与 scope，错误透传', async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  try {
    globalThis.fetch = async (url, init = {}) => {
      calls.push({ url: String(url), init });
      if (String(url).includes('/fail')) {
        return { ok: false, status: 403, json: async () => ({ error: { message: '重置云端数据仅允许 admin 或 Obsidian 插件设备令牌' } }) };
      }
      return { ok: true, status: 200, json: async () => ({ ok: true, scope: JSON.parse(init.body).scope, removed: { events: 5, timeline_days: 2 } }) };
    };
    const res = await ds.resetCloudData('https://hub.example/pfc/', 'pfc_dev_tok', 'data');
    assert.equal(res.ok, true);
    assert.equal(res.removed.events, 5);
    assert.equal(calls[0].url, 'https://hub.example/pfc/api/v1/admin/reset');
    assert.equal(calls[0].init.method, 'POST');
    assert.equal(calls[0].init.headers.Authorization, 'Bearer pfc_dev_tok');
    assert.equal(calls[0].init.headers['Content-Type'], 'application/json');
    assert.deepEqual(JSON.parse(calls[0].init.body), { scope: 'data' });

    const full = await ds.resetCloudData('https://hub.example/pfc', 'pfc_dev_tok', 'full');
    assert.equal(full.scope, 'full');
    assert.deepEqual(JSON.parse(calls[1].init.body), { scope: 'full' });

    await assert.rejects(
      () => ds.resetCloudData('https://hub.example/fail', 'pfc_dev_tok', 'full'),
      /仅允许 admin 或 Obsidian 插件设备令牌/,
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('设置页「重置云端数据」：二次确认、默认只清云端数据、勾选彻底重置走 full、取消不清、失败提示', async () => {
  const env = await openPlugin({
    files: { 'PFC/Todo.md': TODO_MD, 'PFC/trace/20261218.md': '# 2026-12-18\n' },
    pluginData: {},
  });
  const calls = [];
  let failNext = false;
  const originalReset = env.plugin.resetCloudData.bind(env.plugin);
  try {
    env.plugin.resetCloudData = async (scope) => {
      calls.push(scope);
      if (failNext) throw new Error('重置云端数据仅允许 admin 或 Obsidian 插件设备令牌');
      return { scope, removed: { events: 3, timeline_days: 1, drafts: 0 } };
    };
    const { tab, root: initialRoot } = openSettings(env);
    assert.ok(initialRoot.querySelector('[data-action="reset-cloud-data"]'), '设置页有「重置云端数据」按钮');

    // 1) 点击打开确认弹窗：默认不勾选彻底重置
    click(initialRoot.querySelector('[data-action="reset-cloud-data"]'), env.win);
    await flush(2);
    let modal = tab.containerEl.querySelector('[data-role="settings-danger-confirm"]');
    assert.ok(modal, '弹出二次确认');
    assert.equal(modal.dataset.pending, 'reset-cloud');
    assert.match(modal.textContent, /重置云端数据/);
    assert.match(modal.textContent, /时间轴/);
    const cb = modal.querySelector('[data-role="cloud-reset-full"]');
    assert.ok(cb, '弹窗有「彻底重置」复选框');
    assert.equal(cb.checked, false, '默认不勾选彻底重置');
    assert.match(modal.textContent, /彻底重置/);

    // 2) 取消：不调用 Hub
    click(modal.querySelector('[data-action="danger-cancel"]'), env.win);
    await flush(2);
    assert.equal(tab.containerEl.querySelector('[data-role="settings-danger-confirm"]'), null);
    assert.equal(calls.length, 0, '取消不调用 Hub');

    // 3) 默认确认（scope=data）
    let settingsRoot = tab.containerEl.querySelector('.pfc-settings');
    click(settingsRoot.querySelector('[data-action="reset-cloud-data"]'), env.win);
    await flush(2);
    modal = tab.containerEl.querySelector('[data-role="settings-danger-confirm"]');
    click(modal.querySelector('[data-action="danger-confirm"]'), env.win);
    await flush(8);
    assert.deepEqual(calls, ['data']);
    settingsRoot = tab.containerEl.querySelector('.pfc-settings');
    assert.match(settingsRoot.textContent, /云端数据已重置（事件 3 · 时间轴 1 天）/);
    assert.equal(tab.containerEl.querySelector('[data-role="settings-danger-confirm"]'), null, '确认后弹窗关闭');
    assert.equal(env.app._files.get('PFC/Todo.md').includes('本地任务'), true, '本机 Markdown 任务未被改动');
    assert.equal(env.app._files.has('PFC/trace/20261218.md'), true, '本机 trace 归档未被改动');

    // 4) 勾选彻底重置 → scope=full
    click(settingsRoot.querySelector('[data-action="reset-cloud-data"]'), env.win);
    await flush(2);
    modal = tab.containerEl.querySelector('[data-role="settings-danger-confirm"]');
    const cb2 = modal.querySelector('[data-role="cloud-reset-full"]');
    cb2.checked = true;
    cb2.dispatchEvent(new env.win.Event('change', { bubbles: true }));
    await flush(1);
    modal = tab.containerEl.querySelector('[data-role="settings-danger-confirm"]');
    assert.ok(modal, '勾选后弹窗仍保持打开');
    click(modal.querySelector('[data-action="danger-confirm"]'), env.win);
    await flush(8);
    assert.deepEqual(calls, ['data', 'full']);
    settingsRoot = tab.containerEl.querySelector('.pfc-settings');
    assert.match(settingsRoot.textContent, /云端数据已彻底重置（事件 3 · 时间轴 1 天）/);
    assert.match(settingsRoot.textContent, /小米健康需重新扫码/);

    // 5) 失败提示
    failNext = true;
    click(settingsRoot.querySelector('[data-action="reset-cloud-data"]'), env.win);
    await flush(2);
    modal = tab.containerEl.querySelector('[data-role="settings-danger-confirm"]');
    click(modal.querySelector('[data-action="danger-confirm"]'), env.win);
    await flush(8);
    assert.deepEqual(calls, ['data', 'full', 'data']);
    settingsRoot = tab.containerEl.querySelector('.pfc-settings');
    assert.match(settingsRoot.textContent, /操作失败：重置云端数据仅允许 admin 或 Obsidian 插件设备令牌/);
    assert.equal(tab.containerEl.querySelector('[data-role="settings-danger-confirm"]'), null, '失败后弹窗关闭');
  } finally {
    env.plugin.resetCloudData = originalReset;
    await env.cleanup();
  }
});

test('插件 resetCloudData：未配置 Hub 给出明确错误；配置后用设备令牌调用 /api/v1/admin/reset', async () => {
  const originalFetch = globalThis.fetch;
  const noHub = await openPlugin({ files: { 'PFC/Todo.md': '' }, pluginData: { hubUrl: '', hubToken: '' } });
  try {
    await assert.rejects(() => noHub.plugin.resetCloudData('data'), /请先在「行程时间轴（PFC Hub）」填写 Hub 地址与设备 Token/);
  } finally {
    await noHub.cleanup();
  }
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    return { ok: true, status: 200, json: async () => ({ ok: true, scope: 'data', removed: { events: 2, timeline_days: 1 } }) };
  };
  const env = await openPlugin({
    files: { 'PFC/Todo.md': '' },
    pluginData: { hubUrl: 'https://hub.example/pfc', hubToken: 'pfc_dev_abc', hubAutoSync: false },
  });
  try {
    const res = await env.plugin.resetCloudData('data');
    assert.equal(res.scope, 'data');
    assert.equal(res.removed.events, 2);
    const call = calls.find((c) => c.url.includes('/api/v1/admin/reset'));
    assert.ok(call, '应调用 /api/v1/admin/reset');
    assert.equal(call.url, 'https://hub.example/pfc/api/v1/admin/reset');
    assert.equal(call.init.method, 'POST');
    assert.equal(call.init.headers.Authorization, 'Bearer pfc_dev_abc');
    assert.deepEqual(JSON.parse(call.init.body), { scope: 'data' });
  } finally {
    globalThis.fetch = originalFetch;
    await env.cleanup();
  }
});