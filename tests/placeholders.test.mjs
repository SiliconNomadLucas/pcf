import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openPlugin } from './helpers/plugin-harness.mjs';

test('界面不再显示“即将推出”占位功能：侧栏无占位区、无占位按钮、命令面板只保留真实 Todo 与时间轴命令', async () => {
  const env = await openPlugin({
    files: { 'PFC/Todo.md': '- [ ] 唯一真实任务\n' },
    pluginData: { showPlaceholders: true },
  });
  try {
    const { root, plugin, app } = env;
    assert.equal(root.querySelector('.pfc-placeholders'), null, '侧栏不渲染“即将推出”分区');
    assert.equal(root.querySelectorAll('.pfc-placeholder-btn').length, 0, '不渲染任何占位入口按钮');
    assert.equal(root.querySelector('[data-role="placeholders"]'), null);
    assert.equal(/即将推出|未开发/.test(root.textContent ?? ''), false, '界面不显示即将推出/未开发文案');
    assert.deepEqual(plugin._commands.map((c) => c.id), ['open-todo-view', 'open-timeline-view'], '命令面板只保留真实 Todo 与时间轴命令');
    for (const id of ['open-my-day', 'open-timeline', 'open-suggestions', 'open-sources', 'open-ai-settings']) {
      assert.equal(plugin._commands.some((c) => c.id === id), false, `不应注册占位命令 ${id}`);
    }
    // 即使旧配置 showPlaceholders=true 也不显示、不产生任何任务写入
    assert.equal(app._pluginData.showPlaceholders, true, '旧配置字段保留兼容读取');
    assert.equal(app._files.get('PFC/Todo.md'), '- [ ] 唯一真实任务\n');
  } finally {
    await env.cleanup();
  }
});

test('旧配置 showPlaceholders=false/运行期配置变更也不影响界面：仍不显示占位入口', async () => {
  const env = await openPlugin({ pluginData: { showPlaceholders: false } });
  try {
    const { root, plugin } = env;
    assert.equal(root.querySelector('.pfc-placeholders'), null);
    assert.deepEqual(plugin._commands.map((c) => c.id), ['open-todo-view', 'open-timeline-view']);
    await plugin.services.preferences.updateSettings({ showPlaceholders: true });
    plugin.refreshForSettingsChange();
    assert.equal(root.querySelector('.pfc-placeholders'), null, '重新开启旧配置也不恢复占位区');
    assert.deepEqual(plugin._commands.map((c) => c.id), ['open-todo-view', 'open-timeline-view']);
  } finally {
    await env.cleanup();
  }
});