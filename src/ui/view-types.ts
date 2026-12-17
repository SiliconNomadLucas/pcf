// 主视图共享类型与常量（从 pfc-todo-view.ts 拆出，便于单文件维护与独立复用）
import type { Priority, RepeatRule } from '../domain/task';
import type { SortBy, SortDir, GroupBy, FilterDate, FilterTime, PriorityFilter, ViewScope } from '../domain/sp-views';
import type { BoardCfg, BoardLayout, BoardPanelCfg } from '../domain/boards';

export type PropKey = 'project' | 'scheduled' | 'due' | 'tags' | 'priority' | 'estimate' | 'repeat';
export type DrawerField =
  | 'title'
  | 'project'
  | 'priority'
  | 'scheduled'
  | 'due'
  | 'tags'
  | 'scheduledTime'
  | 'dueTime'
  | 'timeEstimate'
  | 'timeSpent'
  | 'repeat'
  | 'remindAt'
  | 'sectionId'
  | 'notes';
export type Position = 'top' | 'bottom';
export type EntityKind = 'project' | 'tag';
export type ViewSettingKey =
  | 'sortBy'
  | 'sortDir'
  | 'groupBy'
  | 'filterPriority'
  | 'filterDate'
  | 'filterEstimate'
  | 'filterSpent'
  | 'filterOnlyOpen'
  | 'hideDone';

export interface ContextMenuState {
  taskId: string;
  x: number;
  y: number;
}

export interface DragInfo {
  type: 'task' | 'group' | 'project' | 'tag' | 'board-panel';
  id: string;
  position?: 'before' | 'after';
  groupId?: string;
}

export interface ScheduleDragSession {
  taskId: string;
  anchor: 'scheduled' | 'due';
  mode: 'move' | 'resize';
  pointerId: number | null;
  startClientX: number;
  startClientY: number;
  date: string;
  startMinutes: number;
  startSpan: number;
  currentMinutes: number;
  currentSpan: number;
  targetDate: string;
  moved: boolean;
  el: HTMLElement;
  label: HTMLElement;
}

export interface AddChips {
  project: string | null;
  scheduled: string | null;
  due: string | null;
  priority: Priority | null;
  tags: string[];
  timeEstimate: number | null;
  repeat: RepeatRule | null;
}

export interface SnackbarState {
  message: string;
  actionLabel?: string;
  action?: () => void | Promise<void>;
  error: boolean;
  timer: ReturnType<typeof setTimeout>;
}

export interface ConfirmState {
  taskId: string;
  title: string;
  childCount: number;
}

export interface BoardEditorDraft {
  board: BoardCfg;
  originalId?: string;
  layout?: BoardLayout;
  panel?: BoardPanelCfg;
  returnTo?: 'menu' | 'view';
}

export const ADD_VIEW_SCOPES: { scope: ViewScope; label: string }[] = [
  { scope: 'today', label: '今天' },
  { scope: 'inbox', label: '收件箱' },
  { scope: 'planned', label: '计划' },
  { scope: 'all', label: '全部' },
];

export const PLACEHOLDER_ICONS: Record<string, string> = {
  'my-day': 'sun',
  timeline: 'activity',
  suggestions: 'lightbulb',
  sources: 'database',
  'ai-settings': 'sparkles',
};

/** 日程时间轴常量：07:00–22:00 共 16 行，每小时行高需与样式模块中 56px 保持一致。 */
export const SCHEDULE_START_HOUR = 7;
export const SCHEDULE_END_HOUR = 22;
export const SCHEDULE_HOUR_PX = 56;

export const PROP_KEYS: PropKey[] = ['project', 'scheduled', 'due', 'tags', 'priority', 'estimate', 'repeat'];
export const PROP_LABELS: Record<PropKey, string> = {
  project: '项目',
  scheduled: '安排',
  due: '截止日期',
  tags: '标签',
  priority: '优先级',
  estimate: '估时',
  repeat: '重复',
};
export const ESTIMATE_PRESETS: number[] = [15, 30, 45, 60, 90, 120, 180, 240];
export const PRIORITY_LABELS: Record<Priority, string> = {
  high: '高',
  medium: '中',
  low: '低',
};
export const PRIORITY_CLASS: Record<Priority, string> = {
  high: 'high',
  medium: 'med',
  low: 'low',
};
export const SORT_BY_OPTIONS: SortBy[] = ['manual', 'priority', 'scheduled', 'due', 'title', 'created'];
export const SORT_DIR_OPTIONS: SortDir[] = ['asc', 'desc'];
export const GROUP_BY_OPTIONS: GroupBy[] = ['none', 'default', 'project', 'tag', 'scheduled', 'due', 'priority'];
export const FILTER_DATE_OPTIONS: FilterDate[] = ['all', 'withDate', 'withoutDate', 'overdue'];
export const FILTER_TIME_OPTIONS: FilterTime[] = ['all', 'none', 'min10', 'min30', 'min60', 'min120'];
export const PRIORITY_FILTER_OPTIONS: PriorityFilter[] = ['all', 'high', 'medium', 'low'];