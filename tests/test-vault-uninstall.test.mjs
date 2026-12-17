// V010-07 验收补充：在真实文件系统的临时“测试 Vault”里验证：
// 1) 插件经 TaskFileStore 正常写入 Markdown；
// 2) 删除插件目录（等价卸载）后任务文件保留原样，仍为可读的 Markdown 复选框清单；
// 3) 重新加载（不依赖插件代码）任务与元数据完整。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createFixedClock, createSeqIds, loadTsModule } from './helpers/load-ts.mjs';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { TaskFileStore } = loadTsModule('src/storage/index.ts');

/** 真实文件系统版 VaultFilePort（测试专用；仅操作临时 Vault 目录）。 */
class NodeFsVaultFiles {
  constructor(baseDir) {
    this.baseDir = baseDir;
  }
  resolve(p) {
    const abs = path.resolve(this.baseDir, p);
    if (!abs.startsWith(path.resolve(this.baseDir) + path.sep) && abs !== path.resolve(this.baseDir)) {
      throw new Error(`路径越出测试 Vault: ${p}`);
    }
    return abs;
  }
  async exists(p) {
    return fs.existsSync(this.resolve(p));
  }
  async read(p) {
    try {
      return await fsp.readFile(this.resolve(p), 'utf8');
    } catch (err) {
      if (err && err.code === 'ENOENT') return null;
      throw err;
    }
  }
  async write(p, content) {
    await fsp.writeFile(this.resolve(p), content, 'utf8');
  }
  async ensureDir(dir) {
    await fsp.mkdir(this.resolve(dir), { recursive: true });
  }
}

test('V010-07 测试 Vault：卸载（删除插件目录）后 Markdown 完整可读，任务不丢', async () => {
  const vaultDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'pfc-vault-'));
  try {
    // 搭建最小测试 Vault：.obsidian/plugins/pfc-obsidian 三产物 + 任务文件
    const pluginDir = path.join(vaultDir, '.obsidian', 'plugins', 'pfc-obsidian');
    await fsp.mkdir(pluginDir, { recursive: true });
    for (const file of ['main.js', 'manifest.json', 'styles.css']) {
      const src = path.join(projectRoot, 'dist', file);
      assert.ok(fs.existsSync(src), `构建产物应存在：dist/${file}`);
      await fsp.copyFile(src, path.join(pluginDir, file));
    }
    await fsp.writeFile(
      path.join(vaultDir, '.obsidian', 'community-plugins.json'),
      JSON.stringify(['pfc-obsidian']),
      'utf8',
    );
    const todoAbs = path.join(vaultDir, 'PFC', 'Todo.md');
    await fsp.mkdir(path.dirname(todoAbs), { recursive: true });
    const initial = '# 我的待办\n\n用户手写区：这一段不是任务，插件必须保留。\n\n```txt\n- [ ] 围栏内不是任务\n```\n';
    await fsp.writeFile(todoAbs, initial, 'utf8');

    const files = new NodeFsVaultFiles(vaultDir);
    const store = new TaskFileStore({
      files,
      now: createFixedClock('2026-12-16T08:00:00.000Z'),
      generateId: createSeqIds('vault_'),
    });
    await store.load();
    const a = (await store.addTask({ title: '验收任务A', scheduled: '2026-12-16', tags: ['验收'] })).task;
    const b = (await store.addTask({ title: '验收任务B', due: '2026-12-18' })).task;
    const a1 = (await store.addTask({ title: '子任务A1' }, { placement: { at: 'child', parentId: a.pfcId } })).task;
    await store.setDone(b.pfcId, true);
    await store.updateTask(a.pfcId, { priority: 'high', project: '验收项目' });

    const rawBeforeUninstall = await fsp.readFile(todoAbs, 'utf8');
    const snapshotBefore = store.snapshot();
    assert.equal(snapshotBefore.tasks.length, 3);

    // 卸载：移除插件目录与启用清单（保留 Vault 任务文件）
    await fsp.rm(pluginDir, { recursive: true, force: true });
    const communityPath = path.join(vaultDir, '.obsidian', 'community-plugins.json');
    await fsp.writeFile(communityPath, JSON.stringify([]), 'utf8');
    assert.equal(fs.existsSync(pluginDir), false);

    // 任务文件未被删除/改写，仍是 UTF-8 可读 Markdown
    const rawAfterUninstall = await fsp.readFile(todoAbs, 'utf8');
    assert.equal(rawAfterUninstall, rawBeforeUninstall, '卸载不得改动任务文件');
    assert.ok(rawAfterUninstall.includes(initial.trim()), '用户手写区/代码围栏保留');
    const lines = rawAfterUninstall.split('\n');
    // 逐行扫描并跳过代码围栏（围栏内不是任务）
    const taskLines = [];
    let inFence = false;
    for (const l of lines) {
      if (/^\s*```/.test(l)) {
        inFence = !inFence;
        continue;
      }
      if (!inFence && /^\s*- \[[ xX]\] /.test(l)) taskLines.push(l);
    }
    assert.equal(taskLines.length, 3, '任务行数 = 父A + 子A1 + B');
    assert.ok(taskLines.every((l) => /^\s*- \[[ xX]\] .+/.test(l)), '每行都是标准 Markdown 复选框任务');
    for (const l of taskLines) {
      const m = /^(\s*)- \[([ xX])\] .+ %% pfc: (\{.*\}) %%\s*$/.exec(l);
      assert.ok(m, `任务行含完整元数据注释：${l}`);
      const meta = JSON.parse(m[3]);
      assert.equal(typeof meta.pfc_id, 'string');
      assert.ok(meta.pfc_id.length > 0);
      assert.ok(['project', 'priority', 'scheduled', 'due', 'tags', 'created', 'completedAt', 'parent'].every((k) => k in meta));
    }
    const childLine = taskLines.find((l) => l.includes('子任务A1'));
    assert.ok(childLine.startsWith('  - [ ] '), '子任务 2 空格缩进、未完成状态保留');
    assert.ok(taskLines.find((l) => l.includes('验收任务B')).startsWith('- [x] '), '已完成状态保留');
    assert.equal(lines.filter((l) => l.includes('围栏内不是任务')).length, 1, '代码围栏内容保留');

    // 重新挂载（相当于重装插件后再次加载）：数据与顺序一致
    await fsp.mkdir(pluginDir, { recursive: true });
    for (const file of ['main.js', 'manifest.json', 'styles.css']) {
      await fsp.copyFile(path.join(projectRoot, 'dist', file), path.join(pluginDir, file));
    }
    const reopened = new TaskFileStore({
      files,
      now: createFixedClock('2026-12-17T08:00:00.000Z'),
      generateId: createSeqIds('reload_'),
    });
    const snap = await reopened.load();
    assert.deepEqual(
      snap.tasks.map((t) => ({ title: t.title, done: t.done, parent: t.parent, pfcId: t.pfcId })),
      snapshotBefore.tasks.map((t) => ({ title: t.title, done: t.done, parent: t.parent, pfcId: t.pfcId })),
    );
    assert.equal(snap.tasks.find((t) => t.pfcId === a.pfcId).project, '验收项目');
    assert.equal(snap.tasks.find((t) => t.pfcId === a1.pfcId).parent, a.pfcId);
    assert.equal(await fsp.readFile(todoAbs, 'utf8'), rawAfterUninstall, '只读加载不应改写文件');
  } finally {
    await fsp.rm(vaultDir, { recursive: true, force: true });
  }
});
