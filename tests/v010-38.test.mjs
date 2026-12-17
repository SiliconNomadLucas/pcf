// V010-38：所有界面图标只使用 Lucide，不再使用 emoji；旧 emoji 图标自动迁移。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { loadTsModule } from './helpers/load-ts.mjs';
import { click, flush, openPlugin } from './helpers/plugin-harness.mjs';

test('V010-38 图标规范化：仅保留 Lucide 名称，旧 emoji 映射为 Lucide，非法 emoji 置空', () => {
  const { normalizeEntityIcon, normalizeProjectEntities, normalizeTagEntities } = loadTsModule('src/domain/entities.ts');
  assert.equal(normalizeEntityIcon('book-open'), 'book-open');
  assert.equal(normalizeEntityIcon('calendar-check'), 'calendar-check');
  assert.equal(normalizeEntityIcon('🚀'), 'rocket');
  assert.equal(normalizeEntityIcon('⭐'), 'star');
  assert.equal(normalizeEntityIcon('🍕'), '');
  assert.equal(normalizeEntityIcon('<script>'), '');
  const projects = normalizeProjectEntities([{ name: 'P', color: 'blue', archived: false, icon: '🍕' }]);
  assert.equal(projects[0].icon, undefined);
  const tags = normalizeTagEntities([{ name: 'T', color: 'red', icon: '⚡' }]);
  assert.equal(tags[0].icon, 'zap');
});

test('V010-38 标签弹窗快捷图标使用 Lucide SVG，emoji 输入被拒绝或迁移，界面无 emoji', async () => {
  const env = await openPlugin({ files: { 'PFC/Todo.md': '' }, pluginData: { defaultTagsSeeded: true } });
  try {
    const { root, win, app } = env;
    click(root.querySelector('[data-action="open-create-tag"]'), win);
    await flush(2);
    const dlg = root.querySelector('[data-role="tag-dialog"]');
    assert.ok(dlg);
    const picks = dlg.querySelectorAll('[data-action="tag-dialog-icon-pick"]');
    assert.ok(picks.length >= 6);
    for (const pick of picks) {
      const name = pick.dataset.icon;
      assert.match(name, /^[a-z][a-z0-9-]*$/, '快捷图标 data-icon 必须是 Lucide 名称');
      assert.ok(pick.querySelector(`[data-icon="${name}"]`), '快捷按钮内渲染 Lucide SVG');
    }
    assert.equal(/emoji/i.test(dlg.querySelector('[data-tag-dialog-icon]').getAttribute('placeholder') ?? ''), false);
    assert.equal(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{26FF}\u{2705}\u{274C}\u{2728}\u{2764}\u{FE0F}]/u.test(dlg.textContent), false, '弹窗无 emoji 文本');

    // 输入未知 emoji：拒绝保存并给出提示
    const nameInput = dlg.querySelector('[data-tag-dialog-name]');
    nameInput.value = '旅行';
    nameInput.dispatchEvent(new win.Event('input', { bubbles: true }));
    const iconInput = dlg.querySelector('[data-tag-dialog-icon]');
    iconInput.value = '🍕';
    click(dlg.querySelector('[data-action="save-tag-dialog"]'), win);
    await flush(4);
    assert.ok(root.querySelector('[data-role="tag-dialog"]'), '非法 emoji 不保存');
    assert.match(root.querySelector('[data-role="tag-dialog"]').textContent, /Lucide 图标名/);

    // 输入旧 emoji：自动迁移为等价 Lucide 名称
    const dlg2 = root.querySelector('[data-role="tag-dialog"]');
    dlg2.querySelector('[data-tag-dialog-icon]').value = '⚡';
    click(dlg2.querySelector('[data-action="save-tag-dialog"]'), win);
    await flush(6);
    const created = app._settings().tagEntities.find((e) => e.name === '旅行');
    assert.ok(created);
    assert.equal(created.icon, 'zap');
  } finally {
    await env.cleanup();
  }
});

test('V010-38 源码守卫：TODO 视图与设置页不再包含 emoji 图标字符', () => {
  const emoji = /[\u{1F000}-\u{1FAFF}\u{2600}-\u{26FF}\u{2705}\u{274C}\u{2728}\u{2764}\u{FE0F}]/u;
  for (const file of ['src/ui/pfc-todo-view.ts', 'src/ui/pfc-setting-tab.ts']) {
    const text = readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
    const hit = text.split('\n').find((line) => emoji.test(line));
    assert.equal(hit, undefined, `${file} 不应再包含 emoji：${hit}`);
  }
});