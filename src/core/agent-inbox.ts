import type { AiPatch, AiProposalAction } from './ai';
import type { Task } from '../domain/task';

/**
 * 服务端 Agent 提案收件箱（PFC Hub /api/v1/agent/*）。
 * - Agent 只能提交提案（reschedule / prioritize / create_task / advice），不能直接写 Vault；
 * - 插件拉取待确认提案，用户在时间轴「Agent 建议」面板点接受后才调用任务仓储写入 Markdown；
 * - 写入/拒绝结果通过 decision 接口回写 Hub（失败可在界面重试同步）。
 */

export type AgentProposalStatus = 'pending' | 'applied' | 'rejected' | 'expired';

export interface AgentProposal {
  id: string;
  kind: AiProposalAction;
  task_id: string | null;
  title: string;
  rationale: string;
  evidence: string[];
  patch: AiPatch | null;
  source: string;
  created_at: string;
  expires_at: string;
  status: AgentProposalStatus;
  decided_at?: string | null;
  decision_note?: string | null;
}

export interface AgentInboxCounts {
  pending: number;
  applied: number;
  rejected: number;
  expired: number;
}

export interface AgentInboxResponse {
  proposals: AgentProposal[];
  counts: AgentInboxCounts;
  server_time: string;
}

export interface AgentDayPlanResponse {
  date: string;
  created: number;
  deduped: number;
  limited: boolean;
  proposals: AgentProposal[];
}

export type AgentDecision = 'applied' | 'rejected';
export type FetchLike = (input: string, init?: { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal }) => Promise<{
  ok: boolean;
  status: number;
  json: () => Promise<unknown>;
}>;

const KINDS = new Set<AiProposalAction>(['reschedule', 'prioritize', 'create_task', 'advice']);
const PATCH_KEYS: (keyof AiPatch)[] = ['title', 'scheduled', 'scheduledTime', 'due', 'dueTime', 'priority', 'project', 'tags', 'timeEstimate'];
const PATCH_LABELS: Record<keyof AiPatch, string> = {
  title: '标题',
  scheduled: '计划日期',
  scheduledTime: '计划时刻',
  due: '截止日期',
  dueTime: '截止时刻',
  priority: '优先级',
  project: '项目',
  tags: '标签',
  timeEstimate: '估时',
};
const PRIORITY_LABEL: Record<string, string> = { high: '高', medium: '中', low: '低' };

export const AGENT_KIND_LABEL: Record<string, string> = {
  reschedule: '改期',
  prioritize: '优先级',
  create_task: '新建任务',
  advice: '建议',
};

export const AGENT_SOURCE_LABEL: Record<string, string> = {
  rule: '规则',
  agent: 'Agent',
  schedule: '定时 Agent',
  api: 'API',
};

export function agentKindLabel(kind: string): string {
  return AGENT_KIND_LABEL[kind] || kind;
}

export function agentSourceLabel(source: string): string {
  return AGENT_SOURCE_LABEL[source] || source || 'Agent';
}

function asString(value: unknown, max = 600): string {
  const text = String(value ?? '').trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function normalizePatch(raw: unknown): AiPatch | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const src = raw as Record<string, unknown>;
  const patch: AiPatch = {};
  if (typeof src.title === 'string' && src.title.trim()) patch.title = asString(src.title, 200);
  for (const key of ['scheduled', 'due'] as const) {
    if (!(key in src)) continue;
    const val = src[key];
    if (val === null || val === '') patch[key] = null;
    else if (typeof val === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(val)) patch[key] = val;
  }
  for (const key of ['scheduledTime', 'dueTime'] as const) {
    if (!(key in src)) continue;
    const val = src[key];
    if (val === null || val === '') patch[key] = null;
    else if (typeof val === 'string' && /^\d{2}:\d{2}$/.test(val)) patch[key] = val;
  }
  if ('priority' in src) {
    const val = src.priority;
    if (val === null || val === '') patch.priority = null;
    else if (val === 'high' || val === 'medium' || val === 'low') patch.priority = val;
  }
  if ('project' in src) {
    const val = src.project;
    if (val === null || val === '') patch.project = null;
    else if (typeof val === 'string') patch.project = asString(val, 80);
  }
  if ('tags' in src) {
    if (Array.isArray(src.tags)) patch.tags = src.tags.filter((t): t is string => typeof t === 'string').map((t) => asString(t, 40)).filter(Boolean);
    else if (src.tags === null) patch.tags = [];
  }
  if ('timeEstimate' in src && typeof src.timeEstimate === 'number' && Number.isFinite(src.timeEstimate)) {
    patch.timeEstimate = Math.max(0, Math.min(1440, Math.round(src.timeEstimate)));
  }
  const hasAny = Object.keys(patch).some((k) => PATCH_KEYS.includes(k as keyof AiPatch));
  return hasAny ? patch : null;
}

export function normalizeAgentProposal(raw: unknown): AgentProposal | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const src = raw as Record<string, unknown>;
  const id = asString(src.id, 60);
  const kind = asString(src.kind, 30) as AiProposalAction;
  if (!id || !KINDS.has(kind)) return null;
  const statusRaw = asString(src.status, 20) as AgentProposalStatus;
  const status: AgentProposalStatus = ['pending', 'applied', 'rejected', 'expired'].includes(statusRaw) ? statusRaw : 'pending';
  return {
    id,
    kind,
    task_id: typeof src.task_id === 'string' && src.task_id.trim() ? src.task_id.trim() : null,
    title: asString(src.title, 200),
    rationale: asString(src.rationale, 800),
    evidence: Array.isArray(src.evidence) ? src.evidence.filter((e): e is string => typeof e === 'string').map((e) => asString(e, 200)) : [],
    patch: normalizePatch(src.patch),
    source: asString(src.source, 30) || 'agent',
    created_at: asString(src.created_at, 40),
    expires_at: asString(src.expires_at, 40),
    status,
    decided_at: typeof src.decided_at === 'string' ? src.decided_at : null,
    decision_note: typeof src.decision_note === 'string' ? src.decision_note : null,
  };
}

export function parseAgentInbox(data: unknown): AgentInboxResponse {
  const obj = (data && typeof data === 'object' && !Array.isArray(data) ? data : {}) as Record<string, unknown>;
  const list = Array.isArray(obj.proposals) ? obj.proposals : [];
  const proposals = list.map(normalizeAgentProposal).filter((p): p is AgentProposal => p !== null);
  const countsRaw = (obj.counts && typeof obj.counts === 'object' ? obj.counts : {}) as Record<string, unknown>;
  const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.round(v)) : 0);
  const counts: AgentInboxCounts = {
    pending: num(countsRaw.pending),
    applied: num(countsRaw.applied),
    rejected: num(countsRaw.rejected),
    expired: num(countsRaw.expired),
  };
  return {
    proposals,
    counts,
    server_time: asString(obj.server_time, 40),
  };
}

export function isAgentProposalExpired(proposal: Pick<AgentProposal, 'expires_at' | 'status'>, now: number = Date.now()): boolean {
  if (proposal.status === 'expired') return true;
  const exp = Date.parse(proposal.expires_at || '');
  return Number.isFinite(exp) && exp <= now;
}

function fmtPatchedValue(key: keyof AiPatch, value: unknown): string {
  if (value === null || value === undefined || value === '') return '未设置';
  if (key === 'priority') return PRIORITY_LABEL[String(value)] || String(value);
  if (key === 'tags') {
    const list = Array.isArray(value) ? value.filter((t): t is string => typeof t === 'string' && Boolean(t)) : [];
    return list.length ? list.join('、') : '无';
  }
  if (key === 'timeEstimate') return `${value} 分钟`;
  return String(value);
}

/** 生成给用户确认前查看的变更 diff（纯展示，不参与写入）。 */
export function buildAgentProposalDiff(proposal: Pick<AgentProposal, 'kind' | 'task_id' | 'title' | 'patch'>, tasks: readonly Task[]): string[] {
  const patch = proposal.patch;
  if (!patch) return [];
  if (proposal.kind === 'create_task') {
    const bits: string[] = [];
    if (patch.scheduled) bits.push(`计划 ${patch.scheduled}${patch.scheduledTime ? ` ${patch.scheduledTime}` : ''}`);
    else if (patch.scheduledTime) bits.push(`计划时刻 ${patch.scheduledTime}`);
    if (patch.due) bits.push(`截止 ${patch.due}${patch.dueTime ? ` ${patch.dueTime}` : ''}`);
    else if (patch.dueTime) bits.push(`截止时刻 ${patch.dueTime}`);
    if (patch.priority) bits.push(`优先级 ${PRIORITY_LABEL[patch.priority] || patch.priority}`);
    if (patch.project) bits.push(`项目 ${patch.project}`);
    if (patch.tags?.length) bits.push(`标签 ${patch.tags.join('、')}`);
    if (patch.timeEstimate) bits.push(`估时 ${patch.timeEstimate} 分钟`);
    const title = patch.title || proposal.title;
    return [`新建任务：${title}${bits.length ? `（${bits.join(' · ')}）` : ''}`];
  }
  if (proposal.kind === 'advice') return [];
  const task = proposal.task_id ? tasks.find((t) => t.pfcId === proposal.task_id) : undefined;
  const lines: string[] = [];
  if (proposal.task_id && !task) lines.push(`目标任务：${proposal.task_id}（当前任务列表中未找到）`);
  for (const key of PATCH_KEYS) {
    if (!(key in patch)) continue;
    const prev = task ? (task as unknown as Record<string, unknown>)[key] : undefined;
    const next = (patch as Record<string, unknown>)[key];
    lines.push(`${PATCH_LABELS[key]}：${fmtPatchedValue(key, prev)} → ${fmtPatchedValue(key, next)}`);
  }
  return lines;
}

async function hubJson<T>(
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

export async function fetchAgentProposals(base: string, token: string, fetchFn?: FetchLike): Promise<AgentInboxResponse> {
  const data = await hubJson<unknown>(base, token, '/api/v1/agent/proposals?status=pending&limit=50', {}, fetchFn);
  return parseAgentInbox(data);
}

export async function generateAgentDayPlan(base: string, token: string, date: string, fetchFn?: FetchLike): Promise<AgentDayPlanResponse> {
  const data = await hubJson<Record<string, unknown>>(base, token, '/api/v1/agent/day-plan', { method: 'POST', body: { date } }, fetchFn);
  const proposals = (Array.isArray(data.proposals) ? data.proposals : [])
    .map(normalizeAgentProposal)
    .filter((p): p is AgentProposal => p !== null);
  return {
    date: asString(data.date, 20) || date,
    created: typeof data.created === 'number' ? data.created : 0,
    deduped: typeof data.deduped === 'number' ? data.deduped : 0,
    limited: data.limited === true,
    proposals,
  };
}

export async function submitAgentDecision(
  base: string,
  token: string,
  proposalId: string,
  decision: AgentDecision,
  note = '',
  fetchFn?: FetchLike,
): Promise<AgentProposal | null> {
  const data = await hubJson<{ proposal?: unknown }>(
    base,
    token,
    `/api/v1/agent/proposals/${encodeURIComponent(proposalId)}/decision`,
    { method: 'POST', body: { decision, ...(note ? { note } : {}) } },
    fetchFn,
  );
  return normalizeAgentProposal(data.proposal);
}