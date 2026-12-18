/**
 * 「关于我」面板：在 PfcTodoView 右侧主区读取并编辑 PFC/user 下的用户画像 Markdown。
 * 所有读写都经过 VaultFilePort；UI 不直接访问 Vault。
 */

import { resolvePfcPaths } from '../core/paths';
import type { PluginServices } from '../core/ports';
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
}