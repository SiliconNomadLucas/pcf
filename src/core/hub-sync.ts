import type { Task } from '../domain/task';
import type { HubProfileContextPayload } from './profile-context';

/**
 * 插件 -> PFC Hub 的计划同步（纯构建 + 轻量推送）。
 * - PUT /api/v1/reminders：未来 14 天的开始/截止/提醒计划（全量替换）；
 * - PUT /api/v1/plan-context：白名单摘要（任务标题/日期/项目/标签），不含备注、坐标、转写、通知正文；
 * - PUT /api/v1/profile-context：可选，PFC/user 画像安全摘要（由 buildProfileContextPayload 生成）。
 * 失败不会影响本地 Markdown 写入；下次任务/画像变更或插件启动时会重试。
 */

export const HUB_REMINDER_WINDOW_DAYS = 14;
const MAX_REMINDERS = 500;
const MAX_PLAN_TASKS = 60;
const MAX_PLAN_CONTEXT_BYTES = 60 * 1024;

export interface HubReminderItem {
  id: string;
  task_id: string;
  kind: 'start' | 'due' | 'alarm';
  at: string;
  title: string;
}

export interface HubRemindersPayload {
  window_start: string;
  window_end: string;
  items: HubReminderItem[];
}

export interface HubPlanTask {
  id: string;
  title: string;
  project: string | null;
  priority: string | null;
  scheduled: string | null;
  due: string | null;
  scheduled_time: string | null;
  due_time: string | null;
  time_estimate: number | null;
  tags: string[];
  done: boolean;
  overdue: boolean;
}

export interface HubPlanContextPayload {
  generated_at: string;
  source: 'obsidian-plugin';
  summary: {
    total: number;
    open: number;
    done: number;
    overdue: number;
    today: number;
    upcoming_7d: number;
    high_priority_open: number;
  };
  tasks: HubPlanTask[];
  projects: string[];
  tags: string[];
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function localDateStr(d: Date): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function truncate(text: string, max: number): string {
  const clean = String(text ?? '').trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

/** 把本地日期 YYYY-MM-DD + HH:MM 转为 ISO；异常返回 null。 */
export function localDateTimeToIso(date: string | null | undefined, time: string | null | undefined, fallbackTime: string): string | null {
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const tt = /^\d{1,2}:\d{2}$/.test(time ?? '') ? (time as string) : fallbackTime;
  const [y, m, d] = date.split('-').map(Number);
  const [hh, mm] = tt.split(':').map(Number);
  if (!y || !m || !d || !Number.isFinite(hh) || !Number.isFinite(mm)) return null;
  const dt = new Date(y, m - 1, d, hh, mm, 0, 0);
  if (Number.isNaN(dt.getTime())) return null;
  if (dt.getFullYear() !== y || dt.getMonth() !== m - 1 || dt.getDate() !== d) return null;
  return dt.toISOString();
}

/** 从本地任务快照构建未来 14 天提醒计划（跳过已完成/已归档/虚拟重复实例）。 */
export function buildRemindersPayload(tasks: readonly Task[], now: Date = new Date()): HubRemindersPayload {
  const startMs = now.getTime();
  const end = new Date(startMs + HUB_REMINDER_WINDOW_DAYS * 24 * 60 * 60 * 1000);
  const endMs = end.getTime();
  const seen = new Set<string>();
  const items: HubReminderItem[] = [];
  const push = (task: Task, kind: HubReminderItem['kind'], iso: string | null): void => {
    if (!iso) return;
    const atMs = Date.parse(iso);
    if (!Number.isFinite(atMs) || atMs < startMs - 60_000 || atMs > endMs) return;
    const id = `${task.pfcId}:${kind}`;
    if (seen.has(id)) return;
    seen.add(id);
    items.push({
      id,
      task_id: task.pfcId,
      kind,
      at: iso,
      title: truncate(task.title, 120),
    });
  };
  for (const task of tasks) {
    if (task.done || task.archived || task.repeatVirtual) continue;
    if (task.remindAt) {
      const ms = Date.parse(task.remindAt);
      if (Number.isFinite(ms)) push(task, 'alarm', new Date(ms).toISOString());
    }
    if (task.scheduled) push(task, 'start', localDateTimeToIso(task.scheduled, task.scheduledTime, '09:00'));
    if (task.due) push(task, 'due', localDateTimeToIso(task.due, task.dueTime, '18:00'));
  }
  items.sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || a.id.localeCompare(b.id));
  return {
    window_start: now.toISOString(),
    window_end: end.toISOString(),
    items: items.slice(0, MAX_REMINDERS),
  };
}

/** 构建可上传 Hub 的白名单计划摘要；不包含任务备注、附件、坐标、通知正文或语音转写。 */
export function buildPlanContextPayload(
  tasks: readonly Task[],
  options: {
    projects?: readonly string[];
    tags?: readonly string[];
    now?: Date;
  } = {},
): HubPlanContextPayload {
  const now = options.now ?? new Date();
  const today = localDateStr(now);
  const in7 = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);
  const in7Str = localDateStr(in7);
  const real = tasks.filter((t) => !t.repeatVirtual);
  const openTasks = real.filter((t) => !t.done && !t.archived);
  const doneCount = real.filter((t) => t.done && !t.archived).length;
  const overdueCount = openTasks.filter((t) => Boolean(t.due && t.due < today)).length;
  const todayCount = openTasks.filter((t) => t.scheduled === today || t.due === today).length;
  const upcoming7 = openTasks.filter((t) => {
    const day = t.scheduled || t.due;
    return Boolean(day && day > today && day <= in7Str);
  }).length;
  const highOpen = openTasks.filter((t) => t.priority === 'high').length;

  const sorted = [...openTasks].sort((a, b) => {
    const ka = a.due || a.scheduled || '9999-99-99';
    const kb = b.due || b.scheduled || '9999-99-99';
    return ka.localeCompare(kb) || a.pfcId.localeCompare(b.pfcId);
  });

  const planTasks: HubPlanTask[] = sorted.slice(0, MAX_PLAN_TASKS).map((t) => ({
    id: t.pfcId,
    title: truncate(t.title, 120),
    project: t.project ? truncate(t.project, 80) : null,
    priority: t.priority,
    scheduled: t.scheduled ?? null,
    due: t.due ?? null,
    scheduled_time: t.scheduledTime ?? null,
    due_time: t.dueTime ?? null,
    time_estimate: typeof t.timeEstimate === 'number' && Number.isFinite(t.timeEstimate) && t.timeEstimate > 0
      ? Math.min(1440, Math.round(t.timeEstimate))
      : null,
    tags: (t.tags ?? []).slice(0, 8).map((tag) => truncate(tag, 40)),
    done: false,
    overdue: Boolean(t.due && t.due < today),
  }));

  const projectSet = new Set<string>();
  for (const p of options.projects ?? []) if (p) projectSet.add(p);
  for (const t of real) if (t.project) projectSet.add(t.project);
  const tagSet = new Set<string>();
  for (const tag of options.tags ?? []) if (tag) tagSet.add(tag);
  for (const t of real) for (const tag of t.tags ?? []) if (tag) tagSet.add(tag);

  const payload: HubPlanContextPayload = {
    generated_at: now.toISOString(),
    source: 'obsidian-plugin',
    summary: {
      total: real.length,
      open: openTasks.length,
      done: doneCount,
      overdue: overdueCount,
      today: todayCount,
      upcoming_7d: upcoming7,
      high_priority_open: highOpen,
    },
    tasks: planTasks,
    projects: [...projectSet].slice(0, 60),
    tags: [...tagSet].slice(0, 80),
  };

  // 极端长标题/大量标签时裁剪任务列表，确保请求体不超过 Hub 的 64KB 限制。
  while (payload.tasks.length > 1 && new TextEncoder().encode(JSON.stringify(payload)).length > MAX_PLAN_CONTEXT_BYTES) {
    payload.tasks.pop();
  }
  return payload;
}

export interface HubSyncResult {
  reminders: number;
  plan_context_tasks: number;
  profile_documents?: number;
}

async function putJson(baseUrl: string, token: string, path: string, body: unknown, timeoutMs: number): Promise<unknown> {
  const fetchFn = (globalThis as unknown as { fetch?: typeof fetch }).fetch;
  if (typeof fetchFn !== 'function') throw new Error('当前环境不支持网络请求');
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    const resp = await fetchFn(`${baseUrl.replace(/\/+$/, '')}${path}`, {
      method: 'PUT',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(body),
      signal: controller?.signal,
    });
    const data = (await resp.json().catch(() => ({}))) as unknown;
    if (!resp.ok) {
      const err = (data as { error?: { message?: string; code?: string } })?.error;
      throw new Error(err?.message || `${path} 失败（HTTP ${resp.status}）`);
    }
    return data;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** 推送提醒计划、计划摘要与可选画像摘要到 Hub；任一失败抛错，由调用方决定重试时机。 */
export async function pushHubPlanSync(
  baseUrl: string,
  token: string,
  payloads: {
    reminders: HubRemindersPayload;
    planContext: HubPlanContextPayload;
    profileContext?: HubProfileContextPayload;
  },
  timeoutMs = 6000,
): Promise<HubSyncResult> {
  await putJson(baseUrl, token, '/api/v1/reminders', payloads.reminders, timeoutMs);
  await putJson(baseUrl, token, '/api/v1/plan-context', payloads.planContext, timeoutMs);
  const result: HubSyncResult = {
    reminders: payloads.reminders.items.length,
    plan_context_tasks: payloads.planContext.tasks.length,
  };
  if (payloads.profileContext) {
    await putJson(baseUrl, token, '/api/v1/profile-context', payloads.profileContext, timeoutMs);
    result.profile_documents = payloads.profileContext.documents.length;
  }
  return result;
}