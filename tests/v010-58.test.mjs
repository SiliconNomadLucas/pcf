// V010-58：移除顶栏撤销按钮、默认优先级标签改为高/中/低并迁移旧数据、统一顶栏图标颜色、规划表/日程隐藏视图选项
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { click, flush, openPlugin } from './helpers/plugin-harness.mjs';
import { loadTsModule } from './helpers/load-ts.mjs';

const entities = loadTsModule('src/domain/entities.ts');

test('V010-58 默认标签：优先级默认标签为高/中/低优先级，seed 生成 20 个默认标签', () => {
  const seeded = entities.seedDefaultTagEntities([]);
  const attrs = seeded.entities.filter((e) => e.category === 'attribute').map((e) => e.name);
  assert.deepEqual(attrs, ['重要', '紧急', '高优先级', '中优先级', '低优先级']);
  assert.ok(!seeded.entities.some((e) => e.name === '优先级'), '不再生成旧版单个「优先级」标签');
  assert.equal(seeded.entities.length, 20);
  assert.deepEqual(
    entities.PRIORITY_TAG_DEFINITIONS.map((d) => [d.name, d.color, d.category]),
    [
      ['高优先级', 'red', 'attribute'],
      ['中优先级', 'orange', 'attribute'],
      ['低优先级', 'blue', 'attribute'],
    ],
  );
  // 已有同名新标签时保留用户设置，仅补齐缺失项；旧标签被替换并保持原有位置
  const existing = [
    { name: '职业发展', color: 'blue', category: 'domain' },
    { name: '重要', color: 'red', category: 'attribute' },
    { name: '紧急', color: 'orange', category: 'attribute' },
    { name: '优先级', color: 'yellow', category: 'attribute' },
    { name: '中优先级', color: 'purple', category: 'attribute' },
    { name: '习惯', color: 'green', category: 'topic' },
  ];
  const migrated = entities.migrateLegacyPriorityTags(existing);
  assert.equal(migrated.changed, true);
  assert.deepEqual(migrated.entities.map((e) => e.name), ['职业发展', '重要', '紧急', '高优先级', '中优先级', '低优先级', '习惯']);
  assert.equal(migrated.entities.find((e) => e.name === '中优先级').color, 'purple', '已有新标签保留用户颜色');
  assert.equal(entities.migrateLegacyPriorityTags(migrated.entities).changed, false, '无旧标签时不重复迁移');
});

test('V010-58 旧版「优先级」标签加载时一次性迁移为高/中/低优先级，且删除后不自动补回', async () => {
  const legacyEntities = [
    { name: '职业发展', color: 'blue', category: 'domain' },
    { name: '重要', color: 'red', category: 'attribute' },
    { name: '紧急', color: 'orange', category: 'attribute' },
    { name: '优先级', color: 'yellow', category: 'attribute' },
    { name: '习惯', color: 'green', category: 'topic' },
  ];
  const first = await openPlugin({
    files: { 'PFC/Todo.md': '' },
    pluginData: { defaultTagsSeeded: true, tagEntities: legacyEntities },
  });
  let saved;
  let savedFiles;
  try {
    const { app, root } = first;
    const names = app._settings().tagEntities.map((e) => e.name);
    assert.ok(!names.includes('优先级'), '旧版优先级标签已移除');
    assert.deepEqual(
      app._settings().tagEntities.filter((e) => e.category === 'attribute').map((e) => e.name),
      ['重要', '紧急', '高优先级', '中优先级', '低优先级'],
    );
    assert.equal(app._pluginData.priorityTagsMigrated, true, '记录迁移完成');
    const attrSidebar = [...root.querySelectorAll('[data-tag-group="attribute"] [data-action="select-tag"]')].map(
      (b) => b.dataset.tag,
    );
    assert.deepEqual(attrSidebar, ['重要', '紧急', '高优先级', '中优先级', '低优先级']);
    assert.equal(root.querySelector('[data-action="select-tag"][data-tag="优先级"]'), null);
    // 模拟用户实际删除「高优先级」的 Markdown 镜像后再次加载
    savedFiles = { ...app._filesObject() };
    delete savedFiles['PFC/tags/高优先级.md'];
    saved = { ...app._pluginData };
  } finally {
    await first.cleanup();
  }
  const second = await openPlugin({ files: savedFiles, pluginData: saved });
  try {
    const names = second.app._settings().tagEntities.map((e) => e.name);
    assert.ok(!names.includes('高优先级'), '迁移只执行一次，删除后不会自动补回');
    assert.ok(names.includes('中优先级') && names.includes('低优先级'));
  } finally {
    await second.cleanup();
  }
});

test('V010-58 顶栏：移除撤销按钮，规划表/日程视图不显示视图选项，其他视图保留', async () => {
  const env = await openPlugin({ files: { 'PFC/Todo.md': '' } });
  try {
    const { root, win } = env;
    const header = () => root.querySelector('.pfc-toolbar');
    const actions = () => [...header().querySelectorAll('.pfc-header__action, .pfc-header__util')].map((b) => b.dataset.action);
    assert.ok(!actions().includes('global-undo'), '顶栏不再显示撤销按钮');
    assert.ok(header().querySelector('[data-action="open-add"]'), '绿色加号保留');
    assert.deepEqual(
      actions().filter((a) => ['open-focus', 'toggle-timer-selected', 'open-reminders'].includes(a)),
      ['open-focus', 'toggle-timer-selected', 'open-reminders'],
      '顶栏功能入口保留',
    );
    assert.ok(actions().includes('toggle-view-panel'), '普通视图有视图选项');
    // 打开视图选项面板后切到规划表：面板与按钮都隐藏
    click(header().querySelector('[data-action="toggle-view-panel"]'), win);
    await flush(2);
    assert.ok(root.querySelector('[data-role="view-panel"]'), '普通视图可打开视图选项面板');
    click(root.querySelector('[data-action="set-scope"][data-scope="planned"]'), win);
    await flush(3);
    assert.ok(!actions().includes('toggle-view-panel'), '规划表不显示视图选项按钮');
    assert.equal(root.querySelector('[data-role="view-panel"]'), null, '规划表不显示视图选项面板');
    click(root.querySelector('[data-action="set-scope"][data-scope="schedule"]'), win);
    await flush(3);
    assert.ok(!actions().includes('toggle-view-panel'), '日程不显示视图选项按钮');
    assert.equal(root.querySelector('[data-role="view-panel"]'), null, '日程不显示视图选项面板');
    click(root.querySelector('[data-action="set-scope"][data-scope="inbox"]'), win);
    await flush(3);
    assert.ok(actions().includes('toggle-view-panel'), '收件箱重新显示视图选项按钮');
    click(root.querySelector('[data-action="set-scope"][data-scope="all"]'), win);
    await flush(3);
    assert.ok(actions().includes('toggle-view-panel'), '全部视图显示视图选项按钮');
  } finally {
    await env.cleanup();
  }
});

test('V010-58 顶栏图标颜色统一：action 与 util 图标使用相同文字色', () => {
  const css = fs.readFileSync('dist/styles.css', 'utf8');
  const actionRule = css.match(/\.pfc-app button\.pfc-header__action\s*\{[^}]*\}/)?.[0] ?? '';
  const utilRule = css.match(/\.pfc-app button\.pfc-header__util\s*\{[^}]*\}/)?.[0] ?? '';
  assert.match(actionRule, /color:\s*var\(--pfc-text-muted\)/, 'action 图标使用 --pfc-text-muted');
  assert.match(utilRule, /color:\s*var\(--pfc-text-muted\)/, 'util 图标使用 --pfc-text-muted');
  assert.ok(!css.includes('.pfc-header__util[data-action="global-undo"]'), '撤销按钮专用分隔样式已清理');
});