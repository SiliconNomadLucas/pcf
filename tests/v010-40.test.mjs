// V010-40：所有弹窗统一为同一套 SP 风格视觉（20px 内边距 / 14px 圆角 / 17px 标题 / SP 弹窗单层内边距）。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';

test('V010-40 弹窗视觉统一：通用模态与 SP 弹窗共享圆角/内边距/标题规格', () => {
  const css = readFileSync(new URL('../styles.css', import.meta.url), 'utf8');
  assert.match(css, /\.pfc-app \.pfc-modal__card,\s*\.pfc-app \.pfc-modal__card--wide \{[^}]*padding: 20px !important;[^}]*border-radius: 14px !important;/s);
  assert.match(css, /\.pfc-app \.pfc-modal__title \{[^}]*font-size: 17px !important;[^}]*font-weight: 650 !important;/s);
  assert.match(css, /\.pfc-app \.pfc-modal__card\.pfc-sp-dialog \{[^}]*padding: 0 !important;[^}]*border-radius: 14px !important;/s, 'SP 弹窗由内部区块负责内边距，避免双层 padding');
  assert.match(css, /\.pfc-app \.pfc-modal__actions \{[^}]*border-top: 1px solid var\(--background-modifier-border\)/s, '弹窗底栏统一分隔线');
});