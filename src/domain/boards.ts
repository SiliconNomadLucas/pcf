import type { Priority, Task } from './task';
import { taskEstimate, taskSpent } from './task';
import { addDays } from './sp-views';

/**
 * 视图 / 看板领域模型（对齐 Super Productivity boards：v20.3.2 `features/boards`）。
 *
 * 关键事实（来自 SP 源码）：
 * - SP 的“看板 / 艾森豪威尔矩阵 / 自定义视图”是同一套 BoardCfg：由若干面板（列/分区）组成，
 *   每个面板用规则（必需/排除标签、项目、完成状态、计划/截止日期、优先级、估时等）筛选任务；
 *   艾森豪威尔矩阵不是按“优先级 × 日期”猜出来的，而是预置的 2 列 2×2 看板，
 *   四个象限分别由内置系统标签 `important` / `urgent` 的组合规则定义，拖拽即切换这两个标签。
 * - 默认视图：艾森豪威尔矩阵（2 列 4 面板）+ 看板（3 列：待办 / 进行中 / 完成，使用 `in-progress` 标签）。
 * - 本插件中标签以名称存于 `Task.tags` / 设置实体（无独立 ID）；因此面板规则里的
 *   `includedTagIds/excludedTagIds` 保存的是标签名称，语义与 SP 的 tag id 规则一致。
 *
 * 纯逻辑：不依赖 DOM / IO / Obsidian；输入任务与日期，输出可渲染面板与拖拽所需变更。
 */

export const BOARD_TAG_URGENT = 'urgent';
export const BOARD_TAG_IMPORTANT = 'important';
export const BOARD_TAG_IN_PROGRESS = 'in-progress';
export const INBOX_PROJECT_KEY = '__inbox__';

export const DEFAULT_VIEW_TAGS: {
  name: string;
  color: 'red' | 'purple' | 'cyan';
  icon?: string;
}[] = [
  { name: BOARD_TAG_IMPORTANT, color: 'red', icon: 'alert-circle' },
  { name: BOARD_TAG_URGENT, color: 'purple', icon: 'zap' },
  { name: BOARD_TAG_IN_PROGRESS, color: 'cyan', icon: 'circle-play' },
];

export type BoardMatchMode = 'all' | 'any';
export type BoardPanelDoneState = 'all' | 'done' | 'undone';
export type BoardPanelScheduledState = 'all' | 'scheduled' | 'unscheduled';

export const TASK_DATE_RULES = [
  'overdue',
  'todayOrOverdue',
  'today',
  'tomorrow',
  'next7Days',
  'thisWeek',
  'nextWeek',
  'thisMonth',
  'nextMonth',
  'none',
] as const;
export type TaskDateRule = (typeof TASK_DATE_RULES)[number];

export const TASK_DATE_RULE_LABELS: Record<TaskDateRule, string> = {
  overdue: '已逾期',
  todayOrOverdue: '今天或已逾期',
  today: '今天',
  tomorrow: '明天',
  next7Days: '未来 7 天',
  thisWeek: '本周',
  nextWeek: '下周',
  thisMonth: '本月',
  nextMonth: '下月',
  none: '无日期',
};

export type BoardSortKey =
  | 'manual'
  | 'plannedDate'
  | 'deadline'
  | 'created'
  | 'title'
  | 'estimate'
  | 'timeSpent'
  | 'priority'
  | 'tag'
  | 'project';

export const BOARD_SORT_LABELS: Record<BoardSortKey, string> = {
  manual: '手动',
  plannedDate: '计划日期',
  deadline: '截止日期',
  created: '创建时间',
  title: '标题',
  estimate: '时间估算',
  timeSpent: '已用时',
  priority: '优先级',
  tag: '标签',
  project: '项目',
};

export interface BoardPanelCfg {
  id: string;
  title: string;
  /** 手动顺序（该面板内任务 pfc_id；先列出的优先，不在列表中的匹配任务排在后面）。 */
  taskIds: string[];
  includedTagIds: string[];
  excludedTagIds: string[];
  /** 默认 all（全部必需标签都匹配）；any（任一匹配）。 */
  includedTagsMatch?: BoardMatchMode;
  /** 默认 any（任一排除标签命中即排除）；all（全部命中才排除）。 */
  excludedTagsMatch?: BoardMatchMode;
  /** 无标签过滤（与 SP `isUntagged` 对应；和必需标签同时存在时以必需标签为准）。 */
  isUntagged?: boolean;
  /** 项目过滤；[''] 表示全部项目（SP 约定），'__inbox__' 表示无项目。 */
  projectIds: string[];
  taskDoneState: BoardPanelDoneState;
  scheduledState: BoardPanelScheduledState;
  /** 计划日期规则（对应 SP `dueState`）；设置后忽略 scheduledState。 */
  dueState?: TaskDateRule;
  /** 截止日期规则（对应 SP `deadlineState`）。 */
  deadlineState?: TaskDateRule;
  /** 仅顶层任务（不含子任务）。 */
  isParentTasksOnly: boolean;
  /** 优先级规则：none 表示“无优先级”，否则要求匹配该优先级。 */
  priorityRule?: Priority | 'none';
  /** 估时规则：none 表示“无估时”，数字表示至少 N 分钟。 */
  estimateRule?: 'none' | number;
  /** 已用时规则：none 表示“无已用时”，数字表示至少 N 分钟。 */
  timeSpentRule?: 'none' | number;
  sortKey?: BoardSortKey;
  sortDir?: 'asc' | 'desc';
}

export interface BoardCfg {
  id: string;
  title: string;
  /**
   * 面板网格列数：<=1 时按列表布局（面板堆叠为分区）；>1 时为看板布局（如 2 表示每行 2 列，
   * 艾森豪威尔矩阵即 2 列 × 2 行 4 个面板；3 表示每行 3 列）。
   */
  cols: number;
  panels: BoardPanelCfg[];
  /** 从看板切回列表后记住的原列数（对齐 SP `boardCols`）。 */
  boardCols?: number;
}

export const DEFAULT_PANEL_CFG: Omit<BoardPanelCfg, 'id' | 'title'> = {
  includedTagIds: [],
  excludedTagIds: [],
  includedTagsMatch: 'all',
  excludedTagsMatch: 'any',
  projectIds: [''],
  taskDoneState: 'all',
  scheduledState: 'all',
  isParentTasksOnly: false,
  taskIds: [],
};

function makeId(prefix: string): string {
  return `${prefix}_${Math.random().toString(36).slice(2, 9)}`;
}

function defaultEisenhowerBoard(): BoardCfg {
  const base = {
    taskIds: [] as string[],
    includedTagsMatch: 'all' as const,
    excludedTagsMatch: 'any' as const,
    taskDoneState: 'all' as const,
    scheduledState: 'all' as const,
    isParentTasksOnly: true,
    projectIds: [''],
  };
  return {
    id: 'EISENHOWER_MATRIX',
    title: '艾森豪威尔矩阵',
    cols: 2,
    panels: [
      {
        ...base,
        id: 'URGENT_AND_IMPORTANT',
        title: '紧急且重要',
        includedTagIds: [BOARD_TAG_IMPORTANT, BOARD_TAG_URGENT],
        excludedTagIds: [],
      },
      {
        ...base,
        id: 'NOT_URGENT_AND_IMPORTANT',
        title: '不紧急但重要',
        includedTagIds: [BOARD_TAG_IMPORTANT],
        excludedTagIds: [BOARD_TAG_URGENT],
      },
      {
        ...base,
        id: 'URGENT_AND_NOT_IMPORTANT',
        title: '紧急但不重要',
        includedTagIds: [BOARD_TAG_URGENT],
        excludedTagIds: [BOARD_TAG_IMPORTANT],
      },
      {
        ...base,
        id: 'NOT_URGENT_AND_NOT_IMPORTANT',
        title: '不重要且不紧急',
        includedTagIds: [],
        excludedTagIds: [BOARD_TAG_IMPORTANT, BOARD_TAG_URGENT],
      },
    ],
  };
}

function defaultKanbanBoard(): BoardCfg {
  return {
    id: 'KANBAN_DEFAULT',
    title: '看板',
    cols: 3,
    panels: [
      {
        id: 'TODO',
        title: '待办',
        taskIds: [],
        includedTagIds: [],
        excludedTagIds: [BOARD_TAG_IN_PROGRESS],
        projectIds: [''],
        taskDoneState: 'undone',
        scheduledState: 'all',
        isParentTasksOnly: false,
      },
      {
        id: 'IN_PROGRESS',
        title: '进行中',
        taskIds: [],
        includedTagIds: [BOARD_TAG_IN_PROGRESS],
        excludedTagIds: [],
        projectIds: [''],
        taskDoneState: 'undone',
        scheduledState: 'all',
        isParentTasksOnly: false,
      },
      {
        id: 'DONE',
        title: '完成',
        taskIds: [],
        includedTagIds: [],
        excludedTagIds: [],
        projectIds: [''],
        taskDoneState: 'done',
        scheduledState: 'all',
        isParentTasksOnly: false,
      },
    ],
  };
}

export function defaultBoards(): BoardCfg[] {
  // 默认面板 ID 固定，便于测试/跨会话稳定；复制视图时会重新生成 ID。
  return [defaultEisenhowerBoard(), defaultKanbanBoard()];
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string') continue;
    const v = item.trim();
    if (!v || out.includes(v)) continue;
    out.push(v);
  }
  return out;
}

function isValidDateRule(value: unknown): value is TaskDateRule {
  return typeof value === 'string' && (TASK_DATE_RULES as readonly string[]).includes(value);
}

function isSortKey(value: unknown): value is BoardSortKey {
  return typeof value === 'string' && value in BOARD_SORT_LABELS;
}

export function sanitizePanelCfg(raw: unknown, fallbackId: string): BoardPanelCfg {
  const obj = raw !== null && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const includedTagIds = asStringArray(obj.includedTagIds);
  // 必需标签存在时“无标签”规则无效（与 SP isPanelUntagged 一致）
  const isUntagged = obj.isUntagged === true && includedTagIds.length === 0;

  let projectIds = asStringArray(obj.projectIds);
  if (projectIds.length === 0) projectIds = [''];
  // 含 '' 视为“所有项目”（SP 归一化：丢弃同时存在的具体项目）
  if (projectIds.includes('')) projectIds = [''];

  let dueState: TaskDateRule | undefined;
  if (isValidDateRule(obj.dueState)) dueState = obj.dueState;

  const scheduledRaw = obj.scheduledState;
  const scheduledState: BoardPanelScheduledState =
    scheduledRaw === 'scheduled' || scheduledRaw === 'unscheduled' ? scheduledRaw : 'all';

  const panel: BoardPanelCfg = {
    id: typeof obj.id === 'string' && obj.id.trim() ? obj.id.trim() : fallbackId,
    title: typeof obj.title === 'string' && obj.title.trim() ? obj.title.trim() : '未命名',
    taskIds: asStringArray(obj.taskIds),
    includedTagIds,
    excludedTagIds: asStringArray(obj.excludedTagIds),
    projectIds,
    taskDoneState:
      obj.taskDoneState === 'done' || obj.taskDoneState === 'undone' ? obj.taskDoneState : 'all',
    scheduledState,
    isParentTasksOnly: obj.isParentTasksOnly === true,
  };
  if (obj.includedTagsMatch === 'any') panel.includedTagsMatch = 'any';
  if (obj.excludedTagsMatch === 'all') panel.excludedTagsMatch = 'all';
  if (isUntagged) panel.isUntagged = true;
  if (dueState) panel.dueState = dueState;
  if (isValidDateRule(obj.deadlineState)) panel.deadlineState = obj.deadlineState;
  if (obj.priorityRule === 'none' || obj.priorityRule === 'high' || obj.priorityRule === 'medium' || obj.priorityRule === 'low') {
    panel.priorityRule = obj.priorityRule;
  }
  if (obj.estimateRule === 'none') panel.estimateRule = 'none';
  else if (typeof obj.estimateRule === 'number' && Number.isFinite(obj.estimateRule) && obj.estimateRule > 0) {
    panel.estimateRule = obj.estimateRule;
  }
  if (obj.timeSpentRule === 'none') panel.timeSpentRule = 'none';
  else if (typeof obj.timeSpentRule === 'number' && Number.isFinite(obj.timeSpentRule) && obj.timeSpentRule > 0) {
    panel.timeSpentRule = obj.timeSpentRule;
  }
  if (isSortKey(obj.sortKey) && obj.sortKey !== 'manual') panel.sortKey = obj.sortKey;
  if (obj.sortDir === 'desc') panel.sortDir = 'desc';
  return panel;
}

export function sanitizeBoardCfg(raw: unknown): BoardCfg | null {
  if (raw === null || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const id = typeof obj.id === 'string' && obj.id.trim() ? obj.id.trim() : makeId('board');
  const title = typeof obj.title === 'string' && obj.title.trim() ? obj.title.trim() : '未命名视图';
  const rawPanels = Array.isArray(obj.panels) ? obj.panels : [];
  const seen = new Set<string>();
  const panels: BoardPanelCfg[] = [];
  for (const rawPanel of rawPanels) {
    const panel = sanitizePanelCfg(rawPanel, makeId('panel'));
    // 面板 ID 全局唯一（跨面板/跨看板）
    if (seen.has(panel.id)) panel.id = makeId('panel');
    seen.add(panel.id);
    panels.push(panel);
  }
  const colsNum = typeof obj.cols === 'number' && Number.isFinite(obj.cols) ? Math.floor(obj.cols) : 1;
  const cols = Math.max(1, Math.min(6, colsNum));
  const board: BoardCfg = { id, title, cols, panels };
  if (typeof obj.boardCols === 'number' && Number.isFinite(obj.boardCols) && obj.boardCols >= 2) {
    board.boardCols = Math.min(6, Math.floor(obj.boardCols));
  }
  return board;
}

/** 读取设置中的视图配置：缺省（从未保存过）时回退到 SP 的两个默认视图；空数组保留（用户删光了视图）。 */
export function normalizeBoardCfgs(raw: unknown): BoardCfg[] {
  if (raw === undefined || raw === null) return defaultBoards();
  if (!Array.isArray(raw)) return defaultBoards();
  const out: BoardCfg[] = [];
  const ids = new Set<string>();
  for (const item of raw) {
    const board = sanitizeBoardCfg(item);
    if (!board) continue;
    if (ids.has(board.id)) board.id = makeId('board');
    ids.add(board.id);
    out.push(board);
  }
  return out;
}

export function cloneBoard(board: BoardCfg): BoardCfg {
  return {
    ...board,
    panels: board.panels.map((panel) => ({
      ...panel,
      taskIds: [...panel.taskIds],
      includedTagIds: [...panel.includedTagIds],
      excludedTagIds: [...panel.excludedTagIds],
      projectIds: [...panel.projectIds],
    })),
  };
}

export function duplicateBoardCfg(board: BoardCfg): BoardCfg {
  const copy = cloneBoard(board);
  copy.id = makeId('board');
  copy.title = `${board.title} (copy)`;
  const seen = new Set<string>();
  for (const panel of copy.panels) {
    panel.id = makeId('panel');
    while (seen.has(panel.id)) panel.id = makeId('panel');
    seen.add(panel.id);
    panel.taskIds = [];
  }
  return copy;
}

export function newPanelCfg(title: string): BoardPanelCfg {
  return {
    ...DEFAULT_PANEL_CFG,
    id: makeId('panel'),
    title,
    projectIds: [''],
    taskIds: [],
    includedTagIds: [],
    excludedTagIds: [],
  };
}

export function newBoardCfg(): BoardCfg {
  return {
    id: makeId('board'),
    title: '',
    cols: 1,
    panels: [],
  };
}

// ---------------------------------------------------------------------------
// 布局切换（对齐 SP getViewLayout / getLayoutChanges）
// ---------------------------------------------------------------------------

export type BoardLayout = 'list' | 'board';

export function getBoardLayout(board: Pick<BoardCfg, 'cols'>): BoardLayout {
  return board.cols > 1 ? 'board' : 'list';
}

export function setBoardLayout(board: BoardCfg, layout: BoardLayout): BoardCfg {
  const current = getBoardLayout(board);
  if (current === layout) return cloneBoard(board);
  const out = cloneBoard(board);
  if (layout === 'list') {
    out.boardCols = board.cols >= 2 ? board.cols : undefined;
    out.cols = 1;
  } else {
    out.cols = board.boardCols && board.boardCols >= 2 ? board.boardCols : Math.max(2, board.panels.length);
    delete out.boardCols;
  }
  return out;
}

// ---------------------------------------------------------------------------
// 规则文本辅助（编辑器展示）
// ---------------------------------------------------------------------------

export const PRIORITY_RULE_LABELS: Record<Priority | 'none', string> = {
  high: '高',
  medium: '中',
  low: '低',
  none: '无优先级',
};

export const ESTIMATE_RULE_OPTIONS: { value: 'none' | number; label: string }[] = [
  { value: 'none', label: '无估时' },
  { value: 10, label: '≥ 10 分钟' },
  { value: 30, label: '≥ 30 分钟' },
  { value: 60, label: '≥ 1 小时' },
  { value: 120, label: '≥ 2 小时' },
];

export const TIME_SPENT_RULE_OPTIONS: { value: 'none' | number; label: string }[] = [
  { value: 'none', label: '无已用时' },
  { value: 10, label: '≥ 10 分钟' },
  { value: 30, label: '≥ 30 分钟' },
  { value: 60, label: '≥ 1 小时' },
  { value: 120, label: '≥ 2 小时' },
];

export type BoardRuleId =
  | 'project'
  | 'includedTags'
  | 'excludedTags'
  | 'untagged'
  | 'plannedDate'
  | 'deadline'
  | 'done'
  | 'parentOnly'
  | 'priority'
  | 'estimate'
  | 'timeSpent';

export const BOARD_RULE_GROUPS: { label: string; rules: BoardRuleId[] }[] = [
  { label: '位置', rules: ['project'] },
  { label: '标签', rules: ['includedTags', 'excludedTags', 'untagged'] },
  { label: '时间', rules: ['plannedDate', 'deadline'] },
  { label: '状态', rules: ['done', 'parentOnly'] },
  { label: '工作量', rules: ['priority', 'estimate', 'timeSpent'] },
];

export const BOARD_RULE_ORDER: BoardRuleId[] = BOARD_RULE_GROUPS.flatMap((g) => g.rules);

export const BOARD_RULE_LABELS: Record<BoardRuleId, string> = {
  project: '项目',
  includedTags: '必需标签',
  excludedTags: '排除标签',
  untagged: '无标签',
  plannedDate: '计划日期',
  deadline: '截止日期',
  done: '完成状态',
  parentOnly: '仅父任务',
  priority: '优先级',
  estimate: '估时',
  timeSpent: '已用时',
};

export function isRuleSet(panel: BoardPanelCfg, rule: BoardRuleId): boolean {
  switch (rule) {
    case 'project':
      return !isAllProjects(panel.projectIds) && panel.projectIds.some((id) => id !== '');
    case 'includedTags':
      return panel.includedTagIds.length > 0;
    case 'excludedTags':
      return panel.excludedTagIds.length > 0;
    case 'untagged':
      return panel.isUntagged === true && panel.includedTagIds.length === 0;
    case 'plannedDate':
      return panel.dueState !== undefined || panel.scheduledState !== 'all';
    case 'deadline':
      return panel.deadlineState !== undefined;
    case 'done':
      return panel.taskDoneState !== 'all';
    case 'parentOnly':
      return panel.isParentTasksOnly === true;
    case 'priority':
      return panel.priorityRule !== undefined;
    case 'estimate':
      return panel.estimateRule !== undefined;
    case 'timeSpent':
      return panel.timeSpentRule !== undefined;
  }
}

export function getSetRules(panel: BoardPanelCfg): BoardRuleId[] {
  return BOARD_RULE_ORDER.filter((rule) => isRuleSet(panel, rule));
}

/** 新增一条规则时的默认值（对齐 SP 视图编辑器）。 */
export function addRuleToPanel(panel: BoardPanelCfg, rule: BoardRuleId): BoardPanelCfg {
  const out: BoardPanelCfg = {
    ...panel,
    includedTagIds: [...panel.includedTagIds],
    excludedTagIds: [...panel.excludedTagIds],
    projectIds: [...panel.projectIds],
    taskIds: [...panel.taskIds],
  };
  switch (rule) {
    case 'project':
      if (isAllProjects(out.projectIds)) out.projectIds = ['__inbox__'];
      break;
    case 'includedTags':
      // 等用户添加标签；无标签规则冲突时移除
      delete out.isUntagged;
      break;
    case 'excludedTags':
      delete out.isUntagged;
      break;
    case 'untagged':
      if (out.includedTagIds.length === 0) out.isUntagged = true;
      break;
    case 'plannedDate':
      out.dueState = 'today';
      out.scheduledState = 'all';
      break;
    case 'deadline':
      out.deadlineState = 'today';
      break;
    case 'done':
      out.taskDoneState = 'undone';
      break;
    case 'parentOnly':
      out.isParentTasksOnly = true;
      break;
    case 'priority':
      out.priorityRule = 'high';
      break;
    case 'estimate':
      out.estimateRule = 30;
      break;
    case 'timeSpent':
      out.timeSpentRule = 30;
      break;
  }
  return out;
}

export function removeRuleFromPanel(panel: BoardPanelCfg, rule: BoardRuleId): BoardPanelCfg {
  const out: BoardPanelCfg = { ...panel };
  switch (rule) {
    case 'project':
      out.projectIds = [''];
      break;
    case 'includedTags':
      out.includedTagIds = [];
      delete out.includedTagsMatch;
      break;
    case 'excludedTags':
      out.excludedTagIds = [];
      delete out.excludedTagsMatch;
      break;
    case 'untagged':
      delete out.isUntagged;
      break;
    case 'plannedDate':
      delete out.dueState;
      out.scheduledState = 'all';
      break;
    case 'deadline':
      delete out.deadlineState;
      break;
    case 'done':
      out.taskDoneState = 'all';
      break;
    case 'parentOnly':
      out.isParentTasksOnly = false;
      break;
    case 'priority':
      delete out.priorityRule;
      break;
    case 'estimate':
      delete out.estimateRule;
      break;
    case 'timeSpent':
      delete out.timeSpentRule;
      break;
  }
  return out;
}

export function isAllProjects(projectIds: readonly string[] | undefined): boolean {
  return !projectIds || projectIds.length === 0 || projectIds.includes('');
}

// ---------------------------------------------------------------------------
// 规则匹配（对齐 SP task-criteria.ts matchesTaskCriteria / panelToCriteria）
// ---------------------------------------------------------------------------

function dateRuleBounds(today: string): {
  tomorrow: string;
  next7DaysEnd: string;
  weekStart: string;
  weekEnd: string;
  nextWeekStart: string;
  nextWeekEnd: string;
  monthStart: string;
  monthEnd: string;
  nextMonthStart: string;
  nextMonthEnd: string;
} {
  const tomorrow = addDays(today, 1);
  const next7DaysEnd = addDays(today, 6);
  const [y, m, d] = today.split('-').map(Number);
  const dayUtc = new Date(Date.UTC(y, m - 1, d));
  const wd = dayUtc.getUTCDay(); // 0=Sun
  const mondayOffset = wd === 0 ? -6 : 1 - wd;
  const weekStart = addDays(today, mondayOffset);
  const weekEnd = addDays(weekStart, 6);
  const nextWeekStart = addDays(weekStart, 7);
  const nextWeekEnd = addDays(weekStart, 13);
  const monthStart = `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-01`;
  const monthEnd = (() => {
    const dt = new Date(Date.UTC(y, m, 0));
    const yy = String(dt.getUTCFullYear()).padStart(4, '0');
    const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
    const dd = String(dt.getUTCDate()).padStart(2, '0');
    return `${yy}-${mm}-${dd}`;
  })();
  const nextMonthStart = (() => {
    const dt = new Date(Date.UTC(y, m, 1));
    const yy = String(dt.getUTCFullYear()).padStart(4, '0');
    const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
    return `${yy}-${mm}-01`;
  })();
  const nextMonthEnd = (() => {
    const dt = new Date(Date.UTC(y, m + 1, 0));
    const yy = String(dt.getUTCFullYear()).padStart(4, '0');
    const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
    const dd = String(dt.getUTCDate()).padStart(2, '0');
    return `${yy}-${mm}-${dd}`;
  })();
  return {
    tomorrow,
    next7DaysEnd,
    weekStart,
    weekEnd,
    nextWeekStart,
    nextWeekEnd,
    monthStart,
    monthEnd,
    nextMonthStart,
    nextMonthEnd,
  };
}

export function matchesDateRule(
  dateStr: string | null | undefined,
  rule: TaskDateRule,
  today: string,
): boolean {
  const day = dateStr ?? null;
  if (rule === 'none') return !day;
  if (rule === 'overdue') return !!day && day < today;
  if (!day) return false;
  const b = dateRuleBounds(today);
  const isIn = (from: string, to: string): boolean => day >= from && day <= to;
  switch (rule) {
    case 'todayOrOverdue':
      return day <= today;
    case 'today':
      return day === today;
    case 'tomorrow':
      return day === b.tomorrow;
    case 'next7Days':
      return isIn(today, b.next7DaysEnd);
    case 'thisWeek':
      return isIn(b.weekStart, b.weekEnd);
    case 'nextWeek':
      return isIn(b.nextWeekStart, b.nextWeekEnd);
    case 'thisMonth':
      return isIn(b.monthStart, b.monthEnd);
    case 'nextMonth':
      return isIn(b.nextMonthStart, b.nextMonthEnd);
  }
}

function matchesTags(
  tagIds: readonly string[],
  panel: Pick<
    BoardPanelCfg,
    'includedTagIds' | 'excludedTagIds' | 'includedTagsMatch' | 'excludedTagsMatch' | 'isUntagged'
  >,
): boolean {
  if (panel.isUntagged === true && (panel.includedTagIds?.length ?? 0) === 0) {
    if (tagIds.length > 0) return false;
  }
  const included = panel.includedTagIds ?? [];
  if (included.length > 0) {
    const ok =
      panel.includedTagsMatch === 'any'
        ? included.some((t) => tagIds.includes(t))
        : included.every((t) => tagIds.includes(t));
    if (!ok) return false;
  }
  const excluded = panel.excludedTagIds ?? [];
  if (excluded.length > 0) {
    const hit =
      panel.excludedTagsMatch === 'all'
        ? excluded.every((t) => tagIds.includes(t))
        : excluded.some((t) => tagIds.includes(t));
    if (hit) return false;
  }
  return true;
}

export function matchesBoardPanel(task: Readonly<Task>, panel: BoardPanelCfg, today: string): boolean {
  if (task.archived === true) return false;
  if (!matchesTags(task.tags ?? [], panel)) return false;
  if (panel.taskDoneState === 'done' && !task.done) return false;
  if (panel.taskDoneState === 'undone' && task.done) return false;
  if (panel.isParentTasksOnly && task.parent !== null) return false;

  if (!isAllProjects(panel.projectIds)) {
    const key = task.project ?? INBOX_PROJECT_KEY;
    if (!panel.projectIds.includes(key)) return false;
  }

  const hasPlanned = task.scheduled !== null;
  const effectiveDueState = panel.dueState;
  if (effectiveDueState !== undefined) {
    if (!matchesDateRule(task.scheduled, effectiveDueState, today)) return false;
  } else {
    if (panel.scheduledState === 'scheduled' && !hasPlanned) return false;
    if (panel.scheduledState === 'unscheduled' && hasPlanned) return false;
  }
  if (panel.deadlineState !== undefined && !matchesDateRule(task.due, panel.deadlineState, today)) {
    return false;
  }
  if (panel.priorityRule !== undefined) {
    const p = task.priority ?? 'none';
    if (p !== panel.priorityRule) return false;
  }
  if (panel.estimateRule !== undefined) {
    const est = taskEstimate(task);
    if (panel.estimateRule === 'none' ? est > 0 : est < panel.estimateRule) return false;
  }
  if (panel.timeSpentRule !== undefined) {
    const spent = taskSpent(task);
    if (panel.timeSpentRule === 'none' ? spent > 0 : spent < panel.timeSpentRule) return false;
  }
  return true;
}

// ---------------------------------------------------------------------------
// 面板任务排序与分组
// ---------------------------------------------------------------------------

function cmpDate(a: string | null, b: string | null): number {
  const av = a ?? '9999-12-31';
  const bv = b ?? '9999-12-31';
  return av < bv ? -1 : av > bv ? 1 : 0;
}

function priorityRank(p: Priority | null | undefined): number {
  return p === 'high' ? 3 : p === 'medium' ? 2 : p === 'low' ? 1 : 0;
}

function compareBySortKey(a: Task, b: Task, key: BoardSortKey): number {
  switch (key) {
    case 'plannedDate':
      return cmpDate(a.scheduled, b.scheduled);
    case 'deadline':
      return cmpDate(a.due, b.due);
    case 'created':
      return (a.created ?? '').localeCompare(b.created ?? '');
    case 'title':
      return a.title.localeCompare(b.title);
    case 'estimate':
      return taskEstimate(a) - taskEstimate(b);
    case 'timeSpent':
      return taskSpent(a) - taskSpent(b);
    case 'priority':
      return priorityRank(a.priority) - priorityRank(b.priority);
    case 'tag':
      return (a.tags[0] ?? '').localeCompare(b.tags[0] ?? '');
    case 'project':
      return (a.project ?? '').localeCompare(b.project ?? '');
    case 'manual':
    default:
      return 0;
  }
}

/** 面板内排序：手动顺序（taskIds 优先）或按 sortKey；与 SP orderPanelTasks 对应。 */
export function orderPanelTasks(matched: readonly Task[], panel: BoardPanelCfg): Task[] {
  const byId = new Map(matched.map((t) => [t.pfcId, t]));
  const ordered: Task[] = [];
  const seen = new Set<string>();
  for (const id of panel.taskIds) {
    const task = byId.get(id);
    if (task && !seen.has(id)) {
      ordered.push(task);
      seen.add(id);
    }
  }
  for (const task of matched) {
    if (!seen.has(task.pfcId)) ordered.push(task);
  }
  const key = panel.sortKey;
  if (key && key !== 'manual') {
    const dir = panel.sortDir === 'desc' ? -1 : 1;
    ordered.sort((a, b) => dir * compareBySortKey(a, b, key));
  }
  return ordered;
}

export interface ResolvedBoardPanel {
  cfg: BoardPanelCfg;
  matched: Task[];
  /** 主体任务（看板卡片 / 列表顶层行）；已完成任务在 done 中单独显示。 */
  main: Task[];
  done: Task[];
  totalEstimate: number;
}

/**
 * 计算一个面板的匹配结果与显示分组。
 * - 完成状态 all 且非 Done 列：未完成任务进 main，已完成任务进 done（留在面板尾部、不再拖拽）。
 * - 列表布局时，父任务也在本面板匹配则子任务不单独成行（由父行内子任务列表展示）。
 */
export function resolveBoardPanel(
  panel: BoardPanelCfg,
  tasks: readonly Task[],
  today: string,
  isListLayout: boolean,
): ResolvedBoardPanel {
  const matched = orderPanelTasks(
    tasks.filter((t) => matchesBoardPanel(t, panel, today)),
    panel,
  );
  const isDoneSplit = panel.taskDoneState !== 'done';
  let main: Task[];
  let done: Task[];
  if (isDoneSplit) {
    main = matched.filter((t) => !t.done);
    done = matched.filter((t) => t.done);
  } else {
    main = matched;
    done = [];
  }
  if (isListLayout) {
    const matchedIds = new Set(matched.map((t) => t.pfcId));
    main = main.filter((t) => !(t.parent && matchedIds.has(t.parent)));
    done = done.filter((t) => !(t.parent && matchedIds.has(t.parent)));
  }
  const totalEstimate = (isDoneSplit ? main : matched).reduce((sum, t) => sum + taskEstimate(t), 0);
  return { cfg: panel, matched, main, done, totalEstimate };
}

export function resolveBoard(
  board: BoardCfg,
  tasks: readonly Task[],
  today: string,
  isListLayout = getBoardLayout(board) === 'list',
): ResolvedBoardPanel[] {
  return board.panels.map((panel) => resolveBoardPanel(panel, tasks, today, isListLayout));
}

/** 看板引用了但尚不存在的标签（按标签名称，保持首次出现顺序）。 */
export function getMissingBoardTags(board: BoardCfg, existingTags: readonly string[]): string[] {
  const existing = new Set(existingTags);
  const out: string[] = [];
  for (const panel of board.panels) {
    for (const tag of [...panel.includedTagIds, ...panel.excludedTagIds]) {
      if (!existing.has(tag) && !out.includes(tag)) out.push(tag);
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// 拖拽到面板：计算任务需要哪些字段变化（对齐 SP getChangesToMatch）
// ---------------------------------------------------------------------------

export interface BoardTaskChanges {
  tags?: string[];
  done?: boolean;
  priority?: Priority | null;
  /** project 的值为 null 表示移到“无项目”。 */
  project?: string | null;
  scheduled?: string | null;
  scheduledTime?: string | null;
  due?: string | null;
  dueTime?: string | null;
}

function getTagNamesToMatch(currentTagIds: readonly string[], panel: BoardPanelCfg): string[] {
  const isUntagged = panel.isUntagged === true && panel.includedTagIds.length === 0;
  if (isUntagged) return [];
  let next = [...currentTagIds];
  const included = panel.includedTagIds;
  if (included.length > 0) {
    if (panel.includedTagsMatch === 'any') {
      if (!included.some((t) => next.includes(t))) next.push(included[0]);
    } else {
      for (const t of included) if (!next.includes(t)) next.push(t);
    }
  }
  const excluded = panel.excludedTagIds;
  if (excluded.length > 0) {
    if (panel.excludedTagsMatch === 'all') {
      if (excluded.every((t) => next.includes(t))) next = next.filter((t) => t !== excluded[0]);
    } else {
      next = next.filter((t) => !excluded.includes(t));
    }
  }
  return next;
}

function plannedDayForRule(rule: TaskDateRule, today: string): string | null {
  const b = dateRuleBounds(today);
  switch (rule) {
    case 'tomorrow':
      return b.tomorrow;
    case 'nextWeek':
      return b.nextWeekStart;
    case 'nextMonth':
      return b.nextMonthStart;
    case 'today':
    case 'todayOrOverdue':
    case 'next7Days':
    case 'thisWeek':
    case 'thisMonth':
      return today;
    default:
      return null;
  }
}

function deadlineDayForRule(rule: TaskDateRule, today: string): string | null {
  const b = dateRuleBounds(today);
  switch (rule) {
    case 'tomorrow':
      return b.tomorrow;
    case 'next7Days':
      return b.next7DaysEnd;
    case 'thisWeek':
      return b.weekEnd;
    case 'nextWeek':
      return b.nextWeekEnd;
    case 'thisMonth':
      return b.monthEnd;
    case 'nextMonth':
      return b.nextMonthEnd;
    case 'today':
    case 'todayOrOverdue':
      return today;
    default:
      return null;
  }
}

/**
 * 返回把任务移入目标面板所需的最小变化；`null` 表示无论怎么改都无法满足该面板规则
 * （如“仅父任务”遇到子任务、逾期面板、最低估时/已用时面板、缺少被添加的标签实体）。
 * 任务已满足规则且无需改动时返回空对象 `{}`。
 */
export function getPanelChangesToMatch(
  task: Readonly<Task>,
  panel: BoardPanelCfg,
  today: string,
  existingTagNames: ReadonlySet<string>,
): BoardTaskChanges | null {
  if (panel.isParentTasksOnly && task.parent !== null) return null;

  const changes: BoardTaskChanges = {};

  // 项目
  if (!isAllProjects(panel.projectIds)) {
    const key = task.project ?? INBOX_PROJECT_KEY;
    if (!panel.projectIds.includes(key)) {
      const target = panel.projectIds[0];
      changes.project = target === INBOX_PROJECT_KEY ? null : target;
    }
  }

  // 标签
  const nextTags = getTagNamesToMatch(task.tags ?? [], panel);
  const tagsChanged =
    nextTags.length !== task.tags.length || nextTags.some((t, i) => t !== task.tags[i]);
  if (tagsChanged) {
    const added = nextTags.filter((t) => !task.tags.includes(t));
    if (added.some((t) => !existingTagNames.has(t))) return null;
    changes.tags = nextTags;
  }

  // 完成状态
  if (panel.taskDoneState === 'done' && !task.done) changes.done = true;
  if (panel.taskDoneState === 'undone' && task.done) changes.done = false;

  // 优先级
  if (panel.priorityRule !== undefined) {
    const current = task.priority ?? null;
    if (panel.priorityRule === 'none') {
      if (current !== null) changes.priority = null;
    } else if (current !== panel.priorityRule) {
      changes.priority = panel.priorityRule;
    }
  }

  // 计划日期 / 截止日期
  const scheduled = task.scheduled ?? null;
  if (panel.dueState !== undefined) {
    if (!matchesDateRule(scheduled, panel.dueState, today)) {
      if (panel.dueState === 'overdue') return null;
      if (panel.dueState === 'none') {
        changes.scheduled = null;
      } else {
        changes.scheduled = plannedDayForRule(panel.dueState, today);
      }
    }
  } else if (panel.scheduledState === 'scheduled' && scheduled === null) {
    // SP 在此弹出日期选择；插件内采用“安排到今天”的最小闭环。
    changes.scheduled = today;
  } else if (panel.scheduledState === 'unscheduled' && scheduled !== null) {
    changes.scheduled = null;
  }
  if (changes.scheduled === null) changes.scheduledTime = null;

  const due = task.due ?? null;
  if (panel.deadlineState !== undefined) {
    if (!matchesDateRule(due, panel.deadlineState, today)) {
      if (panel.deadlineState === 'overdue') return null;
      if (panel.deadlineState === 'none') {
        changes.due = null;
      } else {
        changes.due = deadlineDayForRule(panel.deadlineState, today);
      }
    }
  }
  if (changes.due === null) changes.dueTime = null;

  // 用模拟后的任务校验（估时/已用时等无法自动补齐的规则会在这里失败）
  const simulated: Task = {
    ...task,
    tags: changes.tags ?? task.tags,
    done: changes.done ?? task.done,
    priority: changes.priority !== undefined ? changes.priority : task.priority,
    project: changes.project !== undefined ? changes.project : task.project,
    scheduled: changes.scheduled !== undefined ? changes.scheduled : task.scheduled,
    scheduledTime:
      changes.scheduledTime !== undefined ? changes.scheduledTime : task.scheduledTime,
    due: changes.due !== undefined ? changes.due : task.due,
    dueTime: changes.dueTime !== undefined ? changes.dueTime : task.dueTime,
  };
  if (!matchesBoardPanel(simulated, panel, today)) return null;
  return changes;
}

/** 从面板创建新任务的默认字段（标签自动加入必需标签，Done 列直接完成，项目/优先级/日期按规则带出）。 */
export interface BoardNewTaskDefaults {
  tags: string[];
  done?: boolean;
  project?: string | null;
  priority?: Priority;
  scheduled?: string;
  due?: string;
}

export function getNewTaskDefaultsForPanel(panel: BoardPanelCfg, today: string): BoardNewTaskDefaults {
  const tags =
    panel.includedTagIds.length === 0
      ? []
      : panel.includedTagsMatch === 'any'
        ? [panel.includedTagIds[0]]
        : [...panel.includedTagIds];
  const out: BoardNewTaskDefaults = { tags };
  if (panel.taskDoneState === 'done') out.done = true;
  if (panel.taskDoneState === 'undone') out.done = false;
  if (!isAllProjects(panel.projectIds)) {
    const first = panel.projectIds[0];
    out.project = first === INBOX_PROJECT_KEY ? null : first;
  }
  if (panel.priorityRule && panel.priorityRule !== 'none') out.priority = panel.priorityRule;
  if (panel.dueState && panel.dueState !== 'overdue' && panel.dueState !== 'none') {
    const day = plannedDayForRule(panel.dueState, today);
    if (day) out.scheduled = day;
  }
  if (panel.deadlineState && panel.deadlineState !== 'overdue' && panel.deadlineState !== 'none') {
    const day = deadlineDayForRule(panel.deadlineState, today);
    if (day) out.due = day;
  }
  return out;
}

/**
 * 面板是否无法通过新增任务命中（隐藏“+”按钮）：逾期规则、最低估时/已用时规则、
 * 或必需标签尚不存在（与 SP isAddTaskHidden 对应）。
 */
export function isPanelAddUnreachable(
  panel: BoardPanelCfg,
  existingTagNames: ReadonlySet<string>,
): boolean {
  if (panel.dueState === 'overdue' || panel.deadlineState === 'overdue') return true;
  if (typeof panel.estimateRule === 'number') return true;
  if (typeof panel.timeSpentRule === 'number') return true;
  for (const tag of panel.includedTagIds) {
    if (!existingTagNames.has(tag)) return true;
  }
  return false;
}

/** 面板内把某个任务移到指定位置后的 taskIds（对齐 SP placeInOrder 简化：移动单个 id）。 */
export function placeTaskInOrder(
  orderIds: readonly string[],
  taskId: string,
  beforeTaskId: string | null,
): string[] {
  const remaining = orderIds.filter((id) => id !== taskId);
  if (beforeTaskId === null) return [...remaining, taskId];
  const idx = remaining.indexOf(beforeTaskId);
  if (idx < 0) return [...remaining, taskId];
  remaining.splice(idx, 0, taskId);
  return remaining;
}
