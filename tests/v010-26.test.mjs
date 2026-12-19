// V010-26：对照 SP 补齐设置页导航、时间/截止弹窗、提醒中心、全屏备注编辑器、工作日志统计导出。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  click,
  flush,
  inputText,
  localTodayWithBoundary,
  openPlugin,
  setInputValue,
  shiftDate,
} from './helpers/plugin-harness.mjs';

function taskLine(id, title, meta = {}) {
  const base = {
    pfc_id: id,
    project: null,
    priority: null,
    scheduled: localTodayWithBoundary(),
    due: null,
    tags: [],
    created: '2026-12-01T00:00:00.000Z',
    completedAt: null,
    parent: null,
    ...meta,
  };
  return `- [ ] ${title} %% pfc: ${JSON.stringify(base)} %%`;
}
function lineFor(raw, id) {
  return raw.split('\n').find((l) => l.includes(`"pfc_id":"${id}"`));
}
function metaOf(raw, id) {
  const line = lineFor(raw, id);
  assert.ok(line, `找到任务 ${id} 行`);
  const m = line.match(/%% pfc: (\{.*\}) %%/);
  return { line, meta: JSON.parse(m[1]) };
}

test('V010-26 设置页：页签切换、搜索过滤、分组折叠，保留既有分组与字段钩子（含 PFC Hub 分组）', async () => {
  const env = await openPlugin({ files: { 'PFC/Todo.md': '' } });
  try {
    const { root, win, plugin } = env;
    const tab = plugin.settingTab;
    tab.display();
    const el = tab.containerEl;
    assert.equal(el.querySelectorAll('.pfc-settings__section').length, 11, '保留 8 个基础分组 + PFC Hub + 按需 AI + 微信读书分组');
    const tabs = el.querySelectorAll('[data-action="settings-tab"]');
    assert.equal(tabs.length, 4, '4 个 SP 风格分类页签');
    assert.ok(el.querySelector('[data-role="settings-search"]'), '顶部搜索框存在');
    // 默认「通用」：数据分组隐藏，文件分组可见
    const sec = (id) => el.querySelector(`.pfc-settings__section[data-section="${id}"]`);
    assert.ok(sec('file').classList.contains('is-filter-hidden') === false);
    assert.ok(sec('data').classList.contains('is-filter-hidden'), '默认页签不显示数据分组');
    // 切换「数据与隐私」
    click(el.querySelector('[data-action="settings-tab"][data-tab="data"]'), win);
    await flush(2);
    assert.ok(sec('data').classList.contains('is-filter-hidden') === false, '数据页签显示数据分组');
    assert.ok(sec('weread').classList.contains('is-filter-hidden') === false, '数据页签显示微信读书分组');
    assert.ok(sec('file').classList.contains('is-filter-hidden'), '数据页签隐藏文件分组');
    // 搜索「备份」：跨页签显示匹配分组并更新计数/空态
    const search = el.querySelector('[data-role="settings-search"]');
    inputText(el, '[data-role="settings-search"]', '不存在的设置项xyz', win);
    assert.equal(search.value, '不存在的设置项xyz');
    assert.ok(sec('data').classList.contains('is-filter-hidden'), '无匹配时所有分组隐藏');
    assert.equal(el.querySelector('[data-role="settings-empty"]').style.display, '', '显示空结果提示');
    inputText(el, '[data-role="settings-search"]', '备份', win);
    assert.match(el.querySelector('[data-role="settings-search-count"]').textContent, /项匹配/);
    assert.ok(sec('data').classList.contains('is-filter-hidden') === false, '搜索跨页签命中数据分组');
    click(el.querySelector('[data-action="settings-search-clear"]'), win);
    await flush(2);
    // 折叠分组
    const fileSec = sec('file');
    click(fileSec.querySelector('[data-action="toggle-settings-section"]'), win);
    assert.ok(fileSec.classList.contains('is-collapsed'));
    assert.equal(fileSec.querySelector('.pfc-settings__section-body').style.display, 'none');
    click(fileSec.querySelector('[data-action="toggle-settings-section"]'), win);
    assert.ok(!fileSec.classList.contains('is-collapsed'));
    assert.equal(fileSec.querySelector('.pfc-settings__section-body').style.display, '');
    // 仍可正常搜索嵌套字段
    assert.ok(el.querySelector('[data-setting="focus.workMinutes"]'));
    tab.hide();
  } finally {
    await env.cleanup();
  }
});

test('V010-26 时间估算弹窗：滑块预设 + 其他日期记录增删，写回 Markdown 元数据且正文可读', async () => {
  const env = await openPlugin({ files: { 'PFC/Todo.md': taskLine('t1', '写报告') + '\n' } });
  try {
    const { root, win, app } = env;
    click(root.querySelector('.pfc-task[data-task-id="t1"] [data-action="toggle-detail"]'), win);
    await flush(2);
    click(root.querySelector('[data-action="open-time-dialog"]'), win);
    await flush(2);
    assert.ok(root.querySelector('[data-role="time-dialog"]'), '时间弹窗打开');
    // 预设估时 60 + 今日已用滑块 45
    click(root.querySelector('[data-action="time-dialog-preset"][data-field="estimate"][data-minutes="60"]'), win);
    await flush(1);
    const spent = root.querySelector('[data-role="time-dialog"] [data-dialog-field="spent"]');
    setInputValue(spent, '45', win, 'input');
    // 为其他日期添加 30 分钟
    setInputValue(root.querySelector('[data-dialog-field="extraDate"]'), '2026-12-15', win, 'change');
    setInputValue(root.querySelector('[data-dialog-field="extraMinutes"]'), '30', win, 'change');
    click(root.querySelector('[data-action="time-dialog-add-entry"]'), win);
    await flush(2);
    assert.ok(root.querySelector('[data-role="time-dialog-entry"]'), '新日期记录出现');
    click(root.querySelector('[data-action="save-time-dialog"]'), win);
    await flush(6);
    const raw = app._files.get('PFC/Todo.md');
    const { line, meta } = metaOf(raw, 't1');
    assert.ok(line.startsWith('- [ ] 写报告'), 'Markdown 正文可读、未被破坏');
    assert.equal(meta.timeEstimate, 60);
    assert.equal(meta.timeSpent, 45);
    assert.ok(meta.worklog.some((w) => w.date === '2026-12-15' && w.minutes === 30));
    assert.equal(root.querySelector('[data-role="time-dialog"]'), null, '保存后关闭弹窗');
  } finally {
    await env.cleanup();
  }
});

test('V010-26 截止/日期时间弹窗：快捷日期 + 提醒偏移写回 due/dueTime/remindAt', async () => {
  const today = localTodayWithBoundary();
  const tomorrow = shiftDate(today, 1);
  const env = await openPlugin({ files: { 'PFC/Todo.md': taskLine('d1', '交方案') + '\n' } });
  try {
    const { root, win, app } = env;
    click(root.querySelector('.pfc-task[data-task-id="d1"] [data-action="toggle-detail"]'), win);
    await flush(2);
    click(root.querySelector('[data-action="open-deadline-dialog"][data-target="due"]'), win);
    await flush(2);
    assert.ok(root.querySelector('[data-role="deadline-dialog"]'));
    click(root.querySelector('[data-action="deadline-quick"][data-value="tomorrow"]'), win);
    await flush(2);
    setInputValue(root.querySelector('[data-dialog-field="time"]'), '14:30', win, 'change');
    const rem = root.querySelector('[data-dialog-field="remindPreset"]');
    rem.value = '10';
    rem.dispatchEvent(new win.Event('change', { bubbles: true }));
    click(root.querySelector('[data-action="save-deadline-dialog"]'), win);
    await flush(6);
    const raw = app._files.get('PFC/Todo.md');
    const { line, meta } = metaOf(raw, 'd1');
    assert.equal(meta.due, tomorrow);
    assert.equal(meta.dueTime, '14:30');
    const expected = new Date(`${tomorrow}T14:30:00`).getTime() - 10 * 60000;
    assert.equal(new Date(meta.remindAt).getTime(), expected, '提前 10 分钟写入 remindAt');
    assert.ok(line.includes(`📅 ${tomorrow}`), '截止日期写入人类可读正文 📅 标记');
    assert.ok(line.includes('中间提醒') === false);
    // 再打开并移除截止
    click(root.querySelector('[data-action="open-deadline-dialog"][data-target="due"]'), win);
    await flush(2);
    click(root.querySelector('[data-action="deadline-remove"]'), win);
    await flush(6);
    const after = metaOf(app._files.get('PFC/Todo.md'), 'd1');
    assert.equal(after.meta.due ?? null, null);
    assert.equal(after.meta.remindAt ?? null, null);
    assert.ok(!after.line.includes('📅'), '移除后正文不再有截止标记');
  } finally {
    await env.cleanup();
  }
});

test('V010-26 提醒中心：分组列表、真实稍后 30 分钟写回 remindAt、清除与徽标', async () => {
  const past = '2020-01-01T00:00:00.000Z';
  const env = await openPlugin({
    files: { 'PFC/Todo.md': taskLine('r1', '续费域名', { remindAt: past }) + '\n' },
  });
  try {
    const { root, win, app } = env;
    assert.ok(root.querySelector('[data-role="reminder-badge"]'), '过期提醒显示数量徽标');
    click(root.querySelector('[data-action="open-reminders"]'), win);
    await flush(2);
    const center = root.querySelector('[data-role="reminder-center"]');
    assert.ok(center, '提醒中心弹窗打开');
    assert.ok(center.querySelector('[data-role="reminder-section-deadline"] [data-role="reminder-center-row"]'), '归入截止提醒');
    click(center.querySelector('[data-action="reminder-center-snooze"][data-minutes="30"]'), win);
    await flush(8);
    const raw = app._files.get('PFC/Todo.md');
    const { meta } = metaOf(raw, 'r1');
    const t = new Date(meta.remindAt).getTime();
    const now = Date.now();
    assert.ok(t > now + 29 * 60000 && t <= now + 31 * 60000, '稍后 30 分钟真实写入未来 remindAt');
    const center2 = root.querySelector('[data-role="reminder-center"]');
    assert.ok(center2.querySelector('[data-role="reminder-section-due"] [data-role="reminder-center-row"]'), '推迟后进入计划提醒');
    click(center2.querySelector('[data-action="reminder-center-clear"]'), win);
    await flush(8);
    assert.equal(metaOf(app._files.get('PFC/Todo.md'), 'r1').meta.remindAt ?? null, null);
    assert.equal(root.querySelector('[data-role="reminder-center-row"]'), null);
    click(root.querySelector('[data-action="close-reminders"]'), win);
    await flush(2);
    assert.equal(root.querySelector('[data-role="reminder-center"]'), null);
  } finally {
    await env.cleanup();
  }
});

test('V010-26 / V010-32 备注：移除全屏编辑与 Markdown 预览，详情栏仅底部保留纯文本框并写回 notes', async () => {
  const env = await openPlugin({ files: { 'PFC/Todo.md': taskLine('n1', '整理笔记') + '\n' } });
  try {
    const { root, win, app, plugin } = env;
    click(root.querySelector('.pfc-task[data-task-id="n1"] [data-action="toggle-detail"]'), win);
    await flush(2);
    assert.equal(root.querySelector('[data-action="open-notes-fullscreen"]'), null, '不再提供全屏备注入口');
    assert.equal(root.querySelector('.pfc-notes-toolbar'), null, '不再显示 Markdown 工具栏');
    assert.equal(root.querySelector('.pfc-notes-preview'), null, '不再显示 Markdown 预览');
    const drawer = root.querySelector('.pfc-drawer[data-task-id="n1"]');
    const textarea = drawer.querySelector('.pfc-drawer__notes--bottom [data-drawer-field="notes"]');
    assert.ok(textarea, '备注文本框位于详情栏底部');
    assert.equal(drawer.querySelector('.pfc-drawer__notes').lastElementChild, textarea, '备注区只有标签+按钮+文本域');
    setInputValue(textarea, '# 会议纪要\n- [ ] 跟进\n**重点**', win, 'change');
    await flush(8);
    const raw = app._files.get('PFC/Todo.md');
    const { line, meta } = metaOf(raw, 'n1');
    assert.equal(meta.notes, undefined, '备注不再双写 Todo.md 元数据');
    assert.equal(plugin.services.taskStore.snapshot().tasks[0].notes, '# 会议纪要\n- [ ] 跟进\n**重点**');
    assert.ok(app._files.get('PFC/items/n1.md')?.includes('# 会议纪要\n- [ ] 跟进\n**重点**'));
    assert.ok(line.startsWith('- [ ] 整理笔记'), '保存备注不破坏任务正文行');
  } finally {
    await env.cleanup();
  }
});
test('V010-26 工作日志统计与导出弹窗：范围筛选、汇总与 CSV 状态', async () => {
  const today = localTodayWithBoundary();
  const yesterday = shiftDate(today, -1);
  const old = shiftDate(today, -20);
  const wl = [
    { date: today, minutes: 30, at: `${today}T09:00:00.000Z` },
    { date: yesterday, minutes: 45, at: `${yesterday}T09:00:00.000Z` },
    { date: old, minutes: 20, at: `${old}T09:00:00.000Z` },
  ];
  const env = await openPlugin({
    files: { 'PFC/Todo.md': taskLine('w1', '写文档', { worklog: wl }) + '\n' },
  });
  try {
    const { root, win } = env;
    click(root.querySelector('.pfc-task[data-task-id="w1"] [data-action="toggle-detail"]'), win);
    await flush(2);
    click(root.querySelector('[data-action="open-worklog-dialog"]'), win);
    await flush(2);
    const dlg = root.querySelector('[data-role="worklog-dialog"]');
    assert.ok(dlg, '工作日志弹窗打开');
    assert.match(dlg.querySelector('[data-role="worklog-total"]').textContent, /1h35m|1 小时 35|95/);
    assert.match(dlg.querySelector('[data-role="worklog-days"]').textContent, /3 天/);
    assert.equal(dlg.querySelectorAll('[data-role="worklog-date-row"]').length, 3);
    assert.equal(dlg.querySelectorAll('[data-role="worklog-task-row"]').length, 1);
    // 今日范围
    click(dlg.querySelector('[data-action="worklog-range"][data-range="today"]'), win);
    await flush(2);
    const dlg2 = root.querySelector('[data-role="worklog-dialog"]');
    assert.match(dlg2.querySelector('[data-role="worklog-total"]').textContent, /30m|30 分钟/);
    assert.equal(dlg2.querySelectorAll('[data-role="worklog-date-row"]').length, 1);
    // 导出 CSV 状态
    click(dlg2.querySelector('[data-action="worklog-export-csv"]'), win);
    await flush(2);
    const status = root.querySelector('[data-role="worklog-export-status"]');
    assert.ok(status && status.textContent.includes('CSV'), '显示导出状态');
    assert.match(status.textContent, /1 条记录/);
    click(root.querySelector('[data-action="close-worklog-dialog"]'), win);
    await flush(2);
    assert.equal(root.querySelector('[data-role="worklog-dialog"]'), null);
  } finally {
    await env.cleanup();
  }
});