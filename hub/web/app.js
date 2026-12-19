(() => {
  'use strict';
  const state = {
    token: localStorage.getItem('pfc_token') || '',
    date: '',
    timeline: null,
    days: [],
    filter: 'summary',
    brief: null,
    refreshing: false,
    autoTimer: null,
    map: { date: '', loading: false, error: '', data: null },
    mapSeq: 0,
    companion: { loaded: false, greeting: '', choices: [], messages: [], busy: false },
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
            ? '账号密码登录'
            : '服务器尚未设置网页账号密码';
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

  async function loadCompanion() {
    const panel = $('companionPanel');
    if (!panel || !state.token) return;
    try {
      const data = await api('api/v1/web/companion');
      state.companion.loaded = true;
      state.companion.greeting = data.greeting || 'hi，我是Lucas的数字分身，来和我聊聊吧';
      state.companion.choices = Array.isArray(data.choices) ? data.choices : [];
      state.companion.messages = [{ role: 'ai', text: state.companion.greeting }];
      panel.classList.remove('hidden');
      renderCompanion();
    } catch { panel.classList.add('hidden'); }
  }

  function renderCompanion() {
    const box = $('companionMessages');
    const quick = $('companionQuick');
    if (!box || !quick) return;
    const pending = state.companion.busy;
    box.innerHTML = state.companion.messages.map((m) => (
      `<div class="companion-msg ${m.role === 'user' ? 'is-user' : 'is-ai'}${m.pending ? ' is-pending' : ''}">${esc(m.text)}</div>`
    )).join('');
    box.scrollTop = box.scrollHeight;
    quick.innerHTML = state.companion.choices.map((c) => (
      `<button class="companion-chip" type="button" data-choice="${esc(c.id)}"${pending ? ' disabled' : ''}>${esc(c.label)}</button>`
    )).join('');
  }

  async function sendCompanion(choiceId) {
    const choice = state.companion.choices.find((c) => c.id === choiceId);
    if (!choice || state.companion.busy) return;
    state.companion.messages.push({ role: 'user', text: choice.label });
    const pendingMsg = { role: 'ai', text: '让我看看记录…', pending: true };
    state.companion.messages.push(pendingMsg);
    state.companion.busy = true;
    renderCompanion();
    try {
      const res = await api('api/v1/web/companion/chat', { method: 'POST', body: JSON.stringify({ choice_id: choiceId }) });
      pendingMsg.text = res.reply || '我这边暂时没有拿到可回复的记录。';
      pendingMsg.pending = false;
    } catch (e) {
      if (e.status === 401) {
        state.token = ''; localStorage.removeItem('pfc_token');
        $('companionPanel')?.classList.add('hidden');
        $('setupPanel')?.classList.remove('hidden');
      }
      pendingMsg.text = '我这边暂时没连上，等一下再试试。';
      pendingMsg.pending = false;
    } finally {
      state.companion.busy = false;
      renderCompanion();
    }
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
      if (state.date !== date) {
        state.filter = 'summary';
        syncFilterChips();
      }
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

  function syncFilterChips() {
    document.querySelectorAll('#filters .chip').forEach((c) => c.classList.toggle('active', c.dataset.filter === state.filter));
  }

  function updateDateBar() {
    if (!state.date) return;
    const isToday = state.date === todayStr();
    $('dateTitle').textContent = isToday ? `今天 · ${fmtDate(state.date)}` : fmtDate(state.date);
  }

  function renderAll() {
    const tl = state.timeline;
    if (!tl) return;
    updateDateBar();
    $('generatedText').textContent = `截至 ${hhmm(tl.generated_at)}`;
    $('nextRefreshText').textContent = '';
    $('staleBadge').classList.toggle('hidden', !tl.stale);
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

  function renderSummary() {
    const tl = state.timeline;
    const s = tl.summary || {};
    const items = tl.items || [];
    const screen = (s.pc_minutes || 0) + (s.phone_minutes || 0);
    const placeText = s.first_place && s.last_place ? `${s.first_place} → ${s.last_place}` : (s.first_place || s.last_place || '');
    const sleepItem = items.find((i) => i.kind === 'sleep');
    const wakeText = sleepItem && sleepItem.end ? `起床 ${hhmm(sleepItem.end)}` : '';
    const tasksKnown = s.tasks_total != null;
    const cards = [
      { label: '睡眠', value: s.sleep_minutes == null ? '无数据' : fmtDur(s.sleep_minutes), sub: wakeText, accent: 'accent-blue' },
      { label: '位置与出行', value: fmtDur((s.stay_minutes || 0) + (s.trip_minutes || 0)), sub: [placeText, `出行 ${fmtDur(s.trip_minutes || 0)}`].filter(Boolean).join(' · '), accent: 'accent-green' },
      { label: '屏幕使用', value: screen ? fmtDur(screen) : '无数据', sub: screen ? `电脑 ${fmtDur(s.pc_minutes || 0)} · 手机 ${fmtDur(s.phone_minutes || 0)}` : '', accent: 'accent-purple' },
      { label: '录音记录', value: `${s.voice_count ?? 0} 条`, sub: s.voice_count ? `合计 ${fmtDur(s.voice_minutes || 0)}` : '', accent: '' },
      { label: '待办完成', value: tasksKnown ? `${s.tasks_done ?? 0} / ${s.tasks_total} 完成` : '无数据', sub: tasksKnown && s.tasks_total ? `完成率 ${Math.round(((s.tasks_done || 0) / Math.max(s.tasks_total, 1)) * 100)}%` : '', accent: 'accent-orange' },
      { label: '阅读 / 运动', value: `${fmtDur(s.reading_minutes || 0)} / ${fmtDur(s.workout_minutes || 0)}`, sub: '', accent: 'accent-green' },
    ];
    $('summaryGrid').innerHTML = cards.map((c) => `
      <div class="summary-card ${c.accent}">
        <div class="label">${esc(c.label)}</div>
        <div class="value">${esc(c.value)}</div>
        ${c.sub ? `<div class="sub">${esc(c.sub)}</div>` : ''}
      </div>`).join('');
  }

  function filterItems(items) {
    switch (state.filter) {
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

  function itemMinutes(item) {
    if (typeof item.duration_minutes === 'number' && item.duration_minutes > 0) return Math.round(item.duration_minutes);
    const start = Date.parse(item.start || '');
    const end = Date.parse(item.end || '');
    return Number.isFinite(start) && Number.isFinite(end) && end > start ? Math.max(1, Math.round((end - start) / 60000)) : 0;
  }

  function activityOf(item) {
    const title = String(item.title || '');
    const detail = title.includes(' · ') ? title.split(' · ').slice(1).join(' · ') : title;
    const minutes = itemMinutes(item);
    switch (item.kind) {
      case 'sleep': return { label: '睡眠', detail, minutes };
      case 'stay': return { label: ['家', '宿舍', '住处', '酒店'].includes(detail) ? '居家停留' : `在${detail}停留`, detail, minutes };
      case 'trip': return { label: '外出/通勤', detail: detail || title, minutes };
      case 'window_focus': return { label: title.startsWith('手机') ? '手机使用' : '电脑使用', detail: detail || title, minutes };
      case 'browser_highlight': return { label: '浏览网页', detail, minutes };
      case 'reading': return { label: '阅读', detail, minutes };
      case 'workout': return { label: '运动', detail, minutes };
      case 'voice': return { label: '录音记录', detail, minutes: 0 };
      case 'task': return { label: '处理待办', detail, minutes: 0 };
      case 'calendar': return { label: '日程', detail, minutes: 0 };
      case 'notification': return { label: '消息通知', detail, minutes: 0 };
      case 'ai_doc': return { label: 'AI 对话', detail, minutes: 0 };
      default: return { label: '活动', detail, minutes };
    }
  }

  function buildLocalDigest(tl) {
    const s = tl.summary || {};
    const ordered = [...(tl.items || [])].sort((a, b) => String(a.start || '').localeCompare(String(b.start || '')));
    const sleepItem = ordered.find((it) => it.kind === 'sleep');
    const nonSleep = ordered.filter((it) => it.kind !== 'sleep');
    const states = [];
    if (sleepItem) {
      states.push({ label: '起床', value: hhmm(sleepItem.end) });
      states.push({ label: '入睡', value: hhmm(sleepItem.start) });
    } else if (s.sleep_minutes) {
      states.push({ label: '睡眠', value: fmtDur(s.sleep_minutes) });
    }
    const contrib = [
      ['电脑使用', s.pc_minutes || 0],
      ['手机使用', s.phone_minutes || 0],
      ['外出/通勤', s.trip_minutes || 0],
      ['阅读', s.reading_minutes || 0],
      ['运动', s.workout_minutes || 0],
      ['固定场所停留', s.stay_minutes || 0],
    ].filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1]);
    if (contrib.length) states.push({ label: '主要状态', value: `${contrib[0][0]} ${fmtDur(contrib[0][1])}` });
    else if (nonSleep.length) states.push({ label: '主要状态', value: activityOf(nonSleep[0]).label });
    const lastItem = [...nonSleep].reverse().find((it) => it.kind !== 'notification');
    if (lastItem) {
      const act = activityOf(lastItem);
      states.push({ label: '末次状态', value: act.detail && act.detail !== act.label ? `${act.label} · ${act.detail}` : act.label });
    }

    const blocks = [];
    const windows = [['凌晨', 0, 6], ['上午', 6, 12], ['下午', 12, 18], ['晚上', 18, 24]];
    for (const [period, startH, endH] of windows) {
      const bucket = nonSleep.filter((it) => {
        const d = new Date(it.start || '');
        const hour = Number.isNaN(d.getTime()) ? Number(String(it.start || '').slice(11, 13)) : d.getHours();
        return hour >= startH && hour < endH;
      });
      if (!bucket.length) continue;
      const totals = new Map();
      for (const it of bucket) {
        const act = activityOf(it);
        totals.set(act.label, (totals.get(act.label) || 0) + act.minutes);
      }
      const topLabel = [...totals.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0] || '活动';
      const topMinutes = totals.get(topLabel) || 0;
      const text = topMinutes > 0 && !['处理待办', '录音记录'].includes(topLabel)
        ? `${topLabel.startsWith('在') ? '主要' : '主要在'}${topLabel}${['电脑使用', '手机使用'].includes(topLabel) ? ` ${fmtDur(topMinutes)}` : ''}`
        : `以${topLabel}为主（${bucket.length} 条）`;
      const startDates = bucket.map((it) => Date.parse(it.start || '')).filter(Number.isFinite);
      const endDates = bucket.map((it) => Date.parse(it.end || it.start || '')).filter(Number.isFinite);
      const range = startDates.length && endDates.length
        ? `${hhmm(new Date(Math.min(...startDates)).toISOString())}–${hhmm(new Date(Math.max(...endDates)).toISOString())}`
        : '';
      blocks.push({ period, range, label: topLabel, text });
    }

    const inferences = [];
    const pcMin = s.pc_minutes || 0;
    const phoneMin = s.phone_minutes || 0;
    if (pcMin >= 30 || phoneMin >= 30) {
      inferences.push(pcMin >= phoneMin
        ? `电脑使用 ${fmtDur(pcMin)}，推断以桌面工作/学习为主。`
        : `手机使用 ${fmtDur(phoneMin)}，推断以移动端沟通或碎片浏览为主。`);
    }
    const places = s.places_visited || [];
    if (places.length >= 2 || (s.trip_minutes || 0) >= 20) {
      const modes = (s.trip_modes || []).length ? `（${(s.trip_modes || []).join('、')}）` : '';
      inferences.push(`${s.first_place || '起点'} → ${s.last_place || '终点'}，出行 ${fmtDur(s.trip_minutes || 0)}${modes}，推断当天有通勤或外出安排。`);
    } else if (places.length === 1 && (s.stay_minutes || 0) >= 120) {
      inferences.push(`主要停留在 ${places[0]}，推断以固定场所活动为主。`);
    }
    if (s.tasks_total != null && s.tasks_total > 0) {
      inferences.push(`待办完成 ${s.tasks_done ?? 0}/${s.tasks_total}，推断当天有计划执行记录。`);
    }
    if (!inferences.length) inferences.push('当天记录较少，暂不足以判断稳定行为模式。');

    const context = [];
    if (s.first_place || s.last_place) {
      context.push(`活动范围：${s.first_place || '未知'} → ${s.last_place || '未知'}${places.length ? `（${places.length} 个地点）` : ''}`);
    }
    const sources = s.sources || {};
    const missing = [sources.health === 'ok' ? '' : '健康', sources.location === 'ok' ? '' : '位置', sources.usage === 'ok' ? '' : '使用'].filter(Boolean);
    if (missing.length && Object.keys(sources).length) context.push(`缺少${missing.join('、')}数据，判断仅基于已有记录。`);

    const headline = typeof s.headline === 'string' && s.headline.trim()
      ? s.headline.trim()
      : (states.length ? states.map((x) => `${x.label}${x.value}`).join('，') + '。' : '');
    return { version: 1, headline, states, blocks, inferences, context, patterns: ['暂无长期规律数据。'] };
  }

  function resolveDigest(tl) {
    const raw = tl.summary && tl.summary.digest;
    if (raw && typeof raw === 'object') {
      const strList = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string' && x.trim()) : []);
      return {
        version: raw.version || 1,
        headline: typeof raw.headline === 'string' ? raw.headline : '',
        states: Array.isArray(raw.states) ? raw.states.filter((x) => x && typeof x.label === 'string' && typeof x.value === 'string') : [],
        blocks: Array.isArray(raw.blocks) ? raw.blocks.filter((x) => x && typeof x.period === 'string' && typeof x.text === 'string') : [],
        inferences: strList(raw.inferences),
        context: strList(raw.context),
        patterns: strList(raw.patterns),
      };
    }
    return buildLocalDigest(tl);
  }

  function renderDigestHtml(d) {
    const states = (d.states || []).length
      ? `<div class="digest-states">${d.states.map((s) => `<div class="digest-state"><span>${esc(s.label)}</span><strong>${esc(s.value)}</strong></div>`).join('')}</div>`
      : '';
    const blocks = (d.blocks || []).length
      ? `<div class="digest-blocks">${d.blocks.map((b) => `
          <div class="digest-block">
            <div class="digest-block-head"><span class="digest-period">${esc(b.period)}</span>${b.range ? `<span class="digest-range">${esc(b.range)}</span>` : ''}</div>
            <div class="digest-block-text">${esc(b.text)}</div>
          </div>`).join('')}</div>`
      : '';
    const section = (title, lines) => (lines && lines.length
      ? `<div class="digest-section"><h4>${esc(title)}</h4><ul>${lines.map((x) => `<li>${esc(x)}</li>`).join('')}</ul></div>`
      : '');
    return `<div class="digest">
      ${d.headline ? `<p class="digest-headline">${esc(d.headline)}</p>` : ''}
      ${states}${blocks}
      ${section('行为推断', d.inferences)}
      ${section('情境理解', d.context)}
      ${section('长期规律', d.patterns)}
    </div>`;
  }

  function renderTimeline() {
    const tl = state.timeline;
    const all = tl.items || [];
    syncFilterChips();
    if (state.filter === 'summary') {
      $('timeline').innerHTML = all.length
        ? renderDigestHtml(resolveDigest(tl))
        : '<div class="empty-card">当天暂无事件</div>';
      return;
    }
    const items = filterItems(all);
    const parts = [];
    if (!all.length) parts.push('<div class="empty-card">当天暂无事件</div>');
    for (const raw of items) {
      const end = raw.end && raw.end !== raw.start ? `–${hhmm(raw.end)}` : '';
      const cls = ['window_focus', 'browser_highlight', 'ai_doc'].includes(raw.kind) ? ' pc' : '';
      parts.push(`
        <div class="tl-item${cls}" data-kind="${esc(raw.kind)}">
          <div class="tl-time"><strong>${esc(hhmm(raw.start))}</strong>${esc(end)}</div>
          <div class="tl-rail"><span class="tl-dot ${esc(raw.kind)}"></span></div>
          <div class="tl-body">
            <div class="tl-title-line">
              <span class="tl-title">${esc(raw.title)}</span>
              <span class="tl-kind">${esc(raw.kind === 'window_focus' && String(raw.title).startsWith('手机') ? '手机' : (KIND_LABEL[raw.kind] || raw.kind))}</span>
              ${raw.important ? '<span class="tl-important">重点</span>' : ''}
            </div>
            <div class="tl-summary">${esc(raw.summary)}</div>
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
    const rows = [
      ['首次地点', s.first_place || '无数据'],
      ['最后地点', s.last_place || '无数据'],
      ['到访地点', (s.places_visited || []).join('、') || '无数据'],
      ['停留 / 出行', `${fmtDur(s.stay_minutes || 0)} / ${fmtDur(s.trip_minutes || 0)}`],
      ['出行方式', (s.trip_modes || []).join('、') || '无数据'],
      ['语音记录', `${s.voice_count || 0} 条 · ${fmtDur(s.voice_minutes || 0)}`],
      ['屏幕使用', `电脑 ${fmtDur(s.pc_minutes || 0)} · 手机 ${fmtDur(s.phone_minutes || 0)}`],
      ['通知', `${s.notifications || 0} 条`],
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
      box.innerHTML = '<p class="muted small">点击生成建议</p>';
      return;
    }
    box.innerHTML = `
      <p class="brief-summary">${esc(brief.summary || '')}</p>
      ${(brief.suggestions || []).map((s) => `
        <div class="sug">
          <div class="sug-title"><span>${esc(s.title)}</span><span class="conf">${esc(s.confidence || 'medium')}</span></div>
          <div class="sug-detail">${esc(s.detail)}</div>
          <div class="sug-evidence">证据：${esc((s.evidence || []).join('、') || '无')}</div>
        </div>`).join('')}
      <p class="muted small" style="margin:8px 0 0">草稿 · ${esc(hhmm(brief.generated_at))}</p>`;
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
    $('nextRefreshText').textContent = isToday ? `下次 ${hhmm(state.timeline.next_refresh_at)}` : '';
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
    $('briefBtn').addEventListener('click', generateBrief);
    $('loginBtn').addEventListener('click', webLogin);
    $('loginPass').addEventListener('keydown', (e) => { if (e.key === 'Enter') webLogin(); });
    $('filters').addEventListener('click', (e) => {
      const btn = e.target.closest('.chip');
      if (!btn) return;
      state.filter = btn.dataset.filter;
      syncFilterChips();
      if (state.timeline) renderTimeline();
    });
    $('companionQuick')?.addEventListener('click', (e) => {
      const btn = e.target.closest('.companion-chip');
      if (btn && !btn.disabled) sendCompanion(btn.dataset.choice);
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
    if (!authOk) { $('companionPanel')?.classList.add('hidden'); return; }
    void loadCompanion();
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