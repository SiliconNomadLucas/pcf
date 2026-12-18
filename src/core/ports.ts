/**
 * 分层端口定义（V010-02 建立，V010-03 增 ensureDir，V010-04 增任务存储/设置端口）。
 *
 * 依赖方向（单向）：
 *   ui  ->  core 端口 / domain 类型与纯逻辑
 *   storage 实现 core 端口（VaultFilePort / TaskStorePort / PreferencesPort）
 *   main.ts（插件生命周期）负责把 storage 实现注入 ui
 *
 * 约束：src/ui 下任何文件都不得 import 'fs' / 'node:fs'，也不得直接调用
 * vault.read / vault.modify / vault.create / vault.adapter；存储实现（../storage）
 * 也不得被 src/ui 直接 import —— 全部经由下面的端口接口。
 */

import type { AddPlacement, NewTaskInput, Task, TaskPatch } from '../domain/task';
import type { MoveDirection } from '../domain/task-ops';
import type { PfcSettings } from './settings';
import type { ImportTaskDraft } from './data-import';
import type { DeletedTaskBlock, RecentlyDeletedEntry } from './trash';

export type { DeletedTaskBlock, RecentlyDeletedEntry } from './trash';

/** 存储端口：对 Vault 文件的只读/覆盖写抽象（由 storage 层实现）。 */
export interface VaultFilePort {
  /** 文件（或文件夹）是否存在。 */
  exists(path: string): Promise<boolean>;
  /** 读取文本；不存在返回 null（不抛错）。 */
  read(path: string): Promise<string | null>;
  /** 整文件覆盖写入；不负责创建父目录（写入前先调用 ensureDir）。 */
  write(path: string, content: string): Promise<void>;
  /** 确保目录存在（递归创建）；目录已存在时静默成功，空路径忽略。 */
  ensureDir(dirPath: string): Promise<void>;
  /** 列出目录下的文件路径（可选：仅真实 Vault 适配器提供，用于按事项镜像 Markdown 文件）。 */
  list?(dirPath: string): Promise<string[]>;
  /** 删除单个文件（可选，镜像清理旧文件时使用）。 */
  remove?(path: string): Promise<void>;
}

/** 知识库笔记索引（供 AI 读取知识库建立用户画像；只暴露 Markdown 路径与可选修改时间）。 */
export interface KnowledgeNoteRef {
  path: string;
  mtime?: number;
}

export interface KnowledgeBasePort {
  listMarkdownNotes(): Promise<KnowledgeNoteRef[]>;
}

export interface TaskSnapshot {
  path: string;
  /** 按文件行顺序排列的任务（含子任务紧跟父任务）。 */
  tasks: Task[];
  /** 上次成功加载/写入的原始文本（文件不存在时为空串）。 */
  raw: string;
}

export interface AddTaskResult {
  snapshot: TaskSnapshot;
  task: Task;
}

export interface FinishDayInput {
  /** 逻辑日 YYYY-MM-DD（摘要标题与幂等依据）。 */
  date: string;
  /** 未完成任务顺延到的日期（通常为明天 YYYY-MM-DD）。 */
  nextDate: string;
  /** 勾选顺延的任务 pfc_id（非顶层/已完成会自动跳过）。 */
  movedIds: readonly string[];
  /** 追加到任务文件末尾的 Markdown 摘要（非任务行，解析器原样保留）。 */
  summaryMarkdown: string;
  /**
   * 是否把已完成任务标记为归档（对齐 SP Finish Day：已完成任务移出活动列表）。
   * 缺省 true；旧调用保持默认即可。
   */
  archiveDone?: boolean;
}

export interface FinishDayResult {
  snapshot: TaskSnapshot;
  movedCount: number;
  appended: boolean;
  /** 本次归档的已完成任务（含已完成父任务下的子任务）数量。 */
  archivedCount: number;
}

export interface TaskMutationResult {
  snapshot: TaskSnapshot;
  task: Task;
}

export interface DeleteTaskResult {
  snapshot: TaskSnapshot;
  deleted: DeletedTaskBlock;
}

/** 任务存储端口（UI 只通过此接口增删改查，不感知 Markdown 文件格式）。 */
export interface TaskStorePort {
  readonly path: string;
  load(): Promise<TaskSnapshot>;
  reload(): Promise<TaskSnapshot>;
  /** 确保任务文件存在（不存在时创建）；已存在时不改动内容。 */
  ensureFile(): Promise<TaskSnapshot>;
  /** 把任务独立 md 文件 `## 备注` 区域的编辑写回任务 notes（可选，TaskFileStore 实现）。 */
  syncNotesFromItemFile?(taskId: string, content: string): Promise<boolean>;
  hasExternalChange(): Promise<boolean>;
  snapshot(): TaskSnapshot;
  addTask(input: NewTaskInput, options?: { placement?: AddPlacement }): Promise<AddTaskResult>;
  /** 批量新建顶层任务（单次事务、单次写入，按输入顺序追加到文件末尾；导入数据时使用，可选）。 */
  addTasks?(inputs: readonly NewTaskInput[]): Promise<{ snapshot: TaskSnapshot; tasks: Task[] }>;
  updateTask(pfcId: string, patch: TaskPatch): Promise<TaskMutationResult>;
  setDone(pfcId: string, done: boolean): Promise<TaskMutationResult>;
  toggleDone(pfcId: string): Promise<TaskMutationResult>;
  moveTask(pfcId: string, direction: MoveDirection): Promise<{ snapshot: TaskSnapshot; moved: boolean }>;
  deleteTask(pfcId: string): Promise<DeleteTaskResult>;
  restoreDeleted(block: DeletedTaskBlock): Promise<TaskSnapshot>;
  /** 批量恢复多个删除块（撤销批量删除/最近删除）。 */
  restoreDeletedBlocks(blocks: readonly DeletedTaskBlock[]): Promise<TaskSnapshot>;
  /** 拖拽排序：把任务（含子任务整块）移到目标同级任务的 before/after。 */
  reorderTask(pfcId: string, targetId: string, position: 'before' | 'after'): Promise<TaskSnapshot>;
  /** 拖拽一次落盘完成：可选字段补丁 + 可选完成状态（同一事务）+ 可选同级排序。 */
  dragTask(
    pfcId: string,
    options: {
      patch?: TaskPatch;
      done?: boolean;
      targetId?: string;
      position?: 'before' | 'after';
    },
  ): Promise<TaskSnapshot>;
  /** 批量更新字段（单次事务、单次写入）。 */
  bulkUpdate(ids: readonly string[], patch: TaskPatch): Promise<TaskSnapshot>;
  /** 批量完成/取消完成（单次事务、单次写入）。 */
  bulkSetDone(ids: readonly string[], done: boolean): Promise<TaskSnapshot>;
  /** 批量删除（单次事务；返回可恢复删除块）。 */
  bulkDelete(ids: readonly string[]): Promise<{ snapshot: TaskSnapshot; blocks: DeletedTaskBlock[] }>;
  /** 撤销上一次写入（任意写操作均可撤销）。 */
  undo(): Promise<{ snapshot: TaskSnapshot; undone: boolean }>;
  canUndo(): boolean;
  /** 当前撤销栈深度（用于判断一次操作是否真的产生写入）。 */
  undoCount(): number;
  /** 最近删除（回收站）列表与恢复（30 天保留，持久化在 data.json）。 */
  listRecentlyDeleted(): readonly RecentlyDeletedEntry[];
  restoreRecentlyDeleted(entryId: string): Promise<TaskSnapshot>;
  /** 清空回收站（仅清空删除记录，不改动任务文件）。 */
  emptyRecentlyDeleted(): Promise<void>;
  /** 清空全部任务（不可撤销；可选，真实 TaskFileStore 提供）。 */
  clearAllTasks?(): Promise<{ snapshot: TaskSnapshot; tasksDeleted: number }>;
  /** 标记为不做 / 取消标记（不做=完成态 + wontDo 标记，与普通完成区分）。 */
  markWontDo(pfcId: string, value: boolean): Promise<TaskMutationResult>;
  /** 完成一天：可选顺延未完成任务 + 追加日终摘要（单次事务，可撤销，按日期幂等）。 */
  finishDay(input: FinishDayInput): Promise<FinishDayResult>;
  /** 实体改名/删除时批量同步任务中的字符串引用。 */
  renameProject(oldName: string, newName: string): Promise<TaskSnapshot>;
  deleteProject(name: string): Promise<TaskSnapshot>;
  renameTag(oldName: string, newName: string): Promise<TaskSnapshot>;
  deleteTag(name: string): Promise<TaskSnapshot>;
}

/** 设置读写端口（V010-06 设置页会扩展 UI；V010-04 只用 addToBottom/confirmDelete 等）。 */
export interface PreferencesPort {
  getSettings(): PfcSettings;
  updateSettings(patch: Partial<PfcSettings>): Promise<PfcSettings>;
}

/** 附件二进制存储端口（本地图片/文件保存到 Vault 内，链接附件只存元数据）。 */
export interface AttachmentPort {
  exists(path: string): Promise<boolean>;
  writeBinary(path: string, data: ArrayBuffer): Promise<void>;
  readBinary(path: string): Promise<ArrayBuffer | null>;
  remove(path: string): Promise<void>;
  /** 返回 Obsidian 可渲染的本地资源 URL（或相对路径）。 */
  resourceUrl(path: string): string;
  /** 在系统/默认应用中打开文件。 */
  open(path: string): Promise<void>;
}

/** 备份导出/导入端口（JSON 全量备份：设置 + 任务 Markdown 原文 + 可选清理）。 */
export interface BackupPort {
  exportBackup(): Promise<{ fileName: string; content: string }>;
  importBackup(json: string): Promise<{ tasksImported: number; settingsImported: boolean }>;
  /** 追加导入任务草稿（按标题去重，不覆盖已有任务）；可选。 */
  importTasks?(drafts: readonly ImportTaskDraft[]): Promise<{ imported: number; skipped: number }>;
}

/** 插件运行期注入给视图/UI 的服务集合。 */
export interface PluginServices {
  readonly vaultFiles: VaultFilePort;
  /** 读取 Obsidian Vault 的 Markdown 笔记索引（由 main.ts 注入；测试 harness 可 mock）。 */
  readonly knowledgeBase?: KnowledgeBasePort;
  readonly taskStore: TaskStorePort;
  readonly preferences: PreferencesPort;
  /** 打开插件设置页（V010-09 侧栏“设置”入口；由 main.ts 注入，非必须）。 */
  readonly openPluginSettings?: () => void;
  /** 打开某个任务对应的 `PFC/items/<id>.md` 文件（由 main.ts 注入，非必须）。 */
  readonly openTaskItemFile?: (pfcId: string) => void | Promise<void>;
  /** 本地附件二进制存储（由 main.ts 注入；测试 harness 可 mock）。 */
  readonly attachments?: AttachmentPort;
  /** 设置导出/导入备份（由 main.ts 注入）。 */
  readonly backup?: BackupPort;
  /** 打开行程时间轴（由 main.ts 注入；主入口已改为在 Todo 视图主界面内切换）。 */
  readonly openTimeline?: () => void;
  /** 在 Obsidian 中打开 Vault 内任意路径的 Markdown（如 PFC/user/README.md）。 */
  readonly openVaultPath?: (path: string) => void | Promise<void>;
  /** 任务被时间轴/AI 提案写入后刷新已打开的 Todo 视图（由 main.ts 注入）。 */
  readonly refreshTaskViews?: () => void;
}
