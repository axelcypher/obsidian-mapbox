// A page without a browser: just enough DOM for Leaflet, Font Awesome and the dialogs of the plugin.
// Nothing is drawn and nothing is loaded; images report the size set in `imageSize`.
// Import this module before the bundle of the plugin, both read the globals while loading.
import { DOMParser as XmlParser } from "xmldom";

/** Language of the app, read by the plugin through `moment.locale()` on every use. */
export const language = { value: "en" };
/** Size that every image reports once its `src` is set to an address. */
export const imageSize = { value: { width: 1000, height: 800 } };
export const clipboard = { text: null, fail: false };
/** Files offered for download, as `{ name, blob }`. */
export const downloads = [];

const VOID_TAGS = new Set(["img", "br", "input", "hr"]);
const escapeText = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const escapeAttr = (s) => escapeText(s).replace(/"/g, "&quot;");
const kebab = (s) => s.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);

class Listeners {
    listeners = {};
    addEventListener(type, fn) {
        (this.listeners[type] ??= []).push(fn);
    }
    removeEventListener(type, fn) {
        this.listeners[type] = (this.listeners[type] ?? []).filter((f) => f !== fn);
    }
    dispatchEvent(evt) {
        evt.target ??= this;
        for (let node = this; node && !evt.stopped; node = node.parentNode) {
            evt.currentTarget = node;
            node[`on${evt.type}`]?.(evt);
            for (const fn of [...(node.listeners?.[evt.type] ?? [])]) (fn.handleEvent ?? fn).call(node, evt);
            if (evt.type === "load") break;
        }
        return !evt.defaultPrevented;
    }
}

export class Node extends Listeners {
    parentNode = null;
    childNodes = [];
    ownerDocument = globalThis.document;
    get parentElement() {
        return this.parentNode;
    }
    get firstChild() {
        return this.childNodes[0] ?? null;
    }
    get lastChild() {
        return this.childNodes.at(-1) ?? null;
    }
    get nextSibling() {
        return this.parentNode?.childNodes[this.parentNode.childNodes.indexOf(this) + 1] ?? null;
    }
    hasChildNodes() {
        return this.childNodes.length > 0;
    }
    get textContent() {
        return this.childNodes.map((n) => n.textContent).join("");
    }
    set textContent(text) {
        this.empty();
        if (text != null && text !== "") this.appendChild(new Text(text));
    }
    appendChild(node) {
        return this.insertBefore(node, null);
    }
    insertBefore(node, before) {
        if (node instanceof Fragment) {
            for (const child of [...node.childNodes]) this.insertBefore(child, before);
            return node;
        }
        node.parentNode?.removeChild(node);
        const at = before ? this.childNodes.indexOf(before) : this.childNodes.length;
        this.childNodes.splice(at, 0, node);
        node.parentNode = this;
        return node;
    }
    removeChild(node) {
        if (!this.childNodes.includes(node)) throw new Error("The node to be removed is not a child of this node.");
        this.childNodes = this.childNodes.filter((n) => n !== node);
        node.parentNode = null;
        return node;
    }
    replaceChild(node, old) {
        this.insertBefore(node, old);
        this.removeChild(old);
        return old;
    }
    append(...nodes) {
        for (const n of nodes) this.appendChild(n instanceof Node ? n : new Text(n));
    }
    prepend(...nodes) {
        for (const n of nodes.reverse()) this.insertBefore(n instanceof Node ? n : new Text(n), this.firstChild);
    }
    remove() {
        this.parentNode?.removeChild(this);
    }
    replaceWith(node) {
        this.parentNode?.replaceChild(node, this);
    }
    contains(node) {
        for (; node; node = node.parentNode) if (node === this) return true;
        return false;
    }
    // Obsidian adds these to every node.
    empty() {
        for (const n of [...this.childNodes]) this.removeChild(n);
    }
    detach() {
        this.remove();
    }
    appendText(text) {
        this.appendChild(new Text(text));
    }
    createEl(tag, options, callback) {
        const o = typeof options === "string" ? { cls: options } : options ?? {};
        const el = document.createElement(tag);
        if (o.cls) el.className = [o.cls].flat().join(" ");
        if (o.text instanceof Node) el.appendChild(o.text);
        else if (o.text != null) el.textContent = o.text;
        for (const [name, value] of Object.entries({ type: o.type, href: o.href, ...o.attr })) {
            if (value != null) el.setAttribute(name, value);
        }
        if (this instanceof Node) this.appendChild(el);
        callback?.(el);
        return el;
    }
    createDiv(options, callback) {
        return this.createEl("div", options, callback);
    }
    createSpan(options, callback) {
        return this.createEl("span", options, callback);
    }
}

class Text extends Node {
    nodeType = 3;
    constructor(data) {
        super();
        this.data = String(data);
    }
    get textContent() {
        return this.data;
    }
    get outerHTML() {
        return escapeText(this.data);
    }
    cloneNode() {
        return new Text(this.data);
    }
}

class Fragment extends Node {
    nodeType = 11;
}

const newStyle = () => ({
    transform: "",
    transition: "",
    opacity: "",
    userSelect: "",
    setProperty(name, value) {
        this[name] = value;
    },
    removeProperty(name) {
        delete this[name];
    }
});

export class Element extends Node {
    nodeType = 1;
    attributes = new Map();
    dataset = {};
    style = newStyle();
    value = "";
    clientWidth = 512;
    clientHeight = 512;
    offsetWidth = 512;
    offsetHeight = 512;
    offsetTop = 0;
    offsetLeft = 0;
    clientTop = 0;
    clientLeft = 0;
    scrollTop = 0;
    scrollLeft = 0;
    constructor(tag) {
        super();
        this.tagName = this.nodeName = tag.toUpperCase();
        if (tag === "svg") this.createSVGRect = () => ({});
        if (tag === "canvas") this.getContext = () => drawingContext;
    }
    get className() {
        return this.attributes.get("class") ?? "";
    }
    set className(names) {
        this.attributes.set("class", String(names));
    }
    get classList() {
        const names = () => this.className.split(/\s+/).filter(Boolean);
        const set = (list) => (this.className = [...new Set(list)].join(" "));
        return {
            add: (...add) => set([...names(), ...add]),
            remove: (...gone) => set(names().filter((n) => !gone.includes(n))),
            contains: (name) => names().includes(name)
        };
    }
    get id() {
        return this.getAttribute("id") ?? "";
    }
    set id(value) {
        this.setAttribute("id", value);
    }
    get src() {
        return this.getAttribute("src") ?? "";
    }
    set src(url) {
        this.setAttribute("src", url);
        if (this.tagName !== "IMG") return;
        const found = URL.canParse(url);
        queueMicrotask(() => {
            if (found) Object.assign(this, imageSize.value);
            this.dispatchEvent({ type: found ? "load" : "error" });
        });
    }
    setAttribute(name, value) {
        this.attributes.set(name, String(value));
    }
    getAttribute(name) {
        return this.attributes.get(name) ?? null;
    }
    hasAttribute(name) {
        return this.attributes.has(name);
    }
    removeAttribute(name) {
        this.attributes.delete(name);
    }
    get children() {
        return this.childNodes.filter((n) => n instanceof Element);
    }
    get firstElementChild() {
        return this.children[0] ?? null;
    }
    get innerText() {
        return this.textContent;
    }
    set innerText(text) {
        this.textContent = text;
    }
    get innerHTML() {
        return this.childNodes.map((n) => n.outerHTML).join("");
    }
    /** Parses like a browser would, so a tag that was not escaped becomes an element. */
    set innerHTML(html) {
        this.empty();
        const quiet = () => {};
        const parser = new XmlParser({ errorHandler: { warning: quiet, error: quiet, fatalError: quiet } });
        const parsed = parser.parseFromString(`<div>${html}</div>`, "text/html");
        const copy = (from, to) => {
            for (const n of Array.from(from.childNodes ?? [])) {
                if (n.nodeType === 3) to.appendChild(new Text(n.data));
                if (n.nodeType !== 1) continue;
                const el = to.appendChild(new Element(n.tagName));
                for (const a of Array.from(n.attributes)) el.attributes.set(a.name, a.value);
                copy(n, el);
            }
        };
        copy(parsed.documentElement, this);
    }
    get outerHTML() {
        const tag = this.tagName.toLowerCase();
        const style = Object.entries(this.style)
            .filter(([, v]) => v !== "" && typeof v !== "function")
            .map(([k, v]) => `${kebab(k)}: ${v};`)
            .join(" ");
        const attrs = [...this.attributes, ...(style ? [["style", style]] : [])]
            .map(([k, v]) => ` ${k}="${escapeAttr(v)}"`)
            .join("");
        return VOID_TAGS.has(tag) ? `<${tag}${attrs}>` : `<${tag}${attrs}>${this.innerHTML}</${tag}>`;
    }
    cloneNode(deep) {
        const el = new Element(this.tagName.toLowerCase());
        el.attributes = new Map(this.attributes);
        if (deep) for (const n of this.childNodes) el.appendChild(n.cloneNode(true));
        return el;
    }
    getBoundingClientRect() {
        const { clientWidth: width, clientHeight: height } = this;
        return { x: 0, y: 0, left: 0, top: 0, right: width, bottom: height, width, height };
    }
    /** Only `tag`, `.class`, `#id` and `[attribute]`, combined and nested. */
    matches(selector) {
        return selector.split(",").some((s) => {
            const [last, ...above] = s.trim().split(/\s+/).reverse();
            const fits = (el, part) =>
                part.match(/[.#]?[\w-]+|\[[^\]]+\]/g).every((p) => {
                    if (p[0] === ".") return el.classList.contains(p.slice(1));
                    if (p[0] === "#") return el.id === p.slice(1);
                    if (p[0] === "[") return el.hasAttribute(p.slice(1, -1));
                    return el.tagName === p.toUpperCase();
                });
            if (!fits(this, last)) return false;
            let el = this.parentNode;
            for (const part of above) {
                while (el instanceof Element && !fits(el, part)) el = el.parentNode;
                if (!(el instanceof Element)) return false;
                el = el.parentNode;
            }
            return true;
        });
    }
    querySelectorAll(selector) {
        return this.children.flatMap((c) => [...(c.matches(selector) ? [c] : []), ...c.querySelectorAll(selector)]);
    }
    querySelector(selector) {
        return this.querySelectorAll(selector)[0] ?? null;
    }
    getElementsByTagName(tag) {
        return this.querySelectorAll(tag);
    }
    closest(selector) {
        let el = this;
        while (el instanceof Element && !el.matches(selector)) el = el.parentNode;
        return el instanceof Element ? el : null;
    }
    focus() {}
    blur() {
        this.dispatchEvent({ type: "blur" });
    }
    // Checkboxes and radio buttons begin with the state of their attribute.
    #checked;
    get checked() {
        return this.#checked ?? this.hasAttribute("checked");
    }
    set checked(value) {
        this.#checked = Boolean(value);
    }
    set defaultChecked(value) {
        if (value) this.setAttribute("checked", "");
        else this.removeAttribute("checked");
    }
    get type() {
        return this.getAttribute("type") ?? "";
    }
    set type(value) {
        this.setAttribute("type", value);
    }
    click() {
        if (this.type === "checkbox") this.checked = !this.checked;
        if (this.type === "radio") {
            let root = this;
            while (root.parentNode) root = root.parentNode;
            for (const input of root.querySelectorAll("input")) {
                if (input.type === "radio" && input.getAttribute("name") === this.getAttribute("name")) input.checked = input === this;
            }
        }
        if (this.tagName === "A" && this.hasDownload) downloads.push({ name: this.download, blob: this.href });
        this.dispatchEvent({
            type: "click",
            preventDefault() {},
            stopPropagation() {
                this.stopped = true;
            }
        });
    }
    get hasDownload() {
        return this.download != null;
    }
    // Obsidian adds these to every element.
    addClass(...names) {
        this.classList.add(...names);
    }
    removeClass(...names) {
        this.classList.remove(...names);
    }
    addClasses(names) {
        this.classList.add(...names);
    }
    removeClasses(names) {
        this.classList.remove(...names);
    }
    hasClass(name) {
        return this.classList.contains(name);
    }
    setAttr(name, value) {
        this.setAttribute(name, value);
    }
    setAttrs(attrs) {
        for (const [name, value] of Object.entries(attrs)) this.setAttribute(name, value);
    }
    setText(text) {
        this.textContent = text;
    }
    on(type, _selector, listener) {
        this.addEventListener(type, listener);
    }
}

/** Takes every drawing command and does nothing. */
const drawingContext = new Proxy({ data: [] }, { get: (kept, name) => (name in kept ? kept[name] : () => drawingContext) });

const document = Object.assign(new Listeners(), {
    nodeType: 9,
    createElement: (tag) => new Element(tag),
    createElementNS: (_ns, tag) => new Element(tag),
    createTextNode: (text) => new Text(text),
    createDocumentFragment: () => new Fragment()
});
globalThis.document = document;
document.documentElement = new Element("html");
document.head = document.documentElement.createEl("head");
document.body = document.documentElement.createEl("body");
document.getElementById = (id) => document.documentElement.querySelector(`#${id}`);
document.querySelector = (selector) => document.documentElement.querySelector(selector);
document.querySelectorAll = (selector) => document.documentElement.querySelectorAll(selector);
document.defaultView = globalThis;

const page = new Listeners();
const define = (name, value) => Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
define("window", globalThis);
define("devicePixelRatio", 1);
define("addEventListener", page.addEventListener.bind(page));
define("removeEventListener", page.removeEventListener.bind(page));
define("navigator", {
    userAgent: "test",
    platform: "test",
    clipboard: {
        writeText: async (text) => {
            if (clipboard.fail) throw new Error("denied");
            clipboard.text = text;
        }
    }
});
define("localStorage", { getItem: () => null });
define("moment", { locale: () => language.value });
define("Node", Node);
define("Element", Element);
define("HTMLElement", Element);
define("Image", function () {
    return new Element("img");
});
define("DOMParser", XmlParser);
define("getComputedStyle", (el) => ({ paddingTop: "0px", paddingBottom: "0px", ...el.style }));
define("requestAnimationFrame", (callback) => setTimeout(callback, 16));
define("cancelAnimationFrame", (id) => clearTimeout(id));
for (const name of ["ResizeObserver", "MutationObserver"]) {
    define(
        name,
        class {
            observe() {}
            disconnect() {}
        }
    );
}
for (const name of ["createEl", "createDiv", "createSpan"]) define(name, Node.prototype[name].bind({ createEl: Node.prototype.createEl }));
define("createFragment", (callback) => {
    const fragment = document.createDocumentFragment();
    callback?.(fragment);
    return fragment;
});
// Downloads and workers get the blob itself instead of an address.
URL.createObjectURL = (blob) => blob;
URL.revokeObjectURL = () => {};
/** Runs the code of a worker in this process; the answer arrives later, like from a real one. */
define(
    "Worker",
    class {
        #stopped = false;
        #scope = {
            postMessage: (data) => queueMicrotask(() => this.#stopped || this.onmessage?.({ data: structuredClone(data) }))
        };
        #started;
        constructor(blob) {
            this.#started = blob.text().then((code) => new Function("self", code)(this.#scope));
        }
        postMessage(data) {
            this.#started.then(() => this.#scope.onmessage({ data }));
        }
        terminate() {
            this.#stopped = true;
        }
    }
);

Object.defineProperty(Array.prototype, "last", { value() { return this.at(-1); }, configurable: true });
Object.defineProperty(Array.prototype, "contains", { value(x) { return this.includes(x); }, configurable: true });
Object.defineProperty(String.prototype, "contains", { value(x) { return this.includes(x); }, configurable: true });
