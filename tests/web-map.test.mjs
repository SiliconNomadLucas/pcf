// 网页端轨迹地图：真实底图瓦片、自动适配视野、起终点气泡、隐私与空状态。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const mapScript = fs.readFileSync(path.join(root, 'hub', 'web', 'map.js'), 'utf8');

const POINTS = [
  { lat: 22.54, lon: 114.05, ts: '2026-12-18T08:00:00+08:00', end_ts: '2026-12-18T08:30:00+08:00', place: '家', source: 'android' },
  { lat: 22.545, lon: 114.055, ts: '2026-12-18T09:00:00+08:00', end_ts: '2026-12-18T09:10:00+08:00', place: '路上', source: 'android' },
  { lat: 22.55, lon: 114.06, ts: '2026-12-18T09:30:00+08:00', end_ts: '2026-12-18T18:00:00+08:00', place: '公司', source: 'android' },
];

function hhmm(iso) {
  if (!iso) return '--:--';
  const m = /T(\d{2}:\d{2})/.exec(iso);
  return m ? m[1] : '--:--';
}

function setup() {
  const dom = new JSDOM('<!doctype html><html><body><div id="mapBox"></div></body></html>', { runScripts: 'outside-only' });
  dom.window.eval(mapScript);
  return dom;
}

function payload(points) {
  return {
    date: '2026-12-18',
    points,
    stats: {
      points: points.length,
      distance_m: points.length > 1 ? 1570 : 0,
      start: points[0]?.ts ?? null,
      end: points[points.length - 1]?.end_ts ?? null,
      first_place: points[0]?.place ?? '',
      last_place: points[points.length - 1]?.place ?? '',
    },
  };
}

test('网页地图：Esri 浅灰底图、轨迹折线与自动视野', () => {
  const dom = setup();
  const { window } = dom;
  const host = window.document.getElementById('mapBox');
  assert.equal(typeof window.PfcTraceMap.render, 'function');
  window.PfcTraceMap.render(host, { loading: false, error: '', data: payload(POINTS), hhmm });

  assert.match(host.textContent, /地图与轨迹/);
  assert.match(host.textContent, /3 个点 · 1\.6 km/);
  assert.match(host.textContent, /08:00 → 18:00 · 家 → 公司/);
  assert.match(host.textContent, /Esri/);
  assert.doesNotMatch(host.textContent, /浅灰底图|自动缩放|隐私/);
  const stage = host.querySelector('.pfc-map__stage');
  assert.ok(stage);
  const base = host.querySelectorAll('img.pfc-map__tile--base');
  const labels = host.querySelectorAll('img.pfc-map__tile--labels');
  assert.ok(base.length > 0 && labels.length > 0);
  assert.equal(base.length, labels.length);
  assert.match(base[0].getAttribute('src'), /World_Light_Gray_Base\/MapServer\/tile\/\d+\/\d+\/\d+$/);
  assert.match(labels[0].getAttribute('src'), /World_Light_Gray_Reference\/MapServer\/tile/);
  assert.equal(stage.dataset.tileCount, String(base.length));
  const zoom = Number(stage.dataset.zoom);
  assert.ok(Number.isFinite(zoom) && zoom > 2 && zoom < 18);
  const poly = host.querySelector('svg.pfc-map__canvas polyline.pfc-map__path');
  assert.ok(poly);
  assert.equal(poly.getAttribute('points').trim().split(/\s+/).length, 3);
  assert.equal(host.querySelectorAll('.pfc-map__marker').length, 2);
  assert.match(host.querySelector('.pfc-map__marker--start').getAttribute('aria-label'), /起点 · 家 · 08:00/);
  assert.match(host.querySelector('.pfc-map__marker--end').getAttribute('aria-label'), /终点 · 公司 · 18:00/);

  const start = host.querySelector('.pfc-map__marker--start');
  start.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  assert.match(host.querySelector('.pfc-map__popup').textContent, /起点 · 家 · 08:00/);
  start.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  assert.equal(host.querySelector('.pfc-map__popup'), null);

  host.querySelector('[data-action="map-zoom-in"]').dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  assert.equal(Number(stage.dataset.zoom), zoom + 1);
  host.querySelector('[data-action="map-fit"]').dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  assert.equal(Number(stage.dataset.zoom), zoom);
});

test('网页地图：无隐私模式、空数据与单点视野', () => {
  const dom = setup();
  const { window } = dom;
  const host = window.document.getElementById('mapBox');
  window.PfcTraceMap.render(host, { loading: false, error: '', data: payload(POINTS), hhmm });
  assert.ok(host.querySelector('.pfc-map__stage'), '轨迹地图应正常渲染');
  assert.doesNotMatch(host.textContent, /隐私/);
  assert.doesNotMatch(mapScript, /privacy|隐私模式/, '网页地图不再有隐私模式分支');

  window.PfcTraceMap.render(host, { loading: false, error: '', data: payload([]), hhmm });
  assert.equal(host.querySelector('.pfc-map__stage'), null);
  assert.match(host.textContent, /当天无位置记录/);
  assert.match(host.textContent, /暂无轨迹/);
  assert.doesNotMatch(host.textContent, /没有带坐标|可画/);

  window.PfcTraceMap.render(host, { loading: false, error: '', data: payload([POINTS[0]]), hhmm });
  assert.ok(host.querySelector('.pfc-map__marker--both'), '单点/原地不动时显示起终合并标记');

  const one = window.PfcTraceMap.fitViewport([POINTS[0]], 640, 300, 36);
  assert.equal(one.zoom, 15);
  assert.equal(window.PfcTraceMap.fitViewport([], 640, 300, 36), null);
});