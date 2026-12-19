import {
  fitMapViewport,
  fmtDistance,
  panViewport,
  projectPointsToScreen,
  scaleBarFor,
  tilesForViewport,
  zoomViewport,
  type MapTrace,
  type MapViewport,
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

const SVG_NS = 'http://www.w3.org/2000/svg';
const MAP_WIDTH = 640;
const MAP_HEIGHT = 300;
const MAP_PADDING = 36;
const TILE_BASE_URL =
  'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Base/MapServer/tile';
const TILE_LABEL_URL =
  'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Reference/MapServer/tile';
const MAP_FOOTER_NOTE = 'Esri 浅灰底图 · 按当天活动范围自动缩放';
const MAP_ATTRIBUTION = 'Esri, HERE, Garmin, © OpenStreetMap contributors, and the GIS user community';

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

function pctX(x: number): string {
  return `${((x / MAP_WIDTH) * 100).toFixed(3)}%`;
}

function pctY(y: number): string {
  return `${((y / MAP_HEIGHT) * 100).toFixed(3)}%`;
}

interface MapController {
  destroy(): void;
}

const controllers = new WeakMap<HTMLElement, MapController>();

interface DrawMapOptions {
  hhmm: (iso: string | null) => string;
}

function drawTileMap(doc: Document, box: HTMLElement, points: TracePoint[], opts: DrawMapOptions): void {
  const initialViewport = fitMapViewport(points, MAP_WIDTH, MAP_HEIGHT, MAP_PADDING);
  if (!initialViewport) return;

  const wrap = createEl(doc, 'div', { cls: 'pfc-map__map' });
  const stage = createEl(doc, 'div', {
    cls: 'pfc-map__stage',
    attrs: {
      'data-role': 'map-stage',
      role: 'application',
      tabindex: '0',
      'aria-label': '当天位置轨迹地图，可拖动平移，右上角按钮可缩放或适应轨迹',
    },
  });
  wrap.appendChild(stage);

  const controls = createEl(doc, 'div', { cls: 'pfc-map__controls' });
  const zoomIn = createEl(doc, 'button', {
    cls: 'pfc-map__control',
    text: '+',
    attrs: { type: 'button', 'data-action': 'map-zoom-in', 'aria-label': '放大地图', title: '放大' },
  });
  const zoomOut = createEl(doc, 'button', {
    cls: 'pfc-map__control',
    text: '−',
    attrs: { type: 'button', 'data-action': 'map-zoom-out', 'aria-label': '缩小地图', title: '缩小' },
  });
  const fitBtn = createEl(doc, 'button', {
    cls: 'pfc-map__control pfc-map__control--fit',
    text: '适应',
    attrs: { type: 'button', 'data-action': 'map-fit', 'aria-label': '适应当天轨迹范围', title: '适应当天轨迹范围' },
  });
  controls.append(zoomIn, zoomOut, fitBtn);
  wrap.appendChild(controls);

  const foot = createEl(doc, 'div', { cls: 'pfc-map__foot' });
  const footNote = createEl(doc, 'span', { text: MAP_FOOTER_NOTE, attrs: { title: MAP_ATTRIBUTION } });
  const tileNote = createEl(doc, 'span', { cls: 'pfc-map__tile-note', text: '底图瓦片加载失败，仅显示轨迹' });
  foot.append(footNote, tileNote);

  let viewport: MapViewport = initialViewport;
  let dragging = false;
  let lastX = 0;
  let lastY = 0;
  let baseTiles = 0;
  let baseErrors = 0;

  const showPopup = (x: number, y: number, text: string, anchor: HTMLElement): void => {
    const old = stage.querySelector('.pfc-map__popup');
    old?.remove();
    const popup = createEl(doc, 'div', { cls: 'pfc-map__popup', text });
    popup.style.left = pctX(x);
    popup.style.top = pctY(y);
    popup.style.setProperty('--popup-shift', y < 44 ? 'calc(100% + 8px)' : 'calc(-100% - 10px)');
    stage.appendChild(popup);
    anchor.setAttribute('aria-expanded', 'true');
  };

  const addMarker = (
    x: number,
    y: number,
    kind: 'start' | 'end' | 'both',
    label: string,
    popupText: string,
  ): void => {
    const marker = createEl(doc, 'button', {
      cls: `pfc-map__marker pfc-map__marker--${kind}`,
      text: label,
      attrs: {
        type: 'button',
        'data-role': `trace-${kind}`,
        'aria-label': popupText,
        'aria-expanded': 'false',
        title: popupText,
      },
    });
    marker.style.left = pctX(x);
    marker.style.top = pctY(y);
    marker.addEventListener('pointerdown', (ev) => ev.stopPropagation());
    marker.addEventListener('click', (ev) => {
      ev.stopPropagation();
      const existing = stage.querySelector('.pfc-map__popup');
      if (existing) {
        existing.remove();
        marker.setAttribute('aria-expanded', 'false');
        return;
      }
      showPopup(x, y, popupText, marker);
    });
    stage.appendChild(marker);
  };

  const renderScene = (): void => {
    stage.replaceChildren();
    stage.dataset.zoom = viewport.zoom.toFixed(2);
    stage.dataset.center = `${viewport.centerX.toFixed(6)},${viewport.centerY.toFixed(6)}`;

    const tileLayerBase = createEl(doc, 'div', { cls: 'pfc-map__tiles pfc-map__tiles--base' });
    const tileLayerLabels = createEl(doc, 'div', { cls: 'pfc-map__tiles pfc-map__tiles--labels' });
    const tiles = tilesForViewport(viewport);
    baseTiles = 0;
    baseErrors = 0;
    tileNote.classList.remove('is-visible');
    for (const tile of tiles) {
      const makeTile = (layerClass: string, urlBase: string, isBase: boolean): HTMLImageElement => {
        const img = createEl(doc, 'img', {
          cls: `pfc-map__tile ${layerClass}`,
          attrs: {
            src: `${urlBase}/${tile.z}/${tile.y}/${tile.x}`,
            alt: '',
            draggable: 'false',
            referrerpolicy: 'no-referrer',
            'data-tile': `${tile.z}/${tile.x}/${tile.y}`,
          },
        });
        img.style.left = `${((tile.left / MAP_WIDTH) * 100).toFixed(3)}%`;
        img.style.top = `${((tile.top / MAP_HEIGHT) * 100).toFixed(3)}%`;
        img.style.width = `${((tile.size / MAP_WIDTH) * 100).toFixed(3)}%`;
        img.style.height = `${((tile.size / MAP_HEIGHT) * 100).toFixed(3)}%`;
        if (isBase) {
          baseTiles += 1;
          img.addEventListener('error', () => {
            img.classList.add('is-failed');
            baseErrors += 1;
            if (baseTiles > 0 && baseErrors >= baseTiles) tileNote.classList.add('is-visible');
          });
        }
        return img;
      };
      tileLayerBase.appendChild(makeTile('pfc-map__tile--base', TILE_BASE_URL, true));
      tileLayerLabels.appendChild(makeTile('pfc-map__tile--labels', TILE_LABEL_URL, false));
    }
    stage.append(tileLayerBase, tileLayerLabels);
    stage.dataset.tileCount = String(tiles.length);

    const svg = svgEl(doc, 'svg', {
      viewBox: `0 0 ${MAP_WIDTH} ${MAP_HEIGHT}`,
      class: 'pfc-map__canvas',
      preserveAspectRatio: 'none',
      role: 'img',
      'aria-label': '当天位置轨迹与起终点',
    });
    const title = svgEl(doc, 'title');
    title.textContent = '当天活动轨迹地图，底图自动适配全部轨迹点';
    svg.appendChild(title);

    const screenPoints = projectPointsToScreen(points, viewport);

    const bar = scaleBarFor(viewport);
    if (bar) {
      const x = 16;
      const y = MAP_HEIGHT - 15;
      svg.appendChild(svgEl(doc, 'line', { x1: x, y1: y, x2: x + bar.px, y2: y, class: 'pfc-map__scale-line' }));
      svg.appendChild(svgEl(doc, 'line', { x1: x, y1: y - 4, x2: x, y2: y + 3, class: 'pfc-map__scale-line' }));
      svg.appendChild(
        svgEl(doc, 'line', { x1: x + bar.px, y1: y - 4, x2: x + bar.px, y2: y + 3, class: 'pfc-map__scale-line' }),
      );
      const scaleText = svgEl(doc, 'text', {
        x: x + bar.px / 2,
        y: y - 7,
        class: 'pfc-map__scale-text',
      });
      scaleText.textContent = fmtDistance(bar.metres);
      svg.appendChild(scaleText);
    }

    if (screenPoints.length > 1) {
      const pts = screenPoints.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
      svg.appendChild(svgEl(doc, 'polyline', { points: pts, class: 'pfc-map__path-halo' }));
      svg.appendChild(svgEl(doc, 'polyline', { points: pts, class: 'pfc-map__path' }));
    }

    for (let i = 1; i < screenPoints.length - 1; i += 1) {
      const p = screenPoints[i];
      svg.appendChild(svgEl(doc, 'circle', { cx: p.x.toFixed(1), cy: p.y.toFixed(1), r: 2.8, class: 'pfc-map__stop' }));
    }

    stage.appendChild(svg);

    const start = points[0];
    const end = points[points.length - 1];
    const sPt = screenPoints[0];
    const ePt = screenPoints[screenPoints.length - 1];
    if (start && sPt) {
      const startLabel = start.place || '起点';
      const startText = `起点 · ${startLabel} · ${opts.hhmm(start.ts)}`;
      if (end && ePt && Math.hypot(ePt.x - sPt.x, ePt.y - sPt.y) < 14) {
        const sameText = `起/终 · ${startLabel} · ${opts.hhmm(start.ts)} → ${opts.hhmm(end.end_ts || end.ts)}`;
        addMarker(sPt.x, sPt.y, 'both', '起终', sameText);
      } else {
        addMarker(sPt.x, sPt.y, 'start', '起', startText);
        if (end && ePt) {
          const endText = `终点 · ${end.place || startLabel} · ${opts.hhmm(end.end_ts || end.ts)}`;
          addMarker(ePt.x, ePt.y, 'end', '终', endText);
        }
      }
    }

    const rect = stage.getBoundingClientRect?.();
    stage.dataset.width = String(Math.round(rect?.width || MAP_WIDTH));
    stage.dataset.height = String(Math.round(rect?.height || MAP_HEIGHT));
  };

  const stop = (ev: Event): void => ev.stopPropagation();
  zoomIn.addEventListener('pointerdown', stop);
  zoomOut.addEventListener('pointerdown', stop);
  fitBtn.addEventListener('pointerdown', stop);
  zoomIn.addEventListener('click', (ev) => {
    ev.stopPropagation();
    viewport = zoomViewport(viewport, 1);
    renderScene();
  });
  zoomOut.addEventListener('click', (ev) => {
    ev.stopPropagation();
    viewport = zoomViewport(viewport, -1);
    renderScene();
  });
  fitBtn.addEventListener('click', (ev) => {
    ev.stopPropagation();
    viewport = initialViewport;
    renderScene();
  });

  stage.addEventListener('pointerdown', (ev) => {
    if ((ev.target as Element | null)?.closest?.('button')) return;
    dragging = true;
    lastX = ev.clientX;
    lastY = ev.clientY;
    stage.classList.add('is-dragging');
    try {
      stage.setPointerCapture(ev.pointerId);
    } catch {
      /* jsdom 或旧环境不支持指针捕获 */
    }
  });
  stage.addEventListener('pointermove', (ev) => {
    if (!dragging) return;
    const dx = ev.clientX - lastX;
    const dy = ev.clientY - lastY;
    if (dx === 0 && dy === 0) return;
    lastX = ev.clientX;
    lastY = ev.clientY;
    const rect = stage.getBoundingClientRect?.();
    const scaleX = rect?.width ? MAP_WIDTH / rect.width : 1;
    const scaleY = rect?.height ? MAP_HEIGHT / rect.height : 1;
    viewport = panViewport(viewport, dx * scaleX, dy * scaleY);
    renderScene();
  });
  const endDrag = (ev: PointerEvent): void => {
    if (!dragging) return;
    dragging = false;
    stage.classList.remove('is-dragging');
    try {
      stage.releasePointerCapture(ev.pointerId);
    } catch {
      /* noop */
    }
  };
  stage.addEventListener('pointerup', endDrag);
  stage.addEventListener('pointercancel', endDrag);
  stage.addEventListener('keydown', (ev) => {
    if (ev.key === '+' || ev.key === '=') {
      ev.preventDefault();
      viewport = zoomViewport(viewport, 1);
      renderScene();
    } else if (ev.key === '-' || ev.key === '_') {
      ev.preventDefault();
      viewport = zoomViewport(viewport, -1);
      renderScene();
    } else if (ev.key === '0') {
      ev.preventDefault();
      viewport = initialViewport;
      renderScene();
    } else if (ev.key === 'ArrowLeft' || ev.key === 'ArrowRight' || ev.key === 'ArrowUp' || ev.key === 'ArrowDown') {
      ev.preventDefault();
      const step = 40;
      viewport = panViewport(
        viewport,
        ev.key === 'ArrowLeft' ? step : ev.key === 'ArrowRight' ? -step : 0,
        ev.key === 'ArrowUp' ? step : ev.key === 'ArrowDown' ? -step : 0,
      );
      renderScene();
    }
  });

  renderScene();
  wrap.appendChild(foot);
  box.appendChild(wrap);

  controllers.set(box, {
    destroy: () => {
      dragging = false;
      wrap.remove();
    },
  });
}

export function renderTraceMap(
  doc: Document,
  box: HTMLElement,
  state: MapViewState,
  opts: { privacy: boolean; available: boolean; hhmm: (iso: string | null) => string },
): void {
  controllers.get(box)?.destroy();
  controllers.delete(box);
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
  drawTileMap(doc, box, state.data.points, {
    hhmm: (iso) => (iso ? opts.hhmm(iso) : '--:--'),
  });
}