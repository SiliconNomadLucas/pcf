import type {
  AddTaskResult,
  DeleteTaskResult,
  DeletedTaskBlock,
  FinishDayInput,
  FinishDayResult,
  RecentlyDeletedEntry,
  TaskMutationResult,
  TaskSnapshot,
  TaskStorePort,
  VaultFilePort,
} from '../core/ports';
import { TaskConflictError, TaskNotFoundError, TaskValidationError, TaskWriteError } from '../domain/errors';
import {
  cloneTask,
  createTask,
  DEFAULT_TASK_FILE,
  isWorklogEntryCounted,
  normalizeTitle,
  type AddPlacement,
  type NewTaskInput,
  type Task,
  type TaskPatch,
} from '../domain/task';
import {
  applyDone,
  applyTaskPatch,
  assertValidHierarchy,
  deleteTaskSubtree,
  insertTask,
  moveTask as moveTaskInList,
  type MoveDirection,
} from '../domain/task-ops';
import { isRepeatActive, nextRepeatDatesWithCfg, resolveRepeatCfg } from '../domain/repeat';
import { getTodayDate } from '../domain/sp-views';
import {
  normalizeRecentlyDeleted,
  pruneRecentlyDeleted,
  RECENTLY_DELETED_MAX_ENTRIES,
} from '../core/trash';
import {
  buildNotesSection,
  extractNotesSection,
} from './notes-section';
import { obsidianLink, safeEntityFileName } from './entity-links';
import {
  cloneTaskDocument,
  documentTasks,
  parseTaskDocument,
  serializeTaskDocument,
  serializeTaskLine,
  type TaskDocument,
  type TaskLineEntry,
} from './markdown-codec';

/**
 * TaskFileStore：Vault Markdown 任务文件存储（v0.1.0 数据层 + v0.2 扩展）。
 *
 * 职责：
 * - 通过 VaultFilePort 读写默认 `PFC/Todo.md`（路径可设），不直接触碰 fs/adapter；
 * - 解析 / 序列化 + 领域操作 + 乐观并发控制（外部改动不静默覆盖）；
 * - 写入失败/回读不一致时保持上一次成功状态（不丢内容），抛出 TaskWriteError；
 * - 遗留无元数据任务可读；仅在被修改时回填 pfc_id / created / 完整 JSON 元数据；
 * - 所有写操作进入撤销栈（undo 按事务粒度撤销）；删除进入最近删除（回收站）；
 * - 拖拽排序 / 跨组改期 / 批量操作 / 实体同步均为单次事务单次写盘。
 */

export interface TaskFileStoreOptions {
  files: VaultFilePort;
  /** Vault 内相对路径，默认 `PFC/Todo.md`。 */
  path?: string;
  /** 可注入时钟（测试固定时间）。 */
  now?: () => Date;
  /** 可注入 ID 生成器（测试确定性）。 */
  generateId?: () => string;
  /** 持久化恢复的最近删除列表（由 data.json 读取，按 30 天保留期清理）。 */
  initialRecentlyDeleted?: readonly RecentlyDeletedEntry[];
  /** 按事项镜像 Markdown 的目录（可选；真实 Vault 适配器提供 list/remove 时启用）。 */
  mirrorDir?: string;
  /** 最近删除列表变化时回调（插件把它写入 data.json）。 */
  onRecentlyDeletedChange?: (entries: RecentlyDeletedEntry[]) => void | Promise<void>;
  /** 工作日志最小计入阈值（分钟）：低于阈值的分段不在任务 md 中展示。 */
  getWorklogMinMinutes?: () => number;
  /** 解析项目/标签对应的实际 md 路径，用于在任务 md 中写入 Obsidian 文件链接 [[路径|名称]]。 */
  getEntityFilePath?: (kind: 'project' | 'tag', name: string) => string | undefined;
}

interface UndoRecord {
  rawBefore: string;
  /** 该事务前全部任务的备注快照（备注权威在 items/*.md，不在 Todo.md 中，撤销需单独恢复）。 */
  notesBefore?: Record<string, string>;
  deletedEntryId?: string;
}

function defaultGenerateId(): string {
  const cryptoObj = (globalThis as unknown as { crypto?: { randomUUID?: () => string } }).crypto;
  if (cryptoObj && typeof cryptoObj.randomUUID === 'function') {
    return `pfc_${cryptoObj.randomUUID()}`;
  }
  return `pfc_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`;
}

function normalizeVaultPath(input: string | undefined): string {
  const raw = (input ?? DEFAULT_TASK_FILE).trim().replace(/\\/g, '/');
  const cleaned = raw.replace(/^\.?\//, '').replace(/\/+$/, '');
  if (!cleaned) {
    throw new TaskValidationError('任务文件路径不能为空');
  }
  return cleaned;
}

function parentDir(filePath: string): string {
  const index = filePath.lastIndexOf('/');
  return index <= 0 ? '' : filePath.slice(0, index);
}

function findTaskEntry(doc: TaskDocument, pfcId: string): TaskLineEntry | undefined {
  for (const entry of doc.entries) {
    if (entry.kind === 'task' && entry.task.pfcId === pfcId) return entry;
  }
  return undefined;
}

function snapshotNotes(doc: TaskDocument): Record<string, string> {
  const out: Record<string, string> = {};
  for (const entry of doc.entries) {
    if (entry.kind === 'task') out[entry.task.pfcId] = entry.task.notes ?? '';
  }
  return out;
}

function notesEqual(a: Record<string, string>, b: Record<string, string>): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const key of keys) {
    if ((a[key] ?? '') !== (b[key] ?? '')) return false;
  }
  return true;
}

/** 标记任务行需要按规范格式重写，并确保 created / 遗留父任务 pfc_id 一并落盘。 */
function markTaskDirty(doc: TaskDocument, entry: TaskLineEntry, nowIso: string): void {
  entry.dirty = true;
  entry.persistedMeta = true;
  if (!entry.task.created) {
    entry.task.created = nowIso;
  }
  if (entry.task.parent) {
    const parentEntry = findTaskEntry(doc, entry.task.parent);
    if (parentEntry && !parentEntry.persistedMeta) {
      parentEntry.dirty = true;
      parentEntry.persistedMeta = true;
      if (!parentEntry.task.created) {
        parentEntry.task.created = nowIso;
      }
    }
  }
}

function createTaskEntry(task: Task): TaskLineEntry {
  return {
    kind: 'task',
    raw: '',
    task,
    depth: task.parent ? 1 : 0,
    persistedMeta: true,
    dirty: true,
  };
}

export class TaskFileStore implements TaskStorePort {
  readonly path: string;
  private readonly files: VaultFilePort;
  private readonly now: () => Date;
  private readonly generateId: () => string;
  private doc: TaskDocument | null = null;
  private baseRaw: string | null = null;
  private loaded = false;
  private undoStack: UndoRecord[] = [];
  private recentlyDeleted: RecentlyDeletedEntry[] = [];
  private readonly onRecentlyDeletedChange?: (entries: RecentlyDeletedEntry[]) => void | Promise<void>;
  private trashPersistChain: Promise<void> = Promise.resolve();
  private readonly mirrorDir: string;
  private readonly getWorklogMinMinutes?: () => number;
  private readonly getEntityFilePath?: (kind: 'project' | 'tag', name: string) => string | undefined;

  constructor(options: TaskFileStoreOptions) {
    this.files = options.files;
    this.path = normalizeVaultPath(options.path);
    this.mirrorDir = (options.mirrorDir ?? '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    this.now = options.now ?? (() => new Date());
    this.generateId = options.generateId ?? defaultGenerateId;
    this.onRecentlyDeletedChange = options.onRecentlyDeletedChange;
    this.getWorklogMinMinutes = options.getWorklogMinMinutes;
    this.getEntityFilePath = options.getEntityFilePath;
    const restored = normalizeRecentlyDeleted(options.initialRecentlyDeleted ?? []);
    this.recentlyDeleted = pruneRecentlyDeleted(restored, this.now().getTime());
  }

  /** 清理超期的最近删除条目（打开回收站/记录新删除时调用），有变化则触发持久化。 */
  purgeExpiredRecentlyDeleted(): void {
    const before = this.recentlyDeleted.length;
    this.recentlyDeleted = pruneRecentlyDeleted(this.recentlyDeleted, this.now().getTime());
    if (this.recentlyDeleted.length !== before) this.notifyTrashChanged();
  }

  private notifyTrashChanged(): void {
    const cb = this.onRecentlyDeletedChange;
    if (!cb) return;
    const payload = this.recentlyDeleted.map((entry) => ({
      ...entry,
      titles: [...entry.titles],
      blocks: entry.blocks.map((b) => ({
        parentId: b.parentId,
        previousSiblingId: b.previousSiblingId,
        nextSiblingId: b.nextSiblingId,
        tasks: b.tasks.map(cloneTask),
      })),
    }));
    // 串行写入，避免连续删除时两次 data.json 写入乱序覆盖
    this.trashPersistChain = this.trashPersistChain
      .then(() => cb(payload))
      .then(() => undefined)
      .catch(() => undefined);
  }

  get isLoaded(): boolean {
    return this.loaded;
  }

  private nowIso(): string {
    return this.now().toISOString();
  }

  /** 加载一次并缓存；文件不存在视为空文档。 */
  async load(): Promise<TaskSnapshot> {
    if (this.loaded) return this.snapshot();
    const raw = await this.files.read(this.path);
    this.adopt(raw);
    await this.migrateAndHydrateNotes(this.doc as TaskDocument);
    await this.syncItemMirror(this.doc as TaskDocument);
    return this.snapshot();
  }

  /** 强制从磁盘重新读取（外部编辑后调用）；未提交的内存变更不存在（每次操作即落盘）。 */
  async reload(): Promise<TaskSnapshot> {
    const raw = await this.files.read(this.path);
    this.adopt(raw);
    await this.migrateAndHydrateNotes(this.doc as TaskDocument);
    await this.syncItemMirror(this.doc as TaskDocument);
    return this.snapshot();
  }

  /**
   * 数据模型 v2 任务备注归属：
   * - `PFC/items/<id>.md` 的「## 备注」是 notes 的唯一权威；
   * - 旧版 `Todo.md` meta.notes 在加载时迁移到 items 文件，并从 Todo 行重写中剥离（不再双写）；
   * - 若 items 文件与 Todo 同时存在，以 items 文件正文为准。
   */
  private async migrateAndHydrateNotes(doc: TaskDocument): Promise<void> {
    if (!this.mirrorDir || typeof this.files.list !== 'function') return;
    try {
      const existingNotes = new Map<string, string>();
      for (const file of await this.files.list(this.mirrorDir)) {
        const normalized = file.replace(/\\/g, '/');
        if (!normalized.toLowerCase().endsWith('.md')) continue;
        const content = await this.files.read(normalized);
        if (content === null) continue;
        const notes = extractNotesSection(content);
        if (notes === null) continue;
        const fallbackId = normalized.slice(this.mirrorDir.length + 1).replace(/\.md$/i, '');
        let taskId = fallbackId;
        let idMatch: RegExpExecArray | null = null;
        const idField = /^id:\s*(.+?)\s*$/m.exec(content.replace(/\r\n?/g, '\n'));
        if (idField) {
          try {
            const parsed = JSON.parse(idField[1]);
            if (typeof parsed === 'string' && parsed.trim()) taskId = parsed.trim();
          } catch {
            idMatch = null;
          }
        }
        if (idMatch) taskId = fallbackId;
        if (taskId) existingNotes.set(taskId, notes);
      }
      let legacyStripped = false;
      for (const entry of doc.entries) {
        if (entry.kind !== 'task') continue;
        const itemNotes = existingNotes.get(entry.task.pfcId);
        if (itemNotes !== undefined) {
          if (itemNotes) entry.task.notes = itemNotes;
          else delete entry.task.notes;
        }
        // 旧 Todo 元数据里仍带 notes：标记该行重写，将备注从总账剥离（item md 已保存正文）
        if (typeof entry.raw === 'string' && /"notes"\s*:/.test(entry.raw)) {
          entry.dirty = true;
          entry.persistedMeta = true;
          legacyStripped = true;
        }
      }
      const raw = this.baseRaw;
      if (raw !== null && raw !== undefined) {
        const normalizedRaw = serializeTaskDocument(doc);
        if (legacyStripped && normalizedRaw !== raw) {
          const dir = parentDir(this.path);
          if (dir) await this.files.ensureDir(dir);
          await this.files.write(this.path, normalizedRaw);
          const verify = await this.files.read(this.path);
          if (verify === normalizedRaw) this.baseRaw = normalizedRaw;
        }
      }
    } catch {
      // 备注迁移/水合失败不阻塞任务主文件读取；items 文件保持现状，后续同步重试
    }
  }

  /** 确保任务文件存在（缺失时创建空文件，已存在则不改动）。 */
  async ensureFile(): Promise<TaskSnapshot> {
    await this.load();
    if (this.baseRaw !== null) return this.snapshot();
    const diskRaw = await this.files.read(this.path);
    if (diskRaw !== null) {
      return this.reload();
    }
    const raw = serializeTaskDocument(this.doc as TaskDocument);
    try {
      const dir = parentDir(this.path);
      if (dir) {
        await this.files.ensureDir(dir);
      }
      await this.files.write(this.path, raw);
      const verify = await this.files.read(this.path);
      if (verify !== raw) {
        throw new Error('写入后回读内容不一致');
      }
    } catch (err) {
      throw new TaskWriteError(this.path, err);
    }
    this.baseRaw = raw;
    await this.syncItemMirror(this.doc as TaskDocument);
    return this.snapshot();
  }

  /**
   * 按事项输出独立 Markdown 文件：PFC/items/<id>.md，一个任务/待办/日程一个文件。
   * 文件包含 YAML frontmatter（人类与 agent 可读）+ 标准 Markdown 复选框任务行。
   * 汇总文件 Todo.md 仍同步维护，作为完整索引与兼容层。
   */
  private async syncItemMirror(doc: TaskDocument): Promise<void> {
    if (!this.mirrorDir || typeof this.files.list !== 'function' || typeof this.files.remove !== 'function') return;
    try {
      await this.files.ensureDir(this.mirrorDir);
      const tasks = documentTasks(doc);
      const wanted = new Set<string>();
      for (const task of tasks) {
        const safeId = task.pfcId.replace(/[^a-zA-Z0-9_-]/g, '_');
        const filePath = `${this.mirrorDir}/${safeId}.md`;
        wanted.add(filePath);
        const yaml = (v: unknown): string => JSON.stringify(v ?? null);
        // 引用其他 md 文件的属性使用 Obsidian 文件链接：项目 → 项目 md，父任务 → 父任务 md，标签 → 标签 md
        const projectLink = task.project
          ? obsidianLink(
              this.getEntityFilePath?.('project', task.project) ??
                `PFC/projects/${safeEntityFileName(task.project)}.md`,
              task.project,
            )
          : null;
        const parentTask = task.parent ? tasks.find((t) => t.pfcId === task.parent) : undefined;
        const parentLink = task.parent
          ? obsidianLink(
              `${this.mirrorDir}/${task.parent.replace(/[^a-zA-Z0-9_-]/g, '_')}.md`,
              parentTask?.title || task.parent,
            )
          : null;
        const tagLinks = (task.tags ?? []).map((t) =>
          obsidianLink(
            this.getEntityFilePath?.('tag', t) ?? `PFC/tags/${safeEntityFileName(t)}.md`,
            t,
          ),
        );
        // 人读行：不带 %% pfc JSON 元数据（备注单独放在文末「## 备注」区域，可直接编辑）
        const dateBits = [
          task.scheduled ? `⏳ ${task.scheduled}` : '',
          task.due ? `📅 ${task.due}` : '',
          ...(task.tags ?? []).map((t) => `#${t}`),
        ].filter(Boolean);
        const readableLine = `- [${task.done ? 'x' : ' '}] ${task.title || '（无标题任务）'}${dateBits.length ? ` ${dateBits.join(' ')}` : ''}`;
        const worklogLines: string[] = [];
        const worklogMin = this.getWorklogMinMinutes?.() ?? 0;
        const shownWorklog = (task.worklog ?? []).filter((entry) => isWorklogEntryCounted(entry, worklogMin));
        if (shownWorklog.length > 0) {
          worklogLines.push('## 工作日志', '');
          for (const entry of shownWorklog) {
            const atDate = entry.at ? new Date(entry.at) : null;
            const time = atDate && Number.isFinite(atDate.getTime())
              ? `${String(atDate.getHours()).padStart(2, '0')}:${String(atDate.getMinutes()).padStart(2, '0')}`
              : '';
            worklogLines.push(`- ${entry.date}${time ? ` ${time}` : ''} · ${entry.minutes} 分钟`);
          }
          worklogLines.push('');
        }
        const content = [
          '---',
          `id: ${yaml(task.pfcId)}`,
          'type: task',
          'pfc_schema: 2',
          'owner: PFC/Todo.md',
          `title: ${yaml(task.title)}`,
          `status: ${yaml(task.done ? 'done' : 'todo')}`,
          `project: ${yaml(projectLink)}`,
          `parent: ${yaml(parentLink)}`,
          `priority: ${yaml(task.priority)}`,
          `tags: ${JSON.stringify(tagLinks)}`,
          `scheduled: ${yaml(task.scheduled)}`,
          `due: ${yaml(task.due)}`,
          `created: ${yaml(task.created)}`,
          `completed_at: ${yaml(task.completedAt)}`,
          `time_estimate_min: ${yaml(task.timeEstimate ?? 0)}`,
          `time_spent_min: ${yaml(task.timeSpent ?? 0)}`,
          `archived: ${yaml(task.archived === true)}`,
          '---',
          '',
          `# ${task.title || '（无标题任务）'}`,
          '',
          '<!-- 结构化字段由 PFC/Todo.md 自动生成并维护；仅下方「## 备注」正文为权威内容，可直接编辑。 -->',
          '',
          readableLine,
          '',
          ...worklogLines,
          ...buildNotesSection(task.notes),
          '',
        ].join('\n');
        const existingContent = await this.files.read(filePath);
        if (existingContent !== content) await this.files.write(filePath, content);
      }
      const existing = await this.files.list(this.mirrorDir);
      for (const f of existing) {
        const normalized = f.replace(/\\/g, '/');
        if (!normalized.endsWith('.md')) continue;
        if (!wanted.has(normalized)) await this.files.remove(normalized);
      }
    } catch {
      // 按事项镜像属于辅助可读视图，失败不阻塞主任务文件写入
    }
  }

  /**
   * 用户在任务独立 md 文件的「## 备注」区域编辑后，把正文写回任务 notes（Todo.md 元数据）。
   * 返回是否发生了更新；没有备注区或内容未变化时不改动。
   */
  /**
   * 清空全部任务（不可撤销）：任务文件写回空文档并清理任务独立 md 文件，同时清空回收站与撤销栈。
   * 项目/标签/文件夹等实体由调用方决定是否保留。
   */
  async clearAllTasks(): Promise<{ snapshot: TaskSnapshot; tasksDeleted: number }> {
    await this.load();
    const before = documentTasks(this.doc as TaskDocument).length;
    const empty: TaskDocument = { eol: '\n', trailingNewline: false, entries: [] };
    const raw = serializeTaskDocument(empty);
    try {
      const dir = parentDir(this.path);
      if (dir) await this.files.ensureDir(dir);
      await this.files.write(this.path, raw);
      const verify = await this.files.read(this.path);
      if (verify !== raw) throw new Error('写入后回读内容不一致');
    } catch (err) {
      throw new TaskWriteError(this.path, err);
    }
    this.doc = empty;
    this.baseRaw = raw;
    this.loaded = true;
    this.undoStack = [];
    if (this.recentlyDeleted.length > 0) {
      this.recentlyDeleted = [];
      this.notifyTrashChanged();
    }
    await this.syncItemMirror(empty);
    return { snapshot: this.snapshot(), tasksDeleted: before };
  }

  /**
   * 用户在任务独立 md 的「## 备注」区域编辑后，把正文写回内存任务 notes。
   * 数据模型 v2：items 文件本身就是备注的权威存储，不再改写 Todo.md，也不进入撤销栈。
   * 返回是否发生更新；没有备注区或内容未变化时不改动。
   */
  async syncNotesFromItemFile(taskId: string, content: string): Promise<boolean> {
    await this.load();
    if (!this.doc) return false;
    const notes = extractNotesSection(content);
    if (notes === null) return false;
    const entry = findTaskEntry(this.doc as TaskDocument, taskId);
    if (!entry) return false;
    if ((entry.task.notes ?? '').replace(/\r\n?/g, '\n').trim() === notes) return false;
    if (notes) entry.task = { ...entry.task, notes };
    else {
      const next = { ...entry.task };
      delete next.notes;
      entry.task = next;
    }
    // 规范化重写该事项文件（保留 frontmatter/正文结构，不改 Todo.md）
    await this.syncItemMirror(this.doc as TaskDocument);
    return true;
  }

  /** 磁盘内容是否与本地上次加载/提交不一致（外部改动检测，不写盘）。 */
  async hasExternalChange(): Promise<boolean> {
    await this.load();
    const diskRaw = await this.files.read(this.path);
    return diskRaw !== this.baseRaw;
  }

  /** 当前内存快照（不读盘）；未加载时为空。 */
  snapshot(): TaskSnapshot {
    // 已归档（Finish Day 移出活动列表）的任务不再暴露给 UI；原文仍保留在 Markdown 中，撤销可恢复
    const tasks = this.doc
      ? documentTasks(this.doc)
          .filter((t) => t.archived !== true)
          .map(cloneTask)
      : [];
    return { path: this.path, tasks, raw: this.baseRaw ?? '' };
  }

  private adopt(raw: string | null): void {
    const text = raw ?? '';
    this.baseRaw = raw;
    const doc = parseTaskDocument(text, {
      generateId: this.generateId,
      nowIso: this.nowIso(),
    });
    // 新建文件默认以换行结尾（若原本是空文件/不存在）
    if (raw === null || raw === '') {
      doc.trailingNewline = true;
    }
    assertValidHierarchy(documentTasks(doc));
    this.doc = doc;
    this.loaded = true;
  }

  /**
   * 事务骨架：冲突检测 -> 草稿上执行 -> 序列化 -> 写入 -> 回读校验 -> 提交内存状态。
   * 任一步失败都不修改已提交的内存状态（不丢内容）；成功后写入一条撤销记录。
   */
  private async runMutation<R>(
    mutator: (draft: TaskDocument, ctx: { nowIso: string }) => R,
  ): Promise<{ snapshot: TaskSnapshot; result: R }> {
    await this.load();
    const diskRaw = await this.files.read(this.path);
    if (diskRaw !== this.baseRaw) {
      throw new TaskConflictError(this.path, diskRaw);
    }
    const draft = cloneTaskDocument(this.doc as TaskDocument);
    const notesBefore = snapshotNotes(this.doc as TaskDocument);
    const result = mutator(draft, { nowIso: this.nowIso() });
    assertValidHierarchy(documentTasks(draft));
    const newRaw = serializeTaskDocument(draft);
    const notesChanged = !notesEqual(notesBefore, snapshotNotes(draft));
    if (newRaw === (this.baseRaw ?? '')) {
      if (!notesChanged) return { snapshot: this.snapshot(), result };
      // 仅备注变化：备注权威在 items/*.md，只更新内存与事项文件，不改写 Todo.md
      this.undoStack.push({ rawBefore: this.baseRaw ?? '', notesBefore });
      if (this.undoStack.length > 50) this.undoStack.shift();
      this.doc = draft;
      await this.syncItemMirror(draft);
      return { snapshot: this.snapshot(), result };
    }
    const rawBefore = this.baseRaw ?? '';
    try {
      const dir = parentDir(this.path);
      if (dir) {
        await this.files.ensureDir(dir);
      }
      await this.files.write(this.path, newRaw);
    } catch (err) {
      throw new TaskWriteError(this.path, err);
    }
    try {
      const verify = await this.files.read(this.path);
      if (verify !== newRaw) {
        throw new Error('写入后回读内容不一致');
      }
    } catch (err) {
      // 回读不一致（适配器异常/写入被截断）：尽力回滚到上一次成功提交的内容，避免用户数据停在半截
      if (this.baseRaw !== null) {
        try {
          await this.files.write(this.path, this.baseRaw);
        } catch {
          // 回滚失败也保留内存中的上次快照；由调用方提示重新加载/重试
        }
      }
      throw new TaskWriteError(this.path, err);
    }
    this.undoStack.push({ rawBefore, notesBefore });
    if (this.undoStack.length > 50) this.undoStack.shift();
    this.doc = draft;
    this.baseRaw = newRaw;
    await this.syncItemMirror(draft);
    return { snapshot: this.snapshot(), result };
  }

  /** 新建任务：默认追加到底部；可指定顶部或作为某个顶层任务的一层子任务。 */
  async addTask(
    input: NewTaskInput,
    options: { placement?: AddPlacement } = {},
  ): Promise<AddTaskResult> {
    const placement: AddPlacement = options.placement ?? { at: 'bottom' };
    const { snapshot, result } = await this.runMutation((draft, { nowIso }) => {
      const task = createTask(input, {
        nowIso,
        id: this.generateId(),
        parent: placement.at === 'child' ? placement.parentId : null,
      });
      const existing = documentTasks(draft);
      insertTask(existing, task, placement); // 校验父任务存在且仅一层

      const entry = createTaskEntry(task);
      if (placement.at === 'bottom') {
        draft.entries.push(entry);
      } else if (placement.at === 'top') {
        const firstTaskIndex = draft.entries.findIndex((e) => e.kind === 'task');
        const insertAt = firstTaskIndex === -1 ? draft.entries.length : firstTaskIndex;
        draft.entries.splice(insertAt, 0, entry);
      } else {
        const parentEntry = findTaskEntry(draft, placement.parentId);
        if (!parentEntry) throw new TaskNotFoundError(placement.parentId);
        if (!parentEntry.persistedMeta) {
          markTaskDirty(draft, parentEntry, nowIso);
        }
        let last = -1;
        draft.entries.forEach((e, index) => {
          if (e.kind === 'task' && (e.task.pfcId === placement.parentId || e.task.parent === placement.parentId)) {
            last = index;
          }
        });
        draft.entries.splice(last + 1, 0, entry);
      }
      return cloneTask(task);
    });
    return { snapshot, task: result };
  }

  /** 批量新建顶层任务：单次事务/写入，按输入顺序追加到末尾（导入数据用）。 */
  async addTasks(inputs: readonly NewTaskInput[]): Promise<{ snapshot: TaskSnapshot; tasks: Task[] }> {
    if (inputs.length === 0) {
      return { snapshot: await this.reload(), tasks: [] };
    }
    const { snapshot, result } = await this.runMutation((draft, { nowIso }) => {
      const created: Task[] = [];
      for (const input of inputs) {
        const task = createTask(input, { nowIso, id: this.generateId(), parent: null });
        const existing = documentTasks(draft);
        insertTask(existing, task, { at: 'bottom' });
        draft.entries.push(createTaskEntry(task));
        created.push(cloneTask(task));
      }
      return created;
    });
    return { snapshot, tasks: result };
  }

  /** 修改任务字段（标题/项目/优先级/计划/截止/标签/备注/估时/重复/提醒/分组等）。 */
  async updateTask(pfcId: string, patch: TaskPatch): Promise<TaskMutationResult> {
    const { snapshot, result } = await this.runMutation((draft, { nowIso }) => {
      const entry = findTaskEntry(draft, pfcId);
      if (!entry) throw new TaskNotFoundError(pfcId);
      const updated = applyTaskPatch(entry.task, patch);
      if (JSON.stringify(updated) === JSON.stringify(entry.task)) {
        return cloneTask(entry.task);
      }
      entry.task = updated;
      markTaskDirty(draft, entry, nowIso);
      return cloneTask(updated);
    });
    return { snapshot, task: result };
  }

  /** 追加重复任务的下一次出现（同标题/项目/标签/备注/估时/分组/重复规则，重置完成状态）。 */
  private appendRepeatOccurrence(draft: TaskDocument, task: Task, nowIso: string): Task | null {
    const cfg = resolveRepeatCfg(task);
    if (!cfg) return null;
    const today = getTodayDate(new Date(nowIso), '04:00');
    if (!isRepeatActive(task, today)) return null;
    // WAIT：前面还有同标题未完成重复任务时先不生成，等完成当前项再推进
    if (cfg.fallBehind === 'WAIT') {
      const hasOpen = documentTasks(draft).some(
        (t) => !t.done && t.pfcId !== task.pfcId && t.title === task.title && Boolean(t.repeatCfg || t.repeat),
      );
      if (hasOpen) return null;
    }
    const dates = nextRepeatDatesWithCfg(task, today);
    if (dates.skipped || (!dates.scheduled && !dates.due)) return null;
    const next = createTask(
      {
        title: task.title,
        project: task.project,
        priority: cfg.priority ?? task.priority,
        scheduled: dates.scheduled,
        due: dates.due,
        tags: [...task.tags],
        done: false,
        notes: cfg.notes.trim() ? cfg.notes : task.notes,
        timeEstimate: cfg.defaultEstimate != null ? cfg.defaultEstimate : task.timeEstimate,
        timeSpent: 0,
        scheduledTime: dates.scheduled ? (task.scheduledTime ?? null) : null,
        dueTime: dates.due ? (task.dueTime ?? null) : null,
        repeat: task.repeat,
        repeatCfg: cfg,
        remindAt: null,
        sectionId: task.sectionId ?? null,
      },
      { nowIso, id: this.generateId(), parent: task.parent ?? null },
    );
    draft.entries.push(createTaskEntry(next));
    // 继承子任务模板（深拷贝，重置完成状态）
    if (cfg.shouldInheritSubtasks) {
      const children = documentTasks(draft).filter((t) => t.parent === task.pfcId);
      for (const child of children) {
        const nextChild = createTask(
          {
            title: child.title,
            project: next.project,
            priority: child.priority,
            scheduled: dates.scheduled,
            due: null,
            tags: [...child.tags],
            done: false,
            notes: child.notes,
            timeEstimate: child.timeEstimate,
            timeSpent: 0,
            repeat: child.repeat,
            repeatCfg: child.repeatCfg,
            sectionId: next.sectionId,
          },
          { nowIso, id: this.generateId(), parent: next.pfcId },
        );
        draft.entries.push(createTaskEntry(nextChild));
      }
    }
    return next;
  }

  /** 完成 / 取消完成：完成写 completedAt，取消清空；不联动子任务；重复任务完成时生成下一次。 */
  async setDone(pfcId: string, done: boolean): Promise<TaskMutationResult> {
    const { snapshot, result } = await this.runMutation((draft, { nowIso }) => {
      const entry = findTaskEntry(draft, pfcId);
      if (!entry) throw new TaskNotFoundError(pfcId);
      if (entry.task.done === done) {
        return cloneTask(entry.task);
      }
      const wasDone = entry.task.done;
      entry.task = applyDone(entry.task, done, nowIso);
      markTaskDirty(draft, entry, nowIso);
      if (done && !wasDone && (entry.task.repeat || entry.task.repeatCfg)) {
        this.appendRepeatOccurrence(draft, entry.task, nowIso);
      }
      return cloneTask(entry.task);
    });
    return { snapshot, task: result };
  }

  async toggleDone(pfcId: string): Promise<TaskMutationResult> {
    await this.load();
    const existing = this.snapshot().tasks.find((t) => t.pfcId === pfcId);
    if (!existing) throw new TaskNotFoundError(pfcId);
    return this.setDone(pfcId, !existing.done);
  }

  /** 在兄弟任务间上/下移动（顶层任务整块移动，子任务仅在同一父任务内交换）。 */
  async moveTask(pfcId: string, direction: MoveDirection): Promise<{ snapshot: TaskSnapshot; moved: boolean }> {
    await this.load();
    const planned = moveTaskInList(documentTasks(this.doc as TaskDocument), pfcId, direction);
    if (planned === null) {
      return { snapshot: this.snapshot(), moved: false };
    }
    const { snapshot } = await this.runMutation((draft, { nowIso }) => {
      const reordered = moveTaskInList(documentTasks(draft), pfcId, direction);
      if (reordered === null) return false;
      const entriesById = new Map<string, TaskLineEntry>();
      const taskSlots: number[] = [];
      draft.entries.forEach((entry, index) => {
        if (entry.kind === 'task') {
          entriesById.set(entry.task.pfcId, entry);
          taskSlots.push(index);
        }
      });
      const nextEntries = reordered.map((t) => entriesById.get(t.pfcId));
      for (let i = 0; i < taskSlots.length; i += 1) {
        const target = nextEntries[i];
        if (!target) throw new TaskValidationError('移动任务时任务集合不一致');
        draft.entries[taskSlots[i]] = target;
      }
      const movedEntry = findTaskEntry(draft, pfcId);
      if (movedEntry) markTaskDirty(draft, movedEntry, nowIso);
      return true;
    });
    return { snapshot, moved: true };
  }

  // ------------------------------------------------------------------ 拖拽排序 / 批量 / 实体同步

  private reorderInDraft(
    draft: TaskDocument,
    pfcId: string,
    targetId: string,
    position: 'before' | 'after',
  ): boolean {
    const entries = draft.entries.filter((e): e is TaskLineEntry => e.kind === 'task');
    const dragged = entries.find((e) => e.task.pfcId === pfcId);
    const target = entries.find((e) => e.task.pfcId === targetId);
    if (!dragged) throw new TaskNotFoundError(pfcId);
    if (!target) throw new TaskNotFoundError(targetId);
    if (pfcId === targetId) return false;
    if (dragged.task.parent !== target.task.parent) {
      throw new TaskValidationError('只能在同一层级内拖拽排序（跨项目/跨日期请拖到目标分组）');
    }
    let newOrder: TaskLineEntry[];
    if (dragged.task.parent === null) {
      const blocks: TaskLineEntry[][] = [];
      for (const entry of entries) {
        if (entry.task.parent === null) {
          blocks.push([entry]);
        } else {
          const owner = blocks.find((b) => b[0].task.pfcId === entry.task.parent);
          if (owner) owner.push(entry);
          else blocks.push([entry]);
        }
      }
      const from = blocks.findIndex((b) => b[0].task.pfcId === pfcId);
      const to = blocks.findIndex((b) => b[0].task.pfcId === targetId);
      if (from === -1 || to === -1) return false;
      const [moved] = blocks.splice(from, 1);
      const targetIndex = blocks.findIndex((b) => b[0].task.pfcId === targetId);
      blocks.splice(position === 'before' ? targetIndex : targetIndex + 1, 0, moved);
      newOrder = blocks.flat();
    } else {
      const siblings = entries.filter((e) => e.task.parent === dragged.task.parent);
      const from = siblings.indexOf(dragged);
      if (from === -1) return false;
      siblings.splice(from, 1);
      const to = siblings.findIndex((e) => e.task.pfcId === targetId);
      if (to === -1) return false;
      siblings.splice(position === 'before' ? to : to + 1, 0, dragged);
      let si = 0;
      newOrder = entries.map((e) =>
        e.task.parent === dragged.task.parent ? (siblings[si++] as TaskLineEntry) : e,
      );
    }
    const slots: number[] = [];
    draft.entries.forEach((entry, index) => {
      if (entry.kind === 'task') slots.push(index);
    });
    for (let i = 0; i < slots.length; i += 1) {
      draft.entries[slots[i]] = newOrder[i];
    }
    return true;
  }

  async reorderTask(
    pfcId: string,
    targetId: string,
    position: 'before' | 'after',
  ): Promise<TaskSnapshot> {
    const { snapshot } = await this.runMutation((draft, { nowIso }) => {
      const changed = this.reorderInDraft(draft, pfcId, targetId, position);
      if (changed) {
        const moved = findTaskEntry(draft, pfcId);
        if (moved) markTaskDirty(draft, moved, nowIso);
      }
    });
    return snapshot;
  }

  async dragTask(
    pfcId: string,
    options: {
      patch?: TaskPatch;
      done?: boolean;
      targetId?: string;
      position?: 'before' | 'after';
    },
  ): Promise<TaskSnapshot> {
    const { snapshot } = await this.runMutation((draft, { nowIso }) => {
      const entry = findTaskEntry(draft, pfcId);
      if (!entry) throw new TaskNotFoundError(pfcId);
      let changed = false;
      if (options.done !== undefined && entry.task.done !== options.done) {
        const wasDone = entry.task.done;
        entry.task = applyDone(entry.task, options.done, nowIso);
        changed = true;
        if (options.done && !wasDone && entry.task.repeat) {
          this.appendRepeatOccurrence(draft, cloneTask(entry.task), nowIso);
        }
      }
      if (options.patch) {
        const updated = applyTaskPatch(entry.task, options.patch);
        if (JSON.stringify(updated) !== JSON.stringify(entry.task)) {
          entry.task = updated;
          changed = true;
        }
      }
      if (changed) markTaskDirty(draft, entry, nowIso);
      if (options.targetId && options.position) {
        const changed = this.reorderInDraft(draft, pfcId, options.targetId, options.position);
        if (changed) {
          const moved = findTaskEntry(draft, pfcId);
          if (moved) markTaskDirty(draft, moved, nowIso);
        }
      }
    });
    return snapshot;
  }

  async bulkUpdate(ids: readonly string[], patch: TaskPatch): Promise<TaskSnapshot> {
    const unique = [...new Set(ids)];
    if (unique.length === 0) return this.snapshot();
    const { snapshot } = await this.runMutation((draft, { nowIso }) => {
      for (const id of unique) {
        const entry = findTaskEntry(draft, id);
        if (!entry) throw new TaskNotFoundError(id);
        const updated = applyTaskPatch(entry.task, patch);
        if (JSON.stringify(updated) !== JSON.stringify(entry.task)) {
          entry.task = updated;
          markTaskDirty(draft, entry, nowIso);
        }
      }
    });
    return snapshot;
  }

  async bulkSetDone(ids: readonly string[], done: boolean): Promise<TaskSnapshot> {
    const unique = [...new Set(ids)];
    if (unique.length === 0) return this.snapshot();
    const { snapshot } = await this.runMutation((draft, { nowIso }) => {
      const spawned: Task[] = [];
      for (const id of unique) {
        const entry = findTaskEntry(draft, id);
        if (!entry) throw new TaskNotFoundError(id);
        if (entry.task.done === done) continue;
        const wasDone = entry.task.done;
        entry.task = applyDone(entry.task, done, nowIso);
        markTaskDirty(draft, entry, nowIso);
        if (done && !wasDone && entry.task.repeat) spawned.push(cloneTask(entry.task));
      }
      for (const task of spawned) this.appendRepeatOccurrence(draft, task, nowIso);
    });
    return snapshot;
  }

  /** 删除任务；父任务连同其全部一层子任务一起删除。返回撤销用删除块。 */
  async deleteTask(pfcId: string): Promise<DeleteTaskResult> {
    const { snapshot, result } = await this.runMutation((draft) => {
      const block = this.deleteBlockInDraft(draft, pfcId);
      return block;
    });
    this.recordRecentlyDeleted([result], 'deletedEntryId');
    return { snapshot, deleted: result };
  }

  private deleteBlockInDraft(draft: TaskDocument, pfcId: string): DeletedTaskBlock {
    const current = documentTasks(draft);
    const target = current.find((t) => t.pfcId === pfcId);
    if (!target) throw new TaskNotFoundError(pfcId);
    const siblings = current.filter((t) => t.parent === target.parent);
    const idx = siblings.findIndex((t) => t.pfcId === pfcId);
    const previousSiblingId = idx > 0 ? siblings[idx - 1].pfcId : null;
    const nextSiblingId = idx >= 0 && idx < siblings.length - 1 ? siblings[idx + 1].pfcId : null;
    const { removed } = deleteTaskSubtree(current, pfcId);
    const removedIds = new Set(removed.map((t) => t.pfcId));
    draft.entries = draft.entries.filter(
      (entry) => !(entry.kind === 'task' && removedIds.has(entry.task.pfcId)),
    );
    return {
      tasks: removed.map(cloneTask),
      parentId: target.parent,
      previousSiblingId,
      nextSiblingId,
    };
  }

  async bulkDelete(
    ids: readonly string[],
  ): Promise<{ snapshot: TaskSnapshot; blocks: DeletedTaskBlock[] }> {
    const unique = [...new Set(ids)];
    if (unique.length === 0) return { snapshot: this.snapshot(), blocks: [] };
    const { snapshot, result } = await this.runMutation((draft) => {
      const initialIds = new Set(documentTasks(draft).map((t) => t.pfcId));
      for (const id of unique) {
        if (!initialIds.has(id)) throw new TaskNotFoundError(id);
      }
      const blocks: DeletedTaskBlock[] = [];
      for (const id of unique) {
        const live = documentTasks(draft);
        if (!live.some((t) => t.pfcId === id)) continue; // 已作为父任务的级联子任务被删除
        blocks.push(this.deleteBlockInDraft(draft, id));
      }
      return blocks;
    });
    this.recordRecentlyDeleted(result);
    return { snapshot, blocks: result };
  }

  private recordRecentlyDeleted(blocks: DeletedTaskBlock[], attachUndoField?: 'deletedEntryId'): void {
    if (blocks.length === 0) return;
    const tasks = blocks.flatMap((b) => b.tasks);
    const entry: RecentlyDeletedEntry = {
      id: this.generateId(),
      deletedAt: this.nowIso(),
      titles: blocks.map((b) => b.tasks[0]?.title ?? ''),
      taskCount: tasks.length,
      blocks: blocks.map((b) => ({
        parentId: b.parentId,
        previousSiblingId: b.previousSiblingId,
        nextSiblingId: b.nextSiblingId,
        tasks: b.tasks.map(cloneTask),
      })),
    };
    this.recentlyDeleted.unshift(entry);
    if (this.recentlyDeleted.length > RECENTLY_DELETED_MAX_ENTRIES) {
      this.recentlyDeleted.length = RECENTLY_DELETED_MAX_ENTRIES;
    }
    if (attachUndoField) {
      const last = this.undoStack[this.undoStack.length - 1];
      if (last) last.deletedEntryId = entry.id;
    }
    this.notifyTrashChanged();
  }

  listRecentlyDeleted(): readonly RecentlyDeletedEntry[] {
    // 读取时顺带清理超期条目（与 SP getEntries 行为一致）
    const before = this.recentlyDeleted.length;
    this.recentlyDeleted = pruneRecentlyDeleted(this.recentlyDeleted, this.now().getTime());
    if (this.recentlyDeleted.length !== before) this.notifyTrashChanged();
    return this.recentlyDeleted.map((entry) => ({
      id: entry.id,
      deletedAt: entry.deletedAt,
      titles: [...entry.titles],
      taskCount: entry.taskCount,
      blocks: entry.blocks.map((b) => ({
        parentId: b.parentId,
        previousSiblingId: b.previousSiblingId,
        nextSiblingId: b.nextSiblingId,
        tasks: b.tasks.map(cloneTask),
      })),
    }));
  }

  async restoreRecentlyDeleted(entryId: string): Promise<TaskSnapshot> {
    const entry = this.recentlyDeleted.find((e) => e.id === entryId);
    if (!entry) throw new TaskNotFoundError(entryId);
    const snapshot = await this.restoreDeletedBlocks(entry.blocks);
    this.recentlyDeleted = this.recentlyDeleted.filter((e) => e.id !== entryId);
    this.notifyTrashChanged();
    return snapshot;
  }

  /** 清空回收站：只丢弃删除记录，不改动任务文件（对齐 SP empty()）。 */
  async emptyRecentlyDeleted(): Promise<void> {
    if (this.recentlyDeleted.length === 0) return;
    this.recentlyDeleted = [];
    this.notifyTrashChanged();
  }

  /** 撤销删除：按原位置/原顺序/原元数据完整恢复（含被连带删除的子任务）。 */
  async restoreDeleted(block: DeletedTaskBlock): Promise<TaskSnapshot> {
    return this.restoreDeletedBlocks([block]);
  }

  async restoreDeletedBlocks(blocks: readonly DeletedTaskBlock[]): Promise<TaskSnapshot> {
    const { snapshot } = await this.runMutation((draft, { nowIso }) => {
      // 逆序恢复：后删除的块先回到原位，先删除的块才能用 nextSiblingId 找到锚点
      for (const block of [...blocks].reverse()) {
        this.restoreBlockInDraft(draft, block, nowIso);
      }
    });
    return snapshot;
  }

  private restoreBlockInDraft(draft: TaskDocument, block: DeletedTaskBlock, nowIso: string): void {
    if (!block.tasks.length) return;
    const existingIds = new Set(documentTasks(draft).map((t) => t.pfcId));
    for (const task of block.tasks) {
      if (existingIds.has(task.pfcId)) {
        throw new TaskValidationError(`恢复失败：任务已存在 ${task.pfcId}`);
      }
    }
    const newEntries: TaskLineEntry[] = block.tasks.map((task) => createTaskEntry(cloneTask(task)));

    let insertAt = -1;
    if (block.parentId !== null) {
      const parentEntry = findTaskEntry(draft, block.parentId);
      if (!parentEntry) throw new TaskNotFoundError(block.parentId);
      if (!parentEntry.persistedMeta) {
        markTaskDirty(draft, parentEntry, nowIso);
      }
      if (block.nextSiblingId) {
        const nextEntry = findTaskEntry(draft, block.nextSiblingId);
        if (nextEntry) insertAt = draft.entries.indexOf(nextEntry);
      }
      if (insertAt === -1 && block.previousSiblingId) {
        const prevEntry = findTaskEntry(draft, block.previousSiblingId);
        if (prevEntry) insertAt = draft.entries.indexOf(prevEntry) + 1;
      }
      if (insertAt === -1) {
        let last = -1;
        draft.entries.forEach((entry, index) => {
          if (
            entry.kind === 'task' &&
            (entry.task.pfcId === block.parentId || entry.task.parent === block.parentId)
          ) {
            last = index;
          }
        });
        insertAt = last + 1;
      }
    } else {
      if (block.nextSiblingId) {
        const nextEntry = findTaskEntry(draft, block.nextSiblingId);
        if (nextEntry) insertAt = draft.entries.indexOf(nextEntry);
      }
      if (insertAt === -1 && block.previousSiblingId) {
        const prevEntry = findTaskEntry(draft, block.previousSiblingId);
        if (prevEntry) {
          let last = -1;
          draft.entries.forEach((entry, index) => {
            if (
              entry.kind === 'task' &&
              (entry.task.pfcId === prevEntry.task.pfcId || entry.task.parent === prevEntry.task.pfcId)
            ) {
              last = index;
            }
          });
          insertAt = last + 1;
        }
      }
      if (insertAt === -1) insertAt = draft.entries.length;
    }
    draft.entries.splice(insertAt, 0, ...newEntries);
  }

  // ------------------------------------------------------------------ 撤销

  canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  undoCount(): number {
    return this.undoStack.length;
  }

  /** 撤销上一次写入：把文件内容恢复为那次写操作之前的内容（事务粒度）。 */
  async undo(): Promise<{ snapshot: TaskSnapshot; undone: boolean }> {
    await this.load();
    const record = this.undoStack[this.undoStack.length - 1];
    if (!record) return { snapshot: this.snapshot(), undone: false };
    const diskRaw = await this.files.read(this.path);
    if (diskRaw !== this.baseRaw) {
      throw new TaskConflictError(this.path, diskRaw);
    }
    const targetRaw = record.rawBefore;
    try {
      const dir = parentDir(this.path);
      if (dir) await this.files.ensureDir(dir);
      await this.files.write(this.path, targetRaw);
      const verify = await this.files.read(this.path);
      if (verify !== targetRaw) throw new Error('撤销写入后回读内容不一致');
    } catch (err) {
      if (this.baseRaw !== null) {
        try {
          await this.files.write(this.path, this.baseRaw);
        } catch {
          // 保留内存快照
        }
      }
      throw new TaskWriteError(this.path, err);
    }
    this.undoStack.pop();
    this.adopt(targetRaw);
    if (record.notesBefore || record.deletedEntryId) {
      const notesBefore = record.notesBefore;
      if (notesBefore) {
        for (const entry of (this.doc as TaskDocument).entries) {
          if (entry.kind !== 'task') continue;
          const note = notesBefore[entry.task.pfcId] ?? '';
          if (note) entry.task.notes = note;
          else delete entry.task.notes;
        }
        await this.syncItemMirror(this.doc as TaskDocument);
      }
      if (record.deletedEntryId) {
        const before = this.recentlyDeleted.length;
        this.recentlyDeleted = this.recentlyDeleted.filter((e) => e.id !== record.deletedEntryId);
        if (this.recentlyDeleted.length !== before) this.notifyTrashChanged();
      }
    }
    return { snapshot: this.snapshot(), undone: true };
  }

  async markWontDo(pfcId: string, value: boolean): Promise<TaskMutationResult> {
    const { snapshot, result } = await this.runMutation((draft, { nowIso }) => {
      const entry = findTaskEntry(draft, pfcId);
      if (!entry) throw new TaskNotFoundError(pfcId);
      const task = entry.task;
      if (value) {
        if (task.done && task.wontDo === true) return cloneTask(task);
        entry.task = { ...applyDone(task, true, nowIso), wontDo: true };
        if (!entry.task.wontDo) entry.task.wontDo = true;
        markTaskDirty(draft, entry, nowIso);
        return cloneTask(entry.task);
      }
      if (!task.done && task.wontDo !== true) return cloneTask(task);
      const updated: Task = { ...applyDone(task, false, nowIso) };
      delete updated.wontDo;
      entry.task = updated;
      markTaskDirty(draft, entry, nowIso);
      return cloneTask(updated);
    });
    return { snapshot, task: result };
  }

  async finishDay(input: FinishDayInput): Promise<FinishDayResult> {
    const { snapshot, result } = await this.runMutation((draft, { nowIso }) => {
      let archivedCount = 0;
      if (input.archiveDone !== false) {
        const allEntries = draft.entries.filter(
          (entry): entry is TaskLineEntry => entry.kind === 'task',
        );
        const doneIds = new Set(
          allEntries.filter((entry) => entry.task.done).map((entry) => entry.task.pfcId),
        );
        // 父任务完成时其子任务一并归档，避免留下无父级的子任务
        for (const entry of allEntries) {
          const task = entry.task;
          if (task.archived === true) continue;
          if (task.done || (task.parent && doneIds.has(task.parent))) {
            entry.task = { ...task, archived: true };
            markTaskDirty(draft, entry, nowIso);
            archivedCount += 1;
          }
        }
      }
      const heading = `## 完成一天 ${input.date}`;
      const existsAlready = draft.entries.some(
        (entry) => entry.kind === 'raw' && entry.raw.trim() === heading,
      );
      if (existsAlready) {
        return { movedCount: 0, appended: false, archivedCount };
      }
      let movedCount = 0;
      for (const id of [...new Set(input.movedIds)]) {
        const entry = findTaskEntry(draft, id);
        if (!entry || entry.task.done) continue;
        const updated = applyTaskPatch(entry.task, { scheduled: input.nextDate });
        if (JSON.stringify(updated) === JSON.stringify(entry.task)) continue;
        entry.task = updated;
        markTaskDirty(draft, entry, nowIso);
        movedCount += 1;
      }
      let appended = false;
      if (input.summaryMarkdown.trim() !== '') {
        const lines = input.summaryMarkdown.replace(/\r\n?/g, '\n').split('\n');
        if (draft.entries.length > 0) draft.entries.push({ kind: 'raw', raw: '' });
        for (const line of lines) draft.entries.push({ kind: 'raw', raw: line });
        draft.trailingNewline = true;
        appended = true;
      }
      return { movedCount, appended, archivedCount };
    });
    return {
      snapshot,
      movedCount: result.movedCount,
      appended: result.appended,
      archivedCount: result.archivedCount,
    };
  }

  // ------------------------------------------------------------------ 实体同步

  async renameProject(oldName: string, newName: string): Promise<TaskSnapshot> {
    const oldNorm = oldName.trim();
    const newNorm = normalizeTitle(newName);
    const { snapshot } = await this.runMutation((draft, { nowIso }) => {
      for (const entry of draft.entries) {
        if (entry.kind !== 'task' || entry.task.project !== oldNorm) continue;
        entry.task = { ...entry.task, project: newNorm };
        markTaskDirty(draft, entry, nowIso);
      }
    });
    return snapshot;
  }

  async deleteProject(name: string): Promise<TaskSnapshot> {
    const norm = name.trim();
    const { snapshot } = await this.runMutation((draft, { nowIso }) => {
      for (const entry of draft.entries) {
        if (entry.kind !== 'task' || entry.task.project !== norm) continue;
        entry.task = { ...entry.task, project: null, sectionId: null };
        markTaskDirty(draft, entry, nowIso);
      }
    });
    return snapshot;
  }

  async renameTag(oldName: string, newName: string): Promise<TaskSnapshot> {
    const oldNorm = oldName.trim().replace(/^#+/, '');
    const newNorm = normalizeTitle(newName).replace(/^#+/, '');
    if (/\s/.test(newNorm)) throw new TaskValidationError('标签不能包含空白');
    const { snapshot } = await this.runMutation((draft, { nowIso }) => {
      for (const entry of draft.entries) {
        if (entry.kind !== 'task' || !entry.task.tags.includes(oldNorm)) continue;
        const tags: string[] = [];
        for (const tag of entry.task.tags) {
          const next = tag === oldNorm ? newNorm : tag;
          if (!tags.includes(next)) tags.push(next);
        }
        entry.task = { ...entry.task, tags };
        markTaskDirty(draft, entry, nowIso);
      }
    });
    return snapshot;
  }

  async deleteTag(name: string): Promise<TaskSnapshot> {
    const norm = name.trim().replace(/^#+/, '');
    const { snapshot } = await this.runMutation((draft, { nowIso }) => {
      for (const entry of draft.entries) {
        if (entry.kind !== 'task' || !entry.task.tags.includes(norm)) continue;
        entry.task = { ...entry.task, tags: entry.task.tags.filter((t) => t !== norm) };
        markTaskDirty(draft, entry, nowIso);
      }
    });
    return snapshot;
  }
}

export { DEFAULT_TASK_FILE };
