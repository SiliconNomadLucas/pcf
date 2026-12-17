import test from 'node:test';
import assert from 'node:assert/strict';
import { click, flush, inputText, openPlugin } from './helpers/plugin-harness.mjs';

const TODO = `# Todo

- [ ] 写周报 #工作 ⏳ ${new Date().toISOString().slice(0, 10)}
`;

test('默认标签：首次加载初始化三类默认标签（领域 8 / 属性 5 / 主题 7）并写入 data.json', async () => {
  const { app, root, cleanup } = await openPlugin({
    files: { 'PFC/Todo.md': TODO },
    pluginData: { defaultTagsSeeded: false },
  });
  try {
    const entities = app._settings().tagEntities ?? [];
    const byCategory = (cat) => entities.filter((e) => e.category === cat).map((e) => e.name);
    assert.deepEqual(byCategory('domain'), [
      '职业发展',
      '个人事业',
      '学习认知',
      '健康生活',
      '财务管理',
      '人际关系',
      '生活管理',
      '休闲娱乐',
    ]);
    assert.deepEqual(byCategory('attribute'), ['重要', '紧急', '高优先级', '中优先级', '低优先级']);
    assert.deepEqual(byCategory('topic'), ['习惯', '纪念日', '生日', '购物车', '书籍', '电影', '旅行']);
    assert.equal(entities.length, 20);
    assert.equal(app._pluginData.defaultTagsSeeded, true);
    assert.equal(app._pluginData.priorityTagsMigrated, true);

    const domainItems = root.querySelectorAll('[data-tag-group="domain"] [data-action="select-tag"]');
    const attributeItems = root.querySelectorAll('[data-tag-group="attribute"] [data-action="select-tag"]');
    const topicItems = root.querySelectorAll('[data-tag-group="topic"] [data-action="select-tag"]');
    assert.equal(domainItems.length, 8);
    assert.equal(attributeItems.length, 5);
    assert.equal(topicItems.length, 7);
    assert.ok(root.querySelector('[data-tag-group="domain"] .pfc-tag-group__label').textContent.includes('领域标签'));
    assert.ok(root.querySelector('[data-tag-group="attribute"] .pfc-tag-group__label').textContent.includes('属性标签'));
    assert.ok(root.querySelector('[data-tag-group="topic"] .pfc-tag-group__label').textContent.includes('主题标签'));
    assert.equal(
      root.querySelector('[data-action="select-tag"][data-tag="职业发展"]').dataset.tagCategory,
      'domain',
    );
    assert.equal(root.querySelector('[data-action="select-tag"][data-tag="重要"]').dataset.tagCategory, 'attribute');
    assert.equal(root.querySelector('[data-action="select-tag"][data-tag="习惯"]').dataset.tagCategory, 'topic');
  } finally {
    await cleanup();
  }
});

test('默认标签可删除：删除后从设置与侧栏移除，重新加载不会自动补回', async () => {
  const first = await openPlugin({
    files: { 'PFC/Todo.md': TODO },
    pluginData: { defaultTagsSeeded: false, tagEntities: [{ name: '职业发展', color: 'blue', category: 'domain' }] },
  });
  let savedData;
  try {
    const { app, root, win, cleanup } = first;
    // 已有同名标签不重复创建，仅补齐缺失的默认标签与类型
    assert.equal(app._settings().tagEntities.filter((e) => e.name === '职业发展').length, 1);
    assert.equal(app._settings().tagEntities.length, 20);

    click(root.querySelector('[data-action="open-edit-entity"][data-kind="tag"][data-name="职业发展"]'), win);
    await flush(2);
    const dialog = root.querySelector('[data-role="entity-dialog"][data-mode="single"]');
    const row = dialog.querySelector('.pfc-entity-row[data-entity-name="职业发展"]');
    assert.ok(row, '单实体编辑弹窗显示默认标签');
    click(row.querySelector('[data-action="entity-delete"]'), win);
    await flush(6);
    assert.equal(
      app._settings().tagEntities.some((e) => e.name === '职业发展'),
      false,
      '默认标签已从 tagEntities 删除',
    );
    assert.equal(root.querySelector('[data-action="select-tag"][data-tag="职业发展"]'), null);
    assert.equal(
      root.querySelectorAll('[data-tag-group="domain"] [data-action="select-tag"]').length,
      7,
      '领域标签分组少了一个',
    );
    savedData = app._pluginData;
    await cleanup();
  } catch (err) {
    await first.cleanup();
    throw err;
  }

  const second = await openPlugin({
    files: { 'PFC/Todo.md': TODO },
    pluginData: savedData,
  });
  try {
    assert.equal(
      second.app._settings().tagEntities.some((e) => e.name === '职业发展'),
      false,
      '重新加载后删除的默认标签不会自动补回',
    );
  } finally {
    await second.cleanup();
  }
});

test('标签类型：编辑弹窗可改类型并同步侧栏分组，创建标签弹窗可选择类型', async () => {
  const { app, root, win, cleanup } = await openPlugin({
    files: { 'PFC/Todo.md': TODO },
    pluginData: { defaultTagsSeeded: false },
  });
  try {
    // 编辑弹窗：把“生日”从主题改为领域
    click(root.querySelector('[data-action="open-edit-entity"][data-kind="tag"][data-name="生日"]'), win);
    await flush(2);
    const dialog = root.querySelector('[data-role="entity-dialog"][data-mode="single"]');
    const birthdayRow = dialog.querySelector('.pfc-entity-row[data-entity-name="生日"]');
    assert.equal(birthdayRow.querySelector('[data-entity-category]').value, 'topic');
    birthdayRow.querySelector('[data-entity-category]').value = 'domain';
    birthdayRow.querySelector('[data-entity-category]').dispatchEvent(new win.Event('change', { bubbles: true }));
    await flush(4);
    assert.equal(app._settings().tagEntities.find((e) => e.name === '生日').category, 'domain');
    assert.ok(root.querySelector('[data-role="entity-dialog"][data-mode="single"]'), '自动保存不关闭编辑弹窗');
    click(root.querySelector('[data-role="entity-dialog"] [data-action="close-entity-dialog"]'), win);
    await flush(2);
    assert.equal(root.querySelector('[data-role="entity-dialog"]'), null, '关闭按钮关闭编辑弹窗');
    assert.equal(root.querySelector('[data-action="select-tag"][data-tag="生日"]').dataset.tagCategory, 'domain');
    assert.equal(root.querySelectorAll('[data-tag-group="domain"] [data-action="select-tag"]').length, 9);

    // 创建标签弹窗：选择“属性标签”类型
    click(root.querySelector('[data-action="open-create-tag"]'), win);
    await flush(2);
    assert.ok(root.querySelector('[data-role="tag-dialog"]'));
    const activeBefore = root.querySelector('.pfc-tag-category-option.is-active');
    assert.equal(activeBefore.dataset.category, 'topic', '默认选中主题标签');
    click(root.querySelector('[data-action="tag-dialog-category"][data-category="attribute"]'), win);
    await flush(2);
    inputText(root, '[data-tag-dialog-name]', '自定义属性', win);
    click(root.querySelector('[data-action="save-tag-dialog"]'), win);
    await flush(4);
    const created = app._settings().tagEntities.find((e) => e.name === '自定义属性');
    assert.ok(created);
    assert.equal(created.category, 'attribute');
    assert.equal(
      root.querySelector('[data-action="select-tag"][data-tag="自定义属性"]').dataset.tagCategory,
      'attribute',
    );
  } finally {
    await cleanup();
  }
});

test('顶栏与导航：右上角只有一个添加任务按钮，侧栏没有习惯入口', async () => {
  const { root, cleanup } = await openPlugin({
    files: { 'PFC/Todo.md': TODO },
    pluginData: { defaultTagsSeeded: true },
  });
  try {
    const header = root.querySelector('.pfc-toolbar');
    assert.equal(header.querySelectorAll('[data-action="open-add"]').length, 1);
    assert.equal(header.querySelector('.pfc-header__plus'), null);
    assert.ok(header.querySelector('.pfc-header__add[data-action="open-add"]'));
    const primaryLabels = Array.from(root.querySelectorAll('.pfc-nav > .pfc-nav-item .pfc-nav-item__label')).map(
      (el) => el.textContent,
    );
    assert.deepEqual(primaryLabels, ['今天', '收件箱', '规划表', '日程', '行程时间轴']);
  } finally {
    await cleanup();
  }
});