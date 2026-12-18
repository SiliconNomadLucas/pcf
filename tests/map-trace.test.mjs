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

test('时间轴地图：显示轨迹、点位数与起终点，隐私模式隐藏', async () => {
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
    const svg = box.querySelector('svg.pfc-map__canvas');
    assert.ok(svg, '应渲染轨迹 SVG');
    const poly = svg.querySelector('polyline.pfc-map__path');
    assert.ok(poly, '应渲染轨迹折线');
    assert.equal(poly.getAttribute('points').trim().split(/\s+/).length, 3);
    assert.equal(svg.querySelectorAll('circle.pfc-map__dot').length, 2, '起终点各一个标记');

    click(view.contentEl.querySelector('[data-action="tl-privacy"]'), env.win);
    await flush(2);
    assert.equal(box.querySelector('svg'), null, '隐私模式不应渲染轨迹');
    assert.match(box.textContent, /隐私模式下已隐藏轨迹/);
    assert.match(box.textContent, /地图与轨迹/);

    click(view.contentEl.querySelector('[data-action="tl-privacy"]'), env.win);
    await flush(2);
    assert.ok(box.querySelector('svg'), '关闭隐私模式后恢复轨迹');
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
    assert.match(box.textContent, /当天没有带坐标的位置记录/);
    assert.match(box.textContent, /暂无轨迹可画/);
    assert.equal(box.querySelector('svg'), null);
  } finally {
    globalThis.fetch = originalFetch;
    if (view) await view.onClose();
    await env.cleanup();
  }
});