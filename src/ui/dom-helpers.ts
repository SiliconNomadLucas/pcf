// DOM 基础工具（不依赖 Obsidian API，便于 jsdom / 纯 Node 单测）。
export function createEl<K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K,
  options?: { cls?: string; text?: string; attrs?: Record<string, string> },
): HTMLElementTagNameMap[K] {
  const node = doc.createElement(tag);
  if (options?.cls) node.className = options.cls;
  if (options?.text !== undefined) node.textContent = options.text;
  if (options?.attrs) {
    for (const [key, value] of Object.entries(options.attrs)) node.setAttribute(key, value);
  }
  return node;
}

/** 项目/标签可选图标（Lucide 图标名，风格对齐 Plan-To-Day 的图标选择器）。 */
export const ENTITY_ICON_LIBRARY: readonly string[] = [
  'book', 'book-open', 'library', 'book-marked', 'newspaper',
  'film', 'clapperboard', 'video', 'tv', 'popcorn',
  'music', 'headphones', 'mic', 'radio', 'disc-3',
  'map-pin', 'map', 'globe', 'compass', 'plane',
  'shopping-cart', 'shopping-basket', 'shopping-bag', 'store', 'tag', 'utensils', 'chef-hat', 'cooking-pot', 'coffee', 'cake',
  'home', 'sofa', 'bed', 'lamp', 'washing-machine',
  'heart-pulse', 'activity', 'stethoscope', 'pill', 'hospital',
  'dumbbell', 'footprints', 'bike', 'timer', 'trophy',
  'briefcase', 'building-2', 'clipboard-list', 'kanban', 'list-checks',
  'gamepad-2', 'swords', 'joystick', 'dice-5',
  'piggy-bank', 'banknote', 'coins', 'calculator', 'receipt',
  'users', 'user-round', 'heart-handshake', 'message-circle', 'phone',
  'repeat', 'calendar-check', 'check-check', 'circle-check', 'alarm-clock',
  'star', 'heart', 'flag', 'lightbulb', 'target', 'rocket', 'palette', 'sun',
];

export function attrValue(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

export function readValue(el: Element): string {
  return typeof (el as HTMLInputElement).value === 'string' ? (el as HTMLInputElement).value : '';
}

export function controlValue(el: Element): string {
  return readValue(el);
}