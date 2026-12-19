// 外部 Agent 接入核心：专用令牌管理（列表/签发/撤销）与可复制定时任务指令。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadTsModule } from './helpers/load-ts.mjs';

const ext = loadTsModule('src/core/external-agent.ts');

const ok = (body, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => body });

test('外部 Agent 核心：解析客户端列表容错、去重与不泄露令牌字段', () => {
  assert.deepEqual(ext.parseExternalAgentClients(null), []);
  assert.deepEqual(ext.parseExternalAgentClients({ clients: 'bad' }), []);
  const parsed = ext.parseExternalAgentClients({
    clients: [
      { id: 'dev_abc123', name: '豆包工作', source: 'agent', created_at: '2026-12-19T06:00:00+08:00', last_seen_at: null, token: 'leak', token_hash: 'x' },
      { id: 'dev_abc123', name: '重复', source: 'agent' },
      { id: '', name: '无 ID' },
      { id: 'dev_def456', name: 'WorkBuddy', source: 'agent', created_at: '2026-12-19T07:00:00+08:00', last_seen_at: '2026-12-19T08:30:00+08:00' },
    ],
  });
  assert.equal(parsed.length, 2);
  assert.deepEqual(Object.keys(parsed[0]).sort(), ['created_at', 'id', 'last_seen_at', 'name', 'source']);
  assert.equal(parsed[0].name, '豆包工作');
  assert.equal(parsed[0].token, undefined);
  assert.equal(parsed[0].token_hash, undefined);
  assert.equal(parsed[1].last_seen_at, '2026-12-19T08:30:00+08:00');
});

test('外部 Agent 核心：列表、签发（一次性令牌）、撤销与错误透传', async () => {
  const calls = [];
  const fetchFn = async (url, init = {}) => {
    calls.push({ url, method: init.method || 'GET', headers: init.headers || {}, body: init.body });
    if (url === 'https://hub.test/api/v1/agent/clients' && (init.method || 'GET') === 'GET') {
      return ok({ clients: [{ id: 'dev_abc123', name: '豆包工作', source: 'agent', created_at: '2026-12-19T06:00:00+08:00', last_seen_at: null }] });
    }
    if (url === 'https://hub.test/api/v1/agent/clients' && init.method === 'POST') {
      return ok({
        client: { id: 'dev_new001', name: '豆包工作', source: 'agent', created_at: '2026-12-19T09:00:00+08:00', last_seen_at: null },
        token: 'pfc_dev_fake_token_123',
        notice: '专用 Agent 令牌只显示这一次。',
      });
    }
    if (url === 'https://hub.test/api/v1/agent/clients/dev_abc123' && init.method === 'DELETE') {
      return ok({ ok: true, client_id: 'dev_abc123', revoked: true });
    }
    if (url.includes('dev_bad')) {
      return { ok: false, status: 404, json: async () => ({ error: { message: '外部 Agent 客户端不存在' } }) };
    }
    return ok({});
  };

  const clients = await ext.fetchExternalAgentClients('https://hub.test/', 'obs_token', fetchFn);
  assert.equal(clients.length, 1);
  assert.equal(clients[0].name, '豆包工作');
  assert.equal(calls[0].url, 'https://hub.test/api/v1/agent/clients');
  assert.equal(calls[0].headers.Authorization, 'Bearer obs_token');

  const created = await ext.createExternalAgentClient('https://hub.test', 'obs_token', '  豆包工作  ', fetchFn);
  assert.equal(created.client.id, 'dev_new001');
  assert.equal(created.token, 'pfc_dev_fake_token_123');
  assert.match(created.notice, /只显示这一次/);
  assert.deepEqual(JSON.parse(calls[1].body), { name: '豆包工作' });
  assert.equal(calls[1].method, 'POST');
  assert.equal(calls[1].headers.Authorization, 'Bearer obs_token');

  let defaultBody = null;
  const createdDefault = await ext.createExternalAgentClient(
    'https://hub.test',
    'obs_token',
    '   ',
    async (url, init = {}) => {
      defaultBody = JSON.parse(init.body);
      return ok({ client: { id: 'dev_d2', name: '外部 Agent', source: 'agent', created_at: '', last_seen_at: null }, token: 'pfc_dev_default' });
    },
  );
  assert.deepEqual(defaultBody, { name: '外部 Agent' });
  assert.ok(createdDefault.notice.length > 0 && createdDefault.notice.length <= 300);
  assert.equal(createdDefault.client.name, '外部 Agent');

  const revoked = await ext.revokeExternalAgentClient('https://hub.test', 'obs_token', 'dev_abc123', fetchFn);
  assert.deepEqual(revoked, { ok: true, client_id: 'dev_abc123', revoked: true });
  assert.equal(calls[2].method, 'DELETE');
  assert.equal(calls[2].headers.Authorization, 'Bearer obs_token');

  await assert.rejects(
    () => ext.createExternalAgentClient('https://hub.test', 'obs_token', 'x', async () => ok({ client: { id: 'dev_x', name: 'x' } })),
    /缺少外部 Agent 客户端信息或专用令牌/,
  );
  await assert.rejects(
    () => ext.revokeExternalAgentClient('https://hub.test', 'obs_token', 'dev_bad', fetchFn),
    /外部 Agent 客户端不存在/,
  );
  await assert.rejects(
    () => ext.revokeExternalAgentClient('https://hub.test', 'obs_token', '  ', fetchFn),
    /缺少要撤销/,
  );
});

test('外部 Agent 核心：定时任务指令包含接入信息、预算/画像/提案步骤与安全边界', () => {
  const prompt = ext.buildExternalAgentPrompt({
    hubUrl: 'https://siliconnomad.cn/pfc/',
    token: 'pfc_dev_demo_token_abc',
    agentName: '豆包工作',
    scheduleLabel: '每天 06:30',
  });
  assert.match(prompt, /豆包工作/);
  assert.match(prompt, /每天 06:30/);
  assert.match(prompt, /PFC Hub：https:\/\/siliconnomad\.cn\/pfc\n/, '去掉 Hub 地址末尾斜杠');
  assert.match(prompt, /专用 Agent 令牌：pfc_dev_demo_token_abc/);
  assert.match(prompt, /GET https:\/\/siliconnomad\.cn\/pfc\/api\/v1\/agent\/guide\?format=markdown/);
  assert.match(prompt, /GET https:\/\/siliconnomad\.cn\/pfc\/api\/v1\/agent\/context\?date=YYYY-MM-DD/);
  assert.match(prompt, /day_budget\.remaining_minutes/);
  assert.match(prompt, /profile_context/);
  assert.match(prompt, /feedback/);
  assert.match(prompt, /pending_proposals/);
  assert.match(prompt, /最多提交 5 条/);
  assert.match(prompt, /reschedule \/ prioritize \/ create_task \/ advice/);
  assert.match(prompt, /POST https:\/\/siliconnomad\.cn\/pfc\/api\/v1\/agent\/proposals/);
  assert.match(prompt, /不要调用 decision 接口/);
  assert.match(prompt, /不要修改 plan-context \/ profile-context/);
  assert.match(prompt, /直接改 Vault/);
  assert.match(prompt, /个人 Agent/);
  assert.match(prompt, /日常对话模式/);
  assert.match(prompt, /提醒我/);
  assert.match(prompt, /已放入 PFC 待确认建议/);
  assert.match(prompt, /完成\/删除\/改标题/);
  assert.match(prompt, /不要编造任务和日期/);

  const placeholders = ext.buildExternalAgentPrompt({ hubUrl: '  ', token: '  ' });
  assert.match(placeholders, /<PFC_HUB_URL>/);
  assert.match(placeholders, /<专用_AGENT_令牌>/);
  assert.match(placeholders, /名称：外部 Agent/);
  assert.match(placeholders, /每天 06:30（北京时间/);
});