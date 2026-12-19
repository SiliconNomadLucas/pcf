import type { PfcSettings, AiReasoningEffort } from './settings';
import type { AiModelTestResult } from './ai';
import type { ImportTaskDraft } from './data-import';
import type { HubConnectionInfo, PairCodeResult } from './hub-onboarding';
import type { WereadSyncResult, WereadTestResult } from './data-source';

/**
 * 设置页宿主接口（V010-06）：设置页 UI 只通过此接口读写设置/打开/重载文件，
 * 不直接触碰存储实现，便于在 Node + jsdom 中测试。
 */
export interface PfcSettingsHost {
  getSettings(): PfcSettings;
  /** 持久化部分设置并立即应用到存储/视图/命令；返回最新设置。 */
  updateSettings(patch: Partial<PfcSettings>): Promise<PfcSettings>;
  /** 打开当前任务文件（不存在时创建）。 */
  openTaskFile(): Promise<void>;
  /** 强制从磁盘重新加载当前任务文件并刷新视图。 */
  reloadTaskFile(): Promise<void>;
  /** 导出全量 JSON 备份（设置 + 任务 Markdown）；可选（旧宿主/测试可缺省）。 */
  exportBackup?(): Promise<{ fileName: string; content: string }>;
  /** 导入 JSON 备份。 */
  importBackup?(json: string): Promise<{ tasksImported: number; settingsImported: boolean }>;
  /** 追加导入任务草稿（按标题去重）；返回新增与跳过数量。 */
  importTasks?(drafts: readonly ImportTaskDraft[]): Promise<{ imported: number; skipped: number }>;
  /** 当前已有任务标题（用于导入预览去重统计）；可选。 */
  getExistingTaskTitles?(): string[];
  /** 删除所有任务（保留项目/标签/文件夹/设置；不可撤销）。 */
  clearAllTasks?(): Promise<{ tasksDeleted: number }>;
  /** 重置所有数据（任务、实体、文件夹、看板、回收站等恢复到初始状态；不可撤销）。 */
  resetAllData?(): Promise<void>;
  /**
   * 重置云端（PFC Hub）数据：scope='data' 只清事件/时间轴等云端数据；
   * scope='full' 同时断开其它设备、网页登录与小米健康。不可撤销。
   */
  resetCloudData?(scope: 'data' | 'full'): Promise<{ scope: string; removed: Record<string, number> }>;
  /** 测试当前 Hub 地址与设备 Token 是否可用（设置页「测试连接」）。 */
  testHubConnection?(): Promise<HubConnectionInfo>;
  /** 生成 6 位一次性配对码，供 Windows 桌面端 / Android 配对（仅 admin 或 Obsidian 主人设备）。 */
  createPairingCode?(): Promise<PairCodeResult>;
  /** 读取当前 AI 接口（按已保存的接口地址与 Key）的可用模型列表（GET /models）。 */
  listAiModels?(): Promise<string[]>;
  /** 设置页「发送 hi 测试」：用指定模型与推理强度发送 hi，返回简短回复。 */
  testAiModel?(options: { model: string; reasoningEffort: AiReasoningEffort }): Promise<AiModelTestResult>;
  /** 保存微信读书 API Key（非空时先提交到 Hub）并测试连接；Key 只进不出、不落 Vault。 */
  wereadSaveAndTest?(apiKey: string): Promise<WereadTestResult>;
  /** 立即同步近 N 天微信读书阅读记录到行程时间轴。 */
  wereadSync?(days?: number): Promise<WereadSyncResult>;
}
