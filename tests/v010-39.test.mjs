// V010-39：视图「更多操作」菜单定位——紧贴触发按钮，右侧不足翻左/下方，按实测菜单尺寸校正包含块偏移。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openPlugin } from './helpers/plugin-harness.mjs';

function fakeMenu(rect) {
  return {
    style: { left: '8px', top: '8px' },
    getBoundingClientRect: () => rect,
  };
}

test('V010-39 视图更多操作菜单：紧贴按钮右侧、翻转到左侧与底部回弹', async () => {
  const env = await openPlugin({ files: { 'PFC/Todo.md': '' } });
  try {
    const view = env.view;
    const win = env.win;
    Object.defineProperty(win, 'innerWidth', { value: 1024, configurable: true });
    Object.defineProperty(win, 'innerHeight', { value: 768, configurable: true });

    // 包含块原点与视口偏移 12/50 时，仍应把菜单左边校正到按钮右侧 +6
    view.boardMenu = { boardId: 'b1', x: 0, y: 0, anchor: { left: 100, right: 120, top: 200, bottom: 222 } };
    const el = fakeMenu({ left: 32, top: 80, width: 232, height: 104 });
    view.alignBoardMenu(el);
    const originLeft = 32 - 8; // 12
    const originTop = 80 - 8; // 72
    const finalLeft = originLeft + parseFloat(el.style.left);
    const finalTop = originTop + parseFloat(el.style.top);
    assert.equal(finalLeft, 126, '菜单紧贴按钮右侧 6px');
    assert.equal(finalTop, 196, '菜单顶边与按钮顶边对齐（-4px）');

    // 右侧空间不足：翻到按钮左侧
    view.boardMenu = { boardId: 'b1', x: 0, y: 0, anchor: { left: 900, right: 920, top: 500, bottom: 522 } };
    const el2 = fakeMenu({ left: 32, top: 80, width: 232, height: 104 });
    view.alignBoardMenu(el2);
    assert.equal(originLeft + parseFloat(el2.style.left), 662, '右侧放不下时翻到左侧');
    assert.equal(originTop + parseFloat(el2.style.top), 496);

    // 两侧都放不下（窄视口）：落到按钮下方、对齐左边并夹在视口内
    Object.defineProperty(win, 'innerWidth', { value: 260, configurable: true });
    view.boardMenu = { boardId: 'b1', x: 0, y: 0, anchor: { left: 80, right: 100, top: 40, bottom: 62 } };
    const el3 = fakeMenu({ left: 8, top: 8, width: 232, height: 104 });
    view.alignBoardMenu(el3);
    assert.equal(parseFloat(el3.style.left), 20, '窄视口右边界夹紧（260 - 232 - 8）');
    assert.equal(parseFloat(el3.style.top), 66, '落在按钮下方 4px');
    view.boardMenu = null;
  } finally {
    await env.cleanup();
  }
});