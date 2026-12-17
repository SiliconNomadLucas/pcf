import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadTsModule } from './helpers/load-ts.mjs';

const domain = loadTsModule('src/domain/index.ts');
const {
  TaskNotFoundError,
  TaskValidationError,
  createTask,
  applyDone,
  applyTaskPatch,
  insertTask,
  moveTask,
  deleteTaskSubtree,
  assertValidHierarchy,
  findTask,
  getChildren,
  isValidDateString,
  normalizeTags,
  taskIds,
  cloneTask,
} = domain;

const NOW = '2026-12-16T08:00:00.000Z';
const id = (s) => `id_${s}`;

function make(suffix, overrides = {}) {
  return createTask(
    { title: `任务${suffix}`, ...overrides },
    { nowIso: NOW, id: id(suffix), parent: overrides.parent ?? null },
  );
}

test('createTask：默认值与完整字段；标题/日期/优先级/标签校验', () => {
  const t = createTask({ title: '  写周报  ' }, { nowIso: NOW, id: id('1') });
  assert.deepEqual(t, {
    pfcId: 'id_1',
    title: '写周报',
    project: null,
    priority: null,
    scheduled: null,
    due: null,
    tags: [],
    created: NOW,
    completedAt: null,
    parent: null,
    done: false,
  });

  const full = createTask(
    {
      title: '发布版本',
      project: ' 工作 ',
      priority: 'high',
      scheduled: '2026-12-16',
      due: '2026-12-18',
      tags: ['#发布', '工作', '发布', '  '],
      done: true,
    },
    { nowIso: NOW, id: id('2'), parent: null },
  );
  assert.equal(full.project, '工作');
  assert.equal(full.priority, 'high');
  assert.equal(full.scheduled, '2026-12-16');
  assert.equal(full.due, '2026-12-18');
  assert.deepEqual(full.tags, ['发布', '工作']);
  assert.equal(full.done, true);
  assert.equal(full.completedAt, NOW);

  assert.throws(() => createTask({ title: '   ' }, { nowIso: NOW, id: 'x' }), TaskValidationError);
  assert.throws(
    () => createTask({ title: 'a', scheduled: '2026-02-30' }, { nowIso: NOW, id: 'x' }),
    /scheduled/,
  );
  assert.throws(
    () => createTask({ title: 'a', due: '2026-1-1' }, { nowIso: NOW, id: 'x' }),
    /due/,
  );
  assert.throws(
    () => createTask({ title: 'a', priority: 'urgent' }, { nowIso: NOW, id: 'x' }),
    /优先级/,
  );
  assert.throws(
    () => createTask({ title: 'a', tags: ['hello world'] }, { nowIso: NOW, id: 'x' }),
    /标签/,
  );

  assert.equal(isValidDateString('2024-02-29'), true, '闰年 2-29 合法');
  assert.equal(isValidDateString('2026-02-29'), false);
  assert.equal(isValidDateString('2026-13-01'), false);
  assert.equal(isValidDateString('2026-12-32'), false);
  assert.deepEqual(normalizeTags(['#a', 'b', 'a']), ['a', 'b']);
});

test('applyDone：完成写 completedAt、取消清空、重复完成保留原时间、不修改入参', () => {
  const task = make('d');
  const done1 = applyDone(task, true, '2026-12-16T09:00:00.000Z');
  assert.equal(done1.done, true);
  assert.equal(done1.completedAt, '2026-12-16T09:00:00.000Z');
  assert.equal(task.done, false, '不得修改入参');
  assert.equal(task.completedAt, null);

  const again = applyDone(done1, true, '2026-12-16T10:00:00.000Z');
  assert.equal(again.completedAt, '2026-12-16T09:00:00.000Z', '已完成再次完成保留原 completedAt');

  const undone = applyDone(done1, false, '2026-12-16T11:00:00.000Z');
  assert.equal(undone.done, false);
  assert.equal(undone.completedAt, null, '取消完成必须清空 completedAt');

  const redone = applyDone(undone, true, '2026-12-16T12:00:00.000Z');
  assert.equal(redone.completedAt, '2026-12-16T12:00:00.000Z');
});

test('applyTaskPatch：字段更新、校验与不可变字段保护', () => {
  const task = make('p', { priority: 'low', due: '2026-12-20' });
  const patched = applyTaskPatch(task, {
    title: ' 新标题 ',
    project: '生活',
    priority: 'medium',
    scheduled: '2026-12-17',
    due: null,
    tags: ['#家', '采购'],
  });
  assert.equal(patched.title, '新标题');
  assert.equal(patched.project, '生活');
  assert.equal(patched.priority, 'medium');
  assert.equal(patched.scheduled, '2026-12-17');
  assert.equal(patched.due, null);
  assert.deepEqual(patched.tags, ['家', '采购']);
  assert.equal(patched.pfcId, task.pfcId);
  assert.equal(patched.created, task.created);
  assert.equal(patched.done, task.done);
  assert.equal(patched.completedAt, task.completedAt);
  assert.equal(task.title, '任务p', '入参不变');

  assert.throws(() => applyTaskPatch(task, { title: '  ' }), TaskValidationError);
  assert.throws(() => applyTaskPatch(task, { due: 'bad' }), TaskValidationError);
  assert.throws(() => applyTaskPatch(task, { priority: 'p0' }), TaskValidationError);
});

test('insertTask：顶部/底部/一层子任务；子任务下禁止再加子任务', () => {
  const a = make('a');
  const b = make('b');
  const base = [a, b];

  const top = insertTask(base, make('top'), { at: 'top' });
  assert.deepEqual(taskIds(top), ['id_top', 'id_a', 'id_b']);
  const bottom = insertTask(base, make('bottom'), { at: 'bottom' });
  assert.deepEqual(taskIds(bottom), ['id_a', 'id_b', 'id_bottom']);
  assert.deepEqual(taskIds(base), ['id_a', 'id_b'], '入参不变');

  const child = createTask({ title: '子任务' }, { nowIso: NOW, id: id('a1'), parent: id('a') });
  const withChild = insertTask(base, child, { at: 'child', parentId: id('a') });
  assert.deepEqual(taskIds(withChild), ['id_a', 'id_a1', 'id_b']);
  assert.equal(findTask(withChild, id('a1')).parent, id('a'));
  assert.deepEqual(getChildren(withChild, id('a')).map((t) => t.pfcId), ['id_a1']);

  // 再加第二个子任务：排在现有子任务之后
  const child2 = createTask({ title: '子任务2' }, { nowIso: NOW, id: id('a2'), parent: id('a') });
  const withTwo = insertTask(withChild, child2, { at: 'child', parentId: id('a') });
  assert.deepEqual(taskIds(withTwo), ['id_a', 'id_a1', 'id_a2', 'id_b']);

  const grandChild = createTask({ title: '孙任务' }, { nowIso: NOW, id: id('a1x'), parent: id('a1') });
  assert.throws(
    () => insertTask(withChild, grandChild, { at: 'child', parentId: id('a1') }),
    /仅支持一层/,
  );
  const orphan = createTask({ title: '孤儿' }, { nowIso: NOW, id: id('o'), parent: 'missing' });
  assert.throws(() => insertTask(withChild, orphan, { at: 'child', parentId: 'missing' }), TaskNotFoundError);
});

test('moveTask：顶层任务整块移动；子任务仅在同父兄弟间移动；边界返回 null', () => {
  const a = make('a');
  const a1 = createTask({ title: 'a1' }, { nowIso: NOW, id: id('a1'), parent: id('a') });
  const a2 = createTask({ title: 'a2' }, { nowIso: NOW, id: id('a2'), parent: id('a') });
  const b = make('b');
  const c = make('c');
  const tasks = [a, a1, a2, b, c];

  assert.equal(moveTask(tasks, id('a'), 'up'), null, '顶层已在最前');
  assert.equal(moveTask(tasks, id('c'), 'down'), null);

  const downA = moveTask(tasks, id('a'), 'down');
  assert.deepEqual(taskIds(downA), ['id_b', 'id_a', 'id_a1', 'id_a2', 'id_c'], '移动父任务连同子任务整块');
  assert.equal(findTask(downA, id('a1')).parent, id('a'), '子任务 parent 关系保留');

  const downTwice = moveTask(downA, id('a'), 'down');
  assert.deepEqual(taskIds(downTwice), ['id_b', 'id_c', 'id_a', 'id_a1', 'id_a2']);

  const upB = moveTask(downTwice, id('b'), 'down');
  assert.deepEqual(taskIds(upB), ['id_c', 'id_b', 'id_a', 'id_a1', 'id_a2']);

  // 子任务交换
  const swapChildUp = moveTask(tasks, id('a2'), 'up');
  assert.deepEqual(taskIds(swapChildUp), ['id_a', 'id_a2', 'id_a1', 'id_b', 'id_c']);
  assert.equal(moveTask(tasks, id('a1'), 'up'), null, '第一个子任务不能再上移');
  const swapChildDown = moveTask(tasks, id('a1'), 'down');
  assert.deepEqual(taskIds(swapChildDown), ['id_a', 'id_a2', 'id_a1', 'id_b', 'id_c']);
  assert.equal(moveTask(tasks, id('a2'), 'down'), null, '最后一个子任务不能再下移');
  assert.deepEqual(taskIds(tasks), ['id_a', 'id_a1', 'id_a2', 'id_b', 'id_c'], '入参不变');
  assert.throws(() => moveTask(tasks, 'missing', 'up'), TaskNotFoundError);
});

test('deleteTaskSubtree：删父级联删子；删子不影响父；返回原顺序', () => {
  const a = make('a');
  const a1 = createTask({ title: 'a1' }, { nowIso: NOW, id: id('a1'), parent: id('a') });
  const a2 = createTask({ title: 'a2' }, { nowIso: NOW, id: id('a2'), parent: id('a') });
  const b = make('b');
  const tasks = [a, a1, a2, b];

  const delParent = deleteTaskSubtree(tasks, id('a'));
  assert.deepEqual(taskIds(delParent.tasks), ['id_b']);
  assert.deepEqual(taskIds(delParent.removed), ['id_a', 'id_a1', 'id_a2']);
  assert.equal(delParent.removed[1].parent, id('a'));

  const delChild = deleteTaskSubtree(tasks, id('a1'));
  assert.deepEqual(taskIds(delChild.tasks), ['id_a', 'id_a2', 'id_b']);
  assert.deepEqual(taskIds(delChild.removed), ['id_a1']);

  assert.throws(() => deleteTaskSubtree(tasks, 'missing'), TaskNotFoundError);
  assert.deepEqual(taskIds(tasks), ['id_a', 'id_a1', 'id_a2', 'id_b']);
});

test('assertValidHierarchy：唯一 ID、父存在、仅一层、无自引用', () => {
  const a = make('a');
  const a1 = createTask({ title: 'a1' }, { nowIso: NOW, id: id('a1'), parent: id('a') });
  assert.doesNotThrow(() => assertValidHierarchy([a, a1]));

  const dup = cloneTask(a);
  assert.throws(() => assertValidHierarchy([a, dup]), /重复/);

  const orphan = make('o', { parent: 'nope' });
  assert.throws(() => assertValidHierarchy([a, orphan]), /父任务不存在/);

  const grand = make('g', { parent: id('a1') });
  assert.throws(() => assertValidHierarchy([a, a1, grand]), /仅支持一层/);

  const self = make('s', { parent: id('s') });
  assert.throws(() => assertValidHierarchy([self]), /不能把自己作为父任务/);
});
