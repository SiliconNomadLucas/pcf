// V010-25：SP 级重复任务、专注/休息/空闲/工作日志、短语法、附件与 Markdown 备注、设置页补齐。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadTsModule } from './helpers/load-ts.mjs';
import {
  click,
  flush,
  inputText,
  localTodayWithBoundary,
  openPlugin,
  pressKey,
  shiftDate,
} from './helpers/plugin-harness.mjs';

const domain = loadTsModule('src/domain/index.ts');
const {
  parseQuickAddV2,
  nextRepeatDate,
  nextDateWithCfg,
  nextRepeatDatesWithCfg,
  resolveRepeatCfg,
  isRepeatActive,
  repeatCfgForRule,
  nthWeekdayOfMonth,
} = domain;

const T0 = '2026-12-16T08:00:00.000Z';

test('V010-25 快速添加短语法：中文自然语言日期/时间/重复、优先级、提醒、估时、URL 与开关', () => {
  const p = parseQuickAddV2('买菜 明天 下午3点 !high ~30m 提醒10分钟 每天 https://example.com/a#frag', '2026-12-16');
  assert.equal(p.title, '买菜 https://example.com/a#frag');
  assert.equal(p.scheduled, '2026-12-17');
  assert.equal(p.scheduledTime, '15:00');
  assert.equal(p.priority, 'high');
  assert.equal(p.timeEstimate, 30);
  assert.equal(p.remindOffsetMinutes, 10);
  assert.equal(p.repeatCfg?.quickSetting, 'daily');
  assert.ok(p.tokens.some((t) => t.kind === 'date' && t.raw === '明天'));
  assert.ok(p.tokens.some((t) => t.kind === 'priority' && t.raw === '!high'));
  assert.ok(p.tokens.some((t) => t.kind === 'remind'));

  const weekly = parseQuickAddV2('周报 每周一 3pm #工作', '2026-12-16');
  assert.equal(weekly.title, '周报');
  assert.equal(weekly.repeatCfg?.quickSetting, 'custom');
  assert.deepEqual(weekly.repeatCfg?.weekdays, [1]);
  assert.equal(weekly.scheduledTime, '15:00');
  assert.deepEqual(weekly.tags, ['工作']);

  const every = parseQuickAddV2('巡检 every 2 weeks !medium', '2026-12-16');
  assert.equal(every.title, '巡检');
  assert.equal(every.repeatCfg?.repeatEvery, 2);
  assert.equal(every.repeatCfg?.repeatCycle, 'week');
  assert.equal(every.priority, 'medium');

  // naturalLanguage=false 时仅保留显式短语法，中文自然语言留在标题里
  const plain = parseQuickAddV2('买菜 明天 !high #生活', '2026-12-16', { naturalLanguage: false });
  assert.match(plain.title, /买菜 明天/);
  assert.equal(plain.scheduled, null);
  assert.equal(plain.priority, 'high');
  assert.deepEqual(plain.tags, ['生活']);
});

test('V010-25 重复算法：星期 chips、每月第 n 个星期、结束日期、暂停与 LEGACY 兼容', () => {
  const today = '2026-12-16'; // 周三
  assert.equal(nextRepeatDate(today, 'daily'), '2026-12-17');
  assert.equal(nextRepeatDate('2026-12-18', 'weekdays'), '2026-12-21');

  const weekly = { ...repeatCfgForRule('weekly'), quickSetting: 'custom', weekdays: [1, 3, 5] };
  assert.equal(nextDateWithCfg('2026-12-16', weekly), '2026-12-18');
  const sunday = { ...repeatCfgForRule('weekly'), quickSetting: 'custom', weekdays: [0, 6] };
  assert.equal(nextDateWithCfg('2026-12-16', sunday), '2026-12-19');

  const every2 = { ...repeatCfgForRule('daily'), repeatEvery: 2 };
  assert.equal(nextDateWithCfg('2026-12-16', every2), '2026-12-18');

  const monthlyNth = { ...repeatCfgForRule('monthly'), monthlyWeekOfMonth: 2, monthlyWeekday: 1 };
  assert.equal(nthWeekdayOfMonth(2026, 1, 1, 2), '2026-01-12');
  assert.equal(nextDateWithCfg('2026-12-20', monthlyNth), '2027-01-11');

  const until = { ...repeatCfgForRule('daily'), repeatUntilDay: '2026-12-17' };
  const task = { repeat: 'daily', repeatCfg: until };
  assert.equal(resolveRepeatCfg(task)?.repeatUntilDay, '2026-12-17');
  assert.equal(isRepeatActive(task, '2026-12-17'), true);
  assert.equal(isRepeatActive(task, '2026-12-18'), false);
  assert.equal(nextRepeatDatesWithCfg(task, today).scheduled, '2026-12-17');
  assert.equal(nextRepeatDatesWithCfg(task, '2026-12-18').skipped, true);
  const paused = { ...repeatCfgForRule('daily'), isPaused: true, resumeOnDay: '2026-12-20' };
  assert.equal(isRepeatActive({ repeat: 'daily', repeatCfg: paused }, '2026-12-18'), false);
  assert.equal(isRepeatActive({ repeat: 'daily', repeatCfg: paused }, '2026-12-20'), true);
  // legacy 只设 repeat 的任务仍可用
  assert.equal(resolveRepeatCfg({ repeat: 'weekly' })?.quickSetting, 'weekly');
});

test('V010-25 存储：repeatCfg / attachments / worklog 写入 pfc 元数据并完整往返', async () => {
  const { TaskFileStore } = loadTsModule('src/storage/task-file-store.ts');
  const files = new Map();
  const mem = {
    async exists(p) { return files.has(p); },
    async read(p) { return files.has(p) ? files.get(p) : null; },
    async write(p, c) { files.set(p, c); },
    async ensureDir() {},
  };
  const cfg = { ...repeatCfgForRule('weekly'), quickSetting: 'custom', weekdays: [1, 4], notes: '模板备注' };
  const store = new TaskFileStore({ files: mem, now: () => new Date(T0) });
  await store.load();
  const { task } = await store.addTask({
    title: '复盘',
    scheduled: '2026-12-16',
    repeat: 'weekly',
    repeatCfg: cfg,
    attachments: [
      { id: 'att1', type: 'link', title: '文档', url: 'https://example.com' },
      { id: 'att2', type: 'image', title: '截图', path: 'PFC/attachments/x/a.png' },
    ],
    worklog: [{ date: '2026-12-16', minutes: 20, at: T0 }],
  });
  const line = files.get('PFC/Todo.md').split('\n')[0];
  assert.ok(line.startsWith('- [ ] 复盘'));
  assert.ok(line.includes('%% pfc: '), '扩展字段写入每行 pfc 元数据，不破坏 Markdown 可读性');
  const meta = JSON.parse(line.match(/%% pfc: (\{.*\}) %%/)[1]);
  assert.deepEqual(meta.repeatCfg.weekdays, [1, 4]);
  assert.equal(meta.attachments.length, 2);
  assert.equal(meta.worklog[0].minutes, 20);

  const reopened = new TaskFileStore({ files: mem });
  const loaded = await reopened.load();
  const rt = loaded.tasks[0];
  assert.equal(rt.pfcId, task.pfcId);
  assert.deepEqual(rt.repeatCfg?.weekdays, [1, 4]);
  assert.equal(rt.attachments?.length, 2);
  assert.equal(rt.worklog?.[0].minutes, 20);

  // 完成重复任务：按 repeatCfg 生成下一次，并继承模板备注/优先级
  await store.updateTask(task.pfcId, { priority: 'high' });
  await store.setDone(task.pfcId, true);
  const snap = store.snapshot();
  assert.equal(snap.tasks.length, 2);
  const next = snap.tasks[1];
  assert.equal(next.title, '复盘');
  assert.equal(next.scheduled, '2026-12-17'); // 周四，命中 weekdays [1,4]
  assert.deepEqual(next.repeatCfg?.weekdays, [1, 4]);
});

test('V010-25 UI：快速添加解析预览与自然语言创建任务、设置页新增分组可保存', async () => {
  const today = localTodayWithBoundary();
  const tomorrow = shiftDate(today, 1);
  const env = await openPlugin({ files: { 'PFC/Todo.md': '' } });
  try {
    const { root, win, app, plugin } = env;
    click(root.querySelector('[data-action="open-add"]'), win);
    await flush(2);
    const input = root.querySelector('[data-role="add-input"]');
    inputText(root, '[data-role="add-input"]', '写周报 明天 下午3点 !high ~30m #工作', win);
    await flush(3);
    const preview = root.querySelector('[data-role="add-parse-preview"]');
    assert.ok(preview && preview.querySelectorAll('.pfc-add-preview__chip').length >= 4, '解析预览渲染可点击 token chips');
    assert.ok(preview.querySelector('[data-raw="明天"]'), '预览包含解析出的明天 token');
    pressKey(root.querySelector('[data-role="add-input"]'), win, 'Enter');
    await flush(6);
    const raw = app._files.get('PFC/Todo.md');
    const line = raw.split('\n').find((l) => l.includes('写周报'));
    assert.ok(line, '任务已写入 Todo.md');
    const meta = JSON.parse(line.match(/%% pfc: (\{.*\}) %%/)[1]);
    assert.equal(meta.scheduled, tomorrow);
    assert.equal(meta.scheduledTime, '15:00');
    assert.equal(meta.priority, 'high');
    assert.equal(meta.timeEstimate, 30);
    assert.deepEqual(meta.tags, ['工作']);

    const settingTab = plugin.settingTab;
    settingTab.display();
    const settingsEl = settingTab.containerEl;
    for (const id of ['focus', 'reminder', 'shortSyntax']) {
      const sec = Array.from(settingsEl.querySelectorAll('.pfc-settings__section'))
        .find((el) => el.querySelector(`[data-setting="${id}.${id === 'focus' ? 'workMinutes' : id === 'reminder' ? 'defaultOffsetMinutes' : id === 'shortcuts' ? 'openAdd' : 'enabled'}"]`) || el.querySelector(`[data-setting="${id}.${id === 'focus' ? 'mode' : id === 'reminder' ? 'enabled' : id === 'shortcuts' ? 'toggleDone' : 'naturalLanguage'}"]`));
      assert.ok(sec, `设置分组 ${id} 存在`);
    }
    const work = settingsEl.querySelector('[data-setting="focus.workMinutes"]');
    assert.ok(work, '专注时长控件存在');
    work.value = '40';
    work.dispatchEvent(new win.Event('change', { bubbles: true }));
    await flush(4);
    assert.equal(app._pluginData.focus.workMinutes, 40);
    const nl = settingsEl.querySelector('[data-setting="shortSyntax.naturalLanguage"]');
    assert.ok(nl, '自然语言开关存在');
    nl.checked = false;
    nl.dispatchEvent(new win.Event('change', { bubbles: true }));
    await flush(4);
    assert.equal(app._pluginData.shortSyntax.naturalLanguage, false);
    settingTab.hide();
  } finally {
    await env.cleanup();
  }
});