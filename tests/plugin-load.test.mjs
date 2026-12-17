import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openPlugin } from './helpers/plugin-harness.mjs';

test('构建产物可被 Obsidian 加载：生命周期、视图注册与初始渲染（无网络/无文件写入）', async () => {
  let networkCalls = 0;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    networkCalls += 1;
    throw new Error('v0.1.0 不应发起网络请求');
  };
  const env = await openPlugin();
  try {
    const { plugin, view, root, app } = env;
    assert.ok(plugin._views.has('pfc-todo-view'), '未注册 pfc-todo-view');
    assert.ok(plugin._commands.some((c) => c.id === 'open-todo-view'), '未注册 open-todo-view 命令');
    assert.equal(plugin._ribbons.length, 1, '应添加 1 个功能区入口');
    assert.equal(view.getViewType(), 'pfc-todo-view');
    assert.ok(view.getDisplayText().length > 0);
    assert.ok(root, 'onOpen 应挂载 .pfc-app 根节点');
    assert.ok(root.classList.contains('pfc-todo-view'));
    assert.equal(root.getAttribute('data-pfc-root'), 'todo');
    assert.ok(root.querySelector('.pfc-empty'), '空文件时显示空态');
    assert.match(root.textContent, /今天没有任务/);
    assert.equal(networkCalls, 0, '加载与打开视图期间不应发生网络请求');
    assert.equal(app._files.size, 0, '只读加载不应创建/写入任务文件');
  } finally {
    await env.cleanup();
    globalThis.fetch = originalFetch;
  }
});
