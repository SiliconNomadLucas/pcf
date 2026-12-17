// V010-51：项目完成回顾与评估；V010-52：任务详情标签选择弹窗（搜索 + 多选即保存）。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { click, flush, openPlugin, pressKey, setInputValue } from './helpers/plugin-harness.mjs';
import { loadTsModule } from './helpers/load-ts.mjs';

const { readFrontmatterField } = loadTsModule('src/storage/notes-section.ts');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function taskLine(o) {
  const meta = {
    pfc_id: o.id,
    project: o.project ?? null,
    priority: o.priority ?? null,
    scheduled: o.scheduled ?? null,
    due: o.due ?? null,
    tags: o.tags ?? [],
    created: '2026-12-01T00:00:00.000Z',
    completedAt: o.done ? (o.completedAt ?? '2026-12-16T09:00:00.000Z') : null,
    parent: o.parent ?? null,
    ...(o.timeSpent !== undefined ? { timeSpent: o.timeSpent } : {}),
  };
  const indent = o.parent ? '  ' : '';
  const body = [o.title, ...(o.tags ?? []).map((t) => `#${t}`)].join(' ');
  return `${indent}- [${o.done ? 'x' : ' '}] ${body} %% pfc: ${JSON.stringify(meta)} %%`;
}

test('V010-51 完成项目：弹出项目回顾与评估（目标达成/项目满意度/复盘），写入设置与项目 Markdown', async () => {
  const env = await openPlugin({
    files: {
      'PFC/Todo.md':
        [
          taskLine({ id: 'p1', title: '写第一章', project: '写作', done: true, timeSpent: 30 }),
          taskLine({ id: 'p2', title: '写第二章', project: '写作', done: true, timeSpent: 20 }),
        ].join('\n') + '\n',
    },
    pluginData: {
      dayBoundary: '00:00',
      projectEntities: [{ name: '写作', color: 'blue', archived: false, status: 'active' }],
    },
  });
  try {
    const { root, win, app } = env;
    click(root.querySelector('[data-action="select-project"][data-project="写作"]'), win);
    await flush(3);
    click(root.querySelector('[data-role="finish-project-bar"] [data-action="open-finish-project"]'), win);
    await flush(8);
    const celebration = root.querySelector('[data-role="project-celebration"]');
    assert.ok(celebration, '弹出项目完成回顾');
    const review = celebration.querySelector('[data-role="project-review"]');
    assert.ok(review, '包含项目回顾与评估区');
    assert.match(review.textContent, /目标达成度/);
    assert.match(review.textContent, /项目满意度/);
    assert.match(review.textContent, /项目复盘/);
    assert.notEqual(review.textContent, '', '不是复制的每日评估');

    // 目标达成度 4 星
    const goalStar = review.querySelector('[data-action="project-review-goal"][data-value="4"]');
    assert.ok(goalStar);
    click(goalStar, win);
    await flush(6);
    assert.equal(app._settings().projectEntities.find((e) => e.name === '写作').reviewGoal, 4);
    // 项目满意度 5 星
    const satStar = root.querySelector('[data-action="project-review-satisfaction"][data-value="5"]');
    assert.ok(satStar);
    click(satStar, win);
    await flush(6);
    assert.equal(app._settings().projectEntities.find((e) => e.name === '写作').reviewSatisfaction, 5);

    // 输入复盘笔记后直接点「完成回顾」：关闭前兜底保存
    const note = root.querySelector('[data-project-review-note]');
    assert.ok(note);
    note.value = '项目复盘：节奏稳定，下次可以更早拆分任务。';
    click(root.querySelector('[data-role="project-celebration"] [data-action="close-project-celebration"]'), win);
    await flush(8);
    assert.equal(root.querySelector('[data-role="project-celebration"]'), null);
    const entity = app._settings().projectEntities.find((e) => e.name === '写作');
    assert.equal(entity.done, true);
    assert.equal(entity.archived, true);
    assert.equal(entity.reviewGoal, 4);
    assert.equal(entity.reviewSatisfaction, 5);
    assert.equal(entity.reviewNote, '项目复盘：节奏稳定，下次可以更早拆分任务。');

    const mirror = app._files.get('PFC/projects/写作.md');
    assert.ok(mirror, '项目 Markdown 镜像存在');
    assert.match(mirror, /review_goal: 4/);
    assert.match(mirror, /review_satisfaction: 5/);
    assert.match(mirror, /## 项目复盘/);
    assert.match(mirror, /下次可以更早拆分任务/);
  } finally {
    await env.cleanup();
  }
});

test('V010-51 项目 md 反向同步：直接编辑项目复盘区与 review_goal/review_satisfaction 会回写项目设置', async () => {
  const env = await openPlugin({
    files: { 'PFC/Todo.md': '' },
    pluginData: {
      dayBoundary: '00:00',
      projectEntities: [
        { name: '写作', color: 'blue', archived: true, done: true, notes: '项目备注原样', reviewGoal: 4, reviewSatisfaction: 3, reviewNote: '旧复盘' },
      ],
    },
  });
  try {
    const { plugin, app } = env;
    await flush(3);
    const path = 'PFC/projects/写作.md';
    const content = app._files.get(path);
    assert.ok(content && content.includes('## 项目复盘'));
    const edited = content
      .replace('review_goal: 4', 'review_goal: 5')
      .replace('review_satisfaction: 3', 'review_satisfaction: 2')
      .replace('旧复盘', '## 复盘要点\n\n- 直接编辑 md 生效');
    app._files.set(path, edited);
    app._emitVault('modify', { path });
    await wait(1400);
    await flush(6);
    const saved = plugin.services.preferences.getSettings().projectEntities.find((p) => p.name === '写作');
    assert.equal(saved.reviewGoal, 5);
    assert.equal(saved.reviewSatisfaction, 2);
    assert.equal(saved.reviewNote, '## 复盘要点\n\n- 直接编辑 md 生效');
    assert.equal(saved.notes, '项目备注原样', '备注区与复盘区互不串扰');
    assert.equal(readFrontmatterField(app._files.get(path), 'review_goal'), '5');
  } finally {
    await env.cleanup();
  }
});

test('V010-52 任务详情：点击添加标签打开选择标签弹窗，支持搜索与多选即时保存', async () => {
  const env = await openPlugin({
    files: {
      'PFC/Todo.md': taskLine({ id: 't1', title: '标签任务', tags: ['a'], scheduled: '2026-12-17' }) + '\n',
    },
    pluginData: {
      defaultTagsSeeded: true,
      tagEntities: [
        { name: 'a', color: 'blue', category: 'domain' },
        { name: 'x', color: 'green', category: 'topic', icon: 'book-open' },
        { name: 'y', color: 'orange', category: 'topic' },
      ],
    },
  });
  try {
    const { root, win, app } = env;
    click(root.querySelector('.pfc-task[data-task-id="t1"] [data-action="toggle-detail"]'), win);
    await flush(3);
    assert.equal(root.querySelector('[data-drawer-tag-input]'), null, '不再使用内联文本输入');
    const openBtn = root.querySelector('.pfc-drawer [data-action="open-drawer-tag-picker"]');
    assert.ok(openBtn, '详情标签区显示打开选择弹窗按钮');
    click(openBtn, win);
    await flush(3);
    let picker = root.querySelector('[data-role="drawer-tag-picker"]');
    assert.ok(picker, '打开选择标签弹窗');
    assert.equal(picker.querySelector('.pfc-modal__title').textContent, '选择标签');
    assert.ok(picker.querySelector('[data-action="toggle-drawer-tag"][data-tag="a"]').classList.contains('is-selected'));
    assert.ok(picker.querySelector('[data-tag-picker-group="domain"]'));
    assert.ok(picker.querySelector('[data-tag-picker-group="topic"]'));

    // 多选 x、y：每点一次即时保存并保持弹窗打开，已选数量增加
    click(picker.querySelector('[data-action="toggle-drawer-tag"][data-tag="x"]'), win);
    await flush(4);
    picker = root.querySelector('[data-role="drawer-tag-picker"]');
    assert.ok(picker, '选择后弹窗保持打开');
    click(picker.querySelector('[data-action="toggle-drawer-tag"][data-tag="y"]'), win);
    await flush(4);
    let meta = app._pluginData;
    let tags = JSON.parse(
      app._files.get('PFC/Todo.md').split('\n').find((l) => l.includes('"pfc_id":"t1"')).match(/%% pfc: (\{.*\}) %%/)[1],
    ).tags;
    assert.deepEqual(tags, ['a', 'x', 'y'], '多选标签即时写回 Markdown');
    assert.match(root.querySelector('[data-role="drawer-tag-picker-count"]').textContent, /3/);

    // 搜索过滤：只匹配 x，并隐藏空分组
    picker = root.querySelector('[data-role="drawer-tag-picker"]');
    const search = picker.querySelector('[data-role="drawer-tag-picker-search"]');
    setInputValue(search, 'x', win, 'input');
    await flush(2);
    assert.equal(picker.querySelector('[data-action="toggle-drawer-tag"][data-tag="x"]').style.display, '');
    assert.equal(picker.querySelector('[data-action="toggle-drawer-tag"][data-tag="y"]').style.display, 'none');
    assert.equal(picker.querySelector('[data-tag-picker-group="domain"]').style.display, 'none', '无匹配项分组隐藏');

    // 再次点击 x 取消选择
    click(picker.querySelector('[data-action="toggle-drawer-tag"][data-tag="x"]'), win);
    await flush(4);
    tags = JSON.parse(
      app._files.get('PFC/Todo.md').split('\n').find((l) => l.includes('"pfc_id":"t1"')).match(/%% pfc: (\{.*\}) %%/)[1],
    ).tags;
    assert.deepEqual(tags, ['a', 'y']);

    // Esc 关闭弹窗，详情仍打开
    pressKey(root.querySelector('[data-role="drawer-tag-picker-search"]') ?? root, win, 'Escape');
    await flush(2);
    assert.equal(root.querySelector('[data-role="drawer-tag-picker"]'), null);
    assert.ok(root.querySelector('.pfc-drawer[data-task-id="t1"]'), '关闭弹窗后任务详情仍保留');
    void meta;
  } finally {
    await env.cleanup();
  }
});