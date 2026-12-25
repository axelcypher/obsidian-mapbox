// The part of Obsidian that the plugin uses, in memory. Notes are plain text, frontmatter and code blocks
// are read with `yaml`, the same parser Obsidian ships. Dialogs and menus are kept so that a test can use them.
import { parse } from "yaml";

/** Texts of all notices, newest last. */
export const notices = [];
/** The menus and dialogs that were opened, newest last. */
export const menus = [];
export const modals = [];

export const Platform = { isDesktopApp: true, isMobileApp: false, isMobile: false, isMacOS: false };

export class Events {
    #refs = [];
    on(name, callback, context) {
        const ref = { owner: this, name, callback, context };
        this.#refs.push(ref);
        return ref;
    }
    offref(ref) {
        this.#refs = this.#refs.filter((r) => r !== ref);
    }
    off(name, callback) {
        this.#refs = this.#refs.filter((r) => r.name !== name || r.callback !== callback);
    }
    /** An error in one listener does not stop the others, it surfaces on its own (and fails the test). */
    trigger(name, ...args) {
        for (const ref of this.#refs.filter((r) => r.name === name)) {
            try {
                ref.callback.apply(ref.context, args);
            } catch (e) {
                Promise.reject(e);
            }
        }
    }
}

export class Component {
    #loaded = false;
    #children = [];
    #cleanup = [];
    onload() {}
    onunload() {}
    load() {
        if (this.#loaded) return;
        this.#loaded = true;
        this.onload();
        for (const child of [...this.#children]) child.load();
    }
    unload() {
        if (!this.#loaded) return;
        this.#loaded = false;
        while (this.#children.length) this.#children.pop().unload();
        while (this.#cleanup.length) this.#cleanup.pop()();
        this.onunload();
    }
    addChild(child) {
        this.#children.push(child);
        if (this.#loaded) child.load();
        return child;
    }
    removeChild(child) {
        this.#children = this.#children.filter((c) => c !== child);
        child.unload();
        return child;
    }
    register(callback) {
        this.#cleanup.push(callback);
    }
    registerEvent(ref) {
        this.register(() => ref.owner.offref(ref));
    }
    registerDomEvent(el, type, callback) {
        el.addEventListener(type, callback);
        this.register(() => el.removeEventListener(type, callback));
    }
}

export class MarkdownRenderChild extends Component {
    constructor(containerEl) {
        super();
        this.containerEl = containerEl;
    }
}

export class Plugin extends Component {
    views = {};
    settingTabs = [];
    constructor(app, manifest) {
        super();
        this.app = app;
        this.manifest = manifest;
        app.vault.adapter.mkdir(`${app.vault.configDir}/plugins/${manifest.id}`);
    }
    get dataPath() {
        return `${this.app.vault.configDir}/plugins/${this.manifest.id}/data.json`;
    }
    /** `null` without a file, an error for one that is not JSON. */
    async loadData() {
        const { adapter } = this.app.vault;
        return (await adapter.exists(this.dataPath)) ? JSON.parse(await adapter.read(this.dataPath)) : null;
    }
    async saveData(data) {
        await this.app.vault.adapter.write(this.dataPath, JSON.stringify(data, null, 2));
    }
    registerMarkdownCodeBlockProcessor(language, handler) {
        this.app.codeBlocks[language] = handler;
    }
    registerView(type, create) {
        this.views[type] = create;
    }
    addSettingTab(tab) {
        this.settingTabs.push(tab);
    }
    addRibbonIcon() {}
    registerHoverLinkSource() {}
}

export class TAbstractFile {
    constructor(path, parent) {
        this.path = path;
        this.parent = parent;
        this.name = path.split("/").pop();
    }
}
export class TFile extends TAbstractFile {
    get extension() {
        return this.name.includes(".") ? this.name.split(".").pop() : "";
    }
    get basename() {
        return this.extension ? this.name.slice(0, -this.extension.length - 1) : this.name;
    }
}
export class TFolder extends TAbstractFile {
    children = [];
}

export class Vault extends Events {
    configDir = ".obsidian";
    root = new TFolder("/", null);
    /** Everything on disk, also the settings: path -> text or bytes. */
    disk = new Map();
    folders = new Set();
    adapter = {
        exists: async (path) => this.disk.has(path) || this.folders.has(path),
        read: async (path) => {
            if (!this.disk.has(path)) throw new Error(`ENOENT: ${path}`);
            return this.disk.get(path);
        },
        /** Like on a real disk there has to be a folder for the file. */
        write: async (path, data) => {
            const folder = path.split("/").slice(0, -1).join("/");
            const known = !folder || this.folders.has(folder) || this.getAbstractFileByPath(folder);
            if (!known) throw new Error(`ENOENT: ${path}`);
            this.disk.set(path, data);
        },
        mkdir: async (path) => {
            path.split("/").forEach((_, i, names) => this.folders.add(names.slice(0, i + 1).join("/")));
        }
    };
    /** Adds a file with its folders to the tree. */
    add(path, data = "") {
        let folder = this.root;
        const names = path.split("/");
        names.slice(0, -1).forEach((_, i) => {
            const at = names.slice(0, i + 1).join("/");
            let next = folder.children.find((f) => f.path === at);
            if (!next) folder.children.push((next = new TFolder(at, folder)));
            folder = next;
        });
        const file = new TFile(path, folder);
        folder.children.push(file);
        this.disk.set(path, data);
        return file;
    }
    getAllLoadedFiles() {
        const all = [];
        Vault.recurseChildren(this.root, (f) => all.push(f));
        return all;
    }
    getFiles() {
        return this.getAllLoadedFiles().filter((f) => f instanceof TFile);
    }
    getAbstractFileByPath(path) {
        return this.getAllLoadedFiles().find((f) => f.path === path) ?? null;
    }
    getResourcePath(file) {
        return `app://local/${encodeURI(file.path)}`;
    }
    async read(file) {
        return this.adapter.read(file.path);
    }
    async cachedRead(file) {
        return this.adapter.read(file.path);
    }
    async readBinary(file) {
        return this.adapter.read(file.path);
    }
    async modify(file, data) {
        await this.adapter.write(file.path, data);
        this.app.metadataCache.trigger("changed", file);
    }
    #processing = Promise.resolve();
    /** One change after the other, each one gets what the one before has written. */
    async process(file, change) {
        const next = async () => {
            const data = change(await this.read(file));
            await this.modify(file, data);
            return data;
        };
        return (this.#processing = this.#processing.then(next, next));
    }
    async rename(file, path) {
        const old = file.path;
        const data = this.disk.get(old);
        this.disk.delete(old);
        file.parent.children = file.parent.children.filter((f) => f !== file);
        const added = this.add(path, data);
        added.parent.children = added.parent.children.map((f) => (f === added ? file : f));
        Object.assign(file, { path, name: added.name, parent: added.parent });
        this.trigger("rename", file, old);
    }
    async delete(file) {
        this.disk.delete(file.path);
        file.parent.children = file.parent.children.filter((f) => f !== file);
        this.trigger("delete", file);
    }
    static recurseChildren(folder, callback) {
        callback(folder);
        for (const f of folder.children ?? []) Vault.recurseChildren(f, callback);
    }
}

export class MetadataCache extends Events {
    constructor(vault) {
        super();
        this.vault = vault;
    }
    getFileCache(file) {
        const yaml = /^---\r?\n([\s\S]*?)\r?\n---/.exec(this.vault.disk.get(file.path))?.[1];
        return yaml == null ? {} : { frontmatter: parse(yaml) };
    }
    getFirstLinkpathDest(linkpath, sourcePath) {
        const wanted = linkpath.toLowerCase();
        const folder = sourcePath.slice(0, sourcePath.lastIndexOf("/") + 1).toLowerCase();
        const found = this.vault.getFiles().filter((f) =>
            [wanted, `${wanted}.md`].some((w) => f.path.toLowerCase() === w || f.path.toLowerCase().endsWith(`/${w}`))
        );
        return found.find((f) => f.path.toLowerCase().startsWith(folder + wanted)) ?? found[0] ?? null;
    }
    fileToLinktext(file, _sourcePath, omitMdExtension = true) {
        const cut = (text) => (omitMdExtension ? text.replace(/\.md$/, "") : text);
        const unique = this.vault.getFiles().filter((f) => f.name === file.name).length === 1;
        return cut(unique ? file.name : file.path);
    }
}

export class Workspace extends Events {
    activeView = null;
    leaves = [];
    opened = [];
    onLayoutReady(callback) {
        callback();
    }
    getActiveViewOfType(type) {
        return this.activeView instanceof type ? this.activeView : null;
    }
    getActiveFile() {
        return this.activeView?.file ?? null;
    }
    getLeavesOfType(type) {
        return this.leaves.filter((leaf) => leaf.view.getViewType() === type);
    }
    async openLinkText(link, sourcePath, newLeaf = false) {
        this.opened.push({ link, sourcePath, newLeaf });
    }
}

export class App {
    codeBlocks = {};
    vault = Object.assign(new Vault(), { app: this });
    metadataCache = new MetadataCache(this.vault);
    workspace = new Workspace();
    fileManager = { getNewFileParent: (path) => this.vault.getAbstractFileByPath(path).parent };
    plugins = { plugins: {}, getPlugin: (id) => this.plugins.plugins[id] ?? null };
    internalPlugins = { plugins: { "page-preview": { enabled: false } } };
    commandList = [];
    executed = [];
    commands = {
        listCommands: () => this.commandList,
        findCommand: (id) => this.commandList.find((c) => c.id === id),
        executeCommandById: (id) => void this.executed.push(id)
    };
    scope = new Scope();
    scopes = [];
    keymap = {
        pushScope: (scope) => void this.scopes.push(scope),
        popScope: (scope) => void (this.scopes = this.scopes.filter((s) => s !== scope))
    };
    /** Presses a key in the dialog or map that listens at the moment. */
    press(key) {
        this.scopes.at(-1)?.keys[key]?.({});
    }
}

export class Scope {
    keys = {};
    register(_modifiers, key, callback) {
        this.keys[key] = callback;
    }
}

export class MarkdownView extends Component {
    constructor(file) {
        super();
        this.file = file;
        this.contentEl = createDiv();
    }
}
export class ItemView extends Component {
    constructor(leaf) {
        super();
        this.leaf = leaf;
        this.app = leaf.app;
        this.containerEl = createDiv();
        this.contentEl = this.containerEl.createDiv();
    }
}
export class HoverPopover {
    onShow() {}
}

export class Notice {
    constructor(message) {
        notices.push(message.textContent ?? message);
    }
}

export class Menu {
    items = [];
    setNoIcon() {}
    addSeparator() {}
    onHide() {}
    hide() {}
    addItem(callback) {
        const item = {
            dom: {},
            setTitle: (title) => Object.assign(item, { title }),
            setIcon: () => item,
            onClick: (click) => Object.assign(item, { click })
        };
        callback(item);
        this.items.push(item);
        return this;
    }
    showAtMouseEvent() {
        menus.push(this);
    }
    /** Clicks an entry, like the user does. */
    async pick(title) {
        const item = this.items.find((i) => i.title === title);
        if (!item) throw new Error(`No "${title}" in: ${this.items.map((i) => i.title).join(", ")}`);
        await item.click();
    }
}

export class Modal {
    constructor(app) {
        this.app = app;
        this.containerEl = createDiv();
        this.contentEl = this.containerEl.createDiv();
        this.titleEl = this.containerEl.createDiv();
    }
    open() {
        modals.push(this);
        this.onOpen();
    }
    close() {
        this.onClose();
    }
    onOpen() {}
    onClose() {}
}
export class SuggestModal extends Modal {
    getSuggestions(query) {
        const q = query.toLowerCase();
        return this.getItems()
            .filter((item) => this.getItemText(item).toLowerCase().includes(q))
            .map((item) => ({ item, match: { score: 0, matches: [] } }));
    }
}
export class FuzzySuggestModal extends SuggestModal {}

export class PluginSettingTab {
    constructor(app) {
        this.app = app;
        this.containerEl = createDiv();
    }
}

class ValueComponent {
    #change = () => {};
    constructor(containerEl, tag) {
        this.inputEl = containerEl.createEl(tag);
    }
    getValue() {
        return this.inputEl.value;
    }
    setValue(value) {
        this.inputEl.value = value;
        return this;
    }
    onChange(callback) {
        this.#change = callback;
        return this;
    }
    setPlaceholder() {
        return this;
    }
    setDisabled() {
        return this;
    }
    /** Enters a value and leaves the field, like the user does. */
    async enter(value) {
        this.setValue(value);
        await this.#change(value);
        await this.inputEl.onblur?.({});
    }
}
export class TextComponent extends ValueComponent {
    constructor(containerEl) {
        super(containerEl, "input");
        this.inputEl.value = "";
    }
    setValue(value) {
        return super.setValue(value ?? "");
    }
}
export class TextAreaComponent extends ValueComponent {
    constructor(containerEl) {
        super(containerEl, "textarea");
    }
}
export class ToggleComponent extends ValueComponent {
    constructor(containerEl) {
        super(containerEl, "div");
    }
}
export class SliderComponent extends ValueComponent {
    constructor(containerEl) {
        super(containerEl, "input");
    }
    setLimits() {
        return this;
    }
    setDynamicTooltip() {
        return this;
    }
}
export class DropdownComponent extends ValueComponent {
    options = {};
    constructor(containerEl) {
        super(containerEl, "select");
    }
    addOption(value, label) {
        this.options[value] = label;
        return this;
    }
}
export class ButtonComponent {
    constructor(containerEl) {
        this.buttonEl = this.extraSettingsEl = containerEl.createEl("button");
    }
    onClick(callback) {
        this.click = callback;
        return this;
    }
    setButtonText(text) {
        this.text = text;
        return this;
    }
    setIcon(icon) {
        this.icon = icon;
        return this;
    }
    setTooltip(tooltip) {
        this.tooltip = tooltip;
        return this;
    }
    setCta() {
        return this;
    }
    setWarning() {
        return this;
    }
}
export class ExtraButtonComponent extends ButtonComponent {}

export class Setting {
    components = [];
    constructor(containerEl) {
        this.settingEl = containerEl.createDiv();
        this.settingEl.setting = this;
        this.nameEl = this.settingEl.createDiv();
        this.descEl = this.settingEl.createDiv();
        this.controlEl = this.settingEl.createDiv();
    }
    setName(name) {
        this.nameEl.textContent = name;
        return this;
    }
    setDesc(desc) {
        this.descEl.textContent = desc;
        return this;
    }
    setHeading() {
        return this;
    }
    #add(Type, callback) {
        const component = new Type(this.controlEl);
        this.components.push(component);
        callback(component);
        return this;
    }
    addText(callback) {
        return this.#add(TextComponent, callback);
    }
    addTextArea(callback) {
        return this.#add(TextAreaComponent, callback);
    }
    addToggle(callback) {
        return this.#add(ToggleComponent, callback);
    }
    addSlider(callback) {
        return this.#add(SliderComponent, callback);
    }
    addDropdown(callback) {
        return this.#add(DropdownComponent, callback);
    }
    addButton(callback) {
        return this.#add(ButtonComponent, callback);
    }
    addExtraButton(callback) {
        return this.#add(ExtraButtonComponent, callback);
    }
}

export const parseYaml = (text) => parse(text);
export const setIcon = () => {};
export const addIcon = () => {};
export const resolveSubpath = () => null;

/** Calls once per `wait`, `wait` after the first call; the caller gets nothing to wait for. */
export function debounce(callback, wait) {
    let timer = null;
    let latest;
    const debounced = (...args) => {
        latest = args;
        timer ??= setTimeout(() => {
            timer = null;
            callback(...latest);
        }, wait);
        return debounced;
    };
    return debounced;
}
