// 侧栏宽度拖拽调整（持久化/键盘/双击重置/边界）与窄屏不覆盖任务列（CSS 契约 + 菜单开关）。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadTsModule } from './helpers/load-ts.mjs';
import { click, flush, openPlugin } from './helpers/plugin-harness.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const settingsMod = loadTsModule('src/core/settings.ts');
const {
  DEFAULT_SETTINGS,
  SIDEBAR_WIDTH_DEFAULT,
  SIDEBAR_WIDTH_MIN,
  SIDEBAR_WIDTH_MAX,
  clampSidebarWidth,
  normalizeSettings,
} = settingsMod;

function mouse(el, win, type, init = {}) {
  el.dispatchEvent(new win.MouseEvent(type, { bubbles: true, cancelable: true, ...init }));
}

test('设置模型：sidebarWidth 默认 196、范围 160–480、非法/越界收敛', () => {
  assert.equal(SIDEBAR_WIDTH_DEFAULT, 196);
  assert.equal(DEFAULT_SETTINGS.sidebarWidth, 196);
  assert.equal(SIDEBAR_WIDTH_MIN, 160);
  assert.equal(SIDEBAR_WIDTH_MAX, 480);
  assert.equal(normalizeSettings({ sidebarWidth: 300 }).sidebarWidth, 300);
  assert.equal(normalizeSettings({ sidebarWidth: 50 }).sidebarWidth, 160, '低于下限收敛'),
  assert.equal(normalizeSettings({ sidebarWidth: 999 }).sidebarWidth, 480, '高于上限收敛');
  assert.equal(normalizeSettings({ sidebarWidth: 'wide' }).sidebarWidth, 196, '非法回退默认');
  assert.equal(normalizeSettings({ sidebarWidth: NaN }).sidebarWidth, 196);
  assert.equal(clampSidebarWidth(244.6), 245);
});

test('导航栏拖拽调宽：手柄存在、拖动实时生效、松手持久化、越界钳制；重开保持', async () => {
  const env = await openPlugin();
  let saved;
  try {
    const { root: viewRoot, win, doc, app } = env;
    const resizer = viewRoot.querySelector('.pfc-sidebar__resizer');
    assert.ok(resizer, '侧栏右边缘存在拖拽手柄');
    assert.equal(resizer.getAttribute('role'), 'separator');
    assert.equal(resizer.getAttribute('aria-valuenow'), '196');
    assert.equal(viewRoot.style.getPropertyValue('--pfc-sidebar-width'), '196px');

    // 向右拖 60px → 256
    mouse(resizer, win, 'mousedown', { clientX: 196 });
    assert.ok(viewRoot.classList.contains('is-resizing-sidebar'));
    mouse(doc, win, 'mousemove', { clientX: 256 });
    await flush(2);
    assert.equal(viewRoot.style.getPropertyValue('--pfc-sidebar-width'), '256px', '拖动过程中实时生效');
    assert.equal(
      viewRoot.querySelector('.pfc-sidebar__resizer').getAttribute('aria-valuenow'),
      '256',
    );
    mouse(doc, win, 'mouseup');
    await flush(4);
    assert.equal(viewRoot.classList.contains('is-resizing-sidebar'), false, '松手结束拖拽态');
    assert.equal(app._pluginData.sidebarWidth, 256, '松手后持久化到设置 data.json');
    saved = app._pluginData;

    // 向左拖到底：钳制到最小 160
    const resizer2 = viewRoot.querySelector('.pfc-sidebar__resizer');
    mouse(resizer2, win, 'mousedown', { clientX: 256 });
    mouse(doc, win, 'mousemove', { clientX: -400 });
    await flush(2);
    assert.equal(viewRoot.style.getPropertyValue('--pfc-sidebar-width'), '160px');
    mouse(doc, win, 'mouseup');
    await flush(4);
    assert.equal(app._pluginData.sidebarWidth, 160);

    // 向右拖到底：钳制到最大 480
    const resizer3 = viewRoot.querySelector('.pfc-sidebar__resizer');
    mouse(resizer3, win, 'mousedown', { clientX: 160 });
    mouse(doc, win, 'mousemove', { clientX: 1200 });
    await flush(2);
    assert.equal(viewRoot.style.getPropertyValue('--pfc-sidebar-width'), '480px');
    mouse(doc, win, 'mouseup');
    await flush(4);
    assert.equal(app._pluginData.sidebarWidth, 480);
    saved = JSON.parse(JSON.stringify(app._pluginData));
  } finally {
    await env.cleanup();
  }

  // 重开：宽度保持（data.sidebarWidth=480）
  const env2 = await openPlugin({ pluginData: saved });
  try {
    assert.equal(env2.root.style.getPropertyValue('--pfc-sidebar-width'), '480px');
    assert.equal(env2.root.querySelector('.pfc-sidebar__resizer').getAttribute('aria-valuenow'), '480');
  } finally {
    await env2.cleanup();
  }
});

test('导航栏宽度键盘调整与双击重置：←/→ 每次 8px、Shift 32px、Home/双击回默认 196', async () => {
  const env = await openPlugin({ pluginData: { sidebarWidth: 300 } });
  try {
    const { root: viewRoot, win, app } = env;
    const resizer = () => viewRoot.querySelector('.pfc-sidebar__resizer');
    assert.equal(viewRoot.style.getPropertyValue('--pfc-sidebar-width'), '300px');
    viewRoot.style.getPropertyValue('--pfc-sidebar-width');

    // 键盘 ← 8px → 292
    viewRoot.querySelector('.pfc-sidebar__resizer').dispatchEvent(
      new win.KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }),
    );
    await flush(4);
    assert.equal(app._pluginData.sidebarWidth, 292);
    // 键盘 Shift+→ 32px → 324
    viewRoot.querySelector('.pfc-sidebar__resizer').dispatchEvent(
      new win.KeyboardEvent('keydown', { key: 'ArrowRight', shiftKey: true, bubbles: true, cancelable: true }),
    );
    await flush(4);
    assert.equal(app._pluginData.sidebarWidth, 324);
    // 双击重置 196
    mouse(viewRoot.querySelector('.pfc-sidebar__resizer'), win, 'dblclick');
    await flush(4);
    assert.equal(app._pluginData.sidebarWidth, 196);
    assert.equal(viewRoot.style.getPropertyValue('--pfc-sidebar-width'), '196px');
    // Home 在已调宽后回到默认（先拖到 260 再 Home）
    mouse(viewRoot.querySelector('.pfc-sidebar__resizer'), win, 'mousedown', { clientX: 196 });
    mouse(env.doc, win, 'mousemove', { clientX: 260 });
    mouse(env.doc, win, 'mouseup');
    await flush(4);
    assert.equal(app._pluginData.sidebarWidth, 260);
    viewRoot.querySelector('.pfc-sidebar__resizer').dispatchEvent(
      new win.KeyboardEvent('keydown', { key: 'Home', bubbles: true, cancelable: true }),
    );
    await flush(4);
    assert.equal(app._pluginData.sidebarWidth, 196);
    void resizer;
  } finally {
    await env.cleanup();
  }
});

test('窄面板布局：侧栏同层挤压不覆盖任务列（容器查询 @container pfc-pane，非 absolute/无 translateX，限宽 46cqw），菜单按钮可开关', async () => {
  const css = readFileSync(path.join(root, 'styles.css'), 'utf8');
  // 窄屏断点必须基于插件面板自身宽度（容器查询），而不是窗口宽度：Obsidian 左侧栏 + 文件树会占掉 ~350px
  assert.ok(css.includes('container-type: inline-size'), 'view-content 声明为尺寸容器');
  assert.ok(css.includes('container-name: pfc-pane'), '容器命名为 pfc-pane');
  const mediaStart = css.indexOf('@container pfc-pane (max-width: 760px)');
  assert.ok(mediaStart >= 0, '存在窄面板容器查询');
  let depth = 0;
  let end = -1;
  for (let j = css.indexOf('{', mediaStart); j < css.length; j += 1) {
    if (css[j] === '{') depth += 1;
    else if (css[j] === '}') {
      depth -= 1;
      if (depth === 0) {
        end = j;
        break;
      }
    }
  }
  const block = css.slice(mediaStart, end + 1);
  const compactBlock = block.replace(/[ \t\r\n]+/g, ' ');
  const sidebarStart = block.indexOf('.pfc-sidebar {');
  assert.ok(sidebarStart >= 0, '窄屏块包含 .pfc-sidebar 规则');
  const sidebarRule = block
    .slice(sidebarStart, block.indexOf('}', sidebarStart) + 1)
    .replace(/[ \t\r\n]+/g, ' ');
  assert.ok(sidebarRule.includes('position: relative'), '窄屏侧栏应是同层 relative 布局');
  assert.equal(sidebarRule.includes('position: absolute'), false, '窄屏侧栏不得 absolute 覆盖主区');
  assert.equal(sidebarRule.includes('translateX'), false, '窄屏侧栏不得位移覆盖任务列');
  assert.equal(sidebarRule.includes('box-shadow'), false, '不得以抽屉阴影覆盖主区');
  assert.ok(sidebarRule.includes('flex: 0 0 min(var(--pfc-sidebar-width), 46cqw)'));
  assert.ok(sidebarRule.includes('width: min(var(--pfc-sidebar-width), 46cqw)'));
  assert.ok(compactBlock.includes('.pfc-app:not(.is-mobile-sidebar-open) .pfc-sidebar'));
  assert.ok(
    compactBlock.includes('.pfc-app.is-mobile-sidebar-open:not(.is-sidebar-collapsed) .pfc-sidebar { display: flex; }'),
  );
  assert.ok(compactBlock.includes('.pfc-main { flex: 1 1 0; }'));

  const compactCss = css.replace(/[ \t\r\n]+/g, ' ');
  const resizerStart = css.indexOf('.pfc-sidebar__resizer {');
  assert.ok(resizerStart >= 0, '存在拖拽手柄样式');
  const resizerRule = css
    .slice(resizerStart, css.indexOf('}', resizerStart) + 1)
    .replace(/[ \t\r\n]+/g, ' ');
  assert.ok(resizerRule.includes('position: absolute'));
  assert.ok(resizerRule.includes('right: -3px'));
  assert.ok(resizerRule.includes('cursor: col-resize'));
  assert.ok(compactCss.includes('.pfc-app.is-resizing-sidebar .pfc-main { pointer-events: none; }'));

  const env = await openPlugin();
  try {
    const { root: viewRoot, win } = env;
    const menu = viewRoot.querySelector('.pfc-header__menu[data-action="toggle-sidebar"]');
    assert.ok(menu, '窄屏菜单按钮存在');
    click(menu, win);
    await flush(2);
    assert.ok(viewRoot.classList.contains('is-mobile-sidebar-open'), '菜单按钮展开导航栏');
    assert.ok(viewRoot.querySelector('.pfc-shell > .pfc-sidebar'), '侧栏仍是 .pfc-shell 直接子元素（同层 flex，不脱离文档流）');
    assert.ok(viewRoot.querySelector('.pfc-shell > .pfc-main'), '主区仍与侧栏并列');
    click(viewRoot.querySelector('.pfc-header__menu[data-action="toggle-sidebar"]'), win);
    await flush(2);
    assert.equal(viewRoot.classList.contains('is-mobile-sidebar-open'), false, '再次点击收起导航栏');
  } finally {
    await env.cleanup();
  }
});

test('窄面板详情栏：打开时同层挤压不覆盖任务列（含根状态类/关闭移除/容器查询 CSS 契约）', async () => {
  const css = readFileSync(path.join(root, 'styles.css'), 'utf8');
  // V010-24：详情栏挤压规则提升为全局（正常窗口也挤压），容器查询只负责侧栏收缩/窄屏限宽。
  const compactCss = css.replace(/[ \t\r\n]+/g, ' ');
  const baseStart = compactCss.indexOf('.pfc-app.is-drawer-open {');
  assert.ok(baseStart >= 0, '存在全局详情栏挤压根规则（不再只限窄窗口）');
  const baseEnd = compactCss.indexOf('}', baseStart);
  const baseRule = compactCss.slice(baseStart, baseEnd + 1);
  assert.ok(baseRule.includes('flex-direction: row'), '抽屉打开时根容器改为横向分栏');
  const shellStart = compactCss.indexOf('.pfc-app.is-drawer-open .pfc-shell {', baseStart);
  assert.ok(
    compactCss.slice(shellStart, compactCss.indexOf('}', shellStart) + 1).includes('flex: 1 1 0'),
    '任务主区同层收缩',
  );
  const layerStart = compactCss.indexOf('.pfc-app.is-drawer-open .pfc-drawer-layer {', baseStart);
  const layerRule = compactCss.slice(layerStart, compactCss.indexOf('}', layerStart) + 1);
  assert.ok(layerRule.includes('position: relative') && layerRule.includes('inset: auto'), '详情层改为同层 relative（脱离 absolute 覆盖）');
  assert.ok(
    layerRule.includes('flex: 0 0 min(var(--pfc-drawer-width, 360px), 42cqw)'),
    '详情栏限宽 42cqw（相对面板宽度而非窗口宽度），保留任务列空间',
  );
  const layerEnd = compactCss.indexOf('}', layerStart) + 1;
  const backdropStart = compactCss.indexOf('.pfc-app.is-drawer-open .pfc-drawer-backdrop {', baseStart);
  assert.ok(
    compactCss.slice(backdropStart, compactCss.indexOf('}', backdropStart) + 1).includes('display: none'),
    '遮罩隐藏，不覆盖任务列',
  );
  const drawerStart = compactCss.indexOf('.pfc-app.is-drawer-open .pfc-drawer {', baseStart);
  assert.ok(
    compactCss.slice(drawerStart, compactCss.indexOf('}', drawerStart) + 1).includes('position: relative'),
    '抽屉本体为同层布局',
  );
  assert.ok(layerEnd > 0);
  const cqStart = compactCss.indexOf('@container pfc-pane (max-width: 960px)');
  assert.ok(cqStart >= 0 && compactCss.indexOf('.pfc-app.is-drawer-open .pfc-sidebar {', cqStart) > cqStart, '窄面板容器查询仍负责压缩侧栏');

  const today = (() => {
    const d = new Date();
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  })();
  const todaySafe = today; // 仅用于构造可见任务；日界线 04:00 在凌晨可能落在昨天，这里直接用本地日期判断
  const env = await openPlugin({
    files: {
      'PFC/Todo.md': `- [ ] 详情覆盖测试 ⏳ ${todaySafe} %% pfc: {"pfc_id":"dr1","project":null,"priority":null,"scheduled":"${todaySafe}","due":null,"tags":[],"created":"2026-12-01T00:00:00.000Z","completedAt":null,"parent":null} %%\n`,
    },
    pluginData: { dayBoundary: '00:00' },
  });
  try {
    const { root: viewRoot, win } = env;
    assert.equal(viewRoot.classList.contains('is-drawer-open'), false, '初始未打开详情');
    click(viewRoot.querySelector('.pfc-task[data-task-id="dr1"] [data-action="toggle-detail"]'), win);
    await flush(2);
    assert.ok(viewRoot.querySelector('.pfc-drawer[data-task-id="dr1"]'), '详情抽屉打开');
    assert.ok(viewRoot.classList.contains('is-drawer-open'), '根容器带 is-drawer-open 状态类（窄屏据此改为同层挤压）');
    // 根子元素顺序：shell（任务列）在前、drawer-layer 在右，作为横向 flex 兄弟
    const children = Array.from(viewRoot.children);
    const shellIdx = children.findIndex((el) => el.classList.contains('pfc-shell'));
    const drawerIdx = children.findIndex((el) => el.classList.contains('pfc-drawer-layer'));
    assert.ok(shellIdx >= 0 && drawerIdx > shellIdx, 'shell 与详情层均为根容器直接子元素，详情层在右侧');
    assert.ok(viewRoot.querySelector('.pfc-shell > .pfc-main .pfc-task'), '任务列仍在 shell 内可见');
    // 关闭详情（Esc）→ 状态类移除
    viewRoot.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    await flush(2);
    assert.equal(viewRoot.querySelector('.pfc-drawer-layer'), null);
    assert.equal(viewRoot.classList.contains('is-drawer-open'), false, '关闭详情后移除状态类');
  } finally {
    await env.cleanup();
  }
});
