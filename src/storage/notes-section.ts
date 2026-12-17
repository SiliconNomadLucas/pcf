/**
 * 独立 Markdown 文件（任务事项 / 项目）中面向用户的「备注」区域工具。
 * 这些文件面向人和 agent 直接阅读/编辑：备注使用普通 Markdown 正文，而不是塞进 JSON 元数据。
 */

export const NOTES_SECTION_HEADING = '## 备注';
export const PROJECT_REVIEW_SECTION_HEADING = '## 项目复盘';

/** 项目完成回顾：始终给出可读的「## 项目复盘」区域，用户与 agent 都能直接编辑/阅读。 */
export function buildProjectReviewSection(reviewNote: string | null | undefined): string[] {
  const text = (reviewNote ?? '').replace(/\r\n?/g, '\n').trim();
  return [PROJECT_REVIEW_SECTION_HEADING, '', ...(text ? [text] : [])];
}

/** 从 Markdown 中提取 `## 备注` 区域的正文（到插件保留的 `## 项目复盘` 或文件末尾）；没有该区域返回 null。 */
export function extractNotesSection(markdown: string): string | null {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
  let start = -1;
  let inFence = false;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (/^\s*(`{3,}|~{3,})/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    if (/^##\s+备注\s*$/.test(line.trim())) {
      start = i + 1;
      break;
    }
  }
  if (start < 0) return null;
  let end = lines.length;
  inFence = false;
  for (let i = start; i < lines.length; i += 1) {
    const line = lines[i];
    if (/^\s*(`{3,}|~{3,})/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    // 备注允许写任意级别的 Markdown 标题（包括 # 一级标题）；仅遇到插件保留的「## 项目复盘」才视为区域结束
    if (/^##\s+项目复盘\s*$/.test(line.trim())) {
      end = i;
      break;
    }
  }
  return lines.slice(start, end).join('\n').trim();
}

/** 从项目 Markdown 中提取 `## 项目复盘` 区域正文（到插件保留的 `## 备注` 或文件末尾）；没有该区域返回 null。 */
export function extractProjectReviewSection(markdown: string): string | null {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
  let start = -1;
  let inFence = false;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (/^\s*(`{3,}|~{3,})/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    if (/^##\s+项目复盘\s*$/.test(line.trim())) {
      start = i + 1;
      break;
    }
  }
  if (start < 0) return null;
  let end = lines.length;
  inFence = false;
  for (let i = start; i < lines.length; i += 1) {
    const line = lines[i];
    if (/^\s*(`{3,}|~{3,})/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    // 复盘允许写任意级别的 Markdown 标题；仅遇到插件保留的「## 备注」才视为区域结束
    if (/^##\s+备注\s*$/.test(line.trim())) {
      end = i;
      break;
    }
  }
  return lines.slice(start, end).join('\n').trim();
}

/** 读取 frontmatter 里某个字段的字符串值（支持 JSON 引号形式与裸值）。 */
export function readFrontmatterField(markdown: string, key: string): string | null {
  const normalized = markdown.replace(/\r\n?/g, '\n');
  const fm = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(normalized);
  if (!fm) return null;
  const escape = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`^${escape}:\\s*(.+?)\\s*$`, 'm');
  const m = re.exec(fm[1]);
  if (!m) return null;
  const raw = m[1].trim();
  if (raw.startsWith('"')) {
    try {
      const v = JSON.parse(raw);
      return typeof v === 'string' ? v : null;
    } catch {
      return raw.slice(1, -1);
    }
  }
  if (raw.startsWith("'") && raw.endsWith("'")) return raw.slice(1, -1);
  return raw === '' || raw === 'null' ? null : raw;
}

/** 生成面向用户的备注区域（含标题与空行，方便直接编辑）。 */
export function buildNotesSection(notes: string | null | undefined): string[] {
  const text = String(notes ?? '').replace(/\r\n?/g, '\n').trim();
  return [NOTES_SECTION_HEADING, '', ...(text ? [text] : [])];
}