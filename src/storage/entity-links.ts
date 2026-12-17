/**
 * 实体 Markdown 文件名与 Obsidian 文件链接工具。
 * 项目、标签、任务各自对应一个 md 文件；底层 md 中引用其他 md 的属性写成 [[路径|名称]]，
 * 在 Obsidian 中可直接点击跳转，同时保持对人和 agent 的可读。
 */

export function safeEntityFileName(name: string): string {
  return name.replace(/[\\/:*?"<>|#^\[\]]/g, '_').trim() || 'unnamed';
}

/** 为同名/同 slug 的实体分配不冲突的 md 文件名（追加 -2、-3…）。 */
export function allocateUniqueSlug(base: string, used: Set<string>): string {
  const safe = safeEntityFileName(base);
  let slug = safe;
  let n = 2;
  while (used.has(slug.toLowerCase())) {
    slug = `${safe}-${n}`;
    n += 1;
  }
  used.add(slug.toLowerCase());
  return slug;
}

/** 生成 Obsidian wikilink：[[不带 .md 的路径|显示名]]。 */
export function obsidianLink(targetPath: string, label?: string): string {
  const target = targetPath.replace(/\\/g, '/').replace(/\.md$/i, '');
  const alias = (label ?? '').trim();
  return alias ? `[[${target}|${alias}]]` : `[[${target}]]`;
}

/** 从 [[路径|别名]] 中取出可读名称（别名优先，其次文件名）；普通文本原样返回。 */
export function unwrapObsidianLink(value: string): string {
  const raw = value.trim();
  const m = /^\[\[([^\]]+)\]\]$/.exec(raw);
  if (!m) return raw;
  const inner = m[1];
  const pipe = inner.indexOf('|');
  if (pipe >= 0) return inner.slice(pipe + 1).trim();
  const target = inner.split('#')[0].replace(/\\/g, '/').replace(/\.md$/i, '');
  const slash = target.lastIndexOf('/');
  return (slash >= 0 ? target.slice(slash + 1) : target).trim();
}