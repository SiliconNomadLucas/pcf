import { ItemView, type WorkspaceLeaf } from 'obsidian';
import { VIEW_TYPE_TIMELINE } from '../core/constants';
import type { PluginServices } from '../core/ports';
import {
  latestTraceDateFromFiles,
  parseTraceMarkdown,
  tracePathFor,
  writeTraceArchive,
  type TimelineData,
  type TimelineGap,
  type TimelineItem,
  type TimelineSummary,
} from '../core/trace';
import { createEl, createIcon } from './view-helpers';

const FILTER_DEFS: { id: string; label: string }[] = [
  { id: 'all', label: '全部' },
  { id: 'important', label: '重要' },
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

interface TimelineState {
  date: string;
  timeline: TimelineData | null;
  source: 'hub' | 'archive' | null;
  facts: string[];
  loading: boolean;
  error: string;
  offlineReason: string;
  filter: string;
  privacy: boolean;
  archiveText: string;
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
 * 行程时间轴独立视图（v0.2 demo）：
 * - 从 PFC Hub 拉取 15 分钟聚合结果；成功后可按设置自动归档到 PFC/trace/YYYYMMDD.md；
 * - Hub 不可达时回退读取本地归档 Markdown；
 * - 只读视图，不修改任务文件；归档仅写受管区块，保留用户备注。
 */
export class PfcTimelineView extends ItemView {
  private services: PluginServices;
  private root: HTMLElement | null = null;
  private state: TimelineState;
  private onClickBound = (ev: MouseEvent): void => this.handleClick(ev);

  constructor(leaf: WorkspaceLeaf, services: PluginServices) {
    super(leaf);
    this.services = services;
    this.state = {
      date: localDateStr(),
      timeline: null,
      source: null,
      facts: [],
      loading: false,
      error: '',
      offlineReason: '',
      filter: 'all',
      privacy: false,
      archiveText: '',
      autoTimer: null,
      disposed: false,
    };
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
    this.state.disposed = false;
    this.buildShell();
    await this.initialize();
  }

  override async onClose(): Promise<void> {
    this.state.disposed = true;
    this.clearAutoTimer();
    this.root?.removeEventListener('click', this.onClickBound);
  }

  private clearAutoTimer(): void {
    if (this.state.autoTimer) {
      clearTimeout(this.state.autoTimer);
      this.state.autoTimer = null;
    }
  }

  private buildShell(): void {
    const doc = this.contentEl.ownerDocument ?? document;
    this.contentEl.innerHTML = '';
    const root = createEl(doc, 'div', { cls: 'pfc-timeline-view', attrs: { 'data-view': 'timeline' } });
    this.root = root;
    root.addEventListener('click', this.onClickBound);

    const header = createEl(doc, 'header', { cls: 'pfc-tl-header' });
    const brand = createEl(doc, 'div', { cls: 'pfc-tl-brand' });
    const mark = createEl(doc, 'div', { cls: 'pfc-tl-brand__icon' });
    mark.appendChild(createIcon(doc, 'activity'));
    brand.appendChild(mark);
    const brandText = createEl(doc, 'div', { cls: 'pfc-tl-brand__text' });
    brandText.appendChild(createEl(doc, 'h2', { cls: 'pfc-tl-brand__title', text: '行程时间轴' }));
    brandText.appendChild(createEl(doc, 'p', { cls: 'pfc-tl-brand__sub', text: '我的一天 · 睡眠 / 位置 / 设备 / 录音 / 待办' }));
    brand.appendChild(brandText);
    header.appendChild(brand);

    const actions = createEl(doc, 'div', { cls: 'pfc-tl-header__actions' });
    const status = createEl(doc, 'span', { cls: 'pfc-tl-status', attrs: { 'data-role': 'tl-status' } });
    status.appendChild(createEl(doc, 'i', { cls: 'pfc-tl-status__dot' }));
    status.appendChild(createEl(doc, 'span', { cls: 'pfc-tl-status__text', text: '连接中…' }));
    actions.appendChild(status);
    const privacyBtn = createEl(doc, 'button', {
      cls: 'pfc-tl-btn',
      text: '隐私模式',
      attrs: { type: 'button', 'data-action': 'tl-privacy', title: '隐藏地点、转写与通知摘要' },
    });
    actions.appendChild(privacyBtn);
    actions.appendChild(
      createEl(doc, 'button', {
        cls: 'pfc-tl-btn',
        text: '归档到 Vault',
        attrs: { type: 'button', 'data-action': 'tl-archive', title: '立即写入 PFC/trace/YYYYMMDD.md' },
      }),
    );
    actions.appendChild(
      createEl(doc, 'button', {
        cls: 'pfc-tl-btn pfc-tl-btn--primary',
        text: '刷新',
        attrs: { type: 'button', 'data-action': 'tl-refresh', title: '立即从 Hub 重新聚合' },
      }),
    );
    header.appendChild(actions);
    root.appendChild(header);

    const datebar = createEl(doc, 'section', { cls: 'pfc-tl-datebar' });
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
    dateText.appendChild(createEl(doc, 'div', { cls: 'pfc-tl-datebar__sub', attrs: { 'data-role': 'tl-date-sub' } }));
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

    const summary = createEl(doc, 'section', { cls: 'pfc-tl-summary', attrs: { 'data-role': 'tl-summary' } });
    root.appendChild(summary);

    const body = createEl(doc, 'section', { cls: 'pfc-tl-body' });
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
          cls: `pfc-tl-chip${def.id === 'all' ? ' is-active' : ''}`,
          text: def.label,
          attrs: { type: 'button', 'data-action': 'tl-filter', 'data-filter': def.id },
        }),
      );
    }
    head.appendChild(filters);
    main.appendChild(head);
    main.appendChild(createEl(doc, 'div', { cls: 'pfc-tl-list', attrs: { 'data-role': 'tl-list' } }));
    body.appendChild(main);

    const side = createEl(doc, 'aside', { cls: 'pfc-tl-side' });
    const factsPanel = createEl(doc, 'div', { cls: 'pfc-tl-panel' });
    factsPanel.appendChild(createEl(doc, 'h3', { text: '当天总结' }));
    factsPanel.appendChild(createEl(doc, 'div', { cls: 'pfc-tl-facts', attrs: { 'data-role': 'tl-facts' } }));
    side.appendChild(factsPanel);

    const sourcePanel = createEl(doc, 'div', { cls: 'pfc-tl-panel' });
    sourcePanel.appendChild(createEl(doc, 'h3', { text: '数据来源' }));
    sourcePanel.appendChild(createEl(doc, 'div', { cls: 'pfc-tl-sources', attrs: { 'data-role': 'tl-sources' } }));
    side.appendChild(sourcePanel);

    const gapPanel = createEl(doc, 'div', { cls: 'pfc-tl-panel' });
    gapPanel.appendChild(createEl(doc, 'h3', { text: '数据缺口' }));
    gapPanel.appendChild(createEl(doc, 'div', { cls: 'pfc-tl-gaps', attrs: { 'data-role': 'tl-gaps' } }));
    side.appendChild(gapPanel);

    const archivePanel = createEl(doc, 'div', { cls: 'pfc-tl-panel pfc-tl-panel--archive' });
    archivePanel.appendChild(createEl(doc, 'h3', { text: '归档与隐私' }));
    archivePanel.appendChild(createEl(doc, 'div', { cls: 'pfc-tl-archive', attrs: { 'data-role': 'tl-archive-info' } }));
    side.appendChild(archivePanel);
    body.appendChild(side);
    root.appendChild(body);

    const footer = createEl(doc, 'footer', { cls: 'pfc-tl-footer' });
    footer.appendChild(createEl(doc, 'span', { text: 'PFC 行程时间轴 · 15 分钟自动刷新 · Vault 只写 PFC/trace 归档' }));
    const apiText = createEl(doc, 'span', { attrs: { 'data-role': 'tl-api' } });
    footer.appendChild(apiText);
    root.appendChild(footer);

    this.contentEl.appendChild(root);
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
    if (!settings.hubUrl || !settings.hubToken) {
      this.state.offlineReason = settings.hubUrl
        ? '未配置 Hub 设备 Token'
        : '未配置 Hub 地址（离线模式）';
      const latest = await this.latestArchiveDate();
      if (latest) {
        await this.loadArchive(latest);
      } else {
        this.state.error = `${this.state.offlineReason}，且 ${settings.traceFolder || 'PFC/trace'} 中还没有归档。请到设置页填写 Hub 地址与设备 Token。`;
        this.render();
      }
      return;
    }
    const today = localDateStr();
    await this.loadDate(today, true);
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

  private async loadDate(date: string, initial = false): Promise<void> {
    const settings = this.settings();
    this.state.date = date;
    this.state.loading = true;
    this.state.error = '';
    this.state.offlineReason = '';
    this.state.archiveText = '';
    this.render();
    try {
      const base = settings.hubUrl;
      if (!base || !settings.hubToken) throw new Error('未配置 Hub 地址或设备 Token');
      const tl = await this.fetchJson<TimelineData>(base, `/api/v1/timeline/${date}`);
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
      this.state.timeline = tl;
      this.state.source = 'hub';
      this.state.facts = [];
      this.state.filter = 'all';
      this.state.loading = false;
      this.render();
      if (settings.hubAutoArchive) await this.archiveCurrent(false);
      else this.render();
      this.scheduleAutoRefresh();
    } catch (err) {
      if (this.state.disposed) return;
      const message = err instanceof Error ? err.message : String(err);
      this.state.loading = false;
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
    const folder = settings.traceFolder || 'PFC/trace';
    const path = tracePathFor(folder, date);
    try {
      const content = await this.services.vaultFiles.read(path);
      if (!content) return false;
      const parsed = parseTraceMarkdown(content, date);
      const timezone = new Date().getTimezoneOffset();
      void timezone;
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
      this.state.filter = 'all';
      this.state.loading = false;
      this.state.error = '';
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

  private scheduleAutoRefresh(): void {
    this.clearAutoTimer();
    if (this.state.disposed || this.state.source !== 'hub' || !this.state.timeline) return;
    if (this.state.date !== localDateStr()) return;
    if (!this.state.timeline.next_refresh_at) return;
    const next = Date.parse(this.state.timeline.next_refresh_at);
    if (!Number.isFinite(next)) return;
    const delay = Math.max(15000, Math.min(next - Date.now() + 3000, 60 * 60 * 1000));
    this.state.autoTimer = setTimeout(() => {
      if (this.state.disposed) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        this.scheduleAutoRefresh();
        return;
      }
      void this.loadDate(this.state.date, false);
    }, delay);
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
      void this.loadDate(this.state.date, false);
      return;
    }
    if (action === 'tl-privacy') {
      this.state.privacy = !this.state.privacy;
      this.render();
      return;
    }
    if (action === 'tl-archive') {
      void this.archiveCurrent(true);
      return;
    }
    if (action === 'tl-filter') {
      this.state.filter = actionEl.dataset.filter || 'all';
      this.render();
    }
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

  private mask(item: TimelineItem): TimelineItem {
    if (!this.state.privacy) return item;
    if (item.kind === 'stay' || item.kind === 'trip') {
      return { ...item, title: '地点已隐藏', summary: '已开启隐私模式' };
    }
    if (item.kind === 'voice') return { ...item, summary: '转写摘要已隐藏（隐私模式）' };
    if (item.kind === 'notification') return { ...item, summary: '消息摘要已隐藏（隐私模式）' };
    if (item.kind === 'browser_highlight' || item.kind === 'window_focus') {
      return { ...item, summary: '内容已隐藏（隐私模式）' };
    }
    return item;
  }

  private render(): void {
    if (!this.root) return;
    const doc = this.root.ownerDocument;
    const settings = this.settings();
    const tl = this.state.timeline;
    const isToday = this.state.date === localDateStr();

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
    this.setText(
      'tl-date-sub',
      `${this.state.date}${isToday ? ' · 每 15 分钟自动刷新' : ' · 历史日期'}${this.state.source === 'archive' ? ' · 来自 PFC/trace 归档' : ''}`,
    );
    this.setText('tl-generated', tl ? `数据截至 ${hhmm(tl.generated_at)}` : '');
    this.setText(
      'tl-next-refresh',
      tl && this.state.source === 'hub'
        ? isToday && tl.next_refresh_at
          ? `下次更新 ${hhmm(tl.next_refresh_at)}`
          : '历史日期不自动刷新'
        : '',
    );
    const apiText = this.q('tl-api');
    if (apiText) apiText.textContent = this.state.source === 'hub' ? `API ${settings.hubUrl}` : '';
    const privacyBtn = this.root.querySelector<HTMLElement>('[data-action="tl-privacy"]');
    if (privacyBtn) {
      privacyBtn.classList.toggle('is-active', this.state.privacy);
      privacyBtn.textContent = this.state.privacy ? '隐私模式 · 开' : '隐私模式';
    }

    // banner
    const banner = this.q('tl-banner');
    if (banner) {
      let bannerText = '';
      if (this.state.error) bannerText = this.state.error;
      else if (this.state.source === 'archive') bannerText = `${this.state.offlineReason || 'Hub 未连接'}，当前显示本地归档（只读，可能不是最新）。`;
      else if (tl?.stale) bannerText = '最新聚合失败，当前显示上次成功结果（stale）。';
      banner.textContent = bannerText;
      banner.classList.toggle('is-visible', bannerText !== '');
      banner.classList.toggle('is-error', Boolean(this.state.error));
    }

    this.renderSummary(tl);
    this.renderTimeline(tl, doc);
    this.renderFacts(tl);
    this.renderSources(tl);
    this.renderGaps(tl, doc);
    this.renderArchiveInfo();
  }

  private renderSummary(tl: TimelineData | null): void {
    const box = this.q('tl-summary');
    if (!box) return;
    const doc = box.ownerDocument;
    clearNode(box);
    if (this.state.loading && !tl) {
      for (let i = 0; i < 6; i += 1) box.appendChild(createEl(doc, 'div', { cls: 'pfc-tl-card is-skeleton' }));
      return;
    }
    const s: TimelineSummary = tl?.summary ?? {};
    const screen = (s.pc_minutes ?? 0) + (s.phone_minutes ?? 0);
    const placeText = this.state.privacy
      ? '已隐藏'
      : s.first_place && s.last_place
        ? `${s.first_place} → ${s.last_place}`
        : s.first_place || '无位置数据';
    const tasksText = s.tasks_total === null || s.tasks_total === undefined
      ? '无任务数据'
      : `${s.tasks_done ?? 0} / ${s.tasks_total} 完成`;
    const cards: { label: string; value: string; sub: string; accent: string }[] = [
      {
        label: '睡眠',
        value: s.sleep_minutes === null || s.sleep_minutes === undefined ? '无数据' : fmtDur(s.sleep_minutes),
        sub: '来源：健康',
        accent: 'is-blue',
      },
      {
        label: '位置与出行',
        value: fmtDur((s.stay_minutes ?? 0) + (s.trip_minutes ?? 0)),
        sub: `${placeText} · 出行 ${fmtDur(s.trip_minutes ?? 0)}`,
        accent: 'is-green',
      },
      {
        label: '屏幕使用',
        value: screen ? fmtDur(screen) : '无数据',
        sub: `电脑 ${fmtDur(s.pc_minutes ?? 0)} · 手机 ${fmtDur(s.phone_minutes ?? 0)}`,
        accent: 'is-purple',
      },
      {
        label: '录音记录',
        value: `${s.voice_count ?? 0} 条`,
        sub: `合计 ${fmtDur(s.voice_minutes ?? 0)} · 音频在手机`,
        accent: '',
      },
      {
        label: '待办完成',
        value: tasksText,
        sub: s.tasks_total ? `完成率 ${Math.round(((s.tasks_done ?? 0) / Math.max(s.tasks_total, 1)) * 100)}%` : '来自插件任务快照',
        accent: 'is-orange',
      },
      {
        label: '阅读 / 运动',
        value: `${fmtDur(s.reading_minutes ?? 0)} / ${fmtDur(s.workout_minutes ?? 0)}`,
        sub: '阅读 / 运动',
        accent: 'is-green',
      },
    ];
    for (const c of cards) {
      const card = createEl(doc, 'div', { cls: `pfc-tl-card ${c.accent}`.trim() });
      card.appendChild(createEl(doc, 'div', { cls: 'pfc-tl-card__label', text: c.label }));
      card.appendChild(createEl(doc, 'div', { cls: 'pfc-tl-card__value', text: c.value }));
      card.appendChild(createEl(doc, 'div', { cls: 'pfc-tl-card__sub', text: c.sub }));
      box.appendChild(card);
    }
  }

  private renderTimeline(tl: TimelineData | null, doc: Document): void {
    const list = this.q('tl-list');
    if (!list) return;
    clearNode(list);
    const all = tl?.items ?? [];
    const items = this.filteredItems(all);
    this.setText(
      'tl-count',
      tl
        ? `共 ${all.length} 条事件，当前显示 ${items.length} 条 · ${this.state.privacy ? '隐私模式已开启' : '按归档口径脱敏（无坐标/完整转写）'}`
        : '',
    );
    this.root?.querySelectorAll<HTMLElement>('[data-action="tl-filter"]').forEach((chip) => {
      chip.classList.toggle('is-active', chip.dataset.filter === this.state.filter);
    });
    if (this.state.loading && !tl) {
      list.appendChild(createEl(doc, 'div', { cls: 'pfc-tl-empty', text: '正在加载当天时间轴…' }));
      return;
    }
    if (!tl) {
      list.appendChild(createEl(doc, 'div', { cls: 'pfc-tl-empty', text: '暂无可显示的时间轴数据。' }));
      return;
    }
    if (all.length === 0) {
      list.appendChild(
        createEl(doc, 'div', {
          cls: 'pfc-tl-empty',
          text: '当天暂无事件。可等待采集端上报，或点击“最近有数据”查看历史日期。',
        }),
      );
    }
    for (const raw of items) {
      const item = this.mask(raw);
      const cls = ['window_focus', 'browser_highlight', 'ai_doc'].includes(raw.kind) ? ' is-pc' : '';
      const row = createEl(doc, 'div', { cls: `pfc-tl-row${cls}`, attrs: { 'data-kind': raw.kind } });
      const time = createEl(doc, 'div', { cls: 'pfc-tl-row__time' });
      time.appendChild(createEl(doc, 'strong', { text: hhmm(raw.start) }));
      if (raw.end && raw.end !== raw.start) time.appendChild(createEl(doc, 'span', { text: hhmm(raw.end) }));
      row.appendChild(time);
      const rail = createEl(doc, 'div', { cls: 'pfc-tl-row__rail' });
      rail.appendChild(createEl(doc, 'i', { cls: `pfc-tl-dot pfc-tl-dot--${raw.kind}` }));
      row.appendChild(rail);
      const body = createEl(doc, 'div', { cls: 'pfc-tl-row__body' });
      const titleLine = createEl(doc, 'div', { cls: 'pfc-tl-row__title-line' });
      titleLine.appendChild(createEl(doc, 'span', { cls: 'pfc-tl-row__title', text: item.title }));
      const kindLabel = raw.kind === 'window_focus' && item.title.startsWith('手机') ? '手机' : KIND_LABEL[raw.kind] || raw.kind;
      titleLine.appendChild(createEl(doc, 'span', { cls: 'pfc-tl-kind', text: kindLabel }));
      if (raw.important) titleLine.appendChild(createEl(doc, 'span', { cls: 'pfc-tl-important', text: '重要' }));
      titleLine.appendChild(createEl(doc, 'span', { cls: 'pfc-tl-confidence', text: `置信度 ${raw.confidence || 'medium'}` }));
      body.appendChild(titleLine);
      body.appendChild(createEl(doc, 'div', { cls: 'pfc-tl-row__summary', text: item.summary }));
      body.appendChild(createEl(doc, 'div', { cls: 'pfc-tl-row__ref', text: raw.ref || '' }));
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

  private factValue(tl: TimelineData | null): string[] {
    if (this.state.source === 'archive') {
      const facts = this.state.facts;
      return facts.length ? facts : ['归档中未记录总结'];
    }
    const s = tl?.summary ?? {};
    const p = (v: string) => (this.state.privacy ? '已隐藏（隐私模式）' : v);
    return [
      `首次地点：${p(s.first_place || '无数据')}`,
      `最后地点：${p(s.last_place || '无数据')}`,
      `到访地点：${p((s.places_visited ?? []).join('、') || '无数据')}`,
      `停留 / 出行：${fmtDur(s.stay_minutes ?? 0)} / ${fmtDur(s.trip_minutes ?? 0)}`,
      `出行方式：${(s.trip_modes ?? []).join('、') || '无数据'}`,
      `语音记录：${s.voice_count ?? 0} 条 · ${fmtDur(s.voice_minutes ?? 0)}`,
      `屏幕使用：电脑 ${fmtDur(s.pc_minutes ?? 0)} · 手机 ${fmtDur(s.phone_minutes ?? 0)}`,
      `通知：${s.notifications ?? 0} 条（仅白名单摘要）`,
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
      box.appendChild(createEl(doc, 'div', { cls: 'pfc-tl-muted', text: '离线归档模式下不展示实时来源状态。' }));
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
    box.appendChild(createEl(doc, 'div', { cls: 'pfc-tl-archive-line', text: `归档路径：${path}` }));
    box.appendChild(
      createEl(doc, 'div', {
        cls: 'pfc-tl-archive-line',
        text: `自动归档：${settings.hubAutoArchive ? '开启' : '关闭'} · 受管区块哈希未变不重写，保留“用户备注”`,
      }),
    );
    box.appendChild(
      createEl(doc, 'div', {
        cls: 'pfc-tl-archive-line pfc-tl-muted',
        text: '归档不含精确坐标、完整 URL、通知原文与原始音频；Hub 不可达时可离线只读打开。',
      }),
    );
    if (this.state.archiveText) {
      box.appendChild(createEl(doc, 'div', { cls: 'pfc-tl-archive-status', text: this.state.archiveText }));
    }
  }
}