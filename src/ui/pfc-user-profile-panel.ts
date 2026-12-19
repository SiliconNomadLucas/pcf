/**
 * 「关于我」面板：在 PfcTodoView 右侧主区读取并编辑 PFC/user 下的用户画像 Markdown。
 * 所有读写都经过 VaultFilePort；UI 不直接访问 Vault。
 */

import { resolvePfcPaths } from '../core/paths';
import type { PluginServices } from '../core/ports';
import { canUseAiBudget, effectiveUsageCount, localUsageDate } from '../core/ai';
import {
  PROFILE_AI_MAX_FILES,
  PROFILE_AI_TOTAL_CHARS,
  collectKnowledgeDigest,
  formatProfileSourceLabel,
  requestProfileAiUpdates,
  type ProfileAiPreview,
  type ProfileAiUpdate,
} from '../core/profile-ai';
import {
  USER_PROFILE_DEFS,
  countPendingObservations,
  ensureUserProfileDocuments,
  isTemplateOnlyBody,
  loadUserProfileDocuments,
  parseUserProfileDocument,
  serializeUserMarkdown,
  stripDuplicateHeading,
  userProfileDir,
  type UserProfileDocument,
} from '../core/user-profile';
import { renderNotesMarkdown } from './notes-renderer';
import { createEl, createIcon } from './view-helpers';

type ProfileStatus = 'loading' | 'ready' | 'error';

interface ProfileState {
  status: ProfileStatus;
  files: UserProfileDocument[];
  dir: string;
  error: string;
  notice: string;
  editingId: string | null;
  draft: string;
  draftBaseRaw: string;
  editError: string;
  saving: boolean;
  aiBusy: boolean;
  aiError: string;
  aiNotice: string;
  aiPreview: ProfileAiPreview | null;
  aiSelected: string[];
  aiBaseRawById: Record<string, string>;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function localToday(): string {
  const d = new Date();
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function clearNode(node: Element): void {
  while (node.firstChild) node.removeChild(node.firstChild);
}

export class PfcUserProfilePanel {
  private services: PluginServices;
  private hostEl: HTMLElement | null = null;
  private root: HTMLElement | null = null;
  private state: ProfileState = {
    status: 'loading',
    files: [],
    dir: '',
    error: '',
    notice: '',
    editingId: null,
    draft: '',
    draftBaseRaw: '',
    editError: '',
    saving: false,
    aiBusy: false,
    aiError: '',
    aiNotice: '',
    aiPreview: null,
    aiSelected: [],
    aiBaseRawById: {},
  };
  private disposed = false;
  private onClickBound = (ev: MouseEvent): void => this.handleClick(ev);
  private onInputBound = (ev: Event): void => this.handleInput(ev);

  constructor(services: PluginServices) {
    this.services = services;
  }

  async mount(host: HTMLElement): Promise<void> {
    this.hostEl = host;
    this.disposed = false;
    this.buildShell();
    host.addEventListener('click', this.onClickBound);
    host.addEventListener('input', this.onInputBound);
    await this.load(true);
  }

  destroy(): void {
    this.disposed = true;
    this.hostEl?.removeEventListener('click', this.onClickBound);
    this.hostEl?.removeEventListener('input', this.onInputBound);
    this.root = null;
    this.hostEl = null;
  }

  /** 外部（同步/Agent）修改 PFC/user 时刷新；编辑中不覆盖草稿。 */
  async reloadFromDiskIfNotEditing(): Promise<boolean> {
    if (this.disposed) return false;
    if (this.state.editingId) return false;
    return this.load(false, true);
  }

  private settings() {
    return this.services.preferences.getSettings();
  }

  private profileDir(): string {
    const paths = resolvePfcPaths(this.settings().taskFilePath);
    return paths.userDir || userProfileDir(paths.baseDir);
  }

  private buildShell(): void {
    const host = this.hostEl;
    if (!host) return;
    const doc = host.ownerDocument;
    host.innerHTML = '';
    const root = createEl(doc, 'div', {
      cls: 'pfc-profile-view',
      attrs: { 'data-view': 'profile' },
    });
    this.root = root;

    const header = createEl(doc, 'header', { cls: 'pfc-profile-header' });
    const brand = createEl(doc, 'div', { cls: 'pfc-profile-brand' });
    const mark = createEl(doc, 'div', { cls: 'pfc-profile-brand__icon' });
    mark.appendChild(createIcon(doc, 'user-round'));
    brand.appendChild(mark);
    const brandText = createEl(doc, 'div', { cls: 'pfc-profile-brand__text' });
    brandText.appendChild(createEl(doc, 'h2', { cls: 'pfc-profile-brand__title', text: '关于我' }));
    brandText.appendChild(
      createEl(doc, 'p', { cls: 'pfc-profile-brand__sub', text: 'AI 对你的认识 · PFC/user · Markdown 长期档案' }),
    );
    brand.appendChild(brandText);
    header.appendChild(brand);

    const actions = createEl(doc, 'div', { cls: 'pfc-profile-header__actions' });
    const status = createEl(doc, 'span', { cls: 'pfc-profile-status', attrs: { 'data-role': 'profile-status' } });
    status.appendChild(createEl(doc, 'i', { cls: 'pfc-profile-status__dot' }));
    status.appendChild(createEl(doc, 'span', { cls: 'pfc-profile-status__text', text: '读取中…' }));
    actions.appendChild(status);
    actions.appendChild(
      createEl(doc, 'button', {
        cls: 'pfc-profile-btn',
        text: '从磁盘刷新',
        attrs: { type: 'button', 'data-action': 'profile-refresh', title: '重新读取 PFC/user 下的 Markdown' },
      }),
    );
    actions.appendChild(
      createEl(doc, 'button', {
        cls: 'pfc-profile-btn pfc-profile-btn--primary',
        text: '打开档案说明',
        attrs: { type: 'button', 'data-action': 'profile-open-readme', title: '在 Obsidian 中打开 PFC/user/README.md' },
      }),
    );
    header.appendChild(actions);
    root.appendChild(header);

    const note = createEl(doc, 'section', { cls: 'pfc-profile-note' });
    const noteIcon = createEl(doc, 'div', { cls: 'pfc-profile-note__icon' });
    noteIcon.appendChild(createIcon(doc, 'sparkles'));
    note.appendChild(noteIcon);
    const noteText = createEl(doc, 'div', { cls: 'pfc-profile-note__text' });
    noteText.appendChild(createEl(doc, 'div', { cls: 'pfc-profile-note__title', text: 'AI 的长期记忆，由你校准' }));
    noteText.appendChild(
      createEl(doc, 'div', {
        cls: 'pfc-profile-note__desc',
        text: '安排待办与日程前，AI 会先读这里来理解你的身份、目标、偏好与生活节律。稳定事实与推测观察分开记录；点任意卡片「编辑」即可直接校准，保存后写入 PFC/user 下对应的 Markdown。',
      }),
    );
    const tags = createEl(doc, 'div', { cls: 'pfc-profile-note__tags' });
    for (const tag of ['事实 / 观察分离', '保留依据与置信度', '仅长期信息', '用户可编辑']) {
      tags.appendChild(createEl(doc, 'span', { cls: 'pfc-profile-tag', text: tag }));
    }
    noteText.appendChild(tags);
    note.appendChild(noteText);
    root.appendChild(note);

    root.appendChild(createEl(doc, 'section', { cls: 'pfc-profile-ai', attrs: { 'data-role': 'profile-ai' } }));
    root.appendChild(createEl(doc, 'section', { cls: 'pfc-profile-stats', attrs: { 'data-role': 'profile-stats' } }));
    root.appendChild(createEl(doc, 'div', { cls: 'pfc-profile-banner', attrs: { 'data-role': 'profile-banner' } }));
    root.appendChild(createEl(doc, 'section', { cls: 'pfc-profile-grid', attrs: { 'data-role': 'profile-grid' } }));

    const footer = createEl(doc, 'footer', { cls: 'pfc-profile-footer' });
    footer.appendChild(
      createEl(doc, 'span', {
        text: 'PFC 关于我 · 读写 PFC/user/*.md · 更新约定见 PFC/user/README.md · 不记录凭据与一次性任务',
      }),
    );
    root.appendChild(footer);

    host.appendChild(root);
  }

  private q<T extends HTMLElement = HTMLElement>(role: string): T | null {
    return this.root?.querySelector(`[data-role="${role}"]`) as T | null;
  }

  private setText(role: string, text: string): void {
    const el = this.q(role);
    if (el) el.textContent = text;
  }

  private signature(docs: readonly UserProfileDocument[]): string {
    return docs.map((d) => `${d.path}\u0000${d.raw}`).join('\u0001');
  }

  private async load(ensure: boolean, external = false): Promise<boolean> {
    const dir = this.profileDir();
    this.state.dir = dir;
    if (!external) {
      this.state.status = this.state.files.length ? 'ready' : 'loading';
      if (ensure) this.state.error = '';
      this.render();
    }
    try {
      if (ensure) {
        const res = await ensureUserProfileDocuments(this.services.vaultFiles, dir, localToday());
        if (this.disposed) return false;
        const changed = this.signature(res.files) !== this.signature(this.state.files);
        this.state.files = res.files;
        this.state.status = 'ready';
        this.state.error = '';
        if (res.created.length > 0) {
          this.state.notice = `已创建 PFC/user 初始档案（${res.created.length} 个 Markdown 文件），可以直接编辑，或让 Agent 逐步归档`;
        }
        if (external && changed) this.state.notice = '已同步外部更新';
        this.render();
        return changed;
      }
      const docs = await loadUserProfileDocuments(this.services.vaultFiles, dir);
      if (this.disposed) return false;
      const changed = this.signature(docs) !== this.signature(this.state.files);
      this.state.files = docs;
      this.state.status = 'ready';
      this.state.error = '';
      if (external && changed) {
        this.state.notice = '已同步外部更新';
        this.render();
      } else if (!external) {
        this.render();
      }
      return changed;
    } catch (err) {
      if (this.disposed) return false;
      const message = err instanceof Error ? err.message : String(err);
      this.state.status = 'error';
      this.state.error = `读取 PFC/user 失败：${message}`;
      this.render();
      return false;
    }
  }

  private beginEdit(id: string): void {
    const doc = this.state.files.find((f) => f.def.id === id);
    if (!doc) return;
    this.state.editingId = id;
    this.state.draft = doc.body.trimEnd();
    this.state.draftBaseRaw = doc.raw;
    this.state.editError = '';
    this.state.notice = '';
    this.render();
    const editor = this.root?.querySelector<HTMLTextAreaElement>('[data-role="profile-editor"]');
    if (editor && typeof editor.focus === 'function') {
      editor.focus();
      try {
        editor.setSelectionRange(editor.value.length, editor.value.length);
      } catch {
        /* ignore */
      }
    }
  }

  private cancelEdit(): void {
    this.state.editingId = null;
    this.state.draft = '';
    this.state.draftBaseRaw = '';
    this.state.editError = '';
    this.state.saving = false;
    this.render();
  }

  private async saveEdit(): Promise<void> {
    const id = this.state.editingId;
    if (!id || this.state.saving) return;
    const doc = this.state.files.find((f) => f.def.id === id);
    if (!doc) {
      this.cancelEdit();
      return;
    }
    this.state.saving = true;
    this.state.editError = '';
    this.render();
    try {
      const latestRaw = await this.services.vaultFiles.read(doc.path);
      if (this.disposed) return;
      if (latestRaw === null || latestRaw === undefined) {
        throw new Error('文件已被删除，无法保存；请取消并刷新');
      }
      if (latestRaw !== this.state.draftBaseRaw) {
        throw new Error('该档案在编辑期间被外部更新（可能是同步或 Agent 写入），请取消后刷新再编辑');
      }
      const nextRaw = serializeUserMarkdown(doc.def, this.state.draft, localToday(), doc.meta);
      await this.services.vaultFiles.write(doc.path, nextRaw);
      if (this.disposed) return;
      const parsed = parseUserProfileDocument(doc.def, doc.path, nextRaw);
      this.state.files = this.state.files.map((f) => (f.def.id === id ? parsed : f));
      this.state.editingId = null;
      this.state.draft = '';
      this.state.draftBaseRaw = '';
      this.state.saving = false;
      this.state.error = '';
      this.state.notice = `已保存到 ${doc.path}`;
      this.render();
    } catch (err) {
      if (this.disposed) return;
      this.state.saving = false;
      this.state.editError = err instanceof Error ? err.message : String(err);
      this.render();
    }
  }

  private async generateAiProfile(): Promise<void> {
    if (this.state.aiBusy) return;
    const s = this.settings();
    if (!s.aiEnabled) {
      this.state.aiError = '按需 AI 未开启：请先点击「AI 设置」开启按需 AI，并填写接口地址与模型。';
      this.state.aiNotice = '';
      this.render();
      return;
    }
    if (!s.aiBaseUrl.trim()) {
      this.state.aiError = '尚未填写 AI 接口地址：请先到「AI 设置」补全接口地址与模型。';
      this.state.aiNotice = '';
      this.render();
      return;
    }
    if (!s.aiModelSmart.trim()) {
      this.state.aiError = '尚未填写智能模型：请先到「AI 设置」补全模型名称。';
      this.state.aiNotice = '';
      this.render();
      return;
    }
    if (!canUseAiBudget(s.aiUsageDate, s.aiUsageCount, s.aiDailyBudget)) {
      const used = effectiveUsageCount(s.aiUsageDate, s.aiUsageCount);
      this.state.aiError = `今日 AI 调用预算已用完（${used}/${s.aiDailyBudget} 次），可在「AI 设置」调整每日预算或明天再试。`;
      this.state.aiNotice = '';
      this.render();
      return;
    }
    if (this.state.files.length === 0) {
      this.state.aiError = '还没有可更新的用户画像：请先重试加载或创建初始档案。';
      this.state.aiNotice = '';
      this.render();
      return;
    }
    const kb = this.services.knowledgeBase;
    if (!kb || typeof kb.listMarkdownNotes !== 'function') {
      this.state.aiError = '当前环境无法读取知识库目录，暂时不能生成 AI 画像草案。';
      this.state.aiNotice = '';
      this.render();
      return;
    }

    const docs = this.state.files.slice();
    const today = localUsageDate();
    const model = s.aiModelSmart.trim();
    this.state.aiBusy = true;
    this.state.aiError = '';
    this.state.aiNotice = '';
    this.state.aiPreview = null;
    this.state.aiSelected = [];
    this.state.aiBaseRawById = {};
    this.render();
    try {
      const notes = await kb.listMarkdownNotes();
      const digest = await collectKnowledgeDigest(this.services.vaultFiles, notes, {
        profileDir: this.profileDir(),
        sourceFoldersRaw: s.profileKnowledgeFolders,
      });
      if (digest.included.length === 0) {
        throw new Error('知识库中没有可读取的 Markdown 笔记；请检查「AI 设置 → 画像读取范围」，或确认笔记不是空白/私密标注。');
      }
      const { updates } = await requestProfileAiUpdates({
        baseUrl: s.aiBaseUrl,
        apiKey: s.aiApiKey,
        model,
        digest,
        docs,
        today,
        timeoutMs: 60000,
        reasoningEffort: s.aiReasoningEffortSmart ?? s.aiReasoningEffort ?? 'default',
      });
      const baseRawById: Record<string, string> = {};
      for (const doc of docs) baseRawById[doc.def.id] = doc.raw;
      try {
        await this.services.preferences.updateSettings({
          aiUsageDate: today,
          aiUsageCount: effectiveUsageCount(s.aiUsageDate, s.aiUsageCount, new Date()) + 1,
        });
      } catch {
        /* 预算计数保存失败不影响已生成的草案 */
      }
      if (this.disposed) return;
      if (updates.length === 0) {
        this.state.aiPreview = null;
        this.state.aiSelected = [];
        this.state.aiBaseRawById = {};
        this.state.aiNotice = `AI 已阅读 ${digest.included.length} 篇笔记，现有画像已覆盖相关长期信息或笔记缺少可归档内容，本次无需更新。`;
      } else {
        this.state.aiPreview = {
          updates,
          includedFiles: digest.included.map((f) => f.path),
          totalChars: digest.totalChars,
          skippedFiles: digest.skippedFiles,
          truncated: digest.truncated,
          sourceLabel: digest.sourceLabel,
          model,
        };
        this.state.aiSelected = updates.map((u) => u.id);
        this.state.aiBaseRawById = baseRawById;
        this.state.aiNotice = `AI 已阅读 ${digest.included.length} 篇笔记并生成 ${updates.length} 份草案；请核对依据与变更后再应用。`;
      }
    } catch (err) {
      if (this.disposed) return;
      const message = err instanceof Error ? err.message : String(err);
      this.state.aiError = `生成画像草案失败：${message}`;
    } finally {
      if (!this.disposed) {
        this.state.aiBusy = false;
        this.render();
      }
    }
  }

  private async applyAiPreview(): Promise<void> {
    const preview = this.state.aiPreview;
    if (!preview || this.state.aiBusy) return;
    const selected = preview.updates.filter((u) => this.state.aiSelected.includes(u.id));
    if (selected.length === 0) {
      this.state.aiError = '请先勾选要应用的画像更新。';
      this.render();
      return;
    }
    this.state.aiBusy = true;
    this.state.aiError = '';
    this.state.aiNotice = '';
    this.render();
    const appliedIds: string[] = [];
    const conflicts: string[] = [];
    const updatedDocs = new Map<string, UserProfileDocument>();
    try {
      for (const update of selected) {
        const doc = this.state.files.find((f) => f.def.id === update.id);
        if (!doc) {
          conflicts.push(`${update.def.title}（档案已不存在）`);
          continue;
        }
        const baseRaw = this.state.aiBaseRawById[update.id];
        const latestRaw = await this.services.vaultFiles.read(doc.path);
        if (latestRaw === null || latestRaw === undefined) {
          conflicts.push(`${update.def.title}（文件已被删除）`);
          continue;
        }
        if (baseRaw === undefined || latestRaw !== baseRaw) {
          conflicts.push(`${update.def.title}（生成草案后已被修改）`);
          continue;
        }
        const nextRaw = serializeUserMarkdown(update.def, update.afterBody, localToday(), doc.meta);
        await this.services.vaultFiles.write(doc.path, nextRaw);
        updatedDocs.set(update.id, parseUserProfileDocument(update.def, doc.path, nextRaw));
        appliedIds.push(update.id);
      }
      if (this.disposed) return;
      if (updatedDocs.size > 0) {
        this.state.files = this.state.files.map((f) => updatedDocs.get(f.def.id) ?? f);
      }
      const appliedSet = new Set(appliedIds);
      const remaining = preview.updates.filter((u) => !appliedSet.has(u.id));
      if (remaining.length === 0) {
        this.state.aiPreview = null;
        this.state.aiSelected = [];
        this.state.aiBaseRawById = {};
      } else {
        this.state.aiPreview = { ...preview, updates: remaining };
        this.state.aiSelected = this.state.aiSelected.filter((id) => remaining.some((u) => u.id === id));
        for (const id of appliedIds) delete this.state.aiBaseRawById[id];
      }
      if (appliedIds.length > 0) {
        this.state.notice = `已将 ${appliedIds.length} 份画像更新写入 PFC/user`;
      }
      if (conflicts.length > 0) {
        this.state.aiError = `未应用：${conflicts.join('；')}。请丢弃草案并刷新后重新生成。`;
      } else if (appliedIds.length > 0) {
        this.state.aiNotice = remaining.length > 0
          ? `已应用 ${appliedIds.length} 份更新，还有 ${remaining.length} 份草案待处理。`
          : `已应用 ${appliedIds.length} 份更新；可在卡片中查看结果，或点编辑继续校准。`;
      }
    } catch (err) {
      if (this.disposed) return;
      const message = err instanceof Error ? err.message : String(err);
      this.state.aiError = `应用失败：${message}`;
      await this.load(false);
    } finally {
      if (!this.disposed) {
        this.state.aiBusy = false;
        this.render();
      }
    }
  }

  private discardAiPreview(): void {
    if (this.state.aiBusy) return;
    this.state.aiPreview = null;
    this.state.aiSelected = [];
    this.state.aiBaseRawById = {};
    this.state.aiError = '';
    this.state.aiNotice = '';
    this.render();
  }

  private toggleAiSelection(id: string): void {
    if (!this.state.aiPreview || this.state.aiBusy) return;
    if (!this.state.aiPreview.updates.some((u) => u.id === id)) return;
    this.state.aiSelected = this.state.aiSelected.includes(id)
      ? this.state.aiSelected.filter((x) => x !== id)
      : [...this.state.aiSelected, id];
    this.render();
  }

  private handleInput(ev: Event): void {
    const target = ev.target as HTMLElement | null;
    if (target && target.dataset && target.dataset.role === 'profile-editor') {
      this.state.draft = (target as HTMLTextAreaElement).value;
    }
  }

  private handleClick(ev: MouseEvent): void {
    const target = ev.target as Element | null;
    const actionEl =
      target && typeof target.closest === 'function' ? (target.closest('[data-action]') as HTMLElement | null) : null;
    if (!actionEl) return;
    const action = actionEl.dataset.action;
    if (action === 'profile-refresh') {
      void this.load(false);
      return;
    }
    if (action === 'profile-init') {
      void this.load(true);
      return;
    }
    if (action === 'profile-edit') {
      this.beginEdit(actionEl.dataset.profileId || '');
      return;
    }
    if (action === 'profile-cancel') {
      this.cancelEdit();
      return;
    }
    if (action === 'profile-save') {
      void this.saveEdit();
      return;
    }
    if (action === 'profile-open-readme') {
      const path = `${this.profileDir()}/README.md`;
      void Promise.resolve(this.services.openVaultPath?.(path)).catch(() => {
        /* 打开失败不影响面板 */
      });
      return;
    }
    if (action === 'profile-ai-build') {
      void this.generateAiProfile();
      return;
    }
    if (action === 'profile-ai-apply') {
      void this.applyAiPreview();
      return;
    }
    if (action === 'profile-ai-discard') {
      this.discardAiPreview();
      return;
    }
    if (action === 'profile-ai-toggle') {
      this.toggleAiSelection(actionEl.dataset.profileId || '');
      return;
    }
    if (action === 'profile-open-ai-settings') {
      void Promise.resolve(this.services.openPluginSettings?.()).catch(() => {
        /* 打开设置失败不影响面板 */
      });
      return;
    }
  }

  private render(): void {
    const root = this.root;
    if (!root) return;
    const doc = root.ownerDocument;
    const files = this.state.files;

    const status = this.q('profile-status');
    if (status) {
      const mode = this.state.status === 'loading' ? 'loading' : this.state.status === 'error' ? 'error' : 'ok';
      status.className = `pfc-profile-status is-${mode}`;
      const text = status.querySelector('.pfc-profile-status__text');
      if (text) {
        text.textContent =
          this.state.status === 'loading'
            ? '读取中…'
            : this.state.status === 'error'
              ? '读取失败'
              : `${files.length} / ${USER_PROFILE_DEFS.length} 份档案`;
      }
    }

    this.renderAiSection();

    const stats = this.q('profile-stats');
    if (stats) {
      clearNode(stats);
      const loadedIds = new Set(files.map((f) => f.def.id));
      const updated = files
        .map((f) => f.updated)
        .filter(Boolean)
        .sort()
        .pop();
      const pending = countPendingObservations(files);
      const cards: { label: string; value: string; sub: string; accent: string }[] = [
        {
          label: '已归档档案',
          value: `${loadedIds.size} / ${USER_PROFILE_DEFS.length}`,
          sub: this.state.dir || 'PFC/user',
          accent: 'purple',
        },
        { label: '最近更新', value: updated || '尚无', sub: '来自 frontmatter updated', accent: 'blue' },
        {
          label: '待确认观察',
          value: `${pending} 条`,
          sub: pending ? '在「观察与待确认」中校准' : '没有未确认的推测',
          accent: pending ? 'orange' : 'green',
        },
      ];
      for (const c of cards) {
        const card = createEl(doc, 'div', { cls: `pfc-profile-stat is-${c.accent}` });
        card.appendChild(createEl(doc, 'div', { cls: 'pfc-profile-stat__label', text: c.label }));
        card.appendChild(createEl(doc, 'div', { cls: 'pfc-profile-stat__value', text: c.value }));
        card.appendChild(createEl(doc, 'div', { cls: 'pfc-profile-stat__sub', text: c.sub }));
        stats.appendChild(card);
      }
    }

    const banner = this.q('profile-banner');
    if (banner) {
      const text = this.state.error || this.state.notice;
      banner.textContent = text;
      banner.classList.toggle('is-visible', text !== '');
      banner.classList.toggle('is-error', Boolean(this.state.error));
      banner.classList.toggle('is-notice', !this.state.error && Boolean(this.state.notice));
    }

    const grid = this.q('profile-grid');
    if (!grid) return;
    clearNode(grid);
    if (this.state.status === 'loading' && files.length === 0) {
      for (let i = 0; i < 4; i += 1) grid.appendChild(createEl(doc, 'div', { cls: 'pfc-profile-card is-skeleton' }));
      return;
    }
    if (this.state.status === 'error' && files.length === 0) {
      const empty = createEl(doc, 'div', { cls: 'pfc-profile-empty pfc-profile-empty--error' });
      empty.appendChild(createEl(doc, 'div', { cls: 'pfc-profile-empty__title', text: '无法读取 PFC/user' }));
      empty.appendChild(createEl(doc, 'div', { cls: 'pfc-profile-empty__desc', text: this.state.error }));
      empty.appendChild(
        createEl(doc, 'button', {
          cls: 'pfc-profile-btn pfc-profile-btn--primary',
          text: '重试',
          attrs: { type: 'button', 'data-action': 'profile-refresh' },
        }),
      );
      grid.appendChild(empty);
      return;
    }
    if (files.length === 0) {
      const empty = createEl(doc, 'div', { cls: 'pfc-profile-empty' });
      const icon = createEl(doc, 'div', { cls: 'pfc-profile-empty__icon' });
      icon.appendChild(createIcon(doc, 'user-round'));
      empty.appendChild(icon);
      empty.appendChild(createEl(doc, 'div', { cls: 'pfc-profile-empty__title', text: '还没有用户画像' }));
      empty.appendChild(
        createEl(doc, 'div', {
          cls: 'pfc-profile-empty__desc',
          text: '将在 PFC/user 下创建 README 与 6 个固定档案模板；AI 与你可以直接填写，后续由 Agent 持续增量归档。',
        }),
      );
      empty.appendChild(
        createEl(doc, 'button', {
          cls: 'pfc-profile-btn pfc-profile-btn--primary',
          text: '创建初始档案',
          attrs: { type: 'button', 'data-action': 'profile-init' },
        }),
      );
      grid.appendChild(empty);
      return;
    }

    for (const file of files) {
      const editing = this.state.editingId === file.def.id;
      const card = createEl(doc, 'article', {
        cls: `pfc-profile-card is-${file.def.accent}${file.def.wide ? ' is-wide' : ''}${editing ? ' is-editing' : ''}`,
        attrs: { 'data-profile-id': file.def.id, 'data-profile-path': file.path },
      });
      const head = createEl(doc, 'header', { cls: 'pfc-profile-card__head' });
      const icon = createEl(doc, 'div', { cls: 'pfc-profile-card__icon' });
      icon.appendChild(createIcon(doc, file.def.icon));
      head.appendChild(icon);
      const titleWrap = createEl(doc, 'div', { cls: 'pfc-profile-card__titles' });
      titleWrap.appendChild(createEl(doc, 'h3', { cls: 'pfc-profile-card__title', text: file.def.title }));
      titleWrap.appendChild(createEl(doc, 'div', { cls: 'pfc-profile-card__desc', text: file.def.description }));
      head.appendChild(titleWrap);
      const meta = createEl(doc, 'div', { cls: 'pfc-profile-card__meta' });
      meta.appendChild(createEl(doc, 'span', { cls: 'pfc-profile-updated', text: file.updated ? `更新于 ${file.updated}` : '未标注日期' }));
      if (!editing) {
        const editBtn = createEl(doc, 'button', {
          cls: 'pfc-profile-iconbtn',
          attrs: {
            type: 'button',
            'data-action': 'profile-edit',
            'data-profile-id': file.def.id,
            'aria-label': `编辑${file.def.title}`,
            title: `编辑 ${file.path}`,
          },
        });
        editBtn.appendChild(createIcon(doc, 'pencil'));
        meta.appendChild(editBtn);
      }
      head.appendChild(meta);
      card.appendChild(head);

      if (editing) {
        const editor = createEl(doc, 'textarea', {
          cls: 'pfc-profile-editor',
          attrs: {
            'data-role': 'profile-editor',
            rows: '12',
            spellcheck: 'false',
            placeholder: '用 Markdown 填写这一份档案；保存时会保留 frontmatter 并更新 updated 日期…',
          },
        }) as HTMLTextAreaElement;
        editor.value = this.state.draft;
        card.appendChild(editor);
        if (this.state.editError) {
          card.appendChild(createEl(doc, 'div', { cls: 'pfc-profile-edit-error', text: this.state.editError }));
        }
        const actions = createEl(doc, 'div', { cls: 'pfc-profile-edit-actions' });
        const saveBtn = createEl(doc, 'button', {
          cls: 'pfc-profile-btn pfc-profile-btn--primary',
          text: this.state.saving ? '保存中…' : '保存',
          attrs: { type: 'button', 'data-action': 'profile-save' },
        }) as HTMLButtonElement;
        saveBtn.disabled = this.state.saving;
        actions.appendChild(saveBtn);
        const cancelBtn = createEl(doc, 'button', {
          cls: 'pfc-profile-btn',
          text: '取消',
          attrs: { type: 'button', 'data-action': 'profile-cancel' },
        }) as HTMLButtonElement;
        cancelBtn.disabled = this.state.saving;
        actions.appendChild(cancelBtn);
        actions.appendChild(
          createEl(doc, 'span', { cls: 'pfc-profile-edit-hint', text: '只修改正文；frontmatter 的 id / title 保持不变' }),
        );
        card.appendChild(actions);
      } else {
        const body = createEl(doc, 'div', { cls: 'pfc-profile-card__body' });
        const display = stripDuplicateHeading(file.body, file.def.title);
        if (isTemplateOnlyBody(display)) {
          const empty = createEl(doc, 'div', { cls: 'pfc-profile-card__empty' });
          empty.appendChild(createIcon(doc, 'pencil'));
          empty.appendChild(createEl(doc, 'span', { text: '尚未归档 · 点右上角编辑补充，或等 AI / Agent 逐步写入' }));
          body.appendChild(empty);
        } else {
          const markdown = createEl(doc, 'div', { cls: 'pfc-profile-markdown' });
          renderNotesMarkdown(doc, markdown, display);
          body.appendChild(markdown);
        }
        card.appendChild(body);
      }
      card.appendChild(createEl(doc, 'footer', { cls: 'pfc-profile-card__foot', text: file.path }));
      grid.appendChild(card);
    }
  }

  private renderAiSection(): void {
    const host = this.q('profile-ai');
    if (!host) return;
    const doc = host.ownerDocument;
    clearNode(host);
    const s = this.settings();
    const aiEnabled = Boolean(s.aiEnabled);
    const hasBase = Boolean(String(s.aiBaseUrl || '').trim());
    const hasModel = Boolean(String(s.aiModelSmart || '').trim());
    const ready = aiEnabled && hasBase && hasModel;
    const used = effectiveUsageCount(s.aiUsageDate, s.aiUsageCount);
    const budgetOk = canUseAiBudget(s.aiUsageDate, s.aiUsageCount, s.aiDailyBudget);
    const scope = formatProfileSourceLabel(s.profileKnowledgeFolders);

    const bar = createEl(doc, 'div', { cls: 'pfc-profile-ai__bar' });
    const left = createEl(doc, 'div', { cls: 'pfc-profile-ai__left' });
    const icon = createEl(doc, 'div', { cls: 'pfc-profile-ai__icon' });
    icon.appendChild(createIcon(doc, 'sparkles'));
    left.appendChild(icon);
    const copy = createEl(doc, 'div', { cls: 'pfc-profile-ai__copy' });
    const titleRow = createEl(doc, 'div', { cls: 'pfc-profile-ai__title-row' });
    titleRow.appendChild(createEl(doc, 'h3', { cls: 'pfc-profile-ai__title', text: 'AI 读取知识库' }));
    const badge = !aiEnabled
      ? { text: '未开启', cls: 'is-off' }
      : !hasBase || !hasModel
        ? { text: '待配置', cls: 'is-warn' }
        : !budgetOk
          ? { text: '今日预算已用完', cls: 'is-warn' }
          : { text: '已就绪', cls: 'is-on' };
    titleRow.appendChild(createEl(doc, 'span', { cls: `pfc-profile-ai__badge ${badge.cls}`, text: badge.text }));
    copy.appendChild(titleRow);
    const desc = !aiEnabled
      ? '按需 AI 当前关闭。开启并配置接口后，可由你在需要时点击读取知识库笔记，生成画像草案。'
      : !hasBase
        ? '已开启按需 AI，但尚未填写接口地址；请先到「AI 设置」补全接口与模型。'
        : !hasModel
          ? '尚未填写智能模型；请先到「AI 设置」补全模型名称。'
          : `扫描「${scope}」，最多 ${PROFILE_AI_MAX_FILES} 篇 / 约 ${Math.round(PROFILE_AI_TOTAL_CHARS / 1000)} 千字，使用 ${s.aiModelSmart}；只生成带依据的草案，确认前不会修改 PFC/user。`;
    copy.appendChild(createEl(doc, 'p', { cls: 'pfc-profile-ai__desc', text: desc }));
    copy.appendChild(
      createEl(doc, 'div', {
        cls: 'pfc-profile-ai__meta',
        text: `今日已用 ${used} / ${s.aiDailyBudget} 次 · 仅发送所选笔记正文摘要与现有画像 · 自动排除 PFC、模板、回收站、隐藏目录与 pfc_ai:false / private:true 笔记`,
      }),
    );
    left.appendChild(copy);
    bar.appendChild(left);

    const controls = createEl(doc, 'div', { cls: 'pfc-profile-ai__controls' });
    const buildBtn = createEl(doc, 'button', {
      cls: 'pfc-profile-btn pfc-profile-btn--primary',
      text: this.state.aiBusy ? '处理中…' : '读取知识库更新画像',
      attrs: { type: 'button', 'data-action': 'profile-ai-build', title: '由 AI 读取知识库笔记并生成画像更新草案' },
    }) as HTMLButtonElement;
    buildBtn.disabled = this.state.aiBusy || this.state.files.length === 0 || (ready && !budgetOk);
    controls.appendChild(buildBtn);
    const settingsBtn = createEl(doc, 'button', {
      cls: 'pfc-profile-btn',
      text: 'AI 设置',
      attrs: { type: 'button', 'data-action': 'profile-open-ai-settings', title: '打开 PFC 设置中的按需 AI 配置' },
    }) as HTMLButtonElement;
    settingsBtn.disabled = this.state.aiBusy;
    controls.appendChild(settingsBtn);
    bar.appendChild(controls);
    host.appendChild(bar);

    if (this.state.aiBusy) {
      host.appendChild(
        createEl(doc, 'div', {
          cls: 'pfc-profile-ai__busy',
          attrs: { 'data-role': 'profile-ai-busy' },
          text: this.state.aiPreview
            ? '正在写入所选画像…'
            : '正在扫描知识库并请模型整理画像，首次可能需要 10–60 秒…',
        }),
      );
    }
    if (this.state.aiError) {
      host.appendChild(
        createEl(doc, 'div', {
          cls: 'pfc-profile-ai__msg is-error',
          attrs: { 'data-role': 'profile-ai-error' },
          text: this.state.aiError,
        }),
      );
    } else if (this.state.aiNotice) {
      host.appendChild(
        createEl(doc, 'div', {
          cls: 'pfc-profile-ai__msg is-notice',
          attrs: { 'data-role': 'profile-ai-notice' },
          text: this.state.aiNotice,
        }),
      );
    }

    const preview = this.state.aiPreview;
    if (!preview || preview.updates.length === 0) return;
    const box = createEl(doc, 'div', {
      cls: 'pfc-profile-ai-preview',
      attrs: { 'data-role': 'profile-ai-preview' },
    });
    const head = createEl(doc, 'div', { cls: 'pfc-profile-ai-preview__head' });
    const headCopy = createEl(doc, 'div', { cls: 'pfc-profile-ai-preview__copy' });
    headCopy.appendChild(
      createEl(doc, 'div', { cls: 'pfc-profile-ai-preview__title', text: `AI 画像草案（${preview.updates.length} 份）` }),
    );
    const statsParts = [
      `读取 ${preview.includedFiles.length} 篇笔记`,
      `${preview.totalChars.toLocaleString('zh-CN')} 字`,
      preview.sourceLabel,
      preview.model,
    ];
    if (preview.truncated) statsParts.push('已按预算截断');
    if (preview.skippedFiles > 0) statsParts.push(`另有 ${preview.skippedFiles} 篇未纳入`);
    headCopy.appendChild(createEl(doc, 'div', { cls: 'pfc-profile-ai-preview__meta', text: statsParts.join(' · ') }));
    head.appendChild(headCopy);
    box.appendChild(head);

    const selectedCount = preview.updates.filter((u) => this.state.aiSelected.includes(u.id)).length;
    const list = createEl(doc, 'div', { cls: 'pfc-profile-ai-preview__list' });
    for (const update of preview.updates) {
      list.appendChild(this.renderAiUpdateCard(doc, update));
    }
    box.appendChild(list);

    const actions = createEl(doc, 'div', { cls: 'pfc-profile-ai-preview__actions' });
    const applyBtn = createEl(doc, 'button', {
      cls: 'pfc-profile-btn pfc-profile-btn--primary',
      text: this.state.aiBusy ? '应用中…' : `应用所选（${selectedCount}）`,
      attrs: { type: 'button', 'data-action': 'profile-ai-apply', title: '只把勾选的草案写入 PFC/user，写前再次检查文件未被外部改动' },
    }) as HTMLButtonElement;
    applyBtn.disabled = this.state.aiBusy || selectedCount === 0;
    actions.appendChild(applyBtn);
    const discardBtn = createEl(doc, 'button', {
      cls: 'pfc-profile-btn',
      text: '丢弃草案',
      attrs: { type: 'button', 'data-action': 'profile-ai-discard' },
    }) as HTMLButtonElement;
    discardBtn.disabled = this.state.aiBusy;
    actions.appendChild(discardBtn);
    actions.appendChild(
      createEl(doc, 'span', {
        cls: 'pfc-profile-ai-preview__hint',
        text: '应用时逐份校验原始文件未变化；不会自动覆盖你或 Agent 的新修改',
      }),
    );
    box.appendChild(actions);
    host.appendChild(box);
  }

  private renderAiUpdateCard(doc: Document, update: ProfileAiUpdate): HTMLElement {
    const selected = this.state.aiSelected.includes(update.id);
    const card = createEl(doc, 'article', {
      cls: `pfc-profile-ai-update is-${update.def.accent}${selected ? ' is-selected' : ''}`,
      attrs: { 'data-profile-id': update.id, 'data-ai-update': update.id },
    });
    const top = createEl(doc, 'div', { cls: 'pfc-profile-ai-update__top' });
    const checkLabel = createEl(doc, 'label', { cls: 'pfc-profile-ai-check' });
    const checkbox = createEl(doc, 'input', {
      attrs: {
        type: 'checkbox',
        'data-action': 'profile-ai-toggle',
        'data-profile-id': update.id,
        'aria-label': `选择应用${update.def.title}`,
      },
    }) as HTMLInputElement;
    checkbox.checked = selected;
    checkbox.disabled = this.state.aiBusy;
    checkLabel.appendChild(checkbox);
    checkLabel.appendChild(createEl(doc, 'span', { text: '应用' }));
    top.appendChild(checkLabel);
    const titleWrap = createEl(doc, 'div', { cls: 'pfc-profile-ai-update__title-wrap' });
    titleWrap.appendChild(createEl(doc, 'span', { cls: `pfc-profile-ai-dot is-${update.def.accent}` }));
    titleWrap.appendChild(createEl(doc, 'h4', { cls: 'pfc-profile-ai-update__title', text: update.def.title }));
    titleWrap.appendChild(
      createEl(doc, 'span', {
        cls: 'pfc-profile-ai-update__delta',
        text: `+${update.added} / -${update.removed}`,
      }),
    );
    top.appendChild(titleWrap);
    card.appendChild(top);
    if (update.summary) {
      card.appendChild(createEl(doc, 'p', { cls: 'pfc-profile-ai-update__summary', text: update.summary }));
    }
    const evidence = createEl(doc, 'div', { cls: 'pfc-profile-ai-evidence' });
    evidence.appendChild(createEl(doc, 'span', { cls: 'pfc-profile-ai-evidence__label', text: '依据' }));
    for (const path of update.evidence) {
      evidence.appendChild(
        createEl(doc, 'span', { cls: 'pfc-profile-ai-evidence__chip', text: path, attrs: { title: path } }),
      );
    }
    card.appendChild(evidence);

    const details = createEl(doc, 'details', { cls: 'pfc-profile-ai-diff' });
    details.appendChild(
      createEl(doc, 'summary', {
        text: `查看变更预览（新增 ${update.added} 行 / 删除 ${update.removed} 行）`,
      }),
    );
    const diffBody = createEl(doc, 'div', { cls: 'pfc-profile-ai-diff__body' });
    const lines = update.changedLines.slice(0, 36);
    for (const line of lines) {
      diffBody.appendChild(
        createEl(doc, 'div', {
          cls: `pfc-profile-ai-diff__line is-${line.op === '+' ? 'add' : 'del'}`,
          text: `${line.op} ${line.text || ' '}`,
        }),
      );
    }
    if (update.changedLines.length > lines.length) {
      diffBody.appendChild(
        createEl(doc, 'div', {
          cls: 'pfc-profile-ai-diff__more',
          text: `…还有 ${update.changedLines.length - lines.length} 行变更，应用后可在卡片中查看完整正文`,
        }),
      );
    }
    details.appendChild(diffBody);
    card.appendChild(details);
    return card;
  }
}