/**
 * PFC/user 画像 -> Hub 安全摘要（纯函数）。
 *
 * 目的：让服务器 Agent 与每日规则计划读懂「AI 对你的认识」，同时控制隐私与体积：
 * - 只保留固定六篇画像文档的 id / title / updated / 小节标题 / 条目文本；
 * - 过滤模板空项、Markdown 修饰与引用说明，屏蔽 ≥9 位长数字；
 * - 每篇最多 8 个小节、每节 20 条、每条 200 字，总 JSON 不超过 24KB。
 */

import { USER_PROFILE_DEFS, type UserProfileDocument } from './user-profile';

export const PROFILE_CONTEXT_SCHEMA_VERSION = 1;
export const PROFILE_CONTEXT_MAX_BYTES = 24 * 1024;
export const PROFILE_MAX_SECTIONS_PER_DOC = 8;
export const PROFILE_MAX_ITEMS_PER_SECTION = 20;
export const PROFILE_MAX_ITEM_CHARS = 200;
export const PROFILE_MAX_HEADING_CHARS = 60;
export const PROFILE_MAX_TITLE_CHARS = 80;

export interface HubProfileSection {
  heading: string;
  items: string[];
}

export interface HubProfileDocument {
  id: string;
  title: string;
  updated: string;
  sections: HubProfileSection[];
}

export interface HubProfileContextPayload {
  schema_version: 1;
  generated_at: string;
  source: 'obsidian-plugin';
  documents: HubProfileDocument[];
}

function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, Math.max(1, max - 1))}…` : text;
}

/** 清洗单条画像文本：去 Markdown 修饰/链接/HTML，压缩空白，屏蔽长数字并截断。 */
export function cleanProfileItem(raw: string, maxChars = PROFILE_MAX_ITEM_CHARS): string {
  let text = String(raw ?? '').replace(/\r\n/g, '\n');
  text = text.replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1');
  text = text.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1');
  text = text.replace(/`([^`]+)`/g, '$1');
  text = text.replace(/<\/?[A-Za-z][^>]*>/g, ' ');
  text = text.replace(/^\s*(?:>\s*)+/, '');
  text = text.replace(/^\s*(?:[-*+]|\d+[.)])\s+/, '');
  text = text.replace(/^\[[ xX]\]\s*/, '');
  text = text.replace(/^#{1,6}\s+/, '');
  text = text.replace(/(\*\*|__|~~|\*|_)/g, '');
  text = text.replace(/\s+/g, ' ').trim();
  text = text.replace(/\d{9,}/g, '[已脱敏]');
  return truncate(text, maxChars);
}

function isPlaceholderItem(text: string): boolean {
  if (!text) return true;
  const bare = text.replace(/[。.,，、:：;；!！?？~～\-—_]+/g, '').trim();
  if (!bare) return true;
  return bare === '待补充' || bare === '暂无' || bare === '无' || bare === '略';
}

/** 解析画像正文为小节 -> 条目；忽略一级标题、引用说明、HTML 注释与分隔线。 */
export function parseProfileSections(body: string): HubProfileSection[] {
  const lines = String(body ?? '').replace(/\r\n/g, '\n').split('\n');
  const sections: HubProfileSection[] = [];
  let currentHeading = '';
  let currentItems: string[] = [];
  let inCodeFence = false;

  const flush = (): void => {
    const heading = cleanProfileItem(currentHeading, PROFILE_MAX_HEADING_CHARS);
    if (!heading || currentItems.length === 0) {
      currentHeading = currentHeading ? currentHeading : '';
      if (heading && currentItems.length === 0) currentHeading = '';
      currentItems = [];
      return;
    }
    sections.push({ heading, items: currentItems.slice(0, PROFILE_MAX_ITEMS_PER_SECTION) });
    currentHeading = '';
    currentItems = [];
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (/^```/.test(line)) {
      inCodeFence = !inCodeFence;
      continue;
    }
    if (inCodeFence) continue;
    if (!line) continue;
    if (/^<!--/.test(line) || /^-->$/.test(line)) continue;
    if (/^(?:---+|\*\*\*+|___+)$/.test(line)) continue;
    const headingMatch = /^(#{2,6})\s+(.+?)\s*$/.exec(line);
    if (headingMatch) {
      flush();
      currentHeading = headingMatch[2];
      continue;
    }
    if (/^#\s+/.test(line)) continue;
    if (/^>/.test(line)) continue;
    if (!currentHeading) continue;
    const cleaned = cleanProfileItem(line);
    if (!isPlaceholderItem(cleaned) && !currentItems.includes(cleaned)) currentItems.push(cleaned);
  }
  flush();
  return sections.slice(0, PROFILE_MAX_SECTIONS_PER_DOC);
}

function payloadBytes(payload: HubProfileContextPayload): number {
  return new TextEncoder().encode(JSON.stringify(payload)).length;
}

/** 构建可上传 Hub 的画像安全摘要；只包含已写入实质内容的文档。 */
export function buildProfileContextPayload(
  documents: readonly UserProfileDocument[],
  options: { now?: Date } = {},
): HubProfileContextPayload {
  const now = options.now ?? new Date();
  const byId = new Map<string, UserProfileDocument>();
  for (const doc of documents) {
    if (doc && doc.def && typeof doc.def.id === 'string') byId.set(doc.def.id, doc);
  }
  const out: HubProfileDocument[] = [];
  for (const def of USER_PROFILE_DEFS) {
    const doc = byId.get(def.id);
    if (!doc) continue;
    const sections = parseProfileSections(doc.body);
    if (sections.length === 0) continue;
    out.push({
      id: def.id,
      title: truncate(cleanProfileItem(doc.def.title || def.title, PROFILE_MAX_TITLE_CHARS), PROFILE_MAX_TITLE_CHARS),
      updated: cleanProfileItem(doc.updated || '', 20),
      sections,
    });
  }
  const payload: HubProfileContextPayload = {
    schema_version: PROFILE_CONTEXT_SCHEMA_VERSION,
    generated_at: now.toISOString(),
    source: 'obsidian-plugin',
    documents: out,
  };
  // 超限时从末尾条目逐步裁剪，保留前面的核心画像与目标。
  let guard = 2048;
  while (payload.documents.length > 0 && payloadBytes(payload) > PROFILE_CONTEXT_MAX_BYTES && guard > 0) {
    guard -= 1;
    const lastDoc = payload.documents[payload.documents.length - 1];
    const lastSection = lastDoc.sections[lastDoc.sections.length - 1];
    if (lastSection && lastSection.items.length > 0) {
      lastSection.items.pop();
      if (lastSection.items.length === 0) lastDoc.sections.pop();
    } else if (lastDoc.sections.length > 0) {
      lastDoc.sections.pop();
    } else {
      payload.documents.pop();
    }
  }
  return payload;
}