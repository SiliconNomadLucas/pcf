import { TaskNotFoundError, TaskValidationError } from './errors';
import {
  cloneTask,
  isValidDateString,
  normalizeDate,
  normalizeMinutes,
  normalizeNotes,
  normalizePriority,
  normalizeProject,
  normalizeRemindAt,
  normalizeAttachments,
  normalizeRepeat,
  normalizeRepeatCfg,
  normalizeSectionId,
  normalizeTags,
  normalizeWorklog,
  normalizeTimeOfDay,
  normalizeTitle,
  type AddPlacement,
  type Task,
  type TaskPatch,
} from './task';

/**
 * 纯领域操作（不依赖 Obsidian、无 IO、不修改入参）。
 * 数组顺序即文件行顺序（顶层任务块 = 父任务紧跟其一层子任务）。
 */

export type MoveDirection = 'up' | 'down';

export function findTask(tasks: readonly Task[], pfcId: string): Task | undefined {
  return tasks.find((t) => t.pfcId === pfcId);
}

export function getChildren(tasks: readonly Task[], parentId: string): Task[] {
  return tasks.filter((t) => t.parent === parentId);
}

/**
 * 完成/取消完成：仅改目标任务，不联动子任务（SP 规则）。
 * 完成时写 completedAt（已有则保留），取消完成清空 completedAt。
 */
export function applyDone(task: Task, done: boolean, nowIso: string): Task {
  if (task.done === done) return cloneTask(task);
  return {
    ...cloneTask(task),
    done,
    completedAt: done ? (task.completedAt ?? nowIso) : null,
  };
}

/** 修改字段（标题/项目/优先级/计划/截止/标签）；不改完成状态、父子关系与 created。 */
export function applyTaskPatch(task: Task, patch: TaskPatch): Task {
  const next = cloneTask(task);
  if (patch.title !== undefined) {
    next.title = normalizeTitle(patch.title);
  }
  if (patch.project !== undefined) {
    next.project = normalizeProject(patch.project);
  }
  if (patch.priority !== undefined) {
    next.priority = normalizePriority(patch.priority);
  }
  if (patch.scheduled !== undefined) {
    next.scheduled = normalizeDate(patch.scheduled, 'scheduled');
  }
  if (patch.due !== undefined) {
    next.due = normalizeDate(patch.due, 'due');
  }
  if (patch.tags !== undefined) {
    next.tags = normalizeTags(patch.tags);
  }
  if (patch.notes !== undefined) {
    next.notes = normalizeNotes(patch.notes);
  }
  if (patch.timeEstimate !== undefined) {
    next.timeEstimate = normalizeMinutes(patch.timeEstimate, 'timeEstimate');
  }
  if (patch.timeSpent !== undefined) {
    next.timeSpent = normalizeMinutes(patch.timeSpent, 'timeSpent');
  }
  if (patch.scheduledTime !== undefined) {
    next.scheduledTime = normalizeTimeOfDay(patch.scheduledTime, 'scheduledTime');
  } else if (patch.scheduled === null) {
    next.scheduledTime = null;
  }
  if (patch.dueTime !== undefined) {
    next.dueTime = normalizeTimeOfDay(patch.dueTime, 'dueTime');
  } else if (patch.due === null) {
    next.dueTime = null;
  }
  if (patch.repeat !== undefined) {
    next.repeat = normalizeRepeat(patch.repeat);
    if (next.repeat === null && patch.repeatCfg === undefined) delete next.repeatCfg;
  }
  if (patch.repeatCfg !== undefined) {
    const cfg = normalizeRepeatCfg(patch.repeatCfg);
    if (cfg) next.repeatCfg = cfg;
    else delete next.repeatCfg;
  }
  if (patch.attachments !== undefined) {
    const atts = normalizeAttachments(patch.attachments);
    if (atts.length > 0) next.attachments = atts;
    else delete next.attachments;
  }
  if (patch.worklog !== undefined) {
    const wl = normalizeWorklog(patch.worklog);
    if (wl.length > 0) next.worklog = wl;
    else delete next.worklog;
  }
  if (patch.remindAt !== undefined) {
    next.remindAt = normalizeRemindAt(patch.remindAt);
  }
  if (patch.wontDo !== undefined) {
    next.wontDo = patch.wontDo === true ? true : undefined;
    if (next.wontDo === undefined) delete next.wontDo;
  }
  if (patch.sectionId !== undefined) {
    next.sectionId = normalizeSectionId(patch.sectionId);
  } else if (patch.project !== undefined && next.project !== task.project) {
    // 换项目后旧项目分组失效
    next.sectionId = null;
  }
  if (patch.archived !== undefined) {
    if (patch.archived === true) next.archived = true;
    else delete next.archived;
  }
  return next;
}

/** 校验任务列表满足 v0.1.0 硬约束：ID 唯一、父任务存在、仅一层、无自引用。 */
export function assertValidHierarchy(tasks: readonly Task[]): void {
  const byId = new Map<string, Task>();
  for (const task of tasks) {
    if (!task.pfcId) {
      throw new TaskValidationError('任务缺少 pfc_id');
    }
    if (byId.has(task.pfcId)) {
      throw new TaskValidationError(`任务 pfc_id 重复：${task.pfcId}`);
    }
    byId.set(task.pfcId, task);
  }
  for (const task of tasks) {
    if (task.parent === null) continue;
    if (task.parent === task.pfcId) {
      throw new TaskValidationError(`任务不能把自己作为父任务：${task.pfcId}`);
    }
    const parent = byId.get(task.parent);
    if (!parent) {
      throw new TaskValidationError(`子任务 ${task.pfcId} 的父任务不存在：${task.parent}`);
    }
    if (parent.parent !== null) {
      throw new TaskValidationError(`子任务仅支持一层：${task.pfcId} 不能挂在子任务 ${parent.pfcId} 下`);
    }
  }
}

/** 把新任务按位置插入任务数组（返回新数组）。 */
export function insertTask(tasks: readonly Task[], task: Task, placement: AddPlacement): Task[] {
  if (placement.at === 'bottom') {
    return [...tasks.map(cloneTask), cloneTask(task)];
  }
  if (placement.at === 'top') {
    return [cloneTask(task), ...tasks.map(cloneTask)];
  }
  const parent = tasks.find((t) => t.pfcId === placement.parentId);
  if (!parent) {
    throw new TaskNotFoundError(placement.parentId);
  }
  if (parent.parent !== null) {
    throw new TaskValidationError('子任务仅支持一层：不能在子任务下继续添加子任务');
  }
  if (task.parent !== parent.pfcId) {
    throw new TaskValidationError('子任务的 parent 必须指向其父任务');
  }
  const result = tasks.map(cloneTask);
  // 插到父任务及其现有子任务块的最后
  let lastIndex = -1;
  result.forEach((t, index) => {
    if (t.pfcId === parent.pfcId || t.parent === parent.pfcId) {
      lastIndex = index;
    }
  });
  result.splice(lastIndex + 1, 0, cloneTask(task));
  return result;
}

interface TaskBlock {
  parent: Task;
  children: Task[];
}

/** 将扁平列表按“顶层任务块（父 + 直属子任务）”重组（保持原相对顺序）。 */
function buildBlocks(tasks: readonly Task[]): TaskBlock[] {
  const blocks: TaskBlock[] = [];
  const byParent = new Map<string, TaskBlock>();
  const topIds = new Set<string>();
  for (const task of tasks) {
    if (task.parent === null) {
      const block: TaskBlock = { parent: task, children: [] };
      blocks.push(block);
      byParent.set(task.pfcId, block);
      topIds.add(task.pfcId);
    }
  }
  for (const task of tasks) {
    if (task.parent === null) continue;
    if (!topIds.has(task.parent)) {
      // 父任务缺失的孤儿：降级为独立顶层块，绝不丢任务
      blocks.push({ parent: task, children: [] });
      continue;
    }
    const owner = byParent.get(task.parent);
    if (owner && owner.parent.pfcId !== task.pfcId) {
      owner.children.push(task);
    }
  }
  return blocks;
}

/**
 * 上/下移动任务（纯函数）：
 * - 顶层任务：与相邻顶层任务的“整块（父 + 子任务）”交换顺序；
 * - 子任务：仅在同一父任务的兄弟之间交换；
 * - 已在边界时返回 null（无变化）。
 */
export function moveTask(tasks: readonly Task[], pfcId: string, direction: MoveDirection): Task[] | null {
  const target = findTask(tasks, pfcId);
  if (!target) {
    throw new TaskNotFoundError(pfcId);
  }
  if (target.parent === null) {
    const blocks = buildBlocks(tasks);
    const index = blocks.findIndex((b) => b.parent.pfcId === pfcId);
    if (index === -1) return null;
    const swapWith = direction === 'up' ? index - 1 : index + 1;
    if (swapWith < 0 || swapWith >= blocks.length) return null;
    const nextBlocks = blocks.slice();
    [nextBlocks[index], nextBlocks[swapWith]] = [nextBlocks[swapWith], nextBlocks[index]];
    const flattened: Task[] = [];
    for (const block of nextBlocks) {
      flattened.push(cloneTask(block.parent));
      for (const child of block.children) flattened.push(cloneTask(child));
    }
    return flattened;
  }

  const siblingIndices: number[] = [];
  tasks.forEach((t, index) => {
    if (t.parent === target.parent) siblingIndices.push(index);
  });
  const pos = siblingIndices.findIndex((index) => tasks[index].pfcId === pfcId);
  const swapPos = direction === 'up' ? pos - 1 : pos + 1;
  if (pos === -1 || swapPos < 0 || swapPos >= siblingIndices.length) return null;
  const copy = tasks.map(cloneTask);
  const a = siblingIndices[pos];
  const b = siblingIndices[swapPos];
  [copy[a], copy[b]] = [copy[b], copy[a]];
  return copy;
}

/**
 * 删除任务：若为父任务则连同其全部一层子任务一起删除（SP 规则）。
 * 返回剩余任务与按原相对顺序记录的已删任务（供撤销恢复）。
 */
export function deleteTaskSubtree(
  tasks: readonly Task[],
  pfcId: string,
): { tasks: Task[]; removed: Task[] } {
  const target = findTask(tasks, pfcId);
  if (!target) {
    throw new TaskNotFoundError(pfcId);
  }
  const removedIds = new Set<string>([pfcId]);
  for (const task of tasks) {
    if (task.parent === pfcId) removedIds.add(task.pfcId);
  }
  const remaining: Task[] = [];
  const removed: Task[] = [];
  for (const task of tasks) {
    if (removedIds.has(task.pfcId)) removed.push(cloneTask(task));
    else remaining.push(cloneTask(task));
  }
  return { tasks: remaining, removed };
}

/** 供 UI/排序测试：任务当前顺序的 pfc_id 列表。 */
export function taskIds(tasks: readonly Task[]): string[] {
  return tasks.map((t) => t.pfcId);
}

export { cloneTask, isValidDateString };
