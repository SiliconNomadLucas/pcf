import type { PluginServices } from '../core/ports';
import { PfcTimelinePanel } from './pfc-timeline-view';

/** 在今天视图内以浮层方式打开 Agent 建议弹窗，不切换主模块、不新建 Obsidian 标签页。 */
export class PfcAgentOverlay {
  private services: PluginServices;
  private onPendingChange: (count: number) => void;
  private host: HTMLElement | null = null;
  private panel: PfcTimelinePanel | null = null;

  constructor(services: PluginServices, onPendingChange: (count: number) => void) {
    this.services = services;
    this.onPendingChange = onPendingChange;
  }

  open(doc: Document): void {
    if (!this.host) {
      const host = doc.createElement('div');
      host.className = 'pfc-agent-overlay-host';
      host.setAttribute('data-role', 'agent-overlay-host');
      doc.body.appendChild(host);
      this.host = host;
      const panel = new PfcTimelinePanel(this.services, {
        embedded: true,
        agentOnly: true,
        onAgentPendingChange: (count) => this.onPendingChange(count),
        onAgentModalClose: () => this.close(),
      });
      this.panel = panel;
      void panel.mount(host);
    }
    this.panel?.openAgentModal();
  }

  close(): void {
    this.panel?.destroy();
    this.panel = null;
    this.host?.remove();
    this.host = null;
  }
}