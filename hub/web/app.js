(() => {
  'use strict';
  const state = {
    token: localStorage.getItem('pfc_token') || '',
    date: '',
    timeline: null,
    days: [],
    filter: 'all',
    privacy: localStorage.getItem('pfc_privacy') === '1',
    brief: null,
    refreshing: false,
    autoTimer: null,
    map: { date: '', loading: false, error: '', data: null },
    mapSeq: 0,
  };
  const $ = (id) => document.getElementById(id);
  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const pad = (n) => String(n).padStart(2, '0');
  const todayStr = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
  const parseDay = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
  const shiftDay = (s, delta) => { const d = parseDay(s); d.setDate(d.getDate() + delta); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
  const fmtDate = (s) => { const d = parseDay(s); const w = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][d.getDay()]; return `${d.getMonth() + 1}月${d.getDate()}日 · ${w}`; };
  const hhmm = (iso) => { if (!iso) return '--:--'; const d = new Date(iso); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
  const fmtDur = (min) => { if (min == null) return '无数据'; if (min < 60) return `${Math.round(min)} 分钟`; const h = Math.floor(min / 60), m = Math.round(min % 60); return m ? `${h} 小时 ${m} 分` : `${h} 小时`; };

  async function api(path, opts = {}) {
    const headers = Object.assign({ 'Content-Type': 'application/json' }, opts.headers || {});
    if (state.token) headers.Authorization = `Bearer ${state.token}`;
    const resp = await fetch(path, Object.assign({}, opts, { headers }));
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      const err = new Error(data?.error?.message || `请求失败 (${resp.status})`);
      err.status = resp.status;
      err.code = data?.error?.code;
      throw err;
    }
    return data;
  }

  function showError(message) {
    const el = $('errorBanner');
    if (!message) { el.classList.add('hidden'); el.textContent = ''; return; }
    el.textContent = message;
    el.classList.remove('hidden');
  }

  function setConn(ok, text) {
    const pill = $('connPill');
    pill.classList.toggle('ok', ok === true);
    pill.classList.toggle('err', ok === false);
    $('connText').textContent = text;
  }

  async function ensureAuth() {
    try {
      const health = await fetch('api/v1/health').then((r) => r.json());
      setConn(true, health.bootstrapped ? 'Hub 在线' : 'Hub 待初始化');
      if (state.token) {
        try { await api('api/v1/auth/me'); return true; } catch { state.token = ''; localStorage.removeItem('pfc_token'); }
      }
      // 仅本地 loopback 演示模式可用；远程 Hub 关闭 demo 模式，必须账号密码登录。
      try {
        const session = await api('api/v1/demo/session');
        state.token = session.admin_token; localStorage.setItem('pfc_token', state.token); return true;
      } catch { /* show login */ }
      try {
        const w = await fetch('api/v1/web/auth').then((r) => r.json());
        if ($('setupHint')) {
          $('setupHint').textContent = w.configured
            ? '使用服务器上设置的网页账号密码登录，查看你的行程时间轴。'
            : '服务器尚未设置网页登录账号密码：请在服务器执行 pfc_hub.py --set-web-password 账号 密码。';
        }
      } catch { /* ignore */ }
      $('setupPanel').classList.remove('hidden');
      return false;
    } catch (e) {
      setConn(false, 'Hub 不可达');
      showError('无法连接 PFC Hub：' + e.message);
      return false;
    }
  }

  async function webLogin() {
    const username = ($('loginUser')?.value || '').trim();
    const password = $('loginPass')?.value || '';
    if (!username || !password) { showError('请输入账号和密码'); return; }
    try {
      const res = await api('api/v1/web/login', { method: 'POST', body: JSON.stringify({ username, password }) });
      state.token = res.token; localStorage.setItem('pfc_token', state.token);
      $('loginPass').value = '';
      $('setupPanel').classList.add('hidden'); showError(''); await start();
    } catch (e) { showError('登录失败：' + e.message); }
  }

  async function loadDays() {
    try {
      const res = await api('api/v1/days?limit=30');
      state.days = res.days || [];
      renderHistory();
      return state.days;
    } catch { state.days = []; return []; }
  }

  async function loadTimeline(date, force = false) {
    if (state.refreshing) return;
    state.refreshing = true;
    $('refreshBtn').disabled = true;
    $('refreshBtn').textContent = '刷新中…';
    showError('');
    try {
      state.date = date;
      state.brief = null;
      localStorage.setItem('pfc_last_date', date);
      updateDateBar();
      void loadMap(date);
      const tl = await api(`api/v1/timeline/${date}${force ? '?refresh=1' : ''}`);
      state.timeline = tl;
      renderAll();
      await loadDays();
      scheduleAutoRefresh();
    } catch (e) {
      if (e.status === 401) {
        state.token = '';
        localStorage.removeItem('pfc_token');
        $('setupPanel').classList.remove('hidden');
      }
      showError('加载时间轴失败：' + e.message);
      if (!state.timeline) $('timeline').innerHTML = '<div class="empty-card">加载失败，请检查 Hub 与 Token。</div>';
    } finally {
      state.refreshing = false;
      $('refreshBtn').disabled = false;
      $('refreshBtn').textContent = '刷新';
    }
  }

  function updateDateBar() {
    if (!state.date) return;
    const isToday = state.date === todayStr();
    $('dateTitle').textContent = isToday ? '今天' : fmtDate(state.date);
    $('dateSub').textContent = `${state.date}${isToday ? ' · 每 15 分钟自动刷新' : ' · 历史日期'}`;
  }

  function renderAll() {
    const tl = state.timeline;
    if (!tl) return;
    updateDateBar();
    $('generatedText').textContent = `数据截至 ${hhmm(tl.generated_at)}`;
    $('nextRefreshText').textContent = `下次更新 ${hhmm(tl.next_refresh_at)}`;
    $('staleBadge').classList.toggle('hidden', !tl.stale);
    $('privacyBtn').classList.toggle('active', state.privacy);
    $('privacyBtn').textContent = state.privacy ? '隐私模式 · 开' : '隐私模式';
    renderSummary();
    renderMap();
    renderTimeline();
    renderFacts();
    renderSources();
    renderGaps();
    renderHistory();
    renderBrief();
  }

  function renderMap() {
    const host = $('mapBox');
    if (!host || !window.PfcTraceMap) return;
    if (!state.token) { host.innerHTML = ''; return; }
    const m = state.map || {};
    window.PfcTraceMap.render(host, {
      date: m.date || state.date,
      loading: !!m.loading,
      error: m.error || '',
      data: m.data,
      privacy: state.privacy,
      hhmm,
    });
  }

  async function loadMap(date) {
    const seq = ++state.mapSeq;
    state.map = { date, loading: true, error: '', data: null };
    renderMap();
    try {
      const raw = await api(`api/v1/map/${date}`);
      if (seq !== state.mapSeq || state.date !== date) return;
      const points = Array.isArray(raw?.points) ? raw.points : [];
      const stats = Object.assign({ distance_m: 0, first_place: '', last_place: '', start: null, end: null }, raw?.stats || {}, { points: points.length });
      if (!points.length) stats.distance_m = 0;
      state.map = { date, loading: false, error: '', data: { date, points, stats } };
    } catch (e) {
      if (seq !== state.mapSeq || state.date !== date) return;
      state.map = { date, loading: false, error: e.message || '加载失败', data: null };
    }
    renderMap();
  }

  function srcDot(source) {
    const stateName = state.timeline?.summary?.sources?.[source] || 'missing';
    return `<i class="src-dot ${esc(stateName)}"></i>`;
  }

  function renderSummary() {
    const s = state.timeline.summary || {};
    const screen = (s.pc_minutes || 0) + (s.phone_minutes || 0);
    const placeText = state.privacy ? '已隐藏' : (s.first_place && s.last_place ? `${s.first_place} → ${s.last_place}` : (s.first_place || '无位置数据'));
    const tasksText = s.tasks_total == null ? '无任务数据' : `${s.tasks_done ?? 0} / ${s.tasks_total} 完成`;
    const cards = [
      { label: '睡眠', value: s.sleep_minutes == null ? '无数据' : fmtDur(s.sleep_minutes), sub: `来源：健康${sourcesOk(s, 'health') ? '已同步' : '缺失'}`, accent: 'accent-blue', dot: 'health' },
      { label: '位置与出行', value: fmtDur((s.stay_minutes || 0) + (s.trip_minutes || 0)), sub: `${placeText} · 出行 ${fmtDur(s.trip_minutes || 0)}`, accent: 'accent-green', dot: 'location' },
      { label: '屏幕使用', value: screen ? fmtDur(screen) : '无数据', sub: `电脑 ${fmtDur(s.pc_minutes || 0)} · 手机 ${fmtDur(s.phone_minutes || 0)}`, accent: 'accent-purple', dot: 'usage' },
      { label: '录音记录', value: `${s.voice_count ?? 0} 条`, sub: `合计 ${fmtDur(s.voice_minutes || 0)} · 音频在手机`, accent: '', dot: 'voice' },
      { label: '待办完成', value: tasksText, sub: s.tasks_total == null ? '通过插件同步任务' : `完成率 ${Math.round(((s.tasks_done || 0) / Math.max(s.tasks_total, 1)) * 100)}%`, accent: 'accent-orange', dot: 'usage' },
      { label: '阅读与运动', value: `${fmtDur(s.reading_minutes || 0)} / ${fmtDur(s.workout_minutes || 0)}`, sub: '阅读 / 运动', accent: 'accent-green', dot: 'reading' },
    ];
    $('summaryGrid').innerHTML = cards.map((c) => `
      <div class="summary-card ${c.accent}">
        <div class="label"><span>${esc(c.label)}</span>${srcDot(c.dot)}</div>
        <div class="value">${esc(c.value)}</div>
        <div class="sub">${esc(c.sub)}</div>
      </div>`).join('');
  }

  function sourcesOk(s, name) { return (s.sources || {})[name] === 'ok'; }

  function filterItems(items) {
    switch (state.filter) {
      case 'important': return items.filter((i) => i.important);
      case 'trip': return items.filter((i) => i.kind === 'trip' || i.kind === 'stay');
      case 'voice': return items.filter((i) => i.kind === 'voice');
      case 'task': return items.filter((i) => i.kind === 'task');
      case 'health': return items.filter((i) => ['sleep', 'workout'].includes(i.kind));
      case 'reading': return items.filter((i) => i.kind === 'reading');
      case 'pc': return items.filter((i) => ['window_focus', 'browser_highlight', 'ai_doc'].includes(i.kind));
      default: return items;
    }
  }

  const KIND_LABEL = { stay: '停留', trip: '出行', voice: '录音', task: '任务', calendar: '日历', notification: '通知', workout: '运动', sleep: '睡眠', reading: '阅读', browser_highlight: '浏览', window_focus: '电脑', ai_doc: 'AI 文档' };

  function maskItem(item) {
    if (!state.privacy) return item;
    const copy = Object.assign({}, item);
    if (['stay', 'trip'].includes(item.kind)) { copy.title = '地点已隐藏'; copy.summary = '已开启隐私模式'; }
    if (item.kind === 'voice') copy.summary = '转写摘要已隐藏（隐私模式）';
    if (item.kind === 'notification') copy.summary = '消息摘要已隐藏（隐私模式）';
    if (item.kind === 'browser_highlight' || item.kind === 'window_focus') copy.summary = '内容已隐藏（隐私模式）';
    return copy;
  }

  function renderTimeline() {
    const tl = state.timeline;
    const all = tl.items || [];
    const items = filterItems(all);
    $('timelineCount').textContent = `共 ${all.length} 条事件，当前显示 ${items.length} 条 · ${state.privacy ? '隐私模式已开启' : '地点/摘要按归档口径脱敏'}`;
    const parts = [];
    if (!all.length) parts.push('<div class="empty-card">当天暂无事件。可等待采集端上报，或查看左侧历史日期。</div>');
    for (const raw of items) {
      const item = maskItem(raw);
      const end = raw.end && raw.end !== raw.start ? `–${hhmm(raw.end)}` : '';
      const cls = ['window_focus', 'browser_highlight', 'ai_doc'].includes(raw.kind) ? ' pc' : '';
      parts.push(`
        <div class="tl-item${cls}" data-kind="${esc(raw.kind)}">
          <div class="tl-time"><strong>${esc(hhmm(raw.start))}</strong>${esc(end)}</div>
          <div class="tl-rail"><span class="tl-dot ${esc(raw.kind)}"></span></div>
          <div class="tl-body">
            <div class="tl-title-line">
              <span class="tl-title">${esc(item.title)}</span>
              <span class="tl-kind">${esc(KIND_LABEL[raw.kind] || raw.kind)}</span>
              ${raw.important ? '<span class="tl-important">重要</span>' : ''}
              <span class="tl-ref">置信度 ${esc(raw.confidence || 'medium')}</span>
            </div>
            <div class="tl-summary">${esc(item.summary)}</div>
            <div class="tl-ref">${esc(raw.ref || '')}</div>
          </div>
        </div>`);
    }
    for (const gap of (tl.gaps || [])) {
      parts.push(`<div class="gap-item">数据缺口 · ${esc(hhmm(gap.start))}–${esc(hhmm(gap.end))} · ${esc(gap.source)}：${esc(gap.reason)}</div>`);
    }
    $('timeline').innerHTML = parts.join('');
  }

  function renderFacts() {
    const s = state.timeline.summary || {};
    const p = (v) => (state.privacy ? '已隐藏（隐私模式）' : v);
    const rows = [
      ['首次地点', p(s.first_place || '无数据')],
      ['最后地点', p(s.last_place || '无数据')],
      ['到访地点', p((s.places_visited || []).join('、') || '无数据')],
      ['停留 / 出行', `${fmtDur(s.stay_minutes || 0)} / ${fmtDur(s.trip_minutes || 0)}`],
      ['出行方式', (s.trip_modes || []).join('、') || '无数据'],
      ['语音记录', `${s.voice_count || 0} 条 · ${fmtDur(s.voice_minutes || 0)}`],
      ['屏幕使用', `电脑 ${fmtDur(s.pc_minutes || 0)} · 手机 ${fmtDur(s.phone_minutes || 0)}`],
      ['通知', `${s.notifications || 0} 条（仅白名单摘要）`],
      ['睡眠 / 运动', `${fmtDur(s.sleep_minutes)} / ${fmtDur(s.workout_minutes || 0)}`],
    ];
    $('factList').innerHTML = rows.map(([k, v]) => `<div class="fact-row"><span>${esc(k)}</span><span>${esc(v)}</span></div>`).join('');
  }

  function renderSources() {
    const sources = state.timeline.summary?.sources || {};
    const labels = { health: '健康 / 睡眠', location: '位置 / 出行', usage: '电脑 / 手机使用', voice: '录音记录', reading: '阅读', notification: '通知' };
    const stateLabel = { ok: '正常', missing: '缺失', partial: '部分', stale: '过期', error: '错误' };
    $('sourceList').innerHTML = Object.keys(labels).map((k) => {
      const st = sources[k] || 'missing';
      return `<div class="source-row"><span class="source-name"><i class="src-dot ${esc(st)}"></i>${esc(labels[k])}</span><span class="source-state ${esc(st)}">${esc(stateLabel[st] || st)}</span></div>`;
    }).join('');
  }

  function renderGaps() {
    const gaps = state.timeline.gaps || [];
    $('gapList').innerHTML = gaps.length
      ? gaps.map((g) => `<div class="gap-item">${esc(hhmm(g.start))}–${esc(hhmm(g.end))} · ${esc(g.source)}：${esc(g.reason)}</div>`).join('')
      : '<span class="gap-empty">无显著缺口</span>';
  }

  function renderHistory() {
    const list = state.days || [];
    $('historyList').innerHTML = list.length
      ? list.map((d) => `<button class="history-btn ${d.date === state.date ? 'active' : ''}" data-date="${esc(d.date)}"><span>${esc(fmtDate(d.date))}</span><span>${d.items} 条</span></button>`).join('')
      : '<span class="gap-empty">暂无历史日期</span>';
    document.querySelectorAll('.history-btn').forEach((btn) => btn.addEventListener('click', () => loadTimeline(btn.dataset.date)));
  }

  function renderBrief() {
    const box = $('briefBox');
    const brief = state.brief;
    if (!brief) {
      box.innerHTML = '<p class="muted small">点击“生成建议”，基于当天时间轴给出带证据的可执行建议。</p>';
      return;
    }
    box.innerHTML = `
      <p class="brief-summary">${esc(brief.summary || '')}</p>
      ${(brief.suggestions || []).map((s) => `
        <div class="sug">
          <div class="sug-title"><span>${esc(s.title)}</span><span class="conf">${esc(s.confidence || 'medium')}</span></div>
          <div class="sug-detail">${esc(s.detail)}</div>
          <div class="sug-evidence">证据：${esc((s.evidence || []).join('、') || '无')} · 仅草稿，不自动写入</div>
        </div>`).join('')}
      <p class="muted small" style="margin:8px 0 0">已保存草稿 ${esc(hhmm(brief.generated_at))}，需回到 Obsidian 手动确认。</p>`;
  }

  async function generateBrief() {
    if (!state.date) return;
    const btn = $('briefBtn');
    btn.disabled = true; btn.textContent = '生成中…';
    try {
      state.brief = await api(`api/v1/agent/brief/${state.date}`, { method: 'POST', body: '{}' });
      renderBrief();
    } catch (e) {
      showError('生成建议失败：' + e.message);
    } finally { btn.disabled = false; btn.textContent = '生成建议'; }
  }

  function scheduleAutoRefresh() {
    if (state.autoTimer) { clearTimeout(state.autoTimer); state.autoTimer = null; }
    if (!state.timeline) return;
    const isToday = state.date === todayStr();
    $('nextRefreshText').textContent = isToday ? `下次更新 ${hhmm(state.timeline.next_refresh_at)}` : '历史日期不自动刷新';
    if (!isToday) return;
    const delay = Math.max(10000, new Date(state.timeline.next_refresh_at).getTime() - Date.now() + 3000);
    state.autoTimer = setTimeout(() => {
      if (document.visibilityState === 'visible' && !state.refreshing) loadTimeline(todayStr(), false);
      else scheduleAutoRefresh();
    }, Math.min(delay, 24 * 60 * 60 * 1000));
  }

  function bindEvents() {
    $('prevDay').addEventListener('click', () => state.date && loadTimeline(shiftDay(state.date, -1)));
    $('nextDay').addEventListener('click', () => state.date && loadTimeline(shiftDay(state.date, 1)));
    $('todayBtn').addEventListener('click', () => {
      const target = state.days?.[0]?.date || todayStr();
      loadTimeline(target);
    });
    $('refreshBtn').addEventListener('click', () => state.date && loadTimeline(state.date, true));
    $('privacyBtn').addEventListener('click', () => {
      state.privacy = !state.privacy;
      localStorage.setItem('pfc_privacy', state.privacy ? '1' : '0');
      renderAll();
    });
    $('briefBtn').addEventListener('click', generateBrief);
    $('loginBtn').addEventListener('click', webLogin);
    $('loginPass').addEventListener('keydown', (e) => { if (e.key === 'Enter') webLogin(); });
    $('filters').addEventListener('click', (e) => {
      const btn = e.target.closest('.chip');
      if (!btn) return;
      state.filter = btn.dataset.filter;
      document.querySelectorAll('#filters .chip').forEach((c) => c.classList.toggle('active', c === btn));
      if (state.timeline) renderTimeline();
    });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState !== 'visible' || !state.timeline) return;
      if (state.date === todayStr() && new Date(state.timeline.next_refresh_at).getTime() <= Date.now() + 3000) {
        loadTimeline(todayStr(), false);
      }
    });
  }

  async function start() {
    const authOk = await ensureAuth();
    $('apiBaseText').textContent = `API ${new URL('api/v1', location.href.replace(/[^/]*$/, '')).href.replace(/\/$/, '')}`;
    if (!authOk) return;
    const days = await loadDays();
    const params = new URLSearchParams(location.search);
    const queryDate = params.get('date');
    const remembered = localStorage.getItem('pfc_last_date');
    let date = queryDate || (state.days[0]?.date) || remembered || todayStr();
    await loadTimeline(date);
  }

  bindEvents();
  start();
})();