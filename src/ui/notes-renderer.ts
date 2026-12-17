// Markdown 备注的轻量渲染（任务详情 / 全屏备注编辑预览共用）。
// 支持标题、粗体/斜体/删除线/行内代码/链接/引用/无序与有序列表/清单/分割线；不执行 HTML。
import { createEl } from './dom-helpers';

export function renderNotesMarkdown(doc: Document, container: HTMLElement, notes: string): void {
  container.replaceChildren();
  if (!notes.trim()) {
    container.appendChild(createEl(doc, 'div', { cls: 'pfc-notes-preview__empty', text: '' }));
    return;
  }
  notes.split('\n').forEach((line, index) => {
    const appendInline = (parent: HTMLElement, text: string): void => {
      const re = /(\*\*[^*\n]+\*\*|\*[^*\n]+\*|`[^`\n]+`|\[[^\]\n]+\]\([^)\n]+\)|~~[^~\n]+~~)/g;
      let last = 0;
      let m: RegExpExecArray | null;
      while ((m = re.exec(text)) !== null) {
        if (m.index > last) parent.appendChild(doc.createTextNode(text.slice(last, m.index)));
        const tok = m[0];
        if (tok.startsWith('**') && tok.endsWith('**') && tok.length > 4) {
          parent.appendChild(createEl(doc, 'strong', { text: tok.slice(2, -2) }));
        } else if (tok.startsWith('~~') && tok.endsWith('~~') && tok.length > 4) {
          const del = doc.createElement('del');
          del.textContent = tok.slice(2, -2);
          parent.appendChild(del);
        } else if (tok.startsWith('`') && tok.endsWith('`') && tok.length > 2) {
          parent.appendChild(createEl(doc, 'code', { cls: 'pfc-note-inline-code', text: tok.slice(1, -1) }));
        } else if (tok.startsWith('[')) {
          const km = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(tok);
          const url = km ? km[2] : '';
          if (km && /^(https?|mailto|obsidian|file):/i.test(url)) {
            parent.appendChild(createEl(doc, 'a', { text: km[1], attrs: { href: url, target: '_blank', rel: 'noopener noreferrer' } }));
          } else {
            parent.appendChild(doc.createTextNode(km ? km[1] : tok));
          }
        } else if (tok.startsWith('*') && tok.endsWith('*') && tok.length > 2) {
          parent.appendChild(createEl(doc, 'em', { text: tok.slice(1, -1) }));
        } else {
          parent.appendChild(doc.createTextNode(tok));
        }
        last = m.index + tok.length;
      }
      if (last < text.length) parent.appendChild(doc.createTextNode(text.slice(last)));
    };
    const codeFence = /^\s*```/.exec(line);
    if (codeFence) {
      container.appendChild(createEl(doc, 'div', { cls: 'pfc-note-line pfc-note-line--code-fence', text: ' ' }));
      return;
    }
    if (/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(line)) {
      container.appendChild(createEl(doc, 'hr', { cls: 'pfc-note-line--hr' }));
      return;
    }
    const quote = /^\s*>\s?(.*)$/.exec(line);
    if (quote) {
      const row = createEl(doc, 'div', { cls: 'pfc-note-line pfc-note-line--quote' });
      appendInline(row, quote[1] ?? '');
      container.appendChild(row);
      return;
    }
    const cb = /^\s*[-*]\s+\[([ xX])\]\s?(.*)$/.exec(line);
    if (cb) {
      const checked = cb[1].toLowerCase() === 'x';
      const row = createEl(doc, 'div', { cls: 'pfc-note-line pfc-note-line--check' });
      row.appendChild(
        createEl(doc, 'button', {
          cls: `pfc-note-check${checked ? ' is-checked' : ''}`,
          text: checked ? '✓' : '',
          attrs: {
            type: 'button',
            'data-action': 'toggle-note-check',
            'data-line': String(index),
            'aria-pressed': checked ? 'true' : 'false',
            'aria-label': checked ? '取消完成清单项' : '完成清单项',
          },
        }),
      );
      const txt = createEl(doc, 'span', { cls: 'pfc-note-line__text' });
      appendInline(txt, cb[2] ?? '');
      row.appendChild(txt);
      container.appendChild(row);
      return;
    }
    const heading = /^\s{0,3}(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      const level = Math.min(6, Math.max(1, heading[1].length));
      const row = createEl(doc, 'div', { cls: `pfc-note-line pfc-note-line--h${level}` });
      appendInline(row, heading[2] ?? '');
      container.appendChild(row);
      return;
    }
    const bullet = /^\s*[-*+]\s+(.*)$/.exec(line);
    if (bullet) {
      const row = createEl(doc, 'div', { cls: 'pfc-note-line pfc-note-line--bullet' });
      row.appendChild(doc.createTextNode('• '));
      appendInline(row, bullet[1] ?? '');
      container.appendChild(row);
      return;
    }
    const ordered = /^\s*(\d+)\.\s+(.*)$/.exec(line);
    if (ordered) {
      const row = createEl(doc, 'div', { cls: 'pfc-note-line pfc-note-line--ordered' });
      row.appendChild(doc.createTextNode(`${ordered[1]}. `));
      appendInline(row, ordered[2] ?? '');
      container.appendChild(row);
      return;
    }
    if (!line.trim()) {
      container.appendChild(createEl(doc, 'div', { cls: 'pfc-note-line pfc-note-line--blank', text: ' ' }));
      return;
    }
    const row = createEl(doc, 'div', { cls: 'pfc-note-line' });
    appendInline(row, line);
    container.appendChild(row);
  });
}