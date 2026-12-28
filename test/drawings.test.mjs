// Lines, polygons and rectangles drawn on a map, and their export as GeoJSON.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
    drag,
    fire,
    language,
    mapNote,
    marker,
    obsidian,
    press,
    savedMap,
    setting,
    settle,
    start
} from "./helpers.mjs";

const vertex = ([lat, lng], id, targets = { vertexIds: [] }) => ({ lat, lng, id, targets });
const shape = (type, color, ...points) => ({ type, color, vertices: points.map((p, i) => vertex(p, `${type}${i}`)) });

/** A map in Atlas/Map.md with the draw tools; `shapes` returns what is saved of its drawings. */
class Drawing {
    static async on(saved = {}, ...lines) {
        const vault = await start({
            notes: { "Atlas/Map.md": mapNote("id: one", ...lines) },
            data: { mapMarkers: [savedMap("one", saved)] }
        });
        return new Drawing(vault, await vault.open("Atlas/Map.md"));
    }
    constructor(vault, page) {
        this.vault = vault;
        this.map = page.map;
        this.page = page;
    }
    /** Picks a tool of the draw control. */
    tool(name) {
        return press(this.map, `leaflet-control-draw-${name}`);
    }
    /** Presses a button of a tool: complete, undo, cancel, arrow or fill-color. */
    button(tool, name) {
        return press(this.map, `leaflet-control-${name}`, `leaflet-control-draw-${tool}`);
    }
    async click(...points) {
        for (const p of points) {
            await fire(this.map, "mousemove", p);
            await fire(this.map, "click", p);
        }
    }
    async clickShape(i, ...keys) {
        await fire(this.map.controller.flatShapes[i], "click", [0, 0], ...keys);
    }
    async moveVertex(i, to) {
        const { leafletInstance } = this.map.controller.flatShapes[0].vertices[i];
        await fire(leafletInstance, "drag", to);
        await fire(leafletInstance, "dragend", to);
    }
    async saved() {
        return (await this.vault.savedMap("one"))?.shapes ?? [];
    }
    async points() {
        return (await this.saved()).map((s) => s.vertices.map(({ lat, lng }) => [lat, lng]));
    }
    async restart() {
        await this.page.close();
        const vault = await this.vault.restart();
        return new Drawing(vault, await vault.open("Atlas/Map.md"));
    }
}

test("a line and a polygon are saved with their corners and color", async () => {
    const d = await Drawing.on({}, "drawColor: '#FF0000'");
    await d.tool("polyline");
    await d.click([0, 0], [0, 10], [5, 10]);
    await d.button("polyline", "complete");
    assert.equal((await d.saved()).length, 1);
    await d.tool("polygon");
    await d.click([20, 0], [20, 10], [25, 10], [25, 0]);
    await d.tool("done");
    const saved = await d.saved();
    assert.deepEqual(saved.map(({ type, color }) => ({ type, color })), [
        { type: "polyline", color: "#FF0000" },
        { type: "polygon", color: "#FF0000" }
    ]);
    assert.deepEqual(await d.points(), [
        [[0, 0], [0, 10], [5, 10]],
        [[20, 0], [20, 10], [25, 10], [25, 0]]
    ]);
});

test("saved drawings keep their own color when the block has another one", async () => {
    const corners = [[0, 0], [0, 10], [10, 10], [10, 0]];
    const { map } = await Drawing.on({
        shapes: [shape("polyline", "red", ...corners), shape("polygon", "blue", ...corners), shape("rectangle", "green", ...corners)]
    }, "drawColor: black");
    const colors = map.controller.flatShapes.map((s) => [s.type, s.leafletInstance.options.color]);
    assert.deepEqual(Object.fromEntries(colors), { polyline: "red", polygon: "blue", rectangle: "green" });
});

test("a polygon with two corners and a line with one are not kept", async () => {
    const d = await Drawing.on();
    await d.tool("polygon");
    await d.click([0, 0], [0, 10]);
    await d.tool("polyline");
    await d.click([5, 5]);
    await d.tool("done");
    assert.deepEqual(await d.saved(), []);
});

test("a rectangle stays one when a corner is moved, also after a restart", async () => {
    let d = await Drawing.on();
    await d.tool("rectangle");
    await d.click([0, 0], [10, 10]);
    await d.tool("done");
    assert.deepEqual(await d.points(), [[[10, 0], [10, 10], [0, 10], [0, 0]]]);
    await d.moveVertex(0, [20, -5]);
    assert.deepEqual(await d.points(), [[[20, -5], [20, 10], [0, 10], [0, -5]]]);
    d = await d.restart();
    await d.moveVertex(2, [-3, 15]);
    assert.deepEqual(await d.points(), [[[20, -5], [20, 15], [-3, 15], [-3, -5]]]);
});

test("the trash tool deletes only the shape that is clicked, and only while it is active", async () => {
    const d = await Drawing.on({
        shapes: [shape("polyline", "red", [0, 0], [0, 5]), shape("polyline", "blue", [9, 9], [9, 5])]
    });
    await d.clickShape(0);
    await d.tool("trash");
    await d.clickShape(0);
    assert.deepEqual((await d.saved()).map((s) => s.color), ["blue"]);
    await d.tool("done");
    await d.clickShape(0);
    assert.deepEqual((await d.saved()).map((s) => s.color), ["blue"]);
});

test("undo takes back the last corner of a line or polygon", async () => {
    const d = await Drawing.on();
    for (const kind of ["polyline", "polygon"]) {
        await d.tool(kind);
        await d.click([0, 0], [0, 10], [10, 10], [50, 50]);
        await d.button(kind, "undo");
        await d.tool("done");
    }
    assert.deepEqual(await d.points(), [[[0, 0], [0, 10], [10, 10]], [[0, 0], [0, 10], [10, 10]]]);
});

test("undo takes back a rectangle", async () => {
    const d = await Drawing.on();
    await d.tool("rectangle");
    await d.click([0, 0], [10, 10], [20, 20], [30, 30]);
    await d.button("rectangle", "undo");
    await d.tool("done");
    assert.equal((await d.saved()).length, 1);
});

test("undo leaves rectangles alone that were there before", async () => {
    const corners = [[10, 0], [10, 10], [0, 10], [0, 0]];
    const d = await Drawing.on({ shapes: [shape("rectangle", "red", ...corners)] });
    await d.tool("rectangle");
    await d.click([20, 20], [30, 30]);
    for (let i = 0; i < 3; i++) await d.button("rectangle", "undo");
    assert.deepEqual(await d.points(), [corners]);
});

test("undo takes back the first corner of a rectangle before a finished one", async () => {
    const d = await Drawing.on();
    await d.tool("rectangle");
    await d.click([0, 0], [10, 10], [20, 20]);
    await d.button("rectangle", "undo");
    await d.click([40, 40], [50, 50]);
    assert.deepEqual((await d.points()).map((p) => p[3]), [[0, 0], [40, 40]]);
    await d.button("rectangle", "undo");
    await d.button("rectangle", "undo");
    assert.deepEqual(await d.saved(), []);
});

test("cancel keeps what is finished, and drawing goes on afterwards", async () => {
    const d = await Drawing.on();
    await d.tool("rectangle");
    await d.click([0, 0], [10, 10], [20, 20]);
    await d.button("rectangle", "cancel");
    await d.tool("polyline");
    await d.click([0, 0], [0, 10], [5, 10]);
    await d.button("polyline", "cancel");
    assert.deepEqual((await d.saved()).map((s) => s.type), ["rectangle"]);
    await d.click([1, 1], [2, 2]);
    await d.tool("polyline");
    await d.click([0, 0], [0, 10]);
    await d.tool("done");
    assert.deepEqual((await d.saved()).map((s) => s.type).sort(), ["polyline", "rectangle"]);
});

test("cancel throws the unfinished shape away", async () => {
    const d = await Drawing.on();
    await d.tool("polygon");
    await d.click([0, 0], [0, 10], [10, 10]);
    await d.button("polygon", "cancel");
    assert.deepEqual(await d.saved(), []);
});

test("the paint tool gives a shape the picked color", async () => {
    const d = await Drawing.on({
        shapes: [shape("polyline", "red", [0, 0], [0, 5]), shape("polyline", "blue", [9, 9], [9, 5])]
    });
    await d.tool("paint");
    const input = d.map.contentEl.querySelector(".leaflet-control-draw-palette").querySelector("input");
    input.oninput({ target: { value: "#00ff00" } });
    input.onchange();
    await d.clickShape(1);
    assert.deepEqual((await d.saved()).map((s) => s.color), ["red", "#00ff00"]);
    await d.tool("done");
    await d.clickShape(0);
    assert.deepEqual((await d.saved()).map((s) => s.color), ["red", "#00ff00"]);
});

test("the arrows of a line are added, turned round and removed by clicking, and saved", async () => {
    let d = await Drawing.on({ shapes: [shape("polyline", "red", [0, 0], [0, 5])] });
    const arrows = async () => (await d.saved()).map((s) => [s.arrows, s.reversed])[0];
    await d.tool("polyline");
    await d.button("polyline", "arrow");
    await d.clickShape(0);
    assert.deepEqual(await arrows(), [true, false]);
    await d.clickShape(0);
    assert.deepEqual(await arrows(), [true, true]);
    d = await d.restart();
    const [{ arrows: shown, reversed }] = d.map.controller.flatShapes;
    assert.deepEqual([shown, reversed], [true, true]);
    await d.tool("polyline");
    await d.button("polyline", "arrow");
    await d.clickShape(0);
    assert.deepEqual(await arrows(), [false, false]);
});

test("a line stays as it is when it is clicked after the tool for arrows was left", async () => {
    const d = await Drawing.on({ shapes: [shape("polyline", "red", [0, 0], [0, 5])] });
    await d.tool("polyline");
    await d.button("polyline", "arrow");
    await d.tool("done");
    await d.clickShape(0);
    assert.equal((await d.saved())[0].arrows, false);
});

test("a shape is moved as a whole with the move tool", async () => {
    const d = await Drawing.on({ shapes: [shape("polyline", "red", [0, 0], [0, 5])] });
    const [line] = d.map.controller.flatShapes;
    const pull = async (from, to) => {
        await fire(line, "mousedown", from);
        await fire(d.map, "mousemove", to);
        await fire(line, "mouseup", to);
    };
    await d.tool("drag");
    await pull([0, 0], [2, 3]);
    assert.deepEqual(await d.points(), [[[2, 3], [2, 8]]]);
    await d.tool("done");
    await pull([2, 3], [9, 9]);
    assert.deepEqual(await d.points(), [[[2, 3], [2, 8]]]);
});

test("corners that were put on each other move together, also after a restart", async () => {
    let d = await Drawing.on({ shapes: [shape("polyline", "red", [0, 0], [0, 5])] });
    await d.tool("polyline");
    await fire(d.map.controller.flatShapes[0].vertices[1].leafletInstance, "click", [0, 5]);
    await d.click([9, 9]);
    await d.tool("done");
    await d.moveVertex(1, [2, 2]);
    assert.deepEqual(await d.points(), [[[0, 0], [2, 2]], [[2, 2], [9, 9]]]);
    d = await d.restart();
    await d.moveVertex(1, [3, 3]);
    assert.deepEqual(await d.points(), [[[0, 0], [3, 3]], [[3, 3], [9, 9]]]);
});

test("a corner that was set on a marker follows it, also after a restart", async () => {
    const line = shape("polyline", "red", [10, 10], [0, 5]);
    line.vertices[0].targets.markerId = "a";
    let d = await Drawing.on({ markers: [marker("a", [10, 10])], shapes: [line] });
    await drag(d.map.markers[0], [12, 12]);
    assert.deepEqual(await d.points(), [[[12, 12], [0, 5]]]);
    d = await d.restart();
    await drag(d.map.markers[0], [14, 14]);
    assert.deepEqual(await d.points(), [[[14, 14], [0, 5]]]);
});

// --- length of a line ---

/** The total that is shown for a line of 1.5 + 1.5 degrees latitude (333.585 km) when it is clicked with Ctrl. */
async function length(lang, ...lines) {
    const d = await Drawing.on({ shapes: [shape("polyline", "red", [0, 0], [1.5, 0], [3, 0])] }, "unit: km", ...lines);
    language.value = lang;
    await d.clickShape(0, "Control", "Meta");
    return obsidian.notices.at(-1).match(/Total: (.*)/)[1];
}
test("Ctrl and click shows the length of a line", async () => {
    assert.match(await length("en"), /^333\.6 km$/);
});

test("the length of a line is right in German", async () => {
    assert.match(await length("de"), /^333[.,]6 km$/);
});

test("the length of a line is right with a `distanceMultiplier`", async () => {
    assert.match(await length("en", "distanceMultiplier: 2"), /^(333\.6|667\.2|333\.6 \(667\.2\)) km$/);
});

// --- export ---

const EXPORT = "leaflet-control-save";
/** Exports the drawings under this name (null: without typing one). */
async function exportAs(d, name) {
    d.vault.app.workspace.activeFile = d.vault.file("Atlas/Map.md");
    await press(d.map, EXPORT);
    const { contentEl } = obsidian.modals.at(-1);
    if (name !== null) await setting(contentEl, "File Name")[0].enter(name);
    setting(contentEl)[0].click();
    await settle();
}
test("the drawings are exported as GeoJSON next to the note", async () => {
    const d = await Drawing.on({
        shapes: [shape("polyline", "red", [1, 2], [3, 4]), shape("polygon", "blue", [0, 0], [0, 10], [5, 10])]
    });
    await exportAs(d, "regions");
    const written = JSON.parse(d.vault.read("Atlas/regions.json"));
    const shapes = (written.features ?? written).map((feature) => feature.geometry);
    assert.deepEqual(shapes.sort((a, b) => (a.type < b.type ? -1 : 1)), [
        { type: "LineString", coordinates: [[2, 1], [4, 3]] },
        { type: "Polygon", coordinates: [[[0, 0], [10, 0], [10, 5], [0, 0]]] }
    ]);
});

test("other programs can read the export", async () => {
    const d = await Drawing.on({ shapes: [shape("polyline", "red", [1, 2], [3, 4])] });
    await exportAs(d, "regions");
    assert.equal(JSON.parse(d.vault.read("Atlas/regions.json")).type, "FeatureCollection");
});

test("the export does not overwrite an existing file", async () => {
    const d = await Drawing.on({ shapes: [shape("polyline", "red", [1, 2], [3, 4])] });
    d.vault.app.vault.add("Atlas/regions.json", '{"mine": true}');
    await exportAs(d, "regions");
    assert.equal(d.vault.read("Atlas/regions.json"), '{"mine": true}');
});

test("the export writes no file without a name", async () => {
    const d = await Drawing.on({ shapes: [shape("polyline", "red", [1, 2], [3, 4])] });
    await exportAs(d, null);
    assert.equal(d.vault.read("Atlas/undefined.json"), undefined);
});
