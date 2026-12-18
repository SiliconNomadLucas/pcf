import {
  fmtDistance,
  projectTrace,
  type MapTrace,
  type TracePoint,
} from '../core/map-trace';
import { createEl } from './dom-helpers';

export interface MapViewState {
  date: string;
  loading: boolean;
  error: string;
  data: MapTrace | null;
}

export function initialMapState(): MapViewState {
  return { date: '', loading: false, error: '', data: null };
}

// 构建脚本会把 bundle 里的 http(s):// 改写成 hxxp://（用于“无外部请求”校验），
// 因此命名空间必须运行时拼接，不能写成字面量，否则 SVG 会退化成未知标签。
const SVG_NS = ['http', '://www.w3.org/2000/svg'].join('');

function svgEl<K extends keyof SVGElementTagNameMap>(
  doc: Document,
  tag: K,
  attrs: Record<string, string | number> = {},
): SVGElementTagNameMap[K] {
  const node = doc.createElementNS(SVG_NS, tag) as unknown as SVGElementTagNameMap[K];
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value));
  return node;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function drawTrace(doc: Document, host: HTMLElement, points: TracePoint[]): void {
  const width = 640;
  const height = 300;
  const projection = projectTrace(points, width, height);
  const svg = svgEl(doc, 'svg', {
    viewBox: `0 0 ${width} ${height}`,
    width,
    height,
    class: 'pfc-map__canvas',
    role: 'img',
    'aria-label': '当天位置轨迹示意（无底图）',
  });
  const title = svgEl(doc, 'title');
  title.textContent = '按经纬度等比投影的轨迹示意，不含地图底图';
  svg.appendChild(title);

  svg.appendChild(svgEl(doc, 'rect', { x: 0, y: 0, width, height, rx: 10, class: 'pfc-map__bg' }));
  for (let i = 1; i < 4; i += 1) {
    svg.appendChild(
      svgEl(doc, 'line', { x1: 0, y1: (height / 4) * i, x2: width, y2: (height / 4) * i, class: 'pfc-map__grid' }),
    );
  }
  for (let i = 1; i < 6; i += 1) {
    svg.appendChild(
      svgEl(doc, 'line', { x1: (width / 6) * i, y1: 0, x2: (width / 6) * i, y2: height, class: 'pfc-map__grid' }),
    );
  }

  if (projection.points.length > 1) {
    svg.appendChild(
      svgEl(doc, 'polyline', {
        points: projection.points.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' '),
        class: 'pfc-map__path',
      }),
    );
  }

  const start = projection.points[0];
  const end = projection.points[projection.points.length - 1];
  const sameSpot = Boolean(end && start && Math.hypot(end.x - start.x, end.y - start.y) < 12);
  if (start) {
    svg.appendChild(svgEl(doc, 'circle', { cx: start.x, cy: start.y, r: 6, class: 'pfc-map__dot pfc-map__dot--start' }));
    const label = svgEl(doc, 'text', {
      x: clamp(start.x + 9, 8, width - 8),
      y: clamp(start.y - 9, 14, height - 6),
      class: 'pfc-map__label',
    });
    label.textContent = sameSpot ? '起/终' : '起';
    svg.appendChild(label);
  }
  if (end && projection.points.length > 1 && !sameSpot) {
    svg.appendChild(svgEl(doc, 'circle', { cx: end.x, cy: end.y, r: 6, class: 'pfc-map__dot pfc-map__dot--end' }));
    const label = svgEl(doc, 'text', {
      x: clamp(end.x + 9, 8, width - 20),
      y: clamp(end.y + 18, 20, height - 6),
      class: 'pfc-map__label',
    });
    label.textContent = '终';
    svg.appendChild(label);
  }

  const firstPlace = points[0]?.place || '';
  const lastPlace = points[points.length - 1]?.place || '';
  if (firstPlace && firstPlace !== lastPlace) {
    const text = svgEl(doc, 'text', {
      x: clamp(start.x + 16, 8, width - 90),
      y: clamp(start.y - 9, 16, height - 6),
      class: 'pfc-map__place',
    });
    text.textContent = firstPlace.slice(0, 10);
    svg.appendChild(text);
  }

  if (projection.scale) {
    const y = height - 16;
    const x = 18;
    svg.appendChild(
      svgEl(doc, 'line', { x1: x, y1: y, x2: x + projection.scale.px, y2: y, class: 'pfc-map__scale-line' }),
    );
    svg.appendChild(svgEl(doc, 'line', { x1: x, y1: y - 4, x2: x, y2: y + 3, class: 'pfc-map__scale-line' }));
    svg.appendChild(
      svgEl(doc, 'line', {
        x1: x + projection.scale.px,
        y1: y - 4,
        x2: x + projection.scale.px,
        y2: y + 3,
        class: 'pfc-map__scale-line',
      }),
    );
    const scaleText = svgEl(doc, 'text', { x: x + projection.scale.px / 2, y: y - 7, class: 'pfc-map__scale-text' });
    scaleText.textContent = fmtDistance(projection.scale.metres);
    svg.appendChild(scaleText);
  }
  host.appendChild(svg);
}

export function renderTraceMap(
  doc: Document,
  box: HTMLElement,
  state: MapViewState,
  opts: { privacy: boolean; available: boolean; hhmm: (iso: string | null) => string },
): void {
  while (box.firstChild) box.removeChild(box.firstChild);
  if (!opts.available) {
    box.hidden = true;
    return;
  }
  box.hidden = false;
  const head = createEl(doc, 'div', { cls: 'pfc-map__head' });
  const headText = createEl(doc, 'div', { cls: 'pfc-map__head-text' });
  const titleLine = createEl(doc, 'div', { cls: 'pfc-map__title-line' });
  titleLine.appendChild(createEl(doc, 'h3', { cls: 'pfc-map__title', text: '地图与轨迹' }));
  if (state.data && state.data.points && state.data.points.length > 0) {
    titleLine.appendChild(
      createEl(doc, 'span', {
        cls: 'pfc-map__badge',
        text: `${state.data.points.length} 个点 · ${fmtDistance(state.data.stats?.distance_m ?? 0)}`,
      }),
    );
  }
  headText.appendChild(titleLine);
  const sub = createEl(doc, 'div', { cls: 'pfc-map__sub' });
  if (state.loading) sub.textContent = '正在读取当天位置…';
  else if (state.error) sub.textContent = `轨迹不可用：${state.error}`;
  else if (!state.data || !state.data.points || state.data.points.length === 0) {
    sub.textContent = '当天没有带坐标的位置记录（检查手机位置权限或当天是否未出门）';
  } else {
    const start = opts.hhmm(state.data.stats?.start ?? null);
    const end = opts.hhmm(state.data.stats?.end ?? null);
    const places = [state.data.stats?.first_place, state.data.stats?.last_place].filter(
      (p, i, arr) => p && arr.indexOf(p) === i,
    );
    sub.textContent = `${start} → ${end}${places.length ? ` · ${places.join(' → ')}` : ''}`;
  }
  headText.appendChild(sub);
  head.appendChild(headText);
  head.appendChild(
    createEl(doc, 'span', {
      cls: 'pfc-map__privacy',
      text: '坐标仅经 Hub 返回，不写入归档',
      attrs: { title: '轨迹只在本机界面渲染，不会写进 PFC/trace Markdown' },
    }),
  );
  box.appendChild(head);

  if (opts.privacy) {
    box.appendChild(createEl(doc, 'div', { cls: 'pfc-map__empty', text: '隐私模式下已隐藏轨迹' }));
    return;
  }
  if (state.loading) {
    box.appendChild(createEl(doc, 'div', { cls: 'pfc-map__skeleton', attrs: { 'aria-hidden': 'true' } }));
    return;
  }
  if (state.error) {
    box.appendChild(createEl(doc, 'div', { cls: 'pfc-map__empty', text: 'Hub 不可达或该日期无轨迹数据' }));
    return;
  }
  if (!state.data || !state.data.points || state.data.points.length === 0) {
    box.appendChild(createEl(doc, 'div', { cls: 'pfc-map__empty', text: '暂无轨迹可画' }));
    return;
  }
  drawTrace(doc, box, state.data.points);
  const foot = createEl(doc, 'div', { cls: 'pfc-map__foot' });
  foot.textContent = '无底图示意 · 按经纬度等比投影';
  box.appendChild(foot);
}