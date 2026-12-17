import type { SectionDef } from './entities';
import { sectionsForProject } from './entities';
import { isValidDateString, isValidRepeatRule, normalizeTags, repeatCfgForRule, type Priority, type RepeatCfg, type RepeatCycle, type RepeatQuickSetting, type RepeatRule, type Task } from './task';

/**
 * Super Productivity 对齐的视图/分组与 Add Task 短语法纯逻辑（V010-04）。
 * 不依赖 Obsidian / DOM；输入任务列表与“今天”日期字符串，输出可直接渲染的分组。
 */

export type ViewScope = 'today' | 'inbox' | 'project' | 'planned' | 'all' | 'schedule' | 'board' | 'matrix';

export interface ViewState {
  scope: ViewScope;
  /** scope==='project' 时的项目名。 */
  project: string | null;
  /** 标签筛选；null 表示不过滤。 */
  tag: string | null;
}

export interface TaskNode extends Task {
  /** 一层子任务（仅 parent 指向本任务的任务）。 */
  children: TaskNode[];
}

export interface TaskGroup {
  id: string;
  title: string;
  kind: 'active' | 'done';
  tasks: TaskNode[];
}

export interface BuiltView {
  scope: ViewScope;
  groups: TaskGroup[];
  /** 顶层活动任务数（不含 Done 组）。 */
  activeCount: number;
  /** Done 组顶层任务数。 */
  doneCount: number;
}

export interface QuickAddResult {
  title: string;
  tags: string[];
  scheduled: string | null;
  due: string | null;
}

const BOUNDARY_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

export function parseDayBoundary(boundary: string | null | undefined): { hours: number; minutes: number } {
  const m = typeof boundary === 'string' ? BOUNDARY_RE.exec(boundary) : null;
  if (!m) return { hours: 4, minutes: 0 };
  return { hours: Number(m[1]), minutes: Number(m[2]) };
}

export function formatLocalDate(date: Date): string {
  const y = String(date.getFullYear()).padStart(4, '0');
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/** 当前“今天”的日期（考虑日界线：默认 04:00 之前算前一天）。 */
export function getTodayDate(now: Date, boundary = '04:00'): string {
  const { hours, minutes } = parseDayBoundary(boundary);
  const local = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const minutesNow = now.getHours() * 60 + now.getMinutes();
  if (minutesNow < hours * 60 + minutes) {
    local.setDate(local.getDate() - 1);
  }
  return formatLocalDate(local);
}

export function addDays(dateStr: string, days: number): string {
  if (!isValidDateString(dateStr)) return dateStr;
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCDate(dt.getUTCDate() + days);
  const yy = String(dt.getUTCFullYear()).padStart(4, '0');
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(dt.getUTCDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

export function formatDateWithWeekday(dateStr: string): string {
  if (!isValidDateString(dateStr)) return dateStr;
  const [y, m, d] = dateStr.split('-').map(Number);
  const weekday = WEEKDAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
  return `${dateStr} ${weekday}`;
}

/** ISO 时间戳对应的本地日期 YYYY-MM-DD；非法/空返回 null。 */
export function localDateOfIso(iso: string | null | undefined, boundary = '04:00'): string | null {
  if (!iso) return null;
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return null;
  return getTodayDate(dt, boundary);
}

/**
 * Add Task 短语法子集：
 * - `#标签` → 标签（自动去重）
 * - `@today` / `@tomorrow` / `@YYYY-MM-DD` → 计划日期（scheduled）
 * - `!YYYY-MM-DD` → 截止日期（due）
 * 无法识别的记号保留在标题中。空标题返回 title=''，由 UI 决定不创建。
 */
export function parseQuickAdd(text: string, today: string): QuickAddResult {
  const tokens = String(text ?? '').trim().split(/\s+/).filter(Boolean);
  const titleTokens: string[] = [];
  const tags: string[] = [];
  let scheduled: string | null = null;
  let due: string | null = null;

  for (const token of tokens) {
    if (token.length > 1 && token.startsWith('#')) {
      const tag = token.slice(1).replace(/^#+/, '');
      if (tag) {
        tags.push(tag);
        continue;
      }
    }
    const at = /^@(today|tomorrow|\d{4}-\d{2}-\d{2})$/i.exec(token);
    if (at) {
      const raw = at[1].toLowerCase();
      if (raw === 'today') {
        scheduled = today;
        continue;
      }
      if (raw === 'tomorrow') {
        scheduled = addDays(today, 1);
        continue;
      }
      if (isValidDateString(at[1])) {
        scheduled = at[1];
        continue;
      }
    }
    const bang = /^!(\d{4}-\d{2}-\d{2})$/.exec(token);
    if (bang && isValidDateString(bang[1])) {
      due = bang[1];
      continue;
    }
    titleTokens.push(token);
  }

  return {
    title: titleTokens.join(' ').trim(),
    tags: normalizeTags(tags),
    scheduled,
    due,
  };
}

export function collectProjects(tasks: readonly Task[]): string[] {
  const set = new Set<string>();
  for (const task of tasks) {
    if (task.project) set.add(task.project);
  }
  return [...set].sort();
}

export function collectTags(tasks: readonly Task[]): string[] {
  const set = new Set<string>();
  for (const task of tasks) {
    for (const tag of task.tags) set.add(tag);
  }
  return [...set].sort();
}

function toNodeMap(tasks: readonly Task[]): Map<string, TaskNode> {
  const map = new Map<string, TaskNode>();
  for (const task of tasks) {
    map.set(task.pfcId, { ...task, tags: [...task.tags], children: [] });
  }
  for (const task of tasks) {
    if (!task.parent) continue;
    const owner = map.get(task.parent);
    const node = map.get(task.pfcId);
    if (owner && node && owner !== node) {
      owner.children.push(node);
    }
  }
  return map;
}

/**
 * 按 SP 语义构建当前视图分组：
 * - today：Today（计划今天或截止今天；截止今天自动进入）> From previous days（其余未完成且计划/截止早于今天）
 *   > Done（completedAt 本地日期为今天，默认折叠）；无日期未完成任务不进入今天。
 * - inbox：无项目任务 + Done；project：所选项目 + Done；
 * - planned：未完成且有 >= 今天 的计划/截止日期，按日期升序分组 + Done；
 * - all：全部未完成 + Done。
 * 每个范围底部都有可折叠 Done 组；tag 筛选同时作用于活动与 Done。
 */
export function buildSpView(
  tasks: readonly Task[],
  view: ViewState,
  today: string,
  sections?: readonly SectionDef[],
  boundary = '04:00',
): BuiltView {
  const nodes = toNodeMap(tasks);
  const topLevel = tasks.filter((t) => t.parent === null).map((t) => nodes.get(t.pfcId) as TaskNode);
  const tagMatch = (task: Task): boolean => view.tag === null || task.tags.includes(view.tag);

  const groups: TaskGroup[] = [];
  const doneNodes: TaskNode[] = [];

  const pushGroup = (id: string, title: string, nodesInGroup: TaskNode[]): void => {
    if (nodesInGroup.length > 0) {
      groups.push({ id, title, kind: 'active', tasks: nodesInGroup });
    }
  };

  if (view.scope === 'today') {
    const prev: TaskNode[] = [];
    const todayNodes: TaskNode[] = [];
    for (const node of topLevel) {
      if (!tagMatch(node)) continue;
      if (node.done) {
        if (localDateOfIso(node.completedAt, boundary) === today) doneNodes.push(node);
        continue;
      }
      const onToday = node.scheduled === today || node.due === today;
      if (onToday) {
        todayNodes.push(node);
      } else if (
        (node.scheduled !== null && node.scheduled < today) ||
        (node.due !== null && node.due < today)
      ) {
        prev.push(node);
      }
    }
    // SP work-view 先渲染今天主列表，再把往期未完成（overdue）放在下方。
    pushGroup('today', '今天', todayNodes);
    pushGroup('from-previous', '往期未完成', prev);
  } else if (view.scope === 'inbox') {
    const open: TaskNode[] = [];
    for (const node of topLevel) {
      if (!tagMatch(node)) continue;
      if (node.project !== null) continue;
      if (node.done) doneNodes.push(node);
      else open.push(node);
    }
    pushGroup('inbox', '收件箱', open);
  } else if (view.scope === 'project') {
    const project = view.project ?? '';
    const projectSections = sectionsForProject(sections ?? [], project);
    if (projectSections.length === 0) {
      const open: TaskNode[] = [];
      for (const node of topLevel) {
        if (!tagMatch(node)) continue;
        if (node.project !== project) continue;
        if (node.done) doneNodes.push(node);
        else open.push(node);
      }
      pushGroup('project', project ? `项目 · ${project}` : '项目', open);
    } else {
      // 项目内分组（Sections）：按定义顺序分组，未归属/失效分组的任务进入“未分组”
      const buckets = new Map<string, TaskNode[]>();
      for (const section of projectSections) buckets.set(section.id, []);
      const unsectioned: TaskNode[] = [];
      for (const node of topLevel) {
        if (!tagMatch(node)) continue;
        if (node.project !== project) continue;
        if (node.done) {
          doneNodes.push(node);
          continue;
        }
        const sid = node.sectionId ?? '';
        const bucket = sid && buckets.has(sid) ? buckets.get(sid) : undefined;
        if (bucket) bucket.push(node);
        else unsectioned.push(node);
      }
      for (const section of projectSections) {
        // 空分组也保留：作为拖拽归组目标可见
        groups.push({
          id: `section:${section.id}`,
          title: section.title,
          kind: 'active',
          tasks: buckets.get(section.id) ?? [],
        });
      }
      pushGroup('section:none', '未分组', unsectioned);
    }
  } else if (view.scope === 'planned') {
    const byDate = new Map<string, TaskNode[]>();
    for (const node of topLevel) {
      if (!tagMatch(node)) continue;
      const date =
        node.scheduled !== null && node.scheduled >= today
          ? node.scheduled
          : node.due !== null && node.due >= today
            ? node.due
            : null;
      if (date === null) continue;
      if (node.done) {
        doneNodes.push(node);
      } else {
        const list = byDate.get(date) ?? [];
        list.push(node);
        byDate.set(date, list);
      }
    }
    const dates = [...byDate.keys()].sort();
    for (const date of dates) {
      pushGroup(`date:${date}`, formatDateWithWeekday(date), byDate.get(date) as TaskNode[]);
    }
  } else {
    // all：跨项目未完成 + Done 组
    const open: TaskNode[] = [];
    for (const node of topLevel) {
      if (!tagMatch(node)) continue;
      if (node.done) doneNodes.push(node);
      else open.push(node);
    }
    pushGroup('open', '未完成', open);
  }

  if (doneNodes.length > 0) {
    groups.push({ id: 'done', title: '已完成', kind: 'done', tasks: doneNodes });
  }

  let activeCount = 0;
  for (const group of groups) {
    if (group.kind === 'active') activeCount += group.tasks.length;
  }

  return { scope: view.scope, groups, activeCount, doneCount: doneNodes.length };
}


// ---------------------------------------------------------------------------
// 扩展：搜索 / 视图定制（排序、分组、筛选）/ 扩展短语法（v0.2）
// ---------------------------------------------------------------------------

export type SortBy = 'manual' | 'priority' | 'scheduled' | 'due' | 'title' | 'created';
export type SortDir = 'asc' | 'desc';
export type GroupBy =
  | 'none'
  | 'default'
  | 'project'
  | 'tag'
  | 'scheduled'
  | 'due'
  | 'priority';
export type PriorityFilter = 'all' | 'high' | 'medium' | 'low';
export type FilterDate = 'all' | 'withDate' | 'withoutDate' | 'overdue';
/** 多标签筛选匹配方式（对齐 SP filter.tagFilterMode：OR=任一命中，AND=同时包含全部）。 */
export type FilterTagMode = 'or' | 'and';
/** 估时 / 已用时筛选（对齐 SP FILTER_TIME：未指定 或 至少 N 分钟）。 */
export type FilterTime = 'all' | 'none' | 'min10' | 'min30' | 'min60' | 'min120';

/** 无标签筛选哨兵（filterTags 中使用）。 */
export const NO_TAG_FILTER = '__none__';

export interface ViewPrefs {
  sortBy: SortBy;
  sortDir: SortDir;
  groupBy: GroupBy;
  filterPriority: PriorityFilter;
  filterTags: string[];
  filterTagMode: FilterTagMode;
  filterDate: FilterDate;
  filterEstimate: FilterTime;
  filterSpent: FilterTime;
  filterOnlyOpen: boolean;
  hideDone: boolean;
}

export const DEFAULT_VIEW_PREFS: ViewPrefs = {
  sortBy: 'manual',
  sortDir: 'asc',
  groupBy: 'default',
  filterPriority: 'all',
  filterTags: [],
  filterTagMode: 'or',
  filterDate: 'all',
  filterEstimate: 'all',
  filterSpent: 'all',
  filterOnlyOpen: false,
  hideDone: false,
};

const SORT_BY_VALUES: readonly SortBy[] = ['manual', 'priority', 'scheduled', 'due', 'title', 'created'];
const SORT_DIR_VALUES: readonly SortDir[] = ['asc', 'desc'];
const GROUP_BY_VALUES: readonly GroupBy[] = [
  'none',
  'default',
  'project',
  'tag',
  'scheduled',
  'due',
  'priority',
];
const PRIORITY_FILTER_VALUES: readonly PriorityFilter[] = ['all', 'high', 'medium', 'low'];
const FILTER_DATE_VALUES: readonly FilterDate[] = ['all', 'withDate', 'withoutDate', 'overdue'];
const FILTER_TAG_MODE_VALUES: readonly FilterTagMode[] = ['or', 'and'];
const FILTER_TIME_VALUES: readonly FilterTime[] = ['all', 'none', 'min10', 'min30', 'min60', 'min120'];

export function normalizeViewPrefs(raw: unknown): ViewPrefs {
  const src = raw !== null && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const pick = <T extends string>(value: unknown, allowed: readonly T[], fallback: T): T =>
    typeof value === 'string' && (allowed as readonly string[]).includes(value) ? (value as T) : fallback;
  const filterTags: string[] = [];
  if (Array.isArray(src.filterTags)) {
    for (const t of src.filterTags) {
      if (typeof t !== 'string') continue;
      const tag = t === NO_TAG_FILTER ? t : t.trim().replace(/^#+/, '');
      if (tag && !filterTags.includes(tag)) filterTags.push(tag);
    }
  }
  return {
    sortBy: pick(src.sortBy, SORT_BY_VALUES, DEFAULT_VIEW_PREFS.sortBy),
    sortDir: pick(src.sortDir, SORT_DIR_VALUES, DEFAULT_VIEW_PREFS.sortDir),
    groupBy: pick(src.groupBy, GROUP_BY_VALUES, DEFAULT_VIEW_PREFS.groupBy),
    filterPriority: pick(src.filterPriority, PRIORITY_FILTER_VALUES, DEFAULT_VIEW_PREFS.filterPriority),
    filterTags,
    filterTagMode: pick(src.filterTagMode, FILTER_TAG_MODE_VALUES, DEFAULT_VIEW_PREFS.filterTagMode),
    filterDate: pick(src.filterDate, FILTER_DATE_VALUES, DEFAULT_VIEW_PREFS.filterDate),
    filterEstimate: pick(src.filterEstimate, FILTER_TIME_VALUES, DEFAULT_VIEW_PREFS.filterEstimate),
    filterSpent: pick(src.filterSpent, FILTER_TIME_VALUES, DEFAULT_VIEW_PREFS.filterSpent),
    filterOnlyOpen: src.filterOnlyOpen === true,
    hideDone: src.hideDone === true,
  };
}

/** 按视图键（today/inbox/planned/all/project:x/tag:x/schedule/board/matrix）持久化偏好。 */
export function normalizeViewPrefsByScope(raw: unknown): Record<string, ViewPrefs> {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, ViewPrefs> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!key || value === null || typeof value !== 'object') continue;
    out[key] = normalizeViewPrefs(value);
  }
  return out;
}

export const SORT_BY_LABELS: Record<SortBy, string> = {
  manual: '手动（文件顺序）',
  priority: '优先级',
  scheduled: '计划日期',
  due: '截止日期',
  title: '标题',
  created: '创建时间',
};

export const GROUP_BY_LABELS: Record<GroupBy, string> = {
  none: '无分组',
  default: '默认分组',
  project: '按项目',
  tag: '按标签',
  scheduled: '按计划日期',
  due: '按截止日期',
  priority: '按优先级',
};

export const PRIORITY_FILTER_LABELS: Record<PriorityFilter, string> = {
  all: '全部优先级',
  high: '仅高优先级',
  medium: '仅中优先级',
  low: '仅低优先级',
};

export const FILTER_DATE_LABELS: Record<FilterDate, string> = {
  all: '全部日期',
  withDate: '有日期（计划或截止）',
  withoutDate: '无日期',
  overdue: '已逾期',
};

export const FILTER_TAG_MODE_LABELS: Record<FilterTagMode, string> = {
  or: '任一命中（OR）',
  and: '同时包含（AND）',
};

export const FILTER_TIME_LABELS: Record<FilterTime, string> = {
  all: '不限',
  none: '未指定',
  min10: '至少 10 分钟',
  min30: '至少 30 分钟',
  min60: '至少 1 小时',
  min120: '至少 2 小时',
};

const FILTER_TIME_MINUTES: Record<FilterTime, number> = {
  all: 0,
  none: 0,
  min10: 10,
  min30: 30,
  min60: 60,
  min120: 120,
};

function matchesTimeFilter(minutes: number, filter: FilterTime): boolean {
  if (filter === 'all') return true;
  if (filter === 'none') return minutes <= 0;
  return minutes >= FILTER_TIME_MINUTES[filter];
}

const PRIORITY_RANK: Record<string, number> = { high: 3, medium: 2, low: 1 };
const PRIORITY_ORDER: Record<string, number> = { high: 0, medium: 1, low: 2 };

function compareNodes(
  a: TaskNode,
  b: TaskNode,
  prefs: Pick<ViewPrefs, 'sortBy' | 'sortDir'>,
): number {
  const dir = prefs.sortDir === 'desc' ? -1 : 1;
  switch (prefs.sortBy) {
    case 'priority': {
      const ra = PRIORITY_RANK[a.priority ?? ''] ?? 0;
      const rb = PRIORITY_RANK[b.priority ?? ''] ?? 0;
      // 无优先级始终靠后
      if (ra === 0 && rb !== 0) return 1;
      if (rb === 0 && ra !== 0) return -1;
      return (rb - ra) * dir;
    }
    case 'scheduled':
    case 'due': {
      const va = prefs.sortBy === 'scheduled' ? a.scheduled : a.due;
      const vb = prefs.sortBy === 'scheduled' ? b.scheduled : b.due;
      if (va === vb) return 0;
      if (va === null) return 1;
      if (vb === null) return -1;
      return va < vb ? -dir : dir;
    }
    case 'title':
      return a.title.localeCompare(b.title, 'zh-Hans-CN') * dir;
    case 'created': {
      const va = a.created ?? '';
      const vb = b.created ?? '';
      if (va === vb) return 0;
      return (va < vb ? -1 : 1) * dir;
    }
    default:
      return 0;
  }
}

/**
 * 应用视图定制（排序 / 分组方式 / 多条件筛选 / 隐藏已完成）。
 * 纯函数，不修改入参；manual 排序保持原顺序（稳定）。
 * 分组：none 无分组；default 按范围语义；project/tag/scheduled/due/priority 按字段重分。
 * 筛选：优先级、标签（多选 OR，含无标签 NO_TAG_FILTER）、日期（有日期/无日期/逾期）、仅未完成。
 */
export function customizeBuiltView(built: BuiltView, prefs: ViewPrefs, today?: string): BuiltView {
  const dayRef = today ?? formatLocalDate(new Date());
  const tagsWanted = prefs.filterTags ?? [];
  const matchesTags = (t: Task): boolean => {
    if (tagsWanted.length === 0) return true;
    if (prefs.filterTagMode === 'and') {
      // AND：需同时满足全部已选条件（“无标签”与具体标签互斥）
      const realTags = tagsWanted.filter((tag) => tag !== NO_TAG_FILTER);
      if (tagsWanted.includes(NO_TAG_FILTER) && t.tags.length !== 0) return false;
      return realTags.every((tag) => t.tags.includes(tag));
    }
    if (tagsWanted.includes(NO_TAG_FILTER) && t.tags.length === 0) return true;
    return t.tags.some((tag) => tagsWanted.includes(tag));
  };
  const matchesEstimate = (t: Task): boolean => matchesTimeFilter(t.timeEstimate ?? 0, prefs.filterEstimate ?? 'all');
  const matchesSpent = (t: Task): boolean => matchesTimeFilter(t.timeSpent ?? 0, prefs.filterSpent ?? 'all');
  const matchesDate = (t: Task): boolean => {
    switch (prefs.filterDate) {
      case 'withDate':
        return t.scheduled !== null || t.due !== null;
      case 'withoutDate':
        return t.scheduled === null && t.due === null;
      case 'overdue':
        return (
          !t.done &&
          ((t.scheduled !== null && t.scheduled < dayRef) ||
            (t.due !== null && t.due < dayRef))
        );
      default:
        return true;
    }
  };
  const matches = (t: Task): boolean =>
    (prefs.filterPriority === 'all' || t.priority === prefs.filterPriority) &&
    matchesTags(t) &&
    matchesDate(t) &&
    matchesEstimate(t) &&
    matchesSpent(t);

  const containsVisible = (node: TaskNode): boolean =>
    matches(node) || node.children.some((c) => matches(c));

  const activeGroups = built.groups
    .filter((g) => g.kind === 'active')
    .map((g) => ({ ...g, tasks: g.tasks.filter(containsVisible) }))
    .filter(
      (g) =>
        g.tasks.length > 0 ||
        (prefs.groupBy === 'default' && g.id.startsWith('section:')),
    );
  const doneGroup = built.groups.find((g) => g.kind === 'done');
  let doneTasks = doneGroup ? doneGroup.tasks.filter(matches) : [];
  if (prefs.filterOnlyOpen) doneTasks = [];

  const sortTasks = (tasks: TaskNode[]): TaskNode[] => {
    if (prefs.sortBy === 'manual') return tasks;
    return tasks
      .map((node, index) => ({ node, index }))
      .sort((x, y) => {
        const cmp = compareNodes(x.node, y.node, prefs);
        return cmp !== 0 ? cmp : x.index - y.index;
      })
      .map((x) => {
        if (x.node.children.length <= 1) return x.node;
        return { ...x.node, children: sortTasks(x.node.children) };
      });
  };

  let groups: TaskGroup[];
  if (prefs.groupBy === 'default') {
    groups = activeGroups.map((g) => ({ ...g, tasks: sortTasks(g.tasks) }));
  } else {
    const all: TaskNode[] = [];
    for (const g of activeGroups) for (const node of g.tasks) all.push(node);
    const buckets = new Map<string, { title: string; order: number; tasks: TaskNode[] }>();
    const bucketFor = (key: string, title: string, order: number) => {
      let bucket = buckets.get(key);
      if (!bucket) {
        bucket = { title, order, tasks: [] };
        buckets.set(key, bucket);
      }
      return bucket;
    };
    for (const node of all) {
      if (prefs.groupBy === 'none') {
        bucketFor('all', '任务', 0).tasks.push(node);
      } else if (prefs.groupBy === 'project') {
        const key = node.project ?? '\u0000none';
        bucketFor(key, node.project ? `项目 · ${node.project}` : '无项目', node.project ? 0 : 1).tasks.push(node);
      } else if (prefs.groupBy === 'tag') {
        const tag = node.tags[0] ?? '';
        bucketFor(tag || '\u0000none', tag ? `#${tag}` : '无标签', tag ? 0 : 1).tasks.push(node);
      } else if (prefs.groupBy === 'scheduled' || prefs.groupBy === 'due') {
        const date = prefs.groupBy === 'scheduled' ? node.scheduled : node.due;
        const key = date ?? '\u0000none';
        bucketFor(
          key,
          date ? date : prefs.groupBy === 'scheduled' ? '无计划日期' : '无截止日期',
          date ? 0 : 1,
        ).tasks.push(node);
      } else {
        const p = node.priority ?? 'none';
        const title =
          p === 'high' ? '高优先级' : p === 'medium' ? '中优先级' : p === 'low' ? '低优先级' : '无优先级';
        bucketFor(p, title, PRIORITY_ORDER[p] ?? 3).tasks.push(node);
      }
    }
    groups = [...buckets.entries()]
      .sort((a, b) => {
        const oa = a[1].order - b[1].order;
        if (oa !== 0) return oa;
        const ta = a[1].title;
        const tb = b[1].title;
        // 日期类分组按 YYYY-MM-DD 升序
        if (/^\d{4}-\d{2}-\d{2}$/.test(ta) && /^\d{4}-\d{2}-\d{2}$/.test(tb)) {
          return ta < tb ? -1 : ta > tb ? 1 : 0;
        }
        return ta.localeCompare(tb, 'zh-Hans-CN');
      })
      .map(([key, bucket]) => ({
        id:
          prefs.groupBy === 'project'
            ? `project:${key}`
            : prefs.groupBy === 'tag'
              ? `tag:${key}`
              : prefs.groupBy === 'priority'
                ? `priority:${key}`
                : prefs.groupBy === 'none'
                  ? 'none-group'
                  : `${prefs.groupBy}:${key}`,
        title: bucket.title,
        kind: 'active' as const,
        tasks: sortTasks(bucket.tasks),
      }));
  }

  if (!prefs.hideDone && doneTasks.length > 0) {
    groups.push({ id: 'done', title: '已完成', kind: 'done', tasks: sortTasks(doneTasks) });
  }
  let activeCount = 0;
  for (const g of groups) if (g.kind === 'active') activeCount += g.tasks.length;
  return {
    scope: built.scope,
    groups,
    activeCount,
    doneCount: prefs.hideDone || prefs.filterOnlyOpen ? 0 : doneTasks.length,
  };
}

function matchesQuery(node: TaskNode, q: string): boolean {
  if (node.title.toLowerCase().includes(q)) return true;
  if ((node.notes ?? '').toLowerCase().includes(q)) return true;
  if ((node.project ?? '').toLowerCase().includes(q)) return true;
  if (node.tags.some((t) => t.toLowerCase().includes(q))) return true;
  return node.children.some((c) => matchesQuery(c, q));
}

/** 全局搜索：标题 / 备注 / 项目 / 标签（大小写不敏感）；子任务命中时保留父任务。 */
export function buildSearchView(tasks: readonly Task[], query: string): BuiltView {
  const q = String(query ?? '').trim().toLowerCase();
  const built: BuiltView = { scope: 'all', groups: [], activeCount: 0, doneCount: 0 };
  if (!q) return built;
  const nodes = toNodeMap(tasks);
  const topLevel = tasks.filter((t) => t.parent === null).map((t) => nodes.get(t.pfcId) as TaskNode);
  const active: TaskNode[] = [];
  const done: TaskNode[] = [];
  for (const node of topLevel) {
    if (!matchesQuery(node, q)) continue;
    if (node.done) done.push(node);
    else active.push(node);
  }
  if (active.length > 0) {
    built.groups.push({ id: 'search', title: '搜索结果', kind: 'active', tasks: active });
  }
  if (done.length > 0) {
    built.groups.push({ id: 'done', title: '已完成', kind: 'done', tasks: done });
  }
  built.activeCount = active.length;
  built.doneCount = done.length;
  return built;
}

export interface QuickAddToken {
  kind: 'tag' | 'project' | 'date' | 'due' | 'repeat' | 'estimate' | 'priority' | 'remind' | 'time';
  raw: string;
  value: string;
}

export interface QuickAddV2Result extends QuickAddResult {
  scheduledTime: string | null;
  dueTime: string | null;
  project: string | null;
  repeat: RepeatRule | null;
  timeEstimate: number | null;
  priority: Priority | null;
  remindOffsetMinutes: number | null;
  repeatCfg: RepeatCfg | null;
  tokens: QuickAddToken[];
}

const TIME_TOKEN_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

function parseEstimateToken(token: string): number | null {
  if (!token.startsWith('~')) return null;
  const hm = /^~(\d+(?:\.\d+)?)h(?:(\d+)?m)?$/i.exec(token);
  if (hm) {
    const h = Number(hm[1]);
    const m = hm[2] ? Number(hm[2]) : 0;
    return Math.round(h * 60 + m);
  }
  const mm = /^~(\d+)m$/i.exec(token);
  if (mm) return Number(mm[1]);
  return null;
}

/**
 * 扩展短语法：
 * - `#标签`
 * - `@today` / `@tomorrow` / `@YYYY-MM-DD`（可跟 HH:mm），或 `@HH:mm`（今天该时刻）
 * - `!today` / `!tomorrow` / `!YYYY-MM-DD`（可跟 HH:mm）
 * - `+项目名`
 * - `~1h` / `~30m` / `~1h30m` 估时
 * - `@daily` / `@weekdays` / `@weekly` / `@monthly` / `@yearly` 重复规则
 * 无法识别的记号保留在标题中（与旧 parseQuickAdd 完全兼容）。
 */
const WEEKDAY_WORDS: Record<string, number> = {
  sunday: 0, sun: 0, monday: 1, mon: 1, tuesday: 2, tue: 2, tues: 2,
  wednesday: 3, wed: 3, thursday: 4, thu: 4, thur: 4, thurs: 4,
  friday: 5, fri: 5, saturday: 6, sat: 6,
};
const CN_WEEKDAY: Record<string, number> = { 日: 0, 天: 0, 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6 };

function dowOf(dateStr: string): number {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

function nextWeekdayFrom(today: string, dow: number): string {
  let delta = (dow - dowOf(today) + 7) % 7;
  if (delta === 0) delta = 7;
  return addDays(today, delta);
}

function parseDurationToken(token: string): number | null {
  const t = token.trim().toLowerCase().replace(/^~/, '');
  const hm = /^(\d+(?:\.\d+)?)h(?:(\d+)m?)?$/.exec(t);
  if (hm) return Math.round(Number(hm[1]) * 60 + (hm[2] ? Number(hm[2]) : 0));
  const mm = /^(\d+)m?$/.exec(t);
  if (mm) return Number(mm[1]);
  const cn = /^(\d+)(?:分钟|分|小时|时)$/.exec(t);
  if (cn) return t.endsWith('小时') || t.endsWith('时') ? Number(cn[1]) * 60 : Number(cn[1]);
  return null;
}

function parseNaturalTimeToken(token: string): string | null {
  let t = token.trim().toLowerCase();
  const cn = /^(上午|早上|下午|晚上|中午)?(\d{1,2})[点时](半|\d{1,2})?分?$/.exec(t);
  if (cn) {
    let h = Number(cn[2]);
    const part = cn[1] ?? '';
    if ((part === '下午' || part === '晚上') && h < 12) h += 12;
    if (part === '中午' && h < 11) h += 12;
    let m = 0;
    if (cn[3] === '半') m = 30;
    else if (cn[3]) m = Number(cn[3]);
    if (h >= 0 && h <= 23 && m >= 0 && m <= 59) return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
    return null;
  }
  const en = /^(\d{1,2})(?::(\d{2}))?\s*(am|pm)$/.exec(t);
  if (en) {
    let h = Number(en[1]);
    const m = en[2] ? Number(en[2]) : 0;
    if (en[3] === 'pm' && h < 12) h += 12;
    if (en[3] === 'am' && h === 12) h = 0;
    if (h >= 0 && h <= 23 && m >= 0 && m <= 59) return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
  }
  return null;
}

function weekdayWordToNumber(unit: string): number | undefined {
  const w = unit.toLowerCase().replace(/s$/, '');
  if (WEEKDAY_WORDS[w] !== undefined) return WEEKDAY_WORDS[w];
  const map: Record<string, number> = {
    sunday: 0, monday: 1, tuesday: 2, wednesday: 3, thursday: 4, friday: 5, saturday: 6,
    tue: 2, tues: 2, wed: 3, thu: 4, thur: 4, thurs: 4, fri: 5, sat: 6,
  };
  return map[w];
}

function parseRepeatPhrase(tokens: string[], i: number): { cfg: RepeatCfg; consumed: number; raw: string } | null {
  const tok = tokens[i].toLowerCase();
  if (tok !== 'every') return null;
  let j = i + 1;
  let repeatEvery = 1;
  if (j < tokens.length && /^\d+$/.test(tokens[j])) {
    repeatEvery = Math.max(1, Math.min(999, Number(tokens[j])));
    j += 1;
  }
  if (j >= tokens.length) return null;
  let unit = tokens[j].toLowerCase();
  let weekdays: number[] = [];
  let dow = weekdayWordToNumber(unit);
  if (dow !== undefined) {
    weekdays = [dow];
    unit = 'week';
  }
  let cycle: RepeatCycle | null = null;
  if (unit === 'day' || unit === 'days' || unit === 'daily') cycle = 'day';
  else if (unit === 'week' || unit === 'weeks' || unit === 'weekly') cycle = 'week';
  else if (unit === 'month' || unit === 'months' || unit === 'monthly') cycle = 'month';
  else if (unit === 'year' || unit === 'years' || unit === 'yearly') cycle = 'year';
  if (!cycle) return null;
  const base = repeatCfgForRule('daily') as RepeatCfg;
  const quick: RepeatQuickSetting =
    repeatEvery === 1 && weekdays.length === 0
      ? cycle === 'day' ? 'daily' : cycle === 'week' ? 'weekly' : cycle === 'month' ? 'monthly' : 'yearly'
      : 'custom';
  return {
    cfg: { ...base, quickSetting: quick, repeatEvery, repeatCycle: cycle, weekdays },
    consumed: j - i + 1,
    raw: tokens.slice(i, j + 1).join(' '),
  };
}

export function parseQuickAddV2(text: string, today: string, opts: { naturalLanguage?: boolean; urls?: boolean } = {}): QuickAddV2Result {
  const nl = opts.naturalLanguage !== false;
  const keepUrls = opts.urls !== false;
  let source = String(text ?? '');
  const tokensOut: QuickAddToken[] = [];
  let scheduled: string | null = null;
  let due: string | null = null;
  let scheduledTime: string | null = null;
  let dueTime: string | null = null;
  let project: string | null = null;
  let repeat: RepeatRule | null = null;
  let repeatCfg: RepeatCfg | null = null;
  let timeEstimate: number | null = null;
  let priority: Priority | null = null;
  let remindOffsetMinutes: number | null = null;
  const tags: string[] = [];

  const applyRepeatCfg = (cfg: RepeatCfg, raw: string): void => {
    repeatCfg = cfg;
    repeat = cfg.quickSetting !== 'custom'
      ? (cfg.quickSetting as RepeatRule)
      : cfg.repeatCycle === 'day'
        ? (cfg.repeatEvery === 1 ? 'daily' : null)
        : cfg.repeatCycle === 'week'
          ? (cfg.weekdays.length === 5 && cfg.weekdays.every((d) => d >= 1 && d <= 5) ? 'weekdays' : cfg.repeatEvery === 1 && cfg.weekdays.length === 0 ? 'weekly' : null)
          : cfg.repeatCycle === 'month'
            ? (cfg.repeatEvery === 1 ? 'monthly' : null)
            : cfg.repeatCycle === 'lunarYear'
              ? (cfg.repeatEvery === 1 ? 'lunarYearly' : null)
              : cfg.repeatEvery === 1 ? 'yearly' : null;
    tokensOut.push({ kind: 'repeat', raw, value: cfg.quickSetting === 'custom' ? `${cfg.repeatEvery}${cfg.repeatCycle}` : cfg.quickSetting });
  };

  // 1) 自然语言中文日期 / 时间 / 重复（可在标题任意位置，无空格）；受 shortSyntax.naturalLanguage 开关控制
  if (nl) {
  source = source.replace(/(今天|明天|后天|大后天)/g, (_m, w) => {
    const d = w === '今天' ? today : w === '明天' ? addDays(today, 1) : w === '后天' ? addDays(today, 2) : addDays(today, 3);
    scheduled = d;
    tokensOut.push({ kind: 'date', raw: w, value: d });
    return ' ';
  });
  source = source.replace(/(?<!每)(下周|本周|周)([一二三四五六日天])/g, (_m, prefix, wd) => {
    const dow = CN_WEEKDAY[wd];
    let d = nextWeekdayFrom(today, dow);
    if (prefix === '本周') {
      const delta = (dow - dowOf(today) + 7) % 7;
      d = addDays(today, delta);
    } else if (prefix === '下周') {
      const delta = (dow - dowOf(today) + 7) % 7 || 7;
      d = addDays(today, delta + 7);
    }
    scheduled = d;
    tokensOut.push({ kind: 'date', raw: `${prefix}${wd}`, value: d });
    return ' ';
  });
  source = source.replace(/(\d{1,2})月(\d{1,2})[日号]/g, (_m, mm, dd) => {
    const d = `${today.slice(0, 4)}-${String(mm).padStart(2, '0')}-${String(dd).padStart(2, '0')}`;
    const date = isValidDateString(d) ? d : null;
    if (date) {
      scheduled = date < today ? `${Number(today.slice(0, 4)) + 1}${date.slice(4)}` : date;
      tokensOut.push({ kind: 'date', raw: _m, value: scheduled as string });
    }
    return ' ';
  });
  source = source.replace(/(\d+)\s*天后/g, (_m, n) => {
    scheduled = addDays(today, Number(n));
    tokensOut.push({ kind: 'date', raw: _m, value: scheduled as string });
    return ' ';
  });
  source = source.replace(/(上午|早上|下午|晚上|中午)?(\d{1,2})[点时](半|\d{1,2})?分?/g, (m) => {
    const t = parseNaturalTimeToken(m);
    if (!t) return m;
    scheduledTime = t;
    if (!scheduled) scheduled = today;
    tokensOut.push({ kind: 'time', raw: m, value: t });
    return ' ';
  });
  source = source.replace(/(每天|每日)/g, () => {
    applyRepeatCfg({ ...(repeatCfgForRule('daily') as RepeatCfg) }, '每天');
    return ' ';
  });
  source = source.replace(/工作日/g, () => {
    applyRepeatCfg({ ...(repeatCfgForRule('weekdays') as RepeatCfg) }, '工作日');
    return ' ';
  });
  source = source.replace(/每(?:周|星期)([一二三四五六日天])/g, (m, wd) => {
    applyRepeatCfg({ ...(repeatCfgForRule('weekly') as RepeatCfg), quickSetting: 'custom', weekdays: [CN_WEEKDAY[wd]] }, m);
    return ' ';
  });
  source = source.replace(/(每周|每星期)/g, () => {
    applyRepeatCfg({ ...(repeatCfgForRule('weekly') as RepeatCfg) }, '每周');
    return ' ';
  });
  source = source.replace(/每月/g, () => {
    applyRepeatCfg({ ...(repeatCfgForRule('monthly') as RepeatCfg) }, '每月');
    return ' ';
  });
  source = source.replace(/每年/g, () => {
    applyRepeatCfg({ ...(repeatCfgForRule('yearly') as RepeatCfg) }, '每年');
    return ' ';
  });
  source = source.replace(/(?:⏰|提醒)\s*(\d+)\s*(分钟|分|小时|时)/g, (_m, n, unit) => {
    remindOffsetMinutes = unit.startsWith('小') || unit === '时' ? Number(n) * 60 : Number(n);
    tokensOut.push({ kind: 'remind', raw: _m, value: `提前 ${remindOffsetMinutes} 分钟` });
    return ' ';
  });
  }

  const tokens = source.trim().split(/\s+/).filter(Boolean);
  const titleTokens: string[] = [];
  const parseDateAlias = (raw: string): string | null => {
    const lower = raw.toLowerCase();
    if (lower === 'today') return today;
    if (lower === 'tomorrow') return addDays(today, 1);
    return isValidDateString(raw) ? raw : null;
  };

  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    // URL：原样保留在标题里，不把内部 # 当标签
    if (keepUrls && /^https?:\/\//i.test(token)) {
      titleTokens.push(token);
      continue;
    }
    // 自然语言 every N days / every friday
    const repPhrase = nl ? parseRepeatPhrase(tokens, i) : null;
    if (repPhrase) {
      applyRepeatCfg(repPhrase.cfg, repPhrase.raw);
      i += repPhrase.consumed - 1;
      continue;
    }
    if (nl && /^next$/i.test(token) && i + 1 < tokens.length) {
      const wd = WEEKDAY_WORDS[tokens[i + 1].toLowerCase()];
      if (wd !== undefined) {
        const delta = (wd - dowOf(today) + 7) % 7 || 7;
        scheduled = addDays(today, delta);
        tokensOut.push({ kind: 'date', raw: `${token} ${tokens[i + 1]}`, value: scheduled });
        i += 1;
        continue;
      }
    }
    if (nl && /^remind$/i.test(token) && i + 1 < tokens.length) {
      const mins = parseDurationToken(tokens[i + 1]);
      if (mins !== null) {
        remindOffsetMinutes = mins;
        tokensOut.push({ kind: 'remind', raw: `${token} ${tokens[i + 1]}`, value: `提前 ${mins} 分钟` });
        i += 1;
        continue;
      }
    }
    // 优先级 !high / !medium / !low / !! / !高 !中 !低
    if (/^(?:!(high|medium|low|高|中|低)|!!|!1|!2|!3)$/i.test(token)) {
      const low = token.toLowerCase();
      priority = low === '!!' || low === '!high' || low === '!1' || token === '!高' ? 'high'
        : low === '!medium' || low === '!2' || token === '!中' ? 'medium'
          : 'low';
      tokensOut.push({ kind: 'priority', raw: token, value: priority });
      continue;
    }
    // 纯时刻 3pm / at 3pm / 15:00
    let timeCandidate = TIME_TOKEN_RE.test(token) ? token : (nl ? parseNaturalTimeToken(token) : null);
    if (!timeCandidate && nl && /^at$/i.test(token) && i + 1 < tokens.length) {
      const t = parseNaturalTimeToken(tokens[i + 1]) ?? (TIME_TOKEN_RE.test(tokens[i + 1]) ? tokens[i + 1] : null);
      if (t) {
        timeCandidate = t;
        i += 1;
      }
    }
    if (timeCandidate) {
      scheduledTime = timeCandidate;
      if (!scheduled) scheduled = today;
      tokensOut.push({ kind: 'time', raw: token, value: timeCandidate });
      continue;
    }
    // 重复规则 @daily 等
    const rep = /^@(daily|weekdays|weekly|monthly|yearly)$/i.exec(token);
    if (rep && isValidRepeatRule(rep[1].toLowerCase())) {
      const rule = rep[1].toLowerCase() as RepeatRule;
      applyRepeatCfg({ ...(repeatCfgForRule(rule) as RepeatCfg) }, token);
      continue;
    }
    // 计划日期
    const at = /^@(today|tomorrow|\d{4}-\d{2}-\d{2})$/i.exec(token);
    if (at) {
      const date = parseDateAlias(at[1]);
      if (date) {
        scheduled = date;
        tokensOut.push({ kind: 'date', raw: token, value: date });
        const next = i + 1 < tokens.length ? TIME_TOKEN_RE.exec(tokens[i + 1]) : null;
        if (next) {
          scheduledTime = tokens[i + 1];
          tokensOut.push({ kind: 'time', raw: tokens[i + 1], value: scheduledTime });
          i += 1;
        }
        continue;
      }
    }
    // 仅时刻 @HH:mm → 今天该时刻
    if (TIME_TOKEN_RE.test(token.slice(1)) && token.startsWith('@')) {
      scheduled = scheduled ?? today;
      scheduledTime = token.slice(1);
      tokensOut.push({ kind: 'time', raw: token, value: scheduledTime });
      continue;
    }
    // 截止日期 !today / !tomorrow / !YYYY-MM-DD
    const bang = /^!(today|tomorrow|\d{4}-\d{2}-\d{2})$/i.exec(token);
    if (bang) {
      const date = parseDateAlias(bang[1]);
      if (date) {
        due = date;
        tokensOut.push({ kind: 'due', raw: token, value: date });
        const next = i + 1 < tokens.length ? TIME_TOKEN_RE.exec(tokens[i + 1]) : null;
        if (next) {
          dueTime = tokens[i + 1];
          i += 1;
        }
        continue;
      }
    }
    // 项目
    if (token.length > 1 && token.startsWith('+')) {
      const name = token.slice(1).trim();
      if (name) {
        project = name;
        tokensOut.push({ kind: 'project', raw: token, value: project });
        continue;
      }
    }
    // 估时
    if (token.startsWith('~') || /^estimate[:=]/i.test(token)) {
      const minutes = parseEstimateToken(token) ?? parseDurationToken(token.replace(/^estimate[:=]/i, ''));
      if (minutes !== null) {
        timeEstimate = minutes;
        tokensOut.push({ kind: 'estimate', raw: token, value: `${minutes}m` });
        continue;
      }
    }
    // 标签
    if (token.length > 1 && token.startsWith('#')) {
      const tag = token.slice(1).replace(/^#+/, '');
      if (tag) {
        tags.push(tag);
        tokensOut.push({ kind: 'tag', raw: token, value: tag });
        continue;
      }
    }
    titleTokens.push(token);
  }

  return {
    title: titleTokens.join(' ').trim(),
    tags: normalizeTags(tags),
    scheduled,
    due,
    scheduledTime,
    dueTime,
    project,
    repeat,
    timeEstimate,
    priority,
    remindOffsetMinutes,
    repeatCfg,
    tokens: tokensOut,
  };
}

/** Add bar / 详情标签建议等使用：按标签过滤已存在任务（纯函数）。 */
export function filterNodesByTag(tasks: readonly Task[], tag: string | null): Task[] {
  if (!tag) return tasks.slice();
  return tasks.filter((t) => t.tags.includes(tag));
}
