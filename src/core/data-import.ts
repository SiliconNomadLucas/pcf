import { isValidDateString, PRIORITIES, type Priority, type RepeatRule } from '../domain/task';
import { formatLocalDate, parseQuickAddV2 } from '../domain/sp-views';

/**
 * 插件端「导入数据」解析与合并（纯逻辑，无 IO）。
 *
 * 支持四种来源，自动识别：
 *   1. PFC 全量备份 JSON（`format: "pfc-backup"`）——恢复设置 + 覆盖任务文件；
 *   2. 任务 JSON：数组 `[{title, done?, notes?, scheduled?, due?, project?, tags?, timeEstimate?, priority?}]`
 *      或 `{ tasks: [...] }`；
 *   3. Super Productivity 导出 JSON（`{ data: { task: { entities }, tag, project } }`）；
 *   4. Markdown 清单 / 纯文本：每行一条，支持 `- [ ]` / `- [x]` / `1.` / 纯文本行，
 *      并复用 PFC 短语法（`#标签 +项目 @today !YYYY-MM-DD ~30m` 等）。
 *
 * 任务类导入一律「追加合并」：按规范化标题去重（对现有任务 + 导入内容自身），
 * 不会覆盖或删除已有任务。
 */

export interface ImportTaskDraft {
  title: string;
  done?: boolean;
  notes?: string;
  scheduled?: string | null;
  due?: string | null;
  scheduledTime?: string | null;
  dueTime?: string | null;
  project?: string | null;
  tags?: string[];
  priority?: Priority | null;
  timeEstimate?: number;
  repeat?: RepeatRule | null;
}

export type ImportSource = 'json' | 'super-productivity' | 'markdown' | 'text';

export type ParsedImport =
  | { kind: 'backup'; settingsIncluded: boolean }
  | { kind: 'tasks'; source: ImportSource; tasks: ImportTaskDraft[]; skipped: number };

export interface ImportPreviewCounts {
  /** 实际会新增的任务数。 */
  toAdd: ImportTaskDraft[];
  /** 与现有任务或导入内容自身重复而跳过的数量。 */
  duplicates: number;
}

function normalizeTitleKey(title: string): string {
  return title.replace(/\s+/g, ' ').trim().toLowerCase();
}

function cleanTitle(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  let t = raw.replace(/\r?\n/g, ' ').trim();
  // 去掉可能残留的 Markdown 复选框前缀与列表符号
  t = t.replace(/^(?:[-*+]\s+)?\[[ xX]\]\s*/, '').replace(/^[-*+]\s+/, '').trim();
  if (t.length > 300) t = t.slice(0, 300).trim();
  return t;
}

function normalizeTagList(raw: unknown): string[] {
  let list: string[] = [];
  if (Array.isArray(raw)) {
    list = raw.filter((x): x is string => typeof x === 'string');
  } else if (typeof raw === 'string') {
    list = raw.split(/[,，\s]+/);
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of list) {
    const tag = item.trim().replace(/^#+/, '');
    if (!tag) continue;
    const key = tag.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(tag);
  }
  return out;
}

function normalizePriorityValue(raw: unknown): Priority | null {
  if (typeof raw !== 'string') return null;
  const v = raw.trim().toLowerCase();
  if (v === 'high' || v === '高' || v === 'urgent' || v === 'p1') return 'high';
  if (v === 'medium' || v === 'med' || v === '中' || v === 'p2') return 'medium';
  if (v === 'low' || v === '低' || v === 'p3') return 'low';
  return (PRIORITIES as readonly string[]).includes(v) ? (v as Priority) : null;
}

function normalizeDateValue(raw: unknown): string | null {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    // 毫秒时间戳（如 SP 的 dueWithTime）
    const d = new Date(raw);
    if (!Number.isNaN(d.getTime())) return formatLocalDate(d);
    return null;
  }
  if (typeof raw !== 'string') return null;
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(raw.trim());
  if (!m) return null;
  return isValidDateString(m[1]) ? m[1] : null;
}

function normalizeTimeValue(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const m = /^([01]\d|2[0-3]):([0-5]\d)/.exec(raw.trim());
  return m ? `${m[1]}:${m[2]}` : null;
}

function normalizeMinutesValue(raw: unknown): number | undefined {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) return undefined;
  return Math.max(1, Math.round(raw));
}

function normalizeNotesValue(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const text = raw.replace(/\r\n?/g, '\n').trim();
  return text ? text : undefined;
}

function normalizeStringValue(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const v = raw.trim();
  return v ? v : null;
}

function mapGenericTaskItem(raw: unknown): ImportTaskDraft | null {
  if (typeof raw === 'string') {
    const title = cleanTitle(raw);
    return title ? { title } : null;
  }
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const title = cleanTitle(obj.title ?? obj.task ?? obj.name ?? obj.text ?? obj.content);
  if (!title) return null;
  const doneRaw = obj.done ?? obj.completed ?? obj.isDone;
  const status = typeof obj.status === 'string' ? obj.status.toLowerCase() : '';
  const done = doneRaw === true || status === 'done' || status === 'completed';
  const draft: ImportTaskDraft = { title };
  if (done) draft.done = true;
  const notes = normalizeNotesValue(obj.notes ?? obj.note ?? obj.description ?? obj.detail);
  if (notes) draft.notes = notes;
  const scheduled = normalizeDateValue(obj.scheduled ?? obj.scheduledDay ?? obj.planDate ?? obj.date);
  if (scheduled) draft.scheduled = scheduled;
  const due = normalizeDateValue(obj.due ?? obj.dueDay ?? obj.dueDate ?? obj.deadline ?? obj.dueWithTime);
  if (due) draft.due = due;
  const scheduledTime = normalizeTimeValue(obj.scheduledTime ?? (typeof obj.dueWithTime === 'number' ? new Date(obj.dueWithTime) : undefined));
  if (scheduledTime && typeof obj.dueWithTime !== 'number') draft.scheduledTime = scheduledTime;
  if (scheduledTime && typeof obj.dueWithTime === 'number') draft.dueTime = scheduledTime;
  const project = normalizeStringValue(obj.project ?? obj.projectName)?.replace(/^\+/, '') ?? null;
  if (project) draft.project = project;
  const tags = normalizeTagList(obj.tags ?? obj.tagNames ?? obj.labels);
  if (tags.length > 0) draft.tags = tags;
  const priority = normalizePriorityValue(obj.priority);
  if (priority) draft.priority = priority;
  const estimate = normalizeMinutesValue(obj.timeEstimate ?? obj.estimate ?? obj.timeEstimateMinutes);
  if (estimate !== undefined) draft.timeEstimate = estimate;
  const repeat = typeof obj.repeat === 'string' && ['daily', 'weekdays', 'weekly', 'monthly', 'yearly', 'lunarYearly'].includes(obj.repeat)
    ? (obj.repeat as RepeatRule)
    : null;
  if (repeat) draft.repeat = repeat;
  return draft;
}

function isSuperProductivityExport(parsed: Record<string, unknown>): boolean {
  const data = parsed.data;
  if (!data || typeof data !== 'object') return false;
  const task = (data as Record<string, unknown>).task;
  if (!task || typeof task !== 'object') return false;
  const entities = (task as Record<string, unknown>).entities;
  return Boolean(entities && typeof entities === 'object' && !Array.isArray(entities));
}

/** 解析 Super Productivity 全量导出（data.task/tag/project entities）；子任务作为独立任务保留并在备注标注父任务。 */
function parseSuperProductivityExport(parsed: Record<string, unknown>): { tasks: ImportTaskDraft[]; skipped: number } {
  const data = parsed.data as Record<string, unknown>;
  const taskEntities = ((data.task as Record<string, unknown>).entities ?? {}) as Record<string, Record<string, unknown>>;
  const tagEntities = (((data.tag as Record<string, unknown> | undefined)?.entities) ?? {}) as Record<string, Record<string, unknown>>;
  const projectEntities = (((data.project as Record<string, unknown> | undefined)?.entities) ?? {}) as Record<string, Record<string, unknown>>;
  const tasks: ImportTaskDraft[] = [];
  let skipped = 0;
  const parentTitleById = new Map<string, string>();
  for (const [id, ent] of Object.entries(taskEntities)) {
    if (!ent || typeof ent !== 'object') continue;
    if (ent.parentId) {
      const p = taskEntities[String(ent.parentId)];
      const pt = p ? cleanTitle(p.title) : '';
      if (pt) parentTitleById.set(id, pt);
    }
  }
  for (const [id, ent] of Object.entries(taskEntities)) {
    if (!ent || typeof ent !== 'object') continue;
    // 已删除/已归档任务不导入
    if (ent.isDeleted || ent._isDeleted || ent.archived) {
      skipped += 1;
      continue;
    }
    const title = cleanTitle(ent.title);
    if (!title) {
      skipped += 1;
      continue;
    }
    const draft: ImportTaskDraft = { title };
    if (ent.isDone === true) draft.done = true;
    let notes = normalizeNotesValue(ent.notes ?? ent.description) ?? '';
    const parentTitle = parentTitleById.get(id);
    if (parentTitle) {
      notes = notes ? `父任务：${parentTitle}\n\n${notes}` : `父任务：${parentTitle}`;
    }
    if (notes) draft.notes = notes;
    const dueWithTime = typeof ent.dueWithTime === 'number' ? ent.dueWithTime : null;
    const dueDay = normalizeDateValue(ent.dueDay);
    if (dueDay) draft.due = dueDay;
    else if (dueWithTime !== null) {
      const d = normalizeDateValue(dueWithTime);
      if (d) draft.due = d;
      const t = normalizeTimeValue(new Date(dueWithTime).toTimeString().slice(0, 5));
      if (t) draft.dueTime = t;
    }
    if (typeof ent.timeEstimate === 'number' && ent.timeEstimate > 0) {
      draft.timeEstimate = Math.max(1, Math.round(ent.timeEstimate / 60000));
    }
    if (typeof ent.timeSpent === 'number' && ent.timeSpent > 0) {
      // Task Draft 没有 timeSpent 字段时由调用方忽略；保留在备注即可
    }
    const tagIds = Array.isArray(ent.tagIds) ? ent.tagIds : [];
    const tags = tagIds
      .map((tid) => normalizeStringValue(tagEntities[String(tid)]?.title))
      .filter((x): x is string => Boolean(x));
    if (tags.length > 0) draft.tags = normalizeTagList(tags);
    const projectId = normalizeStringValue(ent.projectId);
    const projectName = projectId ? normalizeStringValue(projectEntities[projectId]?.title) : null;
    if (projectName) draft.project = projectName;
    tasks.push(draft);
  }
  return { tasks, skipped };
}

const BULLET_RE = /^\s*(?:[-*+•]|\d+[.)])\s+(?:\[([ xX✓])\]\s*)?(.*)$/;
const CHECKBOX_ONLY_RE = /^\s*\[([ xX✓])\]\s+(.*)$/;
const SKIP_LINE_RE = /^\s*(?:#{1,6}\s|```|~~~|---+\s*$|\*\*\*+\s*$|<!--|-->|\|)/;
const FRONTMATTER_BOUNDARY = /^---\s*$/;

function stripCheckboxDone(raw: string): { done: boolean; body: string } {
  const s = raw.trim();
  if (!s) return { done: false, body: '' };
  const bullet = BULLET_RE.exec(raw);
  if (bullet) {
    return { done: Boolean(bullet[1] && bullet[1].trim()), body: bullet[2].trim() };
  }
  const cb = CHECKBOX_ONLY_RE.exec(raw);
  if (cb) return { done: Boolean(cb[1] && cb[1].trim()), body: cb[2].trim() };
  return { done: false, body: s.replace(/^[-*+•]\s*/, '').trim() };
}

function parseMarkdownTaskLine(raw: string, today: string): ImportTaskDraft | null {
  const { done, body } = stripCheckboxDone(raw);
  if (!body) return null;
  const parsed = parseQuickAddV2(body, today, { naturalLanguage: false, urls: true });
  const title = cleanTitle(parsed.title || body);
  if (!title) return null;
  const draft: ImportTaskDraft = { title };
  if (done) draft.done = true;
  if (parsed.tags && parsed.tags.length > 0) draft.tags = normalizeTagList(parsed.tags);
  if (parsed.project) draft.project = parsed.project;
  if (parsed.scheduled) draft.scheduled = parsed.scheduled;
  if (parsed.due) draft.due = parsed.due;
  if (parsed.scheduledTime) draft.scheduledTime = parsed.scheduledTime;
  if (parsed.dueTime) draft.dueTime = parsed.dueTime;
  if (parsed.timeEstimate && parsed.timeEstimate > 0) draft.timeEstimate = parsed.timeEstimate;
  if (parsed.priority) draft.priority = parsed.priority;
  if (parsed.repeat) draft.repeat = parsed.repeat;
  return draft;
}

/** Markdown 清单 / 纯文本解析：含任务符号时只取符号行；否则逐行当任务。 */
function parseLooseText(text: string, today: string): { tasks: ImportTaskDraft[]; source: ImportSource; skipped: number } {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  // 跳过 YAML frontmatter
  let start = 0;
  if (lines.length > 1 && FRONTMATTER_BOUNDARY.test(lines[0])) {
    for (let i = 1; i < lines.length; i += 1) {
      if (FRONTMATTER_BOUNDARY.test(lines[i])) {
        start = i + 1;
        break;
      }
    }
  }
  // 跳过代码块
  const inFence = new Array<boolean>(lines.length).fill(false);
  let fence = false;
  for (let i = start; i < lines.length; i += 1) {
    if (/^\s*```/.test(lines[i])) {
      fence = !fence;
      inFence[i] = true;
      continue;
    }
    inFence[i] = fence;
  }
  let hasTaskMarkers = false;
  for (let i = start; i < lines.length; i += 1) {
    if (inFence[i]) continue;
    if (BULLET_RE.test(lines[i]) || CHECKBOX_ONLY_RE.test(lines[i])) {
      hasTaskMarkers = true;
      break;
    }
  }
  const tasks: ImportTaskDraft[] = [];
  let skipped = 0;
  for (let i = start; i < lines.length; i += 1) {
    if (inFence[i]) continue;
    const line = lines[i];
    if (!line.trim()) continue;
    if (SKIP_LINE_RE.test(line)) {
      if (hasTaskMarkers) skipped += 1;
      continue;
    }
    if (hasTaskMarkers && !BULLET_RE.test(line) && !CHECKBOX_ONLY_RE.test(line)) {
      // 清单模式下非符号行（如列表下的说明段落）不导入
      skipped += 1;
      continue;
    }
    const draft = parseMarkdownTaskLine(line, today);
    if (draft) tasks.push(draft);
    else skipped += 1;
  }
  return { tasks, source: hasTaskMarkers ? 'markdown' : 'text', skipped };
}

/**
 * 识别并解析导入文本。
 * @param today 逻辑日 YYYY-MM-DD（用于短语法 @today/@tomorrow）
 */
export function parseImportText(text: string, today: string): ParsedImport {
  const trimmed = (text ?? '').replace(/^\uFEFF/, '').trim();
  if (!trimmed) throw new Error('导入内容为空');
  const first = trimmed[0];
  if (first === '{' || first === '[') {
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      throw new Error('JSON 解析失败：请检查文件内容是否完整');
    }
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const obj = parsed as Record<string, unknown>;
      if (obj.format === 'pfc-backup') {
        return { kind: 'backup', settingsIncluded: Boolean(obj.settings && typeof obj.settings === 'object') };
      }
      if (isSuperProductivityExport(obj)) {
        const res = parseSuperProductivityExport(obj);
        if (res.tasks.length === 0) throw new Error('Super Productivity 导出文件中没有可导入的任务');
        return { kind: 'tasks', source: 'super-productivity', tasks: res.tasks, skipped: res.skipped };
      }
      if (Array.isArray(obj.tasks)) {
        return parseGenericTaskArray(obj.tasks, 'json');
      }
      if (Array.isArray(obj.items)) {
        return parseGenericTaskArray(obj.items, 'json');
      }
      throw new Error('无法识别的 JSON：需要 PFC 备份（format=pfc-backup）、任务数组或 Super Productivity 导出文件');
    }
    if (Array.isArray(parsed)) {
      return parseGenericTaskArray(parsed, 'json');
    }
    throw new Error('无法识别的 JSON：需要 PFC 备份、任务数组或 Super Productivity 导出文件');
  }
  const loose = parseLooseText(trimmed, today);
  if (loose.tasks.length === 0) throw new Error('没有识别到可导入的任务行');
  return { kind: 'tasks', source: loose.source, tasks: loose.tasks, skipped: loose.skipped };
}

function parseGenericTaskArray(list: unknown[], source: ImportSource): ParsedImport {
  const tasks: ImportTaskDraft[] = [];
  let skipped = 0;
  for (const item of list) {
    const draft = mapGenericTaskItem(item);
    if (draft) tasks.push(draft);
    else skipped += 1;
  }
  if (tasks.length === 0) throw new Error('JSON 中没有可导入的任务（每条任务至少需要 title 字段）');
  return { kind: 'tasks', source, tasks, skipped };
}

/** 计算合并时会新增的任务与重复跳过数量（不修改任何数据）。 */
export function planImportMerge(existingTitles: readonly string[], drafts: readonly ImportTaskDraft[]): ImportPreviewCounts {
  const seen = new Set<string>();
  for (const t of existingTitles) {
    const key = normalizeTitleKey(t);
    if (key) seen.add(key);
  }
  const toAdd: ImportTaskDraft[] = [];
  let duplicates = 0;
  for (const draft of drafts) {
    const key = normalizeTitleKey(draft.title);
    if (!key) continue;
    if (seen.has(key)) {
      duplicates += 1;
      continue;
    }
    seen.add(key);
    toAdd.push(draft);
  }
  return { toAdd, duplicates };
}

export function importSourceLabel(source: ImportSource): string {
  switch (source) {
    case 'json': return '任务 JSON';
    case 'super-productivity': return 'Super Productivity 导出';
    case 'markdown': return 'Markdown 清单';
    case 'text': return '纯文本清单';
  }
}