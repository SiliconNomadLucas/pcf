import type { FetchLike } from './agent-inbox';

/**
 * 外部 Agent 接入包（豆包工作 / WorkBuddy 等）：
 * - 仅用 Obsidian 插件令牌（admin 或 source=obsidian）调用管理接口，为外部 Agent 签发专用 source=agent 令牌；
 * - 生成可直接粘贴到外部 Agent（日常对话或定时任务）里的中文指令；
 * - 专用令牌只存在于当前面板内存，不写入设置、Vault 或日志。
 */

export interface ExternalAgentClient {
  id: string;
  name: string;
  source: string;
  created_at: string;
  last_seen_at: string | null;
}

export interface CreateExternalAgentClientResult {
  client: ExternalAgentClient;
  token: string;
  notice: string;
}

export interface ExternalAgentPromptOptions {
  hubUrl: string;
  token: string;
  agentName?: string;
  scheduleLabel?: string;
}

export interface RevokeExternalAgentClientResult {
  ok: boolean;
  client_id: string;
  revoked: boolean;
}

function asString(value: unknown, limit = 200): string {
  return typeof value === 'string' ? value.trim().slice(0, limit) : '';
}

export function parseExternalAgentClient(raw: unknown): ExternalAgentClient | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const src = raw as Record<string, unknown>;
  const id = asString(src.id, 60);
  const name = asString(src.name, 80);
  if (!id || !name) return null;
  return {
    id,
    name,
    source: asString(src.source, 30) || 'agent',
    created_at: asString(src.created_at, 40),
    last_seen_at: typeof src.last_seen_at === 'string' && src.last_seen_at.trim()
      ? asString(src.last_seen_at, 40)
      : null,
  };
}

export function parseExternalAgentClients(data: unknown): ExternalAgentClient[] {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return [];
  const rawList = (data as { clients?: unknown }).clients;
  if (!Array.isArray(rawList)) return [];
  const seen = new Set<string>();
  const clients: ExternalAgentClient[] = [];
  for (const item of rawList) {
    const client = parseExternalAgentClient(item);
    if (client && !seen.has(client.id)) {
      seen.add(client.id);
      clients.push(client);
    }
  }
  return clients;
}

async function externalHubJson<T>(
  base: string,
  token: string,
  path: string,
  init: { method?: string; body?: unknown } = {},
  fetchFn?: FetchLike,
  timeoutMs = 6000,
): Promise<T> {
  const fn = fetchFn ?? ((globalThis as unknown as { fetch?: FetchLike }).fetch);
  if (typeof fn !== 'function') throw new Error('当前环境不支持网络请求');
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (init.body !== undefined) headers['Content-Type'] = 'application/json';
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    const resp = await fn(`${base.replace(/\/+$/, '')}${path}`, {
      method: init.method || 'GET',
      headers,
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
      ...(controller ? { signal: controller.signal } : {}),
    });
    const data = (await resp.json().catch(() => ({}))) as unknown;
    if (!resp.ok) {
      const errObj = (data as { error?: { message?: string } } | null)?.error;
      throw new Error(errObj?.message || `Hub 请求失败（HTTP ${resp.status}）`);
    }
    return data as T;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** 读取已接入且未撤销的外部 Agent 客户端（不含令牌）。 */
export async function fetchExternalAgentClients(
  base: string,
  token: string,
  fetchFn?: FetchLike,
): Promise<ExternalAgentClient[]> {
  const data = await externalHubJson<unknown>(base, token, '/api/v1/agent/clients', {}, fetchFn);
  return parseExternalAgentClients(data);
}

/** 为外部 Agent 签发专用 source=agent 令牌；明文 token 只在本次响应中返回。 */
export async function createExternalAgentClient(
  base: string,
  token: string,
  name: string,
  fetchFn?: FetchLike,
): Promise<CreateExternalAgentClientResult> {
  const cleanName = name.trim().slice(0, 60) || '外部 Agent';
  const data = await externalHubJson<unknown>(base, token, '/api/v1/agent/clients', {
    method: 'POST',
    body: { name: cleanName },
  }, fetchFn);
  const src = (data && typeof data === 'object' && !Array.isArray(data) ? data : {}) as Record<string, unknown>;
  const client = parseExternalAgentClient(src.client);
  const issued = asString(src.token, 200);
  if (!client || !issued) throw new Error('Hub 返回缺少外部 Agent 客户端信息或专用令牌');
  return {
    client,
    token: issued,
    notice: asString(src.notice, 300) || '专用 Agent 令牌只显示这一次，请立即复制个人 Agent 指令。',
  };
}

/** 撤销一个外部 Agent 客户端；撤销后其旧令牌立即失效。 */
export async function revokeExternalAgentClient(
  base: string,
  token: string,
  clientId: string,
  fetchFn?: FetchLike,
): Promise<RevokeExternalAgentClientResult> {
  const id = clientId.trim();
  if (!id) throw new Error('缺少要撤销的外部 Agent 客户端 ID');
  const data = await externalHubJson<unknown>(
    base,
    token,
    `/api/v1/agent/clients/${encodeURIComponent(id)}`,
    { method: 'DELETE' },
    fetchFn,
  );
  const src = (data && typeof data === 'object' && !Array.isArray(data) ? data : {}) as Record<string, unknown>;
  return {
    ok: src.ok !== false,
    client_id: asString(src.client_id, 60) || id,
    revoked: src.revoked === true,
  };
}

/**
 * 生成可粘贴到豆包工作 / WorkBuddy 等个人 Agent（日常对话、Skill、定时任务通用）里的中文指令。
 * 含专用令牌，只允许展示在一次性指令文本框并复制给用户本人。
 */
export function buildExternalAgentPrompt(options: ExternalAgentPromptOptions): string {
  const hub = options.hubUrl.trim().replace(/\/+$/, '') || '<PFC_HUB_URL>';
  const token = options.token.trim() || '<专用_AGENT_令牌>';
  const agentName = options.agentName?.trim().slice(0, 60) || '外部 Agent';
  const schedule = options.scheduleLabel?.trim().slice(0, 80) || '每天 06:30（北京时间，可按你的定时任务调整）';
  return [
    `你是我授权的 PFC 个人 Agent（名称：${agentName}），负责在日常对话和定时任务中帮我管理 PFC 的任务、日程与待办建议。你只能提交待确认提案，所有写入由我在 Obsidian 中确认。`,
    '',
    '【接入信息】',
    `- PFC Hub：${hub}`,
    `- 专用 Agent 令牌：${token}`,
    '- 认证头：Authorization: Bearer <专用 Agent 令牌>',
    `- 接入指南：GET ${hub}/api/v1/agent/guide?format=markdown`,
    `- 建议定时：${schedule}`,
    '',
    '【日常对话模式（默认）】',
    '1. 当我在对话里提到「记一下 / 提醒我 / 安排 / 改期 / 推迟 / 先做 / 优先级 / 今天还有什么」等计划相关内容时，主动读取接入指南和今日上下文（GET ' + hub + '/api/v1/agent/context?date=YYYY-MM-DD，日期按北京时间今天），不要等我报接口名；纯闲聊不要硬造任务。',
    '2. 从对话提取标题、日期、时刻、估时（分钟）、项目与优先级；相对日期按北京时间换算为 YYYY-MM-DD、时刻 HH:MM；关键信息不足时只问一个最关键的问题，不要凭空编造。',
    '3. 先匹配 plan_context.tasks：能对已有任务改期或调优先级就不要重复新建；不重复 pending_proposals 中已有提案；只读询问（如今天还有什么、还剩多少时间）直接概括今日任务与剩余预算，不提交提案。',
    '4. 需要改动时提交提案（POST ' + hub + '/api/v1/agent/proposals，单次最多提交 5 条）：说明「已放入 PFC 待确认建议：…」，提醒我到 Obsidian 行程时间轴「Agent 建议」确认；确认前不要声称已写入。我要求完成/删除/改标题时，请让我在 Obsidian 中操作，不要伪造完成。',
    '',
    '【定时任务模式】',
    `1. 先阅读接入规范：GET ${hub}/api/v1/agent/guide?format=markdown（带上述认证头），字段与边界以最新指南为准。`,
    `2. 读取今日上下文：GET ${hub}/api/v1/agent/context?date=YYYY-MM-DD（日期用今天，北京时间）。`,
    '3. 在 day_budget.remaining_minutes 内安排：新安排任务估时合计不得超过剩余分钟数；放不下的大任务不要排进今天，改为建议顺延或给出 advice；优先高优先级、逾期且估时放得下的任务；参考 profile_context 的当前重点与偏好、feedback 的正负反馈；不要重复 pending_proposals 中已有提案。',
    `4. 最多提交 5 条待确认提案：POST ${hub}/api/v1/agent/proposals，每条包含 kind、task_id、title、rationale、evidence 与合法 patch；kind 只能是 reschedule / prioritize / create_task / advice。`,
    `5. 回读确认：GET ${hub}/api/v1/agent/proposals?status=pending，核对已提交结果后用中文简报「已提交 N 条待确认提案」，提醒我到 Obsidian 行程时间轴「Agent 建议」逐条确认。`,
    '',
    '【安全边界】',
    '- 只提交提案，不要调用 decision 接口，不要修改 plan-context / profile-context，不要读取原始事件接口或直接改 Vault。',
    '- 不要假设提案已写入，也不要在未确认时声称任务已完成。',
    '- 不要在日志、聊天或输出中泄露专用令牌。',
    '- 如果接口失败或上下文缺失，请直接告诉我失败原因，不要编造任务和日期。',
  ].join('\n');
}