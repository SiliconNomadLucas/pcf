/* PFC 轨迹地图：Esri Light Gray 浅灰底图 + 轨迹折线 + 起终点标记。
   使用与主站「碳基足迹」一致的极简浅灰地图风格，并按当天活动范围自动缩放到刚好容纳全部点。
   仅依赖浏览器 DOM，不引入第三方库；桌面网页与移动端共用。 */
(function (global) {
  'use strict';

  const SVG_NS = 'http://www.w3.org/2000/svg';
  const TILE_BASE = 'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Base/MapServer/tile';
  const TILE_LABEL = 'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Reference/MapServer/tile';
  const MIN_ZOOM = 2;
  const MAX_ZOOM = 18;
  const controllers = new WeakMap();

  function make(doc, tag, cls, text) {
    const el = doc.createElement(tag);
    if (cls) el.className = cls;
    if (text != null) el.textContent = text;
    return el;
  }

  function svg(doc, tag, attrs) {
    const el = doc.createElementNS(SVG_NS, tag);
    if (attrs) Object.keys(attrs).forEach((k) => el.setAttribute(k, String(attrs[k])));
    return el;
  }

  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
  function clamp01(v) { return clamp(v, 0, 1); }
  function fmtDistance(metres) {
    const m = Math.max(0, Math.round(Number(metres) || 0));
    if (m < 1000) return `${m} m`;
    return `${(m / 1000).toFixed(m < 10000 ? 1 : 0)} km`;
  }

  function validPoints(points) {
    return (Array.isArray(points) ? points : []).filter((p) =>
      Number.isFinite(p.lat) && Number.isFinite(p.lon) && Math.abs(p.lat) <= 90 && Math.abs(p.lon) <= 180
    );
  }

  function lonLatToUnit(lat, lon) {
    const closedLat = clamp(lat, -85.05112878, 85.05112878);
    const rad = closedLat * Math.PI / 180;
    return {
      x: (clamp(lon, -180, 180) + 180) / 360,
      y: (1 - Math.log(Math.tan(Math.PI / 4 + rad / 2)) / Math.PI) / 2,
    };
  }

  function fitViewport(points, width, height, padding) {
    const valid = validPoints(points);
    if (!valid.length) return null;
    const pad = clamp(padding, 0, Math.min(width, height) / 3);
    const units = valid.map((p) => lonLatToUnit(p.lat, p.lon));
    const xs = units.map((u) => u.x);
    const ys = units.map((u) => u.y);
    const minX = Math.min.apply(null, xs), maxX = Math.max.apply(null, xs);
    const minY = Math.min.apply(null, ys), maxY = Math.max.apply(null, ys);
    const spanX = maxX - minX, spanY = maxY - minY;
    const availW = Math.max(1, width - pad * 2);
    const availH = Math.max(1, height - pad * 2);
    let zoom = 15;
    if (spanX > 1e-12 || spanY > 1e-12) {
      const zx = spanX > 1e-12 ? Math.log2(availW / (spanX * 256)) : Infinity;
      const zy = spanY > 1e-12 ? Math.log2(availH / (spanY * 256)) : Infinity;
      const fit = Math.min(zx, zy);
      zoom = Number.isFinite(fit) ? fit : 15;
    }
    zoom = clamp(zoom, MIN_ZOOM, MAX_ZOOM);
    return {
      centerX: clamp01((minX + maxX) / 2),
      centerY: clamp01((minY + maxY) / 2),
      zoom,
      width,
      height,
      padding: pad,
      fitZoom: zoom,
    };
  }

  function unitToScreen(x, y, view) {
    const worldPx = 256 * Math.pow(2, view.zoom);
    return { x: (x - view.centerX) * worldPx + view.width / 2, y: (y - view.centerY) * worldPx + view.height / 2 };
  }

  function projectPoints(points, view) {
    return validPoints(points).map((p) => {
      const u = lonLatToUnit(p.lat, p.lon);
      const s = unitToScreen(u.x, u.y, view);
      return { x: s.x, y: s.y, lat: p.lat, lon: p.lon };
    });
  }

  function panView(view, dx, dy) {
    const worldPx = 256 * Math.pow(2, view.zoom);
    return Object.assign({}, view, {
      centerX: clamp01(view.centerX - dx / worldPx),
      centerY: clamp01(view.centerY - dy / worldPx),
    });
  }

  function zoomView(view, delta) {
    return Object.assign({}, view, { zoom: clamp(view.zoom + delta, MIN_ZOOM, MAX_ZOOM) });
  }

  function tilesFor(view) {
    const z = clamp(Math.round(view.zoom), 1, MAX_ZOOM);
    const count = Math.pow(2, z);
    const worldPx = 256 * Math.pow(2, view.zoom);
    const leftUnit = view.centerX - (view.width / 2) / worldPx;
    const rightUnit = view.centerX + (view.width / 2) / worldPx;
    const topUnit = view.centerY - (view.height / 2) / worldPx;
    const bottomUnit = view.centerY + (view.height / 2) / worldPx;
    const x0 = clamp(Math.floor(leftUnit * count), 0, count - 1);
    const x1 = clamp(Math.floor(rightUnit * count), 0, count - 1);
    const y0 = clamp(Math.floor(topUnit * count), 0, count - 1);
    const y1 = clamp(Math.floor(bottomUnit * count), 0, count - 1);
    const size = 256 * Math.pow(2, view.zoom - z);
    const out = [];
    if ((x1 - x0 + 1) * (y1 - y0 + 1) > 64) return out;
    for (let ty = y0; ty <= y1; ty += 1) {
      for (let tx = x0; tx <= x1; tx += 1) {
        const pos = unitToScreen(tx / count, ty / count, view);
        out.push({ z, x: tx, y: ty, left: pos.x, top: pos.y, size });
      }
    }
    return out;
  }

  function scaleBarFor(view) {
    const n = Math.PI - 2 * Math.PI * view.centerY;
    const lat = 180 / Math.PI * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n)));
    const mpp = 156543.03392 * Math.max(0.05, Math.cos(lat * Math.PI / 180)) / Math.pow(2, view.zoom);
    const maxPx = Math.max(28, Math.min(110, view.width * 0.28));
    let picked = null;
    [5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000, 50000, 100000].forEach((metres) => {
      const px = metres / mpp;
      if (px <= maxPx) picked = { metres, px: Math.max(6, px) };
    });
    return picked;
  }

  function pct(value, total) { return (value / total * 100).toFixed(3) + '%'; }

  function drawMap(doc, host, points, opts) {
    const measuredWidth = Math.round(host.clientWidth || 0);
    const width = Math.max(280, measuredWidth || 640);
    const height = width < 520 ? Math.max(210, Math.round(width * 0.68)) : Math.round(width * 0.46);
    const padding = width < 420 ? 24 : 36;
    const initial = fitViewport(points, width, height, padding);
    if (!initial) return;

    const wrap = make(doc, 'div', 'pfc-map__map');
    const stage = make(doc, 'div', 'pfc-map__stage');
    stage.dataset.role = 'map-stage';
    stage.tabIndex = 0;
    stage.setAttribute('role', 'application');
    stage.setAttribute('aria-label', '当天位置轨迹地图，可拖动平移，右上角按钮可缩放或适应轨迹');
    stage.style.aspectRatio = `${width} / ${height}`;
    wrap.appendChild(stage);

    const controls = make(doc, 'div', 'pfc-map__controls');
    [['+', 'map-zoom-in', '放大地图', '放大'], ['−', 'map-zoom-out', '缩小地图', '缩小'], ['适应', 'map-fit', '适应当天轨迹范围', '适应当天轨迹范围']]
      .forEach(([text, action, aria, title]) => {
        const btn = make(doc, 'button', 'pfc-map__control' + (action === 'map-fit' ? ' pfc-map__control--fit' : ''), text);
        btn.type = 'button';
        btn.dataset.action = action;
        btn.setAttribute('aria-label', aria);
        btn.title = title;
        controls.appendChild(btn);
      });
    wrap.appendChild(controls);

    const foot = make(doc, 'div', 'pfc-map__foot');
    const footNote = make(doc, 'span', '', 'Esri 浅灰底图 · 按当天活动范围自动缩放');
    footNote.title = 'Esri, HERE, Garmin, © OpenStreetMap contributors, and the GIS user community';
    const tileNote = make(doc, 'span', 'pfc-map__tile-note', '底图瓦片加载失败，仅显示轨迹');
    foot.appendChild(footNote);
    foot.appendChild(tileNote);

    let view = initial;
    let dragging = false, lastX = 0, lastY = 0, baseTiles = 0, baseErrors = 0;

    function showPopup(x, y, text) {
      const old = stage.querySelector('.pfc-map__popup');
      if (old) old.remove();
      const popup = make(doc, 'div', 'pfc-map__popup', text);
      popup.style.left = pct(x, width);
      popup.style.top = pct(y, height);
      popup.style.setProperty('--popup-shift', y < 44 ? 'calc(100% + 8px)' : 'calc(-100% - 10px)');
      stage.appendChild(popup);
    }

    function addMarker(x, y, kind, label, popupText) {
      const marker = make(doc, 'button', `pfc-map__marker pfc-map__marker--${kind}`, label);
      marker.type = 'button';
      marker.dataset.role = `trace-${kind}`;
      marker.setAttribute('aria-label', popupText);
      marker.setAttribute('aria-expanded', 'false');
      marker.title = popupText;
      marker.style.left = pct(x, width);
      marker.style.top = pct(y, height);
      marker.addEventListener('pointerdown', (e) => e.stopPropagation());
      marker.addEventListener('click', (e) => {
        e.stopPropagation();
        const existing = stage.querySelector('.pfc-map__popup');
        if (existing) { existing.remove(); marker.setAttribute('aria-expanded', 'false'); return; }
        showPopup(x, y, popupText);
        marker.setAttribute('aria-expanded', 'true');
      });
      stage.appendChild(marker);
    }

    function renderScene() {
      stage.replaceChildren();
      stage.dataset.zoom = view.zoom.toFixed(2);
      stage.dataset.center = `${view.centerX.toFixed(6)},${view.centerY.toFixed(6)}`;
      const baseLayer = make(doc, 'div', 'pfc-map__tiles pfc-map__tiles--base');
      const labelLayer = make(doc, 'div', 'pfc-map__tiles pfc-map__tiles--labels');
      const tiles = tilesFor(view);
      baseTiles = 0; baseErrors = 0; tileNote.classList.remove('is-visible');
      tiles.forEach((tile) => {
        function tileImg(cls, baseUrl, isBase) {
          const img = doc.createElement('img');
          img.className = `pfc-map__tile ${cls}`;
          img.alt = '';
          img.draggable = false;
          img.setAttribute('referrerpolicy', 'no-referrer');
          img.dataset.tile = `${tile.z}/${tile.x}/${tile.y}`;
          img.src = `${baseUrl}/${tile.z}/${tile.y}/${tile.x}`;
          img.style.left = pct(tile.left, width);
          img.style.top = pct(tile.top, height);
          img.style.width = pct(tile.size, width);
          img.style.height = pct(tile.size, height);
          if (isBase) {
            baseTiles += 1;
            img.addEventListener('error', () => {
              img.classList.add('is-failed');
              baseErrors += 1;
              if (baseTiles > 0 && baseErrors >= baseTiles) tileNote.classList.add('is-visible');
            });
          }
          return img;
        }
        baseLayer.appendChild(tileImg('pfc-map__tile--base', TILE_BASE, true));
        labelLayer.appendChild(tileImg('pfc-map__tile--labels', TILE_LABEL, false));
      });
      stage.appendChild(baseLayer);
      stage.appendChild(labelLayer);
      stage.dataset.tileCount = String(tiles.length);

      const sandbox = svg(doc, 'svg', {
        viewBox: `0 0 ${width} ${height}`,
        class: 'pfc-map__canvas',
        preserveAspectRatio: 'none',
        role: 'img',
        'aria-label': '当天位置轨迹与起终点',
      });
      const title = svg(doc, 'title');
      title.textContent = '当天活动轨迹地图，底图自动适配全部轨迹点';
      sandbox.appendChild(title);
      const pts = projectPoints(points, view);

      const bar = scaleBarFor(view);
      if (bar) {
        const sx = 16, sy = height - 15;
        sandbox.appendChild(svg(doc, 'line', { x1: sx, y1: sy, x2: sx + bar.px, y2: sy, class: 'pfc-map__scale-line' }));
        sandbox.appendChild(svg(doc, 'line', { x1: sx, y1: sy - 4, x2: sx, y2: sy + 3, class: 'pfc-map__scale-line' }));
        sandbox.appendChild(svg(doc, 'line', { x1: sx + bar.px, y1: sy - 4, x2: sx + bar.px, y2: sy + 3, class: 'pfc-map__scale-line' }));
        const scaleText = svg(doc, 'text', { x: sx + bar.px / 2, y: sy - 7, class: 'pfc-map__scale-text' });
        scaleText.textContent = fmtDistance(bar.metres);
        sandbox.appendChild(scaleText);
      }
      if (pts.length > 1) {
        const poly = pts.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
        sandbox.appendChild(svg(doc, 'polyline', { points: poly, class: 'pfc-map__path-halo' }));
        sandbox.appendChild(svg(doc, 'polyline', { points: poly, class: 'pfc-map__path' }));
      }
      for (let i = 1; i < pts.length - 1; i += 1) {
        sandbox.appendChild(svg(doc, 'circle', { cx: pts[i].x.toFixed(1), cy: pts[i].y.toFixed(1), r: 2.8, class: 'pfc-map__stop' }));
      }
      stage.appendChild(sandbox);

      const start = points[0], end = points[points.length - 1];
      const sPt = pts[0], ePt = pts[pts.length - 1];
      if (start && sPt) {
        const place = start.place || '起点';
        const startText = `起点 · ${place} · ${opts.hhmm(start.ts)}`;
        if (end && ePt && Math.hypot(ePt.x - sPt.x, ePt.y - sPt.y) < 14) {
          addMarker(sPt.x, sPt.y, 'both', '起终', `起/终 · ${place} · ${opts.hhmm(start.ts)} → ${opts.hhmm(end.end_ts || end.ts)}`);
        } else {
          addMarker(sPt.x, sPt.y, 'start', '起', startText);
          if (end && ePt) addMarker(ePt.x, ePt.y, 'end', '终', `终点 · ${end.place || place} · ${opts.hhmm(end.end_ts || end.ts)}`);
        }
      }
    }

    function bindControl(btn, handler) {
      btn.addEventListener('pointerdown', (e) => e.stopPropagation());
      btn.addEventListener('click', (e) => { e.stopPropagation(); handler(); });
    }
    const zoomIn = controls.querySelector('[data-action="map-zoom-in"]');
    const zoomOut = controls.querySelector('[data-action="map-zoom-out"]');
    const fitBtn = controls.querySelector('[data-action="map-fit"]');
    bindControl(zoomIn, () => { view = zoomView(view, 1); renderScene(); });
    bindControl(zoomOut, () => { view = zoomView(view, -1); renderScene(); });
    bindControl(fitBtn, () => { view = initial; renderScene(); });

    stage.addEventListener('pointerdown', (e) => {
      if (e.target && e.target.closest && e.target.closest('button')) return;
      dragging = true; lastX = e.clientX; lastY = e.clientY;
      stage.classList.add('is-dragging');
      try { stage.setPointerCapture(e.pointerId); } catch (_) {}
    });
    stage.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      const dx = e.clientX - lastX, dy = e.clientY - lastY;
      if (!dx && !dy) return;
      lastX = e.clientX; lastY = e.clientY;
      const rect = stage.getBoundingClientRect();
      const scaleX = rect && rect.width ? width / rect.width : 1;
      const scaleY = rect && rect.height ? height / rect.height : 1;
      view = panView(view, dx * scaleX, dy * scaleY);
      renderScene();
    });
    function endDrag(e) {
      if (!dragging) return;
      dragging = false; stage.classList.remove('is-dragging');
      try { stage.releasePointerCapture(e.pointerId); } catch (_) {}
    }
    stage.addEventListener('pointerup', endDrag);
    stage.addEventListener('pointercancel', endDrag);
    stage.addEventListener('keydown', (e) => {
      if (e.key === '+' || e.key === '=') { e.preventDefault(); view = zoomView(view, 1); renderScene(); }
      else if (e.key === '-' || e.key === '_') { e.preventDefault(); view = zoomView(view, -1); renderScene(); }
      else if (e.key === '0') { e.preventDefault(); view = initial; renderScene(); }
      else if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) {
        e.preventDefault();
        view = panView(view,
          e.key === 'ArrowLeft' ? 40 : e.key === 'ArrowRight' ? -40 : 0,
          e.key === 'ArrowUp' ? 40 : e.key === 'ArrowDown' ? -40 : 0);
        renderScene();
      }
    });

    renderScene();
    wrap.appendChild(foot);
    host.appendChild(wrap);
  }

  function render(host, opts) {
    if (!host) return;
    const old = controllers.get(host);
    if (old && old.destroy) old.destroy();
    controllers.delete(host);
    while (host.firstChild) host.removeChild(host.firstChild);
    const doc = host.ownerDocument;
    const state = opts || {};
    const data = state.data || null;
    const points = data && Array.isArray(data.points) ? data.points : [];

    const head = make(doc, 'div', 'pfc-map__head');
    const headText = make(doc, 'div', 'pfc-map__head-text');
    const titleLine = make(doc, 'div', 'pfc-map__title-line');
    titleLine.appendChild(make(doc, 'h3', 'pfc-map__title', '地图与轨迹'));
    if (points.length > 0) {
      titleLine.appendChild(make(doc, 'span', 'pfc-map__badge', `${points.length} 个点 · ${fmtDistance(data.stats && data.stats.distance_m)}`));
    }
    headText.appendChild(titleLine);
    const sub = make(doc, 'div', 'pfc-map__sub');
    if (state.loading) sub.textContent = '正在读取当天位置…';
    else if (state.error) sub.textContent = `轨迹不可用：${state.error}`;
    else if (!points.length) sub.textContent = '当天没有带坐标的位置记录（检查手机位置权限或当天是否未出门）';
    else {
      const start = state.hhmm(data.stats && data.stats.start ? data.stats.start : null);
      const end = state.hhmm(data.stats && data.stats.end ? data.stats.end : null);
      const places = [data.stats && data.stats.first_place, data.stats && data.stats.last_place].filter((p, i, arr) => p && arr.indexOf(p) === i);
      sub.textContent = `${start} → ${end}${places.length ? ` · ${places.join(' → ')}` : ''}`;
    }
    headText.appendChild(sub);
    head.appendChild(headText);
    const privacyNote = make(doc, 'span', 'pfc-map__privacy', '坐标仅经 Hub 返回，不写入归档');
    privacyNote.title = '轨迹只在浏览器界面渲染，不会写入 PFC/trace 归档';
    head.appendChild(privacyNote);
    host.appendChild(head);

    if (state.privacy) { host.appendChild(make(doc, 'div', 'pfc-map__empty', '隐私模式下已隐藏轨迹')); return; }
    if (state.loading) {
      const sk = make(doc, 'div', 'pfc-map__skeleton');
      sk.setAttribute('aria-hidden', 'true');
      host.appendChild(sk);
      return;
    }
    if (state.error) { host.appendChild(make(doc, 'div', 'pfc-map__empty', 'Hub 不可达或该日期无轨迹数据')); return; }
    if (!points.length) { host.appendChild(make(doc, 'div', 'pfc-map__empty', '暂无轨迹可画')); return; }
    drawMap(doc, host, points, {
      hhmm: (iso) => (iso ? state.hhmm(iso) : '--:--'),
    });
  }

  global.PfcTraceMap = { render, fitViewport, fmtDistance };
})(window);