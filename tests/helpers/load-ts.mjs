// 测试辅助：用 esbuild 把 TypeScript 源模块即时打包为 CJS 并在内存中求值（不落盘、不联网）。
import esbuild from 'esbuild';
import Module from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

export function loadTsModule(relativeEntry) {
  const entry = path.join(root, relativeEntry);
  const result = esbuild.buildSync({
    entryPoints: [entry],
    bundle: true,
    format: 'cjs',
    platform: 'node',
    target: 'es2018',
    external: ['obsidian'],
    write: false,
    logLevel: 'silent',
  });
  const code = result.outputFiles[0].text;
  const filename = path.join(root, 'tests', `.virtual-${relativeEntry.replace(/[^a-zA-Z0-9]+/g, '_')}.cjs`);
  const mod = new Module(filename);
  mod.filename = filename;
  mod.paths = Module._nodeModulePaths(path.join(root, 'tests'));
  mod._compile(code, filename);
  return mod.exports;
}

/** 内存版 VaultFilePort：可注入写失败 / 回读不一致 / 目录记录。 */
export class MemoryVaultFiles {
  constructor(initial = {}) {
    this.files = new Map(Object.entries(initial));
    this.dirs = new Set();
    this.dirCalls = [];
    this.writes = [];
    this.failNextWrite = null;
    this.corruptNextWrite = false;
  }

  async exists(p) {
    return this.files.has(p) || this.dirs.has(p);
  }

  async read(p) {
    return this.files.has(p) ? this.files.get(p) : null;
  }

  async write(p, content) {
    if (this.failNextWrite) {
      const err = this.failNextWrite;
      this.failNextWrite = null;
      throw err instanceof Error ? err : new Error(String(err));
    }
    this.writes.push([p, content]);
    if (this.corruptNextWrite) {
      this.corruptNextWrite = false;
      // 模拟写入被截断（回读不一致），磁盘内容已损坏
      this.files.set(p, content.slice(0, Math.max(0, content.length - 8)));
      return;
    }
    this.files.set(p, content);
  }

  async ensureDir(dir) {
    this.dirCalls.push(dir);
    this.dirs.add(dir);
  }
}

export function createFixedClock(startIso = '2026-12-16T08:00:00.000Z', stepMs = 1000) {
  let current = new Date(startIso).getTime();
  return () => {
    const d = new Date(current);
    current += stepMs;
    return d;
  };
}

export function createSeqIds(prefix = 'pfc_test_') {
  let n = 0;
  return () => {
    n += 1;
    return `${prefix}${n}`;
  };
}
