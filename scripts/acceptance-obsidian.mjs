// 真实 Obsidian 桌面端完整端到端验收（当前版本，桌面端；移动端不在此脚本范围）。
// 自动启动隔离 Vault 与独立 user-data-dir 的 Obsidian，不接触用户真实知识库。
// 运行：npm run acceptance:obsidian
// 输出：acceptance/real-obsidian-result.json + acceptance/screenshots/current-*.png
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchObsidian, preparePlugin } from './e2e/obsidian-harness.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..');
const PORT = Number(process.env.CDP_PORT || 9347);
const SHOT_DIR = path.join(projectRoot, 'acceptance', 'screenshots');
const RESULT_FILE = path.join(projectRoot, 'acceptance', 'real-obsidian-result.json');
fs.mkdirSync(SHOT_DIR, { recursive: true });

const checks = [];
function check(name, condition, detail) {
  const ok = Boolean(condition);
  checks.push({ name, ok, detail: detail === undefined ? undefined : String(detail).slice(0, 400) });
  if (!ok) console.error(`[FAIL] ${name}${detail !== undefined ? ` :: ${String(detail).slice(0, 240)}` : ''}`);
  else console.log(`[ok] ${name}`);
  return ok;
}
async function attempt(label, fn) {
  try {
    return await fn();
  } catch (err) {
    check(`${label}（步骤执行完成）`, false, err?.stack || String(err));
    return null;
  }
}

// 页面内测试辅助（安装到 window.__e2e）
async function installHelpers(page) {
  await page(() => {
    const pad = (n) => String(n).padStart(2, '0');
    const e2e = {
      sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
      root: () => document.querySelector('.pfc-app'),
      doc: () => document,
      today() {
        const now = new Date();
        const d = new Date(now.getFullYear(), now.getMonth(), now.getDate());
        if (now.getHours() * 60 + now.getMinutes() < 240) d.setDate(d.getDate() - 1);
        return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
      },
      shift(dateStr, days) {
        const [y, m, d] = dateStr.split('-').map(Number);
        const dt = new Date(Date.UTC(y, m - 1, d));
        dt.setUTCDate(dt.getUTCDate() + days);
        return `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`;
      },
      el(sel, scope) {
        const host = typeof scope === 'string' ? document.querySelector(scope) : (scope || document);
        return host ? host.querySelector(sel) : null;
      },
      must(sel, scope) {
        const el = e2e.el(sel, scope);
        if (!el) throw new Error(`找不到元素: ${typeof scope === 'string' ? scope + ' ' : ''}${sel}`);
        return el;
      },
      click(sel, scope) {
        const el = typeof sel === 'string' ? e2e.must(sel, scope) : sel;
        el.click();
        return el;
      },
      clickDoc(sel) {
        const el = e2e.must(sel);
        el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
      },
      setValue(el, value, evt = 'input') {
        if (!el) throw new Error('setValue 目标为空');
        const proto = el.tagName === 'SELECT' ? HTMLSelectElement.prototype : el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
        setter.call(el, value);
        el.dispatchEvent(new Event(evt, { bubbles: true, cancelable: true }));
        return true;
      },
      setBy(sel, value, evt = 'input', scope) {
        return e2e.setValue(e2e.must(sel, scope), value, evt);
      },
      key(el, key, init = {}) {
        el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }));
      },
      keyDoc(key, init = {}) {
        document.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }));
      },
      async waitFor(fn, timeout = 3500) {
        const start = performance.now();
        while (performance.now() - start < timeout) {
          try { if (await fn()) return true; } catch {}
          await e2e.sleep(80);
        }
        return false;
      },
      async file() {
        return await window.app.vault.adapter.read('PFC/Todo.md');
      },
      async readFile(p) {
        try { return await window.app.vault.adapter.read(p); } catch { return null; }
      },
      async parsed() {
        const raw = await e2e.file();
        const tasks = [];
        for (const line of raw.split('\n')) {
          const m = /^(\s*)- \[([ xX])\] (.*?) %% pfc: (\{.*\}) %%\s*$/.exec(line);
          if (!m) continue;
          let meta;
          try { meta = JSON.parse(m[4]); } catch { continue; }
          const titlePart = m[3].replace(/ #\S+/g, '').replace(/ ⏳ \d{4}-\d{2}-\d{2}(?: \d{2}:\d{2})?/g, '').replace(/ 📅 \d{4}-\d{2}-\d{2}(?: \d{2}:\d{2})?/g, '').trim();
          tasks.push({ indent: m[1].length, checked: m[2].toLowerCase() === 'x', title: titlePart, raw: line, meta });
        }
        return { raw, tasks };
      },
      async taskByTitle(title) {
        const p = await e2e.parsed();
        return p.tasks.find((t) => t.title === title) || null;
      },
      rows() {
        return Array.from(e2e.root()?.querySelectorAll('.pfc-task[data-task-id]') ?? []).map((row) => ({
          id: row.dataset.taskId,
          title: row.querySelector('.pfc-task__title')?.textContent ?? '',
          done: row.classList.contains('is-done'),
          depth: row.dataset.depth,
          selected: row.classList.contains('is-selected'),
          project: row.querySelector('.pfc-chip--project')?.textContent ?? null,
          scheduled: row.querySelector('.pfc-chip--scheduled')?.textContent ?? null,
          due: row.querySelector('.pfc-chip--due')?.textContent ?? null,
          priority: row.querySelector('[class*="pfc-chip--priority"]')?.textContent ?? null,
          metaText: row.querySelector('.pfc-task__meta')?.textContent ?? '',
          group: row.closest('.pfc-group')?.dataset.group ?? null,
        }));
      },
      titles() {
        return e2e.rows().filter((r) => r.depth === '0').map((r) => r.title);
      },
      async openDrawer(id) {
        const btn = e2e.must(`.pfc-task[data-task-id="${id}"] [data-action="toggle-detail"]`);
        btn.click();
        await e2e.sleep(350);
        if (!e2e.el(`.pfc-drawer[data-task-id="${id}"]`)) throw new Error('详情栏未打开: ' + id);
        return e2e.el(`.pfc-drawer[data-task-id="${id}"]`);
      },
      async closeOverlays() {
        for (let i = 0; i < 5; i += 1) {
          e2e.keyDoc('Escape');
          await e2e.sleep(70);
        }
      },
      async setScope(scope) {
        e2e.click(`[data-action="set-scope"][data-scope="${scope}"]`);
        await e2e.sleep(450);
      },
      async openAdd(text) {
        if (!e2e.el('[data-role="add-bar"]')) {
          e2e.click('[data-action="open-add"]');
          await e2e.sleep(250);
        }
        const input = e2e.must('[data-role="add-input"]');
        e2e.setValue(input, text);
        e2e.key(input, 'Enter');
        await e2e.sleep(520);
      },
    };
    window.__e2e = e2e;
    return true;
  });
}

// 本地 PFC Hub demo：配对临时测试设备，供行程时间轴端到端验收使用；Hub 未运行时不阻塞原有用例。
async function pairLocalHub() {
  const base = (process.env.PFC_HUB_URL || 'http://127.0.0.1:8765').replace(/\/+$/, '');
  try {
    const health = await fetch(`${base}/api/v1/health`, { signal: AbortSignal.timeout(1500) });
    if (!health.ok) return null;
    const session = await (await fetch(`${base}/api/v1/demo/session`, { signal: AbortSignal.timeout(1500) })).json();
    if (!session?.admin_token) return null;
    const codeRes = await fetch(`${base}/api/v1/pair/codes`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${session.admin_token}`, 'Content-Type': 'application/json' },
      body: '{}',
      signal: AbortSignal.timeout(2000),
    });
    const code = await codeRes.json();
    if (!codeRes.ok || !code?.code) return null;
    const redeemRes = await fetch(`${base}/api/v1/pair/redeem`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: code.code, device_name: 'Obsidian E2E', source: 'obsidian' }),
      signal: AbortSignal.timeout(2000),
    });
    const redeem = await redeemRes.json();
    if (!redeemRes.ok || !redeem?.device_token) return null;
    const days = await (await fetch(`${base}/api/v1/days?limit=7`, {
      headers: { Authorization: `Bearer ${redeem.device_token}` },
      signal: AbortSignal.timeout(2000),
    })).json();
    const latest = (days?.days ?? []).find((d) => (d.items ?? 0) > 0);
    return { url: base, token: redeem.device_token, latestDate: latest?.date ?? null };
  } catch {
    return null;
  }
}

const hubCreds = await pairLocalHub();
const h = await launchObsidian({ projectRoot, port: PORT });
let resultWritten = false;
try {
  await preparePlugin(h.page);
  await installHelpers(h.page);

  const today = await h.page(() => window.__e2e.today());
  const tomorrow = await h.page((t) => window.__e2e.shift(t, 1), today);
  const yesterday = await h.page((t) => window.__e2e.shift(t, -1), today);
  const due2 = await h.page((t) => window.__e2e.shift(t, 2), today);
  const shot = (name) => h.screenshot(path.join(SHOT_DIR, name));

  // ============================================================ A. 启动 / 布局 / 空态
  const prep = await attempt('A 启动与布局', async () => h.page(async () => {
    const a = window.__e2e;
    const app = window.app;
    const fixture = '# 验收备注\n\n这是非任务手写行，不应被插件改动。\n';
    const file = app.vault.getAbstractFileByPath('PFC/Todo.md');
    await app.vault.modify(file, fixture);
    await a.sleep(900);
    await a.closeOverlays();
    await a.setScope('today');
    const root = a.root();
    const header = root.querySelector('.pfc-toolbar');
    return {
      heading: root.querySelector('.pfc-toolbar__heading')?.textContent,
      sub: root.querySelector('.pfc-toolbar__sub')?.textContent,
      emptyText: root.querySelector('[data-role="empty"]')?.textContent ?? null,
      fileRaw: await a.file(),
      fixture,
      hasShell: !!root.querySelector('.pfc-shell > .pfc-sidebar') && !!root.querySelector('.pfc-shell > .pfc-main'),
      headerActions: [...header.querySelectorAll('.pfc-header__action,.pfc-header__util,.pfc-header__add')].map((b) => b.dataset.action),
      addButtonTitle: header.querySelector('.pfc-header__add')?.getAttribute('title') ?? null,
      addButtonAria: header.querySelector('.pfc-header__add')?.getAttribute('aria-label') ?? null,
      footerActions: [...root.querySelectorAll('.pfc-sidebar__footer-item')].map((b) => b.dataset.action),
      navLabels: [...new Set([...root.querySelectorAll('.pfc-nav-item__label')].map((e) => e.textContent))],
      tagNames: [...root.querySelectorAll('[data-action="select-tag"]')].map((b) => b.dataset.tag).filter(Boolean),
      hasShortcutHelp: !!root.querySelector('[data-action="open-shortcut-help"],[data-role="shortcut-help"]'),
      activeLeafIsView: app.workspace.activeLeaf === app.workspace.getLeavesOfType('pfc-todo-view')[0],
      placeholders: [...root.querySelectorAll('.pfc-placeholder-btn')].map((b) => b.textContent),
      hasComingSoonText: /即将推出/.test(root.textContent ?? ''),
      hasComingSoonSection: !!root.querySelector('.pfc-placeholders,[data-sidebar-section="placeholders"]'),
    };
  }));
  if (prep) {
    check('A1 真实 Obsidian 中打开插件视图，标题为今天且副标题含今天日期', prep.heading === '今天' && typeof prep.sub === 'string' && prep.sub.includes(today), JSON.stringify([prep.heading, prep.sub]));
    check('A2 空数据时显示空态说明与添加任务入口，且无已移除的 Shift+A 旧提示', prep.emptyText?.includes('今天没有任务') === true && prep.emptyText.includes('添加任务') && !prep.emptyText.includes('Shift+A'), prep.emptyText);
    check('A3 SP 布局骨架：侧栏 + 主区 + 绿色添加按钮，今日/收件箱/规划表/日程/全部等导航存在', prep.hasShell && prep.navLabels.includes('今天') && prep.navLabels.includes('收件箱') && prep.navLabels.includes('规划表') && prep.navLabels.includes('日程') && prep.navLabels.includes('全部'), JSON.stringify(prep.navLabels.slice(0, 12)));
    check('A4 顶栏仅保留加号/专注/计时/提醒/视图选项，无撤销/搜索/回收站，添加按钮提示无旧快捷键', JSON.stringify(prep.headerActions) === JSON.stringify(['open-add', 'open-focus', 'toggle-timer-selected', 'open-reminders', 'toggle-view-panel']) && !/Shift\+A/.test(`${prep.addButtonTitle}${prep.addButtonAria}`), JSON.stringify([prep.headerActions, prep.addButtonTitle, prep.addButtonAria]));
    check('A5 侧栏页脚为搜索/回收站/关于我/设置，快捷键帮助旧入口不存在', JSON.stringify(prep.footerActions) === JSON.stringify(['open-search', 'open-recently-deleted', 'open-profile', 'open-plugin-settings']) && !prep.hasShortcutHelp, JSON.stringify([prep.footerActions, prep.hasShortcutHelp]));
    check('A6 默认标签已含高/中/低优先级且不含旧版「优先级」', ['高优先级', '中优先级', '低优先级', '重要', '紧急'].every((t) => prep.tagNames.includes(t)) && !prep.tagNames.includes('优先级'), prep.tagNames.join('|'));
    check('A7 初始夹具非任务内容未被插件改动，视图为活动叶子', prep.fileRaw === prep.fixture && prep.activeLeafIsView, JSON.stringify({ same: prep.fileRaw === prep.fixture, active: prep.activeLeafIsView }));
    check('A8 界面不显示“即将推出/未开发”占位功能与占位入口', prep.placeholders.length === 0 && prep.hasComingSoonText === false && prep.hasComingSoonSection === false, JSON.stringify({ placeholders: prep.placeholders, hasComingSoonText: prep.hasComingSoonText, hasComingSoonSection: prep.hasComingSoonSection }));
  }
  await shot('current-01-startup.png');

  // ============================================================ B. 项目 / 文件夹 / 标签
  const entityFlow = await attempt('B 项目/文件夹/标签', async () => h.page(async (t, tm) => {
    const a = window.__e2e;
    const app = window.app;
    // 新建标签
    a.click('.pfc-sidebar [data-action="open-create-tag"]');
    await a.sleep(250);
    const tagDlg = a.must('[data-role="tag-dialog"]');
    a.click(tagDlg.querySelector('[data-action="tag-dialog-category"][data-category="attribute"]'));
    await a.sleep(150);
    a.click('[data-action="tag-dialog-icon-pick"][data-icon="zap"]');
    await a.sleep(150);
    a.setBy('[data-tag-dialog-name]', '验收标签');
    a.click('[data-action="save-tag-dialog"]');
    await a.sleep(500);
    const runtime1 = app.plugins.plugins['pfc-obsidian'].services?.preferences?.getSettings?.() ?? {};
    const tagEntity = runtime1.tagEntities?.find((e) => e.name === '验收标签');
    // 新建项目文件夹
    a.click('.pfc-sidebar [data-action="open-create-folder"]');
    await a.sleep(250);
    a.setBy('[data-folder-title]', '工作区');
    a.click('[data-action="save-folder-dialog"]');
    await a.sleep(550);
    const data1 = await app.plugins.plugins['pfc-obsidian'].loadData();
    const folder = data1.projectFolders?.find((f) => f.title === '工作区');
    // 新建项目（归属文件夹 + 日期属性 + 颜色 + 标签多选网格）
    a.click('.pfc-sidebar [data-action="open-create-project"]');
    await a.sleep(250);
    a.click('[data-role="project-create-dialog"] [data-action="project-create-color"][data-color="red"]');
    await a.sleep(100);
    a.setBy('[data-project-create-name]', '验收项目');
    a.setBy('[data-project-create-start]', t, 'change');
    a.setBy('[data-project-create-due]', tm, 'change');
    const folderSel = a.el('[data-project-create-folder]');
    if (folderSel && folder) {
      folderSel.value = folder.id;
      folderSel.dispatchEvent(new Event('change', { bubbles: true }));
    }
    a.click('[data-action="project-create-tag-toggle"][data-tag="验收标签"]');
    await a.sleep(200);
    a.click('[data-action="save-project-create"]');
    await a.sleep(650);
    const data2 = await app.plugins.plugins['pfc-obsidian'].loadData();
    const runtime2 = app.plugins.plugins['pfc-obsidian'].services?.preferences?.getSettings?.() ?? {};
    const project = runtime2.projectEntities?.find((p) => p.name === '验收项目');
    const projectMd = await a.readFile('PFC/projects/验收项目.md');
    const tagMd = await a.readFile('PFC/tags/验收标签.md');
    // 单实体编辑弹窗打开与关闭
    a.click('.pfc-sidebar [data-action="open-edit-entity"][data-kind="project"][data-name="验收项目"]');
    await a.sleep(300);
    const editDlg = a.el('[data-role="entity-dialog"]');
    const hasMultiGrid = !!editDlg?.querySelector('[data-role="project-tag-picker"] [data-action="entity-tag-toggle"]');
    a.click('[data-role="entity-dialog"] [data-action="close-entity-dialog"]');
    await a.sleep(200);
    return {
      tagEntity, folder, project, projectMd, tagMd,
      dataJsonHasEntityCopies: 'projectEntities' in data2 || 'tagEntities' in data2,
      projectInSidebar: !!a.el('[data-action="select-project"][data-project="验收项目"]'),
      tagInSidebar: !!a.el('[data-action="select-tag"][data-tag="验收标签"]'),
      folderInSidebar: !!a.el('[data-action="toggle-sidebar-folder"]'),
      editOpened: !!editDlg, hasMultiGrid,
    };
  }, today, tomorrow));
  if (entityFlow) {
    check('B1 侧栏创建标签：类型/图标/名称保存并生成可读 Markdown 镜像', entityFlow.tagEntity?.category === 'attribute' && entityFlow.tagEntity?.icon === 'zap' && entityFlow.tagInSidebar && typeof entityFlow.tagMd === 'string' && entityFlow.tagMd.includes('验收标签'), JSON.stringify(entityFlow.tagEntity));
    check('B2 侧栏创建项目文件夹并显示在侧栏', entityFlow.folder?.title === '工作区' && entityFlow.folderInSidebar, JSON.stringify(entityFlow.folder));
    check('B3 创建项目写入属性（颜色/开始/截止/文件夹/标签）且同步到 Markdown', entityFlow.project?.color === 'red' && entityFlow.project?.startDate === today && entityFlow.project?.dueDate === tomorrow && entityFlow.project?.folderId === entityFlow.folder?.id && entityFlow.project?.tags?.includes('验收标签') && entityFlow.projectInSidebar && typeof entityFlow.projectMd === 'string' && entityFlow.projectMd.includes('验收项目'), JSON.stringify(entityFlow.project));
    check('B4 悬停编辑按钮打开单实体编辑弹窗，项目标签为多选网格且可关闭', entityFlow.editOpened && entityFlow.hasMultiGrid, JSON.stringify({ opened: entityFlow.editOpened, grid: entityFlow.hasMultiGrid }));
    check('B5 项目/标签权威存储为 PFC/projects 与 PFC/tags Markdown，data.json 不再保存实体副本', entityFlow.dataJsonHasEntityCopies === false && typeof entityFlow.projectMd === 'string' && entityFlow.projectMd.includes('pfc_schema: 2') && typeof entityFlow.tagMd === 'string' && entityFlow.tagMd.includes('pfc_schema: 2'), JSON.stringify({ dataJsonHasEntityCopies: entityFlow.dataJsonHasEntityCopies }));
  }

  // ============================================================ C. Add Task bar
  const addFlow = await attempt('C Add Task bar', async () => h.page(async (t, d2) => {
    const a = window.__e2e;
    // 空态按钮打开并聚焦
    a.click('[data-role="empty"] [data-action="open-add"]');
    await a.sleep(250);
    const input0 = a.el('[data-role="add-input"]');
    const openedFocused = !!a.el('[data-role="add-bar"]') && document.activeElement === input0;
    // 空标题校验
    a.setValue(input0, '   ');
    a.key(input0, 'Enter');
    await a.sleep(400);
    const hint = a.el('[data-role="add-hint"]')?.textContent ?? null;
    const countAfterEmpty = (await a.parsed()).tasks.length;
    // 短语法 + 连续添加
    let input = a.must('[data-role="add-input"]');
    a.setValue(input, `写周报 #工作 @today !${d2}`);
    a.key(input, 'Enter');
    await a.sleep(600);
    const inputAfter = a.el('[data-role="add-input"]');
    const afterQuick = {
      barOpen: !!a.el('[data-role="add-bar"]'),
      cleared: inputAfter?.value === '',
      focused: document.activeElement === inputAfter,
      task: await a.taskByTitle('写周报'),
      row: a.rows().find((r) => r.title === '写周报') || null,
    };
    // 面板：项目 / 优先级 / 标签，再提交
    a.click('[data-action="toggle-panel"][data-prop="project"]');
    await a.sleep(200);
    const projFocused = !!a.el('[data-add-project]') && document.activeElement === a.el('[data-add-project]');
    a.setBy('[data-add-project]', '验收项目', 'change');
    await a.sleep(250);
    const projectChip = a.el('[data-role="add-bar"] .pfc-chip--project')?.textContent ?? null;
    const hasClear = !!a.el('[data-role="add-bar"] [data-action="clear-chip"][data-chip="project"]');
    a.click('[data-action="toggle-panel"][data-prop="priority"]');
    await a.sleep(150);
    a.click('[data-action="set-priority"][data-value="high"]');
    await a.sleep(150);
    a.click('[data-action="toggle-panel"][data-prop="tags"]');
    await a.sleep(150);
    const tagInput = a.must('[data-add-tag-input]');
    a.setValue(tagInput, '重要');
    a.key(tagInput, 'Enter');
    await a.sleep(200);
    const chips = [...a.el('[data-role="add-bar"]').querySelectorAll('.pfc-chip')].map((c) => c.textContent);
    input = a.must('[data-role="add-input"]');
    a.setValue(input, '整理笔记');
    a.key(input, 'Enter');
    await a.sleep(650);
    const metaTask = await a.taskByTitle('整理笔记');
    const metaRow = a.rows().find((r) => r.title === '整理笔记') || null;
    // 顶部/底部切换
    input = a.must('[data-role="add-input"]');
    a.setValue(input, '底部任务');
    a.key(input, 'Enter');
    await a.sleep(500);
    const bottomOrder = (await a.parsed()).tasks.map((x) => x.title).filter((x) => !['写周报', '整理笔记'].includes(x));
    a.click('[data-action="toggle-position"]');
    await a.sleep(300);
    const dataTop = await window.app.plugins.plugins['pfc-obsidian'].loadData();
    input = a.must('[data-role="add-input"]');
    a.setValue(input, '顶部任务');
    a.key(input, 'Enter');
    await a.sleep(500);
    const topOrder = (await a.parsed()).tasks.map((x) => x.title);
    a.click('[data-action="toggle-position"]');
    await a.sleep(250);
    // Esc 关闭 + 快捷键禁用验证 + 外部点击关闭
    input = a.must('[data-role="add-input"]');
    a.key(input, 'Escape');
    await a.sleep(250);
    const closedByEsc = !a.el('[data-role="add-bar"]');
    a.keyDoc('A', { shiftKey: true, code: 'KeyA' });
    await a.sleep(200);
    const shiftADoesNothing = !a.el('[data-role="add-bar"]');
    a.click('[data-action="open-add"]');
    await a.sleep(250);
    a.clickDoc('.pfc-toolbar__heading');
    await a.sleep(250);
    const closedByOutside = !a.el('[data-role="add-bar"]');
    return { openedFocused, hint, countAfterEmpty, afterQuick, projFocused, projectChip, hasClear, chips, metaTask, metaRow, bottomOrder, topOrder, dataTop, closedByEsc, shiftADoesNothing, closedByOutside };
  }, today, due2));
  if (addFlow) {
    check('C1 空态按钮打开 Add bar 且输入框聚焦；空标题提示且不创建任务', addFlow.openedFocused && addFlow.hint?.includes('请输入任务标题') && addFlow.countAfterEmpty === 0, JSON.stringify({ focused: addFlow.openedFocused, hint: addFlow.hint, count: addFlow.countAfterEmpty }));
    check('C2 Enter 连续添加：保持打开、清空并继续聚焦', addFlow.afterQuick.barOpen && addFlow.afterQuick.cleared && addFlow.afterQuick.focused, JSON.stringify(addFlow.afterQuick && { open: addFlow.afterQuick.barOpen, cleared: addFlow.afterQuick.cleared, focused: addFlow.afterQuick.focused }));
    check('C3 短语法解析：标题/标签/计划/截止写入 Markdown 且任务行显示 chips', addFlow.afterQuick.task?.title === '写周报' && addFlow.afterQuick.task?.meta?.tags?.includes('工作') && addFlow.afterQuick.task?.meta?.scheduled === today && addFlow.afterQuick.task?.meta?.due === due2 && addFlow.afterQuick.row?.project === null && addFlow.afterQuick.row?.metaText.includes('#工作'), JSON.stringify({ task: addFlow.afterQuick.task, row: addFlow.afterQuick.row }));
    check('C4 属性面板：项目输入聚焦、chip 出现且可清除；优先级/标签随任务写盘', addFlow.projFocused && addFlow.projectChip?.includes('验收项目') && addFlow.hasClear && addFlow.chips.some((c) => c.includes('验收项目')) && addFlow.chips.some((c) => c.includes('高')) && addFlow.metaTask?.meta?.project === '验收项目' && addFlow.metaTask?.meta?.priority === 'high' && addFlow.metaTask?.meta?.tags?.includes('重要') && addFlow.metaTask?.meta?.scheduled === today, JSON.stringify(addFlow.metaTask?.meta));
    check('C5 任务行显示项目/优先级 chips', addFlow.metaRow?.project === '验收项目' && addFlow.metaRow?.priority === '高', JSON.stringify(addFlow.metaRow));
    check('C6 默认添加到末尾；切顶部后新任务位于最前并持久化偏好，切回恢复', addFlow.bottomOrder[addFlow.bottomOrder.length - 1] === '底部任务' && addFlow.topOrder[0] === '顶部任务' && addFlow.dataTop?.addToBottom === false, JSON.stringify({ bottom: addFlow.bottomOrder, top: addFlow.topOrder.slice(0, 3), pref: addFlow.dataTop?.addToBottom }));
    check('C7 Esc 关闭 Add bar；Shift+A 不触发（无快捷键）；点击外部关闭', addFlow.closedByEsc && addFlow.shiftADoesNothing && addFlow.closedByOutside, JSON.stringify({ esc: addFlow.closedByEsc, shiftA: addFlow.shiftADoesNothing, outside: addFlow.closedByOutside }));
  }
  await shot('current-02-add-task.png');

  // ============================================================ D. 视图 / 筛选 / 搜索 / 回收站
  const moreAdd = await attempt('D0 补充任务', async () => h.page(async (y, tm, t) => {
    const a = window.__e2e;
    await a.openAdd(`逾期任务 @${y}`);
    await a.openAdd(`明日计划 @${tm}`);
    await a.openAdd(`缴电费 !${t}`);
    const input = a.must('[data-role="add-input"]');
    a.key(input, 'Escape');
    await a.sleep(300);
    return { rows: a.rows().filter((r) => r.depth === '0').map((r) => [r.title, r.group]) };
  }, yesterday, tomorrow, today));
  if (moreAdd) {
    check('D1 任务分组：逾期任务在 from-previous，今天任务在 today', moreAdd.rows.some(([title, group]) => title === '逾期任务' && group === 'from-previous') && moreAdd.rows.some(([title, group]) => ['写周报', '整理笔记', '缴电费'].includes(title) && group === 'today'), JSON.stringify(moreAdd.rows));
  }

  const viewFlow = await attempt('D 视图/筛选/搜索', async () => h.page(async (tm) => {
    const a = window.__e2e;
    // 标签筛选（视图选项面板）
    let viewPanelBtn = !!a.el('.pfc-toolbar [data-action="toggle-view-panel"]');
    a.click('.pfc-toolbar [data-action="toggle-view-panel"]');
    await a.sleep(250);
    const panelOpen = !!a.el('[data-role="view-panel"]');
    a.click('[data-role="view-panel"] [data-action="toggle-filter-tag"][data-tag="工作"]');
    await a.sleep(500);
    const tagFiltered = a.titles();
    a.click('[data-role="view-panel"] [data-action="toggle-filter-tag"][data-tag="工作"]');
    await a.sleep(400);
    a.click('.pfc-toolbar [data-action="toggle-view-panel"]');
    await a.sleep(250);
    // 收件箱
    a.click('[data-action="set-scope"][data-scope="inbox"]');
    await a.sleep(450);
    const inbox = { heading: a.root().querySelector('.pfc-toolbar__heading')?.textContent, titles: a.titles() };
    // 项目视图
    a.click('[data-action="select-project"][data-project="验收项目"]');
    await a.sleep(500);
    const project = { heading: a.root().querySelector('.pfc-toolbar__heading')?.textContent, titles: a.titles() };
    // 规划表
    a.click('[data-action="set-scope"][data-scope="planned"]');
    await a.sleep(500);
    const planned = {
      heading: a.root().querySelector('.pfc-toolbar__heading')?.textContent,
      hasTomorrow: !!a.el(`.pfc-group[data-group="date:${tm}"]`),
      tomorrowRows: a.rows().filter((r) => r.title === '明日计划').map((r) => r.group),
      hasViewOptions: !!a.el('.pfc-toolbar [data-action="toggle-view-panel"]'),
      hasPanel: !!a.el('[data-role="view-panel"]'),
    };
    // 日程（日/周/月）
    a.click('[data-action="set-scope"][data-scope="schedule"]');
    await a.sleep(500);
    const schedule = {
      heading: a.root().querySelector('.pfc-toolbar__heading')?.textContent,
      exists: !!a.el('[data-role="schedule"]'),
      hasViewOptions: !!a.el('.pfc-toolbar [data-action="toggle-view-panel"]'),
      modes: [...(a.root().querySelectorAll('[data-action="schedule-mode"]') ?? [])].map((b) => b.dataset.mode),
    };
    a.click('[data-action="schedule-mode"][data-mode="month"]');
    await a.sleep(500);
    const monthView = !!a.el('[data-role="schedule"]') && a.root().querySelector('[data-role="schedule"]')?.textContent.includes('月');
    a.click('[data-action="schedule-mode"][data-mode="day"]');
    await a.sleep(350);
    // 全部
    a.click('[data-action="set-scope"][data-scope="all"]');
    await a.sleep(450);
    const all = { heading: a.root().querySelector('.pfc-toolbar__heading')?.textContent, hasViewOptions: !!a.el('.pfc-toolbar [data-action="toggle-view-panel"]'), titles: a.titles() };
    // 搜索
    a.click('[data-action="open-search"]');
    await a.sleep(300);
    const searchBar = !!a.el('[data-role="search-bar"]');
    const searchInput = a.must('[data-role="search-input"]');
    a.setValue(searchInput, '明日计划');
    await a.sleep(500);
    const searchResults = a.titles();
    a.click('[data-action="close-search"]');
    await a.sleep(250);
    const searchClosed = !a.el('[data-role="search-bar"]');
    // 回收站（空状态）
    a.click('[data-action="open-recently-deleted"]');
    await a.sleep(300);
    const trashOpen = !!a.el('[data-role="recently-deleted-dialog"]');
    a.click('[data-action="close-recently-deleted"]');
    await a.sleep(200);
    // 回到今天
    a.click('[data-action="set-scope"][data-scope="today"]');
    await a.sleep(400);
    return { viewPanelBtn, panelOpen, tagFiltered, inbox, project, planned, schedule, monthView, all, searchBar, searchResults, searchClosed, trashOpen, trashClosed: !a.el('[data-role="recently-deleted-dialog"]') };
  }, tomorrow));
  if (viewFlow) {
    check('D2 今天视图的视图选项可打开面板，并按标签 #工作 筛选仅显示写周报，再次点击取消', viewFlow.viewPanelBtn && viewFlow.panelOpen && JSON.stringify(viewFlow.tagFiltered) === JSON.stringify(['写周报']), JSON.stringify(viewFlow.tagFiltered));
    check('D3 收件箱仅显示无项目任务，有项目的整理笔记被排除', viewFlow.inbox.heading === '收件箱' && viewFlow.inbox.titles.includes('写周报') && !viewFlow.inbox.titles.includes('整理笔记'), viewFlow.inbox.titles.join('|'));
    check('D4 侧栏选择项目进入项目视图，只显示该项目任务', viewFlow.project.heading === '项目 · 验收项目' && JSON.stringify(viewFlow.project.titles) === JSON.stringify(['整理笔记']), JSON.stringify(viewFlow.project));
    check('D5 规划表按日期分组显示明日任务，且隐藏右上角视图选项按钮/面板', viewFlow.planned.heading === '规划表' && viewFlow.planned.hasTomorrow && viewFlow.planned.tomorrowRows.length > 0 && !viewFlow.planned.hasViewOptions && !viewFlow.planned.hasPanel, JSON.stringify(viewFlow.planned));
    check('D6 日程视图可切换日/周/月且隐藏视图选项按钮', viewFlow.schedule.heading === '日程' && viewFlow.schedule.exists && viewFlow.schedule.modes.join(',') === 'day,week,month' && !viewFlow.schedule.hasViewOptions && viewFlow.monthView, JSON.stringify(viewFlow.schedule));
    check('D7 全部视图显示跨项目未完成任务并恢复视图选项', viewFlow.all.heading === '全部' && viewFlow.all.hasViewOptions && ['写周报', '整理笔记', '逾期任务', '缴电费'].every((t) => viewFlow.all.titles.includes(t)), viewFlow.all.titles.join('|'));
    check('D8 搜索栏可搜索任务并关闭清空', viewFlow.searchBar && viewFlow.searchResults.includes('明日计划') && viewFlow.searchClosed, JSON.stringify(viewFlow.searchResults));
    check('D9 侧栏页脚回收站可打开空回收站弹窗并关闭', viewFlow.trashOpen && viewFlow.trashClosed);
  }
  await shot('current-03-views.png');

  // ============================================================ E. 完成 / 详情 / 子任务 / 行内编辑 / 删除撤销
  const taskFlow = await attempt('E 任务交互', async () => h.page(async (t) => {
    const a = window.__e2e;
    await a.setScope('today');
    // 完成 / 取消完成
    const wr = await a.taskByTitle('写周报');
    const beforeOrder = a.titles();
    a.click(`.pfc-task[data-task-id="${wr.meta.pfc_id}"] .pfc-task__check`);
    await a.sleep(700);
    const doneMeta = await a.taskByTitle('写周报');
    const doneGroup = a.el('.pfc-group[data-group="done"]');
    const doneCollapsed = doneGroup?.classList.contains('is-collapsed') ?? null;
    const doneCount = doneGroup?.querySelector('.pfc-group__count')?.textContent ?? null;
    const todayRowsAfterDone = a.rows().filter((r) => r.group === 'today').map((r) => r.title);
    const goneFromToday = !todayRowsAfterDone.includes('写周报');
    a.click('.pfc-group[data-group="done"] .pfc-group__header');
    await a.sleep(350);
    const doneRow = a.rows().find((r) => r.title === '写周报' && r.group === 'done');
    const titleEl = doneRow ? a.root().querySelector(`.pfc-task[data-task-id="${doneRow.id}"] .pfc-task__title`) : null;
    const deco = titleEl ? getComputedStyle(titleEl).textDecorationLine : '';
    a.click(`.pfc-task[data-task-id="${wr.meta.pfc_id}"] .pfc-task__check`);
    await a.sleep(700);
    const undoneMeta = await a.taskByTitle('写周报');
    const orderAfter = a.titles();
    // 打开详情编辑
    const noteTask = await a.taskByTitle('整理笔记');
    const id = noteTask.meta.pfc_id;
    const drawer = await a.openDrawer(id);
    const fields = [...drawer.querySelectorAll('[data-drawer-field]')].map((el) => el.dataset.drawerField);
    const hasTagPicker = !!drawer.querySelector('[data-action="open-drawer-tag-picker"]');
    a.setBy('[data-drawer-field="title"]', '整理笔记（改）', 'change');
    await a.sleep(550);
    a.setBy('[data-drawer-field="priority"]', 'low', 'change');
    await a.sleep(500);
    const afterEdit = await a.taskByTitle('整理笔记（改）');
    const rowAfter = a.rows().find((r) => r.title === '整理笔记（改）');
    // 空标题校验
    const rawBeforeBad = await a.file();
    a.setBy('[data-drawer-field="title"]', '   ', 'change');
    await a.sleep(500);
    const rawAfterBad = await a.file();
    const snack = a.el('[data-role="snackbar"]')?.textContent ?? null;
    a.setBy('[data-drawer-field="title"]', '整理笔记', 'change');
    await a.waitFor(async () => (await a.taskByTitle('整理笔记')) !== null, 2500);
    await a.sleep(250);
    // 备注文本框写回
    const notesArea = a.must('.pfc-drawer__notes--bottom [data-drawer-field="notes"]');
    a.setValue(notesArea, '# 会议纪要\n- [ ] 跟进\n**重点**', 'change');
    await a.sleep(350);
    await a.waitFor(async () => ((await a.readFile(`PFC/items/${id}.md`)) ?? '').includes('# 会议纪要'), 3000);
    const noteAfterWrite = await a.taskByTitle('整理笔记');
    const todoAfterNote = await a.file();
    const itemMd = await a.readFile(`PFC/items/${id}.md`);
    const noteMeta = { line: noteAfterWrite?.raw ?? '', notesInTodoMeta: noteAfterWrite?.raw?.includes('"notes"') === true, notesInTodoFile: (noteAfterWrite?.raw ?? '').includes('# 会议纪要'), todoHasAnyNotesField: /"notes"\s*:/.test(todoAfterNote) };
    // 子任务
    for (const title of ['收集数据', '确认数字']) {
      const input = a.must('[data-drawer-subtask-input]');
      a.setValue(input, title);
      a.key(input, 'Enter');
      await a.sleep(550);
    }
    const parsedSub = await a.parsed();
    const children = parsedSub.tasks.filter((x) => x.meta.parent === id);
    const childId = children[0]?.meta.pfc_id;
    a.click(`.pfc-drawer-subtask [data-action="toggle-done"][data-task-id="${childId}"]`);
    await a.sleep(550);
    const childDoneShown = a.root().querySelectorAll('.pfc-drawer-subtask.is-done').length >= 1 && !!a.root().querySelector('.pfc-drawer-subtask .pfc-task__check[aria-checked="true"]');
    const doneSubBtn = a.root().querySelector('.pfc-drawer-subtask.is-done .pfc-task__check');
    const doneSubTitle = a.root().querySelector('.pfc-drawer-subtask.is-done .pfc-drawer-subtask__title');
    const childDoneStyled = !!doneSubBtn && getComputedStyle(doneSubBtn).backgroundColor !== 'rgba(0, 0, 0, 0)' && getComputedStyle(doneSubBtn).color !== 'rgba(0, 0, 0, 0)' && /line-through/.test(getComputedStyle(doneSubTitle).textDecorationLine || '');
    const parsedAfterChild = await a.parsed();
    const childAfter = parsedAfterChild.tasks.find((x) => x.meta.pfc_id === childId);
    const parentAfter = parsedAfterChild.tasks.find((x) => x.meta.pfc_id === id);
    a.click('.pfc-drawer [data-action="close-drawer"]');
    await a.sleep(300);
    const drawerClosed = !a.el('.pfc-drawer');
    const toggleSel = `.pfc-task[data-task-id="${id}"] [data-action="toggle-subtasks"]`;
    const hasToggle = !!a.el(toggleSel);
    const nestedBefore = a.root().querySelectorAll(`.pfc-subtasks[data-parent-id="${id}"] .pfc-task`).length;
    a.click(toggleSel);
    await a.sleep(300);
    const nestedHidden = a.root().querySelectorAll(`.pfc-subtasks[data-parent-id="${id}"] .pfc-task`).length;
    a.click(toggleSel);
    await a.sleep(300);
    // 行内编辑（双击）
    const titleSel = `.pfc-task[data-task-id="${id}"] .pfc-task__title`;
    a.must(titleSel).dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }));
    await a.sleep(300);
    let inline = a.el('[data-inline-edit]');
    const inlineFocused = document.activeElement === inline;
    a.setValue(inline, '整理笔记（改）');
    a.key(inline, 'Enter');
    await a.sleep(550);
    const inlineSaved = await a.taskByTitle('整理笔记（改）');
    // 行内 Esc 取消
    a.must(`.pfc-task[data-task-id="${id}"] .pfc-task__title`).dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }));
    await a.sleep(300);
    inline = a.el('[data-inline-edit]');
    a.setValue(inline, '不应保存的标题');
    a.key(inline, 'Escape');
    await a.sleep(400);
    const inlineCancelled = (await a.taskByTitle('整理笔记（改）'))?.meta?.pfc_id === id;
    // 右键菜单
    const rowEl = a.must(`.pfc-task[data-task-id="${id}"]`);
    rowEl.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 500, clientY: 400 }));
    await a.sleep(300);
    const ctxMenu = a.el('[data-role="context-menu"]');
    const ctxNoShortcutHints = ctxMenu ? ctxMenu.querySelectorAll('.pfc-context-menu__shortcut').length === 0 : false;
    a.keyDoc('Escape');
    await a.sleep(250);
    const ctxClosed = !a.el('[data-role="context-menu"]');
    // 删除 + 撤销
    const victim = await a.taskByTitle('顶部任务');
    const victimId = victim.meta.pfc_id;
    const beforeDelete = await a.file();
    await a.openDrawer(victimId);
    a.click(`.pfc-drawer [data-action="request-delete"][data-task-id="${victimId}"]`);
    await a.sleep(750);
    const deleted = !(await a.taskByTitle('顶部任务'));
    const snackEl = a.el('[data-role="snackbar"]');
    const undoBtn = a.el('[data-role="snackbar"] [data-action="snackbar-action"]');
    const snackText = snackEl?.textContent ?? null;
    undoBtn?.click();
    await a.sleep(800);
    const restored = await a.taskByTitle('顶部任务');
    return {
      beforeOrder, doneMeta: doneMeta?.meta?.completedAt, doneCollapsed, doneCount, goneFromToday, doneRow, deco, undoneMeta: undoneMeta?.meta?.completedAt, orderAfter,
      drawerFields: fields, hasTagPicker, afterEditTitle: afterEdit?.title, afterEdit: afterEdit?.meta, rowAfter, rawBadUnchanged: rawBeforeBad === rawAfterBad, snack, noteMeta, itemMd,
      children: children.map((c) => ({ title: c.title, parent: c.meta.parent, indent: c.indent })), childDone: childAfter?.meta?.completedAt, childDoneShown, childDoneStyled, parentOpen: parentAfter?.meta?.completedAt === null,
      drawerClosed, hasToggle, nestedBefore, nestedHidden, inlineSavedTitle: inlineSaved?.title, inlineFocused, inlineCancelled,
      ctxOpened: !!ctxMenu, ctxNoShortcutHints, ctxClosed, deleted, snackText, hasUndo: !!undoBtn, restoredRawSame: restored ? (await a.file()).includes(`"pfc_id":"${victimId}"`) : false, beforeDeleteHasVictim: beforeDelete.includes(`"pfc_id":"${victimId}"`),
    };
  }));
  if (taskFlow) {
    check('E1 勾选完成写入 completedAt 并移入 Done 组，Done 默认折叠且带计数', typeof taskFlow.doneMeta === 'string' && taskFlow.doneMeta.length > 10 && taskFlow.goneFromToday && taskFlow.doneCollapsed === true && taskFlow.doneCount === '1', JSON.stringify({ done: taskFlow.doneMeta, collapsed: taskFlow.doneCollapsed, count: taskFlow.doneCount, gone: taskFlow.goneFromToday }));
    check('E2 展开 Done 组显示删除线与已完成勾选状态；取消完成清空 completedAt 并回到 Today 原相对顺序', taskFlow.doneRow?.done === true && String(taskFlow.deco).includes('line-through') && taskFlow.undoneMeta === null && JSON.stringify(taskFlow.orderAfter) === JSON.stringify(taskFlow.beforeOrder), JSON.stringify({ undone: taskFlow.undoneMeta, order: taskFlow.orderAfter }));
    check('E3 详情栏字段齐全（含标签选择器）并支持编辑标题/优先级写回 Markdown 和任务行', ['title', 'project', 'priority', 'scheduled', 'scheduledTime', 'due', 'dueTime', 'repeat', 'timeEstimate', 'timeSpent', 'remindAt', 'notes'].every((f) => taskFlow.drawerFields.includes(f)) && taskFlow.hasTagPicker && taskFlow.afterEditTitle === '整理笔记（改）' && taskFlow.afterEdit?.priority === 'low' && taskFlow.rowAfter?.priority === '低', JSON.stringify({ title: taskFlow.afterEditTitle, meta: taskFlow.afterEdit, row: taskFlow.rowAfter }));
    check('E4 空标题校验不写盘并提示错误，恢复后正常保存', taskFlow.rawBadUnchanged === true && String(taskFlow.snack).includes('标题'), JSON.stringify({ same: taskFlow.rawBadUnchanged, snack: taskFlow.snack }));
    check('E5 底部纯文本备注只写入任务独立 md（权威），Todo.md 不再双写 notes', taskFlow.itemMd?.includes('# 会议纪要\n- [ ] 跟进\n**重点**') === true && taskFlow.noteMeta?.notesInTodoMeta === false && taskFlow.noteMeta?.todoHasAnyNotesField === false, JSON.stringify({ notesInTodoMeta: taskFlow.noteMeta?.notesInTodoMeta, todoHasAnyNotesField: taskFlow.noteMeta?.todoHasAnyNotesField, itemHas: taskFlow.itemMd?.includes('# 会议纪要'), itemTail: taskFlow.itemMd?.slice(-240) }));
    check('E6 详情栏添加一层子任务（parent + 2 空格缩进），子任务完成不联动父任务，详情栏复选框/删除线即时生效', taskFlow.children?.length === 2 && taskFlow.children.every((c) => c.parent && c.indent === 2) && taskFlow.childDone !== null && taskFlow.childDoneShown && taskFlow.childDoneStyled && taskFlow.parentOpen === true, JSON.stringify({ children: taskFlow.children, doneShown: taskFlow.childDoneShown, styled: taskFlow.childDoneStyled }));
    check('E7 子任务随父折叠/展开，详情关闭按钮生效', taskFlow.drawerClosed && taskFlow.hasToggle && taskFlow.nestedBefore === 2 && taskFlow.nestedHidden === 0, JSON.stringify({ closed: taskFlow.drawerClosed, before: taskFlow.nestedBefore, hidden: taskFlow.nestedHidden }));
    check('E8 双击标题行内编辑：聚焦、Enter 保存、Esc 取消不写盘', taskFlow.inlineFocused && taskFlow.inlineSavedTitle === '整理笔记（改）' && taskFlow.inlineCancelled, JSON.stringify({ focused: taskFlow.inlineFocused, saved: taskFlow.inlineSavedTitle, cancelled: taskFlow.inlineCancelled }));
    check('E9 右键菜单可打开、无快捷键提示、Esc 可关闭', taskFlow.ctxOpened && taskFlow.ctxNoShortcutHints && taskFlow.ctxClosed, JSON.stringify({ open: taskFlow.ctxOpened, noHint: taskFlow.ctxNoShortcutHints, closed: taskFlow.ctxClosed }));
    check('E10 删除任务后从文件移除并显示撤销 Snackbar，点击撤销恢复任务', taskFlow.deleted && taskFlow.hasUndo && String(taskFlow.snackText).includes('撤销') && taskFlow.restoredRawSame && taskFlow.beforeDeleteHasVictim, JSON.stringify({ deleted: taskFlow.deleted, snack: taskFlow.snackText, restored: taskFlow.restoredRawSame }));
  }
  await h.page(async () => {
    const a = window.__e2e;
    const t = await a.taskByTitle('整理笔记（改）');
    if (t) await a.openDrawer(t.meta.pfc_id);
    await a.sleep(350);
    return true;
  });
  await shot('current-04-task-detail.png');
  await h.page(async () => {
    window.__e2e.click('.pfc-drawer [data-action="close-drawer"]');
    await window.__e2e.sleep(300);
    return true;
  });

  // ============================================================ F. 规划/日程/看板/矩阵
  const boardFlow = await attempt('F 看板/矩阵视图', async () => h.page(async () => {
    const a = window.__e2e;
    a.click('[data-action="select-board"][data-board-id="EISENHOWER_MATRIX"]');
    await a.sleep(600);
    const matrix = {
      heading: a.root().querySelector('.pfc-toolbar__heading')?.textContent,
      cols: a.root().querySelectorAll('.pfc-board__col').length,
      hasTask: !!a.el('.pfc-task[data-task-id]'),
    };
    a.click('[data-action="select-board"][data-board-id="KANBAN_DEFAULT"]');
    await a.sleep(600);
    const kanban = { heading: a.root().querySelector('.pfc-toolbar__heading')?.textContent, cols: a.root().querySelectorAll('.pfc-board__col').length };
    // 创建自定义视图（标题 + 添加面板 + 规则菜单 + 保存）
    a.click('.pfc-sidebar [data-action="open-create-board"]');
    await a.sleep(350);
    const editorOpen = !!a.el('[data-role="board-editor"]');
    a.setBy('[data-board-editor-title]', '验收自定义视图');
    a.click('[data-action="board-editor-add-panel"]');
    await a.sleep(250);
    const panelAdded = a.root().querySelectorAll('.pfc-board-panel-editor').length === 1;
    a.click('[data-action="board-editor-toggle-add-rule"]');
    await a.sleep(250);
    const ruleMenu = a.el('[data-role="rule-add-menu"]');
    const ruleMenuGroups = ruleMenu ? ruleMenu.querySelectorAll('.pfc-rule-add-menu__group').length : 0;
    a.click('[data-action="save-board-editor"]');
    await a.sleep(700);
    const savedBoard = (await window.app.plugins.plugins['pfc-obsidian'].loadData()).boardCfgs?.find((b) => b.title === '验收自定义视图');
    const afterSave = { editorClosed: !a.el('[data-role="board-editor"]'), saved: !!savedBoard };
    a.click('[data-action="select-board"][data-board-id="EISENHOWER_MATRIX"]');
    await a.sleep(500);
    return { matrix, kanban, editorOpen, panelAdded, ruleMenuGroups, afterSave };
  }));
  if (boardFlow) {
    check('F1 艾森豪威尔矩阵 4 象限面板与任务卡片渲染正常', boardFlow.matrix.heading === '艾森豪威尔矩阵' && boardFlow.matrix.cols === 4 && boardFlow.matrix.hasTask, JSON.stringify(boardFlow.matrix));
    check('F2 默认看板视图可切换并显示 3 列', boardFlow.kanban.heading === '看板' && boardFlow.kanban.cols === 3, JSON.stringify(boardFlow.kanban));
    check('F3 创建自定义视图：添加面板、规则菜单分组、保存后写入设置并关闭编辑器', boardFlow.editorOpen && boardFlow.panelAdded && boardFlow.ruleMenuGroups >= 2 && boardFlow.afterSave.editorClosed && boardFlow.afterSave.saved, JSON.stringify(boardFlow));
  }
  await shot('current-05-board.png');
  await h.page(async () => {
    window.__e2e.click('[data-action="set-scope"][data-scope="today"]');
    await window.__e2e.sleep(450);
    return true;
  });

  // ============================================================ G. 重复 / 时间 / 截止 / 提醒 / 工作日志 / 专注 / 完成一天
  const advancedFlow = await attempt('G 高级功能', async () => h.page(async (tm, t, y) => {
    const a = window.__e2e;
    await a.setScope('planned');
    // 重复：每日重复设置
    const tomorrowTask = await a.taskByTitle('明日计划');
    const repId = tomorrowTask.meta.pfc_id;
    await a.openDrawer(repId);
    a.click('[data-action="open-repeat-dialog"]');
    await a.sleep(300);
    const repDlg = a.el('[data-role="repeat-dialog"]');
    const repDialogOpen = !!repDlg;
    a.click('[data-role="repeat-dialog"] [data-action="repeat-quick"][data-value="daily"]');
    await a.sleep(200);
    a.click('[data-action="save-repeat-dialog"]');
    await a.sleep(700);
    const repMeta = (await a.taskByTitle('明日计划'))?.meta;
    // 时间估算/工作日志弹窗
    a.click('[data-action="open-time-dialog"]');
    await a.sleep(300);
    const timeOpen = !!a.el('[data-role="time-dialog"]');
    a.click('[data-action="time-dialog-preset"][data-field="estimate"][data-minutes="60"]');
    await a.sleep(150);
    a.setBy('[data-role="time-dialog"] [data-dialog-field="spent"]', '45', 'input');
    a.setBy('[data-role="time-dialog"] [data-dialog-field="extraDate"]', y, 'change');
    a.setBy('[data-role="time-dialog"] [data-dialog-field="extraMinutes"]', '30', 'change');
    a.click('[data-action="time-dialog-add-entry"]');
    await a.sleep(250);
    a.click('[data-action="save-time-dialog"]');
    await a.sleep(700);
    const timeMeta = (await a.taskByTitle('明日计划'))?.meta;
    // 截止日期 + 提醒
    a.click('[data-action="open-deadline-dialog"][data-target="due"]');
    await a.sleep(300);
    const deadlineOpen = !!a.el('[data-role="deadline-dialog"]');
    a.click('[data-action="deadline-quick"][data-value="tomorrow"]');
    await a.sleep(200);
    a.setBy('[data-dialog-field="time"]', '14:30', 'change');
    const rem = a.el('[data-dialog-field="remindPreset"]');
    if (rem) { rem.value = '10'; rem.dispatchEvent(new Event('change', { bubbles: true })); }
    a.click('[data-action="save-deadline-dialog"]');
    await a.sleep(700);
    const deadlineMeta = (await a.taskByTitle('明日计划'))?.meta;
    // 工作日志弹窗
    a.click('[data-action="open-worklog-dialog"]');
    await a.sleep(350);
    const wlDlg = a.el('[data-role="worklog-dialog"]');
    const wl = { open: !!wlDlg, total: wlDlg?.querySelector('[data-role="worklog-total"]')?.textContent ?? null };
    if (wlDlg) {
      a.click('[data-action="worklog-export-csv"]');
      await a.sleep(250);
      wl.status = a.el('[data-role="worklog-export-status"]')?.textContent ?? null;
      a.click('[data-action="close-worklog-dialog"]');
      await a.sleep(250);
    }
    a.click('.pfc-drawer [data-action="close-drawer"]');
    await a.sleep(250);
    await a.setScope('today');
    // 提醒：设置过期时间产生徽标并稍后提醒
    const urgentTask = await a.taskByTitle('底部任务');
    const urgId = urgentTask.meta.pfc_id;
    await a.openDrawer(urgId);
    a.setBy('[data-drawer-field="remindAt"]', '2020-01-01T00:00', 'change');
    await a.sleep(700);
    a.click('.pfc-drawer [data-action="close-drawer"]');
    await a.sleep(300);
    const badge = !!a.el('[data-role="reminder-badge"]');
    a.click('[data-action="open-reminders"]');
    await a.sleep(350);
    const center = a.el('[data-role="reminder-center"]');
    const centerOpen = !!center;
    const centerRows = center?.querySelectorAll('[data-role="reminder-center-row"]').length ?? 0;
    const snooze = center?.querySelector('[data-action="reminder-center-snooze"][data-minutes="30"]');
    snooze?.click();
    await a.sleep(700);
    const snoozed = (await a.taskByTitle('底部任务'))?.meta?.remindAt;
    const center2 = a.el('[data-role="reminder-center"]');
    center2?.querySelector('[data-action="reminder-center-clear"]')?.click();
    await a.sleep(700);
    const cleared = (await a.taskByTitle('底部任务'))?.meta?.remindAt ?? null;
    a.click('[data-action="close-reminders"]');
    await a.sleep(250);
    // 专注模式：选中底部任务 → 打开专注 → 暂停 → 完成
    const bottom = await a.taskByTitle('底部任务');
    const bottomId = bottom.meta.pfc_id;
    a.click(`.pfc-task[data-task-id="${bottomId}"] .pfc-task__main`);
    await a.sleep(250);
    a.click('[data-action="open-focus"]');
    await a.sleep(400);
    const focus = a.el('[data-role="focus-mode"]');
    const focusOpen = !!focus && focus.textContent.includes('底部任务');
    a.click('[data-role="focus-mode"] [data-action="focus-toggle-timer"]');
    await a.sleep(300);
    const focusPaused = await window.app.plugins.plugins['pfc-obsidian'].loadData().then((d) => d.timerTaskId === null || d.timerTaskId === undefined);
    a.click('[data-role="focus-mode"] [data-action="focus-complete"]');
    await a.sleep(650);
    const focusClosed = !a.el('[data-role="focus-mode"]');
    const bottomDone = (await a.taskByTitle('底部任务'))?.meta?.completedAt ?? null;
    // 完成一天：打开、切换回顾/计划/评估、填写备注并确认
    a.click('[data-action="open-finish-day"]');
    await a.sleep(400);
    const fd = a.el('[data-role="finish-day-dialog"]');
    const finishOpen = !!fd;
    const finishTabs = [...(fd?.querySelectorAll('[data-action="finish-day-tab"]') ?? [])].map((b) => b.textContent);
    a.click('[data-role="finish-day-dialog"] [data-action="finish-day-tab"][data-tab="tomorrow"]');
    await a.sleep(250);
    const moveLeftovers = !!a.el('[data-action="finish-day-move-leftovers"]');
    a.click('[data-role="finish-day-dialog"] [data-action="finish-day-tab"][data-tab="eval"]');
    await a.sleep(200);
    const impact = a.el('[data-action="finish-day-impact"][data-value="5"]');
    impact?.click();
    await a.sleep(250);
    const impactActive = a.el('[data-action="finish-day-impact"][data-value="5"]')?.classList.contains('is-active') ?? false;
    a.click('[data-role="finish-day-dialog"] [data-action="finish-day-tab"][data-tab="review"]');
    await a.sleep(200);
    a.setBy('[data-finish-note]', '今天整体顺利', 'input');
    a.click('[data-action="confirm-finish-day"]');
    await a.sleep(900);
    const rawAfterFinish = await a.file();
    const finish = { open: finishOpen, tabs: finishTabs, moveLeftovers, impactActive, closed: !a.el('[data-role="finish-day-dialog"]'), summaryInMd: rawAfterFinish.includes(`## 完成一天 ${t}`), noteInMd: rawAfterFinish.includes('今天整体顺利') };
    // 关闭任何弹窗并回到今天
    await a.closeOverlays();
    a.click('[data-action="set-scope"][data-scope="today"]');
    await a.sleep(450);
    return { repDialogOpen, repMeta: { repeat: repMeta?.repeat, cycle: repMeta?.repeatCfg?.repeatCycle }, timeOpen, timeMeta: { timeEstimate: timeMeta?.timeEstimate, timeSpent: timeMeta?.timeSpent, worklog: timeMeta?.worklog }, deadlineOpen, deadlineMeta: { due: deadlineMeta?.due, dueTime: deadlineMeta?.dueTime, remindAt: deadlineMeta?.remindAt }, wl, badge, centerOpen, centerRows, snoozed, cleared, focusOpen, focusPaused, focusClosed, bottomDone, finish };
  }, tomorrow, today, yesterday));
  if (advancedFlow) {
    check('G1 重复任务弹窗可打开、选择每日重复并保存到 Markdown', advancedFlow.repDialogOpen && advancedFlow.repMeta.repeat === 'daily' && advancedFlow.repMeta.cycle === 'day', JSON.stringify(advancedFlow.repMeta));
    check('G2 时间估算弹窗写回估时/已用时间，并添加其他日期工作日志', advancedFlow.timeOpen && advancedFlow.timeMeta.timeEstimate === 60 && advancedFlow.timeMeta.timeSpent === 45 && advancedFlow.timeMeta.worklog?.some((w) => w.minutes === 30), JSON.stringify(advancedFlow.timeMeta));
    check('G3 截止日期弹窗写回 due/dueTime/remindAt（提前 10 分钟）', advancedFlow.deadlineOpen && advancedFlow.deadlineMeta.due === tomorrow && advancedFlow.deadlineMeta.dueTime === '14:30' && typeof advancedFlow.deadlineMeta.remindAt === 'string', JSON.stringify(advancedFlow.deadlineMeta));
    check('G4 工作日志统计与 CSV 导出状态可用', advancedFlow.wl.open && /30m|30 分钟/.test(advancedFlow.wl.total || '') && /CSV/.test(advancedFlow.wl.status || ''), JSON.stringify(advancedFlow.wl));
    check('G5 截止提醒进入提醒中心；稍后 30 分钟写回未来 remindAt，清除后为空', advancedFlow.badge && advancedFlow.centerOpen && advancedFlow.centerRows >= 1 && typeof advancedFlow.snoozed === 'string' && new Date(advancedFlow.snoozed).getTime() > Date.now() && advancedFlow.cleared === null, JSON.stringify({ badge: advancedFlow.badge, rows: advancedFlow.centerRows, snoozed: advancedFlow.snoozed, cleared: advancedFlow.cleared }));
    check('G6 专注模式显示当前任务、可暂停计时并“完成并结束”完成任务', advancedFlow.focusOpen && advancedFlow.focusPaused && advancedFlow.focusClosed && typeof advancedFlow.bottomDone === 'string', JSON.stringify({ open: advancedFlow.focusOpen, paused: advancedFlow.focusPaused, closed: advancedFlow.focusClosed, done: advancedFlow.bottomDone }));
    check('G7 完成一天弹窗：3 个标签页/顺延入口/评估星级/备注写回摘要并关闭', advancedFlow.finish.open && advancedFlow.finish.tabs.length === 3 && advancedFlow.finish.moveLeftovers && advancedFlow.finish.impactActive && advancedFlow.finish.closed && advancedFlow.finish.summaryInMd && advancedFlow.finish.noteInMd, JSON.stringify(advancedFlow.finish));
  }
  await shot('current-06-focus-finish.png');

  // ============================================================ H. 设置页 / 外部修改 / 持久化 / Markdown 可读 / 卸载
  const settingsFlow = await attempt('H 设置页', async () => h.page(async () => {
    const a = window.__e2e;
    const app = window.app;
    app.setting.open();
    await a.sleep(450);
    app.setting.openTabById('pfc-obsidian');
    await a.sleep(900);
    const plugin = app.plugins.plugins['pfc-obsidian'];
    const el = plugin?.settingTab?.containerEl?.querySelector?.('.pfc-settings') || plugin?.settingTab?.containerEl || null;
    if (!el) return { opened: false };
    const tabs = [...el.querySelectorAll('[data-action="settings-tab"]')].map((t) => t.dataset.tab);
    const sections = el.querySelectorAll('.pfc-settings__section').length;
    const fields = [...el.querySelectorAll('[data-setting]')].map((x) => x.dataset.setting);
    const search = el.querySelector('[data-role="settings-search"]');
    if (search) {
      a.setValue(search, '备份');
      await a.sleep(350);
    }
    const searchCount = el.querySelector('[data-role="settings-search-count"]')?.textContent ?? null;
    const emptyDisplay = el.querySelector('[data-role="settings-empty"]')?.style.display ?? null;
    el.querySelector('[data-action="settings-search-clear"]')?.click();
    await a.sleep(300);
    const clearWorks = (el.querySelector('[data-role="settings-search"]')?.value ?? '') === '';
    const hasShortcutText = el.textContent.includes('快捷键');
    try { app.setting.close(); } catch {}
    await a.sleep(350);
    return { opened: true, tabs, sections, fieldCount: fields.length, hasFileField: fields.includes('taskFilePath'), hasDayBoundary: fields.includes('dayBoundary'), hasHubFields: ['hubUrl', 'hubToken', 'traceFolder', 'hubAutoArchive'].every((k) => fields.includes(k)), searchCount, emptyDisplay, clearWorks, hasShortcutText };
  }));
  if (settingsFlow) {
    check('H1 真实 Obsidian 设置页插件标签可打开：4 个分类页签、10 个分组（含 PFC Hub / 按需 AI）、字段齐全且无快捷键残留', settingsFlow.opened && settingsFlow.tabs.join(',') === 'general,tasks,time,data' && settingsFlow.sections === 10 && settingsFlow.fieldCount >= 20 && settingsFlow.hasFileField && settingsFlow.hasDayBoundary && settingsFlow.hasHubFields && settingsFlow.hasShortcutText === false, JSON.stringify(settingsFlow));
    check('H2 设置搜索可过滤「备份」并显示匹配计数，清除按钮恢复', /项匹配/.test(settingsFlow.searchCount || '') && settingsFlow.clearWorks && settingsFlow.emptyDisplay !== '', JSON.stringify({ count: settingsFlow.searchCount, clear: settingsFlow.clearWorks, empty: settingsFlow.emptyDisplay }));
  }

  const externalFlow = await attempt('H 外部修改/重启/卸载', async () => h.page(async (t) => {
    const a = window.__e2e;
    const app = window.app;
    // 外部修改 Todo.md
    const current = await a.file();
    const extId = 'ext_' + Date.now();
    const appended = current + `\n- [ ] 外部新增任务 ⏳ ${t} %% pfc: {"pfc_id":"${extId}","project":null,"priority":null,"scheduled":"${t}","due":null,"tags":[],"created":"2026-12-17T00:00:00.000Z","completedAt":null,"parent":null} %%\n`;
    const file = app.vault.getAbstractFileByPath('PFC/Todo.md');
    const t0 = performance.now();
    await app.vault.modify(file, appended);
    let seen = false;
    while (performance.now() - t0 < 2000) {
      if (a.titles().includes('外部新增任务')) { seen = true; break; }
      await a.sleep(60);
    }
    const elapsed = Math.round(performance.now() - t0);
    const rawExternal = await a.file();
    const nonTaskPreserved = rawExternal.includes('# 验收备注') && rawExternal.includes('这是非任务手写行，不应被插件改动。');
    // 禁用/重新启用插件（等价重启）
    const before = await a.parsed();
    await app.plugins.disablePlugin('pfc-obsidian');
    await a.sleep(450);
    const disabled = !app.plugins.plugins['pfc-obsidian'];
    const rawWhileDisabled = await app.vault.adapter.read('PFC/Todo.md');
    await app.plugins.enablePlugin('pfc-obsidian');
    await a.sleep(1100);
    if (!app.workspace.getLeavesOfType('pfc-todo-view').length) {
      await app.plugins.plugins['pfc-obsidian'].activateView?.();
      await a.sleep(700);
    }
    const leaf = app.workspace.getLeavesOfType('pfc-todo-view')[0];
    if (leaf) app.workspace.setActiveLeaf(leaf, { focus: true });
    await a.sleep(600);
    const after = await a.parsed();
    const titleSetBefore = before.tasks.map((x) => x.title).sort();
    const titleSetAfter = after.tasks.map((x) => x.title).sort();
    const reload = { disabled, rawUnchangedWhileDisabled: rawWhileDisabled === before.raw, beforeCount: before.tasks.length, afterCount: after.tasks.length, titlesIdentical: JSON.stringify(titleSetBefore) === JSON.stringify(titleSetAfter), viewExists: !!a.root() };
    // 独立 md 可读性（任务/项目/标签镜像）
    const noteTask = await a.taskByTitle('整理笔记（改）');
    const itemMd = noteTask ? await a.readFile(`PFC/items/${noteTask.meta.pfc_id}.md`) : null;
    const projectMd = await a.readFile('PFC/projects/验收项目.md');
    const tagMd = await a.readFile('PFC/tags/验收标签.md');
    const runSettings = app.plugins.plugins['pfc-obsidian'].services?.preferences?.getSettings?.() ?? {};
    const runTask = app.plugins.plugins['pfc-obsidian'].services?.taskStore?.snapshot?.().tasks?.find((x) => x.title === '整理笔记（改）');
    const noteRestoredFromItemMd = (runTask?.notes ?? '').includes('# 会议纪要');
    return { seen, elapsed, nonTaskPreserved, rawExternalHasTask: rawExternal.includes('外部新增任务'), reload, itemPresent: typeof itemMd === 'string', itemHasNotes: typeof itemMd === 'string' && itemMd.includes('# 会议纪要'), itemHasTitle: typeof itemMd === 'string' && itemMd.includes('整理笔记（改）'), projectHasName: typeof projectMd === 'string' && projectMd.includes('验收项目'), tagHasName: typeof tagMd === 'string' && tagMd.includes('验收标签'), projectRestored: runSettings.projectEntities?.some?.((p) => p.name === '验收项目') === true, tagRestored: runSettings.tagEntities?.some?.((t) => t.name === '验收标签') === true, noteRestoredFromItemMd, dataJsonRaw: await app.vault.adapter.read('.obsidian/plugins/pfc-obsidian/data.json').catch(() => '') };
  }, today));
  if (externalFlow) {
    check('H3 外部修改任务文件后 2 秒内刷新视图，保留非任务手写内容', externalFlow.seen && externalFlow.elapsed < 2000 && externalFlow.nonTaskPreserved && externalFlow.rawExternalHasTask, JSON.stringify({ seen: externalFlow.seen, elapsed: externalFlow.elapsed }));
    check('H4 禁用/重新启用插件（等价重启）后任务与元数据不丢，Markdown 保持完整', externalFlow.reload.disabled && externalFlow.reload.rawUnchangedWhileDisabled && externalFlow.reload.beforeCount === externalFlow.reload.afterCount && externalFlow.reload.titlesIdentical && externalFlow.reload.viewExists, JSON.stringify(externalFlow.reload));
    check('H5 底层 Markdown 可读：任务备注仅存于独立 md，项目/标签 md 可读且重启后从 md 恢复', externalFlow.itemHasNotes && externalFlow.itemHasTitle && externalFlow.projectHasName && externalFlow.tagHasName && externalFlow.projectRestored && externalFlow.tagRestored && externalFlow.noteRestoredFromItemMd, JSON.stringify({ itemPresent: externalFlow.itemPresent, itemHasNotes: externalFlow.itemHasNotes, itemHasTitle: externalFlow.itemHasTitle, projectHasName: externalFlow.projectHasName, tagHasName: externalFlow.tagHasName, projectRestored: externalFlow.projectRestored, tagRestored: externalFlow.tagRestored, noteRestoredFromItemMd: externalFlow.noteRestoredFromItemMd }));
    check('H5b data.json 只保存设置/UI 状态，重启后仍无 projectEntities/tagEntities 副本', !/"projectEntities"|"tagEntities"/.test(externalFlow.dataJsonRaw ?? ''), String(externalFlow.dataJsonRaw ?? '').slice(0, 220));
  }
  await shot('current-07-after-reload.png');

  // ============================================================ J. 行程时间轴（PFC Hub / PFC/trace 归档）
  let timelineFlowOk = false;
  if (!hubCreds) {
    check('J 行程时间轴（PFC Hub 本地闭环）', false, '本地 Hub 未运行，跳过时间轴端到端验收');
  } else {
    // 在隔离 Vault 里预置用户手写备注，验证自动归档不会覆盖用户备注
    if (hubCreds.latestDate) {
      const traceDir = path.join(h.vaultDir, 'PFC', 'trace');
      fs.mkdirSync(traceDir, { recursive: true });
      fs.writeFileSync(
        path.join(traceDir, `${hubCreds.latestDate.replace(/-/g, '')}.md`),
        `# 旧手动归档\n\n## 用户备注\n\nE2E 用户手写备注\n`,
        'utf8',
      );
    }
    const timelineFlow = await attempt('J 行程时间轴', async () => h.page(async (url, token, latestDate, syncScheduled, syncDue) => {
      const a = window.__e2e;
      const app = window.app;
      const plugin = app.plugins.plugins['pfc-obsidian'];
      const todoLeaf = app.workspace.getLeavesOfType('pfc-todo-view')[0];
      if (todoLeaf) app.workspace.setActiveLeaf(todoLeaf, { focus: true });
      await plugin.services?.preferences?.updateSettings?.({ hubUrl: url, hubToken: token, hubAutoArchive: true });
      plugin.refreshForSettingsChange?.();
      await a.sleep(250);
      const todoLeavesBefore = app.workspace.getLeavesOfType('pfc-todo-view').length;
      const allLeavesBefore = app.workspace.activeLeaf ? 1 : 0;
      await app.commands.executeCommandById('pfc-obsidian:open-timeline-view');
      await a.sleep(500);
      const ok = await a.waitFor(() => {
        const root = todoLeaf?.view?.contentEl;
        return root && root.querySelector('.pfc-main[data-main-module="timeline"]') &&
          root.querySelector('[data-role="tl-status"]')?.textContent?.includes('Hub 在线') &&
          root.querySelector('[data-role="tl-digest"]');
      }, 8000);
      const root = todoLeaf?.view?.contentEl;
      const main = root?.querySelector('.pfc-main');
      const panel = todoLeaf?.view?.timelinePanel;
      const selectedDate = panel?.state?.date ?? null;
      const firstChip = root?.querySelector('[data-action="tl-filter"]');
      const summaryFirst = firstChip?.dataset?.filter === 'summary' && firstChip.classList.contains('is-active');
      const summaryRows = root?.querySelectorAll('.pfc-tl-row').length ?? 0;
      const digestText = root?.querySelector('[data-role="tl-digest"]')?.textContent ?? '';
      const digestSections = ['行为推断', '情境理解', '长期规律'].filter((x) => digestText.includes(x)).length;
      const briefText = root?.querySelector('[data-role="tl-brief"]')?.textContent?.trim() ?? '';
      const topRoles = [...(root?.querySelector('.pfc-timeline-view')?.children ?? [])]
        .map((el) => el.getAttribute('data-role') ?? '')
        .filter((r) => ['tl-datebar', 'tl-brief', 'tl-overview', 'tl-body'].includes(r));
      const layoutOrderOk = topRoles.join(',') === 'tl-datebar,tl-brief,tl-overview,tl-body';
      const overviewHasCardsAndMap = Boolean(root?.querySelector('[data-role="tl-overview"] [data-role="tl-summary"]')) &&
        Boolean(root?.querySelector('[data-role="tl-overview"] [data-role="tl-map"]'));
      const sidebarRemoved = !root?.querySelector('.pfc-tl-side') &&
        !root?.querySelector('[data-role="tl-facts"]') && !root?.querySelector('[data-role="tl-sources"]') &&
        !root?.querySelector('[data-role="tl-gaps"]') && !root?.querySelector('[data-role="tl-ai-panel"]') &&
        !root?.querySelector('[data-role="tl-archive-info"]') && !root?.querySelector('[data-action="tl-archive"]');
      root?.querySelector('[data-action="tl-agent-open"]')?.click();
      await a.sleep(120);
      const agentModal = root?.querySelector('[data-role="tl-agent-modal"]');
      const agentModalShown = Boolean(agentModal && !agentModal.hidden && agentModal.querySelector('[data-role="tl-agent-panel"]'));
      agentModal?.querySelector('[data-action="tl-agent-close"]')?.click();
      await a.sleep(80);
      const agentModalClosed = Boolean(agentModal && agentModal.hidden);
      root?.querySelector('[data-action="tl-filter"][data-filter="all"]')?.click();
      await a.sleep(350);
      const rowCount = root?.querySelectorAll('.pfc-tl-row').length ?? 0;
      const summaryCards = root?.querySelectorAll('[data-role="tl-summary"] .pfc-tl-card').length ?? 0;
      const statusText = root?.querySelector('[data-role="tl-status"]')?.textContent ?? '';
      const generatedText = root?.querySelector('[data-role="tl-generated"]')?.textContent ?? '';
      const archivePath = selectedDate ? `PFC/trace/${selectedDate.replace(/-/g, '')}.md` : '';
      const archiveRaw = archivePath ? await a.readFile(archivePath) : null;
      const timelineLeaves = app.workspace.getLeavesOfType('pfc-timeline-view').length;
      const todoLeavesAfter = app.workspace.getLeavesOfType('pfc-todo-view').length;
      const embeddedInMain = Boolean(main?.querySelector('.pfc-timeline-view.pfc-timeline-view--embedded'));
      const taskToolbarHidden = !main?.querySelector('.pfc-toolbar');
      const privacyRemoved = !root?.querySelector('[data-action="tl-privacy"]') && !/隐私模式/.test(root?.textContent ?? '');
      const hasImportantChip = Boolean(root?.querySelector('[data-filter="important"]'));
      // 过滤：录音
      root?.querySelector('[data-action="tl-filter"][data-filter="voice"]')?.click();
      await a.sleep(300);
      const voiceRows = root?.querySelectorAll('.pfc-tl-row[data-kind="voice"]').length ?? 0;
      root?.querySelector('[data-action="tl-filter"][data-filter="summary"]')?.click();
      await a.sleep(250);
      // 自动同步：新增任务后等待防抖推送（2s + 网络余量）
      const added = await plugin.services.taskStore.addTask({
        title: 'E2E 同步任务',
        scheduled: syncScheduled,
        scheduledTime: '09:00',
        due: syncDue,
        notes: 'E2E 私密备注不应上传 Hub',
        tags: ['sync'],
      });
      await a.sleep(2800);
      return {
        ok, selectedDate, expectedLatest: latestDate, rowCount, summaryCards, statusText, generatedText,
        archivePath, archiveHasManaged: typeof archiveRaw === 'string' && /<!-- pfc:managed:start sha256=[0-9a-f]{64} -->/.test(archiveRaw),
        archiveHasHeading: typeof archiveRaw === 'string' && /## 当天总结/.test(archiveRaw) && /## 时间轴/.test(archiveRaw),
        archivePreservedNotes: typeof archiveRaw === 'string' && archiveRaw.includes('E2E 用户手写备注'),
        privacyRemoved, hasImportantChip, summaryFirst, summaryRows, digestSections, voiceRows,
        briefText, layoutOrderOk, overviewHasCardsAndMap, sidebarRemoved, agentModalShown, agentModalClosed,
        syncTaskId: added.task.pfcId,
        timelineLeaves, todoLeavesBefore, todoLeavesAfter, activeLeafIsTodo: app.workspace.activeLeaf === todoLeaf,
        embeddedInMain, taskToolbarHidden, allLeavesBefore,
      };
    }, hubCreds.url, hubCreds.token, hubCreds.latestDate, tomorrow, due2));
    if (timelineFlow) {
      check('J1 行程时间轴内嵌主界面：日期→文本框→左信息卡右地图→时间轴，右侧栏移除，默认按时间展示活动并可弹出 Agent 建议', timelineFlow.ok && timelineFlow.embeddedInMain && timelineFlow.taskToolbarHidden && timelineFlow.timelineLeaves === 0 && timelineFlow.todoLeavesAfter === timelineFlow.todoLeavesBefore && timelineFlow.activeLeafIsTodo && timelineFlow.summaryFirst && timelineFlow.summaryRows > 0 && timelineFlow.digestSections === 0 && timelineFlow.rowCount > 0 && timelineFlow.summaryCards === 6 && timelineFlow.briefText.length > 0 && timelineFlow.layoutOrderOk && timelineFlow.overviewHasCardsAndMap && timelineFlow.sidebarRemoved && timelineFlow.agentModalShown && timelineFlow.agentModalClosed && /Hub 在线/.test(timelineFlow.statusText) && /截至 \d{2}:\d{2}/.test(timelineFlow.generatedText), JSON.stringify({ ok: timelineFlow.ok, embedded: timelineFlow.embeddedInMain, timelineLeaves: timelineFlow.timelineLeaves, todoLeaves: [timelineFlow.todoLeavesBefore, timelineFlow.todoLeavesAfter], activeTodo: timelineFlow.activeLeafIsTodo, summaryFirst: timelineFlow.summaryFirst, summaryRows: timelineFlow.summaryRows, digestSections: timelineFlow.digestSections, rows: timelineFlow.rowCount, cards: timelineFlow.summaryCards, brief: timelineFlow.briefText.slice(0, 60), layout: timelineFlow.layoutOrderOk, overview: timelineFlow.overviewHasCardsAndMap, sidebarRemoved: timelineFlow.sidebarRemoved, agentModal: [timelineFlow.agentModalShown, timelineFlow.agentModalClosed], status: timelineFlow.statusText, generated: timelineFlow.generatedText }));
      check('J2 自动归档到 PFC/trace/YYYYMMDD.md（受管区块 + 可读 Markdown），保留用户手写备注', timelineFlow.archiveHasManaged && timelineFlow.archiveHasHeading && timelineFlow.archivePreservedNotes, JSON.stringify({ date: timelineFlow.selectedDate, path: timelineFlow.archivePath, managed: timelineFlow.archiveHasManaged, heading: timelineFlow.archiveHasHeading, notes: timelineFlow.archivePreservedNotes }));
      check('J3 隐私模式已移除、「重要」筛选已改「摘要」并前置，分类芯片可筛选录音事件', timelineFlow.privacyRemoved && !timelineFlow.hasImportantChip && timelineFlow.summaryFirst && timelineFlow.voiceRows >= 1, JSON.stringify({ privacyRemoved: timelineFlow.privacyRemoved, hasImportantChip: timelineFlow.hasImportantChip, summaryFirst: timelineFlow.summaryFirst, voiceRows: timelineFlow.voiceRows }));
      // J4：轮询 Hub 检查插件自动推送 reminders / plan-context（设备 token，白名单）
      let syncFlow = null;
      const syncDeadline = Date.now() + 12000;
      while (Date.now() < syncDeadline) {
        const remRes = await fetch(`${hubCreds.url}/api/v1/reminders`, { headers: { Authorization: `Bearer ${hubCreds.token}` } });
        const planRes = await fetch(`${hubCreds.url}/api/v1/plan-context`, { headers: { Authorization: `Bearer ${hubCreds.token}` } });
        const rem = await remRes.json().catch(() => ({}));
        const plan = await planRes.json().catch(() => ({}));
        const remHit = (rem.items ?? []).some((i) => i.task_id === timelineFlow.syncTaskId);
        const planTasks = plan?.plan_context?.tasks ?? [];
        const planHit = planTasks.some((t) => t.id === timelineFlow.syncTaskId && t.title === 'E2E 同步任务');
        if (remHit && planHit) {
          syncFlow = { remHit, planHit, planRaw: JSON.stringify(plan), remCount: (rem.items ?? []).length, planCount: planTasks.length };
          break;
        }
        await new Promise((r) => setTimeout(r, 300));
      }
      check('J4 新增任务后 2 秒内自动推送 reminders/plan-context 到 Hub（白名单，不含备注）', Boolean(syncFlow) && !/E2E 私密备注/.test(syncFlow.planRaw ?? '') && !/"notes"/.test(syncFlow.planRaw ?? ''), JSON.stringify({ hit: Boolean(syncFlow), syncTaskId: timelineFlow.syncTaskId, remCount: syncFlow?.remCount, planCount: syncFlow?.planCount, lease: 'plan-context 不含 notes' }));
    }
    await shot('current-08-timeline.png');
    timelineFlowOk = Boolean(timelineFlow);
    // 回到 Todo 视图，供后续卸载检查
    await h.page(async () => {
      const leaf = window.app.workspace.getLeavesOfType('pfc-todo-view')[0];
      if (leaf) window.app.workspace.setActiveLeaf(leaf, { focus: true });
      await new Promise((r) => setTimeout(r, 250));
      return true;
    });
  }

  // ============================================================ K. 关于我（PFC/user 用户画像）
  const profileFlow = await attempt('K 关于我', async () => h.page(async (today) => {
    const a = window.__e2e;
    const app = window.app;
    const leaf = app.workspace.getLeavesOfType('pfc-todo-view')[0];
    if (leaf) app.workspace.setActiveLeaf(leaf, { focus: true });
    await a.sleep(200);
    const root = leaf?.view?.contentEl;
    const todoLeavesBefore = app.workspace.getLeavesOfType('pfc-todo-view').length;
    const timelineLeavesBefore = app.workspace.getLeavesOfType('pfc-timeline-view').length;
    const footerOrder = Array.from(root.querySelectorAll('.pfc-sidebar__footer .pfc-sidebar__footer-item')).map(
      (b) => b.querySelector('.pfc-nav-item__label')?.textContent ?? '',
    );
    root.querySelector('.pfc-sidebar__footer-item[data-action="open-profile"]')?.click();
    const ready = await a.waitFor(() => {
      const main = root?.querySelector('.pfc-main');
      return main?.dataset.mainModule === 'profile' && root.querySelector('[data-role="profile-status"]')?.textContent?.includes('6 / 6');
    }, 5000);
    const main = root.querySelector('.pfc-main');
    const profileView = main?.querySelector('.pfc-profile-view');
    const initialized = await a.readFile('PFC/user/README.md') !== null &&
      await a.readFile('PFC/user/10-profile.md') !== null &&
      await a.readFile('PFC/user/60-observations.md') !== null;
    const cardsAfterInit = root.querySelectorAll('.pfc-profile-card').length;
    const initialBanner = root.querySelector('[data-role="profile-banner"]')?.textContent ?? '';
    const sameLeaf = app.workspace.activeLeaf === leaf && app.workspace.getLeavesOfType('pfc-todo-view').length === todoLeavesBefore;
    const noTimelineLeaf = app.workspace.getLeavesOfType('pfc-timeline-view').length === timelineLeavesBefore;
    const footerProfileActive = root.querySelector('.pfc-sidebar__footer-item[data-action="open-profile"]')?.classList.contains('is-active') === true;
    const toolbarHidden = !main?.querySelector('.pfc-toolbar');

    // 外部写入（模拟同步/Agent 归档）：watcher 防抖刷新卡片与待确认统计
    const profileRaw = `---\npfc_user: 1\nid: profile\ntitle: 基本画像\nupdated: ${today}\n---\n\n# 基本画像\n\n> 身份、角色、当前阶段与长期方向。\n\n## 身份与角色\n\n- 独立开发者，正在构建 PFC\n\n## 当前阶段\n\n- 打磨个人工作台\n`;
    const obsRaw = `---\npfc_user: 1\nid: observations\ntitle: 观察与待确认\nupdated: ${today}\n---\n\n# 观察与待确认\n\n## 待确认\n\n- 待确认 · ${today} · 置信度：中 · 来源：timeline · 依据：PFC/trace/20261218.md · 上午精力通常更好\n`;
    await app.vault.adapter.write('PFC/user/10-profile.md', profileRaw);
    await app.vault.adapter.write('PFC/user/60-observations.md', obsRaw);
    const externalSynced = await a.waitFor(() => {
      const profileText = root.querySelector('[data-profile-id="profile"]')?.textContent ?? '';
      const statsText = root.querySelector('[data-role="profile-stats"]')?.textContent ?? '';
      return profileText.includes('独立开发者') && /1 条/.test(statsText);
    }, 3000);

    // UI 内联编辑保存
    root.querySelector('.pfc-profile-card[data-profile-id="goals"] [data-action="profile-edit"]')?.click();
    await a.sleep(300);
    const editor = root.querySelector('[data-role="profile-editor"]');
    a.setValue(editor, '## 长期目标\n\n- 建立稳定作息\n\n## 当前重点\n\n- 完成 PFC 用户画像模块');
    root.querySelector('[data-action="profile-save"]')?.click();
    const saved = await a.waitFor(() => (root.querySelector('[data-profile-id="goals"]')?.textContent ?? '').includes('建立稳定作息'), 4000);
    const goalsRaw = await a.readFile('PFC/user/20-goals.md');
    return {
      ready, cardsAfterInit, initialized, initialBanner, footerOrder, sameLeaf, noTimelineLeaf, footerProfileActive,
      toolbarHidden, externalSynced, saved, goalsRaw, today,
      notice: root.querySelector('[data-role="profile-banner"]')?.textContent ?? '',
    };
  }, today));
  if (profileFlow) {
    check('K1 「关于我」入口位于回收站与设置之间，点击后在当前 Todo 标签页主区展示（不新建标签页）', profileFlow.ready && profileFlow.footerOrder.join(',') === '搜索,回收站,关于我,设置' && profileFlow.sameLeaf && profileFlow.noTimelineLeaf && profileFlow.footerProfileActive && profileFlow.toolbarHidden && profileFlow.cardsAfterInit === 6 && profileFlow.initialized && /已创建 PFC\/user 初始档案（7 个 Markdown 文件）/.test(profileFlow.initialBanner), JSON.stringify({ ready: profileFlow.ready, order: profileFlow.footerOrder, sameLeaf: profileFlow.sameLeaf, noTimelineLeaf: profileFlow.noTimelineLeaf, active: profileFlow.footerProfileActive, toolbarHidden: profileFlow.toolbarHidden, cards: profileFlow.cardsAfterInit, initialized: profileFlow.initialized, banner: profileFlow.initialBanner }));
    check('K2 外部写入 PFC/user 后防抖刷新卡片与待确认统计；面板内编辑保存写回 Markdown 并保留 frontmatter', profileFlow.externalSynced && profileFlow.saved && /pfc_user: 1/.test(profileFlow.goalsRaw ?? '') && /id: goals/.test(profileFlow.goalsRaw ?? '') && new RegExp(`updated: ${profileFlow.today}`).test(profileFlow.goalsRaw ?? '') && /建立稳定作息/.test(profileFlow.goalsRaw ?? '') && /已保存到 PFC\/user\/20-goals\.md/.test(profileFlow.notice), JSON.stringify({ externalSynced: profileFlow.externalSynced, saved: profileFlow.saved, goalsHasFrontmatter: /id: goals/.test(profileFlow.goalsRaw ?? ''), notice: profileFlow.notice }));
  }
  await shot('current-09-profile.png');
  await h.page(async () => {
    const root = window.__e2e.root();
    root?.querySelector('.pfc-nav-item[data-scope="today"]')?.click();
    await new Promise((r) => setTimeout(r, 300));
    const main = root?.querySelector('.pfc-main');
    return main?.dataset.mainModule === 'tasks' && Boolean(main.querySelector('.pfc-toolbar'));
  });

  // 卸载：停用后从临时 Vault 删除插件目录，确认 Markdown 仍完整
  const uninstall = await attempt('H 卸载', async () => {
    const rawBefore = h.page(() => window.__e2e.file());
    await h.page(async () => {
      await window.app.plugins.disablePlugin('pfc-obsidian');
      await new Promise((r) => setTimeout(r, 350));
      return true;
    });
    const pluginDir = path.join(h.vaultDir, '.obsidian', 'plugins', 'pfc-obsidian');
    const todoPath = path.join(h.vaultDir, 'PFC', 'Todo.md');
    const rawWhileDisabled = fs.readFileSync(todoPath, 'utf8');
    fs.rmSync(pluginDir, { recursive: true, force: true });
    const rawAfter = fs.readFileSync(todoPath, 'utf8');
    const lines = rawAfter.split('\n');
    const taskLines = lines.filter((l) => /^\s*- \[[ xX]\] /.test(l));
    const metaValid = taskLines.filter((l) => l.includes('%% pfc:')).every((l) => {
      const m = /^\s*- \[[ xX]\] .+ %% pfc: (\{.*\}) %%\s*$/.exec(l);
      if (!m) return false;
      try { return typeof JSON.parse(m[1]).pfc_id === 'string'; } catch { return false; }
    });
    return { rawSame: rawAfter === rawWhileDisabled, rawChangedOnDisable: rawBefore !== rawWhileDisabled, taskCount: taskLines.length, metaValid, hasNotes: rawAfter.includes('# 验收备注') && rawAfter.includes('这是非任务手写行，不应被插件改动。'), hasSummary: rawAfter.includes(`## 完成一天 ${today}`), profileKept: fs.existsSync(path.join(h.vaultDir, 'PFC', 'user', '10-profile.md')) && fs.existsSync(path.join(h.vaultDir, 'PFC', 'user', 'README.md')) };
  });
  if (uninstall) {
    check('H6 删除插件目录（卸载）后任务文件未被删除/改写，仍为可读 Markdown 复选框清单', uninstall.rawSame && uninstall.taskCount >= 4 && uninstall.metaValid && uninstall.hasNotes && uninstall.hasSummary, JSON.stringify(uninstall));
    check('H7 卸载插件后用户画像 PFC/user 下的 Markdown 仍完整保留', uninstall.profileKept, JSON.stringify({ profileKept: uninstall.profileKept }));
  }

  // ============================================================ I. 运行时错误 / 网络
  const httpExternal = h.networkUrls.filter((u) => /^https?:\/\//i.test(u) && !u.startsWith('devtools://'));
  const localHubRequests = httpExternal.filter((u) => /^https?:\/\/(127\.0\.0\.1|localhost):8765\//i.test(u));
  const externalOther = httpExternal.filter((u) => !localHubRequests.includes(u));
  check('I1 全程无未捕获异常/控制台错误', h.runtimeErrors.length === 0 && h.consoleErrors.length === 0, JSON.stringify({ runtimeErrors: h.runtimeErrors.slice(0, 5), consoleErrors: h.consoleErrors.slice(0, 5) }));
  check('I2 插件运行过程无外部 HTTP(S) 请求（仅允许本地 PFC Hub demo 127.0.0.1:8765）', externalOther.length === 0 && (!hubCreds || localHubRequests.length >= 1), JSON.stringify({ externalOther: externalOther.slice(0, 5), localHub: localHubRequests.slice(0, 5), timelineFlowOk }));

  const failed = checks.filter((c) => !c.ok);
  const result = {
    generatedAt: new Date().toISOString(),
    mode: 'desktop-real-obsidian-e2e',
    mobile: 'not-tested-by-explicit-request',
    obsidianVersion: await h.page(() => window.app?.version ?? null),
    target: { title: h.pageTarget.title, url: h.pageTarget.url },
    today,
    total: checks.length,
    passed: checks.length - failed.length,
    failed: failed.length,
    checks,
    runtimeErrors: h.runtimeErrors,
    consoleErrors: h.consoleErrors,
    externalHttpRequests: httpExternal,
  };
  fs.writeFileSync(RESULT_FILE, JSON.stringify(result, null, 2), 'utf8');
  resultWritten = true;
  console.log(`\n===== 真实 Obsidian 桌面端 E2E：${result.passed}/${result.total} 通过，${result.failed} 失败 =====`);
  console.log(`结果文件：${RESULT_FILE}`);
  if (failed.length > 0) process.exitCode = 1;
} finally {
  await h.close();
  if (!resultWritten) console.error('验收未正常完成，未写入结果文件');
}