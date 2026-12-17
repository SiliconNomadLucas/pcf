// 隔离真实 Obsidian 端到端验收基础设施：
// - 在临时目录创建全新 Vault（含 dist 三产物与启用配置）
// - 启动独立 user-data-dir 的 Obsidian（不接触用户真实知识库/配置）
// - 通过 CDP 执行页面脚本、截图、收集运行时错误与网络请求
// - 结束时强制关闭隔离进程并清理临时目录（设置 E2E_KEEP=1 可保留现场）
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function launchObsidian({ projectRoot, port = 9345 }) {
  const exe = process.env.OBSIDIAN_EXE || 'D:\\Obsidian\\Obsidian.exe';
  if (!fs.existsSync(exe)) throw new Error(`未找到 Obsidian 可执行文件：${exe}（可用 OBSIDIAN_EXE 指定）`);
  for (const name of ['main.js', 'manifest.json', 'styles.css']) {
    const p = path.join(projectRoot, 'dist', name);
    if (!fs.existsSync(p)) throw new Error(`缺少构建产物 dist/${name}，请先运行 npm run build`);
  }

  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'pfc-e2e-'));
  const vaultDir = path.join(tmpBase, 'vault');
  const userDataDir = path.join(tmpBase, 'userdata');
  const pluginDir = path.join(vaultDir, '.obsidian', 'plugins', 'pfc-obsidian');
  fs.mkdirSync(pluginDir, { recursive: true });
  fs.mkdirSync(userDataDir, { recursive: true });
  fs.mkdirSync(path.join(vaultDir, 'PFC'), { recursive: true });
  for (const name of ['main.js', 'manifest.json', 'styles.css']) {
    fs.copyFileSync(path.join(projectRoot, 'dist', name), path.join(pluginDir, name));
  }
  fs.writeFileSync(path.join(vaultDir, '.obsidian', 'community-plugins.json'), JSON.stringify(['pfc-obsidian']));
  fs.writeFileSync(path.join(vaultDir, '.obsidian', 'app.json'), JSON.stringify({ alwaysUpdateLinks: true }));
  fs.writeFileSync(path.join(vaultDir, 'PFC', 'Todo.md'), '# 验收备注\n\n这是非任务手写行，不应被插件改动。\n');
  fs.writeFileSync(
    path.join(userDataDir, 'obsidian.json'),
    JSON.stringify({ vaults: { a1b2c3d4e5f60718: { path: vaultDir, ts: Date.now(), open: true } } }),
  );

  const child = spawn(
    exe,
    [`--user-data-dir=${userDataDir}`, `--remote-debugging-port=${port}`, vaultDir],
    { stdio: 'ignore', windowsHide: false },
  );
  child.on('error', () => {});

  const endpoint = `http://127.0.0.1:${port}/json/list`;
  let pageTarget = null;
  const launchDeadline = Date.now() + 45000;
  while (Date.now() < launchDeadline) {
    try {
      const list = await (await fetch(endpoint)).json();
      pageTarget = list.find((t) => t.type === 'page' && t.url.includes('index.html'))
        || list.find((t) => t.type === 'page' && t.url === 'about:blank')
        || null;
      if (pageTarget) break;
    } catch {
      // Obsidian still starting
    }
    await sleep(300);
  }
  if (!pageTarget) {
    try { execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch {}
    throw new Error('隔离 Obsidian 启动超时（CDP 未就绪）');
  }

  const ws = new WebSocket(pageTarget.webSocketDebuggerUrl);
  let seq = 0;
  const pending = new Map();
  const runtimeErrors = [];
  const consoleErrors = [];
  const networkUrls = [];
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      pending.get(msg.id)(msg);
      pending.delete(msg.id);
      return;
    }
    if (msg.method === 'Runtime.exceptionThrown') {
      runtimeErrors.push(msg.params.exceptionDetails?.exception?.description || msg.params.exceptionDetails?.text);
    } else if (msg.method === 'Runtime.consoleAPICalled' && ['error', 'assert'].includes(msg.params.type)) {
      const text = msg.params.args?.map((a) => a.value ?? a.description).join(' ').slice(0, 300);
      if (text) consoleErrors.push(text);
    } else if (msg.method === 'Log.entryAdded' && msg.params.entry?.level === 'error') {
      consoleErrors.push(String(msg.params.entry.text).slice(0, 300));
    } else if (msg.method === 'Network.requestWillBeSent') {
      networkUrls.push(msg.params.request.url);
    }
  };
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = reject;
  });
  const send = (method, params = {}) =>
    new Promise((resolve) => {
      const id = ++seq;
      pending.set(id, resolve);
      ws.send(JSON.stringify({ id, method, params }));
    });
  await send('Runtime.enable');
  await send('Log.enable');
  await send('Network.enable');
  await send('Page.enable');
  await send('Page.bringToFront');

  async function page(fn, ...args) {
    const expression = `(${fn.toString()})(${args.map((a) => JSON.stringify(a)).join(',')})`;
    const res = await send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
      userGesture: true,
    });
    if (res.result?.exceptionDetails) {
      const d = res.result.exceptionDetails;
      throw new Error(`页面执行异常: ${d.exception?.description || d.text}`);
    }
    return res.result?.result?.value;
  }

  async function screenshot(file) {
    const res = await send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(file, Buffer.from(res.result.data, 'base64'));
    return file;
  }

  async function close({ cleanup = true } = {}) {
    try { ws.close(); } catch {}
    try { execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch {}
    await sleep(800);
    if (cleanup && process.env.E2E_KEEP !== '1') {
      try { fs.rmSync(tmpBase, { recursive: true, force: true }); } catch {}
    }
  }

  return {
    tmpBase,
    vaultDir,
    userDataDir,
    pageTarget,
    page,
    screenshot,
    close,
    runtimeErrors,
    consoleErrors,
    networkUrls,
  };
}

export async function preparePlugin(page, { wait = 800 } = {}) {
  const sleepInPage = (ms) => new Promise((r) => setTimeout(r, ms));
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const ready = await page(() => Boolean(window.app?.workspace && window.app?.plugins));
    if (ready) break;
    await page((ms) => new Promise((r) => setTimeout(r, ms)), 300);
  }
  // 等待并关闭信任提示（中英文界面均兼容）；新 Vault 首次打开会延迟弹出
  await page(async () => {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const findBtn = () => Array.from(document.querySelectorAll('button')).find((b) =>
      /信任仓库|信任此仓库|Trust author|Trust the author/i.test(b.textContent || ''),
    );
    const deadline = Date.now() + 8000;
    while (Date.now() < deadline) {
      const btn = findBtn();
      if (btn) {
        btn.click();
        await sleep(700);
        return true;
      }
      await sleep(200);
    }
    return false;
  });
  await page(async () => {
    const app = window.app;
    try { await app.plugins.loadManifests(); } catch {}
    try {
      if (!app.plugins.plugins['pfc-obsidian']) await app.plugins.enablePluginAndSave('pfc-obsidian');
    } catch {
      if (!app.plugins.plugins['pfc-obsidian']) await app.plugins.enablePlugin('pfc-obsidian');
    }
    await new Promise((r) => setTimeout(r, 900));
    if (!app.workspace.getLeavesOfType('pfc-todo-view').length) {
      const plugin = app.plugins.plugins['pfc-obsidian'];
      if (typeof plugin?.activateView === 'function') await plugin.activateView();
      else await app.commands.executeCommandById('pfc-obsidian:open-todo-view');
      await new Promise((r) => setTimeout(r, 700));
    }
    const leaf = app.workspace.getLeavesOfType('pfc-todo-view')[0];
    if (leaf) app.workspace.setActiveLeaf(leaf, { focus: true });
    try { app.workspace.leftSplit?.collapse?.(); } catch {}
    await new Promise((r) => setTimeout(r, 500));
  });
  await page((ms) => new Promise((r) => setTimeout(r, ms)), wait);
}