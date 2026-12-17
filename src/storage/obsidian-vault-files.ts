import type { VaultFilePort } from '../core/ports';

/**
 * Obsidian Vault 文件适配器：把 DataAdapter 的 exists/read/write/mkdir 包装成 VaultFilePort。
 * 只用最小结构化接口，便于在 Node 单测中替换为内存假实现。
 */

/** 与 Obsidian `DataAdapter` 兼容的最小子集（只声明用到的方法）。 */
export interface DataAdapterLike {
  exists(normalizedPath: string): Promise<boolean>;
  read(normalizedPath: string): Promise<string>;
  write(normalizedPath: string, data: string): Promise<void>;
  mkdir?(normalizedPath: string): Promise<void>;
  list?(normalizedPath: string): Promise<{ files: string[]; folders: string[] }>;
  remove?(normalizedPath: string): Promise<void>;
}

function isNotFoundError(err: unknown): boolean {
  if (err === null || typeof err !== 'object') {
    return false;
  }
  const code = (err as { code?: unknown }).code;
  if (code === 'ENOENT') {
    return true;
  }
  const message = (err as { message?: unknown }).message;
  return typeof message === 'string' && /ENOENT|no such file|not found/i.test(message);
}

function normalizeDir(dirPath: string): string {
  return dirPath.trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
}

export class ObsidianVaultFiles implements VaultFilePort {
  constructor(private readonly adapter: DataAdapterLike) {}

  async exists(path: string): Promise<boolean> {
    try {
      return await this.adapter.exists(path);
    } catch {
      return false;
    }
  }

  async read(path: string): Promise<string | null> {
    try {
      if (!(await this.adapter.exists(path))) {
        return null;
      }
      return await this.adapter.read(path);
    } catch (err) {
      if (isNotFoundError(err)) {
        return null;
      }
      throw err;
    }
  }

  async write(path: string, content: string): Promise<void> {
    await this.adapter.write(path, content);
  }

  async list(dirPath: string): Promise<string[]> {
    const dir = normalizeDir(dirPath);
    if (!dir || typeof this.adapter.list !== 'function') {
      return [];
    }
    try {
      const listing = await this.adapter.list(dir);
      return [...(listing.files ?? [])];
    } catch {
      return [];
    }
  }

  async remove(path: string): Promise<void> {
    if (typeof this.adapter.remove !== 'function') return;
    try {
      await this.adapter.remove(path);
    } catch {
      // 文件已不存在等情况忽略
    }
  }

  async ensureDir(dirPath: string): Promise<void> {
    const dir = normalizeDir(dirPath);
    if (!dir || dir === '.') {
      return;
    }
    // 逐级确保存在（兼容部分 adapter.mkdir 不递归的实现）
    const segments = dir.split('/').filter(Boolean);
    let current = '';
    for (const segment of segments) {
      current = current ? `${current}/${segment}` : segment;
      if (await this.exists(current)) {
        continue;
      }
      if (typeof this.adapter.mkdir !== 'function') {
        return;
      }
      try {
        await this.adapter.mkdir(current);
      } catch (err) {
        // 并发创建时可能已存在：复查存在则视为成功，否则抛出
        if (!(await this.exists(current))) {
          throw err;
        }
      }
    }
  }
}
