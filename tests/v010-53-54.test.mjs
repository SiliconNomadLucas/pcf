// V010-53：任务/项目 Markdown 引用其他 md 的属性使用 Obsidian 文件链接 [[路径|名称]]；
// V010-54：项目/标签 md 文件名冲突时自动分配唯一文件名，避免 Obsidian 重名覆盖。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { flush, openPlugin } from './helpers/plugin-harness.mjs';
import { loadTsModule } from './helpers/load-ts.mjs';

const entityLinks = loadTsModule('src/storage/entity-links.ts');
const entities = loadTsModule('src/domain/entities.ts');

function taskLine(o) {
  const indent = o.parent ? '  ' : '';
  const meta = {
    pfc_id: o.id,
    project: o.project ?? null,
    priority: null,
    scheduled: null,
    due: null,
    tags: o.tags ?? [],
    created: '2026-12-01T00:00:00.000Z',
    completedAt: null,
    parent: o.parent ?? null,
  };
  return `${indent}- [ ] ${o.title} %% pfc: ${JSON.stringify(meta)} %%`;
}

test('V010-53 底层 md 引用属性使用 [[路径|名称]] 文件链接：项目、父任务、标签', async () => {
  const env = await openPlugin({
    files: {
      'PFC/Todo.md': [
        taskLine({ id: 'p1', title: '父任务', project: '写作', tags: ['工作'] }),
        taskLine({ id: 'c1', title: '子任务', project: '写作', parent: 'p1', tags: ['阅读'] }),
      ].join('\n') + '\n',
    },
    pluginData: {
      defaultTagsSeeded: true,
      projectEntities: [{ name: '写作', color: 'blue', tags: ['工作'] }],
      tagEntities: [
        { name: '工作', color: 'blue', category: 'domain' },
        { name: '阅读', color: 'green', category: 'topic' },
      ],
    },
  });
  try {
    const { app } = env;
    await flush(4);
    const p1 = app._files.get('PFC/items/p1.md');
    const c1 = app._files.get('PFC/items/c1.md');
    assert.ok(p1 && c1);
    assert.match(p1, /project: "\[\[PFC\/projects\/写作\|写作\]\]"/);
    assert.match(p1, /parent: null/);
    assert.match(p1, /tags: \["\[\[PFC\/tags\/工作\|工作\]\]"\]/);
    assert.match(c1, /project: "\[\[PFC\/projects\/写作\|写作\]\]"/);
    assert.match(c1, /parent: "\[\[PFC\/items\/p1\|父任务\]\]"/);
    assert.match(c1, /tags: \["\[\[PFC\/tags\/阅读\|阅读\]\]"\]/);
    // 项目 md 的标签属性同样链接到标签 md
    const proj = app._files.get('PFC/projects/写作.md');
    assert.match(proj, /tags:\s*\n\s*- "\[\[PFC\/tags\/工作\|工作\]\]"/);
    // 原任务数据不受影响
    assert.ok(app._files.get('PFC/Todo.md').includes('"project":"写作"'));
    assert.deepEqual(entities.normalizeProjectTags(['#工作']), ['工作']);
  } finally {
    await env.cleanup();
  }
});

test('V010-54 同名或清理后同 slug 的项目/标签分配唯一 md 文件名，任务链接指向实际文件', async () => {
  // 1) 同名项目在设置规范化时去重，不会产生两个同名项目 md
  const deduped = entities.normalizeProjectEntities([
    { name: '写作', color: 'blue' },
    { name: '写作', color: 'red' },
  ]);
  assert.equal(deduped.length, 1);
  assert.equal(deduped[0].color, 'blue');

  // 2) 不同项目名清理非法字符后同 slug：分配 a_b.md 与 a_b-2.md，避免 Obsidian 重名覆盖
  const env = await openPlugin({
    files: {
      'PFC/Todo.md': taskLine({ id: 't1', title: '链接冲突项目任务', project: 'a:b' }) + '\n',
    },
    pluginData: {
      defaultTagsSeeded: true,
      projectEntities: [
        { name: 'a/b', color: 'blue' },
        { name: 'a:b', color: 'red' },
      ],
      tagEntities: [
        { name: 'x/y', color: 'blue' },
        { name: 'x:y', color: 'red' },
      ],
    },
  });
  try {
    const { app } = env;
    await flush(4);
    const first = app._files.get('PFC/projects/a_b.md');
    const second = app._files.get('PFC/projects/a_b-2.md');
    assert.ok(first && second, '两个项目各有独立 md 文件');
    assert.match(first, /name: "a\/b"/);
    assert.match(second, /name: "a:b"/);
    assert.ok(app._files.has('PFC/tags/x_y.md') && app._files.has('PFC/tags/x_y-2.md'), '标签同样不重名覆盖');
    const item = app._files.get('PFC/items/t1.md');
    assert.match(item, /project: "\[\[PFC\/projects\/a_b-2\|a:b\]\]"/, '任务 md 链接指向第二个项目的真实 md');
    // 工具函数自检
    assert.equal(entityLinks.unwrapObsidianLink('[[PFC/projects/a_b-2|a:b]]'), 'a:b');
    assert.equal(entityLinks.unwrapObsidianLink('[[PFC/tags/工作]]'), '工作');
  } finally {
    await env.cleanup();
  }
});