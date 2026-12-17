// V010-37：低于阈值的工作日志分段不显示（详情/时间弹窗/独立 md），但原始数据保留，调低阈值后可恢复显示。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { click, flush, localTodayWithBoundary, openPlugin } from './helpers/plugin-harness.mjs';

function lineWithWorklog(id, worklog, scheduled = null) {
  const meta = {
    pfc_id: id,
    project: null,
    priority: null,
    scheduled,
    due: null,
    tags: [],
    created: '2026-12-01T00:00:00.000Z',
    completedAt: null,
    parent: null,
    timeSpent: 0.15,
    worklog,
  };
  return `- [ ] 写报告 %% pfc: ${JSON.stringify(meta)} %%`;
}
function metaOf(raw, id) {
  const line = raw.split('\n').find((l) => l.includes(`"pfc_id":"${id}"`));
  assert.ok(line, `找不到任务 ${id}`);
  return JSON.parse(line.match(/%% pfc: (.*) %%/)[1]);
}

test('V010-37 低于阈值的工作日志不显示在详情、时间弹窗与独立 md 中，原始数据保留', async () => {
  const today = localTodayWithBoundary();
  const low = { date: today, minutes: 3, at: `${today}T09:00:00.000Z` };
  const high = { date: today, minutes: 8, at: `${today}T10:00:00.000Z` };
  const env = await openPlugin({
    files: { 'PFC/Todo.md': lineWithWorklog('t1', [low, high], today) + '\n' },
    pluginData: { worklogMinMinutes: 5, dayBoundary: '00:00' },
  });
  try {
    const { root, win, app } = env;
    await flush(3);

    // 任务独立 md：只展示计入的工作日志分段
    const item = app._files.get('PFC/items/t1.md');
    assert.ok(item, '生成任务独立 md');
    assert.ok(item.includes('## 工作日志'));
    assert.ok(item.includes('8 分钟'));
    assert.equal(item.includes('3 分钟'), false, '低于阈值的 3 分钟段不写入展示用 md');

    // 详情栏：只显示 8 分钟一段，不出现「不计入」徽标
    click(root.querySelector('.pfc-task[data-task-id="t1"] [data-action="toggle-detail"]'), win);
    await flush(2);
    const drawer = root.querySelector('.pfc-drawer[data-task-id="t1"]');
    assert.ok(drawer);
    assert.equal(drawer.querySelectorAll('[data-role="task-worklog-row"]').length, 1);
    assert.equal(drawer.querySelector('[data-role="task-worklog"]').textContent.includes('3m'), false);
    assert.equal(drawer.querySelectorAll('[data-role="worklog-ignored-badge"]').length, 0);

    // 时间弹窗：只显示 8 分钟条目，删除后保存只移除该条，隐藏的 3 分钟原始数据仍保留
    click(drawer.querySelector('[data-action="open-time-dialog"]'), win);
    await flush(2);
    let tdlg = root.querySelector('[data-role="time-dialog"]');
    assert.ok(tdlg);
    const entries = tdlg.querySelectorAll('[data-role="time-dialog-entry"]');
    assert.equal(entries.length, 1, '时间弹窗不显示低于阈值的条目');
    assert.match(entries[0].textContent, /8m/);
    assert.equal(tdlg.textContent.includes('3m'), false);
    click(entries[0].querySelector('[data-action="time-dialog-remove-entry"]'), win);
    await flush(2);
    tdlg = root.querySelector('[data-role="time-dialog"]');
    click(tdlg.querySelector('[data-action="save-time-dialog"]'), win);
    await flush(8);
    const after = metaOf(app._files.get('PFC/Todo.md'), 't1');
    assert.equal(after.worklog.length, 1, '只删除可见的 8 分钟段');
    assert.equal(after.worklog[0].minutes, 3, '隐藏的低阈值原始分段仍保留');

    // 恢复阈值后重新加载：3 分钟段重新显示
    await env.view.services.preferences.updateSettings({ worklogMinMinutes: 0 });
    env.view.applySnapshot(await env.view.services.taskStore.reload());
    await flush(2);
    let drawer2 = root.querySelector('.pfc-drawer[data-task-id="t1"]');
    if (!drawer2) {
      click(root.querySelector('.pfc-task[data-task-id="t1"] [data-action="toggle-detail"]'), win);
      await flush(2);
      drawer2 = root.querySelector('.pfc-drawer[data-task-id="t1"]');
    }
    assert.ok(drawer2);
    assert.equal(drawer2.querySelectorAll('[data-role="task-worklog-row"]').length, 1, '阈值调为 0 后原 3 分钟段可见');
    assert.match(drawer2.querySelector('[data-role="task-worklog"]').textContent, /3m/);
  } finally {
    await env.cleanup();
  }
});