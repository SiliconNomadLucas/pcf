import type { VaultFilePort } from '../core/ports';
import type { PfcSettings } from '../core/settings';
import { allocateUniqueSlug, obsidianLink, unwrapObsidianLink } from './entity-links';
import {
  buildNotesSection,
  buildProjectReviewSection,
  extractNotesSection,
  extractProjectReviewSection,
} from './notes-section';
import {
  normalizeProjectEntities,
  normalizeTagEntities,
  projectStatus,
  type ProjectEntity,
  type TagEntity,
} from '../domain/entities';

export const ENTITY_SCHEMA_VERSION = 2;

function baseDirOf(baseDir?: string): string {
  return (baseDir ?? 'PFC').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '') || 'PFC';
}

/** 项目设置中的每个项目对应的实际 md 文件路径（PFC/projects/<slug>.md），slug 冲突时自动加 -2/-3。 */
export function buildProjectMirrorPaths(settings: PfcSettings, baseDir = 'PFC'): Map<string, string> {
  const dir = `${baseDirOf(baseDir)}/projects`;
  const used = new Set<string>();
  const map = new Map<string, string>();
  for (const p of settings.projectEntities ?? []) {
    map.set(p.name, `${dir}/${allocateUniqueSlug(p.name, used)}.md`);
  }
  return map;
}

/** 标签设置中的每个标签对应的实际 md 文件路径（PFC/tags/<slug>.md）。 */
export function buildTagMirrorPaths(settings: PfcSettings, baseDir = 'PFC'): Map<string, string> {
  const dir = `${baseDirOf(baseDir)}/tags`;
  const used = new Set<string>();
  const map = new Map<string, string>();
  for (const t of settings.tagEntities ?? []) {
    const name = t.name.replace(/^#/, '');
    map.set(t.name, `${dir}/${allocateUniqueSlug(name, used)}.md`);
  }
  return map;
}

interface ParsedEntityFile {
  scalar: Map<string, string>;
  lists: Map<string, string[]>;
}

function parseFrontmatter(content: string): ParsedEntityFile | null {
  const normalized = content.replace(/\r\n?/g, '\n');
  const fm = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(normalized);
  if (!fm) return null;
  const scalar = new Map<string, string>();
  const lists = new Map<string, string[]>();
  const lines = fm[1].split('\n');
  let currentList: string | null = null;
  for (const line of lines) {
    const listItem = /^\s+-\s+(.*)$/.exec(line);
    if (listItem && currentList) {
      const list = lists.get(currentList) ?? [];
      list.push(parseYamlScalar(listItem[1].trim()));
      lists.set(currentList, list);
      continue;
    }
    const field = /^([A-Za-z0-9_]+):\s*(.*)$/.exec(line);
    if (!field) continue;
    const key = field[1];
    const rest = field[2].trim();
    if (rest === '') {
      currentList = key;
      if (!lists.has(key)) lists.set(key, []);
    } else {
      currentList = null;
      scalar.set(key, parseYamlScalar(rest));
    }
  }
  return { scalar, lists };
}

function parseYamlScalar(raw: string): string {
  const text = raw.trim();
  if (text.startsWith('"')) {
    try {
      const v = JSON.parse(text);
      return typeof v === 'string' ? v : String(v ?? '');
    } catch {
      return text.slice(1, -1);
    }
  }
  if (text.startsWith("'") && text.endsWith("'")) return text.slice(1, -1);
  if (text === 'null' || text === '~') return '';
  return text;
}

function parseBool(raw: string | undefined): boolean {
  return raw === 'true' || raw === '1';
}

function parseNumber(raw: string | undefined): number | null {
  if (raw === undefined || raw === '') return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

function parseEntityContent(
  content: string,
  kind: 'project' | 'tag',
  folderTitleToId: Map<string, string>,
): { entity: ProjectEntity | TagEntity; sections: string[] } | null {
  const fm = parseFrontmatter(content);
  if (!fm) return null;
  const type = fm.scalar.get('type');
  if (type && type !== kind) return null;
  const name = (fm.scalar.get('name') ?? '').trim();
  if (!name) return null;
  if (kind === 'tag') {
    const tags = normalizeTagEntities([
      {
        name,
        color: fm.scalar.get('color') ?? 'gray',
        category: fm.scalar.get('category') ?? null,
        icon: fm.scalar.get('icon') ?? '',
        hidden: parseBool(fm.scalar.get('hidden')),
        system: parseBool(fm.scalar.get('system')),
      },
    ]);
    return tags.length > 0 ? { entity: tags[0], sections: [] } : null;
  }
  const folderTitle = (fm.scalar.get('folder') ?? '').trim();
  const folderId = folderTitle ? (folderTitleToId.get(folderTitle) ?? '') : '';
  const tags = (fm.lists.get('tags') ?? [])
    .map((item) => unwrapObsidianLink(item).replace(/^#+/, '').trim())
    .filter(Boolean);
  const notes = extractNotesSection(content);
  const reviewNote = extractProjectReviewSection(content);
  const status = fm.scalar.get('status') ?? undefined;
  const projects = normalizeProjectEntities([
    {
      name,
      color: fm.scalar.get('color') ?? 'blue',
      icon: fm.scalar.get('icon') ?? '',
      status,
      archived: parseBool(fm.scalar.get('archived')),
      done: parseBool(fm.scalar.get('done')),
      completedAt: fm.scalar.get('completed_at') ?? null,
      startDate: fm.scalar.get('start_date') ?? '',
      dueDate: fm.scalar.get('due_date') ?? '',
      tags,
      folderId,
      reviewGoal: parseNumber(fm.scalar.get('review_goal')),
      reviewSatisfaction: parseNumber(fm.scalar.get('review_satisfaction')),
      hidden: parseBool(fm.scalar.get('hidden')),
      notes: notes ?? undefined,
      reviewNote: reviewNote ?? undefined,
    },
  ]);
  if (projects.length === 0) return null;
  const sections = (fm.lists.get('sections') ?? [])
    .map((item) => unwrapObsidianLink(item).trim())
    .filter(Boolean);
  return { entity: projects[0], sections };
}

function orderLikeExisting<T extends { name: string }>(loaded: T[], existing: readonly T[]): T[] {
  const byName = new Map(loaded.map((e) => [e.name, e]));
  const out: T[] = [];
  for (const old of existing) {
    const found = byName.get(old.name);
    if (found) {
      out.push(found);
      byName.delete(old.name);
    }
  }
  for (const item of loaded) {
    if (byName.has(item.name)) {
      out.push(item);
      byName.delete(item.name);
    }
  }
  return out;
}

export interface LoadedEntityMarkdown {
  foundProjectFiles: boolean;
  foundTagFiles: boolean;
  projects: ProjectEntity[];
  tags: TagEntity[];
  sectionTitlesByProject: Map<string, string[]>;
}

/**
 * 从 `PFC/projects/*.md` 与 `PFC/tags/*.md` 反序列化实体（schema v2 的唯一权威来源）。
 * 文件夹通过标题映射为现有 ProjectFolder.id；目录为空代表该实体集合为空（由调用方结合 schema 判断）。
 */
export async function loadEntityMarkdown(
  files: VaultFilePort,
  settings: PfcSettings,
  baseDir = 'PFC',
): Promise<LoadedEntityMarkdown> {
  const dir = baseDirOf(baseDir);
  const folderTitleToId = new Map((settings.projectFolders ?? []).map((f) => [f.title, f.id]));
  const result: LoadedEntityMarkdown = {
    foundProjectFiles: false,
    foundTagFiles: false,
    projects: [],
    tags: [],
    sectionTitlesByProject: new Map(),
  };
  if (typeof files.list !== 'function') return result;

  for (const file of await files.list(`${dir}/projects`)) {
    const path = file.replace(/\\/g, '/');
    if (!path.endsWith('.md')) continue;
    const content = await files.read(path);
    if (content === null) continue;
    const parsed = parseEntityContent(content, 'project', folderTitleToId);
    if (!parsed) continue;
    result.foundProjectFiles = true;
    if (!result.projects.some((p) => p.name === parsed.entity.name)) {
      result.projects.push(parsed.entity as ProjectEntity);
      result.sectionTitlesByProject.set(parsed.entity.name, parsed.sections);
    }
  }
  for (const file of await files.list(`${dir}/tags`)) {
    const path = file.replace(/\\/g, '/');
    if (!path.endsWith('.md')) continue;
    const content = await files.read(path);
    if (content === null) continue;
    const parsed = parseEntityContent(content, 'tag', folderTitleToId);
    if (!parsed) continue;
    result.foundTagFiles = true;
    if (!result.tags.some((t) => t.name === parsed.entity.name)) {
      result.tags.push(parsed.entity as TagEntity);
    }
  }
  result.projects = orderLikeExisting(result.projects, settings.projectEntities ?? []);
  result.tags = orderLikeExisting(result.tags, settings.tagEntities ?? []);
  return result;
}

/** 解析单个项目/标签 Markdown 文件（外部编辑监听使用）。 */
export function parseEntityMarkdownFile(
  content: string,
  kind: 'project' | 'tag',
  settings: PfcSettings,
): { entity: ProjectEntity | TagEntity; sections: string[] } | null {
  const folderTitleToId = new Map((settings.projectFolders ?? []).map((f) => [f.title, f.id]));
  return parseEntityContent(content, kind, folderTitleToId);
}

/**
 * 把项目、标签等实体的权威状态写入 Markdown 文件（PFC/projects、PFC/tags）。
 * schema v2 起这些文件就是唯一权威来源，不再只是 data.json 的镜像；data.json 不再保存实体副本。
 * 失败静默（不阻塞设置保存）。
 */
export async function syncEntityMarkdown(
  files: VaultFilePort,
  settings: PfcSettings,
  baseDir = 'PFC',
): Promise<void> {
  if (typeof files.list !== 'function' || typeof files.remove !== 'function') return;
  try {
    const dir = baseDirOf(baseDir);
    const projectsDir = `${dir}/projects`;
    const tagsDir = `${dir}/tags`;
    const dirs: { dir: string; items: { path: string; title: string; lines: string[]; notes?: string; reviewNote?: string }[] }[] = [];
    const folderTitleById = new Map((settings.projectFolders ?? []).map((f) => [f.id, f.title]));
    const projectPaths = buildProjectMirrorPaths(settings, dir);
    const tagPaths = buildTagMirrorPaths(settings, dir);
    const projectTagsLines = (tags: readonly string[] | undefined): string[] => {
      if (!tags || tags.length === 0) return ['tags: []'];
      return [
        'tags:',
        ...tags.map((t) => {
          const name = t.replace(/^#/, '');
          const target = tagPaths.get(name) ?? tagPaths.get(t) ?? `${tagsDir}/${name}.md`;
          return `  - ${JSON.stringify(obsidianLink(target, name))}`;
        }),
      ];
    };
    dirs.push({
      dir: projectsDir,
      items: (settings.projectEntities ?? []).map((p) => ({
        path: projectPaths.get(p.name) ?? `${projectsDir}/${p.name}.md`,
        title: p.name,
        notes: p.notes ?? '',
        reviewNote: p.reviewNote ?? '',
        lines: [
          'type: project',
          `pfc_schema: ${ENTITY_SCHEMA_VERSION}`,
          `name: ${JSON.stringify(p.name)}`,
          `folder: ${JSON.stringify((p.folderId && folderTitleById.get(p.folderId)) || '')}`,
          `color: ${JSON.stringify(p.color)}`,
          `icon: ${JSON.stringify(p.icon ?? '')}`,
          `status: ${JSON.stringify(projectStatus(p))}`,
          `start_date: ${JSON.stringify(p.startDate ?? '')}`,
          `due_date: ${JSON.stringify(p.dueDate ?? '')}`,
          ...projectTagsLines(p.tags),
          `archived: ${p.archived ? 'true' : 'false'}`,
          `done: ${p.done ? 'true' : 'false'}`,
          `completed_at: ${JSON.stringify(p.completedAt ?? null)}`,
          `review_goal: ${JSON.stringify(p.reviewGoal ?? null)}`,
          `review_satisfaction: ${JSON.stringify(p.reviewSatisfaction ?? null)}`,
          `hidden: ${p.hidden ? 'true' : 'false'}`,
          'sections:',
          ...((settings.sections ?? []).filter((s) => s.project === p.name).flatMap((s) => [`  - ${JSON.stringify(s.title)}`])),
        ],
      })),
    });
    dirs.push({
      dir: tagsDir,
      items: (settings.tagEntities ?? []).map((t) => ({
        path: tagPaths.get(t.name) ?? `${tagsDir}/${t.name.replace(/^#/, '')}.md`,
        title: `#${t.name.replace(/^#/, '')}`,
        lines: [
          'type: tag',
          `pfc_schema: ${ENTITY_SCHEMA_VERSION}`,
          `name: ${JSON.stringify(t.name)}`,
          `color: ${JSON.stringify(t.color)}`,
          `category: ${JSON.stringify(t.category ?? null)}`,
          `icon: ${JSON.stringify(t.icon ?? '')}`,
          `hidden: ${t.hidden ? 'true' : 'false'}`,
        ],
      })),
    });
    for (const group of dirs) {
      await files.ensureDir(group.dir);
      const wanted = new Set<string>();
      for (const item of group.items) {
        const path = item.path;
        wanted.add(path);
        const notesLines = group.dir === projectsDir ? buildNotesSection(item.notes) : [];
        const reviewLines =
          group.dir === projectsDir ? [...buildProjectReviewSection(item.reviewNote), ''] : [];
        const content = ['---', ...item.lines, '---', '', `# ${item.title}`, '', ...notesLines, '', ...reviewLines]
          .join('\n')
          .replace(/\n{3,}$/, '\n');
        const existingContent = await files.read(path);
        if (existingContent !== content) await files.write(path, content);
      }
      for (const existing of await files.list(group.dir)) {
        const normalized = existing.replace(/\\/g, '/');
        if (normalized.endsWith('.md') && !wanted.has(normalized)) {
          await files.remove(normalized);
        }
      }
    }
  } catch {
    // 实体文件写入失败不影响插件运行
  }
}