/**
 * 行程轨迹地图核心：Hub 返回当天带经纬度的位置点，这里做 Web Mercator
 * 视野自动适配、瓦片计算、屏幕投影与比例尺。坐标不落盘、不写入 PFC/trace 归档，
 * 隐私模式由视图层隐藏。
 */

export interface TracePoint {
  lat: number;
  lon: number;
  ts: string;
  end_ts: string;
  place: string;
  source: string;
}

export interface MapTraceStats {
  points: number;
  distance_m: number;
  start: string | null;
  end: string | null;
  first_place: string;
  last_place: string;
}

export interface MapTrace {
  date: string;
  points: TracePoint[];
  stats: MapTraceStats;
  privacy?: string;
}

export interface ProjectedPoint {
  x: number;
  y: number;
  lat: number;
  lon: number;
}

export interface TraceProjection {
  points: ProjectedPoint[];
  /** 比例尺：metres 对应 px 像素 */
  scale: { metres: number; px: number } | null;
  /** 相邻点累计距离（米） */
  distance_m: number;
}

export function haversineM(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const rad = Math.PI / 180;
  const dLat = (lat2 - lat1) * rad;
  const dLon = (lon2 - lon1) * rad;
  const a =
    Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * 6371008.8 * Math.asin(Math.min(1, Math.sqrt(a)));
}

export function traceDistanceM(points: TracePoint[]): number {
  let total = 0;
  for (let i = 1; i < points.length; i += 1) {
    total += haversineM(points[i - 1].lat, points[i - 1].lon, points[i].lat, points[i].lon);
  }
  return total;
}

function mercator(lat: number, lon: number): { x: number; y: number } {
  const clamped = Math.max(-85.05, Math.min(85.05, lat));
  const rad = (clamped * Math.PI) / 180;
  return {
    x: (lon + 180) / 360,
    y: (1 - Math.log(Math.tan(Math.PI / 4 + rad / 2)) / Math.PI) / 2,
  };
}

const BAR_CHOICES = [50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000];

/**
 * 等比例投影到画布（Web Mercator，x/y 同尺度，不拉伸轨迹形状）。
 * 单点或原地不动时居中显示，比例尺返回 null。
 */
export function projectTrace(
  points: TracePoint[],
  width = 640,
  height = 300,
  padding = 34,
): TraceProjection {
  const valid = points.filter(
    (p) => Number.isFinite(p.lat) && Number.isFinite(p.lon) && Math.abs(p.lat) <= 90 && Math.abs(p.lon) <= 180,
  );
  const distance = traceDistanceM(valid);
  if (valid.length === 0) return { points: [], scale: null, distance_m: 0 };

  const raw = valid.map((p) => ({ ...mercator(p.lat, p.lon), lat: p.lat, lon: p.lon }));
  const xs = raw.map((p) => p.x);
  const ys = raw.map((p) => p.y);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  const spanX = maxX - minX;
  const spanY = maxY - minY;
  const availW = Math.max(1, width - padding * 2);
  const availH = Math.max(1, height - padding * 2);

  let scale = 0;
  if (spanX > 1e-12 && spanY > 1e-12) scale = Math.min(availW / spanX, availH / spanY);
  else if (spanX > 1e-12) scale = availW / spanX;
  else if (spanY > 1e-12) scale = availH / spanY;

  const offsetX = scale > 0 ? padding + (availW - spanX * scale) / 2 : width / 2;
  const offsetY = scale > 0 ? padding + (availH - spanY * scale) / 2 : height / 2;
  const projected = raw.map((p) => ({
    x: scale > 0 ? offsetX + (p.x - minX) * scale : offsetX,
    y: scale > 0 ? offsetY + (p.y - minY) * scale : offsetY,
    lat: p.lat,
    lon: p.lon,
  }));

  let bar: { metres: number; px: number } | null = null;
  if (scale > 0) {
    const centreLat = (Math.min(...valid.map((p) => p.lat)) + Math.max(...valid.map((p) => p.lat))) / 2;
    const metresPerUnit = 40075016.686 * Math.max(0.05, Math.cos((centreLat * Math.PI) / 180));
    const maxPx = width * 0.34;
    for (let i = BAR_CHOICES.length - 1; i >= 0; i -= 1) {
      const px = (BAR_CHOICES[i] / metresPerUnit) * scale;
      if (px <= maxPx) {
        bar = { metres: BAR_CHOICES[i], px: Math.max(8, px) };
        break;
      }
    }
  }
  return { points: projected, scale: bar, distance_m: distance };
}

export interface MapViewport {
  /** Web Mercator 归一化中心 x（0..1，西→东） */
  centerX: number;
  /** Web Mercator 归一化中心 y（0..1，北→南） */
  centerY: number;
  /** 连续缩放级别（256px 瓦片体系） */
  zoom: number;
  width: number;
  height: number;
  padding: number;
  /** 自动适配当天轨迹时的缩放级别，供“适应轨迹”按钮复位 */
  fitZoom: number;
}

export interface ScreenPoint {
  x: number;
  y: number;
  lat: number;
  lon: number;
}

export interface MapTile {
  z: number;
  x: number;
  y: number;
  /** 逻辑画布像素位置与尺寸 */
  left: number;
  top: number;
  size: number;
}

export interface MapTileRange {
  z: number;
  x0: number;
  x1: number;
  y0: number;
  y1: number;
  worldPx: number;
  tileSize: number;
}

export const MAP_MIN_ZOOM = 2;
export const MAP_MAX_ZOOM = 18;
const MAP_DEFAULT_SINGLE_ZOOM = 15;

/** 经纬度 → Web Mercator 归一化坐标（x/y 均在 0..1）。 */
export function lonLatToUnit(lat: number, lon: number): { x: number; y: number } {
  const clampedLat = Math.max(-85.05112878, Math.min(85.05112878, lat));
  const rad = (clampedLat * Math.PI) / 180;
  return {
    x: (Math.max(-180, Math.min(180, lon)) + 180) / 360,
    y: (1 - Math.log(Math.tan(Math.PI / 4 + rad / 2)) / Math.PI) / 2,
  };
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function clamp01(value: number): number {
  return clamp(value, 0, 1);
}

function validTracePoints(points: TracePoint[]): TracePoint[] {
  return points.filter(
    (p) =>
      Number.isFinite(p.lat) &&
      Number.isFinite(p.lon) &&
      Math.abs(p.lat) <= 90 &&
      Math.abs(p.lon) <= 180,
  );
}

/**
 * 自动计算刚好容纳当天全部轨迹点的地图视野（四周留出 padding 像素）。
 * 同一天活动范围越大缩放越小；单点或原地不动时使用街道级居中视野。
 */
export function fitMapViewport(
  points: TracePoint[],
  width = 640,
  height = 300,
  padding = 34,
): MapViewport | null {
  const valid = validTracePoints(points);
  const w = Math.max(1, width);
  const h = Math.max(1, height);
  const pad = clamp(padding, 0, Math.min(w, h) / 3);
  if (valid.length === 0) return null;

  const units = valid.map((p) => lonLatToUnit(p.lat, p.lon));
  const xs = units.map((u) => u.x);
  const ys = units.map((u) => u.y);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  const spanX = maxX - minX;
  const spanY = maxY - minY;
  const availW = Math.max(1, w - pad * 2);
  const availH = Math.max(1, h - pad * 2);

  let zoom = MAP_DEFAULT_SINGLE_ZOOM;
  if (spanX > 1e-12 || spanY > 1e-12) {
    const zx = spanX > 1e-12 ? Math.log2(availW / (spanX * 256)) : Number.POSITIVE_INFINITY;
    const zy = spanY > 1e-12 ? Math.log2(availH / (spanY * 256)) : Number.POSITIVE_INFINITY;
    const fitted = Math.min(zx, zy);
    zoom = Number.isFinite(fitted) ? fitted : MAP_DEFAULT_SINGLE_ZOOM;
  }
  zoom = clamp(zoom, MAP_MIN_ZOOM, MAP_MAX_ZOOM);
  return {
    centerX: clamp01((minX + maxX) / 2),
    centerY: clamp01((minY + maxY) / 2),
    zoom,
    width: w,
    height: h,
    padding: pad,
    fitZoom: zoom,
  };
}

/** 归一化坐标 → 画布像素。 */
export function unitToScreen(x: number, y: number, viewport: MapViewport): { x: number; y: number } {
  const worldPx = 256 * 2 ** viewport.zoom;
  return {
    x: (x - viewport.centerX) * worldPx + viewport.width / 2,
    y: (y - viewport.centerY) * worldPx + viewport.height / 2,
  };
}

/** 当天轨迹点 → 画布像素坐标。 */
export function projectPointsToScreen(points: TracePoint[], viewport: MapViewport): ScreenPoint[] {
  return validTracePoints(points).map((p) => {
    const unit = lonLatToUnit(p.lat, p.lon);
    const pos = unitToScreen(unit.x, unit.y, viewport);
    return { x: pos.x, y: pos.y, lat: p.lat, lon: p.lon };
  });
}

/** 平移视野（dx/dy 为画布像素位移，正数表示内容向右/下拖动）。 */
export function panViewport(viewport: MapViewport, dx: number, dy: number): MapViewport {
  const worldPx = 256 * 2 ** viewport.zoom;
  return {
    ...viewport,
    centerX: clamp01(viewport.centerX - dx / worldPx),
    centerY: clamp01(viewport.centerY - dy / worldPx),
  };
}

/** 以画布中心缩放视野。 */
export function zoomViewport(viewport: MapViewport, delta: number): MapViewport {
  return { ...viewport, zoom: clamp(viewport.zoom + delta, MAP_MIN_ZOOM, MAP_MAX_ZOOM) };
}

/** 当前视野需要的整数瓦片范围与瓦片像素尺寸。 */
export function tileRangeFor(viewport: MapViewport): MapTileRange {
  const z = clamp(Math.round(viewport.zoom), 1, MAP_MAX_ZOOM);
  const count = 2 ** z;
  const worldPx = 256 * 2 ** viewport.zoom;
  const halfW = viewport.width / 2;
  const halfH = viewport.height / 2;
  const leftUnit = viewport.centerX - halfW / worldPx;
  const rightUnit = viewport.centerX + halfW / worldPx;
  const topUnit = viewport.centerY - halfH / worldPx;
  const bottomUnit = viewport.centerY + halfH / worldPx;
  return {
    z,
    x0: clamp(Math.floor(leftUnit * count), 0, count - 1),
    x1: clamp(Math.floor(rightUnit * count), 0, count - 1),
    y0: clamp(Math.floor(topUnit * count), 0, count - 1),
    y1: clamp(Math.floor(bottomUnit * count), 0, count - 1),
    worldPx,
    tileSize: 256 * 2 ** (viewport.zoom - z),
  };
}

/** 列出当前视野全部瓦片（带逻辑画布像素位置/尺寸），用于真实底图渲染。 */
export function tilesForViewport(viewport: MapViewport, maxTiles = 64): MapTile[] {
  const range = tileRangeFor(viewport);
  const count = 2 ** range.z;
  const tiles: MapTile[] = [];
  const cols = range.x1 - range.x0 + 1;
  const rows = range.y1 - range.y0 + 1;
  if (cols * rows > maxTiles) return tiles;
  for (let ty = range.y0; ty <= range.y1; ty += 1) {
    for (let tx = range.x0; tx <= range.x1; tx += 1) {
      const unitX = tx / count;
      const unitY = ty / count;
      const pos = unitToScreen(unitX, unitY, viewport);
      tiles.push({ z: range.z, x: tx, y: ty, left: pos.x, top: pos.y, size: range.tileSize });
    }
  }
  return tiles;
}

/** 当前缩放下的比例尺（自动挑选不超过最大宽度的整数值）。 */
export function scaleBarFor(viewport: MapViewport): { metres: number; px: number } | null {
  if (!Number.isFinite(viewport.zoom)) return null;
  const n = Math.PI - 2 * Math.PI * viewport.centerY;
  const lat = (180 / Math.PI) * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n)));
  const metresPerPx = (156543.03392 * Math.max(0.05, Math.cos((lat * Math.PI) / 180))) / 2 ** viewport.zoom;
  const maxPx = Math.max(28, Math.min(110, viewport.width * 0.28));
  const choices = [5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000, 50000, 100000];
  let picked: { metres: number; px: number } | null = null;
  for (const metres of choices) {
    const px = metres / metresPerPx;
    if (px <= maxPx) picked = { metres, px: Math.max(6, px) };
  }
  return picked;
}

export function fmtDistance(metres: number): string {
  const m = Math.max(0, Math.round(metres));
  if (m < 1000) return `${m} m`;
  return `${(m / 1000).toFixed(m < 10000 ? 1 : 0)} km`;
}

export function emptyMapTrace(date: string): MapTrace {
  return {
    date,
    points: [],
    stats: { points: 0, distance_m: 0, start: null, end: null, first_place: '', last_place: '' },
  };
}