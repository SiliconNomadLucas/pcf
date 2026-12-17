import type { Task } from './task';

/**
 * 项目 / 标签实体与项目内分组（Sections）领域模型（v0.2 扩展）。
 * 实体元数据（颜色、归档）与分组定义存于插件设置 data.json；任务里的 project / tags / sectionId
 * 仍是 Markdown 中可读的字符串引用。纯逻辑、无 IO。
 */

export const ENTITY_COLORS = [
  'red',
  'orange',
  'yellow',
  'green',
  'cyan',
  'blue',
  'purple',
  'pink',
  'gray',
] as const;
export type EntityColor = (typeof ENTITY_COLORS)[number];

export const ENTITY_COLOR_LABELS: Record<EntityColor, string> = {
  red: '红',
  orange: '橙',
  yellow: '黄',
  green: '绿',
  cyan: '青',
  blue: '蓝',
  purple: '紫',
  pink: '粉',
  gray: '灰',
};

export interface ProjectEntity {
  name: string;
  color: EntityColor;
  archived: boolean;
  /** 侧栏隐藏（显示/隐藏设置）。 */
  hidden?: boolean;
  /** 可选图标：Lucide 图标名（如 calendar-check）或 emoji，用于侧栏/芯片/镜像 Markdown。 */
  icon?: string;
  /**
   * 项目已完成（对齐 SP Project.isDone）：与“归档”区分——归档是静默收起，完成是一次有仪式感的收尾。
   * 完成项目时同时置 archived=true（从活动菜单隐藏）并记录 completedAt；重新打开会同时清除两者。
   */
  done?: boolean;
  /** 完成时间（ISO 8601 字符串；仅 done=true 时存在）。 */
  completedAt?: string | null;
  /** 项目备注（Markdown；在 PFC/projects/<项目>.md 的「## 备注」区域直接编辑并同步至此）。 */
  notes?: string;
  /** 所属项目文件夹 id（见 ProjectFolder；空表示根级）。 */
  folderId?: string;
  /** 项目开始日期（YYYY-MM-DD，可选）。 */
  startDate?: string;
  /** 项目截止日期（YYYY-MM-DD，可选）。 */
  dueDate?: string;
  /** 项目状态：进行中 / 暂停 / 已完成 / 已归档（与 archived/done 同步保存）。 */
  status?: ProjectStatus;
  /** 项目标签（可读字符串数组，独立于任务标签；用于筛选/标注）。 */
  tags?: string[];
  /** 项目完成回顾：目标达成度（1–5 星，可选）。 */
  reviewGoal?: number;
  /** 项目完成评估：项目满意度（1–5 星，可选）。 */
  reviewSatisfaction?: number;
  /** 项目完成复盘笔记（Markdown；镜像到 PFC/projects/<项目>.md 的「## 项目复盘」）。 */
  reviewNote?: string;
}

/** 项目文件夹（对齐 SP 项目树：可嵌套，文件夹内放项目；删文件夹不删项目）。 */
export interface ProjectFolder {
  id: string;
  title: string;
  parentId: string | null;
}

export function normalizeProjectFolders(raw: unknown): ProjectFolder[] {
  if (!Array.isArray(raw)) return [];
  const out: ProjectFolder[] = [];
  for (const item of raw) {
    if (item === null || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const id = typeof obj.id === 'string' ? obj.id.trim().slice(0, 80) : '';
    const title = typeof obj.title === 'string' ? obj.title.trim().slice(0, 120) : '';
    if (!id || !title || out.some((f) => f.id === id)) continue;
    const parentId = typeof obj.parentId === 'string' && obj.parentId.trim() ? obj.parentId.trim() : null;
    out.push({ id, title, parentId: parentId === id ? null : parentId });
  }
  const ids = new Set(out.map((f) => f.id));
  return out.map((f) => {
    let parentId = f.parentId && ids.has(f.parentId) ? f.parentId : null;
    const seen = new Set<string>([f.id]);
    let cursor = parentId;
    while (cursor) {
      if (seen.has(cursor)) {
        parentId = null;
        break;
      }
      seen.add(cursor);
      cursor = out.find((p) => p.id === cursor)?.parentId ?? null;
    }
    return { ...f, parentId };
  });
}

export const TAG_CATEGORIES = ['domain', 'attribute', 'topic'] as const;
export type TagCategory = (typeof TAG_CATEGORIES)[number];

export const TAG_CATEGORY_LABELS: Record<TagCategory, string> = {
  domain: '领域标签',
  attribute: '属性标签',
  topic: '主题标签',
};

/** 默认标签：按类型预置（用户可删除/隐藏/改名，删除后不会再次自动补回）。 */
export interface DefaultTagDefinition {
  name: string;
  color: EntityColor;
  category: TagCategory;
}

/** V010-58：默认优先级标签（高/中/低），取代旧版单个「优先级」标签。 */
export const PRIORITY_TAG_DEFINITIONS: readonly DefaultTagDefinition[] = [
  { name: '高优先级', color: 'red', category: 'attribute' },
  { name: '中优先级', color: 'orange', category: 'attribute' },
  { name: '低优先级', color: 'blue', category: 'attribute' },
];

/** 旧版默认标签中用于迁移的属性标签名。 */
export const LEGACY_PRIORITY_TAG_NAME = '优先级';

export const DEFAULT_TAG_DEFINITIONS: readonly DefaultTagDefinition[] = [
  // 领域标签
  { name: '职业发展', color: 'blue', category: 'domain' },
  { name: '个人事业', color: 'cyan', category: 'domain' },
  { name: '学习认知', color: 'purple', category: 'domain' },
  { name: '健康生活', color: 'green', category: 'domain' },
  { name: '财务管理', color: 'yellow', category: 'domain' },
  { name: '人际关系', color: 'pink', category: 'domain' },
  { name: '生活管理', color: 'orange', category: 'domain' },
  { name: '休闲娱乐', color: 'red', category: 'domain' },
  // 属性标签
  { name: '重要', color: 'red', category: 'attribute' },
  { name: '紧急', color: 'orange', category: 'attribute' },
  ...PRIORITY_TAG_DEFINITIONS,
  // 主题标签
  { name: '习惯', color: 'green', category: 'topic' },
  { name: '纪念日', color: 'pink', category: 'topic' },
  { name: '生日', color: 'red', category: 'topic' },
  { name: '购物车', color: 'orange', category: 'topic' },
  { name: '书籍', color: 'blue', category: 'topic' },
  { name: '电影', color: 'purple', category: 'topic' },
  { name: '旅行', color: 'cyan', category: 'topic' },
];

export function isTagCategory(value: unknown): value is TagCategory {
  return typeof value === 'string' && (TAG_CATEGORIES as readonly string[]).includes(value);
}

export function normalizeTagCategory(value: unknown): TagCategory | undefined {
  return isTagCategory(value) ? value : undefined;
}

export function defaultTagEntities(): TagEntity[] {
  return DEFAULT_TAG_DEFINITIONS.map((def) => ({
    name: def.name,
    color: def.color,
    category: def.category,
  }));
}

/**
 * 首次初始化默认标签：保留已有实体（名称/颜色/隐藏等），仅补齐缺失的默认标签；
 * 用户已有的同名标签若无类型，则补上默认类型。返回是否发生变化。
 */
export function seedDefaultTagEntities(existing: readonly TagEntity[]): {
  entities: TagEntity[];
  changed: boolean;
} {
  let changed = false;
  const byName = new Map(DEFAULT_TAG_DEFINITIONS.map((def) => [def.name, def]));
  const seen = new Set<string>();
  const next: TagEntity[] = [];
  for (const entity of existing) {
    seen.add(entity.name);
    const def = byName.get(entity.name);
    if (def && !entity.category) {
      next.push({ ...entity, category: def.category });
      changed = true;
    } else {
      next.push(entity);
    }
  }
  for (const def of DEFAULT_TAG_DEFINITIONS) {
    if (seen.has(def.name)) continue;
    next.push({ name: def.name, color: def.color, category: def.category });
    changed = true;
  }
  return { entities: next, changed };
}

/**
 * V010-58 迁移旧版默认「优先级」标签 → 高/中/低三个优先级标签。
 * 仅当存在旧版「优先级」实体时执行；已有同名新标签保留用户设置，缺失的按位置补齐。
 */
export function migrateLegacyPriorityTags(existing: readonly TagEntity[]): {
  entities: TagEntity[];
  changed: boolean;
} {
  const priorityNames = new Set(PRIORITY_TAG_DEFINITIONS.map((def) => def.name));
  const legacyIndex = existing.findIndex((entity) => entity.name === LEGACY_PRIORITY_TAG_NAME);
  if (legacyIndex < 0) return { entities: [...existing], changed: false };
  const existingPriority = new Map(
    existing.filter((entity) => priorityNames.has(entity.name)).map((entity) => [entity.name, entity]),
  );
  const keep = (entity: TagEntity): boolean =>
    entity.name !== LEGACY_PRIORITY_TAG_NAME && !priorityNames.has(entity.name);
  const insertAt = existing.slice(0, legacyIndex).filter(keep).length;
  const next = existing.filter(keep);
  const priorityEntities: TagEntity[] = PRIORITY_TAG_DEFINITIONS.map(
    (def) => existingPriority.get(def.name) ?? { name: def.name, color: def.color, category: def.category },
  );
  next.splice(insertAt, 0, ...priorityEntities);
  return { entities: next, changed: true };
}

export interface TagEntity {
  name: string;
  color: EntityColor;
  /** 标签类型：领域 / 属性 / 主题；旧标签或自定义标签可为空。 */
  category?: TagCategory;
  /** 侧栏隐藏（显示/隐藏设置）。 */
  hidden?: boolean;
  /** 可选标签图标：Lucide 图标名（如 book-open）或 emoji，用于芯片/侧栏展示。 */
  icon?: string;
  /** 内置默认视图使用的系统标签（urgent / important / in-progress）。 */
  system?: boolean;
}

export interface SectionDef {
  id: string;
  project: string;
  title: string;
}

export function isEntityColor(value: unknown): value is EntityColor {
  return typeof value === 'string' && (ENTITY_COLORS as readonly string[]).includes(value);
}

export function normalizeEntityColor(value: unknown, fallback: EntityColor): EntityColor {
  return isEntityColor(value) ? value : fallback;
}

/** 旧版 emoji 图标到 Lucide 图标名的兼容映射（全部 UI 图标只使用 Lucide）。 */
const LEGACY_EMOJI_ICON_MAP: Record<string, string> = {
  '⚡': 'zap', '❗': 'alert-circle', '⭐': 'star', '📚': 'book-open', '💼': 'briefcase',
  '❤️': 'heart', '❤': 'heart', '🏠': 'home', '🛒': 'shopping-cart', '🚀': 'rocket',
  '🔥': 'flame', '✅': 'circle-check', '📝': 'notebook-pen', '🎯': 'target', '💡': 'lightbulb',
  '📅': 'calendar', '⏰': 'alarm-clock', '☕': 'coffee', '🎮': 'gamepad-2', '🎵': 'music',
  '🎬': 'film', '📷': 'camera', '✈️': 'plane', '✈': 'plane', '🏃': 'footprints', '💪': 'dumbbell',
  '💰': 'piggy-bank', '📖': 'book-open', '🎓': 'graduation-cap', '🧠': 'brain', '🌱': 'sprout',
  '☀️': 'sun', '☀': 'sun', '⚠️': 'alert-triangle', '⚠': 'alert-triangle', '🔔': 'bell',
};

/** 图标字段规范化：仅接受 Lucide 图标名；旧 emoji 自动迁移为等价 Lucide 图标，其余非法值置空。 */
export function normalizeEntityIcon(value: unknown): string {
  if (typeof value !== 'string') return '';
  const raw = value.trim();
  if (isLucideIconName(raw)) return raw.slice(0, 40);
  return LEGACY_EMOJI_ICON_MAP[raw] ?? '';
}

/** 是否为 Lucide 图标名（小写字母/数字/连字符）。 */
export function isLucideIconName(value: string): boolean {
  return /^[a-z][a-z0-9-]*$/.test(value);
}

export function normalizeProjectEntities(raw: unknown): ProjectEntity[] {
  if (!Array.isArray(raw)) return [];
  const out: ProjectEntity[] = [];
  for (const item of raw) {
    if (item === null || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const name = typeof obj.name === 'string' ? obj.name.trim() : '';
    if (!name || out.some((e) => e.name === name)) continue;
    const rawStatus =
      typeof obj.status === 'string' && (PROJECT_STATUSES as readonly string[]).includes(obj.status)
        ? (obj.status as ProjectStatus)
        : null;
    const doneFlag = obj.done === true;
    const archivedFlag = obj.archived === true;
    const status: ProjectStatus =
      rawStatus ?? (doneFlag ? 'done' : archivedFlag ? 'archived' : 'active');
    const done = status === 'done';
    const archived = status === 'done' || status === 'archived';
    const completedAt =
      done && typeof obj.completedAt === 'string' && Number.isFinite(Date.parse(obj.completedAt))
        ? new Date(Date.parse(obj.completedAt)).toISOString()
        : null;
    const icon = normalizeEntityIcon(obj.icon);
    const notes = typeof obj.notes === 'string' ? obj.notes.replace(/\r\n?/g, '\n').trim() : '';
    const folderId = typeof obj.folderId === 'string' ? obj.folderId.trim().slice(0, 80) : '';
    const startDate = normalizeProjectDate(obj.startDate);
    const dueDate = normalizeProjectDate(obj.dueDate);
    const tags = normalizeProjectTags(obj.tags);
    const reviewGoal = normalizeProjectReviewScore(obj.reviewGoal);
    const reviewSatisfaction = normalizeProjectReviewScore(obj.reviewSatisfaction);
    const reviewNote = typeof obj.reviewNote === 'string' ? obj.reviewNote.replace(/\r\n?/g, '\n').trim() : '';
    out.push({
      name,
      color: normalizeEntityColor(obj.color, 'blue'),
      archived,
      status,
      ...(icon ? { icon } : {}),
      ...(obj.hidden === true ? { hidden: true } : {}),
      ...(done ? { done: true } : {}),
      ...(completedAt ? { completedAt } : {}),
      ...(notes ? { notes } : {}),
      ...(folderId ? { folderId } : {}),
      ...(startDate ? { startDate } : {}),
      ...(dueDate ? { dueDate } : {}),
      ...(tags.length > 0 ? { tags } : {}),
      ...(reviewGoal !== undefined ? { reviewGoal } : {}),
      ...(reviewSatisfaction !== undefined ? { reviewSatisfaction } : {}),
      ...(reviewNote ? { reviewNote } : {}),
    });
  }
  return out;
}

export const PROJECT_STATUSES = ['active', 'paused', 'done', 'archived'] as const;
export type ProjectStatus = (typeof PROJECT_STATUSES)[number];

export const PROJECT_STATUS_LABELS: Record<ProjectStatus, string> = {
  active: '进行中',
  paused: '暂停',
  done: '已完成',
  archived: '已归档',
};

export function normalizeProjectStatus(value: unknown): ProjectStatus | null {
  return typeof value === 'string' && (PROJECT_STATUSES as readonly string[]).includes(value)
    ? (value as ProjectStatus)
    : null;
}

/** 规范化 YYYY-MM-DD 日期；无效值返回空字符串。 */
export function normalizeProjectDate(value: unknown): string {
  if (typeof value !== 'string') return '';
  const v = value.trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return '';
  const t = Date.parse(`${v}T00:00:00Z`);
  if (!Number.isFinite(t)) return '';
  return new Date(t).toISOString().slice(0, 10) === v ? v : '';
}

/** 规范化项目回顾评分：1–5 的整数，其余返回 undefined。 */
export function normalizeProjectReviewScore(value: unknown): number | undefined {
  const n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : NaN;
  if (!Number.isFinite(n)) return undefined;
  const rounded = Math.round(n);
  if (rounded < 1 || rounded > 5) return undefined;
  return rounded;
}

/** 更新项目完成回顾（目标达成度 / 满意度 / 复盘笔记），保留其余字段。 */
export function applyProjectReview(
  entities: readonly ProjectEntity[],
  name: string,
  patch: { reviewGoal?: number | null; reviewSatisfaction?: number | null; reviewNote?: string },
): ProjectEntity[] {
  const note = typeof patch.reviewNote === 'string' ? patch.reviewNote.replace(/\r\n?/g, '\n').trim() : undefined;
  return entities.map((e) => {
    if (e.name !== name) return e;
    const next: ProjectEntity = { ...e };
    if ('reviewGoal' in patch) {
      const score = patch.reviewGoal == null ? undefined : normalizeProjectReviewScore(patch.reviewGoal);
      if (score === undefined) delete next.reviewGoal;
      else next.reviewGoal = score;
    }
    if ('reviewSatisfaction' in patch) {
      const score = patch.reviewSatisfaction == null ? undefined : normalizeProjectReviewScore(patch.reviewSatisfaction);
      if (score === undefined) delete next.reviewSatisfaction;
      else next.reviewSatisfaction = score;
    }
    if (note !== undefined) {
      if (note) next.reviewNote = note;
      else delete next.reviewNote;
    }
    return next;
  });
}

/** 规范化项目标签数组：去 #、去空白项、去重、限制数量。 */
export function normalizeProjectTags(value: unknown): string[] {
  const source = Array.isArray(value) ? value : typeof value === 'string' ? value.split(/[\s,，]+/) : [];
  const out: string[] = [];
  for (const item of source) {
    if (typeof item !== 'string') continue;
    const tag = item.trim().replace(/^#+/, '').slice(0, 40);
    if (!tag || /\s/.test(tag) || out.includes(tag)) continue;
    out.push(tag);
    if (out.length >= 20) break;
  }
  return out;
}

/** 项目状态：暂停 / 已完成（done，通常同时已归档）> 已归档 > 进行中。 */
export function projectStatus(input: Pick<ProjectEntity, 'archived' | 'done' | 'status'> | undefined): ProjectStatus {
  if (!input) return 'active';
  if (input.status === 'paused') return 'paused';
  if (input.done === true) return 'done';
  if (input.archived === true) return 'archived';
  const status = normalizeProjectStatus(input.status);
  if (status) return status;
  return 'active';
}

/** 写入项目状态并同步 archived/done/completedAt 兼容字段。 */
export function applyProjectStatus(
  entity: ProjectEntity,
  status: ProjectStatus,
  completedAtIso?: string,
): ProjectEntity {
  const next: ProjectEntity = { ...entity, status };
  if (status === 'done') {
    next.done = true;
    next.archived = true;
    next.completedAt = next.completedAt ?? completedAtIso ?? new Date().toISOString();
    delete next.hidden;
  } else if (status === 'archived') {
    next.archived = true;
    delete next.done;
    delete next.completedAt;
  } else {
    next.archived = false;
    delete next.done;
    delete next.completedAt;
  }
  return next;
}

/** 标记项目完成：done=true + archived=true + completedAt；实体不存在时新建。 */
export function completeProjectEntity(
  entities: readonly ProjectEntity[],
  name: string,
  color: EntityColor,
  completedAtIso: string,
): ProjectEntity[] {
  const existing = entities.find((e) => e.name === name);
  if (existing) {
    return entities.map((e) => {
      if (e.name !== name) return e;
      const next: ProjectEntity = { ...e, archived: true, done: true, status: 'done', completedAt: completedAtIso };
      delete next.hidden;
      return next;
    });
  }
  return [
    ...entities,
    { name, color, archived: true, done: true, status: 'done', completedAt: completedAtIso },
  ];
}

/** 重新打开项目：清除 done/archived/completedAt，回到活动列表。 */
export function reopenProjectEntity(entities: readonly ProjectEntity[], name: string): ProjectEntity[] {
  return entities.map((e) => {
    if (e.name !== name) return e;
    const next: ProjectEntity = { ...e, archived: false, status: 'active' };
    delete next.done;
    delete next.completedAt;
    return next;
  });
}

/** 归档 / 取消归档；取消归档一个已完成项目等同于重新打开。 */
export function setProjectArchived(
  entities: readonly ProjectEntity[],
  name: string,
  color: EntityColor,
  archived: boolean,
): ProjectEntity[] {
  if (!archived) {
    return entities.some((e) => e.name === name) ? reopenProjectEntity(entities, name) : [...entities];
  }
  const existing = entities.find((e) => e.name === name);
  if (existing) {
    return entities.map((e) =>
      e.name === name
        ? { ...e, archived: true, status: e.done === true ? 'done' : 'archived' }
        : e,
    );
  }
  return [...entities, { name, color, archived: true, status: 'archived' }];
}

export interface ProjectCompletionStats {
  /** 顶层任务总数（含已完成）。 */
  total: number;
  done: number;
  /** 未完成顶层任务数。 */
  open: number;
  /** 子任务未完成数。 */
  openSubtasks: number;
  /** 累计用时（分钟）。 */
  timeSpentMinutes: number;
  /** 最早任务创建时间（ISO 或 null）。 */
  startedAt: string | null;
}

/** 项目收尾统计（对齐 SP ProjectCompletionStats 的最小集：完成/总数、用时、起点）。 */
export function projectCompletionStats(tasks: readonly Task[], project: string): ProjectCompletionStats {
  let total = 0;
  let done = 0;
  let openSubtasks = 0;
  let timeSpentMinutes = 0;
  let startedAt: string | null = null;
  for (const task of tasks) {
    if (task.project !== project) continue;
    if (task.parent !== null) {
      if (!task.done) openSubtasks += 1;
      continue;
    }
    total += 1;
    if (task.done) done += 1;
    if (typeof task.timeSpent === 'number' && task.timeSpent > 0) timeSpentMinutes += task.timeSpent;
    if (task.created && (startedAt === null || task.created < startedAt)) startedAt = task.created;
  }
  return { total, done, open: total - done, openSubtasks, timeSpentMinutes, startedAt };
}

export function normalizeTagEntities(raw: unknown): TagEntity[] {
  if (!Array.isArray(raw)) return [];
  const out: TagEntity[] = [];
  for (const item of raw) {
    if (item === null || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const name = typeof obj.name === 'string' ? obj.name.trim().replace(/^#+/, '') : '';
    if (!name || /\s/.test(name) || out.some((e) => e.name === name)) continue;
    const icon = normalizeEntityIcon(obj.icon);
    const category = normalizeTagCategory(obj.category);
    out.push({
      name,
      color: normalizeEntityColor(obj.color, 'gray'),
      ...(category ? { category } : {}),
      ...(obj.hidden === true ? { hidden: true } : {}),
      ...(icon ? { icon } : {}),
      ...(obj.system === true ? { system: true } : {}),
    });
  }
  return out;
}

export function normalizeSections(raw: unknown): SectionDef[] {
  if (!Array.isArray(raw)) return [];
  const out: SectionDef[] = [];
  for (const item of raw) {
    if (item === null || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const id = typeof obj.id === 'string' ? obj.id.trim() : '';
    const project = typeof obj.project === 'string' ? obj.project.trim() : '';
    const title = typeof obj.title === 'string' ? obj.title.trim() : '';
    if (!id || !project || !title || out.some((s) => s.id === id)) continue;
    out.push({ id, project, title });
  }
  return out;
}

export function projectColor(name: string, entities: readonly ProjectEntity[]): EntityColor {
  return entities.find((e) => e.name === name)?.color ?? 'blue';
}

export function tagColor(name: string, entities: readonly TagEntity[]): EntityColor {
  return entities.find((e) => e.name === name)?.color ?? 'gray';
}

export function tagIcon(name: string, entities: readonly TagEntity[]): string | null {
  const icon = entities.find((e) => e.name === name)?.icon;
  return icon && icon.trim() !== '' ? icon : null;
}

export function projectIcon(name: string, entities: readonly ProjectEntity[]): string | null {
  const icon = entities.find((e) => e.name === name)?.icon;
  return icon && icon.trim() !== '' ? icon : null;
}

/** 侧栏项目列表：任务中出现的项目 + 非归档实体项目（并集，排序）。 */
export function sidebarProjects(
  tasks: readonly Task[],
  entities: readonly ProjectEntity[],
  order: readonly string[] = [],
): string[] {
  const hidden = new Set(
    entities.filter((e) => e.archived || e.hidden === true).map((e) => e.name),
  );
  const names = new Set<string>();
  for (const task of tasks) {
    if (task.project && !hidden.has(task.project)) names.add(task.project);
  }
  for (const entity of entities) {
    if (!entity.archived && entity.hidden !== true) names.add(entity.name);
  }
  return [...names].sort((a, b) => compareSidebarOrder(a, b, order));
}

/** 侧栏标签列表：任务中出现的标签 + 已命名的标签实体（并集，排序）。 */
export function sidebarTags(
  tasks: readonly Task[],
  entities: readonly TagEntity[],
  order: readonly string[] = [],
): string[] {
  const hidden = new Set(entities.filter((e) => e.hidden === true).map((e) => e.name));
  const names = new Set<string>();
  for (const task of tasks) for (const tag of task.tags) if (!hidden.has(tag)) names.add(tag);
  for (const entity of entities) if (entity.hidden !== true) names.add(entity.name);
  return [...names].sort((a, b) => compareSidebarOrder(a, b, order));
}

function compareSidebarOrder(a: string, b: string, order: readonly string[]): number {
  const ia = order.indexOf(a);
  const ib = order.indexOf(b);
  if (ia !== -1 || ib !== -1) {
    if (ia === -1) return 1;
    if (ib === -1) return -1;
    return ia - ib;
  }
  return a.localeCompare(b);
}

/** 某项目下的分组（保持定义顺序）。 */
export function sectionsForProject(sections: readonly SectionDef[], project: string | null): SectionDef[] {
  if (!project) return [];
  return sections.filter((s) => s.project === project);
}
