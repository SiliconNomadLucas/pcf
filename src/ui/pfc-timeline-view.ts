import { ItemView, type WorkspaceLeaf } from 'obsidian';
import { VIEW_TYPE_TIMELINE } from '../core/constants';
import type { PluginServices } from '../core/ports';
import {
  latestTraceDateFromFiles,
  parseTraceMarkdown,
  tracePathFor,
  writeTraceArchive,
  type TimelineData,
  type TimelineDigest,
  type TimelineGap,
  type TimelineItem,
  type TimelineSummary,
} from '../core/trace';
import {
  aiContextHash,
  buildAiContext,
  canUseAiBudget,
  effectiveUsageCount,
  localUsageDate,
  requestAiProposals,
  type AiPatch,
  type AiProposal,
  type AiRequestKind,
} from '../core/ai';
import {
  agentKindLabel,
  agentSourceLabel,
  assessAgentProposalUndo,
  buildAgentProposalDiff,
  fetchAgentProposals,
  fetchAgentStatus,
  fetchAppliedAgentProposals,
  findAgentProposalConflict,
  generateAgentDayPlan,
  isAgentProposalExpired,
  isAgentProposalUndoable,
  submitAgentDecision,
  type AgentInboxCounts,
  type AgentProposal,
  type AgentStatusResponse,
} from '../core/agent-inbox';
import {
  buildExternalAgentPrompt,
  createExternalAgentClient,
  fetchExternalAgentClients,
  revokeExternalAgentClient,
  type ExternalAgentClient,
} from '../core/external-agent';
import type { NewTaskInput, Task, TaskPatch } from '../domain/task';
import {
  getSources,
  pollXiaomiLogin,
  startXiaomiLogin,
  syncXiaomi,
  type XiaomiSourceInfo,
} from '../core/data-source';
import { createEl, createIcon } from './view-helpers';
import { initialMapState, renderTraceMap, type MapViewState } from './pfc-trace-map';
import { emptyMapTrace, type MapTrace } from '../core/map-trace';

const FILTER_DEFS: { id: string; label: string }[] = [
  { id: 'summary', label: '摘要' },
  { id: 'all', label: '全部' },
  { id: 'trip', label: '行程' },
  { id: 'voice', label: '录音' },
  { id: 'task', label: '任务' },
  { id: 'health', label: '健康' },
  { id: 'reading', label: '阅读' },
  { id: 'pc', label: '电脑' },
];

const KIND_LABEL: Record<string, string> = {
  stay: '停留',
  trip: '出行',
  voice: '录音',
  task: '任务',
  calendar: '日历',
  notification: '通知',
  workout: '运动',
  sleep: '睡眠',
  reading: '阅读',
  browser_highlight: '浏览',
  window_focus: '电脑',
  ai_doc: 'AI 文档',
};

const SOURCE_LABEL: Record<string, string> = {
  health: '健康 / 睡眠',
  location: '位置 / 出行',
  usage: '电脑 / 手机使用',
  voice: '录音记录',
  reading: '阅读',
  notification: '通知',
};

interface AiDecision {
  status: 'accepted' | 'rejected' | 'undone';
  previous?: Partial<Task>;
  createdId?: string;
  at: number;
}

interface AiUiState {
  status: 'idle' | 'loading' | 'ready' | 'error';
  requestKind: AiRequestKind;
  proposals: AiProposal[];
  decisions: Record<string, AiDecision>;
  error: string;
  notice: string;
  cacheHit: boolean;
  expiresAt: number;
  contextText: string;
  used: number;
  userInput: string;
}

function initialAiState(): AiUiState {
  return {
    status: 'idle',
    requestKind: 'adjust',
    proposals: [],
    decisions: {},
    error: '',
    notice: '',
    cacheHit: false,
    expiresAt: 0,
    contextText: '',
    used: 0,
    userInput: '',
  };
}

const AI_PROPOSAL_TTL_MS = 30 * 60 * 1000;

interface AgentDecisionState {
  status: 'accepted' | 'rejected' | 'undone';
  synced: boolean;
  at: number;
}

interface AgentUiState {
  status: 'idle' | 'loading' | 'ready' | 'error';
  loadedOnce: boolean;
  proposals: AgentProposal[];
  recentApplied: AgentProposal[];
  counts: AgentInboxCounts;
  statusInfo: AgentStatusResponse | null;
  decisions: Record<string, AgentDecisionState>;
  busyId: string;
  generating: boolean;
  error: string;
  notice: string;
  externalClients: ExternalAgentClient[];
  externalToken: string | null;
  externalClientId: string | null;
  externalClientName: string | null;
  externalNotice: string;
  externalDraftName: string;
  externalBusy: boolean;
}

function initialAgentState(): AgentUiState {
  return {
    status: 'idle',
    loadedOnce: false,
    proposals: [],
    recentApplied: [],
    counts: { pending: 0, applied: 0, rejected: 0, expired: 0, undone: 0 },
    statusInfo: null,
    decisions: {},
    busyId: '',
    generating: false,
    error: '',
    notice: '',
    externalClients: [],
    externalToken: null,
    externalClientId: null,
    externalClientName: null,
    externalNotice: '',
    externalDraftName: '',
    externalBusy: false,
  };
}

interface HealthUiState {
  loaded: boolean;
  configured: boolean;
  adapter: string;
  available: boolean;
  lastSyncAt: string | null;
  detail: string;
  error: string;
  notice: string;
  busy: boolean;
  qr: { loginId: string; png: string; expiresAt: string } | null;
  pollTimer: ReturnType<typeof setInterval> | null;
  modalOpen: boolean;
}

function initialHealthState(): HealthUiState {
  return {
    loaded: false,
    configured: false,
    adapter: '',
    available: false,
    lastSyncAt: null,
    detail: '',
    error: '',
    notice: '',
    busy: false,
    qr: null,
    pollTimer: null,
    modalOpen: false,
  };
}

interface TimelineState {
  date: string;
  timeline: TimelineData | null;
  source: 'hub' | 'archive' | null;
  facts: string[];
  loading: boolean;
  error: string;
  offlineReason: string;
  refreshError: string;
  filter: string;
  archiveText: string;
  ai: AiUiState;
  agent: AgentUiState;
  health: HealthUiState;
  map: MapViewState;
  agentModalOpen: boolean;
  autoTimer: ReturnType<typeof setTimeout> | null;
  disposed: boolean;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function localDateStr(d = new Date()): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function shiftDate(date: string, delta: number): string {
  const [y, m, d] = date.split('-').map(Number);
  const dt = new Date(y, (m || 1) - 1, (d || 1) + delta);
  return localDateStr(dt);
}

function fmtDate(date: string): string {
  const [y, m, d] = date.split('-').map(Number);
  const dt = new Date(y, (m || 1) - 1, d || 1);
  if (Number.isNaN(dt.getTime())) return date;
  const week = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][dt.getDay()];
  return `${dt.getMonth() + 1} 月 ${dt.getDate()} 日 · ${week}`;
}

function hhmm(iso: string): string {
  if (!iso) return '--:--';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) {
    const m = /T(\d{2}:\d{2})/.exec(iso);
    return m ? m[1] : '--:--';
  }
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function fmtDur(min: number | null | undefined): string {
  if (min === null || min === undefined || !Number.isFinite(min)) return '无数据';
  const total = Math.max(0, Math.round(min));
  if (total < 60) return `${total} 分钟`;
  const h = Math.floor(total / 60);
  const m = total % 60;
  return m ? `${h} 小时 ${m} 分` : `${h} 小时`;
}

function clearNode(node: Element): void {
  while (node.firstChild) node.removeChild(node.firstChild);
}

/**
 * 行程时间轴面板（可嵌入 PfcTodoView 右侧主区，也可由旧独立视图包装）：
 * - 从 PFC Hub 拉取 15 分钟聚合结果；成功后可按设置自动归档到 PFC/trace/YYYYMMDD.md；
 * - Hub 不可达时回退读取本地归档 Markdown；
 * - 只读视图，不修改任务文件；归档仅写受管区块，保留用户备注。
 */
export class PfcTimelinePanel {
  private services: PluginServices;
  private embedded: boolean;
  private agentOnly: boolean;
  private onAgentPendingChange?: (count: number) => void;
  private onOpenTodo?: () => void;
  private onAgentModalClose?: () => void;
  private hostEl: HTMLElement | null = null;
  private root: HTMLElement | null = null;
  private state: TimelineState;
  private onClickBound = (ev: MouseEvent): void => this.handleClick(ev);
  private onInputBound = (ev: Event): void => this.handleInput(ev);
  private onVisibilityBound = (): void => this.handleVisibilityChange();
  private onFocusBound = (): void => this.handleFocus();
  private docEl: Document | null = null;
  private winEl: Window | null = null;
  private aiCache = new Map<string, { proposals: AiProposal[]; generatedAt: number }>();

  constructor(
    services: PluginServices,
    options: {
      embedded?: boolean;
      agentOnly?: boolean;
      onAgentPendingChange?: (count: number) => void;
      onOpenTodo?: () => void;
      onAgentModalClose?: () => void;
    } = {},
  ) {
    this.services = services;
    this.embedded = options.embedded === true;
    this.agentOnly = options.agentOnly === true;
    this.onAgentPendingChange = options.onAgentPendingChange;
    this.onOpenTodo = options.onOpenTodo;
    this.onAgentModalClose = options.onAgentModalClose;
    this.state = {
      date: localDateStr(),
      timeline: null,
      source: null,
      facts: [],
      loading: false,
      error: '',
      offlineReason: '',
      refreshError: '',
      filter: 'summary',
      archiveText: '',
      ai: initialAiState(),
      agent: initialAgentState(),
      health: initialHealthState(),
      map: initialMapState(),
      agentModalOpen: false,
      autoTimer: null,
      disposed: false,
    };
  }

  async mount(host: HTMLElement): Promise<void> {
    this.hostEl = host;
    this.state.disposed = false;
    this.buildShell();
    const doc = host.ownerDocument ?? (typeof document !== 'undefined' ? document : null);
    const win = doc?.defaultView ?? (typeof window !== 'undefined' ? window : null);
    this.docEl = doc;
    this.winEl = win;
    doc?.addEventListener('visibilitychange', this.onVisibilityBound);
    win?.addEventListener('focus', this.onFocusBound);
    await this.initialize();
  }

  destroy(): void {
    this.state.disposed = true;
    this.clearAutoTimer();
    this.clearHealthTimer();
    this.docEl?.removeEventListener('visibilitychange', this.onVisibilityBound);
    this.winEl?.removeEventListener('focus', this.onFocusBound);
    this.root?.removeEventListener('click', this.onClickBound);
    this.root?.removeEventListener('input', this.onInputBound);
    this.root = null;
    this.hostEl = null;
    this.docEl = null;
    this.winEl = null;
  }

  /** 外部触发（如云端数据被重置后）：丢弃当前视图缓存并强制重新拉取当前日期。 */
  async reload(): Promise<void> {
    if (this.state.disposed || !this.root) return;
    this.state.timeline = null;
    this.state.map = initialMapState();
    await this.loadDate(this.state.date, false, true);
    void this.refreshHealthSource();
  }

  /** 打开 Agent 建议弹窗（今天视图工具栏或时间轴头部按钮调用）。 */
  openAgentModal(): void {
    if (this.state.disposed || !this.root) return;
    this.state.agentModalOpen = true;
    if (this.state.health.modalOpen) {
      this.state.health = { ...this.state.health, modalOpen: false };
      this.renderHealthUi();
    }
    this.renderAgentModal();
    this.renderAgentPanel();
  }

  /** 关闭 Agent 建议弹窗。 */
  closeAgentModal(): void {
    if (!this.state.agentModalOpen) return;
    this.state.agentModalOpen = false;
    this.renderAgentModal();
    this.onAgentModalClose?.();
  }

  private renderAgentModal(): void {
    const modal = this.q('tl-agent-modal');
    if (modal) modal.hidden = !this.state.agentModalOpen;
  }

  /** 页面从后台回到前台：仅在今天视图且已过 next_refresh_at 时拉取；历史日期不请求。 */
  private handleVisibilityChange(): void {
    if (this.state.disposed) return;
    if (this.docEl && this.docEl.visibilityState === 'hidden') {
      this.clearAutoTimer();
      return;
    }
    this.refreshIfDue();
  }

  private handleFocus(): void {
    if (this.state.disposed) return;
    this.refreshIfDue();
  }

  private refreshIfDue(): void {
    const tl = this.state.timeline;
    if (!tl || this.state.source !== 'hub' || this.state.date !== localDateStr()) return;
    const next = Date.parse(tl.next_refresh_at || '');
    if (Number.isFinite(next) && Date.now() < next) {
      this.scheduleAutoRefresh();
      return;
    }
    void this.loadDate(this.state.date, false);
  }

  private clearAutoTimer(): void {
    if (this.state.autoTimer) {
      clearTimeout(this.state.autoTimer);
      this.state.autoTimer = null;
    }
  }

  private buildShell(): void {
    const host = this.hostEl;
    if (!host) return;
    const doc = host.ownerDocument ?? document;
    host.innerHTML = '';
    const root = createEl(doc, 'div', {
      cls: `pfc-timeline-view${this.embedded ? ' pfc-timeline-view--embedded' : ''}${this.agentOnly ? ' pfc-timeline-view--agent-only' : ''}`,
      attrs: { 'data-view': 'timeline' },
    });
    this.root = root;
    root.addEventListener('click', this.onClickBound);
    root.addEventListener('input', this.onInputBound);

    const header = createEl(doc, 'header', { cls: 'pfc-tl-header' });
    const brand = createEl(doc, 'div', { cls: 'pfc-tl-brand' });
    const mark = createEl(doc, 'div', { cls: 'pfc-tl-brand__icon' });
    mark.appendChild(createIcon(doc, 'activity'));
    brand.appendChild(mark);
    const brandText = createEl(doc, 'div', { cls: 'pfc-tl-brand__text' });
    brandText.appendChild(createEl(doc, 'h2', { cls: 'pfc-tl-brand__title', text: '行程时间轴' }));
    brand.appendChild(brandText);
    header.appendChild(brand);

    const actions = createEl(doc, 'div', { cls: 'pfc-tl-header__actions' });
    actions.appendChild(
      createEl(doc, 'button', {
        cls: 'pfc-tl-healthbtn',
        attrs: {
          type: 'button',
          'data-action': 'tl-health-open',
          'data-role': 'tl-health-icon',
          'aria-label': '小米运动健康',
          hidden: 'hidden',
        },
      }),
    );
    const status = createEl(doc, 'span', { cls: 'pfc-tl-status', attrs: { 'data-role': 'tl-status' } });
    status.appendChild(createEl(doc, 'i', { cls: 'pfc-tl-status__dot' }));
    status.appendChild(createEl(doc, 'span', { cls: 'pfc-tl-status__text', text: '连接中…' }));
    actions.appendChild(status);
    const agentOpen = createEl(doc, 'button', {
      cls: 'pfc-tl-iconbtn pfc-tl-agent-open',
      attrs: {
        type: 'button',
        'data-action': 'tl-agent-open',
        'data-role': 'tl-agent-open',
        'aria-label': 'Agent 建议',
        title: 'Agent 建议',
      },
    });
    agentOpen.appendChild(createIcon(doc, 'sparkles'));
    agentOpen.appendChild(
      createEl(doc, 'span', {
        cls: 'pfc-tl-agent-open__badge',
        attrs: { 'data-role': 'tl-agent-open-badge', hidden: 'hidden' },
      }),
    );
    actions.appendChild(agentOpen);
    actions.appendChild(
      createEl(doc, 'button', {
        cls: 'pfc-tl-btn pfc-tl-btn--primary',
        text: '刷新',
        attrs: { type: 'button', 'data-action': 'tl-refresh' },
      }),
    );
    header.appendChild(actions);
    root.appendChild(header);

    const datebar = createEl(doc, 'section', { cls: 'pfc-tl-datebar', attrs: { 'data-role': 'tl-datebar' } });
    const nav = createEl(doc, 'div', { cls: 'pfc-tl-datebar__nav' });
    nav.appendChild(
      createEl(doc, 'button', {
        cls: 'pfc-tl-iconbtn',
        text: '‹',
        attrs: { type: 'button', 'data-action': 'tl-prev', 'aria-label': '前一天' },
      }),
    );
    const dateText = createEl(doc, 'div', { cls: 'pfc-tl-datebar__text' });
    dateText.appendChild(createEl(doc, 'div', { cls: 'pfc-tl-datebar__title', attrs: { 'data-role': 'tl-date-title' } }));
    nav.appendChild(dateText);
    nav.appendChild(
      createEl(doc, 'button', {
        cls: 'pfc-tl-iconbtn',
        text: '›',
        attrs: { type: 'button', 'data-action': 'tl-next', 'aria-label': '后一天' },
      }),
    );
    nav.appendChild(
      createEl(doc, 'button', {
        cls: 'pfc-tl-btn pfc-tl-btn--sm',
        text: '最近有数据',
        attrs: { type: 'button', 'data-action': 'tl-latest' },
      }),
    );
    datebar.appendChild(nav);
    const meta = createEl(doc, 'div', { cls: 'pfc-tl-datebar__meta' });
    meta.appendChild(createEl(doc, 'span', { attrs: { 'data-role': 'tl-generated' } }));
    meta.appendChild(createEl(doc, 'span', { attrs: { 'data-role': 'tl-next-refresh' } }));
    datebar.appendChild(meta);
    root.appendChild(datebar);

    root.appendChild(createEl(doc, 'div', { cls: 'pfc-tl-banner', attrs: { 'data-role': 'tl-banner' } }));

    root.appendChild(createEl(doc, 'section', { cls: 'pfc-tl-onboarding', attrs: { 'data-role': 'tl-onboarding' } }));

    root.appendChild(createEl(doc, 'section', { cls: 'pfc-tl-brief', attrs: { 'data-role': 'tl-brief' } }));

    const overview = createEl(doc, 'section', { cls: 'pfc-tl-overview', attrs: { 'data-role': 'tl-overview' } });
    overview.appendChild(createEl(doc, 'div', { cls: 'pfc-tl-summary', attrs: { 'data-role': 'tl-summary' } }));
    overview.appendChild(createEl(doc, 'section', { cls: 'pfc-tl-map', attrs: { 'data-role': 'tl-map' } }));
    root.appendChild(overview);

    const body = createEl(doc, 'section', { cls: 'pfc-tl-body', attrs: { 'data-role': 'tl-body' } });
    const main = createEl(doc, 'div', { cls: 'pfc-tl-main' });
    const head = createEl(doc, 'div', { cls: 'pfc-tl-section-head' });
    const headText = createEl(doc, 'div');
    headText.appendChild(createEl(doc, 'h3', { text: '时间轴' }));
    headText.appendChild(createEl(doc, 'p', { cls: 'pfc-tl-muted', attrs: { 'data-role': 'tl-count' } }));
    head.appendChild(headText);
    const filters = createEl(doc, 'div', { cls: 'pfc-tl-filters' });
    for (const def of FILTER_DEFS) {
      filters.appendChild(
        createEl(doc, 'button', {
          cls: `pfc-tl-chip${def.id === 'summary' ? ' is-active' : ''}`,
          text: def.label,
          attrs: { type: 'button', 'data-action': 'tl-filter', 'data-filter': def.id },
        }),
      );
    }
    head.appendChild(filters);
    main.appendChild(head);
    main.appendChild(createEl(doc, 'div', { cls: 'pfc-tl-list', attrs: { 'data-role': 'tl-list' } }));
    body.appendChild(main);
    root.appendChild(body);

    const modal = createEl(doc, 'div', {
      cls: 'pfc-tl-health-modal',
      attrs: { 'data-role': 'tl-health-modal', 'data-action': 'tl-health-close', hidden: 'hidden' },
    });
    modal.appendChild(createEl(doc, 'div', { cls: 'pfc-tl-health-dialog', attrs: { 'data-role': 'tl-health-dialog' } }));
    root.appendChild(modal);

    const agentModal = createEl(doc, 'div', {
      cls: 'pfc-tl-agent-modal',
      attrs: { 'data-role': 'tl-agent-modal', 'data-action': 'tl-agent-modal-close', hidden: 'hidden' },
    });
    const agentDialog = createEl(doc, 'div', {
      cls: 'pfc-tl-agent-dialog',
      attrs: { 'data-role': 'tl-agent-dialog', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Agent 建议' },
    });
    const agentPanel = createEl(doc, 'div', { cls: 'pfc-tl-agent', attrs: { 'data-role': 'tl-agent-panel' } });
    const agentHead = createEl(doc, 'div', { cls: 'pfc-tl-agent-head' });
    const agentTitle = createEl(doc, 'div', { cls: 'pfc-tl-agent-title' });
    agentTitle.appendChild(createEl(doc, 'h3', { text: 'Agent 建议' }));
    agentTitle.appendChild(createEl(doc, 'span', { cls: 'pfc-tl-agent-count', attrs: { 'data-role': 'tl-agent-count', text: '0' } }));
    agentHead.appendChild(agentTitle);
    const agentClose = createEl(doc, 'button', {
      cls: 'pfc-tl-iconbtn',
      attrs: { type: 'button', 'data-action': 'tl-agent-close', 'aria-label': '关闭' },
    });
    agentClose.appendChild(createIcon(doc, 'x'));
    agentHead.appendChild(agentClose);
    agentPanel.appendChild(agentHead);
    agentPanel.appendChild(createEl(doc, 'div', { cls: 'pfc-tl-muted pfc-tl-ai-meta', attrs: { 'data-role': 'tl-agent-meta' } }));
    agentPanel.appendChild(createEl(doc, 'div', { cls: 'pfc-tl-muted pfc-tl-agent-schedule', attrs: { 'data-role': 'tl-agent-schedule' } }));
    agentPanel.appendChild(createEl(doc, 'div', { cls: 'pfc-tl-muted pfc-tl-agent-budget', attrs: { 'data-role': 'tl-agent-budget' } }));
    agentPanel.appendChild(createEl(doc, 'div', { cls: 'pfc-tl-ai-body', attrs: { 'data-role': 'tl-agent-body' } }));
    agentDialog.appendChild(agentPanel);
    agentModal.appendChild(agentDialog);
    root.appendChild(agentModal);

    host.appendChild(root);
  }

  private q<T extends HTMLElement = HTMLElement>(role: string): T | null {
    return this.root?.querySelector(`[data-role="${role}"]`) as T | null;
  }

  private setText(role: string, text: string): void {
    const el = this.q(role);
    if (el) el.textContent = text;
  }

  private settings() {
    return this.services.preferences.getSettings();
  }

  private async fetchJson<T>(base: string, path: string, timeoutMs = 6000): Promise<T> {
    const settings = this.settings();
    const fetchFn = (globalThis as unknown as { fetch?: typeof fetch }).fetch;
    if (typeof fetchFn !== 'function') throw new Error('当前环境不支持网络请求');
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
    try {
      const headers: Record<string, string> = { Accept: 'application/json' };
      if (settings.hubToken) headers.Authorization = `Bearer ${settings.hubToken}`;
      const resp = await fetchFn(`${base.replace(/\/+$/, '')}${path}`, {
        headers,
        signal: controller?.signal,
      });
      const data = (await resp.json().catch(() => ({}))) as unknown;
      if (!resp.ok) {
        const errObj = (data as { error?: { message?: string } })?.error;
        throw new Error(errObj?.message || `Hub 请求失败（HTTP ${resp.status}）`);
      }
      return data as T;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private async initialize(): Promise<void> {
    const settings = this.settings();
    if (this.agentOnly) {
      if (!settings.hubUrl || !settings.hubToken) {
        this.state.agent = { ...this.state.agent, status: 'error', loadedOnce: true, error: '请先在设置中配置 Hub 地址与设备 Token。' };
        this.renderAgentPanel();
        return;
      }
      await this.loadAgentProposals(true);
      return;
    }
    if (!settings.hubUrl || !settings.hubToken) {
      this.state.offlineReason = settings.hubUrl
        ? '未配置 Hub 设备 Token'
        : '未配置 Hub 地址（离线模式）';
      const latest = await this.latestArchiveDate();
      if (latest) {
        await this.loadArchive(latest);
      } else {
        this.state.error = '';
        this.state.loading = false;
        this.state.timeline = null;
        this.state.source = null;
        this.render();
      }
      return;
    }
    const today = localDateStr();
    await this.loadDate(today, true);
    void this.refreshHealthSource();
  }

  private async latestArchiveDate(): Promise<string | null> {
    const settings = this.settings();
    const folder = settings.traceFolder || 'PFC/trace';
    try {
      if (this.services.vaultFiles.list) {
        const files = await this.services.vaultFiles.list(folder);
        const latest = latestTraceDateFromFiles(files, folder);
        if (latest) return latest;
      }
    } catch {
      /* 目录不存在或适配器不支持 list，回退今天 */
    }
    return null;
  }

  private async loadDate(date: string, initial = false, manual = false): Promise<void> {
    const settings = this.settings();
    const previous = this.state.timeline;
    const previousDate = this.state.date;
    const previousSource = this.state.source;
    const sameDay = previousDate === date;
    this.state.date = date;
    // 自动刷新时不打断用户当前筛选，也不闪回骨架屏；只有切换日期/首次加载才清筛选。
    if (initial || !sameDay) this.state.filter = 'summary';
    this.state.loading = true;
    this.state.error = '';
    this.state.offlineReason = '';
    if (initial || !sameDay) this.state.archiveText = '';
    this.state.refreshError = '';
    if (initial || !sameDay || !previous) this.render();
    try {
      const base = settings.hubUrl;
      if (!base || !settings.hubToken) throw new Error('未配置 Hub 地址或设备 Token');
      const tl = await this.fetchJson<TimelineData>(base, `/api/v1/timeline/${date}${manual ? '?refresh=1' : ''}`);
      if (this.state.disposed) return;
      if (initial && (!tl.items || tl.items.length === 0)) {
        // 今天还没有事件时，自动回退到最近有数据的日期（Hub 可能已生成今天的空聚合，需跳过 items=0）。
        try {
          const latest = await this.findLatestDataDate(base);
          if (latest && latest !== date) {
            this.state.loading = false;
            await this.loadDate(latest, false);
            return;
          }
        } catch {
          /* 保留今天的空视图 */
        }
      }
      const unchanged =
        !initial &&
        !manual &&
        sameDay &&
        previousSource === 'hub' &&
        previous !== null &&
        previous.generated_at === tl.generated_at &&
        previous.next_refresh_at === tl.next_refresh_at;
      if (unchanged) {
        // 15 分钟边界聚合结果没变化：不重绘、不重写归档（避免闪烁）。
        this.state.timeline = tl;
        this.state.loading = false;
        this.state.refreshError = '';
        this.scheduleAutoRefresh();
        void this.loadAgentProposals();
        return;
      }
      this.state.timeline = tl;
      this.state.source = 'hub';
      if (initial || !sameDay) {
        this.state.facts = [];
        this.state.ai = initialAiState();
      }
      this.state.loading = false;
      this.render();
      void this.loadAgentProposals();
      void this.loadMap(date, base);
      if (settings.hubAutoArchive) await this.archiveCurrent(false);
      else this.render();
      this.scheduleAutoRefresh();
    } catch (err) {
      if (this.state.disposed) return;
      const message = err instanceof Error ? err.message : String(err);
      this.state.loading = false;
      if (!initial && previous && previousSource === 'hub' && sameDay) {
        // 自动/手动刷新失败：保留上次成功时间轴与用户筛选，不清空已有视图。
        this.state.timeline = previous;
        this.state.source = 'hub';
        this.state.refreshError = `刷新失败：${message}（保留上次数据 ${hhmm(previous.generated_at)}）`;
        this.updateBanner();
        this.scheduleAutoRefresh(60000);
        return;
      }
      this.state.offlineReason = `Hub 不可达：${message}`;
      const latest = initial ? await this.latestArchiveDate() : null;
      const archiveDate = latest || date;
      if (!(await this.loadArchive(archiveDate))) {
        this.state.timeline = null;
        this.state.source = null;
        this.state.error = `${this.state.offlineReason}，且本地没有 ${tracePathFor(settings.traceFolder, date)} 归档。`;
        this.render();
      }
    }
  }

  private async loadArchive(date: string): Promise<boolean> {
    const settings = this.settings();
    this.clearAutoTimer();
    const folder = settings.traceFolder || 'PFC/trace';
    const path = tracePathFor(folder, date);
    try {
      const content = await this.services.vaultFiles.read(path);
      if (!content) return false;
      const parsed = parseTraceMarkdown(content, date);
      const timezone = new Date().getTimezoneOffset();
      void timezone;
      if (this.state.date !== parsed.date) this.state.ai = initialAiState();
      this.state.map = initialMapState();
      this.state.date = parsed.date || date;
      this.state.timeline = {
        date: parsed.date || date,
        generated_at: parsed.generatedAt || new Date().toISOString(),
        refresh_interval_minutes: 15,
        next_refresh_at: '',
        stale: true,
        summary: {},
        items: parsed.items,
        gaps: parsed.gaps,
      };
      this.state.source = 'archive';
      this.state.facts = parsed.facts;
      this.state.filter = 'summary';
      this.state.loading = false;
      this.state.error = '';
      this.state.refreshError = '';
      this.state.archiveText = `已读取本地归档 ${path}（${parsed.source || 'local'}）`;
      this.state.timeline.summary = { sources: {} };
      this.render();
      return true;
    } catch {
      return false;
    }
  }

  private async archiveCurrent(manual: boolean): Promise<void> {
    const tl = this.state.timeline;
    if (!tl || this.state.source !== 'hub') {
      if (manual) {
        this.state.archiveText = this.state.source === 'archive' ? '当前已是本地归档，无需重复写入' : '暂无可归档的时间轴';
        this.render();
      }
      return;
    }
    const settings = this.settings();
    try {
      const tasks = this.services.taskStore.snapshot?.().tasks ?? [];
      const res = await writeTraceArchive(
        this.services.vaultFiles,
        settings.traceFolder || 'PFC/trace',
        tl.date,
        tl,
        tasks,
      );
      this.state.archiveText = `${res.changed ? '已写入' : '无变化，跳过重写'}：${res.path}`;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.state.archiveText = `归档失败：${message}`;
    }
    this.render();
  }

  private scheduleAutoRefresh(retryDelayMs = 0): void {
    this.clearAutoTimer();
    if (this.state.disposed || this.state.source !== 'hub' || !this.state.timeline) return;
    if (this.state.date !== localDateStr()) return;
    if (this.docEl && this.docEl.visibilityState === 'hidden') return;
    const next = Date.parse(this.state.timeline.next_refresh_at || '');
    if (!Number.isFinite(next) && !retryDelayMs) return;
    const delay = retryDelayMs > 0
      ? retryDelayMs
      : Math.max(15000, Math.min(next - Date.now() + 3000, 60 * 60 * 1000));
    this.state.autoTimer = setTimeout(() => {
      if (this.state.disposed) return;
      if (this.docEl && this.docEl.visibilityState === 'hidden') {
        this.state.autoTimer = null;
        return;
      }
      void this.loadDate(this.state.date, false);
    }, delay);
  }

  private handleInput(ev: Event): void {
    const target = ev.target as HTMLElement | null;
    if (target && target.dataset && target.dataset.role === 'tl-ai-input') {
      this.state.ai.userInput = (target as HTMLTextAreaElement).value;
    }
    if (target && target.dataset && target.dataset.role === 'tl-agent-client-name') {
      this.state.agent.externalDraftName = (target as HTMLInputElement).value.slice(0, 60);
    }
  }

  private handleClick(ev: MouseEvent): void {
    const target = ev.target as Element | null;
    const actionEl = target && typeof target.closest === 'function'
      ? (target.closest('[data-action]') as HTMLElement | null)
      : null;
    if (!actionEl) return;
    const action = actionEl.dataset.action;
    if (action === 'tl-prev') {
      void this.loadDate(shiftDate(this.state.date, -1), false);
      return;
    }
    if (action === 'tl-next') {
      void this.loadDate(shiftDate(this.state.date, 1), false);
      return;
    }
    if (action === 'tl-latest') {
      void this.goLatest();
      return;
    }
    if (action === 'tl-refresh') {
      void this.loadDate(this.state.date, false, true);
      return;
    }
    if (action === 'tl-health-open') {
      void this.openHealthModal();
      return;
    }
    if (action === 'tl-health-close') {
      this.closeHealthModal();
      return;
    }
    if (action === 'tl-agent-open') {
      this.openAgentModal();
      return;
    }
    if (action === 'tl-agent-close') {
      this.closeAgentModal();
      return;
    }
    if (action === 'tl-agent-modal-close') {
      if (target === actionEl) this.closeAgentModal();
      return;
    }
    if (action === 'tl-archive') {
      void this.archiveCurrent(true);
      return;
    }
    if (action === 'tl-open-hub-settings') {
      this.services.openPluginSettings?.();
      return;
    }
    if (action === 'tl-open-todo') {
      this.onOpenTodo?.();
      return;
    }
    if (action === 'tl-filter') {
      this.state.filter = actionEl.dataset.filter || 'all';
      this.render();
      return;
    }
    if (action === 'tl-health-connect') {
      void this.connectXiaomi();
      return;
    }
    if (action === 'tl-health-sync') {
      void this.syncHealthNow();
      return;
    }
    if (action === 'tl-health-cancel') {
      this.cancelXiaomi();
      return;
    }
    if (action === 'tl-ai-kind') {
      const rawKind = actionEl.dataset.kind;
      const kind: AiRequestKind =
        rawKind === 'brief' || rawKind === 'quick_capture' || rawKind === 'weekly_review' ? rawKind : 'adjust';
      if (kind !== this.state.ai.requestKind) {
        this.state.ai = { ...initialAiState(), requestKind: kind };
        this.renderAiPanel();
      }
      return;
    }
    if (action === 'tl-ai-generate') {
      void this.generateAi(actionEl.dataset.force === '1');
      return;
    }
    if (action === 'tl-ai-accept') {
      void this.decideAi(actionEl.dataset.proposalId || '', 'accept');
      return;
    }
    if (action === 'tl-ai-reject') {
      void this.decideAi(actionEl.dataset.proposalId || '', 'reject');
      return;
    }
    if (action === 'tl-ai-undo') {
      void this.decideAi(actionEl.dataset.proposalId || '', 'undo');
      return;
    }
    if (action === 'tl-agent-refresh') {
      void this.loadAgentProposals(true, true);
      return;
    }
    if (action === 'tl-agent-generate') {
      void this.generateAgentPlan();
      return;
    }
    if (action === 'tl-agent-accept') {
      void this.decideAgent(actionEl.dataset.proposalId || '', 'accept');
      return;
    }
    if (action === 'tl-agent-force') {
      void this.decideAgent(actionEl.dataset.proposalId || '', 'accept', true);
      return;
    }
    if (action === 'tl-agent-reject') {
      void this.decideAgent(actionEl.dataset.proposalId || '', 'reject');
      return;
    }
    if (action === 'tl-agent-undo') {
      void this.undoAgent(actionEl.dataset.proposalId || '');
      return;
    }
    if (action === 'tl-agent-client-create') {
      void this.createExternalAgent();
      return;
    }
    if (action === 'tl-agent-prompt-copy') {
      void this.copyExternalAgentPrompt();
      return;
    }
    if (action === 'tl-agent-client-revoke') {
      void this.revokeExternalAgent(actionEl.dataset.clientId || '');
      return;
    }
  }

  private async generateAi(force: boolean): Promise<void> {
    const settings = this.settings();
    const tl = this.state.timeline;
    const kind = this.state.ai.requestKind;
    if (!tl) {
      this.state.ai = { ...this.state.ai, status: 'error', error: '暂无可分析的时间轴数据' };
      this.renderAiPanel();
      return;
    }
    if (!settings.aiEnabled) {
      this.state.ai = { ...this.state.ai, status: 'error', error: '未启用按需 AI：请到设置 → 按需 AI 开启并配置接口。已保留确定性摘要。' };
      this.renderAiPanel();
      return;
    }
    if (!settings.aiBaseUrl) {
      this.state.ai = { ...this.state.ai, status: 'error', error: '未配置 AI 接口地址：请到设置 → 按需 AI 填写 OpenAI 兼容地址。' };
      this.renderAiPanel();
      return;
    }
    const now = new Date();
    const tasks = this.services.taskStore.snapshot?.().tasks ?? [];
    const userInput = (this.state.ai.userInput || '').trim();
    if (kind === 'quick_capture' && !userInput) {
      this.state.ai = { ...this.state.ai, status: 'error', error: '请输入一句话（≤500 字），例如“明天下午三点前交周报，顺便把下周计划拆出来”。' };
      this.renderAiPanel();
      return;
    }
    let extraDays: TimelineData[] = [];
    if (kind === 'weekly_review' && this.state.source === 'hub' && settings.hubUrl) {
      const base = new Date(`${tl.date}T12:00:00`);
      if (!Number.isNaN(base.getTime())) {
        const dates: string[] = [];
        for (let i = 1; i <= 6; i += 1) {
          dates.push(localDateStr(new Date(base.getFullYear(), base.getMonth(), base.getDate() - i)));
        }
        const fetched = await Promise.allSettled(
          dates.map((d) => this.fetchJson<TimelineData>(settings.hubUrl, `/api/v1/timeline/${d}`, 6000)),
        );
        extraDays = fetched
          .filter((r): r is PromiseFulfilledResult<TimelineData> => r.status === 'fulfilled' && Boolean(r.value && Array.isArray(r.value.items)))
          .map((r) => r.value);
        if (this.state.disposed) return;
      }
    }
    const context = buildAiContext(tl, tasks, kind, now, { userInput, extraDays });
    const hash = aiContextHash(context);
    const fastKind = kind === 'brief' || kind === 'quick_capture';
    const model = fastKind
      ? (settings.aiModelFast || settings.aiModelSmart || 'gpt-4o-mini')
      : (settings.aiModelSmart || settings.aiModelFast || 'gpt-4o');
    const reasoningEffort = fastKind
      ? (settings.aiReasoningEffortFast ?? settings.aiReasoningEffort ?? 'default')
      : (settings.aiReasoningEffortSmart ?? settings.aiReasoningEffort ?? 'default');
    const cacheKey = `${hash}:${model}:${reasoningEffort}:${kind}`;
    const contextText = kind === 'quick_capture'
      ? `仅发送：输入的一句话（≤500 字）+ ${context.tasks.length} 个任务白名单字段（不含录音/备注/附件）`
      : kind === 'weekly_review'
        ? `仅发送：${(context.period_days ?? [tl.date]).length} 天摘要 + ${context.timeline_items.length} 条非录音事件 + ${context.tasks.length} 个任务（不含录音/备注/附件）`
        : `仅发送：摘要 + ${context.timeline_items.length} 条非录音事件 + ${context.tasks.length} 个任务（不含录音/备注/附件）`;
    const cached = this.aiCache.get(cacheKey);
    const usedNow = effectiveUsageCount(settings.aiUsageDate, settings.aiUsageCount, now);
    if (!force && cached && now.getTime() - cached.generatedAt < AI_PROPOSAL_TTL_MS) {
      this.state.ai = {
        ...initialAiState(),
        requestKind: kind,
        status: 'ready',
        proposals: cached.proposals,
        cacheHit: true,
        expiresAt: cached.generatedAt + AI_PROPOSAL_TTL_MS,
        contextText,
        used: usedNow,
      };
      this.renderAiPanel();
      return;
    }
    const budget = Math.max(1, Math.floor(settings.aiDailyBudget || 1));
    if (!canUseAiBudget(settings.aiUsageDate, settings.aiUsageCount, budget, now)) {
      this.state.ai = {
        ...this.state.ai,
        status: 'error',
        proposals: [],
        cacheHit: false,
        error: `今日 AI 预算已用完（${usedNow}/${budget} 次），已回退到确定性摘要。`,
      };
      this.renderAiPanel();
      return;
    }
    this.state.ai = {
      ...initialAiState(),
      requestKind: kind,
      status: 'loading',
      contextText,
      used: usedNow,
    };
    this.renderAiPanel();
    try {
      const res = await requestAiProposals({
        baseUrl: settings.aiBaseUrl,
        apiKey: settings.aiApiKey,
        model,
        kind,
        timeline: tl,
        tasks,
        ...(kind === 'quick_capture' ? { userInput } : {}),
        extraDays,
        now,
        reasoningEffort,
      });
      if (this.state.disposed) return;
      this.aiCache.set(cacheKey, { proposals: res.proposals, generatedAt: now.getTime() });
      const nextCount = usedNow + 1;
      try {
        await this.services.preferences.updateSettings({
          aiUsageDate: localUsageDate(now),
          aiUsageCount: nextCount,
        });
      } catch {
        // 预算计数写失败不影响本次已拿到的提案
      }
      this.state.ai = {
        ...initialAiState(),
        requestKind: kind,
        status: 'ready',
        proposals: res.proposals,
        cacheHit: false,
        expiresAt: now.getTime() + AI_PROPOSAL_TTL_MS,
        contextText: kind === 'quick_capture'
          ? `仅发送：输入的一句话（≤500 字）+ ${res.context.tasks.length} 个任务白名单字段（不含录音/备注/附件）`
          : kind === 'weekly_review'
            ? `仅发送：${(res.context.period_days ?? [tl.date]).length} 天摘要 + ${res.context.timeline_items.length} 条非录音事件 + ${res.context.tasks.length} 个任务（不含录音/备注/附件）`
            : `仅发送：摘要 + ${res.context.timeline_items.length} 条非录音事件 + ${res.context.tasks.length} 个任务（不含录音/备注/附件）`,
        used: nextCount,
      };
      this.renderAiPanel();
    } catch (err) {
      if (this.state.disposed) return;
      const message = err instanceof Error ? err.message : String(err);
      this.state.ai = {
        ...initialAiState(),
        requestKind: kind,
        status: 'error',
        error: `AI 暂不可用：${message}（已显示确定性摘要）`,
        contextText,
        used: usedNow,
      };
      this.renderAiPanel();
    }
  }

  private async decideAi(proposalId: string, action: 'accept' | 'reject' | 'undo'): Promise<void> {
    const ai = this.state.ai;
    const proposal = ai.proposals.find((p) => p.id === proposalId);
    if (!proposal) return;
    const existing = ai.decisions[proposalId];
    if (action === 'reject') {
      if (existing?.status === 'accepted') return;
      this.state.ai = {
        ...ai,
        notice: '已拒绝该建议（未修改任何文件）',
        error: '',
        decisions: { ...ai.decisions, [proposalId]: { status: 'rejected', at: Date.now() } },
      };
      this.renderAiPanel();
      return;
    }
    if (action === 'accept') {
      if (existing?.status === 'accepted') return;
      if (ai.expiresAt > 0 && Date.now() > ai.expiresAt) {
        this.state.ai = { ...ai, error: '', notice: '提案已过期，请重新生成后再应用。' };
        this.renderAiPanel();
        return;
      }
      const taskStore = this.services.taskStore;
      try {
        if (proposal.kind === 'advice') {
          this.state.ai = {
            ...ai,
            error: '',
            notice: '已采纳建议（仅记录，不修改任何文件）',
            decisions: { ...ai.decisions, [proposalId]: { status: 'accepted', at: Date.now() } },
          };
        } else if (proposal.kind === 'create_task') {
          const p: AiPatch = proposal.patch ?? {};
          const input: NewTaskInput = { title: p.title || proposal.title };
          if (p.scheduled !== undefined) input.scheduled = p.scheduled;
          if (p.scheduledTime !== undefined) input.scheduledTime = p.scheduledTime;
          if (p.due !== undefined) input.due = p.due;
          if (p.dueTime !== undefined) input.dueTime = p.dueTime;
          if (p.priority !== undefined) input.priority = p.priority;
          if (p.project !== undefined) input.project = p.project;
          if (p.tags !== undefined) input.tags = p.tags;
          if (p.timeEstimate !== undefined) input.timeEstimate = p.timeEstimate;
          const added = await taskStore.addTask(input);
          this.state.ai = {
            ...ai,
            error: '',
            notice: '已新建任务并写入 Vault（可撤销）',
            decisions: {
              ...ai.decisions,
              [proposalId]: { status: 'accepted', createdId: added.task.pfcId, at: Date.now() },
            },
          };
          this.services.refreshTaskViews?.();
        } else {
          const taskId = proposal.task_id || '';
          const task = taskStore.snapshot().tasks.find((t) => t.pfcId === taskId);
          if (!task) throw new Error('目标任务不存在或已被删除');
          const patch = proposal.patch as TaskPatch;
          if (!patch) throw new Error('提案缺少可应用的修改');
          const previous: Partial<Task> = {};
          for (const key of Object.keys(patch) as (keyof TaskPatch)[]) {
            (previous as Record<string, unknown>)[key] = (task as unknown as Record<string, unknown>)[key];
          }
          await taskStore.updateTask(taskId, patch);
          this.state.ai = {
            ...ai,
            error: '',
            notice: '已应用提案并写入 Vault（可撤销）',
            decisions: {
              ...ai.decisions,
              [proposalId]: { status: 'accepted', previous, at: Date.now() },
            },
          };
          this.services.refreshTaskViews?.();
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        this.state.ai = { ...ai, notice: '', error: `应用失败：${message}` };
      }
      this.renderAiPanel();
      return;
    }
    // undo
    if (!existing || existing.status !== 'accepted') return;
    const taskStore = this.services.taskStore;
    try {
      if (proposal.kind === 'create_task' && existing.createdId) {
        await taskStore.deleteTask(existing.createdId);
      } else if (proposal.kind !== 'advice' && existing.previous && proposal.task_id) {
        await taskStore.updateTask(proposal.task_id, existing.previous as TaskPatch);
      }
      this.state.ai = {
        ...ai,
        error: '',
        notice: '已撤销上一次应用（任务文件已恢复）',
        decisions: { ...ai.decisions, [proposalId]: { ...existing, status: 'undone', at: Date.now() } },
      };
      this.services.refreshTaskViews?.();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.state.ai = { ...ai, notice: '', error: `撤销失败：${message}` };
    }
    this.renderAiPanel();
  }

  private async loadAgentProposals(showLoading = false, manual = false): Promise<void> {
    const settings = this.settings();
    if (!settings.hubUrl || !settings.hubToken) {
      if (manual) {
        this.state.agent = { ...this.state.agent, error: '请先在设置中配置 Hub 地址与设备 Token。', notice: '' };
        this.renderAgentPanel();
      }
      return;
    }
    if (this.state.source === 'archive') {
      if (manual) {
        this.state.agent = { ...this.state.agent, status: 'error', error: '当前为离线归档模式：连接 Hub 后才能读取 Agent 建议。', notice: '' };
        this.renderAgentPanel();
      }
      return;
    }
    if (showLoading || !this.state.agent.loadedOnce) {
      this.state.agent = { ...this.state.agent, status: 'loading', error: '' };
      this.renderAgentPanel();
    }
    try {
      const [inbox, statusInfo, appliedInbox, externalClients] = await Promise.all([
        fetchAgentProposals(settings.hubUrl, settings.hubToken),
        fetchAgentStatus(settings.hubUrl, settings.hubToken),
        fetchAppliedAgentProposals(settings.hubUrl, settings.hubToken, 5).catch(() => null),
        fetchExternalAgentClients(settings.hubUrl, settings.hubToken).catch(() => null),
      ]);
      if (this.state.disposed) return;
      const decisions = this.state.agent.decisions;
      const visible = inbox.proposals.filter((p) => !decisions[p.id] && !isAgentProposalExpired(p));
      const blocked = new Set(
        Object.entries(decisions).filter(([, d]) => d.status === 'undone').map(([id]) => id),
      );
      let recentApplied: AgentProposal[];
      if (appliedInbox) {
        const fetched = appliedInbox.proposals.filter(
          (p) => p.status === 'applied' && isAgentProposalUndoable(p) && !blocked.has(p.id),
        );
        const ids = new Set(fetched.map((p) => p.id));
        const localExtra = this.state.agent.recentApplied.filter(
          (p) => !ids.has(p.id) && !blocked.has(p.id) && decisions[p.id]?.status === 'accepted' && isAgentProposalUndoable(p),
        );
        recentApplied = [...localExtra, ...fetched].slice(0, 5);
      } else {
        recentApplied = this.state.agent.recentApplied.filter((p) => !blocked.has(p.id)).slice(0, 5);
      }
      this.state.agent = {
        ...this.state.agent,
        status: 'ready',
        loadedOnce: true,
        proposals: visible,
        recentApplied,
        counts: inbox.counts,
        statusInfo: statusInfo ?? this.state.agent.statusInfo,
        externalClients: externalClients ?? this.state.agent.externalClients,
        error: '',
        notice: manual ? '已刷新 Agent 建议' : this.state.agent.notice,
      };
      await this.syncPendingAgentDecisions();
      this.notifyAgentPending(visible.length);
      this.renderAgentPanel();
    } catch (err) {
      if (this.state.disposed) return;
      const message = err instanceof Error ? err.message : String(err);
      this.state.agent = {
        ...this.state.agent,
        status: this.state.agent.loadedOnce || this.state.agent.proposals.length > 0 ? 'ready' : 'error',
        error: `读取 Agent 建议失败：${message}`,
      };
      this.renderAgentPanel();
    }
  }

  private async syncPendingAgentDecisions(): Promise<void> {
    const settings = this.settings();
    if (!settings.hubUrl || !settings.hubToken) return;
    const pending = Object.entries(this.state.agent.decisions).filter(([, d]) => !d.synced);
    if (pending.length === 0) {
      if (this.state.agent.error.startsWith('有 ') && this.state.agent.error.includes('尚未同步')) {
        this.state.agent = { ...this.state.agent, error: '' };
      }
      return;
    }
    let failed = 0;
    for (const [id, decision] of pending) {
      try {
        const hubDecision = decision.status === 'accepted' ? 'applied' : decision.status === 'undone' ? 'undone' : 'rejected';
        await submitAgentDecision(settings.hubUrl, settings.hubToken, id, hubDecision);
        if (this.state.disposed) return;
        const cur = this.state.agent.decisions[id];
        if (cur) {
          this.state.agent = {
            ...this.state.agent,
            decisions: { ...this.state.agent.decisions, [id]: { ...cur, synced: true } },
          };
        }
      } catch (err) {
        if (this.state.disposed) return;
        const msg = err instanceof Error ? err.message : String(err);
        if (/过期|已处于|不存在|expired|无法自动撤销|未保存基线/i.test(msg)) {
          const cur = this.state.agent.decisions[id];
          if (cur) {
            this.state.agent = {
              ...this.state.agent,
              decisions: { ...this.state.agent.decisions, [id]: { ...cur, synced: true } },
            };
          }
        } else {
          failed += 1;
        }
      }
    }
    if (!this.state.disposed && failed > 0) {
      this.state.agent = { ...this.state.agent, error: `有 ${failed} 条决定尚未同步到 Hub，下次刷新时会自动重试。` };
    }
  }

  private async generateAgentPlan(): Promise<void> {
    const settings = this.settings();
    if (!settings.hubUrl || !settings.hubToken) {
      this.state.agent = { ...this.state.agent, status: 'error', error: '请先在设置中配置 Hub 地址与设备 Token。', notice: '' };
      this.renderAgentPanel();
      return;
    }
    if (this.state.source === 'archive') {
      this.state.agent = { ...this.state.agent, error: '当前为离线归档模式：连接 Hub 后才能生成安排草案。', notice: '' };
      this.renderAgentPanel();
      return;
    }
    if (this.state.agent.generating) return;
    this.state.agent = { ...this.state.agent, generating: true, error: '', notice: '' };
    this.renderAgentPanel();
    try {
      const res = await generateAgentDayPlan(settings.hubUrl, settings.hubToken, this.state.date);
      if (this.state.disposed) return;
      const limitedNote = res.limited ? '（待确认已达上限，其余未生成）' : '';
      const notice = res.created > 0
        ? `已生成 ${res.created} 条安排建议${res.deduped > 0 ? `（${res.deduped} 条已存在）` : ''}${limitedNote}`
        : res.deduped > 0
          ? `规则生成的 ${res.deduped} 条建议已在待确认列表中，无需重复生成${limitedNote}`
          : '规则检查后没有新的安排建议（今天已有安排或暂无待办）。';
      this.state.agent = { ...this.state.agent, generating: false, notice };
      await this.loadAgentProposals(false);
      if (this.state.disposed) return;
      this.state.agent = { ...this.state.agent, error: '', notice };
      this.renderAgentPanel();
    } catch (err) {
      if (this.state.disposed) return;
      const message = err instanceof Error ? err.message : String(err);
      this.state.agent = { ...this.state.agent, generating: false, error: `生成失败：${message}`, notice: '' };
      this.renderAgentPanel();
    }
  }

  private async decideAgent(proposalId: string, action: 'accept' | 'reject', force = false): Promise<void> {
    const agent = this.state.agent;
    if (agent.busyId) return;
    const proposal = agent.proposals.find((p) => p.id === proposalId);
    if (!proposal) return;
    if (isAgentProposalExpired(proposal)) {
      const remaining = agent.proposals.filter((p) => p.id !== proposalId);
      this.state.agent = {
        ...agent,
        proposals: remaining,
        error: '提案已过期，已从列表移除。',
        notice: '',
      };
      this.notifyAgentPending(remaining.length);
      this.renderAgentPanel();
      return;
    }
    const settings = this.settings();
    if (!settings.hubUrl || !settings.hubToken) {
      this.state.agent = { ...agent, error: '未配置 Hub，无法同步决定。', notice: '' };
      this.renderAgentPanel();
      return;
    }
    if (action === 'reject') {
      const remaining = agent.proposals.filter((p) => p.id !== proposalId);
      this.state.agent = {
        ...agent,
        proposals: remaining,
        decisions: { ...agent.decisions, [proposalId]: { status: 'rejected', synced: false, at: Date.now() } },
        error: '',
        notice: '已拒绝该建议（未修改任何文件）',
      };
      this.notifyAgentPending(remaining.length);
      this.renderAgentPanel();
      await this.syncPendingAgentDecisions();
      if (!this.state.disposed) this.renderAgentPanel();
      return;
    }
    this.state.agent = { ...agent, busyId: proposalId, error: '', notice: '' };
    this.renderAgentPanel();
    const taskStore = this.services.taskStore;
    let notice = '';
    try {
      if (proposal.kind === 'advice') {
        notice = '已采纳建议（仅记录，不修改任何文件）';
      } else if (proposal.kind === 'create_task') {
        const p = proposal.patch ?? {};
        const input: NewTaskInput = { title: p.title || proposal.title };
        if (p.scheduled !== undefined) input.scheduled = p.scheduled;
        if (p.scheduledTime !== undefined) input.scheduledTime = p.scheduledTime;
        if (p.due !== undefined) input.due = p.due;
        if (p.dueTime !== undefined) input.dueTime = p.dueTime;
        if (p.priority !== undefined) input.priority = p.priority;
        if (p.project !== undefined) input.project = p.project;
        if (p.tags !== undefined) input.tags = p.tags;
        if (p.timeEstimate !== undefined) input.timeEstimate = p.timeEstimate;
        await taskStore.addTask(input);
        notice = '已新建任务并写入 Vault';
      } else {
        const taskId = proposal.task_id || '';
        const task = (taskStore.snapshot?.().tasks ?? []).find((t) => t.pfcId === taskId);
        if (!task) throw new Error('目标任务不存在或已被删除');
        const conflicts = findAgentProposalConflict(proposal, [task]);
        if (conflicts.length > 0 && !force) {
          const detail = conflicts.map((c) => `${c.label}：生成时为 ${c.base}，当前为 ${c.current}`).join('；');
          this.state.agent = {
            ...this.state.agent,
            busyId: '',
            error: `提案生成后任务已被修改（${detail}），未写入 Vault。请确认后点「仍然写入」或「拒绝」。`,
            notice: '',
          };
          this.renderAgentPanel();
          return;
        }
        const patch = proposal.patch as TaskPatch | null;
        if (!patch || Object.keys(patch).length === 0) throw new Error('提案缺少可应用的修改');
        await taskStore.updateTask(taskId, patch);
        notice = force ? '已按你的确认覆盖写入 Vault' : '已应用提案并写入 Vault';
      }
    } catch (err) {
      if (this.state.disposed) return;
      const message = err instanceof Error ? err.message : String(err);
      this.state.agent = { ...this.state.agent, busyId: '', error: `应用失败：${message}`, notice: '' };
      this.renderAgentPanel();
      return;
    }
    if (this.state.disposed) return;
    const cur = this.state.agent;
    const remaining = cur.proposals.filter((p) => p.id !== proposalId);
    const appliedProposal: AgentProposal = { ...proposal, status: 'applied', decided_at: new Date().toISOString() };
    const recentApplied = isAgentProposalUndoable(appliedProposal)
      ? [appliedProposal, ...cur.recentApplied.filter((p) => p.id !== proposalId)].slice(0, 5)
      : cur.recentApplied;
    this.state.agent = {
      ...cur,
      busyId: '',
      proposals: remaining,
      recentApplied,
      decisions: { ...cur.decisions, [proposalId]: { status: 'accepted', synced: false, at: Date.now() } },
      error: '',
      notice,
    };
    this.notifyAgentPending(remaining.length);
    this.services.refreshTaskViews?.();
    await this.syncPendingAgentDecisions();
    if (this.state.disposed) return;
    this.renderAgentPanel();
  }

  private async undoAgent(proposalId: string): Promise<void> {
    const agent = this.state.agent;
    if (agent.busyId) return;
    const proposal = agent.recentApplied.find((p) => p.id === proposalId);
    if (!proposal) return;
    const assessment = assessAgentProposalUndo(proposal, this.services.taskStore.snapshot?.().tasks ?? []);
    if (!assessment.ok) {
      let message = '该提案缺少完整基线快照，无法自动撤销，请手动调整任务。';
      if (assessment.reason === 'task_missing') {
        message = '目标任务已不存在，无需撤销。';
      } else if (assessment.reason === 'task_changed') {
        const detail = assessment.conflicts
          .map((c) => `${c.label}：应用后为 ${c.base}，当前为 ${c.current}`)
          .join('；');
        message = `任务在应用后又被修改（${detail}），已暂停自动撤销，以免覆盖你的最新修改。`;
      }
      this.state.agent = { ...agent, error: message, notice: '' };
      this.renderAgentPanel();
      return;
    }
    const settings = this.settings();
    if (!settings.hubUrl || !settings.hubToken) {
      this.state.agent = { ...agent, error: '未配置 Hub，无法同步撤销。', notice: '' };
      this.renderAgentPanel();
      return;
    }
    if (!assessment.patch || !proposal.task_id) return;
    this.state.agent = { ...agent, busyId: proposalId, error: '', notice: '' };
    this.renderAgentPanel();
    try {
      await this.services.taskStore.updateTask(proposal.task_id, assessment.patch as TaskPatch);
    } catch (err) {
      if (this.state.disposed) return;
      const message = err instanceof Error ? err.message : String(err);
      this.state.agent = { ...this.state.agent, busyId: '', error: `撤销失败：${message}`, notice: '' };
      this.renderAgentPanel();
      return;
    }
    if (this.state.disposed) return;
    const cur = this.state.agent;
    this.state.agent = {
      ...cur,
      busyId: '',
      recentApplied: cur.recentApplied.filter((p) => p.id !== proposalId),
      decisions: { ...cur.decisions, [proposalId]: { status: 'undone', synced: false, at: Date.now() } },
      error: '',
      notice: '已撤销并恢复任务原值',
    };
    this.services.refreshTaskViews?.();
    await this.syncPendingAgentDecisions();
    if (this.state.disposed) return;
    this.renderAgentPanel();
  }

  private async createExternalAgent(): Promise<void> {
    const settings = this.settings();
    const active = this.state.agent;
    if (!settings.hubUrl || !settings.hubToken || active.externalBusy) return;
    const name = (active.externalDraftName || '').trim().slice(0, 60) || '外部 Agent';
    this.state.agent = { ...active, externalBusy: true, error: '', notice: '' };
    this.renderAgentPanel();
    try {
      const created = await createExternalAgentClient(settings.hubUrl, settings.hubToken, name);
      if (this.state.disposed) return;
      const clients = await fetchExternalAgentClients(settings.hubUrl, settings.hubToken).catch(() => null);
      const cur = this.state.agent;
      const merged = clients ?? [
        created.client,
        ...cur.externalClients.filter((c) => c.id !== created.client.id),
      ];
      this.state.agent = {
        ...cur,
        externalBusy: false,
        externalToken: created.token,
        externalClientId: created.client.id,
        externalClientName: created.client.name,
        externalNotice: created.notice,
        externalDraftName: '',
        externalClients: merged,
        error: '',
        notice: `已为「${created.client.name}」生成专用 Agent 令牌，请复制下方个人 Agent 指令（令牌只显示这一次）`,
      };
      this.renderAgentPanel();
    } catch (err) {
      if (this.state.disposed) return;
      const message = err instanceof Error ? err.message : String(err);
      this.state.agent = {
        ...this.state.agent,
        externalBusy: false,
        error: `生成外部 Agent 令牌失败：${message}`,
        notice: '',
      };
      this.renderAgentPanel();
    }
  }

  private async copyExternalAgentPrompt(): Promise<void> {
    const ta = this.q('tl-agent-prompt') as HTMLTextAreaElement | null;
    if (!ta || !ta.value) return;
    let copied = false;
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(ta.value);
        copied = true;
      }
    } catch {
      copied = false;
    }
    if (!copied) {
      try {
        ta.focus();
        ta.select();
        copied = Boolean(ta.ownerDocument.execCommand('copy'));
      } catch {
        copied = false;
      }
    }
    if (this.state.disposed) return;
    this.state.agent = copied
      ? { ...this.state.agent, notice: '已复制个人 Agent 指令（含专用令牌，请勿发到公开群聊）', error: '' }
      : { ...this.state.agent, error: '复制失败：请手动选中命令文本框内容复制。', notice: '' };
    this.renderAgentPanel();
  }

  private async revokeExternalAgent(clientId: string): Promise<void> {
    const settings = this.settings();
    const active = this.state.agent;
    if (!clientId || !settings.hubUrl || !settings.hubToken || active.externalBusy) return;
    const target = active.externalClients.find((c) => c.id === clientId);
    this.state.agent = { ...active, externalBusy: true, error: '', notice: '' };
    this.renderAgentPanel();
    try {
      await revokeExternalAgentClient(settings.hubUrl, settings.hubToken, clientId);
      if (this.state.disposed) return;
      const clients = await fetchExternalAgentClients(settings.hubUrl, settings.hubToken).catch(() => null);
      const cur = this.state.agent;
      const same = cur.externalClientId === clientId;
      this.state.agent = {
        ...cur,
        externalBusy: false,
        externalClients: clients ?? cur.externalClients.filter((c) => c.id !== clientId),
        externalToken: same ? null : cur.externalToken,
        externalClientId: same ? null : cur.externalClientId,
        externalClientName: same ? null : cur.externalClientName,
        externalNotice: same ? '' : cur.externalNotice,
        error: '',
        notice: `已撤销外部 Agent「${target?.name || clientId}」的令牌，旧令牌立即失效`,
      };
      this.renderAgentPanel();
    } catch (err) {
      if (this.state.disposed) return;
      const message = err instanceof Error ? err.message : String(err);
      this.state.agent = {
        ...this.state.agent,
        externalBusy: false,
        error: `撤销外部 Agent 失败：${message}`,
        notice: '',
      };
      this.renderAgentPanel();
    }
  }

  private buildExternalAgentSection(doc: Document): HTMLElement {
    const agent = this.state.agent;
    const settings = this.settings();
    const details = createEl(doc, 'details', {
      cls: 'pfc-tl-agent-external',
      attrs: { 'data-role': 'tl-agent-external' },
    }) as HTMLDetailsElement;
    details.open = Boolean(agent.externalToken) || agent.externalClients.length > 0 || Boolean(agent.error && agent.error.includes('外部 Agent'));
    details.appendChild(createEl(doc, 'summary', {
      cls: 'pfc-tl-agent-external-summary',
      text: `外部 Agent 接入（豆包工作 / WorkBuddy）${agent.externalClients.length > 0 ? ` · ${agent.externalClients.length}` : ''}`,
    }));
    details.appendChild(createEl(doc, 'div', {
      cls: 'pfc-tl-muted pfc-tl-agent-external-hint',
      text: '签发令牌后，豆包工作 / WorkBuddy 等个人 Agent 可在对话中主动管理待办，也可定时读取上下文并提交提案。',
    }));
    const createRow = createEl(doc, 'div', { cls: 'pfc-tl-agent-external-row' });
    const nameInput = createEl(doc, 'input', {
      cls: 'pfc-tl-agent-external-name',
      attrs: {
        type: 'text',
        'data-role': 'tl-agent-client-name',
        placeholder: '如：豆包工作 / WorkBuddy',
        maxlength: '60',
      },
    }) as HTMLInputElement;
    nameInput.value = agent.externalDraftName || '';
    createRow.appendChild(nameInput);
    const createBtn = createEl(doc, 'button', {
      cls: 'pfc-tl-btn pfc-tl-btn--sm pfc-tl-btn--primary',
      text: agent.externalBusy ? '处理中…' : '生成接入令牌',
      attrs: { type: 'button', 'data-action': 'tl-agent-client-create' },
    }) as HTMLButtonElement;
    createBtn.disabled = agent.externalBusy;
    createRow.appendChild(createBtn);
    details.appendChild(createRow);

    if (agent.externalToken) {
      const notice = createEl(doc, 'div', {
        cls: 'pfc-tl-ai-notice',
        attrs: { 'data-role': 'tl-agent-token-notice' },
        text: agent.externalNotice || '专用 Agent 令牌只显示这一次，请立即复制个人 Agent 指令；刷新面板后不会回显。',
      });
      details.appendChild(notice);
      const prompt = buildExternalAgentPrompt({
        hubUrl: settings.hubUrl,
        token: agent.externalToken,
        agentName: agent.externalClientName || '外部 Agent',
      });
      const promptBox = createEl(doc, 'textarea', {
        cls: 'pfc-tl-agent-prompt',
        attrs: {
          readonly: 'readonly',
          rows: '10',
          'data-role': 'tl-agent-prompt',
          'aria-label': '个人 Agent 接入指令',
        },
      }) as HTMLTextAreaElement;
      promptBox.value = prompt;
      details.appendChild(promptBox);
      const copyRow = createEl(doc, 'div', { cls: 'pfc-tl-ai-actions' });
      const copyBtn = createEl(doc, 'button', {
        cls: 'pfc-tl-btn pfc-tl-btn--sm pfc-tl-btn--primary',
        text: '复制指令',
        attrs: { type: 'button', 'data-action': 'tl-agent-prompt-copy' },
      }) as HTMLButtonElement;
      copyBtn.disabled = agent.externalBusy;
      copyRow.appendChild(copyBtn);
      copyRow.appendChild(createEl(doc, 'span', {
        cls: 'pfc-tl-muted pfc-tl-agent-external-hint',
        text: '粘贴到个人 Agent 的 Skill / 长期指令或定时任务提示词（建议每天 06:30）。',
      }));
      details.appendChild(copyRow);
    }

    const list = createEl(doc, 'div', {
      cls: 'pfc-tl-agent-clients',
      attrs: { 'data-role': 'tl-agent-clients' },
    });
    if (agent.externalClients.length === 0) {
      list.appendChild(createEl(doc, 'div', { cls: 'pfc-tl-muted', text: '尚未接入外部 Agent' }));
    } else {
      const fmtClientTime = (iso: string | null): string => {
        if (!iso) return '尚未使用';
        const dt = new Date(iso);
        if (Number.isNaN(dt.getTime())) return iso;
        return `${dt.getFullYear()}-${pad2(dt.getMonth() + 1)}-${pad2(dt.getDate())} ${pad2(dt.getHours())}:${pad2(dt.getMinutes())}`;
      };
      for (const client of agent.externalClients) {
        const row = createEl(doc, 'div', {
          cls: 'pfc-tl-agent-client',
          attrs: { 'data-agent-client-id': client.id },
        });
        const info = createEl(doc, 'div', { cls: 'pfc-tl-agent-client-info' });
        info.appendChild(createEl(doc, 'div', { cls: 'pfc-tl-agent-client-name', text: client.name }));
        info.appendChild(createEl(doc, 'div', {
          cls: 'pfc-tl-muted pfc-tl-agent-client-meta',
          text: `专用 Agent 令牌 · 最近活跃：${fmtClientTime(client.last_seen_at)}`,
        }));
        row.appendChild(info);
        const revokeBtn = createEl(doc, 'button', {
          cls: 'pfc-tl-btn pfc-tl-btn--sm',
          text: agent.externalBusy ? '处理中…' : '撤销',
          attrs: {
            type: 'button',
            'data-action': 'tl-agent-client-revoke',
            'data-client-id': client.id,
          },
        }) as HTMLButtonElement;
        revokeBtn.disabled = agent.externalBusy;
        row.appendChild(revokeBtn);
        list.appendChild(row);
      }
    }
    details.appendChild(list);
    return details;
  }

  private notifyAgentPending(count: number): void {
    try {
      this.onAgentPendingChange?.(count);
    } catch {
      // 宿主回调异常不应影响时间轴面板
    }
  }

  private renderAgentPanel(): void {
    const panel = this.q('tl-agent-panel');
    if (!panel) return;
    const doc = panel.ownerDocument;
    const meta = this.q('tl-agent-meta');
    const scheduleEl = this.q('tl-agent-schedule');
    const budgetEl = this.q('tl-agent-budget');
    const countEl = this.q('tl-agent-count');
    const body = this.q('tl-agent-body');
    if (!body) return;
    const settings = this.settings();
    const agent = this.state.agent;
    const configured = Boolean(settings.hubUrl && settings.hubToken);
    const offline = this.state.source === 'archive';
    const hubReady = configured && !offline;
    if (scheduleEl) {
      const info = agent.statusInfo;
      if (!hubReady || !info) {
        scheduleEl.textContent = '';
      } else {
        let statusText = '';
        if (!info.enabled || !info.schedule.enabled) {
          statusText = '自动生成今日安排已关闭';
        } else if (info.today_run) {
          statusText = `每天 ${info.schedule.label} 自动生成今日安排 · 今日已自动生成 ${info.today_run.created} 条`;
        } else {
          statusText = `每天 ${info.schedule.label} 自动生成今日安排 · 今日尚未生成`;
        }
        const profileText = info.profile.documents > 0 ? `画像 ${info.profile.documents} 篇` : '画像未同步';
        scheduleEl.textContent = `${statusText} · ${profileText}`;
      }
    }
    if (budgetEl) {
      const budget = hubReady && agent.statusInfo ? agent.statusInfo.day_budget : null;
      if (!budget) {
        budgetEl.textContent = '';
        budgetEl.removeAttribute('data-remaining-minutes');
      } else {
        const parts = [
          `今日剩余可安排约 ${fmtDur(budget.remaining_minutes)}`,
          `日程约 ${fmtDur(budget.calendar_minutes)}`,
          `已排任务约 ${fmtDur(budget.scheduled_task_minutes)}`,
        ];
        let budgetText = `${parts[0]}（${parts[1]} / ${parts[2]}`;
        if (budget.untimed_scheduled_tasks > 0) {
          budgetText += `；${budget.untimed_scheduled_tasks} 项今日任务无估时，按 ${budget.default_task_minutes} 分钟估算`;
        } else if (budget.untimed_open_tasks > 0) {
          budgetText += `；${budget.untimed_open_tasks} 项未完成任务无估时，按 ${budget.default_task_minutes} 分钟估算`;
        }
        budgetEl.textContent = `${budgetText}）`;
        budgetEl.setAttribute('data-remaining-minutes', String(budget.remaining_minutes));
      }
    }
    clearNode(body);
    const visiblePending = agent.proposals.length;
    if (countEl) {
      countEl.textContent = String(visiblePending);
      countEl.classList.toggle('is-empty', visiblePending === 0);
    }
    const openBadge = this.root?.querySelector<HTMLElement>('[data-role="tl-agent-open-badge"]') ?? null;
    if (openBadge) {
      openBadge.textContent = visiblePending > 0 ? String(visiblePending) : '';
      openBadge.hidden = visiblePending <= 0;
    }
    if (meta) {
      meta.textContent = !configured
        ? '未连接 Hub'
        : offline
          ? '离线归档模式'
          : agent.status === 'loading'
            ? '读取中…'
            : `待确认 ${visiblePending} 条`;
    }
    const actions = createEl(doc, 'div', { cls: 'pfc-tl-ai-actions' });
    const refreshBtn = createEl(doc, 'button', {
      cls: 'pfc-tl-btn pfc-tl-btn--sm',
      text: '刷新',
      attrs: { type: 'button', 'data-action': 'tl-agent-refresh' },
    }) as HTMLButtonElement;
    refreshBtn.disabled = !hubReady || agent.status === 'loading';
    actions.appendChild(refreshBtn);
    const genBtn = createEl(doc, 'button', {
      cls: 'pfc-tl-btn pfc-tl-btn--sm pfc-tl-btn--primary',
      text: agent.generating ? '生成中…' : this.state.date === localDateStr() ? '生成今日安排' : '生成当日安排',
      attrs: { type: 'button', 'data-action': 'tl-agent-generate' },
    }) as HTMLButtonElement;
    genBtn.disabled = !hubReady || agent.generating;
    actions.appendChild(genBtn);
    body.appendChild(actions);

    if (!configured) {
      body.appendChild(createEl(doc, 'div', {
        cls: 'pfc-tl-ai-hint',
        text: '在设置中填写 Hub 地址与设备 Token 后，Agent 可通过 Hub 提交待办提案；你在这里确认后才会写入 Vault。',
      }));
      return;
    }
    if (offline) {
      body.appendChild(createEl(doc, 'div', {
        cls: 'pfc-tl-ai-hint',
        text: '当前显示的是本地归档（Hub 不可达）。恢复连接后可读取与确认 Agent 提案。',
      }));
      return;
    }
    if (agent.error) body.appendChild(createEl(doc, 'div', { cls: 'pfc-tl-ai-error', text: agent.error }));
    if (agent.notice) body.appendChild(createEl(doc, 'div', { cls: 'pfc-tl-ai-notice', text: agent.notice }));
    if (agent.status === 'loading' && agent.proposals.length === 0 && agent.recentApplied.length === 0) {
      body.appendChild(createEl(doc, 'div', { cls: 'pfc-tl-muted', text: '正在读取 Agent 建议…' }));
      return;
    }
    if (agent.proposals.length === 0) {
      body.appendChild(createEl(doc, 'div', {
        cls: 'pfc-tl-muted',
        text: agent.status === 'error'
          ? '暂时无法读取 Agent 建议，可点“刷新”重试。'
          : '暂无待确认的提案。',
      }));
    }
    const tasks = this.services.taskStore.snapshot?.().tasks ?? [];
    for (const proposal of agent.proposals) {
      const expired = isAgentProposalExpired(proposal);
      const busy = agent.busyId === proposal.id;
      const item = createEl(doc, 'div', { cls: 'pfc-tl-ai-item', attrs: { 'data-agent-proposal-id': proposal.id } });
      const head = createEl(doc, 'div', { cls: 'pfc-tl-ai-head' });
      head.appendChild(createEl(doc, 'span', { cls: 'pfc-tl-ai-kind', text: agentKindLabel(proposal.kind) }));
      head.appendChild(createEl(doc, 'span', { cls: 'pfc-tl-ai-title', text: proposal.title }));
      const sourceLabel = agentSourceLabel(proposal.source);
      if (sourceLabel) head.appendChild(createEl(doc, 'span', { cls: 'pfc-tl-agent-source', text: sourceLabel }));
      item.appendChild(head);
      if (proposal.rationale) item.appendChild(createEl(doc, 'div', { cls: 'pfc-tl-ai-rationale', text: proposal.rationale }));
      const diff = buildAgentProposalDiff(proposal, tasks);
      if (diff.length > 0) {
        const diffEl = createEl(doc, 'div', { cls: 'pfc-tl-ai-diff' });
        for (const line of diff) diffEl.appendChild(createEl(doc, 'div', { text: line }));
        item.appendChild(diffEl);
      }
      if (proposal.evidence.length > 0) {
        item.appendChild(createEl(doc, 'div', { cls: 'pfc-tl-ai-evidence', text: `证据：${proposal.evidence.join('、')}` }));
      }
      const conflicts = findAgentProposalConflict(proposal, tasks);
      if (conflicts.length > 0) {
        const conflictEl = createEl(doc, 'div', {
          cls: 'pfc-tl-ai-conflict',
          attrs: { 'data-role': 'tl-agent-conflict' },
        });
        conflictEl.appendChild(createEl(doc, 'div', { text: '任务在提案生成后已被修改，直接写入会覆盖你的最新设置：' }));
        for (const c of conflicts) {
          conflictEl.appendChild(createEl(doc, 'div', { text: `${c.label}：生成时为 ${c.base}，当前为 ${c.current}` }));
        }
        item.appendChild(conflictEl);
      }
      const row = createEl(doc, 'div', { cls: 'pfc-tl-ai-decision' });
      if (expired) {
        row.appendChild(createEl(doc, 'span', { cls: 'pfc-tl-ai-badge is-expired', text: '已过期' }));
      } else {
        const hasConflict = conflicts.length > 0;
        const accept = createEl(doc, 'button', {
          cls: 'pfc-tl-btn pfc-tl-btn--sm pfc-tl-btn--primary',
          text: busy ? '处理中…' : proposal.kind === 'advice' ? '采纳建议' : hasConflict ? '仍然写入' : '接受并写入',
          attrs: {
            type: 'button',
            'data-action': hasConflict ? 'tl-agent-force' : 'tl-agent-accept',
            'data-proposal-id': proposal.id,
          },
        }) as HTMLButtonElement;
        accept.disabled = Boolean(agent.busyId);
        row.appendChild(accept);
        const reject = createEl(doc, 'button', {
          cls: 'pfc-tl-btn pfc-tl-btn--sm',
          text: '拒绝',
          attrs: { type: 'button', 'data-action': 'tl-agent-reject', 'data-proposal-id': proposal.id },
        }) as HTMLButtonElement;
        reject.disabled = Boolean(agent.busyId);
        row.appendChild(reject);
      }
      item.appendChild(row);
      body.appendChild(item);
    }
    if (agent.recentApplied.length > 0) {
      body.appendChild(createEl(doc, 'div', { cls: 'pfc-tl-agent-section-title', text: '最近已应用' }));
      for (const proposal of agent.recentApplied) {
        const busy = agent.busyId === proposal.id;
        const item = createEl(doc, 'div', {
          cls: 'pfc-tl-ai-item pfc-tl-ai-item--applied',
          attrs: { 'data-agent-applied-id': proposal.id },
        });
        const head = createEl(doc, 'div', { cls: 'pfc-tl-ai-head' });
        head.appendChild(createEl(doc, 'span', { cls: 'pfc-tl-ai-kind', text: agentKindLabel(proposal.kind) }));
        head.appendChild(createEl(doc, 'span', { cls: 'pfc-tl-ai-title', text: proposal.title }));
        head.appendChild(createEl(doc, 'span', { cls: 'pfc-tl-ai-badge is-accepted', text: '已应用' }));
        item.appendChild(head);
        const diff = buildAgentProposalDiff(proposal, tasks);
        if (diff.length > 0) {
          const diffEl = createEl(doc, 'div', { cls: 'pfc-tl-ai-diff' });
          for (const line of diff) diffEl.appendChild(createEl(doc, 'div', { text: line }));
          item.appendChild(diffEl);
        }
        const assessment = assessAgentProposalUndo(proposal, tasks);
        if (assessment.reason === 'task_changed') {
          const warn = createEl(doc, 'div', {
            cls: 'pfc-tl-ai-conflict',
            attrs: { 'data-role': 'tl-agent-undo-conflict' },
          });
          warn.appendChild(createEl(doc, 'div', { text: '任务在应用后又被修改，已暂停自动撤销以免覆盖你的最新修改：' }));
          for (const c of assessment.conflicts) {
            warn.appendChild(createEl(doc, 'div', { text: `${c.label}：应用后为 ${c.base}，当前为 ${c.current}` }));
          }
          item.appendChild(warn);
        } else if (assessment.reason === 'task_missing') {
          item.appendChild(createEl(doc, 'div', { cls: 'pfc-tl-ai-hint', text: '目标任务已不存在，无需撤销。' }));
        }
        const row = createEl(doc, 'div', { cls: 'pfc-tl-ai-decision' });
        if (assessment.ok) {
          const undo = createEl(doc, 'button', {
            cls: 'pfc-tl-btn pfc-tl-btn--sm',
            text: busy ? '撤销中…' : '撤销',
            attrs: { type: 'button', 'data-action': 'tl-agent-undo', 'data-proposal-id': proposal.id },
          }) as HTMLButtonElement;
          undo.disabled = Boolean(agent.busyId);
          row.appendChild(undo);
        } else if (assessment.reason === 'task_changed') {
          const blocked = createEl(doc, 'button', {
            cls: 'pfc-tl-btn pfc-tl-btn--sm',
            text: '无法自动撤销',
            attrs: { type: 'button', 'data-role': 'tl-agent-undo-disabled' },
          }) as HTMLButtonElement;
          blocked.disabled = true;
          row.appendChild(blocked);
        } else if (assessment.reason === 'not_undoable') {
          row.appendChild(createEl(doc, 'span', { cls: 'pfc-tl-ai-badge', text: '缺少基线，无法自动撤销' }));
        }
        if (row.childNodes.length > 0) item.appendChild(row);
        body.appendChild(item);
      }
    }
    body.appendChild(this.buildExternalAgentSection(doc));
  }

  private renderAiPanel(): void {
    const panel = this.q('tl-ai-panel');
    if (!panel) return;
    const doc = panel.ownerDocument;
    const meta = this.q('tl-ai-meta');
    const body = this.q('tl-ai-body');
    if (!body) return;
    const settings = this.settings();
    const ai = this.state.ai;
    const used = effectiveUsageCount(settings.aiUsageDate, settings.aiUsageCount);
    const budget = Math.max(1, Math.floor(settings.aiDailyBudget || 1));
    clearNode(body);

    const tabs = createEl(doc, 'div', { cls: 'pfc-tl-ai-tabs' });
    const kinds: { id: AiRequestKind; label: string }[] = [
      { id: 'adjust', label: '调整建议' },
      { id: 'brief', label: '日简报' },
      { id: 'quick_capture', label: '快速录入' },
      { id: 'weekly_review', label: '周回顾' },
    ];
    for (const def of kinds) {
      tabs.appendChild(
        createEl(doc, 'button', {
          cls: `pfc-tl-chip pfc-tl-chip--sm${ai.requestKind === def.id ? ' is-active' : ''}`,
          text: def.label,
          attrs: { type: 'button', 'data-action': 'tl-ai-kind', 'data-kind': def.id },
        }),
      );
    }
    body.appendChild(tabs);

    if (!settings.aiEnabled) {
      if (meta) meta.textContent = '未启用';
      body.appendChild(createEl(doc, 'div', { cls: 'pfc-tl-ai-hint', text: '按需 AI 默认关闭；到“设置 → 按需 AI”开启。' }));
      return;
    }
    if (meta) {
      meta.textContent = ai.status === 'loading'
        ? '生成中…'
        : ai.cacheHit
          ? '缓存命中 · 未消耗今日预算'
          : `今日已用 ${used}/${budget} 次 · 提案 30 分钟内有效`;
    }
    if (ai.requestKind === 'quick_capture') {
      const input = createEl(doc, 'textarea', {
        cls: 'pfc-tl-ai-input',
        attrs: {
          'data-role': 'tl-ai-input',
          rows: '3',
          maxlength: '500',
          placeholder: '一句话描述，例如：明天下午三点前交周报，顺便把下周计划拆出来',
        },
      }) as HTMLTextAreaElement;
      input.value = ai.userInput || '';
      body.appendChild(input);
    }
    const expired = ai.expiresAt > 0 && Date.now() > ai.expiresAt;
    const generateLabel: Record<AiRequestKind, string> = {
      adjust: '生成调整建议',
      brief: '生成日简报',
      quick_capture: '整理成任务建议',
      weekly_review: '生成周回顾',
    };
    const actions = createEl(doc, 'div', { cls: 'pfc-tl-ai-actions' });
    const genBtn = createEl(doc, 'button', {
      cls: 'pfc-tl-btn pfc-tl-btn--sm pfc-tl-btn--primary',
      text: ai.status === 'loading' ? '生成中…' : expired ? '重新生成' : generateLabel[ai.requestKind],
      attrs: {
        type: 'button',
        'data-action': 'tl-ai-generate',
        ...(expired ? { 'data-force': '1' } : {}),
      },
    }) as HTMLButtonElement;
    genBtn.disabled = ai.status === 'loading';
    actions.appendChild(genBtn);
    body.appendChild(actions);

    if (ai.contextText) {
      body.appendChild(createEl(doc, 'div', { cls: 'pfc-tl-muted pfc-tl-ai-scope', text: ai.contextText }));
    }
    if (ai.error) body.appendChild(createEl(doc, 'div', { cls: 'pfc-tl-ai-error', text: ai.error }));
    if (ai.notice) body.appendChild(createEl(doc, 'div', { cls: 'pfc-tl-ai-notice', text: ai.notice }));
    if (ai.status === 'loading') {
      body.appendChild(createEl(doc, 'div', { cls: 'pfc-tl-muted', text: '正在请求模型；只生成提案，不会自动写入任何文件…' }));
      return;
    }
    if (ai.status === 'ready' && ai.proposals.length === 0) {
      body.appendChild(createEl(doc, 'div', { cls: 'pfc-tl-muted', text: '模型没有提出有证据支持的建议。' }));
      return;
    }
    const kindLabel: Record<string, string> = { reschedule: '改期', prioritize: '优先级', create_task: '新建任务', advice: '建议' };
    for (const proposal of ai.proposals) {
      const decision = ai.decisions[proposal.id];
      const item = createEl(doc, 'div', {
        cls: `pfc-tl-ai-item${decision ? ` is-${decision.status}` : ''}`,
        attrs: { 'data-proposal-id': proposal.id },
      });
      const head = createEl(doc, 'div', { cls: 'pfc-tl-ai-head' });
      head.appendChild(createEl(doc, 'span', { cls: 'pfc-tl-ai-kind', text: kindLabel[proposal.kind] || proposal.kind }));
      head.appendChild(createEl(doc, 'span', { cls: 'pfc-tl-ai-title', text: proposal.title }));
      item.appendChild(head);
      item.appendChild(createEl(doc, 'div', { cls: 'pfc-tl-ai-rationale', text: proposal.rationale }));
      if (proposal.diff.length > 0) {
        const diff = createEl(doc, 'div', { cls: 'pfc-tl-ai-diff' });
        for (const line of proposal.diff) diff.appendChild(createEl(doc, 'div', { text: line }));
        item.appendChild(diff);
      }
      item.appendChild(createEl(doc, 'div', { cls: 'pfc-tl-ai-evidence', text: `证据：${proposal.evidence.join('、')}` }));
      const row = createEl(doc, 'div', { cls: 'pfc-tl-ai-decision' });
      if (decision?.status === 'accepted') {
        row.appendChild(createEl(doc, 'span', { cls: 'pfc-tl-ai-badge is-accepted', text: proposal.kind === 'advice' ? '已采纳' : '已应用' }));
        if (proposal.kind !== 'advice') {
          row.appendChild(
            createEl(doc, 'button', {
              cls: 'pfc-tl-btn pfc-tl-btn--sm',
              text: '撤销',
              attrs: { type: 'button', 'data-action': 'tl-ai-undo', 'data-proposal-id': proposal.id },
            }),
          );
        }
      } else if (decision?.status === 'rejected') {
        row.appendChild(createEl(doc, 'span', { cls: 'pfc-tl-ai-badge', text: '已拒绝 · 未写入' }));
      } else if (decision?.status === 'undone') {
        row.appendChild(createEl(doc, 'span', { cls: 'pfc-tl-ai-badge', text: '已撤销' }));
      } else if (expired) {
        row.appendChild(createEl(doc, 'span', { cls: 'pfc-tl-ai-badge is-expired', text: '已过期，请重新生成' }));
      } else {
        row.appendChild(
          createEl(doc, 'button', {
            cls: 'pfc-tl-btn pfc-tl-btn--sm pfc-tl-btn--primary',
            text: proposal.kind === 'advice' ? '采纳建议' : '接受并写入',
            attrs: { type: 'button', 'data-action': 'tl-ai-accept', 'data-proposal-id': proposal.id },
          }),
        );
        row.appendChild(
          createEl(doc, 'button', {
            cls: 'pfc-tl-btn pfc-tl-btn--sm',
            text: '拒绝',
            attrs: { type: 'button', 'data-action': 'tl-ai-reject', 'data-proposal-id': proposal.id },
          }),
        );
      }
      item.appendChild(row);
      body.appendChild(item);
    }
    body.appendChild(createEl(doc, 'div', { cls: 'pfc-tl-muted pfc-tl-ai-hint', text: 'AI 只提出建议；所有写入都需要你点“接受并写入”，并会落成普通的 Markdown 任务变更。' }));
  }

  /** 查询最近 7 天中最新有事件的一天（跳过 Hub 自动生成的空聚合日）。 */
  private async findLatestDataDate(base: string): Promise<string | null> {
    const days = await this.fetchJson<{ days: { date: string; items: number }[] }>(base, '/api/v1/days?limit=7');
    const hit = (days.days ?? []).find((d) => (d.items ?? 0) > 0);
    return hit?.date ?? null;
  }

  private async goLatest(): Promise<void> {
    const settings = this.settings();
    if (settings.hubUrl && settings.hubToken && this.state.source !== 'archive') {
      try {
        const latest = await this.findLatestDataDate(settings.hubUrl);
        if (latest) {
          await this.loadDate(latest, false);
          return;
        }
      } catch {
        /* 回退到本地归档 */
      }
    }
    const archive = await this.latestArchiveDate();
    if (archive) await this.loadArchive(archive);
  }

  private filteredItems(items: TimelineItem[]): TimelineItem[] {
    switch (this.state.filter) {
      case 'important':
        return items.filter((i) => i.important);
      case 'trip':
        return items.filter((i) => i.kind === 'trip' || i.kind === 'stay');
      case 'voice':
        return items.filter((i) => i.kind === 'voice');
      case 'task':
        return items.filter((i) => i.kind === 'task');
      case 'health':
        return items.filter((i) => i.kind === 'sleep' || i.kind === 'workout');
      case 'reading':
        return items.filter((i) => i.kind === 'reading');
      case 'pc':
        return items.filter((i) => ['window_focus', 'browser_highlight', 'ai_doc'].includes(i.kind));
      default:
        return items;
    }
  }

  private itemMinutes(item: TimelineItem): number {
    if (typeof item.duration_minutes === 'number' && item.duration_minutes > 0) return Math.round(item.duration_minutes);
    const start = Date.parse(item.start || '');
    const end = Date.parse(item.end || '');
    if (Number.isFinite(start) && Number.isFinite(end) && end > start) return Math.max(1, Math.round((end - start) / 60000));
    return Math.max(0, Math.round(Number(item.duration_minutes) || 0));
  }

  private activityOf(item: TimelineItem): { label: string; detail: string; minutes: number } {
    const title = String(item.title || '');
    const detail = title.includes(' · ') ? title.split(' · ').slice(1).join(' · ') : title;
    const minutes = this.itemMinutes(item);
    switch (item.kind) {
      case 'sleep':
        return { label: '睡眠', detail, minutes };
      case 'stay':
        return { label: ['家', '宿舍', '住处', '酒店'].includes(detail) ? '居家停留' : `在${detail}停留`, detail, minutes };
      case 'trip':
        return { label: '外出/通勤', detail: detail || title, minutes };
      case 'window_focus':
        return { label: title.startsWith('手机') ? '手机使用' : '电脑使用', detail: detail || title, minutes };
      case 'browser_highlight':
        return { label: '浏览网页', detail, minutes };
      case 'reading':
        return { label: '阅读', detail, minutes };
      case 'workout':
        return { label: '运动', detail, minutes };
      case 'voice':
        return { label: '录音记录', detail, minutes: 0 };
      case 'task':
        return { label: '处理待办', detail, minutes: 0 };
      case 'calendar':
        return { label: '日程', detail, minutes: 0 };
      case 'notification':
        return { label: '消息通知', detail, minutes: 0 };
      case 'ai_doc':
        return { label: 'AI 对话', detail, minutes: 0 };
      default:
        return { label: '活动', detail, minutes };
    }
  }

  private friendlyApp(raw: string): string {
    const name = String(raw || '').trim();
    const key = name.toLowerCase();
    const noise = new Set(['explorer', 'shellhost', 'startmenuexperiencehost', 'searchhost', 'taskbar', 'applicationframehost', 'textinputhost', 'widgets', 'lockapp', 'progman', 'clash verge', 'pfc desktop', 'systemsettings', 'taskmgr']);
    if (!name || noise.has(key)) return '';
    const names: Record<string, string> = { doubao: '豆包', obsidian: 'Obsidian', baidunetdisk: '百度网盘', baidunetdiskunite: '百度网盘', weixin: '微信', wechat: '微信', msedge: 'Edge', chrome: 'Chrome', firefox: 'Firefox', code: 'VS Code' };
    return names[key] || name.slice(0, 20);
  }

  private summaryActivityOf(item: TimelineItem): { label: string; detail: string; minutes: number } {
    const act = this.activityOf(item);
    if (item.kind === 'browser_highlight') return { label: '电脑使用', detail: '浏览网页', minutes: act.minutes };
    if (item.kind === 'window_focus') return { label: act.label, detail: this.friendlyApp(act.detail), minutes: act.minutes };
    if (['voice', 'task', 'calendar'].includes(item.kind)) return { ...act, detail: String(item.summary || act.detail || '').trim() };
    return act;
  }

  private buildLocalDigest(tl: TimelineData): TimelineDigest {
    const s: TimelineSummary = tl.summary ?? {};
    const ordered = [...(tl.items ?? [])].sort((a, b) => String(a.start || '').localeCompare(String(b.start || '')));
    const sleepItem = ordered.find((it) => it.kind === 'sleep');
    const nonSleep = ordered.filter((it) => it.kind !== 'sleep');
    const states: { label: string; value: string }[] = [];
    if (sleepItem) {
      states.push({ label: '起床', value: hhmm(sleepItem.end || '') });
      states.push({ label: '入睡', value: hhmm(sleepItem.start || '') });
    } else if (s.sleep_minutes) {
      states.push({ label: '睡眠', value: fmtDur(s.sleep_minutes) });
    }
    const rawContrib: [string, number][] = [
      ['电脑使用', s.pc_minutes ?? 0],
      ['手机使用', s.phone_minutes ?? 0],
      ['外出/通勤', s.trip_minutes ?? 0],
      ['阅读', s.reading_minutes ?? 0],
      ['运动', s.workout_minutes ?? 0],
      ['固定场所停留', s.stay_minutes ?? 0],
    ];
    const contrib = rawContrib.filter(([, n]) => n > 0);
    if (contrib.length > 0) {
      contrib.sort((a, b) => b[1] - a[1]);
      states.push({ label: '主要状态', value: `${contrib[0][0]} ${fmtDur(contrib[0][1])}` });
    } else if (nonSleep.length > 0) {
      states.push({ label: '主要状态', value: this.activityOf(nonSleep[0]).label });
    }
    const lastItem = [...nonSleep].reverse().find((it) => it.kind !== 'notification');
    if (lastItem) {
      const act = this.activityOf(lastItem);
      states.push({ label: '末次状态', value: act.detail && act.detail !== act.label ? `${act.label} · ${act.detail}` : act.label });
    }

    const windows: [string, number, number][] = [
      ['凌晨', 0, 6],
      ['上午', 6, 12],
      ['下午', 12, 18],
      ['晚上', 18, 24],
    ];
    const blocks: { period: string; range: string; label: string; text: string }[] = [];
    const activities: { kind?: string; title: string; summary?: string; start: string; end: string }[] = [];
    for (const [period, startH, endH] of windows) {
      const bucket = nonSleep.filter((it) => {
        if (it.kind === 'notification') return false;
        const d = new Date(it.start || '');
        const hour = Number.isNaN(d.getTime()) ? Number(String(it.start || '').slice(11, 13)) : d.getHours();
        return hour >= startH && hour < endH;
      });
      if (bucket.length === 0) continue;
      const totals = new Map<string, number>();
      const counts = new Map<string, number>();
      const details = new Map<string, Map<string, number>>();
      for (const it of bucket) {
        const act = this.summaryActivityOf(it);
        totals.set(act.label, (totals.get(act.label) ?? 0) + act.minutes);
        counts.set(act.label, (counts.get(act.label) ?? 0) + 1);
        if (act.detail) {
          const inner = details.get(act.label) ?? new Map<string, number>();
          inner.set(act.detail, (inner.get(act.detail) ?? 0) + Math.max(act.minutes, 1));
          details.set(act.label, inner);
        }
      }
      const topLabel = [...totals.entries()].sort((a, b) => b[1] - a[1] || (counts.get(b[0]) ?? 0) - (counts.get(a[0]) ?? 0) || a[0].localeCompare(b[0]))[0]?.[0] ?? '活动';
      const topMinutes = totals.get(topLabel) ?? 0;
      const detailRank = [...(details.get(topLabel) ?? new Map<string, number>()).entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
      const detailNames = detailRank.map(([name]) => name).filter(Boolean).slice(0, 4);
      const extras: string[] = [];
      for (const [label, mins] of [...totals.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))) {
        if (label === topLabel) continue;
        if (label.endsWith('停留') && mins < 10) continue;
        if (label === '外出/通勤' && mins < 5) continue;
        if (['处理待办', '录音记录', '消息通知', '日程', 'AI 对话'].includes(label)) {
          const firstDetail = [...(details.get(label) ?? new Map<string, number>()).keys()][0];
          extras.push(label === '录音记录' && firstDetail ? `录音记录：${firstDetail}` : `${label} ${counts.get(label) ?? 1} 条`);
        } else {
          extras.push(mins > 0 ? `${label} ${fmtDur(mins)}` : `${label} ${counts.get(label) ?? 1} 条`);
        }
        if (extras.length >= 2) break;
      }
      let core: string;
      let activitySummary: string;
      if (topLabel === '电脑使用' || topLabel === '手机使用') {
        core = detailNames.length ? `${topLabel}（${detailNames.join('、')}）` : topLabel;
        activitySummary = detailNames.join('、') || fmtDur(topMinutes);
      } else if (topLabel.endsWith('停留')) {
        core = topLabel;
        activitySummary = topMinutes > 0 ? `停留 ${fmtDur(topMinutes)}` : topLabel;
      } else {
        core = detailNames.length ? `${topLabel}（${detailNames.slice(0, 2).join('、')}）` : topLabel;
        activitySummary = detailNames.slice(0, 2).join('、') || `${counts.get(topLabel) ?? 1} 条`;
      }
      if (extras.length) activitySummary += ` · ${extras.join('，')}`;
      const topText = core + (extras.length ? `；另有 ${extras.join('、')}` : '');
      const startDates = bucket.map((it) => Date.parse(it.start || '')).filter(Number.isFinite);
      const endDates = bucket.map((it) => Date.parse(it.end || it.start || '')).filter(Number.isFinite);
      const range = startDates.length && endDates.length
        ? `${hhmm(new Date(Math.min(...startDates)).toISOString())}–${hhmm(new Date(Math.max(...endDates)).toISOString())}`
        : '';
      blocks.push({ period, range, label: topLabel, text: topText });
      if (startDates.length && endDates.length) {
        const kindMap: Record<string, string> = { 电脑使用: 'window_focus', 手机使用: 'window_focus', 外出通勤: 'trip', 阅读: 'reading', 运动: 'workout', 录音记录: 'voice', 处理待办: 'task', 日程: 'calendar', AI对话: 'ai_doc' };
        activities.push({
          kind: kindMap[topLabel] ?? (topLabel.endsWith('停留') ? 'stay' : 'summary'),
          title: topLabel,
          summary: activitySummary,
          start: new Date(Math.min(...startDates)).toISOString(),
          end: new Date(Math.max(...endDates)).toISOString(),
        });
      }
    }
    if (sleepItem) {
      const sleepParts = [fmtDur(s.sleep_minutes ?? 0)];
      if (hhmm(sleepItem.end || '') !== '--:--') sleepParts.push(`${hhmm(sleepItem.end || '')} 起床`);
      if (s.steps) sleepParts.push(`步数 ${Math.round(s.steps)}`);
      activities.push({ kind: 'sleep', title: '睡眠', summary: sleepParts.join(' · '), start: sleepItem.start, end: sleepItem.end });
    }
    activities.sort((a, b) => String(a.start || '').localeCompare(String(b.start || '')));

    const inferences: string[] = [];
    const pcMin = s.pc_minutes ?? 0;
    const phoneMin = s.phone_minutes ?? 0;
    if (pcMin >= 30 || phoneMin >= 30) {
      if (pcMin >= phoneMin) inferences.push(`电脑使用 ${fmtDur(pcMin)}，推断以桌面工作/学习为主。`);
      else inferences.push(`手机使用 ${fmtDur(phoneMin)}，推断以移动端沟通或碎片浏览为主。`);
    }
    const places = s.places_visited ?? [];
    if (places.length >= 2 || (s.trip_minutes ?? 0) >= 20) {
      const modes = (s.trip_modes ?? []).length ? `（${(s.trip_modes ?? []).join('、')}）` : '';
      inferences.push(`${(s.first_place || '起点')} → ${(s.last_place || '终点')}，出行 ${fmtDur(s.trip_minutes ?? 0)}${modes}，推断当天有通勤或外出安排。`);
    } else if (places.length === 1 && (s.stay_minutes ?? 0) >= 120) {
      inferences.push(`主要停留在 ${places[0]}，推断以固定场所活动为主。`);
    }
    if (s.tasks_total !== null && s.tasks_total !== undefined && s.tasks_total > 0) {
      inferences.push(`待办完成 ${s.tasks_done ?? 0}/${s.tasks_total}，推断当天有计划执行记录。`);
    }
    if (inferences.length === 0) inferences.push('当天记录较少，暂不足以判断稳定行为模式。');

    const context: string[] = [];
    if (s.first_place || s.last_place) {
      context.push(`活动范围：${s.first_place || '未知'} → ${s.last_place || '未知'}${places.length ? `（${places.length} 个地点）` : ''}`);
    }
    const sources = s.sources ?? {};
    const missing = [
      sources.health === 'ok' ? '' : '健康',
      sources.location === 'ok' ? '' : '位置',
      sources.usage === 'ok' ? '' : '使用',
    ].filter(Boolean);
    if (missing.length && Object.keys(sources).length) context.push(`缺少${missing.join('、')}数据，判断仅基于已有记录。`);

    const headline = typeof s.headline === 'string' && s.headline.trim()
      ? s.headline.trim()
      : (states.length ? states.map((x) => `${x.label}${x.value}`).join('，') + '。' : '');
    const briefParts: string[] = [];
    if (sleepItem) {
      briefParts.push(`${hhmm(sleepItem.end || '')} 起床`, `${hhmm(sleepItem.start || '')} 入睡`);
    }
    if (s.sleep_minutes) briefParts.push(`睡眠 ${fmtDur(s.sleep_minutes)}`);
    if (s.steps) briefParts.push(`步数 ${Math.round(s.steps)}`);
    const firstSentence = briefParts.length ? `${briefParts.join('，')}。` : '';
    const secondParts = blocks
      .filter((b) => b.label !== '处理待办' && b.label !== '录音记录')
      .map((b) => b.label.endsWith('停留') ? `${b.period}${b.label}` : `${b.period}以${b.label}为主`);
    const secondSentence = secondParts.length ? `${secondParts.join('，')}。` : '';
    const brief = (firstSentence + secondSentence).trim() || headline;
    return {
      version: 2,
      headline,
      brief,
      states,
      blocks,
      activities,
      inferences,
      context,
      patterns: ['暂无长期规律数据。'],
    };
  }

  private resolveDigest(tl: TimelineData): TimelineDigest {
    const raw = tl.summary?.digest;
    if (raw && typeof raw === 'object') {
      const strList = (value: unknown): string[] => Array.isArray(value)
        ? value.filter((x): x is string => typeof x === 'string' && x.trim() !== '')
        : [];
      const states = Array.isArray(raw.states)
        ? raw.states.filter((x): x is { label: string; value: string } =>
          Boolean(x && typeof x.label === 'string' && typeof x.value === 'string'))
        : [];
      const blocks = Array.isArray(raw.blocks)
        ? raw.blocks.filter((x): x is { period: string; range?: string; label?: string; text: string } =>
          Boolean(x && typeof x.period === 'string' && typeof x.text === 'string'))
        : [];
      const activities = Array.isArray(raw.activities)
        ? raw.activities.filter((x): x is { kind?: string; title: string; summary?: string; start?: string; end?: string } =>
          Boolean(x && typeof x.title === 'string' && x.title.trim()))
        : [];
      return {
        version: raw.version ?? 2,
        headline: typeof raw.headline === 'string' ? raw.headline : '',
        brief: typeof raw.brief === 'string' ? raw.brief : '',
        states,
        blocks,
        activities,
        inferences: strList(raw.inferences),
        context: strList(raw.context),
        patterns: strList(raw.patterns),
      };
    }
    return this.buildLocalDigest(tl);
  }

  private render(): void {
    if (!this.root) return;
    const doc = this.root.ownerDocument;
    const settings = this.settings();
    const tl = this.state.timeline;
    const isToday = this.state.date === localDateStr();
    const onboarding = (!settings.hubUrl || !settings.hubToken) && !tl;
    this.root.classList.toggle('is-onboarding', onboarding);
    this.renderOnboarding(onboarding);

    // status pill
    const status = this.q('tl-status');
    if (status) {
      const mode = this.state.loading ? 'loading' : this.state.source === 'hub' ? 'ok' : this.state.source === 'archive' ? 'offline' : 'error';
      status.className = `pfc-tl-status is-${mode}`;
      const text = status.querySelector('.pfc-tl-status__text');
      if (text) {
        text.textContent = this.state.loading
          ? '加载中…'
          : this.state.source === 'hub'
            ? 'Hub 在线'
            : this.state.source === 'archive'
              ? '离线归档'
              : '未连接';
      }
    }
    // date header
    this.setText('tl-date-title', isToday ? `今天 · ${fmtDate(this.state.date)}` : fmtDate(this.state.date));
    this.setText('tl-generated', tl ? `截至 ${hhmm(tl.generated_at)}` : '');
    this.setText(
      'tl-next-refresh',
      tl && this.state.source === 'hub' && isToday && tl.next_refresh_at
        ? `下次 ${hhmm(tl.next_refresh_at)}`
        : '',
    );

    this.updateBanner();
    this.renderHealthUi();
    this.renderMap();
    this.renderBrief(tl);
    this.renderSummary(tl);
    this.renderTimeline(tl, doc);
    this.renderAgentModal();
    this.renderAgentPanel();
  }

  private renderOnboarding(show: boolean): void {
    const box = this.q('tl-onboarding');
    if (!box) return;
    if (!show) {
      clearNode(box);
      return;
    }
    if (box.childElementCount > 0) return;
    const doc = box.ownerDocument;
    const card = createEl(doc, 'section', {
      cls: 'pfc-tl-onboard',
      attrs: { 'data-role': 'tl-onboard-card' },
    });
    const icon = createEl(doc, 'div', { cls: 'pfc-tl-onboard__icon' });
    icon.appendChild(createIcon(doc, 'activity'));
    card.appendChild(icon);
    card.appendChild(createEl(doc, 'span', { cls: 'pfc-tl-onboard__eyebrow', text: '可选 · 3 步开启' }));
    card.appendChild(createEl(doc, 'h3', { cls: 'pfc-tl-onboard__title', text: '先连接 PFC Hub，解锁多端同步与 Agent' }));
    card.appendChild(
      createEl(doc, 'p', {
        cls: 'pfc-tl-onboard__desc',
        text: '当前是本地模式：左侧的待办、月历和「关于我」已经可以直接使用，不需要任何配置。连接 Hub 后，这里会显示睡眠、位置、设备和待办时间轴，也能让电脑、手机和外部 Agent 一起协作（Agent 的建议仍需你在时间轴里确认后才会写入）。',
      }),
    );
    const steps = createEl(doc, 'ol', { cls: 'pfc-tl-onboard__steps' });
    const stepDefs = [
      ['填写 Hub 地址与设备 Token', '打开「设置 → 行程时间轴（PFC Hub）」粘贴部署者或 Agent 提供的地址与 Token；也可运行 pfcctl install-plugin --vault <Vault路径> --hub-url <地址> --token <Token> 一步写入。'],
      ['测试连接并生成配对码', '点「测试连接」看到设备名即成功；再点「生成配对码」，在 Windows 桌面程序的「配对码」或 Android App「设置 → 6 位配对码」输入 6 位码，把电脑和手机加进来。'],
      ['确认设备在线并查看时间轴', '回到左侧「设备在线」确认服务器、电脑、手机上线；之后这里会每 15 分钟自动刷新，归档只写入本地 PFC/trace。'],
    ];
    stepDefs.forEach(([title, detail], idx) => {
      const li = createEl(doc, 'li', { cls: 'pfc-tl-onboard__step' });
      li.appendChild(createEl(doc, 'span', { cls: 'pfc-tl-onboard__step-no', text: String(idx + 1) }));
      const text = createEl(doc, 'div', { cls: 'pfc-tl-onboard__step-text' });
      text.appendChild(createEl(doc, 'strong', { text: title }));
      text.appendChild(createEl(doc, 'span', { text: detail }));
      li.appendChild(text);
      steps.appendChild(li);
    });
    card.appendChild(steps);
    const actions = createEl(doc, 'div', { cls: 'pfc-tl-onboard__actions' });
    actions.appendChild(
      createEl(doc, 'button', {
        cls: 'pfc-tl-btn pfc-tl-btn--primary',
        text: '打开 Hub 设置',
        attrs: { type: 'button', 'data-action': 'tl-open-hub-settings' },
      }),
    );
    if (this.onOpenTodo) {
      actions.appendChild(
        createEl(doc, 'button', {
          cls: 'pfc-tl-btn',
          text: '返回本地待办',
          attrs: { type: 'button', 'data-action': 'tl-open-todo' },
        }),
      );
    }
    card.appendChild(actions);
    card.appendChild(
      createEl(doc, 'p', {
        cls: 'pfc-tl-onboard__foot',
        text: '只使用本地待办不需要 Hub，也不会向任何服务器上传数据。连接与配对都在设置页完成，不需要终端命令。',
      }),
    );
    box.appendChild(card);
  }

  private renderMap(): void {
    const box = this.root?.querySelector<HTMLElement>('[data-role="tl-map"]');
    if (!box) return;
    renderTraceMap(box.ownerDocument, box, this.state.map, {
      available: this.state.source === 'hub',
      hhmm: (iso) => (iso ? hhmm(iso) : '--:--'),
    });
  }

  private async loadMap(date: string, base: string): Promise<void> {
    this.state.map = { date, loading: true, error: '', data: null };
    this.renderMap();
    try {
      const raw = await this.fetchJson<MapTrace>(base, `/api/v1/map/${date}`);
      if (this.state.disposed || this.state.date !== date) return;
      const points = Array.isArray(raw?.points) ? raw.points : [];
      const baseStats = emptyMapTrace(date).stats;
      const stats = { ...baseStats, ...(raw?.stats ?? {}), points: points.length };
      if (!points.length) stats.distance_m = 0;
      this.state.map = { date, loading: false, error: '', data: { date, points, stats } };
    } catch (err) {
      if (this.state.disposed || this.state.date !== date) return;
      const message = err instanceof Error ? err.message : String(err);
      this.state.map = { date, loading: false, error: message, data: emptyMapTrace(date) };
    }
    this.renderMap();
  }

  private renderHealthUi(): void {
    this.renderHealthIcon();
    this.renderHealthModal();
  }

  private renderHealthIcon(): void {
    const btn = this.q('tl-health-icon');
    if (!btn) return;
    const settings = this.settings();
    clearNode(btn);
    btn.classList.remove('is-ok', 'is-off', 'is-warn', 'is-unknown');
    if (!settings.hubUrl || !settings.hubToken) {
      btn.hidden = true;
      return;
    }
    btn.hidden = false;
    const doc = btn.ownerDocument;
    const h = this.state.health;
    const tone = !h.loaded ? 'unknown' : (h.error || !h.configured) ? (h.error ? 'warn' : 'off') : 'ok';
    btn.classList.add(`is-${tone}`);
    const disconnected = h.loaded && (!h.configured || Boolean(h.error));
    btn.title = h.loaded
      ? (disconnected ? '小米运动健康 · 断联' : '小米运动健康 · 已连接')
      : '小米运动健康';
    btn.appendChild(createIcon(doc, 'heart-pulse'));
    btn.appendChild(createEl(doc, 'span', { cls: 'pfc-tl-healthbtn__dot' }));
    if (disconnected) {
      btn.appendChild(createEl(doc, 'span', { cls: 'pfc-tl-healthbtn__label', text: '断联' }));
    }
  }

  private renderHealthModal(): void {
    const modal = this.q('tl-health-modal');
    const dialog = this.q('tl-health-dialog');
    if (!modal || !dialog) return;
    const doc = modal.ownerDocument;
    const h = this.state.health;
    modal.hidden = !h.modalOpen;
    clearNode(dialog);
    if (!h.modalOpen) return;

    const head = createEl(doc, 'div', { cls: 'pfc-tl-health-dialog__head' });
    head.appendChild(createEl(doc, 'div', { cls: 'pfc-tl-health-dialog__title', text: '小米运动健康' }));
    const close = createEl(doc, 'button', {
      cls: 'pfc-tl-iconbtn',
      attrs: { type: 'button', 'data-action': 'tl-health-close', 'aria-label': '关闭' },
    });
    close.appendChild(createIcon(doc, 'x'));
    head.appendChild(close);
    dialog.appendChild(head);

    let tone = 'unknown';
    let badge = '检查中';
    if (h.loaded && h.configured && !h.error) {
      tone = 'ok';
      badge = '已连接';
    } else if (h.loaded && h.error) {
      tone = 'warn';
      badge = '断联';
    } else if (h.loaded) {
      tone = 'off';
      badge = '断联';
    }
    const status = createEl(doc, 'div', { cls: 'pfc-tl-health-dialog__status' });
    status.appendChild(createEl(doc, 'span', { cls: `pfc-tl-health__badge is-${tone}`, text: badge }));
    if (h.loaded && h.configured && h.lastSyncAt) {
      status.appendChild(createEl(doc, 'span', { cls: 'pfc-tl-health-dialog__meta', text: `上次同步 ${hhmm(h.lastSyncAt)}` }));
    }
    dialog.appendChild(status);

    if (h.error) {
      dialog.appendChild(createEl(doc, 'div', { cls: 'pfc-tl-health-dialog__msg is-error', text: h.error }));
    } else if (h.notice) {
      dialog.appendChild(createEl(doc, 'div', { cls: 'pfc-tl-health-dialog__msg', text: h.notice }));
    } else if (h.loaded && !h.configured && !h.available) {
      dialog.appendChild(createEl(doc, 'div', { cls: 'pfc-tl-health-dialog__msg', text: '服务器未启用小米健康适配器，暂无法连接。' }));
    }

    if (h.qr) {
      const qrRow = createEl(doc, 'div', { cls: 'pfc-tl-health__qr' });
      qrRow.appendChild(
        createEl(doc, 'img', {
          cls: 'pfc-tl-health__qr-img',
          attrs: {
            src: `data:image/png;base64,${h.qr.png}`,
            alt: '小米账号登录二维码',
            width: '164',
            height: '164',
          },
        }),
      );
      const side = createEl(doc, 'div', { cls: 'pfc-tl-health__qr-side' });
      side.appendChild(createEl(doc, 'div', { cls: 'pfc-tl-health__qr-title', text: '用手机扫码登录' }));
      side.appendChild(
        createEl(doc, 'div', {
          cls: 'pfc-tl-health__hint',
          text: '打开「小米运动健康」或「小米账号」App 扫一扫',
        }),
      );
      side.appendChild(createEl(doc, 'div', { cls: 'pfc-tl-health__hint', text: `有效期至 ${hhmm(h.qr.expiresAt)}` }));
      side.appendChild(
        createEl(doc, 'button', {
          cls: 'pfc-tl-btn pfc-tl-btn--sm',
          text: '取消',
          attrs: { type: 'button', 'data-action': 'tl-health-cancel' },
        }),
      );
      qrRow.appendChild(side);
      dialog.appendChild(qrRow);
    }

    const actions = createEl(doc, 'div', { cls: 'pfc-tl-health-dialog__actions' });
    if (h.qr) {
      // QR panel already carries its own cancel action.
    } else if (h.loaded && h.configured) {
      actions.appendChild(
        createEl(doc, 'button', {
          cls: 'pfc-tl-btn pfc-tl-btn--primary pfc-tl-btn--sm',
          text: h.busy ? '同步中…' : '立即同步',
          attrs: { type: 'button', 'data-action': 'tl-health-sync' },
        }),
      );
      actions.appendChild(
        createEl(doc, 'button', {
          cls: 'pfc-tl-btn pfc-tl-btn--sm',
          text: '重新连接',
          attrs: { type: 'button', 'data-action': 'tl-health-connect' },
        }),
      );
    } else if (h.loaded && h.available) {
      actions.appendChild(
        createEl(doc, 'button', {
          cls: 'pfc-tl-btn pfc-tl-btn--primary pfc-tl-btn--sm',
          text: h.busy ? '正在生成二维码…' : '连接小米运动健康',
          attrs: { type: 'button', 'data-action': 'tl-health-connect' },
        }),
      );
    }
    if (actions.childNodes.length > 0) dialog.appendChild(actions);
  }

  private async openHealthModal(): Promise<void> {
    const settings = this.settings();
    if (!settings.hubUrl || !settings.hubToken) return;
    this.state.agentModalOpen = false;
    this.renderAgentModal();
    this.state.health = { ...this.state.health, modalOpen: true, error: '', notice: '' };
    this.renderHealthUi();
    if (!this.state.health.loaded) await this.refreshHealthSource();
    const h = this.state.health;
    if (!h.modalOpen || h.busy || h.qr) return;
    if (h.loaded && !h.configured && h.available) {
      await this.connectXiaomi();
    } else if (h.loaded && !h.configured && !h.available) {
      this.state.health = { ...this.state.health, error: '服务器未启用小米健康适配器，暂无法连接。' };
      this.renderHealthUi();
    }
  }

  private closeHealthModal(): void {
    if (!this.state.health.modalOpen) return;
    this.state.health = { ...this.state.health, modalOpen: false };
    this.renderHealthUi();
  }

  private async refreshHealthSource(): Promise<void> {
    const settings = this.settings();
    if (!settings.hubUrl || !settings.hubToken) return;
    try {
      const data = await getSources(settings.hubUrl, settings.hubToken);
      const xiaomi: XiaomiSourceInfo | undefined = data.adapters?.xiaomi;
      const mifit = xiaomi?.mifit;
      const health: HealthUiState = {
        ...this.state.health,
        loaded: true,
        configured: Boolean(xiaomi?.configured || mifit?.logged_in),
        adapter: xiaomi?.adapter || '',
        available: Boolean(mifit?.available),
        lastSyncAt: xiaomi?.last_sync_at || null,
        detail: xiaomi?.last_sync_detail || '',
        error: '',
      };
      this.state.health = health;
    } catch (err) {
      this.state.health = {
        ...this.state.health,
        loaded: true,
        error: `读取数据源失败：${err instanceof Error ? err.message : String(err)}`,
      };
    }
    this.renderHealthUi();
  }

  private clearHealthTimer(): void {
    if (this.state.health.pollTimer) {
      clearInterval(this.state.health.pollTimer);
      this.state.health.pollTimer = null;
    }
  }

  private async connectXiaomi(): Promise<void> {
    if (this.state.health.busy) return;
    const settings = this.settings();
    if (!settings.hubUrl || !settings.hubToken) {
      this.state.health = { ...this.state.health, error: '未配置 Hub 地址或设备 Token' };
      this.renderHealthUi();
      return;
    }
    this.state.health = { ...this.state.health, busy: true, error: '', notice: '', qr: null };
    this.renderHealthUi();
    try {
      const session = await startXiaomiLogin(settings.hubUrl, settings.hubToken);
      if (!session.qr_png_base64) throw new Error('Hub 没有返回二维码');
      this.clearHealthTimer();
      this.state.health = {
        ...this.state.health,
        busy: false,
        error: '',
        qr: { loginId: session.login_id, png: session.qr_png_base64, expiresAt: session.expires_at },
        pollTimer: setInterval(() => void this.pollXiaomi(session.login_id), 3000),
      };
      this.renderHealthUi();
    } catch (err) {
      this.state.health = {
        ...this.state.health,
        busy: false,
        error: `发起登录失败：${err instanceof Error ? err.message : String(err)}`,
      };
      this.renderHealthUi();
    }
  }

  private async pollXiaomi(loginId: string): Promise<void> {
    if (this.state.disposed) return;
    const settings = this.settings();
    if (!settings.hubUrl || !settings.hubToken) return;
    try {
      const session = await pollXiaomiLogin(settings.hubUrl, settings.hubToken, loginId);
      if (session.status === 'pending') return;
      this.clearHealthTimer();
      if (session.status === 'success') {
        this.state.health = { ...this.state.health, qr: null, notice: '登录成功，正在拉取最近 3 天数据…' };
        this.renderHealthUi();
        await this.refreshHealthSource();
        await this.syncHealthNow();
        return;
      }
      const reason = session.status === 'expired' ? '二维码已过期，请重新生成' : '登录未完成，请重试';
      this.state.health = { ...this.state.health, qr: null, error: reason };
      this.renderHealthUi();
    } catch (err) {
      this.state.health = {
        ...this.state.health,
        error: `查询登录状态失败：${err instanceof Error ? err.message : String(err)}`,
      };
      this.renderHealthUi();
    }
  }

  private async syncHealthNow(): Promise<void> {
    if (this.state.health.busy) return;
    const settings = this.settings();
    if (!settings.hubUrl || !settings.hubToken) return;
    this.state.health = { ...this.state.health, busy: true, error: '', notice: '' };
    this.renderHealthUi();
    try {
      const result = await syncXiaomi(settings.hubUrl, settings.hubToken, 3);
      this.state.health = {
        ...this.state.health,
        busy: false,
        notice: `已同步最近 ${result.days} 天：睡眠/步数 ${result.events} 条事件`,
        lastSyncAt: new Date().toISOString(),
      };
      await this.refreshHealthSource();
      if (this.state.date === localDateStr()) await this.loadDate(this.state.date, false, true);
    } catch (err) {
      this.state.health = {
        ...this.state.health,
        busy: false,
        error: `同步失败：${err instanceof Error ? err.message : String(err)}`,
      };
      this.renderHealthUi();
    }
  }

  private cancelXiaomi(): void {
    this.clearHealthTimer();
    this.state.health = { ...this.state.health, qr: null, notice: '已取消扫码登录' };
    this.renderHealthUi();
  }

  private updateBanner(): void {
    const banner = this.q('tl-banner');
    if (!banner) return;
    const tl = this.state.timeline;
    let bannerText = '';
    if (this.state.error) bannerText = this.state.error;
    else if (this.state.refreshError) bannerText = this.state.refreshError;
    else if (this.state.source === 'archive') bannerText = `${this.state.offlineReason || 'Hub 未连接'}，当前显示本地归档（只读，可能不是最新）。`;
    else if (tl?.stale) bannerText = '最新聚合失败，当前显示上次成功结果（stale）。';
    banner.textContent = bannerText;
    banner.classList.toggle('is-visible', bannerText !== '');
    banner.classList.toggle('is-error', Boolean(this.state.error));
  }

  private renderBrief(tl: TimelineData | null): void {
    const box = this.q('tl-brief');
    if (!box) return;
    const doc = box.ownerDocument;
    clearNode(box);
    if (this.state.loading && !tl) {
      box.classList.add('is-skeleton');
      return;
    }
    box.classList.remove('is-skeleton');
    if (!tl) return;
    const digest = this.resolveDigest(tl);
    const brief = (digest.brief || digest.headline || tl.summary?.headline || '').trim();
    if (!brief) return;
    box.appendChild(createEl(doc, 'p', { cls: 'pfc-tl-brief__text', text: brief }));
  }

  private renderSummary(tl: TimelineData | null): void {
    const box = this.q('tl-summary');
    if (!box) return;
    const doc = box.ownerDocument;
    clearNode(box);
    if (this.state.loading && !tl) {
      for (let i = 0; i < 3; i += 1) box.appendChild(createEl(doc, 'div', { cls: 'pfc-tl-card is-skeleton' }));
      return;
    }
    const s: TimelineSummary = tl?.summary ?? {};
    const screen = (s.pc_minutes ?? 0) + (s.phone_minutes ?? 0);
    const places = s.places_visited ?? [];
    const placeText = s.first_place && s.last_place
      ? `${s.first_place} → ${s.last_place}`
      : s.first_place || s.last_place || '';
    const tripText = s.trip_minutes ? `出行 ${fmtDur(s.trip_minutes)}` : '';
    const sleepItem = (tl?.items ?? []).find((i) => i.kind === 'sleep');
    const wakeText = sleepItem ? `起床 ${hhmm(sleepItem.end || '')}` : '';
    const tasksKnown = s.tasks_total !== null && s.tasks_total !== undefined;
    const tasksText = tasksKnown ? `${s.tasks_done ?? 0} / ${s.tasks_total} 完成` : '无数据';
    const stepsValue = s.steps === null || s.steps === undefined || !Number.isFinite(Number(s.steps))
      ? '无数据'
      : `${Math.max(0, Math.round(Number(s.steps)))} 步`;
    const placeCount = places.length || (placeText ? 1 : 0);
    const cards: { label: string; value: string; sub: string; accent: string }[] = [
      {
        label: '睡眠',
        value: s.sleep_minutes === null || s.sleep_minutes === undefined ? '无数据' : fmtDur(s.sleep_minutes),
        sub: wakeText,
        accent: 'is-blue',
      },
      {
        label: '步数',
        value: stepsValue,
        sub: '',
        accent: 'is-orange',
      },
      {
        label: '位置',
        value: placeCount ? `${placeCount} 个地点` : '无数据',
        sub: [placeText, tripText].filter(Boolean).join(' · '),
        accent: 'is-green',
      },
      {
        label: '屏幕使用',
        value: screen ? fmtDur(screen) : '无数据',
        sub: screen ? `电脑 ${fmtDur(s.pc_minutes ?? 0)} · 手机 ${fmtDur(s.phone_minutes ?? 0)}` : '',
        accent: 'is-purple',
      },
      {
        label: '待办完成',
        value: tasksText,
        sub: tasksKnown && s.tasks_total ? `完成率 ${Math.round(((s.tasks_done ?? 0) / Math.max(s.tasks_total, 1)) * 100)}%` : '',
        accent: 'is-orange',
      },
      {
        label: '录音记录',
        value: `${s.voice_count ?? 0} 条`,
        sub: s.voice_count ? `合计 ${fmtDur(s.voice_minutes ?? 0)}` : '',
        accent: '',
      },
    ];
    for (const c of cards) {
      const card = createEl(doc, 'div', { cls: `pfc-tl-card ${c.accent}`.trim() });
      card.appendChild(createEl(doc, 'div', { cls: 'pfc-tl-card__label', text: c.label }));
      card.appendChild(createEl(doc, 'div', { cls: 'pfc-tl-card__value', text: c.value }));
      if (c.sub) card.appendChild(createEl(doc, 'div', { cls: 'pfc-tl-card__sub', text: c.sub }));
      box.appendChild(card);
    }
  }

  private renderTimeline(tl: TimelineData | null, doc: Document): void {
    const list = this.q('tl-list');
    if (!list) return;
    clearNode(list);
    const all = tl?.items ?? [];
    const items = this.filteredItems(all);
    const summaryMode = this.state.filter === 'summary';
    const countText = !tl
      ? ''
      : summaryMode
        ? '今日摘要'
        : this.state.filter === 'all'
          ? `共 ${all.length} 条`
          : `${items.length} 条`;
    this.setText('tl-count', countText);
    this.root?.querySelectorAll<HTMLElement>('[data-action="tl-filter"]').forEach((chip) => {
      chip.classList.toggle('is-active', chip.dataset.filter === this.state.filter);
    });
    if (this.state.loading && !tl) {
      list.appendChild(createEl(doc, 'div', { cls: 'pfc-tl-empty', text: '正在加载…' }));
      return;
    }
    if (!tl) {
      list.appendChild(createEl(doc, 'div', { cls: 'pfc-tl-empty', text: '暂无时间轴数据' }));
      return;
    }
    if (summaryMode) {
      if (all.length === 0 && !tl.summary?.headline) {
        list.appendChild(createEl(doc, 'div', { cls: 'pfc-tl-empty', text: '当天暂无事件' }));
        return;
      }
      this.renderDigestView(tl, doc, list);
      return;
    }
    if (all.length === 0) {
      list.appendChild(createEl(doc, 'div', { cls: 'pfc-tl-empty', text: '当天暂无事件' }));
      return;
    }
    for (const raw of items) {
      const cls = ['window_focus', 'browser_highlight', 'ai_doc'].includes(raw.kind) ? ' is-pc' : '';
      const merged = (raw.occurrences ?? 1) > 1;
      const row = createEl(doc, 'div', {
        cls: `pfc-tl-row${cls}${merged ? ' is-merged' : ''}`,
        attrs: { 'data-kind': raw.kind, 'data-ref': raw.ref || '' },
      });
      if (raw.details?.length) row.title = raw.details.join(' · ');
      const time = createEl(doc, 'div', { cls: 'pfc-tl-row__time' });
      time.appendChild(createEl(doc, 'strong', { text: hhmm(raw.start) }));
      if (raw.end && raw.end !== raw.start) time.appendChild(createEl(doc, 'span', { text: hhmm(raw.end) }));
      row.appendChild(time);
      const rail = createEl(doc, 'div', { cls: 'pfc-tl-row__rail' });
      rail.appendChild(createEl(doc, 'i', { cls: `pfc-tl-dot pfc-tl-dot--${raw.kind}` }));
      row.appendChild(rail);
      const body = createEl(doc, 'div', { cls: 'pfc-tl-row__body' });
      const titleLine = createEl(doc, 'div', { cls: 'pfc-tl-row__title-line' });
      titleLine.appendChild(createEl(doc, 'span', { cls: 'pfc-tl-row__title', text: raw.title }));
      const kindLabel = raw.kind === 'window_focus' && raw.title.startsWith('手机') ? '手机' : KIND_LABEL[raw.kind] || raw.kind;
      titleLine.appendChild(createEl(doc, 'span', { cls: 'pfc-tl-kind', text: kindLabel }));
      if (typeof raw.duration_minutes === 'number' && raw.duration_minutes > 0 && !merged) {
        titleLine.appendChild(createEl(doc, 'span', { cls: 'pfc-tl-duration', text: fmtDur(raw.duration_minutes) }));
      }
      if (merged) titleLine.appendChild(createEl(doc, 'span', { cls: 'pfc-tl-merged', text: `合并 ${raw.occurrences} 段` }));
      if (raw.important) titleLine.appendChild(createEl(doc, 'span', { cls: 'pfc-tl-important', text: '重点' }));
      if (raw.confidence === 'low') titleLine.appendChild(createEl(doc, 'span', { cls: 'pfc-tl-confidence', text: '待确认' }));
      body.appendChild(titleLine);
      body.appendChild(createEl(doc, 'div', { cls: 'pfc-tl-row__summary', text: raw.summary }));
      row.appendChild(body);
      list.appendChild(row);
    }
    for (const gap of tl.gaps ?? []) {
      list.appendChild(
        createEl(doc, 'div', {
          cls: 'pfc-tl-gap-inline',
          text: `数据缺口 · ${hhmm(gap.start)}–${hhmm(gap.end)} · ${gap.source}：${gap.reason}`,
        }),
      );
    }
  }

  private renderDigestView(tl: TimelineData, doc: Document, list: HTMLElement): void {
    const wrap = createEl(doc, 'section', { cls: 'pfc-tl-digest', attrs: { 'data-role': 'tl-digest' } });
    const activities = this.resolveDigest(tl).activities ?? [];
    if (activities.length > 0) {
      for (const act of activities) {
        const kind = act.kind || 'summary';
        const row = createEl(doc, 'div', { cls: 'pfc-tl-row', attrs: { 'data-kind': kind, 'data-ref': 'digest-summary' } });
        row.title = act.summary || act.title;
        const time = createEl(doc, 'div', { cls: 'pfc-tl-row__time' });
        const startText = hhmm(act.start || '');
        const endText = hhmm(act.end || '');
        time.appendChild(createEl(doc, 'strong', { text: startText === '--:--' ? '' : startText }));
        if (startText !== '--:--' && endText !== '--:--' && endText !== startText) time.appendChild(createEl(doc, 'span', { text: endText }));
        row.appendChild(time);
        const rail = createEl(doc, 'div', { cls: 'pfc-tl-row__rail' });
        rail.appendChild(createEl(doc, 'i', { cls: `pfc-tl-dot pfc-tl-dot--${kind}` }));
        row.appendChild(rail);
        const body = createEl(doc, 'div', { cls: 'pfc-tl-row__body' });
        body.appendChild(createEl(doc, 'div', { cls: 'pfc-tl-row__title', text: act.title }));
        if (act.summary) body.appendChild(createEl(doc, 'div', { cls: 'pfc-tl-row__summary', text: act.summary }));
        row.appendChild(body);
        wrap.appendChild(row);
      }
      list.appendChild(wrap);
      return;
    }
    const items = [...(tl.items ?? [])]
      .filter((it) => it.kind !== 'notification')
      .sort((a, b) => String(a.start || '').localeCompare(String(b.start || '')));
    if (items.length === 0) {
      wrap.appendChild(createEl(doc, 'div', { cls: 'pfc-tl-empty', text: '当天暂无事件' }));
      list.appendChild(wrap);
      return;
    }
    for (const raw of items) {
      const row = createEl(doc, 'div', {
        cls: 'pfc-tl-row',
        attrs: { 'data-kind': raw.kind, 'data-ref': raw.ref || '' },
      });
      if (raw.details?.length) row.title = raw.details.join(' · ');
      const time = createEl(doc, 'div', { cls: 'pfc-tl-row__time' });
      time.appendChild(createEl(doc, 'strong', { text: hhmm(raw.start) }));
      if (raw.end && raw.end !== raw.start) time.appendChild(createEl(doc, 'span', { text: hhmm(raw.end) }));
      row.appendChild(time);
      const rail = createEl(doc, 'div', { cls: 'pfc-tl-row__rail' });
      rail.appendChild(createEl(doc, 'i', { cls: `pfc-tl-dot pfc-tl-dot--${raw.kind}` }));
      row.appendChild(rail);
      const body = createEl(doc, 'div', { cls: 'pfc-tl-row__body' });
      body.appendChild(createEl(doc, 'div', { cls: 'pfc-tl-row__title', text: raw.title }));
      if (raw.summary) body.appendChild(createEl(doc, 'div', { cls: 'pfc-tl-row__summary', text: raw.summary }));
      row.appendChild(body);
      wrap.appendChild(row);
    }
    list.appendChild(wrap);
  }

  private factValue(tl: TimelineData | null): string[] {
    if (this.state.source === 'archive') {
      const facts = this.state.facts;
      return facts.length ? facts : ['归档中未记录总结'];
    }
    const s = tl?.summary ?? {};
    return [
      `首次地点：${s.first_place || '无数据'}`,
      `最后地点：${s.last_place || '无数据'}`,
      `到访地点：${(s.places_visited ?? []).join('、') || '无数据'}`,
      `停留 / 出行：${fmtDur(s.stay_minutes ?? 0)} / ${fmtDur(s.trip_minutes ?? 0)}`,
      `出行方式：${(s.trip_modes ?? []).join('、') || '无数据'}`,
      `语音记录：${s.voice_count ?? 0} 条 · ${fmtDur(s.voice_minutes ?? 0)}`,
      `屏幕使用：电脑 ${fmtDur(s.pc_minutes ?? 0)} · 手机 ${fmtDur(s.phone_minutes ?? 0)}`,
      `通知：${s.notifications ?? 0} 条`,
    ];
  }

  private renderFacts(tl: TimelineData | null): void {
    const box = this.q('tl-facts');
    if (!box) return;
    const doc = box.ownerDocument;
    clearNode(box);
    for (const line of this.factValue(tl)) {
      box.appendChild(createEl(doc, 'div', { cls: 'pfc-tl-fact', text: line }));
    }
  }

  private renderSources(tl: TimelineData | null): void {
    const box = this.q('tl-sources');
    if (!box) return;
    const doc = box.ownerDocument;
    clearNode(box);
    if (this.state.source === 'archive') {
      box.appendChild(createEl(doc, 'div', { cls: 'pfc-tl-muted', text: '离线归档' }));
      return;
    }
    const sources = tl?.summary?.sources ?? {};
    const stateText: Record<string, string> = { ok: '正常', missing: '缺失', partial: '部分' };
    for (const key of Object.keys(SOURCE_LABEL)) {
      const st = sources[key] || 'missing';
      const row = createEl(doc, 'div', { cls: 'pfc-tl-source-row' });
      const name = createEl(doc, 'span', { cls: 'pfc-tl-source-name' });
      name.appendChild(createEl(doc, 'i', { cls: `pfc-tl-srcdot is-${st}` }));
      name.appendChild(createEl(doc, 'span', { text: SOURCE_LABEL[key] }));
      row.appendChild(name);
      row.appendChild(createEl(doc, 'span', { cls: `pfc-tl-source-state is-${st}`, text: stateText[st] || st }));
      box.appendChild(row);
    }
  }

  private renderGaps(tl: TimelineData | null, doc: Document): void {
    const box = this.q('tl-gaps');
    if (!box) return;
    clearNode(box);
    const gaps: TimelineGap[] = tl?.gaps ?? [];
    if (gaps.length === 0) {
      box.appendChild(createEl(doc, 'div', { cls: 'pfc-tl-muted', text: '无显著缺口' }));
      return;
    }
    for (const gap of gaps) {
      box.appendChild(
        createEl(doc, 'div', {
          cls: 'pfc-tl-gap-card',
          text: `${hhmm(gap.start)}–${hhmm(gap.end)} · ${gap.source}：${gap.reason}`,
        }),
      );
    }
  }

  private renderArchiveInfo(): void {
    const box = this.q('tl-archive-info');
    if (!box) return;
    const doc = box.ownerDocument;
    clearNode(box);
    const settings = this.settings();
    const folder = settings.traceFolder || 'PFC/trace';
    const path = tracePathFor(folder, this.state.date);
    box.appendChild(createEl(doc, 'div', { cls: 'pfc-tl-archive-line', text: `路径：${path}` }));
    box.appendChild(
      createEl(doc, 'div', {
        cls: 'pfc-tl-archive-line',
        text: `自动归档：${settings.hubAutoArchive ? '开启' : '关闭'}`,
      }),
    );
    if (this.state.archiveText) {
      box.appendChild(createEl(doc, 'div', { cls: 'pfc-tl-archive-status', text: this.state.archiveText }));
    }
  }
}

/**
 * 兼容旧工作区的独立时间轴视图包装：正常入口已改为嵌入 Todo 主界面，
 * 不再主动创建此视图；保留注册仅用于读取旧布局与兼容既有测试。
 */
export class PfcTimelineView extends ItemView {
  private services: PluginServices;
  private panel: PfcTimelinePanel | null = null;

  constructor(leaf: WorkspaceLeaf, services: PluginServices) {
    super(leaf);
    this.services = services;
  }

  override getViewType(): string {
    return VIEW_TYPE_TIMELINE;
  }

  override getDisplayText(): string {
    return '行程时间轴';
  }

  override getIcon(): string {
    return 'activity';
  }

  override async onOpen(): Promise<void> {
    this.contentEl.innerHTML = '';
    this.panel = new PfcTimelinePanel(this.services, { embedded: false });
    await this.panel.mount(this.contentEl);
  }

  override async onClose(): Promise<void> {
    this.panel?.destroy();
    this.panel = null;
  }
}