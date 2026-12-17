import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  createFixedClock,
  createSeqIds,
  loadTsModule,
  MemoryVaultFiles,
} from './helpers/load-ts.mjs';

const storage = loadTsModule('src/storage/index.ts');
const {
  TaskFileStore,
  TaskConflictError,
  TaskNotFoundError,
  TaskValidationError,
  TaskWriteError,
  parseTaskDocument,
  serializeTaskDocument,
  documentTasks,
  DEFAULT_TASK_FILE,
} = storage;

const T0 = '2026-12-16T08:00:00.000Z';

function makeStore(files, extra = {}) {
  return new TaskFileStore({
    files,
    now: extra.now ?? createFixedClock(T0),
    generateId: extra.generateId ?? createSeqIds(),
    ...(extra.path ? { path: extra.path } : {}),
  });
}

function metaLine(patch = {}) {
  const meta = {
    pfc_id: 'x',
    project: null,
    priority: null,
    scheduled: null,
    due: null,
    tags: [],
    created: '2026-12-01T00:00:00.000Z',
    completedAt: null,
    parent: null,
    ...patch,
  };
  return `%% pfc: ${JSON.stringify(meta)} %%`;
}

test('默认路径 PFC/Todo.md：新建文件、规范行格式、目录创建与往返一致', async () => {
  const files = new MemoryVaultFiles();
  const store = makeStore(files);
  assert.equal(store.path, DEFAULT_TASK_FILE);
  assert.equal(DEFAULT_TASK_FILE, 'PFC/Todo.md');

  const empty = await store.load();
  assert.deepEqual(empty.tasks, []);
  assert.equal(empty.raw, '');
  assert.equal(files.writes.length, 0, '只读加载不应写盘');

  const { task, snapshot } = await store.addTask({
    title: '买菜',
    project: '家',
    priority: 'high',
    scheduled: '2026-12-16',
    due: '2026-12-18',
    tags: ['生活'],
  });
  assert.equal(task.pfcId, 'pfc_test_1');
  assert.equal(snapshot.tasks.length, 1);
  assert.deepEqual(files.dirCalls, ['PFC'], '写入前应确保父目录存在');

  const created = task.created;
  assert.ok(created);
  const expectedLine =
    '- [ ] 买菜 #生活 ⏳ 2026-12-16 📅 2026-12-18 %% pfc: ' +
    JSON.stringify({
      pfc_id: 'pfc_test_1',
      project: '家',
      priority: 'high',
      scheduled: '2026-12-16',
      due: '2026-12-18',
      tags: ['生活'],
      created,
      completedAt: null,
      parent: null,
    }) +
    ' %%';
  assert.equal(files.files.get('PFC/Todo.md'), expectedLine + '\n');

  // 全新 store 重新加载：字段完全一致
  const files2 = new MemoryVaultFiles({ 'PFC/Todo.md': files.files.get('PFC/Todo.md') });
  const reopened = makeStore(files2);
  const loaded = await reopened.load();
  assert.deepEqual(loaded.tasks, snapshot.tasks);
});

test('解析/写回保留非任务行与用户手写区；未修改的任务行原样保留', async () => {
  const raw = [
    '---',
    'tags: [todo]',
    '---',
    '',
    '# 我的任务',
    '',
    '- [ ] 手写遗留任务 ⏳ 2026-12-18 #生活',
    '- [ ] 已有元数据任务 ' +
      metaLine({ pfc_id: 'keep_1', project: '工作', priority: 'low', scheduled: '2026-12-17', tags: ['a'] }),
    '',
    '## 用户手写区',
    '不要覆盖这段文字',
    '```md',
    '- [ ] 代码块里的不是任务',
    '```',
    '',
    '备注行',
    '',
  ].join('\n');

  const files = new MemoryVaultFiles({ 'PFC/Todo.md': raw });
  const store = makeStore(files);
  const loaded = await store.load();
  assert.equal(loaded.tasks.length, 2, '代码围栏内的复选框不应被当作任务');
  const legacy = loaded.tasks[0];
  const existing = loaded.tasks[1];
  assert.equal(legacy.title, '手写遗留任务');
  assert.equal(legacy.scheduled, '2026-12-18');
  assert.deepEqual(legacy.tags, ['生活']);
  assert.equal(legacy.created, null);
  assert.equal(legacy.pfcId, 'pfc_test_1');
  assert.equal(existing.pfcId, 'keep_1');
  assert.equal(existing.project, '工作');
  assert.equal(existing.priority, 'low');

  // 修改遗留任务 + 新增任务
  await store.updateTask(legacy.pfcId, { title: '手写遗留任务-已改' });
  await store.addTask({ title: '新任务' });
  const after = files.files.get('PFC/Todo.md');
  const lines = after.split('\n');

  // 非任务行/未修改任务行逐字节保留
  for (const keep of [
    '---',
    'tags: [todo]',
    '# 我的任务',
    '- [ ] 已有元数据任务 ' +
      metaLine({ pfc_id: 'keep_1', project: '工作', priority: 'low', scheduled: '2026-12-17', tags: ['a'] }),
    '## 用户手写区',
    '不要覆盖这段文字',
    '```md',
    '- [ ] 代码块里的不是任务',
    '```',
    '备注行',
  ]) {
    assert.ok(lines.includes(keep), `应原样保留行：${keep}`);
  }
  // 被修改的遗留任务已补写元数据并保留原计划日期与标签
  const changedLine = lines.find((l) => l.includes('手写遗留任务-已改'));
  assert.ok(changedLine.startsWith('- [ ] 手写遗留任务-已改 #生活 ⏳ 2026-12-18 %% pfc: '));
  const changedMeta = JSON.parse(changedLine.match(/%% pfc: (\{.*\}) %%$/)[1]);
  assert.equal(changedMeta.pfc_id, 'pfc_test_1');
  assert.equal(changedMeta.created !== null, true, '修改时回填 created');
  assert.equal(changedMeta.scheduled, '2026-12-18');
  assert.deepEqual(changedMeta.tags, ['生活']);
  // 新任务追加在末尾
  assert.ok(lines.some((l) => l.startsWith('- [ ] 新任务 %% pfc: ')));

  const reloaded = await makeStore(new MemoryVaultFiles({ 'PFC/Todo.md': after })).load();
  assert.deepEqual(
    reloaded.tasks.map((t) => [t.title, t.done, t.scheduled]),
    [
      ['手写遗留任务-已改', false, '2026-12-18'],
      ['已有元数据任务', false, '2026-12-17'],
      ['新任务', false, null],
    ],
  );
});

test('遗留无 id 复选框任务：可读、未改动不写盘、修改时补写元数据', async () => {
  const raw = '# Todo\n\n- [ ] 旧任务 ⏳ 2026-12-18 #生活\n- [x] 已勾遗留任务\n';
  const files = new MemoryVaultFiles({ 'PFC/Todo.md': raw });
  const store = makeStore(files, { now: createFixedClock('2026-12-16T09:00:00.000Z', 0) });
  const loaded = await store.load();

  assert.equal(loaded.tasks.length, 2);
  assert.equal(loaded.tasks[0].pfcId, 'pfc_test_1');
  assert.equal(loaded.tasks[0].created, null);
  assert.equal(loaded.tasks[1].done, true);
  assert.equal(loaded.tasks[1].completedAt, null);
  assert.equal(files.writes.length, 0);
  assert.equal(files.files.get('PFC/Todo.md'), raw, '仅读取不得改动遗留行');

  await store.setDone('pfc_test_1', true);
  const lines = files.files.get('PFC/Todo.md').split('\n');
  assert.equal(lines[0], '# Todo');
  assert.equal(lines[1], '');
  assert.equal(lines[3], '- [x] 已勾遗留任务', '未修改的遗留行保持原样');
  assert.ok(!lines[3].includes('pfc_id'));

  const rewritten = lines[2];
  assert.ok(rewritten.startsWith('- [x] 旧任务 #生活 ⏳ 2026-12-18 %% pfc: '));
  const meta = JSON.parse(rewritten.match(/%% pfc: (\{.*\}) %%$/)[1]);
  assert.equal(meta.pfc_id, 'pfc_test_1');
  assert.equal(meta.created, '2026-12-16T09:00:00.000Z');
  assert.equal(meta.completedAt, '2026-12-16T09:00:00.000Z');
  assert.equal(meta.scheduled, '2026-12-18');
  assert.equal(meta.due, null);
  assert.deepEqual(meta.tags, ['生活']);

  // 重新加载：补写的 id 保持稳定
  const reloaded = await makeStore(new MemoryVaultFiles({ 'PFC/Todo.md': files.files.get('PFC/Todo.md') })).load();
  assert.equal(reloaded.tasks[0].pfcId, 'pfc_test_1');
  assert.equal(reloaded.tasks[0].done, true);
  assert.equal(reloaded.tasks[0].completedAt, '2026-12-16T09:00:00.000Z');
  assert.equal(reloaded.tasks[1].done, true);
});

test('completedAt 语义：复选框是完成状态唯一依据；完成写、取消清空', async () => {
  const raw = [
    '- [ ] 未完成但带完成时间 ' +
      metaLine({ pfc_id: 'c1', completedAt: '2026-12-15T10:00:00.000Z' }),
    '- [x] 已完成任务 ' + metaLine({ pfc_id: 'c2', completedAt: '2026-12-15T10:00:00.000Z' }),
    '- [x] 已勾选遗留任务',
    '',
  ].join('\n');
  const files = new MemoryVaultFiles({ 'PFC/Todo.md': raw });
  const store = makeStore(files, { now: createFixedClock('2026-12-16T09:30:00.000Z', 0) });
  const snap = await store.load();

  assert.equal(snap.tasks[0].done, false);
  assert.equal(snap.tasks[0].completedAt, null, '未完成时 completedAt 视为 null');
  assert.equal(snap.tasks[1].done, true);
  assert.equal(snap.tasks[1].completedAt, '2026-12-15T10:00:00.000Z', '已完成保留原完成时间');
  assert.equal(snap.tasks[2].done, true);
  assert.equal(snap.tasks[2].completedAt, null);

  await store.setDone('c1', true);
  let lines = files.files.get('PFC/Todo.md').split('\n');
  assert.ok(lines[0].startsWith('- [x] 未完成但带完成时间 %% pfc: '));
  let meta = JSON.parse(lines[0].match(/%% pfc: (\{.*\}) %%$/)[1]);
  assert.equal(meta.completedAt, '2026-12-16T09:30:00.000Z');

  await store.setDone('c1', false);
  lines = files.files.get('PFC/Todo.md').split('\n');
  assert.ok(lines[0].startsWith('- [ ] 未完成但带完成时间 %% pfc: '));
  meta = JSON.parse(lines[0].match(/%% pfc: (\{.*\}) %%$/)[1]);
  assert.equal(meta.completedAt, null, '取消完成清空 completedAt');
  assert.equal((await store.snapshot()).tasks[0].done, false);

  // 已勾选遗留任务占位修改标题：保持 done=true 且 completedAt 无中生有地被写成 null
  await store.updateTask(snap.tasks[2].pfcId, { title: '已勾选遗留任务-改名' });
  lines = files.files.get('PFC/Todo.md').split('\n');
  const legacyLine = lines.find((l) => l.includes('已勾选遗留任务-改名'));
  assert.ok(legacyLine.startsWith('- [x] '));
  meta = JSON.parse(legacyLine.match(/%% pfc: (\{.*\}) %%$/)[1]);
  assert.equal(meta.completedAt, null);

  // 幂等：重复完成不改变 completedAt、不产生额外写入
  const writesBefore = files.writes.length;
  await store.setDone('c2', true);
  assert.equal(files.writes.length, writesBefore, '已完成再 setDone(true) 不应重写文件');
});

test('一层子任务：缩进 + parent 元数据；父完成不联动子；删父级联并可按原位恢复', async () => {
  const files = new MemoryVaultFiles();
  const store = makeStore(files, {
    now: createFixedClock('2026-12-16T10:00:00.000Z', 0),
  });

  const { task: parent } = await store.addTask({ title: '父任务' });
  const { task: child1 } = await store.addTask(
    { title: '子任务1' },
    { placement: { at: 'child', parentId: parent.pfcId } },
  );
  const { task: child2 } = await store.addTask(
    { title: '子任务2', done: true },
    { placement: { at: 'child', parentId: parent.pfcId } },
  );

  await assert.rejects(
    () => store.addTask({ title: '孙任务' }, { placement: { at: 'child', parentId: child1.pfcId } }),
    TaskValidationError,
  );
  await assert.rejects(
    () => store.addTask({ title: '孤儿' }, { placement: { at: 'child', parentId: 'missing' } }),
    TaskNotFoundError,
  );

  let lines = files.files.get('PFC/Todo.md').split('\n').filter(Boolean);
  assert.equal(lines.length, 3);
  assert.ok(lines[0].startsWith('- [ ] 父任务 %% pfc: '));
  assert.ok(lines[1].startsWith('  - [ ] 子任务1 %% pfc: '));
  assert.ok(lines[2].startsWith('  - [x] 子任务2 %% pfc: '));
  const child1Meta = JSON.parse(lines[1].match(/%% pfc: (\{.*\}) %%$/)[1]);
  const child2Meta = JSON.parse(lines[2].match(/%% pfc: (\{.*\}) %%$/)[1]);
  assert.equal(child1Meta.parent, parent.pfcId);
  assert.equal(child2Meta.parent, parent.pfcId);
  assert.equal(child2Meta.completedAt, '2026-12-16T10:00:00.000Z');

  // 完成父任务不自动完成子任务
  await store.setDone(parent.pfcId, true);
  let snap = store.snapshot();
  assert.equal(snap.tasks.find((t) => t.pfcId === parent.pfcId).done, true);
  assert.equal(snap.tasks.find((t) => t.pfcId === child1.pfcId).done, false, '父完成不联动子');
  assert.equal(snap.tasks.find((t) => t.pfcId === child2.pfcId).done, true);
  assert.equal(snap.tasks.length, 3);

  // 删除父任务 -> 连同子任务一起删除
  const deleted = await store.deleteTask(parent.pfcId);
  assert.deepEqual(
    deleted.deleted.tasks.map((t) => t.title),
    ['父任务', '子任务1', '子任务2'],
  );
  assert.equal(deleted.snapshot.tasks.length, 0);
  assert.equal(files.files.get('PFC/Todo.md'), '');

  // 撤销恢复：元数据/层级/原顺序完整回来
  const restored = await store.restoreDeleted(deleted.deleted);
  assert.deepEqual(
    restored.tasks.map((t) => [t.title, t.done, t.parent === null ? null : 'child']),
    [
      ['父任务', true, null],
      ['子任务1', false, 'child'],
      ['子任务2', true, 'child'],
    ],
  );
  const reopened = await makeStore(new MemoryVaultFiles({ 'PFC/Todo.md': files.files.get('PFC/Todo.md') })).load();
  assert.deepEqual(
    reopened.tasks.map((t) => t.pfcId),
    [parent.pfcId, child1.pfcId, child2.pfcId],
  );
  assert.equal(reopened.tasks[1].parent, parent.pfcId);
  assert.equal(reopened.tasks[2].completedAt, '2026-12-16T10:00:00.000Z');

  // 删除中间子任务并在原位置恢复
  const delChild = await store.deleteTask(child2.pfcId);
  assert.equal(delChild.deleted.parentId, parent.pfcId);
  assert.equal(delChild.deleted.previousSiblingId, child1.pfcId);
  assert.equal(delChild.deleted.nextSiblingId, null);
  assert.deepEqual(store.snapshot().tasks.map((t) => t.pfcId), [parent.pfcId, child1.pfcId]);
  await store.restoreDeleted(delChild.deleted);
  assert.deepEqual(
    store.snapshot().tasks.map((t) => t.pfcId),
    [parent.pfcId, child1.pfcId, child2.pfcId],
  );
});

test('addTask 顶部/底部与 moveTask 写回文件顺序（父任务整块移动）', async () => {
  const files = new MemoryVaultFiles({ 'PFC/Todo.md': '# Todo\n\n备注\n' });
  const store = makeStore(files, { generateId: createSeqIds('id_') });

  const t1 = (await store.addTask({ title: '一' })).task;
  const t2 = (await store.addTask({ title: '二' })).task;
  const t3 = (await store.addTask({ title: '三' })).task;
  const t0 = (await store.addTask({ title: '零' }, { placement: { at: 'top' } })).task;
  const child = (
    await store.addTask({ title: '一的子' }, { placement: { at: 'child', parentId: t1.pfcId } })
  ).task;

  assert.deepEqual(store.snapshot().tasks.map((t) => t.pfcId), [
    t0.pfcId,
    t1.pfcId,
    child.pfcId,
    t2.pfcId,
    t3.pfcId,
  ]);

  // 顶部插入位于第一个任务之前，不改前言/备注
  let content = files.files.get('PFC/Todo.md');
  assert.ok(content.startsWith('# Todo\n\n备注\n- [ ] 零 '));

  // 一（带子）下移：与二交换整块
  const moved = await store.moveTask(t1.pfcId, 'down');
  assert.equal(moved.moved, true);
  assert.deepEqual(moved.snapshot.tasks.map((t) => t.pfcId), [
    t0.pfcId,
    t2.pfcId,
    t1.pfcId,
    child.pfcId,
    t3.pfcId,
  ]);
  content = files.files.get('PFC/Todo.md');
  const lines = content.split('\n');
  const idxTwo = lines.findIndex((l) => l.includes('二'));
  const idxOne = lines.findIndex((l) => l.includes('一') && !l.includes('一的子'));
  const idxChild = lines.findIndex((l) => l.includes('一的子'));
  const idxThree = lines.findIndex((l) => l.includes('三'));
  assert.ok(idxTwo < idxOne && idxOne < idxChild && idxChild < idxThree, '父任务与子任务相邻且顺序正确');
  assert.ok(lines[idxChild].startsWith('  - [ ] 一的子'));

  // 边界移动不写盘
  const writesBefore = files.writes.length;
  const boundary = await store.moveTask(t0.pfcId, 'up');
  assert.equal(boundary.moved, false);
  assert.equal(files.writes.length, writesBefore);

  // 子任务在兄弟间移动（当前只有 1 个子任务 -> false）
  assert.equal((await store.moveTask(child.pfcId, 'up')).moved, false);

  // 重新加载验证持久顺序
  const reopened = await makeStore(new MemoryVaultFiles({ 'PFC/Todo.md': files.files.get('PFC/Todo.md') })).load();
  assert.deepEqual(reopened.tasks.map((t) => t.pfcId), [
    t0.pfcId,
    t2.pfcId,
    t1.pfcId,
    child.pfcId,
    t3.pfcId,
  ]);
  assert.equal(reopened.tasks[3].parent, t1.pfcId);
});

test('子任务之间上/下移动写回顺序', async () => {
  const files = new MemoryVaultFiles();
  const store = makeStore(files, { generateId: createSeqIds('c_') });
  const p = (await store.addTask({ title: '父' })).task;
  const a = (await store.addTask({ title: 'A' }, { placement: { at: 'child', parentId: p.pfcId } })).task;
  const b = (await store.addTask({ title: 'B' }, { placement: { at: 'child', parentId: p.pfcId } })).task;
  const c = (await store.addTask({ title: 'C' }, { placement: { at: 'child', parentId: p.pfcId } })).task;
  const other = (await store.addTask({ title: '另一个顶层' })).task;

  const up = await store.moveTask(c.pfcId, 'up');
  assert.equal(up.moved, true);
  assert.deepEqual(up.snapshot.tasks.map((t) => t.pfcId), [p.pfcId, a.pfcId, c.pfcId, b.pfcId, other.pfcId]);
  assert.equal((await store.moveTask(a.pfcId, 'up')).moved, false, '第一个子任务不能上移到父任务前');
  assert.equal((await store.moveTask(a.pfcId, 'down')).moved, true);
  assert.deepEqual(store.snapshot().tasks.map((t) => t.pfcId), [p.pfcId, c.pfcId, a.pfcId, b.pfcId, other.pfcId]);

  const reloaded = await makeStore(new MemoryVaultFiles({ 'PFC/Todo.md': files.files.get('PFC/Todo.md') })).load();
  assert.deepEqual(reloaded.tasks.map((t) => t.title), ['父', 'C', 'A', 'B', '另一个顶层']);
  assert.ok(reloaded.tasks.slice(1, 4).every((t) => t.parent === p.pfcId));
});

test('冲突不静默覆盖：外部修改后旧快照写入被拒，reload 后可继续', async () => {
  const files = new MemoryVaultFiles({ 'PFC/Todo.md': '- [ ] 初始任务\n' });
  const storeA = makeStore(files, { generateId: createSeqIds('a_') });
  const storeB = makeStore(files, { generateId: createSeqIds('b_') });
  await storeA.load();
  await storeB.load();

  await storeA.addTask({ title: 'A新增任务' });
  const diskAfterA = files.files.get('PFC/Todo.md');
  assert.ok(diskAfterA.includes('A新增任务'));

  await assert.rejects(
    () => storeB.addTask({ title: 'B要写入' }),
    (err) => {
      assert.ok(err instanceof TaskConflictError);
      assert.equal(err.path, 'PFC/Todo.md');
      assert.equal(err.diskRaw, diskAfterA);
      return true;
    },
  );
  assert.equal(files.files.get('PFC/Todo.md'), diskAfterA, '冲突时磁盘不得被覆盖');
  assert.equal(storeB.snapshot().tasks.some((t) => t.title === 'B要写入'), false, '失败不污染内存状态');
  assert.equal(await storeB.hasExternalChange(), true);

  await storeB.reload();
  assert.equal(await storeB.hasExternalChange(), false);
  assert.ok(storeB.snapshot().tasks.some((t) => t.title === 'A新增任务'));

  const legacyId = storeB.snapshot().tasks[0].pfcId;
  await storeB.updateTask(legacyId, { title: 'B改的标题' });
  const finalRaw = files.files.get('PFC/Todo.md');
  assert.ok(finalRaw.includes('B改的标题'));
  assert.ok(finalRaw.includes('A新增任务'));
  await assert.rejects(() => storeA.updateTask(legacyId, { title: 'A再改' }), TaskConflictError);
});

test('写入失败/回读不一致：抛 TaskWriteError，回滚磁盘与内存，已有内容不丢', async () => {
  const initial = '- [ ] 原有任务\n';
  const files = new MemoryVaultFiles({ 'PFC/Todo.md': initial });
  const store = makeStore(files, { generateId: createSeqIds('w_') });
  const before = await store.load();
  assert.equal(before.tasks.length, 1);

  // 写入直接抛错
  files.failNextWrite = new Error('disk full');
  await assert.rejects(
    () => store.addTask({ title: '失败的新增' }),
    (err) => err instanceof TaskWriteError,
  );
  assert.equal(files.files.get('PFC/Todo.md'), initial, '写失败不改磁盘');
  assert.deepEqual(store.snapshot().tasks, before.tasks, '写失败不改内存');
  assert.equal(files.writes.length, 0);

  // 之后可正常重试
  const ok = await store.addTask({ title: '重试成功' });
  assert.equal(ok.snapshot.tasks.length, 2);
  assert.ok(files.files.get('PFC/Todo.md').includes('重试成功'));

  // 回读不一致（适配器异常截断）：应回滚到上次已提交内容
  const committed = files.files.get('PFC/Todo.md');
  const target = ok.task.pfcId;
  files.corruptNextWrite = true;
  await assert.rejects(
    () => store.updateTask(target, { title: '截断修改' }),
    (err) => err instanceof TaskWriteError,
  );
  assert.equal(files.files.get('PFC/Todo.md'), committed, '回读不一致时尽力回滚磁盘');
  assert.equal(store.snapshot().tasks.find((t) => t.pfcId === target).title, '重试成功', '内存保持上次成功状态');
  assert.equal(await store.hasExternalChange(), false);
  const afterReload = await store.reload();
  assert.equal(afterReload.tasks.find((t) => t.pfcId === target).title, '重试成功');
});

test('外部改动可重载（磁盘新增/改标题/删除文件）', async () => {
  const files = new MemoryVaultFiles({ 'PFC/Todo.md': '- [ ] 原任务\n' });
  const store = makeStore(files, { generateId: createSeqIds('r_') });
  await store.load();

  files.files.set('PFC/Todo.md', '- [ ] 原任务（外部改名）\n- [ ] 外部新增\n');
  assert.equal(await store.hasExternalChange(), true);
  const reloaded = await store.reload();
  assert.deepEqual(reloaded.tasks.map((t) => t.title), ['原任务（外部改名）', '外部新增']);
  assert.equal(await store.hasExternalChange(), false);

  // 外部删文件 -> reload 得到空文档
  files.files.delete('PFC/Todo.md');
  assert.equal(await store.hasExternalChange(), true);
  const empty = await store.reload();
  assert.deepEqual(empty.tasks, []);
});

test('路径可设：自定义嵌套路径自动建目录；反斜杠规范化', async () => {
  const files = new MemoryVaultFiles();
  const store = makeStore(files, { path: '自定义\\子目录\\Tasks.md', generateId: createSeqIds('p_') });
  assert.equal(store.path, '自定义/子目录/Tasks.md');
  await store.addTask({ title: '任务' });
  assert.deepEqual(files.dirCalls, ['自定义/子目录']);
  assert.ok(files.files.has('自定义/子目录/Tasks.md'));
  assert.ok(!files.files.has('PFC/Todo.md'));

  assert.throws(() => makeStore(files, { path: '   ' }), TaskValidationError);
});

test('CRLF 与无尾换行保留；不改写文件原有换行风格', async () => {
  const crlf = '---\r\nx: 1\r\n---\r\n\r\n- [ ] CRLF任务\r\n';
  const files = new MemoryVaultFiles({ 'PFC/Todo.md': crlf });
  const store = makeStore(files, { generateId: createSeqIds('crlf_') });
  const snap = await store.load();
  assert.equal(snap.tasks.length, 1);
  assert.equal(snap.tasks[0].scheduled, null);
  await store.updateTask(snap.tasks[0].pfcId, { title: 'CRLF任务-改' });
  const out = files.files.get('PFC/Todo.md');
  assert.ok(out.includes('\r\n---\r\n'), 'frontmatter 分隔符保持 CRLF');
  assert.equal(/(^|[^\r])\n/.test(out), false, '不应混入 LF 换行');
  assert.ok(out.endsWith('\r\n'));

  const noTrailing = '- [ ] 无尾换行任务';
  const files2 = new MemoryVaultFiles({ 'PFC/Todo.md': noTrailing });
  const store2 = makeStore(files2, { generateId: createSeqIds('nt_') });
  await store2.load();
  await store2.addTask({ title: '追加' });
  assert.equal(files2.files.get('PFC/Todo.md').endsWith(' %%'), true, '保留原文件无尾换行风格');
  const reopened = await makeStore(new MemoryVaultFiles({ 'PFC/Todo.md': files2.files.get('PFC/Todo.md') })).load();
  assert.deepEqual(reopened.tasks.map((t) => t.title), ['无尾换行任务', '追加']);
});

test('坏元数据与重复 ID：不丢内容；未修改行原样保留；修改时生成唯一 ID', async () => {
  const raw = [
    '- [ ] 坏元数据任务 %% pfc: {broken json} %%',
    '- [ ] 重复A ' + metaLine({ pfc_id: 'dup' }),
    '- [ ] 重复B ' + metaLine({ pfc_id: 'dup' }),
    '',
  ].join('\n');
  const files = new MemoryVaultFiles({ 'PFC/Todo.md': raw });
  const store = makeStore(files, { generateId: createSeqIds('fix_') });
  const snap = await store.load();
  assert.equal(snap.tasks.length, 3, '坏元数据/重复 ID 行仍识别为任务，不丢内容');
  assert.equal(snap.tasks[0].title, '坏元数据任务');
  assert.equal(snap.tasks[1].pfcId, 'dup');
  assert.notEqual(snap.tasks[0].pfcId, 'dup');
  assert.notEqual(snap.tasks[2].pfcId, 'dup');
  const ids = new Set(snap.tasks.map((t) => t.pfcId));
  assert.equal(ids.size, 3, '内存中 ID 唯一');

  await store.updateTask(snap.tasks[0].pfcId, { title: '坏元数据任务-修复' });
  await store.updateTask(snap.tasks[2].pfcId, { title: '重复B-修复' });
  const lines = files.files.get('PFC/Todo.md').split('\n');
  assert.ok(lines[0].includes('坏元数据任务-修复') && lines[0].includes('"pfc_id":"fix_1"'));
  assert.equal(lines[1], '- [ ] 重复A ' + metaLine({ pfc_id: 'dup' }), '未修改的重复A原样保留');
  assert.ok(lines[2].includes('"pfc_id":"fix_2"'));

  const reloaded = await makeStore(new MemoryVaultFiles({ 'PFC/Todo.md': files.files.get('PFC/Todo.md') })).load();
  assert.equal(new Set(reloaded.tasks.map((t) => t.pfcId)).size, 3);
  assert.deepEqual(reloaded.tasks.map((t) => t.title), ['坏元数据任务-修复', '重复A', '重复B-修复']);
});

test('注释风格/其他复选框标记兼容：* [ ] 与 [X]、空文件、仅空白', async () => {
  const files = new MemoryVaultFiles({ 'PFC/Todo.md': '' });
  const store = makeStore(files, { generateId: createSeqIds('e_') });
  const empty = await store.load();
  assert.deepEqual(empty.tasks, []);

  const raw = '* [ ] 星号任务\n- [X] 大写完成任务\n+ [ ] 加号任务\n';
  const parsed = parseTaskDocument(raw, { generateId: createSeqIds('m_'), nowIso: T0 });
  const tasks = documentTasks(parsed);
  assert.deepEqual(tasks.map((t) => [t.title, t.done]), [
    ['星号任务', false],
    ['大写完成任务', true],
    ['加号任务', false],
  ]);
  // 未修改时序列化原样返回
  assert.equal(serializeTaskDocument(parsed), raw);
});

test('在一层子任务相关操作中给遗留父任务补写 pfc_id 与元数据', async () => {
  const raw = '# Todo\n\n- [ ] 遗留父任务\n- [ ] 其他任务\n';
  const files = new MemoryVaultFiles({ 'PFC/Todo.md': raw });
  const store = makeStore(files, { generateId: createSeqIds('lp_') });
  const loaded = await store.load();
  const legacyParent = loaded.tasks[0];
  assert.equal(legacyParent.pfcId, 'lp_1');

  const { task: child } = await store.addTask(
    { title: '新增子任务' },
    { placement: { at: 'child', parentId: legacyParent.pfcId } },
  );
  assert.equal(child.parent, legacyParent.pfcId);
  const lines = files.files.get('PFC/Todo.md').split('\n');
  const parentLine = lines.find((l) => l.includes('遗留父任务') && !l.includes('新增子任务'));
  assert.ok(parentLine.startsWith('- [ ] 遗留父任务 %% pfc: '), '遗留父任务被改动时补写元数据');
  assert.ok(parentLine.includes('"pfc_id":"lp_1"'));
  assert.equal(lines[4], '- [ ] 其他任务', '无关遗留任务保持原样');
  assert.ok(lines[3].startsWith('  - [ ] 新增子任务 %% pfc: '), '子任务紧跟在父任务之后');

  const reopened = await makeStore(new MemoryVaultFiles({ 'PFC/Todo.md': files.files.get('PFC/Todo.md') })).load();
  assert.deepEqual(reopened.tasks.map((t) => [t.title, t.parent]), [
    ['遗留父任务', null],
    ['新增子任务', 'lp_1'],
    ['其他任务', null],
  ]);
  assert.equal(reopened.tasks[1].pfcId, child.pfcId);
});

test('回归：240 条任务（含子任务/遗留/非任务区块）批量操作后不丢内容且结构正确', async () => {
  const lines = ['---', 'title: pfc-regression', '---', '', '# 任务清单', ''];
  const expectedTitles = new Set();
  for (let i = 1; i <= 200; i += 1) {
    const title = `批量任务-${String(i).padStart(3, '0')}`;
    expectedTitles.add(title);
    if (i % 5 === 0) {
      // 遗留无元数据任务（部分带 emoji 日期与标签）
      lines.push(`- [ ] ${title}${i % 10 === 0 ? ' ⏳ 2026-12-20 #批量' : ''}`);
    } else {
      const done = i % 7 === 0;
      const meta = {
        pfc_id: `bulk_${i}`,
        project: i % 2 === 0 ? '工作' : null,
        priority: i % 3 === 0 ? 'high' : null,
        scheduled: i % 4 === 0 ? '2026-12-16' : null,
        due: i % 6 === 0 ? '2026-12-19' : null,
        tags: i % 8 === 0 ? ['批量'] : [],
        created: '2026-12-01T00:00:00.000Z',
        completedAt: done ? '2026-12-15T12:00:00.000Z' : null,
        parent: null,
      };
      lines.push(
        `- [${done ? 'x' : ' '}] ${title}` +
          (meta.tags.length ? ' #批量' : '') +
          (meta.scheduled ? ' ⏳ 2026-12-16' : '') +
          (meta.due ? ' 📅 2026-12-19' : '') +
          ` %% pfc: ${JSON.stringify(meta)} %%`,
      );
    }
    if (i % 4 === 1 && i <= 160) {
      const childTitle = `批量子任务-${String(i).padStart(3, '0')}`;
      expectedTitles.add(childTitle);
      lines.push(`  - [ ] ${childTitle}`);
    }
    if (i % 40 === 0) {
      lines.push('', `用户手写备注 ${i}`, '```', '- [ ] 代码围栏内不是任务', '```', '');
    }
  }
  const raw = lines.join('\n') + '\n';
  const preservedNonTask = lines.filter((l) => !/^\s*[-*+] \[[ xX]\]/.test(l));

  const files = new MemoryVaultFiles({ 'PFC/Todo.md': raw });
  const store = makeStore(files, {
    now: createFixedClock('2026-12-16T12:00:00.000Z', 10),
    generateId: createSeqIds('reg_'),
  });
  const loaded = await store.load();
  // 200 顶层 + 40 子任务
  assert.equal(loaded.tasks.length, 240);
  for (const title of expectedTitles) {
    assert.ok(loaded.tasks.some((t) => t.title === title), `缺失任务：${title}`);
  }
  const startedAt = Date.now();

  // 完成 10 个顶层任务
  const topLevel = loaded.tasks.filter((t) => t.parent === null);
  for (let i = 0; i < 10; i += 1) {
    await store.setDone(topLevel[i].pfcId, true);
  }
  // 修改 10 个任务（日期/优先级/标签）
  for (let i = 10; i < 20; i += 1) {
    await store.updateTask(topLevel[i].pfcId, {
      priority: i % 2 === 0 ? 'medium' : 'low',
      scheduled: '2026-12-18',
      tags: ['批量改'],
    });
  }
  // 新增 12 个任务：6 顶层（顶/底）+ 6 子任务
  const createdTopIds = [];
  for (let i = 0; i < 6; i += 1) {
    const res = await store.addTask(
      { title: `新增顶层-${i}` },
      { placement: i % 2 === 0 ? { at: 'bottom' } : { at: 'top' } },
    );
    createdTopIds.push(res.task.pfcId);
  }
  const childHosts = store.snapshot().tasks.filter((t) => t.parent === null).slice(0, 6);
  for (let i = 0; i < 6; i += 1) {
    await store.addTask(
      { title: `新增子任务-${i}` },
      { placement: { at: 'child', parentId: childHosts[i].pfcId } },
    );
  }
  // 移动：把新增顶层任务分别上下移动
  await store.moveTask(createdTopIds[0], 'up');
  await store.moveTask(createdTopIds[1], 'down');
  // 删除 3 个带子任务的顶层任务并恢复其中 2 个
  const withChildren = store
    .snapshot()
    .tasks.filter((t) => t.parent === null && store.snapshot().tasks.some((c) => c.parent === t.pfcId));
  const del1 = await store.deleteTask(withChildren[0].pfcId);
  const del2 = await store.deleteTask(withChildren[1].pfcId);
  const del3 = await store.deleteTask(withChildren[2].pfcId);
  await store.restoreDeleted(del1.deleted);
  await store.restoreDeleted(del3.deleted);
  const elapsed = Date.now() - startedAt;
  assert.ok(elapsed < 5000, `批量操作耗时应远小于 5s，实际 ${elapsed}ms`);

  // 重新加载新 store，验证结构、内容与保留区
  const finalRaw = files.files.get('PFC/Todo.md');
  const reopened = await makeStore(new MemoryVaultFiles({ 'PFC/Todo.md': finalRaw })).load();
  const tasks = reopened.tasks;
  // 复核数量：240 原始 + 12 新增 = 252；del1/del3（各父+1子）已恢复，del2（父+1子）未恢复 → 250
  assert.equal(tasks.length, 250);

  const ids = new Set(tasks.map((t) => t.pfcId));
  assert.equal(ids.size, tasks.length, 'ID 唯一');
  const byId = new Map(tasks.map((t) => [t.pfcId, t]));
  for (const t of tasks) {
    assert.ok(t.title && t.title.trim().length > 0, '标题非空');
    if (t.parent !== null) {
      const p = byId.get(t.parent);
      assert.ok(p, `子任务 ${t.title} 父任务存在`);
      assert.equal(p.parent, null, '仅一层子任务');
    }
    if (!t.done) assert.equal(t.completedAt, null, '未完成任务 completedAt 为空');
    else assert.notEqual(t.completedAt, null, '已完成任务有 completedAt');
  }
  // 原始标题（除被删除的 del2 两条）全部保留
  const finalTitles = new Set(tasks.map((t) => t.title));
  for (const title of expectedTitles) {
    const belongsToDeleted =
      title.startsWith('批量任务-') && del2.deleted.tasks.some((t) => t.title === title);
    if (!belongsToDeleted) {
      assert.ok(finalTitles.has(title), `批量操作后丢失任务：${title}`);
    }
  }
  // 删除未恢复块的标题确实消失
  for (const removed of del2.deleted.tasks) {
    assert.equal(finalTitles.has(removed.title), false);
  }
  // 非任务行（含 frontmatter/用户手写备注/代码围栏内容）全部保留
  const finalLines = finalRaw.split('\n');
  for (const keep of preservedNonTask) {
    assert.ok(finalLines.includes(keep), `非任务行被破坏：${JSON.stringify(keep)}`);
  }
  // 被修改过的遗留任务（setDone/updateTask）已按规范补写元数据（至少含 5/10/15/20 中被保留者）
  const rewrittenLegacy = finalLines.filter((l) => /^\s*- \[[ x]\] 批量任务-.*%% pfc: /.test(l));
  assert.ok(rewrittenLegacy.length >= 3, `被修改的遗留任务应已补写元数据，实际 ${rewrittenLegacy.length} 条`);
});
