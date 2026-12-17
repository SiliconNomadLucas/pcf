// jsdom + 假 Obsidian 环境：通过真实入口 src/main.ts 装配插件与视图，驱动 UI 集成测试。
import { JSDOM } from 'jsdom';
import Module from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadTsModule } from './load-ts.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

export function createMockObsidian(doc) {
  class Plugin {
    constructor(app, manifest) {
      this.app = app;
      this.manifest = manifest;
      this._views = new Map();
      this._commands = [];
      this._ribbons = [];
      this._settingTabs = [];
      this._registeredEvents = [];
    }
    async loadData() {
      return this.app._pluginData;
    }
    async saveData(data) {
      this.app._pluginData = JSON.parse(JSON.stringify(data));
      this.app._saveCount += 1;
    }
    registerView(type, factory) {
      this._views.set(type, factory);
      return this;
    }
    addRibbonIcon(icon, title, callback) {
      this._ribbons.push({ icon, title, callback });
      return doc.createElement('div');
    }
    addCommand(command) {
      this._commands.push(command);
      return command;
    }
    removeCommand(commandId) {
      this._commands = this._commands.filter((c) => c.id !== commandId);
    }
    addSettingTab(tab) {
      this._settingTabs.push(tab);
    }
    registerEvent(ref) {
      this._registeredEvents.push(ref);
    }
    registerDomEvent() {}
    registerInterval() {}
    addStatusBarItem() {
      return doc.createElement('div');
    }
  }

  class ItemView {
    constructor(leaf) {
      this.leaf = leaf;
      this.containerEl = doc.createElement('div');
      this.contentEl = doc.createElement('div');
      this.containerEl.appendChild(this.contentEl);
      doc.body.appendChild(this.containerEl);
      leaf.view = this;
    }
  }

  class Component {}
  class PluginSettingTab {
    constructor(app, plugin) {
      this.app = app;
      this.plugin = plugin;
      this.containerEl = doc.createElement('div');
      doc.body.appendChild(this.containerEl);
    }
    display() {}
    hide() {
      this.containerEl.remove();
    }
  }

  function setIcon(parent, iconId) {
    if (!parent) return;
    const icon = doc.createElement('span');
    icon.className = 'svg-icon';
    icon.dataset.icon = iconId;
    icon.setAttribute('aria-hidden', 'true');
    parent.appendChild(icon);
  }

  return { Plugin, ItemView, Component, PluginSettingTab, setIcon };
}

export function createApp(initialFiles = {}, pluginData = null) {
  const files = new Map(Object.entries(initialFiles));
  const dirs = new Set(['PFC']);
  const saveLog = [];
  const state = { failNextWrite: false };
  const adapter = {
    async exists(p) {
      return files.has(p) || dirs.has(p);
    },
    async read(p) {
      if (!files.has(p)) {
        const err = new Error('ENOENT');
        err.code = 'ENOENT';
        throw err;
      }
      return files.get(p);
    },
    async write(p, data) {
      if (state.failNextWrite) {
        state.failNextWrite = false;
        throw new Error('disk full');
      }
      files.set(p, data);
    },
    async mkdir(p) {
      dirs.add(p);
    },
    async writeBinary(p, data) {
      files.set(p, data);
    },
    async readBinary(p) {
      const data = files.get(p);
      if (data === undefined) throw new Error('ENOENT');
      return data;
    },
    async remove(p) {
      files.delete(p);
    },
    async list(p) {
      const prefix = `${String(p).replace(/\/+$/, '')}/`;
      const listed = [];
      for (const key of files.keys()) {
        if (key.startsWith(prefix) && !key.slice(prefix.length).includes('/')) listed.push(key);
      }
      return { files: listed, folders: [] };
    },
    getResourcePath(p) {
      return `app://local/${encodeURIComponent(p)}`;
    },
  };
  const listeners = new Map();
  const vault = {
    adapter,
    on(event, callback) {
      const ref = { event, callback };
      const list = listeners.get(event) ?? [];
      list.push(ref);
      listeners.set(event, list);
      return ref;
    },
    offref(ref) {
      const list = listeners.get(ref?.event) ?? [];
      listeners.set(
        ref?.event,
        list.filter((item) => item !== ref),
      );
    },
    getAbstractFileByPath(p) {
      if (files.has(p) || dirs.has(p)) return { path: p };
      return null;
    },
    getResourcePath(file) {
      return `app://local/${encodeURIComponent(file?.path ?? '')}`;
    },
  };
  const leaves = [];
  const workspace = {
    activeLeaf: null,
    getLeavesOfType(type) {
      return leaves.filter((l) => l.viewState?.type === type);
    },
    getLeaf(newLeaf) {
      if (newLeaf === false && workspace.activeLeaf) return workspace.activeLeaf;
      const leaf = {
        viewState: null,
        view: null,
        openedFile: null,
        async setViewState(state) {
          this.viewState = state;
          workspace.activeLeaf = this;
        },
        async openFile(file) {
          this.openedFile = file?.path ?? null;
        },
      };
      leaves.push(leaf);
      workspace.activeLeaf = leaf;
      return leaf;
    },
    revealLeaf() {},
    detachLeavesOfType(type) {
      for (let i = leaves.length - 1; i >= 0; i -= 1) {
        if (leaves[i].viewState?.type === type) leaves.splice(i, 1);
      }
    },
  };
  const app = {
    vault,
    workspace,
    _emitVault(event, ...args) {
      for (const ref of listeners.get(event) ?? []) ref.callback(...args);
    },
    _pluginData: pluginData,
    _saveCount: 0,
    _saveLog: saveLog,
    _state: state,
    _files: files,
    _dirs: dirs,
    _leaves: leaves,
  };
  return app;
}

export async function flush(times = 2) {
  for (let i = 0; i < times; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

/**
 * 启动 jsdom + 加载真实插件入口并打开 Todo 视图。
 * @param {{ files?: Record<string,string>, pluginData?: unknown }} options
 */
export async function openPlugin(options = {}) {
  const dom = new JSDOM('<!doctype html><html><body></body></html>', {
    url: 'http://localhost/',
    pretendToBeVisual: true,
  });
  const win = dom.window;
  const doc = win.document;
  const rawPluginData = options.pluginData;
  // 默认夹具视作已完成“三类默认标签”首次初始化，聚焦其余功能；
  // 需要验证首次初始化的用例显式传 defaultTagsSeeded: false。
  const isPlainObject =
    rawPluginData !== null && typeof rawPluginData === 'object' && !Array.isArray(rawPluginData);
  const pluginData =
    rawPluginData === undefined || rawPluginData === null
      ? { defaultTagsSeeded: true }
      : isPlainObject && rawPluginData.defaultTagsSeeded === undefined
        ? { ...rawPluginData, defaultTagsSeeded: true }
        : rawPluginData;
  const app = createApp(options.files ?? {}, pluginData);
  const obsidian = createMockObsidian(doc);

  const originalLoad = Module._load;
  Module._load = function patchedLoad(request, parent, isMain) {
    if (request === 'obsidian') return obsidian;
    return originalLoad.call(this, request, parent, isMain);
  };
  let PluginClass;
  try {
    const mod = loadTsModule('src/main.ts');
    PluginClass = mod.default ?? mod;
  } finally {
    Module._load = originalLoad;
  }

  const plugin = new PluginClass(app, {
    id: 'pfc-obsidian',
    version: '0.1.0',
    minAppVersion: '1.5.0',
  });
  await plugin.onload();
  // 测试辅助：运行时权威设置（项目/标签实体在 schema v2 不持久化到 data.json，由 Markdown 承载）
  app._settings = () => plugin.services.preferences.getSettings();
  app._filesObject = () => Object.fromEntries(app._files);

  // 通过命令打开视图，然后用注册的工厂创建视图实例
  const openCommand = plugin._commands.find((c) => c.id === 'open-todo-view');
  openCommand.callback();
  await flush();
  const leaf = app._leaves[0];
  if (!leaf) throw new Error('activateView 未创建 leaf');
  const factory = plugin._views.get('pfc-todo-view');
  const view = factory(leaf);
  await view.onOpen();
  await flush();
  app.workspace.activeLeaf = leaf;

  const cleanup = async () => {
    await view.onClose();
    await plugin.onunload();
    dom.window.close();
  };

  return { dom, win, doc, app, plugin, leaf, view, cleanup, root: doc.querySelector('.pfc-app') };
}

export function click(el, win) {
  if (!el) throw new Error('click 目标不存在');
  el.dispatchEvent(new win.MouseEvent('click', { bubbles: true, cancelable: true }));
}

export function dblclick(el, win) {
  if (!el) throw new Error('dblclick 目标不存在');
  el.dispatchEvent(new win.MouseEvent('dblclick', { bubbles: true, cancelable: true }));
}

export function mousedown(el, win) {
  el.dispatchEvent(new win.MouseEvent('mousedown', { bubbles: true, cancelable: true }));
}

export function pressKey(el, win, key, init = {}) {
  el.dispatchEvent(new win.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }));
}

export function setInputValue(input, value, win, eventName = 'input') {
  input.value = value;
  input.dispatchEvent(new win.Event(eventName, { bubbles: true }));
}

export function inputText(root, selector, value, win) {
  const input = root.querySelector(selector);
  if (!input) throw new Error(`找不到输入框 ${selector}`);
  input.focus();
  setInputValue(input, value, win, 'input');
  return input;
}

export function localTodayWithBoundary(boundary = '04:00', now = new Date()) {
  const [h, m] = boundary.split(':').map(Number);
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (now.getHours() * 60 + now.getMinutes() < h * 60 + m) d.setDate(d.getDate() - 1);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function shiftDate(dateStr, days) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCDate(dt.getUTCDate() + days);
  const pad = (n) => String(n).padStart(2, '0');
  return `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`;
}

export { root };
