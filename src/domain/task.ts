import { TaskValidationError } from './errors';

/**
 * 领域模型：任务（v0.1.0 纯本地 Todo，对齐 Super Productivity 语义）。
 *
 * 持久化格式（见 01 §0.1 / §4.1）：
 *   - [ ] 标题 #标签 ⏳ 计划日期 📅 截止日期 %% pfc: {JSON} %%
 *   - 复选框是完成状态唯一依据；completedAt 只在 completed=done 时保留。
 *   - 子任务仅一层（parent 指向顶层任务的 pfc_id）。
 *   - 文件行顺序即任务顺序（含子任务紧跟父任务）。
 */

export const DEFAULT_TASK_FILE = 'PFC/Todo.md';

export const PRIORITIES = ['high', 'medium', 'low'] as const;
export type Priority = (typeof PRIORITIES)[number];

export const REPEAT_RULES = ['daily', 'weekdays', 'weekly', 'monthly', 'yearly', 'lunarYearly'] as const;
export type RepeatRule = (typeof REPEAT_RULES)[number];
export const REPEAT_LABELS: Record<RepeatRule, string> = {
  daily: '每天',
  weekdays: '工作日',
  weekly: '每周',
  monthly: '每月',
  yearly: '每年',
  lunarYearly: '农历年',
};

/** SP 风格高级重复配置（存于任务行 pfc 元数据 `repeatCfg`，保持 Markdown 可读与旧版兼容）。 */
export type RepeatCycle = 'day' | 'week' | 'month' | 'year' | 'lunarYear';
export type RepeatQuickSetting = 'daily' | 'weekdays' | 'weekly' | 'monthly' | 'yearly' | 'lunarYearly' | 'custom';
export type RepeatFallBehind = 'KEEP' | 'LATEST' | 'WAIT';
export interface RepeatCfg {
  quickSetting: RepeatQuickSetting;
  repeatEvery: number;
  repeatCycle: RepeatCycle;
  /** 0=周日 … 6=周六；weekly/custom 使用。 */
  weekdays: number[];
  /** monthly nth weekday：第 n 个星期几（1-5）。 */
  monthlyWeekOfMonth: number | null;
  monthlyWeekday: number | null;
  startDate: string | null;
  repeatUntilDay: string | null;
  isPaused: boolean;
  resumeOnDay: string | null;
  fallBehind: RepeatFallBehind;
  /** 完成后按“实际完成日”重新计算下一次（否则按计划日期推进）。 */
  afterCompletion: boolean;
  priority: Priority | null;
  defaultEstimate: number | null;
  deadlineOffsetDays: number | null;
  notes: string;
  shouldInheritSubtasks: boolean;
}

export interface TaskAttachment {
  id: string;
  type: 'image' | 'file' | 'link';
  title: string;
  /** Vault 内相对路径（本地文件/图片）。 */
  path?: string;
  /** 外链条目 URL。 */
  url?: string;
  /** 可读 data URL（仅无附件服务时兜底预览，不落盘）。 */
  dataUrl?: string;
  created?: string;
}

/** 工作日志（计时停止时追加分段记录；同一天可有多段）。 */
export interface WorkLogEntry {
  date: string;
  minutes: number;
  at?: string;
}

/** 单段工作日志是否达到计入阈值（低于阈值只保留记录，不计入用时/统计）。 */
export function isWorklogEntryCounted(entry: Pick<WorkLogEntry, 'minutes'>, minMinutes = 0): boolean {
  return Number.isFinite(entry.minutes) && entry.minutes > 0 && entry.minutes >= Math.max(0, minMinutes);
}

export const DEFAULT_REPEAT_CFG: RepeatCfg = {
  quickSetting: 'daily',
  repeatEvery: 1,
  repeatCycle: 'day',
  weekdays: [],
  monthlyWeekOfMonth: null,
  monthlyWeekday: null,
  startDate: null,
  repeatUntilDay: null,
  isPaused: false,
  resumeOnDay: null,
  fallBehind: 'KEEP',
  afterCompletion: false,
  priority: null,
  defaultEstimate: null,
  deadlineOffsetDays: null,
  notes: '',
  shouldInheritSubtasks: false,
};

export function repeatCfgForRule(rule: RepeatRule | null): RepeatCfg | null {
  if (!rule) return null;
  const base = { ...DEFAULT_REPEAT_CFG };
  if (rule === 'daily') return { ...base, quickSetting: 'daily', repeatEvery: 1, repeatCycle: 'day' };
  if (rule === 'weekdays') return { ...base, quickSetting: 'weekdays', repeatEvery: 1, repeatCycle: 'week', weekdays: [1, 2, 3, 4, 5] };
  if (rule === 'weekly') return { ...base, quickSetting: 'weekly', repeatEvery: 1, repeatCycle: 'week', weekdays: [] };
  if (rule === 'monthly') return { ...base, quickSetting: 'monthly', repeatEvery: 1, repeatCycle: 'month' };
  if (rule === 'lunarYearly') return { ...base, quickSetting: 'lunarYearly', repeatEvery: 1, repeatCycle: 'lunarYear' };
  return { ...base, quickSetting: 'yearly', repeatEvery: 1, repeatCycle: 'year' };
}

export function normalizeRepeatCfg(value: unknown): RepeatCfg | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'object' || Array.isArray(value)) return null;
  const o = value as Record<string, unknown>;
  const quick = ['daily', 'weekdays', 'weekly', 'monthly', 'yearly', 'lunarYearly', 'custom'].includes(String(o.quickSetting))
    ? (o.quickSetting as RepeatQuickSetting)
    : 'custom';
  const cycle = ['day', 'week', 'month', 'year', 'lunarYear'].includes(String(o.repeatCycle))
    ? (o.repeatCycle as RepeatCycle)
    : 'day';
  const intIn = (v: unknown, min: number, max: number, fallback: number): number => {
    const n = typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : fallback;
    return Math.min(max, Math.max(min, n));
  };
  const dateOrNull = (v: unknown): string | null => (typeof v === 'string' && isValidDateString(v) ? v : null);
  return {
    quickSetting: quick,
    repeatEvery: intIn(o.repeatEvery, 1, 999, 1),
    repeatCycle: cycle,
    weekdays: Array.isArray(o.weekdays)
      ? [...new Set(o.weekdays.filter((d): d is number => typeof d === 'number' && Number.isInteger(d) && d >= 0 && d <= 6))].sort()
      : [],
    monthlyWeekOfMonth: o.monthlyWeekOfMonth == null ? null : intIn(o.monthlyWeekOfMonth, 1, 5, 1),
    monthlyWeekday: o.monthlyWeekday == null ? null : intIn(o.monthlyWeekday, 0, 6, 0),
    startDate: dateOrNull(o.startDate),
    repeatUntilDay: dateOrNull(o.repeatUntilDay),
    isPaused: o.isPaused === true,
    resumeOnDay: dateOrNull(o.resumeOnDay),
    fallBehind: o.fallBehind === 'LATEST' || o.fallBehind === 'WAIT' ? o.fallBehind : 'KEEP',
    afterCompletion: o.afterCompletion === true,
    priority: isValidPriority(o.priority) ? o.priority : null,
    defaultEstimate:
      typeof o.defaultEstimate === 'number' && Number.isFinite(o.defaultEstimate) && o.defaultEstimate >= 0
        ? Math.round(o.defaultEstimate * 100) / 100
        : null,
    deadlineOffsetDays:
      typeof o.deadlineOffsetDays === 'number' && Number.isFinite(o.deadlineOffsetDays) && o.deadlineOffsetDays >= 0
        ? Math.round(o.deadlineOffsetDays)
        : null,
    notes: typeof o.notes === 'string' ? normalizeNotes(o.notes) : '',
    shouldInheritSubtasks: o.shouldInheritSubtasks === true,
  };
}

export function normalizeAttachments(value: unknown): TaskAttachment[] {
  if (!Array.isArray(value)) return [];
  const out: TaskAttachment[] = [];
  for (const raw of value) {
    if (raw === null || typeof raw !== 'object') continue;
    const o = raw as Record<string, unknown>;
    const type = o.type === 'image' || o.type === 'file' || o.type === 'link' ? o.type : 'file';
    const id = typeof o.id === 'string' && o.id.trim() ? o.id.trim() : '';
    const title = typeof o.title === 'string' && o.title.trim() ? o.title.trim() : '';
    const path = typeof o.path === 'string' && o.path.trim() ? o.path.trim() : undefined;
    const url = typeof o.url === 'string' && o.url.trim() ? o.url.trim() : undefined;
    const dataUrl = typeof o.dataUrl === 'string' && o.dataUrl.startsWith('data:') ? o.dataUrl : undefined;
    if (!title && !path && !url) continue;
    if (type === 'link' && !url) continue;
    if (type !== 'link' && !path && !dataUrl) continue;
    out.push({
      id: id || `att_${out.length + 1}`,
      type,
      title: title || path || url || '附件',
      ...(path ? { path } : {}),
      ...(url ? { url } : {}),
      ...(dataUrl ? { dataUrl } : {}),
      ...(typeof o.created === 'string' ? { created: o.created } : {}),
    });
  }
  return out;
}

export function normalizeWorklog(value: unknown): WorkLogEntry[] {
  if (!Array.isArray(value)) return [];
  const out: WorkLogEntry[] = [];
  for (const raw of value) {
    if (raw === null || typeof raw !== 'object') continue;
    const o = raw as Record<string, unknown>;
    if (typeof o.date !== 'string' || !isValidDateString(o.date)) continue;
    const minutes = typeof o.minutes === 'number' && Number.isFinite(o.minutes) && o.minutes > 0 ? Math.round(o.minutes * 100) / 100 : 0;
    if (minutes <= 0) continue;
    out.push({ date: o.date, minutes, ...(typeof o.at === 'string' ? { at: o.at } : {}) });
  }
  return out;
}

export function worklogMinutes(task: Pick<Task, 'worklog'>, minMinutes = 0): number {
  return Math.round(
    (task.worklog ?? [])
      .filter((e) => isWorklogEntryCounted(e, minMinutes))
      .reduce((s, e) => s + e.minutes, 0) * 100,
  ) / 100;
}

export interface Task {
  /** 稳定 ID（写入 JSON 元数据键 `pfc_id`）。 */
  pfcId: string;
  title: string;
  project: string | null;
  priority: Priority | null;
  /** 计划日期 YYYY-MM-DD（⏳）。 */
  scheduled: string | null;
  /** 截止日期 YYYY-MM-DD（📅）。 */
  due: string | null;
  tags: string[];
  /** 创建时间 ISO-8601；遗留无元数据任务读取时为 null，修改时回填。 */
  created: string | null;
  /** 完成时间 ISO-8601；仅 done=true 时非 null（复选框为完成状态唯一依据）。 */
  completedAt: string | null;
  /** 父任务 pfc_id；null 为顶层任务；仅一层。 */
  parent: string | null;
  /** 完成状态（来自 Markdown 复选框）。 */
  done: boolean;
  /** 任务备注（Markdown；支持 - [ ] 清单行）。缺省视为空串。 */
  notes?: string;
  /** 估时（分钟）；缺省 0。 */
  timeEstimate?: number;
  /** 已用时（分钟）；缺省 0。 */
  timeSpent?: number;
  /** 计划时刻 HH:MM（与 scheduled 搭配）；缺省 null。 */
  scheduledTime?: string | null;
  /** 截止时刻 HH:MM（与 due 搭配）；缺省 null。 */
  dueTime?: string | null;
  /** 重复规则；完成后自动生成下一次任务。缺省 null。 */
  repeat?: RepeatRule | null;
  /** 提醒时间 ISO-8601；缺省 null。 */
  remindAt?: string | null;
  /** 项目内分组（Sections）ID；缺省 null。 */
  sectionId?: string | null;
  /** 标记为不做（仍计入完成，但与普通完成区分；缺省未设置）。 */
  wontDo?: boolean;
  /** 已完成并被“完成一天”归档（不再出现在活动视图；Markdown 行原位保留）。 */
  archived?: boolean;
  /** 高级重复配置（SP RepeatCfg；与 repeat 共存，repeat 保留兼容标签）。 */
  repeatCfg?: RepeatCfg | null;
  /** 仅视图投影使用：重复任务预生成的未来虚拟实例标记（不写入 Markdown）。 */
  repeatVirtual?: boolean;
  /** 仅视图投影使用：该虚拟实例对应的日期 YYYY-MM-DD。 */
  repeatVirtualDate?: string;
  /** 任务附件（本地图片/文件路径或链接；存于 pfc 元数据）。 */
  attachments?: TaskAttachment[];
  /** 工作日志（分段保留每次计时；同一天可有多段）。 */
  worklog?: WorkLogEntry[];
}

export interface NewTaskInput {
  title: string;
  project?: string | null;
  priority?: Priority | null;
  scheduled?: string | null;
  due?: string | null;
  tags?: string[];
  done?: boolean;
  notes?: string;
  timeEstimate?: number;
  timeSpent?: number;
  scheduledTime?: string | null;
  dueTime?: string | null;
  repeat?: RepeatRule | null;
  remindAt?: string | null;
  sectionId?: string | null;
  wontDo?: boolean;
  repeatCfg?: RepeatCfg | null;
  attachments?: TaskAttachment[];
  worklog?: WorkLogEntry[];
}

export interface TaskPatch {
  title?: string;
  project?: string | null;
  priority?: Priority | null;
  scheduled?: string | null;
  due?: string | null;
  tags?: string[];
  notes?: string;
  timeEstimate?: number;
  timeSpent?: number;
  scheduledTime?: string | null;
  dueTime?: string | null;
  repeat?: RepeatRule | null;
  remindAt?: string | null;
  sectionId?: string | null;
  wontDo?: boolean;
  archived?: boolean;
  repeatCfg?: RepeatCfg | null;
  attachments?: TaskAttachment[];
  worklog?: WorkLogEntry[];
}

export type AddPlacement =
  | { at: 'top' }
  | { at: 'bottom' }
  | { at: 'child'; parentId: string };

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** 严格校验 YYYY-MM-DD 且为真实存在的公历日期。 */
export function isValidDateString(value: string): boolean {
  if (typeof value !== 'string') return false;
  const m = DATE_RE.exec(value);
  if (!m) return false;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const d = new Date(Date.UTC(year, month - 1, day));
  return (
    d.getUTCFullYear() === year &&
    d.getUTCMonth() === month - 1 &&
    d.getUTCDate() === day
  );
}

export function isValidPriority(value: unknown): value is Priority {
  return value === 'high' || value === 'medium' || value === 'low';
}

export function normalizeDate(value: string | null | undefined, field: string): string | null {
  if (value === null || value === undefined || value === '') return null;
  if (!isValidDateString(value)) {
    throw new TaskValidationError(`${field} 不是合法日期（需 YYYY-MM-DD）：${String(value)}`);
  }
  return value;
}

export function normalizePriority(value: unknown): Priority | null {
  if (value === null || value === undefined || value === '') return null;
  if (!isValidPriority(value)) {
    throw new TaskValidationError(`非法优先级（仅 high / medium / low）：${String(value)}`);
  }
  return value;
}

export function normalizeProject(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const trimmed = String(value).trim();
  return trimmed === '' ? null : trimmed;
}

/** 标签规范化：去首尾空白、去前导 #、去空、去重并保持顺序；含空白视为非法。 */
export function normalizeTags(tags: readonly string[] | null | undefined): string[] {
  if (!tags) return [];
  const out: string[] = [];
  for (const raw of tags) {
    const cleaned = String(raw).trim().replace(/^#+/, '');
    if (!cleaned) continue;
    if (/\s/.test(cleaned)) {
      throw new TaskValidationError(`标签不能包含空白：${JSON.stringify(raw)}`);
    }
    if (!out.includes(cleaned)) out.push(cleaned);
  }
  return out;
}

export function isValidRepeatRule(value: unknown): value is RepeatRule {
  return typeof value === 'string' && (REPEAT_RULES as readonly string[]).includes(value);
}

export function normalizeNotes(value: unknown): string {
  if (value === null || value === undefined) return '';
  return String(value).replace(/\r\n?/g, '\n');
}

const TIME_OF_DAY_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

export function isValidTimeOfDay(value: unknown): value is string {
  return typeof value === 'string' && TIME_OF_DAY_RE.test(value);
}

export function normalizeTimeOfDay(value: string | null | undefined, field: string): string | null {
  if (value === null || value === undefined || value === '') return null;
  if (!isValidTimeOfDay(value)) {
    throw new TaskValidationError(`${field} 不是合法时刻（需 HH:MM）：${String(value)}`);
  }
  return value;
}

/** 估时/已用时（分钟）：负数/非数字非法；空值按 0。 */
export function normalizeMinutes(value: unknown, field: string): number {
  if (value === null || value === undefined || value === '') return 0;
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num) || num < 0) {
    throw new TaskValidationError(`${field} 必须是非负分钟数：${String(value)}`);
  }
  return Math.round(num * 100) / 100;
}

export function normalizeRepeat(value: unknown): RepeatRule | null {
  if (value === null || value === undefined || value === '') return null;
  if (!isValidRepeatRule(value)) {
    throw new TaskValidationError(`非法重复规则（仅 ${REPEAT_RULES.join(' / ')}）：${String(value)}`);
  }
  return value;
}

export function normalizeRemindAt(value: string | null | undefined): string | null {
  if (value === null || value === undefined || value === '') return null;
  const time = new Date(value).getTime();
  if (!Number.isFinite(time)) {
    throw new TaskValidationError(`提醒时间不是合法时间：${String(value)}`);
  }
  return new Date(time).toISOString();
}

export function normalizeSectionId(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const trimmed = String(value).trim();
  return trimmed === '' ? null : trimmed;
}

/** 便利读取器：新字段的缺省值。 */
export function taskNotes(task: Task): string {
  return task.notes ?? '';
}
export function taskEstimate(task: Task): number {
  return task.timeEstimate ?? 0;
}
export function taskSpent(task: Task): number {
  return task.timeSpent ?? 0;
}

export function normalizeTitle(value: string): string {
  const title = String(value ?? '').replace(/[\r\n]+/g, ' ').trim();
  if (!title) {
    throw new TaskValidationError('任务标题不能为空');
  }
  return title;
}

export function cloneTask(task: Task): Task {
  return {
    ...task,
    tags: [...task.tags],
    ...(task.repeatCfg ? { repeatCfg: { ...task.repeatCfg, weekdays: [...task.repeatCfg.weekdays] } } : {}),
    ...(task.attachments ? { attachments: task.attachments.map((a) => ({ ...a })) } : {}),
    ...(task.worklog ? { worklog: task.worklog.map((w) => ({ ...w })) } : {}),
  };
}

export interface CreateTaskContext {
  nowIso: string;
  id: string;
  parent?: string | null;
}

/** 新建任务（纯函数，不写盘）；默认未完成、无日期、无项目、无标签。 */
export function createTask(input: NewTaskInput, ctx: CreateTaskContext): Task {
  const done = input.done === true;
  const task: Task = {
    pfcId: ctx.id,
    title: normalizeTitle(input.title),
    project: normalizeProject(input.project),
    priority: normalizePriority(input.priority),
    scheduled: normalizeDate(input.scheduled, 'scheduled'),
    due: normalizeDate(input.due, 'due'),
    tags: normalizeTags(input.tags),
    created: ctx.nowIso,
    completedAt: done ? ctx.nowIso : null,
    parent: ctx.parent ?? null,
    done,
  };
  // 新扩展字段按需写入，旧任务对象形状保持兼容（未提供时省略键）
  if (input.notes !== undefined) task.notes = normalizeNotes(input.notes);
  if (input.timeEstimate !== undefined) task.timeEstimate = normalizeMinutes(input.timeEstimate, 'timeEstimate');
  if (input.timeSpent !== undefined) task.timeSpent = normalizeMinutes(input.timeSpent, 'timeSpent');
  if (input.scheduledTime !== undefined) task.scheduledTime = normalizeTimeOfDay(input.scheduledTime, 'scheduledTime');
  if (input.dueTime !== undefined) task.dueTime = normalizeTimeOfDay(input.dueTime, 'dueTime');
  if (input.repeat !== undefined) task.repeat = normalizeRepeat(input.repeat);
  if (input.remindAt !== undefined) task.remindAt = normalizeRemindAt(input.remindAt);
  if (input.sectionId !== undefined) task.sectionId = normalizeSectionId(input.sectionId);
  if (input.wontDo !== undefined) task.wontDo = input.wontDo === true;
  const cfg = normalizeRepeatCfg(input.repeatCfg);
  if (cfg) task.repeatCfg = cfg;
  const atts = normalizeAttachments(input.attachments);
  if (atts.length > 0) task.attachments = atts;
  const wl = normalizeWorklog(input.worklog);
  if (wl.length > 0) task.worklog = wl;
  return task;
}
