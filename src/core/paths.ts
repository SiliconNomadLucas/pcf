/** PFC 数据目录与文件路径约定（纯函数，无 IO 依赖）。 */

export interface PfcPaths {
  /** 任务文件所在目录，例如 `PFC`。 */
  baseDir: string;
  /** 任务总账 `PFC/Todo.md`。 */
  todoPath: string;
  /** 任务备注文档目录 `PFC/items`。 */
  itemsDir: string;
  /** 项目实体文档目录 `PFC/projects`。 */
  projectsDir: string;
  /** 标签实体文档目录 `PFC/tags`。 */
  tagsDir: string;
  /** 用户画像目录 `PFC/user`（AI 对用户的长期认识）。 */
  userDir: string;
}

export function normalizeVaultPath(input: string): string {
  return input.trim().replace(/\\/g, '/').replace(/^\.?\//, '').replace(/\/+$/, '');
}

export function dirnameOf(filePath: string): string {
  const path = normalizeVaultPath(filePath);
  const idx = path.lastIndexOf('/');
  return idx <= 0 ? '' : path.slice(0, idx);
}

/** 从任务总账路径推导整个 PFC 数据布局；自定义任务路径时子目录跟随其所在目录。 */
export function resolvePfcPaths(taskFilePath: string): PfcPaths {
  const todoPath = normalizeVaultPath(taskFilePath) || 'PFC/Todo.md';
  const baseDir = dirnameOf(todoPath);
  const join = (name: string): string => (baseDir ? `${baseDir}/${name}` : name);
  return {
    baseDir,
    todoPath,
    itemsDir: join('items'),
    projectsDir: join('projects'),
    tagsDir: join('tags'),
    userDir: join('user'),
  };
}