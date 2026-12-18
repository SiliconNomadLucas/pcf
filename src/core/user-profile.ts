/**
 * 用户画像（关于我）数据模型：AI 对用户的长期认识，以 Markdown 存于 PFC/user。
 *
 * 设计参考个人 Agent 的记忆分层（Muses / Muse / Dot）：
 * - 稳定事实（画像、目标、偏好、节律、关系）与可追溯观察分开存放；
 * - 观察必须带日期、依据、置信度与确认状态，避免把一时猜测当成永久事实；
 * - 文件与 id 固定，正文用户可编辑，Agent 只增量改写对应文件；
 * - 敏感凭据与一次性任务不进入画像。
 */

import type { VaultFilePort } from './ports';

export const USER_PROFILE_SCHEMA_VERSION = 1;

export type UserProfileAccent = 'purple' | 'blue' | 'green' | 'orange' | 'pink';

export interface UserProfileDef {
  id: string;
  fileName: string;
  title: string;
  description: string;
  icon: string;
  accent: UserProfileAccent;
  /** 宽卡片（跨两列），用于篇幅较长的观察记录。 */
  wide?: boolean;
  sections: readonly string[];
}

export const USER_PROFILE_DEFS: readonly UserProfileDef[] = [
  {
    id: 'profile',
    fileName: '10-profile.md',
    title: '基本画像',
    description: '身份、角色、当前阶段与长期方向',
    icon: 'user-round',
    accent: 'purple',
    sections: ['身份与角色', '当前阶段', '长期方向', '重要背景'],
  },
  {
    id: 'goals',
    fileName: '20-goals.md',
    title: '目标与优先级',
    description: '长期目标、阶段性重点与取舍原则',
    icon: 'target',
    accent: 'orange',
    sections: ['长期目标', '当前重点', '正在推进', '暂不安排'],
  },
  {
    id: 'preferences',
    fileName: '30-preferences.md',
    title: '偏好与协作',
    description: '沟通方式、任务粒度、提醒与决策偏好',
    icon: 'heart-handshake',
    accent: 'pink',
    sections: ['沟通方式', '计划与任务粒度', '提醒与节奏', '不喜欢的方式'],
  },
  {
    id: 'routines',
    fileName: '40-routines.md',
    title: '生活节律',
    description: '作息、精力高峰与低谷、固定习惯与当前约束',
    icon: 'sun',
    accent: 'green',
    sections: ['典型作息', '精力高峰与低谷', '固定习惯', '当前约束'],
  },
  {
    id: 'relationships',
    fileName: '50-relationships.md',
    title: '关系与协作',
    description: '重要的人、协作方式与需要留意的边界',
    icon: 'users',
    accent: 'blue',
    sections: ['重要的人', '协作方式', '需要留意的边界'],
  },
  {
    id: 'observations',
    fileName: '60-observations.md',
    title: '观察与待确认',
    description: 'AI 从时间轴与互动中总结的观察、依据和置信度',
    icon: 'sparkles',
    accent: 'purple',
    wide: true,
    sections: ['待确认', '已确认', '已过时'],
  },
];

export const USER_PROFILE_README_FILE = 'README.md';

export function userProfileDir(baseDir: string): string {
  const clean = baseDir.replace(/\\/g, '/').replace(/\/+$/, '');
  return clean ? `${clean}/user` : 'user';
}

export function userProfilePath(dir: string, def: Pick<UserProfileDef, 'fileName'>): string {
  return `${dir.replace(/\/+$/, '')}/${def.fileName}`;
}

export function userProfileReadmePath(dir: string): string {
  return `${dir.replace(/\/+$/, '')}/${USER_PROFILE_README_FILE}`;
}

export interface ParsedUserMarkdown {
  meta: Record<string, string>;
  body: string;
  hasFrontmatter: boolean;
}

function unquote(value: string): string {
  const v = value.trim();
  if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) return v.slice(1, -1);
  return v;
}

/** 解析只含单行 `key: value` 的轻量 frontmatter，正文原样保留。 */
export function parseUserMarkdown(raw: string): ParsedUserMarkdown {
  const text = (raw ?? '').replace(/\r\n/g, '\n');
  if (!text.startsWith('---\n')) return { meta: {}, body: text, hasFrontmatter: false };
  const close = text.indexOf('\n---', 4);
  if (close < 0) return { meta: {}, body: text, hasFrontmatter: false };
  const head = text.slice(4, close);
  const meta: Record<string, string> = {};
  for (const line of head.split('\n')) {
    const idx = line.indexOf(':');
    if (idx <= 0) continue;
    const key = line.slice(0, idx).trim();
    if (!key) continue;
    meta[key] = unquote(line.slice(idx + 1));
  }
  let bodyStart = close + 4;
  if (text[bodyStart] === '\n') bodyStart += 1;
  return { meta, body: text.slice(bodyStart).replace(/^\n+/, ''), hasFrontmatter: true };
}

function escapeMetaValue(value: string): string {
  const v = value.replace(/\r?\n/g, ' ').trim();
  return /^[\w\u4e00-\u9fff .:/+-]+$/.test(v) && !v.startsWith(' ') && !v.endsWith(' ') ? v : `"${v.replace(/"/g, '\\"')}"`;
}

export function serializeUserMarkdown(
  def: Pick<UserProfileDef, 'id' | 'title'>,
  body: string,
  updated: string,
  previousMeta: Record<string, string> = {},
): string {
  const meta: Record<string, string> = {
    pfc_user: String(USER_PROFILE_SCHEMA_VERSION),
    id: def.id,
    title: def.title,
    updated,
    ...previousMeta,
  };
  meta.pfc_user = String(USER_PROFILE_SCHEMA_VERSION);
  meta.id = def.id;
  meta.title = def.title;
  meta.updated = updated;
  const order = ['pfc_user', 'id', 'title', 'updated'];
  const keys = [...order, ...Object.keys(meta).filter((k) => !order.includes(k))];
  const frontmatter = keys.map((k) => `${k}: ${escapeMetaValue(meta[k] ?? '')}`).join('\n');
  const cleanBody = (body ?? '').replace(/\r\n/g, '\n').replace(/^\n+/, '').trimEnd();
  return `---\n${frontmatter}\n---\n\n${cleanBody}\n`;
}

export interface UserProfileDocument {
  def: UserProfileDef;
  path: string;
  raw: string;
  meta: Record<string, string>;
  body: string;
  updated: string;
}

export function parseUserProfileDocument(def: UserProfileDef, path: string, raw: string): UserProfileDocument {
  const parsed = parseUserMarkdown(raw);
  return {
    def,
    path,
    raw,
    meta: parsed.meta,
    body: parsed.body,
    updated: parsed.meta.updated || '',
  };
}

/** 模板正文（无任何虚构事实，只给出可填写的小节骨架）。 */
export function buildTemplateBody(def: UserProfileDef): string {
  const lines: string[] = [`# ${def.title}`, '', `> ${def.description}。由 AI 持续归档，你可以直接修改或删除。`];
  for (const section of def.sections) {
    lines.push('', `## ${section}`, '', '- ');
  }
  return `${lines.join('\n')}\n`;
}

export function buildStarterUserProfile(def: UserProfileDef, today: string): string {
  return serializeUserMarkdown(def, buildTemplateBody(def), today);
}

export function buildUserProfileReadme(today: string): string {
  const rows = USER_PROFILE_DEFS.map((d) => `| \`${d.fileName}\` | ${d.title} | ${d.description} |`).join('\n');
  return `---
pfc_user: ${USER_PROFILE_SCHEMA_VERSION}
id: readme
title: PFC 用户画像约定
updated: ${today}
---

# PFC / user · AI 对你的认识

这里是 AI 与定时 Agent 了解你的长期上下文，也是你的「关于我」档案。插件左下角「关于我」直接读取并渲染本目录；你在插件内或任意编辑器中的修改都会写回这些 Markdown 文件，并由 Fast Note Sync 同步。

## 文件分工

| 文件 | 主题 | 内容 |
| --- | --- | --- |
${rows}

## Agent 更新约定

1. **只写长期有效的信息**：身份、目标、稳定偏好、生活节律、重要关系，以及有依据的观察；一次性任务、流水账和当天情绪不写入这里。
2. **保持结构稳定**：不重命名文件、不修改 frontmatter 的 \`pfc_user\` / \`id\`；更新时把 \`updated\` 改为当天日期（YYYY-MM-DD），正文按已有 \`##\` 小节增量修改，不整段推倒重写。
3. **事实与推测分开**：确定的信息写进对应主题文件；从时间轴或行为推断出的内容写进 \`60-observations.md\`，并标明状态、依据、来源与置信度。
4. **观察格式**：
   - \`- 待确认 · YYYY-MM-DD · 置信度：中 · 来源：timeline · 依据：PFC/trace/20261218.md · 观察内容\`
   - 用户确认后改为「已确认」，不再适用改为「已过时」或移到「已过时」小节，保留日期与依据便于追溯。
5. **尊重用户控制**：用户手动修改的内容优先；不要覆盖或删除用户手写但你不确定的条目；用户要求忘记某条信息时，直接删除对应条目或文件内容。
6. **敏感信息边界**：不记录密码、API Key、Token、证件号、银行卡、精确住址、完整聊天/录音原文；健康与关系信息只记录会影响安排的摘要。
7. **读入顺序**：安排待办或日程前，先读本目录全部文件与最近的 \`PFC/trace/YYYYMMDD.md\`，再结合任务与当天状态做最小调整。
`;
}

export interface EnsureUserProfileResult {
  dir: string;
  created: string[];
  files: UserProfileDocument[];
  /** 本次调用是否首次初始化了整个目录。 */
  initialized: boolean;
  readmePath: string;
}

export async function loadUserProfileDocuments(
  vaultFiles: VaultFilePort,
  dir: string,
): Promise<UserProfileDocument[]> {
  const out: UserProfileDocument[] = [];
  for (const def of USER_PROFILE_DEFS) {
    const path = userProfilePath(dir, def);
    const raw = await vaultFiles.read(path);
    if (raw === null || raw === undefined) continue;
    out.push(parseUserProfileDocument(def, path, raw));
  }
  return out;
}

/**
 * 打开「关于我」时确保档案存在：
 * - 目录内一份画像正文都没有时，创建 README 与六个固定模板文件（只创建，不覆盖已有文件）；
 * - 已有任意画像文件时只读取，不自动补回被用户删除的单个文件。
 */
export async function ensureUserProfileDocuments(
  vaultFiles: VaultFilePort,
  dir: string,
  today: string,
): Promise<EnsureUserProfileResult> {
  await vaultFiles.ensureDir(dir);
  const existing = await loadUserProfileDocuments(vaultFiles, dir);
  const created: string[] = [];
  const readmePath = userProfileReadmePath(dir);
  let initialized = false;
  if (existing.length === 0) {
    initialized = true;
    const readmeRaw = await vaultFiles.read(readmePath);
    if (readmeRaw === null || readmeRaw === undefined) {
      await vaultFiles.write(readmePath, buildUserProfileReadme(today));
      created.push(readmePath);
    }
    for (const def of USER_PROFILE_DEFS) {
      const path = userProfilePath(dir, def);
      await vaultFiles.write(path, buildStarterUserProfile(def, today));
      created.push(path);
    }
    return {
      dir,
      created,
      files: await loadUserProfileDocuments(vaultFiles, dir),
      initialized,
      readmePath,
    };
  }
  // 已有画像：若 README 被删除则不再擅自重建；返回现有文档。
  return { dir, created, files: existing, initialized, readmePath };
}

/** 去掉正文开头与卡片标题重复的一级标题，避免界面重复显示。 */
export function stripDuplicateHeading(body: string, title: string): string {
  const lines = (body ?? '').replace(/\r\n/g, '\n').split('\n');
  let i = 0;
  while (i < lines.length && !lines[i].trim()) i += 1;
  if (i < lines.length && /^#\s+/.test(lines[i]) && lines[i].replace(/^#\s+/, '').trim() === title.trim()) {
    lines.splice(0, i + 1);
    while (lines.length && !lines[0].trim()) lines.shift();
  }
  return lines.join('\n').trim();
}

/** 判断正文是否只有模板骨架（标题/引用/空列表项），用于展示“尚未归档”。 */
export function isTemplateOnlyBody(body: string): boolean {
  const meaningful = (body ?? '')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '' && !line.startsWith('#') && !line.startsWith('>') && !/^[-*+]\s*$/.test(line) && !/^\d+\.\s*$/.test(line));
  return meaningful.length === 0;
}

/** 统计观察档案中标记为「待确认」的条目数量（按行首的列表项）。 */
export function countPendingObservations(docs: readonly UserProfileDocument[]): number {
  const obs = docs.find((d) => d.def.id === 'observations');
  if (!obs) return 0;
  return obs.body.split('\n').filter((line) => /^\s*[-*+]\s+/.test(line) && line.includes('待确认')).length;
}