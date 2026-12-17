import type { Task } from '../domain/task';

/**
 * 最近删除（回收站）模型与规范化（对齐 Super Productivity `features/tasks/recently-deleted`）。
 *
 * - 保留期固定 30 天（SP：`RECENTLY_DELETED_RETENTION_DAYS = 30`，不做成设置项）；
 * - 设备本地持久化（由插件写入 data.json 的 `recentlyDeleted`），不进入任务 Markdown；
 * - 每批删除记录被删任务块（含父子任务、原位置锚点、完整元数据），按删除批次恢复；
 * - 最多保留 20 批，超期/超量自动清理。
 */

/** 删除记录：撤销时按原位置/原顺序/原元数据完整恢复。 */
export interface DeletedTaskBlock {
  tasks: Task[];
  parentId: string | null;
  previousSiblingId: string | null;
  nextSiblingId: string | null;
}

/** 最近删除记录（回收站，按删除批次；持久化保留最近 20 批、30 天内有效）。 */
export interface RecentlyDeletedEntry {
  id: string;
  deletedAt: string;
  titles: string[];
  taskCount: number;
  blocks: DeletedTaskBlock[];
}

export const RECENTLY_DELETED_RETENTION_DAYS = 30;
export const RECENTLY_DELETED_RETENTION_MS = RECENTLY_DELETED_RETENTION_DAYS * 24 * 60 * 60 * 1000;
export const RECENTLY_DELETED_MAX_ENTRIES = 20;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function normalizeId(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value : null;
}

function normalizeStoredTask(raw: unknown): Task | null {
  if (!isRecord(raw)) return null;
  const pfcId = normalizeId(raw.pfcId);
  if (!pfcId || typeof raw.title !== 'string') return null;
  const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);
  const task: Task = {
    pfcId,
    title: raw.title,
    project: str(raw.project),
    priority: raw.priority === 'high' || raw.priority === 'medium' || raw.priority === 'low' ? raw.priority : null,
    scheduled: str(raw.scheduled),
    due: str(raw.due),
    tags: Array.isArray(raw.tags) ? raw.tags.filter((t): t is string => typeof t === 'string') : [],
    created: str(raw.created),
    completedAt: str(raw.completedAt),
    parent: str(raw.parent),
    done: raw.done === true,
  };
  if (typeof raw.notes === 'string') task.notes = raw.notes;
  if (typeof raw.timeEstimate === 'number' && Number.isFinite(raw.timeEstimate)) task.timeEstimate = raw.timeEstimate;
  if (typeof raw.timeSpent === 'number' && Number.isFinite(raw.timeSpent)) task.timeSpent = raw.timeSpent;
  if (typeof raw.scheduledTime === 'string') task.scheduledTime = raw.scheduledTime;
  if (typeof raw.dueTime === 'string') task.dueTime = raw.dueTime;
  if (typeof raw.repeat === 'string') task.repeat = raw.repeat as Task['repeat'];
  if (typeof raw.remindAt === 'string') task.remindAt = raw.remindAt;
  if (typeof raw.sectionId === 'string') task.sectionId = raw.sectionId;
  if (raw.wontDo === true) task.wontDo = true;
  if (raw.archived === true) task.archived = true;
  return task;
}

function normalizeBlock(raw: unknown): DeletedTaskBlock | null {
  if (!isRecord(raw) || !Array.isArray(raw.tasks)) return null;
  const tasks: Task[] = [];
  for (const item of raw.tasks) {
    const task = normalizeStoredTask(item);
    if (!task) return null;
    tasks.push(task);
  }
  if (tasks.length === 0) return null;
  return {
    tasks,
    parentId: normalizeId(raw.parentId),
    previousSiblingId: normalizeId(raw.previousSiblingId),
    nextSiblingId: normalizeId(raw.nextSiblingId),
  };
}

/** 把 data.json 中读取到的任意值收敛为合法的最近删除列表（丢弃坏条目，按删除时间倒序，最多 20 批）。 */
export function normalizeRecentlyDeleted(raw: unknown): RecentlyDeletedEntry[] {
  if (!Array.isArray(raw)) return [];
  const out: RecentlyDeletedEntry[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (!isRecord(item)) continue;
    const id = normalizeId(item.id);
    if (!id || seen.has(id)) continue;
    const deletedAtRaw = typeof item.deletedAt === 'string' ? Date.parse(item.deletedAt) : NaN;
    if (!Number.isFinite(deletedAtRaw)) continue;
    if (!Array.isArray(item.blocks)) continue;
    const blocks: DeletedTaskBlock[] = [];
    for (const b of item.blocks) {
      const block = normalizeBlock(b);
      if (block) blocks.push(block);
    }
    if (blocks.length === 0) continue;
    const titles = blocks.map((b) => (typeof b.tasks[0]?.title === 'string' ? b.tasks[0].title : ''));
    const taskCount = blocks.reduce((sum, b) => sum + b.tasks.length, 0);
    seen.add(id);
    out.push({
      id,
      deletedAt: new Date(deletedAtRaw).toISOString(),
      titles,
      taskCount,
      blocks,
    });
  }
  out.sort((a, b) => Date.parse(b.deletedAt) - Date.parse(a.deletedAt));
  return out.slice(0, RECENTLY_DELETED_MAX_ENTRIES);
}

export function isRecentlyDeletedExpired(
  entry: Pick<RecentlyDeletedEntry, 'deletedAt'>,
  nowMs: number,
): boolean {
  const at = Date.parse(entry.deletedAt);
  if (!Number.isFinite(at)) return true;
  return nowMs - at > RECENTLY_DELETED_RETENTION_MS;
}

/** 过滤超期条目（保留期内原样保留，保持输入顺序）。 */
export function pruneRecentlyDeleted(
  entries: readonly RecentlyDeletedEntry[],
  nowMs: number,
): RecentlyDeletedEntry[] {
  return entries.filter((entry) => !isRecentlyDeletedExpired(entry, nowMs));
}