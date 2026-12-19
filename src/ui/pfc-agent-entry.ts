import { createEl, createIcon } from './view-helpers';

/** 今天视图右上角「Agent 建议」按钮（放在视图选项图标左侧，与列表操作同一组）。 */
export function createAgentToolbarButton(doc: Document, pendingCount: number): HTMLElement {
  const attrs = {
    type: 'button',
    'data-action': 'open-agent-panel',
    'data-role': 'open-agent-panel-btn',
    'data-tooltip': 'Agent 建议',
    'aria-label': 'Agent 建议',
    title: 'Agent 建议',
  };
  const btn = createEl(doc, 'button', { cls: 'pfc-icon-btn pfc-header__util', attrs });
  btn.appendChild(createIcon(doc, 'sparkles'));
  if (pendingCount > 0) {
    const title = `${pendingCount} 条待确认 Agent 建议`;
    btn.appendChild(createEl(doc, 'span', {
      cls: 'pfc-icon-btn__badge',
      text: String(pendingCount),
      attrs: { 'data-role': 'agent-toolbar-badge', 'aria-label': title, title },
    }));
  }
  return btn;
}

/** 同步侧栏入口与顶栏 Agent 按钮上的待确认徽标。 */
export function updateAgentPendingBadges(rootEl: HTMLElement, next: number): void {
  const title = `${next} 条待确认 Agent 建议`;
  const defs: [HTMLElement | null, string, string][] = [
    [rootEl.querySelector('[data-action="open-timeline"]'), 'pfc-nav-item__count pfc-timeline-entry__agent-count', 'timeline-agent-badge'],
    [rootEl.querySelector('[data-role="open-agent-panel-btn"]'), 'pfc-icon-btn__badge', 'agent-toolbar-badge'],
  ];
  for (const [btn, cls, role] of defs) {
    if (!btn) continue;
    const existing = btn.querySelector<HTMLElement>(`[data-role="${role}"]`);
    if (next <= 0) { existing?.remove(); continue; }
    if (existing) { existing.textContent = String(next); existing.title = title; existing.setAttribute('aria-label', title); continue; }
    btn.appendChild(createEl(btn.ownerDocument, 'span', {
      cls, text: String(next), attrs: { 'data-role': role, 'aria-label': title, title },
    }));
  }
}