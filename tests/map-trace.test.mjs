// 行程轨迹：等比投影/距离/比例尺，以及时间轴内的地图面板（加载、空数据、隐私模式）。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { click, flush, openPlugin } from './helpers/plugin-harness.mjs';
import { loadTsModule } from './helpers/load-ts.mjs';

const map = loadTsModule('src/core/map-trace.ts');

const POINTS = [
  { lat: 22.54, lon: 114.05, ts: '2026-12-18T08:00:00+08:00', end_ts: '2026-12-18T08:30:00+08:00', place: '家', source: 'android' },
  { lat: 22.545, lon: 114.055, ts: '2026-12-18T09:00:00+08:00', end_ts: '2026-12-18T09:10:00+08:00', place: '路上', source: 'android' },
  { lat: 22.55, lon: 114.06, ts: '2026-12-18T09:30:00+08:00', end_ts: '2026-12-18T18:00:00+08:00', place: '公司', source: 'android' },
];

test('map-trace：等比投影、累计距离、比例尺与单点居中', () => {
  const p = map.projectTrace(POINTS, 640, 300, 34);
  assert.equal(p.points.length, 3);
  assert.ok(p.points[1].x > p.points[0].x, '向东应向右');
  assert.ok(p.points[1].y < p.points[0].y, '向北应向上');
  assert.ok(p.points.every((pt) => pt.x >= 34 - 0.5 && pt.x <= 606.5));
  assert.ok(p.points.every((pt) => pt.y >= 34 - 0.5 && pt.y <= 266.5));
  assert.ok(p.distance_m > 1000 && p.distance_m < 3000, String(p.distance_m));
  assert.ok(p.scale && p.scale.metres >= 50 && p.scale.px > 0);

  const one = map.projectTrace([POINTS[0]], 640, 300, 34);
  assert.equal(one.points.length, 1);
  assert.equal(one.points[0].x, 320);
  assert.equal(one.points[0].y, 150);
  assert.equal(one.scale, null);
  assert.equal(one.distance_m, 0);

  assert.equal(map.fmtDistance(860), '860 m');
  assert.equal(map.fmtDistance(3420), '3.4 km');
  assert.equal(map.projectTrace([], 640, 300).points.length, 0);
});

test('map-trace：地图视野自动适配当天活动范围并刚好纳入全部轨迹点', () => {
  const fitted = map.fitMapViewport(POINTS, 640, 300, 36);
  assert.ok(fitted && fitted.zoom > 2 && fitted.zoom < 18);
  const screen = map.projectPointsToScreen(POINTS, fitted);
  assert.equal(screen.length, 3);
  for (const pt of screen) {
    assert.ok(pt.x >= 36 - 0.5 && pt.x <= 640 - 36 + 0.5, `x=${pt.x}`);
    assert.ok(pt.y >= 36 - 0.5 && pt.y <= 300 - 36 + 0.5, `y=${pt.y}`);
  }
  const xs = screen.map((p) => p.x);
  const ys = screen.map((p) => p.y);
  const touchesWidth = Math.min(...xs) - 36 < 0.5 || 640 - 36 - Math.max(...xs) < 0.5;
  const touchesHeight = Math.min(...ys) - 36 < 0.5 || 300 - 36 - Math.max(...ys) < 0.5;
  assert.ok(touchesWidth || touchesHeight, '轨迹应至少贴合一个方向的内边距，而不是缩成一团');

  const wide = map.fitMapViewport(
    [
      { lat: 22.54, lon: 114.05, ts: '', end_ts: '', place: '', source: '' },
      { lat: 39.9, lon: 116.4, ts: '', end_ts: '', place: '', source: '' },
    ],
    640,
    300,
    36,
  );
  assert.ok(wide && wide.zoom < fitted.zoom, '活动范围更大时应自动缩小比例');

  const single = map.fitMapViewport([POINTS[0]], 640, 300, 36);
  assert.ok(single);
  assert.equal(single.zoom, 15);
  assert.equal(map.fitMapViewport([], 640, 300), null);

  const tiles = map.tilesForViewport(fitted, 64);
  assert.ok(tiles.length > 0 && tiles.length <= 64);
  assert.ok(tiles.every((t) => t.size > 128 && t.size < 512), '瓦片应随连续缩放级别缩放');
  assert.ok(Math.min(...tiles.map((t) => t.left)) <= 0.5, '底图瓦片应覆盖画布左缘');
  assert.ok(Math.max(...tiles.map((t) => t.left + t.size)) >= 640 - 0.5, '底图瓦片应覆盖画布右缘');
  const bar = map.scaleBarFor(fitted);
  assert.ok(bar && bar.px > 0 && bar.px <= 110);

  const zoomed = map.zoomViewport(fitted, 1);
  assert.equal(zoomed.zoom, fitted.zoom + 1);
  const panned = map.panViewport(fitted, 40, 0);
  assert.ok(panned.centerX < fitted.centerX, '内容向右拖动时视野中心应向西移动');
});

function timelinePayload(date) {
  return {
    date,
    generated_at: `${date}T10:00:00+08:00`,
    refresh_interval_minutes: 15,
    next_refresh_at: '2099-01-01T00:00:00+08:00',
    stale: false,
    summary: { sources: {} },
    items: [],
    gaps: [],
  };
}

function mapPayload(date, points = POINTS) {
  const distance = points.length > 1 ? 1570 : 0;
  return {
    date,
    points,
    stats: {
      points: points.length,
      distance_m: distance,
      start: points[0]?.ts ?? null,
      end: points[points.length - 1]?.end_ts ?? null,
      first_place: points[0]?.place ?? '',
      last_place: points[points.length - 1]?.place ?? '',
    },
  };
}

function localDate() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

test('时间轴地图：显示轨迹、点位数与起终点，不再有隐私模式', async () => {
  const date = localDate();
  const env = await openPlugin({
    files: { 'PFC/Todo.md': '' },
    pluginData: { hubUrl: 'http://hub.test', hubToken: 'pfc_test_token', hubAutoArchive: false },
  });
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes('/api/v1/map/')) return { ok: true, status: 200, json: async () => mapPayload(date) };
    if (u.endsWith('/api/v1/sources')) return { ok: true, status: 200, json: async () => ({ sources: [], adapters: {} }) };
    if (u.includes('/api/v1/days')) return { ok: true, status: 200, json: async () => ({ days: [] }) };
    return { ok: true, status: 200, json: async () => timelinePayload(date) };
  };
  let view;
  try {
    const factory = env.plugin._views.get('pfc-timeline-view');
    view = factory(env.app.workspace.getLeaf('tab'));
    await view.onOpen();
    await flush(8);
    const box = view.contentEl.querySelector('[data-role="tl-map"]');
    assert.ok(box, '时间轴应有地图区');
    assert.equal(box.hidden, false);
    assert.match(box.textContent, /地图与轨迹/);
    assert.match(box.textContent, /3 个点 · 1\.6 km/);
    assert.match(box.textContent, /家 → 公司/);
    const stage = box.querySelector('.pfc-map__stage');
    assert.ok(stage, '应渲染真实底图地图舞台');
    assert.match(stage.getAttribute('aria-label'), /当天位置轨迹地图/);
    const baseTiles = box.querySelectorAll('img.pfc-map__tile--base');
    const labelTiles = box.querySelectorAll('img.pfc-map__tile--labels');
    assert.ok(baseTiles.length > 0, '应加载 Esri 浅灰底图瓦片');
    assert.ok(labelTiles.length > 0, '应叠加地名标注瓦片');
    assert.equal(baseTiles.length, labelTiles.length);
    assert.match(baseTiles[0].getAttribute('src'), /^https:\/\/server\.arcgisonline\.com\/.*World_Light_Gray_Base\/MapServer\/tile\/\d+\/\d+\/\d+$/);
    assert.match(labelTiles[0].getAttribute('src'), /World_Light_Gray_Reference\/MapServer\/tile/);
    assert.equal(stage.dataset.tileCount, String(baseTiles.length));
    const fitZoom = Number(stage.dataset.zoom);
    assert.ok(Number.isFinite(fitZoom) && fitZoom > 2 && fitZoom < 18);
    assert.match(box.textContent, /Esri/);
    assert.doesNotMatch(box.textContent, /浅灰底图|自动缩放|隐私/);
    assert.equal(view.contentEl.querySelector('[data-action="tl-privacy"]'), null, '隐私按钮已移除');
    assert.ok(stage, '无隐私模式，轨迹地图始终渲染');

    const svg = box.querySelector('svg.pfc-map__canvas');
    assert.ok(svg, '应渲染轨迹叠加层 SVG');
    const poly = svg.querySelector('polyline.pfc-map__path');
    assert.ok(poly, '应渲染轨迹折线');
    assert.ok(svg.querySelector('polyline.pfc-map__path-halo'), '轨迹应有白色描边提高底图上可读性');
    assert.equal(poly.getAttribute('points').trim().split(/\s+/).length, 3);
    const startMarker = box.querySelector('.pfc-map__marker--start');
    const endMarker = box.querySelector('.pfc-map__marker--end');
    assert.ok(startMarker && endMarker, '起终点各一个圆形标记');
    assert.match(startMarker.getAttribute('aria-label'), /起点 · 家 · 08:00/);
    assert.match(endMarker.getAttribute('aria-label'), /终点 · 公司 · 18:00/);
    click(startMarker, env.win);
    assert.match(box.textContent, /起点 · 家 · 08:00/);
    click(startMarker, env.win);
    assert.equal(box.querySelector('.pfc-map__popup'), null, '再次点击标记应关闭气泡');

    click(box.querySelector('[data-action="map-zoom-in"]'), env.win);
    await flush(1);
    assert.equal(Number(stage.dataset.zoom), fitZoom + 1);
    const beforeWheel = Number(stage.dataset.zoom);
    stage.dispatchEvent(new env.win.WheelEvent('wheel', { deltaY: -120, bubbles: true, cancelable: true }));
    await flush(1);
    assert.equal(Number(stage.dataset.zoom), beforeWheel + 1, '滚轮向上放大一级');
    stage.dispatchEvent(new env.win.WheelEvent('wheel', { deltaY: 120, bubbles: true, cancelable: true }));
    await flush(1);
    assert.equal(Number(stage.dataset.zoom), beforeWheel, '滚轮向下缩小一级');
    click(box.querySelector('[data-action="map-fit"]'), env.win);
    await flush(1);
    assert.equal(Number(stage.dataset.zoom), fitZoom);
    const centerBefore = stage.dataset.center;
    stage.dispatchEvent(new env.win.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    await flush(1);
    assert.notEqual(stage.dataset.center, centerBefore);
    click(box.querySelector('[data-action="map-fit"]'), env.win);
    await flush(1);
    assert.equal(stage.dataset.center, centerBefore);

    } finally {
    globalThis.fetch = originalFetch;
    if (view) await view.onClose();
    await env.cleanup();
  }
});

test('时间轴地图：当天无坐标时给出空状态', async () => {
  const date = localDate();
  const env = await openPlugin({
    files: { 'PFC/Todo.md': '' },
    pluginData: { hubUrl: 'http://hub.test', hubToken: 'pfc_test_token', hubAutoArchive: false },
  });
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes('/api/v1/map/')) return { ok: true, status: 200, json: async () => mapPayload(date, []) };
    if (u.endsWith('/api/v1/sources')) return { ok: true, status: 200, json: async () => ({ sources: [], adapters: {} }) };
    if (u.includes('/api/v1/days')) return { ok: true, status: 200, json: async () => ({ days: [] }) };
    return { ok: true, status: 200, json: async () => timelinePayload(date) };
  };
  let view;
  try {
    view = env.plugin._views.get('pfc-timeline-view')(env.app.workspace.getLeaf('tab'));
    await view.onOpen();
    await flush(8);
    const box = view.contentEl.querySelector('[data-role="tl-map"]');
    assert.equal(box.hidden, false);
    assert.match(box.textContent, /当天无位置记录/);
    assert.match(box.textContent, /暂无轨迹/);
    assert.doesNotMatch(box.textContent, /没有带坐标|可画/);
    assert.equal(box.querySelector('svg'), null);
  } finally {
    globalThis.fetch = originalFetch;
    if (view) await view.onClose();
    await env.cleanup();
  }
});