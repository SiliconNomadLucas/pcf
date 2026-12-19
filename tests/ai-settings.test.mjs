// 按需 AI 设置：获取模型列表、模型选择/自定义回退、推理强度持久化与请求透传。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { click, flush, openPlugin, setInputValue } from './helpers/plugin-harness.mjs';
import { loadTsModule } from './helpers/load-ts.mjs';

const ai = loadTsModule('src/core/ai.ts');
const profileAi = loadTsModule('src/core/profile-ai.ts');
const settingsModule = loadTsModule('src/core/settings.ts');

const ok = (body, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => body });
const fail = (message, status = 401) => ({ ok: false, status, json: async () => ({ error: { message } }) });

function sampleTimeline(date = '2026-12-19') {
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
      last_place: '深圳·家',
      stay_minutes: 420,
      trip_minutes: 0,
      voice_count: 0,
      voice_minutes: 0,
      pc_minutes: 120,
      phone_minutes: 30,
      sources: { health: 'ok', location: 'ok', usage: 'ok', voice: 'ok' },
    },
    items: [],
    gaps: [],
  };
}

test('AI 模型列表核心：端点解析、响应兼容、错误/超时与鉴权头（不泄露 Key）', async () => {
  assert.equal(ai.resolveModelsEndpoint('https://api.deepseek.com'), 'https://api.deepseek.com/models');
  assert.equal(ai.resolveModelsEndpoint('https://api.deepseek.com/'), 'https://api.deepseek.com/models');
  assert.equal(ai.resolveModelsEndpoint('https://api.openai.com/v1'), 'https://api.openai.com/v1/models');
  assert.equal(ai.resolveModelsEndpoint('https://api.openai.com/v1/models'), 'https://api.openai.com/v1/models');
  assert.equal(
    ai.resolveModelsEndpoint('https://api.deepseek.com/v1/chat/completions'),
    'https://api.deepseek.com/v1/models',
  );
  assert.throws(() => ai.resolveModelsEndpoint('   '), /未配置 AI 接口地址/);

  assert.deepEqual(
    ai.parseModelList({ object: 'list', data: [{ id: 'deepseek-flash' }, { id: 'deepseek-v4-pro' }, { id: 'deepseek-flash' }] }),
    ['deepseek-flash', 'deepseek-v4-pro'],
  );
  assert.deepEqual(ai.parseModelList({ models: [{ name: 'qwen3' }, { model: 'llama3' }] }), ['qwen3', 'llama3']);
  assert.deepEqual(ai.parseModelList(['gpt-4o-mini', ' gpt-4o ', '', 'gpt-4o-mini']), ['gpt-4o-mini', 'gpt-4o']);
  assert.deepEqual(ai.parseModelList({}), []);
  assert.deepEqual(ai.parseModelList(null), []);

  assert.deepEqual(ai.aiReasoningPayload(undefined), {});
  assert.deepEqual(ai.aiReasoningPayload('default'), {});
  assert.deepEqual(ai.aiReasoningPayload('unknown'), {});
  assert.deepEqual(ai.aiReasoningPayload('none'), { reasoning_effort: 'none' });
  assert.deepEqual(ai.aiReasoningPayload('low'), { reasoning_effort: 'low' });
  assert.deepEqual(ai.aiReasoningPayload('high'), { reasoning_effort: 'high' });
  assert.deepEqual(ai.aiReasoningPayload('max'), { reasoning_effort: 'max' });

  const calls = [];
  const fetchFn = async (url, init = {}) => {
    calls.push({ url, init });
    return ok({ object: 'list', data: [{ id: 'deepseek-v4-pro' }, { id: 'deepseek-flash' }, { id: 'deepseek-flash' }] });
  };
  const models = await ai.fetchAiModels({ baseUrl: 'https://api.deepseek.com/', apiKey: ' sk-test-secret ', fetchFn });
  assert.deepEqual(models, ['deepseek-v4-pro', 'deepseek-flash']);
  assert.equal(calls[0].url, 'https://api.deepseek.com/models');
  assert.equal(calls[0].init.method, 'GET');
  assert.equal(calls[0].init.headers.Authorization, 'Bearer sk-test-secret');
  assert.equal(calls[0].init.headers.Accept, 'application/json');
  assert.equal(JSON.stringify(calls[0]).includes('sk-test-secret'), true, '仅用于请求头');

  await assert.rejects(() => ai.fetchAiModels({ baseUrl: '' }), /未配置 AI 接口地址/);
  await assert.rejects(() => ai.fetchAiModels({ baseUrl: 'ftp://bad' }), /http:\/\/ 或 https:\/\//);
  await assert.rejects(
    () => ai.fetchAiModels({ baseUrl: 'https://api.deepseek.com', apiKey: 'bad', fetchFn: async () => fail('Authentication Fails', 401) }),
    /Authentication Fails/,
  );
  await assert.rejects(
    () => ai.fetchAiModels({
      baseUrl: 'https://api.deepseek.com',
      apiKey: 'bad',
      fetchFn: async () => ({ ok: false, status: 401, json: async () => ({ error: '无效的 API Key' }) }),
    }),
    /无效的 API Key/,
  );
  await assert.rejects(
    () => ai.fetchAiModels({ baseUrl: 'https://api.deepseek.com', fetchFn: async () => fail('', 502) }),
    /获取模型列表失败（HTTP 502）/,
  );
  await assert.rejects(
    () => ai.fetchAiModels({ baseUrl: 'https://api.deepseek.com', fetchFn: async () => ok({ data: [] }) }),
    /接口未返回可用模型/,
  );
  const abortErr = new Error('aborted');
  abortErr.name = 'AbortError';
  await assert.rejects(
    () => ai.fetchAiModels({ baseUrl: 'https://api.deepseek.com', fetchFn: async () => { throw abortErr; } }),
    /获取模型列表超时/,
  );
});

test('推理强度透传：聊天提案与画像草案请求体仅在非默认时附加 reasoning_effort', async () => {
  const originalFetch = globalThis.fetch;
  const sent = [];
  globalThis.fetch = async (url, init = {}) => {
    sent.push({ url: String(url), body: JSON.parse(String(init.body || '{}')) });
    if (String(url).endsWith('/chat/completions')) {
      const system = String(JSON.parse(String(init.body || '{}')).messages?.[0]?.content || '');
      return ok({
        choices: [{ message: { content: system.includes('画像') || system.includes('关于我') ? '{"updates":[]}' : '{"proposals":[]}' } }],
      });
    }
    return ok({});
  };
  try {
    await ai.requestAiProposals({
      baseUrl: 'https://api.deepseek.com',
      apiKey: 'sk-test',
      model: 'deepseek-flash',
      kind: 'brief',
      timeline: sampleTimeline(),
      tasks: [],
      reasoningEffort: 'low',
    });
    await ai.requestAiProposals({
      baseUrl: 'https://api.deepseek.com',
      apiKey: 'sk-test',
      model: 'deepseek-flash',
      kind: 'brief',
      timeline: sampleTimeline(),
      tasks: [],
      reasoningEffort: 'default',
    });
    assert.equal(sent[0].body.reasoning_effort, 'low');
    assert.equal('reasoning_effort' in sent[1].body, false, '默认不发送 reasoning_effort');
    assert.equal(sent[0].body.model, 'deepseek-flash');

    const digest = { digest: '测试知识库摘要', included: [], skippedFiles: [], totalChars: 0, truncated: false, sourceLabel: '测试' };
    await profileAi.requestProfileAiUpdates({
      baseUrl: 'https://api.deepseek.com',
      apiKey: 'sk-test',
      model: 'deepseek-v4-pro',
      digest,
      docs: [],
      today: '2026-12-19',
      reasoningEffort: 'none',
    });
    assert.equal(sent[2].body.reasoning_effort, 'none');
    assert.equal(sent[2].body.model, 'deepseek-v4-pro');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('发送 hi 测试核心：用所选模型与推理强度发送最小聊天请求，默认不传 reasoning_effort', async () => {
  const calls = [];
  const fetchFn = async (url, init = {}) => {
    const body = JSON.parse(String(init.body || '{}'));
    calls.push({ url: String(url), headers: init.headers || {}, body });
    if (body.model === 'bad') return fail('模型不存在', 404);
    if (body.model === 'empty') return ok({ choices: [{ message: { content: '  ' } }] });
    return ok({ choices: [{ message: { content: '  你好！有什么可以帮你？  ' } }] });
  };
  const res = await ai.testAiModel({
    baseUrl: 'https://api.deepseek.com/v1',
    apiKey: 'sk-hi-secret',
    model: 'deepseek-flash',
    reasoningEffort: 'low',
    fetchFn,
    now: (() => { let t = 1000; return () => (t += 120); })(),
  });
  assert.equal(calls[0].url, 'https://api.deepseek.com/v1/chat/completions');
  assert.equal(calls[0].headers.Authorization, 'Bearer sk-hi-secret');
  assert.equal(calls[0].body.model, 'deepseek-flash');
  assert.deepEqual(calls[0].body.messages, [{ role: 'user', content: 'hi' }]);
  assert.equal(calls[0].body.reasoning_effort, 'low');
  assert.equal(calls[0].body.stream, false);
  assert.equal(res.ok, true);
  assert.equal(res.reply, '你好！有什么可以帮你？');
  assert.equal(res.model, 'deepseek-flash');
  assert.equal(res.reasoningEffort, 'low');
  assert.equal(res.latencyMs, 120);

  await ai.testAiModel({
    baseUrl: 'https://api.deepseek.com',
    model: 'deepseek-v4-pro',
    reasoningEffort: 'default',
    fetchFn,
  });
  assert.equal(calls[1].url, 'https://api.deepseek.com/chat/completions');
  assert.equal('reasoning_effort' in calls[1].body, false, '默认推理强度不发送参数');
  assert.equal('Authorization' in calls[1].headers, false, '无 Key 时不发送空 Bearer');

  await assert.rejects(() => ai.testAiModel({ baseUrl: 'https://api.deepseek.com', model: '  ', fetchFn }), /请先选择或填写模型/);
  await assert.rejects(() => ai.testAiModel({ baseUrl: 'https://api.deepseek.com', model: 'bad', fetchFn }), /模型不存在/);
  await assert.rejects(() => ai.testAiModel({ baseUrl: 'https://api.deepseek.com', model: 'empty', fetchFn }), /返回内容为空/);
  const abortErr = new Error('aborted');
  abortErr.name = 'AbortError';
  await assert.rejects(
    () => ai.testAiModel({ baseUrl: 'https://api.deepseek.com', model: 'slow', fetchFn: async () => { throw abortErr; } }),
    /发送 hi 测试超时/,
  );
});

test('设置模型：快速/智能模型独立推理强度默认值与非法值回退；旧全局设置迁移', () => {
  assert.deepEqual(settingsModule.AI_REASONING_EFFORT_VALUES, ['default', 'none', 'low', 'high', 'max']);
  const defaults = settingsModule.normalizeSettings({});
  assert.equal(defaults.aiReasoningEffortFast, 'default');
  assert.equal(defaults.aiReasoningEffortSmart, 'default');
  assert.equal(defaults.aiReasoningEffort, 'default');
  assert.equal(defaults.aiModelFast, 'gpt-4o-mini');
  assert.equal(defaults.aiModelSmart, 'gpt-4o');

  const independent = settingsModule.normalizeSettings({ aiReasoningEffortFast: 'none', aiReasoningEffortSmart: 'max' });
  assert.equal(independent.aiReasoningEffortFast, 'none');
  assert.equal(independent.aiReasoningEffortSmart, 'max');
  assert.equal(settingsModule.normalizeSettings({ aiReasoningEffortFast: 'bogus', aiReasoningEffortSmart: 3 }).aiReasoningEffortFast, 'default');
  assert.equal(settingsModule.normalizeSettings({ aiReasoningEffortFast: 'bogus', aiReasoningEffortSmart: 3 }).aiReasoningEffortSmart, 'default');

  const migrated = settingsModule.normalizeSettings({ aiReasoningEffort: 'low' });
  assert.equal(migrated.aiReasoningEffortFast, 'low', '旧全局推理强度迁移到快速模型');
  assert.equal(migrated.aiReasoningEffortSmart, 'low', '旧全局推理强度迁移到智能模型');
  assert.equal(migrated.aiReasoningEffort, 'low');
  const partial = settingsModule.normalizeSettings({ aiReasoningEffort: 'low', aiReasoningEffortFast: 'none' });
  assert.equal(partial.aiReasoningEffortFast, 'none');
  assert.equal(partial.aiReasoningEffortSmart, 'low');
  assert.equal(settingsModule.normalizeSettings({ aiReasoningEffort: 'bogus' }).aiReasoningEffortFast, 'default');

  const legacy = settingsModule.normalizeSettings({ aiBaseUrl: 'https://api.deepseek.com/', aiModelFast: ' deepseek-flash ' });
  assert.equal(legacy.aiBaseUrl, 'https://api.deepseek.com');
  assert.equal(legacy.aiModelFast, 'deepseek-flash');
  assert.equal(legacy.aiReasoningEffortFast, 'default', '旧 data.json 未保存推理强度时回退默认');
  assert.equal(legacy.aiReasoningEffortSmart, 'default');
});

test('设置页：填写 URL/API Key 后获取模型列表、下拉选择/自定义模型并保存推理强度', async () => {
  const env = await openPlugin({
    files: { 'PFC/Todo.md': '' },
    pluginData: {
      aiEnabled: true,
      aiBaseUrl: 'http://ai.test/v1',
      aiApiKey: 'sk-old-secret',
      aiModelFast: 'fast-model',
      aiModelSmart: 'smart-model',
      aiReasoningEffort: 'default',
    },
  });
  const originalFetch = globalThis.fetch;
  let mode = 'ok';
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    const body = init.body ? JSON.parse(String(init.body)) : null;
    calls.push({ url: String(url), method: init.method || 'GET', headers: init.headers || {}, body });
    if (schemaFake(url) === 'models') {
      if (mode === 'fail') return fail('Invalid API key', 401);
      return ok({
        object: 'list',
        data: [{ id: 'deepseek-v4-pro' }, { id: 'deepseek-flash' }, { id: 'deepseek-flash' }, { id: 'deepseek-flash-thinking' }],
      });
    }
    if (schemaFake(url) === 'chat') {
      if (body?.model === 'smart-model' && mode === 'test-fail') return fail('上游繁忙', 503);
      return ok({ choices: [{ message: { content: `hi from ${body?.model}` } }] });
    }
    return ok({});
  };
  function schemaFake(url) {
    if (String(url).endsWith('/models')) return 'models';
    if (String(url).endsWith('/chat/completions')) return 'chat';
    return 'other';
  }
  try {
    const { root: winRoot, win } = env;
    const tab = env.plugin._settingTabs[0];
    tab.display();
    const root = tab.containerEl.querySelector('.pfc-settings');
    assert.ok(root, '设置页已渲染');

    const fetchBtn = root.querySelector('[data-action="ai-fetch-models"]');
    assert.ok(fetchBtn, '应有「获取模型列表」按钮');
    const status = root.querySelector('[data-role="ai-models-status"]');
    assert.ok(status, '应有模型获取状态区');
    const fastSelect = root.querySelector('[data-model-select="aiModelFast"]');
    const smartSelect = root.querySelector('[data-model-select="aiModelSmart"]');
    assert.ok(fastSelect && smartSelect, '快速/智能模型应为下拉选择');
    assert.equal(root.querySelector('[data-role="ai-model-custom"][data-setting="aiModelFast"]').hidden, true, '自定义输入默认隐藏');
    assert.equal(fastSelect.value, 'fast-model');
    assert.ok(Array.from(fastSelect.options).some((o) => o.value === 'fast-model'), '当前模型保留在选项');
    assert.ok(Array.from(fastSelect.options).some((o) => o.value === '__custom__' && /自定义/.test(o.textContent)), '保留手填入口');
    const fastReasoning = root.querySelector('[data-setting="aiReasoningEffortFast"]');
    const smartReasoning = root.querySelector('[data-setting="aiReasoningEffortSmart"]');
    assert.ok(fastReasoning && smartReasoning, '快速/智能模型应各有独立推理强度下拉');
    assert.deepEqual(Array.from(fastReasoning.options).map((o) => o.value), ['default', 'none', 'low', 'high', 'max']);
    assert.deepEqual(Array.from(smartReasoning.options).map((o) => o.value), ['default', 'none', 'low', 'high', 'max']);
    assert.equal(fastReasoning.value, 'default');
    assert.equal(smartReasoning.value, 'default');
    assert.match(root.textContent, /关闭思考（none）/);
    assert.match(root.textContent, /低（low）/);
    assert.ok(root.querySelector('[data-action="ai-test-model"][data-test-model="fast"]'), '快速模型应有发送 hi 测试按钮');
    assert.ok(root.querySelector('[data-action="ai-test-model"][data-test-model="smart"]'), '智能模型应有发送 hi 测试按钮');

    // 填入 DeepSeek 地址与 Key（change 保存），点击获取模型列表
    setInputValue(root.querySelector('[data-setting="aiBaseUrl"]'), 'https://api.deepseek.com/', win, 'change');
    await flush(6);
    setInputValue(root.querySelector('[data-setting="aiApiKey"]'), 'sk-deepseek-secret', win, 'change');
    await flush(6);
    assert.equal(env.app._pluginData.aiBaseUrl, 'https://api.deepseek.com');
    assert.equal(env.app._pluginData.aiApiKey, 'sk-deepseek-secret');

    click(root.querySelector('[data-action="ai-fetch-models"]'), win);
    await flush(8);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, 'https://api.deepseek.com/models');
    assert.equal(calls[0].method, 'GET');
    assert.equal(calls[0].headers.Authorization, 'Bearer sk-deepseek-secret');
    assert.match(status.textContent, /已获取 3 个模型/);
    assert.equal(status.classList.contains('is-ok'), true);
    assert.equal(status.textContent.includes('sk-deepseek-secret'), false, '状态不显示 Key');
    const optionValues = Array.from(fastSelect.options).map((o) => o.value);
    assert.deepEqual(optionValues, ['deepseek-v4-pro', 'deepseek-flash', 'deepseek-flash-thinking', 'fast-model', '__custom__']);
    assert.match(Array.from(fastSelect.options).find((o) => o.value === 'fast-model').textContent, /当前/);

    // 下拉选择快速模型 → 自动保存
    setInputValue(fastSelect, 'deepseek-flash', win, 'change');
    await flush(6);
    assert.equal(env.app._pluginData.aiModelFast, 'deepseek-flash');
    assert.equal(root.querySelector('[data-role="ai-model-custom"][data-setting="aiModelFast"]').value, 'deepseek-flash');

    // 智能模型选择「自定义模型…」→ 显示手填输入；手填与两个独立推理强度连续修改（同一轮事件）不能互相覆盖
    setInputValue(smartSelect, '__custom__', win, 'change');
    await flush(2);
    const smartCustom = root.querySelector('[data-role="ai-model-custom"][data-setting="aiModelSmart"]');
    assert.equal(smartCustom.hidden, false);
    setInputValue(smartCustom, 'deepseek-v4-pro', win, 'change');
    setInputValue(fastReasoning, 'none', win, 'change');
    setInputValue(smartReasoning, 'low', win, 'change');
    await flush(12);
    assert.equal(env.app._pluginData.aiModelSmart, 'deepseek-v4-pro');
    assert.equal(env.app._pluginData.aiReasoningEffortFast, 'none');
    assert.equal(env.app._pluginData.aiReasoningEffortSmart, 'low');

    // 分模型点击「发送 hi 测试」：请求体分别携带各自模型与推理强度；快速 none、智能 low
    click(root.querySelector('[data-action="ai-test-model"][data-test-model="fast"]'), win);
    await flush(10);
    const fastChat = calls.find((c) => schemaFake(c.url) === 'chat');
    assert.ok(fastChat, '应发送快速模型 hi 测试');
    assert.equal(fastChat.body.model, 'deepseek-flash');
    assert.equal(fastChat.body.reasoning_effort, 'none');
    assert.deepEqual(fastChat.body.messages, [{ role: 'user', content: 'hi' }]);
    const fastStatus = root.querySelector('[data-role="ai-test-status-fast"]');
    assert.match(fastStatus.textContent, /hi → hi from deepseek-flash/);
    assert.match(fastStatus.textContent, /none/);
    assert.equal(fastStatus.classList.contains('is-ok'), true);
    assert.equal(fastStatus.textContent.includes('sk-deepseek-secret'), false, '测试状态不显示 Key');

    click(root.querySelector('[data-action="ai-test-model"][data-test-model="smart"]'), win);
    await flush(10);
    const smartChat = calls.filter((c) => schemaFake(c.url) === 'chat')[1];
    assert.equal(smartChat.body.model, 'deepseek-v4-pro');
    assert.equal(smartChat.body.reasoning_effort, 'low');
    const smartStatus = root.querySelector('[data-role="ai-test-status-smart"]');
    assert.match(smartStatus.textContent, /hi → hi from deepseek-v4-pro/);
    assert.match(smartStatus.textContent, /low/);
    assert.equal(smartStatus.classList.contains('is-ok'), true);

    // 点击底部保存也应保留独立推理强度与自定义模型
    setInputValue(smartReasoning, 'high', win, 'change');
    await flush(6);
    click(root.querySelector('[data-action="save-settings"]'), win);
    await flush(6);
    assert.equal(env.app._pluginData.aiReasoningEffortFast, 'none');
    assert.equal(env.app._pluginData.aiReasoningEffortSmart, 'high');
    assert.equal(env.app._pluginData.aiModelFast, 'deepseek-flash');
    assert.equal(env.app._pluginData.aiModelSmart, 'deepseek-v4-pro');

    // 未失焦的 URL 直接点获取：先同步设置；HTTP 失败时展示错误并恢复按钮
    setInputValue(root.querySelector('[data-setting="aiBaseUrl"]'), 'https://bad.test/v1', win, 'change');
    await flush(6);
    assert.equal(env.app._pluginData.aiBaseUrl, 'https://bad.test/v1');
    const currentStatus = root.querySelector('[data-role="ai-models-status"]');
    assert.equal(currentStatus.textContent, '', '改接口地址后清空过期模型列表提示');
    mode = 'fail';
    click(root.querySelector('[data-action="ai-fetch-models"]'), win);
    await flush(8);
    const modelCalls = calls.filter((c) => schemaFake(c.url) === 'models');
    assert.equal(modelCalls.length, 2);
    assert.equal(modelCalls[1].url, 'https://bad.test/v1/models');
    assert.match(currentStatus.textContent, /Invalid API key/);
    assert.equal(currentStatus.classList.contains('is-error'), true);
    assert.equal(root.querySelector('[data-action="ai-fetch-models"]').disabled, false);
    assert.equal(root.querySelector('[data-action="ai-fetch-models"]').textContent, '获取模型列表');

    // 空地址：不发起网络请求，直接提示
    setInputValue(root.querySelector('[data-setting="aiBaseUrl"]'), '', win, 'change');
    await flush(6);
    click(root.querySelector('[data-action="ai-fetch-models"]'), win);
    await flush(6);
    assert.equal(calls.filter((c) => schemaFake(c.url) === 'models').length, 2);
    assert.match(root.querySelector('[data-role="ai-models-status"]').textContent, /请先填写 AI 接口地址/);
    assert.equal(root.querySelector('[data-role="ai-models-status"]').classList.contains('is-error'), true);
    void winRoot;
  } finally {
    globalThis.fetch = originalFetch;
    await env.cleanup();
  }
});

test('设置页：获取模型列表时同步未失焦输入且不把 Key 写进任何 DOM 文案', async () => {
  const env = await openPlugin({
    files: { 'PFC/Todo.md': '' },
    pluginData: { aiBaseUrl: '', aiApiKey: '', aiModelFast: 'gpt-4o-mini', aiModelSmart: 'gpt-4o' },
  });
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    const body = init.body ? JSON.parse(String(init.body)) : null;
    calls.push({ url: String(url), headers: init.headers || {}, body });
    if (String(url).endsWith('/chat/completions')) {
      return ok({ choices: [{ message: { content: '你好' } }] });
    }
    return ok({ data: [{ id: 'deepseek-flash' }] });
  };
  try {
    const tab = env.plugin._settingTabs[0];
    tab.display();
    const root = tab.containerEl.querySelector('.pfc-settings');
    const { win } = env;
    const urlInput = root.querySelector('[data-setting="aiBaseUrl"]');
    const keyInput = root.querySelector('[data-setting="aiApiKey"]');
    // 只改值不触发 change，模拟没失焦就点按钮
    urlInput.value = 'https://api.deepseek.com';
    keyInput.value = 'sk-unsaved-secret';
    click(root.querySelector('[data-action="ai-fetch-models"]'), win);
    await flush(8);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, 'https://api.deepseek.com/models');
    assert.equal(calls[0].headers.Authorization, 'Bearer sk-unsaved-secret');
    assert.equal(env.app._pluginData.aiBaseUrl, 'https://api.deepseek.com');
    assert.equal(env.app._pluginData.aiApiKey, 'sk-unsaved-secret');
    assert.equal(root.textContent.includes('sk-unsaved-secret'), false, 'DOM 文案不含 Key');

    // 未失焦输入直接点发送 hi 测试：先用当前输入保存并发出测试请求
    click(root.querySelector('[data-action="ai-test-model"][data-test-model="fast"]'), win);
    await flush(10);
    const chat = calls.find((c) => c.url === 'https://api.deepseek.com/chat/completions');
    assert.ok(chat, '应使用同步后的地址发送 hi 测试');
    assert.equal(chat.headers.Authorization, 'Bearer sk-unsaved-secret');
    assert.equal(chat.body.model, 'gpt-4o-mini');
    assert.equal('reasoning_effort' in chat.body, false, '默认推理强度不发送参数');
    assert.match(root.querySelector('[data-role="ai-test-status-fast"]').textContent, /hi → 你好/);
    assert.equal(root.textContent.includes('sk-unsaved-secret'), false, '测试后 DOM 文案仍不含 Key');
  } finally {
    globalThis.fetch = originalFetch;
    await env.cleanup();
  }
});