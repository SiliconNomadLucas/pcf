import { Plugin, type WorkspaceLeaf } from 'obsidian';
import { COMMAND_OPEN_TIMELINE, COMMAND_OPEN_TODO, PLUGIN_ID, VIEW_TYPE_TIMELINE, VIEW_TYPE_TODO } from './core/constants';
import { normalizeVaultPath, resolvePfcPaths } from './core/paths';
import { buildPlanContextPayload, buildRemindersPayload, pushHubPlanSync } from './core/hub-sync';
import { buildProfileContextPayload, type HubProfileContextPayload } from './core/profile-context';
import { loadUserProfileDocuments } from './core/user-profile';
import {
  resetCloudData as resetHubCloudData,
  saveWereadKey as saveWereadKeyHub,
  syncWeread as syncWereadHub,
  testWeread as testWereadHub,
  type WereadSyncResult,
  type WereadTestResult,
} from './core/data-source';
import { fetchAiModels as fetchAiModelsCore, testAiModel as testAiModelCore, type AiModelTestResult } from './core/ai';
import type { AiReasoningEffort } from './core/settings';
import {
  createPairingCode as createHubPairingCode,
  testHubConnection as testHubConnectionCore,
  type HubConnectionInfo,
  type PairCodeResult,
} from './core/hub-onboarding';
import type { AttachmentPort, BackupPort, PluginServices, TaskStorePort } from './core/ports';
import {
  FILE_REFRESH_DEBOUNCE_MS,
  normalizeSettings,
  type PfcSettings,
} from './core/settings';
import type { PfcSettingsHost } from './core/settings-host';
import { planImportMerge, type ImportTaskDraft } from './core/data-import';
import type { NewTaskInput } from './domain/task';
import {
  migrateLegacyPriorityTags,
  normalizeProjectEntities,
  normalizeSections,
  normalizeTagEntities,
  seedDefaultTagEntities,
  type ProjectEntity,
  type SectionDef,
  type TagEntity,
} from './domain/entities';
import { defaultBoards } from './domain/boards';
import { TaskFileStore } from './storage/task-file-store';
import { ObsidianVaultFiles } from './storage/obsidian-vault-files';
import {
  buildProjectMirrorPaths,
  buildTagMirrorPaths,
  loadEntityMarkdown,
  parseEntityMarkdownFile,
  syncEntityMarkdown,
} from './storage/entity-mirror';
import { readFrontmatterField } from './storage/notes-section';
import { PluginPreferences, PFC_DATA_SCHEMA_VERSION } from './storage/plugin-preferences';
import { PfcSettingTab } from './ui/pfc-setting-tab';
import { PfcTodoView } from './ui/pfc-todo-view';
import { PfcTimelineView } from './ui/pfc-timeline-view';

/**
 * 外置前额叶（pfc-obsidian）插件入口 —— v0.2.0（本地 Todo + 可选 PFC Hub 行程时间轴）。
 *
 * 职责边界：
 * - 生命周期装配：加载设置、创建存储/偏好实现并注入视图；注册视图、命令、功能区图标、设置页。
 * - 设置（V010-06）：设置持久化、路径切换（重建存储并加载/创建文件）、外部文件 modify/rename/delete
 *   监听（防抖刷新视图，不丢内容）、打开任务文件/重新加载。
 * - 行程时间轴（v0.2）：独立视图从 PFC Hub 拉取聚合结果并归档 PFC/trace/YYYYMMDD.md；
 *   只有用户点击刷新/打开时间轴时访问配置的 Hub，不自动上传任务或 Markdown。
 */

export default class PfcPlugin extends Plugin implements PfcSettingsHost {
  private services!: PluginServices;
  private vaultFiles!: ObsidianVaultFiles;
  private settingTab: PfcSettingTab | null = null;
  private fileRefreshTimer: ReturnType<typeof setTimeout> | null = null;
  private notesSyncTimer: ReturnType<typeof setTimeout> | null = null;
  private profileRefreshTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingNotesSync = new Set<string>();
  private hubSyncTimer: ReturnType<typeof setTimeout> | null = null;
  private hubSyncInFlight: Promise<void> | null = null;
  private hubSyncPending = false;
  private hubSyncFailures = 0;
  private ready = false;
  private readonly mutatingTaskMethods = new Set<string>([
    'addTask', 'updateTask', 'setDone', 'toggleDone', 'moveTask', 'deleteTask',
    'restoreDeleted', 'restoreDeletedBlocks', 'reorderTask', 'dragTask',
    'bulkUpdate', 'bulkSetDone', 'bulkDelete', 'undo', 'restoreRecentlyDeleted',
    'emptyRecentlyDeleted', 'clearAllTasks', 'markWontDo', 'finishDay',
    'renameProject', 'deleteProject', 'renameTag', 'deleteTag', 'syncNotesFromItemFile',
  ]);

  override async onload(): Promise<void> {
    const preferences = new PluginPreferences(this);
    await preferences.load();
    const vaultFiles = new ObsidianVaultFiles(this.app.vault.adapter);
    this.vaultFiles = vaultFiles;
    preferences.onSaved = async (saved) => {
      // schema v2：项目/标签的唯一权威是 PFC/projects、PFC/tags 下的 Markdown
      const paths = resolvePfcPaths(saved.taskFilePath);
      await syncEntityMarkdown(vaultFiles, saved, paths.baseDir);
      this.scheduleHubSync();
    };
    let settings = await this.migrateCanonicalData(preferences, vaultFiles);
    const paths = resolvePfcPaths(settings.taskFilePath);
    const rawTaskStore = new TaskFileStore({
      files: vaultFiles,
      path: paths.todoPath,
      mirrorDir: paths.itemsDir,
      initialRecentlyDeleted: settings.recentlyDeleted,
      onRecentlyDeletedChange: (entries) => this.persistRecentlyDeleted(entries),
      getWorklogMinMinutes: () => this.services.preferences.getSettings().worklogMinMinutes,
      getEntityFilePath: (kind, name) => this.entityFilePath(kind, name),
    });
    const taskStore = this.wrapTaskStore(rawTaskStore);
    rawTaskStore.purgeExpiredRecentlyDeleted();
    const attachments: AttachmentPort = {
      exists: async (path) => Boolean(await (this.app.vault.adapter as unknown as { exists?: (p: string) => Promise<boolean> }).exists?.(path)),
      writeBinary: async (path, data) => {
        const adapter = this.app.vault.adapter as unknown as {
          writeBinary?: (p: string, d: ArrayBuffer) => Promise<void>;
          write?: (p: string, d: ArrayBuffer | string) => Promise<void>;
          mkdir?: (p: string) => Promise<void>;
        };
        const idx = path.lastIndexOf('/');
        if (idx > 0 && adapter.mkdir) await adapter.mkdir(path.slice(0, idx));
        if (adapter.writeBinary) await adapter.writeBinary(path, data);
        else if (adapter.write) await adapter.write(path, data);
        else throw new Error('当前 Vault 不支持二进制写入');
      },
      readBinary: async (path) => {
        const adapter = this.app.vault.adapter as unknown as {
          readBinary?: (p: string) => Promise<ArrayBuffer>;
          read?: (p: string) => Promise<ArrayBuffer | string>;
        };
        try {
          if (adapter.readBinary) return await adapter.readBinary(path);
          const raw = await adapter.read?.(path);
          return raw instanceof ArrayBuffer ? raw : null;
        } catch {
          return null;
        }
      },
      remove: async (path) => {
        const adapter = this.app.vault.adapter as unknown as { remove?: (p: string) => Promise<void> };
        try { await adapter.remove?.(path); } catch { /* 已删除忽略 */ }
      },
      resourceUrl: (path) => {
        const adapter = this.app.vault.adapter as unknown as { getResourcePath?: (p: string) => string };
        const vault = this.app.vault as unknown as { getResourcePath?: (f: unknown) => string; getAbstractFileByPath?: (p: string) => unknown };
        const file = vault.getAbstractFileByPath?.(path);
        if (file && typeof vault.getResourcePath === 'function') return vault.getResourcePath(file);
        if (typeof adapter.getResourcePath === 'function') return adapter.getResourcePath(path);
        return path;
      },
      open: async (path) => {
        const workspace = this.app.workspace as unknown as { openLinkText?: (linktext: string, sourcePath: string, newLeaf?: boolean) => Promise<void> };
        if (typeof workspace.openLinkText === 'function') await workspace.openLinkText(path, '', true);
      },
    };
    const backup: BackupPort = {
      exportBackup: async () => {
        const settings = this.services.preferences.getSettings();
        const snap = await this.services.taskStore.load();
        const payload = {
          format: 'pfc-backup',
          version: 1,
          exportedAt: new Date().toISOString(),
          settings,
          taskFilePath: settings.taskFilePath,
          tasksMarkdown: snap.raw,
        };
        const d = new Date();
        const pad = (n: number) => String(n).padStart(2, '0');
        const fileName = `pfc-backup-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}.json`;
        return { fileName, content: JSON.stringify(payload, null, 2) };
      },
      importBackup: async (json) => {
        const parsed = JSON.parse(json) as { format?: string; settings?: unknown; tasksMarkdown?: string };
        if (parsed.format !== 'pfc-backup') throw new Error('不是有效的 PFC 备份文件');
        if (parsed.settings && typeof parsed.settings === 'object') {
          const normalized = normalizeSettings(parsed.settings);
          await this.updateSettings(normalized);
        }
        let tasksImported = 0;
        if (typeof parsed.tasksMarkdown === 'string') {
          const path = this.services.preferences.getSettings().taskFilePath;
          await this.vaultFiles.ensureDir(path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '');
          await this.vaultFiles.write(path, parsed.tasksMarkdown);
          const snap = await this.services.taskStore.reload();
          tasksImported = snap.tasks.length;
          for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_TODO)) {
            const view = (leaf as unknown as { view?: PfcTodoView } | undefined)?.view;
            if (view && typeof view.applySnapshot === 'function') view.applySnapshot(snap);
          }
        }
        return { tasksImported, settingsImported: Boolean(parsed.settings) };
      },
      importTasks: async (drafts: readonly ImportTaskDraft[]) => {
        const snap = await this.services.taskStore.load();
        const plan = planImportMerge(snap.tasks.map((t) => t.title), drafts);
        if (plan.toAdd.length === 0) return { imported: 0, skipped: plan.duplicates };
        const inputs: NewTaskInput[] = plan.toAdd.map((d) => ({
          title: d.title,
          done: d.done === true,
          ...(d.notes !== undefined ? { notes: d.notes } : {}),
          scheduled: d.scheduled ?? null,
          due: d.due ?? null,
          ...(d.scheduledTime ? { scheduledTime: d.scheduledTime } : {}),
          ...(d.dueTime ? { dueTime: d.dueTime } : {}),
          ...(d.project ? { project: d.project } : {}),
          ...(d.tags && d.tags.length > 0 ? { tags: d.tags } : {}),
          ...(d.priority ? { priority: d.priority } : {}),
          ...(d.timeEstimate && d.timeEstimate > 0 ? { timeEstimate: d.timeEstimate } : {}),
          ...(d.repeat ? { repeat: d.repeat } : {}),
        }));
        let after = snap;
        if (typeof this.services.taskStore.addTasks === 'function') {
          const res = await this.services.taskStore.addTasks(inputs);
          after = res.snapshot;
        } else {
          for (const input of inputs) {
            const res = await this.services.taskStore.addTask(input, { placement: { at: 'bottom' } });
            after = res.snapshot;
          }
        }
        for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_TODO)) {
          const view = (leaf as unknown as { view?: PfcTodoView } | undefined)?.view;
          if (view && typeof view.applySnapshot === 'function') view.applySnapshot(after);
          else if (view && typeof view.renderNow === 'function') view.renderNow();
        }
        return { imported: inputs.length, skipped: plan.duplicates };
      },
    };
    this.services = {
      vaultFiles,
      knowledgeBase: {
        listMarkdownNotes: async () => {
          const vault = this.app?.vault as unknown as
            | { getMarkdownFiles?: () => { path: string; stat?: { mtime?: number } }[] }
            | undefined;
          const files = typeof vault?.getMarkdownFiles === 'function' ? vault.getMarkdownFiles() : [];
          return files
            .filter((f) => f && typeof f.path === 'string')
            .map((f) => ({ path: f.path, mtime: f.stat?.mtime }));
        },
      },
      taskStore,
      preferences,
      attachments,
      backup,
      openTaskItemFile: (pfcId: string) => this.openTaskItemFile(pfcId),
      openVaultPath: (path: string) => this.openVaultPath(path, true),
      openTimeline: () => {
        void this.activateTimelineView();
      },
      refreshTaskViews: () => {
        this.applyTaskSnapshotToViews(this.services.taskStore.snapshot());
      },
      openPluginSettings: () => {
        const setting = (this.app as unknown as {
          setting?: { open?: () => void; openTabById?: (id: string) => void };
        }).setting;
        if (setting?.open) setting.open();
        if (setting?.openTabById) setting.openTabById(PLUGIN_ID);
      },
    };

    this.registerView(VIEW_TYPE_TODO, (leaf: WorkspaceLeaf) => new PfcTodoView(leaf, this.services));
    this.registerView(VIEW_TYPE_TIMELINE, (leaf: WorkspaceLeaf) => new PfcTimelineView(leaf, this.services));

    this.addRibbonIcon('list-todo', '外置前额叶：打开本地 Todo', () => {
      void this.activateView();
    });

    this.addCommand({
      id: COMMAND_OPEN_TODO,
      name: '打开本地 Todo 视图',
      callback: () => {
        void this.activateView();
      },
    });
    this.addCommand({
      id: COMMAND_OPEN_TIMELINE,
      name: '打开行程时间轴',
      callback: () => {
        void this.activateTimelineView();
      },
    });
    this.settingTab = new PfcSettingTab(this.app, this, this);
    this.addSettingTab(this.settingTab);

    this.registerVaultEvents();
    const ws = this.app.workspace as unknown as { onLayoutReady?: (cb: () => void) => void };
    ws.onLayoutReady?.(() => this.closeLegacyTimelineLeaves());
    this.ready = true;
    this.scheduleHubSync(1200);
  }

  override async onunload(): Promise<void> {
    this.ready = false;
    if (this.hubSyncTimer) {
      clearTimeout(this.hubSyncTimer);
      this.hubSyncTimer = null;
    }
    if (this.fileRefreshTimer) {
      clearTimeout(this.fileRefreshTimer);
      this.fileRefreshTimer = null;
    }
    if (this.notesSyncTimer) {
      clearTimeout(this.notesSyncTimer);
      this.notesSyncTimer = null;
    }
    if (this.profileRefreshTimer) {
      clearTimeout(this.profileRefreshTimer);
      this.profileRefreshTimer = null;
    }
    this.pendingNotesSync.clear();
    // 视图随插件卸载由 Obsidian 回收；这里只清理本插件声明的叶子，避免残留空白页。
    this.app.workspace.detachLeavesOfType(VIEW_TYPE_TODO);
    this.app.workspace.detachLeavesOfType(VIEW_TYPE_TIMELINE);
  }

  /** 打开（或激活已有）本地 Todo 视图。 */
  async activateView(): Promise<void> {
    const { workspace } = this.app;
    let leaf: WorkspaceLeaf | null = workspace.getLeavesOfType(VIEW_TYPE_TODO)[0] ?? null;
    if (!leaf) {
      leaf = workspace.getLeaf('tab');
      await leaf.setViewState({ type: VIEW_TYPE_TODO, active: true });
    }
    workspace.revealLeaf(leaf);
  }

  /**
   * 打开行程时间轴：停留在当前 Todo 标签页，用右侧主界面展示时间轴内容；
   * 不再新建独立 Obsidian 标签页。旧版遗留的独立时间轴标签会被关闭。
   */
  async activateTimelineView(): Promise<void> {
    await this.activateView();
    const { workspace } = this.app;
    const leaf = workspace.getLeavesOfType(VIEW_TYPE_TODO)[0] ?? null;
    const view = (leaf as unknown as { view?: PfcTodoView } | undefined)?.view;
    if (view && typeof view.showModule === 'function') {
      view.showModule('timeline');
    }
    this.closeLegacyTimelineLeaves();
  }

  /** 关闭旧工作区可能残留的独立行程时间轴叶子，统一回收到 Todo 主界面。 */
  private closeLegacyTimelineLeaves(): void {
    const leaves = this.app.workspace.getLeavesOfType(VIEW_TYPE_TIMELINE);
    for (const leaf of leaves) {
      const detach = (leaf as unknown as { detach?: () => void }).detach;
      if (typeof detach === 'function') {
        try {
          detach.call(leaf);
        } catch {
          /* 旧叶子无法关闭时忽略 */
        }
      }
    }
  }

  /**
   * schema v2 数据迁移与初始化：
   * - schema < 2：把旧的 data.json 项目/标签写入 PFC/projects、PFC/tags 权威文件，随后 data.json 不再保存实体副本；
   * - schema >= 2：从 Markdown 加载实体作为运行时投影；缺失的默认标签仅首次补齐。
   */
  private async migrateCanonicalData(
    preferences: PluginPreferences,
    vaultFiles: ObsidianVaultFiles,
  ): Promise<PfcSettings> {
    let settings = preferences.getSettings();
    const paths = resolvePfcPaths(settings.taskFilePath);
    if ((settings.dataSchemaVersion ?? 0) < PFC_DATA_SCHEMA_VERSION) {
      try {
        // 以 Markdown 中已存在且可编辑的实体为优先，旧 data.json 补全缺失项，避免升级覆盖外部编辑。
        const existing = await loadEntityMarkdown(vaultFiles, settings, paths.baseDir);
        const projects = normalizeProjectEntities(mergeEntitiesByName(existing.projects, settings.projectEntities ?? []));
        let tags = normalizeTagEntities(mergeEntitiesByName(existing.tags, settings.tagEntities ?? []));
        let defaultTagsSeeded = settings.defaultTagsSeeded;
        let priorityTagsMigrated = settings.priorityTagsMigrated;
        if (!defaultTagsSeeded) {
          tags = seedDefaultTagEntities(tags).entities;
          defaultTagsSeeded = true;
        }
        if (!priorityTagsMigrated) {
          const migrated = migrateLegacyPriorityTags(tags);
          if (migrated.changed) tags = migrated.entities;
          priorityTagsMigrated = true;
        }
        const sections = mergeSectionsWithMarkdown(
          normalizeSections(settings.sections),
          projects,
          existing.sectionTitlesByProject,
        );
        preferences.setCanonicalEntities(projects, tags);
        // 单次保存切到 schema v2：data.json 剥离实体，同时把权威 Markdown 写入/补齐。
        await preferences.updateSettings({
          dataSchemaVersion: PFC_DATA_SCHEMA_VERSION,
          defaultTagsSeeded,
          priorityTagsMigrated,
          sections,
        });
      } catch {
        // 迁移失败：保留旧 data.json 数据，下次启动重试
      }
      return preferences.getSettings();
    }

    // schema v2：Markdown 为唯一权威，data.json 中没有实体副本
    try {
      const loaded = await loadEntityMarkdown(vaultFiles, settings, paths.baseDir);
      let projects: ProjectEntity[] = loaded.projects;
      let tags: TagEntity[] = loaded.tags;
      const patch: Partial<PfcSettings> = {};
      if (!settings.defaultTagsSeeded && !loaded.foundTagFiles) {
        const seeded = seedDefaultTagEntities(tags);
        const migrated = migrateLegacyPriorityTags(seeded.entities);
        tags = migrated.entities;
        patch.defaultTagsSeeded = true;
        patch.priorityTagsMigrated = true;
      } else if (!settings.priorityTagsMigrated) {
        const migrated = migrateLegacyPriorityTags(tags);
        if (migrated.changed) tags = migrated.entities;
        patch.priorityTagsMigrated = true;
      }
      const sections = mergeSectionsWithMarkdown(
        normalizeSections(settings.sections),
        projects,
        loaded.sectionTitlesByProject,
      );
      if (JSON.stringify(sections) !== JSON.stringify(settings.sections ?? [])) patch.sections = sections;
      preferences.setCanonicalEntities(projects, tags);
      const mustWrite =
        Object.keys(patch).length > 0 ||
        (!loaded.foundProjectFiles && projects.length > 0) ||
        (!loaded.foundTagFiles && tags.length > 0);
      if (mustWrite) await preferences.updateSettings(patch);
    } catch {
      // Markdown 实体读取失败时保留内存中的设置，不覆盖用户文件
    }
    return preferences.getSettings();
  }

  // ------------------------------------------------------------------ 最近删除（回收站）持久化

  /** 任务存储回调：最近删除（30 天/最多 20 批）写入 data.json。 */
  private persistRecentlyDeleted(entries: unknown): Promise<void> {
    return this.services.preferences
      .updateSettings({ recentlyDeleted: entries as PfcSettings['recentlyDeleted'] })
      .then(() => undefined);
  }

  // ------------------------------------------------------------------ 设置页宿主接口（V010-06）

  getSettings(): PfcSettings {
    return this.services.preferences.getSettings();
  }

  /** 保存部分设置并立即生效：路径变化重建存储并加载/创建文件；其余设置刷新视图与占位命令。 */
  async updateSettings(patch: Partial<PfcSettings>): Promise<PfcSettings> {
    const prev = this.services.preferences.getSettings();
    let normalizedPatch: Partial<PfcSettings> = { ...patch };
    if (patch.taskFilePath !== undefined) {
      const path = normalizeVaultPath(String(patch.taskFilePath));
      if (!path) {
        throw new Error('任务文件路径不能为空');
      }
      normalizedPatch = { ...normalizedPatch, taskFilePath: path };
    }
    if (patch.dayBoundary !== undefined) {
      const preview = normalizeSettings({ ...prev, ...normalizedPatch });
      if (preview.dayBoundary !== patch.dayBoundary) {
        throw new Error('日界线格式需为 HH:MM（如 04:00）');
      }
    }
    const preview = normalizeSettings({ ...prev, ...normalizedPatch });
    const pathChanged = preview.taskFilePath !== prev.taskFilePath;

    let newStore: TaskStorePort | null = null;
    if (pathChanged) {
      const nextPaths = resolvePfcPaths(preview.taskFilePath);
      newStore = this.wrapTaskStore(new TaskFileStore({
        files: this.vaultFiles,
        path: nextPaths.todoPath,
        mirrorDir: nextPaths.itemsDir,
        initialRecentlyDeleted: this.services.taskStore.listRecentlyDeleted(),
        onRecentlyDeletedChange: (entries) => this.persistRecentlyDeleted(entries),
        getWorklogMinMinutes: () => this.services.preferences.getSettings().worklogMinMinutes,
        getEntityFilePath: (kind, name) => this.entityFilePath(kind, name),
      }));
      await newStore.ensureFile();
      await newStore.load();
    }

    const saved = await this.services.preferences.updateSettings(normalizedPatch);
    this.scheduleHubSync(800);

    if (pathChanged && newStore) {
      const store = newStore;
      this.services = {
        ...this.services,
        taskStore: store,
      };
      const snapshot = store.snapshot();
      for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_TODO)) {
        const view = (leaf as unknown as { view?: PfcTodoView } | undefined)?.view;
        if (view && typeof view.setServices === 'function') {
          view.setServices(this.services);
          view.applySnapshot(snapshot);
        }
      }
    } else {
      for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_TODO)) {
        const view = (leaf as unknown as { view?: PfcTodoView } | undefined)?.view;
        if (view && typeof view.renderNow === 'function') view.renderNow();
      }
    }
    return saved;
  }

  /** 打开当前任务文件（不存在时创建）。 */
  async openTaskFile(): Promise<void> {
    await this.services.taskStore.ensureFile();
    const path = this.services.preferences.getSettings().taskFilePath;
    await this.openVaultPath(path);
  }

  /** 在 Obsidian 中打开某个任务对应的独立 Markdown 文件（缺失时先同步一次镜像）。 */
  async openTaskItemFile(pfcId: string): Promise<void> {
    const settings = this.services.preferences.getSettings();
    const paths = resolvePfcPaths(settings.taskFilePath);
    const safeId = String(pfcId).replace(/[^a-zA-Z0-9_-]/g, '_');
    const path = `${paths.itemsDir}/${safeId}.md`;
    const vault = this.app.vault as unknown as { getAbstractFileByPath?: (p: string) => unknown };
    if (!vault.getAbstractFileByPath?.(path)) {
      await this.services.taskStore.reload();
    }
    await this.openVaultPath(path);
  }

  private async openVaultPath(path: string, newTab = false): Promise<void> {
    const vault = this.app.vault as unknown as { getAbstractFileByPath?: (p: string) => unknown };
    const file = vault.getAbstractFileByPath?.(path);
    if (!file) throw new Error(`文件不存在：${path}`);
    const workspace = this.app.workspace as unknown as {
      getLeaf?: (newLeaf?: boolean | 'tab' | 'split' | 'window') => unknown;
      openLinkText?: (linktext: string, sourcePath: string, newLeaf?: boolean) => Promise<void>;
    };
    const leaf = workspace.getLeaf?.(newTab ? 'tab' : false) as { openFile?: (f: unknown) => Promise<void> } | null | undefined;
    if (leaf && typeof leaf.openFile === 'function') {
      await leaf.openFile(file);
      return;
    }
    if (typeof workspace.openLinkText === 'function') {
      await workspace.openLinkText(path, '', newTab);
    }
  }

  /** 强制从磁盘重新加载当前任务文件并刷新已打开视图。 */
  async reloadTaskFile(): Promise<void> {
    const leaves = this.app.workspace.getLeavesOfType(VIEW_TYPE_TODO);
    if (leaves.length === 0) {
      await this.services.taskStore.reload();
      return;
    }
    for (const leaf of leaves) {
      const view = (leaf as unknown as { view?: PfcTodoView } | undefined)?.view;
      if (view && typeof view.reloadFromDisk === 'function') {
        await view.reloadFromDisk();
      }
    }
  }

  /** 导出全量 JSON 备份（设置 + 任务 Markdown）。 */
  async exportBackup(): Promise<{ fileName: string; content: string }> {
    if (!this.services.backup) throw new Error('当前环境不支持备份导出');
    return this.services.backup.exportBackup();
  }

  /** 导入 JSON 备份。 */
  async importBackup(json: string): Promise<{ tasksImported: number; settingsImported: boolean }> {
    if (!this.services.backup) throw new Error('当前环境不支持备份导入');
    return this.services.backup.importBackup(json);
  }

  /** 追加导入任务草稿（按标题去重，不覆盖已有任务）。 */
  async importTasks(drafts: readonly ImportTaskDraft[]): Promise<{ imported: number; skipped: number }> {
    if (!this.services.backup?.importTasks) throw new Error('当前环境不支持任务导入');
    return this.services.backup.importTasks(drafts);
  }

  /** 当前已有任务标题（导入预览去重统计用）。 */
  getExistingTaskTitles(): string[] {
    try {
      return this.services.taskStore.snapshot().tasks.map((t) => t.title);
    } catch {
      return [];
    }
  }

  /** 设置页「清空所有任务」：删除全部任务与回收站，保留项目/标签/文件夹/设置，不可撤销。 */
  async clearAllTasks(): Promise<{ tasksDeleted: number }> {
    const store = this.services.taskStore;
    if (typeof store.clearAllTasks !== 'function') throw new Error('当前环境不支持清空任务');
    const res = await store.clearAllTasks();
    await this.services.preferences.updateSettings({
      timerTaskId: null,
      timerStartedAt: null,
      recentlyDeleted: [],
    });
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_TODO)) {
      const view = (leaf as unknown as { view?: PfcTodoView } | undefined)?.view;
      if (view && typeof view.applySnapshot === 'function') view.applySnapshot(res.snapshot);
      else if (view && typeof view.renderNow === 'function') view.renderNow();
    }
    return { tasksDeleted: res.tasksDeleted };
  }

  /** 设置页「重置所有数据」：清空任务并重置项目/标签/文件夹/分组/看板/回收站/视图偏好，不可撤销。 */
  async resetAllData(): Promise<void> {
    const store = this.services.taskStore;
    if (typeof store.clearAllTasks !== 'function') throw new Error('当前环境不支持重置数据');
    const res = await store.clearAllTasks();
    const seeded = seedDefaultTagEntities([]);
    await this.services.preferences.updateSettings({
      timerTaskId: null,
      timerStartedAt: null,
      recentlyDeleted: [],
      defaultProject: null,
      projectEntities: [],
      projectFolders: [],
      sections: [],
      tagEntities: seeded.entities,
      defaultTagsSeeded: true,
      priorityTagsMigrated: true,
      boardCfgs: defaultBoards(),
      dailyEvaluation: {},
      viewPrefsByScope: {},
      filterPriority: 'all',
      filterTags: [],
      filterDate: 'all',
      filterTagMode: 'or',
      filterEstimate: 'all',
      filterSpent: 'all',
      filterOnlyOpen: false,
      hideDone: false,
      sortBy: 'manual',
      sortDir: 'asc',
      groupBy: 'default',
    });
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_TODO)) {
      const view = (leaf as unknown as { view?: PfcTodoView } | undefined)?.view;
      if (view && typeof view.resetDataViewState === 'function') view.resetDataViewState();
      if (view && typeof view.applySnapshot === 'function') view.applySnapshot(res.snapshot);
      else if (view && typeof view.renderNow === 'function') view.renderNow();
    }
  }

  /** 设置页「测试连接」：验证 Hub 地址与设备 Token，不修改任何数据。 */
  async testHubConnection(): Promise<HubConnectionInfo> {
    const settings = this.services.preferences.getSettings();
    return testHubConnectionCore(settings.hubUrl, settings.hubToken);
  }

  /** 设置页「生成配对码」：由当前 admin / Obsidian 主人设备生成 6 位一次性码，供电脑与手机配对。 */
  async createPairingCode(): Promise<PairCodeResult> {
    const settings = this.services.preferences.getSettings();
    return createHubPairingCode(settings.hubUrl, settings.hubToken);
  }

  /** 设置页「获取模型列表」：按当前保存的 AI 接口地址与 Key 调用 GET /models，不记录 Key。 */
  async listAiModels(): Promise<string[]> {
    const settings = this.services.preferences.getSettings();
    return fetchAiModelsCore({ baseUrl: settings.aiBaseUrl, apiKey: settings.aiApiKey });
  }

  /** 设置页「发送 hi 测试」：按当前保存的接口地址/Key，用指定模型与推理强度发送 hi。 */
  async testAiModel(options: { model: string; reasoningEffort: AiReasoningEffort }): Promise<AiModelTestResult> {
    const settings = this.services.preferences.getSettings();
    return testAiModelCore({
      baseUrl: settings.aiBaseUrl,
      apiKey: settings.aiApiKey,
      model: options.model,
      reasoningEffort: options.reasoningEffort,
    });
  }

  /** 设置页微信读书：可选先保存 Key 到 Hub，再测试连接（不回显 Key）。 */
  async wereadSaveAndTest(apiKey: string): Promise<WereadTestResult> {
    const settings = this.services.preferences.getSettings();
    if (!settings.hubUrl || !settings.hubToken) {
      throw new Error('请先在「行程时间轴（PFC Hub）」填写 Hub 地址与设备 Token');
    }
    const key = String(apiKey ?? '').trim();
    if (key) await saveWereadKeyHub(settings.hubUrl, settings.hubToken, key);
    return testWereadHub(settings.hubUrl, settings.hubToken);
  }

  /** 设置页微信读书：立即同步阅读记录并刷新已打开的时间轴模块。 */
  async wereadSync(days = 7): Promise<WereadSyncResult> {
    const settings = this.services.preferences.getSettings();
    if (!settings.hubUrl || !settings.hubToken) {
      throw new Error('请先在「行程时间轴（PFC Hub）」填写 Hub 地址与设备 Token');
    }
    const res = await syncWereadHub(settings.hubUrl, settings.hubToken, days);
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_TODO)) {
      const view = (leaf as unknown as { view?: PfcTodoView } | undefined)?.view;
      if (view && typeof view.refreshTimelineModule === 'function') view.refreshTimelineModule();
    }
    return res;
  }

  /** 设置页「重置云端数据」：调用 Hub /api/v1/admin/reset（不可撤销），成功后刷新打开的时间轴模块。 */
  async resetCloudData(scope: 'data' | 'full'): Promise<{ scope: string; removed: Record<string, number> }> {
    const settings = this.services.preferences.getSettings();
    if (!settings.hubUrl || !settings.hubToken) {
      throw new Error('请先在「行程时间轴（PFC Hub）」填写 Hub 地址与设备 Token');
    }
    const res = await resetHubCloudData(settings.hubUrl, settings.hubToken, scope);
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_TODO)) {
      const view = (leaf as unknown as { view?: PfcTodoView } | undefined)?.view;
      if (view && typeof view.refreshTimelineModule === 'function') view.refreshTimelineModule();
    }
    return { scope: String(res.scope || scope), removed: res.removed ?? {} };
  }

  /** 设置变化后由外部调用：刷新已打开视图。 */
  refreshForSettingsChange(): void {
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_TODO)) {
      const view = (leaf as unknown as { view?: PfcTodoView } | undefined)?.view;
      if (view && typeof view.renderNow === 'function') {
        view.renderNow();
      }
    }
  }

  private pendingEntityRenames = new Map<string, string>();

  private registerVaultEvents(): void {
    this.registerEvent(
      this.app.vault.on('modify', (file) => {
        this.handleVaultPathEvent(file?.path ?? '');
      }),
    );
    this.registerEvent(
      this.app.vault.on('create', (file) => {
        this.handleVaultPathEvent(file?.path ?? '');
      }),
    );
    this.registerEvent(
      this.app.vault.on('delete', (file) => {
        this.handleVaultPathEvent(file?.path ?? '');
      }),
    );
    this.registerEvent(
      this.app.vault.on('rename', (file, oldPath) => {
        this.handleVaultRename(file?.path ?? '', oldPath ?? '');
      }),
    );
  }

  private handleVaultPathEvent(filePath: string): void {
    const paths = resolvePfcPaths(this.services.preferences.getSettings().taskFilePath);
    const norm = normalizeVaultPath(filePath);
    if (norm === paths.todoPath) {
      this.scheduleFileRefresh();
      return;
    }
    // 任务备注 md 与项目/标签权威 md
    if (!norm.toLowerCase().endsWith('.md')) return;
    if (paths.itemsDir && norm.startsWith(`${paths.itemsDir}/`)) {
      this.scheduleNotesMirrorSync(norm);
      return;
    }
    if (paths.projectsDir && norm.startsWith(`${paths.projectsDir}/`)) {
      this.scheduleNotesMirrorSync(norm);
      return;
    }
    if (paths.tagsDir && norm.startsWith(`${paths.tagsDir}/`)) {
      this.scheduleNotesMirrorSync(norm);
      return;
    }
    // 用户画像 Markdown：外部编辑 / 同步 / Agent 写入后刷新「关于我」面板并重新同步到 Hub
    if (paths.userDir && norm.startsWith(`${paths.userDir}/`)) {
      this.scheduleProfileRefresh();
      this.scheduleHubSync(1200);
    }
  }

  /** PFC/user 文件变化后防抖刷新已打开的「关于我」面板（编辑中不覆盖草稿）。 */
  private scheduleProfileRefresh(): void {
    if (this.profileRefreshTimer) clearTimeout(this.profileRefreshTimer);
    this.profileRefreshTimer = setTimeout(() => {
      this.profileRefreshTimer = null;
      for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_TODO)) {
        const view = (leaf as unknown as { view?: PfcTodoView } | undefined)?.view;
        if (view && typeof view.refreshUserProfileIfOpen === 'function') {
          void view.refreshUserProfileIfOpen();
        }
      }
    }, 450);
  }

  private scheduleNotesMirrorSync(filePath: string): void {
    this.pendingNotesSync.add(filePath);
    if (this.notesSyncTimer) clearTimeout(this.notesSyncTimer);
    this.notesSyncTimer = setTimeout(() => {
      this.notesSyncTimer = null;
      const paths = [...this.pendingNotesSync];
      this.pendingNotesSync.clear();
      void this.syncNotesFromMirrorFiles(paths);
    }, 400);
  }

  private async syncNotesFromMirrorFiles(paths: string[]): Promise<void> {
    const settings = this.services.preferences.getSettings();
    const pfcPaths = resolvePfcPaths(settings.taskFilePath);
    for (const path of paths) {
      try {
        if (pfcPaths.itemsDir && path.startsWith(`${pfcPaths.itemsDir}/`)) {
          const content = await this.vaultFiles.read(path);
          if (content === null) {
            // 外部删除事项 md：仅清空备注并重建文件，不删除 Todo 任务
            const snap = await this.services.taskStore.reload();
            this.applyTaskSnapshotToViews(snap);
            continue;
          }
          const taskId =
            readFrontmatterField(content, 'id') ?? path.slice(pfcPaths.itemsDir.length + 1).replace(/\.md$/i, '');
          if (taskId) {
            const changed = await this.services.taskStore.syncNotesFromItemFile?.(taskId, content);
            if (changed) {
              const snap = this.services.taskStore.snapshot();
              this.applyTaskSnapshotToViews(snap);
            }
          }
        } else if (pfcPaths.projectsDir && path.startsWith(`${pfcPaths.projectsDir}/`)) {
          await this.syncEntityFileFromDisk(path, 'project');
        } else if (pfcPaths.tagsDir && path.startsWith(`${pfcPaths.tagsDir}/`)) {
          await this.syncEntityFileFromDisk(path, 'tag');
        }
      } catch {
        // 单个文件同步失败不影响其他文件或主流程
      }
    }
  }

  /** 外部编辑项目/标签 md：按字段所有权解析为实体并更新内存/其他投影（md 本身是权威）。 */
  private async syncEntityFileFromDisk(path: string, kind: 'project' | 'tag'): Promise<void> {
    const settings = this.services.preferences.getSettings();
    const paths = resolvePfcPaths(settings.taskFilePath);
    const entities: Array<ProjectEntity | TagEntity> =
      kind === 'project' ? settings.projectEntities ?? [] : settings.tagEntities ?? [];
    const pathMap = kind === 'project' ? buildProjectMirrorPaths(settings, paths.baseDir) : buildTagMirrorPaths(settings, paths.baseDir);
    const oldPath = this.pendingEntityRenames.get(path);
    this.pendingEntityRenames.delete(path);
    const pathEntity = entities.find((e) => pathMap.get(e.name) === path || (oldPath && pathMap.get(e.name) === oldPath));
    const content = await this.vaultFiles.read(path);
    if (content === null) {
      if (!pathEntity) return;
      if (kind === 'project') {
        const snap = await this.services.taskStore.deleteProject(pathEntity.name);
        this.applyTaskSnapshotToViews(snap);
        await this.updateSettings({
          projectEntities: normalizeProjectEntities(entities.filter((e) => e.name !== pathEntity.name)),
        });
      } else {
        const snap = await this.services.taskStore.deleteTag(pathEntity.name);
        this.applyTaskSnapshotToViews(snap);
        await this.updateSettings({
          tagEntities: normalizeTagEntities(entities.filter((e) => e.name !== pathEntity.name)),
        });
      }
      return;
    }
    const parsed = parseEntityMarkdownFile(content, kind, settings);
    if (!parsed) return;
    const entity = parsed.entity;
    const existingByName = entities.find((e) => e.name === entity.name);
    if (existingByName) {
      const canonicalPath = pathMap.get(existingByName.name);
      if (JSON.stringify(existingByName) === JSON.stringify(entity)) {
        if (canonicalPath && canonicalPath !== path) {
          // 用户改了文件名但权威内容未变：恢复规范文件名
          await this.updateSettings({});
        }
        return;
      }
      const nextEntities = entities.map((e) => (e.name === entity.name ? entity : e));
      if (kind === 'project') {
        const sections = replaceProjectSections(settings.sections, entity.name, parsed.sections);
        await this.updateSettings({ projectEntities: normalizeProjectEntities(nextEntities), sections });
      } else {
        await this.updateSettings({ tagEntities: normalizeTagEntities(nextEntities) });
      }
      return;
    }
    if (pathEntity && pathEntity.name !== entity.name) {
      // 在权威 md 内直接改了 name：视作改名，同时更新任务引用
      if (kind === 'project') {
        const snap = await this.services.taskStore.renameProject(pathEntity.name, entity.name);
        this.applyTaskSnapshotToViews(snap);
        const nextEntities = entities.map((e) => (e.name === pathEntity.name ? entity : e));
        const sections = replaceProjectSections(settings.sections, entity.name, parsed.sections);
        await this.updateSettings({ projectEntities: normalizeProjectEntities(nextEntities), sections });
      } else {
        const snap = await this.services.taskStore.renameTag(pathEntity.name, entity.name);
        this.applyTaskSnapshotToViews(snap);
        const nextEntities = entities.map((e) => (e.name === pathEntity.name ? entity : e));
        await this.updateSettings({ tagEntities: normalizeTagEntities(nextEntities) });
      }
      return;
    }
    // 外部新建的实体 md：加入权威集合
    const nextEntities = [...entities, entity];
    if (kind === 'project') {
      const sections = replaceProjectSections(settings.sections, entity.name, parsed.sections);
      await this.updateSettings({ projectEntities: normalizeProjectEntities(nextEntities), sections });
    } else {
      await this.updateSettings({ tagEntities: normalizeTagEntities(nextEntities) });
    }
  }

  private applyTaskSnapshotToViews(snap: ReturnType<PluginServices['taskStore']['snapshot']>): void {
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_TODO)) {
      const view = (leaf as unknown as { view?: PfcTodoView } | undefined)?.view;
      if (view && typeof view.applySnapshot === 'function') view.applySnapshot(snap);
    }
  }

  private entityFilePath(kind: 'project' | 'tag', name: string): string | undefined {
    try {
      const settings = this.services?.preferences?.getSettings?.();
      if (!settings) return undefined;
      const paths = resolvePfcPaths(settings.taskFilePath);
      const map =
        kind === 'project'
          ? buildProjectMirrorPaths(settings, paths.baseDir)
          : buildTagMirrorPaths(settings, paths.baseDir);
      return map.get(name);
    } catch {
      return undefined;
    }
  }

  private handleVaultRename(newPath: string, oldPath: string): void {
    const paths = resolvePfcPaths(this.services.preferences.getSettings().taskFilePath);
    const newNorm = normalizeVaultPath(newPath);
    const oldNorm = normalizeVaultPath(oldPath);
    if (oldNorm === paths.todoPath && newNorm && newNorm !== paths.todoPath) {
      void this.handleExternalRename(newNorm);
      return;
    }
    if (newNorm === paths.todoPath) {
      this.scheduleFileRefresh();
      return;
    }
    const isEntityPath = (p: string): boolean =>
      (!!paths.projectsDir && p.startsWith(`${paths.projectsDir}/`)) ||
      (!!paths.tagsDir && p.startsWith(`${paths.tagsDir}/`));
    if (newNorm && isEntityPath(oldNorm) && isEntityPath(newNorm)) {
      this.pendingEntityRenames.set(newNorm, oldNorm);
      this.handleVaultPathEvent(newNorm);
      return;
    }
    if (newNorm && isEntityPath(newNorm)) {
      this.handleVaultPathEvent(newNorm);
      return;
    }
    if (oldNorm && isEntityPath(oldNorm)) {
      this.handleVaultPathEvent(oldNorm);
      return;
    }
    const userDir = paths.userDir;
    if (userDir && ((newNorm && newNorm.startsWith(`${userDir}/`)) || (oldNorm && oldNorm.startsWith(`${userDir}/`)))) {
      this.handleVaultPathEvent(newNorm || oldNorm);
    }
  }

  private scheduleFileRefresh(): void {
    if (this.fileRefreshTimer) clearTimeout(this.fileRefreshTimer);
    this.fileRefreshTimer = setTimeout(() => {
      this.fileRefreshTimer = null;
      void this.refreshViewsFromDisk();
    }, FILE_REFRESH_DEBOUNCE_MS);
  }

  private async refreshViewsFromDisk(): Promise<void> {
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_TODO)) {
      const view = (leaf as unknown as { view?: PfcTodoView } | undefined)?.view;
      if (view && typeof view.reloadIfChanged === 'function') {
        await view.reloadIfChanged();
      }
    }
    this.scheduleHubSync(500);
  }

  /** 包装任务存储：任何写操作成功后 2 秒内防抖推送提醒计划与计划摘要到 Hub（失败不阻塞本地）。 */
  private wrapTaskStore(raw: TaskFileStore): TaskStorePort {
    return new Proxy(raw, {
      get: (target, prop, receiver) => {
        const value = Reflect.get(target, prop, receiver);
        if (typeof value !== 'function') return value;
        const name = String(prop);
        if (!this.mutatingTaskMethods.has(name)) return value.bind(target);
        return (...args: unknown[]) => {
          const result = value.apply(target, args);
          if (result && typeof (result as Promise<unknown>).then === 'function') {
            return (result as Promise<unknown>).then((resolved) => {
              this.scheduleHubSync();
              return resolved;
            });
          }
          this.scheduleHubSync();
          return result;
        };
      },
    }) as TaskStorePort;
  }

  /** 任务/设置/外部文件变化后调度 Hub 同步（防抖；同一时刻只跑一个请求链）。 */
  private scheduleHubSync(delayMs = 2000): void {
    if (!this.ready) return;
    this.hubSyncFailures = 0;
    if (this.hubSyncTimer) clearTimeout(this.hubSyncTimer);
    this.hubSyncTimer = setTimeout(() => {
      this.hubSyncTimer = null;
      void this.flushHubSync();
    }, delayMs);
  }

  private async flushHubSync(): Promise<void> {
    if (!this.ready) return;
    if (this.hubSyncInFlight) {
      this.hubSyncPending = true;
      return;
    }
    const run = (async () => {
      const settings = this.services.preferences.getSettings();
      if (!settings.hubAutoSync || !settings.hubUrl || !settings.hubToken) return;
      const snapshot = await this.services.taskStore.load();
      const now = new Date();
      const pfcPaths = resolvePfcPaths(settings.taskFilePath);
      let profileContext: HubProfileContextPayload | undefined;
      try {
        const profileDocs = await loadUserProfileDocuments(this.vaultFiles, pfcPaths.userDir);
        profileContext = buildProfileContextPayload(profileDocs, { now });
      } catch {
        // 读取画像失败时跳过画像同步，不阻断任务计划同步，也不清空服务器已有画像。
        profileContext = undefined;
      }
      await pushHubPlanSync(settings.hubUrl, settings.hubToken, {
        reminders: buildRemindersPayload(snapshot.tasks, now),
        planContext: buildPlanContextPayload(snapshot.tasks, {
          projects: (settings.projectEntities ?? []).map((p) => p.name),
          tags: (settings.tagEntities ?? []).map((t) => t.name),
          now,
        }),
        profileContext,
      });
      this.hubSyncFailures = 0;
    })().catch((err) => {
      this.hubSyncFailures += 1;
      const message = err instanceof Error ? err.message : String(err);
      // 不打印 token / 任务内容；仅提示同步失败
      console.debug(`[pfc] Hub 计划同步失败（第 ${this.hubSyncFailures} 次）：${message}`);
      if (this.hubSyncFailures <= 3 && this.ready) {
        if (this.hubSyncTimer) clearTimeout(this.hubSyncTimer);
        this.hubSyncTimer = setTimeout(() => {
          this.hubSyncTimer = null;
          void this.flushHubSync();
        }, 30000);
      }
    });
    this.hubSyncInFlight = run;
    try {
      await run;
    } finally {
      this.hubSyncInFlight = null;
      if (this.hubSyncPending) {
        this.hubSyncPending = false;
        this.scheduleHubSync(1000);
      }
    }
  }

  /** 任务文件被外部重命名：跟随新路径并持久化设置，视图切到新存储且保留数据。 */
  private async handleExternalRename(newPath: string): Promise<void> {
    try {
      const nextPaths = resolvePfcPaths(newPath);
      const rawNewStore = new TaskFileStore({
        files: this.vaultFiles,
        path: nextPaths.todoPath,
        mirrorDir: nextPaths.itemsDir,
        initialRecentlyDeleted: this.services.taskStore.listRecentlyDeleted(),
        onRecentlyDeletedChange: (entries) => this.persistRecentlyDeleted(entries),
        getWorklogMinMinutes: () => this.services.preferences.getSettings().worklogMinMinutes,
        getEntityFilePath: (kind, name) => this.entityFilePath(kind, name),
      });
      const newStore = this.wrapTaskStore(rawNewStore);
      const snapshot = await newStore.load();
      await this.services.preferences.updateSettings({ taskFilePath: newPath });
      this.services = { ...this.services, taskStore: newStore };
      this.scheduleHubSync(800);
      for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_TODO)) {
        const view = (leaf as unknown as { view?: PfcTodoView } | undefined)?.view;
        if (view && typeof view.setServices === 'function') {
          view.setServices(this.services);
          view.applySnapshot(snapshot);
        }
      }
      this.settingTab?.refreshIfVisible();
    } catch {
      // 重命名后短暂不可读：按普通文件变更防抖再试
      this.scheduleFileRefresh();
    }
  }
}

function mergeEntitiesByName<T extends { name: string }>(primary: readonly T[], fallback: readonly T[]): T[] {
  const out = [...primary];
  const seen = new Set(primary.map((e) => e.name));
  for (const entity of fallback) {
    if (seen.has(entity.name)) continue;
    seen.add(entity.name);
    out.push(entity);
  }
  return out;
}

function replaceProjectSections(
  existing: readonly SectionDef[] | undefined,
  projectName: string,
  titles: readonly string[],
): SectionDef[] {
  const base = normalizeSections(existing);
  const untouched = base.filter((s) => s.project !== projectName);
  const usedIds = new Set(untouched.map((s) => s.id));
  const previous = base.filter((s) => s.project === projectName);
  const out: SectionDef[] = [...untouched];
  for (const title of titles) {
    const clean = title.trim();
    if (!clean) continue;
    let next = previous.find((s) => s.title === clean && !usedIds.has(s.id));
    if (!next) {
      let n = 1;
      let id = `sec_${out.length + 1}`;
      while (usedIds.has(id)) {
        n += 1;
        id = `sec_${out.length + n}`;
      }
      next = { id, project: projectName, title: clean };
    }
    usedIds.add(next.id);
    out.push(next);
  }
  return out;
}

function mergeSectionsWithMarkdown(
  existing: readonly SectionDef[] | undefined,
  projects: readonly ProjectEntity[],
  titlesByProject: Map<string, string[]>,
): SectionDef[] {
  const base = normalizeSections(existing);
  let out: SectionDef[] = [];
  for (const project of projects) {
    if (!titlesByProject.has(project.name)) {
      // 迁移阶段没有 md 小节信息：保留 data.json 中该项目的旧分组
      out = [...out, ...base.filter((s) => s.project === project.name)];
      continue;
    }
    out = replaceProjectSections([...out, ...base], project.name, titlesByProject.get(project.name) ?? []);
  }
  return out;
}

// 保留给后续任务使用的稳定标识导出（不会产生副作用）。
export { PLUGIN_ID };
