// 工程可维护性护栏：模块拆分结构、样式构建产物一致性、纯 helper/备注渲染回归。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { JSDOM } from 'jsdom';
import { loadTsModule } from './helpers/load-ts.mjs';

const root = process.cwd();
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

test('可维护性：主视图已拆出纯 helper / 类型 / 备注渲染模块，单文件规模受控', () => {
  for (const rel of [
    'src/ui/view-types.ts',
    'src/ui/dom-helpers.ts',
    'src/ui/format-helpers.ts',
    'src/ui/view-helpers.ts',
    'src/ui/notes-renderer.ts',
  ]) {
    assert.ok(fs.existsSync(path.join(root, rel)), `缺少拆分模块 ${rel}`);
  }
  const view = read('src/ui/pfc-todo-view.ts');
  const lines = view.split('\n').length;
  assert.ok(lines < 14500, `pfc-todo-view.ts 应保持拆分后的规模，当前 ${lines} 行`);
  assert.ok(!/^function createEl\b/m.test(view), 'createEl 应来自 dom-helpers.ts');
  assert.ok(!/^type PropKey =/m.test(view), 'PropKey 类型应来自 view-types.ts');
  assert.ok(!/private renderNotesText\(/.test(view), '备注渲染应使用 notes-renderer.ts');
  assert.match(view, /from '\.\/view-helpers'/);
  assert.match(view, /from '\.\/notes-renderer'/);
  // 纯 helper 模块不得依赖 Obsidian API 或主视图
  for (const rel of ['src/ui/dom-helpers.ts', 'src/ui/format-helpers.ts', 'src/ui/notes-renderer.ts']) {
    const source = read(rel);
    assert.ok(!source.includes("from 'obsidian'"), `${rel} 不应直接依赖 obsidian`);
    assert.ok(!source.includes('pfc-todo-view'), `${rel} 不应反向依赖主视图`);
  }
});

test('可维护性：styles.css 由 src/styles 模块拼接生成且与构建产物逐字节一致', () => {
  const dir = path.join(root, 'src/styles');
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.css')).sort();
  assert.ok(files.length >= 8, `样式模块应至少 8 个，当前 ${files.length}`);
  const chunks = files.map((name) => {
    const source = fs.readFileSync(path.join(dir, name), 'utf8');
    const lines = source.split('\n').length;
    assert.ok(lines <= 1750, `${name} 行数 ${lines} 超出模块上限 1750，请继续拆分`);
    return source.trimEnd();
  });
  const banner = '/* AUTO-GENERATED from src/styles/*.css by scripts/build.mjs — 请修改 src/styles 下的模块，不要直接改本文件。 */\n\n';
  const expected = banner + chunks.join('\n\n') + '\n';
  assert.equal(read('styles.css'), expected, '根目录 styles.css 应为 build 产物，不应被手工编辑');
  assert.equal(read('dist/styles.css'), expected, 'dist/styles.css 应与源样式产物一致');
});

test('可维护性：format-helpers 纯函数行为回归', () => {
  const f = loadTsModule('src/ui/format-helpers.ts');
  assert.equal(f.formatMinutes(0), '0m');
  assert.equal(f.formatMinutes(90), '1h30m');
  assert.equal(f.formatMinutes(120), '2h');
  assert.equal(f.formatMinutes(15), '15m');
  assert.equal(f.formatElapsedMs(0), '00:00');
  assert.equal(f.formatElapsedMs(3661000), '1:01:01');
  assert.equal(f.formatMinutesAsTime(7 * 60 + 5), '07:05');
  assert.equal(f.formatMinutesAsTime(-10), '00:00');
  assert.equal(f.formatMinutesAsTime(24 * 60), '23:55');
  assert.deepEqual(f.mergeTags(['#工作', ' 重要 ', '工作'], ['重要', '新标签']), ['工作', '重要', '新标签']);
  assert.equal(f.shiftMonth('2026-01-31', 1), '2026-02-28');
  assert.equal(f.shiftMonth('2024-01-31', 1), '2024-02-29');
  assert.equal(f.shiftMonth('2026-12-15', 1), '2027-01-15');
  assert.equal(f.shiftMonth('2026-03-31', -1), '2026-02-28');
  assert.equal(f.isoWeekNumber('2026-01-01'), 1);
  assert.match(f.scheduleMonthTitle('2026-12-17'), /十二月 2026/);
  assert.match(f.scheduleWeekTitle('2026-12-17', 1), /^第 \d+ 周 · \d+月 \d+ – /);
  assert.deepEqual(f.emptyChips(), { project: null, scheduled: null, due: null, priority: null, tags: [], timeEstimate: null, repeat: null });
  assert.equal(f.formatReminder('not-a-date'), 'not-a-date');
  assert.throws(() => f.parseDateTimeLocalToIso('not-a-date'), /提醒时间不合法/);
  const d = loadTsModule('src/ui/dom-helpers.ts');
  assert.equal(d.attrValue('a"b\\c'), 'a\\"b\\\\c');
});

test('可维护性：notes-renderer 渲染 Markdown 备注并防止 HTML/不安全链接注入', () => {
  const { renderNotesMarkdown } = loadTsModule('src/ui/notes-renderer.ts');
  const { createEl } = loadTsModule('src/ui/dom-helpers.ts');
  const dom = new JSDOM('<!doctype html><html><body></body></html>');
  const doc = dom.window.document;
  const host = doc.createElement('div');
  doc.body.appendChild(host);

  renderNotesMarkdown(doc, host, '');
  assert.equal(host.querySelector('.pfc-notes-preview__empty') !== null, true);

  renderNotesMarkdown(
    doc,
    host,
    [
      '# 标题一',
      '**粗体** *斜体* ~~删除~~ `code` [安全](https://example.com) [危险](javascript:alert(1))',
      '> 引用',
      '- [x] 已完成项',
      '- [ ] 未完成项',
      '- 无序项',
      '1. 有序项',
      '---',
    ].join('\n'),
  );
  assert.equal(host.querySelector('.pfc-note-line--h1')?.textContent, '标题一');
  assert.equal(host.querySelector('strong')?.textContent, '粗体');
  assert.equal(host.querySelector('em')?.textContent, '斜体');
  assert.equal(host.querySelector('del')?.textContent, '删除');
  assert.equal(host.querySelector('.pfc-note-inline-code')?.textContent, 'code');
  const safeLink = host.querySelector('a');
  assert.equal(safeLink?.getAttribute('href'), 'https://example.com');
  assert.equal(safeLink?.getAttribute('rel'), 'noopener noreferrer');
  assert.ok(!host.innerHTML.includes('javascript:alert(1)'), '不安全链接协议应降级为纯文本');
  assert.equal(host.querySelector('.pfc-note-line--quote')?.textContent, '引用');
  const checks = [...host.querySelectorAll('.pfc-note-line--check')];
  assert.equal(checks.length, 2);
  assert.equal(checks[0].querySelector('.pfc-note-check')?.getAttribute('aria-pressed'), 'true');
  assert.equal(checks[0].querySelector('.pfc-note-check')?.getAttribute('data-line'), '3');
  assert.equal(checks[1].querySelector('.pfc-note-check')?.getAttribute('aria-pressed'), 'false');
  assert.equal(host.querySelector('.pfc-note-line--bullet')?.textContent, '• 无序项');
  assert.equal(host.querySelector('.pfc-note-line--ordered')?.textContent, '1. 有序项');
  assert.ok(host.querySelector('hr.pfc-note-line--hr'));

  const el = createEl(doc, 'button', { cls: 'pfc-btn', text: '按钮', attrs: { type: 'button', 'data-action': 'x' } });
  assert.equal(el.tagName, 'BUTTON');
  assert.equal(el.className, 'pfc-btn');
  assert.equal(el.getAttribute('data-action'), 'x');
  dom.window.close();
});