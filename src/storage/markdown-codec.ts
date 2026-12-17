import {
  cloneTask,
  isValidDateString,
  isValidRepeatRule,
  normalizeAttachments,
  normalizeNotes,
  normalizeRepeatCfg,
  normalizeTags,
  normalizeWorklog,
  type Priority,
  type RepeatCfg,
  type RepeatRule,
  type Task,
  type TaskAttachment,
  type WorkLogEntry,
} from '../domain/task';

/**
 * Markdown 任务文件编解码（v0.1.0 格式，纯逻辑、可单测）。
 *
 * 行格式（规范写法）：
 *   - [ ] 标题 #标签 ⏳ 2026-12-16 📅 2026-12-18 %% pfc: {...JSON...} %%
 *   - [x] 已完成的父任务 %% pfc: {...} %%
 *     - [ ] 一层子任务（缩进 2 空格，元数据 parent 指向父任务 pfc_id）%% pfc: {...} %%
 *
 * 规则：
 * - 复选框是完成状态唯一依据；未完成时 completedAt 一律视为 null。
 * - 行内 `#标签` / `⏳ 计划` / `📅 截止` 是结构化字段的可读镜像；日期以行内 emoji 为准、
 *   缺省回退 JSON；标签以 JSON `tags` 为准（无 JSON 时回退解析行尾 `#标签`）。
 * - 未修改的遗留行（无元数据 / 坏 JSON / 无 id）原样保留；被修改时才补写完整元数据。
 * - 非任务行（标题、段落、frontmatter、代码围栏内部、用户手写区）逐字节原样保留。
 * - 文件行顺序即任务顺序；子任务仅一层，孤儿缩进行降级为顶层任务而不丢内容。
 */

export type Eol = '\n' | '\r\n';

export interface RawLineEntry {
  kind: 'raw';
  raw: string;
}

export interface TaskLineEntry {
  kind: 'task';
  /** 原始行文本；未 dirty 时原样写回。 */
  raw: string;
  task: Task;
  /** 0 顶层；1 子任务。 */
  depth: 0 | 1;
  /** 原始行是否已带有效 pfc_id 元数据（false=遗留，修改时需回填）。 */
  persistedMeta: boolean;
  /** 需要按规范格式重写该行。 */
  dirty: boolean;
}

export type DocumentEntry = RawLineEntry | TaskLineEntry;

export interface TaskDocument {
  eol: Eol;
  trailingNewline: boolean;
  entries: DocumentEntry[];
}

export interface ParseContext {
  generateId: () => string;
  nowIso: string;
}

const TASK_LINE_RE = /^([ \t]*)([-*+])\s+\[([ xX])\](?:\s+(.*))?$/;
const META_RE = /\s*%%\s*pfc:\s*(\{[\s\S]*\})\s*%%\s*$/;
const SCHED_RE = /\s*⏳\uFE0F?\s*(\d{4}-\d{2}-\d{2})(?:\s+(\d{2}:\d{2}))?\s*$/;
const DUE_RE = /\s*📅\uFE0F?\s*(\d{4}-\d{2}-\d{2})(?:\s+(\d{2}:\d{2}))?\s*$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const TAG_RE = /(?:^|\s)#([^\s#]+)\s*$/;
const FENCE_RE = /^\s*(`{3,}|~{3,})/;

interface ParsedMeta {
  pfcId: string | null;
  project: string | null;
  priority: Priority | null;
  scheduled: string | null;
  due: string | null;
  tags: string[];
  created: string | null;
  completedAt: string | null;
  parent: string | null;
  notes: string;
  timeEstimate: number;
  timeSpent: number;
  scheduledTime: string | null;
  dueTime: string | null;
  repeat: RepeatRule | null;
  remindAt: string | null;
  sectionId: string | null;
  wontDo: boolean;
  archived: boolean;
  repeatCfg: RepeatCfg | null;
  attachments: TaskAttachment[];
  worklog: WorkLogEntry[];
}

function cleanString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}

function numberOrZero(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return 0;
  return Math.round(value * 100) / 100;
}

function parseMetaObject(raw: unknown): ParsedMeta | null {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const pfcId = cleanString(obj.pfc_id);
  const priority = obj.priority === 'high' || obj.priority === 'medium' || obj.priority === 'low'
    ? obj.priority
    : null;
  const scheduled = typeof obj.scheduled === 'string' && isValidDateString(obj.scheduled)
    ? obj.scheduled
    : null;
  const due = typeof obj.due === 'string' && isValidDateString(obj.due) ? obj.due : null;
  let tags: string[] = [];
  if (Array.isArray(obj.tags)) {
    const cleaned: string[] = [];
    for (const item of obj.tags) {
      if (typeof item !== 'string') continue;
      const t = item.trim().replace(/^#+/, '');
      if (t && !/\s/.test(t) && !cleaned.includes(t)) cleaned.push(t);
    }
    tags = cleaned;
  }
  return {
    pfcId,
    project: cleanString(obj.project),
    priority,
    scheduled,
    due,
    tags,
    created: cleanString(obj.created),
    completedAt: cleanString(obj.completedAt),
    parent: cleanString(obj.parent),
    notes: typeof obj.notes === 'string' ? normalizeNotes(obj.notes) : '',
    timeEstimate: numberOrZero(obj.timeEstimate),
    timeSpent: numberOrZero(obj.timeSpent),
    scheduledTime:
      typeof obj.scheduledTime === 'string' && TIME_RE.test(obj.scheduledTime)
        ? obj.scheduledTime
        : null,
    dueTime:
      typeof obj.dueTime === 'string' && TIME_RE.test(obj.dueTime) ? obj.dueTime : null,
    repeat: isValidRepeatRule(obj.repeat) ? obj.repeat : null,
    remindAt:
      typeof obj.remindAt === 'string' && Number.isFinite(new Date(obj.remindAt).getTime())
        ? new Date(obj.remindAt).toISOString()
        : null,
    sectionId: cleanString(obj.sectionId),
    wontDo: obj.wontDo === true,
    archived: obj.archived === true,
    repeatCfg: normalizeRepeatCfg(obj.repeatCfg),
    attachments: normalizeAttachments(obj.attachments),
    worklog: normalizeWorklog(obj.worklog),
  };
}

interface BodyParts {
  body: string;
  meta: ParsedMeta | null;
  hasMetaSuffix: boolean;
}

function extractMetaSuffix(rest: string): BodyParts {
  const match = META_RE.exec(rest);
  if (!match) {
    return { body: rest, meta: null, hasMetaSuffix: false };
  }
  const body = rest.slice(0, match.index);
  let meta: ParsedMeta | null = null;
  try {
    meta = parseMetaObject(JSON.parse(match[1]));
  } catch {
    meta = null;
  }
  return { body, meta, hasMetaSuffix: true };
}

function parseBody(body: string, meta: ParsedMeta | null): {
  title: string;
  tags: string[];
  scheduled: string | null;
  due: string | null;
  scheduledTime: string | null;
  dueTime: string | null;
} {
  let text = body;
  let scheduled: string | null = null;
  let due: string | null = null;
  let scheduledTime: string | null = null;
  let dueTime: string | null = null;
  const inlineTags: string[] = [];

  // 从行尾向前剥离结构记号（📅 -> ⏳ -> 标签）
  for (;;) {
    let match = DUE_RE.exec(text);
    if (match && isValidDateString(match[1])) {
      if (due === null) {
        due = match[1];
        dueTime = match[2] && TIME_RE.test(match[2]) ? match[2] : null;
      }
      text = text.slice(0, match.index);
      continue;
    }
    match = SCHED_RE.exec(text);
    if (match && isValidDateString(match[1])) {
      if (scheduled === null) {
        scheduled = match[1];
        scheduledTime = match[2] && TIME_RE.test(match[2]) ? match[2] : null;
      }
      text = text.slice(0, match.index);
      continue;
    }
    match = TAG_RE.exec(text);
    if (match) {
      const tag = match[1];
      if (meta) {
        // 有 JSON 元数据时标签以 JSON 为准；只剥掉与元数据一致的镜像标签，避免吃掉标题里的 #
        if (!meta.tags.includes(tag)) break;
      }
      inlineTags.unshift(tag);
      text = text.slice(0, match.index);
      continue;
    }
    break;
  }

  const title = text.trim();
  let tags: string[];
  if (meta) {
    tags = meta.tags;
    // 兼容：元数据存在但 tags 为空、行尾仍有 handwritten #tag（且不是 meta 镜像）时，
    // 不把标题里的 # 当作标签；若 JSON 写了 tags:[] 则保持 []。
  } else {
    tags = normalizeTags(inlineTags);
  }

  return {
    title,
    tags,
    scheduled: scheduled ?? meta?.scheduled ?? null,
    due: due ?? meta?.due ?? null,
    scheduledTime: scheduledTime ?? meta?.scheduledTime ?? null,
    dueTime: dueTime ?? meta?.dueTime ?? null,
  };
}

interface PendingTask {
  entry: TaskLineEntry;
  metaParentHint: string | null;
}

function splitLines(raw: string): { lines: string[]; eol: Eol; trailingNewline: boolean } {
  if (raw === '') {
    return { lines: [], eol: '\n', trailingNewline: true };
  }
  const eol: Eol = raw.includes('\r\n') ? '\r\n' : '\n';
  const trailingNewline = raw.endsWith('\n');
  const text = trailingNewline ? raw.replace(/\r?\n$/, '') : raw;
  const lines = text === '' ? [''] : text.split(/\r?\n/);
  return { lines, eol, trailingNewline };
}

export function parseTaskDocument(raw: string, ctx: ParseContext): TaskDocument {
  const { lines, eol, trailingNewline } = splitLines(raw);
  const entries: DocumentEntry[] = [];
  const pending: PendingTask[] = [];
  const seenIds = new Set<string>();

  let inFrontmatter = false;
  let fence: { char: string; len: number } | null = null;

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];

    if (index === 0 && line.trim() === '---') {
      inFrontmatter = true;
      entries.push({ kind: 'raw', raw: line });
      continue;
    }
    if (inFrontmatter) {
      entries.push({ kind: 'raw', raw: line });
      if (line.trim() === '---' || line.trim() === '...') inFrontmatter = false;
      continue;
    }
    if (fence) {
      entries.push({ kind: 'raw', raw: line });
      const closeMatch = FENCE_RE.exec(line);
      if (closeMatch) {
        const marker = closeMatch[1];
        if (marker[0] === fence.char && marker.length >= fence.len && line.trim() === marker) {
          fence = null;
        }
      }
      continue;
    }
    const fenceOpen = FENCE_RE.exec(line);
    if (fenceOpen) {
      const marker = fenceOpen[1];
      fence = { char: marker[0], len: marker.length };
      entries.push({ kind: 'raw', raw: line });
      continue;
    }

    const taskMatch = TASK_LINE_RE.exec(line);
    if (!taskMatch) {
      entries.push({ kind: 'raw', raw: line });
      continue;
    }

    const indent = taskMatch[1];
    const status = taskMatch[3];
    const rest = taskMatch[4] ?? '';
    const done = status === 'x' || status === 'X';
    const depthRaw: 0 | 1 = indent.includes('\t') || indent.length >= 2 ? 1 : 0;

    const { body, meta } = extractMetaSuffix(rest);
    const parsedBody = parseBody(body, meta);

    let pfcId: string | null = null;
    let persistedMeta = false;
    if (meta?.pfcId && !seenIds.has(meta.pfcId)) {
      pfcId = meta.pfcId;
      persistedMeta = true;
    } else {
      // 遗留无 id 或重复 id：生成内存临时 id；若与已有 id 撞车则继续生成直到唯一
      do {
        pfcId = ctx.generateId();
      } while (!pfcId || seenIds.has(pfcId));
      persistedMeta = false;
    }
    seenIds.add(pfcId);

    const task: Task = {
      pfcId,
      title: parsedBody.title,
      project: meta?.project ?? null,
      priority: meta?.priority ?? null,
      scheduled: parsedBody.scheduled,
      due: parsedBody.due,
      tags: parsedBody.tags,
      created: meta?.created ?? null,
      completedAt: done ? (meta?.completedAt ?? null) : null,
      parent: null,
      done,
    };
    if (meta) {
      if (meta.notes) task.notes = meta.notes;
      if (meta.timeEstimate > 0) task.timeEstimate = meta.timeEstimate;
      if (meta.timeSpent > 0) task.timeSpent = meta.timeSpent;
      if (parsedBody.scheduledTime) task.scheduledTime = parsedBody.scheduledTime;
      if (parsedBody.dueTime) task.dueTime = parsedBody.dueTime;
      if (meta.repeat) task.repeat = meta.repeat;
      if (meta.remindAt) task.remindAt = meta.remindAt;
      if (meta.sectionId) task.sectionId = meta.sectionId;
      if (meta.wontDo) task.wontDo = true;
      if (meta.archived === true) task.archived = true;
      if (meta.repeatCfg) task.repeatCfg = { ...meta.repeatCfg, weekdays: [...meta.repeatCfg.weekdays] };
      if (meta.attachments.length > 0) task.attachments = meta.attachments.map((a) => ({ ...a }));
      if (meta.worklog.length > 0) task.worklog = meta.worklog.map((w) => ({ ...w }));
    }

    const entry: TaskLineEntry = {
      kind: 'task',
      raw: line,
      task,
      depth: depthRaw,
      persistedMeta,
      dirty: false,
    };
    entries.push(entry);
    pending.push({ entry, metaParentHint: meta?.parent ?? null });
  }

  // 解析父子关系：JSON parent 优先（指向合法的顶层任务），否则按一层缩进归属前一个顶层任务
  const byId = new Map<string, TaskLineEntry>();
  for (const { entry } of pending) byId.set(entry.task.pfcId, entry);

  let lastTop: TaskLineEntry | null = null;
  const hintById = new Map<string, string | null>();
  for (const item of pending) hintById.set(item.entry.task.pfcId, item.metaParentHint);

  for (const { entry } of pending) {
    const hint = hintById.get(entry.task.pfcId) ?? null;
    let parentId: string | null = null;
    if (hint) {
      const candidate = byId.get(hint);
      if (
        candidate &&
        candidate !== entry &&
        candidate.task.parent === null &&
        candidate.depth === 0 &&
        !hintById.get(candidate.task.pfcId)
      ) {
        parentId = candidate.task.pfcId;
      }
    }
    if (parentId === null && entry.depth === 1 && lastTop && lastTop !== entry) {
      parentId = lastTop.task.pfcId;
    }
    entry.task.parent = parentId;
    entry.depth = parentId === null ? 0 : 1;
    if (parentId === null) {
      lastTop = entry;
    }
  }

  return { eol, trailingNewline, entries };
}

export function serializeTaskLine(entry: TaskLineEntry): string {
  const task = entry.task;
  const indent = task.parent ? '  ' : '';
  const checkbox = task.done ? 'x' : ' ';
  const parts: string[] = [];
  if (task.title) parts.push(task.title);
  for (const tag of task.tags) parts.push(`#${tag}`);
  if (task.scheduled) {
    parts.push(`⏳ ${task.scheduled}${task.scheduledTime ? ` ${task.scheduledTime}` : ''}`);
  }
  if (task.due) {
    parts.push(`📅 ${task.due}${task.dueTime ? ` ${task.dueTime}` : ''}`);
  }
  const body = parts.join(' ');
  const meta: Record<string, unknown> = {
    pfc_id: task.pfcId,
    project: task.project,
    priority: task.priority,
    scheduled: task.scheduled,
    due: task.due,
    tags: task.tags,
    created: task.created,
    completedAt: task.done ? task.completedAt : null,
    parent: task.parent,
  };
  // 扩展字段仅在非默认值时写入，保持旧任务行/旧文件格式完全兼容。
  // 数据模型 v2：notes 的唯一权威在 PFC/items/<id>.md 的「## 备注」正文，不再写入 Todo.md 元数据。
  if (task.timeEstimate && task.timeEstimate > 0) meta.timeEstimate = task.timeEstimate;
  if (task.timeSpent && task.timeSpent > 0) meta.timeSpent = task.timeSpent;
  if (task.scheduled && task.scheduledTime) meta.scheduledTime = task.scheduledTime;
  if (task.due && task.dueTime) meta.dueTime = task.dueTime;
  if (task.repeat) meta.repeat = task.repeat;
  if (task.remindAt) meta.remindAt = task.remindAt;
  if (task.sectionId) meta.sectionId = task.sectionId;
  if (task.wontDo === true) meta.wontDo = true;
  if (task.archived === true) meta.archived = true;
  if (task.repeatCfg) meta.repeatCfg = task.repeatCfg;
  if (task.attachments && task.attachments.length > 0) meta.attachments = task.attachments;
  if (task.worklog && task.worklog.length > 0) meta.worklog = task.worklog;
  const head = `${indent}- [${checkbox}]`;
  return `${head}${body ? ` ${body}` : ''} %% pfc: ${JSON.stringify(meta)} %%`;
}

export function serializeTaskDocument(doc: TaskDocument): string {
  const lines = doc.entries.map((entry) =>
    entry.kind === 'raw' ? entry.raw : entry.dirty ? serializeTaskLine(entry) : entry.raw,
  );
  if (lines.length === 0) return '';
  return lines.join(doc.eol) + (doc.trailingNewline ? doc.eol : '');
}

/** 文档内全部任务（按文件行顺序，返回内部引用，仅 storage 层使用）。 */
export function documentTasks(doc: TaskDocument): Task[] {
  const tasks: Task[] = [];
  for (const entry of doc.entries) {
    if (entry.kind === 'task') tasks.push(entry.task);
  }
  return tasks;
}

export function cloneTaskDocument(doc: TaskDocument): TaskDocument {
  return {
    eol: doc.eol,
    trailingNewline: doc.trailingNewline,
    entries: doc.entries.map((entry) =>
      entry.kind === 'raw'
        ? { kind: 'raw', raw: entry.raw }
        : {
            kind: 'task',
            raw: entry.raw,
            task: cloneTask(entry.task),
            depth: entry.depth,
            persistedMeta: entry.persistedMeta,
            dirty: entry.dirty,
          },
    ),
  };
}

