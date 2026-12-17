/** 插件稳定标识与入口命名（后续任务升级时保持不变，见 01 §0.3）。 */

export const PLUGIN_ID = 'pfc-obsidian';
export const PLUGIN_VERSION = '0.1.0';

/** 主视图类型 ID：v0.1.0 为本地 Todo，阶段 2 在原插件上升级。 */
export const VIEW_TYPE_TODO = 'pfc-todo-view';
export const VIEW_DISPLAY_NAME = '本地 Todo';
/** 行程时间轴独立视图（v0.2）。 */
export const VIEW_TYPE_TIMELINE = 'pfc-timeline-view';

/** 命令 ID（稳定命名，命令面板可见）。 */
export const COMMAND_OPEN_TODO = 'open-todo-view';
export const COMMAND_OPEN_TIMELINE = 'open-timeline-view';
