import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadTsModule } from './helpers/load-ts.mjs';

const views = loadTsModule('src/domain/index.ts');
const {
  createTask,
  getTodayDate,
  addDays,
  parseQuickAdd,
  buildSpView,
  collectProjects,
  collectTags,
  localDateOfIso,
  parseDayBoundary,
} = views;

const TODAY = '2026-12-16';
let seq = 0;
function mk(overrides = {}) {
  seq += 1;
  const task = createTask(
    {
      title: overrides.title ?? `任务${seq}`,
      project: overrides.project ?? null,
      priority: overrides.priority ?? null,
      scheduled: overrides.scheduled ?? null,
      due: overrides.due ?? null,
      tags: overrides.tags ?? [],
      done: overrides.done ?? false,
    },
    {
      nowIso: overrides.created ?? '2026-12-16T08:00:00.000Z',
      id: overrides.id ?? `id_${seq}`,
      parent: overrides.parent ?? null,
    },
  );
  if (overrides.completedAt !== undefined) task.completedAt = overrides.completedAt;
  return task;
}

function titles(group) {
  return group ? group.tasks.map((t) => t.title) : null;
}

test('日界线与日期工具：默认 04:00；凌晨 4 点前算前一天', () => {
  const before = new Date(2026, 11, 16, 3, 30, 0);
  assert.equal(getTodayDate(before, '04:00'), '2026-12-15');
  assert.equal(getTodayDate(before, '03:00'), '2026-12-16');
  const at = new Date(2026, 11, 16, 4, 0, 0);
  assert.equal(getTodayDate(at, '04:00'), '2026-12-16');
  const late = new Date(2026, 11, 16, 23, 59, 0);
  assert.equal(getTodayDate(late, '04:00'), '2026-12-16');
  assert.deepEqual(parseDayBoundary('bad'), { hours: 4, minutes: 0 });
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(addDays('2024-02-28', 1), '2024-02-29');
  assert.equal(localDateOfIso('2026-12-15T16:30:00.000Z') !== null, true);
});

test('parseQuickAdd：#标签 / @today / @tomorrow / @YYYY-MM-DD / !YYYY-MM-DD', () => {
  assert.deepEqual(parseQuickAdd('买菜 #生活 #采购', TODAY), {
    title: '买菜',
    tags: ['生活', '采购'],
    scheduled: null,
    due: null,
  });
  assert.deepEqual(parseQuickAdd('写周报 @today', TODAY), {
    title: '写周报',
    tags: [],
    scheduled: '2026-12-16',
    due: null,
  });
  assert.deepEqual(parseQuickAdd('交房租 @tomorrow !2026-12-20 #家', TODAY), {
    title: '交房租',
    tags: ['家'],
    scheduled: '2026-12-17',
    due: '2026-12-20',
  });
  assert.deepEqual(parseQuickAdd('预约 @2026-12-25 !2026-12-24', TODAY), {
    title: '预约',
    tags: [],
    scheduled: '2026-12-25',
    due: '2026-12-24',
  });
  // 无 @ 的日期按截止
  assert.deepEqual(parseQuickAdd('做体检 !2026-12-30', TODAY), {
    title: '做体检',
    tags: [],
    scheduled: null,
    due: '2026-12-30',
  });
  // 非法日期保留在标题
  assert.deepEqual(parseQuickAdd('坏日期 @2026-02-30 !bad #', TODAY), {
    title: '坏日期 @2026-02-30 !bad #',
    tags: [],
    scheduled: null,
    due: null,
  });
  assert.equal(parseQuickAdd('   #只有标签  ', TODAY).title, '');
  assert.deepEqual(parseQuickAdd('多空格    标题', TODAY).title, '多空格 标题');
});

test('Today 分组：今日 / 逾期 / 截止今天自动进入 Today；无日期不进今天；Done 只含今天完成', () => {
  const dueToday = mk({ title: '截止今天', due: TODAY });
  const schedToday = mk({ title: '计划今天', scheduled: TODAY });
  const overdueBySched = mk({ title: '昨天计划', scheduled: '2026-12-15' });
  const overdueByDue = mk({ title: '昨天截止', due: '2026-12-15' });
  const schedYesterdayDueToday = mk({ title: '昨计划今截止', scheduled: '2026-12-15', due: TODAY });
  const undated = mk({ title: '无日期' });
  const future = mk({ title: '未来计划', scheduled: '2026-12-20' });
  const doneToday = mk({ title: '今天完成', done: true, completedAt: '2026-12-16T09:00:00.000Z' });
  const doneYesterday = mk({ title: '昨天完成', done: true, completedAt: '2026-12-15T09:00:00.000Z' });
  const tasks = [
    dueToday,
    schedToday,
    overdueBySched,
    overdueByDue,
    schedYesterdayDueToday,
    undated,
    future,
    doneToday,
    doneYesterday,
  ];

  const view = buildSpView(tasks, { scope: 'today', project: null, tag: null }, TODAY);
  const prev = view.groups.find((g) => g.id === 'from-previous');
  const today = view.groups.find((g) => g.id === 'today');
  const done = view.groups.find((g) => g.id === 'done');

  assert.deepEqual(view.groups.map((g) => g.id), ['today', 'from-previous', 'done'], 'SP 今天视图顺序：今天主列表 → 往期未完成 → 已完成');
  assert.equal(prev.title, '往期未完成');
  assert.equal(today.title, '今天');
  assert.equal(done.title, '已完成');
  assert.deepEqual(titles(today), ['截止今天', '计划今天', '昨计划今截止'], '截止今天自动进入 Today，优先于逾期');
  assert.deepEqual(titles(prev), ['昨天计划', '昨天截止']);
  assert.deepEqual(titles(done), ['今天完成']);
  assert.equal(view.activeCount, 5);
  assert.equal(view.doneCount, 1);
  assert.equal(view.groups.at(-1).id, 'done', 'Done 组永远在底部');
  assert.equal(view.groups.at(-1).kind, 'done');
  // 无日期/未来/昨天完成 不在 Today 范围
  const allNames = view.groups.flatMap((g) => g.tasks.map((t) => t.title));
  assert.equal(allNames.includes('无日期'), false);
  assert.equal(allNames.includes('未来计划'), false);
  assert.equal(allNames.includes('昨天完成'), false);
});

test('Today：无任务为空；仅逾期时只有 From previous days；Done 默认折叠属性体现在 kind', () => {
  const empty = buildSpView([], { scope: 'today', project: null, tag: null }, TODAY);
  assert.deepEqual(empty.groups, []);
  assert.equal(empty.activeCount, 0);

  const onlyPrev = buildSpView(
    [mk({ title: '逾期', scheduled: '2026-12-10' })],
    { scope: 'today', project: null, tag: null },
    TODAY,
  );
  assert.deepEqual(onlyPrev.groups.map((g) => g.id), ['from-previous']);
});

test('收件箱 / 项目 / 标签筛选 / 全部：各自底部带 Done 组', () => {
  const inboxOpen = mk({ title: '收件箱待办' });
  const work1 = mk({ title: '工作A', project: '工作', tags: ['a'] });
  const work2 = mk({ title: '工作B', project: '工作', tags: ['a', 'b'] });
  const home = mk({ title: '家里', project: '家', tags: ['生活'] });
  const doneInbox = mk({ title: '已完成收件箱', done: true, completedAt: '2026-12-10T10:00:00.000Z' });
  const doneWork = mk({ title: '已完成工作', project: '工作', done: true, completedAt: '2026-12-10T10:00:00.000Z' });
  const tasks = [inboxOpen, work1, work2, home, doneInbox, doneWork];

  assert.deepEqual(collectProjects(tasks), ['家', '工作']);
  assert.deepEqual(collectTags(tasks), ['a', 'b', '生活']);

  const inbox = buildSpView(tasks, { scope: 'inbox', project: null, tag: null }, TODAY);
  assert.deepEqual(titles(inbox.groups[0]), ['收件箱待办']);
  assert.deepEqual(titles(inbox.groups.at(-1)), ['已完成收件箱']);
  assert.equal(inbox.groups.at(-1).id, 'done');

  const project = buildSpView(tasks, { scope: 'project', project: '工作', tag: null }, TODAY);
  assert.deepEqual(titles(project.groups[0]), ['工作A', '工作B']);
  assert.deepEqual(titles(project.groups.at(-1)), ['已完成工作']);

  const tagged = buildSpView(tasks, { scope: 'all', project: null, tag: 'b' }, TODAY);
  assert.deepEqual(titles(tagged.groups[0]), ['工作B']);
  assert.equal(tagged.doneCount, 0, 'Done 也受标签筛选约束');

  const all = buildSpView(tasks, { scope: 'all', project: null, tag: null }, TODAY);
  assert.deepEqual(titles(all.groups[0]), ['收件箱待办', '工作A', '工作B', '家里']);
  assert.deepEqual(titles(all.groups.at(-1)), ['已完成收件箱', '已完成工作']);
});

test('计划视图：未完成任务按未来计划/截止日期分组升序；Done 组附底', () => {
  const a = mk({ title: '明天计划', scheduled: '2026-12-17' });
  const b = mk({ title: '截止后天', due: '2026-12-18' });
  const c = mk({ title: '本周计划', scheduled: '2026-12-20' });
  const d = mk({ title: '逾期计划', scheduled: '2026-12-10', due: '2026-12-15' });
  const e = mk({ title: '无日期' });
  const doneFuture = mk({ title: '已完成但计划未来', scheduled: '2026-12-19', done: true, completedAt: '2026-12-16T10:00:00.000Z' });
  const tasks = [c, a, e, b, d, doneFuture];

  const planned = buildSpView(tasks, { scope: 'planned', project: null, tag: null }, TODAY);
  assert.deepEqual(planned.groups.map((g) => g.id), [
    'date:2026-12-17',
    'date:2026-12-18',
    'date:2026-12-20',
    'done',
  ]);
  assert.deepEqual(titles(planned.groups[0]), ['明天计划']);
  assert.deepEqual(titles(planned.groups[1]), ['截止后天']);
  assert.ok(planned.groups[2].title.startsWith('2026-12-20'));
  assert.deepEqual(titles(planned.groups[3]), ['已完成但计划未来']);

  // 同时有计划与截止，取不早于今天的计划日期；计划已过期则用未来截止
  const both = mk({ title: '先计划后截止', scheduled: '2026-12-22', due: '2026-12-25' });
  const overduePlanDueFuture = mk({ title: '过期计划未来截止', scheduled: '2026-12-01', due: '2026-12-21' });
  const p2 = buildSpView([both, overduePlanDueFuture], { scope: 'planned', project: null, tag: null }, TODAY);
  assert.deepEqual(p2.groups.map((g) => g.id), ['date:2026-12-21', 'date:2026-12-22']);
});

test('子任务随父任务嵌套展示，不单独作为顶层分组；父完成不改变子状态', () => {
  const parent = mk({ title: '父任务', scheduled: TODAY, done: true, completedAt: '2026-12-16T11:00:00.000Z' });
  const child = mk({ title: '子任务', parent: parent.pfcId });
  const view = buildSpView([parent, child], { scope: 'today', project: null, tag: null }, TODAY);
  const done = view.groups.find((g) => g.id === 'done');
  assert.equal(done.tasks.length, 1);
  assert.equal(done.tasks[0].children.length, 1);
  assert.equal(done.tasks[0].children[0].title, '子任务');
  assert.equal(done.tasks[0].children[0].done, false);
  assert.equal(view.activeCount, 0, '子任务不单独计入顶层活动任务');
});
