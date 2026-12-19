import {
  normalizeProjectEntities,
  normalizeProjectFolders,
  normalizeSections,
  normalizeTagEntities,
  type ProjectEntity,
  type ProjectFolder,
  type SectionDef,
  type TagEntity,
} from '../domain/entities';
import { defaultBoards, normalizeBoardCfgs, type BoardCfg } from '../domain/boards';
import {
  normalizeViewPrefsByScope,
  type FilterDate,
  type FilterTagMode,
  type FilterTime,
  type GroupBy,
  type PriorityFilter,
  type SortBy,
  type SortDir,
  type ViewPrefs,
} from '../domain/sp-views';
import { normalizeRecentlyDeleted, type RecentlyDeletedEntry } from './trash';

/** 每日评估（对齐 SP 完成一天页面的评估表：工作影响 1-4 星、精力 1-3、反思笔记）。 */
export interface DailyEvaluation {
  impact?: number;
  energy?: number;
  note?: string;
}

export function normalizeDailyEvaluation(raw: unknown): Record<string, DailyEvaluation> {
  if (raw === null || typeof raw !== 'object') return {};
  const out: Record<string, DailyEvaluation> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(key) || value === null || typeof value !== 'object') continue;
    const obj = value as Record<string, unknown>;
    const entry: DailyEvaluation = {};
    if (typeof obj.impact === 'number' && obj.impact >= 1 && obj.impact <= 5) {
      entry.impact = Math.round(obj.impact);
    }
    if (typeof obj.energy === 'number' && obj.energy >= 1 && obj.energy <= 3) {
      entry.energy = Math.round(obj.energy);
    }
    if (typeof obj.note === 'string' && obj.note.trim() !== '') entry.note = obj.note;
    if (Object.keys(entry).length > 0) out[key] = entry;
  }
  return out;
}

/** v0.1.0 设置模型与默认值（V010-04 提供默认值；设置页 UI 在 V010-06 实现；v0.2 扩展视图偏好/实体/分组）。 */

/** 按需 AI 推理强度：default=不发送 reasoning_effort，由服务商决定；其余值原样发送。 */
export type AiReasoningEffort = 'default' | 'none' | 'low' | 'high' | 'max';
export const AI_REASONING_EFFORT_VALUES: readonly AiReasoningEffort[] = ['default', 'none', 'low', 'high', 'max'];

export interface PfcSettings {
  /** 数据模型版本：0/1 = 旧版 data.json 存项目/标签 + Todo notes 双写；2 = Markdown 权威模型。 */
  dataSchemaVersion: number;
  /** 任务文件 Vault 内相对路径。 */
  taskFilePath: string;
  /** 新任务默认项目（null 表示无项目）。 */
  defaultProject: string | null;
  /** Add Task bar 追加位置：true=底部（默认），false=顶部。 */
  addToBottom: boolean;
  /** 删除单条任务前是否弹确认。 */
  confirmDelete: boolean;
  /** 日界线 HH:MM（默认 04:00：凌晨 4 点前算前一天）。 */
  dayBoundary: string;
  /** 是否显示未开发功能占位入口（V010-05 使用）。 */
  showPlaceholders: boolean;
  /** 是否启用插件快捷键子集。 */
  shortcutsEnabled: boolean;
  /** 左侧导航栏宽度（px，可拖拽调整；默认 196，范围 160–480）。 */
  sidebarWidth: number;
  /** 视图定制：排序字段 / 方向 / 分组 / 优先级筛选 / 隐藏已完成（v0.2）。 */
  sortBy: SortBy;
  sortDir: SortDir;
  groupBy: GroupBy;
  filterPriority: PriorityFilter;
  hideDone: boolean;
  /** 视图筛选扩展（v0.1.x V010-11）：标签多选、日期筛选、仅未完成（标签空数组=不过滤）。 */
  filterTags: string[];
  filterDate: FilterDate;
  filterTagMode: FilterTagMode;
  filterEstimate: FilterTime;
  filterSpent: FilterTime;
  filterOnlyOpen: boolean;
  /** 按视图键独立保存的视图偏好（today/inbox/planned/all/project:x/tag:x/schedule/board/matrix）。 */
  viewPrefsByScope: Record<string, ViewPrefs>;
  /** 规划表每日可用分钟数（默认 480 = 8h）。 */
  dailyCapacityMinutes: number;
  /**
   * 视图 / 看板配置（对齐 SP Boards）：默认包含艾森豪威尔矩阵（标签规则）与看板；
   * 通过侧栏“视图 +”创建/编辑/复制/删除，持久化在 data.json。
   */
  boardCfgs: BoardCfg[];
  /** 完成一天页面保存的每日评估（按日期 YYYY-MM-DD）。 */
  dailyEvaluation: Record<string, DailyEvaluation>;
  /** 工作日志最小计入分钟数（默认 5）：低于该阈值的计时片段仍保留在日志，但不计入用时与统计。 */
  worklogMinMinutes: number;
  /** 计时状态（data.json 持久化，重开恢复；时间计算以 timerStartedAt 为准）。 */
  timerTaskId: string | null;
  timerStartedAt: string | null;
  /** 项目 / 标签实体（颜色、归档、完成状态、隐藏）与项目内分组（Sections）。 */
  projectEntities: ProjectEntity[];
  /** V010-49：侧栏项目拖拽排序（名称顺序；未列出的按名称兜底）。 */
  projectOrder: string[];
  /** 项目文件夹（侧栏项目树分组；支持嵌套，删文件夹不删项目）。 */
  projectFolders: ProjectFolder[];
  tagEntities: TagEntity[];
  /** V010-49：侧栏标签拖拽排序（名称顺序；未列出的按名称兜底）。 */
  tagOrder: string[];
  /** 首次加载时是否已初始化三类默认标签（初始化后用户删除默认标签不会再次补回）。 */
  defaultTagsSeeded: boolean;
  /** V010-58：旧版「优先级」默认标签是否已迁移为高/中/低优先级（只迁移一次）。 */
  priorityTagsMigrated: boolean;
  sections: SectionDef[];
  /** 最近删除（回收站）：持久化在 data.json，保留 30 天、最多 20 批（对齐 SP）。 */
  recentlyDeleted: RecentlyDeletedEntry[];
  /** 启动/首次打开视图时的默认范围（today/inbox/planned/all）。 */
  defaultScope: DefaultScope;
  /** 完成一天（每日摘要页）时是否把已完成任务归档（移出活动列表，原文保留在 Markdown）。 */
  finishDayArchiveDone: boolean;
  /** 日历周起始日：1=周一（默认，ISO），0=周日。 */
  weekStartsOn: WeekStart;
  /** 在日历、日程视图显示农历日期、节日和节气（对齐 Plan-To-Day）。 */
  showLunarCalendar: boolean;
  /** V010-57：日程月视图是否显示每日重复任务的未来实例预览（默认开启）。 */
  showDailyRepeatInMonth: boolean;
  /** SP 风格专注/番茄钟设置。 */
  focus: FocusSettings;
  /** 休息提醒设置。 */
  breakReminder: BreakSettings;
  /** 空闲检测设置。 */
  idle: IdleSettings;
  /** 提醒（alarm）设置。 */
  reminder: ReminderSettings;
  /** 快速添加短语法开关。 */
  shortSyntax: ShortSyntaxSettings;
  /** 自定义快捷键（动作 -> 组合键，空串表示关闭）。 */
  shortcuts: ShortcutSettings;
  /** 任务行为开关：完成后自动开始下一任务、子任务进 Inbox 等。 */
  taskBehavior: TaskBehaviorSettings;
  /** PFC Hub 地址（留空表示离线，仅查看本地 PFC/trace 归档）。v0.2 行程时间轴。 */
  hubUrl: string;
  /** PFC Hub 设备令牌（保存在本机 data.json，不写入 Markdown）。 */
  hubToken: string;
  /** 行程时间轴归档目录（默认 PFC/trace，文件为 YYYYMMDD.md）。 */
  traceFolder: string;
  /** 从 Hub 成功获取时间轴后是否自动归档到 PFC/trace/YYYYMMDD.md。 */
  hubAutoArchive: boolean;
  /** 任务/设置变化后是否自动向 Hub 推送提醒计划与计划摘要（白名单，不含备注/坐标/转写）。 */
  hubAutoSync: boolean;
  /** 按需 AI：默认关闭；仅在用户点击生成时调用 OpenAI 兼容接口，Key 只存本机 data.json。 */
  aiEnabled: boolean;
  aiBaseUrl: string;
  aiApiKey: string;
  aiModelFast: string;
  aiModelSmart: string;
  /** 快速模型推理强度（reasoning_effort）；默认不发送，兼容不支持该参数的服务。 */
  aiReasoningEffortFast: AiReasoningEffort;
  /** 智能模型推理强度（reasoning_effort）；默认不发送。 */
  aiReasoningEffortSmart: AiReasoningEffort;
  /** @deprecated 旧版全局推理强度；仅用于迁移到快速/智能模型独立设置，新逻辑不再读取。 */
  aiReasoningEffort: AiReasoningEffort;
  aiDailyBudget: number;
  /** AI 预算计数（按本地日期重置；仅计真实网络调用，缓存命中不计）。 */
  aiUsageDate: string;
  aiUsageCount: number;
  /** 「关于我」AI 读取知识库时允许读取的目录前缀（逗号/换行分隔；留空=整个知识库，仍自动排除 PFC/模板/隐藏/回收站）。 */
  profileKnowledgeFolders: string;
}

export type FocusModeKind = 'flowtime' | 'pomodoro' | 'countdown';

export interface FocusSettings {
  mode: FocusModeKind;
  workMinutes: number;
  shortBreakMinutes: number;
  longBreakMinutes: number;
  cyclesBeforeLongBreak: number;
  countdownMinutes: number;
  autoStartNext: boolean;
  soundEnabled: boolean;
  soundVolume: number;
  notifyOnTimeout: boolean;
  fullscreenBlocker: boolean;
}

export interface BreakSettings {
  enabled: boolean;
  minWorkingMinutes: number;
  snoozeMinutes: number;
  fullscreenBlocker: boolean;
}

export interface IdleSettings {
  enabled: boolean;
  minIdleMinutes: number;
  onlyWhenTracking: boolean;
}

export interface ReminderSettings {
  enabled: boolean;
  defaultOffsetMinutes: number;
  snoozeMinutes: number;
  dismissOnClick: boolean;
  silentInFocus: boolean;
  soundEnabled: boolean;
  countdownBannerSeconds: number;
}

export interface ShortSyntaxSettings {
  enabled: boolean;
  naturalLanguage: boolean;
  urls: boolean;
  multilinePaste: boolean;
  autoComplete: boolean;
}

export interface ShortcutSettings {
  openAdd: string;
  toggleDone: string;
  startTimer: string;
  openFocus: string;
  openShortcutHelp: string;
}

export interface TaskBehaviorSettings {
  autoStartNext: boolean;
  doneTaskFocus: 'none' | 'next';
  defaultReminderOffset: number;
  notesTemplate: string;
}

const DEFAULT_FOCUS: FocusSettings = {
  mode: 'pomodoro',
  workMinutes: 25,
  shortBreakMinutes: 5,
  longBreakMinutes: 15,
  cyclesBeforeLongBreak: 4,
  countdownMinutes: 15,
  autoStartNext: false,
  soundEnabled: true,
  soundVolume: 0.6,
  notifyOnTimeout: true,
  fullscreenBlocker: false,
};
const DEFAULT_BREAK: BreakSettings = {
  enabled: true,
  minWorkingMinutes: 30,
  snoozeMinutes: 5,
  fullscreenBlocker: false,
};
const DEFAULT_IDLE: IdleSettings = { enabled: true, minIdleMinutes: 10, onlyWhenTracking: true };
const DEFAULT_REMINDER: ReminderSettings = {
  enabled: true,
  defaultOffsetMinutes: 0,
  snoozeMinutes: 10,
  dismissOnClick: true,
  silentInFocus: true,
  soundEnabled: true,
  countdownBannerSeconds: 30,
};
const DEFAULT_SHORT_SYNTAX: ShortSyntaxSettings = {
  enabled: true,
  naturalLanguage: true,
  urls: true,
  multilinePaste: true,
  autoComplete: true,
};
const DEFAULT_SHORTCUTS: ShortcutSettings = {
  openAdd: 'Shift+A',
  toggleDone: 'D',
  startTimer: 'T',
  openFocus: 'F',
  openShortcutHelp: '?',
};
const DEFAULT_TASK_BEHAVIOR: TaskBehaviorSettings = {
  autoStartNext: false,
  doneTaskFocus: 'none',
  defaultReminderOffset: 0,
  notesTemplate: '',
};

function numRange(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.round(value)));
}
function boolOr(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}
function normalizeFocus(raw: unknown): FocusSettings {
  const o = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  return {
    mode: o.mode === 'flowtime' || o.mode === 'countdown' || o.mode === 'pomodoro' ? o.mode : DEFAULT_FOCUS.mode,
    workMinutes: numRange(o.workMinutes, 1, 240, DEFAULT_FOCUS.workMinutes),
    shortBreakMinutes: numRange(o.shortBreakMinutes, 1, 120, DEFAULT_FOCUS.shortBreakMinutes),
    longBreakMinutes: numRange(o.longBreakMinutes, 1, 240, DEFAULT_FOCUS.longBreakMinutes),
    cyclesBeforeLongBreak: numRange(o.cyclesBeforeLongBreak, 1, 12, DEFAULT_FOCUS.cyclesBeforeLongBreak),
    countdownMinutes: numRange(o.countdownMinutes, 1, 480, DEFAULT_FOCUS.countdownMinutes),
    autoStartNext: boolOr(o.autoStartNext, DEFAULT_FOCUS.autoStartNext),
    soundEnabled: boolOr(o.soundEnabled, DEFAULT_FOCUS.soundEnabled),
    soundVolume: typeof o.soundVolume === 'number' && Number.isFinite(o.soundVolume) ? Math.min(1, Math.max(0, o.soundVolume)) : DEFAULT_FOCUS.soundVolume,
    notifyOnTimeout: boolOr(o.notifyOnTimeout, DEFAULT_FOCUS.notifyOnTimeout),
    fullscreenBlocker: boolOr(o.fullscreenBlocker, DEFAULT_FOCUS.fullscreenBlocker),
  };
}
function normalizeBreak(raw: unknown): BreakSettings {
  const o = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  return {
    enabled: boolOr(o.enabled, DEFAULT_BREAK.enabled),
    minWorkingMinutes: numRange(o.minWorkingMinutes, 1, 480, DEFAULT_BREAK.minWorkingMinutes),
    snoozeMinutes: numRange(o.snoozeMinutes, 1, 120, DEFAULT_BREAK.snoozeMinutes),
    fullscreenBlocker: boolOr(o.fullscreenBlocker, DEFAULT_BREAK.fullscreenBlocker),
  };
}
function normalizeIdle(raw: unknown): IdleSettings {
  const o = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  return {
    enabled: boolOr(o.enabled, DEFAULT_IDLE.enabled),
    minIdleMinutes: numRange(o.minIdleMinutes, 1, 240, DEFAULT_IDLE.minIdleMinutes),
    onlyWhenTracking: boolOr(o.onlyWhenTracking, DEFAULT_IDLE.onlyWhenTracking),
  };
}
function normalizeReminder(raw: unknown): ReminderSettings {
  const o = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  return {
    enabled: boolOr(o.enabled, DEFAULT_REMINDER.enabled),
    defaultOffsetMinutes: numRange(o.defaultOffsetMinutes, -1440, 1440, DEFAULT_REMINDER.defaultOffsetMinutes),
    snoozeMinutes: numRange(o.snoozeMinutes, 1, 240, DEFAULT_REMINDER.snoozeMinutes),
    dismissOnClick: boolOr(o.dismissOnClick, DEFAULT_REMINDER.dismissOnClick),
    silentInFocus: boolOr(o.silentInFocus, DEFAULT_REMINDER.silentInFocus),
    soundEnabled: boolOr(o.soundEnabled, DEFAULT_REMINDER.soundEnabled),
    countdownBannerSeconds: numRange(o.countdownBannerSeconds, 5, 300, DEFAULT_REMINDER.countdownBannerSeconds),
  };
}
function normalizeShortSyntax(raw: unknown): ShortSyntaxSettings {
  const o = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  return {
    enabled: boolOr(o.enabled, DEFAULT_SHORT_SYNTAX.enabled),
    naturalLanguage: boolOr(o.naturalLanguage, DEFAULT_SHORT_SYNTAX.naturalLanguage),
    urls: boolOr(o.urls, DEFAULT_SHORT_SYNTAX.urls),
    multilinePaste: boolOr(o.multilinePaste, DEFAULT_SHORT_SYNTAX.multilinePaste),
    autoComplete: boolOr(o.autoComplete, DEFAULT_SHORT_SYNTAX.autoComplete),
  };
}
function normalizeShortcuts(raw: unknown): ShortcutSettings {
  const o = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const s = (key: keyof ShortcutSettings): string => {
    const v = o[key];
    return typeof v === 'string' ? v.trim().slice(0, 40) : DEFAULT_SHORTCUTS[key];
  };
  return {
    openAdd: s('openAdd'),
    toggleDone: s('toggleDone'),
    startTimer: s('startTimer'),
    openFocus: s('openFocus'),
    openShortcutHelp: s('openShortcutHelp'),
  };
}
function normalizeTaskBehavior(raw: unknown): TaskBehaviorSettings {
  const o = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  return {
    autoStartNext: boolOr(o.autoStartNext, DEFAULT_TASK_BEHAVIOR.autoStartNext),
    doneTaskFocus: o.doneTaskFocus === 'next' ? 'next' : 'none',
    defaultReminderOffset: numRange(o.defaultReminderOffset, 0, 1440, DEFAULT_TASK_BEHAVIOR.defaultReminderOffset),
    notesTemplate: typeof o.notesTemplate === 'string' ? o.notesTemplate : '',
  };
}

export type DefaultScope = 'today' | 'inbox' | 'planned' | 'all';
export type WeekStart = 0 | 1;
export const DEFAULT_SCOPE_VALUES: readonly DefaultScope[] = ['today', 'inbox', 'planned', 'all'];
export const DEFAULT_SCOPE_LABELS: Record<DefaultScope, string> = {
  today: '今天',
  inbox: '收件箱（无项目）',
  planned: '规划表',
  all: '全部',
};

export const DEFAULT_SETTINGS: PfcSettings = {
  dataSchemaVersion: 0,
  taskFilePath: 'PFC/Todo.md',
  defaultProject: null,
  addToBottom: true,
  confirmDelete: false,
  dayBoundary: '04:00',
  showPlaceholders: true,
  shortcutsEnabled: true,
  sidebarWidth: 196,
  sortBy: 'manual',
  sortDir: 'asc',
  groupBy: 'default',
  filterPriority: 'all',
  hideDone: false,
  filterTags: [],
  filterDate: 'all',
  filterTagMode: 'or',
  filterEstimate: 'all',
  filterSpent: 'all',
  filterOnlyOpen: false,
  viewPrefsByScope: {},
  dailyCapacityMinutes: 480,
  boardCfgs: defaultBoards(),
  dailyEvaluation: {},
  worklogMinMinutes: 5,
  timerTaskId: null,
  timerStartedAt: null,
  projectEntities: [],
  projectOrder: [],
  projectFolders: [],
  tagEntities: [],
  tagOrder: [],
  defaultTagsSeeded: false,
  priorityTagsMigrated: false,
  sections: [],
  recentlyDeleted: [],
  defaultScope: 'today',
  finishDayArchiveDone: true,
  weekStartsOn: 1,
  showLunarCalendar: true,
  showDailyRepeatInMonth: true,
  focus: { ...DEFAULT_FOCUS },
  breakReminder: { ...DEFAULT_BREAK },
  idle: { ...DEFAULT_IDLE },
  reminder: { ...DEFAULT_REMINDER },
  shortSyntax: { ...DEFAULT_SHORT_SYNTAX },
  shortcuts: { ...DEFAULT_SHORTCUTS },
  taskBehavior: { ...DEFAULT_TASK_BEHAVIOR },
  hubUrl: 'http://127.0.0.1:8765',
  hubToken: '',
  traceFolder: 'PFC/trace',
  hubAutoArchive: true,
  hubAutoSync: true,
  aiEnabled: false,
  aiBaseUrl: '',
  aiApiKey: '',
  aiModelFast: 'gpt-4o-mini',
  aiModelSmart: 'gpt-4o',
  aiReasoningEffortFast: 'default',
  aiReasoningEffortSmart: 'default',
  aiReasoningEffort: 'default',
  aiDailyBudget: 20,
  aiUsageDate: '',
  aiUsageCount: 0,
  profileKnowledgeFolders: '',
};

const SORT_BY_VALUES = ['manual', 'priority', 'scheduled', 'due', 'title', 'created'] as const;
const SORT_DIR_VALUES = ['asc', 'desc'] as const;
const GROUP_BY_VALUES = ['default', 'project', 'priority'] as const;
const PRIORITY_FILTER_VALUES = ['all', 'high', 'medium', 'low'] as const;
const FILTER_DATE_VALUES = ['all', 'withDate', 'withoutDate', 'overdue'] as const;
const FILTER_TIME_VALUES = ['all', 'none', 'min10', 'min30', 'min60', 'min120'] as const;
const BOARD_FIELD_VALUES = ['status', 'project', 'priority'] as const;

export const DAILY_CAPACITY_MIN = 60;
export const DAILY_CAPACITY_MAX = 1440;
export const MATRIX_URGENT_DAYS_MIN = 0;
export const MATRIX_URGENT_DAYS_MAX = 30;

export function clampDailyCapacity(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_SETTINGS.dailyCapacityMinutes;
  return Math.min(DAILY_CAPACITY_MAX, Math.max(DAILY_CAPACITY_MIN, Math.round(value / 15) * 15));
}

export function clampMatrixUrgentDays(value: number): number {
  if (!Number.isFinite(value)) return 1;
  return Math.min(MATRIX_URGENT_DAYS_MAX, Math.max(MATRIX_URGENT_DAYS_MIN, Math.round(value)));
}

const BOUNDARY_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

function normalizeNameOrder(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const name = item.trim();
    if (name && !out.includes(name)) out.push(name);
  }
  return out;
}

/** 左侧导航栏宽度约束（px）：默认 / 最小 / 最大。 */
export const SIDEBAR_WIDTH_DEFAULT = 196;
export const SIDEBAR_WIDTH_MIN = 160;
export const SIDEBAR_WIDTH_MAX = 480;

export function clampSidebarWidth(value: number): number {
  if (!Number.isFinite(value)) return SIDEBAR_WIDTH_DEFAULT;
  return Math.min(SIDEBAR_WIDTH_MAX, Math.max(SIDEBAR_WIDTH_MIN, Math.round(value)));
}

export function isValidSidebarWidth(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= SIDEBAR_WIDTH_MIN && value <= SIDEBAR_WIDTH_MAX;
}

/** 任务文件外部变更的防抖刷新间隔（毫秒）；保证 1 秒内刷新视图。 */
export const FILE_REFRESH_DEBOUNCE_MS = 200;

export function isValidDayBoundary(value: unknown): value is string {
  return typeof value === 'string' && BOUNDARY_RE.test(value);
}

/** 把可能来自 data.json / 旧版本的任意值收敛为合法设置（非法字段回退默认值）。 */
export function normalizeSettings(raw: unknown): PfcSettings {
  const src = raw !== null && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const path = typeof src.taskFilePath === 'string' ? src.taskFilePath.trim() : '';
  const defaultProject =
    typeof src.defaultProject === 'string' && src.defaultProject.trim() !== ''
      ? src.defaultProject.trim()
      : null;
  return {
    dataSchemaVersion:
      typeof src.dataSchemaVersion === 'number' && Number.isFinite(src.dataSchemaVersion)
        ? Math.max(0, Math.round(src.dataSchemaVersion))
        : 0,
    taskFilePath: path || DEFAULT_SETTINGS.taskFilePath,
    defaultProject,
    addToBottom: typeof src.addToBottom === 'boolean' ? src.addToBottom : DEFAULT_SETTINGS.addToBottom,
    confirmDelete: typeof src.confirmDelete === 'boolean' ? src.confirmDelete : DEFAULT_SETTINGS.confirmDelete,
    dayBoundary: isValidDayBoundary(src.dayBoundary) ? src.dayBoundary : DEFAULT_SETTINGS.dayBoundary,
    showPlaceholders:
      typeof src.showPlaceholders === 'boolean' ? src.showPlaceholders : DEFAULT_SETTINGS.showPlaceholders,
    shortcutsEnabled:
      typeof src.shortcutsEnabled === 'boolean' ? src.shortcutsEnabled : DEFAULT_SETTINGS.shortcutsEnabled,
    sidebarWidth:
      typeof src.sidebarWidth === 'number' && Number.isFinite(src.sidebarWidth)
        ? clampSidebarWidth(src.sidebarWidth)
        : DEFAULT_SETTINGS.sidebarWidth,
    sortBy: (SORT_BY_VALUES as readonly unknown[]).includes(src.sortBy)
      ? (src.sortBy as SortBy)
      : DEFAULT_SETTINGS.sortBy,
    sortDir: (SORT_DIR_VALUES as readonly unknown[]).includes(src.sortDir)
      ? (src.sortDir as SortDir)
      : DEFAULT_SETTINGS.sortDir,
    groupBy: (GROUP_BY_VALUES as readonly unknown[]).includes(src.groupBy)
      ? (src.groupBy as GroupBy)
      : DEFAULT_SETTINGS.groupBy,
    filterPriority: (PRIORITY_FILTER_VALUES as readonly unknown[]).includes(src.filterPriority)
      ? (src.filterPriority as PriorityFilter)
      : DEFAULT_SETTINGS.filterPriority,
    hideDone: typeof src.hideDone === 'boolean' ? src.hideDone : DEFAULT_SETTINGS.hideDone,
    filterTags: Array.isArray(src.filterTags)
      ? [...new Set(src.filterTags.filter((t): t is string => typeof t === 'string' && t.trim() !== '').map((t) => t.trim()))]
      : [],
    filterDate: (FILTER_DATE_VALUES as readonly unknown[]).includes(src.filterDate)
      ? (src.filterDate as FilterDate)
      : DEFAULT_SETTINGS.filterDate,
    filterTagMode: src.filterTagMode === 'and' ? 'and' : 'or',
    filterEstimate: (FILTER_TIME_VALUES as readonly unknown[]).includes(src.filterEstimate)
      ? (src.filterEstimate as FilterTime)
      : 'all',
    filterSpent: (FILTER_TIME_VALUES as readonly unknown[]).includes(src.filterSpent)
      ? (src.filterSpent as FilterTime)
      : 'all',
    filterOnlyOpen: src.filterOnlyOpen === true,
    viewPrefsByScope: normalizeViewPrefsByScope(src.viewPrefsByScope),
    dailyCapacityMinutes:
      typeof src.dailyCapacityMinutes === 'number' && Number.isFinite(src.dailyCapacityMinutes)
        ? clampDailyCapacity(src.dailyCapacityMinutes)
        : DEFAULT_SETTINGS.dailyCapacityMinutes,
    boardCfgs: normalizeBoardCfgs(src.boardCfgs),
    dailyEvaluation: normalizeDailyEvaluation(src.dailyEvaluation),
    worklogMinMinutes: numRange(src.worklogMinMinutes, 0, 240, DEFAULT_SETTINGS.worklogMinMinutes),
    timerTaskId: typeof src.timerTaskId === 'string' && src.timerTaskId.trim() !== '' ? src.timerTaskId : null,
    timerStartedAt:
      typeof src.timerStartedAt === 'string' && Number.isFinite(Date.parse(src.timerStartedAt))
        ? new Date(Date.parse(src.timerStartedAt)).toISOString()
        : null,
    projectEntities: normalizeProjectEntities(src.projectEntities),
    projectOrder: normalizeNameOrder(src.projectOrder),
    projectFolders: normalizeProjectFolders(src.projectFolders),
    tagEntities: normalizeTagEntities(src.tagEntities),
    tagOrder: normalizeNameOrder(src.tagOrder),
    defaultTagsSeeded: src.defaultTagsSeeded === true,
    priorityTagsMigrated: src.priorityTagsMigrated === true,
    sections: normalizeSections(src.sections),
    recentlyDeleted: normalizeRecentlyDeleted(src.recentlyDeleted),
    defaultScope: (DEFAULT_SCOPE_VALUES as readonly unknown[]).includes(src.defaultScope)
      ? (src.defaultScope as DefaultScope)
      : DEFAULT_SETTINGS.defaultScope,
    finishDayArchiveDone:
      typeof src.finishDayArchiveDone === 'boolean'
        ? src.finishDayArchiveDone
        : DEFAULT_SETTINGS.finishDayArchiveDone,
    weekStartsOn: src.weekStartsOn === 0 ? 0 : 1,
    showLunarCalendar: typeof src.showLunarCalendar === 'boolean' ? src.showLunarCalendar : DEFAULT_SETTINGS.showLunarCalendar,
    showDailyRepeatInMonth:
      typeof src.showDailyRepeatInMonth === 'boolean'
        ? src.showDailyRepeatInMonth
        : DEFAULT_SETTINGS.showDailyRepeatInMonth,
    focus: normalizeFocus(src.focus),
    breakReminder: normalizeBreak(src.breakReminder),
    idle: normalizeIdle(src.idle),
    reminder: normalizeReminder(src.reminder),
    shortSyntax: normalizeShortSyntax(src.shortSyntax),
    shortcuts: normalizeShortcuts(src.shortcuts),
    taskBehavior: normalizeTaskBehavior(src.taskBehavior),
    hubUrl: typeof src.hubUrl === 'string' ? src.hubUrl.trim().replace(/\/+$/, '') : DEFAULT_SETTINGS.hubUrl,
    hubToken: typeof src.hubToken === 'string' ? src.hubToken.trim() : DEFAULT_SETTINGS.hubToken,
    traceFolder:
      typeof src.traceFolder === 'string' && src.traceFolder.trim() !== ''
        ? src.traceFolder.trim().replace(/\\/g, '/').replace(/^\.?\//, '').replace(/\/+$/, '')
        : DEFAULT_SETTINGS.traceFolder,
    hubAutoArchive:
      typeof src.hubAutoArchive === 'boolean' ? src.hubAutoArchive : DEFAULT_SETTINGS.hubAutoArchive,
    hubAutoSync:
      typeof src.hubAutoSync === 'boolean' ? src.hubAutoSync : DEFAULT_SETTINGS.hubAutoSync,
    aiEnabled: typeof src.aiEnabled === 'boolean' ? src.aiEnabled : DEFAULT_SETTINGS.aiEnabled,
    aiBaseUrl: typeof src.aiBaseUrl === 'string' ? src.aiBaseUrl.trim().replace(/\/+$/, '') : DEFAULT_SETTINGS.aiBaseUrl,
    aiApiKey: typeof src.aiApiKey === 'string' ? src.aiApiKey.trim() : DEFAULT_SETTINGS.aiApiKey,
    aiModelFast: typeof src.aiModelFast === 'string' && src.aiModelFast.trim() ? src.aiModelFast.trim() : DEFAULT_SETTINGS.aiModelFast,
    aiModelSmart: typeof src.aiModelSmart === 'string' && src.aiModelSmart.trim() ? src.aiModelSmart.trim() : DEFAULT_SETTINGS.aiModelSmart,
    aiReasoningEffortFast: (() => {
      const raw = typeof src.aiReasoningEffortFast === 'string' && (AI_REASONING_EFFORT_VALUES as readonly string[]).includes(src.aiReasoningEffortFast)
        ? src.aiReasoningEffortFast
        : typeof src.aiReasoningEffort === 'string' && (AI_REASONING_EFFORT_VALUES as readonly string[]).includes(src.aiReasoningEffort)
          ? src.aiReasoningEffort
          : DEFAULT_SETTINGS.aiReasoningEffortFast;
      return raw as AiReasoningEffort;
    })(),
    aiReasoningEffortSmart: (() => {
      const raw = typeof src.aiReasoningEffortSmart === 'string' && (AI_REASONING_EFFORT_VALUES as readonly string[]).includes(src.aiReasoningEffortSmart)
        ? src.aiReasoningEffortSmart
        : typeof src.aiReasoningEffort === 'string' && (AI_REASONING_EFFORT_VALUES as readonly string[]).includes(src.aiReasoningEffort)
          ? src.aiReasoningEffort
          : DEFAULT_SETTINGS.aiReasoningEffortSmart;
      return raw as AiReasoningEffort;
    })(),
    aiReasoningEffort:
      typeof src.aiReasoningEffort === 'string' && (AI_REASONING_EFFORT_VALUES as readonly string[]).includes(src.aiReasoningEffort)
        ? (src.aiReasoningEffort as AiReasoningEffort)
        : typeof src.aiReasoningEffortFast === 'string' && (AI_REASONING_EFFORT_VALUES as readonly string[]).includes(src.aiReasoningEffortFast)
          ? (src.aiReasoningEffortFast as AiReasoningEffort)
          : DEFAULT_SETTINGS.aiReasoningEffort,
    aiDailyBudget: (() => {
      const n = typeof src.aiDailyBudget === 'number' && Number.isFinite(src.aiDailyBudget) ? Math.round(src.aiDailyBudget) : DEFAULT_SETTINGS.aiDailyBudget;
      return Math.min(200, Math.max(1, n));
    })(),
    aiUsageDate: typeof src.aiUsageDate === 'string' ? src.aiUsageDate : '',
    aiUsageCount: typeof src.aiUsageCount === 'number' && Number.isFinite(src.aiUsageCount) && src.aiUsageCount > 0 ? Math.floor(src.aiUsageCount) : 0,
    profileKnowledgeFolders:
      typeof src.profileKnowledgeFolders === 'string'
        ? src.profileKnowledgeFolders.replace(/\r\n?/g, '\n').trim().slice(0, 600)
        : DEFAULT_SETTINGS.profileKnowledgeFolders,
  };
}
