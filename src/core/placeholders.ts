/**
 * 未开发功能占位入口的稳定命名与统一提示（V010-05，依据 01 §0.3 占位入口规则）。
 *
 * 约定：
 * - 这些入口当前只展示占位提示，不显示假数据、不跳空白页、不发起网络请求、
 *   不请求 Hub 地址/token/AI Key/任何系统权限。
 * - 命令 ID 与未来 viewType 现在就固定下来，后续阶段（P2/P3 等）把占位替换为真实功能时
 *   保持同一命令 ID / 视图入口，不破坏用户快捷键与习惯。
 * - 本模块为纯常量/纯函数，无 Obsidian / DOM / IO 依赖。
 */

export interface PlaceholderFeature {
  /** 稳定功能标识（DOM data-feature / 内部查找用）。 */
  readonly id: PlaceholderFeatureId;
  /** 界面显示名。 */
  readonly title: string;
  /** 稳定命令 ID（注册到命令面板，后续替换真实实现时不变）。 */
  readonly commandId: string;
  /** 预留的未来视图类型（当前不注册视图，仅占用稳定命名）。 */
  readonly futureViewType: string;
  /** 入口上的状态标签。 */
  readonly badge: '未开发';
}

export type PlaceholderFeatureId =
  | 'my-day'
  | 'timeline'
  | 'suggestions'
  | 'sources'
  | 'ai-settings';

export const PLACEHOLDER_BADGE = '未开发' as const;

/** 所有未开发占位入口点击后的统一说明文案。 */
export const PLACEHOLDER_MESSAGE = '该功能尚未开发，当前 v0.1.0 仅提供本地 Todo';

/** 入口副提示（说明范围边界，不伪造任何数据/状态）。 */
export const PLACEHOLDER_SUBTITLE = '入口仅为占位，不会联网、不会请求密钥或系统权限。';

export const PLACEHOLDER_FEATURES: readonly PlaceholderFeature[] = [
  {
    id: 'my-day',
    title: '我的一天',
    commandId: 'open-my-day',
    futureViewType: 'pfc-my-day-view',
    badge: PLACEHOLDER_BADGE,
  },
  {
    id: 'timeline',
    title: '行程时间轴',
    commandId: 'open-timeline',
    futureViewType: 'pfc-timeline-view',
    badge: PLACEHOLDER_BADGE,
  },
  {
    id: 'suggestions',
    title: '建议',
    commandId: 'open-suggestions',
    futureViewType: 'pfc-suggestions-view',
    badge: PLACEHOLDER_BADGE,
  },
  {
    id: 'sources',
    title: '数据源',
    commandId: 'open-sources',
    futureViewType: 'pfc-sources-view',
    badge: PLACEHOLDER_BADGE,
  },
  {
    id: 'ai-settings',
    title: 'AI 设置',
    commandId: 'open-ai-settings',
    futureViewType: 'pfc-ai-settings-view',
    badge: PLACEHOLDER_BADGE,
  },
];

export function findPlaceholderFeature(id: string): PlaceholderFeature | undefined {
  return PLACEHOLDER_FEATURES.find((feature) => feature.id === id);
}

/** 命令面板显示名（带“未开发”标注）。 */
export function placeholderCommandName(feature: PlaceholderFeature): string {
  return `${feature.title}（${feature.badge}）`;
}
