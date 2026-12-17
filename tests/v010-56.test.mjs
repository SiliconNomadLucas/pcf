// V010-56：项目标签改为参考 Plan-To-Day 列表标签的多选网格（编辑项目 / 创建项目），点击即多选自动保存。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { click, flush, inputText, openPlugin } from './helpers/plugin-harness.mjs';

test('V010-56 编辑项目：标签改为多选网格，点击即时保存并保持弹窗打开，再次点击取消', async () => {
  const env = await openPlugin({
    files: { 'PFC/Todo.md': '' },
    pluginData: {
      defaultTagsSeeded: true,
      projectEntities: [
        { name: '写作', color: 'blue', archived: false, status: 'active', tags: ['旧'] },
      ],
      tagEntities: [
        { name: '工作', color: 'blue', category: 'domain', icon: 'briefcase' },
        { name: '设计', color: 'green', category: 'topic' },
        { name: '阅读', color: 'purple', category: 'topic' },
      ],
    },
  });
  try {
    const { root, win, app } = env;
    click(root.querySelector('[data-action="open-edit-entity"][data-kind="project"][data-name="写作"]'), win);
    await flush(3);
    const dialog = root.querySelector('[data-role="entity-dialog"][data-kind="project"][data-mode="single"]');
    assert.ok(dialog);
    const field = dialog.querySelector('[data-role="entity-tags-field"]');
    assert.ok(field, '有独立标签字段区域');
    assert.ok(field.querySelector('[data-role="project-tag-picker"]'), '显示标签多选网格');
    assert.equal(field.querySelector('input[type="text"]'), null, '不再使用手输文本框');
    const opts = [...field.querySelectorAll('[data-action="entity-tag-toggle"]')];
    assert.deepEqual(opts.map((b) => b.dataset.tag).sort(), ['工作', '旧', '设计', '阅读'].sort(), '选项含已有标签与当前项目自定义标签');
    const opt = (name) => dialog.querySelector(`[data-action="entity-tag-toggle"][data-tag="${name}"]`);
    assert.ok(opt('旧').classList.contains('is-selected'), '已选标签高亮');
    assert.equal(opt('旧').getAttribute('aria-pressed'), 'true');
    assert.equal(opt('工作').classList.contains('is-selected'), false);

    // 点击「工作」：立即保存并保持弹窗打开
    click(opt('工作'), win);
    await flush(6);
    assert.ok(root.querySelector('[data-role="entity-dialog"][data-kind="project"][data-mode="single"]'), '弹窗保持打开');
    let entity = app._settings().projectEntities.find((e) => e.name === '写作');
    assert.deepEqual(entity.tags, ['旧', '工作']);
    assert.equal(opt('工作').classList.contains('is-selected'), true);
    assert.equal(opt('工作').getAttribute('aria-pressed'), 'true');
    assert.ok(opt('工作').querySelector('.pfc-tag-picker__option-check'), '选中显示勾选图标');
    let mirror = app._files.get('PFC/projects/写作.md');
    assert.match(mirror, /- "\[\[PFC\/tags\/工作\|工作\]\]"/);
    assert.match(mirror, /- "\[\[PFC\/tags\/旧\|旧\]\]"/);

    // 再点「旧」取消选择：立即保存
    click(opt('旧'), win);
    await flush(6);
    entity = app._settings().projectEntities.find((e) => e.name === '写作');
    assert.deepEqual(entity.tags, ['工作']);
    assert.equal(opt('旧').classList.contains('is-selected'), false);
    assert.equal(opt('旧').querySelector('.pfc-tag-picker__option-check'), null);
    mirror = app._files.get('PFC/projects/写作.md');
    assert.doesNotMatch(mirror, /旧/);
  } finally {
    await env.cleanup();
  }
});

test('V010-56 创建项目：标签多选网格点选后保存到项目设置与 Markdown', async () => {
  const env = await openPlugin({
    files: { 'PFC/Todo.md': '' },
    pluginData: {
      defaultTagsSeeded: true,
      projectEntities: [{ name: '写作', color: 'blue', archived: false, status: 'active' }],
      tagEntities: [
        { name: '工作', color: 'blue', category: 'domain' },
        { name: '设计', color: 'green', category: 'topic' },
      ],
    },
  });
  try {
    const { root, win, app } = env;
    click(root.querySelector('[data-sidebar-section="projects"] [data-action="open-create-project"]'), win);
    await flush(3);
    const dialog = root.querySelector('[data-role="project-create-dialog"]');
    assert.ok(dialog);
    const field = dialog.querySelector('[data-role="project-create-tags-field"]');
    assert.ok(field);
    assert.equal(field.querySelector('input[type="text"]'), null, '不再使用手输文本框');
    assert.equal(field.querySelector('[data-project-create-tags]').type, 'hidden');
    inputText(root, '[data-project-create-name]', '多标签项目', win);
    click(field.querySelector('[data-action="project-create-tag-toggle"][data-tag="工作"]'), win);
    await flush(2);
    const workBtn = dialog.querySelector('[data-action="project-create-tag-toggle"][data-tag="工作"]');
    assert.equal(workBtn.classList.contains('is-selected'), true);
    assert.equal(dialog.querySelector('[data-project-create-tags]').value, '工作');
    click(dialog.querySelector('[data-action="project-create-tag-toggle"][data-tag="设计"]'), win);
    await flush(2);
    assert.equal(dialog.querySelector('[data-project-create-tags]').value, '工作 设计');
    // 点击取消后再选，验证切换
    click(dialog.querySelector('[data-action="project-create-tag-toggle"][data-tag="工作"]'), win);
    await flush(2);
    assert.equal(dialog.querySelector('[data-project-create-tags]').value, '设计');
    click(dialog.querySelector('[data-action="project-create-tag-toggle"][data-tag="工作"]'), win);
    await flush(2);
    click(root.querySelector('[data-action="save-project-create"]'), win);
    await flush(6);
    const entity = app._settings().projectEntities.find((e) => e.name === '多标签项目');
    assert.ok(entity);
    assert.deepEqual(entity.tags, ['设计', '工作']);
    const mirror = app._files.get('PFC/projects/多标签项目.md');
    assert.match(mirror, /- "\[\[PFC\/tags\/设计\|设计\]\]"/);
    assert.match(mirror, /- "\[\[PFC\/tags\/工作\|工作\]\]"/);
  } finally {
    await env.cleanup();
  }
});