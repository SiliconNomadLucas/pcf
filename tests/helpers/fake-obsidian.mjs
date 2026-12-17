// 测试用最小 Obsidian API 假实现（不依赖真实 Obsidian，不联网）。
// 只覆盖 V010-02 骨架用到的 API：Plugin / ItemView / WorkspaceLeaf / Workspace。

export class FakeEl {
  constructor(tag = 'div') {
    this.tagName = tag;
    this.children = [];
    this.classes = new Set();
    this.attrs = {};
    this.textContent = '';
  }

  empty() {
    this.children = [];
    this.textContent = '';
  }

  createDiv(arg) {
    const el = new FakeEl('div');
    if (typeof arg === 'string') {
      for (const c of arg.split(/\s+/).filter(Boolean)) el.classes.add(c);
    } else if (arg && typeof arg === 'object') {
      if (typeof arg.cls === 'string') {
        for (const c of arg.cls.split(/\s+/).filter(Boolean)) el.classes.add(c);
      }
      if (typeof arg.text === 'string') el.textContent = arg.text;
    }
    this.children.push(el);
    return el;
  }

  setAttr(key, value) {
    this.attrs[key] = value;
  }

  hasClass(name) {
    return this.classes.has(name);
  }

  /** 深度查找第一个包含指定 class 的后代（含自身）。 */
  findClass(name) {
    if (this.classes.has(name)) return this;
    for (const child of this.children) {
      const hit = child.findClass(name);
      if (hit) return hit;
    }
    return null;
  }

  collectText() {
    return [this.textContent, ...this.children.map((c) => c.collectText())]
      .filter(Boolean)
      .join(' | ');
  }
}

export class FakeLeaf {
  constructor() {
    this.viewState = null;
  }

  async setViewState(state) {
    this.viewState = state;
  }
}

export function createMockObsidian() {
  class Plugin {
    constructor(app, manifest) {
      this.app = app;
      this.manifest = manifest;
      this._views = new Map();
      this._commands = [];
      this._ribbons = [];
    }

    registerView(type, factory) {
      this._views.set(type, factory);
      return this;
    }

    addRibbonIcon(icon, title, callback) {
      const entry = { icon, title, callback, el: new FakeEl('div') };
      this._ribbons.push(entry);
      return entry.el;
    }

    addCommand(command) {
      this._commands.push(command);
      return command;
    }

    registerEvent() {}
    registerDomEvent() {}
    registerInterval() {}
    addStatusBarItem() {
      return new FakeEl('div');
    }
  }

  class ItemView {
    constructor(leaf) {
      this.leaf = leaf;
      this.contentEl = new FakeEl('div');
      this.containerEl = this.contentEl;
    }
  }

  class Component {}
  class PluginSettingTab {}

  return { Plugin, ItemView, Component, PluginSettingTab };
}
