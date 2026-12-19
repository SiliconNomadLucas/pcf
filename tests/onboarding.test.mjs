// 零基础上手：连接自检、一次性配对码生成、时间轴引导卡与侧栏设备卡入口。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { click, flush, openPlugin, setInputValue } from './helpers/plugin-harness.mjs';
import { loadTsModule } from './helpers/load-ts.mjs';

const onboarding = loadTsModule('src/core/hub-onboarding.ts');

const ok = (body, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => body });
const fail = (message, status = 401) => ({ ok: false, status, json: async () => ({ error: { message } }) });

function openSettings(env) {
  const tab = env.plugin._settingTabs[0];
  assert.ok(tab, '插件应注册设置页 PfcSettingTab');
  tab.display();
  const root = tab.containerEl.querySelector('.pfc-settings');
  assert.ok(root, 'display 应渲染设置页');
  return { tab, root };
}

test('Hub 连接自检核心：输入校验、身份摘要、超时与错误透传、配对码解析', async () => {
  await assert.rejects(() => onboarding.testHubConnection('', 'tok'), /请先填写 Hub 地址/);
  await assert.rejects(() => onboarding.testHubConnection('https://hub.test', '   '), /请先填写设备 Token/);

  const calls = [];
  const fetchFn = async (url, init = {}) => {
    calls.push({ url, method: init.method || 'GET', headers: init.headers || {}, body: init.body });
    if (url === 'https://hub.test/api/v1/auth/me') {
      return ok({ auth: { role: 'device', device_id: 'dev_obs', device_name: 'Lucas 的 Obsidian', source: 'obsidian' } });
    }
    if (url === 'https://hub.test/api/v1/pair/codes') {
      return ok({ code: '482913', expires_at: '2026-12-19T10:10:00+08:00' });
    }
    if (url === 'https://hub.test/denied') {
      return fail('令牌无权执行该操作', 403);
    }
    return ok({});
  };

  const info = await onboarding.testHubConnection('https://hub.test/', ' pfc_dev_secret ', fetchFn);
  assert.equal(info.hubUrl, 'https://hub.test');
  assert.equal(info.role, 'device');
  assert.equal(info.deviceName, 'Lucas 的 Obsidian');
  assert.equal(calls[0].headers.Authorization, 'Bearer pfc_dev_secret');
  const summary = onboarding.describeHubConnection(info);
  assert.match(summary, /连接成功 · 设备「Lucas 的 Obsidian」/);
  assert.match(summary, /可生成配对码/);
  assert.equal(summary.includes('pfc_dev_secret'), false, '摘要不得包含令牌');

  assert.match(onboarding.describeHubConnection({ hubUrl: 'x', role: 'admin', deviceId: '', deviceName: '', source: '' }), /管理员令牌/);
  assert.match(onboarding.describeHubConnection({ hubUrl: 'x', role: 'device', deviceId: '', deviceName: '', source: 'phone' }), /仅可查看\/上报/);
  assert.match(onboarding.describeHubConnection({ hubUrl: 'x', role: 'agent', deviceId: '', deviceName: '', source: '' }), /外部 Agent/);
  assert.throws(() => onboarding.parseHubConnectionInfo('https://hub.test', {}), /缺少认证信息/);
  assert.throws(() => onboarding.parseHubConnectionInfo('https://hub.test', { auth: { role: '  ' } }), /缺少认证信息/);

  const code = await onboarding.createPairingCode('https://hub.test/', 'obs_token', fetchFn);
  assert.deepEqual(code, { code: '482913', expiresAt: '2026-12-19T10:10:00+08:00' });
  assert.equal(calls[1].url, 'https://hub.test/api/v1/pair/codes');
  assert.equal(calls[1].method, 'POST');
  assert.equal(calls[1].headers['Content-Type'], 'application/json');
  assert.equal(calls[1].headers.Authorization, 'Bearer obs_token');
  assert.equal(calls[1].body, '{}');
  assert.throws(() => onboarding.parsePairCodeResponse({ code: '12345', expires_at: 'x' }), /6 位数字/);
  assert.throws(() => onboarding.parsePairCodeResponse({ code: '123456' }), /缺少配对码有效期/);

  await assert.rejects(
    () => onboarding.createPairingCode('https://hub.test', 'tok', async () => fail('仅管理员或 Obsidian 主人设备可生成配对码', 403)),
    /仅管理员或 Obsidian 主人设备可生成配对码/,
  );
  const abortErr = new Error('aborted');
  abortErr.name = 'AbortError';
  await assert.rejects(
    () => onboarding.testHubConnection('https://hub.test', 'tok', async () => { throw abortErr; }),
    /连接 Hub 超时/,
  );
  assert.equal(onboarding.formatPairCodeExpiry('not-a-date'), 'not-a-date');
  assert.match(onboarding.formatPairCodeExpiry('2026-12-19T10:10:00+08:00'), /^\d{2}:\d{2}$/);
});

test('设置页首次连接：保存输入、测试连接、生成 6 位配对码并显示错误', async () => {
  const env = await openPlugin();
  const originalFetch = globalThis.fetch;
  let mode = 'ok';
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method || 'GET', headers: init.headers || {}, body: init.body });
    if (String(url).endsWith('/api/v1/auth/me')) {
      if (mode === 'fail') return fail('Token 无效或已撤销', 401);
      return ok({ auth: { role: 'device', device_id: 'dev_obs', device_name: 'Lucas 的 Obsidian', source: 'obsidian' } });
    }
    if (String(url).endsWith('/api/v1/pair/codes') && init.method === 'POST') {
      return ok({ code: '482913', expires_at: new Date(Date.now() + 600000).toISOString() });
    }
    return ok({});
  };
  try {
    const { root, win, app } = env;
    const { root: settingsRoot } = openSettings(env);
    assert.ok(settingsRoot.querySelector('[data-role="hub-onboarding-steps"]'), 'Hub 分区应有第一次连接说明');
    assert.match(settingsRoot.querySelector('[data-role="hub-onboarding-steps"]').textContent, /测试连接/);
    assert.match(settingsRoot.querySelector('[data-role="hub-onboarding-steps"]').textContent, /生成配对码/);
    click(settingsRoot.querySelector('[data-role="settings-tab-data"]'), win);
    await flush(2);
    setInputValue(settingsRoot.querySelector('[data-setting="hubUrl"]'), 'https://hub.test/', win, 'change');
    await flush(10);
    setInputValue(settingsRoot.querySelector('[data-setting="hubToken"]'), 'pfc_obs_token', win, 'change');
    await flush(10);
    assert.equal(app._pluginData.hubUrl, 'https://hub.test');
    assert.equal(app._pluginData.hubToken, 'pfc_obs_token');

    const testBtn = settingsRoot.querySelector('[data-action="hub-test-connection"]');
    const pairBtn = settingsRoot.querySelector('[data-action="hub-create-pair-code"]');
    assert.ok(testBtn && pairBtn, '应有测试连接与生成配对码按钮');
    click(testBtn, win);
    await flush(6);
    const okResult = settingsRoot.querySelector('[data-role="hub-test-result"]');
    assert.ok(okResult, '应显示测试连接结果');
    assert.match(okResult.textContent, /连接成功 · 设备「Lucas 的 Obsidian」/);
    assert.match(okResult.textContent, /可生成配对码/);
    assert.equal(okResult.classList.contains('is-ok'), true);
    assert.equal(calls[0].url, 'https://hub.test/api/v1/auth/me');
    assert.equal(calls[0].headers.Authorization, 'Bearer pfc_obs_token');

    click(pairBtn, win);
    await flush(6);
    assert.equal(settingsRoot.querySelector('[data-role="hub-pair-code"]').textContent, '482913');
    assert.match(settingsRoot.querySelector('[data-role="hub-pair-result"]').textContent, /一次性配对码/);
    assert.match(settingsRoot.querySelector('[data-role="hub-pair-result"]').textContent, /有效期至 \d{2}:\d{2}/);
    assert.match(settingsRoot.querySelector('[data-role="hub-pair-result"]').textContent, /Windows/);
    const pairCall = calls.find((c) => c.url.endsWith('/api/v1/pair/codes'));
    assert.equal(pairCall.method, 'POST');
    assert.equal(pairCall.headers.Authorization, 'Bearer pfc_obs_token');

    mode = 'fail';
    click(testBtn, win);
    await flush(6);
    const failResult = settingsRoot.querySelector('[data-role="hub-test-result"]');
    assert.match(failResult.textContent, /连接失败：Token 无效或已撤销/);
    assert.equal(failResult.classList.contains('is-error'), true);
  } finally {
    globalThis.fetch = originalFetch;
    await env.cleanup();
  }
});

test('零配置首次使用：时间轴显示 3 步引导而非报错空仪表盘，可跳设置/返回待办；侧栏设备卡有连接入口', async () => {
  const env = await openPlugin();
  const originalFetch = globalThis.fetch;
  let networkCalls = 0;
  globalThis.fetch = async () => {
    networkCalls += 1;
    throw new Error('未配置 Hub 不应发起网络请求');
  };
  try {
    const { root, win, plugin, view } = env;
    let openedSettings = 0;
    plugin.services.openPluginSettings = () => {
      openedSettings += 1;
    };
    await flush(4);
    const cta = root.querySelector('.pfc-device-status__cta');
    assert.ok(cta, '侧栏设备在线卡在未配置时应提供「连接 Hub」按钮');
    assert.equal(cta.textContent, '连接 Hub');
    assert.match(root.querySelector('.pfc-device-status__hint').textContent, /只用本地待办可忽略/);
    click(cta, win);
    await flush(2);
    assert.equal(openedSettings, 1, '设备卡按钮应打开插件设置');

    click(root.querySelector('[data-action="open-timeline"]'), win);
    await flush(8);
    const tlRoot = root.querySelector('.pfc-timeline-view');
    assert.ok(tlRoot, '时间轴应嵌在当前标签页主界面内');
    assert.equal(tlRoot.classList.contains('is-onboarding'), true, '未配置 Hub 且无归档时显示引导态');
    const card = tlRoot.querySelector('[data-role="tl-onboard-card"]');
    assert.ok(card, '应显示引导卡');
    assert.match(card.textContent, /先连接 PFC Hub/);
    assert.match(card.textContent, /当前是本地模式/);
    assert.equal(card.querySelectorAll('.pfc-tl-onboard__step').length, 3);
    assert.match(card.textContent, /生成配对码/);
    const healthIcon = tlRoot.querySelector('[data-role="tl-health-icon"]');
    assert.ok(healthIcon, '右上角健康图标元素应存在');
    assert.equal(healthIcon.hidden, true, '未配置 Hub 时隐藏健康图标，不显示「检查中」');
    assert.equal(tlRoot.querySelector('[data-role="tl-banner"]').classList.contains('is-visible'), false, '不再显示红色报错条');
    assert.equal(tlRoot.querySelector('[data-role="tl-status"]').textContent, '未连接');
    assert.equal(networkCalls, 0, '引导态不应发起 Hub 请求');

    // 取消设备卡点击后的重绘影响：再次取得按钮并验证打开设置
    click(card.querySelector('[data-action="tl-open-hub-settings"]'), win);
    await flush(2);
    assert.equal(openedSettings, 2, '「打开 Hub 设置」应打开设置页');

    click(card.querySelector('[data-action="tl-open-todo"]'), win);
    await flush(6);
    assert.equal(root.querySelector('.pfc-timeline-view'), null, '「返回本地待办」应回到原标签页的任务主界面');
    assert.ok(root.querySelector('.pfc-toolbar'), '任务主界面重新显示');
    assert.equal(view.getViewType(), 'pfc-todo-view');
  } finally {
    globalThis.fetch = originalFetch;
    await env.cleanup();
  }
});