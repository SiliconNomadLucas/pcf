// 网页端数字分身：桌面与移动端仅提供快捷输入，回复走真实接口，不出现自由输入框。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const webDir = path.join(root, 'hub', 'web');
const desktopHtml = fs.readFileSync(path.join(webDir, 'index.html'), 'utf8');
const desktopJs = fs.readFileSync(path.join(webDir, 'app.js'), 'utf8');
const desktopCss = fs.readFileSync(path.join(webDir, 'styles.css'), 'utf8');
const mobileHtml = fs.readFileSync(path.join(webDir, 'mobile.html'), 'utf8');
const hubSource = fs.readFileSync(path.join(root, 'hub', 'pfc_hub.py'), 'utf8');

const BOOT = {
  owner_name: 'Lucas',
  greeting: 'hi，我是Lucas的数字分身，来和我聊聊吧',
  choices: [
    { id: 'today', label: '今天过得怎么样？' },
    { id: 'sleep', label: '最近睡得好吗？' },
    { id: 'busy', label: '最近都在忙什么？' },
    { id: 'where', label: '最近去过哪里？' },
  ],
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, label) {
  for (let i = 0; i < 80; i += 1) {
    const v = fn();
    if (v) return v;
    await sleep(25);
  }
  throw new Error('等待超时：' + label);
}

test('网页端数字分身：桌面/移动端结构只有快捷按钮，没有自由输入框', () => {
  for (const [name, html, id] of [['桌面', desktopHtml, 'companionPanel'], ['移动', mobileHtml, 'companionCard']]) {
    assert.match(html, new RegExp(`id="${id}"`), `${name}缺少数字分身卡片`);
    assert.match(html, /id="companionMessages"/);
    assert.match(html, /id="companionQuick"/);
    const block = html.slice(html.indexOf(`id="${id}"`), html.indexOf(`id="${id}"`) + 600);
    assert.doesNotMatch(block, /<textarea|<input/i, `${name}数字分身不应有自由输入框`);
  }
  assert.match(desktopCss, /\.companion-msg\.is-user/);
  assert.match(mobileHtml, /\.companion-msg\.is-ai/);
  assert.match(hubSource, /hi，我是Lucas的数字分身，来和我聊聊吧/);
  assert.match(hubSource, /仅支持页面提供的快捷问题/);
});

test('桌面数字分身：登录后问候语、四个快捷按钮、点击发送 choice_id 并渲染真实回复', async () => {
  const dom = new JSDOM(desktopHtml, { url: 'https://pfc.test/', runScripts: 'outside-only' });
  const { window } = dom;
  window.localStorage.setItem('pfc_token', 'web-token');
  const calls = [];
  window.fetch = async (url, opts = {}) => {
    const u = String(url);
    calls.push({ url: u, method: opts.method || 'GET', body: opts.body || '' });
    const json = (data) => ({ ok: true, status: 200, json: async () => data });
    if (u === 'api/v1/health') return json({ bootstrapped: true });
    if (u === 'api/v1/auth/me') return json({ auth: { role: 'web', username: 'guoli' } });
    if (u === 'api/v1/web/companion') return json(BOOT);
    if (u === 'api/v1/web/companion/chat') {
      const body = JSON.parse(opts.body || '{}');
      assert.deepEqual(Object.keys(body), ['choice_id']);
      assert.equal(body.choice_id, 'today');
      return json({ choice_id: 'today', reply: '从今天的记录看，主要在电脑使用 2 小时。', generated_at: '2026-12-19T18:00:00+08:00', grounded_days: 3 });
    }
    if (u.startsWith('api/v1/days')) return json({ days: [] });
    if (u.startsWith('api/v1/timeline/')) return json({
      date: '2026-12-19', generated_at: '2026-12-19T18:00:00+08:00', next_refresh_at: '2099-01-01T00:00:00+08:00',
      stale: false, items: [], gaps: [], summary: { sources: {}, places_visited: [], trip_modes: [] },
    });
    return json({});
  };
  window.eval(desktopJs);
  const panel = await waitFor(() => {
    const el = window.document.getElementById('companionPanel');
    return el && !el.classList.contains('hidden') ? el : null;
  }, '数字分身显示');
  const messages = window.document.getElementById('companionMessages');
  assert.equal(messages.querySelector('.companion-msg').textContent, BOOT.greeting);
  assert.equal(panel.querySelectorAll('input,textarea,[contenteditable="true"]').length, 0);
  const chips = [...panel.querySelectorAll('.companion-chip')];
  assert.deepEqual(chips.map((c) => c.textContent), BOOT.choices.map((c) => c.label));

  chips[0].click();
  const ai = await waitFor(() => {
    const all = [...messages.querySelectorAll('.companion-msg.is-ai')];
    const last = all[all.length - 1];
    return last && last.textContent.includes('主要在电脑使用 2 小时') ? last : null;
  }, '数字分身回复');
  assert.match(messages.textContent, /今天过得怎么样？/);
  assert.equal(ai.textContent, '从今天的记录看，主要在电脑使用 2 小时。');
  assert.ok(calls.some((c) => c.url === 'api/v1/web/companion/chat' && c.method === 'POST'));
  assert.equal(window.document.querySelector('#companionQuick .companion-chip:disabled'), null);
  dom.window.close();
});