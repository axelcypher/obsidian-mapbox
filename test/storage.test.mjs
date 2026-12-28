// Markers, overlays and drawings that were set on a map: they have to be there again after a restart, and saving one
// map must not touch the others.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
    addMarker,
    circle,
    drag,
    drawCircle,
    edit,
    fire,
    mapNote,
    marker,
    markerType,
    obsidian,
    pick,
    popupText,
    press,
    savedMap,
    setting,
    settle,
    shownCircles,
    shownMarkers,
    start,
    wait
} from "./helpers.mjs";

const line = (...points) => ({
    type: "polyline",
    color: "#ff0000",
    arrows: false,
    reversed: false,
    vertices: points.map(([lat, lng], i) => ({ lat, lng, id: `v${i}`, targets: { vertexIds: [] } }))
});
/** A vault with the map "one" in Map.md and this data for it. */
const withMap = (saved = {}, ...lines) =>
    start({ notes: { "Map.md": mapNote("id: one", ...lines) }, data: { mapMarkers: [savedMap("one", saved)] } });

test("a marker set on the map is there again after a restart", async () => {
    let vault = await start({ notes: { "Map.md": mapNote("id: one") } });
    let page = await vault.open("Map.md");
    await addMarker(page.map, [51.5, 11.25]);
    await page.close();
    vault = await vault.restart();
    page = await vault.open("Map.md");
    assert.deepEqual(shownMarkers(page.map), [[51.5, 11.25]]);
});

test("everything about a marker survives a restart", async () => {
    const full = marker("a", [51, 11], {
        type: "city",
        link: "Note#Part",
        description: "Old town",
        minZoom: 2,
        maxZoom: 9,
        tooltip: "always",
        command: false,
        percent: [0.5, 0.25]
    });
    let vault = await start({
        notes: { "Map.md": mapNote("id: one", "defaultZoom: 5") },
        data: {
            markerIcons: [{ type: "city", iconName: "anchor", layer: false, transform: { size: 6, x: 0, y: -2 } }],
            mapMarkers: [savedMap("one", { markers: [full] })]
        }
    });
    const page = await vault.open("Map.md");
    await pick(page.map, "Default", [40, 10]);
    const [kept] = (await vault.savedMap("one")).markers;
    assert.deepEqual(kept, full);
});

test("a moved marker is saved where it was dropped", async () => {
    const vault = await withMap({ markers: [marker("a", [51, 11])] });
    const page = await vault.open("Map.md");
    await drag(page.map.markers[0], [52.5, 12.5]);
    assert.deepEqual((await vault.savedMap("one")).markers[0].loc, [52.5, 12.5]);
});

test("Delete Marker in the menu removes only this marker", async () => {
    const vault = await withMap({ markers: [marker("a", [51, 11]), marker("b", [52, 12])] });
    const page = await vault.open("Map.md");
    await pick(page.map.markers[0], "Delete Marker");
    assert.deepEqual(shownMarkers(page.map), [[52, 12]]);
    assert.deepEqual((await vault.savedMap("one")).markers.map((m) => m.id), ["b"]);
});

test("deleting in the dialog removes only this marker", async () => {
    const vault = await withMap({ markers: [marker("a", [51, 11]), marker("b", [52, 12])] });
    const page = await vault.open("Map.md");
    await edit(page.map.markers[1], (dialog) => setting(dialog)[0].click());
    assert.deepEqual(shownMarkers(page.map), [[51, 11]]);
    assert.deepEqual((await vault.savedMap("one")).markers.map((m) => m.id), ["a"]);
});

test("circles and drawings are there again after a restart", async () => {
    let vault = await withMap({
        overlays: [circle([51, 11], { radius: 25, unit: "km" })],
        shapes: [line([0, 0], [0, 10], [5, 10])]
    });
    let page = await vault.open("Map.md");
    await addMarker(page.map, [40, 10]);
    await page.close();
    vault = await vault.restart();
    page = await vault.open("Map.md");
    assert.deepEqual(shownCircles(page.map), [[51, 11, 25000]]);
    const [shape] = page.map.controller.flatShapes;
    assert.deepEqual(shape.leafletInstance.getLatLngs().map(({ lat, lng }) => [lat, lng]), [[0, 0], [0, 10], [5, 10]]);
});

test("saving a map leaves the entries of all other maps as they are", async () => {
    const other = savedMap("two", {
        markers: [marker("x", [1, 1], { link: "Note", description: "Text" })],
        overlays: [circle([2, 2])],
        shapes: [line([0, 0], [0, 10])],
        locked: true,
        lastAccessed: 5,
        files: ["Other.md"]
    });
    const vault = await start({
        notes: { "Map.md": mapNote("id: one"), "Other.md": mapNote("id: two") },
        data: { mapMarkers: [other] }
    });
    const page = await vault.open("Map.md");
    await addMarker(page.map, [51, 11]);
    await page.close();
    assert.deepEqual(await vault.savedMap("two"), other);
    assert.equal((await vault.savedMap("one")).markers.length, 1);
});

test("two maps in one note are saved separately", async () => {
    const vault = await start({ notes: { "Map.md": `${mapNote("id: one")}\n${mapNote("id: two")}` } });
    const page = await vault.open("Map.md");
    await addMarker(page.maps[0], [51, 11]);
    await addMarker(page.maps[1], [52, 12]);
    assert.deepEqual((await vault.savedMap("one")).markers[0].loc, [51, 11]);
    assert.deepEqual((await vault.savedMap("two")).markers[0].loc, [52, 12]);
});

test("opening and leaving a map changes nothing that is saved", async () => {
    const saved = { markers: [marker("a", [51, 11], { link: "Note" })], overlays: [circle([2, 2])] };
    const vault = await withMap(saved);
    const page = await vault.open("Map.md");
    await page.close();
    const { markers, overlays } = await vault.savedMap("one");
    assert.deepEqual(markers.map(({ id, loc, link }) => ({ id, loc, link })), [{ id: "a", loc: [51, 11], link: "Note" }]);
    assert.deepEqual(overlays, saved.overlays);
});

test("a map without objects gets no entry, and the last deleted object removes it", async () => {
    const vault = await start({ notes: { "Map.md": mapNote("id: one") } });
    const page = await vault.open("Map.md");
    assert.deepEqual((await vault.saved()).mapMarkers, []);
    await addMarker(page.map, [51, 11]);
    assert.equal((await vault.saved()).mapMarkers.length, 1);
    await pick(page.map.markers[0], "Delete Marker");
    assert.deepEqual((await vault.saved()).mapMarkers, []);
});

test("a block without an ID is reported, because its markers could not be saved", async () => {
    const vault = await start({ notes: { "Map.md": mapNote("lat: 51") } });
    await assert.rejects(vault.open("Map.md"), /ID required/);
    assert.match(obsidian.notices.join("\n"), /must have an ID/);
});

test("switching the plugin off keeps the saved map and shows the block instead", async () => {
    const vault = await withMap({ markers: [marker("a", [51, 11])] });
    const page = await vault.open("Map.md");
    await vault.plugin.onunload();
    assert.equal(page.view.contentEl.textContent, mapNote("id: one").trimEnd());
    assert.equal((await vault.savedMap("one")).markers.length, 1);
});

test("the saved map stays when its note is renamed or deleted while it is closed", async () => {
    const vault = await withMap({ markers: [marker("a", [51, 11])] });
    await vault.app.vault.rename(vault.file("Map.md"), "Atlas/World.md");
    await vault.app.vault.delete(vault.file("Atlas/World.md"));
    await settle();
    assert.equal((await vault.savedMap("one")).markers.length, 1);
});

test("the map is found again in a note that was renamed while it was closed", async () => {
    const vault = await withMap({ markers: [marker("a", [51, 11])] });
    await vault.app.vault.rename(vault.file("Map.md"), "World.md");
    const page = await vault.open("World.md");
    assert.deepEqual(shownMarkers(page.map), [[51, 11]]);
});

test("settings that this version does not know stay in data.json", async () => {
    const vault = await start({ data: { futureSetting: { a: 1 }, lat: 48 } });
    const { futureSetting, lat } = await vault.saved();
    assert.deepEqual({ futureSetting, lat }, { futureSetting: { a: 1 }, lat: 48 });
});

test("several changes in a row are written once, with the last state", async () => {
    const vault = await start({ notes: { "Map.md": mapNote("id: one") } });
    const page = await vault.open("Map.md");
    await wait(100);
    let writes = 0;
    const { adapter } = vault.app.vault;
    const write = adapter.write;
    adapter.write = (...args) => (writes++, write(...args));
    for (const lat of [10, 20, 30]) await addMarker(page.map, [lat, 0]);
    assert.equal((await vault.savedMap("one")).markers.length, 3);
    assert.equal(writes, 1);
});

test("a map can be locked, and stays locked", async () => {
    let vault = await withMap({ markers: [marker("a", [51, 11])] });
    let page = await vault.open("Map.md");
    assert.equal(page.map.markers[0].leafletInstance.dragging.enabled(), true);
    await press(page.map, "leaflet-control-lock");
    assert.equal(page.map.markers[0].leafletInstance.dragging.enabled(), false);
    assert.equal((await vault.savedMap("one")).locked, true);
    await page.close();
    vault = await vault.restart();
    page = await vault.open("Map.md");
    assert.equal(page.map.options.lock, true);
    assert.equal(page.map.markers[0].leafletInstance.dragging.enabled(), false);
});

// --- the same map in two places ---

const twoViews = async (saved, data) => {
    const vault = await start({
        notes: { "A.md": mapNote("id: one"), "B.md": mapNote("id: one") },
        data: { mapMarkers: [savedMap("one", saved)], ...data }
    });
    return { vault, first: await vault.open("A.md"), second: await vault.open("B.md") };
};

test("a marker set in one of two open views appears in the other one and is saved once", async () => {
    const { vault, first, second } = await twoViews();
    await addMarker(first.map, [51, 11]);
    assert.deepEqual(shownMarkers(second.map), [[51, 11]]);
    await addMarker(second.map, [52, 12]);
    assert.deepEqual(shownMarkers(first.map), [[51, 11], [52, 12]]);
    assert.deepEqual((await vault.savedMap("one")).markers.map((m) => m.loc), [[51, 11], [52, 12]]);
});

test("a marker moved in one view moves in the other one", async () => {
    const { vault, first, second } = await twoViews({ markers: [marker("a", [51, 11])] });
    first.map.markers[0].leafletInstance.setLatLng([50, 10]);
    await fire(first.map.markers[0], "drag");
    assert.deepEqual(shownMarkers(second.map), [[50, 10]]);
    await drag(first.map.markers[0], [52, 12]);
    assert.deepEqual(shownMarkers(second.map), [[52, 12]]);
    assert.deepEqual((await vault.savedMap("one")).markers[0].loc, [52, 12]);
});

test("a marker edited in one view is edited in the other one", async () => {
    const { vault, first, second } = await twoViews({ markers: [marker("a", [51, 11])] }, { markerIcons: [markerType("city")] });
    await edit(first.map.markers[0], async (dialog) => {
        await setting(dialog, "Marker Type")[0].enter("city");
        await setting(dialog, "Description")[0].enter("Old town");
        await setting(dialog, "Show Advanced Options")[0].enter(true);
        await setting(dialog, "Execute Command")[0].enter(true);
        await setting(dialog, "Command to Execute")[0].enter("daily");
        await setting(dialog, "Min Zoom")[0].enter("2");
        await setting(dialog, "Max Zoom")[0].enter("9");
    });
    const edited = { type: "city", description: "Old town", link: "daily", command: true, minZoom: 2, maxZoom: 9 };
    for (const m of [second.map.markers[0], (await vault.savedMap("one")).markers[0]]) {
        const { type, description, link, command, minZoom, maxZoom } = m;
        assert.deepEqual({ type, description, link, command, minZoom, maxZoom }, edited);
    }
});

test("the tooltip of a marker edited in one view changes in the other one", async () => {
    const { vault, first, second } = await twoViews({ markers: [marker("a", [51, 11], { description: "Old", tooltip: "hover" })] });
    const change = (tooltip, text) =>
        edit(first.map.markers[0], async (dialog) => {
            await setting(dialog, "Description")[0].enter(text);
            await setting(dialog, "Show Advanced Options")[0].enter(true);
            await setting(dialog, "Display Tooltip")[0].enter(tooltip);
        });
    await change("always", "New");
    assert.deepEqual([first, second].map(({ map }) => popupText(map)), ["New", "New"]);
    assert.equal((await vault.savedMap("one")).markers[0].tooltip, "always");
    await change("never", "New");
    assert.deepEqual([first, second].map(({ map }) => popupText(map)), ["", ""]);
    assert.equal(second.map.markers[0].tooltip, "never");
});

test("a marker deleted in the dialog of one view disappears in the other one", async () => {
    const { vault, first, second } = await twoViews({ markers: [marker("a", [51, 11]), marker("b", [52, 12])] });
    await edit(first.map.markers[0], (dialog) => setting(dialog)[0].click());
    assert.deepEqual(shownMarkers(second.map), [[52, 12]]);
    assert.deepEqual((await vault.savedMap("one")).markers.map((m) => m.id), ["b"]);
});

test("a circle drawn in the view opened first is saved", async () => {
    const { vault, first } = await twoViews({ markers: [marker("a", [51, 11])] });
    await drawCircle(first.map, [50, 10], [50, 12]);
    assert.equal((await vault.savedMap("one")).overlays.length, 1);
});

test("a drawing deleted in the view opened first is gone", async () => {
    const { vault, first } = await twoViews({ markers: [marker("a", [51, 11])], shapes: [line([0, 0], [0, 10])] });
    first.map.controller.removeShape(first.map.controller.flatShapes[0]);
    assert.deepEqual((await vault.savedMap("one")).shapes, []);
});

test("a marker deleted in the menu of the view opened first does not come back", async () => {
    const { vault, first } = await twoViews({ markers: [marker("a", [51, 11]), marker("b", [52, 12])] });
    await pick(first.map.markers[0], "Delete Marker");
    assert.deepEqual((await vault.savedMap("one")).markers.map((m) => m.id), ["b"]);
});

test("a circle drawn in one view appears in the other one and can be changed there", async () => {
    const { vault, first, second } = await twoViews();
    await drawCircle(first.map, [50, 10], [50, 12]);
    assert.deepEqual(shownCircles(second.map), shownCircles(first.map));
    await pick(second.map.overlays[0], "Delete Overlay", [50, 10]);
    assert.deepEqual(shownCircles(first.map), []);
    assert.equal(await vault.savedMap("one"), undefined);
});

test("circles and drawings of the code block stay when another view changes", async () => {
    const vault = await start({
        notes: { "A.md": mapNote("id: one"), "B.md": mapNote("id: one", "overlay: [red, [51, 11], 25 km]") }
    });
    const first = await vault.open("A.md");
    const second = await vault.open("B.md");
    await drawCircle(first.map, [50, 10], [50, 12]);
    assert.equal(shownCircles(second.map).length, 2);
    assert.equal((await vault.savedMap("one")).overlays.length, 1);
});

// --- changes to the note while the map is open ---

test("what is drawn after renaming the note of an open map is saved", async () => {
    const vault = await withMap({ markers: [marker("a", [51, 11])] });
    await (await openAndRename(vault)).close();
    const page = await vault.open("World.md");
    await drawCircle(page.map, [50, 10], [50, 12]);
    await page.close();
    assert.equal((await vault.savedMap("one")).overlays.length, 1);
});

test("a marker deleted after renaming the note of an open map stays deleted", async () => {
    const vault = await withMap({ markers: [marker("a", [51, 11]), marker("b", [52, 12])] });
    await (await openAndRename(vault)).close();
    const page = await vault.open("World.md");
    await pick(page.map.markers[0], "Delete Marker");
    await page.close();
    assert.deepEqual((await vault.savedMap("one")).markers.map((m) => m.id), ["b"]);
});
async function openAndRename(vault) {
    const page = await vault.open("Map.md");
    await vault.app.vault.rename(vault.file("Map.md"), "World.md");
    await settle();
    return page;
}

test("a marker set after renaming the note of an open map is saved", async () => {
    const vault = await withMap({ markers: [marker("a", [51, 11])] });
    await (await openAndRename(vault)).close();
    const page = await vault.open("World.md");
    await addMarker(page.map, [52, 12]);
    await page.close();
    assert.deepEqual((await vault.savedMap("one")).markers.map((m) => m.loc), [[51, 11], [52, 12]]);
});

for (const id of ["c++", "Map (north"]) {
    test(`a map called "${id}" is closed like any other`, async () => {
        const vault = await start({ notes: { "Map.md": mapNote(`id: ${id}`) } });
        const page = await vault.open("Map.md");
        await page.close();
        assert.equal(vault.plugin.maps.length, 0);
    });
}

test("a closed map no longer counts as open", async () => {
    const vault = await withMap();
    const page = await vault.open("Map.md");
    await page.close();
    assert.equal(vault.plugin.maps.length, 0);
});

// --- controls, map view ---

test("`noUI: true` shows the map without controls", async () => {
    const vault = await start({ notes: { "Map.md": mapNote("id: one", "noUI: true", "marker: default,51,11") } });
    const page = await vault.open("Map.md");
    assert.deepEqual(shownMarkers(page.map), [[51, 11]]);
    const controls = page.map.contentEl.querySelectorAll("div").map((d) => d.className).filter((c) => /leaflet-control( |$)/.test(c));
    assert.deepEqual(controls, ["leaflet-control-attribution leaflet-control"]);
});

test("`draw` in the block wins over the settings", async () => {
    for (const [line, enableDraw, expected] of [["draw: true", false, true], ["draw: false", true, false], ["lat: 1", true, true]]) {
        const vault = await start({ notes: { "Map.md": mapNote("id: one", line) }, data: { enableDraw } });
        const { map } = await vault.open("Map.md");
        assert.equal(map.contentEl.querySelector(".leaflet-control-draw") !== null, expected, line);
    }
});

test("`noUI: true` also shows a map with saved markers", async () => {
    const vault = await withMap({ markers: [marker("a", [51, 11])] }, "noUI: true");
    const page = await vault.open("Map.md");
    assert.deepEqual(shownMarkers(page.map), [[51, 11]]);
});

/** Opens the map view, which shows a map without a note. */
async function openMapView(vault) {
    const leaf = { app: vault.app };
    leaf.view = vault.plugin.views["obsidian-leaflet-map-view"](leaf);
    vault.app.workspace.leaves.push(leaf);
    vault.app.workspace.activeView = leaf.view;
    leaf.view.load();
    await leaf.view.onOpen();
    await wait(500);
    return leaf.view;
}

test("a marker set in the map view is saved", async () => {
    const vault = await start({ data: { mapViewParameters: { id: "one" } } });
    const view = await openMapView(vault);
    await addMarker(view.renderer.map, [51, 11]);
    assert.deepEqual((await vault.savedMap("one"))?.markers.map((m) => m.loc), [[51, 11]]);
});

test("the map view also saves without any parameters", async () => {
    let vault = await start();
    await addMarker((await openMapView(vault)).renderer.map, [51, 11]);
    await vault.saved();
    vault = await vault.restart();
    assert.deepEqual(shownMarkers((await openMapView(vault)).renderer.map), [[51, 11]]);
});

test("the map view keeps in step with the map in a note", async () => {
    const vault = await withMap({ markers: [marker("a", [51, 11])] });
    vault.plugin.data.mapViewParameters = { id: "one" };
    const page = await vault.open("Map.md");
    const view = await openMapView(vault);
    await addMarker(view.renderer.map, [52, 12]);
    await drawCircle(view.renderer.map, [50, 10], [50, 12]);
    assert.deepEqual(shownMarkers(page.map), [[51, 11], [52, 12]]);
    assert.equal(shownCircles(page.map).length, 1);
});

test("a map view that was closed or got other parameters no longer counts as open", async () => {
    const vault = await start({ data: { mapViewParameters: { id: "one" } } });
    const view = await openMapView(vault);
    vault.plugin.data.mapViewParameters = { id: "two" };
    view.update();
    await wait(500);
    assert.deepEqual(vault.plugin.maps.map((m) => m.id), ["two"]);
    await addMarker(view.renderer.map, [51, 11]);
    await view.onClose();
    assert.equal(vault.plugin.maps.length, 0);
    assert.deepEqual((await vault.savedMap("two")).markers.map((m) => m.loc), [[51, 11]]);
});

// --- locking ---

test("`lock: true` locks a map without saved objects", async () => {
    const vault = await start({ notes: { "Map.md": mapNote("id: one", "lock: true") } });
    assert.equal((await vault.open("Map.md")).map.options.lock, true);
});

test("`lock: true` locks a map that was never locked by hand", async () => {
    const vault = await withMap({ markers: [marker("a", [51, 11])] }, "lock: true");
    assert.equal((await vault.open("Map.md")).map.options.lock, true);
});

test("the lock of a map without objects is remembered", async () => {
    let vault = await start({ notes: { "Map.md": mapNote("id: one") } });
    const page = await vault.open("Map.md");
    await press(page.map, "leaflet-control-lock");
    await page.close();
    vault = await vault.restart();
    assert.equal((await vault.open("Map.md")).map.options.lock, true);
});

test("without `lock: true` in the block the map is open again", async () => {
    const vault = await withMap({ markers: [marker("a", [51, 11])] }, "lock: true");
    const page = await vault.open("Map.md");
    await wait(200);
    await page.close();
    assert.equal((await vault.savedMap("one")).locked, false);
});

// --- data of older versions ---

test("settings of older versions are taken over", async () => {
    const { displayMarkerTooltips, defaultMarker, mapMarkers } = await (
        await start({
            data: { displayMarkerTooltips: false, defaultMarker: {}, mapMarkers: [savedMap("one", { markers: [marker("a", [1, 1])] })] }
        })
    ).saved();
    assert.equal(displayMarkerTooltips, "never");
    assert.equal(defaultMarker.iconName, "map-marker");
    assert.equal(mapMarkers.length, 1);
});

test("a map saved before there were drawings still opens", async () => {
    const { shapes, ...old } = savedMap("one", { markers: [marker("a", [51, 11])] });
    const vault = await start({ notes: { "Map.md": mapNote("id: one") }, data: { mapMarkers: [old] } });
    assert.deepEqual(shownMarkers((await vault.open("Map.md")).map), [[51, 11]]);
});

test("an empty entry of an older version does not keep everything else from being saved", async () => {
    const vault = await start({ data: { lat: 48, mapMarkers: [{ id: "old", files: [], lastAccessed: 0, markers: [] }] } });
    const { lat, previousVersion } = await vault.saved();
    assert.deepEqual({ lat, previousVersion }, { lat: 48, previousVersion: vault.plugin.manifest.version });
});

test("a saved circle without `mutable` is not dropped", async () => {
    const { mutable, ...old } = circle([51, 11]);
    const vault = await withMap({ overlays: [old], markers: [marker("a", [50, 10])] });
    const page = await vault.open("Map.md");
    await addMarker(page.map, [52, 12]);
    assert.equal((await vault.savedMap("one")).overlays.length, 1);
});
