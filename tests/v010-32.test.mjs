// V010-32：重复下拉「自定义重复…」+ 农历年重复；详情栏移除附件/Markdown 预览，仅底部纯备注文本框 + 打开任务 Markdown 文件；一任务一 md 校验。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadTsModule } from './helpers/load-ts.mjs';
import { click, flush, openPlugin, setInputValue } from './helpers/plugin-harness.mjs';

const domain = loadTsModule('src/domain/index.ts');
const lunar = loadTsModule('src/domain/lunar.ts');
const { nextRepeatDate, nextRepeatDatesWithCfg, repeatCfgForRule, describeRepeat } = domain;
const { nextLunarAnnualDate } = lunar;

const TODAY = (() => {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
})();

function taskLine(id, title, meta = {}) {
  const base = {
    pfc_id: id,
    project: null,
    priority: null,
    scheduled: TODAY,
    due: null,
    tags: [],
    created: '2026-12-01T00:00:00.000Z',
    completedAt: null,
    parent: null,
    ...meta,
  };
  return `- [ ] ${title} %% pfc: ${JSON.stringify(base)} %%`;
}

function lineMeta(raw, id) {
  const line = raw.split('\n').find((l) => l.includes(`"pfc_id":"${id}"`));
  assert.ok(line, `找到任务 ${id}`);
  return JSON.parse(line.match(/%% pfc: (\{.*\}) %%/)[1]);
}

test('V010-32 农历年重复：计算推进（含闰月回落）、配置归一化与文案', () => {
  assert.equal(nextLunarAnnualDate('2026-02-17', 1), '2027-02-06', '2026 正月初一 → 2027 正月初一');
  assert.equal(nextLunarAnnualDate('2025-07-25', 1), '2026-07-14', '闰六月初一在无闰月的次年回落六月初一');
  assert.equal(nextRepeatDate('2026-02-17', 'lunarYearly'), '2027-02-06');
  const cfg = repeatCfgForRule('lunarYearly');
  assert.equal(cfg.quickSetting, 'lunarYearly');
  assert.equal(cfg.repeatCycle, 'lunarYear');
  assert.equal(describeRepeat({ repeat: 'lunarYearly', repeatCfg: cfg }), '农历每年');
  const next = nextRepeatDatesWithCfg(
    { scheduled: '2026-02-17', due: null, repeat: 'lunarYearly', repeatCfg: cfg },
    '2026-02-17',
  );
  assert.equal(next.scheduled, '2027-02-06');
  assert.equal(next.skipped, false);
});

test('V010-32 重复下拉：含「自定义重复…」选项，选中打开高级弹窗；弹窗含农历年并可保存', async () => {
  const env = await openPlugin({
    files: { 'PFC/Todo.md': taskLine('r1', '农历生日') + '\n' },
    pluginData: { dayBoundary: '00:00' },
  });
  try {
    const { root, win, app } = env;
    click(root.querySelector('.pfc-task[data-task-id="r1"] [data-action="toggle-detail"]'), win);
    await flush(2);
    const select = root.querySelector('.pfc-drawer [data-drawer-field="repeat"]');
    assert.ok(select, '详情栏重复下拉存在');
    const values = Array.from(select.options).map((o) => o.value);
    assert.ok(values.includes('lunarYearly'), '下拉含农历年选项');
    assert.ok(values.includes('custom'), '下拉含自定义重复选项');
    assert.equal(select.querySelector('option[value="lunarYearly"]').textContent, '农历年');
    assert.equal(select.querySelector('option[value="custom"]').textContent, '自定义重复…');

    // 选择自定义重复：打开重复设置弹窗，快捷项「自定义」高亮，不直接改任务
    setInputValue(select, 'custom', win, 'change');
    await flush(3);
    const dialog = root.querySelector('[data-role="repeat-dialog"]');
    assert.ok(dialog, '选择自定义重复打开重复设置弹窗');
    assert.ok(dialog.querySelector('[data-action="repeat-quick"][data-value="custom"]').classList.contains('is-active'));
    assert.equal(lineMeta(app._files.get('PFC/Todo.md'), 'r1').repeat ?? null, null, '仅打开弹窗不改任务');

    // 弹窗含「农历年」快捷项与按农历年频率；选择后保存
    const lunarQuick = dialog.querySelector('[data-action="repeat-quick"][data-value="lunarYearly"]');
    assert.ok(lunarQuick, '弹窗含农历年快捷项');
    click(lunarQuick, win);
    await flush(3);
    const dialog2 = root.querySelector('[data-role="repeat-dialog"]');
    const cycle = dialog2.querySelector('[data-repeat-field="repeatCycle"]');
    assert.equal(cycle.value, 'lunarYear');
    assert.ok(Array.from(cycle.options).some((o) => o.value === 'lunarYear'));
    const previewText = dialog2.querySelector('.pfc-repeat-preview').textContent;
    assert.ok(previewText.includes(nextLunarAnnualDate(TODAY, 1)), `预览显示下一次公历日期：${previewText}`);
    click(dialog2.querySelector('[data-action="save-repeat-dialog"]'), win);
    await flush(8);

    const meta = lineMeta(app._files.get('PFC/Todo.md'), 'r1');
    assert.equal(meta.repeat, 'lunarYearly');
    assert.equal(meta.repeatCfg.quickSetting, 'lunarYearly');
    assert.equal(meta.repeatCfg.repeatCycle, 'lunarYear');
    const selectAfter = root.querySelector('.pfc-drawer [data-drawer-field="repeat"]');
    assert.equal(selectAfter.value, 'lunarYearly');
    assert.ok(root.querySelector('.pfc-repeat-open').textContent.includes('农历每年'));

    // 切回按天：同时更新 repeatCfg，避免旧自定义配置覆盖
    setInputValue(selectAfter, 'daily', win, 'change');
    await flush(8);
    const meta2 = lineMeta(app._files.get('PFC/Todo.md'), 'r1');
    assert.equal(meta2.repeat, 'daily');
    assert.equal(meta2.repeatCfg.quickSetting, 'daily');
    assert.equal(meta2.repeatCfg.repeatCycle, 'day');
  } finally {
    await env.cleanup();
  }
});

test('V010-32 详情栏：无附件、无 Markdown 预览/工具栏，仅底部纯备注文本框，并可打开任务 Markdown 文件', async () => {
  const env = await openPlugin({
    files: { 'PFC/Todo.md': taskLine('t1', '笔记任务', { notes: '旧备注' }) + '\n' },
    pluginData: { dayBoundary: '00:00' },
  });
  try {
    const { root, win, app, leaf, plugin } = env;
    click(root.querySelector('.pfc-task[data-task-id="t1"] [data-action="toggle-detail"]'), win);
    await flush(2);
    const drawer = root.querySelector('.pfc-drawer[data-task-id="t1"]');
    assert.ok(drawer);
    assert.equal(drawer.querySelector('[data-role="attachments"]'), null, '无附件区');
    assert.equal(drawer.querySelector('[data-action="attachment-pick-file"]'), null, '无附件按钮');
    assert.equal(drawer.querySelector('[data-action="attachment-pick-image"]'), null);
    assert.equal(drawer.querySelector('[data-drawer-attachment-url]'), null);
    assert.equal(drawer.querySelector('.pfc-notes-toolbar'), null, '无 Markdown 工具栏');
    assert.equal(drawer.querySelector('.pfc-notes-preview'), null, '无 Markdown 预览');
    assert.equal(drawer.querySelector('[data-action="open-notes-fullscreen"]'), null, '无全屏备注按钮');
    assert.equal(drawer.querySelector('[data-note-add-checklist]'), null, '无清单追加输入');
    assert.equal(drawer.querySelector('.pfc-drawer__more [data-action="attachment-pick-file"]'), null);
    assert.equal(drawer.querySelector('.pfc-drawer__more-summary').textContent, '更多（提醒 / 项目分组）');

    // 备注只有文本框，位于详情栏 body 最底部
    const body = drawer.querySelector('.pfc-drawer__body');
    const notes = body.querySelector('.pfc-drawer__notes--bottom');
    assert.ok(notes, '底部备注区存在');
    assert.equal(body.lastElementChild, notes, '备注位于详情栏最底部');
    assert.equal(notes.querySelectorAll('textarea').length, 1, '备注仅一个文本框');
    assert.equal(notes.querySelectorAll('input, .pfc-notes-preview, .pfc-notes-toolbar').length, 0);
    const textarea = notes.querySelector('[data-drawer-field="notes"]');
    assert.equal(textarea.value, '旧备注');
    setInputValue(textarea, '新的备注内容', win, 'change');
    await flush(8);
    assert.equal(lineMeta(app._files.get('PFC/Todo.md'), 't1').notes, undefined, 'Todo.md 不双写备注');
    assert.equal(plugin.services.taskStore.snapshot().tasks.find((t) => t.pfcId === 't1').notes, '新的备注内容');
    assert.ok(app._files.get('PFC/items/t1.md')?.includes('新的备注内容'));

    // 打开任务 Markdown 文件按钮（change 后已重绘，重新查询）
    const openBtn = root.querySelector('.pfc-drawer[data-task-id="t1"] [data-action="open-task-markdown-file"]');
    assert.ok(openBtn, '打开 Markdown 文件按钮存在');
    assert.equal(openBtn.textContent, '打开 Markdown 文件');
    click(openBtn, win);
    await flush(6);
    assert.ok(app._files.has('PFC/items/t1.md'), '对应任务 md 文件存在');
    assert.equal(leaf.openedFile, 'PFC/items/t1.md', '在 Obsidian 中打开该任务 Markdown 文件');
  } finally {
    await env.cleanup();
  }
});

test('V010-32 一任务一 md：新建任务只新增一个文件，孤儿文件会被清理，不出现重复', async () => {
  const env = await openPlugin({
    files: {
      'PFC/Todo.md': taskLine('a1', '任务甲') + '\n' + taskLine('a2', '任务乙') + '\n',
      'PFC/items/orphan-old.md': '---\nid: "orphan-old"\n---\nshould be removed\n',
    },
    pluginData: { dayBoundary: '00:00' },
  });
  try {
    const { plugin, app } = env;
    const itemFiles = () =>
      Array.from(app._files.keys())
        .filter((k) => k.startsWith('PFC/items/') && k.endsWith('.md'))
        .sort();
    assert.deepEqual(itemFiles(), ['PFC/items/a1.md', 'PFC/items/a2.md'], '加载后清理孤儿文件，一个任务一个 md');

    const before = itemFiles();
    const added = await plugin.services.taskStore.addTask({ title: '测试' });
    await flush(4);
    const id = added.task.pfcId;
    const after = itemFiles();
    assert.equal(after.length, before.length + 1, '新建一个任务只新增一个 md 文件');
    assert.deepEqual(after, [...before, `PFC/items/${id}.md`].sort());
    for (const key of after) {
      const content = app._files.get(key);
      const fileId = key.slice('PFC/items/'.length, -'.md'.length);
      assert.ok(content.includes(`id: "${fileId}"`), `文件名与 frontmatter id 一致：${key}`);
    }
    const testFile = app._files.get(`PFC/items/${id}.md`);
    assert.ok(testFile.includes('title: "测试"'));
    assert.equal(after.filter((k) => k.includes(id)).length, 1, '同一任务不会出现重复 md');
  } finally {
    await env.cleanup();
  }
});