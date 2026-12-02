const obsidian = require("obsidian");
const { Component, MarkdownRenderer, TFile, setIcon } = obsidian;

const DEFAULTS = {
  delay: 400,          // ms before the card shows
  width: 320,          // card width in px
  showThumbnail: true,
};

const IMAGE_EXT = ["png", "jpg", "jpeg", "gif", "bmp", "svg", "webp", "avif"];
const MD_CHARS = 3000; // how much of a note to render in the thumbnail

class TabHoverPreview extends obsidian.Plugin {
  async onload() {
    this.settings = { ...DEFAULTS, ...(await this.loadData()) };
    this.addSettingTab(new THPSettingTab(this.app, this));

    this.header = null; // tab header under the mouse
    this.timer = null;
    this.card = null;
    this.renderComp = null;

    this.watch(window);
    this.registerEvent(this.app.workspace.on("window-open", (w) => this.watch(w.win)));

    const hide = () => this.hide(false);
    this.registerEvent(this.app.workspace.on("active-leaf-change", hide));
    this.registerEvent(this.app.workspace.on("layout-change", hide));
  }

  onunload() {
    this.hide(true);
  }

  watch(win) {
    const doc = win.document;
    this.registerDomEvent(doc, "mouseover", (e) => this.onOver(e));
    this.registerDomEvent(doc, "mousedown", () => this.hide(false), true);
    this.registerDomEvent(doc, "dragstart", () => this.hide(false), true);
    this.registerDomEvent(doc, "wheel", () => this.hide(false), { capture: true, passive: true });
    this.registerDomEvent(doc, "keydown", () => this.hide(false), true);
    this.registerDomEvent(win, "blur", () => this.hide(true));
  }

  onOver(e) {
    const t = e.target;
    const header = t && t.closest ? t.closest(".mod-root .workspace-tab-header") : null;
    if (header === this.header) return;
    this.hide(true);
    if (!header) return;
    this.header = header;
    // once one card is open, moving to the next tab shows it right away
    const wait = this.lastHide && Date.now() - this.lastHide < 300 ? 0 : this.settings.delay;
    this.timer = window.setTimeout(() => this.show(header), wait);
  }

  findLeaf(header) {
    let found = null;
    this.app.workspace.iterateAllLeaves((leaf) => {
      if (leaf.tabHeaderEl === header) found = leaf;
    });
    return found;
  }

  show(header) {
    this.timer = null;
    if (!header.isConnected || this.header !== header) return;
    const leaf = this.findLeaf(header);
    if (!leaf) return;

    const doc = header.ownerDocument;
    const state = leaf.getViewState();
    const path = state.state && typeof state.state.file === "string" ? state.state.file : null;
    const file = path ? this.app.vault.getAbstractFileByPath(path) : null;
    const W = this.settings.width;

    const card = doc.body.createDiv({ cls: "thp-card" });
    card.setCssProps({ "--thp-width": W + "px" });

    const top = card.createDiv({ cls: "thp-head" });
    const icon = top.createDiv({ cls: "thp-icon" });
    setIcon(icon, leaf.view && leaf.view.getIcon ? leaf.view.getIcon() : "file");
    top.createDiv({ cls: "thp-title", text: leaf.getDisplayText() || "New tab" });
    if (file instanceof TFile) {
      const folder = file.parent && file.parent.path !== "/" ? file.parent.path : "Vault root";
      card.createDiv({ cls: "thp-path", text: folder });
    }

    if (this.settings.showThumbnail) {
      const thumb = card.createDiv({ cls: "thp-thumb" });
      if (!this.fillThumb(thumb, leaf, state.type, file, W)) thumb.remove();
    }

    this.card = card;
    this.place(card, header);
    doc.body.addClass("thp-open");
    window.requestAnimationFrame(() => card.addClass("is-visible"));
  }

  // Returns false when there is nothing worth showing.
  fillThumb(thumb, leaf, type, file, W) {
    const isFile = file instanceof TFile;

    if (isFile && IMAGE_EXT.includes(file.extension.toLowerCase())) {
      thumb.addClass("mod-image");
      thumb.createEl("img", { attr: { src: this.app.vault.getResourcePath(file), alt: "" } });
      return true;
    }

    if (isFile && type === "markdown" && file.extension === "md") {
      thumb.addClass("mod-note");
      const H = Math.round(W * 0.56);
      const scale = 0.5;
      thumb.setCssProps({ "--thp-thumb-height": H + "px" });
      const page = thumb.createDiv({ cls: "thp-page markdown-preview-view markdown-rendered" });
      page.setCssProps({ "--thp-page-width": W / scale + "px", "--thp-scale": String(scale) });
      this.renderComp = new Component();
      this.renderComp.load();
      const comp = this.renderComp;
      this.app.vault.cachedRead(file).then((text) => {
        if (this.renderComp !== comp) return;
        const body = text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, "").slice(0, MD_CHARS);
        if (!body.trim()) {
          page.createDiv({ cls: "thp-empty", text: "Empty note" });
          return;
        }
        MarkdownRenderer.render(this.app, body, page, file.path, comp);
      });
      return true;
    }

    // Any other open view (canvas, Excalidraw, PDF, graph, ...): shrink a copy of it.
    const src = leaf.view && leaf.view.containerEl;
    if (leaf.isDeferred || !src || type === "empty") return false;

    const pane = leaf.containerEl.parentElement;
    const box = pane ? pane.getBoundingClientRect() : null;
    const pw = box && box.width > 50 ? box.width : 1000;
    const ph = box && box.height > 50 ? box.height : 700;
    const scale = W / pw;
    thumb.addClass("mod-view");
    thumb.setCssProps({ "--thp-thumb-height": Math.min(Math.round(ph * scale), Math.round(W * 0.75)) + "px" });

    const stage = thumb.createDiv({ cls: "thp-stage workspace-leaf" });
    stage.setCssProps({ "--thp-page-width": pw + "px", "--thp-page-height": ph + "px", "--thp-scale": String(scale) });

    const copy = src.cloneNode(true);
    copy.querySelectorAll("[id]").forEach((el) => el.removeAttribute("id"));
    stage.appendChild(copy);

    // canvas pixels are not copied by cloneNode, draw them over
    const from = src.querySelectorAll("canvas");
    const to = copy.querySelectorAll("canvas");
    from.forEach((c, i) => {
      const d = to[i];
      if (!d || !c.width || !c.height) return;
      try {
        d.width = c.width;
        d.height = c.height;
        d.getContext("2d").drawImage(c, 0, 0);
      } catch (_) { /* webgl or tainted canvas, leave blank */ }
    });
    return true;
  }

  place(card, header) {
    const win = header.ownerDocument.defaultView;
    const r = header.getBoundingClientRect();
    const cw = card.offsetWidth;
    let left = r.left;
    if (left + cw > win.innerWidth - 8) left = win.innerWidth - cw - 8;
    card.setCssProps({ "--thp-left": Math.max(8, left) + "px", "--thp-top": r.bottom + 6 + "px" });
  }

  hide(clearHeader) {
    if (this.timer) {
      window.clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.card) {
      this.card.ownerDocument.body.removeClass("thp-open");
      this.card.remove();
      this.card = null;
      this.lastHide = Date.now();
    }
    if (this.renderComp) {
      this.renderComp.unload();
      this.renderComp = null;
    }
    // keep the header after a click so the card does not pop back while still hovering
    if (clearHeader) this.header = null;
  }

  async save() {
    await this.saveData(this.settings);
  }
}

class THPSettingTab extends obsidian.PluginSettingTab {
  constructor(app, plugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  getSettingDefinitions() {
    return [
      {
        name: "Delay",
        desc: "How long to hover over a tab before the preview shows.",
        control: { type: "slider", key: "delay", min: 0, max: 1500, step: 50, defaultValue: DEFAULTS.delay, displayFormat: (v) => v + " ms" },
      },
      {
        name: "Card width",
        desc: "Width of the preview card.",
        control: { type: "slider", key: "width", min: 220, max: 520, step: 10, defaultValue: DEFAULTS.width, displayFormat: (v) => v + " px" },
      },
      {
        name: "Show thumbnail",
        desc: "Show a small picture of the tab. Turn off to only show the title and folder.",
        control: { type: "toggle", key: "showThumbnail", defaultValue: DEFAULTS.showThumbnail },
      },
    ];
  }

  async setControlValue(key, value) {
    this.plugin.settings[key] = value;
    await this.plugin.save();
  }
}

module.exports = TabHoverPreview;
