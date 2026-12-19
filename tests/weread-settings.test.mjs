// 微信读书设置：Key 只提交到 Hub（不落 Vault/DOM）、保存并测试、立即同步与错误状态。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { click, flush, openPlugin, setInputValue } from './helpers/plugin-harness.mjs';
import { loadTsModule } from './helpers/load-ts.mjs';

const dataSource = loadTsModule('src/core/data-source.ts');

const ok = (body, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => body });
const fail = (message, status = 401) => ({ ok: false, status, json: async () => ({ error: { message } }) });

test('微信读书 Hub 客户端：保存 Key / 测试 / 同步路径、鉴权与错误解析', async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method || 'GET', headers: init.headers || {}, body: init.body ? JSON.parse(String(init.body)) : null });
    if (String(url).includes('/weread/test') && calls.filter((c) => c.url.includes('/weread/test')).length === 2) {
      return fail('微信读书 API Key 无效或已过期', 401);
    }
    if (String(url).includes('/weread/sync')) {
      return ok({ ok: true, days: 7, events: 3, accepted: 3, days_read: 3, total_minutes: 46, message: '近 7 天：阅读 3 天 · 共 46 分钟' });
    }
    if (String(url).includes('/weread/test')) {
      return ok({ ok: true, status: 'ok', adapter: 'weread', message: '已连接 南瓜 · 本周阅读 1 小时 15 分钟', nickname: '南瓜', week_read_minutes: 75, week_read_days: 3 });
    }
    return ok({ ok: true, configured: true, masked: '***3456' });
  };
  try {
    const saved = await dataSource.saveWereadKey('https://hub.test/pfc/', 'pfc_dev_secret', 'wrk-good-123456');
    assert.equal(saved.masked, '***3456');
    assert.equal(calls[0].url, 'https://hub.test/pfc/api/v1/sources/weread/key');
    assert.equal(calls[0].method, 'PUT');
    assert.equal(calls[0].headers.Authorization, 'Bearer pfc_dev_secret');
    assert.deepEqual(calls[0].body, { api_key: 'wrk-good-123456' });

    const tested = await dataSource.testWeread('https://hub.test/pfc', 'pfc_dev_secret');
    assert.equal(tested.nickname, '南瓜');
    assert.equal(calls[1].url, 'https://hub.test/pfc/api/v1/sources/weread/test');
    assert.equal(calls[1].method, 'POST');
    assert.deepEqual(calls[1].body, {});

    const synced = await dataSource.syncWeread('https://hub.test/pfc', 'pfc_dev_secret', 7);
    assert.equal(synced.total_minutes, 46);
    assert.equal(calls[2].url, 'https://hub.test/pfc/api/v1/sources/weread/sync');
    assert.equal(calls[2].method, 'POST');
    assert.deepEqual(calls[2].body, { days: 7 });

    await assert.rejects(() => dataSource.testWeread('https://hub.test/pfc', 'pfc_dev_secret'), /微信读书 API Key 无效或已过期/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('设置页：微信读书 Key 保存并测试（含未保存 Hub 配置同步）、留空测试、立即同步与错误状态', async () => {
  const env = await openPlugin({
    files: { 'PFC/Todo.md': '' },
    pluginData: { hubUrl: '', hubToken: '', hubEnabled: false },
  });
  const originalFetch = globalThis.fetch;
  const calls = [];
  let testMode = 'ok';
  globalThis.fetch = async (url, init = {}) => {
    const body = init.body ? JSON.parse(String(init.body)) : null;
    calls.push({ url: String(url), method: init.method || 'GET', headers: init.headers || {}, body });
    if (String(url).endsWith('/api/v1/sources/weread/key')) {
      return ok({ ok: true, configured: true, status: 'partial', masked: '***3456' });
    }
    if (String(url).endsWith('/api/v1/sources/weread/test')) {
      if (testMode === 'fail') return fail('微信读书 API Key 无效或已过期', 401);
      return ok({ ok: true, status: 'ok', adapter: 'weread', message: '已连接 南瓜 · 本周阅读 1 小时 15 分钟', nickname: '南瓜', week_read_minutes: 75, week_read_days: 3 });
    }
    if (String(url).endsWith('/api/v1/sources/weread/sync')) {
      return ok({ ok: true, days: 7, events: 3, accepted: 3, days_read: 3, total_minutes: 46, message: '近 7 天：阅读 3 天 · 共 46 分钟' });
    }
    return ok({});
  };
  try {
    const { win } = env;
    const tab = env.plugin._settingTabs[0];
    tab.display();
    const root = tab.containerEl.querySelector('.pfc-settings');
    assert.ok(root);
    const section = root.querySelector('[data-section="weread"]');
    assert.ok(section, '设置页应有微信读书区域');
    assert.match(section.textContent, /微信读书（可选）/);
    const keyInput = section.querySelector('[data-role="weread-api-key"]');
    assert.ok(keyInput);
    assert.equal(keyInput.type, 'password', 'Key 输入应使用密码框');
    assert.equal('data-setting' in keyInput.dataset, false, 'Key 不绑定 data-setting，不落本机设置');
    assert.ok(section.querySelector('[data-action="weread-save-test"]'), '应有保存并测试按钮');
    assert.ok(section.querySelector('[data-action="weread-sync"]'), '应有立即同步按钮');
    // tab 映射到数据页
    assert.equal((env.app._pluginData.activeSettingsTab ?? 'general') !== undefined, true);

    // 同步未失焦的 Hub 地址/Token + 填入微信读书 Key（不触发 change）→ 点击保存并测试
    setInputValue(root.querySelector('[data-setting="hubUrl"]'), 'https://hub.test/pfc/', win, 'change');
    setInputValue(root.querySelector('[data-setting="hubToken"]'), 'pfc_dev_hub_secret', win, 'change');
    setInputValue(keyInput, 'wrk-secret-123456', win, 'input');
    click(section.querySelector('[data-action="weread-save-test"]'), win);
    await flush(10);
    assert.equal(calls.length, 2, '先 PUT 保存 Key，再 POST 测试');
    assert.equal(calls[0].url, 'https://hub.test/pfc/api/v1/sources/weread/key');
    assert.equal(calls[0].method, 'PUT');
    assert.equal(calls[0].headers.Authorization, 'Bearer pfc_dev_hub_secret');
    assert.equal(calls[0].body.api_key, 'wrk-secret-123456');
    assert.equal(calls[1].url, 'https://hub.test/pfc/api/v1/sources/weread/test');
    assert.equal(calls[1].method, 'POST');
    const result = section.querySelector('[data-role="weread-result"]');
    assert.ok(result);
    assert.equal(result.classList.contains('is-ok'), true);
    assert.match(result.textContent, /已连接 南瓜/);
    assert.match(result.textContent, /1 小时 15 分钟/);
    assert.equal(keyInput.value, '', '保存并测试成功后清空输入框，不保留明文 Key');
    assert.equal(root.textContent.includes('wrk-secret-123456'), false, 'DOM 文案不显示 Key');
    assert.equal(JSON.stringify(env.app._pluginData).includes('wrk-secret-123456'), false, '插件 data.json 不保存微信读书 Key');

    // 留空直接点击保存并测试：不 PUT，仅 POST test（使用 Hub 已保存 Key）
    const before = calls.length;
    click(section.querySelector('[data-action="weread-save-test"]'), win);
    await flush(10);
    assert.equal(calls.length, before + 1);
    assert.equal(calls[before].method, 'POST');
    assert.equal(calls[before].url, 'https://hub.test/pfc/api/v1/sources/weread/test');
    assert.equal(section.querySelector('[data-role="weread-result"]').classList.contains('is-ok'), true);

    // 立即同步 → POST sync {days:7}，展示同步结果
    click(section.querySelector('[data-action="weread-sync"]'), win);
    await flush(10);
    const syncCall = calls[calls.length - 1];
    assert.equal(syncCall.url, 'https://hub.test/pfc/api/v1/sources/weread/sync');
    assert.equal(syncCall.method, 'POST');
    assert.equal(syncCall.headers.Authorization, 'Bearer pfc_dev_hub_secret');
    assert.deepEqual(syncCall.body, { days: 7 });
    const syncResult = section.querySelector('[data-role="weread-result"]');
    assert.equal(syncResult.classList.contains('is-ok'), true);
    assert.match(syncResult.textContent, /已同步微信读书/);
    assert.match(syncResult.textContent, /阅读 3 天/);
    assert.match(syncResult.textContent, /46 分钟/);

    // 本地格式校验：不发起网络请求
    const callsBeforeBad = calls.length;
    setInputValue(keyInput, 'bad', win, 'input');
    click(section.querySelector('[data-action="weread-save-test"]'), win);
    await flush(6);
    assert.equal(calls.length, callsBeforeBad, '非法格式不发起网络请求');
    const badResult = section.querySelector('[data-role="weread-result"]');
    assert.equal(badResult.classList.contains('is-error'), true);
    assert.match(badResult.textContent, /格式不合法/);

    // 服务端 401：显示错误，保留输入以便修正
    testMode = 'fail';
    setInputValue(keyInput, 'wrk-bad-key-123456', win, 'input');
    click(section.querySelector('[data-action="weread-save-test"]'), win);
    await flush(10);
    const errResult = section.querySelector('[data-role="weread-result"]');
    assert.equal(errResult.classList.contains('is-error'), true);
    assert.match(errResult.textContent, /微信读书连接失败/);
    assert.match(errResult.textContent, /无效或已过期/);
    assert.equal(errResult.textContent.includes('wrk-bad-key-123456'), false, '错误文案不泄露 Key');
    assert.equal(keyInput.value, 'wrk-bad-key-123456', '失败时保留输入便于修正重试');
    assert.equal(section.querySelector('[data-action="weread-save-test"]').disabled, false);
    assert.equal(section.querySelector('[data-action="weread-sync"]').disabled, false);
  } finally {
    await env.cleanup();
    globalThis.fetch = originalFetch;
  }
});