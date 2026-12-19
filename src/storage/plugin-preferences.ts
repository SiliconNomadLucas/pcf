import { DEFAULT_SETTINGS, normalizeSettings, type PfcSettings } from '../core/settings';
import type { PreferencesPort } from '../core/ports';
import type { ProjectEntity, TagEntity } from '../domain/entities';

/** 宿主插件的数据持久化能力（Obsidian Plugin 的 loadData/saveData）。 */
export interface PluginDataHost {
  loadData(): Promise<unknown>;
  saveData(data: unknown): Promise<void>;
}

/** 数据模型 v2：项目/标签以 PFC/projects、PFC/tags 下的 Markdown 为唯一权威，data.json 不再保存副本。 */
export const PFC_DATA_SCHEMA_VERSION = 2;

/**
 * 把内存设置序列化为 data.json 内容：
 * - schema >= 2 时剥离 projectEntities / tagEntities（只存在于 Markdown）；
 * - 其余设置、UI 状态、回收站缓存保留在 data.json。
 */
export function toPersistedPluginData(settings: PfcSettings): Record<string, unknown> {
  const data: Record<string, unknown> = { ...settings };
  if ((settings.dataSchemaVersion ?? 0) >= PFC_DATA_SCHEMA_VERSION) {
    delete data.projectEntities;
    delete data.tagEntities;
  }
  return data;
}

/**
 * 插件设置读写：保存在 Obsidian 插件 data.json（纯设置/UI 状态）。
 * 项目与标签在 schema v2 由 Markdown 权威存储，内存中的 PfcSettings 仍保留其运行时投影，
 * 供 UI/领域逻辑继续使用；保存时不再写回 data.json。
 */
export class PluginPreferences implements PreferencesPort {
  private settings: PfcSettings = { ...DEFAULT_SETTINGS };
  /** 串行化设置写入，避免连续修改（如先选模型再选推理强度）并发读旧值互相覆盖。 */
  private saveQueue: Promise<unknown> = Promise.resolve();
  /** 每次设置保存后的可选回调（用于同步项目/标签 Markdown 权威文件）。 */
  onSaved?: (settings: PfcSettings) => void | Promise<void>;

  constructor(private readonly host: PluginDataHost) {}

  async load(): Promise<PfcSettings> {
    const raw = await this.host.loadData();
    this.settings = normalizeSettings(raw);
    return this.getSettings();
  }

  getSettings(): PfcSettings {
    return {
      ...this.settings,
      projectEntities: (this.settings.projectEntities ?? []).map((p) => ({ ...p })),
      tagEntities: (this.settings.tagEntities ?? []).map((t) => ({ ...t })),
    };
  }

  /** 从 Markdown 载入反序列化后的项目/标签实体到内存（不触发 data.json 保存，也不反向重写 md）。 */
  setCanonicalEntities(projectEntities: ProjectEntity[], tagEntities: TagEntity[]): void {
    this.settings = { ...this.settings, projectEntities, tagEntities };
  }

  async updateSettings(patch: Partial<PfcSettings>): Promise<PfcSettings> {
    const run = this.saveQueue.then(async () => {
      const next = normalizeSettings({ ...this.settings, ...patch });
      await this.host.saveData(toPersistedPluginData(next));
      this.settings = next;
      try {
        await this.onSaved?.(this.getSettings());
      } catch {
        // 回调失败不影响设置保存
      }
      return this.getSettings();
    });
    this.saveQueue = run.catch(() => undefined);
    return run;
  }
}