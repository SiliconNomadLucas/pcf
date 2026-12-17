// V010-07 自动测试 / SP 逻辑回归：把 01 §0.4 验收清单对应的核心逻辑与交互
// 收敛为一组可重复的回归用例（领域/存储/真实入口 UI 装配）。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  createFixedClock,
  createSeqIds,
  loadTsModule,
  MemoryVaultFiles,
} from './helpers/load-ts.mjs';
import {
  click,
  flush,
  localTodayWithBoundary,
  mousedown,
  openPlugin,
  pressKey,
  setInputValue,
  shiftDate,
} from './helpers/plugin-harness.mjs';

const domain = loadTsModule('src/domain/index.ts');
const storage = loadTsModule('src/storage/index.ts');
const {
  createTask,
  buildSpView,
  parseQuickAdd,
  TaskValidationError,
} = domain;
const { TaskFileStore, parseTaskDocument, documentTasks } = storage;

const T0 = '2026-12-16T08:00:00.000Z';

function makeStore(files) {
  return new TaskFileStore({
    files,
    now: createFixedClock(T0),
    generateId: createSeqIds('pfc_sp_'),
  });
}

function parseRaw(raw) {
  return documentTasks(
    parseTaskDocument(raw, { generateId: createSeqIds('regen_'), nowIso: T0 }),
  );
}

function metaOf(raw, titleFragment) {
  const line = raw.split('\n').find((l) => l.includes(titleFragment) && l.includes('%% pfc:'));
  assert.ok(line, `应存在任务行：${titleFragment}`);
  const m = /^(\s*)- \[([ xX])\] (.*) %% pfc: (\{.*\}) %%\s*$/.exec(line);
  assert.ok(m, `任务行格式规范：${line}`);
  return {
    line,
    indent: m[1].length,
    checked: m[2].toLowerCase() === 'x',
    body: m[3],
    meta: JSON.parse(m[4]),
  };
}

function mkTask(overrides, seqRef) {
  seqRef.n += 1;
  const task = createTask(
    {
      title: overrides.title ?? `任务${seqRef.n}`,
      project: overrides.project ?? null,
      priority: overrides.priority ?? null,
      scheduled: overrides.scheduled ?? null,
      due: overrides.due ?? null,
      tags: overrides.tags ?? [],
      done: overrides.done ?? false,
    },
    {
      nowIso: overrides.created ?? T0,
      id: overrides.id ?? `id_${seqRef.n}`,
      parent: overrides.parent ?? null,
    },
  );
  if (overrides.completedAt !== undefined) task.completedAt = overrides.completedAt;
  return task;
}

test('V010-07 核心任务语义回归：往返/完成 completedAt/改期/上下移动/删父级联与撤销恢复', async () => {
  const files = new MemoryVaultFiles();
  const store = makeStore(files);

  // 空文件可加载，不写盘
  const empty = await store.load();
  assert.deepEqual(empty.tasks, []);
  assert.equal(empty.raw, '');
  assert.equal(files.writes.length, 0);

  const a = (await store.addTask({ title: '任务A' })).task;
  const b = (await store.addTask({ title: '任务B' })).task;
  const c = (await store.addTask({ title: '任务C' })).task;
  const a1 = (await store.addTask({ title: '任务A1' }, { placement: { at: 'child', parentId: a.pfcId } })).task;

  // 往返一致：文件行顺序 = 任务顺序（父后紧跟子）
  let raw = files.files.get('PFC/Todo.md');
  assert.deepEqual(
    parseRaw(raw).map((t) => t.title),
    ['任务A', '任务A1', '任务B', '任务C'],
  );
  const metaA1 = metaOf(raw, '任务A1');
  assert.equal(metaA1.indent, 2);
  assert.equal(metaA1.meta.parent, a.pfcId);
  assert.deepEqual(Object.keys(metaOf(raw, '任务A').meta).sort(), [
    'completedAt',
    'created',
    'due',
    'parent',
    'pfc_id',
    'priority',
    'project',
    'scheduled',
    'tags',
  ]);

  // 改期与字段写入：scheduled / due / priority / tags / project
  await store.updateTask(b.pfcId, {
    scheduled: '2026-12-17',
    due: '2026-12-20',
    priority: 'high',
    tags: ['工作', '重要'],
    project: '项目X',
  });
  raw = files.files.get('PFC/Todo.md');
  const metaB = metaOf(raw, '任务B');
  assert.equal(metaB.meta.scheduled, '2026-12-17');
  assert.equal(metaB.meta.due, '2026-12-20');
  assert.equal(metaB.meta.priority, 'high');
  assert.deepEqual(metaB.meta.tags, ['工作', '重要']);
  assert.equal(metaB.meta.project, '项目X');
  assert.match(metaB.body, /#工作 #重要/);
  assert.match(metaB.body, /⏳ 2026-12-17/);
  assert.match(metaB.body, /📅 2026-12-20/);

  // 完成写 completedAt（[x]）；父完成不联动子；取消清零
  const doneA = (await store.setDone(a.pfcId, true)).task;
  assert.equal(doneA.done, true);
  const doneAt = doneA.completedAt;
  assert.equal(typeof doneAt, 'string');
  assert.match(doneAt, /^2026-12-16T08:00:\d\d\.000Z$/, 'completedAt 使用注入时钟 ISO 时间');
  raw = files.files.get('PFC/Todo.md');
  const lineA = metaOf(raw, '任务A ').line;
  assert.ok(lineA.startsWith('- [x]'), '完成后复选框为 [x]');
  assert.equal(metaOf(raw, '任务A ').meta.completedAt, doneAt);
  assert.equal(metaOf(raw, '任务A1').checked, false, '子任务复选框不受父完成影响');
  assert.equal(metaOf(raw, '任务A1').meta.completedAt, null, '子任务 completedAt 不被父联动');
  const undoneA = (await store.setDone(a.pfcId, false)).task;
  assert.equal(undoneA.completedAt, null);
  raw = files.files.get('PFC/Todo.md');
  assert.ok(metaOf(raw, '任务A ').line.startsWith('- [ ]'));
  assert.equal(metaOf(raw, '任务A ').meta.completedAt, null);

  // 上下移动写回文件顺序：C 上移 → A,A1,C,B；子任务 A1 随父块移动
  const moved = await store.moveTask(c.pfcId, 'up');
  assert.equal(moved.moved, true);
  raw = files.files.get('PFC/Todo.md');
  assert.deepEqual(
    parseRaw(raw).map((t) => t.title),
    ['任务A', '任务A1', '任务C', '任务B'],
  );
  assert.deepEqual(
    moved.snapshot.tasks.map((t) => t.title),
    ['任务A', '任务A1', '任务C', '任务B'],
  );
  assert.equal((await store.moveTask(a.pfcId, 'up')).moved, false, '已在最前返回未移动');
  await store.moveTask(a1.pfcId, 'down');
  assert.equal((await store.moveTask(a.pfcId, 'up')).moved, false, 'A1 无同级兄弟可交换，边界不变');
  raw = files.files.get('PFC/Todo.md');
  assert.deepEqual(
    parseRaw(raw).map((t) => t.title),
    ['任务A', '任务A1', '任务C', '任务B'],
  );

  // 删父级联子 → 撤销完整恢复（raw/顺序/元数据一致）
  const beforeDeleteRaw = raw;
  const deleted = await store.deleteTask(a.pfcId);
  assert.deepEqual(deleted.deleted.tasks.map((t) => t.title), ['任务A', '任务A1']);
  raw = files.files.get('PFC/Todo.md');
  assert.deepEqual(parseRaw(raw).map((t) => t.title), ['任务C', '任务B']);
  assert.equal(raw.includes('任务A1'), false);

  const restored = await store.restoreDeleted(deleted.deleted);
  raw = files.files.get('PFC/Todo.md');
  assert.equal(raw, beforeDeleteRaw, '撤销后 Markdown 与删除前逐字节一致');
  assert.deepEqual(
    restored.tasks.map((t) => t.title),
    ['任务A', '任务A1', '任务C', '任务B'],
  );
  assert.equal(restored.tasks.find((t) => t.pfcId === a1.pfcId).parent, a.pfcId);
});

test('V010-07 Today 三组与过滤回归：无日期不进今天/截止今天自动进/收件箱/项目/标签/计划/全部/Done', () => {
  const today = '2026-12-16';
  const yest = '2026-12-15';
  const tomorrow = '2026-12-17';
  const seqRef = { n: 0 };
  const tasks = [
    mkTask({ title: '计划今天', scheduled: today }, seqRef),
    mkTask({ title: '截止今天', due: today }, seqRef),
    mkTask({ title: '逾期计划', scheduled: yest }, seqRef),
    mkTask({ title: '逾期截止', due: yest }, seqRef),
    mkTask({ title: '无日期', scheduled: null, due: null }, seqRef),
    mkTask({ title: '明日计划', scheduled: tomorrow }, seqRef),
    mkTask({ title: '未来截止', due: '2026-12-18' }, seqRef),
    mkTask({ title: '今日完成', scheduled: today, done: true, completedAt: '2026-12-16T09:00:00.000Z' }, seqRef),
    mkTask({ title: '昨日完成', scheduled: yest, done: true, completedAt: '2026-12-15T09:00:00.000Z' }, seqRef),
    mkTask({ title: '项目任务', scheduled: today, project: '工作', tags: ['a'] }, seqRef),
    mkTask({ title: '项目子任务', parent: 'id_10', scheduled: today }, seqRef),
  ];
  const titlesOf = (view, groupId) => {
    const g = view.groups.find((x) => x.id === groupId);
    return g ? g.tasks.map((t) => t.title) : null;
  };

  // Today：先判今天（计划/截止今天）→ 其余早于今天 → Done 只含当天完成
  const todayView = buildSpView(tasks, { scope: 'today', project: null, tag: null }, today);
  assert.deepEqual(
    todayView.groups.map((g) => g.id),
    ['today', 'from-previous', 'done'],
  );
  assert.deepEqual(titlesOf(todayView, 'from-previous'), ['逾期计划', '逾期截止']);
  assert.deepEqual(titlesOf(todayView, 'today'), ['计划今天', '截止今天', '项目任务']);
  assert.deepEqual(titlesOf(todayView, 'done'), ['今日完成']);
  assert.equal(titlesOf(todayView, 'today').includes('无日期'), false, '无日期不进今天');
  assert.equal(titlesOf(todayView, 'today').includes('明日计划'), false);
  assert.equal(todayView.doneCount, 1);
  // 子任务随父嵌套，不单独成为顶层任务
  const projectNode = todayView.groups.find((g) => g.id === 'today').tasks.find((t) => t.title === '项目任务');
  assert.deepEqual(projectNode.children.map((c) => c.title), ['项目子任务']);

  // 收件箱：无项目任务 + 无项目 Done
  const inbox = buildSpView(tasks, { scope: 'inbox', project: null, tag: null }, today);
  assert.deepEqual(
    titlesOf(inbox, 'inbox'),
    ['计划今天', '截止今天', '逾期计划', '逾期截止', '无日期', '明日计划', '未来截止'],
  );
  assert.deepEqual(titlesOf(inbox, 'done'), ['今日完成', '昨日完成']);
  assert.equal(titlesOf(inbox, 'inbox').includes('项目任务'), false);

  // 项目 + 标签筛选
  const projectView = buildSpView(tasks, { scope: 'project', project: '工作', tag: null }, today);
  assert.deepEqual(titlesOf(projectView, 'project'), ['项目任务']);
  const tagView = buildSpView(tasks, { scope: 'all', project: null, tag: 'a' }, today);
  assert.deepEqual(titlesOf(tagView, 'open'), ['项目任务']);
  const noMatch = buildSpView(tasks, { scope: 'all', project: null, tag: '不存在' }, today);
  assert.deepEqual(noMatch.groups, [], '无匹配筛选时为空（空态）');

  // 计划：未完成且计划/截止 >= 今天，按日期升序分组
  const planned = buildSpView(tasks, { scope: 'planned', project: null, tag: null }, today);
  assert.deepEqual(
    planned.groups.filter((g) => g.kind === 'active').map((g) => g.id),
    [`date:${today}`, `date:${tomorrow}`, 'date:2026-12-18'],
  );
  assert.deepEqual(titlesOf(planned, `date:${today}`), ['计划今天', '截止今天', '项目任务']);
  assert.deepEqual(titlesOf(planned, `date:${tomorrow}`), ['明日计划']);
  assert.deepEqual(titlesOf(planned, 'date:2026-12-18'), ['未来截止']);
  // 全部：所有未完成 + Done
  const all = buildSpView(tasks, { scope: 'all', project: null, tag: null }, today);
  assert.deepEqual(
    titlesOf(all, 'open'),
    ['计划今天', '截止今天', '逾期计划', '逾期截止', '无日期', '明日计划', '未来截止', '项目任务'],
  );
  assert.deepEqual(titlesOf(all, 'done'), ['今日完成', '昨日完成']);

  // 短语法边界与空标题
  const quick = parseQuickAdd('交房租 #家 #账单 @tomorrow !2026-12-20', today);
  assert.deepEqual(quick, {
    title: '交房租',
    tags: ['家', '账单'],
    scheduled: tomorrow,
    due: '2026-12-20',
  });
  assert.equal(parseQuickAdd('   ', today).title, '');
  const invalidDate = parseQuickAdd('非法日期 @2026-13-40', today);
  assert.equal(invalidDate.scheduled, null);
  assert.equal(invalidDate.title, '非法日期 @2026-13-40');
});

test('V010-07 空文件/非法输入/遗留与坏数据容错：不丢非任务内容、不静默写坏数据', async () => {
  // 空文件与纯空白
  for (const raw of ['', '   \n']) {
    const files = new MemoryVaultFiles({ 'PFC/Todo.md': raw });
    const store = makeStore(files);
    const snap = await store.load();
    assert.deepEqual(snap.tasks, []);
    assert.equal(files.writes.length, 0, '只读加载不应写盘');
  }

  // 非任务行、frontmatter、代码围栏、遗留无 id 任务、坏元数据、重复 id
  const legacyRaw = [
    '---',
    'tags: [日记]',
    '---',
    '# 手写标题',
    '',
    '普通段落不应被改写。',
    '',
    '```md',
    '- [ ] 代码围栏内不是任务',
    '```',
    '',
    '- [ ] 遗留任务（无元数据） #原标签',
    '- [x] 遗留已完成',
    '- [ ] 坏元数据任务 %% pfc: {oops} %%',
    '- [ ] 重复一 %% pfc: {"pfc_id":"dup","project":null,"priority":null,"scheduled":null,"due":null,"tags":[],"created":"2026-12-01T00:00:00.000Z","completedAt":null,"parent":null} %%',
    '- [ ] 重复二 %% pfc: {"pfc_id":"dup","project":null,"priority":null,"scheduled":null,"due":null,"tags":[],"created":"2026-12-01T00:00:00.000Z","completedAt":null,"parent":null} %%',
    '',
    '结尾手写行。',
  ].join('\n');
  const files = new MemoryVaultFiles({ 'PFC/Todo.md': legacyRaw });
  const store = makeStore(files);
  const snap = await store.load();
  assert.ok(snap.tasks.length >= 4, `应读到遗留/容错任务，实际 ${snap.tasks.length}`);
  assert.equal(snap.raw, legacyRaw);

  const ids = snap.tasks.map((t) => t.pfcId);
  assert.equal(new Set(ids).size, ids.length, '重复 ID 加载时应被重新生成，保持唯一');
  const legacy = snap.tasks.find((t) => t.title.includes('遗留任务（无元数据）'));
  assert.ok(legacy);
  assert.deepEqual(legacy.tags, ['原标签']);
  assert.equal(snap.tasks.find((t) => t.title.includes('遗留已完成')).done, true);

  // 非任务行在修改后逐字节保留
  const nonTaskLines = legacyRaw
    .split('\n')
    .filter(
      (l) =>
        !/^(\s*)- \[[ xX]\] /.test(l) ||
        l === '- [ ] 代码围栏内不是任务' ||
        l.includes('%% pfc: {oops} %%'),
    );
  await store.updateTask(legacy.pfcId, { title: '遗留任务（已补元数据）', project: '清理' });
  const after = files.files.get('PFC/Todo.md');
  for (const line of nonTaskLines) {
    assert.ok(after.includes(line), `非任务/容错原样保留：${line}`);
  }
  const rewritten = metaOf(after, '遗留任务（已补元数据）');
  assert.ok(rewritten.meta.pfc_id, '遗留任务修改后应补写 pfc_id');
  assert.ok(rewritten.meta.created, '遗留任务修改后应补写 created');
  assert.equal(rewritten.meta.project, '清理');
  assert.equal(rewritten.meta.tags.includes('原标签'), true);
  assert.equal(after.includes('```md\n- [ ] 代码围栏内不是任务\n```'), true, '代码围栏不被解析/改写');

  // 非法字段更新：抛校验错误且不写盘
  const rawBeforeInvalid = after;
  const writesBefore = files.writes.length;
  const isNamed = (name) => (err) => err && err.name === name;
  await assert.rejects(() => store.updateTask(legacy.pfcId, { title: '   ' }), isNamed('TaskValidationError'));
  await assert.rejects(() => store.updateTask(legacy.pfcId, { scheduled: '2026-02-30' }), isNamed('TaskValidationError'));
  await assert.rejects(() => store.updateTask(legacy.pfcId, { due: 'not-a-date' }), isNamed('TaskValidationError'));
  await assert.rejects(() => store.updateTask(legacy.pfcId, { priority: 'urgent' }), isNamed('TaskValidationError'));
  assert.ok(new TaskValidationError('x') instanceof Error, '领域层导出 TaskValidationError');
  assert.equal(files.files.get('PFC/Todo.md'), rawBeforeInvalid, '非法输入不得改动文件');
  assert.equal(files.writes.length, writesBefore, '非法输入不得触发写入');
  await assert.rejects(() => store.updateTask('missing_id', { title: 'x' }), isNamed('TaskNotFoundError'));
});

test('V010-07 真实入口装配回归：空文件→连续录入→chips→顶部/底部→完成/取消→删除撤销→重启加载', async () => {
  const today = localTodayWithBoundary();
  const env = await openPlugin({ files: {} });
  let finalRaw = '';
  try {
    const { root, win, doc, app } = env;
    // 空态 + 打开 Add bar 聚焦
    assert.ok(root.querySelector('[data-role="empty"]'));
    click(root.querySelector('[data-role="empty"] [data-action="open-add"]'), win);
    await flush(3);
    let input = root.querySelector('[data-role="add-input"]');
    assert.ok(input);
    assert.equal(doc.activeElement, input, '打开 Add bar 自动聚焦');

    // 空标题：提示、不建任务、不写文件
    setInputValue(input, '   ', win, 'input');
    pressKey(input, win, 'Enter');
    await flush(3);
    assert.equal(root.querySelector('[data-role="add-hint"]').textContent, '请输入任务标题');
    assert.equal(app._files.has('PFC/Todo.md'), false, '空标题不应创建任务文件');

    // 连续添加 + 短语法
    input = root.querySelector('[data-role="add-input"]');
    setInputValue(input, `回归任务A #标签A @${today}`, win, 'input');
    pressKey(input, win, 'Enter');
    await flush(4);
    input = root.querySelector('[data-role="add-input"]');
    assert.equal(input.value, '');
    assert.equal(doc.activeElement, input, '连续添加保持聚焦');
    setInputValue(input, `回归任务B !${today}`, win, 'input');
    pressKey(input, win, 'Enter');
    await flush(4);

    const titles = () =>
      Array.from(root.querySelectorAll('.pfc-group[data-group="today"] .pfc-task[data-depth="0"] .pfc-task__title')).map(
        (el) => el.textContent,
      );
    assert.deepEqual(titles(), ['回归任务A', '回归任务B']);
    assert.ok(root.querySelector('.pfc-task.is-new'), '新任务短暂高亮');

    let raw = app._files.get('PFC/Todo.md');
    const metaA = metaOf(raw, '回归任务A');
    assert.deepEqual(metaA.meta.tags, ['标签A']);
    assert.equal(metaA.meta.scheduled, today);
    const metaB = metaOf(raw, '回归任务B');
    assert.equal(metaB.meta.due, today);

    // 属性 chips：设项目出现 chip + × 清除；优先级随任务提交
    click(root.querySelector('[data-action="toggle-panel"][data-prop="project"]'), win);
    await flush(2);
    let projectInput = root.querySelector('[data-add-project]');
    assert.equal(doc.activeElement, projectInput);
    setInputValue(projectInput, '项目甲', win, 'change');
    await flush(3);
    assert.equal(root.querySelector('[data-role="add-bar"] .pfc-chip--project').textContent.includes('项目甲'), true);
    click(root.querySelector('[data-role="add-bar"] [data-action="clear-chip"][data-chip="project"]'), win);
    await flush(2);
    assert.equal(root.querySelector('[data-role="add-bar"] .pfc-chip--project'), null, 'chip × 应清除项目');

    click(root.querySelector('[data-action="toggle-panel"][data-prop="project"]'), win);
    await flush(2);
    setInputValue(root.querySelector('[data-add-project]'), '项目甲', win, 'change');
    await flush(3);
    click(root.querySelector('[data-action="toggle-panel"][data-prop="priority"]'), win);
    await flush(2);
    click(root.querySelector('[data-action="set-priority"][data-value="high"]'), win);
    await flush(2);
    input = root.querySelector('[data-role="add-input"]');
    setInputValue(input, '回归任务C', win, 'input');
    pressKey(input, win, 'Enter');
    await flush(4);
    raw = app._files.get('PFC/Todo.md');
    const metaC = metaOf(raw, '回归任务C');
    assert.equal(metaC.meta.project, '项目甲');
    assert.equal(metaC.meta.priority, 'high');
    assert.equal(metaC.meta.scheduled, today, '今天视图未指定日期默认计划今天');

    // 顶部/底部切换并持久化
    click(root.querySelector('[data-action="toggle-position"]'), win);
    await flush(3);
    assert.equal(app._pluginData.addToBottom, false, '切换到顶部后偏好持久化');
    input = root.querySelector('[data-role="add-input"]');
    setInputValue(input, '回归任务D-顶部', win, 'input');
    pressKey(input, win, 'Enter');
    await flush(4);
    raw = app._files.get('PFC/Todo.md');
    assert.equal(parseRaw(raw)[0].title, '回归任务D-顶部', '顶部添加位于最前');
    click(root.querySelector('[data-action="toggle-position"]'), win);
    await flush(3);
    assert.equal(app._pluginData.addToBottom, true);
    input = root.querySelector('[data-role="add-input"]');
    setInputValue(input, '回归任务E-底部', win, 'input');
    pressKey(input, win, 'Enter');
    await flush(4);
    raw = app._files.get('PFC/Todo.md');
    assert.equal(parseRaw(raw).at(-1).title, '回归任务E-底部', '底部添加位于最后');

    // Esc 关闭；Shift+A 打开；点击外部关闭
    input = root.querySelector('[data-role="add-input"]');
    pressKey(input, win, 'Escape');
    await flush(2);
    assert.equal(root.querySelector('[data-role="add-bar"]'), null);
    click(root.querySelector('.pfc-toolbar [data-action="open-add"]'), win);
    await flush(2);
    assert.ok(root.querySelector('[data-role="add-bar"]'));
    assert.equal(doc.activeElement, root.querySelector('[data-role="add-input"]'));
    mousedown(root.querySelector('.pfc-toolbar__heading'), win);
    await flush(2);
    assert.equal(root.querySelector('[data-role="add-bar"]'), null, '点击外部关闭 Add bar');

    // 完成 → Done 折叠 → 取消回到原位
    const beforeOrder = titles();
    const rowA = Array.from(root.querySelectorAll('.pfc-task[data-depth="0"]')).find(
      (el) => el.querySelector('.pfc-task__title')?.textContent === '回归任务A',
    );
    click(rowA.querySelector('.pfc-task__check'), win);
    await flush(4);
    raw = app._files.get('PFC/Todo.md');
    assert.ok(metaOf(raw, '回归任务A').checked);
    assert.equal(typeof metaOf(raw, '回归任务A').meta.completedAt, 'string');
    const doneGroup = root.querySelector('.pfc-group[data-group="done"]');
    assert.ok(doneGroup.classList.contains('is-collapsed'));
    assert.equal(doneGroup.querySelector('.pfc-group__count').textContent, '1');
    click(doneGroup.querySelector('.pfc-group__header'), win);
    await flush(2);
    click(root.querySelector('.pfc-task.is-done .pfc-task__check'), win);
    await flush(4);
    raw = app._files.get('PFC/Todo.md');
    assert.equal(metaOf(raw, '回归任务A').meta.completedAt, null);
    assert.deepEqual(titles(), beforeOrder, '取消完成回到原顺序');

    // 删除任务B → Snackbar 撤销 → Markdown/顺序完全恢复
    const rawBeforeDelete = raw;
    const rowB = Array.from(root.querySelectorAll('.pfc-task[data-depth="0"]')).find(
      (el) => el.querySelector('.pfc-task__title')?.textContent === '回归任务B',
    );
    const idB = rowB.dataset.taskId;
    click(rowB.querySelector('[data-action="toggle-detail"]'), win);
    await flush(3);
    click(root.querySelector(`.pfc-drawer [data-action="request-delete"][data-task-id="${idB}"]`), win);
    await flush(4);
    assert.equal(app._files.get('PFC/Todo.md').includes('回归任务B'), false);
    assert.match(root.querySelector('[data-role="snackbar"]').textContent, /已删除.*撤销/);
    click(root.querySelector('[data-role="snackbar"] [data-action="snackbar-action"]'), win);
    await flush(5);
    assert.equal(app._files.get('PFC/Todo.md'), rawBeforeDelete, '撤销后 Markdown 与删除前一致');
    assert.ok(titles().includes('回归任务B'));
    assert.equal(root.querySelector('[data-role="snackbar"]'), null);

    finalRaw = app._files.get('PFC/Todo.md');
  } finally {
    await env.cleanup();
  }

  // 重启（全新插件实例加载同一文件）：任务、顺序、元数据不丢
  const env2 = await openPlugin({ files: { 'PFC/Todo.md': finalRaw } });
  try {
    const titles2 = Array.from(
      env2.root.querySelectorAll('.pfc-group[data-group="today"] .pfc-task[data-depth="0"] .pfc-task__title'),
    ).map((el) => el.textContent);
    assert.deepEqual(titles2, ['回归任务D-顶部', '回归任务A', '回归任务B', '回归任务C', '回归任务E-底部']);
    assert.equal(env2.app._files.get('PFC/Todo.md'), finalRaw, '重启加载不应改写文件');
    assert.ok(env2.root.querySelector('.pfc-task[data-task-id]'));
  } finally {
    await env2.cleanup();
  }
});
