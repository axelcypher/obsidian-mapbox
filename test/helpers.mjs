import { mock } from "node:test";
import { readFileSync } from "node:fs";
import { clipboard, downloads, imageSize, language } from "./fakes/browser.mjs";
import * as obsidian from "./fakes/obsidian.mjs";
import { ObsidianLeaflet } from "../dist/test/plugin.mjs";

export { clipboard, downloads, imageSize, language, obsidian };
export * from "../dist/test/plugin.mjs";

const manifest = JSON.parse(readFileSync(new URL("../manifest.json", import.meta.url), "utf8"));
export const L = window.OBSIDIAN_LEAFLET_PLUGIN;

mock.method(console, "log", () => {});
const consoleError = mock.method(console, "error", () => {}).mock;
/** What the plugin reported on the console since `start`. */
export const consoleErrors = () => consoleError.calls.map((c) => c.arguments.map(String).join(" "));

/** Every test begins at the same time; it only passes in `wait`. */
function reset() {
    mock.timers.reset();
    mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: Date.UTC(2026, 2, 1, 12) });
    consoleError.resetCalls();
    for (const list of [obsidian.notices, obsidian.menus, obsidian.modals, downloads]) list.length = 0;
    Object.assign(clipboard, { text: null, fail: false });
    language.value = "en";
    imageSize.value = { width: 1000, height: 800 };
}
/** Lets everything finish that does not need time to pass. */
export async function settle() {
    for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve));
}
export async function wait(ms) {
    mock.timers.tick(ms);
    await settle();
}

/** A note with one map. */
export const mapNote = (...lines) => ["```leaflet", ...lines, "```", ""].join("\n");
/** A note with this frontmatter. */
export const note = (...frontmatter) => ["---", ...frontmatter, "---", "Text", ""].join("\n");

// Entries of data.json.
export const marker = (id, loc, more = {}) => ({ type: "default", id, loc, layer: "real", mutable: true, ...more });
export const circle = (loc, more = {}) => ({
    radius: 25,
    unit: "km",
    loc,
    color: "blue",
    layer: "real",
    desc: "Forest",
    mutable: true,
    ...more
});
export const savedMap = (id, { markers = [], overlays = [], shapes = [], ...more } = {}) => ({
    id,
    files: [],
    lastAccessed: 0,
    locked: false,
    markers,
    overlays,
    shapes,
    ...more
});
export const markerType = (type, more = {}) => ({
    type,
    iconName: "anchor",
    color: "#ff0000",
    layer: false,
    transform: { size: 6, x: 0, y: -2 },
    tags: [],
    ...more
});

/** Obsidian with the plugin running on a vault with these notes and this data.json (object or raw text). */
export async function start({ notes = {}, data, disk = new Map() } = {}) {
    reset();
    const app = new obsidian.App();
    globalThis.app = app;
    const plugin = new ObsidianLeaflet(app, manifest);
    if (data !== undefined) {
        app.vault.disk.set(plugin.dataPath, typeof data === "string" ? data : JSON.stringify(data));
    }
    for (const [path, content] of [...disk, ...Object.entries(notes)]) {
        if (path.startsWith(".")) app.vault.disk.set(path, content);
        else app.vault.add(path, content);
    }
    const vault = new RunningVault(app, plugin);
    await plugin.onload();
    await wait(100);
    return vault;
}

class RunningVault {
    constructor(app, plugin) {
        this.app = app;
        this.plugin = plugin;
    }
    /** The next start of Obsidian on what is on disk now. */
    restart() {
        return start({ disk: this.app.vault.disk });
    }
    read(path) {
        return this.app.vault.disk.get(path);
    }
    file(path) {
        return this.app.vault.getAbstractFileByPath(path);
    }
    async write(path, text) {
        await this.app.vault.modify(this.file(path), text);
        await settle();
    }
    /** data.json after the delay of the save. */
    async saved() {
        await wait(100);
        return JSON.parse(this.read(this.plugin.dataPath));
    }
    async savedMap(id) {
        return (await this.saved()).mapMarkers.find((m) => m.id === id);
    }
    /** Shows a note until all its maps are drawn; fails when one of them does not appear. */
    async open(path) {
        const page = new Page(this, path);
        await page.show();
        await wait(500);
        return page;
    }
    /** The settings tab, freshly opened. */
    async settings() {
        const [tab] = this.plugin.settingTabs;
        await tab.display();
        await settle();
        return tab.containerEl;
    }
}

/** A note that is open, with its maps. */
class Page {
    maps = [];
    #children = new obsidian.Component();
    constructor(vault, path) {
        this.vault = vault;
        this.path = path;
    }
    get map() {
        return this.maps[0];
    }
    async show() {
        const { app, plugin } = this.vault;
        const view = (app.workspace.activeView = new obsidian.MarkdownView(this.vault.file(this.path)));
        this.view = view;
        this.#children.load();
        // Like Obsidian, a block in a callout is handed over without the `> ` in front of its lines.
        for (const [, quote, block] of this.vault.read(this.path).matchAll(/^((?:> ?)*)```leaflet\n([\s\S]*?)^\1```/gm)) {
            const source = block.replace(/^.*$/gm, (line) => line.slice(quote.length));
            const el = view.contentEl.createDiv("block-language-leaflet");
            let problem = "The map never appeared";
            app.codeBlocks
                .leaflet(source, el, { sourcePath: this.path, addChild: (c) => this.#children.addChild(c) })
                .then(() => (problem = null), (e) => (problem = e));
            await settle();
            if (problem) throw problem instanceof Error ? problem : new Error(problem);
            this.maps.push(plugin.maps.at(-1).map);
        }
    }
    /** Leaves the note after the plugin had time to save. */
    async close() {
        await wait(100);
        this.#children.unload();
        await settle();
        await wait(100);
    }
}

/** What Leaflet shows at the moment. */
function shown(map, Type) {
    const layers = [];
    map.leafletInstance.eachLayer((layer) => layer instanceof Type && layers.push(layer));
    return layers;
}
const at = (latlng) => [latlng.lat, latlng.lng];
export const shownMarkers = (map) => shown(map, L.Marker).map((l) => at(l.getLatLng())).sort((a, b) => a[0] - b[0]);
export const shownCircles = (map) => shown(map, L.Circle).map((l) => [...at(l.getLatLng()), l.getRadius()]);
export const popupText = (map) => shown(map, L.Popup).map((l) => l.getElement().textContent).join("\n");

/** Fires a mouse event on the map, a marker, an overlay or a layer of Leaflet, with the pressed modifier keys. */
export async function fire(target, type, latlng, ...keys) {
    const layer = target.leafletInstance ?? target;
    const event = {
        latlng: L.latLng(latlng ?? layer.getLatLng()),
        originalEvent: {
            clientX: 256,
            clientY: 256,
            getModifierState: (key) => keys.includes(key),
            preventDefault() {},
            stopPropagation() {}
        }
    };
    // Like in Leaflet the group that a layer is part of gets the event as well.
    layer.fire(type, event, true);
    await settle();
}
/** Opens the context menu and picks an entry. */
export async function pick(target, title, latlng) {
    const before = obsidian.menus.length;
    await fire(target, "contextmenu", latlng);
    if (obsidian.menus.length === before) throw new Error(`No menu, notices: ${obsidian.notices.slice(-1)}`);
    await obsidian.menus.at(-1).pick(title);
    await settle();
}
/** Clicks a control of the map, given by its CSS class; `within` narrows it down to the part of another one. */
export async function press(map, control, within) {
    const area = within ? map.contentEl.querySelector(`.${within}`) : map.contentEl;
    const el = area.querySelector(`.${control}`);
    if (!el) throw new Error(`No control "${control}"`);
    el.click();
    await settle();
}
export async function setZoom({ leafletInstance }, zoom) {
    leafletInstance.fire("zoomanim", { zoom, center: leafletInstance.getCenter() });
    leafletInstance.setZoom(zoom, { animate: false });
    await settle();
}
/** Creates a marker with a right click, the way a map without further marker types does it. */
export async function addMarker(map, latlng) {
    await fire(map, "contextmenu", latlng);
    return map.markers.at(-1);
}
/** Draws an overlay from its centre to a point on its edge. */
export async function drawCircle(map, centre, edge) {
    await fire(map, "contextmenu", centre, "Shift");
    await fire(map, "mousemove", edge);
    await fire(map, "click", edge);
    return map.overlays.at(-1);
}
/** Drags a marker to another place. */
export async function drag(target, latlng) {
    target.leafletInstance.setLatLng(latlng);
    await fire(target, "drag", latlng);
    await fire(target, "dragend", latlng);
}

/** The inputs and buttons of a setting in a dialog or settings tab; without a name those of the last one. */
export function setting(container, name) {
    const all = container.querySelectorAll("div").flatMap((d) => d.setting ?? []);
    const found = name === undefined ? all.at(-1) : all.find((s) => s.nameEl.textContent === name);
    if (!found) throw new Error(`No setting "${name}" in: ${all.map((s) => s.nameEl.textContent).join(", ")}`);
    return found.components;
}
/** Edits a marker or overlay in its dialog: `change` gets the content of the dialog, then it is closed. */
export async function edit(target, change, latlng) {
    await pick(target, target.radius === undefined ? "Edit Marker" : "Edit Overlay", latlng);
    const modal = obsidian.modals.at(-1);
    await change(modal.contentEl);
    modal.close();
    await settle();
}
