import type { AiPatch, AiProposalAction } from './ai';
import type { Task } from '../domain/task';

/**
 * 服务端 Agent 提案收件箱（PFC Hub /api/v1/agent/*）。
 * - Agent 只能提交提案（reschedule / prioritize / create_task / advice），不能直接写 Vault；
 * - 插件拉取待确认提案，用户在时间轴「Agent 建议」面板点接受后才调用任务仓储写入 Markdown；
 * - 写入/拒绝结果通过 decision 接口回写 Hub（失败可在界面重试同步）。
 */

export type AgentProposalStatus = 'pending' | 'applied' | 'rejected' | 'expired' | 'undone';

export type AgentProposalBaseValue = string | string[] | number | null;
export type AgentProposalBase = Partial<Record<keyof AiPatch, AgentProposalBaseValue>>;

export interface AgentProposal {
  id: string;
  kind: AiProposalAction;
  task_id: string | null;
  title: string;
  rationale: string;
  evidence: string[];
  patch: AiPatch | null;
  /** Hub 在提案创建时从 plan_context 快照的相关字段（旧提案/非改期提案为 null） */
  base: AgentProposalBase | null;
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
  undone: number;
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

export interface AgentRunInfo {
  day: string;
  kind: string;
  trigger: string;
  ran_at: string;
  created: number;
  deduped: number;
  limited: boolean;
  proposal_ids: string[];
}

export interface AgentSchedule {
  enabled: boolean;
  hour: number;
  minute: number;
  label: string;
  timezone: string;
}

export interface AgentProfileStatus {
  available: boolean;
  documents: number;
  updated_at: string | null;
}

export interface AgentDayBudget {
  date: string;
  capacity_minutes: number;
  calendar_minutes: number;
  scheduled_task_minutes: number;
  scheduled_task_count: number;
  untimed_scheduled_tasks: number;
  remaining_minutes: number;
  overdue_open_minutes: number;
  unscheduled_open_minutes: number;
  untimed_open_tasks: number;
  default_task_minutes: number;
}

export interface AgentStatusResponse {
  date: string;
  enabled: boolean;
  schedule: AgentSchedule;
  next_run_at: string | null;
  today_run: AgentRunInfo | null;
  pending_proposals: number;
  profile: AgentProfileStatus;
  day_budget: AgentDayBudget | null;
  server_time: string;
}

export type AgentDecision = 'applied' | 'rejected' | 'undone';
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

function normalizeBase(raw: unknown): AgentProposalBase | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const src = raw as Record<string, unknown>;
  const base: Record<string, AgentProposalBaseValue> = {};
  if (typeof src.title === 'string' && src.title.trim()) base.title = asString(src.title, 200);
  for (const key of ['scheduled', 'due'] as const) {
    if (!(key in src)) continue;
    const val = src[key];
    if (val === null || val === '') base[key] = null;
    else if (typeof val === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(val)) base[key] = val;
  }
  for (const key of ['scheduledTime', 'dueTime'] as const) {
    if (!(key in src)) continue;
    const val = src[key];
    if (val === null || val === '') base[key] = null;
    else if (typeof val === 'string' && /^\d{2}:\d{2}$/.test(val)) base[key] = val;
  }
  if ('priority' in src) {
    const val = src.priority;
    if (val === null || val === '') base.priority = null;
    else if (val === 'high' || val === 'medium' || val === 'low') base.priority = val;
  }
  if ('project' in src) {
    const val = src.project;
    if (val === null || val === '') base.project = null;
    else if (typeof val === 'string') base.project = asString(val, 80);
  }
  if ('tags' in src) {
    if (Array.isArray(src.tags)) {
      base.tags = src.tags.filter((t): t is string => typeof t === 'string').map((t) => asString(t, 40)).filter(Boolean);
    } else if (src.tags === null) {
      base.tags = [];
    }
  }
  if ('timeEstimate' in src && typeof src.timeEstimate === 'number' && Number.isFinite(src.timeEstimate)) {
    base.timeEstimate = Math.max(0, Math.min(1440, Math.round(src.timeEstimate)));
  }
  return Object.keys(base).length ? (base as AgentProposalBase) : null;
}

export function normalizeAgentProposal(raw: unknown): AgentProposal | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const src = raw as Record<string, unknown>;
  const id = asString(src.id, 60);
  const kind = asString(src.kind, 30) as AiProposalAction;
  if (!id || !KINDS.has(kind)) return null;
  const statusRaw = asString(src.status, 20) as AgentProposalStatus;
  const status: AgentProposalStatus = ['pending', 'applied', 'rejected', 'expired', 'undone'].includes(statusRaw) ? statusRaw : 'pending';
  return {
    id,
    kind,
    task_id: typeof src.task_id === 'string' && src.task_id.trim() ? src.task_id.trim() : null,
    title: asString(src.title, 200),
    rationale: asString(src.rationale, 800),
    evidence: Array.isArray(src.evidence) ? src.evidence.filter((e): e is string => typeof e === 'string').map((e) => asString(e, 200)) : [],
    patch: normalizePatch(src.patch),
    base: normalizeBase(src.base),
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
    undone: num(countsRaw.undone),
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

/** 生成给用户确认前查看的变更 diff（纯展示，不参与写入）；有基线快照时用生成时值作为变更前值。 */
export function buildAgentProposalDiff(
  proposal: Pick<AgentProposal, 'kind' | 'task_id' | 'title' | 'patch'> & { base?: AgentProposalBase | null },
  tasks: readonly Task[],
): string[] {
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
  const base = (proposal.base ?? null) as Record<string, unknown> | null;
  const lines: string[] = [];
  if (proposal.task_id && !task) lines.push(`目标任务：${proposal.task_id}（当前任务列表中未找到）`);
  for (const key of PATCH_KEYS) {
    if (!(key in patch)) continue;
    const prev = base && key in base ? base[key] : task ? (task as unknown as Record<string, unknown>)[key] : undefined;
    const next = (patch as Record<string, unknown>)[key];
    lines.push(`${PATCH_LABELS[key]}：${fmtPatchedValue(key, prev)} → ${fmtPatchedValue(key, next)}`);
  }
  return lines;
}

export interface AgentProposalConflict {
  key: keyof AiPatch;
  label: string;
  base: string;
  current: string;
}

function normalizedConflictValue(key: keyof AiPatch, value: unknown): string {
  if (key === 'tags') {
    const list = Array.isArray(value)
      ? value.filter((x): x is string => typeof x === 'string').map((x) => x.trim()).filter(Boolean)
      : [];
    return JSON.stringify([...new Set(list)].sort());
  }
  if (key === 'timeEstimate') {
    return typeof value === 'number' && Number.isFinite(value) ? String(Math.max(0, Math.min(1440, Math.round(value)))) : '';
  }
  if (value === null || value === undefined) return '';
  return String(value).trim();
}

/** 比较当前任务与提案生成时基线；仅 reschedule/prioritize 且带 base 时检测。 */
export function findAgentProposalConflict(
  proposal: Pick<AgentProposal, 'kind' | 'task_id' | 'patch' | 'base'>,
  tasks: readonly Task[],
): AgentProposalConflict[] {
  if (proposal.kind !== 'reschedule' && proposal.kind !== 'prioritize') return [];
  const patch = proposal.patch;
  const base = proposal.base;
  if (!patch || !base || !proposal.task_id) return [];
  const task = tasks.find((t) => t.pfcId === proposal.task_id);
  if (!task) return [];
  const current = task as unknown as Record<string, unknown>;
  const patchRec = patch as Record<string, unknown>;
  const baseRec = base as Record<string, unknown>;
  const conflicts: AgentProposalConflict[] = [];
  for (const key of PATCH_KEYS) {
    if (!(key in patchRec) || !(key in baseRec)) continue;
    const baseVal = baseRec[key];
    const curVal = current[key];
    if (normalizedConflictValue(key, baseVal) !== normalizedConflictValue(key, curVal)) {
      conflicts.push({
        key,
        label: PATCH_LABELS[key],
        base: fmtPatchedValue(key, baseVal),
        current: fmtPatchedValue(key, curVal),
      });
    }
  }
  return conflicts;
}

/** 生成恢复 base 的反向 patch；只有 reschedule/prioritize、带任务 id 且 patch 每个字段都存在基线时才能安全撤销。 */
export function buildAgentUndoPatch(
  proposal: Pick<AgentProposal, 'kind' | 'task_id' | 'patch' | 'base'>,
): AiPatch | null {
  if (proposal.kind !== 'reschedule' && proposal.kind !== 'prioritize') return null;
  const patch = proposal.patch;
  const base = proposal.base;
  if (!patch || !base || !proposal.task_id) return null;
  const patchRec = patch as Record<string, unknown>;
  const baseRec = base as Record<string, unknown>;
  const undo: Record<string, unknown> = {};
  let any = false;
  for (const key of PATCH_KEYS) {
    if (!(key in patchRec)) continue;
    if (!(key in baseRec)) return null;
    undo[key] = baseRec[key];
    any = true;
  }
  return any ? (undo as unknown as AiPatch) : null;
}

export function isAgentProposalUndoable(
  proposal: Pick<AgentProposal, 'kind' | 'task_id' | 'patch' | 'base' | 'status'>,
): boolean {
  return proposal.status === 'applied' && buildAgentUndoPatch(proposal) !== null;
}

export type AgentUndoReason = 'ok' | 'not_undoable' | 'task_missing' | 'task_changed';

export interface AgentUndoAssessment {
  ok: boolean;
  reason: AgentUndoReason;
  patch: AiPatch | null;
  conflicts: AgentProposalConflict[];
}

/** 撤销前检查：目标任务仍在、且当前值仍等于提案写入值（未被用户再次修改）才允许自动恢复 base。 */
export function assessAgentProposalUndo(
  proposal: Pick<AgentProposal, 'kind' | 'task_id' | 'patch' | 'base'>,
  tasks: readonly Task[],
): AgentUndoAssessment {
  const patch = buildAgentUndoPatch(proposal);
  if (!patch || !proposal.task_id || !proposal.patch) {
    return { ok: false, reason: 'not_undoable', patch: null, conflicts: [] };
  }
  const task = tasks.find((t) => t.pfcId === proposal.task_id);
  if (!task) return { ok: false, reason: 'task_missing', patch, conflicts: [] };
  const patchRec = proposal.patch as Record<string, unknown>;
  const current = task as unknown as Record<string, unknown>;
  const conflicts: AgentProposalConflict[] = [];
  for (const key of PATCH_KEYS) {
    if (!(key in patchRec)) continue;
    const appliedVal = patchRec[key];
    const curVal = current[key];
    if (normalizedConflictValue(key, appliedVal) !== normalizedConflictValue(key, curVal)) {
      conflicts.push({
        key,
        label: PATCH_LABELS[key],
        base: fmtPatchedValue(key, appliedVal),
        current: fmtPatchedValue(key, curVal),
      });
    }
  }
  return conflicts.length
    ? { ok: false, reason: 'task_changed', patch, conflicts }
    : { ok: true, reason: 'ok', patch, conflicts: [] };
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

/** 拉取最近已应用的提案（用于面板「最近已应用」与安全撤销）。 */
export async function fetchAppliedAgentProposals(
  base: string,
  token: string,
  limit = 5,
  fetchFn?: FetchLike,
): Promise<AgentInboxResponse> {
  const capped = Math.max(1, Math.min(20, Math.round(limit)));
  const data = await hubJson<unknown>(base, token, `/api/v1/agent/proposals?status=applied&limit=${capped}`, {}, fetchFn);
  return parseAgentInbox(data);
}

function parseAgentRunInfo(raw: unknown): AgentRunInfo | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const src = raw as Record<string, unknown>;
  const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.round(v)) : 0);
  const day = asString(src.day, 20);
  if (!day) return null;
  return {
    day,
    kind: asString(src.kind, 40) || 'auto_day_plan',
    trigger: asString(src.trigger, 30) || 'schedule',
    ran_at: asString(src.ran_at, 40),
    created: num(src.created),
    deduped: num(src.deduped),
    limited: src.limited === true,
    proposal_ids: Array.isArray(src.proposal_ids)
      ? src.proposal_ids.filter((id): id is string => typeof id === 'string').map((id) => asString(id, 60)).filter(Boolean)
      : [],
  };
}

export function parseAgentDayBudget(data: unknown): AgentDayBudget | null {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  const src = data as Record<string, unknown>;
  const date = asString(src.date, 20);
  const capacityRaw = src.capacity_minutes;
  if (!date || typeof capacityRaw !== 'number' || !Number.isFinite(capacityRaw) || capacityRaw <= 0) return null;
  const capacity = Math.min(1440, Math.max(1, Math.round(capacityRaw)));
  const nonNeg = (value: unknown, fallback = 0): number => (
    typeof value === 'number' && Number.isFinite(value) && value >= 0
      ? Math.round(value)
      : fallback
  );
  const calendar = nonNeg(src.calendar_minutes);
  const scheduled = nonNeg(src.scheduled_task_minutes);
  return {
    date,
    capacity_minutes: capacity,
    calendar_minutes: calendar,
    scheduled_task_minutes: scheduled,
    scheduled_task_count: nonNeg(src.scheduled_task_count),
    untimed_scheduled_tasks: nonNeg(src.untimed_scheduled_tasks),
    remaining_minutes: nonNeg(src.remaining_minutes, Math.max(0, capacity - calendar - scheduled)),
    overdue_open_minutes: nonNeg(src.overdue_open_minutes),
    unscheduled_open_minutes: nonNeg(src.unscheduled_open_minutes),
    untimed_open_tasks: nonNeg(src.untimed_open_tasks),
    default_task_minutes: nonNeg(src.default_task_minutes, 30) || 30,
  };
}

export function parseAgentStatus(data: unknown): AgentStatusResponse | null {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  const src = data as Record<string, unknown>;
  if (!src.schedule || typeof src.schedule !== 'object' || Array.isArray(src.schedule)) return null;
  const rawSched = src.schedule as Record<string, unknown>;
  const intInRange = (v: unknown, min: number, max: number, fallback: number): number =>
    typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max ? Math.round(v) : fallback;
  const hour = intInRange(rawSched.hour, 0, 23, 6);
  const minute = intInRange(rawSched.minute, 0, 59, 30);
  const label = asString(rawSched.label, 10) || `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
  const enabled = src.enabled === true;
  const pending = typeof src.pending_proposals === 'number' && Number.isFinite(src.pending_proposals)
    ? Math.max(0, Math.round(src.pending_proposals))
    : 0;
  const rawProfile = src.profile && typeof src.profile === 'object' && !Array.isArray(src.profile)
    ? (src.profile as Record<string, unknown>)
    : {};
  const profileDocs = typeof rawProfile.documents === 'number' && Number.isFinite(rawProfile.documents)
    ? Math.max(0, Math.round(rawProfile.documents))
    : 0;
  return {
    date: asString(src.date, 20),
    enabled,
    schedule: {
      enabled: typeof rawSched.enabled === 'boolean' ? rawSched.enabled : enabled,
      hour,
      minute,
      label,
      timezone: asString(rawSched.timezone, 20),
    },
    next_run_at: typeof src.next_run_at === 'string' && src.next_run_at.trim() ? asString(src.next_run_at, 40) : null,
    today_run: parseAgentRunInfo(src.today_run),
    pending_proposals: pending,
    profile: {
      available: rawProfile.available === true,
      documents: profileDocs,
      updated_at: typeof rawProfile.updated_at === 'string' && rawProfile.updated_at.trim()
        ? asString(rawProfile.updated_at, 40)
        : null,
    },
    day_budget: parseAgentDayBudget(src.day_budget),
    server_time: asString(src.server_time, 40),
  };
}

export async function fetchAgentStatus(
  base: string,
  token: string,
  fetchFn?: FetchLike,
  date?: string,
): Promise<AgentStatusResponse | null> {
  try {
    const path = `/api/v1/agent/status${date ? `?date=${encodeURIComponent(date)}` : ''}`;
    const data = await hubJson<unknown>(base, token, path, {}, fetchFn);
    return parseAgentStatus(data);
  } catch {
    return null;
  }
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