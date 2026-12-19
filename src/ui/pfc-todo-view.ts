import { ItemView, setIcon, type WorkspaceLeaf } from 'obsidian';
import { VIEW_DISPLAY_NAME, VIEW_TYPE_TODO } from '../core/constants';
import {
  clampDailyCapacity,
  clampSidebarWidth,
  DEFAULT_SCOPE_LABELS,
  DEFAULT_SCOPE_VALUES,
  SIDEBAR_WIDTH_DEFAULT,
  SIDEBAR_WIDTH_MAX,
  SIDEBAR_WIDTH_MIN,
  type PfcSettings,
} from '../core/settings';
import {
  RECENTLY_DELETED_RETENTION_DAYS,
  type RecentlyDeletedEntry,
} from '../core/trash';
import type { PluginServices, TaskSnapshot } from '../core/ports';
import {
  requestHubStatus,
  summarizeDeviceStatus,
  type DeviceStatusSlot,
  type HubStatusResponse,
} from '../core/device-status';
import {
  fetchAgentProposals,
  isAgentProposalExpired,
} from '../core/agent-inbox';
import { lunarTextForDateKey, isLunarSpecialForDateKey } from '../domain/lunar';
import { TaskConflictError, TaskNotFoundError, TaskValidationError, TaskWriteError } from '../domain/errors';
import {
  DEFAULT_TAG_DEFINITIONS,
  ENTITY_COLORS,
  ENTITY_COLOR_LABELS,
  TAG_CATEGORIES,
  TAG_CATEGORY_LABELS,
  PROJECT_STATUSES,
  PROJECT_STATUS_LABELS,
  applyProjectReview,
  applyProjectStatus,
  completeProjectEntity,
  isLucideIconName,
  normalizeEntityIcon,
  normalizeProjectDate,
  normalizeProjectStatus,
  normalizeProjectTags,
  normalizeTagCategory,
  projectColor,
  projectIcon,
  projectCompletionStats,
  projectStatus,
  reopenProjectEntity,
  sectionsForProject,
  setProjectArchived,
  sidebarProjects,
  sidebarTags,
  tagColor,
  tagIcon,
  type EntityColor,
  type ProjectEntity,
  type ProjectFolder,
  type ProjectStatus,
  type SectionDef,
  type TagCategory,
  type TagEntity,
} from '../domain/entities';
import {
  BOARD_RULE_GROUPS,
  BOARD_RULE_LABELS,
  BOARD_SORT_LABELS,
  DEFAULT_VIEW_TAGS,
  ESTIMATE_RULE_OPTIONS,
  PRIORITY_RULE_LABELS,
  TASK_DATE_RULES,
  TASK_DATE_RULE_LABELS,
  TIME_SPENT_RULE_OPTIONS,
  addRuleToPanel,
  cloneBoard,
  defaultBoards,
  duplicateBoardCfg,
  getBoardLayout,
  getMissingBoardTags,
  getNewTaskDefaultsForPanel,
  getPanelChangesToMatch,
  getSetRules,
  isAllProjects,
  isPanelAddUnreachable,
  isRuleSet,
  matchesBoardPanel,
  newBoardCfg,
  newPanelCfg,
  placeTaskInOrder,
  removeRuleFromPanel,
  resolveBoard,
  sanitizeBoardCfg,
  setBoardLayout,
  type BoardCfg,
  type BoardLayout,
  type BoardNewTaskDefaults,
  type BoardPanelCfg,
  type BoardRuleId,
  type BoardSortKey,
  type BoardTaskChanges,
  type TaskDateRule,
} from '../domain/boards';
import type { Priority, RepeatCfg, RepeatRule, Task, TaskAttachment, TaskPatch } from '../domain/task';
import {
  DEFAULT_REPEAT_CFG,
  isWorklogEntryCounted,
  isValidPriority,
  normalizeTags,
  repeatCfgForRule,
  REPEAT_LABELS,
  REPEAT_RULES,
  taskEstimate,
  taskNotes,
  taskSpent,
} from '../domain/task';
import { describeRepeat, expandRepeatOccurrences, isDailyRepeatTask, nextRepeatDatesWithCfg, resolveRepeatCfg } from '../domain/repeat';
import type { FocusModeKind } from '../core/settings';
import {
  addDays,
  buildSearchView,
  buildSpView,
  collectProjects,
  collectTags,
  customizeBuiltView,
  DEFAULT_VIEW_PREFS,
  formatDateWithWeekday,
  getTodayDate,
  FILTER_DATE_LABELS,
  FILTER_TAG_MODE_LABELS,
  FILTER_TIME_LABELS,
  GROUP_BY_LABELS,
  NO_TAG_FILTER,
  parseQuickAddV2,
  PRIORITY_FILTER_LABELS,
  SORT_BY_LABELS,
  type BuiltView,
  type FilterDate,
  type FilterTagMode,
  type FilterTime,
  type GroupBy,
  type PriorityFilter,
  type QuickAddV2Result,
  type SortBy,
  type SortDir,
  type TaskGroup,
  type TaskNode,
  type ViewPrefs,
  type ViewScope,
  type ViewState,
} from '../domain/sp-views';
import {
  buildMonthGrid,
  buildPlannerColumns,
  buildScheduleDay,
  formatDateCN,
  weekDatesOf,
  weekDayHeaders,
  weekdayShort,
} from '../domain/views-extra';

/**
 * 本地 Todo 主视图（V010-04：SP 对齐的 UI、操作反馈与任务逻辑）。
 *
 * 分层：所有数据操作经 PluginServices.taskStore（TaskStorePort），设置经
 * PluginServices.preferences；本文件不直接读写文件/不联网。
 * 交互：Today/收件箱/项目/标签/计划/全部、Add Task bar（连续添加/短语法/chips/顶部底部）、
 * 任务行与详情侧栏、一层子任务、完成/删除/撤销 Snackbar、空态与移动适配。
 */

import {
  ADD_VIEW_SCOPES,
  ESTIMATE_PRESETS,
  FILTER_DATE_OPTIONS,
  FILTER_TIME_OPTIONS,
  GROUP_BY_OPTIONS,
  PRIORITY_CLASS,
  PRIORITY_FILTER_OPTIONS,
  PRIORITY_LABELS,
  PROP_KEYS,
  PROP_LABELS,
  SCHEDULE_END_HOUR,
  SCHEDULE_HOUR_PX,
  SCHEDULE_START_HOUR,
  SORT_BY_OPTIONS,
  SORT_DIR_OPTIONS,
  type AddChips,
  type ConfirmState,
  type ContextMenuState,
  type DragInfo,
  type DrawerField,
  type EntityKind,
  type Position,
  type PropKey,
  type ScheduleDragSession,
  type SnackbarState,
  type ViewSettingKey,
} from './view-types';
import { PfcTimelinePanel } from './pfc-timeline-view';
import { PfcUserProfilePanel } from './pfc-user-profile-panel';
import {
  ENTITY_ICON_LIBRARY,
  appendEntityIcon,
  attrValue,
  controlValue,
  createEl,
  createIcon,
  emptyChips,
  formatCreated,
  formatElapsedMs,
  formatMinutes,
  formatMinutesAsTime,
  formatReminder,
  isoWeekNumber,
  localDateOfIso,
  mergeTags,
  newLocalId,
  pad2,
  parseDateTimeLocalToIso,
  readValue,
  scheduleMonthTitle,
  scheduleWeekTitle,
  shiftMonth,
  toDateTimeLocalValue,
} from './view-helpers';
import { renderNotesMarkdown } from './notes-renderer';
export class PfcTodoView extends ItemView {
  private rootEl: HTMLElement | null = null;
  private doc: Document | null = null;
  /** 右侧主区当前模块：任务（默认）/ 行程时间轴 / 关于我；后两者都停留在原标签页内。 */
  private mainModule: 'tasks' | 'timeline' | 'profile' = 'tasks';
  private timelinePanel: PfcTimelinePanel | null = null;
  private timelineHostEl: HTMLElement | null = null;
  private profilePanel: PfcUserProfilePanel | null = null;
  private profileHostEl: HTMLElement | null = null;
  private deviceStatusTimer: ReturnType<typeof setInterval> | null = null;
  private deviceStatusBusy = false;
  private deviceStatusLastFetch = 0;
  private deviceStatusSlots: DeviceStatusSlot[] = summarizeDeviceStatus(null, 'plugin');
  private agentBadgeTimer: ReturnType<typeof setInterval> | null = null;
  private agentBadgeBusy = false;
  private agentPendingCount = 0;

  private tasks: Task[] = [];
  private filter: ViewState = { scope: 'today', project: null, tag: null };
  private selectedId: string | null = null;
  private selectedIds = new Set<string>();
  private drawerId: string | null = null;
  private searchOpen = false;
  private searchQuery = '';
  private viewPanelOpen = false;
  private contextMenu: ContextMenuState | null = null;
  /** 右键菜单当前展开的二级子菜单（计划/优先级/标签/估算/项目/分组/排序）。 */
  private contextSubmenu: string | null = null;
  private entityDialog: EntityKind | null = null;
  /** V010-46：从侧栏悬浮编辑按钮打开单实体弹窗时的目标名称；null 表示旧的管理列表模式（已无入口）。 */
  private entityDialogTarget: string | null = null;
  /** V010-49：侧栏项目/标签拖拽排序时的源实体。 */
  private sidebarEntityDrag: { kind: EntityKind; name: string } | null = null;
  /** 项目文件夹创建/编辑弹窗（对齐 SP create/edit project folder）。 */
  private folderDialog: {
    mode: 'create' | 'edit';
    folderId?: string;
    title: string;
    parentId: string;
    error: string | null;
  } | null = null;
  /** 侧栏折叠的项目文件夹 id。 */
  private collapsedFolders = new Set<string>();
  /** SP 风格“创建项目”对话框（名称 + 颜色 + 图标 + 所属文件夹）。 */
  private projectCreateDialog: {
    name: string;
    color: EntityColor;
    icon: string;
    folderId: string | null;
    startDate: string;
    dueDate: string;
    status: ProjectStatus;
    tags: string;
    error: string | null;
  } | null = null;
  /** 项目/标签图标选择器（Lucide 图标库 + 搜索）。 */
  private iconPicker: {
    target: 'project-create' | 'tag-dialog' | 'entity';
    kind: 'project' | 'tag';
    entityName?: string;
    query: string;
  } | null = null;
  /** 实体管理弹窗里尚未点“保存”的图标草稿（key: kind:name）。 */
  private entityIconDrafts: Record<string, string> = {};
  /** V010-52：任务详情栏的标签选择弹窗（点击打开、支持多选/搜索、选择即保存）。 */
  private drawerTagPicker: { taskId: string; query: string } | null = null;
  private sectionDialogOpen = false;
  private recentlyDeletedOpen = false;
  /** 回收站“清空”二次确认态（对齐 SP：首次点击只变文案，再点才清空）。 */
  private trashConfirmEmpty = false;
  /** 完成项目确认（有未完成任务时：取消 / 标记为完成 / 移到收件箱）。 */
  private projectCompletePrompt: { name: string; open: number; openIds: string[] } | null = null;
  /** 项目完成庆祝弹窗（对齐 SP dialog-project-complete：奖杯 + 统计）。 */
  private projectCelebration: { name: string; stats: ReturnType<typeof projectCompletionStats>; completedAt: string } | null = null;
  /** 首次打开时按设置 defaultScope 初始化视图范围。 */
  private filterInitialized = false;
  private dragId: string | null = null;
  private dragOver: DragInfo | null = null;
  private reminderDismissed = new Set<string>();
  private reminderPreviewDismissed = new Set<string>();
  private reminderTimer: ReturnType<typeof setInterval> | null = null;
  private resizingSidebar = false;
  private resizeStartX = 0;
  private resizeStartWidth = SIDEBAR_WIDTH_DEFAULT;
  private resizePendingWidth: number | null = null;
  private scheduleMode: 'day' | 'week' | 'month' = 'day';
  private scheduleDate: string | null = null;
  private scheduleDrag: ScheduleDragSession | null = null;
  private suppressScheduleClick = false;
  private scheduleClickResetTimer: ReturnType<typeof setTimeout> | null = null;
  private finishDayOpen = false;
  private finishDayTab: 'review' | 'eval' | 'tomorrow' = 'review';
  private finishDaySelected = new Set<string>();
  private finishDayNoteDraft: string | null = null;
  private finishDayNoteDirty = false;
  private focusOpen = false;
  private focusBreak: { kind: 'short' | 'long'; startedAt: number; endsAt: number; cycle: number } | null = null;
  private focusCycles = 0;
  private focusTargetBusy = false;
  private focusTickHandle: ReturnType<typeof setInterval> | null = null;
  private repeatDialog: { taskId: string; draft: RepeatCfg; error: string | null } | null = null;
  // ---- V010-26：SP 风格小弹窗状态 ----
  private timeDialog: {
    taskId: string;
    estimate: number;
    spent: number;
    entries: { date: string; minutes: number; at?: string }[];
    error: string | null;
  } | null = null;
  private deadlineDialog: {
    taskId: string;
    target: 'scheduled' | 'due';
    date: string;
    time: string;
    remindPreset: string;
    error: string | null;
  } | null = null;
  private reminderCenterOpen = false;
  private notesFullscreen: {
    taskId: string;
    draft: string;
    mode: 'edit' | 'split' | 'preview';
    error: string | null;
  } | null = null;
  private worklogDialog: {
    range: 'today' | 'week' | 'all' | 'custom';
    from: string;
    to: string;
    exportStatus: string | null;
  } | null = null;
  private notesPreviewMode = false;
  private lastActivityAt = Date.now();
  private idlePrompt: { taskId: string | null; idleMinutes: number; idleMs: number } | null = null;
  private addPresetScheduled: string | null = null;
  private addPresetScheduledTime: string | null = null;
  private addBoardPanelId: string | null = null;
  private activeBoardId: string | null = null;
  private boardMenu: { boardId: string; x: number; y: number; anchor?: { left: number; right: number; top: number; bottom: number } } | null = null;
  private collapsedBoardPanels = new Set<string>();
  private boardEditor: {
    draft: BoardCfg;
    isNew: boolean;
    originalId: string | null;
    confirmDelete: boolean;
    openPanelIds: Set<string>;
    error: string | null;
    tagDrafts: Record<string, string>;
    addRulePanelId: string | null;
  } | null = null;
  private tagDialog: {
    name: string;
    color: EntityColor;
    category: TagCategory;
    icon: string;
    system?: boolean;
    taskId?: string | null;
    error?: string;
  } | null = null;
  private boardDeleteConfirmId: string | null = null;
  private timerTickHandle: ReturnType<typeof setInterval> | null = null;
  private editingId: string | null = null;
  private editingDraft = '';
  private subtaskInputFor: string | null = null;

  private addBarOpen = false;
  private addBarText = '';
  private addChips: AddChips = emptyChips();
  private addPanel: PropKey | null = null;
  private addHint: string | null = null;
  private addSubmitting = false;
  private addBarEl: HTMLElement | null = null;

  private sidebarCollapsed = false;
  private mobileSidebarOpen = false;
  private collapsedSidebarSections = new Map<string, boolean>();
  
  private isSidebarSectionCollapsed(id: string): boolean {
    const explicit = this.collapsedSidebarSections.get(id);
    if (explicit !== undefined) return explicit;
    // 重新加载/首次打开时默认全部折叠（今天入口除外），避免侧栏过长。
    return id !== 'today' && id !== 'inbox';
  }

  private collapsedGroups = new Map<string, boolean>();
  private collapsedSubtasks = new Set<string>();
  private highlightedIds = new Set<string>();
  private highlightTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private titleClickTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingDrawerId: string | null = null;

  private snackbar: SnackbarState | null = null;
  private confirmDelete: ConfirmState | null = null;
  private loadError: string | null = null;
  private focusAfterRender: string | null = null;

  private opChain: Promise<unknown> = Promise.resolve();
  private services: PluginServices;

  constructor(leaf: WorkspaceLeaf, services: PluginServices) {
    super(leaf);
    this.services = services;
  }

  override getViewType(): string {
    return VIEW_TYPE_TODO;
  }

  override getDisplayText(): string {
    return VIEW_DISPLAY_NAME;
  }

  override getIcon(): string {
    return 'list-todo';
  }

  /** 设置变化后由插件调用：按最新设置重绘（如显示/隐藏未开发入口）。 */
  renderNow(): void {
    this.render();
  }

  /** 切换任务文件后由插件更新服务注入（新路径 TaskFileStore）。 */
  setServices(services: PluginServices): void {
    this.services = services;
    this.disposeTimelinePanel();
    this.disposeProfilePanel();
  }

  /** 在当前标签页的右侧主区切换到指定模块（不新建 Obsidian 标签页）。 */
  showModule(module: 'tasks' | 'timeline' | 'profile'): void {
    if (this.mainModule === module) return;
    if (module !== 'timeline') this.disposeTimelinePanel();
    if (module !== 'profile') this.disposeProfilePanel();
    this.mainModule = module;
    this.mobileSidebarOpen = false;
    this.contextMenu = null;
    this.contextSubmenu = null;
    this.boardMenu = null;
    this.drawerId = null;
    this.searchOpen = false;
    this.viewPanelOpen = false;
    this.addBarOpen = false;
    this.addPanel = null;
    this.finishDayOpen = false;
    this.render();
    void this.refreshAgentPendingBadge();
  }

  /** 云端数据被重置后刷新内嵌时间轴（仅当时间轴模块打开时）。 */
  refreshTimelineModule(): void {
    if (this.mainModule === 'timeline' && this.timelinePanel) void this.timelinePanel.reload();
  }

  private enterTasksModule(): void {
    if (this.mainModule === 'tasks') return;
    this.disposeTimelinePanel();
    this.disposeProfilePanel();
    this.mainModule = 'tasks';
    void this.refreshAgentPendingBadge();
  }

  private disposeTimelinePanel(): void {
    this.timelinePanel?.destroy();
    this.timelinePanel = null;
    this.timelineHostEl?.remove();
    this.timelineHostEl = null;
  }

  private disposeProfilePanel(): void {
    this.profilePanel?.destroy();
    this.profilePanel = null;
    this.profileHostEl?.remove();
    this.profileHostEl = null;
  }

  private ensureTimelineHost(doc: Document): HTMLElement {
    if (!this.timelineHostEl) {
      const host = createEl(doc, 'div', {
        cls: 'pfc-module-host pfc-module-host--timeline',
        attrs: { 'data-role': 'embedded-timeline', 'data-module': 'timeline' },
      });
      this.timelineHostEl = host;
      const panel = new PfcTimelinePanel(this.services, {
        embedded: true,
        onAgentPendingChange: (count) => this.setAgentPendingCount(count),
        onOpenTodo: () => this.showModule('tasks'),
      });
      this.timelinePanel = panel;
      void panel.mount(host);
    }
    return this.timelineHostEl;
  }

  private ensureProfileHost(doc: Document): HTMLElement {
    if (!this.profileHostEl) {
      const host = createEl(doc, 'div', {
        cls: 'pfc-module-host pfc-module-host--profile',
        attrs: { 'data-role': 'embedded-profile', 'data-module': 'profile' },
      });
      this.profileHostEl = host;
      const panel = new PfcUserProfilePanel(this.services);
      this.profilePanel = panel;
      void panel.mount(host);
    }
    return this.profileHostEl;
  }

  /** 文件监听触发：PFC/user 被同步或 Agent 更新时刷新「关于我」面板（编辑中保留草稿）。 */
  async refreshUserProfileIfOpen(): Promise<void> {
    if (this.mainModule !== 'profile' || !this.profilePanel) return;
    await this.profilePanel.reloadFromDiskIfNotEditing();
  }

  /** 应用插件提供的最新任务快照并重绘（保留草稿/选中/抽屉等界面状态）。 */
  applySnapshot(snapshot: TaskSnapshot): void {
    this.tasks = snapshot.tasks;
    this.syncUiAfterTaskReload();
    this.render();
  }

  /** 设置页「重置所有数据」后回到干净的今日视图，避免仍停留在已删除项目/标签筛选。 */
  resetDataViewState(): void {
    this.filter = { scope: 'today', project: null, tag: null };
    this.selectedId = null;
    this.selectedIds.clear();
    this.drawerId = null;
    this.contextMenu = null;
    this.searchQuery = '';
    this.searchOpen = false;
    this.collapsedFolders.clear();
    this.mobileSidebarOpen = false;
  }

  /** 文件监听触发：仅当磁盘内容相对上次提交确有外部变化时才重载重绘（避免自身写入打断输入）。 */
  async reloadIfChanged(): Promise<void> {
    try {
      const changed = await this.services.taskStore.hasExternalChange();
      if (!changed) return;
      const snap = await this.services.taskStore.reload();
      this.applySnapshot(snap);
    } catch (err) {
      await this.handleError(err);
    }
  }

  /** 强制从磁盘重新加载并重绘（设置页“重新加载”按钮）。 */
  async reloadFromDisk(): Promise<void> {
    try {
      const snap = await this.services.taskStore.reload();
      this.tasks = snap.tasks;
      this.syncUiAfterTaskReload();
      this.clearErrorSnackbar();
      this.render();
    } catch (err) {
      await this.handleError(err);
    }
  }

  private syncUiAfterTaskReload(): void {
    const ids = new Set(this.tasks.map((t) => t.pfcId));
    if (this.drawerId && !ids.has(this.drawerId)) this.drawerId = null;
    if (this.editingId && !ids.has(this.editingId)) {
      this.editingId = null;
      this.editingDraft = '';
    }
    if (this.subtaskInputFor && !ids.has(this.subtaskInputFor)) this.subtaskInputFor = null;
    if (this.selectedId && !ids.has(this.selectedId)) this.selectedId = null;
    for (const id of [...this.selectedIds]) {
      if (!ids.has(id)) this.selectedIds.delete(id);
    }
    if (this.selectedId) this.selectedIds.add(this.selectedId);
    if (this.confirmDelete && !ids.has(this.confirmDelete.taskId)) this.confirmDelete = null;
    if (this.contextMenu && !ids.has(this.contextMenu.taskId)) this.contextMenu = null;
  }

  override async onOpen(): Promise<void> {
    const doc = this.containerEl.ownerDocument ?? document;
    this.doc = doc;
    const root = doc.createElement('div');
    root.className = 'pfc-app pfc-todo-view';
    root.setAttribute('data-pfc-root', 'todo');
    root.setAttribute('tabindex', '0');
    this.rootEl = root;
    this.contentEl.replaceChildren(root);

    root.addEventListener('click', this.onRootClick);
    root.addEventListener('dblclick', this.onRootDblClick);
    root.addEventListener('change', this.onRootChange);
    root.addEventListener('input', this.onRootInput);
    root.addEventListener('keydown', this.onRootKeyDown);
    root.addEventListener('focusout', this.onRootFocusOut);
    root.addEventListener('contextmenu', this.onRootContextMenu);
    root.addEventListener('mousedown', this.onRootMouseDownResizer);
    root.addEventListener('pointerdown', this.onRootSchedulePointerDown);
    root.addEventListener('mousedown', this.onRootScheduleMouseDown);
    root.addEventListener('dragstart', this.onRootDragStart);
    root.addEventListener('dragover', this.onRootDragOver);
    root.addEventListener('drop', this.onRootDrop);
    root.addEventListener('dragend', this.onRootDragEnd);
    root.addEventListener('paste', this.onRootPaste);
    doc.addEventListener('keydown', this.onDocumentKeyDown);
    doc.addEventListener('mousedown', this.onDocumentMouseDown);
    doc.addEventListener('pointerdown', this.onUserActivity, true);
    doc.addEventListener('keydown', this.onUserActivity, true);
    this.startReminderLoop();
    this.startDeviceStatusLoop();
    this.startAgentBadgeLoop();
    if (!this.filterInitialized) {
      this.filterInitialized = true;
      const defaultScope = this.settings().defaultScope ?? 'today';
      if ((DEFAULT_SCOPE_VALUES as readonly string[]).includes(defaultScope) && defaultScope !== 'today') {
        this.filter = { scope: defaultScope, project: null, tag: null };
      }
    }

    await this.loadTasks();
  }

  override async onClose(): Promise<void> {
    this.disposeTimelinePanel();
    this.disposeProfilePanel();
    const doc = this.doc;
    const root = this.rootEl;
    if (root) {
      root.removeEventListener('click', this.onRootClick);
      root.removeEventListener('dblclick', this.onRootDblClick);
      root.removeEventListener('change', this.onRootChange);
      root.removeEventListener('input', this.onRootInput);
      root.removeEventListener('keydown', this.onRootKeyDown);
      root.removeEventListener('focusout', this.onRootFocusOut);
      root.removeEventListener('contextmenu', this.onRootContextMenu);
      root.removeEventListener('mousedown', this.onRootMouseDownResizer);
      root.removeEventListener('pointerdown', this.onRootSchedulePointerDown);
      root.removeEventListener('mousedown', this.onRootScheduleMouseDown);
      root.removeEventListener('dragstart', this.onRootDragStart);
      root.removeEventListener('dragover', this.onRootDragOver);
      root.removeEventListener('drop', this.onRootDrop);
      root.removeEventListener('dragend', this.onRootDragEnd);
      root.removeEventListener('paste', this.onRootPaste);
    }
    if (this.focusTickHandle) {
      clearInterval(this.focusTickHandle);
      this.focusTickHandle = null;
    }
    if (this.reminderTimer) {
      clearInterval(this.reminderTimer);
      this.reminderTimer = null;
    }
    if (this.deviceStatusTimer) {
      clearInterval(this.deviceStatusTimer);
      this.deviceStatusTimer = null;
    }
    if (this.agentBadgeTimer) {
      clearInterval(this.agentBadgeTimer);
      this.agentBadgeTimer = null;
    }
    if (this.timerTickHandle) {
      clearInterval(this.timerTickHandle);
      this.timerTickHandle = null;
    }
    this.stopSidebarResizeListeners();
    this.cancelScheduleDrag();
    if (this.scheduleClickResetTimer) {
      clearTimeout(this.scheduleClickResetTimer);
      this.scheduleClickResetTimer = null;
    }
    if (doc) {
      doc.removeEventListener('keydown', this.onDocumentKeyDown);
      doc.removeEventListener('mousedown', this.onDocumentMouseDown);
      doc.removeEventListener('pointerdown', this.onUserActivity, true);
      doc.removeEventListener('keydown', this.onUserActivity, true);
    }
    this.clearAllTimers();
    this.rootEl = null;
    this.doc = null;
    this.contentEl.replaceChildren();
  }

  // ------------------------------------------------------------------ 状态/工具

  private settings() {
    return this.services.preferences.getSettings();
  }

  private today(): string {
    return getTodayDate(new Date(), this.settings().dayBoundary);
  }

  private findTask(id: string | null | undefined): Task | undefined {
    if (!id) return undefined;
    return this.tasks.find((t) => t.pfcId === id);
  }

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.opChain.then(operation, operation);
    this.opChain = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  private clearAllTimers(): void {
    if (this.snackbar) clearTimeout(this.snackbar.timer);
    if (this.titleClickTimer) clearTimeout(this.titleClickTimer);
    for (const timer of this.highlightTimers.values()) clearTimeout(timer);
    this.snackbar = null;
    this.titleClickTimer = null;
    this.pendingDrawerId = null;
    this.highlightTimers.clear();
  }

  private async loadTasks(): Promise<void> {
    try {
      const snap = await this.services.taskStore.load();
      this.tasks = snap.tasks;
      this.loadError = null;
    } catch (err) {
      this.tasks = [];
      this.loadError = `加载任务文件失败：${this.errorMessage(err)}`;
    }
    this.render();
  }

  private errorMessage(err: unknown): string {
    return err instanceof Error ? err.message : String(err);
  }

  // ------------------------------------------------------------------ 渲染

  private render(): void {
    const root = this.rootEl;
    const doc = this.doc;
    if (!root || !doc) return;

    const today = this.today();
    const searching = this.searchQuery.trim() !== '';
    const baseBuilt = searching
      ? buildSearchView(this.tasks, this.searchQuery)
      : buildSpView(this.tasks, this.filter, today, this.settings().sections, this.settings().dayBoundary);
    const built = customizeBuiltView(baseBuilt, this.viewPrefs(), today);
    const boardIdForScroll = this.filter.scope === 'board' ? this.activeBoard()?.id ?? '' : '';
    const viewKey = `${this.filter.scope}|${this.filter.project ?? ''}|${this.filter.tag ?? ''}|${searching ? this.searchQuery.trim() : ''}|${this.scheduleMode}|${this.scheduleDate ?? ''}|${boardIdForScroll}|${this.finishDayOpen ? `finish:${this.finishDayTab}` : ''}`;
    const prevList = root.querySelector('.pfc-list') as HTMLElement | null;
    const prevSchedBody = root.querySelector('.pfc-schedule__body') as HTMLElement | null;
    const prevViewKey = prevList?.dataset.viewKey ?? '';
    const prevListScroll = prevList?.scrollTop ?? 0;
    const prevSchedScroll = prevSchedBody?.scrollTop ?? 0;
    root.replaceChildren();
    this.addBarEl = null;
    root.classList.toggle('is-sidebar-collapsed', this.sidebarCollapsed);
    root.classList.toggle('is-mobile-sidebar-open', this.mobileSidebarOpen);
    const drawerOpen = Boolean(this.drawerId && this.findTask(this.drawerId));
    root.classList.toggle('is-drawer-open', drawerOpen);
    root.style.setProperty(
      '--pfc-sidebar-width',
      `${clampSidebarWidth(this.settings().sidebarWidth ?? SIDEBAR_WIDTH_DEFAULT)}px`,
    );

    const shell = createEl(doc, 'div', { cls: 'pfc-shell' });
    shell.appendChild(this.renderSidebar(doc));

    root.classList.toggle('is-module-view', this.mainModule !== 'tasks');
    root.classList.toggle('is-module-timeline', this.mainModule === 'timeline');
    root.classList.toggle('is-module-profile', this.mainModule === 'profile');
    const main = createEl(doc, 'main', {
      cls: `pfc-main${this.mainModule !== 'tasks' ? ' pfc-main--module' : ''}`,
      attrs: { 'data-main-module': this.mainModule },
    });
    if (this.mainModule === 'timeline') {
      main.appendChild(this.ensureTimelineHost(doc));
    } else if (this.mainModule === 'profile') {
      main.appendChild(this.ensureProfileHost(doc));
    } else {
    main.appendChild(this.renderToolbar(doc, built, today));
    const reminders = this.renderReminders(doc);
    if (reminders) main.appendChild(reminders);
    if (this.idlePrompt) main.appendChild(this.renderIdlePrompt(doc));
    if (this.loadError) {
      main.appendChild(createEl(doc, 'div', { cls: 'pfc-notice', text: this.loadError }));
    }
    if (this.finishDayOpen) {
      main.appendChild(this.renderDailySummaryPage(doc, today));
    } else {
      if (this.searchOpen || searching) {
        main.appendChild(this.renderSearchBar(doc, built));
      }
      if (this.viewPanelOpen && this.filter.scope !== 'planned' && this.filter.scope !== 'schedule') {
        main.appendChild(this.renderViewPanel(doc));
      }
      if (this.selectedIds.size > 1) {
        main.appendChild(this.renderBulkBar(doc));
      }
      const fullView =
        !searching && ['planned', 'schedule', 'board'].includes(this.filter.scope);
      const list = createEl(doc, 'div', {
        cls: `pfc-list${fullView ? ' pfc-list--full' : ''}`,
        attrs: { role: 'list', 'data-scope': this.filter.scope, 'data-view-key': viewKey },
      });
      this.renderList(list, doc, built);
      main.appendChild(list);
      if (this.filter.scope === 'today' && !searching) {
        main.appendChild(this.renderFinishDayBar(doc));
      } else if (this.filter.scope === 'project' && this.filter.project && !searching) {
        const projectName = this.filter.project;
        const stats = projectCompletionStats(this.tasks, projectName);
        const entity = (this.settings().projectEntities ?? []).find((e) => e.name === projectName);
        const alreadyClosed = entity?.archived === true || entity?.done === true;
        if (!alreadyClosed && stats.total > 0 && stats.open === 0 && stats.openSubtasks === 0) {
          main.appendChild(this.renderFinishProjectBar(doc, projectName));
        }
      }
      if (this.addBarOpen) {
        const bar = this.renderAddBar(doc);
        this.addBarEl = bar;
        main.appendChild(bar);
      }
    }
    }
    shell.appendChild(main);
    root.appendChild(shell);

    if (this.drawerId) {
      const task = this.findTask(this.drawerId);
      if (task) root.appendChild(this.renderDrawer(doc, task));
      else this.drawerId = null;
    }
    if (this.confirmDelete) root.appendChild(this.renderConfirm(doc));
        if (this.recentlyDeletedOpen) root.appendChild(this.renderRecentlyDeletedDialog(doc));
    if (this.projectCompletePrompt) root.appendChild(this.renderProjectCompletePrompt(doc, this.projectCompletePrompt));
    if (this.projectCelebration) root.appendChild(this.renderProjectCelebration(doc, this.projectCelebration));
    if (this.entityDialog) root.appendChild(this.renderEntityDialog(doc, this.entityDialog, this.entityDialogTarget));
    if (this.folderDialog) root.appendChild(this.renderFolderDialog(doc));
    if (this.sectionDialogOpen) root.appendChild(this.renderSectionDialog(doc));
    if (this.contextMenu) {
      const menuTask = this.findTask(this.contextMenu.taskId);
      if (menuTask) {
        const menuEl = this.renderContextMenu(doc, menuTask, this.contextMenu);
        root.appendChild(menuEl);
        this.alignContextMenu(menuEl);
      } else this.contextMenu = null;
    }
    if (this.focusOpen) root.appendChild(this.renderFocusMode(doc));
    if (this.boardMenu) {
      const menuEl = this.renderBoardMenu(doc);
      root.appendChild(menuEl);
      this.alignBoardMenu(menuEl);
    }
    if (this.repeatDialog) root.appendChild(this.renderRepeatDialog(doc));
    if (this.timeDialog) root.appendChild(this.renderTimeDialog(doc));
    if (this.deadlineDialog) root.appendChild(this.renderDeadlineDialog(doc));
    if (this.reminderCenterOpen) root.appendChild(this.renderReminderCenter(doc));
    if (this.notesFullscreen) root.appendChild(this.renderNotesFullscreen(doc));
    if (this.worklogDialog) root.appendChild(this.renderWorklogDialog(doc));
    if (this.boardEditor) root.appendChild(this.renderBoardEditor(doc));
    if (this.tagDialog) root.appendChild(this.renderTagDialog(doc));
    if (this.projectCreateDialog) root.appendChild(this.renderProjectCreateDialog(doc));
    if (this.boardDeleteConfirmId) root.appendChild(this.renderBoardDeleteConfirm(doc));
    if (this.iconPicker) root.appendChild(this.renderIconPicker(doc));
    if (this.drawerTagPicker) {
      if (this.findTask(this.drawerTagPicker.taskId)) root.appendChild(this.renderDrawerTagPicker(doc));
      else this.drawerTagPicker = null;
    }
    if (this.snackbar) root.appendChild(this.renderSnackbar(doc));

    // 每个悬停提示只保留一个来源：统一转成 aria-label（由 Obsidian 显示单个 tooltip），
    // 移除原生 title，并关闭插件自定义的 data-tooltip 伪元素，避免双重/三重弹窗。
    root.querySelectorAll<HTMLElement>('[title], [data-tooltip]').forEach((el) => {
      const tip = el.getAttribute('data-tooltip') || el.getAttribute('title') || '';
      if (tip && !el.getAttribute('aria-label')) el.setAttribute('aria-label', tip);
      el.removeAttribute('title');
    });

    // 重绘后恢复列表/日程滚动位置（同一视图内不跳回顶部）；切换范围或日期时按当前时刻定位
    const nextList = root.querySelector('.pfc-list') as HTMLElement | null;
    if (nextList && prevViewKey === viewKey) nextList.scrollTop = prevListScroll;
    const nextSchedBody = root.querySelector('.pfc-schedule__body') as HTMLElement | null;
    if (nextSchedBody) {
      if (prevViewKey === viewKey) nextSchedBody.scrollTop = prevSchedScroll;
      else nextSchedBody.scrollTop = Number(nextSchedBody.dataset.autoScroll ?? '0') || 0;
    }

    this.syncTimerTicker();
    if (this.focusAfterRender) {
      const selector = this.focusAfterRender;
      this.focusAfterRender = null;
      const target = root.querySelector(selector) as HTMLElement | null;
      if (target && typeof target.focus === 'function') target.focus();
    }
  }

  private scopeTitle(): string {
    if (this.finishDayOpen) return '完成一天';
    switch (this.filter.scope) {
      case 'inbox':
        return '收件箱';
      case 'planned':
        return '规划表';
      case 'all':
        return '全部';
      case 'project':
        return `项目 · ${this.filter.project ?? ''}`;
      case 'schedule':
        return '日程';
      case 'board':
      case 'matrix':
        return this.activeBoard()?.title ?? '视图';
      default:
        return '今天';
    }
  }

  private scopeIconName(): string {
    if (this.finishDayOpen) return 'sun';
    switch (this.filter.scope) {
      case 'inbox':
        return 'inbox';
      case 'planned':
        return 'calendar';
      case 'all':
        return 'list';
      case 'project':
        return 'folder';
      case 'schedule':
        return 'clock';
      case 'board':
      case 'matrix': {
        const board = this.activeBoard();
        return board && getBoardLayout(board) === 'board' ? 'kanban' : 'list';
      }
      default:
        return 'sun';
    }
  }

  private inboxCount(): number {
    return this.tasks.filter((t) => t.parent === null && !t.done && t.project === null).length;
  }

  private currentViewKey(): string {
    if (this.filter.scope === 'project') return `project:${this.filter.project ?? ''}`;
    if (this.filter.scope === 'board') return `board:${this.activeBoard()?.id ?? ''}`;
    if (this.filter.tag) return `tag:${this.filter.tag}`;
    return this.filter.scope;
  }

  private viewPrefs(): ViewPrefs {
    const st = this.settings();
    const map = st.viewPrefsByScope ?? {};
    const key = this.currentViewKey();
    const saved = map[key];
    if (saved) return { ...DEFAULT_VIEW_PREFS, ...saved, filterTags: [...(saved.filterTags ?? [])] };
    // 兼容旧数据：尚未有按视图保存记录时沿用旧全局字段（仅在 map 为空时）
    if (Object.keys(map).length === 0) {
      return {
        sortBy: st.sortBy ?? DEFAULT_VIEW_PREFS.sortBy,
        sortDir: st.sortDir ?? DEFAULT_VIEW_PREFS.sortDir,
        groupBy: st.groupBy ?? DEFAULT_VIEW_PREFS.groupBy,
        filterPriority: st.filterPriority ?? DEFAULT_VIEW_PREFS.filterPriority,
        filterTags: st.filterTags ?? [],
        filterTagMode: st.filterTagMode ?? DEFAULT_VIEW_PREFS.filterTagMode,
        filterDate: st.filterDate ?? DEFAULT_VIEW_PREFS.filterDate,
        filterEstimate: st.filterEstimate ?? DEFAULT_VIEW_PREFS.filterEstimate,
        filterSpent: st.filterSpent ?? DEFAULT_VIEW_PREFS.filterSpent,
        filterOnlyOpen: st.filterOnlyOpen === true,
        hideDone: st.hideDone ?? DEFAULT_VIEW_PREFS.hideDone,
      };
    }
    return { ...DEFAULT_VIEW_PREFS, filterTags: [...DEFAULT_VIEW_PREFS.filterTags] };
  }

  private prefsPatch(prefs: ViewPrefs): Partial<PfcSettings> {
    return {
      sortBy: prefs.sortBy,
      sortDir: prefs.sortDir,
      groupBy: prefs.groupBy,
      filterPriority: prefs.filterPriority,
      filterTags: [...prefs.filterTags],
      filterTagMode: prefs.filterTagMode,
      filterDate: prefs.filterDate,
      filterEstimate: prefs.filterEstimate,
      filterSpent: prefs.filterSpent,
      filterOnlyOpen: prefs.filterOnlyOpen,
      hideDone: prefs.hideDone,
      viewPrefsByScope: {
        ...(this.settings().viewPrefsByScope ?? {}),
        [this.currentViewKey()]: { ...prefs, filterTags: [...prefs.filterTags] },
      },
    };
  }

  private projectNames(): string[] {
    const st = this.settings();
    return sidebarProjects(this.tasks, st.projectEntities ?? [], st.projectOrder ?? []);
  }

  private tagNames(): string[] {
    const st = this.settings();
    return sidebarTags(this.tasks, st.tagEntities ?? [], st.tagOrder ?? []);
  }

  private boardCfgs(): BoardCfg[] {
    return this.settings().boardCfgs ?? defaultBoards();
  }

  /** 当前激活视图（scope=board）；ID 失效时回退到第一个视图。 */
  private activeBoard(): BoardCfg | null {
    const boards = this.boardCfgs();
    if (boards.length === 0) return null;
    const found = this.activeBoardId ? boards.find((b) => b.id === this.activeBoardId) : undefined;
    return found ?? boards[0];
  }

  /** 所有已知标签名称（任务中出现的 + 实体定义 + 内置视图标签）；用于看板“缺失标签”与拖拽守卫。 */
  private allTagNames(): string[] {
    const set = new Set<string>();
    for (const t of this.tasks) for (const tag of t.tags) set.add(tag);
    for (const e of this.settings().tagEntities ?? []) set.add(e.name);
    for (const d of DEFAULT_VIEW_TAGS) set.add(d.name);
    return [...set];
  }

  private existingTagSet(): Set<string> {
    return new Set(this.allTagNames());
  }

  private sectionTitle(sectionId: string | null | undefined): string | null {
    if (!sectionId) return null;
    return (this.settings().sections ?? []).find((s) => s.id === sectionId)?.title ?? null;
  }

  private renderSidebar(doc: Document): HTMLElement {
    const aside = createEl(doc, 'aside', { cls: 'pfc-sidebar', attrs: { 'aria-label': '主导航' } });

    const top = createEl(doc, 'div', { cls: 'pfc-sidebar__top' });
    const collapseBtn = createEl(doc, 'button', {
      cls: 'pfc-icon-btn pfc-sidebar__collapse',
      attrs: {
        type: 'button',
        'data-action': 'toggle-sidebar',
        'data-mode': 'collapse',
        'aria-label': '收起导航',
        title: '收起导航',
      },
    });
    collapseBtn.appendChild(createIcon(doc, 'chevron-left'));
    top.appendChild(collapseBtn);
    aside.appendChild(top);

    const scroll = createEl(doc, 'div', { cls: 'pfc-sidebar__scroll' });
    const nav = createEl(doc, 'nav', { cls: 'pfc-nav', attrs: { role: 'navigation', 'aria-label': '任务范围' } });
    nav.appendChild(this.renderNavItem(doc, { scope: 'today', icon: 'sun', label: '今天' }));
    nav.appendChild(
      this.renderNavItem(doc, { scope: 'inbox', icon: 'inbox', label: '收件箱', count: this.inboxCount() }),
    );
    nav.appendChild(this.renderNavItem(doc, { scope: 'planned', icon: 'calendar', label: '规划表' }));
    nav.appendChild(this.renderNavItem(doc, { scope: 'schedule', icon: 'clock', label: '日程' }));
    const timelineBtn = createEl(doc, 'button', {
      cls: `pfc-nav-item pfc-timeline-entry${this.mainModule === 'timeline' ? ' is-active' : ''}`,
      attrs: {
        type: 'button',
        'data-action': 'open-timeline',
        'aria-label': '行程时间轴',
        'aria-selected': this.mainModule === 'timeline' ? 'true' : 'false',
        title: '行程时间轴（在当前标签页主界面打开）',
      },
    });
    timelineBtn.appendChild(createIcon(doc, 'activity'));
    timelineBtn.appendChild(createEl(doc, 'span', { cls: 'pfc-nav-item__label', text: '行程时间轴' }));
    if (this.agentPendingCount > 0) {
      timelineBtn.appendChild(createEl(doc, 'span', {
        cls: 'pfc-nav-item__count pfc-timeline-entry__agent-count',
        text: String(this.agentPendingCount),
        attrs: {
          'data-role': 'timeline-agent-badge',
          'aria-label': `${this.agentPendingCount} 条待确认 Agent 建议`,
          title: `${this.agentPendingCount} 条待确认 Agent 建议`,
        },
      }));
    }
    nav.appendChild(timelineBtn);
    scroll.appendChild(nav);

    const views = this.renderSidebarSection(doc, 'views', '视图', [
      { action: 'open-create-board', title: '创建视图', icon: 'plus', label: '创建视图' },
    ]);
    const activeBoard = this.activeBoard();
    // 「全部」视图固定放在视图列表第一位（艾森豪威尔矩阵等看板视图在其后）
    views.body.appendChild(
      this.renderNavItem(doc, {
        scope: 'all',
        icon: 'list',
        label: '全部',
        count: this.tasks.filter((t) => !t.done).length,
      }),
    );
    for (const board of this.boardCfgs()) {
      const active = this.mainModule === 'tasks' && this.filter.scope === 'board' && activeBoard?.id === board.id;
      const row = createEl(doc, 'div', {
        cls: `pfc-view-row${active ? ' is-active' : ''}`,
        attrs: { 'data-view-row': board.id },
      });
      const btn = createEl(doc, 'button', {
        cls: `pfc-nav-item pfc-view-row__nav${active ? ' is-active' : ''}`,
        attrs: {
          type: 'button',
          'data-action': 'select-board',
          'data-board-id': board.id,
          'aria-selected': active ? 'true' : 'false',
          title: board.title,
        },
      });
      btn.appendChild(
        createIcon(doc, getBoardLayout(board) === 'board' ? 'kanban' : 'list'),
      );
      btn.appendChild(createEl(doc, 'span', { cls: 'pfc-nav-item__label', text: board.title }));
      row.appendChild(btn);
      const more = createEl(doc, 'button', {
        cls: 'pfc-icon-btn pfc-sidebar__mini-btn pfc-view-row__menu',
        attrs: {
          type: 'button',
          'data-action': 'open-board-menu',
          'data-board-id': board.id,
          'aria-label': `${board.title} 的更多操作`,
          title: '编辑 / 复制 / 删除视图',
        },
      });
      more.appendChild(createIcon(doc, 'more-horizontal', 'pfc-icon pfc-icon--sm'));
      row.appendChild(more);
      views.body.appendChild(row);
    }
    scroll.appendChild(views.section);

    const st = this.settings();
    const projects = this.projectNames();
    const projectSection = this.renderSidebarSection(doc, 'projects', '项目', [
      {
        action: 'open-create-folder',
        title: '新建项目文件夹',
        icon: 'folder-plus',
        label: '新建项目文件夹',
      },
      {
        action: 'open-create-project',
        title: '新建项目',
        icon: 'plus',
        label: '新建项目',
      },
    ]);
    const projectEntities = st.projectEntities ?? [];
    const folders = st.projectFolders ?? [];
    const folderMap = new Map(folders.map((f) => [f.id, f]));
    const entityByName = new Map(projectEntities.map((e) => [e.name, e]));
    const projectsByFolder = new Map<string, string[]>();
    for (const project of projects) {
      const rawFolder = entityByName.get(project)?.folderId;
      const folderId = rawFolder && folderMap.has(rawFolder) ? rawFolder : '';
      const bucket = projectsByFolder.get(folderId) ?? [];
      bucket.push(project);
      projectsByFolder.set(folderId, bucket);
    }
    const makeProjectButton = (project: string): HTMLElement => {
      const active = this.mainModule === 'tasks' && this.filter.scope === 'project' && this.filter.project === project;
      const projectEntity = entityByName.get(project);
      const pStatus = projectStatus(projectEntity);
      const count = this.tasks.filter((t) => !t.done && t.project === project).length;
      const pIcon = projectIcon(project, projectEntities);
      const titleParts = [project, PROJECT_STATUS_LABELS[pStatus]];
      if (projectEntity?.startDate) titleParts.push(`开始 ${projectEntity.startDate}`);
      if (projectEntity?.dueDate) titleParts.push(`截止 ${projectEntity.dueDate}`);
      if (projectEntity?.tags?.length) {
        titleParts.push(`标签 ${projectEntity.tags.map((tag) => `#${tag}`).join(' ')}`);
      }
      return this.wrapSidebarEntityRow(
        doc,
        'project',
        project,
        this.renderSidebarListButton(doc, {
          icon: pIcon && isLucideIconName(pIcon) ? pIcon : 'folder',
          iconEmoji: pIcon && !isLucideIconName(pIcon) ? pIcon : null,
          label: project,
          active,
          count,
          hue: projectColor(project, projectEntities),
          badge:
            pStatus === 'paused'
              ? { text: '暂停', title: '项目已暂停', cls: 'pfc-sidebar__item-badge--paused' }
              : undefined,
          attrs: {
            'data-action': 'select-project',
            'data-project': project,
            'data-project-status': pStatus,
            ...(projectEntity?.dueDate ? { 'data-project-due': projectEntity.dueDate } : {}),
            'aria-current': active ? 'true' : 'false',
            title: titleParts.join(' · '),
          },
        }),
      );
    };
    const childFoldersOf = (parentId: string): ProjectFolder[] =>
      folders.filter((f) => (f.parentId ?? '') === parentId);
    const renderFolder = (folder: ProjectFolder, depth: number): HTMLElement => {
      const collapsed = this.collapsedFolders.has(folder.id);
      const folderProjects = projectsByFolder.get(folder.id) ?? [];
      const wrap = createEl(doc, 'div', {
        cls: `pfc-sidebar-folder${collapsed ? ' is-collapsed' : ''}`,
        attrs: { 'data-folder-id': folder.id, 'data-depth': String(depth) },
      });
      const head = createEl(doc, 'div', { cls: 'pfc-sidebar-folder__head' });
      const toggle = createEl(doc, 'button', {
        cls: 'pfc-sidebar-folder__toggle',
        attrs: {
          type: 'button',
          'data-action': 'toggle-sidebar-folder',
          'data-folder-id': folder.id,
          'aria-expanded': collapsed ? 'false' : 'true',
          'aria-label': `${folder.title} 文件夹`,
          title: folder.title,
        },
      });
      toggle.appendChild(createIcon(doc, collapsed ? 'chevron-right' : 'chevron-down', 'pfc-icon pfc-icon--sm'));
      toggle.appendChild(createIcon(doc, 'folder', 'pfc-icon pfc-icon--sm'));
      toggle.appendChild(createEl(doc, 'span', { cls: 'pfc-sidebar-folder__title', text: folder.title }));
      if (folderProjects.length > 0) {
        toggle.appendChild(createEl(doc, 'span', { cls: 'pfc-sidebar-folder__count', text: String(folderProjects.length) }));
      }
      head.appendChild(toggle);
      const editBtn = createEl(doc, 'button', {
        cls: 'pfc-icon-btn pfc-sidebar__mini-btn',
        attrs: {
          type: 'button',
          'data-action': 'open-edit-folder',
          'data-folder-id': folder.id,
          'aria-label': `编辑文件夹 ${folder.title}`,
          title: '编辑文件夹',
        },
      });
      editBtn.appendChild(createIcon(doc, 'pencil', 'pfc-icon pfc-icon--sm'));
      head.appendChild(editBtn);
      wrap.appendChild(head);
      if (!collapsed) {
        const children = createEl(doc, 'div', {
          cls: 'pfc-sidebar-folder__children',
          attrs: { 'data-parent-folder': folder.id },
        });
        for (const child of childFoldersOf(folder.id)) children.appendChild(renderFolder(child, depth + 1));
        for (const project of folderProjects) children.appendChild(makeProjectButton(project));
        if (children.childElementCount === 0) {
          children.appendChild(createEl(doc, 'div', { cls: 'pfc-sidebar-folder__empty', text: '空文件夹' }));
        }
        wrap.appendChild(children);
      }
      return wrap;
    };
    for (const folder of folders.filter((f) => !f.parentId || !folderMap.has(f.parentId))) {
      projectSection.body.appendChild(renderFolder(folder, 0));
    }
    for (const project of projectsByFolder.get('') ?? []) {
      projectSection.body.appendChild(makeProjectButton(project));
    }
    // 已完成 / 已归档项目：默认折叠分组，可点选查看或一键“重新打开”（回到活动项目）
    const archivedEntities: ProjectEntity[] = (st.projectEntities ?? [])
      .filter((e) => e.archived === true || e.done === true)
      .sort((a, b) => a.name.localeCompare(b.name));
    if (archivedEntities.length > 0) {
      const archivedCollapsed = this.isSidebarSectionCollapsed('projects-archived');
      const wrap = createEl(doc, 'div', {
        cls: `pfc-sidebar__archived${archivedCollapsed ? ' is-collapsed' : ''}`,
        attrs: { 'data-role': 'archived-projects' },
      });
      const toggle = createEl(doc, 'button', {
        cls: 'pfc-sidebar__archived-toggle',
        attrs: {
          type: 'button',
          'data-action': 'toggle-sidebar-section',
          'data-section': 'projects-archived',
          'aria-expanded': archivedCollapsed ? 'false' : 'true',
        },
      });
      toggle.appendChild(
        createIcon(doc, archivedCollapsed ? 'chevron-right' : 'chevron-down', 'pfc-icon pfc-icon--sm'),
      );
      toggle.appendChild(
        createEl(doc, 'span', { cls: 'pfc-sidebar__archived-label', text: `已归档 (${archivedEntities.length})` }),
      );
      wrap.appendChild(toggle);
      const list = createEl(doc, 'div', { cls: 'pfc-sidebar__archived-list' });
      for (const entity of archivedEntities) {
        const active = this.mainModule === 'tasks' && this.filter.scope === 'project' && this.filter.project === entity.name;
        const done = entity.done === true;
        const count = this.tasks.filter((t) => !t.done && t.project === entity.name).length;
        const row = createEl(doc, 'div', {
          cls: `pfc-sidebar__archived-row${active ? ' is-active' : ''}`,
          attrs: { 'data-archived-project': entity.name },
        });
        const btn = createEl(doc, 'button', {
          cls: 'pfc-nav-item pfc-sidebar__archived-item',
          attrs: {
            type: 'button',
            'data-action': 'select-archived-project',
            'data-project': entity.name,
            'aria-current': active ? 'true' : 'false',
            title: done ? `${entity.name}（已完成）` : `${entity.name}（已归档）`,
          },
        });
        const pIcon = entity.icon && entity.icon.trim() ? entity.icon.trim() : '';
        if (pIcon) appendEntityIcon(doc, btn, pIcon, 'pfc-icon pfc-icon--sm');
        else btn.appendChild(createIcon(doc, done ? 'check-circle-2' : 'archive', 'pfc-icon pfc-icon--sm'));
        btn.appendChild(createEl(doc, 'span', { cls: 'pfc-nav-item__label', text: entity.name }));
        if (done) btn.appendChild(createEl(doc, 'span', { cls: 'pfc-chart-badge--sm', text: '已完成' }));
        if (count > 0) btn.appendChild(createEl(doc, 'span', { cls: 'pfc-nav-item__count', text: String(count) }));
        row.appendChild(btn);
        row.appendChild(
          createEl(doc, 'button', {
            cls: 'pfc-icon-btn pfc-sidebar__mini-btn pfc-sidebar__reopen-btn',
            attrs: {
              type: 'button',
              'data-action': 'reopen-project',
              'data-project': entity.name,
              'aria-label': `重新打开项目 ${entity.name}`,
              title: '重新打开项目',
            },
          }),
        );
        const reopenBtn = row.lastElementChild as HTMLElement;
        reopenBtn.appendChild(createIcon(doc, 'rotate-ccw', 'pfc-icon pfc-icon--sm'));
        list.appendChild(row);
      }
      wrap.appendChild(list);
      projectSection.body.appendChild(wrap);
    }
    scroll.appendChild(projectSection.section);

    const tags = this.tagNames();
    const tagEntities = st.tagEntities ?? [];
    const tagSection = this.renderSidebarSection(doc, 'tags', '标签', [
      {
        action: 'open-create-tag',
        title: '创建新标签',
        icon: 'plus',
        label: '创建标签',
      },
    ]);
    const defaultOrder = new Map(DEFAULT_TAG_DEFINITIONS.map((d, idx) => [d.name, idx]));
    const sortTagNames = (names: string[]): string[] =>
      [...names].sort((a, b) => {
        const ao = defaultOrder.get(a);
        const bo = defaultOrder.get(b);
        if (ao !== undefined && bo !== undefined) return ao - bo;
        if (ao !== undefined) return -1;
        if (bo !== undefined) return 1;
        return a.localeCompare(b);
      });
    const tagGroups: { key: TagCategory | 'other'; id: string; label: string }[] = [
      { key: 'domain', id: 'tagcat-domain', label: TAG_CATEGORY_LABELS.domain },
      { key: 'attribute', id: 'tagcat-attribute', label: TAG_CATEGORY_LABELS.attribute },
      { key: 'topic', id: 'tagcat-topic', label: TAG_CATEGORY_LABELS.topic },
      { key: 'other', id: 'tagcat-other', label: '其他标签' },
    ];
    for (const group of tagGroups) {
      const names = sortTagNames(
        tags.filter((tag) => {
          const category = tagEntities.find((e) => e.name === tag)?.category;
          return group.key === 'other' ? !category : category === group.key;
        }),
      );
      if (names.length === 0) continue;
      const collapsed = this.isSidebarSectionCollapsed(group.id);
      const wrap = createEl(doc, 'div', {
        cls: `pfc-tag-group${collapsed ? ' is-collapsed' : ''}`,
        attrs: { 'data-tag-group': group.key },
      });
      const toggle = createEl(doc, 'button', {
        cls: 'pfc-tag-group__toggle',
        attrs: {
          type: 'button',
          'data-action': 'toggle-sidebar-section',
          'data-section': group.id,
          'aria-expanded': collapsed ? 'false' : 'true',
          'aria-label': group.label,
        },
      });
      toggle.appendChild(
        createIcon(doc, collapsed ? 'chevron-right' : 'chevron-down', 'pfc-icon pfc-icon--sm'),
      );
      toggle.appendChild(createEl(doc, 'span', { cls: 'pfc-tag-group__label', text: group.label }));
      toggle.appendChild(createEl(doc, 'span', { cls: 'pfc-tag-group__count', text: String(names.length) }));
      wrap.appendChild(toggle);
      const body = createEl(doc, 'div', { cls: 'pfc-tag-group__body' });
      for (const tag of names) {
        const active = false;
        const count = this.tasks.filter((t) => !t.done && t.tags.includes(tag)).length;
        const iconEmoji = tagIcon(tag, tagEntities);
        body.appendChild(
          this.wrapSidebarEntityRow(
            doc,
            'tag',
            tag,
            this.renderSidebarListButton(doc, {
              icon: 'tag',
              iconEmoji,
              label: `#${tag}`,
              active,
              count,
              hue: tagColor(tag, tagEntities),
              attrs: {
                'data-action': 'select-tag',
                'data-tag': tag,
                'data-tag-category': group.key,
                'aria-pressed': active ? 'true' : 'false',
              },
            }),
          ),
        );
      }
      wrap.appendChild(body);
      tagSection.body.appendChild(wrap);
    }
    scroll.appendChild(tagSection.section);

    aside.appendChild(scroll);

    const deviceBox = createEl(doc, 'div', { cls: 'pfc-sidebar__devices', attrs: { 'data-role': 'device-status' } });
    aside.appendChild(deviceBox);
    this.renderDeviceStatus(deviceBox);
    const footer = createEl(doc, 'div', { cls: 'pfc-sidebar__footer' });
    footer.appendChild(this.renderSidebarFooterItem(doc, 'search', '搜索', 'open-search'));
    footer.appendChild(this.renderSidebarFooterItem(doc, 'trash-2', '回收站', 'open-recently-deleted'));
    const profileBtn = this.renderSidebarFooterItem(doc, 'user-round', '关于我', 'open-profile');
    if (this.mainModule === 'profile') {
      profileBtn.classList.add('is-active');
      profileBtn.setAttribute('aria-pressed', 'true');
    }
    profileBtn.setAttribute('title', '关于我 · AI 对你的认识（PFC/user）');
    profileBtn.setAttribute('aria-label', '关于我 · AI 对你的认识');
    footer.appendChild(profileBtn);
    footer.appendChild(this.renderSidebarFooterItem(doc, 'settings', '设置', 'open-plugin-settings'));
    aside.appendChild(footer);
    const currentWidth = clampSidebarWidth(this.settings().sidebarWidth ?? SIDEBAR_WIDTH_DEFAULT);
    aside.appendChild(
      createEl(doc, 'div', {
        cls: 'pfc-sidebar__resizer',
        attrs: {
          role: 'separator',
          'aria-orientation': 'vertical',
          'aria-label': '调整导航栏宽度（拖拽；双击重置）',
          'aria-valuemin': String(SIDEBAR_WIDTH_MIN),
          'aria-valuemax': String(SIDEBAR_WIDTH_MAX),
          'aria-valuenow': String(currentWidth),
          'data-role': 'sidebar-resizer',
          tabindex: '0',
          title: '拖拽调整导航栏宽度（双击重置默认宽度）',
        },
      }),
    );
    return aside;
  }

  private renderNavItem(
    doc: Document,
    opts: { scope: ViewScope; icon: string; label: string; count?: number },
  ): HTMLElement {
    const active = this.mainModule === 'tasks' && this.filter.scope === opts.scope;
    const btn = createEl(doc, 'button', {
      cls: `pfc-nav-item${active ? ' is-active' : ''}`,
      attrs: {
        type: 'button',
        'data-action': 'set-scope',
        'data-scope': opts.scope,
        'aria-selected': active ? 'true' : 'false',
      },
    });
    btn.appendChild(createIcon(doc, opts.icon));
    btn.appendChild(createEl(doc, 'span', { cls: 'pfc-nav-item__label', text: opts.label }));
    if (opts.count !== undefined && opts.count > 0) {
      btn.appendChild(createEl(doc, 'span', { cls: 'pfc-nav-item__count', text: String(opts.count) }));
    }
    return btn;
  }

  
  private startDeviceStatusLoop(): void {
    if (this.deviceStatusTimer) clearInterval(this.deviceStatusTimer);
    void this.refreshDeviceStatus(true);
    this.deviceStatusTimer = setInterval(() => {
      void this.refreshDeviceStatus();
    }, 20000);
  }

  private startAgentBadgeLoop(): void {
    if (this.agentBadgeTimer) clearInterval(this.agentBadgeTimer);
    void this.refreshAgentPendingBadge();
    this.agentBadgeTimer = setInterval(() => {
      void this.refreshAgentPendingBadge();
    }, 60000);
  }

  /** 侧栏「行程时间轴」入口的待确认 Agent 提案徽标（无配置/失败时保留旧值或清零，不打扰用户）。 */
  private async refreshAgentPendingBadge(): Promise<void> {
    if (this.agentBadgeBusy) return;
    const settings = this.settings();
    if (!settings.hubUrl || !settings.hubToken) {
      this.setAgentPendingCount(0);
      return;
    }
    this.agentBadgeBusy = true;
    try {
      const inbox = await fetchAgentProposals(settings.hubUrl, settings.hubToken);
      if (!this.rootEl) return;
      this.setAgentPendingCount(inbox.proposals.filter((p) => !isAgentProposalExpired(p)).length);
    } catch {
      // 网络/令牌问题不打断任务界面；保留上一次成功的徽标数字，下个周期再试
    } finally {
      this.agentBadgeBusy = false;
    }
  }

  private setAgentPendingCount(count: number): void {
    const next = Math.max(0, Math.round(Number.isFinite(count) ? count : 0)); this.agentPendingCount = next;
    const rootEl = this.rootEl; if (!rootEl) return;
    const title = `${next} 条待确认 Agent 建议`;
    const defs: [HTMLElement | null, string, string][] = [
      [rootEl.querySelector('[data-action="open-timeline"]'), 'pfc-nav-item__count pfc-timeline-entry__agent-count', 'timeline-agent-badge'],
      [rootEl.querySelector('[data-role="open-agent-panel-btn"]'), 'pfc-icon-btn__badge', 'agent-toolbar-badge'],
    ];
    for (const [btn, cls, role] of defs) {
      if (!btn) continue;
      const existing = btn.querySelector<HTMLElement>(`[data-role="${role}"]`);
      if (next <= 0) { existing?.remove(); continue; }
      if (existing) { existing.textContent = String(next); existing.title = title; existing.setAttribute('aria-label', title); continue; }
      btn.appendChild(createEl(btn.ownerDocument, 'span', {
        cls, text: String(next), attrs: { 'data-role': role, 'aria-label': title, title },
      }));
    }
  }

  private async refreshDeviceStatus(force = false): Promise<void> {
    if (this.deviceStatusBusy) return;
    const now = Date.now();
    if (!force && now - this.deviceStatusLastFetch < 12000) return;
    this.deviceStatusBusy = true;
    this.deviceStatusLastFetch = now;
    const settings = this.settings();
    if (!settings.hubUrl || !settings.hubToken) {
      this.deviceStatusSlots = summarizeDeviceStatus(null, 'plugin', { unconfigured: true });
      this.deviceStatusBusy = false;
      this.renderDeviceStatus();
      return;
    }
    try {
      const data: HubStatusResponse = await requestHubStatus(settings.hubUrl, settings.hubToken);
      this.deviceStatusSlots = summarizeDeviceStatus(data, 'plugin');
    } catch {
      this.deviceStatusSlots = summarizeDeviceStatus(null, 'plugin', { failed: true });
    } finally {
      this.deviceStatusBusy = false;
      this.renderDeviceStatus();
    }
  }

  private renderDeviceStatus(target?: HTMLElement | null): void {
    const box = target ?? this.rootEl?.querySelector<HTMLElement>('[data-role="device-status"]') ?? null;
    if (!box) return;
    const doc = box.ownerDocument;
    box.replaceChildren();
    const head = createEl(doc, 'div', { cls: 'pfc-device-status__head' });
    head.appendChild(createEl(doc, 'span', { cls: 'pfc-device-status__title', text: '设备在线' }));
    const refresh = createEl(doc, 'button', {
      cls: 'pfc-icon-btn pfc-device-status__refresh',
      attrs: { type: 'button', 'aria-label': '刷新设备在线状态', title: '刷新设备在线状态' },
    });
    refresh.appendChild(createIcon(doc, 'refresh-cw', 'pfc-icon pfc-icon--sm'));
    refresh.addEventListener('click', (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      void this.refreshDeviceStatus(true);
    });
    head.appendChild(refresh);
    box.appendChild(head);
    for (const slot of this.deviceStatusSlots) {
      const row = createEl(doc, 'div', {
        cls: `pfc-device-status__row is-${slot.activity}`,
        attrs: { 'data-device': slot.key, title: `${slot.label}：${slot.stateText} · ${slot.detail}` },
      });
      row.appendChild(createEl(doc, 'span', { cls: 'pfc-device-status__dot' }));
      row.appendChild(createEl(doc, 'span', { cls: 'pfc-device-status__label', text: slot.label }));
      row.appendChild(createEl(doc, 'span', { cls: 'pfc-device-status__state', text: slot.stateText }));
      box.appendChild(row);
    }
    const settings = this.settings();
    const unconfigured = !settings.hubUrl || !settings.hubToken;
    if (unconfigured) {
      const cta = createEl(doc, 'button', {
        cls: 'pfc-device-status__cta',
        text: '连接 Hub',
        attrs: {
          type: 'button',
          'data-action': 'open-plugin-settings',
          title: '打开设置，填写 Hub 地址与 Token，并生成配对码',
        },
      });
      box.appendChild(cta);
      const hint = createEl(doc, 'div', {
        cls: 'pfc-device-status__hint',
        text: '只用本地待办可忽略；连接后可同步电脑、手机与时间轴',
      });
      box.appendChild(hint);
    }
  }

  private renderSidebarSection(
    doc: Document,
    id: string,
    label: string,
    actions: { action: string; title: string; icon: string; label: string; attrs?: Record<string, string> }[] = [],
  ): { section: HTMLElement; body: HTMLElement } {
    const collapsed = this.isSidebarSectionCollapsed(id);
    const section = createEl(doc, 'section', {
      cls: `pfc-sidebar__section${collapsed ? ' is-collapsed' : ''}`,
      attrs: { 'data-sidebar-section': id },
    });
    const header = createEl(doc, 'div', { cls: 'pfc-sidebar__section-header' });
    const toggle = createEl(doc, 'button', {
      cls: 'pfc-sidebar__section-toggle',
      attrs: {
        type: 'button',
        'data-action': 'toggle-sidebar-section',
        'data-section': id,
        'aria-expanded': collapsed ? 'false' : 'true',
        'aria-label': label,
      },
    });
    toggle.appendChild(
      createIcon(doc, collapsed ? 'chevron-right' : 'chevron-down', 'pfc-icon pfc-icon--sm pfc-sidebar__chevron'),
    );
    toggle.appendChild(createEl(doc, 'span', { cls: 'pfc-sidebar__section-title', text: label }));
    header.appendChild(toggle);
    const actionsEl = createEl(doc, 'div', { cls: 'pfc-sidebar__section-actions' });
    for (const a of actions) {
      const attrs: Record<string, string> = {
        type: 'button',
        'data-action': a.action,
        'aria-label': a.label,
        title: a.title,
        ...(a.attrs ?? {}),
      };
      if (a.action === 'open-soon') attrs['data-soon-title'] = a.title;
      const btn = createEl(doc, 'button', { cls: 'pfc-icon-btn pfc-sidebar__mini-btn', attrs });
      btn.appendChild(createIcon(doc, a.icon, 'pfc-icon pfc-icon--sm'));
      actionsEl.appendChild(btn);
    }
    header.appendChild(actionsEl);
    section.appendChild(header);
    const body = createEl(doc, 'div', { cls: 'pfc-sidebar__section-body' });
    section.appendChild(body);
    return { section, body };
  }

  private renderSidebarListButton(
    doc: Document,
    opts: {
      icon: string;
      iconEmoji?: string | null;
      label: string;
      active: boolean;
      attrs: Record<string, string>;
      hue?: EntityColor;
      count?: number;
      badge?: { text: string; title: string; cls?: string };
    },
  ): HTMLElement {
    const btn = createEl(doc, 'button', {
      cls: `pfc-nav-item pfc-sidebar__list-item${opts.active ? ' is-active' : ''}${opts.hue ? ` pfc-hue-${opts.hue}` : ''}`,
      attrs: { type: 'button', ...opts.attrs },
    });
    if (opts.iconEmoji) {
      if (isLucideIconName(opts.iconEmoji)) {
        btn.appendChild(createIcon(doc, opts.iconEmoji, 'pfc-icon pfc-icon--sm'));
      } else {
        btn.appendChild(
          createEl(doc, 'span', {
            cls: 'pfc-nav-item__emoji',
            text: opts.iconEmoji,
            attrs: { 'aria-hidden': 'true' },
          }),
        );
      }
    } else {
      btn.appendChild(createIcon(doc, opts.icon, 'pfc-icon pfc-icon--sm'));
    }
    btn.appendChild(createEl(doc, 'span', { cls: 'pfc-nav-item__label', text: opts.label }));
    if (opts.badge) {
      btn.appendChild(
        createEl(doc, 'span', {
          cls: `pfc-sidebar__item-badge${opts.badge.cls ? ` ${opts.badge.cls}` : ''}`,
          text: opts.badge.text,
          attrs: { title: opts.badge.title },
        }),
      );
    }
    if (opts.count !== undefined && opts.count > 0) {
      btn.appendChild(
        createEl(doc, 'span', { cls: 'pfc-nav-item__count', text: String(opts.count) }),
      );
    }
    return btn;
  }

  /** V010-46：侧栏项目/标签行右侧悬浮编辑按钮（不占用行内宽度，鼠标悬停/键盘聚焦时显示）。 */
  private wrapSidebarEntityRow(
    doc: Document,
    kind: EntityKind,
    name: string,
    navButton: HTMLElement,
  ): HTMLElement {
    const row = createEl(doc, 'div', {
      cls: 'pfc-sidebar__entity-row',
      attrs: {
        'data-sidebar-entity-kind': kind,
        'data-sidebar-entity-name': name,
        draggable: 'true',
        'aria-grabbed': 'false',
      },
    });
    row.appendChild(navButton);
    row.addEventListener('dragstart', (ev) => {
      ev.stopPropagation();
      this.sidebarEntityDrag = { kind, name };
      row.classList.add('is-dragging');
      row.setAttribute('aria-grabbed', 'true');
      try {
        ev.dataTransfer?.setData('text/plain', `pfc-entity:${kind}:${name}`);
        if (ev.dataTransfer) ev.dataTransfer.effectAllowed = 'move';
      } catch {
        // 忽略只读 DataTransfer
      }
    });
    row.addEventListener('dragend', () => {
      this.sidebarEntityDrag = null;
      row.classList.remove('is-dragging');
      row.setAttribute('aria-grabbed', 'false');
      this.clearSidebarEntityDropMarks();
    });
    row.addEventListener('dragover', (ev) => {
      const drag = this.sidebarEntityDrag;
      if (!drag || drag.kind !== kind) return;
      ev.preventDefault();
      ev.stopPropagation();
      try {
        if (ev.dataTransfer) ev.dataTransfer.dropEffect = 'move';
      } catch {
        // ignore
      }
      this.clearSidebarEntityDropMarks();
      if (drag.name !== name) {
        const before = this.isPointerBeforeEntityRow(row, ev);
        row.classList.add(before ? 'is-drop-before' : 'is-drop-after');
      }
    });
    row.addEventListener('drop', (ev) => {
      const drag = this.sidebarEntityDrag;
      if (!drag || drag.kind !== kind) return;
      ev.preventDefault();
      ev.stopPropagation();
      const before = this.isPointerBeforeEntityRow(row, ev);
      this.clearSidebarEntityDropMarks();
      this.sidebarEntityDrag = null;
      if (drag.name !== name) void this.reorderSidebarEntity(kind, drag.name, name, before);
    });
    const editBtn = createEl(doc, 'button', {
      cls: 'pfc-icon-btn pfc-sidebar__mini-btn pfc-sidebar__entity-edit',
      attrs: {
        type: 'button',
        'data-action': 'open-edit-entity',
        'data-kind': kind,
        'data-name': name,
        'aria-label': `编辑${kind === 'project' ? '项目' : '标签'} ${kind === 'project' ? name : `#${name}`}`,
        title: kind === 'project' ? '编辑项目' : '编辑标签',
      },
    });
    editBtn.appendChild(createIcon(doc, 'pencil', 'pfc-icon pfc-icon--sm'));
    row.appendChild(editBtn);
    return row;
  }

  private clearSidebarEntityDropMarks(): void {
    const root = this.rootEl;
    if (!root) return;
    for (const el of Array.from(
      root.querySelectorAll('.pfc-sidebar__entity-row.is-drop-before, .pfc-sidebar__entity-row.is-drop-after'),
    )) {
      el.classList.remove('is-drop-before', 'is-drop-after');
    }
  }

  private isPointerBeforeEntityRow(row: HTMLElement, ev: Event): boolean {
    const rect = row.getBoundingClientRect();
    if (!rect || rect.height <= 0) return true;
    const y = typeof (ev as DragEvent).clientY === 'number' ? (ev as DragEvent).clientY : rect.top;
    return y < rect.top + rect.height / 2;
  }

  /** V010-49：拖拽重排侧栏项目/标签；项目拖到目标项目时同时归入目标所在文件夹，标签拖到目标标签时同时归入目标类型分组。 */
  private async reorderSidebarEntity(
    kind: EntityKind,
    source: string,
    target: string,
    before: boolean,
  ): Promise<void> {
    const st = this.settings();
    const current = kind === 'project' ? this.projectNames() : this.tagNames();
    if (source === target || !current.includes(source) || !current.includes(target)) return;
    const savedOrder = (kind === 'project' ? st.projectOrder : st.tagOrder) ?? [];
    const order: string[] = [];
    for (const n of savedOrder) if (current.includes(n) && !order.includes(n)) order.push(n);
    for (const n of current) if (!order.includes(n)) order.push(n);
    const from = order.indexOf(source);
    if (from < 0) return;
    order.splice(from, 1);
    let to = order.indexOf(target);
    if (to < 0) return;
    if (!before) to += 1;
    order.splice(to, 0, source);

    if (kind === 'project') {
      const entities = (st.projectEntities ?? []).map((e) => ({ ...e }));
      const targetFolder = entities.find((e) => e.name === target)?.folderId ?? null;
      const src = entities.find((e) => e.name === source);
      if (src) {
        if (targetFolder) src.folderId = targetFolder;
        else delete src.folderId;
      } else if (targetFolder) {
        entities.push({ name: source, color: 'blue', archived: false, status: 'active', folderId: targetFolder });
      }
      await this.saveSettings({ projectEntities: entities, projectOrder: order }, `已移动项目「${source}」`);
      return;
    }

    const entities = (st.tagEntities ?? []).map((e) => ({ ...e }));
    const targetCategory = normalizeTagCategory(entities.find((e) => e.name === target)?.category);
    const src = entities.find((e) => e.name === source);
    if (src) {
      if (targetCategory) src.category = targetCategory;
      else delete src.category;
    } else if (targetCategory) {
      entities.push({ name: source, color: 'gray', category: targetCategory });
    }
    await this.saveSettings({ tagEntities: entities, tagOrder: order }, `已移动标签 #${source}`);
  }

  private renderSidebarFooterItem(
    doc: Document,
    icon: string,
    label: string,
    action: string,
    soonTitle?: string,
  ): HTMLElement {
    const attrs: Record<string, string> = {
      type: 'button',
      'data-action': action,
      'aria-label': soonTitle ?? label,
      title: soonTitle ?? label,
    };
    if (soonTitle) attrs['data-soon-title'] = soonTitle;
    const btn = createEl(doc, 'button', { cls: 'pfc-nav-item pfc-sidebar__footer-item', attrs });
    btn.appendChild(createIcon(doc, icon));
    btn.appendChild(createEl(doc, 'span', { cls: 'pfc-nav-item__label', text: label }));
    return btn;
  }

  private renderToolbar(doc: Document, built: BuiltView, today: string): HTMLElement {
    const bar = createEl(doc, 'header', { cls: 'pfc-toolbar' });

    const menuBtn = createEl(doc, 'button', {
      cls: 'pfc-icon-btn pfc-header__menu',
      attrs: {
        type: 'button',
        'data-action': 'toggle-sidebar',
        'data-mode': 'mobile',
        'aria-label': '打开导航',
        title: '导航',
      },
    });
    menuBtn.appendChild(createIcon(doc, 'menu'));
    bar.appendChild(menuBtn);

    bar.appendChild(createIcon(doc, this.scopeIconName(), 'pfc-icon pfc-toolbar__icon'));

    const searching = this.searchQuery.trim() !== '';
    const titleWrap = createEl(doc, 'div', { cls: 'pfc-toolbar__title' });
    titleWrap.appendChild(
      createEl(doc, 'h1', {
        cls: 'pfc-toolbar__heading',
        text: searching ? '搜索' : this.scopeTitle(),
      }),
    );
    const subtitle = searching
      ? `匹配 ${built.activeCount + built.doneCount} 条 · 未完成 ${built.activeCount} · 已完成 ${built.doneCount}`
      : this.filter.scope === 'today'
        ? formatDateWithWeekday(today)
        : `未完成 ${built.activeCount} · 已完成 ${built.doneCount}`;
    titleWrap.appendChild(createEl(doc, 'span', { cls: 'pfc-toolbar__sub', text: subtitle }));
    if (this.filter.tag) {
      titleWrap.appendChild(
        createEl(doc, 'span', { cls: 'pfc-toolbar__tag-filter', text: `#${this.filter.tag}` }),
      );
    }
    bar.appendChild(titleWrap);

    const actions = createEl(doc, 'div', { cls: 'pfc-toolbar__actions' });
    const addBtn = createEl(doc, 'button', {
      cls: 'pfc-icon-btn pfc-icon-btn--primary pfc-header__add',
      attrs: {
        type: 'button',
        'data-action': 'open-add',
        'data-tooltip': '添加新任务',
        'aria-label': '添加任务',
        title: '添加新任务',
      },
    });
    addBtn.appendChild(createIcon(doc, 'plus'));
    actions.appendChild(addBtn);

    const realActions: { icon: string; action: string; label: string; tooltip: string }[] = [
      { icon: 'target', action: 'open-focus', label: '专注模式', tooltip: '专注模式（任务计时）' },
      { icon: 'clock', action: 'toggle-timer-selected', label: '时间追踪', tooltip: '开始/暂停选中任务计时' },
      { icon: 'bell', action: 'open-reminders', label: '提醒中心', tooltip: '提醒中心（截止 / 计划提醒）' },
    ];
    for (const ra of realActions) {
      const btn = createEl(doc, 'button', {
        cls: 'pfc-icon-btn pfc-header__action pfc-header__real',
        attrs: {
          type: 'button',
          'data-action': ra.action,
          'data-tooltip': ra.tooltip,
          'aria-label': ra.label,
          title: ra.tooltip,
        },
      });
      btn.appendChild(createIcon(doc, ra.icon));
      if (ra.action === 'open-reminders') {
        const nowMs = Date.now();
        const dueCount = this.tasks.filter((t) => {
          if (t.done || !t.remindAt) return false;
          const at = new Date(t.remindAt).getTime();
          return Number.isFinite(at) && at <= nowMs;
        }).length;
        btn.setAttribute('data-role', 'open-reminders-btn');
        if (dueCount > 0) {
          btn.appendChild(createEl(doc, 'span', {
            cls: 'pfc-icon-btn__badge',
            text: String(dueCount),
            attrs: { 'data-role': 'reminder-badge' },
          }));
        }
      }
      actions.appendChild(btn);
    }
    const running = this.runningTimerInfo();
    if (running) {
      const chip = createEl(doc, 'button', {
        cls: 'pfc-timer-indicator',
        attrs: {
          type: 'button',
          'data-action': 'toggle-timer-selected',
          'data-role': 'timer-indicator',
          title: '计时中（点击暂停）',
          'aria-label': '计时中，点击暂停',
        },
      });
      chip.appendChild(createIcon(doc, 'timer', 'pfc-icon pfc-icon--sm'));
      chip.appendChild(createEl(doc, 'span', { cls: 'pfc-timer-indicator__label', text: running.task.title }));
      chip.appendChild(
        createEl(doc, 'span', {
          cls: 'pfc-timer-indicator__time',
          text: formatElapsedMs(running.elapsedMs),
        }),
      );
      actions.appendChild(chip);
    }
    if (this.filter.scope === 'board' && this.activeBoard()) {
      const board = this.activeBoard() as BoardCfg;
      const isBoard = getBoardLayout(board) === 'board';
      const layoutBtn = createEl(doc, 'button', {
        cls: 'pfc-icon-btn pfc-icon-btn--board-action',
        attrs: {
          type: 'button',
          'data-action': 'toggle-board-layout',
          'data-tooltip': isBoard ? '以列表显示' : '以看板显示',
          'aria-label': isBoard ? '以列表显示' : '以看板显示',
          title: isBoard ? '以列表显示' : '以看板显示',
        },
      });
      layoutBtn.appendChild(createIcon(doc, isBoard ? 'list' : 'kanban'));
      actions.appendChild(layoutBtn);
      const editBtn = createEl(doc, 'button', {
        cls: 'pfc-icon-btn pfc-icon-btn--board-action',
        attrs: {
          type: 'button',
          'data-action': 'edit-active-board',
          'data-tooltip': '编辑视图规则',
          'aria-label': '编辑视图规则',
          title: '编辑视图规则',
        },
      });
      editBtn.appendChild(createIcon(doc, 'pencil'));
      actions.appendChild(editBtn);
    }
    if (this.filter.scope === 'today') {
      const attrs = { type: 'button', 'data-action': 'open-agent-panel', 'data-role': 'open-agent-panel-btn', 'data-tooltip': 'Agent 建议', 'aria-label': 'Agent 建议', title: 'Agent 建议' };
      const agentBtn = createEl(doc, 'button', { cls: 'pfc-icon-btn pfc-header__util', attrs });
      agentBtn.appendChild(createIcon(doc, 'sparkles'));
      if (this.agentPendingCount > 0) {
        const title = `${this.agentPendingCount} 条待确认 Agent 建议`;
        agentBtn.appendChild(createEl(doc, 'span', { cls: 'pfc-icon-btn__badge', text: String(this.agentPendingCount), attrs: { 'data-role': 'agent-toolbar-badge', 'aria-label': title, title } }));
      }
      actions.appendChild(agentBtn);
    }
    const hideViewOptions = this.filter.scope === 'planned' || this.filter.scope === 'schedule';
    // V010-58：撤销入口从顶栏移除；规划表/日程为专属视图，不显示列表视图选项
    const utility: { icon: string; action: string; label: string; tooltip: string }[] = hideViewOptions
      ? []
      : [{ icon: 'list-filter', action: 'toggle-view-panel', label: '视图选项', tooltip: '排序 / 分组方式 / 筛选方式 / 重置全部' }];
    for (const u of utility) {
      const btn = createEl(doc, 'button', {
        cls: 'pfc-icon-btn pfc-header__util',
        attrs: {
          type: 'button',
          'data-action': u.action,
          'data-tooltip': u.tooltip,
          'aria-label': u.label,
          title: u.tooltip,
        },
      });
      btn.appendChild(createIcon(doc, u.icon));
      actions.appendChild(btn);
    }
    bar.appendChild(actions);
    return bar;
  }

  private renderChip(doc: Document, label: string, cls: string, chip: string, tag?: string, iconName?: string): HTMLElement {
    const span = createEl(doc, 'span', { cls: `pfc-chip ${cls}`.trim() });
    if (iconName) span.appendChild(createIcon(doc, iconName, 'pfc-chip__ico pfc-icon pfc-icon--xs'));
    span.appendChild(createEl(doc, 'span', { cls: 'pfc-chip__text', text: label }));
    const clearAttrs: Record<string, string> = {
      type: 'button',
      'data-action': 'clear-chip',
      'data-chip': chip,
      'aria-label': `清除${label}`,
    };
    if (tag !== undefined) clearAttrs['data-tag'] = tag;
    span.appendChild(createEl(doc, 'button', { cls: 'pfc-chip__clear', text: '×', attrs: clearAttrs }));
    return span;
  }

  private addBarTargetPanel(): { board: BoardCfg; panel: BoardPanelCfg } | null {
    if (this.filter.scope !== 'board') return null;
    const board = this.activeBoard();
    if (!board) return null;
    const explicit = this.addBoardPanelId
      ? board.panels.find((p) => p.id === this.addBoardPanelId)
      : undefined;
    if (explicit) return { board, panel: explicit };
    const knownTags = this.existingTagSet();
    const firstUsable = board.panels.find((p) => !isPanelAddUnreachable(p, knownTags));
    if (firstUsable) return { board, panel: firstUsable };
    return board.panels[0] ? { board, panel: board.panels[0] } : null;
  }

  private addBarChipNode(
    doc: Document,
    key: 'project' | 'scheduled' | 'due' | 'priority' | 'estimate' | 'repeat',
    label: string,
    cls: string,
  ): HTMLElement {
    return this.renderChip(doc, label, cls, key);
  }

  /**
   * Add Task bar（对齐 SP add-task-bar）：顶部居中浮层卡片 + 背景遮罩；
   * 输入框下方是一排动作按钮（项目 / 安排 / 截止日期 / 标签 / 优先级 / 估时 / 重复），
   * 已设值显示为带图标的值与独立 × 清除；底部为添加到顶部/底部切换。
   */
  private renderAddBar(doc: Document): HTMLElement {
    const bar = createEl(doc, 'section', {
      cls: 'pfc-add-bar',
      attrs: { 'data-role': 'add-bar', 'aria-label': '添加任务' },
    });
    bar.appendChild(
      createEl(doc, 'div', {
        cls: 'pfc-add-bar__backdrop',
        attrs: { 'data-action': 'close-add', 'aria-hidden': 'true' },
      }),
    );
    const card = createEl(doc, 'div', { cls: 'pfc-add-bar__card' });

    const row = createEl(doc, 'div', { cls: 'pfc-add-bar__row' });
    const input = createEl(doc, 'input', {
      cls: 'pfc-add-bar__input',
      attrs: {
        type: 'text',
        'data-role': 'add-input',
        placeholder: '添加任务…  明天下午3点 写报告 #tag +项目 ~30m !high every friday',
        'aria-label': '任务标题',
        autocomplete: 'off',
      },
    });
    (input as HTMLInputElement).value = this.addBarText;
    row.appendChild(input);
    const submit = createEl(doc, 'button', {
      cls: 'pfc-icon-btn pfc-add-bar__submit',
      attrs: { type: 'button', 'data-action': 'submit-add', 'aria-label': '添加任务', title: '添加（Enter）' },
    });
    submit.appendChild(createIcon(doc, 'corner-down-left'));
    row.appendChild(submit);
    const closeBtn = createEl(doc, 'button', {
      cls: 'pfc-icon-btn pfc-add-bar__close',
      attrs: { type: 'button', 'data-action': 'close-add', 'aria-label': '关闭添加栏', title: '关闭（Esc）' },
    });
    closeBtn.appendChild(createIcon(doc, 'x'));
    row.appendChild(closeBtn);
    card.appendChild(row);

    // 实时短语法解析预览（可点击移除）+ mention 自动补全提示
    const preview = createEl(doc, 'div', {
      cls: 'pfc-add-bar__preview',
      attrs: { 'data-role': 'add-parse-preview' },
    });
    this.fillAddParsePreview(doc, preview);
    card.appendChild(preview);

    const target = this.addBarTargetPanel();
    const hintLine = createEl(doc, 'div', { cls: 'pfc-add-bar__subline' });
    hintLine.appendChild(
      createEl(doc, 'span', {
        cls: 'pfc-add-bar__shortcuts',
        text: '短语法：明天 / 下周三 / 明天下午3点 / #标签 @today @HH:mm !日期 ~30m +项目 !high remind 10m @daily every friday',
      }),
    );
    if (target) {
      hintLine.appendChild(
        createEl(doc, 'span', {
          cls: 'pfc-add-bar__target',
          text: `添加到「${target.panel.title}」`,
        }),
      );
    } else if (this.filter.scope === 'board') {
      hintLine.appendChild(createEl(doc, 'span', { cls: 'pfc-add-bar__target', text: '此视图已隐藏' }));
    }
    card.appendChild(hintLine);

    const props = createEl(doc, 'div', { cls: 'pfc-add-bar__props pfc-add-bar__actions' });
    const actionWrap = (
      prop: PropKey,
      icon: string,
      hasValue: boolean,
      label: string,
      extra?: HTMLElement[],
    ): HTMLElement => {
      const wrap = createEl(doc, 'div', {
        cls: `pfc-add-action${hasValue ? ' has-value' : ''}${this.addPanel === prop ? ' is-open' : ''}`,
        attrs: { 'data-add-action': prop },
      });
      const btn = createEl(doc, 'button', {
        cls: `pfc-prop-btn pfc-add-action__btn${hasValue ? ' has-value' : ''}${this.addPanel === prop ? ' is-active' : ''}`,
        attrs: {
          type: 'button',
          'data-action': 'toggle-panel',
          'data-prop': prop,
          'aria-expanded': this.addPanel === prop ? 'true' : 'false',
          'aria-label': label,
        },
      });
      btn.appendChild(createIcon(doc, icon, 'pfc-icon pfc-icon--sm'));
      btn.appendChild(createEl(doc, 'span', { cls: 'pfc-add-action__label', text: label }));
      wrap.appendChild(btn);
      if (extra) for (const extraEl of extra) wrap.appendChild(extraEl);
      return wrap;
    };

    const chips = this.addChips;
    const chipFor = (chipKey: 'project' | 'scheduled' | 'due' | 'priority' | 'estimate' | 'repeat'): HTMLElement | null => {
      if (chipKey === 'project' && chips.project) {
        return this.renderChip(doc, `项目: ${chips.project}`, 'pfc-chip--project', 'project');
      }
      if (chipKey === 'scheduled' && chips.scheduled) {
        return this.renderChip(doc, chips.scheduled, 'pfc-chip--scheduled', 'scheduled', undefined, 'calendar-clock');
      }
      if (chipKey === 'due' && chips.due) {
        return this.renderChip(doc, chips.due, 'pfc-chip--due', 'due', undefined, 'calendar-check');
      }
      if (chipKey === 'priority' && chips.priority) {
        return this.renderChip(
          doc,
          `优先级: ${PRIORITY_LABELS[chips.priority]}`,
          `pfc-chip--priority-${PRIORITY_CLASS[chips.priority]}`,
          'priority',
        );
      }
      if (chipKey === 'estimate' && chips.timeEstimate !== null) {
        return this.renderChip(doc, formatMinutes(chips.timeEstimate), 'pfc-chip--estimate', 'estimate', undefined, 'timer');
      }
      if (chipKey === 'repeat' && chips.repeat) {
        return this.renderChip(doc, REPEAT_LABELS[chips.repeat], 'pfc-chip--repeat', 'repeat', undefined, 'repeat');
      }
      return null;
    };

    for (const prop of PROP_KEYS) {
      const chipKey = prop === 'tags' ? null : (prop as 'project' | 'scheduled' | 'due' | 'priority' | 'estimate' | 'repeat');
      const iconMap: Record<PropKey, string> = {
        project: 'folder',
        scheduled: 'calendar',
        due: 'flag',
        tags: 'tag',
        priority: 'flag',
        estimate: 'hourglass',
        repeat: 'repeat',
      };
      const labelMap: Record<PropKey, string> = {
        project: '项目',
        scheduled: chips.scheduled ? `安排` : '安排',
        due: chips.due ? '截止日期' : '截止日期',
        tags: '标签',
        priority: '优先级',
        estimate: '估时',
        repeat: '重复',
      };
      if (prop === 'tags') {
        const wrap = actionWrap('tags', 'tag', chips.tags.length > 0, '标签');
        for (const tag of chips.tags) {
          wrap.appendChild(this.renderChip(doc, `#${tag}`, '', 'tags', tag));
        }
        props.appendChild(wrap);
        continue;
      }
      const chip = chipKey ? chipFor(chipKey) : null;
      const wrap = actionWrap(prop, iconMap[prop], chip !== null, labelMap[prop]);
      if (chip) wrap.appendChild(chip);
      props.appendChild(wrap);
    }
    card.appendChild(props);

    if (this.addPanel) {
      const panel = createEl(doc, 'div', {
        cls: 'pfc-popover pfc-add-bar__panel',
        attrs: { 'data-panel': this.addPanel },
      });
      this.renderAddPanel(doc, panel, this.addPanel);
      card.appendChild(panel);
    }
    if (this.addHint) {
      card.appendChild(
        createEl(doc, 'div', {
          cls: 'pfc-add-bar__hint',
          text: this.addHint,
          attrs: { 'data-role': 'add-hint' },
        }),
      );
    }

    const footer = createEl(doc, 'div', { cls: 'pfc-add-bar__footer' });
    footer.appendChild(
      createEl(doc, 'span', { cls: 'pfc-add-bar__position-label', text: '添加到' }),
    );
    const position: Position = this.settings().addToBottom ? 'bottom' : 'top';
    footer.appendChild(
      createEl(doc, 'button', {
        cls: 'pfc-prop-btn pfc-add-bar__position-btn',
        text: position === 'bottom' ? '底部' : '顶部',
        attrs: {
          type: 'button',
          'data-action': 'toggle-position',
          'data-position': position,
          'aria-label': '切换添加到顶部或底部',
          title: '切换将任务添加到列表顶部/底部',
        },
      }),
    );
    footer.appendChild(
      createEl(doc, 'span', { cls: 'pfc-add-bar__position-hint', text: '（点击切换并记住）' }),
    );
    card.appendChild(footer);
    bar.appendChild(card);
    return bar;
  }

  private fillAddParsePreview(doc: Document, container: HTMLElement): void {
    container.replaceChildren();
    const text = this.addBarText.trim();
    if (!text || !this.settings().shortSyntax.enabled) {
      container.classList.remove('has-content');
      return;
    }
    container.classList.add('has-content');
    const today = this.today();
    const parsed = this.parseAddText(text, today);
    const kindMeta: Record<string, { icon: string; cls: string }> = {
      tag: { icon: 'tag', cls: 'pfc-chip--tag' },
      project: { icon: 'folder', cls: 'pfc-chip--project' },
      date: { icon: 'calendar', cls: 'pfc-chip--scheduled' },
      due: { icon: 'flag', cls: 'pfc-chip--due' },
      repeat: { icon: 'repeat', cls: 'pfc-chip--repeat' },
      estimate: { icon: 'hourglass', cls: 'pfc-chip--estimate' },
      priority: { icon: 'flag', cls: 'pfc-chip--priority' },
      remind: { icon: 'bell', cls: 'pfc-chip--remind' },
      time: { icon: 'clock', cls: 'pfc-chip--time' },
    };
    if (parsed.tokens.length === 0) {
      container.appendChild(createEl(doc, 'span', { cls: 'pfc-add-preview__hint', text: '未识别到短语法，将保存为标题' }));
    }
    for (const tok of parsed.tokens) {
      const meta = kindMeta[tok.kind] ?? { icon: 'hash', cls: '' };
      const chip = createEl(doc, 'button', {
        cls: `pfc-chip pfc-add-preview__chip ${meta.cls}`,
        attrs: {
          type: 'button',
          'data-action': 'remove-parse-token',
          'data-raw': tok.raw,
          title: `点击移除：${tok.raw}`,
        },
      });
      chip.appendChild(createIcon(doc, meta.icon, 'pfc-icon pfc-icon--sm'));
      chip.appendChild(createEl(doc, 'span', { text: tok.raw }));
      container.appendChild(chip);
    }
    const existingTags = new Set(this.existingTagSet());
    for (const tag of parsed.tags) {
      if (!existingTags.has(tag)) {
        container.appendChild(
          createEl(doc, 'span', {
            cls: 'pfc-add-preview__newtag',
            text: `＋ 新建标签「#${tag}」`,
          }),
        );
      }
    }
    if (parsed.title) {
      container.appendChild(
        createEl(doc, 'span', { cls: 'pfc-add-preview__title', text: `标题：${parsed.title}` }),
      );
    }
    // mention 自动补全：输入末尾正在打的 @tag / #tag / +项目 / @日期
    if (this.settings().shortSyntax.autoComplete) {
      const words = text.split(/\s+/);
      const last = words[words.length - 1] ?? '';
      let suggestions: string[] = [];
      if (last.startsWith('#')) {
        const q = last.slice(1).toLowerCase();
        suggestions = [...this.existingTagSet()]
          .filter((t) => t.toLowerCase().includes(q) && t.toLowerCase() !== q)
          .slice(0, 6)
          .map((t) => `#${t}`);
      } else if (last.startsWith('+')) {
        const q = last.slice(1).toLowerCase();
        suggestions = [...new Set([...collectProjects(this.tasks), ...(this.settings().projectEntities ?? []).map((p) => p.name)])]
          .filter((p) => p.toLowerCase().includes(q) && p.toLowerCase() !== q)
          .slice(0, 6)
          .map((p) => `+${p}`);
      } else if (last === '@' || last === '@t' || last === '@to') {
        suggestions = ['@today', '@tomorrow'];
      } else if (last === '!' || last === '!h' || last === '!high') {
        suggestions = ['!high', '!medium', '!low', '!today', '!tomorrow'];
      }
      if (suggestions.length > 0) {
        const wrap = createEl(doc, 'div', { cls: 'pfc-add-preview__suggestions' });
        for (const s of suggestions) {
          wrap.appendChild(
            createEl(doc, 'button', {
              cls: 'pfc-add-preview__suggestion',
              text: s,
              attrs: { type: 'button', 'data-action': 'apply-add-suggestion', 'data-token': s },
            }),
          );
        }
        container.appendChild(wrap);
      }
    }
  }

  private renderAddPanel(doc: Document, panel: HTMLElement, prop: PropKey): void {
    const chips = this.addChips;
    if (prop === 'project') {
      const input = createEl(doc, 'input', {
        cls: 'pfc-field__control',
        attrs: {
          type: 'text',
          'data-add-project': 'true',
          placeholder: '输入项目名，回车确认',
          'aria-label': '项目名',
          list: 'pfc-project-options',
        },
      });
      (input as HTMLInputElement).value = chips.project ?? '';
      panel.appendChild(input);
      const datalist = createEl(doc, 'datalist', { attrs: { id: 'pfc-project-options' } });
      for (const project of collectProjects(this.tasks)) {
        datalist.appendChild(createEl(doc, 'option', { attrs: { value: project } }));
      }
      panel.appendChild(datalist);
      const options = createEl(doc, 'div', { cls: 'pfc-popover__options' });
      options.appendChild(
        createEl(doc, 'button', {
          cls: 'pfc-popover__option',
          text: '无项目',
          attrs: { type: 'button', 'data-action': 'pick-project', 'data-value': '' },
        }),
      );
      for (const project of collectProjects(this.tasks)) {
        options.appendChild(
          createEl(doc, 'button', {
            cls: `pfc-popover__option${chips.project === project ? ' is-active' : ''}`,
            text: project,
            attrs: { type: 'button', 'data-action': 'pick-project', 'data-value': project },
          }),
        );
      }
      panel.appendChild(options);
      return;
    }
    if (prop === 'scheduled' || prop === 'due') {
      const input = createEl(doc, 'input', {
        cls: 'pfc-field__control',
        attrs: {
          type: 'date',
          'data-add-date': prop,
          'aria-label': prop === 'scheduled' ? '计划日期' : '截止日期',
        },
      });
      (input as HTMLInputElement).value = chips[prop] ?? '';
      panel.appendChild(input);
      const quick = createEl(doc, 'div', { cls: 'pfc-popover__options' });
      const makeQuick = (value: string, label: string): HTMLElement =>
        createEl(doc, 'button', {
          cls: 'pfc-prop-btn',
          text: label,
          attrs: {
            type: 'button',
            'data-action': 'add-quick-date',
            'data-target': prop,
            'data-value': value,
          },
        });
      quick.appendChild(makeQuick('today', '今天'));
      quick.appendChild(makeQuick('tomorrow', '明天'));
      quick.appendChild(makeQuick('next-week', '下周'));
      quick.appendChild(makeQuick('clear', '清除'));
      panel.appendChild(quick);
      return;
    }
    if (prop === 'tags') {
      const options = createEl(doc, 'div', { cls: 'pfc-popover__options' });
      for (const tag of collectTags(this.tasks)) {
        options.appendChild(
          createEl(doc, 'button', {
            cls: `pfc-popover__option${chips.tags.includes(tag) ? ' is-active' : ''}`,
            text: `#${tag}`,
            attrs: { type: 'button', 'data-action': 'pick-tag', 'data-tag': tag },
          }),
        );
      }
      panel.appendChild(options);
      panel.appendChild(
        createEl(doc, 'input', {
          cls: 'pfc-field__control',
          attrs: {
            type: 'text',
            'data-add-tag-input': 'true',
            placeholder: '输入标签，回车添加',
            'aria-label': '添加标签',
          },
        }),
      );
      return;
    }
    if (prop === 'estimate') {
      const options = createEl(doc, 'div', { cls: 'pfc-popover__options' });
      for (const minutes of ESTIMATE_PRESETS) {
        options.appendChild(
          createEl(doc, 'button', {
            cls: `pfc-popover__option${chips.timeEstimate === minutes ? ' is-active' : ''}`,
            text: formatMinutes(minutes),
            attrs: { type: 'button', 'data-action': 'pick-estimate', 'data-value': String(minutes) },
          }),
        );
      }
      options.appendChild(
        createEl(doc, 'button', {
          cls: `pfc-popover__option${chips.timeEstimate === null ? ' is-active' : ''}`,
          text: '清除估时',
          attrs: { type: 'button', 'data-action': 'pick-estimate', 'data-value': '' },
        }),
      );
      panel.appendChild(options);
      return;
    }
    if (prop === 'repeat') {
      const options = createEl(doc, 'div', { cls: 'pfc-popover__options' });
      for (const rule of REPEAT_RULES) {
        options.appendChild(
          createEl(doc, 'button', {
            cls: `pfc-popover__option${chips.repeat === rule ? ' is-active' : ''}`,
            text: REPEAT_LABELS[rule],
            attrs: { type: 'button', 'data-action': 'pick-repeat', 'data-value': rule },
          }),
        );
      }
      options.appendChild(
        createEl(doc, 'button', {
          cls: `pfc-popover__option${chips.repeat === null ? ' is-active' : ''}`,
          text: '不重复',
          attrs: { type: 'button', 'data-action': 'pick-repeat', 'data-value': '' },
        }),
      );
      panel.appendChild(options);
      return;
    }
    const options = createEl(doc, 'div', { cls: 'pfc-popover__options' });
    const choices: { value: string; label: string }[] = [
      { value: '', label: '无优先级' },
      { value: 'high', label: '高' },
      { value: 'medium', label: '中' },
      { value: 'low', label: '低' },
    ];
    for (const choice of choices) {
      const active = (chips.priority ?? '') === choice.value;
      options.appendChild(
        createEl(doc, 'button', {
          cls: `pfc-popover__option${active ? ' is-active' : ''}`,
          text: choice.label,
          attrs: { type: 'button', 'data-action': 'set-priority', 'data-value': choice.value },
        }),
      );
    }
    panel.appendChild(options);
  }

  // ------------------------------------------------------------------ 扩展面板（搜索 / 视图定制 / 批量 / 回收站 / 实体 / 分组 / 右键菜单）

  private renderReminders(doc: Document): HTMLElement | null {
    const remCfg = this.settings().reminder;
    if (!remCfg.enabled) return null;
    if (remCfg.silentInFocus && this.focusOpen) return null;
    const now = Date.now();
    const due = this.tasks.filter((t) => {
      if (t.done || !t.remindAt) return false;
      if (this.reminderDismissed.has(t.pfcId)) return false;
      const at = new Date(t.remindAt).getTime();
      return Number.isFinite(at) && at <= now;
    });
    const upcoming = this.tasks.filter((t) => {
      if (t.done || !t.remindAt) return false;
      if (this.reminderDismissed.has(t.pfcId) || this.reminderPreviewDismissed.has(t.pfcId)) return false;
      const at = new Date(t.remindAt).getTime();
      return Number.isFinite(at) && at > now && at - now <= Math.max(5, remCfg.countdownBannerSeconds) * 1000;
    });
    if (due.length === 0 && upcoming.length === 0) return null;
    const wrap = createEl(doc, 'div', {
      cls: 'pfc-reminders',
      attrs: { 'data-role': 'reminders', role: 'alert' },
    });
    for (const task of upcoming) {
      const at = new Date(task.remindAt as string).getTime();
      const remainSec = Math.max(1, Math.round((at - now) / 1000));
      const row = createEl(doc, 'div', {
        cls: 'pfc-reminder pfc-reminder--upcoming',
        attrs: { 'data-task-id': task.pfcId, 'data-role': 'reminder-countdown' },
      });
      row.appendChild(createEl(doc, 'span', {
        cls: 'pfc-reminder__text',
        text: `⏳ 即将提醒：${task.title} · ${remainSec}s 后（${formatReminder(task.remindAt as string)}）`,
      }));
      const acts = createEl(doc, 'div', { cls: 'pfc-reminder__actions' });
      acts.appendChild(createEl(doc, 'button', {
        cls: 'pfc-btn pfc-btn--sm',
        text: '关闭',
        attrs: { type: 'button', 'data-action': 'reminder-preview-dismiss', 'data-task-id': task.pfcId },
      }));
      row.appendChild(acts);
      wrap.appendChild(row);
    }
    for (const task of due) {
      const row = createEl(doc, 'div', {
        cls: 'pfc-reminder',
        attrs: { 'data-task-id': task.pfcId },
      });
      row.appendChild(
        createEl(doc, 'span', {
          cls: 'pfc-reminder__text',
          text: `提醒：${task.title} · ${formatReminder(task.remindAt as string)}`,
          attrs: { 'data-action': 'reminder-open', 'data-task-id': task.pfcId, title: '点击打开任务详情' },
        }),
      );
      const acts = createEl(doc, 'div', { cls: 'pfc-reminder__actions' });
      acts.appendChild(
        createEl(doc, 'button', {
          cls: 'pfc-btn pfc-btn--accent',
          text: '完成',
          attrs: { type: 'button', 'data-action': 'reminder-done', 'data-task-id': task.pfcId },
        }),
      );
      acts.appendChild(
        createEl(doc, 'button', {
          cls: 'pfc-btn',
          text: '稍后',
          attrs: { type: 'button', 'data-action': 'reminder-snooze', 'data-task-id': task.pfcId },
        }),
      );
      acts.appendChild(
        createEl(doc, 'button', {
          cls: 'pfc-btn',
          text: '清除提醒',
          attrs: { type: 'button', 'data-action': 'reminder-clear', 'data-task-id': task.pfcId },
        }),
      );
      row.appendChild(acts);
      wrap.appendChild(row);
    }
    return wrap;
  }

  private renderSearchBar(doc: Document, built: BuiltView): HTMLElement {
    const bar = createEl(doc, 'div', {
      cls: 'pfc-search-bar',
      attrs: { 'data-role': 'search-bar' },
    });
    const icon = createIcon(doc, 'search', 'pfc-icon pfc-icon--sm');
    bar.appendChild(icon);
    const input = createEl(doc, 'input', {
      cls: 'pfc-search-bar__input',
      attrs: {
        type: 'search',
        'data-role': 'search-input',
        placeholder: '搜索标题 / 备注 / 项目 / 标签…',
        'aria-label': '搜索任务',
        autocomplete: 'off',
      },
    });
    (input as HTMLInputElement).value = this.searchQuery;
    bar.appendChild(input);
    bar.appendChild(
      createEl(doc, 'span', {
        cls: 'pfc-search-bar__count',
        text: this.searchQuery.trim() ? `${built.activeCount + built.doneCount} 条` : '',
      }),
    );
    bar.appendChild(
      createEl(doc, 'button', {
        cls: 'pfc-icon-btn pfc-search-bar__close',
        attrs: {
          type: 'button',
          'data-action': 'close-search',
          title: '关闭搜索',
          'aria-label': '关闭搜索',
        },
      }),
    );
    bar.lastElementChild?.appendChild(createIcon(doc, 'x', 'pfc-icon pfc-icon--sm'));
    return bar;
  }

  private renderViewPanel(doc: Document): HTMLElement {
    const prefs = this.viewPrefs();
    const panel = createEl(doc, 'div', {
      cls: 'pfc-popover pfc-view-panel',
      attrs: { 'data-role': 'view-panel' },
    });
    const makeSelect = (
      key: ViewSettingKey,
      label: string,
      options: { value: string; label: string }[],
      current: string,
    ): HTMLElement => {
      const row = createEl(doc, 'label', { cls: 'pfc-view-row' });
      row.appendChild(createEl(doc, 'span', { cls: 'pfc-view-row__label', text: label }));
      const select = createEl(doc, 'select', {
        cls: 'pfc-field__control',
        attrs: { 'data-view-setting': key, 'aria-label': label },
      });
      for (const opt of options) {
        select.appendChild(createEl(doc, 'option', { text: opt.label, attrs: { value: opt.value } }));
      }
      (select as HTMLSelectElement).value = current;
      row.appendChild(select);
      return row;
    };
    const makeGroup = (title: string, children: HTMLElement[]): void => {
      const group = createEl(doc, 'div', { cls: 'pfc-view-group' });
      group.appendChild(createEl(doc, 'div', { cls: 'pfc-view-group__title', text: title }));
      for (const child of children) group.appendChild(child);
      panel.appendChild(group);
    };
    const makeCheck = (key: ViewSettingKey, label: string, checked: boolean): HTMLElement => {
      const row = createEl(doc, 'label', { cls: 'pfc-view-row pfc-view-row--check' });
      const input = createEl(doc, 'input', {
        attrs: { type: 'checkbox', 'data-view-setting': key, 'aria-label': label },
      });
      (input as HTMLInputElement).checked = checked;
      row.appendChild(input);
      row.appendChild(createEl(doc, 'span', { cls: 'pfc-view-row__label', text: label }));
      return row;
    };

    panel.appendChild(createEl(doc, 'div', { cls: 'pfc-popover__title', text: '视图选项' }));
    makeGroup('排序', [
      makeSelect(
        'sortBy',
        '排序',
        SORT_BY_OPTIONS.map((v) => ({ value: v, label: SORT_BY_LABELS[v] })),
        prefs.sortBy,
      ),
      makeSelect(
        'sortDir',
        '方向',
        SORT_DIR_OPTIONS.map((v) => ({ value: v, label: v === 'asc' ? '升序' : '降序' })),
        prefs.sortDir,
      ),
    ]);
    makeGroup('分组方式', [
      makeSelect(
        'groupBy',
        '分组方式',
        GROUP_BY_OPTIONS.map((v) => ({ value: v, label: GROUP_BY_LABELS[v] })),
        prefs.groupBy,
      ),
    ]);
    const filterChildren: HTMLElement[] = [
      makeSelect(
        'filterPriority',
        '优先级',
        PRIORITY_FILTER_OPTIONS.map((v) => ({ value: v, label: PRIORITY_FILTER_LABELS[v] })),
        prefs.filterPriority,
      ),
      makeSelect(
        'filterDate',
        '日期',
        FILTER_DATE_OPTIONS.map((v) => ({ value: v, label: FILTER_DATE_LABELS[v] })),
        prefs.filterDate,
      ),
      makeSelect(
        'filterEstimate',
        '预估时长',
        FILTER_TIME_OPTIONS.map((v) => ({ value: v, label: FILTER_TIME_LABELS[v] })),
        prefs.filterEstimate ?? 'all',
      ),
      makeSelect(
        'filterSpent',
        '已用时间',
        FILTER_TIME_OPTIONS.map((v) => ({ value: v, label: FILTER_TIME_LABELS[v] })),
        prefs.filterSpent ?? 'all',
      ),
      makeCheck('filterOnlyOpen', '仅未完成', prefs.filterOnlyOpen),
    ];
    const tagsWrap = createEl(doc, 'div', { cls: 'pfc-view-tags' });
    tagsWrap.appendChild(createEl(doc, 'div', { cls: 'pfc-view-row__label', text: '标签（可多选）' }));
    const tagOptions: { value: string; label: string }[] = [
      ...this.tagNames().map((t) => ({ value: t, label: `#${t}` })),
      { value: NO_TAG_FILTER, label: '无标签' },
    ];
    for (const opt of tagOptions) {
      const active = prefs.filterTags.includes(opt.value);
      tagsWrap.appendChild(
        createEl(doc, 'button', {
          cls: `pfc-chip pfc-chip--toggle${active ? ' is-active' : ''}`,
          text: opt.label,
          attrs: {
            type: 'button',
            'data-action': 'toggle-filter-tag',
            'data-tag': opt.value,
            'aria-pressed': active ? 'true' : 'false',
          },
        }),
      );
    }
    // 多选 ≥2 时显示匹配方式切换（对齐 SP tagFilterMode：OR / AND）
    if (prefs.filterTags.length >= 2) {
      const mode = prefs.filterTagMode ?? 'or';
      const modeRow = createEl(doc, 'div', {
        cls: 'pfc-view-tags__mode',
        attrs: { role: 'group', 'aria-label': '多标签匹配方式' },
      });
      modeRow.appendChild(createEl(doc, 'span', { cls: 'pfc-view-tags__mode-label', text: '匹配方式' }));
      for (const value of ['or', 'and'] as FilterTagMode[]) {
        const activeMode = mode === value;
        modeRow.appendChild(
          createEl(doc, 'button', {
            cls: `pfc-chip pfc-chip--toggle${activeMode ? ' is-active' : ''}`,
            text: FILTER_TAG_MODE_LABELS[value],
            attrs: {
              type: 'button',
              'data-action': 'set-tag-filter-mode',
              'data-mode': value,
              'aria-pressed': activeMode ? 'true' : 'false',
            },
          }),
        );
      }
      tagsWrap.appendChild(modeRow);
    }
    filterChildren.push(tagsWrap);
    makeGroup('筛选方式', filterChildren);
    panel.appendChild(makeCheck('hideDone', '隐藏已完成', prefs.hideDone));
    if (this.filter.scope === 'project' && this.filter.project) {
      panel.appendChild(
        createEl(doc, 'button', {
          cls: 'pfc-btn pfc-popover__wide-btn',
          text: '管理项目分组（Sections）…',
          attrs: { type: 'button', 'data-action': 'open-section-dialog' },
        }),
      );
    }
    panel.appendChild(
      createEl(doc, 'button', {
        cls: 'pfc-btn pfc-popover__wide-btn',
        text: '重置全部',
        attrs: { type: 'button', 'data-action': 'reset-view-prefs' },
      }),
    );
    return panel;
  }

  private renderBulkBar(doc: Document): HTMLElement {
    const count = this.selectedIds.size;
    const bar = createEl(doc, 'div', {
      cls: 'pfc-bulk-bar',
      attrs: { 'data-role': 'bulk-bar', role: 'toolbar', 'aria-label': '批量操作' },
    });
    bar.appendChild(createEl(doc, 'span', { cls: 'pfc-bulk-bar__count', text: `已选 ${count} 项` }));
    const addBtn = (label: string, action: string, value?: string, cls = 'pfc-btn pfc-btn--sm'): void => {
      const attrs: Record<string, string> = { type: 'button', 'data-action': action };
      if (value !== undefined) attrs['data-value'] = value;
      bar.appendChild(createEl(doc, 'button', { cls, text: label, attrs }));
    };
    addBtn('完成', 'bulk-done');
    addBtn('取消完成', 'bulk-undone');
    addBtn('今天', 'bulk-today');
    addBtn('明天', 'bulk-tomorrow');
    addBtn('高', 'bulk-priority', 'high');
    addBtn('中', 'bulk-priority', 'medium');
    addBtn('低', 'bulk-priority', 'low');
    addBtn('清除优先级', 'bulk-priority', 'none');
    addBtn('删除', 'bulk-delete', undefined, 'pfc-btn pfc-btn--sm pfc-btn--danger');
    addBtn('取消选择', 'bulk-clear');
    return bar;
  }

  private renderRecentlyDeletedDialog(doc: Document): HTMLElement {
    const layer = createEl(doc, 'div', {
      cls: 'pfc-modal pfc-recent-dialog',
      attrs: { 'data-role': 'recently-deleted-dialog' },
    });
    layer.appendChild(
      createEl(doc, 'div', {
        cls: 'pfc-modal__backdrop',
        attrs: { 'data-action': 'close-recently-deleted' },
      }),
    );
    const card = createEl(doc, 'div', {
      cls: 'pfc-modal__card pfc-modal__card--wide',
      attrs: { role: 'dialog', 'aria-modal': 'true', 'aria-label': '回收站（最近删除）' },
    });
    card.appendChild(createEl(doc, 'h3', { cls: 'pfc-modal__title', text: '回收站' }));
    card.appendChild(
      createEl(doc, 'p', {
        cls: 'pfc-modal__desc',
        text: `删除的任务会在此设备保留 ${RECENTLY_DELETED_RETENTION_DAYS} 天（最多 20 批），到期自动清除。恢复会按原位置写回任务文件，可撤销。`,
      }),
    );
    const entries = this.services.taskStore.listRecentlyDeleted();
    if (entries.length === 0) {
      card.appendChild(createEl(doc, 'div', { cls: 'pfc-empty pfc-empty--sm', text: '回收站为空（暂无最近删除的任务）' }));
    } else {
      const list = createEl(doc, 'div', { cls: 'pfc-recent-list' });
      for (const entry of entries) {
        const row = createEl(doc, 'div', {
          cls: 'pfc-recent-row',
          attrs: { 'data-entry-id': entry.id },
        });
        const info = createEl(doc, 'div', { cls: 'pfc-recent-row__info' });
        info.appendChild(
          createEl(doc, 'div', {
            cls: 'pfc-recent-row__title',
            text: entry.titles.join('、') || '（无标题）',
          }),
        );
        const extra = entry.taskCount - entry.titles.length;
        info.appendChild(
          createEl(doc, 'div', {
            cls: 'pfc-recent-row__meta',
            text: `删除于 ${formatReminder(entry.deletedAt)}${extra > 0 ? ` · +${extra} 个子任务` : ''}`,
          }),
        );
        row.appendChild(info);
        const restoreBtn = createEl(doc, 'button', {
          cls: 'pfc-btn pfc-btn--accent pfc-recent-row__restore',
          text: '恢复',
          attrs: {
            type: 'button',
            'data-action': 'restore-recent',
            'data-entry-id': entry.id,
            'aria-label': `恢复「${entry.titles[0] ?? '任务'}」`,
            title: '恢复',
          },
        });
        restoreBtn.prepend(createIcon(doc, 'rotate-ccw'));
        row.appendChild(restoreBtn);
        list.appendChild(row);
      }
      card.appendChild(list);
    }
    const actions = createEl(doc, 'div', { cls: 'pfc-modal__actions pfc-recent-dialog__actions' });
    if (entries.length > 0) {
      actions.appendChild(
        createEl(doc, 'button', {
          cls: `pfc-btn pfc-recent-dialog__empty${this.trashConfirmEmpty ? ' pfc-btn--danger' : ''}`,
          text: this.trashConfirmEmpty ? '确认清空（不可恢复）' : '清空',
          attrs: { type: 'button', 'data-action': this.trashConfirmEmpty ? 'empty-recent-confirm' : 'empty-recent' },
        }),
      );
    }
    actions.appendChild(
      createEl(doc, 'button', {
        cls: 'pfc-btn pfc-recent-dialog__close',
        text: '关闭',
        attrs: { type: 'button', 'data-action': 'close-recently-deleted' },
      }),
    );
    card.appendChild(actions);
    layer.appendChild(card);
    return layer;
  }

  private entityNames(kind: EntityKind): string[] {
    return kind === 'project' ? this.projectNames() : this.tagNames();
  }

  /** 完成项目确认弹窗（对齐 SP dialog-complete-resolve-tasks）：有未完成任务时询问如何处理。 */
  private renderProjectCompletePrompt(
    doc: Document,
    prompt: { name: string; open: number; openIds: string[] },
  ): HTMLElement {
    const layer = createEl(doc, 'div', {
      cls: 'pfc-modal pfc-project-complete-prompt',
      attrs: { 'data-role': 'project-complete-prompt' },
    });
    layer.appendChild(
      createEl(doc, 'div', { cls: 'pfc-modal__backdrop', attrs: { 'data-action': 'close-project-prompt' } }),
    );
    const card = createEl(doc, 'div', {
      cls: 'pfc-modal__card',
      attrs: { role: 'dialog', 'aria-modal': 'true', 'aria-label': '完成项目' },
    });
    card.appendChild(createEl(doc, 'h3', { cls: 'pfc-modal__title', text: '完成项目' }));
    card.appendChild(
      createEl(doc, 'p', {
        cls: 'pfc-modal__desc',
        text: `「${prompt.name}」还有 ${prompt.open} 个未完成任务。完成项目前要如何处理它们？`,
      }),
    );
    const actions = createEl(doc, 'div', { cls: 'pfc-modal__actions pfc-project-complete-prompt__actions' });
    actions.appendChild(
      createEl(doc, 'button', {
        cls: 'pfc-btn',
        text: '取消',
        attrs: { type: 'button', 'data-action': 'close-project-prompt' },
      }),
    );
    actions.appendChild(
      createEl(doc, 'button', {
        cls: 'pfc-btn',
        text: '移动到收件箱',
        attrs: { type: 'button', 'data-action': 'project-complete-move-inbox' },
      }),
    );
    actions.appendChild(
      createEl(doc, 'button', {
        cls: 'pfc-btn pfc-btn--accent',
        text: '一并标记完成',
        attrs: { type: 'button', 'data-action': 'project-complete-mark-done' },
      }),
    );
    card.appendChild(actions);
    layer.appendChild(card);
    return layer;
  }

  /** 项目完成庆祝弹窗（对齐 SP dialog-project-complete：奖杯 + 统计 + 继续）。 */
  private renderProjectCelebration(
    doc: Document,
    celebration: { name: string; stats: ReturnType<typeof projectCompletionStats>; completedAt: string },
  ): HTMLElement {
    const layer = createEl(doc, 'div', {
      cls: 'pfc-modal pfc-project-celebration',
      attrs: { 'data-role': 'project-celebration' },
    });
    layer.appendChild(
      createEl(doc, 'div', { cls: 'pfc-modal__backdrop', attrs: { 'data-action': 'close-project-celebration' } }),
    );
    const card = createEl(doc, 'div', {
      cls: 'pfc-modal__card pfc-project-celebration__card',
      attrs: { role: 'dialog', 'aria-modal': 'true', 'aria-label': '项目完成' },
    });
    const trophy = createEl(doc, 'div', { cls: 'pfc-project-celebration__trophy' });
    trophy.appendChild(createIcon(doc, 'trophy', 'pfc-icon pfc-icon--trophy'));
    card.appendChild(trophy);
    card.appendChild(createEl(doc, 'h3', { cls: 'pfc-modal__title', text: '太棒了，项目完成！' }));
    card.appendChild(createEl(doc, 'div', { cls: 'pfc-project-celebration__name', text: `「${celebration.name}」` }));
    const stats = celebration.stats;
    const grid = createEl(doc, 'div', { cls: 'pfc-project-celebration__stats' });
    const statItems: { label: string; value: string }[] = [
      { label: '已完成任务', value: `${stats.done}/${stats.total}` },
    ];
    if (stats.timeSpentMinutes > 0) {
      statItems.push({ label: '累计用时', value: formatMinutes(stats.timeSpentMinutes) });
    }
    const completedMs = Date.parse(celebration.completedAt);
    const startedMs = stats.startedAt ? Date.parse(stats.startedAt) : NaN;
    if (Number.isFinite(completedMs) && Number.isFinite(startedMs) && completedMs >= startedMs) {
      const days = Math.max(1, Math.ceil((completedMs - startedMs) / (24 * 60 * 60 * 1000)));
      statItems.push({ label: '历时', value: `${days} 天` });
    }
    const doneDateParts = celebration.completedAt.slice(0, 10).split('-');
    const doneDateLabel =
      doneDateParts.length === 3 && doneDateParts.every((p) => /^\d+$/.test(p))
        ? `${Number(doneDateParts[1])}月${Number(doneDateParts[2])}日`
        : celebration.completedAt.slice(0, 10);
    statItems.push({ label: '完成于', value: doneDateLabel });
    for (const item of statItems) {
      const cell = createEl(doc, 'div', { cls: 'pfc-project-celebration__stat' });
      cell.appendChild(createEl(doc, 'div', { cls: 'pfc-project-celebration__stat-value', text: item.value }));
      cell.appendChild(createEl(doc, 'div', { cls: 'pfc-project-celebration__stat-label', text: item.label }));
      grid.appendChild(cell);
    }
    card.appendChild(grid);
    // V010-51：项目完成回顾与评估（区别于“完成一天”：看成果/目标达成/项目满意度/项目复盘）
    const entity = (this.settings().projectEntities ?? []).find((e) => e.name === celebration.name);
    const review = createEl(doc, 'div', { cls: 'pfc-project-review', attrs: { 'data-role': 'project-review' } });
    review.appendChild(createEl(doc, 'div', { cls: 'pfc-project-review__title', text: '项目回顾与评估' }));
    const makeScoreGroup = (
      label: string,
      hint: string,
      value: number | undefined,
      action: string,
    ): HTMLElement => {
      const group = createEl(doc, 'div', { cls: 'pfc-eval-group pfc-project-review__group' });
      group.appendChild(createEl(doc, 'div', { cls: 'pfc-eval-group__label', text: label }));
      const stars = createEl(doc, 'div', {
        cls: 'pfc-eval-stars',
        attrs: { role: 'group', 'aria-label': `${label}（1–5 星）` },
      });
      for (let i = 1; i <= 5; i += 1) {
        const active = (value ?? 0) >= i;
        const btn = createEl(doc, 'button', {
          cls: `pfc-eval-star${active ? ' is-active' : ''}`,
          attrs: {
            type: 'button',
            'data-action': action,
            'data-value': String(i),
            'aria-label': `${i} 星`,
            'aria-pressed': value === i ? 'true' : 'false',
          },
        });
        btn.appendChild(createIcon(doc, 'star', 'pfc-icon pfc-icon--sm'));
        stars.appendChild(btn);
      }
      group.appendChild(stars);
      group.appendChild(createEl(doc, 'div', { cls: 'pfc-eval-group__hint', text: hint }));
      return group;
    };
    const scoreRow = createEl(doc, 'div', { cls: 'pfc-project-review__scores' });
    scoreRow.appendChild(
      makeScoreGroup('目标达成度', '1 = 远未达成，5 = 超额达成', entity?.reviewGoal, 'project-review-goal'),
    );
    scoreRow.appendChild(
      makeScoreGroup('项目满意度', '1 = 很不满意，5 = 非常满意', entity?.reviewSatisfaction, 'project-review-satisfaction'),
    );
    review.appendChild(scoreRow);
    const noteLabel = createEl(doc, 'label', { cls: 'pfc-eval-group pfc-project-review__note' });
    noteLabel.appendChild(createEl(doc, 'span', { cls: 'pfc-eval-group__label', text: '项目复盘' }));
    const noteInput = createEl(doc, 'textarea', {
      cls: 'pfc-field__control pfc-project-review__textarea',
      attrs: {
        rows: '3',
        'data-project-review-note': 'true',
        placeholder: '项目成果、遗留问题、下次可以怎么做得更好…',
        'aria-label': '项目复盘',
      },
    });
    (noteInput as HTMLTextAreaElement).value = entity?.reviewNote ?? '';
    noteLabel.appendChild(noteInput);
    review.appendChild(noteLabel);
    card.appendChild(review);
    card.appendChild(
      createEl(doc, 'p', {
        cls: 'pfc-modal__desc',
        text: '项目已归档，可在侧栏「已归档项目」中重新打开；回顾内容会写入项目 Markdown。',
      }),
    );
    const actions = createEl(doc, 'div', { cls: 'pfc-modal__actions pfc-project-celebration__actions' });
    actions.appendChild(
      createEl(doc, 'button', {
        cls: 'pfc-btn pfc-btn--accent',
        text: '完成回顾',
        attrs: { type: 'button', 'data-action': 'close-project-celebration' },
      }),
    );
    card.appendChild(actions);
    layer.appendChild(card);
    return layer;
  }

  /** V010-51：保存项目完成回顾（目标达成度 / 满意度 / 复盘笔记）。 */
  private async saveProjectReview(
    name: string,
    patch: { reviewGoal?: number | null; reviewSatisfaction?: number | null; reviewNote?: string },
    rerender = true,
  ): Promise<void> {
    const next = applyProjectReview(this.settings().projectEntities ?? [], name, patch);
    try {
      await this.services.preferences.updateSettings({ projectEntities: next });
      if (rerender) this.render();
    } catch (err) {
      this.showError(`保存项目回顾失败：${this.errorMessage(err)}`);
    }
  }

  /** V010-51：关闭项目完成回顾弹窗前兜底保存复盘笔记。 */
  private async closeProjectCelebration(): Promise<void> {
    const celebration = this.projectCelebration;
    if (!celebration) return;
    const dialog = this.rootEl?.querySelector('[data-role="project-celebration"]') as HTMLElement | null;
    const note = dialog?.querySelector('[data-project-review-note]') as HTMLTextAreaElement | null;
    const latest = (this.settings().projectEntities ?? []).find((e) => e.name === celebration.name);
    if (note && note.value.trim() !== (latest?.reviewNote ?? '').trim()) {
      const next = applyProjectReview(this.settings().projectEntities ?? [], celebration.name, {
        reviewNote: note.value,
      });
      try {
        await this.services.preferences.updateSettings({ projectEntities: next });
      } catch (err) {
        this.showError(`保存项目复盘失败：${this.errorMessage(err)}`);
        return;
      }
    }
    this.projectCelebration = null;
    this.render();
  }

private renderEntityDialog(doc: Document, kind: EntityKind, onlyName: string | null = null): HTMLElement {
    const st = this.settings();
    const single = typeof onlyName === 'string' && onlyName.trim() !== '';
    const singleName = single ? (onlyName as string) : '';
    const entities: {
      name: string;
      color: EntityColor;
      icon?: string;
      category?: TagCategory;
      archived?: boolean;
      hidden?: boolean;
      done?: boolean;
      completedAt?: string | null;
      folderId?: string;
      startDate?: string;
      dueDate?: string;
      status?: ProjectStatus;
      tags?: string[];
    }[] = kind === 'project' ? (st.projectEntities ?? []) : (st.tagEntities ?? []);
    const nameSet = new Set<string>(entities.map((e) => e.name));
    for (const n of this.entityNames(kind)) nameSet.add(n);
    const names = single ? [singleName] : [...nameSet];
    const layer = createEl(doc, 'div', {
      cls: 'pfc-modal pfc-entity-dialog',
      attrs: {
        'data-role': 'entity-dialog',
        'data-kind': kind,
        'data-mode': single ? 'single' : 'manage',
      },
    });
    layer.appendChild(
      createEl(doc, 'div', {
        cls: 'pfc-modal__backdrop',
        attrs: { 'data-action': 'close-entity-dialog' },
      }),
    );
    const card = createEl(doc, 'div', {
      cls: `pfc-modal__card pfc-sp-dialog pfc-entity-dialog__card${single ? ' pfc-entity-dialog__card--single' : ''}`,
      attrs: {
        role: 'dialog',
        'aria-modal': 'true',
        'aria-label': single
          ? kind === 'project'
            ? '编辑项目'
            : '编辑标签'
          : kind === 'project'
            ? '管理项目'
            : '管理标签',
      },
    });

    const header = createEl(doc, 'div', { cls: 'pfc-sp-dialog__header' });
    header.appendChild(
      createEl(doc, 'h3', {
        cls: 'pfc-modal__title',
        text: single
          ? kind === 'project'
            ? '编辑项目'
            : '编辑标签'
          : kind === 'project'
            ? '管理项目'
            : '管理标签',
      }),
    );
    const headerActions = createEl(doc, 'div', { cls: 'pfc-sp-dialog__header-actions' });
    if (!single) {
      headerActions.appendChild(
        createEl(doc, 'button', {
          cls: 'pfc-btn pfc-btn--sm pfc-btn--accent',
          text: kind === 'project' ? '+ 新建项目' : '+ 新建标签',
          attrs: {
            type: 'button',
            'data-action': kind === 'project' ? 'open-create-project' : 'open-create-tag',
          },
        }),
      );
    }
    const closeBtn = createEl(doc, 'button', {
      cls: 'pfc-icon-btn',
      attrs: { type: 'button', 'data-action': 'close-entity-dialog', 'aria-label': '关闭', title: '关闭' },
    });
    closeBtn.appendChild(createIcon(doc, 'x'));
    headerActions.appendChild(closeBtn);
    header.appendChild(headerActions);
    card.appendChild(header);

    const list = createEl(doc, 'div', { cls: 'pfc-entity-list' });
    const colorOptions = ENTITY_COLORS.map((c) => ({ value: c, label: ENTITY_COLOR_LABELS[c] }));
    const makeColorSelect = (selected: EntityColor): HTMLSelectElement => {
      const select = createEl(doc, 'select', {
        cls: 'pfc-field__control pfc-entity-color-select',
        attrs: { 'data-entity-color': 'true', 'aria-label': '颜色' },
      });
      for (const opt of colorOptions) {
        select.appendChild(createEl(doc, 'option', { text: opt.label, attrs: { value: opt.value } }));
      }
      select.value = selected;
      return select;
    };
    const makeCategorySelect = (selected: TagCategory | ''): HTMLSelectElement => {
      const select = createEl(doc, 'select', {
        cls: 'pfc-field__control pfc-entity-category-select',
        attrs: { 'data-entity-category': 'true', 'aria-label': '标签类型' },
      });
      select.appendChild(createEl(doc, 'option', { text: '未分类', attrs: { value: '' } }));
      for (const cat of TAG_CATEGORIES) {
        select.appendChild(
          createEl(doc, 'option', { text: TAG_CATEGORY_LABELS[cat], attrs: { value: cat } }),
        );
      }
      select.value = selected;
      return select;
    };
    const iconButton = (
      action: string,
      label: string,
      icon: string,
      cls = 'pfc-icon-btn pfc-entity-row__btn',
      extraAttrs: Record<string, string> = {},
    ): HTMLElement => {
      const btn = createEl(doc, 'button', {
        cls,
        attrs: {
          type: 'button',
          'data-action': action,
          'aria-label': label,
          title: label,
          ...extraAttrs,
        },
      });
      btn.appendChild(createIcon(doc, icon, 'pfc-icon pfc-icon--sm'));
      return btn;
    };

    const tagGroupOrder = ['domain', 'attribute', 'topic', 'none'] as const;
    const tagGroupLabels: Record<(typeof tagGroupOrder)[number], string> = {
      domain: TAG_CATEGORY_LABELS.domain,
      attribute: TAG_CATEGORY_LABELS.attribute,
      topic: TAG_CATEGORY_LABELS.topic,
      none: '其他标签',
    };
    const categoryOf = (name: string): TagCategory | 'none' =>
      entities.find((e) => e.name === name)?.category ?? 'none';
    const orderedNames = single
      ? [singleName]
      : kind === 'tag'
        ? [...names].sort(
            (a, b) => tagGroupOrder.indexOf(categoryOf(a)) - tagGroupOrder.indexOf(categoryOf(b)),
          )
        : names;
    let lastGroup: string | null = null;
    for (const name of orderedNames) {
      const entity = entities.find((e) => e.name === name);
      const color: EntityColor = entity?.color ?? (kind === 'project' ? 'blue' : 'gray');
      if (kind === 'tag' && !single) {
        const groupKey = categoryOf(name) as (typeof tagGroupOrder)[number];
        if (groupKey !== lastGroup) {
          const count = orderedNames.filter((n) => categoryOf(n) === groupKey).length;
          list.appendChild(
            createEl(doc, 'div', {
              cls: 'pfc-entity-group-title',
              text: `${tagGroupLabels[groupKey]} (${count})`,
              attrs: { 'data-entity-group': groupKey },
            }),
          );
          lastGroup = groupKey;
        }
      }
      const row = createEl(doc, 'div', {
        cls: 'pfc-entity-row',
        attrs: { 'data-entity-name': name, 'data-entity-kind': kind },
      });
      const draftKey = `${kind}:${name}`;
      const iconValue =
        draftKey in this.entityIconDrafts ? this.entityIconDrafts[draftKey] : entity?.icon ?? '';
      const dot = createEl(doc, 'span', {
        cls: `pfc-entity-dot pfc-hue-${color}`,
        attrs: { 'aria-hidden': 'true' },
      });
      if (iconValue && isLucideIconName(iconValue)) {
        dot.appendChild(createIcon(doc, iconValue, 'pfc-icon pfc-icon--sm pfc-entity-dot__icon'));
      } else {
        dot.textContent = iconValue || '•';
      }
      row.appendChild(dot);
      const input = createEl(doc, 'input', {
        cls: 'pfc-field__control pfc-entity-row__name',
        attrs: { type: 'text', 'data-entity-input': 'true', 'aria-label': '名称' },
      });
      (input as HTMLInputElement).value = name;
      // 回车提交名称：触发 change → 自动保存（无需保存按钮）
      input.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter') {
          ev.preventDefault();
          (input as HTMLInputElement).blur();
        }
      });
      row.appendChild(input);
      row.appendChild(makeColorSelect(color));
      if (kind === 'project') {
        const folders = st.projectFolders ?? [];
        const folderSelect = createEl(doc, 'select', {
          cls: 'pfc-field__control pfc-entity-folder-select',
          attrs: { 'data-entity-folder': 'true', 'aria-label': '所属文件夹' },
        }) as HTMLSelectElement;
        folderSelect.appendChild(createEl(doc, 'option', { text: '无文件夹', attrs: { value: '' } }));
        for (const opt of this.folderOptions(folders)) {
          folderSelect.appendChild(createEl(doc, 'option', { text: opt.label, attrs: { value: opt.value } }));
        }
        const valid = folders.some((f) => f.id === (entity?.folderId ?? ''));
        folderSelect.value = valid ? entity?.folderId ?? '' : '';
        row.appendChild(folderSelect);
      }
      if (kind === 'tag') {
        row.appendChild(makeCategorySelect(entity?.category ?? ''));
      }
      const actions = createEl(doc, 'div', { cls: 'pfc-entity-row__actions' });
      if (kind === 'project') {
        const status = projectStatus(entity as ProjectEntity | undefined);
        if (status !== 'active') {
          actions.appendChild(
            createEl(doc, 'span', {
              cls: `pfc-entity-status pfc-entity-status--${status}`,
              text: PROJECT_STATUS_LABELS[status],
              attrs: { 'data-entity-status': status },
            }),
          );
        }
      }
      actions.appendChild(
        iconButton(
          'icon-picker-open',
          iconValue ? `更换图标（当前：${iconValue}）` : '设置图标',
          'image',
          'pfc-icon-btn pfc-entity-row__btn pfc-entity-row__btn--icon',
          { 'data-target': 'entity' },
        ),
      );
      // V010-50：单实体编辑弹窗自动保存，不再提供「保存修改」按钮
      if (!single) {
        actions.appendChild(iconButton('entity-save', '保存修改', 'check', 'pfc-icon-btn pfc-entity-row__btn pfc-entity-row__btn--save'));
      }
      if (kind === 'project') {
        const status = projectStatus(entity as ProjectEntity | undefined);
        actions.appendChild(
          iconButton('entity-archive', entity?.archived ? '取消归档' : '归档', entity?.archived ? 'archive-restore' : 'archive'),
        );
        if (status === 'active') {
          actions.appendChild(
            iconButton('entity-complete', '完成项目并归档', 'circle-check'),
          );
        } else {
          actions.appendChild(iconButton('entity-reopen', '重新打开项目', 'rotate-ccw'));
        }
      }
      if (!single) {
        actions.appendChild(
          iconButton('entity-hide', entity?.hidden === true ? '显示' : '隐藏', entity?.hidden === true ? 'eye' : 'eye-off'),
        );
      }
      actions.appendChild(iconButton('entity-delete', '删除', 'trash-2', 'pfc-icon-btn pfc-entity-row__btn pfc-entity-row__btn--danger'));
      row.appendChild(actions);
      if (kind === 'project') {
        const projectEntity = entity as ProjectEntity | undefined;
        const projectAttrs = createEl(doc, 'div', {
          cls: 'pfc-entity-attrs',
          attrs: { 'data-entity-attrs': 'true' },
        });
        const makeAttr = (label: string, control: HTMLElement): HTMLElement => {
          const field = createEl(doc, 'label', { cls: 'pfc-entity-attr' });
          field.appendChild(createEl(doc, 'span', { cls: 'pfc-entity-attr__label', text: label }));
          field.appendChild(control);
          return field;
        };
        const startInput = createEl(doc, 'input', {
          cls: 'pfc-field__control pfc-entity-attr__control',
          attrs: { type: 'date', 'data-entity-start': 'true', 'aria-label': '项目开始日期' },
        }) as HTMLInputElement;
        startInput.value = projectEntity?.startDate ?? '';
        projectAttrs.appendChild(makeAttr('开始时间', startInput));
        const dueInput = createEl(doc, 'input', {
          cls: 'pfc-field__control pfc-entity-attr__control',
          attrs: { type: 'date', 'data-entity-due': 'true', 'aria-label': '项目截止日期' },
        }) as HTMLInputElement;
        dueInput.value = projectEntity?.dueDate ?? '';
        projectAttrs.appendChild(makeAttr('截止时间', dueInput));
        const statusSelect = createEl(doc, 'select', {
          cls: 'pfc-field__control pfc-entity-attr__control',
          attrs: { 'data-entity-status-select': 'true', 'aria-label': '项目状态' },
        }) as HTMLSelectElement;
        for (const projectStatusValue of PROJECT_STATUSES) {
          statusSelect.appendChild(
            createEl(doc, 'option', {
              text: PROJECT_STATUS_LABELS[projectStatusValue],
              attrs: { value: projectStatusValue },
            }),
          );
        }
        statusSelect.value = projectStatus(projectEntity);
        projectAttrs.appendChild(makeAttr('状态', statusSelect));
        const hiddenTags = createEl(doc, 'input', {
          attrs: { type: 'hidden', 'data-entity-tags': 'true' },
        }) as HTMLInputElement;
        hiddenTags.value = (projectEntity?.tags ?? []).join(' ');
        const tagsField = createEl(doc, 'div', {
          cls: 'pfc-entity-attr pfc-entity-attr--tags',
          attrs: { 'data-role': 'entity-tags-field' },
        });
        tagsField.appendChild(createEl(doc, 'span', { cls: 'pfc-entity-attr__label', text: '标签' }));
        tagsField.appendChild(hiddenTags);
        tagsField.appendChild(
          this.renderProjectTagChoices(doc, projectEntity?.tags ?? [], 'entity-tag-toggle'),
        );
        projectAttrs.appendChild(tagsField);
        row.appendChild(projectAttrs);
      }
      list.appendChild(row);
    }
    if (orderedNames.length === 0) {
      list.appendChild(
        createEl(doc, 'p', {
          cls: 'pfc-entity-empty',
          text: kind === 'project' ? '还没有项目，点击右上角新建。' : '还没有标签，点击右上角新建。',
        }),
      );
    }
    card.appendChild(list);
    const actions = createEl(doc, 'div', { cls: 'pfc-sp-dialog__footer' });
    actions.appendChild(
      createEl(doc, 'button', {
        cls: 'pfc-btn',
        text: '关闭',
        attrs: { type: 'button', 'data-action': 'close-entity-dialog' },
      }),
    );
    card.appendChild(actions);
    layer.appendChild(card);
    return layer;
  }

  private currentPickerIcon(): string {
    const picker = this.iconPicker;
    if (!picker) return '';
    if (picker.target === 'project-create') return this.projectCreateDialog?.icon ?? '';
    if (picker.target === 'tag-dialog') return this.tagDialog?.icon ?? '';
    const key = `${picker.kind}:${picker.entityName ?? ''}`;
    if (key in this.entityIconDrafts) return this.entityIconDrafts[key];
    const st = this.settings();
    const list: { name: string; icon?: string }[] =
      picker.kind === 'project' ? st.projectEntities ?? [] : st.tagEntities ?? [];
    return list.find((e) => e.name === picker.entityName)?.icon ?? '';
  }

  private renderIconPicker(doc: Document): HTMLElement {
    const picker = this.iconPicker as NonNullable<PfcTodoView['iconPicker']>;
    const layer = createEl(doc, 'div', {
      cls: 'pfc-modal pfc-icon-picker',
      attrs: { 'data-role': 'icon-picker' },
    });
    layer.appendChild(
      createEl(doc, 'div', { cls: 'pfc-modal__backdrop', attrs: { 'data-action': 'icon-picker-close' } }),
    );
    const card = createEl(doc, 'div', {
      cls: 'pfc-modal__card pfc-sp-dialog pfc-icon-picker__card',
      attrs: { role: 'dialog', 'aria-modal': 'true', 'aria-label': '选择图标' },
    });
    const header = createEl(doc, 'div', { cls: 'pfc-sp-dialog__header' });
    header.appendChild(createEl(doc, 'h3', { cls: 'pfc-modal__title', text: '选择图标' }));
    const closeBtn = createEl(doc, 'button', {
      cls: 'pfc-icon-btn',
      attrs: { type: 'button', 'data-action': 'icon-picker-close', 'aria-label': '关闭', title: '关闭' },
    });
    closeBtn.appendChild(createIcon(doc, 'x'));
    header.appendChild(closeBtn);
    card.appendChild(header);

    const searchWrap = createEl(doc, 'div', { cls: 'pfc-icon-picker__search' });
    const searchInput = createEl(doc, 'input', {
      cls: 'pfc-field__control',
      attrs: {
        type: 'search',
        placeholder: '搜索图标...',
        'aria-label': '搜索图标',
        'data-role': 'icon-picker-search',
        autocomplete: 'off',
      },
    }) as HTMLInputElement;
    searchInput.value = picker.query;
    searchWrap.appendChild(searchInput);
    card.appendChild(searchWrap);

    const current = this.currentPickerIcon();
    const grid = createEl(doc, 'div', {
      cls: 'pfc-icon-picker__grid',
      attrs: { role: 'listbox', 'aria-label': '图标列表' },
    });
    const q = picker.query.trim().toLowerCase();
    const shown = q ? ENTITY_ICON_LIBRARY.filter((name) => name.includes(q)) : ENTITY_ICON_LIBRARY;
    for (const name of shown) {
      const btn = createEl(doc, 'button', {
        cls: `pfc-icon-picker__item${current === name ? ' is-selected' : ''}`,
        attrs: {
          type: 'button',
          'data-action': 'icon-picker-select',
          'data-icon': name,
          'aria-label': name,
          title: name,
          'aria-selected': current === name ? 'true' : 'false',
        },
      });
      btn.appendChild(createIcon(doc, name, 'pfc-icon'));
      grid.appendChild(btn);
    }
    if (shown.length === 0) {
      grid.appendChild(createEl(doc, 'p', { cls: 'pfc-icon-picker__empty', text: '没有匹配的图标' }));
    }
    card.appendChild(grid);

    const footer = createEl(doc, 'div', { cls: 'pfc-sp-dialog__footer' });
    if (current) {
      footer.appendChild(
        createEl(doc, 'button', {
          cls: 'pfc-btn pfc-btn--danger-ghost',
          text: '清除图标',
          attrs: { type: 'button', 'data-action': 'icon-picker-clear' },
        }),
      );
    }
    footer.appendChild(
      createEl(doc, 'button', {
        cls: 'pfc-btn',
        text: '取消',
        attrs: { type: 'button', 'data-action': 'icon-picker-close' },
      }),
    );
    card.appendChild(footer);
    layer.appendChild(card);
    return layer;
  }

  /** V010-52：任务详情标签选择弹窗（参考 Plan-To-Day TagPickerModal：搜索 + 分组网格 + 多选即保存）。 */
  private renderDrawerTagPicker(doc: Document): HTMLElement {
    const picker = this.drawerTagPicker as NonNullable<PfcTodoView['drawerTagPicker']>;
    const task = this.findTask(picker.taskId);
    const layer = createEl(doc, 'div', {
      cls: 'pfc-modal pfc-tag-picker',
      attrs: { 'data-role': 'drawer-tag-picker' },
    });
    layer.appendChild(
      createEl(doc, 'div', { cls: 'pfc-modal__backdrop', attrs: { 'data-action': 'close-drawer-tag-picker' } }),
    );
    const card = createEl(doc, 'div', {
      cls: 'pfc-modal__card pfc-sp-dialog pfc-tag-picker__card',
      attrs: { role: 'dialog', 'aria-modal': 'true', 'aria-label': '选择标签' },
    });
    const header = createEl(doc, 'div', { cls: 'pfc-sp-dialog__header' });
    header.appendChild(createEl(doc, 'h3', { cls: 'pfc-modal__title', text: '选择标签' }));
    const closeBtn = createEl(doc, 'button', {
      cls: 'pfc-icon-btn',
      attrs: { type: 'button', 'data-action': 'close-drawer-tag-picker', 'aria-label': '关闭', title: '关闭' },
    });
    closeBtn.appendChild(createIcon(doc, 'x'));
    header.appendChild(closeBtn);
    card.appendChild(header);

    const searchWrap = createEl(doc, 'div', { cls: 'pfc-tag-picker__search' });
    const searchInput = createEl(doc, 'input', {
      cls: 'pfc-field__control',
      attrs: {
        type: 'search',
        placeholder: '搜索标签...',
        'aria-label': '搜索标签',
        'data-role': 'drawer-tag-picker-search',
        autocomplete: 'off',
      },
    }) as HTMLInputElement;
    searchInput.value = picker.query;
    searchWrap.appendChild(searchInput);
    card.appendChild(searchWrap);

    const selected = new Set(task?.tags ?? []);
    const tagEntities = this.settings().tagEntities ?? [];
    const byName = new Map(tagEntities.map((e) => [e.name, e]));
    const groupOrder = ['domain', 'attribute', 'topic', 'none'] as const;
    const groupLabels: Record<(typeof groupOrder)[number], string> = {
      domain: '领域标签',
      attribute: '属性标签',
      topic: '主题标签',
      none: '其他标签',
    };
    const grouped = new Map<(typeof groupOrder)[number], string[]>();
    for (const tag of this.allTagNames()) {
      const category = normalizeTagCategory(byName.get(tag)?.category) ?? 'none';
      const bucket = grouped.get(category) ?? [];
      bucket.push(tag);
      grouped.set(category, bucket);
    }
    const body = createEl(doc, 'div', { cls: 'pfc-tag-picker__body' });
    for (const groupKey of groupOrder) {
      const names = (grouped.get(groupKey) ?? []).slice().sort((a, b) => a.localeCompare(b));
      if (names.length === 0) continue;
      const section = createEl(doc, 'div', {
        cls: 'pfc-tag-picker__group',
        attrs: { 'data-tag-picker-group': groupKey },
      });
      section.appendChild(createEl(doc, 'div', { cls: 'pfc-tag-picker__group-title', text: groupLabels[groupKey] }));
      const grid = createEl(doc, 'div', { cls: 'pfc-tag-picker__grid' });
      for (const tag of names) {
        const entity = byName.get(tag);
        const color = tagColor(tag, tagEntities);
        const isSelected = selected.has(tag);
        const opt = createEl(doc, 'button', {
          cls: `pfc-tag-picker__option${isSelected ? ' is-selected' : ''} pfc-hue-${color}`,
          attrs: {
            type: 'button',
            'data-action': 'toggle-drawer-tag',
            'data-tag': tag,
            'aria-pressed': isSelected ? 'true' : 'false',
            'aria-label': `${isSelected ? '取消选择' : '选择'}标签 ${tag}`,
          },
        });
        const iconWrap = createEl(doc, 'span', { cls: 'pfc-tag-picker__option-icon', attrs: { 'aria-hidden': 'true' } });
        const iconName = entity?.icon && isLucideIconName(entity.icon) ? entity.icon : 'tag';
        iconWrap.appendChild(createIcon(doc, iconName, 'pfc-icon pfc-icon--sm'));
        opt.appendChild(iconWrap);
        opt.appendChild(createEl(doc, 'span', { cls: 'pfc-tag-picker__option-name', text: `#${tag}` }));
        if (isSelected) {
          opt.appendChild(createIcon(doc, 'check', 'pfc-icon pfc-icon--xs pfc-tag-picker__option-check'));
        }
        grid.appendChild(opt);
      }
      section.appendChild(grid);
      body.appendChild(section);
    }
    body.appendChild(createEl(doc, 'p', { cls: 'pfc-tag-picker__empty', text: '没有匹配的标签' }));
    card.appendChild(body);

    const footer = createEl(doc, 'div', { cls: 'pfc-sp-dialog__footer pfc-tag-picker__footer' });
    footer.appendChild(
      createEl(doc, 'span', {
        cls: 'pfc-tag-picker__count',
        text: `已选 ${selected.size} 个`,
        attrs: { 'data-role': 'drawer-tag-picker-count' },
      }),
    );
    footer.appendChild(
      createEl(doc, 'button', {
        cls: 'pfc-btn pfc-btn--accent',
        text: '完成',
        attrs: { type: 'button', 'data-action': 'close-drawer-tag-picker' },
      }),
    );
    card.appendChild(footer);
    layer.appendChild(card);
    this.applyDrawerTagPickerFilter(layer);
    return layer;
  }

  private applyDrawerTagPickerFilter(layer: HTMLElement | null): void {
    if (!layer || !this.drawerTagPicker) return;
    const q = this.drawerTagPicker.query.trim().toLowerCase();
    let visible = 0;
    for (const option of Array.from(layer.querySelectorAll<HTMLElement>('.pfc-tag-picker__option'))) {
      const tag = (option.dataset.tag ?? '').toLowerCase();
      const show = !q || tag.includes(q);
      option.style.display = show ? '' : 'none';
      if (show) visible += 1;
    }
    for (const group of Array.from(layer.querySelectorAll<HTMLElement>('.pfc-tag-picker__group'))) {
      const anyVisible = Array.from(group.querySelectorAll<HTMLElement>('.pfc-tag-picker__option')).some(
        (el) => el.style.display !== 'none',
      );
      group.style.display = anyVisible ? '' : 'none';
    }
    const empty = layer.querySelector('.pfc-tag-picker__empty') as HTMLElement | null;
    if (empty) empty.style.display = visible === 0 ? '' : 'none';
  }

  private async toggleDrawerTag(tag: string): Promise<void> {
    const taskId = this.drawerTagPicker?.taskId;
    if (!taskId || !tag) return;
    const task = this.findTask(taskId);
    if (!task) return;
    const had = task.tags.includes(tag);
    const next = had ? task.tags.filter((t) => t !== tag) : [...task.tags, tag];
    await this.runUndoable(had ? '已移除标签' : '已添加标签', () =>
      this.services.taskStore.updateTask(taskId, { tags: next }),
    );
  }

  private applyIconPickerFilter(layer: HTMLElement | null): void {
    if (!layer || !this.iconPicker) return;
    const q = this.iconPicker.query.trim().toLowerCase();
    const items = Array.from(layer.querySelectorAll<HTMLElement>('.pfc-icon-picker__item'));
    let visible = 0;
    for (const item of items) {
      const name = (item.dataset.icon ?? '').toLowerCase();
      const show = !q || name.includes(q);
      item.style.display = show ? '' : 'none';
      if (show) visible += 1;
    }
    let empty = layer.querySelector('.pfc-icon-picker__empty') as HTMLElement | null;
    if (visible === 0) {
      if (!empty) {
        empty = createEl(layer.ownerDocument, 'p', { cls: 'pfc-icon-picker__empty', text: '没有匹配的图标' });
        layer.querySelector('.pfc-icon-picker__grid')?.appendChild(empty);
      }
      empty.style.display = '';
    } else if (empty) {
      empty.style.display = 'none';
    }
  }

  private setPickerIcon(icon: string): void {
    const picker = this.iconPicker;
    if (!picker) return;
    const normalized = normalizeEntityIcon(icon);
    if (picker.target === 'project-create') {
      if (this.projectCreateDialog) this.projectCreateDialog.icon = normalized;
    } else if (picker.target === 'tag-dialog') {
      if (this.tagDialog) this.tagDialog.icon = normalized;
    } else if (picker.entityName) {
      this.entityIconDrafts[`${picker.kind}:${picker.entityName}`] = normalized;
      this.iconPicker = null;
      // V010-50：单实体编辑弹窗中选图标即保存
      if (this.entityDialog && this.entityDialogTarget === picker.entityName) {
        this.render();
        const dialog = this.rootEl?.querySelector('[data-role="entity-dialog"][data-mode="single"]') as HTMLElement | null;
        const row = dialog?.querySelector('[data-entity-name]') as HTMLElement | null;
        if (row) void this.handleEntityAction(row, 'entity-save', true);
        return;
      }
      this.render();
      return;
    }
    this.iconPicker = null;
    this.render();
  }

  private folderDescendantIds(folders: readonly ProjectFolder[], folderId: string): Set<string> {
    const out = new Set<string>([folderId]);
    let changed = true;
    while (changed) {
      changed = false;
      for (const f of folders) {
        if (f.parentId && out.has(f.parentId) && !out.has(f.id)) {
          out.add(f.id);
          changed = true;
        }
      }
    }
    return out;
  }

  private folderOptions(folders: readonly ProjectFolder[], exclude?: Set<string>): { value: string; label: string }[] {
    const childrenOf = (parentId: string): ProjectFolder[] => folders.filter((f) => (f.parentId ?? '') === parentId);
    const out: { value: string; label: string }[] = [];
    const walk = (parentId: string, depth: number): void => {
      for (const f of childrenOf(parentId)) {
        if (exclude?.has(f.id)) continue;
        out.push({ value: f.id, label: `${'　'.repeat(depth)}${depth > 0 ? '└ ' : ''}${f.title}` });
        walk(f.id, depth + 1);
      }
    };
    walk('', 0);
    return out;
  }

  private renderFolderDialog(doc: Document): HTMLElement {
    const state = this.folderDialog as NonNullable<PfcTodoView['folderDialog']>;
    const folders = this.settings().projectFolders ?? [];
    const exclude = state.mode === 'edit' && state.folderId ? this.folderDescendantIds(folders, state.folderId) : undefined;
    const layer = createEl(doc, 'div', {
      cls: 'pfc-modal pfc-folder-dialog',
      attrs: { 'data-role': 'folder-dialog', 'data-mode': state.mode },
    });
    layer.appendChild(
      createEl(doc, 'div', { cls: 'pfc-modal__backdrop', attrs: { 'data-action': 'close-folder-dialog' } }),
    );
    const card = createEl(doc, 'div', {
      cls: 'pfc-modal__card pfc-sp-dialog pfc-sp-dialog--compact',
      attrs: { role: 'dialog', 'aria-modal': 'true', 'aria-label': state.mode === 'create' ? '创建文件夹' : '编辑文件夹' },
    });
    const header = createEl(doc, 'div', { cls: 'pfc-sp-dialog__header' });
    header.appendChild(
      createEl(doc, 'h3', {
        cls: 'pfc-modal__title',
        text: state.mode === 'create' ? '创建文件夹' : '编辑文件夹',
      }),
    );
    const closeBtn = createEl(doc, 'button', {
      cls: 'pfc-icon-btn',
      attrs: { type: 'button', 'data-action': 'close-folder-dialog', 'aria-label': '关闭', title: '关闭' },
    });
    closeBtn.appendChild(createIcon(doc, 'x'));
    header.appendChild(closeBtn);
    card.appendChild(header);
    if (state.error) card.appendChild(createEl(doc, 'div', { cls: 'pfc-board-editor__error', text: state.error }));

    const nameField = createEl(doc, 'label', { cls: 'pfc-field pfc-sp-field' });
    nameField.appendChild(createEl(doc, 'span', { cls: 'pfc-field__label', text: '文件夹名称' }));
    const nameInput = createEl(doc, 'input', {
      cls: 'pfc-field__control',
      attrs: {
        type: 'text',
        'data-folder-title': 'true',
        placeholder: '输入文件夹名称',
        'aria-label': '文件夹名称',
        autocomplete: 'off',
      },
    }) as HTMLInputElement;
    nameInput.value = state.title;
    nameField.appendChild(nameInput);
    card.appendChild(nameField);

    const parentField = createEl(doc, 'label', { cls: 'pfc-field pfc-sp-field' });
    parentField.appendChild(createEl(doc, 'span', { cls: 'pfc-field__label', text: '父文件夹' }));
    const parentSelect = createEl(doc, 'select', {
      cls: 'pfc-field__control',
      attrs: { 'data-folder-parent': 'true', 'aria-label': '父文件夹' },
    }) as HTMLSelectElement;
    parentSelect.appendChild(createEl(doc, 'option', { text: '无文件夹（根级别）', attrs: { value: '' } }));
    for (const opt of this.folderOptions(folders, exclude)) {
      parentSelect.appendChild(createEl(doc, 'option', { text: opt.label, attrs: { value: opt.value } }));
    }
    parentSelect.value = state.parentId;
    parentField.appendChild(parentSelect);
    card.appendChild(parentField);
    const note = createEl(doc, 'div', {
      cls: 'pfc-folder-dialog__note',
      attrs: { 'data-role': 'folder-dialog-note' },
    });
    const noteIcon = createEl(doc, 'span', { cls: 'pfc-folder-dialog__note-icon', attrs: { 'aria-hidden': 'true' } });
    noteIcon.appendChild(createIcon(doc, 'folder'));
    note.appendChild(noteIcon);
    note.appendChild(
      createEl(doc, 'span', {
        cls: 'pfc-folder-dialog__note-text',
        text: '文件夹只用于整理侧栏项目；删除文件夹不会删除项目，项目会移回根级别。',
      }),
    );
    card.appendChild(note);

    const footer = createEl(doc, 'div', { cls: 'pfc-sp-dialog__footer' });
    if (state.mode === 'edit') {
      footer.appendChild(
        createEl(doc, 'button', {
          cls: 'pfc-btn pfc-btn--danger-ghost pfc-folder-dialog__delete',
          text: '删除文件夹',
          attrs: { type: 'button', 'data-action': 'delete-folder-dialog' },
        }),
      );
    }
    footer.appendChild(
      createEl(doc, 'button', {
        cls: 'pfc-btn',
        text: '取消',
        attrs: { type: 'button', 'data-action': 'close-folder-dialog' },
      }),
    );
    footer.appendChild(
      createEl(doc, 'button', {
        cls: 'pfc-btn pfc-btn--accent',
        text: '保存',
        attrs: { type: 'button', 'data-action': 'save-folder-dialog' },
      }),
    );
    card.appendChild(footer);
    layer.appendChild(card);
    return layer;
  }

  // V010-56：参考 Plan-To-Day「编辑列表」的列表标签多选网格，项目标签改为可点击多选 chips（不再手输空格分隔文本）
  private renderProjectTagChoices(
    doc: Document,
    selectedNames: readonly string[],
    action: 'entity-tag-toggle' | 'project-create-tag-toggle',
  ): HTMLElement {
    const wrap = createEl(doc, 'div', {
      cls: 'pfc-project-tag-picker',
      attrs: { 'data-role': 'project-tag-picker' },
    });
    const tagEntities = this.settings().tagEntities ?? [];
    const byName = new Map(tagEntities.map((e) => [e.name, e]));
    const selected = new Set(normalizeProjectTags(selectedNames));
    const names = [...new Set([...tagEntities.map((e) => e.name), ...selected])].sort((a, b) => a.localeCompare(b));
    if (names.length === 0) {
      wrap.appendChild(
        createEl(doc, 'p', {
          cls: 'pfc-project-tag-picker__empty',
          text: '还没有标签，可先在侧栏「标签」分区新建标签。',
        }),
      );
      return wrap;
    }
    const grid = createEl(doc, 'div', {
      cls: 'pfc-project-tag-grid',
      attrs: { role: 'group', 'aria-label': '项目标签（可多选）' },
    });
    for (const tag of names) {
      const entity = byName.get(tag);
      const color = tagColor(tag, tagEntities);
      const isSelected = selected.has(tag);
      const opt = createEl(doc, 'button', {
        cls: `pfc-tag-picker__option pfc-project-tag-option${isSelected ? ' is-selected' : ''} pfc-hue-${color}`,
        attrs: {
          type: 'button',
          'data-action': action,
          'data-tag': tag,
          'aria-pressed': isSelected ? 'true' : 'false',
          'aria-label': `${isSelected ? '取消选择' : '选择'}标签 ${tag}`,
        },
      });
      const iconWrap = createEl(doc, 'span', { cls: 'pfc-tag-picker__option-icon', attrs: { 'aria-hidden': 'true' } });
      const iconName = entity?.icon && isLucideIconName(entity.icon) ? entity.icon : 'tag';
      iconWrap.appendChild(createIcon(doc, iconName, 'pfc-icon pfc-icon--sm'));
      opt.appendChild(iconWrap);
      opt.appendChild(createEl(doc, 'span', { cls: 'pfc-tag-picker__option-name', text: `#${tag}` }));
      if (isSelected) {
        opt.appendChild(createIcon(doc, 'check', 'pfc-icon pfc-icon--xs pfc-tag-picker__option-check'));
      }
      grid.appendChild(opt);
    }
    wrap.appendChild(grid);
    return wrap;
  }

  private projectTagDatalist(doc: Document): HTMLElement {
    const datalist = createEl(doc, 'datalist', { attrs: { id: 'pfc-project-tag-options' } });
    const names = new Set<string>();
    for (const tag of this.settings().tagEntities ?? []) names.add(tag.name);
    for (const project of this.settings().projectEntities ?? []) {
      for (const tag of project.tags ?? []) names.add(tag);
    }
    for (const name of [...names].sort((a, b) => a.localeCompare(b))) {
      datalist.appendChild(createEl(doc, 'option', { attrs: { value: name } }));
    }
    return datalist;
  }

  private renderProjectCreateDialog(doc: Document): HTMLElement {
    const state = this.projectCreateDialog as NonNullable<PfcTodoView['projectCreateDialog']>;
    const layer = createEl(doc, 'div', {
      cls: 'pfc-modal pfc-project-create',
      attrs: { 'data-role': 'project-create-dialog' },
    });
    layer.appendChild(
      createEl(doc, 'div', {
        cls: 'pfc-modal__backdrop',
        attrs: { 'data-action': 'close-project-create' },
      }),
    );
    const card = createEl(doc, 'div', {
      cls: 'pfc-modal__card pfc-sp-dialog pfc-sp-dialog--compact pfc-project-create__card',
      attrs: { role: 'dialog', 'aria-modal': 'true', 'aria-label': '创建项目' },
    });
    const header = createEl(doc, 'div', { cls: 'pfc-sp-dialog__header' });
    header.appendChild(createEl(doc, 'h3', { cls: 'pfc-modal__title', text: '创建项目' }));
    const closeBtn = createEl(doc, 'button', {
      cls: 'pfc-icon-btn',
      attrs: { type: 'button', 'data-action': 'close-project-create', 'aria-label': '关闭', title: '关闭' },
    });
    closeBtn.appendChild(createIcon(doc, 'x'));
    header.appendChild(closeBtn);
    card.appendChild(header);
    if (state.error) {
      card.appendChild(createEl(doc, 'div', { cls: 'pfc-board-editor__error', text: state.error }));
    }
    const body = createEl(doc, 'div', { cls: 'pfc-sp-dialog__body' });
    const nameField = createEl(doc, 'label', { cls: 'pfc-field pfc-sp-field' });
    nameField.appendChild(createEl(doc, 'span', { cls: 'pfc-field__label', text: '标题' }));
    const nameInput = createEl(doc, 'input', {
      cls: 'pfc-field__control',
      attrs: {
        type: 'text',
        'data-project-create-name': 'true',
        placeholder: '项目名称',
        'aria-label': '项目名称',
        autocomplete: 'off',
      },
    });
    (nameInput as HTMLInputElement).value = state.name;
    nameField.appendChild(nameInput);
    body.appendChild(nameField);

    const colorField = createEl(doc, 'div', { cls: 'pfc-field pfc-sp-field' });
    colorField.appendChild(createEl(doc, 'span', { cls: 'pfc-field__label', text: '颜色' }));
    const swatches = createEl(doc, 'div', {
      cls: 'pfc-color-swatches',
      attrs: { role: 'group', 'aria-label': '项目颜色' },
    });
    for (const color of ENTITY_COLORS) {
      swatches.appendChild(
        createEl(doc, 'button', {
          cls: `pfc-color-swatch pfc-hue-${color}${state.color === color ? ' is-active' : ''}`,
          attrs: {
            type: 'button',
            'data-action': 'project-create-color',
            'data-color': color,
            'aria-label': ENTITY_COLOR_LABELS[color],
            title: ENTITY_COLOR_LABELS[color],
            'aria-pressed': state.color === color ? 'true' : 'false',
          },
        }),
      );
    }
    colorField.appendChild(swatches);
    body.appendChild(colorField);

    const iconField = createEl(doc, 'div', { cls: 'pfc-field pfc-sp-field' });
    iconField.appendChild(createEl(doc, 'span', { cls: 'pfc-field__label', text: '图标' }));
    const iconRow = createEl(doc, 'div', { cls: 'pfc-icon-field' });
    const iconPreview = createEl(doc, 'span', {
      cls: 'pfc-icon-field__preview',
      attrs: { 'aria-hidden': 'true' },
    });
    appendEntityIcon(doc, iconPreview, state.icon || null, 'pfc-icon');
    iconRow.appendChild(iconPreview);
    iconRow.appendChild(
      createEl(doc, 'button', {
        cls: 'pfc-btn pfc-btn--sm',
        text: state.icon ? '更换图标' : '选择图标',
        attrs: { type: 'button', 'data-action': 'icon-picker-open', 'data-target': 'project-create' },
      }),
    );
    if (state.icon) {
      iconRow.appendChild(
        createEl(doc, 'button', {
          cls: 'pfc-btn pfc-btn--sm pfc-btn--ghost',
          text: '清除',
          attrs: { type: 'button', 'data-action': 'project-create-icon-clear' },
        }),
      );
    }
    iconField.appendChild(iconRow);
    body.appendChild(iconField);

    const folderField = createEl(doc, 'label', { cls: 'pfc-field pfc-sp-field' });
    folderField.appendChild(createEl(doc, 'span', { cls: 'pfc-field__label', text: '所属文件夹' }));
    const folderSelect = createEl(doc, 'select', {
      cls: 'pfc-field__control',
      attrs: { 'data-project-create-folder': 'true', 'aria-label': '所属文件夹' },
    }) as HTMLSelectElement;
    folderSelect.appendChild(createEl(doc, 'option', { text: '无文件夹（根级别）', attrs: { value: '' } }));
    for (const opt of this.folderOptions(this.settings().projectFolders ?? [])) {
      folderSelect.appendChild(createEl(doc, 'option', { text: opt.label, attrs: { value: opt.value } }));
    }
    folderSelect.value = state.folderId ?? '';
    folderField.appendChild(folderSelect);
    body.appendChild(folderField);

    const attrs = createEl(doc, 'div', { cls: 'pfc-project-attrs' });
    const makeAttr = (label: string, control: HTMLElement): HTMLElement => {
      const field = createEl(doc, 'label', { cls: 'pfc-project-attr' });
      field.appendChild(createEl(doc, 'span', { cls: 'pfc-project-attr__label', text: label }));
      field.appendChild(control);
      return field;
    };
    const startInput = createEl(doc, 'input', {
      cls: 'pfc-field__control',
      attrs: { type: 'date', 'data-project-create-start': 'true', 'aria-label': '开始日期' },
    }) as HTMLInputElement;
    startInput.value = state.startDate;
    attrs.appendChild(makeAttr('开始时间', startInput));
    const dueInput = createEl(doc, 'input', {
      cls: 'pfc-field__control',
      attrs: { type: 'date', 'data-project-create-due': 'true', 'aria-label': '截止日期' },
    }) as HTMLInputElement;
    dueInput.value = state.dueDate;
    attrs.appendChild(makeAttr('截止时间', dueInput));
    const statusSelect = createEl(doc, 'select', {
      cls: 'pfc-field__control',
      attrs: { 'data-project-create-status': 'true', 'aria-label': '项目状态' },
    }) as HTMLSelectElement;
    for (const status of PROJECT_STATUSES) {
      statusSelect.appendChild(
        createEl(doc, 'option', {
          text: PROJECT_STATUS_LABELS[status],
          attrs: { value: status },
        }),
      );
    }
    statusSelect.value = state.status;
    attrs.appendChild(makeAttr('状态', statusSelect));
    const tagsInput = createEl(doc, 'input', {
      attrs: { type: 'hidden', 'data-project-create-tags': 'true' },
    }) as HTMLInputElement;
    tagsInput.value = state.tags;
    const tagsField = createEl(doc, 'div', {
      cls: 'pfc-project-attr pfc-project-attr--tags',
      attrs: { 'data-role': 'project-create-tags-field' },
    });
    tagsField.appendChild(createEl(doc, 'span', { cls: 'pfc-project-attr__label', text: '标签' }));
    tagsField.appendChild(tagsInput);
    tagsField.appendChild(
      this.renderProjectTagChoices(doc, normalizeProjectTags(state.tags), 'project-create-tag-toggle'),
    );
    attrs.appendChild(tagsField);
    body.appendChild(attrs);
    card.appendChild(body);

    const footer = createEl(doc, 'div', { cls: 'pfc-sp-dialog__footer' });
    footer.appendChild(
      createEl(doc, 'button', {
        cls: 'pfc-btn',
        text: '取消',
        attrs: { type: 'button', 'data-action': 'close-project-create' },
      }),
    );
    footer.appendChild(
      createEl(doc, 'button', {
        cls: 'pfc-btn pfc-btn--accent',
        text: '保存',
        attrs: { type: 'button', 'data-action': 'save-project-create' },
      }),
    );
    card.appendChild(footer);
    layer.appendChild(card);
    return layer;
  }

  private renderSectionDialog(doc: Document): HTMLElement {
    const project = this.filter.scope === 'project' ? this.filter.project : null;
    const sections = sectionsForProject(this.settings().sections ?? [], project);
    const layer = createEl(doc, 'div', {
      cls: 'pfc-modal pfc-section-dialog',
      attrs: { 'data-role': 'section-dialog' },
    });
    layer.appendChild(
      createEl(doc, 'div', {
        cls: 'pfc-modal__backdrop',
        attrs: { 'data-action': 'close-section-dialog' },
      }),
    );
    const card = createEl(doc, 'div', {
      cls: 'pfc-modal__card pfc-modal__card--wide',
      attrs: { role: 'dialog', 'aria-modal': 'true', 'aria-label': '管理项目分组' },
    });
    card.appendChild(createEl(doc, 'h3', { cls: 'pfc-modal__title', text: '项目内分组（Sections）' }));
    if (!project) {
      card.appendChild(
        createEl(doc, 'p', {
          cls: 'pfc-modal__desc',
          text: '请先进入某个项目视图，再管理该项目下的分组。',
        }),
      );
    } else {
      card.appendChild(
        createEl(doc, 'p', {
          cls: 'pfc-modal__desc',
          text: `项目「${project}」的分组按定义顺序显示；拖动任务到分组标题可归入该分组。`,
        }),
      );
      const list = createEl(doc, 'div', { cls: 'pfc-section-list' });
      for (const section of sections) {
        const row = createEl(doc, 'div', {
          cls: 'pfc-section-row',
          attrs: { 'data-section-id': section.id },
        });
        const input = createEl(doc, 'input', {
          cls: 'pfc-field__control',
          attrs: { type: 'text', 'data-section-input': 'true', 'aria-label': '分组名称' },
        });
        (input as HTMLInputElement).value = section.title;
        row.appendChild(input);
        row.appendChild(
          createEl(doc, 'button', {
            cls: 'pfc-btn pfc-btn--sm pfc-btn--accent',
            text: '保存',
            attrs: { type: 'button', 'data-action': 'section-rename', 'data-section-id': section.id },
          }),
        );
        row.appendChild(
          createEl(doc, 'button', {
            cls: 'pfc-btn pfc-btn--sm pfc-btn--danger',
            text: '删除',
            attrs: { type: 'button', 'data-action': 'section-delete', 'data-section-id': section.id },
          }),
        );
        list.appendChild(row);
      }
      if (sections.length === 0) {
        list.appendChild(createEl(doc, 'div', { cls: 'pfc-empty pfc-empty--sm', text: '暂无分组' }));
      }
      card.appendChild(list);
      const addRow = createEl(doc, 'div', { cls: 'pfc-entity-add' });
      addRow.appendChild(
        createEl(doc, 'input', {
          cls: 'pfc-field__control',
          attrs: {
            type: 'text',
            'data-section-new': 'true',
            placeholder: '新分组名称',
            'aria-label': '新分组名称',
          },
        }),
      );
      addRow.appendChild(
        createEl(doc, 'button', {
          cls: 'pfc-btn pfc-btn--accent',
          text: '新建分组',
          attrs: { type: 'button', 'data-action': 'section-add' },
        }),
      );
      card.appendChild(addRow);
    }
    const actions = createEl(doc, 'div', { cls: 'pfc-modal__actions' });
    actions.appendChild(
      createEl(doc, 'button', {
        cls: 'pfc-btn',
        text: '关闭',
        attrs: { type: 'button', 'data-action': 'close-section-dialog' },
      }),
    );
    card.appendChild(actions);
    layer.appendChild(card);
    return layer;
  }

  // ------------------------------------------------------------------ 视图编辑器 / 标签对话框 / 视图菜单

  private boardEditorHint(doc: Document, draft: BoardCfg): HTMLElement | null {
    const missing = getMissingBoardTags(draft, [...this.existingTagSet()]);
    if (missing.length === 0) return null;
    const hint = createEl(doc, 'div', { cls: 'pfc-board-editor__hint' });
    hint.appendChild(createIcon(doc, 'tag', 'pfc-icon pfc-icon--sm'));
    hint.appendChild(
      createEl(doc, 'span', {
        text: `此视图使用了尚不存在的标签：${missing.join(', ')}（保存后可在视图顶部一键创建）`,
      }),
    );
    return hint;
  }

  private countPanelMatches(panel: BoardPanelCfg, today: string): number {
    return this.tasks.filter((t) => matchesBoardPanel(t, panel, today)).length;
  }

  private renderBoardRuleControl(
    doc: Document,
    panel: BoardPanelCfg,
    rule: BoardRuleId,
    _panelIndex: number,
  ): HTMLElement {
    const today = this.today();
    const isBoard = getBoardLayout(this.boardEditor?.draft ?? newBoardCfg()) === 'board';
    if (rule === 'project') {
      const select = createEl(doc, 'select', {
        cls: 'pfc-field__control pfc-rule-control',
        attrs: { 'data-rule-field': 'projectIds', 'aria-label': '项目规则' },
      });
      const projects = this.projectNames();
      const options: { value: string; label: string }[] = [
        { value: '', label: '所有项目' },
        ...projects.map((p) => ({ value: p, label: p })),
        { value: '__inbox__', label: '无项目' },
      ];
      const current = panel.projectIds[0] ?? '';
      if (current && current !== '' && !options.some((o) => o.value === current)) {
        options.unshift({ value: current, label: current });
      }
      for (const opt of options) {
        select.appendChild(createEl(doc, 'option', { text: opt.label, attrs: { value: opt.value } }));
      }
      (select as HTMLSelectElement).value = current;
      return select;
    }
    if (rule === 'includedTags' || rule === 'excludedTags') {
      const isIncluded = rule === 'includedTags';
      const wrap = createEl(doc, 'div', { cls: 'pfc-rule-tags' });
      const ids = isIncluded ? panel.includedTagIds : panel.excludedTagIds;
      const chipWrap = createEl(doc, 'div', { cls: 'pfc-rule-tags__chips' });
      for (const tag of ids) {
        const chip = createEl(doc, 'span', { cls: 'pfc-rule-tag-chip' });
        chip.appendChild(createEl(doc, 'span', { text: `#${tag}` }));
        chip.appendChild(
          createEl(doc, 'button', {
            cls: 'pfc-rule-tag-chip__remove',
            text: '×',
            attrs: {
              type: 'button',
              'data-action': 'board-editor-remove-rule-tag',
              'data-rule': rule,
              'data-tag': tag,
              'aria-label': `移除标签 ${tag}`,
            },
          }),
        );
        chipWrap.appendChild(chip);
      }
      wrap.appendChild(chipWrap);
      const addRow = createEl(doc, 'div', { cls: 'pfc-rule-tags__add' });
      const listId = `pfc-rule-tag-list-${panel.id}-${rule}`;
      const input = createEl(doc, 'input', {
        cls: 'pfc-field__control pfc-rule-tag-input',
        attrs: {
          type: 'text',
          'data-board-rule-tag-input': rule,
          'data-panel-id': panel.id,
          placeholder: '输入标签，回车添加',
          'aria-label': isIncluded ? '添加必需标签' : '添加排除标签',
          list: listId,
          autocomplete: 'off',
        },
      });
      if (this.boardEditor) {
        const key = `${panel.id}:${rule}`;
        (input as HTMLInputElement).value = this.boardEditor.tagDrafts[key] ?? '';
      }
      addRow.appendChild(input);
      addRow.appendChild(
        createEl(doc, 'button', {
          cls: 'pfc-btn pfc-btn--sm',
          text: '添加',
          attrs: { type: 'button', 'data-action': 'board-editor-add-rule-tag', 'data-rule': rule, 'data-panel-id': panel.id },
        }),
      );
      const datalist = createEl(doc, 'datalist', { attrs: { id: listId } });
      for (const tag of this.allTagNames()) {
        datalist.appendChild(createEl(doc, 'option', { attrs: { value: tag } }));
      }
      wrap.appendChild(addRow);
      wrap.appendChild(datalist);
      return wrap;
    }
    if (rule === 'untagged' || rule === 'parentOnly') {
      return createEl(doc, 'span', {
        cls: 'pfc-rule-static',
        text: rule === 'untagged' ? '没有任何标签的任务' : '仅顶层任务（子任务不单独显示）',
      });
    }
    if (rule === 'plannedDate') {
      const select = createEl(doc, 'select', {
        cls: 'pfc-field__control pfc-rule-control',
        attrs: { 'data-rule-field': 'plannedDate', 'aria-label': '计划日期规则' },
      });
      const opts: { value: string; label: string }[] = [
        { value: 'scheduled', label: '有日期' },
        { value: 'unscheduled', label: '无日期' },
        ...TASK_DATE_RULES.filter((r) => r !== 'none').map((r) => ({
          value: r,
          label: TASK_DATE_RULE_LABELS[r],
        })),
      ];
      for (const opt of opts) select.appendChild(createEl(doc, 'option', { text: opt.label, attrs: { value: opt.value } }));
      const current = panel.dueState ?? (panel.scheduledState === 'scheduled' ? 'scheduled' : panel.scheduledState === 'unscheduled' ? 'unscheduled' : 'today');
      (select as HTMLSelectElement).value = current;
      return select;
    }
    if (rule === 'deadline') {
      const select = createEl(doc, 'select', {
        cls: 'pfc-field__control pfc-rule-control',
        attrs: { 'data-rule-field': 'deadlineState', 'aria-label': '截止日期规则' },
      });
      for (const r of TASK_DATE_RULES) {
        select.appendChild(createEl(doc, 'option', { text: TASK_DATE_RULE_LABELS[r], attrs: { value: r } }));
      }
      (select as HTMLSelectElement).value = panel.deadlineState ?? 'today';
      return select;
    }
    if (rule === 'done') {
      const select = createEl(doc, 'select', {
        cls: 'pfc-field__control pfc-rule-control',
        attrs: { 'data-rule-field': 'taskDoneState', 'aria-label': '完成状态规则' },
      });
      select.appendChild(createEl(doc, 'option', { text: '未完成', attrs: { value: 'undone' } }));
      select.appendChild(createEl(doc, 'option', { text: '已完成', attrs: { value: 'done' } }));
      select.appendChild(createEl(doc, 'option', { text: '全部', attrs: { value: 'all' } }));
      (select as HTMLSelectElement).value =
        panel.taskDoneState === 'done' ? 'done' : panel.taskDoneState === 'all' ? 'all' : 'undone';
      return select;
    }
    if (rule === 'priority') {
      const select = createEl(doc, 'select', {
        cls: 'pfc-field__control pfc-rule-control',
        attrs: { 'data-rule-field': 'priorityRule', 'aria-label': '优先级规则' },
      });
      for (const key of ['high', 'medium', 'low', 'none'] as const) {
        select.appendChild(createEl(doc, 'option', { text: PRIORITY_RULE_LABELS[key], attrs: { value: key } }));
      }
      (select as HTMLSelectElement).value = panel.priorityRule ?? 'high';
      return select;
    }
    if (rule === 'estimate' || rule === 'timeSpent') {
      const field = rule === 'estimate' ? 'estimateRule' : 'timeSpentRule';
      const options = rule === 'estimate' ? ESTIMATE_RULE_OPTIONS : TIME_SPENT_RULE_OPTIONS;
      const current = rule === 'estimate' ? panel.estimateRule : panel.timeSpentRule;
      const select = createEl(doc, 'select', {
        cls: 'pfc-field__control pfc-rule-control',
        attrs: { 'data-rule-field': field, 'aria-label': rule === 'estimate' ? '估时规则' : '已用时规则' },
      });
      for (const opt of options) {
        select.appendChild(
          createEl(doc, 'option', { text: opt.label, attrs: { value: String(opt.value) } }),
        );
      }
      (select as HTMLSelectElement).value = String(current ?? 30);
      return select;
    }
    void today;
    void isBoard;
    return createEl(doc, 'span', { cls: 'pfc-rule-static', text: '' });
  }

  private renderBoardEditor(doc: Document): HTMLElement {
    const state = this.boardEditor as NonNullable<PfcTodoView['boardEditor']>;
    const draft = state.draft;
    const layout = getBoardLayout(draft);
    const isBoard = layout === 'board';
    const layer = createEl(doc, 'div', {
      cls: 'pfc-modal pfc-board-editor',
      attrs: { 'data-role': 'board-editor' },
    });
    layer.appendChild(
      createEl(doc, 'div', {
        cls: 'pfc-modal__backdrop',
        attrs: { 'data-action': 'close-board-editor' },
      }),
    );
    const card = createEl(doc, 'div', {
      cls: 'pfc-modal__card pfc-board-editor__card',
      attrs: { role: 'dialog', 'aria-modal': 'true', 'aria-label': state.isNew ? '创建视图' : '编辑视图' },
    });

    const header = createEl(doc, 'div', { cls: 'pfc-board-editor__header' });
    header.appendChild(
      createEl(doc, 'h3', { cls: 'pfc-modal__title', text: state.isNew ? '创建视图' : '编辑视图' }),
    );
    const closeBtn = createEl(doc, 'button', {
      cls: 'pfc-icon-btn',
      attrs: { type: 'button', 'data-action': 'close-board-editor', 'aria-label': '关闭', title: '关闭' },
    });
    closeBtn.appendChild(createIcon(doc, 'x'));
    header.appendChild(closeBtn);
    card.appendChild(header);

    const body = createEl(doc, 'div', { cls: 'pfc-board-editor__body' });
    if (state.error) {
      body.appendChild(createEl(doc, 'div', { cls: 'pfc-board-editor__error', text: state.error }));
    }
    const hint = this.boardEditorHint(doc, draft);
    if (hint) body.appendChild(hint);

    const titleRow = createEl(doc, 'label', { cls: 'pfc-board-editor__row pfc-board-editor__title-row' });
    titleRow.appendChild(createEl(doc, 'span', { cls: 'pfc-board-editor__label', text: '标题' }));
    titleRow.appendChild(
      createEl(doc, 'input', {
        cls: 'pfc-field__control',
        attrs: {
          type: 'text',
          'data-board-editor-title': 'true',
          value: draft.title,
          placeholder: '视图名称（如：本周重点、阅读清单）',
          'aria-label': '视图标题',
        },
      }),
    );
    (titleRow.querySelector('input') as HTMLInputElement).value = draft.title;
    body.appendChild(titleRow);

    const layoutRow = createEl(doc, 'div', { cls: 'pfc-board-editor__row' });
    layoutRow.appendChild(createEl(doc, 'span', { cls: 'pfc-board-editor__label', text: '布局' }));
    const controls = createEl(doc, 'div', { cls: 'pfc-board-editor__layout-controls' });
    const layoutToggle = createEl(doc, 'div', { cls: 'pfc-segmented', attrs: { role: 'group', 'aria-label': '布局' } });
    for (const [val, label, icon] of [
      ['list', '列表', 'list'],
      ['board', '看板', 'kanban'],
    ] as const) {
      const btn = createEl(doc, 'button', {
        cls: `pfc-segmented__btn${layout === val ? ' is-active' : ''}`,
        attrs: {
          type: 'button',
          'data-action': 'board-editor-layout',
          'data-value': val,
          'aria-pressed': layout === val ? 'true' : 'false',
        },
      });
      btn.appendChild(createIcon(doc, icon, 'pfc-icon pfc-icon--sm'));
      btn.appendChild(createEl(doc, 'span', { text: label }));
      layoutToggle.appendChild(btn);
    }
    controls.appendChild(layoutToggle);
    if (isBoard) {
      const colsToggle = createEl(doc, 'div', { cls: 'pfc-segmented pfc-segmented--cols', attrs: { role: 'group', 'aria-label': '每行列数' } });
      for (const n of [2, 3, 4]) {
        colsToggle.appendChild(
          createEl(doc, 'button', {
            cls: `pfc-segmented__btn${draft.cols === n ? ' is-active' : ''}`,
            text: `${n} 列`,
            attrs: {
              type: 'button',
              'data-action': 'board-editor-cols',
              'data-value': String(n),
              'aria-label': `每行 ${n} 列`,
              'aria-pressed': draft.cols === n ? 'true' : 'false',
            },
          }),
        );
      }
      controls.appendChild(colsToggle);
    }
    layoutRow.appendChild(controls);
    body.appendChild(layoutRow);

    const sectionsHead = createEl(doc, 'div', { cls: 'pfc-board-editor__sections-head' });
    sectionsHead.appendChild(
      createEl(doc, 'h4', { text: `${isBoard ? '列' : '分区'}（${draft.panels.length}）` }),
    );
    sectionsHead.appendChild(
      createEl(doc, 'button', {
        cls: 'pfc-btn pfc-btn--sm',
        text: isBoard ? '+ 添加列' : '+ 添加分区',
        attrs: { type: 'button', 'data-action': 'board-editor-add-panel' },
      }),
    );
    body.appendChild(sectionsHead);

    const sections = createEl(doc, 'div', { cls: 'pfc-board-editor__sections' });
    if (draft.panels.length === 0) {
      sections.appendChild(
        createEl(doc, 'p', {
          cls: 'pfc-board-editor__empty',
          text: isBoard
            ? '这个视图还没有列。添加一列并设置规则，任务就会自动出现在符合规则的列里。'
            : '这个视图还没有分区。添加一个分区并设置规则，任务就会显示在这里。',
        }),
      );
    }
    const today = this.today();
    draft.panels.forEach((panel, index) => {
      const panelEl = createEl(doc, 'section', {
        cls: 'pfc-board-panel-editor',
        attrs: { 'data-panel-index': String(index), 'data-panel-id': panel.id },
      });
      const head = createEl(doc, 'div', { cls: 'pfc-board-panel-editor__head' });
      const titleInput = createEl(doc, 'input', {
        cls: 'pfc-field__control pfc-board-panel-editor__title',
        attrs: {
          type: 'text',
          'data-board-panel-title': 'true',
          'data-panel-id': panel.id,
          placeholder: isBoard ? `第 ${index + 1} 列标题` : `第 ${index + 1} 个分区标题`,
          'aria-label': isBoard ? '列标题' : '分区标题',
          value: panel.title,
        },
      });
      (titleInput as HTMLInputElement).value = panel.title;
      head.appendChild(titleInput);
      head.appendChild(
        createEl(doc, 'span', {
          cls: 'pfc-board-panel-editor__count',
          text: `${this.countPanelMatches(panel, today)} 个任务`,
        }),
      );
      const btns = createEl(doc, 'div', { cls: 'pfc-board-panel-editor__btns' });
      const mini = (label: string, action: string, extra: Record<string, string>, disabled = false): HTMLElement => {
        const b = createEl(doc, 'button', {
          cls: 'pfc-icon-btn pfc-sidebar__mini-btn',
          text: label,
          attrs: {
            type: 'button',
            'data-action': action,
            'data-panel-id': panel.id,
            'aria-label': action,
            title: action,
            ...(disabled ? { disabled: 'true' } : {}),
            ...extra,
          },
        });
        return b;
      };
      btns.appendChild(mini('↑', 'board-editor-panel-up', {}, index === 0));
      btns.appendChild(mini('↓', 'board-editor-panel-down', {}, index === draft.panels.length - 1));
      btns.appendChild(mini('⧉', 'board-editor-panel-duplicate', {}));
      btns.appendChild(mini('×', 'board-editor-panel-remove', {}));
      head.appendChild(btns);
      panelEl.appendChild(head);

      const rulesWrap = createEl(doc, 'div', { cls: 'pfc-board-panel-editor__rules' });
      const setRules = getSetRules(panel);
      if (setRules.length === 0) {
        rulesWrap.appendChild(createEl(doc, 'div', { cls: 'pfc-board-panel-editor__no-rules', text: '任意任务都会显示在这里' }));
      }
      for (const rule of setRules) {
        const ruleRow = createEl(doc, 'div', {
          cls: 'pfc-rule-row',
          attrs: { 'data-rule': rule, 'data-panel-id': panel.id },
        });
        const labelWrap = createEl(doc, 'div', { cls: 'pfc-rule-row__label-wrap' });
        labelWrap.appendChild(createEl(doc, 'span', { cls: 'pfc-rule-row__label', text: BOARD_RULE_LABELS[rule] }));
        if ((rule === 'includedTags' || rule === 'excludedTags') && panel.includedTagIds.length > 0 && panel.excludedTagIds.length > 0 && rule === 'includedTags') {
          // 标签匹配方式 select 放在标签输入之后（下方追加）
        }
        ruleRow.appendChild(labelWrap);
        ruleRow.appendChild(this.renderBoardRuleControl(doc, panel, rule, index));
        if (rule === 'includedTags') {
          const matchSelect = createEl(doc, 'select', {
            cls: 'pfc-field__control pfc-rule-control pfc-rule-control--mode',
            attrs: { 'data-rule-field': 'includedTagsMatch', 'aria-label': '必需标签匹配方式' },
          });
          matchSelect.appendChild(createEl(doc, 'option', { text: '匹配全部（AND）', attrs: { value: 'all' } }));
          matchSelect.appendChild(createEl(doc, 'option', { text: '匹配任一（OR）', attrs: { value: 'any' } }));
          (matchSelect as HTMLSelectElement).value = panel.includedTagsMatch ?? 'all';
          ruleRow.appendChild(matchSelect);
        }
        if (rule === 'excludedTags') {
          const matchSelect = createEl(doc, 'select', {
            cls: 'pfc-field__control pfc-rule-control pfc-rule-control--mode',
            attrs: { 'data-rule-field': 'excludedTagsMatch', 'aria-label': '排除标签匹配方式' },
          });
          matchSelect.appendChild(createEl(doc, 'option', { text: '任一匹配时排除（OR）', attrs: { value: 'any' } }));
          matchSelect.appendChild(createEl(doc, 'option', { text: '全部匹配时排除（AND）', attrs: { value: 'all' } }));
          (matchSelect as HTMLSelectElement).value = panel.excludedTagsMatch ?? 'any';
          ruleRow.appendChild(matchSelect);
        }
        ruleRow.appendChild(
          createEl(doc, 'button', {
            cls: 'pfc-icon-btn pfc-rule-row__remove',
            text: '×',
            attrs: {
              type: 'button',
              'data-action': 'board-editor-remove-rule',
              'data-rule': rule,
              'data-panel-id': panel.id,
              'aria-label': `删除规则 ${BOARD_RULE_LABELS[rule]}`,
              title: '删除规则',
            },
          }),
        );
        rulesWrap.appendChild(ruleRow);
      }
      // 添加规则：按钮 + 分组菜单（替代原生 select 的“空白框”观感）
      const addRuleOpen = state.addRulePanelId === panel.id;
      const addBtn = createEl(doc, 'button', {
        cls: `pfc-btn pfc-btn--sm pfc-board-panel-editor__add-rule-btn${addRuleOpen ? ' is-open' : ''}`,
        attrs: {
          type: 'button',
          'data-action': 'board-editor-toggle-add-rule',
          'data-panel-id': panel.id,
          'aria-expanded': addRuleOpen ? 'true' : 'false',
        },
      });
      addBtn.appendChild(createIcon(doc, 'plus', 'pfc-icon pfc-icon--sm'));
      addBtn.appendChild(createEl(doc, 'span', { text: '添加规则' }));
      rulesWrap.appendChild(addBtn);
      if (addRuleOpen) {
        const menu = createEl(doc, 'div', {
          cls: 'pfc-rule-add-menu',
          attrs: { role: 'menu', 'data-role': 'rule-add-menu', 'data-panel-id': panel.id },
        });
        let optionCount = 0;
        for (const group of BOARD_RULE_GROUPS) {
          const available = group.rules.filter((r) => {
            if (isRuleSet(panel, r)) return false;
            if (r === 'untagged' && panel.includedTagIds.length > 0) return false;
            if ((r === 'includedTags' || r === 'excludedTags') && isRuleSet(panel, 'untagged')) return false;
            return true;
          });
          if (available.length === 0) continue;
          optionCount += available.length;
          const groupEl = createEl(doc, 'div', { cls: 'pfc-rule-add-menu__group' });
          groupEl.appendChild(createEl(doc, 'span', { cls: 'pfc-rule-add-menu__title', text: group.label }));
          const items = createEl(doc, 'div', { cls: 'pfc-rule-add-menu__items' });
          for (const r of available) {
            items.appendChild(
              createEl(doc, 'button', {
                cls: 'pfc-rule-add-menu__item',
                text: BOARD_RULE_LABELS[r],
                attrs: {
                  type: 'button',
                  role: 'menuitem',
                  'data-action': 'board-editor-add-rule',
                  'data-panel-id': panel.id,
                  'data-rule': r,
                },
              }),
            );
          }
          groupEl.appendChild(items);
          menu.appendChild(groupEl);
        }
        if (optionCount === 0) {
          menu.appendChild(createEl(doc, 'div', { cls: 'pfc-rule-add-menu__empty', text: '所有可用规则都已添加' }));
        }
        rulesWrap.appendChild(menu);
      }

      // 面板内排序（SP 视图编辑器的排序规则）
      const sortRow = createEl(doc, 'div', { cls: 'pfc-board-panel-editor__sort' });
      sortRow.appendChild(createEl(doc, 'span', { cls: 'pfc-board-editor__label', text: '排序' }));
      const sortKey = panel.sortKey ?? 'manual';
      const sortSelect = createEl(doc, 'select', {
        cls: 'pfc-field__control pfc-rule-control',
        attrs: { 'data-board-panel-sort-key': 'true', 'data-panel-id': panel.id, 'aria-label': '面板内排序字段' },
      });
      for (const key of Object.keys(BOARD_SORT_LABELS) as BoardSortKey[]) {
        sortSelect.appendChild(createEl(doc, 'option', { text: BOARD_SORT_LABELS[key], attrs: { value: key } }));
      }
      (sortSelect as HTMLSelectElement).value = sortKey;
      sortRow.appendChild(sortSelect);
      const sortDir = panel.sortDir === 'desc' ? 'desc' : 'asc';
      sortRow.appendChild(
        createEl(doc, 'button', {
          cls: 'pfc-btn pfc-btn--sm pfc-board-panel-editor__sort-dir',
          text: sortKey === 'manual' ? '顺序' : sortDir === 'desc' ? '↓ 降序' : '↑ 升序',
          attrs: {
            type: 'button',
            'data-action': 'board-editor-toggle-sort-dir',
            'data-panel-id': panel.id,
            ...(sortKey === 'manual' ? { disabled: 'true' } : {}),
          },
        }),
      );
      rulesWrap.appendChild(sortRow);
      panelEl.appendChild(rulesWrap);
      sections.appendChild(panelEl);
    });
    body.appendChild(sections);
    card.appendChild(body);

    const footer = createEl(doc, 'div', { cls: 'pfc-board-editor__footer' });
    if (!state.isNew) {
      footer.appendChild(
        createEl(doc, 'button', {
          cls: `pfc-btn pfc-btn--danger${state.confirmDelete ? ' is-confirming' : ''}`,
          text: state.confirmDelete ? '确认删除视图？' : '删除视图',
          attrs: { type: 'button', 'data-action': 'board-editor-delete' },
        }),
      );
    }
    const spacer = createEl(doc, 'span', { cls: 'pfc-board-editor__spacer' });
    footer.appendChild(spacer);
    footer.appendChild(
      createEl(doc, 'button', {
        cls: 'pfc-btn',
        text: '取消',
        attrs: { type: 'button', 'data-action': 'close-board-editor' },
      }),
    );
    footer.appendChild(
      createEl(doc, 'button', {
        cls: 'pfc-btn pfc-btn--accent',
        text: '保存',
        attrs: { type: 'button', 'data-action': 'save-board-editor' },
      }),
    );
    card.appendChild(footer);
    layer.appendChild(card);
    return layer;
  }

private renderTagDialog(doc: Document): HTMLElement {
    const state = this.tagDialog as NonNullable<PfcTodoView['tagDialog']>;
    const layer = createEl(doc, 'div', {
      cls: 'pfc-modal pfc-tag-dialog',
      attrs: { 'data-role': 'tag-dialog' },
    });
    layer.appendChild(
      createEl(doc, 'div', { cls: 'pfc-modal__backdrop', attrs: { 'data-action': 'close-tag-dialog' } }),
    );
    const card = createEl(doc, 'div', {
      cls: 'pfc-modal__card pfc-sp-dialog pfc-sp-dialog--compact pfc-tag-dialog__card',
      attrs: { role: 'dialog', 'aria-modal': 'true', 'aria-label': '创建标签' },
    });
    const header = createEl(doc, 'div', { cls: 'pfc-sp-dialog__header' });
    header.appendChild(createEl(doc, 'h3', { cls: 'pfc-modal__title', text: '创建标签' }));
    const closeBtn = createEl(doc, 'button', {
      cls: 'pfc-icon-btn',
      attrs: { type: 'button', 'data-action': 'close-tag-dialog', 'aria-label': '关闭', title: '关闭' },
    });
    closeBtn.appendChild(createIcon(doc, 'x'));
    header.appendChild(closeBtn);
    card.appendChild(header);
    if (state.error) {
      card.appendChild(createEl(doc, 'div', { cls: 'pfc-board-editor__error', text: state.error }));
    }

    const nameField = createEl(doc, 'label', { cls: 'pfc-field pfc-sp-field' });
    nameField.appendChild(createEl(doc, 'span', { cls: 'pfc-field__label', text: '标题' }));
    const nameInput = createEl(doc, 'input', {
      cls: 'pfc-field__control',
      attrs: {
        type: 'text',
        'data-tag-dialog-name': 'true',
        placeholder: '标签名称（不含 #，不能含空格）',
        'aria-label': '标签名称',
        autocomplete: 'off',
        value: state.name,
      },
    });
    (nameInput as HTMLInputElement).value = state.name;
    nameField.appendChild(nameInput);
    card.appendChild(nameField);

    const categoryField = createEl(doc, 'div', { cls: 'pfc-field pfc-sp-field' });
    categoryField.appendChild(createEl(doc, 'span', { cls: 'pfc-field__label', text: '标签类型' }));
    const categoryOptions = createEl(doc, 'div', {
      cls: 'pfc-tag-category-options pfc-segmented',
      attrs: { role: 'group', 'aria-label': '标签类型' },
    });
    for (const category of TAG_CATEGORIES) {
      categoryOptions.appendChild(
        createEl(doc, 'button', {
          cls: `pfc-tag-category-option pfc-segmented__btn${state.category === category ? ' is-active' : ''}`,
          text: TAG_CATEGORY_LABELS[category],
          attrs: {
            type: 'button',
            'data-action': 'tag-dialog-category',
            'data-category': category,
            'aria-pressed': state.category === category ? 'true' : 'false',
          },
        }),
      );
    }
    categoryField.appendChild(categoryOptions);
    card.appendChild(categoryField);

    const colorField = createEl(doc, 'div', { cls: 'pfc-field pfc-sp-field' });
    colorField.appendChild(createEl(doc, 'span', { cls: 'pfc-field__label', text: '颜色' }));
    const swatches = createEl(doc, 'div', { cls: 'pfc-color-swatches', attrs: { role: 'group', 'aria-label': '标签颜色' } });
    for (const color of ENTITY_COLORS) {
      swatches.appendChild(
        createEl(doc, 'button', {
          cls: `pfc-color-swatch pfc-hue-${color}${state.color === color ? ' is-active' : ''}`,
          attrs: {
            type: 'button',
            'data-action': 'tag-dialog-color',
            'data-color': color,
            'aria-label': ENTITY_COLOR_LABELS[color],
            title: ENTITY_COLOR_LABELS[color],
            'aria-pressed': state.color === color ? 'true' : 'false',
          },
        }),
      );
    }
    colorField.appendChild(swatches);
    card.appendChild(colorField);

    const iconField = createEl(doc, 'div', { cls: 'pfc-field pfc-sp-field' });
    iconField.appendChild(createEl(doc, 'span', { cls: 'pfc-field__label', text: '图标' }));
    const iconInput = createEl(doc, 'input', {
      cls: 'pfc-field__control',
      attrs: {
        type: 'text',
        'data-tag-dialog-icon': 'true',
        placeholder: 'Lucide 图标名（可选）',
        'aria-label': '标签图标',
        maxlength: '40',
        value: state.icon,
      },
    });
    (iconInput as HTMLInputElement).value = state.icon;
    iconField.appendChild(iconInput);
    const iconPickerRow = createEl(doc, 'div', { cls: 'pfc-icon-field' });
    const iconPreview = createEl(doc, 'span', {
      cls: 'pfc-icon-field__preview',
      attrs: { 'aria-hidden': 'true' },
    });
    appendEntityIcon(doc, iconPreview, state.icon || null, 'pfc-icon');
    iconPickerRow.appendChild(iconPreview);
    iconPickerRow.appendChild(
      createEl(doc, 'button', {
        cls: 'pfc-btn pfc-btn--sm',
        text: state.icon ? '更换图标' : '从图标库选择',
        attrs: { type: 'button', 'data-action': 'icon-picker-open', 'data-target': 'tag-dialog' },
      }),
    );
    if (state.icon) {
      iconPickerRow.appendChild(
        createEl(doc, 'button', {
          cls: 'pfc-btn pfc-btn--sm pfc-btn--ghost',
          text: '清除',
          attrs: { type: 'button', 'data-action': 'tag-dialog-icon-clear' },
        }),
      );
    }
    iconField.appendChild(iconPickerRow);
    const iconPicks = createEl(doc, 'div', {
      cls: 'pfc-tag-icon-picks',
      attrs: { role: 'group', 'aria-label': '常用图标' },
    });
    for (const [iconName, label] of [
      ['zap', '紧急'], ['alert-circle', '重要'], ['star', '星标'], ['book-open', '阅读'],
      ['briefcase', '工作'], ['heart', '生活'], ['home', '家庭'], ['shopping-cart', '购物'],
    ] as [string, string][]) {
      const pickBtn = createEl(doc, 'button', {
        cls: `pfc-icon-pick${state.icon === iconName ? ' is-active' : ''}`,
        attrs: {
          type: 'button',
          'data-action': 'tag-dialog-icon-pick',
          'data-icon': iconName,
          'aria-label': `使用图标 ${label}`,
          title: label,
          'aria-pressed': state.icon === iconName ? 'true' : 'false',
        },
      });
      pickBtn.appendChild(createIcon(doc, iconName, 'pfc-icon pfc-icon--sm'));
      iconPicks.appendChild(pickBtn);
    }
    iconField.appendChild(iconPicks);
    card.appendChild(iconField);

    const actions = createEl(doc, 'div', { cls: 'pfc-sp-dialog__footer' });
    actions.appendChild(
      createEl(doc, 'button', {
        cls: 'pfc-btn',
        text: '取消',
        attrs: { type: 'button', 'data-action': 'close-tag-dialog' },
      }),
    );
    actions.appendChild(
      createEl(doc, 'button', {
        cls: 'pfc-btn pfc-btn--accent',
        text: '保存',
        attrs: { type: 'button', 'data-action': 'save-tag-dialog' },
      }),
    );
    card.appendChild(actions);
    layer.appendChild(card);
    return layer;
  }

  private renderBoardMenu(doc: Document): HTMLElement {
    const state = this.boardMenu as NonNullable<PfcTodoView['boardMenu']>;
    const menu = createEl(doc, 'div', {
      cls: 'pfc-context-menu pfc-board-menu',
      attrs: { role: 'menu', 'data-role': 'board-menu', 'aria-label': '视图操作' },
    });
    menu.style.left = `${state.x}px`;
    menu.style.top = `${state.y}px`;
    const item = (label: string, action: string, icon: string, danger = false): void => {
      const btn = createEl(doc, 'button', {
        cls: `pfc-context-menu__item${danger ? ' pfc-context-menu__item--danger' : ''}`,
        attrs: { type: 'button', 'data-action': action, 'data-board-id': state.boardId },
      });
      btn.appendChild(createIcon(doc, icon, 'pfc-icon pfc-icon--sm'));
      btn.appendChild(createEl(doc, 'span', { cls: 'pfc-context-menu__item-label', text: label }));
      menu.appendChild(btn);
    };
    item('编辑视图', 'edit-board-from-menu', 'pencil');
    item('复制视图', 'duplicate-board', 'copy');
    item('删除视图', 'delete-board', 'trash-2', true);
    return menu;
  }

  private renderBoardDeleteConfirm(doc: Document): HTMLElement {
    const boardId = this.boardDeleteConfirmId as string;
    const board = this.boardCfgs().find((b) => b.id === boardId);
    const layer = createEl(doc, 'div', { cls: 'pfc-modal pfc-board-delete-dialog', attrs: { 'data-role': 'board-delete-dialog' } });
    layer.appendChild(
      createEl(doc, 'div', { cls: 'pfc-modal__backdrop', attrs: { 'data-action': 'cancel-board-delete' } }),
    );
    const card = createEl(doc, 'div', {
      cls: 'pfc-modal__card',
      attrs: { role: 'dialog', 'aria-modal': 'true', 'aria-label': '删除视图' },
    });
    card.appendChild(createEl(doc, 'h3', { cls: 'pfc-modal__title', text: '删除视图' }));
    card.appendChild(
      createEl(doc, 'div', { cls: 'pfc-modal__desc', text: `您确实要删除此视图「${board?.title ?? ''}」吗？` }),
    );
    const actions = createEl(doc, 'div', { cls: 'pfc-modal__actions' });
    actions.appendChild(
      createEl(doc, 'button', { cls: 'pfc-btn', text: '取消', attrs: { type: 'button', 'data-action': 'cancel-board-delete' } }),
    );
    actions.appendChild(
      createEl(doc, 'button', {
        cls: 'pfc-btn pfc-btn--danger',
        text: '删除',
        attrs: { type: 'button', 'data-action': 'confirm-board-delete' },
      }),
    );
    card.appendChild(actions);
    layer.appendChild(card);
    return layer;
  }

  private openCreateBoardEditor(): void {
    const draft = newBoardCfg();
    this.boardEditor = {
      draft,
      isNew: true,
      originalId: null,
      confirmDelete: false,
      openPanelIds: new Set(),
      error: null,
      tagDrafts: {},
      addRulePanelId: null,
    };
    this.boardMenu = null;
    this.contextMenu = null;
    this.viewPanelOpen = false;
    this.focusAfterRender = '[data-board-editor-title]';
    this.render();
  }

  private openEditBoardEditor(board: BoardCfg, openPanelId?: string): void {
    this.boardEditor = {
      draft: cloneBoard(board),
      isNew: false,
      originalId: board.id,
      confirmDelete: false,
      openPanelIds: new Set(openPanelId ? [openPanelId] : []),
      error: null,
      tagDrafts: {},
      addRulePanelId: null,
    };
    this.boardMenu = null;
    this.contextMenu = null;
    this.viewPanelOpen = false;
    this.render();
  }

  private openBoardMenuFor(el: HTMLElement, boardId: string): void {
    if (!boardId) return;
    const rect = typeof el.getBoundingClientRect === 'function' ? el.getBoundingClientRect() : null;
    const win = this.doc?.defaultView;
    const vw = win?.innerWidth ?? 1024;
    const vh = win?.innerHeight ?? 768;
    // 先记录按钮在视口中的位置；真实挂载后再由 alignBoardMenu 按菜单实测尺寸校正，
    // 这样无论浮层的包含块是 .pfc-app 还是 Obsidian 的 workspace-leaf 都能紧贴按钮。
    const anchor = {
      left: rect?.left ?? 170,
      right: rect?.right ?? 200,
      top: rect?.top ?? 60,
      bottom: rect?.bottom ?? 84,
    };
    const x = Math.max(8, Math.min(anchor.right + 6, vw - 248));
    const y = Math.max(8, Math.min(anchor.top - 4, vh - 148));
    this.boardMenu = { boardId, x, y, anchor };
    this.contextMenu = null;
    this.focusAfterRender = null;
    this.render();
  }

  /** 将视图「更多操作」菜单贴近触发按钮：优先右侧顶边对齐，空间不足翻左侧或下方，并夹在视口内。 */
  private alignBoardMenu(menuEl: HTMLElement): void {
    if (!this.boardMenu) return;
    const rect = menuEl.getBoundingClientRect();
    if (!rect.width || !rect.height) return; // 测试环境无布局，使用初始坐标
    const win = this.doc?.defaultView;
    const vw = win?.innerWidth ?? 1024;
    const vh = win?.innerHeight ?? 768;
    const anchor = this.boardMenu.anchor ?? {
      left: this.boardMenu.x,
      right: this.boardMenu.x,
      top: this.boardMenu.y,
      bottom: this.boardMenu.y,
    };
    const curLeft = parseFloat(menuEl.style.left) || 0;
    const curTop = parseFloat(menuEl.style.top) || 0;
    const mw = rect.width;
    const mh = rect.height;
    let vx = anchor.right + 6;
    let vy = anchor.top - 4;
    if (vx + mw > vw - 8) {
      if (anchor.left - mw - 6 >= 8) {
        vx = anchor.left - mw - 6;
      } else {
        vx = Math.max(8, Math.min(anchor.left, vw - mw - 8));
        vy = anchor.bottom + 4;
      }
    }
    vx = Math.max(8, Math.min(vx, vw - mw - 8));
    if (vy + mh > vh - 8) vy = vh - mh - 8;
    vy = Math.max(8, vy);
    menuEl.style.left = `${curLeft + (vx - rect.left)}px`;
    menuEl.style.top = `${curTop + (vy - rect.top)}px`;
  }

  private async saveBoardEditor(): Promise<void> {
    const ed = this.boardEditor;
    if (!ed) return;
    // 以 DOM 当前值为准（用户可能正在编辑未失焦的输入框）
    const root = this.rootEl;
    const titleInput = root?.querySelector('[data-board-editor-title]') as HTMLInputElement | null;
    if (titleInput) ed.draft.title = titleInput.value;
    for (const input of Array.from(root?.querySelectorAll<HTMLInputElement>('[data-board-panel-title]') ?? [])) {
      const panel = ed.draft.panels.find((p) => p.id === input.dataset.panelId);
      if (panel) panel.title = input.value;
    }
    const title = (ed.draft.title ?? '').trim();
    if (!title) {
      ed.error = '请输入视图标题';
      this.render();
      return;
    }
    if (ed.draft.panels.some((p) => !p.title.trim())) {
      ed.error = '每个列/分区都需要标题';
      this.render();
      return;
    }
    const isBoard = getBoardLayout(ed.draft) === 'board';
    const rawCandidate = cloneBoard(ed.draft);
    rawCandidate.title = title;
    rawCandidate.cols = isBoard ? Math.max(2, rawCandidate.cols) : 1;
    const candidate = sanitizeBoardCfg(rawCandidate);
    if (!candidate) return;
    const boards = this.boardCfgs();
    const nextBoards = ed.isNew
      ? [...boards, candidate]
      : boards.map((b) => (b.id === ed.originalId ? candidate : b));
    try {
      await this.services.preferences.updateSettings({ boardCfgs: nextBoards });
    } catch (err) {
      ed.error = `保存视图失败：${this.errorMessage(err)}`;
      this.render();
      return;
    }
    const wasNew = ed.isNew;
    this.boardEditor = null;
    this.activeBoardId = candidate.id;
    this.filter = { scope: 'board', project: null, tag: null };
    this.viewPanelOpen = false;
    this.addBoardPanelId = null;
    this.selectedId = null;
    this.selectedIds.clear();
    this.mobileSidebarOpen = false;
    this.showSnackbar(wasNew ? `已创建视图「${candidate.title}」` : `已保存视图「${candidate.title}」`);
    this.render();
  }

  private async deleteBoardById(boardId: string): Promise<void> {
    const boards = this.boardCfgs();
    const target = boards.find((b) => b.id === boardId);
    if (!target) return;
    const next = boards.filter((b) => b.id !== boardId);
    try {
      await this.services.preferences.updateSettings({ boardCfgs: next });
    } catch (err) {
      this.showError(`删除视图失败：${this.errorMessage(err)}`);
      return;
    }
    if (this.boardEditor?.originalId === boardId) this.boardEditor = null;
    if (this.activeBoardId === boardId || !next.some((b) => b.id === this.activeBoardId)) {
      this.activeBoardId = next[0]?.id ?? null;
    }
    if (this.filter.scope === 'board' && next.length === 0) {
      this.filter = { scope: 'board', project: null, tag: null };
    }
    this.boardMenu = null;
    this.boardDeleteConfirmId = null;
    this.showSnackbar(`已删除视图「${target.title}」`);
    this.render();
  }

  private async setActiveBoardLayout(board: BoardCfg, layout: BoardLayout): Promise<void> {
    const next = setBoardLayout(board, layout);
    const boards = this.boardCfgs().map((b) => (b.id === board.id ? next : b));
    try {
      await this.services.preferences.updateSettings({ boardCfgs: boards });
    } catch (err) {
      this.showError(`切换布局失败：${this.errorMessage(err)}`);
      return;
    }
    this.showSnackbar(layout === 'board' ? '已切换为看板布局' : '已切换为列表布局');
    this.render();
  }

  /** 视图引用了尚不存在的标签时，一键创建（默认视图标签带固定颜色/图标/系统标记）。 */
  private async createMissingBoardTags(namesRaw: string): Promise<void> {
    const names = namesRaw
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (names.length === 0) return;
    await this.ensureTagEntities(names);
    // ensureTagEntities 不标记 system 以外的系统标记逻辑已覆盖默认视图标签
    this.showSnackbar(`已创建标签：${names.join('、')}`);
    this.render();
  }

  private openTagDialog(opts: { taskId?: string | null; presetName?: string } = {}): void {
    const color = ENTITY_COLORS[Math.floor(Math.random() * ENTITY_COLORS.length)];
    this.entityDialog = null;
    this.tagDialog = {
      name: opts.presetName ?? '',
      color,
      category: 'topic',
      icon: '',
      taskId: opts.taskId ?? null,
    };
    this.render();
    this.focusAfterRender = '[data-tag-dialog-name]';
  }

  private async saveTagDialog(): Promise<void> {
    const state = this.tagDialog;
    if (!state) return;
    const root = this.rootEl;
    const nameInput = root?.querySelector('[data-tag-dialog-name]') as HTMLInputElement | null;
    const iconInput = root?.querySelector('[data-tag-dialog-icon]') as HTMLInputElement | null;
    const rawName = (nameInput?.value ?? state.name).trim().replace(/^#+/, '');
    const iconInputRaw = (iconInput?.value ?? state.icon).trim();
    const rawIcon = normalizeEntityIcon(iconInputRaw);
    if (!rawName) {
      state.error = '请输入标签名称';
      this.render();
      return;
    }
    if (iconInputRaw && !rawIcon) {
      state.error = '图标只能使用 Lucide 图标名（如 star、book-open）';
      this.render();
      return;
    }
    if (/\s/.test(rawName)) {
      state.error = '标签不能包含空白（Obsidian 标签不支持空格）';
      this.render();
      return;
    }
    const entities = this.settings().tagEntities ?? [];
    if (entities.some((e) => e.name === rawName)) {
      state.error = `标签 #${rawName} 已存在`;
      this.render();
      return;
    }
    const entity: TagEntity = {
      name: rawName,
      color: state.color,
      category: state.category,
      ...(rawIcon ? { icon: rawIcon } : {}),
    };
    try {
      await this.services.preferences.updateSettings({ tagEntities: [...entities, entity] });
    } catch (err) {
      state.error = `保存标签失败：${this.errorMessage(err)}`;
      this.render();
      return;
    }
    const taskId = state.taskId;
    this.tagDialog = null;
    if (taskId) {
      const task = this.findTask(taskId);
      if (task && !task.tags.includes(rawName)) {
        await this.runUndoable(`已添加标签 #${rawName}`, () =>
          this.services.taskStore.updateTask(taskId, { tags: [...task.tags, rawName] }),
        );
        return;
      }
    }
    this.showSnackbar(`已创建标签 #${rawName}`);
    this.render();
  }

  private async saveProjectCreateDialog(): Promise<void> {
    const state = this.projectCreateDialog;
    if (!state) return;
    const input = this.rootEl?.querySelector('[data-project-create-name]') as HTMLInputElement | null;
    const name = (input?.value ?? state.name).trim();
    if (!name) {
      state.error = '请输入项目名称';
      this.render();
      return;
    }
    const existing = this.settings().projectEntities ?? [];
    if (existing.some((e) => e.name === name) || this.entityNames('project').includes(name)) {
      state.error = `项目已存在：${name}`;
      this.render();
      return;
    }
    const color = state.color;
    const icon = normalizeEntityIcon(state.icon);
    const folderEl = this.rootEl?.querySelector('[data-project-create-folder]') as HTMLSelectElement | null;
    const folderId = folderEl?.value || state.folderId || '';
    const validFolder = (this.settings().projectFolders ?? []).some((f) => f.id === folderId) ? folderId : '';
    const startEl = this.rootEl?.querySelector('[data-project-create-start]') as HTMLInputElement | null;
    const dueEl = this.rootEl?.querySelector('[data-project-create-due]') as HTMLInputElement | null;
    const statusEl = this.rootEl?.querySelector('[data-project-create-status]') as HTMLSelectElement | null;
    const tagsEl = this.rootEl?.querySelector('[data-project-create-tags]') as HTMLInputElement | null;
    const startDate = normalizeProjectDate(startEl?.value ?? state.startDate);
    const dueDate = normalizeProjectDate(dueEl?.value ?? state.dueDate);
    const status = normalizeProjectStatus(statusEl?.value) ?? state.status;
    const tags = normalizeProjectTags(tagsEl?.value ?? state.tags);
    const base: ProjectEntity = { name, color, archived: false, status: 'active' };
    const entity = applyProjectStatus(base, status);
    if (icon) entity.icon = icon;
    if (validFolder) entity.folderId = validFolder;
    if (startDate) entity.startDate = startDate;
    if (dueDate) entity.dueDate = dueDate;
    if (tags.length > 0) entity.tags = tags;
    this.projectCreateDialog = null;
    await this.saveSettings(
      { projectEntities: [...existing, entity] },
      `已新建项目「${name}」`,
    );
  }

  private async saveFolderDialog(): Promise<void> {
    const state = this.folderDialog;
    if (!state) return;
    const titleInput = this.rootEl?.querySelector('[data-folder-title]') as HTMLInputElement | null;
    const parentSelect = this.rootEl?.querySelector('[data-folder-parent]') as HTMLSelectElement | null;
    const title = (titleInput?.value ?? state.title).trim();
    const parentIdRaw = (parentSelect?.value ?? state.parentId) || '';
    const folders = this.settings().projectFolders ?? [];
    if (!title) {
      state.error = '请输入文件夹名称';
      this.render();
      return;
    }
    if (state.mode === 'edit' && state.folderId) {
      const forbidden = this.folderDescendantIds(folders, state.folderId);
      if (parentIdRaw && forbidden.has(parentIdRaw)) {
        state.error = '不能把文件夹移动到自身或其子文件夹下';
        this.render();
        return;
      }
    }
    const parentId = parentIdRaw && folders.some((f) => f.id === parentIdRaw) ? parentIdRaw : null;
    const duplicate = folders.some((f) => f.id !== state.folderId && (f.parentId ?? null) === parentId && f.title.toLowerCase() === title.toLowerCase());
    if (duplicate) {
      state.error = '同一父文件夹下已存在同名文件夹';
      this.render();
      return;
    }
    let next: ProjectFolder[];
    let msg: string;
    if (state.mode === 'edit' && state.folderId) {
      next = folders.map((f) => (f.id === state.folderId ? { ...f, title, parentId } : f));
      msg = `已保存文件夹「${title}」`;
    } else {
      const id = `pf_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
      next = [...folders, { id, title, parentId }];
      msg = `已新建项目文件夹「${title}」`;
    }
    this.folderDialog = null;
    await this.saveSettings({ projectFolders: next }, msg);
  }

  private async deleteFolderFromDialog(): Promise<void> {
    const state = this.folderDialog;
    if (!state || state.mode !== 'edit' || !state.folderId) return;
    const folders = this.settings().projectFolders ?? [];
    const target = folders.find((f) => f.id === state.folderId);
    if (!target) {
      this.folderDialog = null;
      this.render();
      return;
    }
    const nextFolders = folders
      .filter((f) => f.id !== target.id)
      .map((f) => (f.parentId === target.id ? { ...f, parentId: target.parentId } : f));
    const nextEntities = (this.settings().projectEntities ?? []).map((e) => {
      if (e.folderId !== target.id) return e;
      const copy = { ...e };
      delete copy.folderId;
      return copy;
    });
    this.folderDialog = null;
    this.collapsedFolders.delete(target.id);
    await this.saveSettings(
      { projectFolders: nextFolders, projectEntities: nextEntities },
      `已删除文件夹「${target.title}」（项目已移到根级）`,
    );
  }

  private mutateBoardEditorPanel(
    panelId: string,
    mutator: (panel: BoardPanelCfg) => BoardPanelCfg,
    rerender = true,
  ): void {
    const ed = this.boardEditor;
    if (!ed) return;
    const idx = ed.draft.panels.findIndex((p) => p.id === panelId);
    if (idx < 0) return;
    ed.draft.panels[idx] = mutator(ed.draft.panels[idx]);
    if (rerender) this.render();
  }

  private async addBoardRuleTag(panelId: string, rule: 'includedTags' | 'excludedTags', raw: string): Promise<void> {
    const ed = this.boardEditor;
    if (!ed) return;
    let tag = raw.trim().replace(/^#+/, '');
    if (!tag) return;
    if (/\s/.test(tag)) {
      ed.error = '标签不能包含空白';
      this.render();
      return;
    }
    ed.error = null;
    ed.tagDrafts[`${panelId}:${rule}`] = '';
    // 新增规则标签时若标签实体不存在，一并创建（对齐 SP 规则编辑器“创建标签”）
    if (!this.existingTagSet().has(tag)) {
      await this.ensureTagEntities([tag]);
    }
    this.mutateBoardEditorPanel(panelId, (panel) => {
      const isIncluded = rule === 'includedTags';
      const list = isIncluded ? panel.includedTagIds : panel.excludedTagIds;
      if (!list.includes(tag)) list.push(tag);
      return { ...panel, ...(isIncluded ? { includedTagIds: list, excludedTagIds: panel.excludedTagIds.filter((x) => x !== tag) } : { excludedTagIds: list, includedTagIds: panel.includedTagIds }) };
    });
  }

  private applyRuleFieldChange(panelId: string, field: string, rawValue: string): void {
    this.mutateBoardEditorPanel(panelId, (panel) => {
      const next: BoardPanelCfg = { ...panel };
      switch (field) {
        case 'projectIds':
          next.projectIds = [rawValue];
          break;
        case 'includedTagsMatch':
          next.includedTagsMatch = rawValue === 'any' ? 'any' : 'all';
          break;
        case 'excludedTagsMatch':
          next.excludedTagsMatch = rawValue === 'all' ? 'all' : 'any';
          break;
        case 'plannedDate':
          delete next.dueState;
          if (rawValue === 'scheduled') next.scheduledState = 'scheduled';
          else if (rawValue === 'unscheduled') next.scheduledState = 'unscheduled';
          else {
            next.dueState = rawValue as TaskDateRule;
            next.scheduledState = 'all';
          }
          break;
        case 'deadlineState':
          next.deadlineState = rawValue as TaskDateRule;
          break;
        case 'taskDoneState':
          next.taskDoneState = rawValue === 'done' ? 'done' : rawValue === 'undone' ? 'undone' : 'all';
          break;
        case 'priorityRule':
          next.priorityRule = rawValue as Priority | 'none';
          break;
        case 'estimateRule':
          next.estimateRule = rawValue === 'none' ? 'none' : Number(rawValue) || 30;
          break;
        case 'timeSpentRule':
          next.timeSpentRule = rawValue === 'none' ? 'none' : Number(rawValue) || 30;
          break;
        default:
          break;
      }
      return next;
    });
  }

  private alignContextMenu(menuEl: HTMLElement): void {
    if (!this.contextMenu) return;
    const rect = menuEl.getBoundingClientRect();
    if (!rect.width || !rect.height) return; // 测试环境无布局，跳过
    const curLeft = parseFloat(menuEl.style.left) || 0;
    const curTop = parseFloat(menuEl.style.top) || 0;
    const dx = this.contextMenu.x - rect.left;
    const dy = this.contextMenu.y - rect.top;
    if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5) {
      menuEl.style.left = `${curLeft + dx}px`;
      menuEl.style.top = `${curTop + dy}px`;
    }
  }

  private renderContextMenu(doc: Document, task: Task, state: ContextMenuState): HTMLElement {
    // 对齐 SP / 原生右键菜单：紧凑单列菜单 + 右侧二级子菜单 + 视口边缘自动回弹定位
    const taskRect = this.rootEl?.getBoundingClientRect();
    const rightBound = this.rootEl?.clientWidth
      ? (taskRect && taskRect.width > 0 ? taskRect.right : doc.documentElement?.clientWidth || 1280)
      : doc.documentElement?.clientWidth || 1280;
    const flip = state.x + 232 + 248 > rightBound - 8;
    const menu = createEl(doc, 'div', {
      cls: `pfc-context-menu${flip ? ' is-flip' : ''}`,
      attrs: {
        role: 'menu',
        'data-role': 'context-menu',
        'data-task-id': task.pfcId,
        'aria-label': '任务快捷菜单',
      },
    });
    menu.style.left = `${state.x}px`;
    menu.style.top = `${state.y}px`;

    const titleRow = createEl(doc, 'div', { cls: 'pfc-context-menu__title' });
    const titleText = createEl(doc, 'span', { cls: 'pfc-context-menu__title-text', text: task.title });
    titleRow.appendChild(titleText);
    menu.appendChild(titleRow);

    const body = createEl(doc, 'div', { cls: 'pfc-context-menu__body' });
    menu.appendChild(createEl(doc, 'div', { cls: 'pfc-context-menu__divider' }));
    menu.appendChild(body);

    const addItem = (
      label: string,
      action: string,
      icon: string,
      opts: { danger?: boolean; value?: string } = {},
    ): HTMLElement => {
      const btn = createEl(doc, 'button', {
        cls: `pfc-context-menu__item${opts.danger ? ' pfc-context-menu__item--danger' : ''}`,
        attrs: { type: 'button', 'data-ctx-action': action, role: 'menuitem' },
      });
      btn.appendChild(createIcon(doc, icon, 'pfc-icon pfc-icon--sm pfc-context-menu__ico'));
      btn.appendChild(createEl(doc, 'span', { cls: 'pfc-context-menu__item-label', text: label }));
      if (opts.value) {
        btn.appendChild(createEl(doc, 'span', { cls: 'pfc-context-menu__value', text: opts.value }));
      }
      body.appendChild(btn);
      return btn;
    };
    const addDivider = (): void => {
      body.appendChild(createEl(doc, 'div', { cls: 'pfc-context-menu__divider' }));
    };
    const addSubmenuRow = (key: string, label: string, icon: string, value: string): void => {
      const active = this.contextSubmenu === key;
      const btn = createEl(doc, 'button', {
        cls: `pfc-context-menu__item pfc-context-menu__subtrigger${active ? ' is-active' : ''}`,
        attrs: {
          type: 'button',
          'data-ctx-submenu': key,
          role: 'menuitem',
          'aria-haspopup': 'menu',
          'aria-expanded': active ? 'true' : 'false',
        },
      });
      btn.appendChild(createIcon(doc, icon, 'pfc-icon pfc-icon--sm pfc-context-menu__ico'));
      btn.appendChild(createEl(doc, 'span', { cls: 'pfc-context-menu__item-label', text: label }));
      if (value) btn.appendChild(createEl(doc, 'span', { cls: 'pfc-context-menu__value', text: value }));
      btn.appendChild(createIcon(doc, 'chevron-right', 'pfc-icon pfc-icon--sm pfc-context-menu__chevron'));
      body.appendChild(btn);
    };

    // 1) 高频任务动作
    addItem(task.done ? '取消完成' : '完成', 'toggle-done', task.done ? 'rotate-ccw' : 'check');
    addItem(
      this.settings().timerTaskId === task.pfcId ? '暂停计时' : '开始计时',
      'toggle-timer',
      this.settings().timerTaskId === task.pfcId ? 'pause' : 'play',
    );
    addItem('开始专注时段', 'start-focus', 'timer');
    addItem('添加子任务', 'add-subtask', 'list-plus');
    addItem('复制任务', 'duplicate', 'copy');
    addDivider();

    // 2) 二级属性子菜单
    const today = this.today();
    const scheduleSummary = !task.scheduled
      ? '未计划'
      : task.scheduled === today
        ? '今天'
        : task.scheduled === addDays(today, 1)
          ? '明天'
          : task.scheduled;
    const prioLabel = task.priority ? PRIORITY_LABELS[task.priority] : '无';
    addSubmenuRow('schedule', '计划日期', 'calendar', scheduleSummary);
    addSubmenuRow('priority', '优先级', 'flag', prioLabel);
    addSubmenuRow('tags', '标签', 'tag', task.tags.length > 0 ? `${task.tags.length} 个` : '无');
    addSubmenuRow('estimate', '预估时长', 'clock', taskEstimate(task) > 0 ? formatMinutes(taskEstimate(task)) : '未设置');
    addSubmenuRow('project', '项目', 'folder', task.project || '无项目');
    const taskSections = sectionsForProject(this.settings().sections ?? [], task.project);
    if (taskSections.length > 0) {
      addSubmenuRow('section', '分组', 'layers', this.sectionTitle(task.sectionId ?? '') || '无分组');
    }
    addSubmenuRow('reorder', '排序', 'arrow-up-down', '');
    addDivider();

    // 3) 其它动作
    addItem('打开详情', 'open-drawer', 'panel-right');
    addItem(task.wontDo === true ? '取消“不做”并恢复' : '标记为不做', 'wont-do', 'ban');
    addDivider();
    addItem('删除任务', 'delete', 'trash-2', { danger: true });

    // 二级子菜单面板（默认隐藏；点击主菜单对应行展开）
    const makePanel = (key: string, title: string): HTMLElement => {
      const active = this.contextSubmenu === key;
      const panel = createEl(doc, 'div', {
        cls: `pfc-context-menu__subpanel${active ? ' is-open' : ''}`,
        attrs: { 'data-panel': key, role: 'menu', 'aria-label': title },
      });
      panel.appendChild(createEl(doc, 'div', { cls: 'pfc-context-menu__subpanel-title', text: title }));
      menu.appendChild(panel);
      return panel;
    };
    const choice = (
      parent: HTMLElement,
      label: string,
      action: string,
      attrs: Record<string, string> = {},
      active = false,
    ): void => {
      const btn = createEl(doc, 'button', {
        cls: `pfc-context-menu__choice${active ? ' is-active' : ''}`,
        text: label,
        attrs: { type: 'button', 'data-ctx-action': action, role: 'menuitemradio', 'aria-checked': active ? 'true' : 'false', ...attrs },
      });
      parent.appendChild(btn);
    };

    // 计划日期
    const schedulePanel = makePanel('schedule', '计划日期');
    const dateChoices = createEl(doc, 'div', { cls: 'pfc-context-menu__choices' });
    const sToday = today;
    const sTomorrow = addDays(today, 1);
    const sNextWeek = addDays(today, 7);
    for (const [value, label, active] of [
      ['today', '今天', task.scheduled === sToday],
      ['tomorrow', '明天', task.scheduled === sTomorrow],
      ['next-week', '下周', task.scheduled === sNextWeek],
    ] as const) {
      choice(dateChoices, label, 'set-date', { 'data-value': value }, active);
    }
    schedulePanel.appendChild(dateChoices);
    const dateField = createEl(doc, 'div', { cls: 'pfc-context-menu__field' });
    dateField.appendChild(createEl(doc, 'span', { cls: 'pfc-context-menu__field-label', text: '指定日期' }));
    const dateInput = createEl(doc, 'input', {
      cls: 'pfc-field__control pfc-context-menu__date',
      attrs: { type: 'date', 'data-ctx-date': 'scheduled', 'aria-label': '选择计划日期' },
    });
    (dateInput as HTMLInputElement).value = task.scheduled ?? '';
    dateField.appendChild(dateInput);
    if (task.scheduled) {
      dateField.appendChild(
        createEl(doc, 'button', {
          cls: 'pfc-btn pfc-btn--sm',
          text: '清除计划日期',
          attrs: { type: 'button', 'data-ctx-action': 'clear-scheduled' },
        }),
      );
    }
    schedulePanel.appendChild(dateField);

    // 优先级
    const prioPanel = makePanel('priority', '优先级');
    const prioChoices = createEl(doc, 'div', { cls: 'pfc-context-menu__choices' });
    const prioOptions: [string, string][] = [['', '无'], ['low', '低'], ['medium', '中'], ['high', '高']];
    for (const [value, label] of prioOptions) {
      const active = (task.priority ?? '') === value;
      choice(
        prioChoices,
        label,
        'set-priority',
        { 'data-value': value, 'aria-pressed': active ? 'true' : 'false' },
        active,
      );
    }
    prioPanel.appendChild(prioChoices);

    // 标签：全部标签 chips + 新标签输入
    const tagsPanel = makePanel('tags', '标签');
    const allTags = this.tagNames();
    const allChips = createEl(doc, 'div', { cls: 'pfc-context-menu__tags' });
    for (const tag of allTags) {
      const active = task.tags.includes(tag);
      const chip = createEl(doc, 'button', {
        cls: `pfc-chip pfc-chip--toggle${active ? ' is-active' : ''}`,
        attrs: {
          type: 'button',
          'data-ctx-action': 'toggle-tag',
          'data-tag': tag,
          'aria-pressed': active ? 'true' : 'false',
        },
      });
      chip.appendChild(createEl(doc, 'span', { text: `#${tag}` }));
      allChips.appendChild(chip);
    }
    if (allTags.length === 0) {
      allChips.appendChild(createEl(doc, 'span', { cls: 'pfc-context-menu__hint', text: '暂无标签' }));
    }
    tagsPanel.appendChild(allChips);
    const newTagRow = createEl(doc, 'div', { cls: 'pfc-context-menu__tag-new' });
    const newTagInput = createEl(doc, 'input', {
      cls: 'pfc-field__control pfc-context-menu__inline-input',
      attrs: {
        type: 'text',
        'data-ctx-new-tag': 'true',
        placeholder: '输入新标签，回车添加',
        'aria-label': '添加新标签',
      },
    });
    newTagRow.appendChild(newTagInput);
    newTagRow.appendChild(
      createEl(doc, 'button', {
        cls: 'pfc-btn pfc-btn--sm',
        text: '添加',
        attrs: { type: 'button', 'data-ctx-action': 'add-new-tag' },
      }),
    );
    tagsPanel.appendChild(newTagRow);

    // 预估时长
    const estPanel = makePanel('estimate', '预估时长');
    const estChoices = createEl(doc, 'div', { cls: 'pfc-context-menu__choices' });
    for (const [value, label] of [
      ['15', '15 分钟'],
      ['30', '30 分钟'],
      ['60', '1 小时'],
      ['120', '2 小时'],
      ['0', '清除预估'],
    ] as const) {
      const active = value === '0' ? !taskEstimate(task) : taskEstimate(task) === Number(value);
      choice(estChoices, label, 'set-estimate', { 'data-value': value }, active);
    }
    estPanel.appendChild(estChoices);

    // 项目
    const projPanel = makePanel('project', '项目');
    const projField = createEl(doc, 'div', { cls: 'pfc-context-menu__field' });
    const projSelect = createEl(doc, 'select', {
      cls: 'pfc-field__control pfc-context-menu__select',
      attrs: { 'data-ctx-project': 'true', 'aria-label': '移动到项目' },
    });
    projSelect.appendChild(createEl(doc, 'option', { text: '无项目', attrs: { value: '' } }));
    for (const project of this.projectNames()) {
      projSelect.appendChild(createEl(doc, 'option', { text: project, attrs: { value: project } }));
    }
    (projSelect as HTMLSelectElement).value = task.project ?? '';
    projField.appendChild(projSelect);
    projPanel.appendChild(projField);

    // 分组
    if (taskSections.length > 0) {
      const secPanel = makePanel('section', '分组');
      const secChoices = createEl(doc, 'div', { cls: 'pfc-context-menu__choices' });
      const current = task.sectionId ?? '';
      choice(secChoices, '无分组', 'set-section', { 'data-section-id': '' }, current === '');
      for (const sec of taskSections) {
        choice(secChoices, sec.title, 'set-section', { 'data-section-id': sec.id }, current === sec.id);
      }
      secPanel.appendChild(secChoices);
    }

    // 排序
    const reorderPanel = makePanel('reorder', '排序');
    const reorderChoices = createEl(doc, 'div', { cls: 'pfc-context-menu__choices' });
    const reorderOptions: [string, string, string][] = [
      ['top', '置顶', 'chevrons-up'],
      ['up', '上移', 'arrow-up'],
      ['down', '下移', 'arrow-down'],
      ['bottom', '置底', 'chevrons-down'],
    ];
    for (const [value, label, icon] of reorderOptions) {
      const btn = createEl(doc, 'button', {
        cls: 'pfc-context-menu__choice',
        attrs: { type: 'button', 'data-ctx-action': 'move-task', 'data-value': value, role: 'menuitem' },
      });
      btn.appendChild(createIcon(doc, icon, 'pfc-icon pfc-icon--sm'));
      btn.appendChild(createEl(doc, 'span', { text: label }));
      reorderChoices.appendChild(btn);
    }
    reorderPanel.appendChild(reorderChoices);

    return menu;
  }
  private isGroupCollapsed(group: TaskGroup): boolean {
    const explicit = this.collapsedGroups.get(group.id);
    if (explicit !== undefined) return explicit;
    return group.kind === 'done';
  }

  private renderList(container: HTMLElement, doc: Document, built: BuiltView): void {
    if (this.searchQuery.trim() === '') {
      if (this.filter.scope === 'planned') {
        this.renderPlanner(container, doc);
        return;
      }
      if (this.filter.scope === 'schedule') {
        this.renderSchedule(container, doc);
        return;
      }
      if (this.filter.scope === 'board' || this.filter.scope === 'matrix') {
        this.filter = { ...this.filter, scope: 'board' };
        this.renderBoardView(container, doc);
        return;
      }
    }
    if (built.groups.length === 0) {
      container.appendChild(this.renderEmptyState(doc));
      return;
    }
    for (const group of built.groups) {
      container.appendChild(this.renderGroup(doc, group));
    }
  }

  private renderEmptyState(doc: Document): HTMLElement {
    const empty = createEl(doc, 'div', { cls: 'pfc-empty', attrs: { 'data-role': 'empty' } });
    const titles: Record<ViewScope, string> = {
      today: '今天没有任务',
      inbox: '收件箱是空的',
      project: '该项目暂无任务',
      planned: '暂无未来计划',
      all: '还没有任务',
      schedule: '当天没有安排任务',
      board: '看板暂无任务',
      matrix: '矩阵暂无任务',
    };
    const searching = this.searchQuery.trim() !== '';
    empty.appendChild(
      createEl(doc, 'div', {
        cls: 'pfc-empty__title',
        text: searching ? '未找到匹配任务' : titles[this.filter.scope],
      }),
    );
    empty.appendChild(
      createEl(doc, 'div', {
        cls: 'pfc-empty__desc',
        text: searching
          ? '试试其它关键词，或按 Esc 清除搜索。'
          : '点击“添加任务”，输入标题后回车即可添加。',
      }),
    );
    if (!searching) {
      empty.appendChild(
        createEl(doc, 'button', {
          cls: 'pfc-btn pfc-btn--accent pfc-empty__action',
          text: '添加任务',
          attrs: { type: 'button', 'data-action': 'open-add' },
        }),
      );
    }
    return empty;
  }

  private taskToNode(task: Task): TaskNode {
    const children = this.tasks
      .filter((t) => t.parent === task.pfcId)
      .map((child) => ({ ...child, tags: [...child.tags], children: [] }));
    return { ...task, tags: [...task.tags], children };
  }

  // ------------------------------------------------------------------ V010-14 规划表（按天列 + 容量）

  private renderPlanner(container: HTMLElement, doc: Document): void {
    const today = this.today();
    const capacity = clampDailyCapacity(this.settings().dailyCapacityMinutes ?? 480);
    // 参考 Plan-To-Day：把重复任务在 7 天规划表窗口内的未来实例投影出来（不写回 Markdown）
    const plannerTasks = expandRepeatOccurrences(this.tasks, today, addDays(today, 6));
    const columns = buildPlannerColumns(plannerTasks, today, capacity, 7);
    const board = createEl(doc, 'div', { cls: 'pfc-planner', attrs: { 'data-role': 'planner' } });
    for (const col of columns) {
      const isToday = col.date === today;
      const over = col.plannedMinutes > col.capacityMinutes;
      const colEl = createEl(doc, 'section', {
        cls: `pfc-group pfc-planner__col${isToday ? ' is-today' : ''}`,
        attrs: { 'data-group': `date:${col.date}`, 'data-planner-date': col.date },
      });
      const header = createEl(doc, 'div', {
        cls: 'pfc-group__header pfc-planner__header',
        attrs: { title: '拖拽任务到此列改期', 'data-planner-date': col.date },
      });
      const title = createEl(doc, 'span', { cls: 'pfc-group__title pfc-planner__title' });
      if (isToday) title.appendChild(createIcon(doc, 'sun', 'pfc-icon pfc-icon--sm pfc-planner__today-icon'));
      title.appendChild(
        createEl(doc, 'span', { cls: 'pfc-planner__weekday', text: weekdayShort(col.date) }),
      );
      const [, mm, dd] = col.date.split('-');
      title.appendChild(
        createEl(doc, 'span', {
          cls: 'pfc-planner__date',
          text: `${Number(mm)}/${Number(dd)}`,
        }),
      );
      title.appendChild(createEl(doc, 'span', { cls: 'pfc-visually-hidden', text: col.label }));
      header.appendChild(title);
      header.appendChild(
        createEl(doc, 'span', {
          cls: `pfc-planner__capacity${over ? ' is-over' : ''}`,
          text: `已计划 ${formatMinutes(col.plannedMinutes)} / 可用 ${formatMinutes(col.capacityMinutes)}`,
        }),
      );
      header.appendChild(
        createEl(doc, 'span', { cls: 'pfc-group__count pfc-planner__count', text: String(col.tasks.length) }),
      );
      colEl.appendChild(header);
      const body = createEl(doc, 'div', { cls: 'pfc-planner__body' });
      if (col.tasks.length === 0) {
        body.appendChild(createEl(doc, 'div', { cls: 'pfc-planner__empty', text: '没有任务' }));
      } else {
        for (const task of col.tasks) {
          const row = this.renderTaskRow(doc, this.taskToNode(task), 0);
          row.classList.add('pfc-task--planner');
          if (task.repeatVirtual) {
            row.classList.add('pfc-task--repeat-preview');
            row.dataset.repeatPreview = '1';
            row.dataset.repeatDate = task.repeatVirtualDate ?? col.date;
            row.title = '重复任务预生成实例（点击查看原任务）';
            const chk = row.querySelector<HTMLElement>('[data-action="toggle-done"]');
            if (chk) {
              chk.setAttribute('aria-disabled', 'true');
              chk.setAttribute('title', '重复任务预生成实例：完成原任务后自动生成下一条');
              chk.classList.add('is-preview-disabled');
            }
          }
          body.appendChild(row);
        }
      }
      body.appendChild(
        createEl(doc, 'button', {
          cls: 'pfc-btn pfc-btn--sm pfc-planner__add',
          text: '+ 添加',
          attrs: {
            type: 'button',
            'data-action': 'planner-add',
            'data-date': col.date,
            'aria-label': `添加到 ${col.date}`,
          },
        }),
      );
      colEl.appendChild(body);
      board.appendChild(colEl);
    }
    container.appendChild(board);
  }

  // ------------------------------------------------------------------ V010-15 日程（日/周/月 + 时间轴）

  private scheduleEventEl(
    doc: Document,
    ev: { task: Task; time: string | null; minutes?: number | null; anchor?: 'scheduled' | 'due' },
    cls = '',
    timed?: { date: string; spanMinutes: number },
  ): HTMLElement {
    const preview = Boolean(ev.task.repeatVirtual);
    const attrs: Record<string, string> = {
      'data-action': 'schedule-open-task',
      'data-task-id': ev.task.pfcId,
      title: timed
        ? `${preview ? '重复预览 · ' : ''}${ev.task.title}${ev.time ? ` · ${ev.time}` : ''}${preview ? '\n重复任务预生成实例，点击查看原任务' : '\n拖拽移动时间，拖动底部手柄调整时长（5 分钟步进）'}`
        : `${preview ? '重复预览 · ' : ''}${ev.task.title}`,
    };
    if (preview) {
      attrs['data-repeat-preview'] = '1';
      attrs['data-repeat-date'] = ev.task.repeatVirtualDate ?? '';
    }
    if (timed) {
      attrs['data-schedule-timed'] = '1';
      attrs['data-schedule-date'] = timed.date;
      attrs['data-schedule-start'] = String(ev.minutes ?? SCHEDULE_START_HOUR * 60);
      attrs['data-schedule-span'] = String(timed.spanMinutes);
      attrs['data-schedule-anchor'] = ev.anchor ?? (ev.task.scheduled === timed.date ? 'scheduled' : 'due');
    }
    const el = createEl(doc, 'div', {
      cls: `pfc-schedule__event${ev.task.done ? ' is-done' : ''}${preview ? ' is-repeat-preview' : ''}${cls ? ` ${cls}` : ''}`,
      attrs,
    });
    el.appendChild(
      createEl(doc, 'button', {
        cls: `pfc-task__check pfc-schedule__check${preview ? ' is-preview-disabled' : ''}`,
        text: ev.task.done ? '✓' : '',
        attrs: {
          type: 'button',
          role: 'checkbox',
          'data-action': 'toggle-done',
          'data-task-id': ev.task.pfcId,
          'aria-checked': ev.task.done ? 'true' : 'false',
          'aria-disabled': preview ? 'true' : 'false',
          'aria-label': preview ? '重复任务预生成实例（完成原任务后自动生成下一条）' : ev.task.done ? '取消完成' : '完成任务',
          ...(preview ? { title: '重复任务预生成实例：完成原任务后自动生成下一条' } : {}),
        },
      }),
    );
    if (ev.time) {
      el.appendChild(createEl(doc, 'span', { cls: 'pfc-schedule__event-time', text: ev.time }));
    }
    el.appendChild(createEl(doc, 'span', { cls: 'pfc-schedule__event-title', text: ev.task.title }));
    if (timed) {
      el.appendChild(
        createEl(doc, 'span', {
          cls: 'pfc-schedule__resize',
          attrs: { 'data-schedule-resize': '1', title: '拖拽调整时长（5 分钟步进）', 'aria-hidden': 'true' },
        }),
      );
    }
    return el;
  }

  // ------------------------------------------------------------------ V010-34 日程时间轴拖拽移动 / 拉伸

  private onRootSchedulePointerDown = (ev: PointerEvent): void => {
    if (this.scheduleDrag) return;
    this.beginScheduleDrag(ev, typeof ev.pointerId === 'number' ? ev.pointerId : 1);
  };

  private onRootScheduleMouseDown = (ev: MouseEvent): void => {
    if (this.scheduleDrag) return;
    this.beginScheduleDrag(ev, null);
  };

  private beginScheduleDrag(ev: MouseEvent | PointerEvent, pointerId: number | null): void {
    const target = ev.target as Element | null;
    if (!target || typeof target.closest !== 'function') return;
    if (typeof ev.button === 'number' && ev.button !== 0) return;
    const evEl = target.closest('[data-schedule-timed="1"]') as HTMLElement | null;
    if (!evEl || !this.rootEl?.contains(evEl)) return;
    if (target.closest('.pfc-schedule__check, [data-action="toggle-done"]')) return;
    const taskId = evEl.dataset.taskId ?? '';
    const date = evEl.dataset.scheduleDate ?? '';
    if (!taskId || !date) return;
    const startMinutes = Number(evEl.dataset.scheduleStart);
    const startSpan = Number(evEl.dataset.scheduleSpan);
    if (!Number.isFinite(startMinutes) || !Number.isFinite(startSpan)) return;
    const anchor = evEl.dataset.scheduleAnchor === 'due' ? 'due' : 'scheduled';
    const mode = target.closest('[data-schedule-resize]') ? 'resize' : 'move';
    const doc = this.doc;
    if (!doc) return;
    const label = createEl(doc, 'span', { cls: 'pfc-schedule__drag-label' });
    evEl.appendChild(label);
    const session: ScheduleDragSession = {
      taskId,
      anchor,
      mode,
      pointerId,
      startClientX: ev.clientX,
      startClientY: ev.clientY,
      date,
      startMinutes,
      startSpan,
      currentMinutes: startMinutes,
      currentSpan: startSpan,
      targetDate: date,
      moved: false,
      el: evEl,
      label,
    };
    this.scheduleDrag = session;
    if (pointerId !== null && typeof evEl.setPointerCapture === 'function') {
      try {
        evEl.setPointerCapture(pointerId);
      } catch {
        // 某些环境不支持 pointer capture；文档级监听仍可完成拖拽
      }
    }
    if (pointerId !== null) {
      doc.addEventListener('pointermove', this.onScheduleDragMove);
      doc.addEventListener('pointerup', this.onScheduleDragEnd);
      doc.addEventListener('pointercancel', this.onScheduleDragEnd);
    } else {
      doc.addEventListener('mousemove', this.onScheduleDragMove);
      doc.addEventListener('mouseup', this.onScheduleDragEnd);
    }
  }

  private onScheduleDragMove = (ev: Event): void => {
    const s = this.scheduleDrag;
    if (!s) return;
    const e = ev as PointerEvent;
    if (s.pointerId !== null && typeof e.pointerId === 'number' && e.pointerId !== s.pointerId) return;
    const dx = e.clientX - s.startClientX;
    const dy = e.clientY - s.startClientY;
    if (!s.moved) {
      if (Math.hypot(dx, dy) < 4) return;
      s.moved = true;
      s.el.classList.add('is-dragging');
    }
    if (typeof e.preventDefault === 'function') e.preventDefault();
    const pxPerMin = SCHEDULE_HOUR_PX / 60;
    if (s.mode === 'move') {
      const minStart = SCHEDULE_START_HOUR * 60;
      const maxStart = SCHEDULE_END_HOUR * 60;
      const next = Math.max(minStart, Math.min(maxStart, Math.round((s.startMinutes + dy / pxPerMin) / 5) * 5));
      s.currentMinutes = next;
      s.targetDate = s.date;
      if (this.scheduleMode === 'week' && this.doc && typeof this.doc.elementFromPoint === 'function') {
        const under = this.doc.elementFromPoint(e.clientX, e.clientY);
        const track = under && typeof under.closest === 'function'
          ? (under.closest('.pfc-schedule__week-track') as HTMLElement | null)
          : null;
        if (track?.dataset.date) s.targetDate = track.dataset.date;
      }
      if (this.scheduleMode === 'week') {
        s.el.style.top = `${((next - SCHEDULE_START_HOUR * 60) / 60) * SCHEDULE_HOUR_PX}px`;
        s.el.style.transform = '';
      } else {
        s.el.style.transform = `translateY(${(next - s.startMinutes) * pxPerMin}px)`;
      }
      const endMin = Math.min(23 * 60 + 55, next + s.startSpan);
      s.label.textContent = `${formatMinutesAsTime(next)}–${formatMinutesAsTime(endMin)}`;
    } else {
      const next = Math.max(15, Math.min(240, Math.round((s.startSpan + dy / pxPerMin) / 5) * 5));
      s.currentSpan = next;
      const heightPx = Math.max(28, Math.min((next / 60) * SCHEDULE_HOUR_PX, 4 * SCHEDULE_HOUR_PX));
      s.el.style.height = `${heightPx}px`;
      s.label.textContent = `${formatMinutes(next)}`;
    }
  };

  private onScheduleDragEnd = (ev: Event): void => {
    const s = this.scheduleDrag;
    if (!s) return;
    const e = ev as PointerEvent;
    if (s.pointerId !== null && typeof e.pointerId === 'number' && e.pointerId !== s.pointerId) return;
    this.detachScheduleDragListeners();
    this.scheduleDrag = null;
    s.el.classList.remove('is-dragging');
    s.el.style.transform = '';
    s.label.remove();
    if (!s.moved) return;
    this.suppressScheduleClick = true;
    if (this.scheduleClickResetTimer) clearTimeout(this.scheduleClickResetTimer);
    this.scheduleClickResetTimer = setTimeout(() => {
      this.suppressScheduleClick = false;
      this.scheduleClickResetTimer = null;
    }, 80);

    let patch: TaskPatch | null = null;
    let label = '';
    if (s.mode === 'resize') {
      if (s.currentSpan !== s.startSpan) {
        patch = { timeEstimate: s.currentSpan };
        label = `已调整「${this.findTask(s.taskId)?.title ?? '任务'}」时长`;
      }
    } else if (s.currentMinutes !== s.startMinutes || s.targetDate !== s.date) {
      const time = formatMinutesAsTime(s.currentMinutes);
      if (s.anchor === 'due') {
        patch = { dueTime: time };
        if (s.targetDate !== s.date) patch.due = s.targetDate;
      } else {
        patch = { scheduledTime: time };
        if (s.targetDate !== s.date) patch.scheduled = s.targetDate;
      }
      label = `已移动「${this.findTask(s.taskId)?.title ?? '任务'}」时间`;
    }
    if (patch) {
      void this.runUndoable(label, () => this.services.taskStore.updateTask(s.taskId, patch as TaskPatch));
    }
  };

  private detachScheduleDragListeners(): void {
    const doc = this.doc;
    if (!doc) return;
    doc.removeEventListener('pointermove', this.onScheduleDragMove);
    doc.removeEventListener('pointerup', this.onScheduleDragEnd);
    doc.removeEventListener('pointercancel', this.onScheduleDragEnd);
    doc.removeEventListener('mousemove', this.onScheduleDragMove);
    doc.removeEventListener('mouseup', this.onScheduleDragEnd);
  }

  private cancelScheduleDrag(): void {
    const s = this.scheduleDrag;
    this.detachScheduleDragListeners();
    if (!s) return;
    s.el.classList.remove('is-dragging');
    s.el.style.transform = '';
    s.label.remove();
    this.scheduleDrag = null;
  }

  private renderSchedule(container: HTMLElement, doc: Document): void {
    const today = this.today();
    const date = this.scheduleDate ?? today;
    const mode = this.scheduleMode;
    // 参考 Plan-To-Day：日程按当前可见范围（日/周/月）投影重复任务的未来实例，不写回 Markdown
    const schedWeekStart: 0 | 1 = this.settings().weekStartsOn === 0 ? 0 : 1;
    let scheduleRangeStart = date;
    let scheduleRangeEnd = date;
    if (mode === 'week') {
      const rd = weekDatesOf(date, schedWeekStart);
      scheduleRangeStart = rd[0];
      scheduleRangeEnd = rd[rd.length - 1];
    } else if (mode === 'month') {
      const grid = buildMonthGrid(date, schedWeekStart);
      scheduleRangeStart = grid[0].date;
      scheduleRangeEnd = grid[grid.length - 1].date;
    }
    const scheduleTasks = expandRepeatOccurrences(this.tasks, scheduleRangeStart, scheduleRangeEnd);
    const wrap = createEl(doc, 'div', { cls: 'pfc-schedule', attrs: { 'data-role': 'schedule' } });

    // 次级工具条：日/周/月切换 + 上一页/今天/下一页 + 右侧标题（对齐 SP 参考布局）
    const bar = createEl(doc, 'div', { cls: 'pfc-schedule__bar' });
    const modes: { value: 'day' | 'week' | 'month'; label: string; icon: string }[] = [
      { value: 'day', label: '日视图', icon: 'list' },
      { value: 'week', label: '周视图', icon: 'kanban' },
      { value: 'month', label: '月视图', icon: 'calendar' },
    ];
    const modeWrap = createEl(doc, 'div', {
      cls: 'pfc-schedule__modes',
      attrs: { role: 'tablist', 'aria-label': '日程视图切换' },
    });
    for (const m of modes) {
      const btn = createEl(doc, 'button', {
        cls: `pfc-segment-btn${mode === m.value ? ' is-active' : ''}`,
        attrs: {
          type: 'button',
          'data-action': 'schedule-mode',
          'data-mode': m.value,
          'aria-label': m.label,
          title: m.label,
          'aria-selected': mode === m.value ? 'true' : 'false',
        },
      });
      btn.appendChild(createIcon(doc, m.icon));
      modeWrap.appendChild(btn);
    }
    bar.appendChild(modeWrap);
    const prevBtn = createEl(doc, 'button', {
      cls: 'pfc-icon-btn pfc-schedule__nav',
      attrs: { type: 'button', 'data-action': 'schedule-prev', 'aria-label': '上一页', title: '上一页' },
    });
    prevBtn.appendChild(createIcon(doc, 'chevron-left'));
    bar.appendChild(prevBtn);
    const todayBtn = createEl(doc, 'button', {
      cls: 'pfc-icon-btn pfc-schedule__today-btn',
      attrs: { type: 'button', 'data-action': 'schedule-today', 'aria-label': '回到今天', title: '回到今天' },
    });
    todayBtn.appendChild(createIcon(doc, 'sun'));
    bar.appendChild(todayBtn);
    const nextBtn = createEl(doc, 'button', {
      cls: 'pfc-icon-btn pfc-schedule__nav',
      attrs: { type: 'button', 'data-action': 'schedule-next', 'aria-label': '下一页', title: '下一页' },
    });
    nextBtn.appendChild(createIcon(doc, 'chevron-right'));
    bar.appendChild(nextBtn);

    const titleText =
      mode === 'day'
        ? formatDateCN(date)
        : mode === 'week'
          ? scheduleWeekTitle(date, this.settings().weekStartsOn === 0 ? 0 : 1)
          : scheduleMonthTitle(date);
    bar.appendChild(createEl(doc, 'h2', { cls: 'pfc-schedule__title', text: titleText }));
    wrap.appendChild(bar);

    const body = createEl(doc, 'div', { cls: 'pfc-schedule__body', attrs: { 'data-mode': mode } });
    wrap.appendChild(body);

    const now = new Date();
    const nowMin = now.getHours() * 60 + now.getMinutes();
    const nowHour = Math.floor(nowMin / 60);

    if (mode === 'day') {
      body.dataset.autoScroll = String(
        date === today ? Math.max(0, nowHour - SCHEDULE_START_HOUR) * SCHEDULE_HOUR_PX : 0,
      );
      const day = buildScheduleDay(scheduleTasks, date);
      const view = createEl(doc, 'div', { cls: 'pfc-schedule__day-view' });
      const header = createEl(doc, 'div', { cls: 'pfc-schedule__day-header' });
      header.appendChild(
        createEl(doc, 'span', {
          cls: `pfc-schedule__day-pill${date === today ? ' is-today' : ''}`,
          text: date.slice(8).replace(/^0/, ''),
        }),
      );
      header.appendChild(createEl(doc, 'span', { cls: 'pfc-schedule__day-weekday', text: weekdayShort(date) }));
      if (this.settings().showLunarCalendar !== false) {
        const lunar = lunarTextForDateKey(date);
        if (lunar) {
          header.appendChild(createEl(doc, 'span', {
            cls: `pfc-schedule__day-lunar${isLunarSpecialForDateKey(date) ? ' is-special' : ''}`,
            text: lunar,
          }));
        }
      }
      view.appendChild(header);

      if (day.allDay.length > 0) {
        const allDay = createEl(doc, 'div', { cls: 'pfc-schedule__allday' });
        allDay.appendChild(createEl(doc, 'span', { cls: 'pfc-schedule__allday-label', text: '全天' }));
        for (const ev of day.allDay) allDay.appendChild(this.scheduleEventEl(doc, ev));
        view.appendChild(allDay);
      }

      const grid = createEl(doc, 'div', { cls: 'pfc-schedule__timeline', attrs: { 'data-role': 'schedule-timeline' } });
      for (let h = SCHEDULE_START_HOUR; h <= SCHEDULE_END_HOUR; h += 1) {
        const row = createEl(doc, 'div', { cls: 'pfc-schedule__hour', attrs: { 'data-hour': String(h) } });
        row.appendChild(createEl(doc, 'span', { cls: 'pfc-schedule__hour-label', text: `${pad2(h)}:00` }));
        const slot = createEl(doc, 'div', {
          cls: 'pfc-schedule__slot',
          attrs: {
            'data-action': 'schedule-slot-add',
            'data-date': date,
            'data-time': `${pad2(h)}:00`,
            title: `在 ${pad2(h)}:00 添加任务`,
          },
        });
        for (const ev of day.timed) {
          if ((ev.minutes ?? 0) >= h * 60 && (ev.minutes ?? 0) < (h + 1) * 60) {
            const est = taskEstimate(ev.task);
            const spanMin = Math.max(est > 0 ? est : 30, 20);
            const dayEvent = this.scheduleEventEl(doc, ev, 'pfc-schedule__event--timed', {
              date,
              spanMinutes: spanMin,
            });
            dayEvent.style.height = `${Math.max(28, Math.min((spanMin / 60) * SCHEDULE_HOUR_PX, 4 * SCHEDULE_HOUR_PX))}px`;
            slot.appendChild(dayEvent);
          }
        }
        slot.appendChild(
          createEl(doc, 'span', {
            cls: 'pfc-schedule__slot-hint',
            text: `+ 添加任务 ${pad2(h)}:00`,
          }),
        );
        row.appendChild(slot);
        if (date === today && h === nowHour) {
          const line = createEl(doc, 'div', { cls: 'pfc-schedule__now-line', attrs: { title: '当前时间' } });
          line.style.top = `${Math.max(0, Math.min(100, ((nowMin - h * 60) / 60) * 100))}%`;
          row.appendChild(line);
        }
        grid.appendChild(row);
      }
      view.appendChild(grid);
      body.appendChild(view);
    } else if (mode === 'week') {
      const weekStartsOn: 0 | 1 = this.settings().weekStartsOn === 0 ? 0 : 1;
      const weekDates = weekDatesOf(date, weekStartsOn);
      const hasToday = weekDates.includes(today);
      body.dataset.autoScroll = String(
        hasToday ? Math.max(0, nowHour - SCHEDULE_START_HOUR) * SCHEDULE_HOUR_PX : 0,
      );
      const week = createEl(doc, 'div', { cls: 'pfc-schedule__week' });
      const weekDays = weekDates.map((d) => ({ date: d, day: buildScheduleDay(scheduleTasks, d) }));
      const maxAllDay = Math.max(0, ...weekDays.map((item) => item.day.allDay.length));
      if (maxAllDay > 0) week.style.setProperty('--pfc-week-allday-h', `${maxAllDay * 26 + 4}px`);
      const gutter = createEl(doc, 'div', { cls: 'pfc-schedule__week-gutter', attrs: { 'aria-hidden': 'true' } });
      gutter.appendChild(createEl(doc, 'div', { cls: 'pfc-schedule__week-gutter-head' }));
      if (maxAllDay > 0) {
        gutter.appendChild(createEl(doc, 'div', { cls: 'pfc-schedule__week-allday-spacer' }));
      }
      const hours = createEl(doc, 'div', { cls: 'pfc-schedule__week-hours' });
      for (let h = SCHEDULE_START_HOUR; h <= SCHEDULE_END_HOUR; h += 1) {
        const lab = createEl(doc, 'span', {
          cls: 'pfc-schedule__week-hour',
          text: `${pad2(h)}:00`,
        });
        lab.style.top = `${(h - SCHEDULE_START_HOUR) * SCHEDULE_HOUR_PX}px`;
        hours.appendChild(lab);
      }
      gutter.appendChild(hours);
      week.appendChild(gutter);

      for (const { date: d, day } of weekDays) {
        const col = createEl(doc, 'section', {
          cls: `pfc-schedule__day-col${d === today ? ' is-today' : ''}`,
          attrs: { 'data-date': d },
        });
        const head = createEl(doc, 'button', {
          cls: 'pfc-schedule__day-head',
          attrs: { type: 'button', 'data-action': 'schedule-goto-day', 'data-date': d, title: '查看当天' },
        });
        head.appendChild(
          createEl(doc, 'span', {
            cls: `pfc-schedule__day-pill${d === today ? ' is-today' : ''}`,
            text: d.slice(8).replace(/^0/, ''),
          }),
        );
        head.appendChild(createEl(doc, 'span', { cls: 'pfc-schedule__day-name', text: weekdayShort(d) }));
        col.appendChild(head);

        if (maxAllDay > 0) {
          const allDay = createEl(doc, 'div', {
            cls: `pfc-schedule__week-allday${day.allDay.length === 0 ? ' is-empty' : ''}`,
          });
          for (const ev of day.allDay) allDay.appendChild(this.scheduleEventEl(doc, ev));
          col.appendChild(allDay);
        }

        const track = createEl(doc, 'div', {
          cls: 'pfc-schedule__week-track',
          attrs: { 'data-date': d },
        });
        const laneEnds: number[] = [];
        for (const ev of day.timed) {
          const startMin = Math.max(
            SCHEDULE_START_HOUR * 60,
            Math.min(ev.minutes ?? SCHEDULE_START_HOUR * 60, (SCHEDULE_END_HOUR + 1) * 60),
          );
          const est = taskEstimate(ev.task);
          const spanMin = Math.max(est > 0 ? est : 30, 20);
          let lane = laneEnds.findIndex((end) => end <= startMin);
          if (lane < 0) {
            lane = laneEnds.length;
            laneEnds.push(0);
          }
          laneEnds[lane] = startMin + spanMin;
          const topPx = ((startMin - SCHEDULE_START_HOUR * 60) / 60) * SCHEDULE_HOUR_PX;
          const heightPx = Math.max(24, Math.min((spanMin / 60) * SCHEDULE_HOUR_PX, 4 * SCHEDULE_HOUR_PX));
          const el = this.scheduleEventEl(doc, ev, 'pfc-schedule__event--timed', {
            date: d,
            spanMinutes: spanMin,
          });
          el.style.top = `${topPx}px`;
          el.style.height = `${heightPx}px`;
          el.style.left = `${4 + lane * 8}px`;
          el.style.right = '4px';
          el.style.zIndex = String(1 + lane);
          track.appendChild(el);
        }
        if (d === today) {
          const line = createEl(doc, 'div', { cls: 'pfc-schedule__now-line', attrs: { title: '当前时间' } });
          line.style.top = `${Math.max(
            0,
            Math.min(16 * SCHEDULE_HOUR_PX, ((nowMin - SCHEDULE_START_HOUR * 60) / 60) * SCHEDULE_HOUR_PX),
          )}px`;
          track.appendChild(line);
        }
        col.appendChild(track);
        week.appendChild(col);
      }
      body.appendChild(week);
    } else {
      body.dataset.autoScroll = '0';
      const head = createEl(doc, 'div', { cls: 'pfc-schedule__month-head' });
      const monthWeekStart: 0 | 1 = this.settings().weekStartsOn === 0 ? 0 : 1;
      for (const wd of weekDayHeaders(monthWeekStart)) {
        head.appendChild(createEl(doc, 'span', { text: wd }));
      }
      body.appendChild(head);
      const showDailyRepeatInMonth = this.settings().showDailyRepeatInMonth !== false;
      const grid = createEl(doc, 'div', { cls: 'pfc-schedule__month' });
      for (const cell of buildMonthGrid(date, monthWeekStart)) {
        const day = buildScheduleDay(scheduleTasks, cell.date);
        const events = [...day.allDay, ...day.timed].filter(
          (ev) => showDailyRepeatInMonth || !(ev.task.repeatVirtual && isDailyRepeatTask(ev.task)),
        );
        const cellEl = createEl(doc, 'div', {
          cls: `pfc-schedule__month-cell${cell.inMonth ? '' : ' is-out'}${cell.date === today ? ' is-today' : ''}`,
          attrs: {
            'data-date': cell.date,
            'data-action': 'schedule-goto-day',
            title: `${formatDateCN(cell.date)}（点击查看当天）`,
          },
        });
        const top = createEl(doc, 'div', { cls: 'pfc-schedule__month-top' });
        top.appendChild(
          createEl(doc, 'span', {
            cls: `pfc-schedule__month-day${cell.date === today ? ' is-today' : ''}`,
            text: cell.date.slice(8).replace(/^0/, ''),
          }),
        );
        if (this.settings().showLunarCalendar !== false && cell.inMonth) {
          const lunar = lunarTextForDateKey(cell.date);
          if (lunar) {
            top.appendChild(createEl(doc, 'span', {
              cls: `pfc-schedule__month-lunar${isLunarSpecialForDateKey(cell.date) ? ' is-special' : ''}`,
              text: lunar,
            }));
          }
        }
        cellEl.appendChild(top);
        const listEl = createEl(doc, 'div', { cls: 'pfc-schedule__month-events' });
        for (const ev of events.slice(0, 3)) {
          const preview = Boolean(ev.task.repeatVirtual);
          const evEl = createEl(doc, 'div', {
            cls: `pfc-schedule__event pfc-schedule__event--dot${ev.task.done ? ' is-done' : ''}${preview ? ' is-repeat-preview' : ''}`,
            attrs: {
              'data-action': 'schedule-open-task',
              'data-task-id': ev.task.pfcId,
              ...(preview
                ? { 'data-repeat-preview': '1', 'data-repeat-date': ev.task.repeatVirtualDate ?? cell.date }
                : {}),
              title: preview
                ? `重复预览 · ${ev.time ? `${ev.time} ` : ''}${ev.task.title}`
                : ev.time ? `${ev.time} ${ev.task.title}` : ev.task.title,
            },
          });
          if (ev.time) {
            evEl.appendChild(createEl(doc, 'span', { cls: 'pfc-schedule__event-time', text: ev.time }));
          }
          evEl.appendChild(createEl(doc, 'span', { cls: 'pfc-schedule__event-title', text: ev.task.title }));
          listEl.appendChild(evEl);
        }
        if (events.length > 3) {
          listEl.appendChild(
            createEl(doc, 'span', { cls: 'pfc-schedule__more', text: `+${events.length - 3}` }),
          );
        }
        cellEl.appendChild(listEl);
        grid.appendChild(cellEl);
      }
      body.appendChild(grid);
    }
    container.appendChild(wrap);
  }

  // ------------------------------------------------------------------ V010-18 看板 / 艾森豪威尔矩阵

  private renderBoardView(container: HTMLElement, doc: Document): void {
    const board = this.activeBoard();
    const today = this.today();
    if (!board) {
      const empty = createEl(doc, 'div', { cls: 'pfc-no-views', attrs: { 'data-role': 'no-views' } });
      empty.appendChild(createEl(doc, 'p', { text: '还没有视图。视图会把所有项目中符合规则的任务显示在一列或多列中。' }));
      empty.appendChild(
        createEl(doc, 'button', {
          cls: 'pfc-btn pfc-btn--accent',
          text: '创建视图',
          attrs: { type: 'button', 'data-action': 'open-create-board' },
        }),
      );
      container.appendChild(empty);
      return;
    }
    const layout = getBoardLayout(board);
    const isListLayout = layout === 'list';
    const knownTags = [...this.existingTagSet()];
    const missing = getMissingBoardTags(board, knownTags);
    const wrap = createEl(doc, 'div', {
      cls: 'pfc-board-view',
      attrs: { 'data-role': 'board', 'data-board-id': board.id, 'data-board-layout': layout },
    });

    if (missing.length > 0) {
      const callout = createEl(doc, 'div', {
        cls: 'pfc-board-missing',
        attrs: { 'data-role': 'board-missing-tags' },
      });
      callout.appendChild(createIcon(doc, 'tag'));
      const textWrap = createEl(doc, 'div', { cls: 'pfc-board-missing__text' });
      textWrap.appendChild(
        createEl(doc, 'p', {
          text: `此视图使用了尚不存在的标签：${missing.join(', ')}`,
        }),
      );
      textWrap.appendChild(
        createEl(doc, 'button', {
          cls: 'pfc-btn pfc-btn--sm',
          text: missing.length > 1 ? '创建标签' : '创建标签',
          attrs: {
            type: 'button',
            'data-action': 'create-missing-board-tags',
            'data-tags': missing.join(','),
          },
        }),
      );
      callout.appendChild(textWrap);
      wrap.appendChild(callout);
    }

    if (board.panels.length === 0) {
      const empty = createEl(doc, 'div', { cls: 'pfc-board-empty', attrs: { 'data-role': 'board-empty' } });
      empty.appendChild(createEl(doc, 'div', { text: '此视图还没有分区。添加一个分区以显示任务。' }));
      empty.appendChild(
        createEl(doc, 'button', {
          cls: 'pfc-btn pfc-btn--accent',
          text: '配置视图',
          attrs: { type: 'button', 'data-action': 'edit-active-board' },
        }),
      );
      wrap.appendChild(empty);
      container.appendChild(wrap);
      return;
    }

    const grid = createEl(doc, 'div', {
      cls: `pfc-board${isListLayout ? ' pfc-board--list' : ' pfc-board--cols'}`,
      attrs: { 'data-board-id': board.id },
    });
    grid.style.setProperty('--cols', String(board.cols > 1 ? board.cols : Math.max(1, board.panels.length)));
    const panels = resolveBoard(board, this.tasks, today, isListLayout);
    const singleList = isListLayout && panels.length === 1;

    for (const resolved of panels) {
      const panel = resolved.cfg;
      const col = createEl(doc, 'section', {
        cls: `pfc-board__col${singleList ? ' pfc-board__col--single' : ''}${isListLayout ? ' is-list' : ''}`,
        attrs: {
          'data-board-panel': panel.id,
          'data-board-col': panel.id,
          'data-panel-id': panel.id,
          'aria-label': panel.title,
        },
      });

      if (!singleList) {
        const head = createEl(doc, 'header', { cls: 'pfc-board__col-header' });
        const titleBtn = createEl(doc, 'button', {
          cls: 'pfc-board__col-title',
          text: panel.title,
          attrs: {
            type: 'button',
            'data-action': 'edit-board-panel',
            'data-panel-id': panel.id,
            title: `编辑「${panel.title}」的规则`,
          },
        });
        head.appendChild(titleBtn);
        const meta = createEl(doc, 'div', { cls: 'pfc-board__col-meta' });
        if (resolved.totalEstimate > 0) {
          meta.appendChild(
            createEl(doc, 'span', {
              cls: 'pfc-board__col-total',
              text: `${Math.round(resolved.totalEstimate)}m`,
            }),
          );
        }
        meta.appendChild(
          createEl(doc, 'span', {
            cls: 'pfc-board__col-count',
            text: `✓ ${resolved.main.length}`,
            attrs: { title: `${resolved.main.length} 个任务` },
          }),
        );
        head.appendChild(meta);
        if (!isPanelAddUnreachable(panel, new Set(knownTags))) {
          const addBtn = createEl(doc, 'button', {
            cls: 'pfc-icon-btn pfc-board__col-add',
            attrs: {
              type: 'button',
              'data-action': 'board-panel-add',
              'data-panel-id': panel.id,
              title: `添加任务到 ${panel.title}`,
              'aria-label': `添加任务到 ${panel.title}`,
            },
          });
          addBtn.appendChild(createIcon(doc, 'plus', 'pfc-icon pfc-icon--sm'));
          head.appendChild(addBtn);
        }
        col.appendChild(head);
      }

      const body = createEl(doc, 'div', {
        cls: 'pfc-board__col-body',
        attrs: { role: 'group', 'aria-label': panel.title },
      });
      if (resolved.main.length === 0 && resolved.done.length === 0) {
        body.appendChild(
          createEl(doc, 'div', {
            cls: 'pfc-board__col-empty',
            text: isListLayout ? '没有任务' : '暂无任务，拖拽任务到这里',
          }),
        );
      }

      for (const task of resolved.main) {
        if (isListLayout) {
          const children = this.tasks
            .filter((c) => c.parent === task.pfcId && matchesBoardPanel(c, panel, today))
            .map((c) => ({ ...c, tags: [...c.tags], children: [] }));
          if (children.length > 0) {
            const node = { ...task, tags: [...task.tags], children };
            this.renderDisplayNode(body, doc, node);
          } else {
            const row = this.renderTaskRow(doc, { ...task, tags: [...task.tags], children: [] }, 0);
            row.classList.add('pfc-task--board-row');
            body.appendChild(row);
          }
        } else {
          const row = this.renderTaskRow(doc, this.taskToNode(task), 0);
          row.classList.add('pfc-task--card');
          body.appendChild(row);
        }
      }
      for (const task of resolved.done) {
        const row = this.renderTaskRow(doc, this.taskToNode(task), 0);
        row.classList.add(isListLayout ? 'pfc-task--board-done' : 'pfc-task--card', 'is-board-done');
        row.setAttribute('draggable', 'false');
        body.appendChild(row);
      }
      col.appendChild(body);
      grid.appendChild(col);
    }
    wrap.appendChild(grid);
    container.appendChild(wrap);
  }

  // ------------------------------------------------------------------ V010-16 完成一天

  /** V010-45：项目所有任务（含子任务）完成后的底部「完成项目」入口，复刻「完成一天」的底部按钮位置与样式。 */
  private renderFinishProjectBar(doc: Document, project: string): HTMLElement {
    const bar = createEl(doc, 'div', {
      cls: 'pfc-finish-day pfc-finish-project',
      attrs: { 'data-role': 'finish-project-bar', 'data-project': project },
    });
    const btn = createEl(doc, 'button', {
      cls: 'pfc-btn pfc-finish-day__btn pfc-btn--accent',
      attrs: {
        type: 'button',
        'data-action': 'open-finish-project',
        'data-project': project,
        title: `完成项目「${project}」并归档`,
      },
    });
    btn.appendChild(createIcon(doc, 'check', 'pfc-icon pfc-icon--sm'));
    btn.appendChild(createEl(doc, 'span', { text: '完成项目' }));
    bar.appendChild(btn);
    return bar;
  }

  private renderFinishDayBar(doc: Document): HTMLElement {
    const bar = createEl(doc, 'div', { cls: 'pfc-finish-day' });
    const hasDone = this.tasks.some((t) => t.done);
    const btn = createEl(doc, 'button', {
      cls: `pfc-btn pfc-finish-day__btn${hasDone ? ' pfc-btn--accent' : ''}`,
      attrs: {
        type: 'button',
        'data-action': 'open-finish-day',
        title: '评估您的一天，归档已完成任务并规划明天',
      },
    });
    btn.appendChild(createIcon(doc, 'check', 'pfc-icon pfc-icon--sm'));
    btn.appendChild(createEl(doc, 'span', { text: '完成一天' }));
    bar.appendChild(btn);
    return bar;
  }

  private finishDayTasks(today: string): {
    doneToday: Task[];
    todayAll: Task[];
    workedOn: Task[];
    openToday: Task[];
    donePercent: number;
    totalSpent: number;
    totalEstimate: number;
  } {
    const top = this.tasks.filter((t) => t.parent === null);
    const boundary = this.settings().dayBoundary;
    const doneToday = top.filter(
      (t) => t.done && (localDateOfIso(t.completedAt, boundary) === today || localDateOfIso(t.completedAt, boundary) === ''),
    );
    const todayScheduled = top.filter((t) => t.scheduled === today);
    const seen = new Set<string>();
    const todayAll: Task[] = [];
    for (const task of [...todayScheduled, ...doneToday, ...top.filter((t) => !t.done && t.due === today)]) {
      if (seen.has(task.pfcId)) continue;
      seen.add(task.pfcId);
      todayAll.push(task);
    }
    const openToday = todayScheduled.filter((t) => !t.done);
    const totalSpent = todayAll.reduce((sum, t) => sum + taskSpent(t), 0);
    const totalEstimate = todayAll.reduce((sum, t) => sum + taskEstimate(t), 0);
    const allDoneCount = todayAll.filter((t) => t.done).length;
    return {
      doneToday,
      todayAll,
      workedOn: todayAll,
      openToday,
      donePercent: todayAll.length > 0 ? Math.round((allDoneCount / todayAll.length) * 100) : 0,
      totalSpent,
      totalEstimate,
    };
  }

  private formatDateTitleCN(dateStr: string): string {
    const [y, m, d] = dateStr.split('-').map(Number);
    return `${y}年${m}月${d}日 ${weekdayShort(dateStr)}`;
  }

  /**
   * 完成一天 / 每日摘要页面（对齐 SP `pages/daily-summary`）：
   * 摘要统计 + 三个标签页（回顾任务 / 评估 / 计划明天）+ 底部“完成今天并归档”。
   * 归档把已完成任务标为 archived（从活动列表隐藏，原文保留，可撤销）。
   */
  private renderDailySummaryPage(doc: Document, today: string): HTMLElement {
    const page = createEl(doc, 'section', {
      cls: 'pfc-daily-summary',
      attrs: { 'data-role': 'finish-day-dialog', 'aria-label': '完成一天' },
    });
    const inner = createEl(doc, 'div', { cls: 'pfc-daily-summary__inner' });
    const stats = this.finishDayTasks(today);
    const evalData = (this.settings().dailyEvaluation ?? {})[today] ?? {};
    const completedToday = stats.doneToday.length;

    const headline = createEl(doc, 'h1', { cls: 'pfc-daily-summary__headline' });
    if (completedToday > 0) {
      headline.appendChild(createEl(doc, 'span', { text: '花一点时间来' }));
      headline.appendChild(createEl(doc, 'em', { text: '庆祝！' }));
    } else {
      headline.appendChild(
        createEl(doc, 'span', { text: `${this.formatDateTitleCN(today)} 的每日摘要` }),
      );
    }
    const top = createEl(doc, 'div', { cls: 'pfc-daily-summary__top' });
    top.appendChild(headline);
    const closeIcon = createEl(doc, 'button', {
      cls: 'pfc-icon-btn pfc-daily-summary__close',
      attrs: {
        type: 'button',
        'data-action': 'close-finish-day',
        'aria-label': '关闭每日摘要（不结束今天）',
        title: '关闭（不结束今天）',
      },
    });
    closeIcon.appendChild(createIcon(doc, 'x'));
    top.appendChild(closeIcon);
    inner.appendChild(top);

    const summary = createEl(doc, 'div', { cls: 'pfc-daily-summary__stats' });
    const stat = (icon: string, label: string, value: string, extraCls = ''): HTMLElement => {
      const item = createEl(doc, 'div', { cls: `pfc-daily-summary__stat ${extraCls}`.trim() });
      item.appendChild(createIcon(doc, icon, 'pfc-icon pfc-icon--sm'));
      const text = createEl(doc, 'div', { cls: 'pfc-daily-summary__stat-text' });
      text.appendChild(createEl(doc, 'span', { cls: 'pfc-daily-summary__stat-label', text: label }));
      text.appendChild(createEl(doc, 'strong', { cls: 'pfc-daily-summary__stat-val', text: value }));
      item.appendChild(text);
      return item;
    };
    summary.appendChild(
      stat('check', '完成的任务', `${completedToday} / ${stats.todayAll.length}`),
    );
    summary.appendChild(
      stat('timer', '花费时间 / 估计', `${formatMinutes(stats.totalSpent)} / ${formatMinutes(stats.totalEstimate)}`),
    );
    summary.appendChild(stat('sun', '今日进度', `${stats.donePercent}%`));
    inner.appendChild(summary);

    // 保留旧测试/脚本使用的摘要文本钩子（内容与页面统计一致）
    inner.appendChild(
      createEl(doc, 'div', {
        cls: 'pfc-finish-day__summary pfc-daily-summary__summary-text',
        text: `今天完成 ${completedToday} 项${completedToday ? `：${stats.doneToday.map((t) => t.title).join('、')}` : ''}`,
      }),
    );

    const tabs = createEl(doc, 'div', {
      cls: 'pfc-daily-summary__tabs',
      attrs: { role: 'tablist' },
    });
    const tabDefs: { id: 'review' | 'eval' | 'tomorrow'; label: string }[] = [
      { id: 'review', label: '1. 回顾任务' },
      { id: 'eval', label: '2. 评估' },
      { id: 'tomorrow', label: '3. 计划明天' },
    ];
    for (const tab of tabDefs) {
      tabs.appendChild(
        createEl(doc, 'button', {
          cls: `pfc-daily-summary__tab${this.finishDayTab === tab.id ? ' is-active' : ''}`,
          text: tab.label,
          attrs: {
            type: 'button',
            role: 'tab',
            'data-action': 'finish-day-tab',
            'data-tab': tab.id,
            'aria-selected': this.finishDayTab === tab.id ? 'true' : 'false',
          },
        }),
      );
    }
    inner.appendChild(tabs);

    const content = createEl(doc, 'div', { cls: 'pfc-daily-summary__content' });
    if (this.finishDayTab === 'review') {
      const table = createEl(doc, 'div', { cls: 'pfc-daily-summary__review' });
      if (stats.todayAll.length === 0) {
        table.appendChild(createEl(doc, 'p', { cls: 'pfc-daily-summary__empty', text: '今天没有任务' }));
      } else {
        const groups: { label: string; tasks: Task[] }[] = [
          { label: '已完成', tasks: stats.todayAll.filter((t) => t.done) },
          { label: '未完成', tasks: stats.todayAll.filter((t) => !t.done) },
        ];
        for (const group of groups) {
          if (group.tasks.length === 0) continue;
          table.appendChild(
            createEl(doc, 'h3', { cls: 'pfc-daily-summary__group-title', text: `${group.label}（${group.tasks.length}）` }),
          );
          for (const task of group.tasks) {
            const row = createEl(doc, 'div', {
              cls: `pfc-summary-row${task.done ? ' is-done' : ''}`,
              attrs: { 'data-task-id': task.pfcId },
            });
            const marker = createEl(doc, 'span', { cls: 'pfc-summary-row__mark', text: task.done ? '✓' : '○' });
            row.appendChild(marker);
            const mainCol = createEl(doc, 'div', { cls: 'pfc-summary-row__main' });
            mainCol.appendChild(createEl(doc, 'span', { cls: 'pfc-summary-row__title', text: task.title }));
            const metaParts: string[] = [];
            if (task.project) metaParts.push(task.project);
            for (const tag of task.tags) metaParts.push(`#${tag}`);
            if (task.done) metaParts.push('已完成');
            if (metaParts.length) {
              mainCol.appendChild(createEl(doc, 'span', { cls: 'pfc-summary-row__meta', text: metaParts.join(' · ') }));
            }
            row.appendChild(mainCol);
            const timeCol = createEl(doc, 'span', { cls: 'pfc-summary-row__time' });
            if (taskSpent(task) > 0) timeCol.appendChild(createEl(doc, 'span', { text: `${Math.round(taskSpent(task))}m` }));
            if (taskEstimate(task) > 0) {
              timeCol.appendChild(createEl(doc, 'span', { cls: 'is-muted', text: ` / ${Math.round(taskEstimate(task))}m` }));
            }
            if (timeCol.childNodes.length) row.appendChild(timeCol);
            table.appendChild(row);
          }
        }
      }
      content.appendChild(table);

      // 日终备注（可写入摘要末尾）
      const noteWrap = createEl(doc, 'div', { cls: 'pfc-daily-summary__note-wrap' });
      noteWrap.appendChild(createEl(doc, 'label', { cls: 'pfc-daily-summary__field-label', text: '日终备注（可选）' }));
      const note = createEl(doc, 'textarea', {
        cls: 'pfc-field__control pfc-finish-day__note',
        attrs: {
          rows: '2',
          'data-finish-note': 'true',
          placeholder: '记录今天的心得、复盘或给明天的提醒…',
          'aria-label': '日终备注',
        },
      });
      (note as HTMLTextAreaElement).value = this.finishDayNoteDraft ?? '';
      noteWrap.appendChild(note);
      content.appendChild(noteWrap);
    } else if (this.finishDayTab === 'eval') {
      const evalWrap = createEl(doc, 'div', { cls: 'pfc-daily-summary__eval' });
      const group = (label: string): HTMLElement => {
        const g = createEl(doc, 'div', { cls: 'pfc-eval-group' });
        g.appendChild(createEl(doc, 'div', { cls: 'pfc-eval-group__label', text: label }));
        return g;
      };

      const impactGroup = group('今天的工作影响');
      const stars = createEl(doc, 'div', { cls: 'pfc-eval-stars', attrs: { role: 'group', 'aria-label': '工作影响（1–5 星）' } });
      for (let i = 1; i <= 5; i += 1) {
        const active = (evalData.impact ?? 0) >= i;
        const starBtn = createEl(doc, 'button', {
          cls: `pfc-eval-star${active ? ' is-active' : ''}`,
          attrs: {
            type: 'button',
            'data-action': 'finish-day-impact',
            'data-value': String(i),
            'aria-label': `${i} 星`,
            'aria-pressed': evalData.impact === i ? 'true' : 'false',
          },
        });
        starBtn.appendChild(createIcon(doc, 'star', 'pfc-icon pfc-icon--sm'));
        stars.appendChild(starBtn);
      }
      impactGroup.appendChild(stars);
      impactGroup.appendChild(
        createEl(doc, 'div', {
          cls: 'pfc-eval-group__hint',
          text: '1 = 几乎无影响，5 = 影响很大',
        }),
      );
      evalWrap.appendChild(impactGroup);

      const energyGroup = group('今天的精力状态');
      const energyRow = createEl(doc, 'div', { cls: 'pfc-eval-energy', attrs: { role: 'group', 'aria-label': '精力状态' } });
      const energies: [number, string, string][] = [
        [1, 'frown', '疲惫'],
        [2, 'meh', '一般'],
        [3, 'smile', '充沛'],
      ];
      for (const [val, iconName, label] of energies) {
        const energyBtn = createEl(doc, 'button', {
          cls: `pfc-eval-energy__btn${evalData.energy === val ? ' is-active' : ''}`,
          attrs: {
            type: 'button',
            'data-action': 'finish-day-energy',
            'data-value': String(val),
            'aria-pressed': evalData.energy === val ? 'true' : 'false',
          },
        });
        energyBtn.appendChild(createIcon(doc, iconName, 'pfc-icon pfc-icon--sm'));
        energyBtn.appendChild(createEl(doc, 'span', { text: label }));
        energyRow.appendChild(energyBtn);
      }
      energyGroup.appendChild(energyRow);
      evalWrap.appendChild(energyGroup);

      const reflGroup = group('反思笔记');
      const refl = createEl(doc, 'textarea', {
        cls: 'pfc-field__control pfc-daily-summary__reflection',
        attrs: {
          rows: '4',
          'data-finish-eval-note': 'true',
          placeholder: '今天做得好的是什么？明天想改进什么？',
          'aria-label': '反思笔记',
        },
      });
      (refl as HTMLTextAreaElement).value = evalData.note ?? '';
      reflGroup.appendChild(refl);
      reflGroup.appendChild(
        createEl(doc, 'div', { cls: 'pfc-eval-group__hint', text: '离开输入框后自动保存到当天评估' }),
      );
      evalWrap.appendChild(reflGroup);
      content.appendChild(evalWrap);
    } else {
      const tomorrow = addDays(today, 1);
      const plan = createEl(doc, 'div', { cls: 'pfc-daily-summary__tomorrow' });
      const leftovers = stats.openToday;
      if (leftovers.length > 0) {
        const banner = createEl(doc, 'div', { cls: 'pfc-tomorrow-leftover' });
        banner.appendChild(
          createEl(doc, 'span', {
            text: `今天还有 ${leftovers.length} 项未完成：${leftovers.map((t) => t.title).join('、')}`,
          }),
        );
        banner.appendChild(
          createEl(doc, 'button', {
            cls: 'pfc-btn pfc-btn--accent',
            text: `从今日添加任务 (${leftovers.length})`,
            attrs: { type: 'button', 'data-action': 'finish-day-move-leftovers' },
          }),
        );
        plan.appendChild(banner);
      }

      plan.appendChild(
        createEl(doc, 'h3', {
          cls: 'pfc-daily-summary__group-title',
          text: `明日计划 · ${this.formatDateTitleCN(tomorrow)}`,
        }),
      );
      const addRow = createEl(doc, 'div', { cls: 'pfc-tomorrow-add' });
      const input = createEl(doc, 'input', {
        cls: 'pfc-field__control',
        attrs: {
          type: 'text',
          'data-role': 'finish-tomorrow-input',
          placeholder: `添加明天（${tomorrow}）的任务，回车确认`,
          'aria-label': '添加明天的任务',
          autocomplete: 'off',
        },
      });
      addRow.appendChild(input);
      addRow.appendChild(
        createEl(doc, 'button', {
          cls: 'pfc-btn pfc-btn--sm',
          text: '添加',
          attrs: { type: 'button', 'data-action': 'finish-tomorrow-add', 'data-date': tomorrow },
        }),
      );
      plan.appendChild(addRow);

      const tomorrowTasks = this.tasks.filter(
        (t) => t.parent === null && t.scheduled === tomorrow,
      );
      const tomorrowList = createEl(doc, 'div', { cls: 'pfc-tomorrow-list' });
      if (tomorrowTasks.length === 0) {
        tomorrowList.appendChild(
          createEl(doc, 'p', { cls: 'pfc-daily-summary__empty', text: '明天还没有安排任务' }),
        );
      } else {
        for (const task of tomorrowTasks) {
          const row = createEl(doc, 'div', {
            cls: `pfc-summary-row${task.done ? ' is-done' : ''}`,
            attrs: { 'data-task-id': task.pfcId },
          });
          row.appendChild(createEl(doc, 'span', { cls: 'pfc-summary-row__mark', text: task.done ? '✓' : '○' }));
          const mainCol = createEl(doc, 'div', { cls: 'pfc-summary-row__main' });
          mainCol.appendChild(createEl(doc, 'span', { cls: 'pfc-summary-row__title', text: task.title }));
          const metaParts: string[] = [];
          if (task.project) metaParts.push(task.project);
          for (const tag of task.tags) metaParts.push(`#${tag}`);
          if (taskEstimate(task) > 0) metaParts.push(formatMinutes(taskEstimate(task)));
          if (metaParts.length) {
            mainCol.appendChild(createEl(doc, 'span', { cls: 'pfc-summary-row__meta', text: metaParts.join(' · ') }));
          }
          row.appendChild(mainCol);
          tomorrowList.appendChild(row);
        }
      }
      plan.appendChild(tomorrowList);
      content.appendChild(plan);
    }
    inner.appendChild(content);

    // 关闭入口仅保留页面右上角一个关闭图标（不再在工具栏/底部重复放置关闭按钮）
    const actions = createEl(doc, 'div', { cls: 'pfc-daily-summary__actions' });
    actions.appendChild(
      createEl(doc, 'button', {
        cls: 'pfc-btn pfc-btn--accent pfc-daily-summary__finish-btn',
        attrs: { type: 'button', 'data-action': 'confirm-finish-day' },
      }),
    );
    const finishBtn = actions.lastElementChild as HTMLElement;
    finishBtn.appendChild(createIcon(doc, 'sun', 'pfc-icon pfc-icon--sm'));
    finishBtn.appendChild(createEl(doc, 'span', { text: '结束一天的工作' }));
    inner.appendChild(actions);
    page.appendChild(inner);
    return page;
  }

  private async finishMoveLeftoversToTomorrow(): Promise<Task[]> {
    const today = this.today();
    const tomorrow = addDays(today, 1);
    const ids = this.tasks
      .filter((t) => t.parent === null && !t.done && t.scheduled === today)
      .map((t) => t.pfcId);
    if (ids.length === 0) return [];
    await this.runUndoable(`已顺延 ${ids.length} 项到明天`, () =>
      this.services.taskStore.bulkUpdate(ids, { scheduled: tomorrow }),
    );
    return [];
  }

  private async addTomorrowTask(raw: string): Promise<void> {
    const title = raw.trim();
    if (!title) return;
    const tomorrow = addDays(this.today(), 1);
    try {
      const res = await this.enqueue(() =>
        this.services.taskStore.addTask({ title, scheduled: tomorrow }, { placement: { at: 'bottom' } }),
      );
      this.tasks = res.snapshot.tasks;
      this.syncUiAfterTaskReload();
      this.showUndoSnackbar(`已添加明天任务「${title}」`);
      this.render();
    } catch (err) {
      await this.handleError(err);
    }
  }

  private async saveDailyEvaluation(patch: { impact?: number; energy?: number; note?: string }): Promise<void> {
    const today = this.today();
    const map = { ...(this.settings().dailyEvaluation ?? {}) };
    const current = { ...(map[today] ?? {}) };
    if (patch.impact !== undefined) current.impact = patch.impact;
    if (patch.energy !== undefined) current.energy = patch.energy;
    if (patch.note !== undefined) {
      if (patch.note.trim() === '') delete current.note;
      else current.note = patch.note;
    }
    if (Object.keys(current).length === 0) delete map[today];
    else map[today] = current;
    try {
      await this.services.preferences.updateSettings({ dailyEvaluation: map });
    } catch {
      this.showError('保存每日评估失败');
    }
  }

  // ------------------------------------------------------------------ V010-17 专注模式

  private formatClockMs(ms: number): string {
    const total = Math.max(0, Math.floor(ms / 1000));
    const m = Math.floor(total / 60);
    const s = total % 60;
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }

  /** 工作日志最小计入阈值（分钟）；低于该值的分段只保留，不计入统计与已用时。 */
  private worklogMinMinutes(): number {
    return Math.max(0, Number(this.settings().worklogMinMinutes ?? 5));
  }

  private formatWorklogTime(entry: { at?: string }): string {
    if (!entry.at) return '';
    const ms = Date.parse(entry.at);
    if (!Number.isFinite(ms)) return '';
    const d = new Date(ms);
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  private worklogStats(): { today: number; week: number } {
    const today = this.today();
    const weekStart = this.weekStartDate(today);
    const threshold = this.worklogMinMinutes();
    let t = 0;
    let w = 0;
    for (const task of this.tasks) {
      for (const entry of task.worklog ?? []) {
        if (!isWorklogEntryCounted(entry, threshold)) continue;
        if (entry.date === today) t += entry.minutes;
        if (entry.date >= weekStart && entry.date <= today) w += entry.minutes;
      }
    }
    return { today: Math.round(t * 100) / 100, week: Math.round(w * 100) / 100 };
  }

  private weekStartDate(today: string): string {
    const startDow = this.settings().weekStartsOn === 0 ? 0 : 1;
    const [y, m, d] = today.split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d));
    const diff = (dt.getUTCDay() - startDow + 7) % 7;
    dt.setUTCDate(dt.getUTCDate() - diff);
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`;
  }

  private renderFocusMode(doc: Document): HTMLElement {
    const info = this.runningTimerInfo();
    const task = info?.task ?? this.findTask(this.selectedId);
    const focusCfg = this.settings().focus;
    const blocker = focusCfg.fullscreenBlocker || Boolean(this.focusBreak && this.settings().breakReminder.fullscreenBlocker);
    const layer = createEl(doc, 'div', {
      cls: `pfc-focus${this.focusBreak ? ' is-break' : ''}${blocker ? ' is-blocker' : ''}`,
      attrs: { 'data-role': 'focus-mode', role: 'dialog', 'aria-modal': 'true', 'aria-label': '专注模式' },
    });
    const layout = createEl(doc, 'div', { cls: 'pfc-focus__layout' });
    const top = createEl(doc, 'div', { cls: 'pfc-focus__top' });
    const stats = this.worklogStats();

    // 关闭按钮（右上角）：SP 弹窗的统一关闭位置
    top.appendChild(createEl(doc, 'div', { cls: 'pfc-focus__top-spacer' }));
    const modeWrap = createEl(doc, 'div', { cls: 'pfc-focus__modes' });
    top.appendChild(modeWrap);
    top.appendChild(
      createEl(doc, 'button', {
        cls: 'pfc-focus__icon-btn pfc-focus__close',
        text: '×',
        attrs: { type: 'button', 'data-action': 'close-focus', 'data-tooltip': '关闭专注模式' },
      }),
    );

    if (this.focusBreak) {
      const br = this.focusBreak;
      layout.classList.add('is-break');
      top.style.visibility = 'hidden';
      const breakMinutes = br.kind === 'long' ? focusCfg.longBreakMinutes : focusCfg.shortBreakMinutes;
      layout.appendChild(top);
      const taskRow = createEl(doc, 'div', { cls: 'pfc-focus__task-row' });
      taskRow.appendChild(createEl(doc, 'h3', {
        cls: 'pfc-focus__task',
        text: br.kind === 'long' ? '长休息 · 好好放松一下' : '短休息 · 起身活动一下',
      }));
      taskRow.appendChild(createEl(doc, 'div', {
        cls: 'pfc-focus__meta',
        text: `已完成 ${this.focusCycles} 个专注周期 · 建议休息 ${breakMinutes} 分钟 · 今日已专注 ${formatMinutes(stats.today)}`,
      }));
      layout.appendChild(taskRow);
      const clock = createEl(doc, 'div', { cls: 'pfc-focus__clock' });
      const ring = createEl(doc, 'div', { cls: 'pfc-focus__ring is-break-ring' });
      const totalMs = Math.max(1, br.endsAt - br.startedAt);
      const remain = Math.max(0, br.endsAt - Date.now());
      const pct = Math.max(0, Math.min(100, Math.round(((totalMs - remain) / totalMs) * 100)));
      ring.style.setProperty('--pfc-focus-progress', `${pct}`);
      ring.appendChild(createEl(doc, 'div', {
        cls: 'pfc-focus__time',
        text: this.formatClockMs(remain),
        attrs: { 'data-role': 'focus-break-time' },
      }));
      ring.appendChild(createEl(doc, 'div', { cls: 'pfc-focus__ring-caption', text: br.kind === 'long' ? '长休息' : '短休息' }));
      clock.appendChild(ring);
      layout.appendChild(clock);
      const bottom = createEl(doc, 'div', { cls: 'pfc-focus__bottom' });
      const play = createEl(doc, 'button', {
        cls: 'pfc-focus__fab',
        attrs: { type: 'button', 'data-action': 'focus-skip-break', 'data-tooltip': '跳过休息' },
      });
      play.appendChild(createIcon(doc, 'skip-forward'));
      bottom.appendChild(play);
      bottom.appendChild(createEl(doc, 'button', {
        cls: 'pfc-focus__pill-btn',
        text: '跳过休息',
        attrs: { type: 'button', 'data-action': 'focus-skip-break' },
      }));
      layout.appendChild(bottom);
      layer.appendChild(layout);
      return layer;
    }

    const modeLabels: Record<FocusModeKind, string> = { flowtime: '正计时', pomodoro: '番茄钟', countdown: '倒计时' };
    (['flowtime', 'pomodoro', 'countdown'] as FocusModeKind[]).forEach((mode) => {
      modeWrap.appendChild(createEl(doc, 'button', {
        cls: `pfc-focus__mode${focusCfg.mode === mode ? ' is-active' : ''}`,
        text: modeLabels[mode],
        attrs: { type: 'button', 'data-action': 'focus-set-mode', 'data-mode': mode },
      }));
    });
    layout.appendChild(top);

    // 任务行：切换按钮 · 居中标题 · 右侧完成按钮（对齐 SP focus-mode-task-row）
    const taskRow = createEl(doc, 'div', { cls: 'pfc-focus__task-row' });
    const switchBtn = createEl(doc, 'button', {
      cls: 'pfc-focus__icon-btn pfc-focus__switch',
      attrs: { type: 'button', 'data-action': 'focus-switch-task', 'data-tooltip': '切换专注任务' },
    });
    switchBtn.appendChild(createIcon(doc, 'repeat'));
    taskRow.appendChild(switchBtn);
    const titleWrap = createEl(doc, 'div', { cls: 'pfc-focus__title-wrap' });
    titleWrap.appendChild(createEl(doc, 'h3', { cls: 'pfc-focus__task', text: task ? task.title : '未选择任务' }));
    if (task?.parent) {
      const parent = this.findTask(task.parent);
      if (parent) titleWrap.appendChild(createEl(doc, 'div', { cls: 'pfc-focus__parent', text: parent.title }));
    }
    taskRow.appendChild(titleWrap);
    const finishBtn = createEl(doc, 'button', {
      cls: 'pfc-focus__icon-btn pfc-focus__finish',
      attrs: { type: 'button', 'data-action': 'focus-complete', 'data-tooltip': '完成任务并结束专注' },
    });
    finishBtn.appendChild(createIcon(doc, 'check'));
    taskRow.appendChild(finishBtn);
    layout.appendChild(taskRow);

    // 时钟区：圆环进度 + 居中时间 + 预估/已用信息
    const elapsedMs = info
      ? info.elapsedMs
      : task && taskSpent(task) > 0
        ? taskSpent(task) * 60_000
        : 0;
    const targetMs = focusCfg.mode === 'pomodoro'
      ? focusCfg.workMinutes * 60_000
      : focusCfg.mode === 'countdown'
        ? focusCfg.countdownMinutes * 60_000
        : null;
    const displayMs = targetMs !== null ? Math.max(0, targetMs - elapsedMs) : elapsedMs;
    const clock = createEl(doc, 'div', { cls: 'pfc-focus__clock' });
    const ring = createEl(doc, 'div', { cls: 'pfc-focus__ring' });
    const ringPct = targetMs !== null
      ? Math.max(0, Math.min(100, Math.round((elapsedMs / targetMs) * 100)))
      : Math.max(0, Math.min(100, Math.round(((elapsedMs % 60_000) / 60_000) * 100)));
    ring.style.setProperty('--pfc-focus-progress', `${ringPct}`);
    const minusBtn = createEl(doc, 'button', {
      cls: 'pfc-focus__adjust pfc-focus__adjust--minus',
      attrs: { type: 'button', 'data-action': 'focus-adjust-time', 'data-delta': '-1', 'data-tooltip': '减少 1 分钟' },
    });
    minusBtn.appendChild(createIcon(doc, 'minus'));
    ring.appendChild(minusBtn);
    const timeEl = createEl(doc, 'div', {
      cls: 'pfc-focus__time',
      text: targetMs !== null ? this.formatClockMs(displayMs) : formatElapsedMs(elapsedMs),
      attrs: { 'data-role': 'focus-time' },
    });
    ring.appendChild(timeEl);
    if (focusCfg.mode === 'pomodoro') {
      ring.appendChild(createEl(doc, 'div', { cls: 'pfc-focus__cycle', text: `第 ${this.focusCycles + 1} 个周期` }));
    }
    const plusBtn = createEl(doc, 'button', {
      cls: 'pfc-focus__adjust pfc-focus__adjust--plus',
      attrs: { type: 'button', 'data-action': 'focus-adjust-time', 'data-delta': '1', 'data-tooltip': '增加 1 分钟' },
    });
    plusBtn.appendChild(createIcon(doc, 'plus'));
    ring.appendChild(plusBtn);
    clock.appendChild(ring);

    if (task && taskEstimate(task) > 0) {
      const usedMin = elapsedMs / 60_000;
      const pct = Math.max(0, Math.min(100, Math.round((usedMin / taskEstimate(task)) * 100)));
      const metaRow = createEl(doc, 'div', { cls: 'pfc-focus__meta-row' });
      metaRow.appendChild(createEl(doc, 'div', { cls: 'pfc-focus__meta', text: `估时 ${formatMinutes(taskEstimate(task))} · 已用 ${formatMinutes(Math.round(usedMin * 100) / 100)} · ${pct}%` }));
      const prog = createEl(doc, 'div', { cls: 'pfc-focus__progress' });
      const fill = createEl(doc, 'div', { cls: 'pfc-focus__progress-fill' });
      fill.style.width = `${pct}%`;
      prog.appendChild(fill);
      metaRow.appendChild(prog);
      clock.appendChild(metaRow);
    } else if (targetMs !== null) {
      const pct = ringPct;
      clock.appendChild(createEl(doc, 'div', {
        cls: 'pfc-focus__meta',
        text: `${focusCfg.mode === 'pomodoro' ? `番茄 ${focusCfg.workMinutes}m` : `倒计时 ${focusCfg.countdownMinutes}m`} · 第 ${this.focusCycles + 1} 个周期 · ${pct}% · 今日已专注 ${formatMinutes(stats.today)}`,
      }));
    }
    if (focusCfg.mode === 'flowtime' && elapsedMs >= focusCfg.workMinutes * 60_000) {
      clock.appendChild(createEl(doc, 'div', {
        cls: 'pfc-focus__break-suggest',
        text: `已连续专注 ${formatMinutes(Math.round((elapsedMs / 60_000) * 10) / 10)}，建议休息 ${focusCfg.shortBreakMinutes} 分钟`,
      }));
    }
    clock.appendChild(createEl(doc, 'div', {
      cls: 'pfc-focus__cycles',
      text: `本会话周期 ${this.focusCycles} · 今日 ${formatMinutes(stats.today)} · 本周 ${formatMinutes(stats.week)}`,
    }));
    layout.appendChild(clock);

    // 底部控制：开始前为 FAB；进行中为暂停/继续 + 开始休息 + 总结束
    const bottom = createEl(doc, 'div', { cls: 'pfc-focus__bottom' });
    if (info) {
      const pauseBtn = createEl(doc, 'button', {
        cls: 'pfc-focus__fab',
        attrs: { type: 'button', 'data-action': 'focus-toggle-timer', 'data-tooltip': '暂停专注' },
      });
      pauseBtn.appendChild(createIcon(doc, 'pause'));
      bottom.appendChild(pauseBtn);
      bottom.appendChild(createEl(doc, 'div', { cls: 'pfc-focus__bottom-row' }));
      const row = bottom.querySelector('.pfc-focus__bottom-row') as HTMLElement;
      row.appendChild(createEl(doc, 'button', {
        cls: 'pfc-focus__pill-btn',
        text: '开始休息',
        attrs: { type: 'button', 'data-action': 'focus-take-break' },
      }));
      row.appendChild(createEl(doc, 'button', {
        cls: 'pfc-focus__pill-btn',
        text: '完成任务',
        attrs: { type: 'button', 'data-action': 'focus-complete' },
      }));
    } else {
      const playBtn = createEl(doc, 'button', {
        cls: 'pfc-focus__fab',
        attrs: { type: 'button', 'data-action': 'focus-toggle-timer', 'data-tooltip': '开始专注' },
      });
      playBtn.appendChild(createIcon(doc, 'play'));
      bottom.appendChild(playBtn);
      bottom.appendChild(createEl(doc, 'div', { cls: 'pfc-focus__hint', text: '点击开始专注' }));
    }
    layout.appendChild(bottom);
    layer.appendChild(layout);
    return layer;
  }

  private renderGroup(doc: Document, group: TaskGroup): HTMLElement {
    const collapsed = this.isGroupCollapsed(group);
    const wrap = createEl(doc, 'section', {
      cls: `pfc-group${collapsed ? ' is-collapsed' : ''}`,
      attrs: { 'data-group': group.id, 'data-kind': group.kind },
    });
    const header = createEl(doc, 'button', {
      cls: 'pfc-group__header',
      attrs: {
        type: 'button',
        'data-action': 'toggle-group',
        'data-group': group.id,
        'aria-expanded': collapsed ? 'false' : 'true',
      },
    });
    header.appendChild(createIcon(doc, 'chevron-down', 'pfc-icon pfc-group__chevron'));
    header.appendChild(createEl(doc, 'span', { cls: 'pfc-group__title', text: group.title }));
    header.appendChild(
      createEl(doc, 'span', { cls: 'pfc-group__count', text: String(group.tasks.length) }),
    );
    if (group.id !== 'inbox') wrap.appendChild(header);

    const items = createEl(doc, 'div', { cls: 'pfc-group__items' });
    for (const node of group.tasks) {
      this.renderDisplayNode(items, doc, node);
    }
    wrap.appendChild(items);
    return wrap;
  }

  private renderDisplayNode(container: HTMLElement, doc: Document, node: TaskNode): void {
    container.appendChild(this.renderTaskRow(doc, node, 0));
    const hasChildren = node.children.length > 0;
    const addingSubtask = this.subtaskInputFor === node.pfcId;
    if (!hasChildren && !addingSubtask) return;
    const collapsed = this.collapsedSubtasks.has(node.pfcId);
    if (collapsed) return;

    const sub = createEl(doc, 'div', {
      cls: 'pfc-subtasks',
      attrs: { 'data-parent-id': node.pfcId },
    });
    for (const child of node.children) {
      sub.appendChild(this.renderTaskRow(doc, child, 1));
    }
    if (addingSubtask) {
      const wrap = createEl(doc, 'div', { cls: 'pfc-subtask-add' });
      wrap.appendChild(
        createEl(doc, 'input', {
          cls: 'pfc-field__control pfc-subtask-input',
          attrs: {
            type: 'text',
            'data-subtask-input': node.pfcId,
            placeholder: '子任务标题（Enter 保存，Esc 取消）',
            'aria-label': '子任务标题',
          },
        }),
      );
      sub.appendChild(wrap);
      this.focusAfterRender = `[data-subtask-input="${attrValue(node.pfcId)}"]`;
    }
    container.appendChild(sub);
  }

  private renderTaskRow(doc: Document, node: TaskNode, depth: 0 | 1): HTMLElement {
    const classes = ['pfc-task'];
    if (node.done) classes.push('is-done');
    if (node.wontDo === true) classes.push('is-wont-do');
    if (this.settings().timerTaskId === node.pfcId) classes.push('is-running');
    if (this.selectedId === node.pfcId) classes.push('is-selected');
    if (this.selectedIds.size > 1 && this.selectedIds.has(node.pfcId)) classes.push('is-multi-selected');
    if (this.highlightedIds.has(node.pfcId)) classes.push('is-new');
    const row = createEl(doc, 'div', {
      cls: classes.join(' '),
      attrs: {
        'data-task-id': node.pfcId,
        'data-depth': String(depth),
        role: 'listitem',
        tabindex: '-1',
        draggable: 'true',
        'aria-selected': this.selectedId === node.pfcId ? 'true' : 'false',
      },
    });
    const dragHandle = createEl(doc, 'span', {
      cls: 'pfc-task__drag',
      attrs: { 'aria-hidden': 'true', title: '拖拽排序；拖到分组标题可改期/改分组' },
    });
    dragHandle.appendChild(createIcon(doc, 'grip-vertical', 'pfc-icon pfc-icon--sm'));
    row.appendChild(dragHandle);

    if (node.children.length > 0) {
      const collapsed = this.collapsedSubtasks.has(node.pfcId);
      row.appendChild(
        createEl(doc, 'button', {
          cls: 'pfc-task__toggle',
          text: '▾',
          attrs: {
            type: 'button',
            'data-action': 'toggle-subtasks',
            'data-task-id': node.pfcId,
            'aria-label': collapsed ? '展开子任务' : '折叠子任务',
            'aria-expanded': collapsed ? 'false' : 'true',
          },
        }),
      );
    }

    row.appendChild(
      createEl(doc, 'button', {
        cls: 'pfc-task__check',
        text: node.done ? '✓' : '',
        attrs: {
          type: 'button',
          role: 'checkbox',
          'data-action': 'toggle-done',
          'data-task-id': node.pfcId,
          'aria-checked': node.done ? 'true' : 'false',
          'aria-label': node.done ? `取消完成：${node.title}` : `完成任务：${node.title}`,
        },
      }),
    );

    const main = createEl(doc, 'div', { cls: 'pfc-task__main' });
    const line = createEl(doc, 'div', { cls: 'pfc-task__line' });
    if (this.editingId === node.pfcId) {
      const input = createEl(doc, 'input', {
        cls: 'pfc-task__title-input',
        attrs: {
          type: 'text',
          'data-inline-edit': node.pfcId,
          'aria-label': '编辑任务标题',
        },
      });
      (input as HTMLInputElement).value = this.editingDraft;
      line.appendChild(input);
    } else {
      line.appendChild(createEl(doc, 'span', { cls: 'pfc-task__title', text: node.title }));
    }
    main.appendChild(line);

    const meta = createEl(doc, 'div', { cls: 'pfc-task__meta' });
    if (node.project) {
      const hue = projectColor(node.project, this.settings().projectEntities ?? []);
      meta.appendChild(
        createEl(doc, 'span', {
          cls: `pfc-chip pfc-chip--project pfc-hue-${hue}`,
          text: node.project,
        }),
      );
    }
    for (const tag of node.tags) {
      meta.appendChild(createEl(doc, 'span', { cls: 'pfc-chip', text: `#${tag}` }));
    }
    if (node.scheduled) {
      meta.appendChild(
        this.iconChip(doc, 'pfc-chip--scheduled', 'calendar-clock', ` ${node.scheduled}${node.scheduledTime ? ` ${node.scheduledTime}` : ''}`),
      );
    }
    if (node.due) {
      meta.appendChild(
        this.iconChip(doc, 'pfc-chip--due', 'calendar-check', ` ${node.due}${node.dueTime ? ` ${node.dueTime}` : ''}`),
      );
    }
    if (node.priority) {
      meta.appendChild(
        createEl(doc, 'span', {
          cls: `pfc-chip pfc-chip--priority-${PRIORITY_CLASS[node.priority]}`,
          text: PRIORITY_LABELS[node.priority],
        }),
      );
    }
    if (taskEstimate(node) > 0) {
      meta.appendChild(this.iconChip(doc, 'pfc-chip--estimate', 'timer', ` ${formatMinutes(taskEstimate(node))}`));
    }
    if (taskSpent(node) > 0) {
      meta.appendChild(this.iconChip(doc, 'pfc-chip--spent', 'clock', ` ${formatMinutes(taskSpent(node))}`));
    }
    if (node.repeat) {
      meta.appendChild(this.iconChip(doc, 'pfc-chip--repeat', 'repeat', ` ${REPEAT_LABELS[node.repeat]}`));
    }
    if (node.remindAt) {
      meta.appendChild(this.iconChip(doc, 'pfc-chip--remind', 'bell', ` ${formatReminder(node.remindAt)}`));
    }
    if (node.parent === null && node.sectionId) {
      const secTitle = this.sectionTitle(node.sectionId);
      if (secTitle) {
        meta.appendChild(this.iconChip(doc, 'pfc-chip--section', 'layers', ` ${secTitle}`));
      }
    }
    if (node.wontDo === true) {
      meta.appendChild(createEl(doc, 'span', { cls: 'pfc-chip pfc-chip--wont-do', text: '不做' }));
    }
    if (taskNotes(node).trim() !== '') {
      meta.appendChild(createEl(doc, 'span', { cls: 'pfc-chip pfc-chip--notes', text: '备注' }));
    }
    if (this.settings().timerTaskId === node.pfcId) {
      meta.appendChild(
        createEl(doc, 'span', {
          cls: 'pfc-chip pfc-chip--timer-running',
          text: '⏱ 计时中',
          attrs: { 'data-role': 'row-timer' },
        }),
      );
    }
    if (meta.childNodes.length > 0) main.appendChild(meta);
    row.appendChild(main);

    // 右侧信息列（对齐 SP：今天/明天等相对日期徽标 + 备注图标）
    const side = createEl(doc, 'div', { cls: 'pfc-task__side' });
    if (node.scheduled) {
      side.appendChild(this.renderTaskWhen(doc, node.scheduled, node.scheduledTime ?? null, 'scheduled'));
    }
    if (node.due) {
      side.appendChild(this.renderTaskWhen(doc, node.due, node.dueTime ?? null, 'due'));
    }
    if (taskNotes(node).trim() !== '') {
      const note = createEl(doc, 'span', {
        cls: 'pfc-task__note-ico',
        attrs: { title: '含备注', 'aria-label': '含备注' },
      });
      note.appendChild(createIcon(doc, 'sticky-note', 'pfc-icon pfc-icon--sm'));
      side.appendChild(note);
    }
    if (side.childNodes.length > 0) row.appendChild(side);

    // 行尾悬停快捷操作（截图式：计时/添加子任务/显示隐藏详情）
    const actions = createEl(doc, 'div', { cls: 'pfc-task__actions' });
    const running = this.settings().timerTaskId === node.pfcId;
    actions.appendChild(
      createEl(doc, 'button', {
        cls: `pfc-icon-btn pfc-task__action pfc-task__play${running ? ' is-running' : ''}`,
        attrs: {
          type: 'button',
          'data-action': 'toggle-timer',
          'data-task-id': node.pfcId,
          'aria-label': running ? '暂停计时' : '开始计时',
          title: running ? '暂停计时' : '开始计时',
        },
      }),
    );
    actions.lastElementChild?.appendChild(
      createIcon(doc, running ? 'pause' : 'play', 'pfc-icon pfc-icon--sm'),
    );
    actions.appendChild(
      createEl(doc, 'button', {
        cls: 'pfc-icon-btn pfc-task__action pfc-task__subtask-btn',
        attrs: {
          type: 'button',
          'data-action': 'row-add-subtask',
          'data-task-id': node.pfcId,
          'aria-label': '添加子任务',
          title: '添加子任务',
        },
      }),
    );
    actions.lastElementChild?.appendChild(
      createIcon(doc, 'list-plus', 'pfc-icon pfc-icon--sm'),
    );
    actions.appendChild(
      createEl(doc, 'button', {
        cls: 'pfc-icon-btn pfc-task__action pfc-task__detail-toggle',
        attrs: {
          type: 'button',
          'data-action': 'toggle-detail',
          'data-task-id': node.pfcId,
          'aria-label': '显示/隐藏详细信息面板',
          title: '显示/隐藏详细信息面板',
        },
      }),
    );
    actions.lastElementChild?.appendChild(
      createIcon(doc, 'panel-right', 'pfc-icon pfc-icon--sm'),
    );
    row.appendChild(actions);
    return row;
  }

  private iconChip(doc: Document, cls: string, iconName: string, rest: string): HTMLElement {
    const el = createEl(doc, 'span', { cls: `pfc-chip ${cls}` });
    el.appendChild(createIcon(doc, iconName, 'pfc-chip__ico pfc-icon pfc-icon--xs'));
    el.appendChild(createEl(doc, 'span', { cls: 'pfc-chip__tx', text: rest.trim() }));
    return el;
  }

  private formatWhenLabel(dateStr: string, today: string): string {
    if (dateStr === today) return '今天';
    if (dateStr === addDays(today, 1)) return '明天';
    if (dateStr === addDays(today, -1)) return '昨天';
    if (dateStr === addDays(today, 2)) return '后天';
    const [, m, d] = dateStr.split('-').map(Number);
    const wd = weekdayShort(dateStr);
    if (!Number.isFinite(m) || !Number.isFinite(d)) return dateStr;
    const diff = Math.round(
      (Date.UTC(...(dateStr.split('-').map(Number) as [number, number, number])) -
        Date.UTC(...(today.split('-').map(Number) as [number, number, number]))) /
        86400000,
    );
    return diff > 2 && diff < 7 ? `${wd}` : `${m}月${d}日`;
  }

  private renderTaskWhen(
    doc: Document,
    dateStr: string,
    time: string | null,
    kind: 'scheduled' | 'due',
  ): HTMLElement {
    const today = this.today();
    const label = this.formatWhenLabel(dateStr, today);
    const isToday = dateStr === today;
    const overdue = kind === 'due' && dateStr < today;
    const el = createEl(doc, 'span', {
      cls: `pfc-task__when pfc-task__when--${kind}${isToday ? ' is-today' : ''}${overdue ? ' is-overdue' : ''}`,
      attrs: {
        title: `${kind === 'due' ? '截止' : '计划'}：${dateStr}${time ? ` ${time}` : ''}`,
        'aria-label': `${kind === 'due' ? '截止' : '计划'} ${label}${time ? ` ${time}` : ''}`,
      },
    });
    const iconName = kind === 'due' ? 'flag' : label === '今天' ? 'sun' : 'calendar';
    el.appendChild(createIcon(doc, iconName, 'pfc-icon pfc-icon--sm'));
    el.appendChild(createEl(doc, 'span', { cls: 'pfc-task__when-label', text: label }));
    if (time) el.appendChild(createEl(doc, 'span', { cls: 'pfc-task__when-time', text: time }));
    return el;
  }

  private drawerField(doc: Document, label: string, control: HTMLElement): HTMLElement {
    const wrap = createEl(doc, 'label', { cls: 'pfc-field pfc-detail-field' });
    wrap.appendChild(createEl(doc, 'span', { cls: 'pfc-field__label', text: label }));
    wrap.appendChild(control);
    return wrap;
  }

  private renderDrawer(doc: Document, task: Task): HTMLElement {
    const layer = createEl(doc, 'div', { cls: 'pfc-drawer-layer' });
    layer.appendChild(
      createEl(doc, 'div', {
        cls: 'pfc-drawer-backdrop',
        attrs: { 'data-action': 'close-drawer' },
      }),
    );
    const drawer = createEl(doc, 'aside', {
      cls: 'pfc-drawer',
      attrs: { role: 'dialog', 'aria-label': '任务详情', 'data-task-id': task.pfcId },
    });

    const body = createEl(doc, 'div', { cls: 'pfc-drawer__body' });

    // 父任务入口（对齐 SP 详情面板的父任务行）
    if (task.parent) {
      const parent = this.findTask(task.parent);
      if (parent) {
        const parentRow = createEl(doc, 'div', { cls: 'pfc-detail-meta pfc-drawer__parent', attrs: { 'data-role': 'parent-task' } });
        parentRow.appendChild(createEl(doc, 'span', { cls: 'pfc-detail-meta__label', text: '父任务' }));
        parentRow.appendChild(
          createEl(doc, 'button', {
            cls: 'pfc-link-btn',
            text: parent.title,
            attrs: {
              type: 'button',
              'data-action': 'drawer-open-task',
              'data-task-id': parent.pfcId,
              title: '打开父任务详情',
            },
          }),
        );
        body.appendChild(parentRow);
      }
    }

    // 标题：SP 风格无标签大标题输入
    const titleInput = createEl(doc, 'input', {
      cls: 'pfc-field__control pfc-drawer__title-input',
      attrs: { type: 'text', 'data-drawer-field': 'title', 'aria-label': '标题', placeholder: '任务标题' },
    });
    (titleInput as HTMLInputElement).value = task.title;
    body.appendChild(titleInput);


    // SP 风格属性行：左侧图标 + 字段名，右侧控件
    const makeRow = (iconName: string, label: string, control: HTMLElement, extraCls = ''): HTMLElement => {
      const row = createEl(doc, 'div', { cls: `pfc-drawer-row ${extraCls}`.trim() });
      const lab = createEl(doc, 'span', { cls: 'pfc-drawer-row__label' });
      lab.appendChild(createIcon(doc, iconName, 'pfc-icon pfc-icon--sm'));
      lab.appendChild(createEl(doc, 'span', { text: label }));
      row.appendChild(lab);
      row.appendChild(control);
      return row;
    };
    const makeStack = (...children: HTMLElement[]): HTMLElement => {
      const stack = createEl(doc, 'div', { cls: 'pfc-drawer-row__stack' });
      for (const child of children) stack.appendChild(child);
      return stack;
    };
    const makeInline = (...children: HTMLElement[]): HTMLElement => {
      const inline = createEl(doc, 'div', { cls: 'pfc-drawer-row__inline' });
      for (const child of children) inline.appendChild(child);
      return inline;
    };
    const props = createEl(doc, 'div', { cls: 'pfc-drawer__props' });

    const projectInput = createEl(doc, 'input', {
      cls: 'pfc-field__control',
      attrs: {
        type: 'text',
        'data-drawer-field': 'project',
        'aria-label': '项目',
        list: 'pfc-drawer-projects',
        placeholder: '无项目',
      },
    });
    (projectInput as HTMLInputElement).value = task.project ?? '';
    props.appendChild(makeRow('folder', '项目', projectInput));
    const datalist = createEl(doc, 'datalist', { attrs: { id: 'pfc-drawer-projects' } });
    for (const project of collectProjects(this.tasks)) {
      datalist.appendChild(createEl(doc, 'option', { attrs: { value: project } }));
    }
    body.appendChild(datalist);

    const prioritySelect = createEl(doc, 'select', {
      cls: 'pfc-field__control',
      attrs: { 'data-drawer-field': 'priority', 'aria-label': '优先级' },
    });
    const priorityChoices: { value: string; label: string }[] = [
      { value: '', label: '无优先级' },
      { value: 'high', label: '高' },
      { value: 'medium', label: '中' },
      { value: 'low', label: '低' },
    ];
    for (const choice of priorityChoices) {
      const opt = createEl(doc, 'option', { text: choice.label, attrs: { value: choice.value } });
      if ((task.priority ?? '') === choice.value) opt.selected = true;
      prioritySelect.appendChild(opt);
    }
    props.appendChild(makeRow('flag', '优先级', prioritySelect));

    const tagsWrap = createEl(doc, 'div', { cls: 'pfc-tag-editor' });
    for (const tag of task.tags) {
      const chip = createEl(doc, 'span', {
        cls: `pfc-tag-chip pfc-hue-${tagColor(tag, this.settings().tagEntities ?? [])}`,
      });
      const iconEmoji = tagIcon(tag, this.settings().tagEntities ?? []);
      if (iconEmoji) appendEntityIcon(doc, chip, iconEmoji, 'pfc-icon pfc-icon--xs');
      chip.appendChild(createEl(doc, 'span', { text: `#${tag}` }));
      chip.appendChild(
        createEl(doc, 'button', {
          cls: 'pfc-tag-chip__remove',
          text: '×',
          attrs: {
            type: 'button',
            'data-action': 'drawer-remove-tag',
            'data-tag': tag,
            'aria-label': `移除标签 ${tag}`,
          },
        }),
      );
      tagsWrap.appendChild(chip);
    }
    const addTagBtn = createEl(doc, 'button', {
      cls: 'pfc-btn pfc-btn--sm pfc-drawer-tag-add',
      attrs: {
        type: 'button',
        'data-action': 'open-drawer-tag-picker',
        'aria-label': '选择标签',
      },
    });
    addTagBtn.appendChild(createIcon(doc, 'plus', 'pfc-icon pfc-icon--sm'));
    addTagBtn.appendChild(createEl(doc, 'span', { text: task.tags.length > 0 ? '标签' : '添加标签' }));
    tagsWrap.appendChild(addTagBtn);
    props.appendChild(makeRow('tag', '标签', tagsWrap));

    const scheduledInput = createEl(doc, 'input', {
      cls: 'pfc-field__control pfc-drawer-date-input',
      attrs: { type: 'date', 'data-drawer-field': 'scheduled', 'aria-label': '计划日期' },
    });
    (scheduledInput as HTMLInputElement).value = task.scheduled ?? '';
    const scheduledTimeInput = createEl(doc, 'input', {
      cls: 'pfc-field__control pfc-drawer-time-input',
      attrs: { type: 'time', 'data-drawer-field': 'scheduledTime', 'aria-label': '计划时刻' },
    });
    (scheduledTimeInput as HTMLInputElement).value = task.scheduledTime ?? '';
    props.appendChild(
      makeRow(
        'calendar',
        '计划',
        makeStack(
          makeInline(
            scheduledInput,
            scheduledTimeInput,
            createEl(doc, 'button', {
              cls: 'pfc-btn pfc-btn--sm',
              text: '选择…',
              attrs: { type: 'button', 'data-action': 'open-deadline-dialog', 'data-target': 'scheduled', 'data-task-id': task.pfcId, title: '打开日期时间选择弹窗' },
            }),
          ),
          this.renderDrawerQuickDates(doc, 'scheduled'),
        ),
      ),
    );

    const dueInput = createEl(doc, 'input', {
      cls: 'pfc-field__control pfc-drawer-date-input',
      attrs: { type: 'date', 'data-drawer-field': 'due', 'aria-label': '截止日期' },
    });
    (dueInput as HTMLInputElement).value = task.due ?? '';
    const dueTimeInput = createEl(doc, 'input', {
      cls: 'pfc-field__control pfc-drawer-time-input',
      attrs: { type: 'time', 'data-drawer-field': 'dueTime', 'aria-label': '截止时刻' },
    });
    (dueTimeInput as HTMLInputElement).value = task.dueTime ?? '';
    props.appendChild(
      makeRow(
        'flag',
        '截止',
        makeStack(
          makeInline(
            dueInput,
            dueTimeInput,
            createEl(doc, 'button', {
              cls: 'pfc-btn pfc-btn--sm',
              text: '选择…',
              attrs: { type: 'button', 'data-action': 'open-deadline-dialog', 'data-target': 'due', 'data-task-id': task.pfcId, title: '打开截止日期与提醒弹窗' },
            }),
          ),
          this.renderDrawerQuickDates(doc, 'due'),
        ),
      ),
    );

    const repeatSelect = createEl(doc, 'select', {
      cls: 'pfc-field__control',
      attrs: { 'data-drawer-field': 'repeat', 'aria-label': '重复规则' },
    });
    repeatSelect.appendChild(createEl(doc, 'option', { text: '不重复', attrs: { value: '' } }));
    for (const rule of REPEAT_RULES) {
      repeatSelect.appendChild(
        createEl(doc, 'option', { text: REPEAT_LABELS[rule], attrs: { value: rule } }),
      );
    }
    repeatSelect.appendChild(
      createEl(doc, 'option', { text: '自定义重复…', attrs: { value: 'custom' } }),
    );
    const resolvedRepeat = resolveRepeatCfg(task);
    const repeatValue =
      resolvedRepeat?.quickSetting === 'custom'
        ? 'custom'
        : resolvedRepeat?.quickSetting && (REPEAT_RULES as readonly string[]).includes(resolvedRepeat.quickSetting)
          ? resolvedRepeat.quickSetting
          : (task.repeat ?? '');
    (repeatSelect as HTMLSelectElement).value = repeatValue;
    const repeatRow = makeRow('repeat', '重复', repeatSelect);
    const repeatSettingsBtn = createEl(doc, 'button', {
      cls: 'pfc-btn pfc-btn--sm pfc-repeat-open',
      attrs: {
        type: 'button',
        'data-action': 'open-repeat-dialog',
        'data-task-id': task.pfcId,
        title: '打开 SP 风格高级重复设置',
      },
    });
    repeatSettingsBtn.appendChild(createIcon(doc, 'settings', 'pfc-icon pfc-icon--xs'));
    repeatSettingsBtn.appendChild(createEl(doc, 'span', { text: describeRepeat(task) }));
    repeatRow.appendChild(repeatSettingsBtn);
    props.appendChild(repeatRow);

    const estimateInput = createEl(doc, 'input', {
      cls: 'pfc-field__control pfc-drawer-time-input',
      attrs: {
        type: 'number',
        min: '0',
        step: '5',
        'data-drawer-field': 'timeEstimate',
        'aria-label': '估时（分钟）',
        placeholder: '估时(分)',
      },
    });
    (estimateInput as HTMLInputElement).value = taskEstimate(task) > 0 ? String(taskEstimate(task)) : '';
    const spentInput = createEl(doc, 'input', {
      cls: 'pfc-field__control pfc-drawer-time-input',
      attrs: {
        type: 'number',
        min: '0',
        step: '5',
        'data-drawer-field': 'timeSpent',
        'aria-label': '已用时（分钟）',
        placeholder: '已用(分)',
      },
    });
    (spentInput as HTMLInputElement).value = taskSpent(task) > 0 ? String(taskSpent(task)) : '';
    const est = taskEstimate(task);
    const spent = taskSpent(task);
    const pct = est > 0 ? Math.min(100, Math.round((spent / est) * 100)) : 0;
    const remainText =
      est > 0
        ? spent >= est
          ? `已超出 ${formatMinutes(spent - est)}`
          : `剩余 ${formatMinutes(est - spent)}`
        : '未设置估时';
    const timeProgress = createEl(doc, 'div', {
      cls: 'pfc-drawer-time-summary',
      attrs: { 'data-role': 'time-progress' },
      text: `已用 ${formatMinutes(spent)}${est > 0 ? ` / 估时 ${formatMinutes(est)}` : ''}（${remainText}）· ${pct}%`,
    });
    props.appendChild(
      makeRow(
        'timer',
        '时间',
        makeStack(
          makeInline(
            estimateInput,
            spentInput,
            createEl(doc, 'button', {
              cls: 'pfc-btn pfc-btn--sm',
              text: '调整…',
              attrs: { type: 'button', 'data-action': 'open-time-dialog', 'data-task-id': task.pfcId, title: '打开时间估算弹窗' },
            }),
          ),
          timeProgress,
        ),
      ),
    );
    body.appendChild(props);

    // 子任务（对齐 SP subtasks 区）
    const section = createEl(doc, 'div', { cls: 'pfc-drawer__section' });
    const children = this.tasks.filter((t) => t.parent === task.pfcId);
    section.appendChild(
      createEl(doc, 'h3', {
        cls: 'pfc-drawer__section-title',
        text: `子任务（${children.length}）`,
      }),
    );
    const subList = createEl(doc, 'div', { cls: 'pfc-drawer__subtasks' });
    for (const child of children) {
      const subRow = createEl(doc, 'div', {
        cls: `pfc-drawer-subtask${child.done ? ' is-done' : ''}`,
      });
      subRow.appendChild(
        createEl(doc, 'button', {
          cls: 'pfc-task__check',
          text: child.done ? '✓' : '',
          attrs: {
            type: 'button',
            role: 'checkbox',
            'data-action': 'toggle-done',
            'data-task-id': child.pfcId,
            'aria-checked': child.done ? 'true' : 'false',
            'aria-label': child.done ? `取消完成：${child.title}` : `完成子任务：${child.title}`,
          },
        }),
      );
      subRow.appendChild(createEl(doc, 'span', { cls: 'pfc-drawer-subtask__title', text: child.title }));
      subRow.appendChild(
        createEl(doc, 'button', {
          cls: 'pfc-icon-btn pfc-btn--danger',
          text: '×',
          attrs: {
            type: 'button',
            'data-action': 'request-delete',
            'data-task-id': child.pfcId,
            'aria-label': `删除子任务：${child.title}`,
          },
        }),
      );
      subList.appendChild(subRow);
    }
    section.appendChild(subList);
    if (task.parent === null) {
      section.appendChild(
        createEl(doc, 'input', {
          cls: 'pfc-field__control',
          attrs: {
            type: 'text',
            'data-drawer-subtask-input': 'true',
            placeholder: '+ 添加子任务（Enter 保存）',
            'aria-label': '添加子任务',
          },
        }),
      );
    } else {
      section.appendChild(
        createEl(doc, 'div', { cls: 'pfc-drawer__hint', text: '子任务仅支持一层，不能在此子任务下继续添加。' }),
      );
    }
    body.appendChild(section);

    // 次要属性折叠，避免像旧版一样把详情面板塞满
    const more = createEl(doc, 'details', { cls: 'pfc-drawer__more' });
    more.appendChild(
      createEl(doc, 'summary', { cls: 'pfc-drawer__more-summary', text: '更多（提醒 / 项目分组）' }),
    );
    const moreBody = createEl(doc, 'div', { cls: 'pfc-drawer__more-body' });
    const remindInput = createEl(doc, 'input', {
      cls: 'pfc-field__control',
      attrs: { type: 'datetime-local', 'data-drawer-field': 'remindAt', 'aria-label': '提醒时间' },
    });
    (remindInput as HTMLInputElement).value = toDateTimeLocalValue(task.remindAt);
    moreBody.appendChild(makeRow('bell', '提醒时间', remindInput));

    const taskSections = sectionsForProject(this.settings().sections ?? [], task.project);
    const sectionSelect = createEl(doc, 'select', {
      cls: 'pfc-field__control',
      attrs: { 'data-drawer-field': 'sectionId', 'aria-label': '项目内分组' },
    });
    sectionSelect.appendChild(createEl(doc, 'option', { text: '无分组', attrs: { value: '' } }));
    for (const sec of taskSections) {
      sectionSelect.appendChild(
        createEl(doc, 'option', { text: sec.title, attrs: { value: sec.id } }),
      );
    }
    (sectionSelect as HTMLSelectElement).value = task.sectionId ?? '';
    moreBody.appendChild(makeRow('layers', '项目分组', sectionSelect));
    more.appendChild(moreBody);
    body.appendChild(more);

    // 工作日志：低于阈值的分段不计入，也不在界面展示（原始数据保留，调低阈值后可重新显示）
    const shownWorklog = (task.worklog ?? []).filter((w) => isWorklogEntryCounted(w, this.worklogMinMinutes()));
    if (shownWorklog.length > 0) {
      const wl = createEl(doc, 'section', {
        cls: 'pfc-drawer__worklog',
        attrs: { 'data-role': 'task-worklog' },
      });
      const total = shownWorklog.reduce((s, w) => s + w.minutes, 0);
      wl.appendChild(
        createEl(doc, 'div', {
          cls: 'pfc-attachments__head',
          text: `工作日志 · 共 ${formatMinutes(Math.round(total * 100) / 100)}（${shownWorklog.length} 段）`,
        }),
      );
      const sorted = [...shownWorklog].sort((a, b) => {
        if (a.date !== b.date) return a.date < b.date ? 1 : -1;
        return (b.at ?? '').localeCompare(a.at ?? '');
      });
      for (const entry of sorted) {
        const row = createEl(doc, 'div', {
          cls: 'pfc-worklog-row',
          attrs: { 'data-role': 'task-worklog-row', 'data-counted': 'true' },
        });
        const time = this.formatWorklogTime(entry);
        row.appendChild(createEl(doc, 'span', { text: time ? `${entry.date} ${time}` : entry.date }));
        row.appendChild(createEl(doc, 'span', { cls: 'pfc-worklog-row__value', text: formatMinutes(entry.minutes) }));
        wl.appendChild(row);
      }
      body.appendChild(wl);
    }
    const wlActions = createEl(doc, 'div', {
      cls: 'pfc-drawer__worklog-actions',
      attrs: { 'data-role': 'worklog-actions' },
    });
    wlActions.appendChild(
      createEl(doc, 'button', {
        cls: 'pfc-btn pfc-btn--sm',
        text: '统计 / 导出',
        attrs: { type: 'button', 'data-action': 'open-worklog-dialog', 'data-task-id': task.pfcId, title: '工作日志统计与 CSV 导出' },
      }),
    );
    body.appendChild(wlActions);

    const createdRow = createEl(doc, 'div', {
      cls: 'pfc-detail-meta pfc-drawer__created',
      attrs: { 'data-role': 'created-at' },
    });
    createdRow.appendChild(createEl(doc, 'span', { cls: 'pfc-detail-meta__label', text: '创建于' }));
    createdRow.appendChild(createEl(doc, 'span', { text: formatCreated(task.created) }));
    if (task.completedAt) {
      createdRow.appendChild(
        createEl(doc, 'span', {
          cls: 'pfc-detail-meta__done',
          text: `· 完成于 ${formatCreated(task.completedAt)}`,
        }),
      );
    }
    if (task.wontDo === true) {
      createdRow.appendChild(createEl(doc, 'span', { cls: 'pfc-chip pfc-chip--wont-do', text: '不做' }));
    }
    body.appendChild(createdRow);

    // 备注：仅保留一个纯文本框，固定在详情栏最底部；更长的想法请打开该任务的 Markdown 文件编辑
    const notesSection = createEl(doc, 'div', {
      cls: 'pfc-drawer__notes pfc-drawer__notes--bottom',
      attrs: { 'data-role': 'drawer-notes' },
    });
    const notesHead = createEl(doc, 'div', { cls: 'pfc-drawer__notes-head' });
    notesHead.appendChild(createEl(doc, 'span', { cls: 'pfc-drawer__notes-label', text: '备注' }));
    notesHead.appendChild(
      createEl(doc, 'button', {
        cls: 'pfc-btn pfc-btn--sm pfc-drawer__open-md',
        text: '打开 Markdown 文件',
        attrs: {
          type: 'button',
          'data-action': 'open-task-markdown-file',
          'data-task-id': task.pfcId,
          title: '在 Obsidian 中打开该任务对应的 Markdown 文件，可直接添加备注与想法',
          'aria-label': '打开该任务的 Markdown 文件',
        },
      }),
    );
    notesSection.appendChild(notesHead);
    const notesInput = createEl(doc, 'textarea', {
      cls: 'pfc-field__control pfc-notes-editor',
      attrs: {
        rows: '5',
        'data-drawer-field': 'notes',
        'aria-label': '任务备注',
        placeholder: '添加备注…',
      },
    });
    (notesInput as HTMLTextAreaElement).value = taskNotes(task);
    notesSection.appendChild(notesInput);
    body.appendChild(notesSection);

    drawer.appendChild(body);

    const footer = createEl(doc, 'div', { cls: 'pfc-drawer__footer' });
    footer.appendChild(
      createEl(doc, 'button', {
        cls: 'pfc-btn pfc-btn--danger',
        text: '删除任务',
        attrs: { type: 'button', 'data-action': 'request-delete', 'data-task-id': task.pfcId },
      }),
    );
    footer.appendChild(
      createEl(doc, 'button', {
        cls: 'pfc-btn',
        text: '关闭',
        attrs: { type: 'button', 'data-action': 'close-drawer' },
      }),
    );
    drawer.appendChild(footer);

    layer.appendChild(drawer);
    return layer;
  }

  private renderDrawerQuickDates(doc: Document, target: 'scheduled' | 'due'): HTMLElement {
    const row = createEl(doc, 'div', {
      cls: 'pfc-detail-quick-dates',
      attrs: { 'data-quick-dates': target, role: 'group', 'aria-label': '快捷日期' },
    });
    const options: [string, string][] = [
      ['today', '今天'],
      ['tomorrow', '明天'],
      ['next-week', '下周'],
      ['clear', '清除'],
    ];
    for (const [value, label] of options) {
      row.appendChild(
        createEl(doc, 'button', {
          cls: 'pfc-chip pfc-chip--toggle',
          text: label,
          attrs: {
            type: 'button',
            'data-action': 'drawer-quick-date',
            'data-target': target,
            'data-value': value,
          },
        }),
      );
    }
    return row;
  }

  private renderAttachmentsSection(doc: Document, task: Task): HTMLElement {
    const section = createEl(doc, 'section', {
      cls: 'pfc-drawer__attachments',
      attrs: { 'data-role': 'attachments', 'data-task-id': task.pfcId },
    });
    const head = createEl(doc, 'div', { cls: 'pfc-attachments__head' });
    head.appendChild(createIcon(doc, 'paperclip', 'pfc-icon pfc-icon--sm'));
    head.appendChild(createEl(doc, 'span', { text: `附件 (${(task.attachments ?? []).length})` }));
    section.appendChild(head);
    const drop = createEl(doc, 'div', {
      cls: 'pfc-attachments__drop',
      attrs: {
        'data-role': 'attachments-drop',
        'data-task-id': task.pfcId,
        title: '拖放文件/图片到此处，或直接粘贴剪贴板图片',
      },
    });
    const list = createEl(doc, 'div', { cls: 'pfc-attachments__list' });
    for (const att of task.attachments ?? []) {
      const row = createEl(doc, 'div', {
        cls: `pfc-attachment pfc-attachment--${att.type}`,
        attrs: { 'data-attachment-id': att.id },
      });
      if (att.type === 'image') {
        const src = att.path && this.services.attachments
          ? this.services.attachments.resourceUrl(att.path)
          : (att.dataUrl ?? att.url ?? '');
        if (src) {
          const img = createEl(doc, 'img', {
            cls: 'pfc-attachment__thumb',
            attrs: { src, alt: att.title, title: att.title },
          });
          img.addEventListener('click', () => void this.openAttachment(att));
          row.appendChild(img);
        }
      } else {
        row.appendChild(createIcon(doc, att.type === 'link' ? 'link' : 'file', 'pfc-icon pfc-icon--sm'));
      }
      const title = createEl(doc, 'button', {
        cls: 'pfc-attachment__title',
        text: att.title,
        attrs: { type: 'button', title: att.path ?? att.url ?? att.title },
      });
      title.addEventListener('click', () => void this.openAttachment(att));
      row.appendChild(title);
      row.appendChild(
        createEl(doc, 'button', {
          cls: 'pfc-icon-btn pfc-attachment__remove',
          text: '×',
          attrs: {
            type: 'button',
            'data-action': 'remove-attachment',
            'data-attachment-id': att.id,
            'aria-label': `删除附件 ${att.title}`,
          },
        }),
      );
      list.appendChild(row);
    }
    drop.appendChild(list);
    drop.appendChild(
      createEl(doc, 'div', {
        cls: 'pfc-attachments__empty',
        text: (task.attachments ?? []).length === 0
          ? '暂无附件 · 可上传图片/文件、添加链接，或拖放/粘贴'
          : '',
      }),
    );
    section.appendChild(drop);
    const urlRow = createEl(doc, 'div', { cls: 'pfc-attachments__link-row' });
    const urlInput = createEl(doc, 'input', {
      cls: 'pfc-field__control pfc-attachments__url-input',
      attrs: {
        type: 'text',
        'data-drawer-attachment-url': 'true',
        placeholder: '添加链接附件 https' + String.fromCharCode(58, 47, 47) + '…',
        'aria-label': '链接附件地址',
      },
    });
    urlRow.appendChild(urlInput);
    urlRow.appendChild(
      createEl(doc, 'button', {
        cls: 'pfc-btn pfc-btn--sm',
        text: '添加链接',
        attrs: { type: 'button', 'data-action': 'add-attachment-link', 'data-task-id': task.pfcId },
      }),
    );
    section.appendChild(urlRow);
    const actions = createEl(doc, 'div', { cls: 'pfc-attachments__actions' });
    actions.appendChild(
      createEl(doc, 'button', {
        cls: 'pfc-btn pfc-btn--sm',
        text: '上传图片',
        attrs: { type: 'button', 'data-action': 'attachment-pick-image', 'data-task-id': task.pfcId },
      }),
    );
    actions.appendChild(
      createEl(doc, 'button', {
        cls: 'pfc-btn pfc-btn--sm',
        text: '上传文件',
        attrs: { type: 'button', 'data-action': 'attachment-pick-file', 'data-task-id': task.pfcId },
      }),
    );
    section.appendChild(actions);
    section.appendChild(
      createEl(doc, 'input', {
        cls: 'pfc-attachments__file-input',
        attrs: {
          type: 'file',
          multiple: 'true',
          'data-role': 'attachment-file-input',
          'data-task-id': task.pfcId,
          'data-kind': 'file',
          accept: '*/*',
          'aria-label': '选择附件文件',
        },
      }),
    );
    return section;
  }

  private readBlobBuffer(blob: Blob): Promise<ArrayBuffer> {
    if (typeof blob.arrayBuffer === 'function') return blob.arrayBuffer();
    return new Promise((resolve, reject) => {
      const Reader = (globalThis as unknown as { FileReader?: typeof FileReader }).FileReader;
      if (!Reader) {
        reject(new Error('当前环境不支持读取附件'));
        return;
      }
      const reader = new Reader();
      reader.onload = () => resolve(reader.result as ArrayBuffer);
      reader.onerror = () => reject(reader.error ?? new Error('读取附件失败'));
      reader.readAsArrayBuffer(blob);
    });
  }

  private async blobToDataUrl(blob: Blob): Promise<string> {
    if (typeof blob.arrayBuffer === 'function') {
      const buf = await blob.arrayBuffer();
      const bytes = new Uint8Array(buf);
      let binary = '';
      for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]);
      const b64 = typeof btoa === 'function' ? btoa(binary) : Buffer.from(bytes).toString('base64');
      return `data:${blob.type || 'application/octet-stream'};base64,${b64}`;
    }
    return new Promise((resolve, reject) => {
      const Reader = (globalThis as unknown as { FileReader?: typeof FileReader }).FileReader;
      if (!Reader) { reject(new Error('cannot read blob')); return; }
      const r = new Reader();
      r.onload = () => resolve(String(r.result ?? ''));
      r.onerror = () => reject(r.error ?? new Error('cannot read blob'));
      r.readAsDataURL(blob);
    });
  }

  private async handleAttachmentFiles(taskId: string, files: File[], kind: 'file' | 'image' = 'file'): Promise<void> {
    const task = this.findTask(taskId);
    if (!task || files.length === 0) return;
    if (!this.settings().shortSyntax.enabled) {
      // 附件能力不随短语法关闭；保留占位以便未来开关扩展
    }
    try {
      const added: TaskAttachment[] = [];
      for (const file of files) {
        const safeName = (file.name || `attachment-${Date.now()}`).replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 80);
        const type: TaskAttachment['type'] = kind === 'image' || String(file.type).startsWith('image/') ? 'image' : 'file';
        const path = `PFC/attachments/${taskId}/${Date.now()}-${added.length}-${safeName}`;
        const base = {
          id: `att_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
          type,
          title: file.name || safeName,
          created: new Date().toISOString(),
        };
        if (this.services.attachments) {
          const buf = await this.readBlobBuffer(file);
          await this.services.attachments.writeBinary(path, buf);
          added.push({ ...base, path });
        } else {
          const dataUrl = await this.blobToDataUrl(file);
          added.push({ ...base, dataUrl, path });
        }
      }
      const next = [...(task.attachments ?? []), ...added];
      await this.runUndoable(`已添加 ${added.length} 个附件`, () =>
        this.services.taskStore.updateTask(taskId, { attachments: next }),
      );
      this.showSnackbar(`已添加 ${added.length} 个附件`);
      this.render();
    } catch (err) {
      this.showError(`添加附件失败：${this.errorMessage(err)}`);
      this.render();
    }
  }

  private async addAttachmentLink(taskId: string, rawUrl: string): Promise<void> {
    const task = this.findTask(taskId);
    const url = rawUrl.trim();
    if (!task || !url) return;
    if (!/^https?:\/\//i.test(url)) {
      const _sep = String.fromCharCode(58, 47, 47);
        this.showError('链接需以 http' + _sep + ' 或 https' + _sep + ' 开头');
      this.render();
      return;
    }
    let title = url;
    try { title = new URL(url).hostname || url; } catch { /* 保留原链接 */ }
    const att: TaskAttachment = {
      id: `att_${Date.now().toString(36)}`,
      type: 'link',
      title,
      url,
      created: new Date().toISOString(),
    };
    await this.runUndoable('已添加链接附件', () =>
      this.services.taskStore.updateTask(taskId, { attachments: [...(task.attachments ?? []), att] }),
    );
    this.showSnackbar('已添加链接附件');
    this.render();
  }

  private async removeAttachment(taskId: string, attachmentId: string): Promise<void> {
    const task = this.findTask(taskId);
    if (!task) return;
    const target = (task.attachments ?? []).find((a) => a.id === attachmentId);
    const next = (task.attachments ?? []).filter((a) => a.id !== attachmentId);
    await this.runUndoable('已删除附件', () =>
      this.services.taskStore.updateTask(taskId, { attachments: next }),
    );
    if (target?.path && this.services.attachments) {
      try { await this.services.attachments.remove(target.path); } catch { /* 忽略清理失败 */ }
    }
    this.showSnackbar('已删除附件');
    this.render();
  }

  private async openAttachment(att: TaskAttachment): Promise<void> {
    if (att.type === 'link' && att.url) {
      const win = this.doc?.defaultView ?? (typeof window !== 'undefined' ? window : null);
      try { win?.open(att.url, '_blank', 'noopener'); } catch { /* 忽略弹窗拦截 */ }
      return;
    }
    if (att.path && this.services.attachments) {
      await this.services.attachments.open(att.path);
    } else if (att.url) {
      this.doc?.defaultView?.open(att.url, '_blank', 'noopener');
    } else {
      this.showSnackbar('该附件没有可打开的本地路径');
      this.render();
    }
  }

  private async insertNoteMarkdown(md: string, kind: string): Promise<void> {
    const task = this.findTask(this.drawerId);
    if (!task) return;
    const textarea = this.rootEl?.querySelector('[data-drawer-field="notes"]') as HTMLTextAreaElement | null;
    let value = textarea ? textarea.value : taskNotes(task);
    let template = md;
    if (md === '' && kind === 'insert') {
      template = (this.settings().taskBehavior.notesTemplate || '## 目标\n- [ ] \n\n## 记录\n- ');
    }
    const start = textarea?.selectionStart ?? value.length;
    const end = textarea?.selectionEnd ?? value.length;
    if (kind === 'wrap') {
      const selected = value.slice(start, end) || '文字';
      value = `${value.slice(0, start)}${template}${selected}${template}${value.slice(end)}`;
    } else if (kind === 'prefix') {
      const lineStart = value.lastIndexOf('\n', Math.max(0, start - 1)) + 1;
      value = `${value.slice(0, lineStart)}${template}${value.slice(lineStart)}`;
    } else {
      value = `${value.slice(0, start)}${template}${value.slice(end)}`;
    }
    this.notesPreviewMode = false;
    await this.commitDrawerField('notes', value);
  }

  // ------------------------------------------------------------------ V010-26：SP 风格小弹窗

  private openTimeDialog(taskId: string): void {
    const task = this.findTask(taskId);
    if (!task) return;
    this.timeDialog = {
      taskId,
      estimate: taskEstimate(task),
      spent: taskSpent(task),
      entries: (task.worklog ?? []).map((e) => ({ date: e.date, minutes: e.minutes, at: e.at })),
      error: null,
    };
    this.render();
  }

  private renderTimeDialog(doc: Document): HTMLElement {
    const dlg = this.timeDialog;
    if (!dlg) return createEl(doc, 'div');
    const task = this.findTask(dlg.taskId);
    const layer = createEl(doc, 'div', {
      cls: 'pfc-modal pfc-time-dialog',
      attrs: { 'data-role': 'time-dialog', role: 'dialog', 'aria-modal': 'true', 'aria-label': '时间估算' },
    });
    layer.appendChild(createEl(doc, 'div', { cls: 'pfc-modal__backdrop', attrs: { 'data-action': 'close-time-dialog' } }));
    const card = createEl(doc, 'div', { cls: 'pfc-modal__card pfc-modal__card--wide' });
    card.appendChild(createEl(doc, 'h3', { cls: 'pfc-modal__title', text: `时间估算${task ? ` · ${task.title}` : ''}` }));
    card.appendChild(createEl(doc, 'div', { cls: 'pfc-modal__desc', text: `拖动滑块调整今日已用与估时；可为其他日期补充记录（同一天可多条；低于 ${this.worklogMinMinutes()} 分钟的分段不计入统计，也不会显示）。` }));
    if (dlg.error) card.appendChild(createEl(doc, 'div', { cls: 'pfc-form-error', text: dlg.error }));

    const makeSlider = (label: string, field: 'estimate' | 'spent', value: number): HTMLElement => {
      const wrap = createEl(doc, 'div', { cls: 'pfc-time-dialog__field' });
      const head = createEl(doc, 'div', { cls: 'pfc-time-dialog__field-head' });
      head.appendChild(createEl(doc, 'span', { text: label }));
      head.appendChild(createEl(doc, 'strong', {
        text: formatMinutes(value),
        attrs: { 'data-role': `time-dialog-${field}-value` },
      }));
      wrap.appendChild(head);
      const range = createEl(doc, 'input', {
        cls: 'pfc-time-dialog__slider',
        attrs: { type: 'range', min: '0', max: '480', step: '5', 'data-dialog-field': field, 'aria-label': label },
      }) as HTMLInputElement;
      range.value = String(value);
      wrap.appendChild(range);
      const presets = createEl(doc, 'div', { cls: 'pfc-time-dialog__presets' });
      for (const m of [15, 30, 60, 120]) {
        presets.appendChild(createEl(doc, 'button', {
          cls: 'pfc-chip pfc-chip--toggle',
          text: m >= 60 ? `${m / 60} 小时` : `${m} 分钟`,
          attrs: { type: 'button', 'data-action': 'time-dialog-preset', 'data-field': field, 'data-minutes': String(m) },
        }));
      }
      wrap.appendChild(presets);
      return wrap;
    };
    card.appendChild(makeSlider('估时', 'estimate', dlg.estimate));
    card.appendChild(makeSlider('今日已用', 'spent', dlg.spent));

    const extraTitle = createEl(doc, 'div', { cls: 'pfc-time-dialog__section-title', text: '为其他日期添加已用时间' });
    card.appendChild(extraTitle);
    const entriesWrap = createEl(doc, 'div', {
      cls: 'pfc-time-dialog__entries',
      attrs: { 'data-role': 'time-dialog-entries' },
    });
    const threshold = this.worklogMinMinutes();
    const visibleEntries = [...dlg.entries].map((entry, index) => ({ entry, index }))
      .filter(({ entry }) => isWorklogEntryCounted(entry, threshold));
    if (visibleEntries.length === 0) {
      entriesWrap.appendChild(createEl(doc, 'div', { cls: 'pfc-muted', text: '暂无计入的已用记录。' }));
    }
    visibleEntries
      .sort((a, b) => (a.entry.date === b.entry.date ? (b.entry.at ?? '').localeCompare(a.entry.at ?? '') : (a.entry.date < b.entry.date ? 1 : -1)))
      .forEach(({ entry, index }) => {
      const row = createEl(doc, 'div', {
        cls: 'pfc-worklog-row',
        attrs: { 'data-role': 'time-dialog-entry' },
      });
      const time = this.formatWorklogTime(entry);
      row.appendChild(createEl(doc, 'span', { text: time ? `${entry.date} ${time}` : entry.date }));
      row.appendChild(createEl(doc, 'span', { cls: 'pfc-worklog-row__value', text: formatMinutes(entry.minutes) }));
      row.appendChild(createEl(doc, 'button', {
        cls: 'pfc-icon-btn',
        text: '×',
        attrs: { type: 'button', 'data-action': 'time-dialog-remove-entry', 'data-entry-index': String(index), 'aria-label': `删除 ${entry.date} 的这条记录` },
      }));
      entriesWrap.appendChild(row);
    });
    card.appendChild(entriesWrap);
    const addRow = createEl(doc, 'div', { cls: 'pfc-time-dialog__add' });
    const dateIn = createEl(doc, 'input', {
      cls: 'pfc-field__control',
      attrs: { type: 'date', 'data-dialog-field': 'extraDate', 'aria-label': '其他日期' },
    }) as HTMLInputElement;
    dateIn.value = this.today();
    const minsIn = createEl(doc, 'input', {
      cls: 'pfc-field__control',
      attrs: { type: 'number', min: '1', max: '1440', step: '5', placeholder: '分钟', 'data-dialog-field': 'extraMinutes', 'aria-label': '已用分钟' },
    }) as HTMLInputElement;
    minsIn.value = '30';
    addRow.appendChild(dateIn);
    addRow.appendChild(minsIn);
    addRow.appendChild(createEl(doc, 'button', {
      cls: 'pfc-btn pfc-btn--sm',
      text: '+ 添加日期',
      attrs: { type: 'button', 'data-action': 'time-dialog-add-entry' },
    }));
    card.appendChild(addRow);

    const actions = createEl(doc, 'div', { cls: 'pfc-modal__actions' });
    actions.appendChild(createEl(doc, 'button', {
      cls: 'pfc-btn', text: '取消', attrs: { type: 'button', 'data-action': 'close-time-dialog' },
    }));
    actions.appendChild(createEl(doc, 'button', {
      cls: 'pfc-btn pfc-btn--accent', text: '保存', attrs: { type: 'button', 'data-action': 'save-time-dialog' },
    }));
    card.appendChild(actions);
    layer.appendChild(card);
    return layer;
  }

  private readDialogInput(field: string, scope: string): string {
    const el = this.rootEl?.querySelector(`[data-role="${scope}"] [data-dialog-field="${field}"]`) as HTMLInputElement | HTMLSelectElement | null;
    return el ? el.value : '';
  }

  private saveTimeDialog(): void {
    const dlg = this.timeDialog;
    if (!dlg) return;
    const id = dlg.taskId;
    const estRaw = Number(this.readDialogInput('estimate', 'time-dialog'));
    const spentRaw = Number(this.readDialogInput('spent', 'time-dialog'));
    const estimate = Number.isFinite(estRaw) ? Math.max(0, Math.min(1440, Math.round(estRaw))) : dlg.estimate;
    const spent = Number.isFinite(spentRaw) ? Math.max(0, Math.min(1440, Math.round(spentRaw))) : dlg.spent;
    const entries = dlg.entries.map((e) => ({ ...e }));
    this.timeDialog = null;
    void this.runUndoable('已更新时间估算', () =>
      this.services.taskStore.updateTask(id, { timeEstimate: estimate, timeSpent: spent, worklog: entries }),
    );
  }

  private openDeadlineDialog(taskId: string, target: 'scheduled' | 'due'): void {
    const task = this.findTask(taskId);
    if (!task) return;
    let preset = '';
    if (task.remindAt) {
      const remMs = new Date(task.remindAt).getTime();
      const base = this.taskDateTimeMs(target === 'due' ? task.due : task.scheduled, target === 'due' ? task.dueTime : task.scheduledTime);
      if (Number.isFinite(remMs) && base !== null) {
        const diff = Math.round((base - remMs) / 60000);
        const known = [0, 5, 10, 30, 60];
        preset = String(known.includes(diff) ? diff : 0);
      } else {
        preset = '0';
      }
    }
    this.deadlineDialog = {
      taskId,
      target,
      date: (target === 'due' ? task.due : task.scheduled) ?? '',
      time: (target === 'due' ? task.dueTime : task.scheduledTime) ?? '',
      remindPreset: preset,
      error: null,
    };
    this.render();
  }

  private taskDateTimeMs(date: string | null | undefined, time: string | null | undefined): number | null {
    if (!date) return null;
    const t = time && /^\d{2}:\d{2}$/.test(time) ? time : '09:00';
    const ms = new Date(`${date}T${t}:00`).getTime();
    return Number.isFinite(ms) ? ms : null;
  }

  private renderDeadlineDialog(doc: Document): HTMLElement {
    const dlg = this.deadlineDialog;
    if (!dlg) return createEl(doc, 'div');
    const task = this.findTask(dlg.taskId);
    const isDue = dlg.target === 'due';
    const layer = createEl(doc, 'div', {
      cls: 'pfc-modal pfc-deadline-dialog',
      attrs: { 'data-role': 'deadline-dialog', role: 'dialog', 'aria-modal': 'true', 'aria-label': isDue ? '截止日期与提醒' : '计划日期与时间' },
    });
    layer.appendChild(createEl(doc, 'div', { cls: 'pfc-modal__backdrop', attrs: { 'data-action': 'close-deadline-dialog' } }));
    const card = createEl(doc, 'div', { cls: 'pfc-modal__card pfc-modal__card--wide' });
    card.appendChild(createEl(doc, 'h3', {
      cls: 'pfc-modal__title',
      text: `${isDue ? '截止日期与提醒' : '计划日期与时间'}${task ? ` · ${task.title}` : ''}`,
    }));
    card.appendChild(createEl(doc, 'div', { cls: 'pfc-modal__desc', text: '选择日期与时间，可同时设置提醒；保存后写回任务行（计划 / 截止日期 / pfc 元数据）。' }));
    if (dlg.error) card.appendChild(createEl(doc, 'div', { cls: 'pfc-form-error', text: dlg.error }));

    const quickWrap = createEl(doc, 'div', { cls: 'pfc-detail-quick-dates pfc-deadline-dialog__quick' });
    for (const [value, label] of [['today', '今天'], ['tomorrow', '明天'], ['next-week', '下周一'], ['clear', '清除']] as [string, string][]) {
      quickWrap.appendChild(createEl(doc, 'button', {
        cls: `pfc-chip pfc-chip--toggle${(value === 'clear' && dlg.date === '') ? ' is-active' : ''}`,
        text: label,
        attrs: { type: 'button', 'data-action': 'deadline-quick', 'data-value': value },
      }));
    }
    card.appendChild(quickWrap);

    const fields = createEl(doc, 'div', { cls: 'pfc-deadline-dialog__rows' });
    const dateRow = createEl(doc, 'label', { cls: 'pfc-deadline-dialog__row' });
    dateRow.appendChild(createEl(doc, 'span', { text: '日期' }));
    const dateIn = createEl(doc, 'input', {
      cls: 'pfc-field__control',
      attrs: { type: 'date', 'data-dialog-field': 'date', 'aria-label': '日期' },
    }) as HTMLInputElement;
    dateIn.value = dlg.date;
    dateRow.appendChild(dateIn);
    fields.appendChild(dateRow);

    const timeRow = createEl(doc, 'label', { cls: 'pfc-deadline-dialog__row' });
    timeRow.appendChild(createEl(doc, 'span', { text: '时间' }));
    const timeIn = createEl(doc, 'input', {
      cls: 'pfc-field__control',
      attrs: { type: 'time', 'data-dialog-field': 'time', 'aria-label': '时间' },
    }) as HTMLInputElement;
    timeIn.value = dlg.time;
    timeRow.appendChild(timeIn);
    fields.appendChild(timeRow);

    const remRow = createEl(doc, 'label', { cls: 'pfc-deadline-dialog__row' });
    remRow.appendChild(createEl(doc, 'span', { text: '提醒' }));
    const remSel = createEl(doc, 'select', {
      cls: 'pfc-field__control',
      attrs: { 'data-dialog-field': 'remindPreset', 'aria-label': '提醒时间' },
    }) as HTMLSelectElement;
    for (const [value, label] of [['', '不提醒'], ['0', '准时提醒'], ['5', '提前 5 分钟'], ['10', '提前 10 分钟'], ['30', '提前 30 分钟'], ['60', '提前 60 分钟']] as [string, string][]) {
      const opt = createEl(doc, 'option', { text: label, attrs: { value } }) as HTMLOptionElement;
      if (value === dlg.remindPreset) opt.selected = true;
      remSel.appendChild(opt);
    }
    remSel.value = dlg.remindPreset;
    remRow.appendChild(remSel);
    fields.appendChild(remRow);
    card.appendChild(fields);

    const actions = createEl(doc, 'div', { cls: 'pfc-modal__actions' });
    actions.appendChild(createEl(doc, 'button', {
      cls: 'pfc-btn pfc-btn--danger',
      text: isDue ? '移除截止' : '清除计划',
      attrs: { type: 'button', 'data-action': 'deadline-remove' },
    }));
    actions.appendChild(createEl(doc, 'button', {
      cls: 'pfc-btn', text: '取消', attrs: { type: 'button', 'data-action': 'close-deadline-dialog' },
    }));
    actions.appendChild(createEl(doc, 'button', {
      cls: 'pfc-btn pfc-btn--accent', text: isDue ? '设置截止' : '设置计划', attrs: { type: 'button', 'data-action': 'save-deadline-dialog' },
    }));
    card.appendChild(actions);
    layer.appendChild(card);
    return layer;
  }

  private saveDeadlineDialog(remove = false): void {
    const dlg = this.deadlineDialog;
    if (!dlg) return;
    const id = dlg.taskId;
    const isDue = dlg.target === 'due';
    let date = '';
    let time = '';
    let preset = '';
    if (!remove) {
      date = this.readDialogInput('date', 'deadline-dialog');
      time = this.readDialogInput('time', 'deadline-dialog');
      preset = this.readDialogInput('remindPreset', 'deadline-dialog');
    }
    let remindAt: string | null | undefined;
    if (remove) {
      remindAt = null;
    } else if (date && preset !== '') {
      const base = this.taskDateTimeMs(date, time);
      if (base !== null) {
        const offset = Number(preset);
        const minutes = Number.isFinite(offset) ? offset : 0;
        remindAt = new Date(base - minutes * 60000).toISOString();
      }
    } else if (date && preset === '') {
      remindAt = null;
    }
    const patch: TaskPatch = isDue
      ? { due: date || null, dueTime: date && time ? time : null }
      : { scheduled: date || null, scheduledTime: date && time ? time : null };
    if (remindAt !== undefined) patch.remindAt = remindAt;
    this.deadlineDialog = null;
    if (id) this.reminderDismissed.delete(id);
    void this.runUndoable(remove ? '已清除日期' : '已保存日期设置', () =>
      this.services.taskStore.updateTask(id, patch),
    );
  }

  private async snoozeTask(taskId: string, minutes: number): Promise<void> {
    const task = this.findTask(taskId);
    if (!task) return;
    const next = new Date(Date.now() + Math.max(1, minutes) * 60000).toISOString();
    this.reminderDismissed.delete(taskId);
    this.reminderPreviewDismissed.delete(taskId);
    await this.runUndoable(`已推迟 ${minutes} 分钟`, () =>
      this.services.taskStore.updateTask(taskId, { remindAt: next }),
    );
  }

  private async snoozeMany(taskIds: string[], minutes: number): Promise<void> {
    const ids = taskIds.filter((id) => this.findTask(id));
    if (ids.length === 0) return;
    const next = new Date(Date.now() + Math.max(1, minutes) * 60000).toISOString();
    for (const id of ids) {
      this.reminderDismissed.delete(id);
      this.reminderPreviewDismissed.delete(id);
    }
    await this.runUndoable(`已将 ${ids.length} 条提醒推迟 ${minutes} 分钟`, async () => {
      let last: unknown = null;
      for (const id of ids) {
        last = await this.services.taskStore.updateTask(id, { remindAt: next });
      }
      return last as never;
    });
  }

  private async clearManyReminders(taskIds: string[]): Promise<void> {
    const ids = taskIds.filter((id) => this.findTask(id));
    if (ids.length === 0) return;
    await this.runUndoable(`已清除 ${ids.length} 条提醒`, async () => {
      let last: unknown = null;
      for (const id of ids) {
        last = await this.services.taskStore.updateTask(id, { remindAt: null });
      }
      return last as never;
    });
  }

  private renderReminderCenter(doc: Document): HTMLElement {
    const now = Date.now();
    const all = this.tasks
      .filter((t) => !t.done && t.remindAt && Number.isFinite(new Date(t.remindAt).getTime()))
      .sort((a, b) => new Date(a.remindAt as string).getTime() - new Date(b.remindAt as string).getTime());
    const due = all.filter((t) => new Date(t.remindAt as string).getTime() <= now);
    const upcoming = all.filter((t) => new Date(t.remindAt as string).getTime() > now);
    const layer = createEl(doc, 'div', {
      cls: 'pfc-modal pfc-reminder-center',
      attrs: { 'data-role': 'reminder-center', role: 'dialog', 'aria-modal': 'true', 'aria-label': '提醒中心' },
    });
    layer.appendChild(createEl(doc, 'div', { cls: 'pfc-modal__backdrop', attrs: { 'data-action': 'close-reminders' } }));
    const card = createEl(doc, 'div', { cls: 'pfc-modal__card pfc-modal__card--wide' });
    const titleRow = createEl(doc, 'div', { cls: 'pfc-reminder-center__head' });
    const centerTitle = createEl(doc, 'h3', { cls: 'pfc-modal__title pfc-reminder-center__heading' });
    centerTitle.appendChild(createIcon(doc, 'bell', 'pfc-icon pfc-icon--sm'));
    centerTitle.appendChild(createEl(doc, 'span', { text: `提醒中心（${all.length}）` }));
    titleRow.appendChild(centerTitle);
    titleRow.appendChild(createEl(doc, 'button', {
      cls: 'pfc-icon-btn', text: '×', attrs: { type: 'button', 'data-action': 'close-reminders', 'aria-label': '关闭提醒中心' },
    }));
    card.appendChild(titleRow);

    const renderSection = (key: 'deadline' | 'due', heading: string, iconName: string, list: Task[]): void => {
      const sec = createEl(doc, 'section', {
        cls: 'pfc-reminder-center__section',
        attrs: { 'data-role': `reminder-section-${key}` },
      });
      const sectionTitle = createEl(doc, 'div', { cls: 'pfc-reminder-center__section-title' });
      sectionTitle.appendChild(createIcon(doc, iconName, 'pfc-icon pfc-icon--sm'));
      sectionTitle.appendChild(createEl(doc, 'span', { text: `${heading}（${list.length}）` }));
      sec.appendChild(sectionTitle);
      if (list.length === 0) {
        sec.appendChild(createEl(doc, 'div', { cls: 'pfc-muted', text: '暂无' }));
      }
      for (const task of list) {
        const row = createEl(doc, 'div', {
          cls: 'pfc-reminder-center__row',
          attrs: { 'data-role': 'reminder-center-row', 'data-task-id': task.pfcId },
        });
        const info = createEl(doc, 'div', { cls: 'pfc-reminder-center__info' });
        info.appendChild(createEl(doc, 'div', { cls: 'pfc-reminder-center__title', text: task.title }));
        info.appendChild(createEl(doc, 'div', { cls: 'pfc-reminder-center__time', text: `${formatReminder(task.remindAt as string)}${task.due ? ` · 截止 ${task.due}` : ''}` }));
        row.appendChild(info);
        const acts = createEl(doc, 'div', { cls: 'pfc-reminder-center__actions' });
        acts.appendChild(createEl(doc, 'button', {
          cls: 'pfc-btn pfc-btn--sm pfc-btn--accent', text: '完成',
          attrs: { type: 'button', 'data-action': 'reminder-center-done', 'data-task-id': task.pfcId },
        }));
        for (const m of [10, 30, 60]) {
          acts.appendChild(createEl(doc, 'button', {
            cls: 'pfc-btn pfc-btn--sm', text: `稍后 ${m} 分钟`,
            attrs: { type: 'button', 'data-action': 'reminder-center-snooze', 'data-task-id': task.pfcId, 'data-minutes': String(m) },
          }));
        }
        acts.appendChild(createEl(doc, 'button', {
          cls: 'pfc-btn pfc-btn--sm', text: '清除',
          attrs: { type: 'button', 'data-action': 'reminder-center-clear', 'data-task-id': task.pfcId },
        }));
        row.appendChild(acts);
        sec.appendChild(row);
      }
      card.appendChild(sec);
    };
    renderSection('deadline', '截止提醒', 'flag', due);
    renderSection('due', '计划提醒', 'alarm-clock', upcoming);
    if (all.length === 0) {
      card.appendChild(createEl(doc, 'div', { cls: 'pfc-reminder-center__empty', text: '目前没有待触发的提醒。在任务详情「截止 / 计划」中选择日期并设置提醒即可。' }));
    }

    const footer = createEl(doc, 'div', { cls: 'pfc-modal__actions pfc-reminder-center__footer' });
    const snoozeAll = createEl(doc, 'button', {
      cls: 'pfc-btn', text: '全部稍后 10 分钟',
      attrs: { type: 'button', 'data-action': 'reminder-center-snooze-all', 'data-minutes': '10' },
    });
    if (all.length === 0) (snoozeAll as HTMLButtonElement).disabled = true;
    footer.appendChild(snoozeAll);
    const clearAll = createEl(doc, 'button', {
      cls: 'pfc-btn', text: '清除全部提醒',
      attrs: { type: 'button', 'data-action': 'reminder-center-clear-all' },
    });
    if (all.length === 0) (clearAll as HTMLButtonElement).disabled = true;
    footer.appendChild(clearAll);
    footer.appendChild(createEl(doc, 'button', {
      cls: 'pfc-btn pfc-btn--accent', text: '关闭', attrs: { type: 'button', 'data-action': 'close-reminders' },
    }));
    card.appendChild(footer);
    layer.appendChild(card);
    return layer;
  }

  private renderNotesFullscreen(doc: Document): HTMLElement {
    const fs = this.notesFullscreen;
    if (!fs) return createEl(doc, 'div');
    const task = this.findTask(fs.taskId);
    const layer = createEl(doc, 'div', {
      cls: 'pfc-modal pfc-notes-fullscreen',
      attrs: { 'data-role': 'notes-fullscreen-dialog', role: 'dialog', 'aria-modal': 'true', 'aria-label': '全屏 Markdown 编辑器' },
    });
    layer.appendChild(createEl(doc, 'div', { cls: 'pfc-modal__backdrop', attrs: { 'data-action': 'close-notes-fullscreen' } }));
    const card = createEl(doc, 'div', { cls: 'pfc-modal__card pfc-modal__card--full' });
    const head = createEl(doc, 'div', { cls: 'pfc-notes-fs__head' });
    head.appendChild(createEl(doc, 'h3', { cls: 'pfc-modal__title', text: `备注 · ${task ? task.title : ''}` }));
    const modeWrap = createEl(doc, 'div', { cls: 'pfc-notes-fs__modes', attrs: { role: 'group', 'aria-label': '编辑视图' } });
    for (const [mode, label] of [['edit', '编辑'], ['split', '分栏'], ['preview', '预览']] as [typeof fs.mode, string][]) {
      modeWrap.appendChild(createEl(doc, 'button', {
        cls: `pfc-chip pfc-chip--toggle${fs.mode === mode ? ' is-active' : ''}`,
        text: label,
        attrs: { type: 'button', 'data-action': 'notes-fs-mode', 'data-mode': mode },
      }));
    }
    head.appendChild(modeWrap);
    head.appendChild(createEl(doc, 'button', {
      cls: 'pfc-icon-btn', text: '×', attrs: { type: 'button', 'data-action': 'close-notes-fullscreen', 'aria-label': '关闭全屏备注' },
    }));
    card.appendChild(head);

    const toolbar = createEl(doc, 'div', { cls: 'pfc-notes-fs__toolbar', attrs: { 'data-role': 'notes-fs-toolbar' } });
    const tools: { label: string; title: string; md: string; kind: 'wrap' | 'prefix' | 'block' | 'insert' | 'template' }[] = [
      { label: 'H1', title: '一级标题', md: '# ', kind: 'prefix' },
      { label: 'H2', title: '二级标题', md: '## ', kind: 'prefix' },
      { label: 'H3', title: '三级标题', md: '### ', kind: 'prefix' },
      { label: 'B', title: '加粗', md: '**', kind: 'wrap' },
      { label: 'I', title: '斜体', md: '*', kind: 'wrap' },
      { label: 'S', title: '删除线', md: '~~', kind: 'wrap' },
      { label: '• 列表', title: '无序列表', md: '- ', kind: 'prefix' },
      { label: '1. 列表', title: '有序列表', md: '1. ', kind: 'prefix' },
      { label: '清单', title: '清单项', md: '- [ ] ', kind: 'prefix' },
      { label: '引用', title: '引用', md: '> ', kind: 'prefix' },
      { label: '</> 代码块', title: '代码块', md: '\n```\n\n```\n', kind: 'block' },
      { label: '`行内`', title: '行内代码', md: '`', kind: 'wrap' },
      { label: '链接', title: '链接', md: '[文字](' + 'https' + String.fromCharCode(58, 47, 47) + ')', kind: 'insert' },
      { label: '模板', title: '插入备注模板', md: '', kind: 'template' },
    ];
    for (const b of tools) {
      toolbar.appendChild(createEl(doc, 'button', {
        cls: 'pfc-notes-fs__tool',
        text: b.label,
        attrs: { type: 'button', 'data-action': 'notes-fs-insert', 'data-md': b.md, 'data-md-kind': b.kind, title: b.title, 'aria-label': b.title },
      }));
    }
    card.appendChild(toolbar);

    const bodyWrap = createEl(doc, 'div', { cls: `pfc-notes-fs__body is-${fs.mode}` });
    const editor = createEl(doc, 'textarea', {
      cls: 'pfc-field__control pfc-notes-fs__editor',
      attrs: { 'data-role': 'notes-fs-editor', 'aria-label': 'Markdown 备注', placeholder: '在这里写 Markdown…（支持标题、列表、清单、引用、代码、链接）' },
    }) as HTMLTextAreaElement;
    editor.value = fs.draft;
    const preview = createEl(doc, 'div', {
      cls: 'pfc-notes-fs__preview',
      attrs: { 'data-role': 'notes-fs-preview' },
    });
    renderNotesMarkdown(doc, preview, fs.draft);
    if (fs.mode === 'preview') editor.style.display = 'none';
    if (fs.mode === 'edit') preview.style.display = 'none';
    editor.addEventListener('input', () => {
      if (!this.notesFullscreen) return;
      this.notesFullscreen.draft = editor.value;
      if (this.notesFullscreen.mode !== 'edit') renderNotesMarkdown(doc, preview, editor.value);
    });
    bodyWrap.appendChild(editor);
    bodyWrap.appendChild(preview);
    card.appendChild(bodyWrap);
    if (fs.error) card.appendChild(createEl(doc, 'div', { cls: 'pfc-form-error', text: fs.error }));

    const foot = createEl(doc, 'div', { cls: 'pfc-modal__actions' });
    foot.appendChild(createEl(doc, 'button', {
      cls: 'pfc-btn', text: '取消', attrs: { type: 'button', 'data-action': 'close-notes-fullscreen' },
    }));
    foot.appendChild(createEl(doc, 'button', {
      cls: 'pfc-btn pfc-btn--accent', text: '保存备注', attrs: { type: 'button', 'data-action': 'save-notes-fullscreen' },
    }));
    card.appendChild(foot);
    layer.appendChild(card);
    return layer;
  }

  private readNotesFsDraft(): string {
    const editor = this.rootEl?.querySelector('[data-role="notes-fs-editor"]') as HTMLTextAreaElement | null;
    const value = editor ? editor.value : (this.notesFullscreen?.draft ?? '');
    if (this.notesFullscreen) this.notesFullscreen.draft = value;
    return value;
  }

  private insertNotesFsMarkdown(md: string, kind: string): void {
    if (!this.notesFullscreen) return;
    const value = this.readNotesFsDraft();
    const editor = this.rootEl?.querySelector('[data-role="notes-fs-editor"]') as HTMLTextAreaElement | null;
    const start = editor && typeof editor.selectionStart === 'number' ? editor.selectionStart : value.length;
    const end = editor && typeof editor.selectionEnd === 'number' ? editor.selectionEnd : value.length;
    const selected = value.slice(start, end);
    let insert = md;
    if (kind === 'template') {
      insert = '\n## 目标\n\n- \n\n## 步骤\n\n- [ ] \n\n## 备注\n\n';
    } else if (kind === 'wrap') {
      insert = `${md}${selected || '文字'}${md}`;
    } else if (kind === 'prefix') {
      insert = `${md}${selected || ''}`;
    } else if (kind === 'block') {
      insert = `${md}${selected}`;
    }
    const next = value.slice(0, start) + insert + value.slice(end);
    this.notesFullscreen.draft = next;
    this.render();
    const newEditor = this.rootEl?.querySelector('[data-role="notes-fs-editor"]') as HTMLTextAreaElement | null;
    if (newEditor && typeof newEditor.focus === 'function') {
      newEditor.focus();
      const pos = start + insert.length;
      try { newEditor.setSelectionRange(pos, pos); } catch { /* jsdom 等环境可能不支持 */ }
    }
  }

  private saveNotesFullscreen(): void {
    const fs = this.notesFullscreen;
    if (!fs) return;
    const draft = this.readNotesFsDraft();
    const id = fs.taskId;
    this.notesFullscreen = null;
    if (this.drawerId === id) {
      void this.commitDrawerField('notes', draft);
    } else {
      void this.runUndoable('已保存备注', () => this.services.taskStore.updateTask(id, { notes: draft }));
    }
  }

  private renderWorklogDialog(doc: Document): HTMLElement {
    const dlg = this.worklogDialog;
    if (!dlg) return createEl(doc, 'div');
    const today = this.today();
    const from = dlg.range === 'today' ? today : dlg.range === 'week' ? addDays(today, -6) : dlg.range === 'all' ? '' : dlg.from;
    const to = dlg.range === 'today' ? today : dlg.range === 'week' ? today : dlg.range === 'all' ? '' : dlg.to;
    const threshold = this.worklogMinMinutes();
    const rows: { date: string; task: string; minutes: number }[] = [];
    for (const task of this.tasks) {
      for (const entry of task.worklog ?? []) {
        if (!isWorklogEntryCounted(entry, threshold)) continue;
        if (from && entry.date < from) continue;
        if (to && entry.date > to) continue;
        rows.push({ date: entry.date, task: task.title, minutes: entry.minutes });
      }
    }
    rows.sort((a, b) => (a.date === b.date ? a.task.localeCompare(b.task) : a.date < b.date ? 1 : -1));
    const total = Math.round(rows.reduce((s, r) => s + r.minutes, 0) * 100) / 100;
    const byDate = new Map<string, number>();
    const byTask = new Map<string, number>();
    for (const r of rows) {
      byDate.set(r.date, (byDate.get(r.date) ?? 0) + r.minutes);
      byTask.set(r.task, (byTask.get(r.task) ?? 0) + r.minutes);
    }
    const activeDays = byDate.size;
    const avg = activeDays > 0 ? Math.round((total / activeDays) * 100) / 100 : 0;

    const layer = createEl(doc, 'div', {
      cls: 'pfc-modal pfc-worklog-dialog',
      attrs: { 'data-role': 'worklog-dialog', role: 'dialog', 'aria-modal': 'true', 'aria-label': '工作日志统计与导出' },
    });
    layer.appendChild(createEl(doc, 'div', { cls: 'pfc-modal__backdrop', attrs: { 'data-action': 'close-worklog-dialog' } }));
    const card = createEl(doc, 'div', { cls: 'pfc-modal__card pfc-modal__card--wide' });
    card.appendChild(createEl(doc, 'h3', { cls: 'pfc-modal__title', text: '工作日志统计与导出' }));
    card.appendChild(createEl(doc, 'div', { cls: 'pfc-modal__desc', text: `按日期范围汇总所有任务的工作日志（来自任务行 pfc 元数据 worklog），可导出 CSV；低于 ${threshold} 分钟的分段不计入统计与导出，也不会显示。` }));

    const rangeWrap = createEl(doc, 'div', { cls: 'pfc-detail-quick-dates pfc-worklog-dialog__ranges' });
    for (const [r, label] of [['today', '今天'], ['week', '本周'], ['all', '全部'], ['custom', '自定义']] as [typeof dlg.range, string][]) {
      rangeWrap.appendChild(createEl(doc, 'button', {
        cls: `pfc-chip pfc-chip--toggle${dlg.range === r ? ' is-active' : ''}`,
        text: label,
        attrs: { type: 'button', 'data-action': 'worklog-range', 'data-range': r },
      }));
    }
    card.appendChild(rangeWrap);
    if (dlg.range === 'custom') {
      const customRow = createEl(doc, 'div', { cls: 'pfc-worklog-dialog__custom' });
      const fromIn = createEl(doc, 'input', { cls: 'pfc-field__control', attrs: { type: 'date', 'data-role': 'worklog-from', 'aria-label': '开始日期' } }) as HTMLInputElement;
      fromIn.value = dlg.from;
      const toIn = createEl(doc, 'input', { cls: 'pfc-field__control', attrs: { type: 'date', 'data-role': 'worklog-to', 'aria-label': '结束日期' } }) as HTMLInputElement;
      toIn.value = dlg.to;
      customRow.appendChild(fromIn);
      customRow.appendChild(createEl(doc, 'span', { text: '至' }));
      customRow.appendChild(toIn);
      customRow.appendChild(createEl(doc, 'button', {
        cls: 'pfc-btn pfc-btn--sm', text: '应用', attrs: { type: 'button', 'data-action': 'worklog-apply-custom' },
      }));
      card.appendChild(customRow);
    }

    const summary = createEl(doc, 'div', { cls: 'pfc-worklog-dialog__summary', attrs: { 'data-role': 'worklog-summary' } });
    const stat = (label: string, value: string, role: string): HTMLElement => {
      const cell = createEl(doc, 'div', { cls: 'pfc-worklog-dialog__stat' });
      cell.appendChild(createEl(doc, 'span', { cls: 'pfc-worklog-dialog__stat-label', text: label }));
      cell.appendChild(createEl(doc, 'strong', { text: value, attrs: { 'data-role': role } }));
      return cell;
    };
    summary.appendChild(stat('总时长', formatMinutes(total), 'worklog-total'));
    summary.appendChild(stat('活跃天数', `${activeDays} 天`, 'worklog-days'));
    summary.appendChild(stat('日均', formatMinutes(avg), 'worklog-avg'));
    summary.appendChild(stat('记录条数', `${rows.length} 条`, 'worklog-count'));
    card.appendChild(summary);

    const listWrap = createEl(doc, 'div', { cls: 'pfc-worklog-dialog__list', attrs: { 'data-role': 'worklog-list' } });
    if (rows.length === 0) {
      listWrap.appendChild(createEl(doc, 'div', { cls: 'pfc-muted', text: '所选范围内没有工作日志记录。' }));
    } else {
      const dateHead = createEl(doc, 'div', { cls: 'pfc-worklog-dialog__group-title', text: '按日期汇总' });
      listWrap.appendChild(dateHead);
      for (const [date, minutes] of [...byDate.entries()].sort((a, b) => (a[0] < b[0] ? 1 : -1))) {
        const row = createEl(doc, 'div', { cls: 'pfc-worklog-row', attrs: { 'data-role': 'worklog-date-row', 'data-date': date } });
        row.appendChild(createEl(doc, 'span', { text: date }));
        row.appendChild(createEl(doc, 'span', { text: formatMinutes(Math.round(minutes * 100) / 100) }));
        listWrap.appendChild(row);
      }
      listWrap.appendChild(createEl(doc, 'div', { cls: 'pfc-worklog-dialog__group-title', text: '按任务明细' }));
      for (const [taskTitle, minutes] of [...byTask.entries()].sort((a, b) => b[1] - a[1])) {
        const row = createEl(doc, 'div', { cls: 'pfc-worklog-row', attrs: { 'data-role': 'worklog-task-row' } });
        row.appendChild(createEl(doc, 'span', { text: taskTitle }));
        row.appendChild(createEl(doc, 'span', { text: formatMinutes(Math.round(minutes * 100) / 100) }));
        listWrap.appendChild(row);
      }
    }
    card.appendChild(listWrap);
    if (dlg.exportStatus) {
      card.appendChild(createEl(doc, 'div', {
        cls: 'pfc-worklog-dialog__status', text: dlg.exportStatus, attrs: { 'data-role': 'worklog-export-status', role: 'status' },
      }));
    }

    const foot = createEl(doc, 'div', { cls: 'pfc-modal__actions' });
    const exportBtn = createEl(doc, 'button', {
      cls: 'pfc-btn pfc-btn--accent',
      text: '导出 CSV',
      attrs: { type: 'button', 'data-action': 'worklog-export-csv' },
    }) as HTMLButtonElement;
    if (rows.length === 0) exportBtn.disabled = true;
    foot.appendChild(exportBtn);
    foot.appendChild(createEl(doc, 'button', {
      cls: 'pfc-btn', text: '关闭', attrs: { type: 'button', 'data-action': 'close-worklog-dialog' },
    }));
    card.appendChild(foot);
    layer.appendChild(card);
    return layer;
  }

  private exportWorklogCsv(): void {
    const dlg = this.worklogDialog;
    if (!dlg) return;
    const today = this.today();
    const from = dlg.range === 'today' ? today : dlg.range === 'week' ? addDays(today, -6) : dlg.range === 'all' ? '' : dlg.from;
    const to = dlg.range === 'today' ? today : dlg.range === 'week' ? today : dlg.range === 'all' ? '' : dlg.to;
    const threshold = this.worklogMinMinutes();
    const rows: { date: string; task: string; minutes: number }[] = [];
    for (const task of this.tasks) {
      for (const entry of task.worklog ?? []) {
        if (!isWorklogEntryCounted(entry, threshold)) continue;
        if (from && entry.date < from) continue;
        if (to && entry.date > to) continue;
        rows.push({ date: entry.date, task: task.title, minutes: entry.minutes });
      }
    }
    rows.sort((a, b) => (a.date === b.date ? a.task.localeCompare(b.task) : a.date < b.date ? 1 : -1));
    const esc = (s: string): string => (/[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
    const csv = ['date,task,minutes', ...rows.map((r) => `${esc(r.date)},${esc(r.task)},${r.minutes}`)].join('\n') + '\n';
    let downloaded = false;
    try {
      const doc = this.doc;
      const BlobCtor = (globalThis as { Blob?: typeof Blob }).Blob;
      const urlApi = (globalThis as { URL?: typeof URL }).URL;
      if (doc && BlobCtor && urlApi && typeof urlApi.createObjectURL === 'function') {
        const blob = new BlobCtor([csv], { type: 'text/csv;charset=utf-8' });
        const url = urlApi.createObjectURL(blob);
        const a = doc.createElement('a');
        a.href = url;
        a.download = `pfc-worklog-${today}.csv`;
        a.style.display = 'none';
        doc.body.appendChild(a);
        a.click();
        a.remove();
        if (typeof urlApi.revokeObjectURL === 'function') urlApi.revokeObjectURL(url);
        downloaded = true;
      }
    } catch {
      downloaded = false;
    }
    dlg.exportStatus = downloaded
      ? `已导出 CSV：${rows.length} 条记录（pfc-worklog-${today}.csv）`
      : `已生成 CSV：${rows.length} 条记录（当前环境不支持直接下载，可复制表格数据）`;
    this.render();
  }

  private renderRepeatDialog(doc: Document): HTMLElement {
    const dlg = this.repeatDialog;
    if (!dlg) return createEl(doc, 'div');
    const task = this.findTask(dlg.taskId);
    const draft = dlg.draft;
    const layer = createEl(doc, 'div', {
      cls: 'pfc-modal pfc-repeat-dialog',
      attrs: { 'data-role': 'repeat-dialog', role: 'dialog', 'aria-modal': 'true', 'aria-label': '重复任务设置' },
    });
    layer.appendChild(createEl(doc, 'div', { cls: 'pfc-modal__backdrop', attrs: { 'data-action': 'close-repeat-dialog' } }));
    const card = createEl(doc, 'div', { cls: 'pfc-modal__card pfc-modal__card--wide' });
    card.appendChild(createEl(doc, 'h3', { cls: 'pfc-modal__title', text: `重复设置${task ? ` · ${task.title}` : ''}` }));
    card.appendChild(createEl(doc, 'div', { cls: 'pfc-modal__desc', text: '自定义重复周期、星期、结束日期与完成后行为；配置随任务保存在 Markdown 的 pfc 元数据中。' }));
    if (dlg.error) card.appendChild(createEl(doc, 'div', { cls: 'pfc-form-error', text: dlg.error }));

    const quickWrap = createEl(doc, 'div', { cls: 'pfc-repeat-quick' });
    const quickChoices: { value: RepeatCfg['quickSetting']; label: string }[] = [
      { value: 'daily', label: '每天' },
      { value: 'weekdays', label: '工作日' },
      { value: 'weekly', label: '每周' },
      { value: 'monthly', label: '每月' },
      { value: 'yearly', label: '每年' },
      { value: 'lunarYearly', label: '农历年' },
      { value: 'custom', label: '自定义' },
    ];
    for (const q of quickChoices) {
      quickWrap.appendChild(
        createEl(doc, 'button', {
          cls: `pfc-btn pfc-btn--sm${draft.quickSetting === q.value ? ' is-active pfc-btn--accent' : ''}`,
          text: q.label,
          attrs: { type: 'button', 'data-action': 'repeat-quick', 'data-value': q.value },
        }),
      );
    }
    card.appendChild(quickWrap);

    const grid = createEl(doc, 'div', { cls: 'pfc-repeat-grid' });
    const field = (label: string, control: HTMLElement): void => {
      const row = createEl(doc, 'label', { cls: 'pfc-repeat-field' });
      row.appendChild(createEl(doc, 'span', { cls: 'pfc-repeat-field__label', text: label }));
      row.appendChild(control);
      grid.appendChild(row);
    };
    const numberInput = (fieldName: string, value: number, min: number, max: number): HTMLInputElement => {
      const input = createEl(doc, 'input', {
        cls: 'pfc-field__control',
        attrs: { type: 'number', min: String(min), max: String(max), 'data-repeat-field': fieldName },
      });
      (input as HTMLInputElement).value = String(value);
      return input as HTMLInputElement;
    };
    const selectInput = (fieldName: string, options: { value: string; label: string }[], value: string): HTMLSelectElement => {
      const sel = createEl(doc, 'select', {
        cls: 'pfc-field__control',
        attrs: { 'data-repeat-field': fieldName },
      });
      for (const opt of options) {
        const o = createEl(doc, 'option', { text: opt.label, attrs: { value: opt.value } });
        if (opt.value === value) o.selected = true;
        sel.appendChild(o);
      }
      return sel as HTMLSelectElement;
    };
    field('重复频率', selectInput('repeatCycle', [
      { value: 'day', label: '按天' }, { value: 'week', label: '按周' }, { value: 'month', label: '按月' }, { value: 'year', label: '按年' }, { value: 'lunarYear', label: '按农历年（每年同农历月日）' },
    ], draft.repeatCycle));
    field('间隔（每 N 次）', numberInput('repeatEvery', draft.repeatEvery, 1, 999));
    field('开始日期', (() => {
      const i = createEl(doc, 'input', { cls: 'pfc-field__control', attrs: { type: 'date', 'data-repeat-field': 'startDate' } }) as HTMLInputElement;
      i.value = draft.startDate ?? '';
      return i;
    })());
    field('结束日期', (() => {
      const i = createEl(doc, 'input', { cls: 'pfc-field__control', attrs: { type: 'date', 'data-repeat-field': 'repeatUntilDay' } }) as HTMLInputElement;
      i.value = draft.repeatUntilDay ?? '';
      return i;
    })());
    field('完成后推进', (() => {
      const lab = createEl(doc, 'label', { cls: 'pfc-check' });
      const cb = createEl(doc, 'input', { attrs: { type: 'checkbox', 'data-repeat-field': 'afterCompletion' } }) as HTMLInputElement;
      cb.checked = draft.afterCompletion;
      lab.appendChild(cb);
      lab.appendChild(createEl(doc, 'span', { text: '按实际完成日计算下一次' }));
      return lab;
    })());
    field('落后处理', selectInput('fallBehind', [
      { value: 'KEEP', label: '保留错过的任务' }, { value: 'LATEST', label: '只生成最近一次' }, { value: 'WAIT', label: '等待当前完成' },
    ], draft.fallBehind));
    field('新任务优先级', selectInput('priority', [
      { value: '', label: '同原任务' }, { value: 'high', label: '高' }, { value: 'medium', label: '中' }, { value: 'low', label: '低' },
    ], draft.priority ?? ''));
    field('新任务估时（分钟）', numberInput('defaultEstimate', draft.defaultEstimate ?? 0, 0, 1440));
    field('截止偏移（天）', numberInput('deadlineOffsetDays', draft.deadlineOffsetDays ?? 0, 0, 365));
    field('暂停', (() => {
      const lab = createEl(doc, 'label', { cls: 'pfc-check' });
      const cb = createEl(doc, 'input', { attrs: { type: 'checkbox', 'data-repeat-field': 'isPaused' } }) as HTMLInputElement;
      cb.checked = draft.isPaused;
      lab.appendChild(cb);
      lab.appendChild(createEl(doc, 'span', { text: '暂停生成下一次任务' }));
      return lab;
    })());
    field('自动恢复日期', (() => {
      const i = createEl(doc, 'input', { cls: 'pfc-field__control', attrs: { type: 'date', 'data-repeat-field': 'resumeOnDay' } }) as HTMLInputElement;
      i.value = draft.resumeOnDay ?? '';
      return i;
    })());
    field('每月第 N 个星期', numberInput('monthlyWeekOfMonth', draft.monthlyWeekOfMonth ?? 0, 0, 5));
    field('每月星期几', selectInput('monthlyWeekday', [
      { value: '', label: '未指定' }, { value: '0', label: '周日' }, { value: '1', label: '周一' }, { value: '2', label: '周二' },
      { value: '3', label: '周三' }, { value: '4', label: '周四' }, { value: '5', label: '周五' }, { value: '6', label: '周六' },
    ], draft.monthlyWeekday == null ? '' : String(draft.monthlyWeekday)));
    card.appendChild(grid);

    const weekWrap = createEl(doc, 'div', { cls: 'pfc-repeat-weekdays' });
    weekWrap.appendChild(createEl(doc, 'span', { cls: 'pfc-repeat-field__label', text: '每周重复日（chips）' }));
    const weekNames = ['日', '一', '二', '三', '四', '五', '六'];
    for (let d = 0; d <= 6; d += 1) {
      const active = draft.weekdays.includes(d);
      weekWrap.appendChild(
        createEl(doc, 'button', {
          cls: `pfc-weekday-chip${active ? ' is-active' : ''}`,
          text: `周${weekNames[d]}`,
          attrs: { type: 'button', 'data-action': 'repeat-toggle-weekday', 'data-day': String(d) },
        }),
      );
    }
    card.appendChild(weekWrap);
    const inheritWrap = createEl(doc, 'label', { cls: 'pfc-check' });
    const inherit = createEl(doc, 'input', { attrs: { type: 'checkbox', 'data-repeat-field': 'shouldInheritSubtasks' } }) as HTMLInputElement;
    inherit.checked = draft.shouldInheritSubtasks;
    inheritWrap.appendChild(inherit);
    inheritWrap.appendChild(createEl(doc, 'span', { text: '下一次出现时继承子任务' }));
    card.appendChild(inheritWrap);
    const notesLabel = createEl(doc, 'label', { cls: 'pfc-repeat-field' });
    notesLabel.appendChild(createEl(doc, 'span', { cls: 'pfc-repeat-field__label', text: '新任务备注模板（可覆盖原备注）' }));
    const notesInput = createEl(doc, 'textarea', { cls: 'pfc-field__control', attrs: { rows: '2', 'data-repeat-field': 'notes', placeholder: '可选：下一次重复任务使用的备注' } });
    (notesInput as HTMLTextAreaElement).value = draft.notes ?? '';
    notesLabel.appendChild(notesInput);
    card.appendChild(notesLabel);

    if (dlg.error) card.appendChild(createEl(doc, 'div', { cls: 'pfc-form-error', text: dlg.error }));
    const nextPreview = (() => {
      if (!task) return '';
      const dates = nextRepeatDatesWithCfg({ ...task, repeatCfg: draft, repeat: draft.quickSetting === 'custom' ? task.repeat : (draft.quickSetting as RepeatRule) }, this.today());
      return dates.skipped ? '按当前配置不会生成下一次' : `下一次预览：计划 ${dates.scheduled ?? '—'}${dates.due ? ` · 截止 ${dates.due}` : ''}`;
    })();
    card.appendChild(createEl(doc, 'div', { cls: 'pfc-repeat-preview', text: nextPreview }));

    const actions = createEl(doc, 'div', { cls: 'pfc-modal__actions' });
    actions.appendChild(
      createEl(doc, 'button', {
        cls: 'pfc-btn',
        text: '清除重复',
        attrs: { type: 'button', 'data-action': 'repeat-clear' },
      }),
    );
    actions.appendChild(
      createEl(doc, 'button', {
        cls: 'pfc-btn',
        text: '取消',
        attrs: { type: 'button', 'data-action': 'close-repeat-dialog' },
      }),
    );
    actions.appendChild(
      createEl(doc, 'button', {
        cls: 'pfc-btn pfc-btn--accent',
        text: '保存重复设置',
        attrs: { type: 'button', 'data-action': 'save-repeat-dialog' },
      }),
    );
    card.appendChild(actions);
    layer.appendChild(card);
    return layer;
  }

  private async saveRepeatDialog(): Promise<void> {
    const dlg = this.repeatDialog;
    if (!dlg) return;
    const task = this.findTask(dlg.taskId);
    if (!task) { this.repeatDialog = null; this.render(); return; }
    const root = this.rootEl;
    const read = (name: string): string => {
      const el = root?.querySelector(`[data-role="repeat-dialog"] [data-repeat-field="${name}"]`) as HTMLInputElement | HTMLSelectElement | null;
      if (!el) return '';
      return el.tagName === 'INPUT' && (el as HTMLInputElement).type === 'checkbox' ? ((el as HTMLInputElement).checked ? 'true' : '') : el.value;
    };
    const num = (name: string, fallback: number, min: number, max: number): number => {
      const n = Number(read(name));
      if (!Number.isFinite(n)) return fallback;
      return Math.min(max, Math.max(min, Math.round(n)));
    };
    const draft: RepeatCfg = {
      ...dlg.draft,
      repeatCycle: ['day', 'week', 'month', 'year', 'lunarYear'].includes(read('repeatCycle')) ? (read('repeatCycle') as RepeatCfg['repeatCycle']) : dlg.draft.repeatCycle,
      repeatEvery: num('repeatEvery', dlg.draft.repeatEvery, 1, 999),
      startDate: read('startDate') || null,
      repeatUntilDay: read('repeatUntilDay') || null,
      afterCompletion: read('afterCompletion') === 'true',
      fallBehind: (['KEEP', 'LATEST', 'WAIT'].includes(read('fallBehind')) ? read('fallBehind') : 'KEEP') as RepeatCfg['fallBehind'],
      priority: isValidPriority(read('priority')) ? (read('priority') as Priority) : null,
      defaultEstimate: num('defaultEstimate', 0, 0, 1440) > 0 ? num('defaultEstimate', 0, 0, 1440) : null,
      deadlineOffsetDays: num('deadlineOffsetDays', 0, 0, 365) > 0 ? num('deadlineOffsetDays', 0, 0, 365) : null,
      isPaused: read('isPaused') === 'true',
      resumeOnDay: read('resumeOnDay') || null,
      monthlyWeekOfMonth: num('monthlyWeekOfMonth', 0, 0, 5) > 0 ? num('monthlyWeekOfMonth', 0, 0, 5) : null,
      monthlyWeekday: read('monthlyWeekday') === '' ? null : num('monthlyWeekday', 0, 0, 6),
      shouldInheritSubtasks: read('shouldInheritSubtasks') === 'true',
      notes: read('notes'),
    };
    const quickMap: Partial<Record<RepeatRule, RepeatCfg>> = {
      daily: { ...DEFAULT_REPEAT_CFG, quickSetting: 'daily', repeatCycle: 'day', repeatEvery: 1 },
      weekdays: { ...DEFAULT_REPEAT_CFG, quickSetting: 'weekdays', repeatCycle: 'week', weekdays: [1, 2, 3, 4, 5] },
      weekly: { ...DEFAULT_REPEAT_CFG, quickSetting: 'weekly', repeatCycle: 'week', repeatEvery: 1 },
      monthly: { ...DEFAULT_REPEAT_CFG, quickSetting: 'monthly', repeatCycle: 'month', repeatEvery: 1 },
      yearly: { ...DEFAULT_REPEAT_CFG, quickSetting: 'yearly', repeatCycle: 'year', repeatEvery: 1 },
      lunarYearly: { ...DEFAULT_REPEAT_CFG, quickSetting: 'lunarYearly', repeatCycle: 'lunarYear', repeatEvery: 1 },
    };
    let legacy: RepeatRule | null = null;
    if (draft.quickSetting !== 'custom') {
      legacy = draft.quickSetting as RepeatRule;
      const preset = quickMap[legacy];
      if (preset) {
        // 保留用户改过的间隔/日期等，只确保周期匹配快捷预设
        if (draft.repeatCycle !== preset.repeatCycle) draft.repeatCycle = preset.repeatCycle;
        if (legacy === 'weekdays' && draft.weekdays.length === 0) draft.weekdays = [1, 2, 3, 4, 5];
      }
    } else if (draft.repeatCycle === 'week') {
      legacy = draft.repeatEvery === 1 && draft.weekdays.length === 0 ? 'weekly' : draft.weekdays.length === 5 && draft.weekdays.every((d) => d >= 1 && d <= 5) && draft.repeatEvery === 1 ? 'weekdays' : null;
    } else if (draft.repeatCycle === 'day' && draft.repeatEvery === 1) legacy = 'daily';
    else if (draft.repeatCycle === 'month' && draft.repeatEvery === 1 && draft.monthlyWeekday == null) legacy = 'monthly';
    else if (draft.repeatCycle === 'year' && draft.repeatEvery === 1) legacy = 'yearly';
    else if (draft.repeatCycle === 'lunarYear' && draft.repeatEvery === 1) legacy = 'lunarYearly';
    const patch: TaskPatch = {
      repeatCfg: draft,
      repeat: legacy,
      ...(draft.priority ? { priority: draft.priority } : {}),
      ...(draft.defaultEstimate != null ? { timeEstimate: draft.defaultEstimate } : {}),
      // 参考 Plan-To-Day：给原本没有日期的任务开启重复时，以今天作为基准计划日
      ...(!task.scheduled && !task.due ? { scheduled: this.today() } : {}),
    };
    this.repeatDialog = null;
    await this.runUndoable('已保存重复设置', () => this.services.taskStore.updateTask(dlg.taskId, patch));
    this.showSnackbar('重复设置已保存');
    this.render();
  }

  private fillNotesPreview(doc: Document, container: HTMLElement, task: Task): void {
    renderNotesMarkdown(doc, container, taskNotes(task));
  }

  private renderConfirm(doc: Document): HTMLElement {
    const confirm = this.confirmDelete as ConfirmState;
    const layer = createEl(doc, 'div', { cls: 'pfc-modal', attrs: { 'data-role': 'confirm' } });
    layer.appendChild(
      createEl(doc, 'div', {
        cls: 'pfc-modal__backdrop',
        attrs: { 'data-action': 'cancel-delete' },
      }),
    );
    const card = createEl(doc, 'div', {
      cls: 'pfc-modal__card',
      attrs: { role: 'alertdialog', 'aria-label': '确认删除' },
    });
    card.appendChild(createEl(doc, 'h3', { cls: 'pfc-modal__title', text: '确认删除' }));
    const desc =
      `确定删除「${confirm.title}」吗？` +
      (confirm.childCount > 0 ? `将同时删除 ${confirm.childCount} 个子任务。` : '');
    card.appendChild(createEl(doc, 'p', { cls: 'pfc-modal__desc', text: desc }));
    const actions = createEl(doc, 'div', { cls: 'pfc-modal__actions' });
    actions.appendChild(
      createEl(doc, 'button', {
        cls: 'pfc-btn',
        text: '取消',
        attrs: { type: 'button', 'data-action': 'cancel-delete' },
      }),
    );
    actions.appendChild(
      createEl(doc, 'button', {
        cls: 'pfc-btn pfc-btn--danger',
        text: '删除',
        attrs: { type: 'button', 'data-action': 'confirm-delete' },
      }),
    );
    card.appendChild(actions);
    layer.appendChild(card);
    return layer;
  }

  private renderSnackbar(doc: Document): HTMLElement {
    const state = this.snackbar as SnackbarState;
    const bar = createEl(doc, 'div', {
      cls: `pfc-snackbar${state.error ? ' pfc-snackbar--error' : ''}`,
      attrs: { role: 'status', 'data-role': 'snackbar' },
    });
    bar.appendChild(createEl(doc, 'span', { cls: 'pfc-snackbar__message', text: state.message }));
    if (state.actionLabel) {
      bar.appendChild(
        createEl(doc, 'button', {
          cls: 'pfc-snackbar__action',
          text: state.actionLabel,
          attrs: { type: 'button', 'data-action': 'snackbar-action' },
        }),
      );
    }
    return bar;
  }

  // ------------------------------------------------------------------ 反馈

  private showSnackbar(
    message: string,
    options?: { actionLabel?: string; action?: () => void | Promise<void>; error?: boolean },
  ): void {
    if (this.snackbar) clearTimeout(this.snackbar.timer);
    const state: SnackbarState = {
      message,
      actionLabel: options?.actionLabel,
      action: options?.action,
      error: options?.error === true,
      timer: undefined as unknown as ReturnType<typeof setTimeout>,
    };
    state.timer = setTimeout(
      () => {
        if (this.snackbar === state) {
          this.snackbar = null;
          this.render();
        }
      },
      state.error ? 6000 : 5000,
    );
    this.snackbar = state;
  }

  private showError(message: string): void {
    this.showSnackbar(message, { error: true });
    this.render();
  }

  private clearErrorSnackbar(): void {
    if (this.snackbar && this.snackbar.error) {
      clearTimeout(this.snackbar.timer);
      this.snackbar = null;
    }
  }

  /** 任意成功写操作后：显示带“撤销”的 Snackbar（撤销走 store.undo 事务回滚）。 */
  private showUndoSnackbar(label: string): void {
    this.showSnackbar(label, {
      actionLabel: '撤销',
      action: async () => {
        this.snackbar = null;
        try {
          const res = await this.enqueue(() => this.services.taskStore.undo());
          this.tasks = res.snapshot.tasks;
          this.syncUiAfterTaskReload();
          this.render();
        } catch (err) {
          await this.handleError(err);
        }
      },
    });
  }

  /** 写操作统一包装：串行执行 -> 更新任务 -> 撤销 Snackbar -> 重绘；失败走统一错误处理。 */
  private async performUndo(): Promise<void> {
    if (!this.services.taskStore.canUndo()) {
      this.showError('没有可撤销的操作');
      return;
    }
    try {
      const res = await this.enqueue(() => this.services.taskStore.undo());
      this.tasks = res.snapshot.tasks;
      this.syncUiAfterTaskReload();
      this.clearErrorSnackbar();
      this.snackbar = null;
      this.render();
    } catch (err) {
      await this.handleError(err);
    }
  }

  private async runUndoable<T = TaskSnapshot>(
    label: string,
    op: () => Promise<T>,
    options: { silent?: boolean; skipRender?: boolean } = {},
  ): Promise<T | null> {
    try {
      const before = this.services.taskStore.undoCount();
      const raw = await this.enqueue(op);
      const maybe = raw as unknown as { snapshot?: TaskSnapshot };
      const snap: TaskSnapshot = maybe && maybe.snapshot ? maybe.snapshot : (raw as unknown as TaskSnapshot);
      this.tasks = snap.tasks;
      this.clearErrorSnackbar();
      this.syncUiAfterTaskReload();
      const wrote = this.services.taskStore.undoCount() > before;
      if (wrote && !options.silent) this.showUndoSnackbar(label);
      if (!options.skipRender) this.render();
      return raw;
    } catch (err) {
      await this.handleError(err);
      return null;
    }
  }

  private async handleError(err: unknown): Promise<void> {
    if (err instanceof TaskConflictError) {
      try {
        const snap = await this.services.taskStore.reload();
        this.tasks = snap.tasks;
      } catch {
        // 保留现有内存快照
      }
      if (this.drawerId && !this.findTask(this.drawerId)) this.drawerId = null;
      if (this.selectedId && !this.findTask(this.selectedId)) this.selectedId = null;
      this.showError('任务文件已被外部修改，已重新加载（本次改动未保存）');
      return;
    }
    if (err instanceof TaskWriteError) {
      this.tasks = this.services.taskStore.snapshot().tasks;
      this.showError('保存失败，内容未改动，请稍后重试');
      return;
    }
    if (err instanceof TaskValidationError || err instanceof TaskNotFoundError) {
      this.showError(err.message);
      return;
    }
    this.showError(`操作失败：${this.errorMessage(err)}`);
  }

  // ------------------------------------------------------------------ 任务操作

  private async toggleDone(id: string): Promise<void> {
    const task = this.findTask(id);
    if (!task) return;
    const nextDone = !task.done;
    const label = nextDone ? `已完成「${task.title}」` : `已取消完成「${task.title}」`;
    // 计时中的任务完成前先落账，避免计时状态残留指向已完成任务而丢时间
    if (nextDone) {
      const running = this.runningTimerInfo();
      if (running && running.task.pfcId === id) await this.pauseTimer();
    }
    // 完成/取消完成不弹 Snackbar（保持列表安静）；仍进入撤销栈，可用工具栏撤销
    await this.runUndoable(label, () => this.services.taskStore.setDone(id, nextDone), {
      silent: true,
    });
  }

  private async moveSelected(direction: 'up' | 'down'): Promise<void> {
    const id = this.selectedId;
    if (!id) return;
    const res = await this.runUndoable('已移动任务顺序', () =>
      this.services.taskStore.moveTask(id, direction),
    );
    if (res && res.moved) this.scrollTaskIntoView(id);
  }

  private async requestDelete(id: string): Promise<void> {
    const task = this.findTask(id);
    if (!task) return;
    if (this.settings().confirmDelete) {
      this.confirmDelete = {
        taskId: id,
        title: task.title,
        childCount: this.tasks.filter((t) => t.parent === id).length,
      };
      this.render();
      return;
    }
    await this.performDelete(id);
  }

  private async performDelete(id: string): Promise<void> {
    const existing = this.findTask(id);
    if (!existing) return;
    const title = existing.title;
    const res = await this.runUndoable(`已删除「${title}」`, () =>
      this.services.taskStore.deleteTask(id),
    );
    if (!res) return;
    this.contextMenu = null;
    this.selectedIds.delete(id);
    this.syncUiAfterTaskReload();
    this.render();
  }

  // ------------------------------------------------------------------ Add Task bar

  private openAddBar(): void {
    this.addBarOpen = true;
    this.addHint = null;
    if (this.filter.scope === 'board' && !this.addBoardPanelId) {
      this.addBoardPanelId = this.addBarTargetPanel()?.panel.id ?? null;
    } else if (this.filter.scope !== 'board') {
      this.addBoardPanelId = null;
    }
    this.focusAfterRender = '[data-role="add-input"]';
    this.render();
  }

  private closeAddBar(): void {
    this.addBarOpen = false;
    this.addBarText = '';
    this.addPresetScheduled = null;
    this.addPresetScheduledTime = null;
    this.addBoardPanelId = null;
    this.addChips = emptyChips();
    this.addPanel = null;
    this.addHint = null;
    this.render();
  }

  private toggleAddPanel(prop: PropKey): void {
    this.addPanel = this.addPanel === prop ? null : prop;
    if (this.addPanel === 'project') {
      this.focusAfterRender = '[data-add-project]';
    } else if (this.addPanel === 'tags') {
      this.focusAfterRender = '[data-add-tag-input]';
    } else if (this.addPanel === 'scheduled' || this.addPanel === 'due') {
      this.focusAfterRender = '[data-add-date]';
    } else if (this.addPanel === 'priority' || this.addPanel === 'estimate' || this.addPanel === 'repeat') {
      this.focusAfterRender = `[data-panel="${this.addPanel}"] button`;
    } else {
      this.focusAfterRender = '[data-role="add-input"]';
    }
    this.render();
  }

  private clearChip(chip: string, tag: string | undefined): void {
    if (chip === 'tags' && tag !== undefined) {
      this.addChips.tags = this.addChips.tags.filter((t) => t !== tag);
    } else if (chip === 'project') {
      this.addChips.project = null;
    } else if (chip === 'scheduled') {
      this.addChips.scheduled = null;
      this.addPresetScheduled = null;
      this.addPresetScheduledTime = null;
    } else if (chip === 'due') {
      this.addChips.due = null;
    } else if (chip === 'priority') {
      this.addChips.priority = null;
    } else if (chip === 'estimate') {
      this.addChips.timeEstimate = null;
    } else if (chip === 'repeat') {
      this.addChips.repeat = null;
    }
    this.focusAfterRender = '[data-role="add-input"]';
    this.render();
  }

  private pickEstimate(value: string): void {
    const minutes = Number(value);
    this.addChips.timeEstimate = value !== '' && Number.isFinite(minutes) && minutes > 0 ? minutes : null;
    this.addPanel = null;
    this.focusAfterRender = '[data-role="add-input"]';
    this.render();
  }

  private pickRepeat(value: string): void {
    this.addChips.repeat = (REPEAT_RULES as readonly string[]).includes(value) ? (value as RepeatRule) : null;
    this.addPanel = null;
    this.focusAfterRender = '[data-role="add-input"]';
    this.render();
  }

  private setAddPriority(value: string): void {
    this.addChips.priority = isValidPriority(value) ? value : null;
    this.addPanel = null;
    this.focusAfterRender = '[data-role="add-input"]';
    this.render();
  }

  private pickProject(value: string): void {
    const trimmed = value.trim();
    this.addChips.project = trimmed === '' ? null : trimmed;
    this.addPanel = null;
    this.focusAfterRender = '[data-role="add-input"]';
    this.render();
  }

  private pickTag(tag: string): void {
    if (this.addChips.tags.includes(tag)) {
      this.addChips.tags = this.addChips.tags.filter((t) => t !== tag);
    } else {
      this.addChips.tags = [...this.addChips.tags, tag];
    }
    this.focusAfterRender = '[data-add-tag-input]';
    this.render();
  }

  private addDraftTags(raw: string): void {
    const parts = raw.split(/[,，\s]+/).filter(Boolean);
    if (parts.length === 0) return;
    try {
      const normalized = normalizeTags(parts);
      this.addChips.tags = mergeTags(this.addChips.tags, normalized);
    } catch {
      // 忽略非法标签
    }
    this.focusAfterRender = '[data-add-tag-input]';
    this.render();
  }

  private applyQuickDate(target: 'scheduled' | 'due', value: string): void {
    const today = this.today();
    if (value === 'today') this.addChips[target] = today;
    else if (value === 'tomorrow') this.addChips[target] = addDays(today, 1);
    else if (value === 'next-week') this.addChips[target] = addDays(today, 7);
    else this.addChips[target] = null;
    this.addPanel = null;
    this.focusAfterRender = '[data-role="add-input"]';
    this.render();
  }

  private commitAddDate(target: 'scheduled' | 'due', raw: string): void {
    this.addChips[target] = raw === '' ? null : raw;
    this.addPanel = null;
    this.focusAfterRender = '[data-role="add-input"]';
    this.render();
  }

  private commitAddProject(raw: string): void {
    const trimmed = raw.trim();
    this.addChips.project = trimmed === '' ? null : trimmed;
    this.addPanel = null;
    this.focusAfterRender = '[data-role="add-input"]';
    this.render();
  }

  private async toggleAddPosition(): Promise<void> {
    const current = this.settings();
    try {
      await this.services.preferences.updateSettings({ addToBottom: !current.addToBottom });
      this.focusAfterRender = '[data-role="add-input"]';
      this.render();
    } catch {
      this.showError('保存“添加到顶部/底部”设置失败');
    }
  }

  private async ensureTagEntities(names: readonly string[]): Promise<void> {
    const entities = this.settings().tagEntities ?? [];
    const existing = new Set(entities.map((e) => e.name));
    const missing = [...new Set(names)].filter((n) => n && !existing.has(n));
    if (missing.length === 0) return;
    const additions: TagEntity[] = missing.map((name, idx) => {
      const def = DEFAULT_VIEW_TAGS.find((d) => d.name === name);
      if (def) {
        return {
          name,
          color: def.color,
          ...(def.icon ? { icon: def.icon } : {}),
          system: true,
        };
      }
      const color = ENTITY_COLORS[(name.length + idx) % ENTITY_COLORS.length];
      return { name, color };
    });
    try {
      await this.services.preferences.updateSettings({ tagEntities: [...entities, ...additions] });
    } catch {
      // 标签实体写入失败不阻塞任务保存；侧栏仍会从任务标签派生显示
    }
  }

  private async applyBoardPanelAdd(order: { boardId: string; panelId: string; taskId: string }): Promise<void> {
    const boards = this.boardCfgs();
    const nextBoards = boards.map((b) => (b.id === order.boardId ? cloneBoard(b) : b));
    const board = nextBoards.find((b) => b.id === order.boardId);
    const panel = board?.panels.find((p) => p.id === order.panelId);
    if (!board || !panel) return;
    if (!panel.sortKey || panel.sortKey === 'manual') {
      panel.taskIds = this.settings().addToBottom
        ? [...panel.taskIds.filter((id) => id !== order.taskId), order.taskId]
        : [order.taskId, ...panel.taskIds.filter((id) => id !== order.taskId)];
    }
    try {
      await this.services.preferences.updateSettings({ boardCfgs: nextBoards });
    } catch {
      // 顺序保存失败不影响任务已创建；下次拖拽会重新写
    }
  }

  private parseAddText(text: string, today: string): QuickAddV2Result {
    const ss = this.settings().shortSyntax;
    if (!ss.enabled) {
      return {
        title: text.trim(),
        tags: [],
        scheduled: null,
        due: null,
        scheduledTime: null,
        dueTime: null,
        project: null,
        repeat: null,
        timeEstimate: null,
        priority: null,
        remindOffsetMinutes: null,
        repeatCfg: null,
        tokens: [],
      };
    }
    return parseQuickAddV2(text, today, { naturalLanguage: ss.naturalLanguage, urls: ss.urls });
  }

  private async submitAddTask(): Promise<void> {
    if (this.addSubmitting) return;
    const settings = this.settings();
    const today = this.today();
    const parsed: QuickAddV2Result = this.parseAddText(this.addBarText, today);
    const title = parsed.title;
    if (!title) {
      this.addHint = '请输入任务标题';
      this.focusAfterRender = '[data-role="add-input"]';
      this.render();
      return;
    }

    const scope = this.filter.scope;
    const boardTarget = scope === 'board' ? this.addBarTargetPanel() : null;
    const defaults: BoardNewTaskDefaults | null = boardTarget
      ? getNewTaskDefaultsForPanel(boardTarget.panel, today)
      : null;
    const tags = mergeTags([...(defaults?.tags ?? []), ...this.addChips.tags], parsed.tags);
    let scheduled =
      parsed.scheduled ?? this.addChips.scheduled ?? this.addPresetScheduled ?? defaults?.scheduled ?? null;
    const due = parsed.due ?? this.addChips.due ?? defaults?.due ?? null;
    const repeat = parsed.repeat ?? this.addChips.repeat ?? null;
    const repeatCfg = parsed.repeatCfg ?? null;
    if ((scope === 'today' || scope === 'planned') && scheduled === null && due === null) {
      scheduled = today; // 今天/计划视图下新任务默认计划今天，保证添加后可见
    }
    // 参考 Plan-To-Day：重复任务若没有计划/截止日期，默认以今天为基准日，规划表与日程才能预生成后续实例
    if ((repeat || repeatCfg) && scheduled === null && due === null) {
      scheduled = today;
    }
    const scheduledTime = scheduled
      ? (parsed.scheduledTime ??
        (scheduled === this.addPresetScheduled ? this.addPresetScheduledTime : null))
      : null;
    const dueTime = due ? parsed.dueTime : null;
    let project: string | null;
    if (parsed.project) {
      project = parsed.project;
    } else if (scope === 'project') {
      project = this.addChips.project ?? this.filter.project ?? null;
    } else if (scope === 'inbox') {
      project = this.addChips.project;
    } else if (boardTarget && defaults && 'project' in defaults) {
      project = this.addChips.project ?? defaults.project ?? null;
    } else {
      project = this.addChips.project ?? settings.defaultProject ?? null;
    }
    const priority = parsed.priority ?? this.addChips.priority ?? defaults?.priority ?? null;
    const timeEstimate = parsed.timeEstimate ?? this.addChips.timeEstimate ?? null;
    let remindAt: string | null = null;
    if (parsed.remindOffsetMinutes !== null) {
      const baseDate = scheduled ?? due ?? today;
      const baseTime = scheduledTime ?? (scheduled ? '09:00' : dueTime) ?? '09:00';
      const baseMs = new Date(`${baseDate}T${baseTime}:00`).getTime();
      if (Number.isFinite(baseMs)) {
        remindAt = new Date(baseMs - parsed.remindOffsetMinutes * 60_000).toISOString();
      }
    }
    const placement = settings.addToBottom ? { at: 'bottom' as const } : { at: 'top' as const };

    this.addSubmitting = true;
    try {
      const res = await this.enqueue(() =>
        this.services.taskStore.addTask(
          {
            title,
            project,
            scheduled,
            due,
            tags,
            priority,
            scheduledTime,
            dueTime,
            ...(repeat ? { repeat } : {}),
            ...(repeatCfg ? { repeatCfg } : {}),
            ...(remindAt ? { remindAt } : {}),
            ...(timeEstimate !== null ? { timeEstimate } : {}),
            ...(defaults?.done !== undefined ? { done: defaults.done } : {}),
          },
          { placement },
        ),
      );
      this.tasks = res.snapshot.tasks;
      this.clearErrorSnackbar();
      this.addBarText = '';
      this.addChips = emptyChips();
      this.addPresetScheduled = null;
      this.addPresetScheduledTime = null;
      this.addPanel = null;
      this.addHint = null;
      this.selectedId = res.task.pfcId;
      this.selectedIds = new Set([res.task.pfcId]);
      this.markHighlight(res.task.pfcId);
      this.focusAfterRender = '[data-role="add-input"]';
      await this.ensureTagEntities(tags);
      if (boardTarget) {
        await this.applyBoardPanelAdd({
          boardId: boardTarget.board.id,
          panelId: boardTarget.panel.id,
          taskId: res.task.pfcId,
        });
      }
      this.showUndoSnackbar(`已添加「${title}」`);
      this.render();
      if (scope !== 'board') this.scrollTaskIntoView(res.task.pfcId);
    } catch (err) {
      this.focusAfterRender = '[data-role="add-input"]';
      await this.handleError(err);
    } finally {
      this.addSubmitting = false;
    }
  }

  // ------------------------------------------------------------------ 子任务/行内编辑/详情

  private startSubtaskInputForSelected(): void {
    const id = this.selectedId;
    if (!id) return;
    const task = this.findTask(id);
    if (!task) return;
    if (task.parent !== null) {
      this.showError('子任务仅支持一层：不能在子任务下继续添加');
      return;
    }
    this.collapsedSubtasks.delete(id);
    this.subtaskInputFor = id;
    this.addBarOpen = false;
    this.focusAfterRender = `[data-subtask-input="${attrValue(id)}"]`;
    this.render();
  }

  private async submitSubtask(input: HTMLInputElement): Promise<void> {
    const parentId = this.subtaskInputFor;
    if (!parentId) return;
    const title = input.value.trim();
    if (!title) return;
    this.subtaskInputFor = null;
    this.collapsedSubtasks.delete(parentId);
    const res = await this.runUndoable(`已添加子任务「${title}」`, () =>
      this.services.taskStore.addTask(
        { title },
        { placement: { at: 'child', parentId } },
      ),
    );
    if (res) this.scrollTaskIntoView(res.task.pfcId);
  }

  private async submitDrawerSubtask(input: HTMLInputElement): Promise<void> {
    const parentId = this.drawerId;
    if (!parentId) return;
    const parent = this.findTask(parentId);
    if (!parent || parent.parent !== null) return;
    const title = input.value.trim();
    if (!title) return;
    input.value = '';
    this.focusAfterRender = '[data-drawer-subtask-input]';
    await this.runUndoable(`已添加子任务「${title}」`, () =>
      this.services.taskStore.addTask(
        { title },
        { placement: { at: 'child', parentId } },
      ),
    );
  }

  private startInlineEdit(id: string): void {
    if (this.drawerId) return;
    const task = this.findTask(id);
    if (!task) return;
    this.cancelTitleClickTimer();
    this.editingId = id;
    this.editingDraft = task.title;
    this.selectedId = id;
    this.subtaskInputFor = null;
    this.focusAfterRender = '[data-inline-edit]';
    this.render();
    const input = this.rootEl?.querySelector('[data-inline-edit]') as HTMLInputElement | null;
    if (input && typeof input.select === 'function') input.select();
  }

  private cancelInlineEdit(): void {
    this.editingId = null;
    this.editingDraft = '';
    this.render();
  }

  private async commitInlineEdit(value?: string): Promise<void> {
    const id = this.editingId;
    if (!id) return;
    const task = this.findTask(id);
    const raw = value !== undefined ? value : this.editingDraft;
    const title = raw.replace(/[\r\n]+/g, ' ').trim();
    this.editingId = null;
    this.editingDraft = '';
    if (!task || !title || title === task.title) {
      this.render();
      return;
    }
    await this.runUndoable(`已更新标题`, () =>
      this.services.taskStore.updateTask(id, { title }),
    );
  }

  private openDrawer(id: string): void {
    if (!this.findTask(id)) return;
    this.cancelTitleClickTimer();
    this.selectedId = id;
    this.drawerId = id;
    this.addPanel = null;
    // 窄面板下侧栏是覆盖式抽屉：打开任务详情时顺手收起侧栏，避免三栏互相挤压
    this.mobileSidebarOpen = false;
    this.render();
  }

  private async addDrawerTags(raw: string): Promise<void> {
    const id = this.drawerId;
    if (!id) return;
    const task = this.findTask(id);
    if (!task) return;
    const parts = raw.split(/[,，\s]+/).map((s) => s.trim()).filter(Boolean);
    if (parts.length === 0) return;
    let normalized: string[];
    try {
      normalized = normalizeTags(parts);
    } catch (err) {
      this.showError(this.errorMessage(err));
      return;
    }
    if (normalized.length === 0) return;
    const next = mergeTags(task.tags, normalized);
    if (next.length === task.tags.length) return;
    await this.ensureTagEntities(normalized);
    await this.runUndoable('已更新标签', () =>
      this.services.taskStore.updateTask(id, { tags: next }),
    );
  }

  private async removeDrawerTag(tag: string): Promise<void> {
    const id = this.drawerId;
    if (!id || !tag) return;
    const task = this.findTask(id);
    if (!task || !task.tags.includes(tag)) return;
    await this.runUndoable('已移除标签', () =>
      this.services.taskStore.updateTask(id, { tags: task.tags.filter((t) => t !== tag) }),
    );
  }

  private closeDrawer(): void {
    this.drawerId = null;
    this.drawerTagPicker = null;
    this.render();
  }

  private async commitDrawerField(field: DrawerField, raw: string): Promise<void> {
    const id = this.drawerId;
    if (!id) return;
    const task = this.findTask(id);
    if (!task) return;
    let patch: TaskPatch;
    try {
      if (field === 'title') {
        patch = { title: raw };
      } else if (field === 'project') {
        patch = { project: raw.trim() === '' ? null : raw.trim() };
      } else if (field === 'priority') {
        patch = { priority: isValidPriority(raw) ? raw : null };
      } else if (field === 'scheduled') {
        patch = { scheduled: raw === '' ? null : raw };
      } else if (field === 'due') {
        patch = { due: raw === '' ? null : raw };
      } else if (field === 'scheduledTime') {
        patch = { scheduledTime: raw === '' ? null : raw };
      } else if (field === 'dueTime') {
        patch = { dueTime: raw === '' ? null : raw };
      } else if (field === 'timeEstimate') {
        patch = { timeEstimate: raw.trim() === '' ? 0 : Number(raw) };
      } else if (field === 'timeSpent') {
        patch = { timeSpent: raw.trim() === '' ? 0 : Number(raw) };
      } else if (field === 'repeat') {
        if (raw === 'custom') {
          this.repeatDialog = {
            taskId: id,
            draft: { ...(resolveRepeatCfg(task) ?? DEFAULT_REPEAT_CFG), quickSetting: 'custom' },
            error: null,
          };
          this.render();
          return;
        }
        const rule = raw === '' ? null : (raw as RepeatRule);
        patch = { repeat: rule, repeatCfg: rule ? repeatCfgForRule(rule) : null };
      } else if (field === 'remindAt') {
        patch = { remindAt: raw === '' ? null : parseDateTimeLocalToIso(raw) };
      } else if (field === 'sectionId') {
        patch = { sectionId: raw === '' ? null : raw };
      } else if (field === 'notes') {
        patch = { notes: raw };
      } else {
        patch = { tags: raw.split(/[,，\s]+/).filter(Boolean) };
      }
    } catch (err) {
      await this.handleError(err);
      return;
    }
    await this.runUndoable('已更新任务', () =>
      this.services.taskStore.updateTask(id, patch),
    );
  }

  // ------------------------------------------------------------------ 选择/滚动

  private selectTask(id: string): void {
    const hadMulti = this.selectedIds.size > 1 || (this.selectedId !== null && this.selectedId !== id);
    this.selectedId = id;
    this.selectedIds = new Set([id]);
    const root = this.rootEl;
    if (!root) return;
    if (hadMulti && this.selectedIds.size <= 1) {
      // 多选状态下回到单选：重绘以移除批量条并刷新高亮
      const multiVisible = root.querySelector('.pfc-bulk-bar') !== null;
      if (multiVisible || root.querySelector('.is-multi-selected') !== null) {
        this.render();
        this.focusRow(id);
        return;
      }
    }
    for (const row of Array.from(root.querySelectorAll<HTMLElement>('.pfc-task'))) {
      const selected = row.dataset.taskId === id;
      row.classList.toggle('is-selected', selected);
      row.classList.remove('is-multi-selected');
      row.setAttribute('aria-selected', selected ? 'true' : 'false');
    }
    this.focusRow(id);
  }

  private focusRow(id: string): void {
    const target = this.findRowEl(id);
    if (target && typeof target.focus === 'function') {
      try {
        target.focus({ preventScroll: true });
      } catch {
        target.focus();
      }
    }
  }

  private findRowEl(id: string): HTMLElement | null {
    const root = this.rootEl;
    if (!root) return null;
    for (const row of Array.from(root.querySelectorAll<HTMLElement>('.pfc-task'))) {
      if (row.dataset.taskId === id) return row;
    }
    return null;
  }

  private visibleTaskIds(): string[] {
    const root = this.rootEl;
    if (!root) return [];
    const result: string[] = [];
    for (const row of Array.from(root.querySelectorAll<HTMLElement>('.pfc-task'))) {
      if (row.closest('.pfc-group.is-collapsed')) continue;
      const id = row.dataset.taskId;
      if (id) result.push(id);
    }
    return result;
  }

  private moveSelection(direction: 'prev' | 'next'): void {
    const ids = this.visibleTaskIds();
    if (ids.length === 0) return;
    const current = this.selectedId ? ids.indexOf(this.selectedId) : -1;
    let nextIndex: number;
    if (current === -1) nextIndex = direction === 'next' ? 0 : ids.length - 1;
    else {
      nextIndex = Math.max(0, Math.min(ids.length - 1, current + (direction === 'next' ? 1 : -1)));
    }
    const nextId = ids[nextIndex];
    this.selectTask(nextId);
    const row = this.findRowEl(nextId);
    if (row && typeof row.scrollIntoView === 'function') {
      try {
        row.scrollIntoView({ block: 'nearest' });
      } catch {
        // 忽略不支持参数的环境
      }
    }
  }

  private scrollTaskIntoView(id: string): void {
    const row = this.findRowEl(id);
    if (row && typeof row.scrollIntoView === 'function') {
      try {
        row.scrollIntoView({ block: 'nearest' });
      } catch {
        // ignore
      }
    }
  }

  private markHighlight(id: string): void {
    this.highlightedIds.add(id);
    const existing = this.highlightTimers.get(id);
    if (existing) clearTimeout(existing);
    const timer = setTimeout(() => {
      this.highlightTimers.delete(id);
      this.highlightedIds.delete(id);
      const row = this.findRowEl(id);
      row?.classList.remove('is-new');
    }, 1100);
    this.highlightTimers.set(id, timer);
  }

  private scheduleTitleDrawer(id: string): void {
    this.cancelTitleClickTimer();
    this.pendingDrawerId = id;
    this.titleClickTimer = setTimeout(() => {
      this.titleClickTimer = null;
      const targetId = this.pendingDrawerId;
      this.pendingDrawerId = null;
      if (targetId === id) {
        this.openDrawer(id);
      }
    }, 220);
  }

  private cancelTitleClickTimer(): void {
    if (this.titleClickTimer) {
      clearTimeout(this.titleClickTimer);
      this.titleClickTimer = null;
    }
    this.pendingDrawerId = null;
  }

  // ------------------------------------------------------------------ V010-12~19 交互逻辑

  private runningTimerInfo(): { task: Task; startedAt: number; elapsedMs: number } | null {
    const st = this.settings();
    if (!st.timerTaskId || !st.timerStartedAt) return null;
    const task = this.findTask(st.timerTaskId);
    if (!task || task.done) return null;
    const startedAt = Date.parse(st.timerStartedAt);
    if (!Number.isFinite(startedAt)) return null;
    return { task, startedAt, elapsedMs: Math.max(0, Date.now() - startedAt) };
  }

  private syncTimerTicker(): void {
    const info = this.runningTimerInfo();
    const shouldRun = Boolean(info) || Boolean(this.focusBreak) || this.focusOpen;
    if (!shouldRun) {
      if (this.timerTickHandle) {
        clearInterval(this.timerTickHandle);
        this.timerTickHandle = null;
      }
      return;
    }
    if (this.timerTickHandle) return;
    this.timerTickHandle = setInterval(() => {
      const cur = this.runningTimerInfo();
      const root = this.rootEl;
      if (root && cur) {
        for (const el of Array.from(
          root.querySelectorAll<HTMLElement>('.pfc-timer-indicator__time'),
        )) {
          el.textContent = formatElapsedMs(cur.elapsedMs);
        }
        const focusTime = root.querySelector<HTMLElement>('[data-role="focus-time"]');
        if (focusTime) {
          const cfg = this.settings().focus;
          const targetMs = cfg.mode === 'pomodoro' ? cfg.workMinutes * 60_000 : cfg.mode === 'countdown' ? cfg.countdownMinutes * 60_000 : null;
          focusTime.textContent = targetMs !== null ? this.formatClockMs(Math.max(0, targetMs - cur.elapsedMs)) : formatElapsedMs(cur.elapsedMs);
          const focusRing = root.querySelector<HTMLElement>('.pfc-focus__ring');
          if (focusRing) {
            const pct = targetMs !== null
              ? Math.max(0, Math.min(100, Math.round((cur.elapsedMs / targetMs) * 100)))
              : Math.max(0, Math.min(100, Math.round(((cur.elapsedMs % 60_000) / 60_000) * 100)));
            focusRing.style.setProperty('--pfc-focus-progress', String(pct));
          }
        }
        const focusBreakTime = root?.querySelector<HTMLElement>('[data-role="focus-break-time"]');
        if (this.focusBreak && focusBreakTime) {
          const remain = Math.max(0, this.focusBreak.endsAt - Date.now());
          focusBreakTime.textContent = this.formatClockMs(remain);
          const ringEl = root?.querySelector<HTMLElement>('.pfc-focus__ring');
          if (ringEl) {
            const total = Math.max(1, this.focusBreak.endsAt - this.focusBreak.startedAt);
            ringEl.style.setProperty('--pfc-focus-progress', String(Math.max(0, Math.min(100, Math.round(((total - remain) / total) * 100)))));
          }
        }
      }
      if (this.focusBreak) {
        const remain = this.focusBreak.endsAt - Date.now();
        const bt = root?.querySelector<HTMLElement>('[data-role="focus-break-time"]');
        if (bt) bt.textContent = this.formatClockMs(remain);
        if (remain <= 0) {
          void this.finishFocusBreak(true);
          return;
        }
      } else if (cur) {
        void this.handleFocusTargetReached();
      }
      this.checkIdle();
    }, 1000);
  }

  private onUserActivity = (): void => {
    // 只记录活动时间；空闲提示必须由用户明确选择保留/停止/丢弃，不能因点击按钮本身的 pointerdown 而提前消失
    this.lastActivityAt = Date.now();
  };

  private checkIdle(): void {
    const st = this.settings();
    if (!st.idle.enabled || this.idlePrompt) return;
    const info = this.runningTimerInfo();
    const tracking = Boolean(info) || Boolean(this.focusBreak);
    if (st.idle.onlyWhenTracking && !tracking && !this.focusOpen) return;
    const idleMs = Date.now() - this.lastActivityAt;
    if (idleMs >= st.idle.minIdleMinutes * 60_000) {
      this.idlePrompt = { taskId: info?.task.pfcId ?? this.selectedId ?? null, idleMinutes: Math.round(idleMs / 60_000), idleMs };
      this.render();
    }
  }

  private renderIdlePrompt(doc: Document): HTMLElement {
    const prompt = this.idlePrompt;
    const wrap = createEl(doc, 'div', {
      cls: 'pfc-idle-prompt',
      attrs: { 'data-role': 'idle-prompt', role: 'alert' },
    });
    wrap.appendChild(createEl(doc, 'span', {
      cls: 'pfc-idle-prompt__text',
      text: `你已离开约 ${prompt?.idleMinutes ?? 0} 分钟，计时仍在继续。要如何处理这段时间？`,
    }));
    const acts = createEl(doc, 'div', { cls: 'pfc-idle-prompt__actions' });
    acts.appendChild(createEl(doc, 'button', {
      cls: 'pfc-btn pfc-btn--sm pfc-btn--accent',
      text: '保留并继续',
      attrs: { type: 'button', 'data-action': 'idle-continue' },
    }));
    acts.appendChild(createEl(doc, 'button', {
      cls: 'pfc-btn pfc-btn--sm',
      text: '停止并保存',
      attrs: { type: 'button', 'data-action': 'idle-stop' },
    }));
    acts.appendChild(createEl(doc, 'button', {
      cls: 'pfc-btn pfc-btn--sm',
      text: '丢弃空闲',
      attrs: { type: 'button', 'data-action': 'idle-discard' },
    }));
    wrap.appendChild(acts);
    return wrap;
  }

  private async startTimer(id: string): Promise<void> {
    const task = this.findTask(id);
    if (!task || task.done) {
      this.showError('请选择一个未完成任务开始计时');
      return;
    }
    await this.services.preferences.updateSettings({
      timerTaskId: id,
      timerStartedAt: new Date().toISOString(),
    });
    this.render();
  }

  private async pauseTimer(excludeMs = 0): Promise<void> {
    const info = this.runningTimerInfo();
    const st = this.settings();
    if (st.timerTaskId) {
      await this.services.preferences.updateSettings({ timerTaskId: null, timerStartedAt: null });
    }
    if (!info) {
      this.render();
      return;
    }
    const effectiveMs = Math.max(0, info.elapsedMs - Math.max(0, excludeMs));
    const rounded = Math.round((effectiveMs / 60_000) * 100) / 100;
    const threshold = this.worklogMinMinutes();
    const counted = rounded > 0 && rounded >= threshold;
    const nextSpent = Math.round((taskSpent(info.task) + (counted ? rounded : 0)) * 100) / 100;
    const worklog = [...(info.task.worklog ?? [])];
    const today = this.today();
    if (rounded > 0) {
      // 每次计时停止保留独立分段（同一天可多段）；低于阈值的分段也保留可读记录，但不计入用时
      worklog.push({ date: today, minutes: rounded, at: new Date().toISOString() });
    }
    const notice = counted
      ? `已停止计时（+${formatMinutes(rounded)}）`
      : `已停止计时（+${formatMinutes(rounded)}，低于 ${threshold} 分钟不计入）`;
    await this.runUndoable(notice, () =>
      this.services.taskStore.updateTask(info.task.pfcId, {
        timeSpent: nextSpent,
        ...(worklog.length > 0 ? { worklog } : {}),
      }),
    );
  }

  private async toggleTimer(id: string | null): Promise<void> {
    const info = this.runningTimerInfo();
    const target = id ?? this.selectedId ?? info?.task.pfcId ?? null;
    if (!target) {
      this.showError('请先选择一个任务');
      return;
    }
    if (info && info.task.pfcId === target) {
      await this.pauseTimer();
      return;
    }
    if (info) await this.pauseTimer();
    await this.startTimer(target);
  }

  private async toggleTimerSelected(): Promise<void> {
    const target = this.selectedId ?? this.runningTimerInfo()?.task.pfcId ?? null;
    if (!target) {
      this.showError('请先选择一个任务');
      return;
    }
    await this.toggleTimer(target);
  }

  private async openFocusMode(): Promise<void> {
    const info = this.runningTimerInfo();
    const id =
      info?.task.pfcId ??
      this.selectedId ??
      this.tasks.find((t) => t.parent === null && !t.done)?.pfcId ??
      null;
    if (!id) {
      this.showError('没有可专注的任务');
      return;
    }
    this.selectedId = id;
    this.selectedIds = new Set([id]);
    if (!info) await this.startTimer(id);
    this.focusOpen = true;
    this.render();
  }

  private async focusToggleTimer(): Promise<void> {
    const info = this.runningTimerInfo();
    const id = info?.task.pfcId ?? this.selectedId;
    if (!id) {
      this.showError('请先选择一个任务');
      return;
    }
    await this.toggleTimer(id);
    this.focusOpen = true;
    this.render();
  }

  /** 对齐 SP 专注环内的 ±1 分钟：直接前移/后移本次计时起点，暂停时按调整后的时长落账。 */
  private async adjustFocusTime(deltaMs: number): Promise<void> {
    const st = this.settings();
    const info = this.runningTimerInfo();
    if (!st.timerTaskId || !info) return;
    let startedAt = info.startedAt - deltaMs;
    const now = Date.now();
    if (startedAt > now) startedAt = now;
    if (startedAt < now - 24 * 60 * 60 * 1000) startedAt = now - 24 * 60 * 60 * 1000;
    await this.services.preferences.updateSettings({ timerStartedAt: new Date(startedAt).toISOString() });
    this.render();
  }

  private async focusComplete(): Promise<void> {
    if (this.focusBreak) {
      this.focusBreak = null;
      this.render();
      return;
    }
    const info = this.runningTimerInfo();
    const id = info?.task.pfcId ?? this.selectedId;
    if (!id) {
      this.focusOpen = false;
      this.render();
      return;
    }
    if (info) await this.pauseTimer();
    await this.runUndoable(`已完成「${this.findTask(id)?.title ?? ''}」并结束专注`, () =>
      this.services.taskStore.setDone(id, true),
    );
    this.focusOpen = false;
    this.render();
  }

  private async setFocusMode(mode: FocusModeKind): Promise<void> {
    await this.services.preferences.updateSettings({
      focus: { ...this.settings().focus, mode },
    });
    this.render();
  }

  private playFocusSound(kind: 'workEnd' | 'breakEnd'): void {
    const st = this.settings();
    if (!st.focus.soundEnabled && !st.reminder.soundEnabled) return;
    try {
      const win = this.doc?.defaultView as unknown as { AudioContext?: typeof AudioContext; webkitAudioContext?: typeof AudioContext } | null;
      const Ctx = win?.AudioContext ?? win?.webkitAudioContext;
      if (!Ctx) return;
      const ctx = new Ctx();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = kind === 'workEnd' ? 660 : 520;
      gain.gain.value = (st.focus.soundVolume ?? 0.6) * 0.15;
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.25);
    } catch { /* 无音频环境时静默 */ }
    try {
      const win = this.doc?.defaultView as unknown as { Notification?: { permission?: string; new (title: string, opts?: unknown): void } } | null;
      if (st.focus.notifyOnTimeout && win?.Notification && win.Notification.permission === 'granted') {
        new win.Notification(kind === 'workEnd' ? '专注结束，休息一下' : '休息结束，开始下一轮', { silent: !st.focus.soundEnabled });
      }
    } catch { /* 忽略通知失败 */ }
  }

  private beginFocusBreak(kind: 'short' | 'long'): void {
    const cfg = this.settings().focus;
    const minutes = kind === 'long' ? cfg.longBreakMinutes : cfg.shortBreakMinutes;
    const now = Date.now();
    this.focusBreak = { kind, startedAt: now, endsAt: now + minutes * 60_000, cycle: this.focusCycles };
    this.playFocusSound('workEnd');
    this.render();
  }

  private async focusTakeBreak(): Promise<void> {
    const info = this.runningTimerInfo();
    if (info) await this.pauseTimer();
    const cfg = this.settings().focus;
    const kind = this.focusCycles > 0 && this.focusCycles % Math.max(1, cfg.cyclesBeforeLongBreak) === 0 ? 'long' : 'short';
    this.beginFocusBreak(kind);
  }

  private async focusSkipBreak(): Promise<void> {
    this.focusBreak = null;
    this.render();
    if (this.settings().focus.autoStartNext) {
      await this.startNextFocusTask();
    }
  }

  private async startNextFocusTask(): Promise<void> {
    const current = this.runningTimerInfo()?.task.pfcId ?? this.selectedId;
    const next = this.tasks.find((t) => t.parent === null && !t.done && t.pfcId !== current)
      ?? this.tasks.find((t) => !t.done && t.pfcId !== current);
    if (!next) return;
    this.selectedId = next.pfcId;
    this.selectedIds = new Set([next.pfcId]);
    await this.startTimer(next.pfcId);
  }

  private async handleFocusTargetReached(): Promise<void> {
    if (this.focusBreak || this.focusTargetBusy) return;
    const cfg = this.settings().focus;
    const info = this.runningTimerInfo();
    if (!info) return;
    const targetMs = cfg.mode === 'pomodoro' ? cfg.workMinutes * 60_000 : cfg.mode === 'countdown' ? cfg.countdownMinutes * 60_000 : null;
    if (targetMs === null || info.elapsedMs < targetMs) return;
    this.focusTargetBusy = true;
    try {
      await this.pauseTimer();
      this.focusCycles += 1;
      const kind = this.focusCycles % Math.max(1, cfg.cyclesBeforeLongBreak) === 0 ? 'long' : 'short';
      this.beginFocusBreak(kind);
    } finally {
      this.focusTargetBusy = false;
    }
  }

  private async finishFocusBreak(auto: boolean): Promise<void> {
    this.focusBreak = null;
    this.playFocusSound('breakEnd');
    this.render();
    if (auto && this.settings().focus.autoStartNext) await this.startNextFocusTask();
  }

  private async duplicateTask(id: string): Promise<void> {
    const task = this.findTask(id);
    if (!task) return;
    const res = await this.runUndoable('已复制任务', () =>
      this.services.taskStore.addTask({
        title: task.title,
        project: task.project,
        priority: task.priority,
        scheduled: task.scheduled,
        due: task.due,
        tags: task.tags,
        done: false,
        notes: taskNotes(task),
        timeEstimate: taskEstimate(task),
        timeSpent: 0,
        scheduledTime: task.scheduledTime,
        dueTime: task.dueTime,
        repeat: task.repeat,
        remindAt: null,
        sectionId: task.sectionId,
      }),
    );
    if (res) {
      this.selectedId = res.task.pfcId;
      this.selectedIds = new Set([res.task.pfcId]);
      this.markHighlight(res.task.pfcId);
      this.render();
      this.scrollTaskIntoView(res.task.pfcId);
    }
  }

  private async moveTaskToEdge(id: string, position: 'top' | 'bottom'): Promise<void> {
    const task = this.findTask(id);
    if (!task) return;
    const siblings = this.tasks.filter((t) => t.parent === task.parent);
    const target = position === 'top' ? siblings[0] : siblings[siblings.length - 1];
    if (!target || target.pfcId === id) return;
    await this.runUndoable(position === 'top' ? '已置顶任务' : '已置底任务', () =>
      this.services.taskStore.reorderTask(
        id,
        target.pfcId,
        position === 'top' ? 'before' : 'after',
      ),
    );
  }

  private async moveTaskBy(id: string, value: string): Promise<void> {
    if (value === 'top' || value === 'bottom') {
      await this.moveTaskToEdge(id, value);
      return;
    }
    if (value !== 'up' && value !== 'down') return;
    const res = await this.runUndoable('已移动任务', () =>
      this.services.taskStore.moveTask(id, value),
    );
    if (res) {
      if (res.moved) this.scrollTaskIntoView(id);
      else this.showSnackbar('已在边界，无法继续移动');
    }
  }

  private async handleDrawerQuickDate(target: 'scheduled' | 'due', value: string): Promise<void> {
    const id = this.drawerId;
    if (!id) return;
    const today = this.today();
    let date: string | null = null;
    if (value === 'today') date = today;
    else if (value === 'tomorrow') date = addDays(today, 1);
    else if (value === 'next-week') date = addDays(today, 7);
    else date = null;
    const patch: TaskPatch = target === 'scheduled' ? { scheduled: date } : { due: date };
    await this.runUndoable(date ? `已改期到 ${date}` : '已清除日期', () =>
      this.services.taskStore.updateTask(id, patch),
    );
  }

  private openFinishDay(): void {
    this.finishDayOpen = true;
    this.finishDayTab = 'review';
    this.finishDayNoteDraft = '';
    this.finishDaySelected = new Set();
    this.boardEditor = null;
    this.contextMenu = null;
    this.viewPanelOpen = false;
    this.render();
  }

  private async confirmFinishDay(): Promise<void> {
    const dialog = this.rootEl?.querySelector('[data-role="finish-day-dialog"]') as HTMLElement | null;
    const noteEl = dialog?.querySelector('[data-finish-note]') as HTMLTextAreaElement | null;
    if (noteEl && !this.finishDayNoteDirty) this.finishDayNoteDraft = noteEl.value;
    const note = (this.finishDayNoteDraft ?? '').trim();
    const today = this.today();
    const nextDate = addDays(today, 1);
    const stats = this.finishDayTasks(today);
    const openTasks = this.tasks.filter((t) => t.parent === null && !t.done);
    const evalData = (this.settings().dailyEvaluation ?? {})[today] ?? {};
    const lines = [
      `## 完成一天 ${today}`,
      '',
      `- 今天完成 ${stats.doneToday.length} 项${stats.doneToday.length ? `：${stats.doneToday.map((t) => t.title).join('、')}` : ''}`,
      `- 未完成 ${openTasks.length} 项`,
    ];
    if (evalData.impact || evalData.energy || evalData.note) {
      const parts: string[] = [];
      if (evalData.impact) parts.push(`工作影响 ${evalData.impact}/5`);
      if (evalData.energy) parts.push(`精力 ${['', '疲惫', '一般', '充沛'][evalData.energy] ?? evalData.energy}`);
      if (evalData.note) parts.push(`反思：${evalData.note.replace(/\r?\n/g, ' ')}`);
      lines.push(`- 评估：${parts.join('；')}`);
    }
    if (note) lines.push(`- 备注：${note.replace(/\r?\n/g, ' ')}`);
    try {
      const beforeUndo = this.services.taskStore.undoCount();
      const res = await this.enqueue(() =>
        this.services.taskStore.finishDay({
          date: today,
          nextDate,
          movedIds: [],
          summaryMarkdown: lines.join('\n'),
          archiveDone: this.settings().finishDayArchiveDone !== false,
        }),
      );
      this.tasks = res.snapshot.tasks;
      this.syncUiAfterTaskReload();
      this.clearErrorSnackbar();
      this.finishDayOpen = false;
      this.finishDayTab = 'review';
      this.finishDayNoteDraft = '';
      this.finishDayNoteDirty = false;
      if (this.services.taskStore.undoCount() > beforeUndo) {
        this.showUndoSnackbar(
          res.archivedCount > 0
            ? `已完成一天：归档 ${res.archivedCount} 项已完成任务`
            : `已完成一天 ${today}`,
        );
      }
      this.render();
    } catch (err) {
      await this.handleError(err);
    }
  }

  private toggleNoteCheck(lineIndex: number): void {
    const id = this.drawerId;
    if (!id || !Number.isInteger(lineIndex) || lineIndex < 0) return;
    const task = this.findTask(id);
    if (!task) return;
    const lines = taskNotes(task).split('\n');
    if (lineIndex >= lines.length) return;
    const match = /^(\s*[-*]\s+\[)([ xX])(\].*)$/.exec(lines[lineIndex]);
    if (!match) return;
    lines[lineIndex] = match[1] + (match[2].toLowerCase() === 'x' ? ' ' : 'x') + match[3];
    const notes = lines.join('\n');
    void this.runUndoable('已更新备注清单', () =>
      this.services.taskStore.updateTask(id, { notes }),
    );
  }

  private addNoteChecklistItem(input: HTMLInputElement): void {
    const id = this.drawerId;
    if (!id) return;
    const task = this.findTask(id);
    if (!task) return;
    const text = input.value.trim();
    if (!text) return;
    const existing = taskNotes(task);
    const prefix = existing === '' || existing.endsWith('\n') ? existing : `${existing}\n`;
    const notes = `${prefix}- [ ] ${text}`;
    input.value = '';
    this.focusAfterRender = '[data-note-add-checklist]';
    void this.runUndoable('已添加备注清单项', () =>
      this.services.taskStore.updateTask(id, { notes }),
    );
  }

  // ------------------------------------------------------------------ 多选 / 批量

  private toggleMultiSelect(id: string): void {
    if (!this.findTask(id)) return;
    if (!this.selectedIds.has(id)) {
      this.selectedIds.add(id);
      this.selectedId = id;
    } else if (this.selectedIds.size > 1) {
      this.selectedIds.delete(id);
      if (this.selectedId === id) {
        const rest = [...this.selectedIds];
        this.selectedId = rest[rest.length - 1] ?? null;
      }
    }
    this.render();
  }

  private selectRangeTo(id: string): void {
    const ids = this.visibleTaskIds();
    const anchor = this.selectedId ?? id;
    const a = ids.indexOf(anchor);
    const b = ids.indexOf(id);
    if (a === -1 || b === -1) {
      this.selectedId = id;
      this.selectedIds = new Set([id]);
      this.render();
      return;
    }
    const [from, to] = a <= b ? [a, b] : [b, a];
    this.selectedIds = new Set(ids.slice(from, to + 1));
    this.selectedId = id;
    this.render();
  }

  private async runBulk(action: string, value?: string): Promise<void> {
    const ids = [...this.selectedIds];
    if (ids.length === 0) return;
    const today = this.today();
    if (action === 'bulk-clear') {
      this.selectedIds = new Set();
      this.selectedId = null;
      this.render();
      return;
    }
    if (action === 'bulk-delete') {
      const res = await this.runUndoable(`已删除 ${ids.length} 个任务`, () =>
        this.services.taskStore.bulkDelete(ids),
      );
      if (!res) return;
      this.selectedIds = new Set();
      this.selectedId = null;
      this.render();
      return;
    }
    let label = '已批量更新';
    let op: (() => Promise<TaskSnapshot>) | null = null;
    if (action === 'bulk-done') {
      label = `已完成 ${ids.length} 个任务`;
      op = () => this.services.taskStore.bulkSetDone(ids, true);
    } else if (action === 'bulk-undone') {
      label = `已取消完成 ${ids.length} 个任务`;
      op = () => this.services.taskStore.bulkSetDone(ids, false);
    } else if (action === 'bulk-today') {
      label = `已把 ${ids.length} 个任务排到今天`;
      op = () => this.services.taskStore.bulkUpdate(ids, { scheduled: today });
    } else if (action === 'bulk-tomorrow') {
      const tomorrow = addDays(today, 1);
      label = `已把 ${ids.length} 个任务排到明天`;
      op = () => this.services.taskStore.bulkUpdate(ids, { scheduled: tomorrow });
    } else if (action === 'bulk-priority') {
      const priority = value && isValidPriority(value) ? value : null;
      label = priority ? `已设置优先级：${PRIORITY_LABELS[priority]}` : '已清除优先级';
      op = () => this.services.taskStore.bulkUpdate(ids, { priority });
    }
    if (!op) return;
    await this.runUndoable(label, op);
  }

  // ------------------------------------------------------------------ 右键快捷菜单

  private async addContextNewTag(raw: string, explicitId?: string): Promise<void> {
    const id = explicitId ?? this.contextMenu?.taskId;
    const task = this.findTask(id ?? null);
    const tag = raw.trim().replace(/^#+/, '');
    this.contextMenu = null;
    if (!id || !task || !tag) {
      this.render();
      return;
    }
    if (/\s/.test(tag)) {
      this.showError('标签不能包含空白');
      return;
    }
    if (task.tags.includes(tag)) {
      this.render();
      return;
    }
    await this.runUndoable(`已添加标签 #${tag}`, () =>
      this.services.taskStore.updateTask(id, { tags: [...task.tags, tag] }),
    );
  }

  private async handleContextAction(el: HTMLElement): Promise<void> {
    const menu = this.contextMenu;
    const id = menu?.taskId;
    if (!id) return;
    const task = this.findTask(id);
    if (!task) {
      this.contextMenu = null;
      this.render();
      return;
    }
    const action = el.dataset.ctxAction ?? '';
    const today = this.today();
    if (action === 'open-drawer') {
      this.contextMenu = null;
      this.openDrawer(id);
      return;
    }
    this.contextMenu = null;
    if (action === 'set-date') {
      const value = el.dataset.value ?? '';
      const date =
        value === 'today'
          ? today
          : value === 'tomorrow'
            ? addDays(today, 1)
            : value === 'next-week'
              ? addDays(today, 7)
              : null;
      if (!date) return;
      await this.runUndoable('已改期', () => this.services.taskStore.updateTask(id, { scheduled: date }));
      return;
    }
    if (action === 'add-new-tag') {
      const menuEl = el.closest('[data-role="context-menu"]');
      const input = menuEl?.querySelector('[data-ctx-new-tag]') as HTMLInputElement | null;
      await this.addContextNewTag(input?.value ?? '', id);
      return;
    }
    if (action === 'set-estimate') {
      const minutes = Number(el.dataset.value ?? '0') || 0;
      await this.runUndoable(minutes > 0 ? `已设置估算 ${formatMinutes(minutes)}` : '已清除估算', () =>
        this.services.taskStore.updateTask(id, { timeEstimate: minutes }),
      );
      return;
    }
    if (action === 'add-subtask') {
      this.focusAfterRender = '[data-drawer-subtask-input]';
      this.openDrawer(id);
      return;
    }
    if (action === 'start-focus') {
      this.selectedId = id;
      this.selectedIds = new Set([id]);
      await this.openFocusMode();
      return;
    }
    if (action === 'toggle-timer') {
      // 对齐 SP 右键菜单“开始/停止计时”：先选中再切换计时，避免误改其它任务的已用时
      this.selectedId = id;
      await this.toggleTimer(id);
      return;
    }
    if (action === 'wont-do') {
      const mark = task.wontDo !== true;
      await this.runUndoable(mark ? `已标记为不做「${task.title}」` : `已恢复「${task.title}」`, () =>
        this.services.taskStore.markWontDo(id, mark),
      );
      return;
    }
    if (action === 'move-task') {
      await this.moveTaskBy(id, el.dataset.value ?? '');
      return;
    }
    if (action === 'clear-scheduled') {
      await this.runUndoable('已清除计划日期', () =>
        this.services.taskStore.updateTask(id, { scheduled: null }),
      );
      return;
    }
    if (action === 'set-priority') {
      const value = el.dataset.value ?? '';
      const priority = isValidPriority(value) ? value : null;
      await this.runUndoable('已更新优先级', () =>
        this.services.taskStore.updateTask(id, { priority }),
      );
      return;
    }
    if (action === 'toggle-tag') {
      const tag = el.dataset.tag ?? '';
      if (!tag) return;
      const tags = task.tags.includes(tag)
        ? task.tags.filter((t) => t !== tag)
        : [...task.tags, tag];
      await this.runUndoable('已更新标签', () =>
        this.services.taskStore.updateTask(id, { tags }),
      );
      return;
    }
    if (action === 'set-section') {
      const sectionId = el.dataset.sectionId ?? '';
      await this.runUndoable('已移动分组', () =>
        this.services.taskStore.updateTask(id, { sectionId: sectionId === '' ? null : sectionId }),
      );
      return;
    }
    if (action === 'toggle-done') {
      await this.toggleDone(id);
      return;
    }
    if (action === 'duplicate') {
      await this.duplicateTask(id);
      return;
    }
    if (action === 'delete') {
      await this.requestDelete(id);
      return;
    }
    this.render();
  }

  // ------------------------------------------------------------------ 实体 / 分组 / 视图选项 / 搜索 / 提醒

  private async saveSettings(patch: Partial<PfcSettings>, message?: string): Promise<boolean> {
    try {
      await this.services.preferences.updateSettings(patch);
      if (message) this.showSnackbar(message);
      this.render();
      return true;
    } catch (err) {
      this.showError(`保存设置失败：${this.errorMessage(err)}`);
      return false;
    }
  }

  private async updateViewSetting(key: ViewSettingKey, control: HTMLElement): Promise<void> {
    const current = this.viewPrefs();
    const next: ViewPrefs = { ...current, filterTags: [...current.filterTags] };
    const value = controlValue(control);
    if (key === 'hideDone') {
      next.hideDone = (control as HTMLInputElement).checked;
    } else if (key === 'filterOnlyOpen') {
      next.filterOnlyOpen = (control as HTMLInputElement).checked;
    } else if (key === 'sortBy') {
      if (!SORT_BY_OPTIONS.includes(value as SortBy)) return;
      next.sortBy = value as SortBy;
    } else if (key === 'sortDir') {
      if (!SORT_DIR_OPTIONS.includes(value as SortDir)) return;
      next.sortDir = value as SortDir;
    } else if (key === 'groupBy') {
      if (!GROUP_BY_OPTIONS.includes(value as GroupBy)) return;
      next.groupBy = value as GroupBy;
    } else if (key === 'filterDate') {
      if (!FILTER_DATE_OPTIONS.includes(value as FilterDate)) return;
      next.filterDate = value as FilterDate;
    } else if (key === 'filterEstimate') {
      if (!FILTER_TIME_OPTIONS.includes(value as FilterTime)) return;
      next.filterEstimate = value as FilterTime;
    } else if (key === 'filterSpent') {
      if (!FILTER_TIME_OPTIONS.includes(value as FilterTime)) return;
      next.filterSpent = value as FilterTime;
    } else {
      if (!PRIORITY_FILTER_OPTIONS.includes(value as PriorityFilter)) return;
      next.filterPriority = value as PriorityFilter;
    }
    await this.saveSettings(this.prefsPatch(next));
  }

  private async setTagFilterMode(mode: FilterTagMode): Promise<void> {
    const current = this.viewPrefs();
    await this.saveSettings(this.prefsPatch({ ...current, filterTagMode: mode }));
  }

  /** 点击“完成项目”：无未完成任务直接完成；有则先弹确认（取消 / 移到收件箱 / 一并标记完成）。 */
  private async beginProjectCompletion(name: string): Promise<void> {
    const unfinished = this.tasks.filter((t) => t.project === name && !t.done);
    this.entityDialog = null;
    if (unfinished.length > 0) {
      this.projectCompletePrompt = { name, open: unfinished.length, openIds: unfinished.map((t) => t.pfcId) };
      this.render();
      return;
    }
    await this.completeProject(name, 'none');
  }

  /** 完成项目（对齐 SP：done=true + archived=true + completedAt，随后弹出庆祝与统计）。 */
  private async completeProject(name: string, resolve: 'none' | 'mark' | 'inbox'): Promise<void> {
    const st = this.settings();
    const entity = (st.projectEntities ?? []).find((e) => e.name === name);
    const color: EntityColor = entity?.color ?? 'blue';
    const beforeStats = projectCompletionStats(this.tasks, name);
    const openIds = this.tasks.filter((t) => t.project === name && !t.done).map((t) => t.pfcId);
    try {
      if (openIds.length > 0 && resolve === 'mark') {
        const res = (await this.enqueue(() => this.services.taskStore.bulkSetDone(openIds, true))) as unknown as {
          snapshot?: TaskSnapshot;
        };
        this.tasks = res.snapshot ? res.snapshot.tasks : (res as unknown as TaskSnapshot).tasks;
        this.syncUiAfterTaskReload();
      } else if (openIds.length > 0 && resolve === 'inbox') {
        const res = (await this.enqueue(() =>
          this.services.taskStore.bulkUpdate(openIds, { project: null }),
        )) as unknown as { snapshot?: TaskSnapshot };
        this.tasks = res.snapshot ? res.snapshot.tasks : (res as unknown as TaskSnapshot).tasks;
        this.syncUiAfterTaskReload();
      }
      const completedAt = new Date().toISOString();
      const latest = this.settings();
      const nextEntities = completeProjectEntity(latest.projectEntities ?? [], name, color, completedAt);
      await this.services.preferences.updateSettings({ projectEntities: nextEntities });
      if (this.filter.scope === 'project' && this.filter.project === name) {
        this.filter = { scope: 'today', project: null, tag: this.filter.tag };
      }
      const stats =
        resolve === 'mark'
          ? { ...beforeStats, done: beforeStats.total, open: 0, openSubtasks: 0 }
          : resolve === 'inbox'
            ? { ...beforeStats, open: 0, openSubtasks: 0 }
            : beforeStats;
      this.projectCompletePrompt = null;
      this.entityDialog = null;
      this.projectCelebration = { name, stats, completedAt };
      this.render();
    } catch (err) {
      await this.handleError(err);
    }
  }

  /** 重新打开项目（清除 done/archived/completedAt，回到侧栏活动项目）。 */
  private async reopenProject(name: string): Promise<void> {
    const next = reopenProjectEntity(this.settings().projectEntities ?? [], name);
    await this.saveSettings({ projectEntities: next }, `已重新打开项目「${name}」`);
  }

  /** 恢复回收站条目：成功 Snackbar 显示“已恢复「标题」”，其撤销 = 再次删除（重新进入回收站）。 */
  private async restoreRecentEntry(entryId: string): Promise<void> {
    const entry: RecentlyDeletedEntry | undefined = this.services.taskStore
      .listRecentlyDeleted()
      .find((e) => e.id === entryId);
    if (!entry) {
      this.showError('该删除记录已不存在');
      return;
    }
    const title = entry.titles[0] || '任务';
    const rootId = entry.blocks[0]?.tasks[0]?.pfcId ?? null;
    try {
      const snap = await this.enqueue(() => this.services.taskStore.restoreRecentlyDeleted(entryId));
      this.tasks = snap.tasks;
      this.clearErrorSnackbar();
      this.syncUiAfterTaskReload();
      this.showSnackbar(`已恢复「${title}」`, {
        actionLabel: '撤销',
        action: async () => {
          this.snackbar = null;
          if (!rootId) {
            this.render();
            return;
          }
          try {
            const res = (await this.enqueue(() => this.services.taskStore.deleteTask(rootId))) as unknown as {
              snapshot?: TaskSnapshot;
            };
            this.tasks = res.snapshot ? res.snapshot.tasks : (res as unknown as TaskSnapshot).tasks;
            this.syncUiAfterTaskReload();
            this.trashConfirmEmpty = false;
            this.render();
          } catch (err) {
            await this.handleError(err);
          }
        },
      });
      this.render();
    } catch (err) {
      await this.handleError(err);
    }
  }

  /** 清空回收站（二次确认后调用）：只丢弃删除记录，不改动任务文件。 */
  private async emptyTrash(): Promise<void> {
    try {
      await this.enqueue(() => this.services.taskStore.emptyRecentlyDeleted());
      this.trashConfirmEmpty = false;
      this.showSnackbar('已清空回收站');
      this.render();
    } catch (err) {
      await this.handleError(err);
    }
  }

  private async toggleFilterTag(tag: string): Promise<void> {
    const current = this.viewPrefs();
    const tags = current.filterTags.includes(tag)
      ? current.filterTags.filter((t) => t !== tag)
      : [...current.filterTags, tag];
    await this.saveSettings(this.prefsPatch({ ...current, filterTags: tags }));
  }

  private async resetViewPrefs(): Promise<void> {
    await this.saveSettings(
      this.prefsPatch({ ...DEFAULT_VIEW_PREFS, filterTags: [...DEFAULT_VIEW_PREFS.filterTags] }),
    );
  }

  private async handleEntityAction(el: HTMLElement, forcedAction = '', keepOpen = false): Promise<void> {
    const action = forcedAction || el.dataset.action || '';
    const dialog = el.closest('[data-role="entity-dialog"]') as HTMLElement | null;
    if (!dialog) return;
    const singleMode = dialog.dataset.mode === 'single';
    const closeSingleDialog = (nextTarget?: string): void => {
      if (keepOpen) {
        if (nextTarget !== undefined) this.entityDialogTarget = nextTarget;
        return;
      }
      if (!singleMode) return;
      this.entityDialog = null;
      this.entityDialogTarget = null;
    };
    const kind: EntityKind = dialog.dataset.kind === 'tag' ? 'tag' : 'project';
    const st = this.settings();
    const projectEntities = st.projectEntities ?? [];
    const tagEntities = st.tagEntities ?? [];

    if (action === 'entity-add') {
      const input = dialog.querySelector('[data-entity-new]') as HTMLInputElement | null;
      const colorEl = dialog.querySelector('[data-entity-new-color]') as HTMLSelectElement | null;
      const categoryEl = dialog.querySelector('[data-entity-new-category]') as HTMLSelectElement | null;
      const category = normalizeTagCategory(categoryEl?.value);
      let name = (input?.value ?? '').trim();
      if (kind === 'tag') name = name.replace(/^#+/, '');
      if (!name) {
        this.showError(kind === 'project' ? '项目名称不能为空' : '标签名称不能为空');
        return;
      }
      if (kind === 'tag' && /\s/.test(name)) {
        this.showError('标签不能包含空白');
        return;
      }
      const color: EntityColor = ENTITY_COLORS.includes((colorEl?.value ?? '') as EntityColor)
        ? ((colorEl?.value ?? 'blue') as EntityColor)
        : kind === 'project'
          ? 'blue'
          : 'gray';
      if (kind === 'project') {
        if (projectEntities.some((e) => e.name === name)) {
          this.showError(`项目已存在：${name}`);
          return;
        }
        await this.saveSettings(
          { projectEntities: [...projectEntities, { name, color, archived: false, status: 'active' }] },
          `已新建项目「${name}」`,
        );
      } else {
        if (tagEntities.some((e) => e.name === name)) {
          this.showError(`标签已存在：${name}`);
          return;
        }
        await this.saveSettings(
          { tagEntities: [...tagEntities, { name, color, ...(category ? { category } : {}) }] },
          `已新建标签「#${name}」`,
        );
      }
      return;
    }

    const row = el.closest('[data-entity-name]') as HTMLElement | null;
    if (!row) return;
    const oldName = row.dataset.entityName ?? '';
    const input = row.querySelector('[data-entity-input]') as HTMLInputElement | null;
    const colorEl = row.querySelector('[data-entity-color]') as HTMLSelectElement | null;
    const categoryEl = row.querySelector('[data-entity-category]') as HTMLSelectElement | null;
    const folderEl = row.querySelector('[data-entity-folder]') as HTMLSelectElement | null;
    const folderId = folderEl?.value || '';
    const category = normalizeTagCategory(categoryEl?.value);
    const newName = (input?.value ?? oldName).trim();
    const iconKey = `${kind}:${oldName}`;
    const existingForIcon = (kind === 'project' ? projectEntities : tagEntities).find((e) => e.name === oldName);
    const icon = normalizeEntityIcon(
      iconKey in this.entityIconDrafts ? this.entityIconDrafts[iconKey] : existingForIcon?.icon ?? '',
    );
    const color: EntityColor = ENTITY_COLORS.includes((colorEl?.value ?? '') as EntityColor)
      ? ((colorEl?.value ?? 'gray') as EntityColor)
      : 'gray';
    const projectStatusEl = row.querySelector('[data-entity-status-select]') as HTMLSelectElement | null;
    const projectStartDate = normalizeProjectDate(
      (row.querySelector('[data-entity-start]') as HTMLInputElement | null)?.value ?? '',
    );
    const projectDueDate = normalizeProjectDate(
      (row.querySelector('[data-entity-due]') as HTMLInputElement | null)?.value ?? '',
    );
    const projectTags = normalizeProjectTags(
      (row.querySelector('[data-entity-tags]') as HTMLInputElement | null)?.value ?? '',
    );
    if (action === 'entity-tag-toggle') {
      if (kind !== 'project') return;
      const tag = el.dataset.tag ?? '';
      if (!tag) return;
      const hidden = row.querySelector('[data-entity-tags]') as HTMLInputElement | null;
      const cur = normalizeProjectTags(hidden?.value ?? '');
      const wasSelected = cur.includes(tag);
      const next = wasSelected ? cur.filter((t) => t !== tag) : [...cur, tag];
      if (hidden) hidden.value = next.join(' ');
      const nowSelected = next.includes(tag);
      el.classList.toggle('is-selected', nowSelected);
      el.setAttribute('aria-pressed', nowSelected ? 'true' : 'false');
      el.setAttribute('aria-label', `${nowSelected ? '取消选择' : '选择'}标签 ${tag}`);
      const check = el.querySelector('.pfc-tag-picker__option-check');
      if (nowSelected && !check) {
        el.appendChild(createIcon(el.ownerDocument, 'check', 'pfc-icon pfc-icon--xs pfc-tag-picker__option-check'));
      } else if (!nowSelected && check) {
        check.remove();
      }
      await this.handleEntityAction(el, 'entity-save', true);
      return;
    }
    const applyProjectFields = (base: ProjectEntity): ProjectEntity => {
      let next: ProjectEntity = { ...base, color };
      if (icon) next.icon = icon;
      else delete next.icon;
      if (folderId) next.folderId = folderId;
      else delete next.folderId;
      if (kind === 'project') {
        const nextStatus = normalizeProjectStatus(projectStatusEl?.value);
        if (nextStatus) next = applyProjectStatus(next, nextStatus);
        if (projectStartDate) next.startDate = projectStartDate;
        else delete next.startDate;
        if (projectDueDate) next.dueDate = projectDueDate;
        else delete next.dueDate;
        if (projectTags.length > 0) next.tags = projectTags;
        else delete next.tags;
      }
      return next;
    };

    if (action === 'entity-archive') {
      if (kind !== 'project') return;
      const existing = projectEntities.find((e) => e.name === oldName);
      const nextArchived = !(existing?.archived === true);
      const next = setProjectArchived(projectEntities, oldName, color, nextArchived);
      const msg = nextArchived
        ? '已归档项目'
        : existing?.done === true
          ? `已重新打开项目「${oldName}」`
          : '已取消归档项目';
      closeSingleDialog();
      await this.saveSettings({ projectEntities: next }, msg);
      return;
    }

    if (action === 'entity-complete') {
      if (kind !== 'project') return;
      await this.beginProjectCompletion(oldName);
      return;
    }

    if (action === 'entity-reopen') {
      if (kind !== 'project') return;
      closeSingleDialog();
      await this.saveSettings(
        { projectEntities: reopenProjectEntity(projectEntities, oldName) },
        `已重新打开项目「${oldName}」`,
      );
      return;
    }

    if (action === 'entity-hide') {
      const makeHidden = (list: { name: string; hidden?: boolean }[]): { name: string; hidden?: boolean }[] => {
        const existing = list.find((e) => e.name === oldName);
        if (existing) {
          return list.map((e) => {
            if (e.name !== oldName) return e;
            const next = { ...e };
            if (e.hidden === true) delete next.hidden;
            else next.hidden = true;
            return next;
          });
        }
        return [...list, { name: oldName, hidden: true }];
      };
      if (kind === 'project') {
        const existing = projectEntities.find((e) => e.name === oldName);
        const next = existing
          ? projectEntities.map((e) => {
              if (e.name !== oldName) return e;
              const copy = { ...e };
              if (e.hidden === true) delete copy.hidden;
              else copy.hidden = true;
              return copy;
            })
          : [...projectEntities, { name: oldName, color, archived: false, status: 'active' as ProjectStatus, hidden: true }];
        await this.saveSettings(
          { projectEntities: next },
          existing?.hidden === true ? `已显示项目「${oldName}」` : `已隐藏项目「${oldName}」`,
        );
      } else {
        const existing = tagEntities.find((e) => e.name === oldName);
        const next = existing
          ? tagEntities.map((e) => {
              if (e.name !== oldName) return e;
              const copy = { ...e };
              if (e.hidden === true) delete copy.hidden;
              else copy.hidden = true;
              return copy;
            })
          : [...tagEntities, { name: oldName, color, ...(category ? { category } : {}), hidden: true }];
        await this.saveSettings(
          { tagEntities: next },
          existing?.hidden === true ? `已显示标签「#${oldName}」` : `已隐藏标签「#${oldName}」`,
        );
      }
      return;
    }

    if (action === 'entity-delete') {
      if (!oldName) return;
      if (kind === 'project') {
        await this.runUndoable(`已删除项目「${oldName}」（任务项目已清空）`, () =>
          this.services.taskStore.deleteProject(oldName),
        );
        const latest = this.settings();
        const patch: Partial<PfcSettings> = {
          projectEntities: (latest.projectEntities ?? []).filter((e) => e.name !== oldName),
          sections: (latest.sections ?? []).filter((sec) => sec.project !== oldName),
        };
        if (latest.defaultProject === oldName) patch.defaultProject = null;
        if (this.filter.scope === 'project' && this.filter.project === oldName) {
          this.filter = { scope: 'today', project: null, tag: this.filter.tag };
        }
        closeSingleDialog();
        await this.services.preferences.updateSettings(patch);
        this.render();
      } else {
        await this.runUndoable(`已删除标签「#${oldName}」（任务标签已移除）`, () =>
          this.services.taskStore.deleteTag(oldName),
        );
        const latest = this.settings();
        if (this.filter.tag === oldName) this.filter = { ...this.filter, tag: null };
        closeSingleDialog();
        await this.services.preferences.updateSettings({
          tagEntities: (latest.tagEntities ?? []).filter((e) => e.name !== oldName),
        });
        this.render();
      }
      return;
    }

    if (action === 'entity-save') {
      if (!newName) {
        this.showError('名称不能为空');
        return;
      }
      if (kind === 'tag' && /\s/.test(newName)) {
        this.showError('标签不能包含空白');
        return;
      }
      const canonicalNew = kind === 'tag' ? newName.replace(/^#+/, '') : newName;
      if (canonicalNew !== oldName) {
        const allNames = new Set<string>([
          ...this.entityNames(kind),
          ...(kind === 'project' ? projectEntities : tagEntities).map((e) => e.name),
        ]);
        if (allNames.has(canonicalNew)) {
          this.showError(`名称已存在：${canonicalNew}`);
          return;
        }
        if (kind === 'project') {
          await this.runUndoable(`已重命名项目「${oldName}」→「${canonicalNew}」`, () =>
            this.services.taskStore.renameProject(oldName, canonicalNew), { skipRender: keepOpen },
          );
          const latest = this.settings();
          const nextEntities = (latest.projectEntities ?? []).some((e) => e.name === oldName)
            ? (latest.projectEntities ?? []).map((e) => {
                if (e.name !== oldName) return e;
                return applyProjectFields({ ...e, name: canonicalNew });
              })
            : [
                ...(latest.projectEntities ?? []),
                applyProjectFields({ name: canonicalNew, color, archived: false, status: 'active' }),
              ];
          const nextSections = (latest.sections ?? []).map((sec) =>
            sec.project === oldName ? { ...sec, project: canonicalNew } : sec,
          );
          const patch: Partial<PfcSettings> = {
            projectEntities: nextEntities,
            sections: nextSections,
          };
          delete this.entityIconDrafts[`project:${oldName}`];
          if (latest.defaultProject === oldName) patch.defaultProject = canonicalNew;
          if ((latest.projectOrder ?? []).includes(oldName)) {
            patch.projectOrder = (latest.projectOrder ?? []).map((n) => (n === oldName ? canonicalNew : n));
          }
          if (this.filter.scope === 'project' && this.filter.project === oldName) {
            this.filter = { ...this.filter, project: canonicalNew };
          }
          closeSingleDialog(canonicalNew);
          await this.services.preferences.updateSettings(patch);
          if (keepOpen) this.syncSingleEntityRowAfterAutoSave(kind, oldName, canonicalNew);
          else this.render();
        } else {
          await this.runUndoable(`已重命名标签「#${oldName}」→「#${canonicalNew}」`, () =>
            this.services.taskStore.renameTag(oldName, canonicalNew), { skipRender: keepOpen },
          );
          const latest = this.settings();
          const nextEntities = (latest.tagEntities ?? []).some((e) => e.name === oldName)
            ? (latest.tagEntities ?? []).map((e) => {
                if (e.name !== oldName) return e;
                const next: TagEntity = { ...e, name: canonicalNew, color };
                if (category) next.category = category;
                else delete next.category;
                if (icon) next.icon = icon;
                else delete next.icon;
                return next;
              })
            : [
                ...(latest.tagEntities ?? []),
                { name: canonicalNew, color, ...(category ? { category } : {}), ...(icon ? { icon } : {}) },
              ];
          if (iconKey) delete this.entityIconDrafts[iconKey];
          if (this.filter.tag === oldName) this.filter = { ...this.filter, tag: canonicalNew };
          closeSingleDialog(canonicalNew);
          await this.services.preferences.updateSettings({
            tagEntities: nextEntities,
            ...((latest.tagOrder ?? []).includes(oldName)
              ? { tagOrder: (latest.tagOrder ?? []).map((n) => (n === oldName ? canonicalNew : n)) }
              : {}),
          });
          if (keepOpen) this.syncSingleEntityRowAfterAutoSave(kind, oldName, canonicalNew);
          else this.render();
        }
        return;
      }
      // 仅改颜色 / 图标 / 补充实体
      if (kind === 'project') {
        const next = projectEntities.some((e) => e.name === oldName)
          ? projectEntities.map((e) => {
              if (e.name !== oldName) return e;
              return applyProjectFields(e);
            })
          : [
              ...projectEntities,
              applyProjectFields({ name: oldName, color, archived: false, status: 'active' }),
            ];
        closeSingleDialog(oldName);
        if (keepOpen) {
          try {
            await this.services.preferences.updateSettings({ projectEntities: next });
            if (iconKey) delete this.entityIconDrafts[iconKey];
            this.syncSingleEntityRowAfterAutoSave(kind, oldName, oldName);
          } catch (err) {
            this.showError(`保存设置失败：${this.errorMessage(err)}`);
          }
          return;
        }
        await this.saveSettings({ projectEntities: next }, '已保存项目实体');
      } else {
        const next = tagEntities.some((e) => e.name === oldName)
          ? tagEntities.map((e) => {
              if (e.name !== oldName) return e;
              const copy: TagEntity = { ...e, color };
              if (category) copy.category = category;
              else delete copy.category;
              if (icon) copy.icon = icon;
              else delete copy.icon;
              return copy;
            })
          : [
              ...tagEntities,
              { name: oldName, color, ...(category ? { category } : {}), ...(icon ? { icon } : {}) },
            ];
        closeSingleDialog(oldName);
        if (keepOpen) {
          try {
            await this.services.preferences.updateSettings({ tagEntities: next });
            if (iconKey) delete this.entityIconDrafts[iconKey];
            this.syncSingleEntityRowAfterAutoSave(kind, oldName, oldName);
          } catch (err) {
            this.showError(`保存设置失败：${this.errorMessage(err)}`);
          }
          return;
        }
        await this.saveSettings({ tagEntities: next }, '已保存标签实体');
      }
      if (iconKey) delete this.entityIconDrafts[iconKey];
    }
  }

  // V010-50：单实体弹窗自动保存后就地刷新当前行与侧栏对应行（避免整页 render 打断下一次点击/输入）
  private syncSingleEntityRowAfterAutoSave(kind: EntityKind, oldName: string, name: string): void {
    const root = this.rootEl;
    const dialog = root?.querySelector('[data-role="entity-dialog"][data-mode="single"]') as HTMLElement | null;
    const row = dialog?.querySelector('.pfc-entity-row[data-entity-name]') as HTMLElement | null;
    const st = this.settings();
    const entity = kind === 'project'
      ? (st.projectEntities ?? []).find((e) => e.name === name)
      : (st.tagEntities ?? []).find((e) => e.name === name);
    if (!entity) return;
    const iconValue = (entity as ProjectEntity | TagEntity).icon ?? '';
    if (row) {
      row.dataset.entityName = name;
      const input = row.querySelector('[data-entity-input]') as HTMLInputElement | null;
      if (input && input.value.trim() !== name) input.value = name;
      const dot = row.querySelector('.pfc-entity-dot') as HTMLElement | null;
      if (dot) {
        dot.className = `pfc-entity-dot pfc-hue-${entity.color}`;
        dot.textContent = '';
        if (iconValue && isLucideIconName(iconValue)) {
          dot.appendChild(createIcon(row.ownerDocument, iconValue, 'pfc-icon pfc-icon--sm pfc-entity-dot__icon'));
        } else {
          dot.textContent = iconValue || '•';
        }
        const iconBtn = row.querySelector('[data-action="icon-picker-open"]');
        if (iconBtn) {
          const label = iconValue ? `更换图标（当前：${iconValue}）` : '设置图标';
          iconBtn.setAttribute('aria-label', label);
          iconBtn.setAttribute('title', label);
        }
      }
    }
    if (!root) return;
    const sidebarRow = Array.from(root.querySelectorAll('.pfc-sidebar__entity-row')).find(
      (el) => (el as HTMLElement).dataset.sidebarEntityKind === kind && (el as HTMLElement).dataset.sidebarEntityName === oldName,
    ) as HTMLElement | undefined;
    if (!sidebarRow) return;
    sidebarRow.dataset.sidebarEntityName = name;
    const nav = sidebarRow.querySelector(
      kind === 'project' ? '[data-action="select-project"]' : '[data-action="select-tag"]',
    ) as HTMLElement | null;
    if (nav) {
      if (kind === 'project') nav.dataset.project = name;
      else nav.dataset.tag = name;
      const label = nav.querySelector('.pfc-nav-item__label');
      if (label) label.textContent = kind === 'project' ? name : `#${name}`;
      for (const cls of Array.from(nav.classList)) {
        if (cls.startsWith('pfc-hue-')) nav.classList.remove(cls);
      }
      nav.classList.add(`pfc-hue-${entity.color}`);
      const iconEl = nav.querySelector('svg.svg-icon, .pfc-nav-item__emoji');
      const navIcon = iconValue && isLucideIconName(iconValue) ? iconValue : kind === 'project' ? 'folder' : 'tag';
      if (iconEl && isLucideIconName(navIcon)) {
        iconEl.replaceWith(createIcon(sidebarRow.ownerDocument, navIcon, 'pfc-icon pfc-icon--sm'));
      }
    }
    const editBtn = sidebarRow.querySelector('[data-action="open-edit-entity"]') as HTMLElement | null;
    if (editBtn) {
      editBtn.dataset.name = name;
      editBtn.setAttribute(
        'aria-label',
        `编辑${kind === 'project' ? '项目' : '标签'} ${kind === 'project' ? name : `#${name}`}`,
      );
    }
  }

  private async handleSectionAction(el: HTMLElement): Promise<void> {
    const action = el.dataset.action ?? '';
    const project = this.filter.scope === 'project' ? this.filter.project : null;
    if (!project) return;
    const sections = this.settings().sections ?? [];
    const dialog = el.closest('[data-role="section-dialog"]') as HTMLElement | null;
    if (action === 'section-add') {
      const input = dialog?.querySelector('[data-section-new]') as HTMLInputElement | null;
      const title = (input?.value ?? '').trim();
      if (!title) {
        this.showError('分组名称不能为空');
        return;
      }
      if (sections.some((s) => s.project === project && s.title === title)) {
        this.showError(`分组已存在：${title}`);
        return;
      }
      await this.saveSettings(
        {
          sections: [...sections, { id: newLocalId('sec'), project, title }],
        },
        `已新建分组「${title}」`,
      );
      return;
    }
    const id = el.dataset.sectionId ?? '';
    const section = sections.find((s) => s.id === id);
    if (!section) return;
    if (action === 'section-delete') {
      await this.saveSettings(
        { sections: sections.filter((s) => s.id !== id) },
        `已删除分组「${section.title}」`,
      );
      return;
    }
    if (action === 'section-rename') {
      const row = el.closest('.pfc-section-row') as HTMLElement | null;
      const input = row?.querySelector('[data-section-input]') as HTMLInputElement | null;
      const title = (input?.value ?? '').trim();
      if (!title) {
        this.showError('分组名称不能为空');
        return;
      }
      await this.saveSettings(
        { sections: sections.map((s) => (s.id === id ? { ...s, title } : s)) },
        `已重命名分组「${title}」`,
      );
    }
  }

  // ------------------------------------------------------------------ 拖拽（排序 / 跨组改期 / 归类）

  private startReminderLoop(): void {
    if (this.reminderTimer) return;
    this.reminderTimer = setInterval(() => {
      if (!this.rootEl || !this.rootEl.isConnected) return;
      this.checkIdle();
      if (this.isActiveView() && (this.hasDueReminders() || this.hasUpcomingReminders())) this.render();
    }, 15_000);
  }

  private hasUpcomingReminders(): boolean {
    const cfg = this.settings().reminder;
    if (!cfg.enabled || (cfg.silentInFocus && this.focusOpen)) return false;
    const now = Date.now();
    const windowMs = Math.max(5, cfg.countdownBannerSeconds) * 1000;
    return this.tasks.some((t) => {
      if (t.done || !t.remindAt) return false;
      if (this.reminderDismissed.has(t.pfcId) || this.reminderPreviewDismissed.has(t.pfcId)) return false;
      const at = new Date(t.remindAt).getTime();
      return Number.isFinite(at) && at > now && at - now <= windowMs;
    });
  }

  private hasDueReminders(): boolean {
    const now = Date.now();
    return this.tasks.some(
      (t) =>
        !t.done &&
        Boolean(t.remindAt) &&
        !this.reminderDismissed.has(t.pfcId) &&
        new Date(t.remindAt as string).getTime() <= now,
    );
  }

  private currentSidebarWidth(): number {
    return clampSidebarWidth(this.settings().sidebarWidth ?? SIDEBAR_WIDTH_DEFAULT);
  }

  /** 应用侧栏宽度（可选持久化到设置）；拖动过程中仅改 DOM 变量，松手时再落盘。 */
  private async applySidebarWidth(width: number, persist: boolean): Promise<void> {
    const next = clampSidebarWidth(width);
    this.resizePendingWidth = persist ? null : next;
    this.rootEl?.style.setProperty('--pfc-sidebar-width', `${next}px`);
    const resizer = this.rootEl?.querySelector<HTMLElement>('[data-role="sidebar-resizer"]');
    if (resizer) resizer.setAttribute('aria-valuenow', String(next));
    if (!persist) return;
    if (next === this.currentSidebarWidth()) {
      this.render();
      return;
    }
    try {
      await this.services.preferences.updateSettings({ sidebarWidth: next });
      this.render();
    } catch (err) {
      this.showError(`保存导航栏宽度失败：${this.errorMessage(err)}`);
      this.render();
    }
  }

  private onRootMouseDownResizer = (ev: MouseEvent): void => {
    const target = ev.target as Element | null;
    if (!target || typeof target.closest !== 'function') return;
    const resizer = target.closest('.pfc-sidebar__resizer');
    if (!resizer || !this.rootEl?.contains(resizer)) return;
    ev.preventDefault();
    this.resizingSidebar = true;
    this.resizeStartX = typeof ev.clientX === 'number' ? ev.clientX : 0;
    this.resizeStartWidth = this.currentSidebarWidth();
    this.resizePendingWidth = this.resizeStartWidth;
    this.rootEl.classList.add('is-resizing-sidebar');
    const doc = this.rootEl.ownerDocument ?? document;
    doc.addEventListener('mousemove', this.onSidebarResizeMove);
    doc.addEventListener('mouseup', this.onSidebarResizeEnd);
  };

  private onSidebarResizeMove = (ev: MouseEvent): void => {
    if (!this.resizingSidebar) return;
    const clientX = typeof ev.clientX === 'number' ? ev.clientX : this.resizeStartX;
    const next = clampSidebarWidth(this.resizeStartWidth + (clientX - this.resizeStartX));
    void this.applySidebarWidth(next, false);
  };

  private onSidebarResizeEnd = (): void => {
    if (!this.resizingSidebar) return;
    this.resizingSidebar = false;
    this.rootEl?.classList.remove('is-resizing-sidebar');
    this.stopSidebarResizeListeners();
    const pending = this.resizePendingWidth;
    this.resizePendingWidth = null;
    if (pending !== null) void this.applySidebarWidth(pending, true);
  };

  private stopSidebarResizeListeners(): void {
    const doc = this.rootEl?.ownerDocument ?? this.doc;
    if (doc) {
      doc.removeEventListener('mousemove', this.onSidebarResizeMove);
      doc.removeEventListener('mouseup', this.onSidebarResizeEnd);
    }
  }

  private dropGroupIdOfRow(row: Element | null): string | undefined {
    if (!row) return undefined;
    const panel = row.closest('[data-board-panel]') as HTMLElement | null;
    if (panel?.dataset.boardPanel) return `boardpanel:${panel.dataset.boardPanel}`;
    const group = row.closest('.pfc-group')?.getAttribute('data-group');
    if (group) return group;
    return undefined;
  }

  private resolveDropTarget(target: Element | null, clientY: number): DragInfo | null {
    if (!target || typeof target.closest !== 'function' || !this.rootEl?.contains(target)) return null;
    const row = target.closest('.pfc-task') as HTMLElement | null;
    if (row && this.rootEl.contains(row)) {
      const id = row.dataset.taskId;
      if (!id) return null;
      let position: 'before' | 'after' = 'before';
      const rect = row.getBoundingClientRect();
      if (rect.height > 0 && clientY > rect.top + rect.height / 2) position = 'after';
      const groupId = this.dropGroupIdOfRow(row);
      return { type: 'task', id, position, groupId };
    }
    const boardPanel = target.closest('[data-board-panel]') as HTMLElement | null;
    if (boardPanel?.dataset.boardPanel) {
      return { type: 'board-panel', id: boardPanel.dataset.boardPanel };
    }
    const groupEl = target.closest('.pfc-group') as HTMLElement | null;
    if (groupEl) {
      const id = groupEl.getAttribute('data-group');
      if (!id) return null;
      return { type: 'group', id };
    }
    const projectBtn = target.closest('[data-action="select-project"]') as HTMLElement | null;
    if (projectBtn?.dataset.project) return { type: 'project', id: projectBtn.dataset.project };
    const tagBtn = target.closest('[data-action="select-tag"]') as HTMLElement | null;
    if (tagBtn?.dataset.tag) return { type: 'tag', id: tagBtn.dataset.tag };
    return null;
  }

  private clearDropClasses(): void {
    const root = this.rootEl;
    if (!root) return;
    for (const el of Array.from(root.querySelectorAll('.is-drop-before, .is-drop-after, .is-drop-target, .is-dragging'))) {
      el.classList.remove('is-drop-before', 'is-drop-after', 'is-drop-target', 'is-dragging');
    }
  }

  private applyDropHighlight(info: DragInfo | null): void {
    const root = this.rootEl;
    if (!root) return;
    for (const el of Array.from(root.querySelectorAll('.is-drop-before, .is-drop-after, .is-drop-target'))) {
      el.classList.remove('is-drop-before', 'is-drop-after', 'is-drop-target');
    }
    if (!info) return;
    if (info.type === 'task') {
      const row = this.findRowEl(info.id);
      if (row) row.classList.add(info.position === 'after' ? 'is-drop-after' : 'is-drop-before');
      if (info.groupId?.startsWith('boardpanel:')) {
        const panelId = info.groupId.slice('boardpanel:'.length);
        for (const el of Array.from(root.querySelectorAll<HTMLElement>('[data-board-panel]'))) {
          if (el.dataset.boardPanel === panelId) el.classList.add('is-drop-target');
        }
      }
    } else if (info.type === 'group') {
      for (const el of Array.from(root.querySelectorAll<HTMLElement>('.pfc-group'))) {
        if (el.dataset.group === info.id) el.classList.add('is-drop-target');
      }
    } else if (info.type === 'board-panel') {
      for (const el of Array.from(root.querySelectorAll<HTMLElement>('[data-board-panel]'))) {
        if (el.dataset.boardPanel === info.id) el.classList.add('is-drop-target');
      }
    } else {
      const action = info.type === 'project' ? 'select-project' : 'select-tag';
      const key = info.type === 'project' ? 'project' : 'tag';
      for (const el of Array.from(root.querySelectorAll<HTMLElement>(`[data-action="${action}"]`))) {
        if (el.dataset[key] === info.id) el.classList.add('is-drop-target');
      }
    }
  }

  private patchForGroupDrop(task: Task, groupId: string, today: string): TaskPatch | null {
    if (groupId === 'today') return { scheduled: today };
    if (groupId === 'from-previous') return { scheduled: addDays(today, -1) };
    if (groupId.startsWith('date:')) {
      const date = groupId.slice(5);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
      const patch: TaskPatch = { scheduled: date };
      if (task.due !== null && task.due <= today && date > today) {
        patch.due = date;
      }
      return patch;
    }
    if (groupId.startsWith('section:')) {
      const sid = groupId.slice('section:'.length);
      if (!sid || sid === 'none') return { sectionId: null };
      const section = (this.settings().sections ?? []).find((s) => s.id === sid);
      if (!section) return null;
      if (task.project !== section.project) {
        return { project: section.project, sectionId: section.id };
      }
      return { sectionId: section.id };
    }
    if (groupId.startsWith('project:')) {
      const raw = groupId.slice('project:'.length);
      const name = raw === '\u0000none' ? null : raw;
      return { project: name, sectionId: null };
    }
    if (groupId.startsWith('priority:')) {
      const raw = groupId.slice('priority:'.length);
      return { priority: isValidPriority(raw) ? raw : null };
    }
    return null;
  }

  /**
   * 看板面板拖拽（对齐 SP board-panel 的 drop / moveTasks）：
   * 1) 用目标面板规则计算任务所需字段变化（标签/完成/优先级/项目/日期）；
   * 2) 更新目标面板的手动顺序 taskIds（非排序模式）；
   * 3) 单次事务写回任务并进入撤销栈；顺序写入设置。
   */
  private async handleBoardDrop(
    dragId: string,
    panelId: string,
    target: { id: string; position: 'before' | 'after' } | null,
  ): Promise<void> {
    const task = this.findTask(dragId);
    if (!task) return;
    const boards = this.boardCfgs();
    const board = boards.find((b) => b.panels.some((p) => p.id === panelId));
    const panel = board?.panels.find((p) => p.id === panelId);
    if (!board || !panel) return;
    const today = this.today();
    const layout = getBoardLayout(board);
    const existingTags = this.existingTagSet();
    const changes = getPanelChangesToMatch(task, panel, today, existingTags);
    if (!changes) {
      this.showError(
        panel.isParentTasksOnly && task.parent !== null
          ? '该列仅显示父任务，无法把子任务移入'
          : '任何更改都无法让此任务符合该列的规则，因此无法移到这里',
      );
      return;
    }
    const patch: TaskPatch = {};
    if (changes.tags !== undefined) patch.tags = changes.tags;
    if (changes.priority !== undefined) patch.priority = changes.priority;
    if (changes.project !== undefined) patch.project = changes.project;
    if (changes.scheduled !== undefined) patch.scheduled = changes.scheduled;
    if (changes.scheduledTime !== undefined) patch.scheduledTime = changes.scheduledTime;
    if (changes.due !== undefined) patch.due = changes.due;
    if (changes.dueTime !== undefined) patch.dueTime = changes.dueTime;
    const taskChanged = Object.keys(patch).length > 0 || changes.done !== undefined;

    // 目标面板内的新手动顺序（只对非排序模式生效）
    const nextBoards = boards.map((b) => (b.id === board.id ? cloneBoard(b) : b));
    const nextBoard = nextBoards.find((b) => b.id === board.id) as BoardCfg;
    const nextPanel = nextBoard.panels.find((p) => p.id === panelId) as BoardPanelCfg;
    const resolvedPanel = resolveBoard(board, this.tasks, today, layout === 'list').find(
      (p) => p.cfg.id === panelId,
    );
    const currentIds = (resolvedPanel?.main ?? [])
      .map((t) => t.pfcId)
      .filter((id) => id !== dragId);
    let insertAt = currentIds.length;
    if (target && target.id !== dragId) {
      const idx = currentIds.indexOf(target.id);
      if (idx >= 0) insertAt = target.position === 'after' ? idx + 1 : idx;
    }
    const newOrder = [...currentIds];
    newOrder.splice(insertAt, 0, dragId);
    const orderChanged =
      (!panel.sortKey || panel.sortKey === 'manual') &&
      JSON.stringify(newOrder) !== JSON.stringify(panel.taskIds);
    if (orderChanged) nextPanel.taskIds = newOrder;

    if (orderChanged) {
      try {
        await this.services.preferences.updateSettings({ boardCfgs: nextBoards });
      } catch (err) {
        this.showError(`保存视图顺序失败：${this.errorMessage(err)}`);
        return;
      }
    }
    if (!taskChanged) {
      if (orderChanged) this.render();
      return;
    }
    let label = '已更新任务';
    if (changes.done !== undefined) label = changes.done ? `已完成「${task.title}」` : `已恢复「${task.title}」`;
    else if (changes.tags !== undefined) label = `已更新标签「${task.title}」`;
    else if (changes.priority !== undefined) label = '已更新优先级';
    else if (changes.project !== undefined) label = '已移动项目';
    else if (changes.scheduled !== undefined) label = '已改期';
    else if (changes.due !== undefined) label = '已更新截止日期';
    await this.runUndoable(label, () =>
      this.services.taskStore.dragTask(dragId, {
        ...(Object.keys(patch).length > 0 ? { patch } : {}),
        ...(changes.done !== undefined ? { done: changes.done } : {}),
      }),
    );
  }

  private async handleDrop(dragId: string, info: DragInfo): Promise<void> {
    const task = this.findTask(dragId);
    if (!task) return;
    const today = this.today();

    // 看板面板（列/分区）落点：走 SP 面板规则路径
    let panelId: string | null = null;
    let boardTarget: { id: string; position: 'before' | 'after' } | null = null;
    if (info.type === 'board-panel') {
      panelId = info.id;
    } else if (info.type === 'task' && info.groupId?.startsWith('boardpanel:')) {
      panelId = info.groupId.slice('boardpanel:'.length);
      boardTarget = { id: info.id, position: info.position ?? 'before' };
    }
    if (panelId) {
      await this.handleBoardDrop(dragId, panelId, boardTarget);
      return;
    }

    let patch: TaskPatch | null = null;
    let targetId: string | undefined;
    let position: 'before' | 'after' | undefined;

    if (info.type === 'task') {
      if (info.id === dragId) return;
      const sourceRow = this.findRowEl(dragId);
      const sourceGroup = this.dropGroupIdOfRow(sourceRow);
      if (info.groupId && sourceGroup !== info.groupId) {
        patch = this.patchForGroupDrop(task, info.groupId, today);
        if (!patch) {
          this.showError('该分组不支持拖拽改期');
          return;
        }
        targetId = info.id;
        position = info.position;
      } else {
        targetId = info.id;
        position = info.position;
      }
    } else if (info.type === 'group') {
      patch = this.patchForGroupDrop(task, info.id, today);
      if (!patch) {
        this.showError('该分组不支持拖拽改期');
        return;
      }
    } else if (info.type === 'project') {
      if (task.project === info.id) return;
      patch = { project: info.id, sectionId: null };
    } else if (info.type === 'tag') {
      if (task.tags.includes(info.id)) return;
      patch = { tags: [...task.tags, info.id] };
    }
    if (!patch && !targetId) return;
    const isEmptyPatch = patch !== null && Object.keys(patch).length === 0;
    if (isEmptyPatch && !targetId) return;
    const label = isEmptyPatch
      ? '已重新排序'
      : patch?.scheduled
        ? `已改期到 ${patch.scheduled}`
        : patch?.sectionId !== undefined
          ? '已移动到分组'
          : patch?.priority !== undefined
            ? '已更新优先级'
            : patch?.due !== undefined
              ? '已更新日期'
              : patch?.project !== undefined
                ? '已移动项目'
                : patch?.tags
                  ? '已添加标签'
                  : '已重新排序';
    await this.runUndoable(label, () =>
      this.services.taskStore.dragTask(dragId, {
        patch: patch && !isEmptyPatch ? patch : undefined,
        targetId,
        position,
      }),
    );
  }

  private handleScheduleAction(el: HTMLElement): void {
    const action = el.dataset.action ?? '';
    const today = this.today();
    const current = this.scheduleDate ?? today;
    if (action === 'schedule-open-task') {
      if (this.suppressScheduleClick) {
        this.suppressScheduleClick = false;
        return;
      }
      const id = el.dataset.taskId ?? '';
      if (id) this.openDrawer(id);
      return;
    }
    if (action === 'schedule-slot-add') {
      const date = el.dataset.date ?? '';
      const time = el.dataset.time ?? '';
      if (date) {
        this.addPresetScheduled = date;
        this.addPresetScheduledTime = /^([01]\d|2[0-3]):[0-5]\d$/.test(time) ? time : null;
        this.openAddBar();
      }
      return;
    }
    if (action === 'schedule-today') {
      this.scheduleDate = today;
      this.render();
      return;
    }
    if (action === 'schedule-mode') {
      const mode = el.dataset.mode;
      if (mode === 'day' || mode === 'week' || mode === 'month') this.scheduleMode = mode;
      this.scheduleDate = current;
      this.render();
      return;
    }
    if (action === 'schedule-goto-day') {
      this.scheduleDate = el.dataset.date ?? current;
      this.scheduleMode = 'day';
      this.render();
      return;
    }
    if (action === 'schedule-prev' || action === 'schedule-next') {
      const dir = action === 'schedule-prev' ? -1 : 1;
      if (this.scheduleMode === 'month') this.scheduleDate = shiftMonth(current, dir);
      else if (this.scheduleMode === 'week') this.scheduleDate = addDays(current, dir * 7);
      else this.scheduleDate = addDays(current, dir);
      this.render();
    }
  }

  private onRootContextMenu = (ev: MouseEvent): void => {
    const target = ev.target as Element | null;
    if (!target || typeof target.closest !== 'function') return;
    const row = target.closest('.pfc-task') as HTMLElement | null;
    if (!row || !this.rootEl?.contains(row)) return;
    const id = row.dataset.taskId;
    if (!id) return;
    ev.preventDefault();
    this.selectedId = id;
    this.selectedIds = new Set([id]);
    // 菜单 position:fixed，但祖先容器可能形成包含块：先按视口坐标夹取，渲染后再用实际 rect 校正
    const rootRect = this.rootEl?.getBoundingClientRect();
    const hasRootBox = !!rootRect && rootRect.width > 0 && rootRect.height > 0;
    const rootDoc = this.doc ?? document;
    const leftBound = hasRootBox ? rootRect!.left : 0;
    const topBound = hasRootBox ? rootRect!.top : 0;
    const rightBound = hasRootBox ? rootRect!.right : rootDoc.documentElement?.clientWidth || 1280;
    const bottomBound = hasRootBox ? rootRect!.bottom : rootDoc.documentElement?.clientHeight || 800;
    const menuW = 232;
    const menuH = Math.min(520, Math.max(160, bottomBound - topBound - 16));
    const rawX = typeof ev.clientX === 'number' ? ev.clientX : leftBound + 8;
    const rawY = typeof ev.clientY === 'number' ? ev.clientY : topBound + 8;
    const x = Math.max(leftBound + 8, Math.min(rawX, rightBound - menuW - 8));
    const y = Math.max(topBound + 8, Math.min(rawY, bottomBound - menuH - 8));
    this.contextMenu = { taskId: id, x, y };
    this.contextSubmenu = null;
    this.viewPanelOpen = false;
    this.render();
  };

  private onRootDragStart = (ev: DragEvent): void => {
    const target = ev.target as Element | null;
    if (!target || typeof target.closest !== 'function') return;
    if (target.closest('input, textarea, select, [contenteditable="true"]')) {
      ev.preventDefault();
      return;
    }
    const row = target.closest('.pfc-task') as HTMLElement | null;
    if (!row || !this.rootEl?.contains(row)) return;
    if (row.dataset.repeatPreview === '1') {
      ev.preventDefault();
      return;
    }
    const id = row.dataset.taskId;
    if (!id) return;
    this.dragId = id;
    const dt = ev.dataTransfer;
    if (dt) {
      try {
        dt.effectAllowed = 'move';
        dt.setData('text/plain', id);
      } catch {
        // 忽略受限 dataTransfer
      }
    }
    row.classList.add('is-dragging');
  };

  private onRootDragOver = (ev: DragEvent): void => {
    const el = ev.target as Element | null;
    const dropZone = el && typeof el.closest === 'function' ? el.closest('[data-role="attachments-drop"]') : null;
    if (dropZone && ev.dataTransfer && ev.dataTransfer.files && ev.dataTransfer.files.length > 0) {
      ev.preventDefault();
      return;
    }
    if (!this.dragId) return;
    const target = ev.target as Element | null;
    const info = this.resolveDropTarget(target, typeof ev.clientY === 'number' ? ev.clientY : 0);
    if (!info) return;
    ev.preventDefault();
    const dt = ev.dataTransfer;
    if (dt) {
      try {
        dt.dropEffect = 'move';
      } catch {
        // ignore
      }
    }
    const same =
      this.dragOver &&
      this.dragOver.type === info.type &&
      this.dragOver.id === info.id &&
      this.dragOver.position === info.position &&
      this.dragOver.groupId === info.groupId;
    this.dragOver = info;
    if (!same) this.applyDropHighlight(info);
  };

  private onRootDrop = (ev: DragEvent): void => {
    const target = ev.target as Element | null;
    const dropZone = target && typeof target.closest === 'function' ? target.closest('[data-role="attachments-drop"]') : null;
    if (dropZone) {
      const files = ev.dataTransfer?.files;
      if (files && files.length > 0) {
        ev.preventDefault();
        const tid = dropZone.getAttribute('data-task-id') ?? this.drawerId ?? '';
        if (tid) void this.handleAttachmentFiles(tid, Array.from(files) as File[], 'file');
        return;
      }
    }
    let dragId = this.dragId;
    if (!dragId) {
      const dt = ev.dataTransfer;
      const text = dt && typeof dt.getData === 'function' ? dt.getData('text/plain') : '';
      if (text && this.findTask(text)) dragId = text;
    }
    if (!dragId) {
      this.clearDropClasses();
      return;
    }
    const info = this.resolveDropTarget(target, typeof ev.clientY === 'number' ? ev.clientY : 0);
    ev.preventDefault();
    const id = dragId;
    this.dragId = null;
    this.dragOver = null;
    this.clearDropClasses();
    if (!info) return;
    void this.handleDrop(id, info);
  };

  private onRootDragEnd = (): void => {
    this.dragId = null;
    this.dragOver = null;
    this.clearDropClasses();
  };

  private onRootPaste = (ev: ClipboardEvent): void => {
    const target = ev.target as HTMLElement | null;
    const cd = ev.clipboardData;
    if (!cd) return;
    const files = cd.files && cd.files.length > 0 ? Array.from(cd.files) : [];
    if (files.length > 0 && this.drawerId && target && typeof target.closest === 'function'
      && target.closest('.pfc-drawer')) {
      ev.preventDefault();
      void this.handleAttachmentFiles(this.drawerId, files as File[], files.some((f) => String(f.type).startsWith('image/')) ? 'image' : 'file');
      return;
    }
    if (target && typeof target.matches === 'function' && target.matches('[data-role="add-input"]')) {
      if (!this.settings().shortSyntax.multilinePaste) return;
      const text = typeof cd.getData === 'function' ? cd.getData('text/plain') : '';
      const lines = text.split(/\r?\n/).map((l) => l.replace(/^\s*[-*+]\s+\[[ xX]\]\s*/, '').trim()).filter(Boolean);
      if (lines.length > 1) {
        ev.preventDefault();
        void this.submitMultilineAdd(lines);
      }
    }
  };

  private async submitMultilineAdd(lines: string[]): Promise<void> {
    if (this.addSubmitting) return;
    this.addSubmitting = true;
    const today = this.today();
    const settings = this.settings();
    const scope = this.filter.scope;
    let added = 0;
    try {
      for (const line of lines) {
        const parsed = this.parseAddText(line, today);
        if (!parsed.title) continue;
        let scheduled = parsed.scheduled ?? this.addChips.scheduled ?? null;
        const due = parsed.due ?? this.addChips.due ?? null;
        if ((scope === 'today' || scope === 'planned') && scheduled === null && due === null) scheduled = today;
        if ((parsed.repeat || parsed.repeatCfg || this.addChips.repeat) && scheduled === null && due === null) scheduled = today;
        const project = parsed.project ?? this.addChips.project ?? (scope === 'project' ? this.filter.project : settings.defaultProject);
        const res = await this.enqueue(() => this.services.taskStore.addTask({
          title: parsed.title,
          project,
          scheduled,
          due,
          tags: mergeTags(this.addChips.tags, parsed.tags),
          priority: parsed.priority ?? this.addChips.priority ?? null,
          scheduledTime: scheduled ? parsed.scheduledTime : null,
          dueTime: due ? parsed.dueTime : null,
          repeat: parsed.repeat ?? this.addChips.repeat ?? null,
          repeatCfg: parsed.repeatCfg ?? null,
          ...(parsed.timeEstimate !== null ? { timeEstimate: parsed.timeEstimate } : {}),
        }, { placement: settings.addToBottom ? { at: 'bottom' } : { at: 'top' } }));
        this.tasks = res.snapshot.tasks;
        await this.ensureTagEntities(mergeTags(this.addChips.tags, parsed.tags));
        added += 1;
      }
      this.addBarText = '';
      this.addChips = emptyChips();
      this.addHint = null;
      this.showUndoSnackbar(`已批量添加 ${added} 条任务`);
      this.focusAfterRender = '[data-role="add-input"]';
      this.render();
    } catch (err) {
      await this.handleError(err);
    } finally {
      this.addSubmitting = false;
    }
  }

  // ------------------------------------------------------------------ 事件

  private isActiveView(): boolean {
    const app = this.app as unknown as { workspace?: { activeLeaf?: unknown } } | undefined;
    const ws = app?.workspace;
    if (ws && 'activeLeaf' in ws) return ws.activeLeaf === this.leaf;
    return this.rootEl?.isConnected === true;
  }

  private handleEscape(): boolean {
    if (this.folderDialog) {
      this.folderDialog = null;
      this.render();
      return true;
    }
    if (this.drawerTagPicker) {
      this.drawerTagPicker = null;
      this.render();
      return true;
    }
    if (this.iconPicker) {
      this.iconPicker = null;
      this.render();
      return true;
    }
    if (this.notesFullscreen) {
      this.notesFullscreen = null;
      this.render();
      return true;
    }
    if (this.timeDialog) {
      this.timeDialog = null;
      this.render();
      return true;
    }
    if (this.deadlineDialog) {
      this.deadlineDialog = null;
      this.render();
      return true;
    }
    if (this.reminderCenterOpen) {
      this.reminderCenterOpen = false;
      this.render();
      return true;
    }
    if (this.worklogDialog) {
      this.worklogDialog = null;
      this.render();
      return true;
    }
    if (this.repeatDialog) {
      this.repeatDialog = null;
      this.render();
      return true;
    }
    if (this.boardEditor) {
      this.boardEditor = null;
      this.render();
      return true;
    }
    if (this.tagDialog) {
      this.tagDialog = null;
      this.render();
      return true;
    }
    if (this.boardDeleteConfirmId) {
      this.boardDeleteConfirmId = null;
      this.render();
      return true;
    }
    if (this.boardMenu) {
      this.boardMenu = null;
      this.render();
      return true;
    }
    if (this.contextMenu) {
      this.contextMenu = null;
      this.render();
      return true;
    }
    if (this.finishDayOpen) {
      this.finishDayOpen = false;
      this.render();
      return true;
    }
    if (this.focusOpen) {
      this.focusOpen = false;
      this.render();
      return true;
    }
    if (this.projectCelebration) {
      this.projectCelebration = null;
      this.render();
      return true;
    }
    if (this.projectCompletePrompt) {
      this.projectCompletePrompt = null;
      this.render();
      return true;
    }
    if (this.recentlyDeletedOpen) {
      this.recentlyDeletedOpen = false;
      this.trashConfirmEmpty = false;
      this.render();
      return true;
    }
    if (this.projectCreateDialog) {
      this.projectCreateDialog = null;
      this.render();
      return true;
    }
    if (this.entityDialog) {
      this.entityDialog = null;
      this.entityDialogTarget = null;
      this.iconPicker = null;
      this.entityIconDrafts = {};
      this.render();
      return true;
    }
    if (this.sectionDialogOpen) {
      this.sectionDialogOpen = false;
      this.render();
      return true;
    }
    if (this.viewPanelOpen) {
      this.viewPanelOpen = false;
      this.render();
      return true;
    }
    if (this.searchOpen || this.searchQuery !== '') {
      this.searchOpen = false;
      this.searchQuery = '';
      this.render();
      return true;
    }
        if (this.confirmDelete) {
      this.confirmDelete = null;
      this.render();
      return true;
    }
    if (this.editingId) {
      this.cancelInlineEdit();
      return true;
    }
    if (this.addPanel) {
      this.addPanel = null;
      this.focusAfterRender = '[data-role="add-input"]';
      this.render();
      return true;
    }
    if (this.subtaskInputFor) {
      this.subtaskInputFor = null;
      this.render();
      return true;
    }
    if (this.drawerId) {
      this.closeDrawer();
      return true;
    }
    if (this.addBarOpen) {
      this.closeAddBar();
      return true;
    }
    return false;
  }

  private onRootClick = (ev: MouseEvent): void => {
    const target = ev.target as Element | null;
    if (!target || typeof target.closest !== 'function') return;
    // 日程时间块的缩放手柄只用于拖拽调时长，不触发行点击/打开详情
    if (target.closest('[data-schedule-resize]')) return;

    const subEl = target.closest('[data-ctx-submenu]') as HTMLElement | null;
    if (subEl && this.rootEl?.contains(subEl)) {
      ev.preventDefault();
      ev.stopPropagation();
      const key = subEl.dataset.ctxSubmenu ?? '';
      this.contextSubmenu = this.contextSubmenu === key ? null : key;
      this.render();
      return;
    }
    const ctxEl = target.closest('[data-ctx-action]') as HTMLElement | null;
    if (ctxEl && this.rootEl?.contains(ctxEl)) {
      ev.preventDefault();
      ev.stopPropagation();
      void this.handleContextAction(ctxEl);
      return;
    }

    const actionEl = target.closest('[data-action]') as HTMLElement | null;
    if (actionEl && this.rootEl?.contains(actionEl)) {
      const action = actionEl.dataset.action ?? '';
      if (action === 'select-board') {
        this.enterTasksModule();
        const id = actionEl.dataset.boardId ?? '';
        this.filter = { scope: 'board', project: null, tag: null };
        this.activeBoardId = id;
        this.mobileSidebarOpen = false;
        this.viewPanelOpen = false;
        this.contextMenu = null;
        this.boardMenu = null;
        this.addBoardPanelId = null;
        this.cancelTitleClickTimer();
        this.render();
        return;
      }
      if (action === 'open-create-board') {
        this.enterTasksModule();
        this.openCreateBoardEditor();
        return;
      }
      if (action === 'open-board-menu') {
        ev.preventDefault();
        ev.stopPropagation();
        this.openBoardMenuFor(actionEl, actionEl.dataset.boardId ?? '');
        return;
      }
      if (action === 'edit-active-board') {
        const board = this.activeBoard();
        if (board) this.openEditBoardEditor(board);
        return;
      }
      if (action === 'edit-board-panel') {
        const board = this.activeBoard();
        if (board) this.openEditBoardEditor(board, actionEl.dataset.panelId);
        return;
      }
      if (action === 'edit-board-from-menu') {
        const board = this.boardCfgs().find((b) => b.id === actionEl.dataset.boardId);
        this.boardMenu = null;
        if (board) this.openEditBoardEditor(board);
        return;
      }
      if (action === 'duplicate-board') {
        const board = this.boardCfgs().find((b) => b.id === actionEl.dataset.boardId);
        if (board) {
          const copy = duplicateBoardCfg(board);
          this.boardMenu = null;
          void (async () => {
            try {
              await this.services.preferences.updateSettings({ boardCfgs: [...this.boardCfgs(), copy] });
              this.activeBoardId = copy.id;
              this.filter = { scope: 'board', project: null, tag: null };
              this.showSnackbar(`已复制视图「${copy.title}」`);
              this.render();
            } catch (err) {
              this.showError(`复制视图失败：${this.errorMessage(err)}`);
            }
          })();
        }
        return;
      }
      if (action === 'delete-board') {
        this.boardMenu = null;
        this.boardDeleteConfirmId = actionEl.dataset.boardId ?? '';
        this.render();
        return;
      }
      if (action === 'cancel-board-delete') {
        this.boardDeleteConfirmId = null;
        this.render();
        return;
      }
      if (action === 'confirm-board-delete') {
        const id = this.boardDeleteConfirmId;
        if (id) void this.deleteBoardById(id);
        return;
      }
      if (action === 'toggle-board-layout') {
        const board = this.activeBoard();
        if (board) {
          const next: BoardLayout = getBoardLayout(board) === 'board' ? 'list' : 'board';
          void this.setActiveBoardLayout(board, next);
        }
        return;
      }
      if (action === 'board-panel-add') {
        const panelId = actionEl.dataset.panelId ?? '';
        this.addBoardPanelId = panelId || null;
        this.openAddBar();
        return;
      }
      if (action === 'create-missing-board-tags') {
        void this.createMissingBoardTags(actionEl.dataset.tags ?? '');
        return;
      }
      if (action === 'close-board-editor') {
        this.boardEditor = null;
        this.render();
        return;
      }
      if (action === 'save-board-editor') {
        void this.saveBoardEditor();
        return;
      }
      if (action === 'board-editor-delete') {
        const ed = this.boardEditor;
        if (!ed || ed.isNew || !ed.originalId) return;
        if (!ed.confirmDelete) {
          ed.confirmDelete = true;
          this.render();
        } else {
          void this.deleteBoardById(ed.originalId);
        }
        return;
      }
      if (action === 'board-editor-layout') {
        const ed = this.boardEditor;
        const val = actionEl.dataset.value;
        if (ed && (val === 'list' || val === 'board')) {
          ed.draft = setBoardLayout(ed.draft, val);
          if (val === 'board' && ed.draft.cols < 2) ed.draft.cols = 2;
          ed.error = null;
          this.render();
        }
        return;
      }
      if (action === 'board-editor-cols') {
        const ed = this.boardEditor;
        const n = Number(actionEl.dataset.value);
        if (ed && getBoardLayout(ed.draft) === 'board' && n >= 2 && n <= 6) {
          ed.draft.cols = Math.round(n);
          this.render();
        }
        return;
      }
      if (action === 'board-editor-add-panel') {
        const ed = this.boardEditor;
        if (!ed) return;
        const isBoard = getBoardLayout(ed.draft) === 'board';
        const n = ed.draft.panels.length + 1;
        const panel = newPanelCfg(isBoard ? `列 ${n}` : `分区 ${n}`);
        ed.draft.panels.push(panel);
        ed.openPanelIds.add(panel.id);
        ed.error = null;
        this.render();
        return;
      }
      if (action === 'board-editor-panel-up' || action === 'board-editor-panel-down') {
        const ed = this.boardEditor;
        const panelId = actionEl.dataset.panelId ?? '';
        if (!ed) return;
        const idx = ed.draft.panels.findIndex((p) => p.id === panelId);
        const dir = action === 'board-editor-panel-up' ? -1 : 1;
        const target = idx + dir;
        if (idx >= 0 && target >= 0 && target < ed.draft.panels.length) {
          const tmp = ed.draft.panels[idx];
          ed.draft.panels[idx] = ed.draft.panels[target];
          ed.draft.panels[target] = tmp;
          this.render();
        }
        return;
      }
      if (action === 'board-editor-panel-duplicate') {
        const ed = this.boardEditor;
        const panelId = actionEl.dataset.panelId ?? '';
        if (!ed) return;
        const idx = ed.draft.panels.findIndex((p) => p.id === panelId);
        if (idx >= 0) {
          const src = ed.draft.panels[idx];
          const copy: BoardPanelCfg = {
            ...src,
            id: newPanelCfg(src.title).id,
            title: `${src.title} 副本`,
            taskIds: [],
            includedTagIds: [...src.includedTagIds],
            excludedTagIds: [...src.excludedTagIds],
            projectIds: [...src.projectIds],
          };
          ed.draft.panels.splice(idx + 1, 0, copy);
          this.render();
        }
        return;
      }
      if (action === 'board-editor-panel-remove') {
        const ed = this.boardEditor;
        const panelId = actionEl.dataset.panelId ?? '';
        if (!ed) return;
        ed.draft.panels = ed.draft.panels.filter((p) => p.id !== panelId);
        this.render();
        return;
      }
      if (action === 'board-editor-toggle-add-rule') {
      if (!this.boardEditor) return;
      const panelId = actionEl.dataset.panelId ?? '';
      this.boardEditor.addRulePanelId = this.boardEditor.addRulePanelId === panelId ? null : panelId;
      this.render();
      return;
    }
    if (action === 'board-editor-add-rule') {
      const panelId = actionEl.dataset.panelId ?? '';
      const rule = actionEl.dataset.rule as BoardRuleId;
      if (this.boardEditor) this.boardEditor.addRulePanelId = null;
      if (rule && BOARD_RULE_LABELS[rule]) {
        this.mutateBoardEditorPanel(panelId, (panel) => addRuleToPanel(panel, rule));
      } else {
        this.render();
      }
      return;
    }
    if (action === 'board-editor-toggle-sort-dir') {
      const panelId = actionEl.dataset.panelId ?? '';
      this.mutateBoardEditorPanel(panelId, (panel) => ({
        ...panel,
        sortDir: panel.sortDir === 'desc' ? 'asc' : 'desc',
      }));
      return;
    }
    if (action === 'board-editor-remove-rule') {
        const panelId = actionEl.dataset.panelId ?? '';
        const rule = actionEl.dataset.rule as BoardRuleId;
        if (rule) this.mutateBoardEditorPanel(panelId, (panel) => removeRuleFromPanel(panel, rule));
        return;
      }
      if (action === 'board-editor-add-rule-tag') {
        const panelId = actionEl.dataset.panelId ?? '';
        const rule = actionEl.dataset.rule === 'excludedTags' ? 'excludedTags' : 'includedTags';
        const row = actionEl.closest('.pfc-rule-row');
        const input = row?.querySelector<HTMLInputElement>('[data-board-rule-tag-input]');
        void this.addBoardRuleTag(panelId, rule, input?.value ?? '');
        return;
      }
      if (action === 'board-editor-remove-rule-tag') {
        const panelId = actionEl.dataset.panelId ?? '';
        const rule = actionEl.dataset.rule === 'excludedTags' ? 'excludedTags' : 'includedTags';
        const tag = actionEl.dataset.tag ?? '';
        this.mutateBoardEditorPanel(panelId, (panel) =>
          rule === 'includedTags'
            ? { ...panel, includedTagIds: panel.includedTagIds.filter((t) => t !== tag) }
            : { ...panel, excludedTagIds: panel.excludedTagIds.filter((t) => t !== tag) },
        );
        return;
      }
      if (action === 'open-create-tag') {
        this.openTagDialog();
        return;
      }
      if (action === 'close-tag-dialog') {
        this.tagDialog = null;
        this.render();
        return;
      }
      if (action === 'tag-dialog-color') {
        const color = actionEl.dataset.color as EntityColor;
        if (this.tagDialog && ENTITY_COLORS.includes(color)) {
          this.tagDialog.color = color;
          this.render();
        }
        return;
      }
      if (action === 'tag-dialog-category') {
        const category = normalizeTagCategory(actionEl.dataset.category);
        if (this.tagDialog && category) {
          this.tagDialog.category = category;
          this.render();
        }
        return;
      }
      if (action === 'save-tag-dialog') {
        void this.saveTagDialog();
        return;
      }
      if (action === 'toggle-tags-panel') {
        ev.preventDefault();
        ev.stopPropagation();
        const menu = actionEl.closest('[data-role="context-menu"]');
        const panel = menu?.querySelector('[data-role="ctx-tags-panel"]');
        if (menu && panel) {
          const isCollapsed = panel.classList.toggle('is-collapsed');
          for (const btn of Array.from(menu.querySelectorAll('[data-ctx-action="toggle-tags-panel"]'))) {
            btn.setAttribute('aria-expanded', isCollapsed ? 'false' : 'true');
          }
          if (!isCollapsed && actionEl.dataset.openAdd === 'true') {
            (panel.querySelector('[data-ctx-new-tag]') as HTMLInputElement | null)?.focus();
          }
        }
        return;
      }
      if (action === 'drawer-remove-tag') {
        void this.removeDrawerTag(actionEl.dataset.tag ?? '');
        return;
      }
      if (action === 'pick-estimate') {
        this.pickEstimate(actionEl.dataset.value ?? '');
        return;
      }
      if (action === 'pick-repeat') {
        this.pickRepeat(actionEl.dataset.value ?? '');
        return;
      }
      if (action === 'remove-parse-token') {
        const raw = actionEl.dataset.raw ?? '';
        if (raw) {
          this.addBarText = this.addBarText.replace(raw, ' ').replace(/\s{2,}/g, ' ').trim();
          this.focusAfterRender = '[data-role="add-input"]';
          this.render();
        }
        return;
      }
      if (action === 'apply-add-suggestion') {
        const token = actionEl.dataset.token ?? '';
        const parts = this.addBarText.split(/\s+/);
        if (parts.length > 0) parts[parts.length - 1] = token;
        this.addBarText = parts.join(' ').trim() + ' ';
        this.focusAfterRender = '[data-role="add-input"]';
        this.render();
        return;
      }
      if (action === 'open-time-dialog') {
        this.openTimeDialog(actionEl.dataset.taskId ?? this.drawerId ?? '');
        return;
      }
      if (action === 'close-time-dialog') {
        this.timeDialog = null;
        this.render();
        return;
      }
      if (action === 'time-dialog-preset') {
        const field = actionEl.dataset.field === 'spent' ? 'spent' : 'estimate';
        const minutes = Number(actionEl.dataset.minutes ?? '0');
        if (this.timeDialog && Number.isFinite(minutes)) {
          if (field === 'spent') this.timeDialog.spent = minutes;
          else this.timeDialog.estimate = minutes;
          const range = this.rootEl?.querySelector(`[data-role="time-dialog"] [data-dialog-field="${field}"]`) as HTMLInputElement | null;
          if (range) range.value = String(minutes);
          const disp = this.rootEl?.querySelector(`[data-role="time-dialog-${field}-value"]`) as HTMLElement | null;
          if (disp) disp.textContent = formatMinutes(minutes);
        }
        return;
      }
      if (action === 'time-dialog-add-entry') {
        if (!this.timeDialog) return;
        const est = Number(this.readDialogInput('estimate', 'time-dialog'));
        const spent = Number(this.readDialogInput('spent', 'time-dialog'));
        if (Number.isFinite(est)) this.timeDialog.estimate = Math.max(0, Math.min(1440, Math.round(est)));
        if (Number.isFinite(spent)) this.timeDialog.spent = Math.max(0, Math.min(1440, Math.round(spent)));
        const date = this.readDialogInput('extraDate', 'time-dialog');
        const minutes = Number(this.readDialogInput('extraMinutes', 'time-dialog'));
        if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
          this.timeDialog.error = '请选择有效日期。';
        } else if (!Number.isFinite(minutes) || minutes <= 0) {
          this.timeDialog.error = '请输入大于 0 的分钟数。';
        } else {
          this.timeDialog.error = null;
          // 一天多段：手动补充也追加独立条目，不合并已有同日记录
          this.timeDialog.entries.push({ date, minutes: Math.round(minutes * 100) / 100, at: new Date().toISOString() });
        }
        this.render();
        return;
      }
      if (action === 'time-dialog-remove-entry') {
        if (!this.timeDialog) return;
        const est = Number(this.readDialogInput('estimate', 'time-dialog'));
        const spent = Number(this.readDialogInput('spent', 'time-dialog'));
        if (Number.isFinite(est)) this.timeDialog.estimate = Math.max(0, Math.min(1440, Math.round(est)));
        if (Number.isFinite(spent)) this.timeDialog.spent = Math.max(0, Math.min(1440, Math.round(spent)));
        const idx = Number(actionEl.dataset.entryIndex ?? '');
        if (Number.isInteger(idx) && idx >= 0 && idx < this.timeDialog.entries.length) {
          this.timeDialog.entries.splice(idx, 1);
        }
        this.render();
        return;
      }
      if (action === 'save-time-dialog') {
        this.saveTimeDialog();
        return;
      }
      if (action === 'open-deadline-dialog') {
        const target = actionEl.dataset.target === 'scheduled' ? 'scheduled' : 'due';
        this.openDeadlineDialog(actionEl.dataset.taskId ?? this.drawerId ?? '', target);
        return;
      }
      if (action === 'close-deadline-dialog') {
        this.deadlineDialog = null;
        this.render();
        return;
      }
      if (action === 'deadline-quick') {
        const dlg = this.deadlineDialog;
        if (!dlg) return;
        dlg.date = this.readDialogInput('date', 'deadline-dialog');
        dlg.time = this.readDialogInput('time', 'deadline-dialog');
        dlg.remindPreset = this.readDialogInput('remindPreset', 'deadline-dialog');
        const v = actionEl.dataset.value ?? '';
        const today = this.today();
        if (v === 'today') dlg.date = today;
        else if (v === 'tomorrow') dlg.date = addDays(today, 1);
        else if (v === 'next-week') {
          const wd = new Date(`${today}T00:00:00`).getDay();
          const delta = ((8 - wd) % 7) || 7;
          dlg.date = addDays(today, delta);
        } else if (v === 'clear') {
          dlg.date = '';
          dlg.time = '';
          dlg.remindPreset = '';
        }
        this.render();
        return;
      }
      if (action === 'deadline-remove') {
        this.saveDeadlineDialog(true);
        return;
      }
      if (action === 'save-deadline-dialog') {
        this.saveDeadlineDialog(false);
        return;
      }
      if (action === 'open-reminders') {
        this.reminderCenterOpen = true;
        this.render();
        return;
      }
      if (action === 'close-reminders') {
        this.reminderCenterOpen = false;
        this.render();
        return;
      }
      if (action === 'reminder-center-done') {
        void this.toggleDone(actionEl.dataset.taskId ?? '');
        return;
      }
      if (action === 'reminder-center-snooze') {
        const mins = Number(actionEl.dataset.minutes ?? '10');
        void this.snoozeTask(actionEl.dataset.taskId ?? '', Number.isFinite(mins) ? mins : 10);
        return;
      }
      if (action === 'reminder-center-clear') {
        const rid = actionEl.dataset.taskId ?? '';
        void this.runUndoable('已清除提醒', () => this.services.taskStore.updateTask(rid, { remindAt: null }));
        return;
      }
      if (action === 'reminder-center-snooze-all') {
        const mins = Number(actionEl.dataset.minutes ?? '10');
        const ids = this.tasks.filter((t) => !t.done && t.remindAt).map((t) => t.pfcId);
        void this.snoozeMany(ids, Number.isFinite(mins) ? mins : 10);
        return;
      }
      if (action === 'reminder-center-clear-all') {
        const ids = this.tasks.filter((t) => !t.done && t.remindAt).map((t) => t.pfcId);
        void this.clearManyReminders(ids);
        return;
      }
      if (action === 'open-notes-fullscreen') {
        const tid = actionEl.dataset.taskId ?? this.drawerId ?? '';
        const task = this.findTask(tid);
        if (!task) return;
        this.notesFullscreen = { taskId: tid, draft: taskNotes(task), mode: 'edit', error: null };
        this.render();
        return;
      }
      if (action === 'close-notes-fullscreen') {
        this.notesFullscreen = null;
        this.render();
        return;
      }
      if (action === 'notes-fs-mode') {
        if (!this.notesFullscreen) return;
        this.readNotesFsDraft();
        const mode = actionEl.dataset.mode;
        if (mode === 'edit' || mode === 'split' || mode === 'preview') this.notesFullscreen.mode = mode;
        this.render();
        return;
      }
      if (action === 'notes-fs-insert') {
        this.insertNotesFsMarkdown(actionEl.dataset.md ?? '', actionEl.dataset.mdKind ?? 'insert');
        return;
      }
      if (action === 'save-notes-fullscreen') {
        this.saveNotesFullscreen();
        return;
      }
      if (action === 'open-worklog-dialog') {
        const today = this.today();
        this.worklogDialog = { range: 'all', from: addDays(today, -6), to: today, exportStatus: null };
        this.render();
        return;
      }
      if (action === 'close-worklog-dialog') {
        this.worklogDialog = null;
        this.render();
        return;
      }
      if (action === 'worklog-range') {
        if (!this.worklogDialog) return;
        const r = actionEl.dataset.range;
        if (r === 'today' || r === 'week' || r === 'all' || r === 'custom') {
          if (r === 'custom' && !this.worklogDialog.from) {
            this.worklogDialog.from = addDays(this.today(), -6);
            this.worklogDialog.to = this.today();
          }
          this.worklogDialog.range = r;
          this.worklogDialog.exportStatus = null;
          this.render();
        }
        return;
      }
      if (action === 'worklog-apply-custom') {
        if (!this.worklogDialog) return;
        const fromIn = this.rootEl?.querySelector('[data-role="worklog-from"]') as HTMLInputElement | null;
        const toIn = this.rootEl?.querySelector('[data-role="worklog-to"]') as HTMLInputElement | null;
        this.worklogDialog.range = 'custom';
        this.worklogDialog.from = fromIn?.value ?? '';
        this.worklogDialog.to = toIn?.value ?? '';
        this.worklogDialog.exportStatus = null;
        this.render();
        return;
      }
      if (action === 'worklog-export-csv') {
        this.exportWorklogCsv();
        return;
      }
      if (action === 'open-task-markdown-file') {
        const tid = actionEl.dataset.taskId ?? this.drawerId ?? '';
        if (!tid) return;
        Promise.resolve(this.services.openTaskItemFile?.(tid)).catch((err) => {
          this.showError(`打开任务 Markdown 文件失败：${this.errorMessage(err)}`);
        });
        return;
      }
      if (action === 'open-repeat-dialog') {
        const tid = actionEl.dataset.taskId ?? this.drawerId ?? '';
        const task = this.findTask(tid);
        if (!task) return;
        this.repeatDialog = {
          taskId: tid,
          draft: { ...(resolveRepeatCfg(task) ?? DEFAULT_REPEAT_CFG) },
          error: null,
        };
        this.render();
        return;
      }
      if (action === 'close-repeat-dialog') {
        this.repeatDialog = null;
        this.render();
        return;
      }
      if (action === 'repeat-quick') {
        if (!this.repeatDialog) return;
        const q = actionEl.dataset.value as RepeatCfg['quickSetting'];
        const presets: Record<string, Partial<RepeatCfg>> = {
          daily: { quickSetting: 'daily', repeatCycle: 'day', repeatEvery: 1, weekdays: [] },
          weekdays: { quickSetting: 'weekdays', repeatCycle: 'week', repeatEvery: 1, weekdays: [1, 2, 3, 4, 5] },
          weekly: { quickSetting: 'weekly', repeatCycle: 'week', repeatEvery: 1, weekdays: [] },
          monthly: { quickSetting: 'monthly', repeatCycle: 'month', repeatEvery: 1, monthlyWeekOfMonth: null, monthlyWeekday: null },
          yearly: { quickSetting: 'yearly', repeatCycle: 'year', repeatEvery: 1 },
          lunarYearly: { quickSetting: 'lunarYearly', repeatCycle: 'lunarYear', repeatEvery: 1 },
          custom: { quickSetting: 'custom' },
        };
        if (presets[q]) {
          this.repeatDialog.draft = { ...this.repeatDialog.draft, ...presets[q] };
          this.render();
        }
        return;
      }
      if (action === 'repeat-toggle-weekday') {
        if (!this.repeatDialog) return;
        const day = Number(actionEl.dataset.day);
        if (!Number.isInteger(day) || day < 0 || day > 6) return;
        const cur = this.repeatDialog.draft.weekdays;
        this.repeatDialog.draft.weekdays = cur.includes(day) ? cur.filter((d) => d !== day) : [...cur, day].sort();
        if (this.repeatDialog.draft.quickSetting === 'weekdays' && this.repeatDialog.draft.weekdays.length !== 5) {
          this.repeatDialog.draft.quickSetting = 'custom';
        }
        this.render();
        return;
      }
      if (action === 'repeat-clear') {
        const tid = this.repeatDialog?.taskId;
        this.repeatDialog = null;
        if (tid) {
          void this.runUndoable('已清除重复设置', () =>
            this.services.taskStore.updateTask(tid, { repeat: null, repeatCfg: null }),
          );
        }
        return;
      }
      if (action === 'save-repeat-dialog') {
        void this.saveRepeatDialog();
        return;
      }
      if (action === 'note-md-insert') {
        void this.insertNoteMarkdown(actionEl.dataset.md ?? '', actionEl.dataset.mdKind ?? 'insert');
        return;
      }
      if (action === 'toggle-notes-preview') {
        this.notesPreviewMode = !this.notesPreviewMode;
        this.render();
        return;
      }
      if (action === 'attachment-pick-file' || action === 'attachment-pick-image') {
        const kind = action === 'attachment-pick-image' ? 'image' : 'file';
        const input = this.rootEl?.querySelector('[data-role="attachment-file-input"]') as HTMLInputElement | null;
        if (input) {
          input.dataset.kind = kind;
          if (kind === 'image') input.accept = 'image/*';
          else input.accept = '*/*';
          input.click();
        }
        return;
      }
      if (action === 'remove-attachment') {
        const tid = this.drawerId;
        const attId = actionEl.dataset.attachmentId ?? '';
        if (tid && attId) void this.removeAttachment(tid, attId);
        return;
      }
      if (action === 'add-attachment-link') {
        const tid = actionEl.dataset.taskId ?? this.drawerId ?? '';
        const input = this.rootEl?.querySelector('[data-drawer-attachment-url]') as HTMLInputElement | null;
        if (tid && input) void this.addAttachmentLink(tid, input.value);
        return;
      }
      if (action === 'focus-set-mode') {
        const mode = actionEl.dataset.mode;
        if (mode === 'flowtime' || mode === 'pomodoro' || mode === 'countdown') void this.setFocusMode(mode);
        return;
      }
      if (action === 'focus-take-break') {
        void this.focusTakeBreak();
        return;
      }
      if (action === 'focus-skip-break') {
        void this.focusSkipBreak();
        return;
      }
      if (action === 'idle-continue') {
        this.idlePrompt = null;
        this.lastActivityAt = Date.now();
        this.render();
        return;
      }
      if (action === 'idle-stop') {
        const idleMs = this.idlePrompt?.idleMs ?? 0;
        this.idlePrompt = null;
        this.lastActivityAt = Date.now();
        void this.pauseTimer(idleMs);
        return;
      }
      if (action === 'idle-discard') {
        const idleMs = this.idlePrompt?.idleMs ?? 0;
        this.idlePrompt = null;
        this.lastActivityAt = Date.now();
        const info = this.runningTimerInfo();
        if (info && idleMs > 0) {
          const shifted = new Date(Math.min(Date.now(), info.startedAt + idleMs)).toISOString();
          void (async () => {
            await this.services.preferences.updateSettings({ timerStartedAt: shifted });
            this.render();
          })();
        } else {
          this.render();
        }
        return;
      }
      if (action === 'reminder-preview-dismiss') {
        this.reminderPreviewDismissed.add(actionEl.dataset.taskId ?? '');
        this.render();
        return;
      }
      if (action === 'finish-day-tab') {
        const tab = actionEl.dataset.tab;
        if (tab === 'review' || tab === 'eval' || tab === 'tomorrow') {
          const activeNote = this.rootEl?.querySelector('[data-finish-note]') as HTMLTextAreaElement | null;
          if (activeNote && this.finishDayTab === 'review') {
            this.finishDayNoteDraft = activeNote.value;
            this.finishDayNoteDirty = true;
          }
          this.finishDayTab = tab;
          this.render();
        }
        return;
      }
      if (action === 'finish-day-impact') {
        const value = Number(actionEl.dataset.value);
        if (Number.isFinite(value) && value >= 1 && value <= 5) {
          void this.saveDailyEvaluation({ impact: Math.round(value) }).then(() => this.render());
        }
        return;
      }
      if (action === 'finish-day-energy') {
        const value = Number(actionEl.dataset.value);
        if (Number.isFinite(value) && value >= 1 && value <= 3) {
          void this.saveDailyEvaluation({ energy: Math.round(value) }).then(() => this.render());
        }
        return;
      }
      if (action === 'finish-day-move-leftovers') {
        void this.finishMoveLeftoversToTomorrow();
        return;
      }
      if (action === 'finish-tomorrow-add') {
        const input = actionEl
          .closest('[data-role="finish-day-dialog"]')
          ?.querySelector<HTMLInputElement>('[data-role="finish-tomorrow-input"]');
        void this.addTomorrowTask(input?.value ?? '');
        return;
      }
      if (action.startsWith('ctx-')) {
        void this.handleContextAction(actionEl);
        return;
      }
      if (action.startsWith('entity-')) {
        void this.handleEntityAction(actionEl);
        return;
      }
      if (action.startsWith('section-')) {
        if (action === 'section-add' || action === 'section-rename' || action === 'section-delete') {
          void this.handleSectionAction(actionEl);
          return;
        }
      }
      if (action.startsWith('bulk-')) {
        void this.runBulk(action, actionEl.dataset.value);
        return;
      }
      if (action === 'toggle-filter-tag') {
        void this.toggleFilterTag(actionEl.dataset.tag ?? '');
        return;
      }
      if (action === 'set-tag-filter-mode') {
        const mode = actionEl.dataset.mode === 'and' ? 'and' : 'or';
        void this.setTagFilterMode(mode);
        return;
      }
      if (action === 'open-focus') {
        void this.openFocusMode();
        return;
      }
      if (action === 'toggle-timer-selected') {
        void this.toggleTimerSelected();
        return;
      }
      if (action === 'toggle-timer') {
        void this.toggleTimer(actionEl.dataset.taskId ?? null);
        return;
      }
      if (action === 'drawer-open-task') {
        this.openDrawer(actionEl.dataset.taskId ?? '');
        return;
      }
      if (action === 'row-add-subtask') {
        const rid = actionEl.dataset.taskId ?? '';
        if (rid) {
          this.selectedId = rid;
          this.selectedIds = new Set([rid]);
          this.startSubtaskInputForSelected();
        }
        return;
      }
      if (action === 'toggle-detail') {
        const did = actionEl.dataset.taskId ?? '';
        if (!did) return;
        if (this.drawerId === did) this.closeDrawer();
        else this.openDrawer(did);
        return;
      }
      if (action === 'attachment-placeholder') {
        this.showSnackbar('附件功能尚未开发：当前本地 Todo 不保存附件文件');
        this.render();
        return;
      }
      if (action === 'drawer-quick-date') {
        void this.handleDrawerQuickDate(
          actionEl.dataset.target === 'due' ? 'due' : 'scheduled',
          actionEl.dataset.value ?? '',
        );
        return;
      }
      if (action === 'open-finish-day') {
        this.openFinishDay();
        return;
      }
      if (action === 'open-finish-project') {
        const name = actionEl.dataset.project ?? this.filter.project ?? '';
        if (name) void this.beginProjectCompletion(name);
        return;
      }
      if (action === 'close-finish-day') {
        this.finishDayOpen = false;
        this.render();
        return;
      }
      if (action === 'confirm-finish-day') {
        void this.confirmFinishDay();
        return;
      }
      if (action === 'focus-toggle-timer') {
        void this.focusToggleTimer();
        return;
      }
      if (action === 'focus-complete') {
        void this.focusComplete();
        return;
      }
      if (action === 'focus-switch-task') {
        void this.startNextFocusTask();
        return;
      }
      if (action === 'focus-adjust-time') {
        const mins = Number(actionEl.getAttribute('data-delta') ?? '0');
        void this.adjustFocusTime(mins * 60_000);
        return;
      }
      if (action === 'close-focus') {
        this.focusOpen = false;
        this.render();
        return;
      }
      if (action === 'planner-add') {
        const date = actionEl.dataset.date ?? '';
        if (date) {
          this.addPresetScheduled = date;
          this.addPresetScheduledTime = null;
          this.openAddBar();
        }
        return;
      }
      if (action.startsWith('schedule-')) {
        this.handleScheduleAction(actionEl);
        return;
      }
      if (action === 'global-undo') {
        void this.performUndo();
        return;
      }
      if (action === 'toggle-search') {
        this.enterTasksModule();
        if (this.searchOpen) {
          this.searchOpen = false;
          this.searchQuery = '';
        } else {
          this.searchOpen = true;
          this.focusAfterRender = '[data-role="search-input"]';
        }
        this.render();
        return;
      }
      if (action === 'open-search') {
        this.enterTasksModule();
        this.searchOpen = true;
        this.focusAfterRender = '[data-role="search-input"]';
        this.render();
        return;
      }
      if (action === 'close-search') {
        this.searchOpen = false;
        this.searchQuery = '';
        this.render();
        return;
      }
      if (action === 'clear-search') {
        this.searchQuery = '';
        this.focusAfterRender = '[data-role="search-input"]';
        this.render();
        return;
      }
      if (action === 'toggle-view-panel') {
        this.viewPanelOpen = !this.viewPanelOpen;
        this.render();
        return;
      }
      if (action === 'open-agent-panel') {
        if (this.mainModule !== 'timeline') this.showModule('timeline');
        this.timelinePanel?.openAgentModal();
        return;
      }
      if (action === 'reset-view-prefs') {
        void this.resetViewPrefs();
        return;
      }
      if (action === 'open-section-dialog') {
        this.viewPanelOpen = false;
        this.sectionDialogOpen = true;
        this.render();
        return;
      }
      if (action === 'close-section-dialog') {
        this.sectionDialogOpen = false;
        this.render();
        return;
      }
      if (action === 'open-recently-deleted') {
        this.trashConfirmEmpty = false;
        this.recentlyDeletedOpen = true;
        this.render();
        return;
      }
      if (action === 'close-recently-deleted') {
        this.recentlyDeletedOpen = false;
        this.trashConfirmEmpty = false;
        this.render();
        return;
      }
      if (action === 'restore-recent') {
        const entryId = actionEl.dataset.entryId ?? '';
        void this.restoreRecentEntry(entryId);
        return;
      }
      if (action === 'empty-recent') {
        this.trashConfirmEmpty = true;
        this.render();
        return;
      }
      if (action === 'empty-recent-confirm') {
        void this.emptyTrash();
        return;
      }
      if (action === 'close-project-prompt') {
        this.projectCompletePrompt = null;
        this.render();
        return;
      }
      if (action === 'project-complete-mark-done' || action === 'project-complete-move-inbox') {
        const prompt = this.projectCompletePrompt;
        if (!prompt) return;
        void this.completeProject(prompt.name, action === 'project-complete-mark-done' ? 'mark' : 'inbox');
        return;
      }
      if (action === 'close-project-celebration') {
        void this.closeProjectCelebration();
        return;
      }
      if (action === 'project-review-goal' || action === 'project-review-satisfaction') {
        const celebration = this.projectCelebration;
        const value = Math.round(Number(actionEl.dataset.value ?? ''));
        if (!celebration || !Number.isFinite(value) || value < 1 || value > 5) return;
        const patch =
          action === 'project-review-goal' ? { reviewGoal: value } : { reviewSatisfaction: value };
        void this.saveProjectReview(celebration.name, patch);
        return;
      }
      if (action === 'reopen-project') {
        void this.reopenProject(actionEl.dataset.project ?? '');
        return;
      }
      if (action === 'open-entity-dialog') {
        this.entityDialog = actionEl.dataset.kind === 'tag' ? 'tag' : 'project';
        this.entityDialogTarget = null;
        this.mobileSidebarOpen = false;
        this.render();
        return;
      }
      if (action === 'open-edit-entity') {
        this.entityDialog = actionEl.dataset.kind === 'tag' ? 'tag' : 'project';
        this.entityDialogTarget = actionEl.dataset.name ?? '';
        this.mobileSidebarOpen = false;
        this.render();
        return;
      }
      if (action === 'open-create-project') {
        this.entityDialog = null;
        this.folderDialog = null;
        this.projectCreateDialog = {
          name: '',
          color: 'blue',
          icon: '',
          folderId: null,
          startDate: '',
          dueDate: '',
          status: 'active',
          tags: '',
          error: null,
        };
        this.mobileSidebarOpen = false;
        this.render();
        this.focusAfterRender = '[data-project-create-name]';
        return;
      }
      if (action === 'open-create-folder') {
        this.entityDialog = null;
        this.projectCreateDialog = null;
        this.folderDialog = { mode: 'create', title: '', parentId: '', error: null };
        this.mobileSidebarOpen = false;
        this.render();
        this.focusAfterRender = '[data-folder-title]';
        return;
      }
      if (action === 'open-edit-folder') {
        const folderId = actionEl.dataset.folderId ?? '';
        const folder = (this.settings().projectFolders ?? []).find((f) => f.id === folderId);
        if (!folder) return;
        this.entityDialog = null;
        this.projectCreateDialog = null;
        this.folderDialog = {
          mode: 'edit',
          folderId,
          title: folder.title,
          parentId: folder.parentId ?? '',
          error: null,
        };
        this.render();
        this.focusAfterRender = '[data-folder-title]';
        return;
      }
      if (action === 'close-folder-dialog') {
        this.folderDialog = null;
        this.render();
        return;
      }
      if (action === 'save-folder-dialog') {
        void this.saveFolderDialog();
        return;
      }
      if (action === 'delete-folder-dialog') {
        void this.deleteFolderFromDialog();
        return;
      }
      if (action === 'toggle-sidebar-folder') {
        const folderId = actionEl.dataset.folderId ?? '';
        if (!folderId) return;
        if (this.collapsedFolders.has(folderId)) this.collapsedFolders.delete(folderId);
        else this.collapsedFolders.add(folderId);
        this.render();
        return;
      }
      if (action === 'close-project-create') {
        this.projectCreateDialog = null;
        this.render();
        return;
      }
      if (action === 'project-create-color') {
        const color = actionEl.dataset.color as EntityColor;
        if (this.projectCreateDialog && ENTITY_COLORS.includes(color)) {
          this.projectCreateDialog.color = color;
          this.focusAfterRender = '[data-project-create-name]';
          this.render();
        }
        return;
      }
      if (action === 'project-create-tag-toggle') {
        const dlg = this.projectCreateDialog;
        const tag = actionEl.dataset.tag ?? '';
        if (!dlg || !tag) return;
        const cur = normalizeProjectTags(dlg.tags);
        const wasSelected = cur.includes(tag);
        const next = wasSelected ? cur.filter((t) => t !== tag) : [...cur, tag];
        dlg.tags = next.join(' ');
        const hidden = this.rootEl?.querySelector('[data-project-create-tags]') as HTMLInputElement | null;
        if (hidden) hidden.value = dlg.tags;
        const nowSelected = next.includes(tag);
        actionEl.classList.toggle('is-selected', nowSelected);
        actionEl.setAttribute('aria-pressed', nowSelected ? 'true' : 'false');
        actionEl.setAttribute('aria-label', `${nowSelected ? '取消选择' : '选择'}标签 ${tag}`);
        const check = actionEl.querySelector('.pfc-tag-picker__option-check');
        if (nowSelected && !check) {
          actionEl.appendChild(createIcon(actionEl.ownerDocument, 'check', 'pfc-icon pfc-icon--xs pfc-tag-picker__option-check'));
        } else if (!nowSelected && check) {
          check.remove();
        }
        return;
      }
      if (action === 'save-project-create') {
        void this.saveProjectCreateDialog();
        return;
      }
      if (action === 'tag-dialog-icon-pick') {
        if (this.tagDialog) {
          this.tagDialog.icon = actionEl.dataset.icon ?? '';
          this.render();
        }
        return;
      }
      if (action === 'tag-dialog-icon-clear') {
        if (this.tagDialog) {
          this.tagDialog.icon = '';
          this.render();
        }
        return;
      }
      if (action === 'project-create-icon-clear') {
        if (this.projectCreateDialog) {
          this.projectCreateDialog.icon = '';
          this.render();
        }
        return;
      }
      if (action === 'open-drawer-tag-picker') {
        if (!this.drawerId) return;
        this.drawerTagPicker = { taskId: this.drawerId, query: '' };
        this.focusAfterRender = '[data-role="drawer-tag-picker-search"]';
        this.render();
        return;
      }
      if (action === 'close-drawer-tag-picker') {
        this.drawerTagPicker = null;
        this.render();
        return;
      }
      if (action === 'toggle-drawer-tag') {
        void this.toggleDrawerTag(actionEl.dataset.tag ?? '');
        return;
      }
      if (action === 'icon-picker-open') {
        const target = actionEl.dataset.target;
        if (target === 'project-create' && this.projectCreateDialog) {
          this.iconPicker = { target: 'project-create', kind: 'project', query: '' };
        } else if (target === 'tag-dialog' && this.tagDialog) {
          this.iconPicker = { target: 'tag-dialog', kind: 'tag', query: '' };
        } else if (target === 'entity') {
          const row = actionEl.closest('[data-entity-name]') as HTMLElement | null;
          const dialog = actionEl.closest('[data-role="entity-dialog"]') as HTMLElement | null;
          if (row && dialog) {
            const kind: EntityKind = dialog.dataset.kind === 'tag' ? 'tag' : 'project';
            this.iconPicker = { target: 'entity', kind, entityName: row.dataset.entityName ?? '', query: '' };
          }
        }
        if (this.iconPicker) {
          this.render();
          this.focusAfterRender = '[data-role="icon-picker-search"]';
        }
        return;
      }
      if (action === 'icon-picker-select') {
        this.setPickerIcon(actionEl.dataset.icon ?? '');
        return;
      }
      if (action === 'icon-picker-clear') {
        this.setPickerIcon('');
        return;
      }
      if (action === 'icon-picker-close') {
        this.iconPicker = null;
        this.render();
        return;
      }
      if (action === 'close-entity-dialog') {
        this.entityDialog = null;
        this.entityDialogTarget = null;
        this.iconPicker = null;
        this.entityIconDrafts = {};
        this.render();
        return;
      }
      if (action === 'reminder-open') {
        const rid = actionEl.dataset.taskId ?? '';
        if (!rid) return;
        if (this.settings().reminder.dismissOnClick) this.reminderDismissed.add(rid);
        this.openDrawer(rid);
        return;
      }
      if (action === 'reminder-done') {
        void this.toggleDone(actionEl.dataset.taskId ?? '');
        return;
      }
      if (action === 'reminder-snooze') {
        const snoozeMin = this.settings().reminder.snoozeMinutes ?? 10;
        void this.snoozeTask(actionEl.dataset.taskId ?? '', snoozeMin);
        return;
      }
      if (action === 'reminder-clear') {
        const rid = actionEl.dataset.taskId ?? '';
        void this.runUndoable('已清除提醒', () =>
          this.services.taskStore.updateTask(rid, { remindAt: null }),
        );
        return;
      }
      if (action === 'toggle-note-check') {
        this.toggleNoteCheck(Number(actionEl.dataset.line ?? '-1'));
        return;
      }
      if (action === 'toggle-done') {
        ev.preventDefault();
        ev.stopPropagation();
        if (actionEl.closest('[data-repeat-preview="1"]')) {
          this.showSnackbar('这是重复任务的预生成实例，请在原任务上完成');
          this.render();
          return;
        }
        void this.toggleDone(actionEl.dataset.taskId ?? '');
        return;
      }
      if (action === 'toggle-subtasks') {
        const id = actionEl.dataset.taskId ?? '';
        if (this.collapsedSubtasks.has(id)) this.collapsedSubtasks.delete(id);
        else this.collapsedSubtasks.add(id);
        this.render();
        return;
      }
      if (action === 'open-add') {
        this.openAddBar();
        return;
      }
      if (action === 'toggle-sidebar') {
        if (actionEl.dataset.mode === 'mobile') {
          const isOpen = this.mobileSidebarOpen && !this.sidebarCollapsed;
          if (isOpen) {
            this.mobileSidebarOpen = false;
          } else {
            this.sidebarCollapsed = false;
            this.mobileSidebarOpen = true;
          }
        } else {
          this.sidebarCollapsed = !this.sidebarCollapsed;
        }
        this.render();
        return;
      }
      if (action === 'toggle-sidebar-section') {
        const sectionId = actionEl.dataset.section ?? '';
        this.collapsedSidebarSections.set(sectionId, !this.isSidebarSectionCollapsed(sectionId));
        this.render();
        return;
      }
      if (action === 'select-project' || action === 'select-archived-project') {
        this.enterTasksModule();
        const project = actionEl.dataset.project ?? '';
        if (this.filter.scope === 'project' && this.filter.project === project) {
          this.filter = { scope: 'today', project: null, tag: this.filter.tag };
        } else {
          this.filter = { scope: 'project', project, tag: this.filter.tag };
        }
        this.mobileSidebarOpen = false;
        this.viewPanelOpen = false;
        this.contextMenu = null;
        this.cancelTitleClickTimer();
        this.render();
        return;
      }
      // V010-47：点击标签不改变当前视图筛选（仅侧栏展示；编辑请用行右侧编辑按钮）
      if (action === 'select-tag') return;
      if (action === 'open-timeline') {
        this.mobileSidebarOpen = false;
        this.showModule('timeline');
        return;
      }
      if (action === 'open-profile') {
        this.mobileSidebarOpen = false;
        this.showModule('profile');
        return;
      }
      if (action === 'open-plugin-settings') {
        this.mobileSidebarOpen = false;
        if (this.services.openPluginSettings) this.services.openPluginSettings();
        this.render();
        return;
      }
      if (action === 'submit-add') {
        void this.submitAddTask();
        return;
      }
      if (action === 'close-add') {
        this.closeAddBar();
        return;
      }
      if (action === 'toggle-panel') {
        this.toggleAddPanel(actionEl.dataset.prop as PropKey);
        return;
      }
      if (action === 'clear-chip') {
        this.clearChip(actionEl.dataset.chip ?? '', actionEl.dataset.tag);
        return;
      }
      if (action === 'set-priority') {
        this.setAddPriority(actionEl.dataset.value ?? '');
        return;
      }
      if (action === 'pick-project') {
        this.pickProject(actionEl.dataset.value ?? '');
        return;
      }
      if (action === 'pick-tag') {
        this.pickTag(actionEl.dataset.tag ?? '');
        return;
      }
      if (action === 'add-quick-date') {
        this.applyQuickDate(
          actionEl.dataset.target === 'due' ? 'due' : 'scheduled',
          actionEl.dataset.value ?? '',
        );
        return;
      }
      if (action === 'toggle-position') {
        void this.toggleAddPosition();
        return;
      }
      if (action === 'set-scope') {
        this.enterTasksModule();
        const scope = actionEl.dataset.scope as ViewScope;
        this.filter = { scope, project: null, tag: this.filter.tag };
        this.mobileSidebarOpen = false;
        this.viewPanelOpen = false;
        this.contextMenu = null;
        this.cancelTitleClickTimer();
        this.render();
        return;
      }
      if (action === 'toggle-group') {
        const groupId = actionEl.dataset.group ?? '';
        const current = this.collapsedGroups.has(groupId)
          ? (this.collapsedGroups.get(groupId) as boolean)
          : groupId === 'done';
        this.collapsedGroups.set(groupId, !current);
        this.render();
        return;
      }
      if (action === 'snackbar-action') {
        const state = this.snackbar;
        if (!state) return;
        clearTimeout(state.timer);
        this.snackbar = null;
        this.render();
        if (state.action) void state.action();
        return;
      }
      if (action === 'close-drawer') {
        this.closeDrawer();
        return;
      }
      if (action === 'request-delete') {
        void this.requestDelete(actionEl.dataset.taskId ?? '');
        return;
      }
      if (action === 'cancel-delete') {
        this.confirmDelete = null;
        this.render();
        return;
      }
      if (action === 'confirm-delete') {
        const confirm = this.confirmDelete;
        if (confirm) {
          this.confirmDelete = null;
          void this.performDelete(confirm.taskId);
        }
        return;
      }
      return;
    }

    const row = target.closest('.pfc-task') as HTMLElement | null;
    if (row && this.rootEl?.contains(row)) {
      if (target.closest('input, textarea, select')) return;
      const id = row.dataset.taskId;
      if (!id) return;
      if (ev.ctrlKey || ev.metaKey) {
        ev.preventDefault();
        this.toggleMultiSelect(id);
        return;
      }
      if (ev.shiftKey) {
        ev.preventDefault();
        this.selectRangeTo(id);
        return;
      }
      this.selectTask(id);
      // 规划表列内空间紧凑：单击任务直接打开右侧详情栏，便于快速查看/编辑
      if (row.classList.contains('pfc-task--planner')) this.openDrawer(id);
      // 其他视图单击任务仅选中，不自动弹出详情栏；通过行尾「详情」按钮或右键菜单「打开详情」进入
    } else if (this.contextMenu && !target.closest('.pfc-context-menu')) {
      this.contextMenu = null;
      this.contextSubmenu = null;
      this.render();
    } else if (this.viewPanelOpen && !target.closest('.pfc-view-panel, [data-action="toggle-view-panel"]')) {
      this.viewPanelOpen = false;
      this.render();
    }
  };

  private onRootDblClick = (ev: MouseEvent): void => {
    const target = ev.target as Element | null;
    if (!target || typeof target.closest !== 'function') return;
    if (target.closest('.pfc-sidebar__resizer')) {
      ev.preventDefault();
      void this.applySidebarWidth(SIDEBAR_WIDTH_DEFAULT, true);
      return;
    }
    if (target.closest('[data-action]')) return;
    const row = target.closest('.pfc-task') as HTMLElement | null;
    const id = row?.dataset.taskId;
    if (!id) return;
    // 规划表内单击已打开详情栏，双击标题不再进入行内改标题（避免与详情编辑冲突）
    if (row.classList.contains('pfc-task--planner')) {
      this.openDrawer(id);
      return;
    }
    const titleEl = target.closest('.pfc-task__title');
    if (!titleEl) return;
    ev.preventDefault();
    this.cancelTitleClickTimer();
    this.startInlineEdit(id);
  };

  private onRootInput = (ev: Event): void => {
    const target = ev.target as HTMLElement | null;
    if (!target || typeof target.matches !== 'function') return;
    if (target.matches('[data-role="add-input"]')) {
      this.addBarText = (target as HTMLInputElement).value;
      if (this.addHint) {
        this.addHint = null;
        this.addBarEl?.querySelector('[data-role="add-hint"]')?.remove();
      }
      const preview = this.addBarEl?.querySelector('[data-role="add-parse-preview"]') as HTMLElement | null;
      if (preview) this.fillAddParsePreview(this.doc ?? target.ownerDocument, preview);
    } else if (target.matches('[data-board-editor-title]')) {
      if (this.boardEditor) this.boardEditor.draft.title = (target as HTMLInputElement).value;
    } else if (target.matches('[data-board-panel-title]')) {
      const panel = this.boardEditor?.draft.panels.find((p) => p.id === target.dataset.panelId);
      if (panel) panel.title = (target as HTMLInputElement).value;
    } else if (target.matches('[data-board-rule-tag-input]')) {
      const ed = this.boardEditor;
      if (ed) {
        const key = `${target.dataset.panelId ?? ''}:${target.dataset.boardRuleTagInput ?? ''}`;
        ed.tagDrafts[key] = (target as HTMLInputElement).value;
      }
    } else if (target.matches('[data-tag-dialog-name]')) {
      if (this.tagDialog) this.tagDialog.name = (target as HTMLInputElement).value;
    } else if (target.matches('[data-tag-dialog-icon]')) {
      if (this.tagDialog) this.tagDialog.icon = (target as HTMLInputElement).value;
    } else if (target.matches('[data-role="icon-picker-search"]')) {
      if (this.iconPicker) {
        this.iconPicker.query = (target as HTMLInputElement).value;
        this.applyIconPickerFilter(target.closest('[data-role="icon-picker"]') as HTMLElement | null);
      }
    } else if (target.matches('[data-role="drawer-tag-picker-search"]')) {
      if (this.drawerTagPicker) {
        this.drawerTagPicker.query = (target as HTMLInputElement).value;
        this.applyDrawerTagPickerFilter(target.closest('[data-role="drawer-tag-picker"]') as HTMLElement | null);
      }
    } else if (target.matches('[data-project-create-name]')) {
      if (this.projectCreateDialog) this.projectCreateDialog.name = (target as HTMLInputElement).value;
    } else if (target.matches('[data-project-create-start]')) {
      if (this.projectCreateDialog) this.projectCreateDialog.startDate = (target as HTMLInputElement).value;
    } else if (target.matches('[data-project-create-due]')) {
      if (this.projectCreateDialog) this.projectCreateDialog.dueDate = (target as HTMLInputElement).value;
    } else if (target.matches('[data-project-create-status]')) {
      if (this.projectCreateDialog) {
        this.projectCreateDialog.status = normalizeProjectStatus((target as HTMLSelectElement).value) ?? 'active';
      }
    } else if (target.matches('[data-project-create-tags]')) {
      if (this.projectCreateDialog) this.projectCreateDialog.tags = (target as HTMLInputElement).value;
    } else if (target.matches('[data-finish-note]')) {
      this.finishDayNoteDraft = (target as HTMLTextAreaElement).value;
      this.finishDayNoteDirty = true;
    } else if (target.matches('[data-inline-edit]')) {
      this.editingDraft = (target as HTMLInputElement).value;
    } else if (target.matches('[data-role="search-input"]')) {
      this.searchQuery = (target as HTMLInputElement).value;
      this.searchOpen = true;
      this.focusAfterRender = '[data-role="search-input"]';
      this.render();
    }
  };

  private onRootChange = (ev: Event): void => {
    const target = ev.target as HTMLElement | null;
    if (!target || typeof target.matches !== 'function') return;
    if (target.matches('[data-board-rule-add]')) {
      const panelId = target.dataset.boardRuleAdd ?? '';
      const rule = readValue(target) as BoardRuleId;
      if (rule && BOARD_RULE_LABELS[rule]) {
        this.mutateBoardEditorPanel(panelId, (panel) => addRuleToPanel(panel, rule));
      }
      return;
    }
    if (target.matches('[data-board-panel-sort-key]')) {
      const panelId = target.closest('[data-panel-id]')?.getAttribute('data-panel-id') ?? '';
      const key = readValue(target) as BoardSortKey;
      if (panelId && key in BOARD_SORT_LABELS) {
        this.mutateBoardEditorPanel(panelId, (panel) => ({
          ...panel,
          sortKey: key,
          ...(key === 'manual' ? { sortDir: 'asc' as const } : { sortDir: panel.sortDir ?? 'asc' }),
        }));
      }
      return;
    }
    if (target.matches('[data-rule-field]')) {
      const row = target.closest('.pfc-rule-row') as HTMLElement | null;
      const panelId = row?.dataset.panelId ?? target.closest('[data-rule-field]')?.getAttribute('data-panel-id') ?? '';
      if (panelId) this.applyRuleFieldChange(panelId, target.dataset.ruleField ?? '', readValue(target));
      return;
    }
    if (target.matches('[data-finish-eval-note]')) {
      void this.saveDailyEvaluation({ note: (target as HTMLTextAreaElement).value });
      return;
    }
    if (target.matches('[data-project-review-note]')) {
      const celebration = this.projectCelebration;
      if (celebration) void this.saveProjectReview(celebration.name, { reviewNote: (target as HTMLTextAreaElement).value }, false);
      return;
    }
    if (target.matches('[data-view-setting]')) {
      void this.updateViewSetting(target.dataset.viewSetting as ViewSettingKey, target);
      return;
    }
    // V010-50：编辑项目/标签弹窗（single 模式）字段变更即自动保存，无需保存按钮
    if (
      target.closest('[data-role="entity-dialog"][data-mode="single"]') &&
      target.matches(
        '[data-entity-input],[data-entity-color],[data-entity-category],[data-entity-folder],[data-entity-start],[data-entity-due],[data-entity-status-select],[data-entity-tags]',
      )
    ) {
      const row = target.closest('[data-entity-name]') as HTMLElement | null;
      if (row) void this.handleEntityAction(row, 'entity-save', true);
      return;
    }
    if (target.matches('[data-ctx-date]')) {
      const id = this.contextMenu?.taskId;
      const raw = readValue(target);
      this.contextMenu = null;
      if (id) {
        void this.runUndoable(raw === '' ? '已清除计划日期' : '已改期', () =>
          this.services.taskStore.updateTask(id, { scheduled: raw === '' ? null : raw }),
        );
      }
      return;
    }
    if (target.matches('[data-ctx-project]')) {
      const id = this.contextMenu?.taskId;
      const raw = readValue(target);
      this.contextMenu = null;
      if (id) {
        void this.runUndoable('已移动项目', () =>
          this.services.taskStore.updateTask(id, {
            project: raw === '' ? null : raw,
            sectionId: null,
          }),
        );
      }
      return;
    }
    if (target.matches('[data-role="attachment-file-input"]')) {
      const input = target as HTMLInputElement;
      const files = input.files && typeof input.files.length === 'number' ? Array.from(input.files) : [];
      const tid = input.dataset.taskId ?? this.drawerId ?? '';
      if (tid && files.length > 0) {
        void this.handleAttachmentFiles(tid, files as File[], input.dataset.kind === 'image' ? 'image' : 'file');
      }
      input.value = '';
      return;
    }
    if (target.matches('[data-drawer-field]')) {
      void this.commitDrawerField(
        target.dataset.drawerField as DrawerField,
        readValue(target),
      );
      return;
    }
    if (target.matches('[data-add-date]')) {
      const prop = target.dataset.addDate === 'due' ? 'due' : 'scheduled';
      this.commitAddDate(prop, readValue(target));
      return;
    }
    if (target.matches('[data-add-project]')) {
      this.commitAddProject(readValue(target));
      return;
    }
    if (target.matches('[data-filter]')) {
      const field = target.dataset.filter;
      const value = readValue(target);
      if (field === 'project') {
        if (value === '') {
          if (this.filter.scope === 'project') {
            this.filter = { scope: 'today', project: null, tag: this.filter.tag };
          }
        } else {
          this.filter = { scope: 'project', project: value, tag: this.filter.tag };
        }
        this.render();
      } else if (field === 'tag') {
        this.filter = { ...this.filter, tag: value === '' ? null : value };
        this.render();
      }
    }
  };

  private onRootFocusOut = (ev: FocusEvent): void => {
    const target = ev.target as HTMLElement | null;
    if (!target || typeof target.matches !== 'function') return;
    if (target.matches('[data-inline-edit]') && this.editingId) {
      void this.commitInlineEdit((target as HTMLInputElement).value);
    }
  };

  private onRootKeyDown = (ev: KeyboardEvent): void => {
    const target = ev.target as HTMLElement | null;
    if (!target || typeof target.matches !== 'function') return;

    if (target.matches('[data-ctx-new-tag]')) {
      if (ev.key === 'Enter') {
        ev.preventDefault();
        ev.stopPropagation();
        const tid = target.closest('[data-role="context-menu"]')?.getAttribute('data-task-id') ?? undefined;
        void this.addContextNewTag((target as HTMLInputElement).value, tid);
      } else if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        this.contextMenu = null;
        this.render();
      }
      return;
    }
    if (target.matches('.pfc-sidebar__resizer')) {
      const current = this.currentSidebarWidth();
      if (ev.key === 'ArrowLeft' || ev.key === 'ArrowRight') {
        ev.preventDefault();
        ev.stopPropagation();
        const step = ev.shiftKey ? 32 : 8;
        const next = clampSidebarWidth(current + (ev.key === 'ArrowRight' ? step : -step));
        if (next !== current) void this.applySidebarWidth(next, true);
      } else if (ev.key === 'Home' || ev.key === '0') {
        ev.preventDefault();
        ev.stopPropagation();
        void this.applySidebarWidth(SIDEBAR_WIDTH_DEFAULT, true);
      }
      return;
    }

    if (target.matches('[data-role="add-input"]')) {
      if (ev.key === 'Enter') {
        ev.preventDefault();
        ev.stopPropagation();
        void this.submitAddTask();
      } else if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        if (this.addPanel) {
          this.addPanel = null;
          this.focusAfterRender = '[data-role="add-input"]';
          this.render();
        } else {
          this.closeAddBar();
        }
      }
      return;
    }
    if (target.matches('[data-inline-edit]')) {
      if (ev.key === 'Enter') {
        ev.preventDefault();
        ev.stopPropagation();
        void this.commitInlineEdit((target as HTMLInputElement).value);
      } else if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        this.cancelInlineEdit();
      }
      return;
    }
    if (target.matches('[data-subtask-input]')) {
      if (ev.key === 'Enter') {
        ev.preventDefault();
        ev.stopPropagation();
        void this.submitSubtask(target as HTMLInputElement);
      } else if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        this.subtaskInputFor = null;
        this.render();
      }
      return;
    }
    if (target.matches('[data-drawer-subtask-input]')) {
      if (ev.key === 'Enter') {
        ev.preventDefault();
        ev.stopPropagation();
        void this.submitDrawerSubtask(target as HTMLInputElement);
      } else if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        (target as HTMLInputElement).value = '';
      }
      return;
    }
    if (target.matches('[data-add-tag-input]')) {
      if (ev.key === 'Enter') {
        ev.preventDefault();
        ev.stopPropagation();
        this.addDraftTags((target as HTMLInputElement).value);
      } else if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        this.addPanel = null;
        this.focusAfterRender = '[data-role="add-input"]';
        this.render();
      }
      return;
    }
    if (target.matches('[data-add-project]')) {
      if (ev.key === 'Enter') {
        ev.preventDefault();
        ev.stopPropagation();
        const input = target as HTMLInputElement;
        if (typeof input.blur === 'function') input.blur();
        this.commitAddProject(input.value);
      } else if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        this.addPanel = null;
        this.focusAfterRender = '[data-role="add-input"]';
        this.render();
      }
      return;
    }
    if (target.matches('[data-board-rule-tag-input]')) {
      if (ev.key === 'Enter') {
        ev.preventDefault();
        ev.stopPropagation();
        const panelId = target.dataset.panelId ?? '';
        const rule = target.dataset.boardRuleTagInput === 'excludedTags' ? 'excludedTags' : 'includedTags';
        void this.addBoardRuleTag(panelId, rule, (target as HTMLInputElement).value);
      } else if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        (target as HTMLInputElement).value = '';
      }
      return;
    }
    if (target.matches('[data-drawer-tag-input]')) {
      if (ev.key === 'Enter' || ev.key === ',' || ev.key === '，') {
        ev.preventDefault();
        ev.stopPropagation();
        const input = target as HTMLInputElement;
        void this.addDrawerTags(input.value).then(() => {
          if (input.isConnected) input.value = '';
        });
      } else if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        (target as HTMLInputElement).value = '';
      }
      return;
    }
    if (target.matches('[data-tag-dialog-name], [data-tag-dialog-icon]')) {
      if (ev.key === 'Enter') {
        ev.preventDefault();
        ev.stopPropagation();
        void this.saveTagDialog();
      }
      return;
    }
    if (target.matches('[data-project-create-name]')) {
      if (ev.key === 'Enter') {
        ev.preventDefault();
        ev.stopPropagation();
        void this.saveProjectCreateDialog();
      }
      return;
    }
    if (target.matches('[data-board-editor-title]')) {
      if (ev.key === 'Enter') {
        ev.preventDefault();
        ev.stopPropagation();
        void this.saveBoardEditor();
      }
      return;
    }
    if (target.matches('[data-role="finish-tomorrow-input"]')) {
      if (ev.key === 'Enter') {
        ev.preventDefault();
        ev.stopPropagation();
        void this.addTomorrowTask((target as HTMLInputElement).value);
      }
      return;
    }
    if (target.matches('[data-note-add-checklist]')) {
      if (ev.key === 'Enter') {
        ev.preventDefault();
        ev.stopPropagation();
        this.addNoteChecklistItem(target as HTMLInputElement);
      } else if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        (target as HTMLInputElement).value = '';
      }
      return;
    }
    if (target.matches('[data-drawer-attachment-url]')) {
      if (ev.key === 'Enter') {
        ev.preventDefault();
        ev.stopPropagation();
        const tid = this.drawerId ?? target.closest('[data-task-id]')?.getAttribute('data-task-id') ?? '';
        if (tid) void this.addAttachmentLink(tid, (target as HTMLInputElement).value);
      }
      return;
    }
    if (target.matches('[data-drawer-field]')) {
      const inputType = (target as HTMLInputElement).type;
      if (ev.key === 'Enter' && inputType !== 'date') {
        ev.preventDefault();
        ev.stopPropagation();
        target.blur();
      } else if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        this.closeDrawer();
      }
    }
  };

  private onDocumentKeyDown = (ev: KeyboardEvent): void => {
    if (!this.rootEl || !this.rootEl.isConnected) return;
    if (!this.isActiveView()) return;
    if (ev.defaultPrevented) return;

    // 插件不提供键盘快捷键；仅保留 Esc 关闭当前弹窗/详情栏的标准交互
    if (ev.key === 'Escape') {
      if (this.handleEscape()) ev.preventDefault();
    }
  };

  private onDocumentMouseDown = (ev: MouseEvent): void => {
    const target = ev.target as Node | null;
    if (!target) return;
    const el = target as Element;
    if (this.boardMenu && typeof el.closest === 'function') {
      const insideMenu = el.closest('.pfc-board-menu');
      const trigger = el.closest('[data-action="open-board-menu"]');
      if (!insideMenu && !trigger) {
        this.boardMenu = null;
        this.rootEl?.querySelector('.pfc-board-menu')?.remove();
      }
    }
    if (this.contextMenu && typeof el.closest === 'function' && !el.closest('.pfc-context-menu')) {
      this.contextMenu = null;
      this.rootEl?.querySelector('.pfc-context-menu')?.remove();
    }
    if (
      this.viewPanelOpen &&
      typeof el.closest === 'function' &&
      !el.closest('.pfc-view-panel, [data-action="toggle-view-panel"]')
    ) {
      this.viewPanelOpen = false;
      this.rootEl?.querySelector('.pfc-view-panel')?.remove();
    }
    if (!this.addBarOpen || !this.addBarEl) return;
    if (this.addBarEl.contains(target)) return;
    if (typeof el.closest === 'function' && el.closest('[data-action="open-add"]')) return;
    this.closeAddBar();
  };
}
