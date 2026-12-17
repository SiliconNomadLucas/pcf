import assert from 'node:assert/strict';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import Module from 'node:module';
import esbuild from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);

function loadStorageModule() {
  const result = esbuild.buildSync({
    entryPoints: [path.join(root, 'src/storage/obsidian-vault-files.ts')],
    bundle: true,
    format: 'cjs',
    platform: 'node',
    target: 'es2018',
    write: false,
    logLevel: 'silent',
  });
  const code = result.outputFiles[0].text;
  const filename = path.join(root, 'tests/.tmp-storage.cjs');
  const mod = new Module(filename);
  mod.filename = filename;
  mod.paths = Module._nodeModulePaths(path.join(root, 'tests'));
  mod._compile(code, filename);
  return mod.exports;
}

test('ObsidianVaultFiles 通过端口抽象文件读写（UI 不直接触碰 adapter）', async () => {
  const { ObsidianVaultFiles } = loadStorageModule();
  const files = new Map([['PFC/Todo.md', '# Todo\n']]);
  const calls = [];
  const adapter = {
    async exists(p) {
      calls.push(['exists', p]);
      return files.has(p);
    },
    async read(p) {
      calls.push(['read', p]);
      if (!files.has(p)) {
        const err = new Error('ENOENT: no such file');
        err.code = 'ENOENT';
        throw err;
      }
      return files.get(p);
    },
    async write(p, data) {
      calls.push(['write', p]);
      files.set(p, data);
    },
  };

  const port = new ObsidianVaultFiles(adapter);

  assert.equal(await port.exists('PFC/Todo.md'), true);
  assert.equal(await port.exists('PFC/Missing.md'), false);
  assert.equal(await port.read('PFC/Todo.md'), '# Todo\n');
  assert.equal(await port.read('PFC/Missing.md'), null, '不存在应返回 null 而非抛错');

  await port.write('PFC/Todo.md', '- [ ] 写测试\n');
  assert.equal(files.get('PFC/Todo.md'), '- [ ] 写测试\n');

  // 读取过程中遇到 ENOENT 也降级为 null；其他错误继续抛出
  const flaky = {
    async exists() {
      return true;
    },
    async read() {
      const err = new Error('ENOENT');
      err.code = 'ENOENT';
      throw err;
    },
    async write() {},
  };
  assert.equal(await new ObsidianVaultFiles(flaky).read('x.md'), null);

  const broken = {
    async exists() {
      return true;
    },
    async read() {
      throw new Error('EACCES: permission denied');
    },
    async write() {
      throw new Error('EACCES: permission denied');
    },
  };
  await assert.rejects(() => new ObsidianVaultFiles(broken).read('x.md'), /EACCES/);
  await assert.rejects(() => new ObsidianVaultFiles(broken).write('x.md', 'x'), /EACCES/);

  assert.ok(calls.length >= 5);
});

test('ObsidianVaultFiles.ensureDir：逐级创建目录、已存在跳过、无 mkdir 能力时静默降级', async () => {
  const { ObsidianVaultFiles } = loadStorageModule();
  const dirs = new Set();
  const mkdirCalls = [];
  const adapter = {
    async exists(p) {
      return dirs.has(p);
    },
    async read() {
      return '';
    },
    async write() {},
    async mkdir(p) {
      mkdirCalls.push(p);
      dirs.add(p);
    },
  };
  const files = new ObsidianVaultFiles(adapter);

  await files.ensureDir('a/b/c');
  assert.deepEqual(mkdirCalls, ['a', 'a/b', 'a/b/c']);
  await files.ensureDir('a/b');
  assert.deepEqual(mkdirCalls, ['a', 'a/b', 'a/b/c'], '已存在目录不应重复创建');
  await files.ensureDir('   ');
  await files.ensureDir('/');

  // adapter 没有 mkdir 能力时不抛错（交由上层写入时报错）
  const minimal = {
    async exists() {
      return false;
    },
    async read() {
      return '';
    },
    async write() {},
  };
  await new ObsidianVaultFiles(minimal).ensureDir('x/y');
});
