// The layers of a map: images, tile servers, images laid over it, and the part that is shown first.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
    L,
    addMarker,
    circle,
    edit,
    mapNote,
    marker,
    markerType,
    note,
    obsidian,
    pick,
    press,
    savedMap,
    setZoom,
    setting,
    settle,
    shownCircles,
    shownMarkers,
    start
} from "./helpers.mjs";

const BOUNDS = "bounds: [[0, 0], [100, 100]]";
const TILES = "https://tiles.example.test/{z}/{x}/{y}.png";
/** Layers are saved like this. */
const layerOf = (image) => encodeURIComponent(image);

/** A vault with two images, a town and one map that has these markers and circles. */
const vaultWith = (lines, markers = [], { overlays, ...more } = {}) =>
    start({
        notes: { "Map.md": mapNote("id: one", ...lines), "Town.md": note("location: [25, 75]", "size: 100 km"), "a.png": "", "b.png": "" },
        data: { markerIcons: [], mapMarkers: [savedMap("one", { markers, overlays })], ...more }
    });
const openMap = async (...args) => (await (await vaultWith(...args)).open("Map.md")).map;

/** Addresses of the images or tiles that Leaflet shows. */
function pictures(map) {
    const urls = [];
    map.leafletInstance.eachLayer((l) => (l instanceof L.ImageOverlay || l instanceof L.TileLayer) && urls.push(l._url));
    return urls;
}
const layerNames = (map) => map.contentEl.querySelectorAll("label").map((l) => l.textContent.trim());
/** Clicks a layer in the box at the top right. */
async function choose(map, name) {
    map.contentEl.querySelectorAll("label").find((l) => l.textContent.trim() === name).querySelector("input").click();
    await settle();
}

// --- images ---

test("every image is a layer with its own markers and circles", async () => {
    const lines = ["image:", "  - [[a.png|North]]", "  - [[b.png]]", BOUNDS, "unit: meters"];
    const circles = [circle([40, 40], { radius: 5, unit: "meters", layer: layerOf("[[b.png]]") })];
    let vault = await vaultWith(lines, [
        marker("a", [10, 10], { layer: layerOf("[[a.png|North]]") }),
        marker("b", [20, 20], { layer: layerOf("[[b.png]]") })
    ], { overlays: circles });
    let { map } = await vault.open("Map.md");
    assert.deepEqual(layerNames(map), ["North", "Layer 2"]);
    const shown = () => [pictures(map), shownMarkers(map), shownCircles(map)];
    assert.deepEqual(shown(), [["app://local/a.png"], [[10, 10]], []]);
    await choose(map, "Layer 2");
    assert.deepEqual(shown(), [["app://local/b.png"], [[20, 20]], [[40, 40, 5]]]);
    await choose(map, "North");
    assert.deepEqual(shown(), [["app://local/a.png"], [[10, 10]], []]);
    await choose(map, "Layer 2");
    await addMarker(map, [30, 30]);
    await vault.saved();
    vault = await vault.restart();
    ({ map } = await vault.open("Map.md"));
    assert.deepEqual(shown(), [["app://local/a.png"], [[10, 10]], []]);
    await choose(map, "Layer 2");
    assert.deepEqual(shown(), [["app://local/b.png"], [[20, 20], [30, 30]], [[40, 40, 5]]]);
});

for (const [change, image] of [["was renamed", "[[c.png]]"], ["got a name for the list of layers", "[[a.png|North]]"]]) {
    test(`markers are still shown after the image ${change}`, async () => {
        const vault = await vaultWith([`image: ${image}`, BOUNDS], [marker("a", [10, 10], { layer: layerOf("[[a.png]]") })]);
        vault.app.vault.add("c.png", "");
        assert.deepEqual(shownMarkers((await vault.open("Map.md")).map), [[10, 10]]);
    });
}

test("an image with a percent sign in its name is shown", async () => {
    const vault = await vaultWith(["image: [[Plan 100%.png]]", BOUNDS]);
    vault.app.vault.add("Plan 100%.png", "");
    assert.equal(pictures((await vault.open("Map.md")).map).length, 1);
});

test("markers on an image with a percent sign in its name are still there after a restart", async () => {
    let vault = await vaultWith(["image: [[Plan 100%.png]]", BOUNDS]);
    vault.app.vault.add("Plan 100%.png", "");
    const page = await vault.open("Map.md");
    await addMarker(page.map, [10, 10]);
    await page.close();
    vault = await vault.restart();
    assert.deepEqual(shownMarkers((await vault.open("Map.md")).map), [[10, 10]]);
});

/** Runs something that leaves a failed promise behind, which would fail the test. */
async function withFailure(action) {
    const listeners = process.listeners("unhandledRejection");
    process.removeAllListeners("unhandledRejection").on("unhandledRejection", () => {});
    try {
        return await action();
    } finally {
        process.removeAllListeners("unhandledRejection");
        for (const listener of listeners) process.on("unhandledRejection", listener);
    }
}
test("the markers of a map stay saved while its image is missing", async () => {
    const saved = marker("a", [10, 10], { layer: layerOf("[[gone.png]]") });
    const vault = await vaultWith(["image: [[gone.png]]", BOUNDS], [saved]);
    await withFailure(async () => {
        const page = await vault.open("Map.md");
        assert.deepEqual(pictures(page.map), []);
        await page.close();
    });
    assert.match(obsidian.notices.join("\n"), /issue getting the image dimensions/);
    assert.deepEqual((await vault.savedMap("one")).markers.map((m) => [m.id, m.loc, m.layer]), [["a", [10, 10], saved.layer]]);
});

test("a missing image does not hide the other images of the map", async () => {
    const map = await openMap(["image:", "  - [[gone.png]]", "  - [[b.png]]", BOUNDS]);
    assert.deepEqual(pictures(map), ["app://local/b.png"]);
});

// --- tile servers ---

test("tile servers are layers next to the default one, or replace it", async () => {
    const usual = TILES.replace("tiles", "usual");
    let map = await openMap([`tileServer: ${TILES}|Hiking`], [marker("a", [10, 10])], { defaultTileDark: usual });
    assert.deepEqual(layerNames(map), ["Tile Server", "Hiking"]);
    assert.deepEqual([pictures(map), shownMarkers(map)], [[usual], [[10, 10]]]);
    await choose(map, "Hiking");
    assert.deepEqual([pictures(map), shownMarkers(map)], [[TILES], []]);
    map = await openMap([`tileServer: ${TILES}`, "osmLayer: false"]);
    assert.deepEqual(pictures(map), [TILES]);
});

test("a marker on another tile server is shown again after a restart", async () => {
    const vault = await vaultWith([`tileServer: ${TILES}`, "osmLayer: false"]);
    const page = await vault.open("Map.md");
    await addMarker(page.map, [30, 30]);
    assert.deepEqual(shownMarkers(page.map), [[30, 30]]);
    await page.close();
    assert.deepEqual(shownMarkers((await (await vault.restart()).open("Map.md")).map), [[30, 30]]);
});

test("a marker of an image that is no longer in the block is shown, but keeps its layer", async () => {
    const layer = layerOf("[[old.png]]");
    const vault = await vaultWith(["image: [[a.png]]", BOUNDS], [marker("a", [10, 10], { layer })]);
    const { map } = await vault.open("Map.md");
    assert.deepEqual(shownMarkers(map), [[10, 10]]);
    await addMarker(map, [20, 20]);
    assert.deepEqual((await vault.savedMap("one")).markers.map((m) => m.layer), [layer, layerOf("[[a.png]]")]);
});

test("tiles laid over the map are on from the start or can be switched on", async () => {
    const map = await openMap(["tileOverlay:", `  - ${TILES}|Railways|on`, `  - ${TILES.replace("tiles", "sea")}|Sea marks`]);
    assert.deepEqual(layerNames(map), ["Tile Server", "Railways", "Sea marks"]);
    assert.deepEqual(pictures(map).slice(1), [TILES]);
    await choose(map, "Sea marks");
    assert.equal(pictures(map).length, 3);
});

test("HTML in the name of a layer is shown as text", async () => {
    const map = await openMap([`tileServer: ${TILES}|<b>Hiking</b>`]);
    assert.deepEqual(layerNames(map), ["Tile Server", "<b>Hiking</b>"]);
});

// --- images laid over the map ---

test("an image is laid over a map at its place and can be switched on", async () => {
    const map = await openMap(["imageOverlay:", "  - [ [[a.png|Old plan]], [20, 30], [10, 40] ]"], [marker("a", [10, 10])]);
    assert.deepEqual(layerNames(map), ["Tile Server", "Old plan"]);
    assert.deepEqual(shownMarkers(map), [[10, 10]]);
    await choose(map, "Old plan");
    let bounds;
    map.leafletInstance.eachLayer((l) => l instanceof L.ImageOverlay && (bounds = l.getBounds().toBBoxString()));
    assert.equal(bounds, "30,10,40,20");
});

test("without a place the image covers an image map completely", async () => {
    const map = await openMap(["image: [[a.png]]", BOUNDS, "imageOverlay:", "  - [ [[b.png|Winter]] ]"]);
    await choose(map, "Winter");
    const bounds = [];
    map.leafletInstance.eachLayer((l) => l instanceof L.ImageOverlay && bounds.push(l.getBounds().toBBoxString()));
    assert.deepEqual(bounds, ["0,0,100,100", "0,0,100,100"]);
});

test("without a place the image covers the first view of a real map", async () => {
    const map = await openMap(["imageOverlay:", "  - [ [[a.png|Old plan]] ]"], [marker("a", [10, 10])]);
    assert.deepEqual(shownMarkers(map), [[10, 10]]);
});

test("a map is shown although an image laid over it is missing", async () => {
    const map = await openMap(["imageOverlay:", "  - [ [[gone.png]], [20, 30], [10, 40] ]"], [marker("a", [10, 10])]);
    assert.deepEqual(shownMarkers(map), [[10, 10]]);
});

// --- first view ---

for (const [description, lines, centre, zoom] of [
    ["the place in the block", ["lat: 25", "long: 75", "defaultZoom: 3"], [25, 75], 3],
    ["the place in a note", ["coordinates: [[Town]]", "defaultZoom: 3"], [25, 75], 3],
    ["two coordinates", ["coordinates: [25, 75]", "defaultZoom: 3"], [25, 75], 3],
    ["the place and size in a note", ["coordinates: [[Town]]", "zoomTag: size", "unit: km"], [25, 75], 8],
    ["the place in the settings without one in the block", [], [5, 6], 5],
    ["the place in the settings when the note is missing", ["coordinates: [[Gone]]"], [5, 6], 5],
    ["the place on an image map with bounds", ["image: [[a.png]]", BOUNDS, "lat: 25", "long: 75", "defaultZoom: 3"], [25, 75], 3],
    ["all markers", ["showAllMarkers: true", "marker: default, 40, 40"], [40, 40], 10]
]) {
    test(`a map starts with ${description}`, async () => {
        const { leafletInstance } = await openMap(lines, [], { lat: 5, long: 6 });
        const { lat, lng } = leafletInstance.getCenter();
        // Leaflet moves in whole pixels.
        const near = 360 / 256 / 2 ** zoom;
        assert.ok(Math.abs(lat - centre[0]) <= near && Math.abs(lng - centre[1]) <= near, `starts at ${lat}, ${lng}`);
        assert.equal(leafletInstance.getZoom(), zoom);
    });
}

test("`showAllMarkers` shows the whole world as long as there is no marker", async () => {
    const { leafletInstance } = await openMap(["showAllMarkers: true"]);
    assert.ok(leafletInstance.getBounds().contains([[-60, -170], [60, 170]]));
});

test("on an image map without bounds the place is a percentage from the top left corner", async () => {
    const { leafletInstance, currentLayer } = await openMap(["image: [[a.png]]", "lat: 25", "long: 75", "defaultZoom: 9"]);
    const bounds = currentLayer.getBounds();
    const { lat, lng } = leafletInstance.getCenter();
    assert.equal(Math.round(((bounds.getNorth() - lat) / (bounds.getNorth() - bounds.getSouth())) * 100), 25);
    assert.equal(Math.round(((lng - bounds.getWest()) / (bounds.getEast() - bounds.getWest())) * 100), 75);
});

// --- hiding marker types ---

/** Opens the box that hides marker types; `press` clicks a type or one of the buttons in it. */
async function typeFilter(map) {
    await press(map, "leaflet-control-expandable");
    const types = map.contentEl.querySelectorAll("div").filter((d) => d.className === "input-item");
    const buttons = map.contentEl.querySelectorAll("button");
    return (name) => (buttons.find((b) => b.textContent === name) ?? types.find((d) => d.textContent === name).querySelector("input")).click();
}
const CITY = { markerIcons: [markerType("city")] };

test("a hidden marker type disappears from the map but stays saved", async () => {
    const vault = await vaultWith([], [marker("a", [10, 10], { type: "city" }), marker("b", [20, 20])], CITY);
    const { map } = await vault.open("Map.md");
    const press = await typeFilter(map);
    press("City");
    assert.deepEqual(shownMarkers(map), [[20, 20]]);
    await pick(map, "Default", [30, 30]);
    assert.deepEqual((await vault.savedMap("one")).markers.map((m) => m.loc), [[10, 10], [20, 20], [30, 30]]);
    press("City");
    assert.deepEqual(shownMarkers(map), [[10, 10], [20, 20], [30, 30]]);
});

test("all marker types can be hidden and shown at once, with the circles of their notes", async () => {
    const vault = await vaultWith(["markerFile: [[Harbour]]"], [marker("a", [10, 10])], CITY);
    vault.app.vault.add("Harbour.md", note("location: [30, 30]", "mapmarker: city", "mapoverlay: [red, [31, 31], 5 km]"));
    const { map } = await vault.open("Map.md");
    const press = await typeFilter(map);
    const shown = () => [shownMarkers(map), shownCircles(map)];
    const ticks = () => map.contentEl.querySelectorAll(".input-item input").map((box) => box.checked);
    const all = [[[10, 10], [30, 30]], [[31, 31, 5000]]];
    assert.deepEqual(shown(), all);
    press("None");
    assert.deepEqual([...shown(), ticks()], [[], [], [false, false]]);
    press("All");
    assert.deepEqual([...shown(), ticks()], [...all, [true, true]]);
    press("City");
    assert.deepEqual(shown(), [[[10, 10]], []]);
});

test("all markers can still be brought into view after one of them got another type", async () => {
    const vault = await vaultWith([], [marker("a", [10, 10]), marker("b", [12, 12]), marker("c", [40, 40])], CITY);
    const { map } = await vault.open("Map.md");
    await edit(map.markers[0], (dialog) => setting(dialog, "Marker Type")[0].enter("city"));
    await press(map, "leaflet-control-zoom-markers");
    const inView = shownMarkers(map).filter((place) => map.leafletInstance.getBounds().contains(place));
    assert.deepEqual(inView, [[10, 10], [12, 12], [40, 40]]);
});

const zoomed = async () => {
    const { map } = await (await vaultWith(["defaultZoom: 5"], [marker("a", [10, 10], { type: "city", minZoom: 4 })], CITY)).open("Map.md");
    const press = await typeFilter(map);
    press("City");
    for (const zoom of [3, 5]) await setZoom(map, zoom);
    return { map, press };
};
test("a hidden marker type stays hidden when the zoom changes", async () => {
    assert.deepEqual(shownMarkers((await zoomed()).map), []);
});

test("a marker type comes back with all its markers, also after a change of the zoom", async () => {
    const { map, press } = await zoomed();
    press("City");
    assert.deepEqual(shownMarkers(map), [[10, 10]]);
});
