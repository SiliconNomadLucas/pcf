// Obsidian 图标辅助；纯 DOM/格式化函数见 dom-helpers.ts 与 format-helpers.ts，
// 这里统一 re-export，保持 pfc-todo-view.ts 的单入口导入简洁。
import { setIcon } from 'obsidian';
import { normalizeEntityIcon } from '../domain/entities';
import { createEl } from './dom-helpers';

export * from './dom-helpers';
export * from './format-helpers';

export function createIcon(doc: Document, name: string, cls = 'pfc-icon'): HTMLElement {
  const span = createEl(doc, 'span', { cls, attrs: { 'aria-hidden': 'true' } });
  setIcon(span, name);
  return span;
}

/** 图标渲染：只渲染 Lucide 图标（旧 emoji 值会先映射为对应 Lucide 名称，非法值忽略）。 */
export function appendEntityIcon(
  doc: Document,
  parent: HTMLElement,
  icon: string | null,
  lucideCls: string,
): void {
  if (!icon) return;
  const lucide = normalizeEntityIcon(icon);
  if (!lucide) return;
  parent.appendChild(createIcon(doc, lucide, lucideCls));
}