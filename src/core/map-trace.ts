/**
 * 行程轨迹（无底图）：Hub 返回当天带经纬度的位置点，这里只做投影与统计。
 * 坐标不落盘、不写入 PFC/trace 归档，隐私模式由视图层隐藏。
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