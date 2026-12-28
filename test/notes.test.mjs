// Markers and circles that come from the properties of other notes, and what happens when those notes change.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
    fire,
    mapNote,
    markerType,
    note,
    obsidian,
    setZoom,
    settle,
    shownCircles,
    shownMarkers,
    start
} from "./helpers.mjs";

/** The part of the index of the Dataview plugin that is used, for the tags and links of notes. */
function dataview(app, { tags = {}, links = {} }) {
    const withTag = (tag) => new Set(Object.keys(tags).filter((path) => tags[path].includes(tag)));
    const from = new Map(Object.entries(links).map(([path, to]) => [path, new Set(to)]));
    const to = new Map();
    for (const [path, targets] of from) for (const t of targets) to.set(t, (to.get(t) ?? new Set()).add(path));
    app.plugins.plugins.dataview = {
        index: { tags: { getInverse: withTag, get: (path) => new Set(tags[path]) }, links: { map: from, invMap: to } }
    };
}

/** Opens Maps/Map.md with this block in a vault with these notes; `index` is what Dataview knows about them. */
async function openMap(block, notes = {}, { index, data } = {}) {
    const vault = await start({
        notes: { "Maps/Map.md": mapNote("id: one", ...[block].flat()), ...notes },
        data: { markerIcons: [markerType("city"), markerType("port", { tags: ["harbour"] })], mapMarkers: [], ...data }
    });
    if (index) dataview(vault.app, index);
    const { map } = await vault.open("Maps/Map.md");
    return { vault, map };
}
const at = (lat, lng = 0, ...more) => note(`location: [${lat}, ${lng}]`, ...more);
const latitudes = ({ map }) => shownMarkers(map).map(([lat]) => lat);
const details = ({ map }) =>
    map.markers.map(({ type, latLng: { lat, lng }, link, description, minZoom, maxZoom }) => ({
        type, loc: [lat, lng], link, description, minZoom, maxZoom
    }));

test("`location`, `mapmarker` and `mapzoom` of a note make a marker that opens it", async () => {
    const town = at(51, 11, "mapmarker: city", "mapzoom: [2, 12]");
    const { vault, map } = await openMap("markerFile: [[Town]]", { "Places/Town.md": town });
    assert.deepEqual(details({ map }), [
        { type: "city", loc: [51, 11], link: "Town", description: null, minZoom: 2, maxZoom: 12 }
    ]);
    await fire(map.markers[0], "click");
    assert.deepEqual(vault.app.workspace.opened.map((o) => o.link), ["Town"]);
});

test("a note can have several locations, also as text and in percent signs", async () => {
    const town = note("location:", "  - [51, 11]", '  - ["52.5", "-12.5"]', '  - ["53%", "13%"]');
    assert.deepEqual(shownMarkers((await openMap("markerFile: [[Town]]", { "Town.md": town })).map), [
        [51, 11], [52.5, -12.5], [53, 13]
    ]);
});

test("`mapmarkers` of a note make markers with type, description and zoom limits", async () => {
    const town = note("mapmarkers:", "  - [city, [51, 11], Market, 2, 12]", "  - [port, [52, 12]]");
    const [market, quay] = details(await openMap("markerFile: [[Town]]", { "Town.md": town }));
    assert.deepEqual(market, { type: "city", loc: [51, 11], link: "Town", description: "Market", minZoom: 2, maxZoom: 12 });
    assert.deepEqual([quay.type, quay.loc, quay.minZoom, quay.maxZoom], ["port", [52, 12], null, null]);
});

test("`mapoverlay` of a note makes circles, with or without a description", async () => {
    const wood = note("mapoverlay:", "  - [red, [51, 11], 5 km, Old wood]", "  - [green, [52, 12], 300 m]");
    const { map } = await openMap("markerFile: [[Wood]]", { "Wood.md": wood });
    assert.deepEqual(shownCircles(map), [[51, 11, 5000], [52, 12, 300]]);
    assert.deepEqual(map.overlays.map(({ data }) => [data.color, data.desc]), [["red", "Old wood"], ["green", "Wood overlay"]]);
});

test("`overlayTag` makes a circle of this property around the location of a note", async () => {
    const { map } = await openMap(["markerFile: [[Tower]]", "overlayTag: range", "overlayColor: green"], {
        "Tower.md": at(51, 11, "range: 5 km")
    });
    assert.deepEqual(shownCircles(map), [[51, 11, 5000]]);
    assert.deepEqual([map.overlays[0].data.color, map.overlays[0].data.desc], ["green", "Tower: range"]);
});

test("notes without a location are left out", async () => {
    const notes = { "Places/A.md": at(1), "Places/B.md": "Text only\n", "Places/C.md": note("title: C"), "Places/D.png": "" };
    assert.deepEqual(latitudes(await openMap("markerFolder: Places", notes)), [1]);
});

const TREE = { "Places/A.md": at(1), "Places/Sub/B.md": at(2), "Places/Sub/Deep/C.md": at(3), "Other/X.md": at(9), "Maps/M.md": at(5) };
for (const [folder, expected] of Object.entries({
    Places: [1, 2, 3],
    "Places/": [1, 2],
    "Places/Sub": [2, 3],
    "./": [5]
})) {
    test(`\`markerFolder: ${folder}\` takes the notes of this folder, as deep as asked for`, async () => {
        assert.deepEqual(latitudes(await openMap(`markerFolder: ${folder}`, TREE)), expected);
    });
}

const INDEX = {
    tags: { "A.md": ["#city"], "B.md": ["#city", "#port"], "C.md": ["#port"], "Places/D.md": ["#harbour"] },
    links: { "A.md": ["B.md", "C.md"], "C.md": ["B.md"] }
};
const TAGGED = { "A.md": at(1), "B.md": at(2), "C.md": at(3), "Places/D.md": at(4) };
for (const [name, block, expected] of [
    ["one tag", ["markerTag: city"], [1, 2]],
    ["a list of tags: any of them", ["markerTag:", "  - city", "  - port"], [1, 2, 3]],
    ["a list in a list: all of them", ["markerTag:", "  - [city, port]"], [2]],
    ["several lines: any of them", ["markerTag: city", "markerTag: port"], [1, 2, 3]],
    ["several lines with several tags: all of a line", ["markerTag: city, port", "markerTag: harbour"], [2, 4]],
    ["`filterTag` on a list of notes", ["markerFolder: Places", "markerTag: city", "filterTag: port"], [2]],
    ["`linksTo`", ["linksTo: [[B]]"], [1, 3]],
    ["`linksFrom`", ["linksFrom: [[A]]"], [2, 3]],
    ["a note that fits twice only once", ["markerTag: harbour", "markerFolder: Places"], [4]]
]) {
    test(`notes are found with Dataview: ${name}`, async () => {
        assert.deepEqual(latitudes(await openMap(block, TAGGED, { index: INDEX })), expected);
    });
}

test("`markerTag: a, b` in one line finds the notes with both tags", async () => {
    assert.deepEqual(latitudes(await openMap("markerTag: city, port", TAGGED, { index: INDEX })), [2]);
});

test("a note without `mapmarker` gets the marker type of one of its tags", async () => {
    const { map } = await openMap("markerFolder: Places", TAGGED, { index: INDEX });
    assert.equal(map.markers[0].type, "port");
});

test("without Dataview the map appears, with a hint about what does not work", async () => {
    const { map } = await openMap(["markerTag: city", "marker: default,51,11"], TAGGED);
    assert.deepEqual(shownMarkers(map), [[51, 11]]);
    assert.match(obsidian.notices.join("\n"), /only be used with the Dataview plugin/);
});

test("`coordinates` centers the map on a note, and `zoomTag` zooms to its distance", async () => {
    const notes = { "Town.md": at(51, 11, "around: 50 km") };
    const { map } = await openMap(["coordinates: [[Town]]", "zoomTag: around"], notes);
    assert.deepEqual([...map.initialCoords], [51, 11]);
    const { lat, lng } = map.leafletInstance.getCenter();
    assert.deepEqual([Math.round(lat * 10) / 10, Math.round(lng * 10) / 10], [51, 11]);
    assert.equal(map.zoomDistance, 50000);
});

test("`zoomTag` counts in the scale of an image map", async () => {
    const block = ["image: [[map.png]]", "bounds: [[0, 0], [100, 100]]", "unit: meters", "scale: 2", "coordinates: [[Town]]", "zoomTag: around"];
    const { map } = await openMap(block, { "map.png": "", "Town.md": at(51, 11, "around: 50 m") });
    assert.equal(map.zoomDistance, 25);
});

test("a place that cannot be read is left out with a hint", async () => {
    const opened = await openMap("markerFolder: Places", { "Places/A.md": note("location: [north, west]"), "Places/B.md": at(2) });
    assert.deepEqual(latitudes(opened), [2]);
    assert.match(obsidian.notices.join("\n"), /Could not parse location in A/);
});

// --- one bad property ---

for (const [name, block, notes = {}] of [
    ["a note in `markerFile` that does not exist", ["markerFile:", "  - [[Town]]", "  - [[Gone]]"], { "Town.md": at(51, 11) }],
    ["a `location` that is a single number", ["markerFile: [[Town]]"], { "Town.md": note("location: 51") }],
    ["a `mapmarkers` that is text", ["markerFile: [[Town]]"], { "Town.md": note("mapmarkers: later") }],
    ["a `mapmarkers` entry without a place", ["markerFile: [[Town]]"], { "Town.md": note("mapmarkers:", "  - [city]") }],
    ["a `mapoverlay` without a unit", ["markerFile: [[Town]]"], { "Town.md": note("mapoverlay: [red, [51, 11], 500]") }],
    ["an `overlayTag` that is a number", ["markerFile: [[Town]]", "overlayTag: size"], { "Town.md": at(51, 11, "size: 500") }],
    ["a `zoomTag` without a number", ["coordinates: [[Town]]", "zoomTag: around"], { "Town.md": at(51, 11, "around: close") }],
    ["an unknown command", ["commandMarker: default,51,11,No such command"]],
    ["an unknown unit", ["overlay: [red, [51, 11], 5 leagues]"]]
]) {
    test(`the map appears in spite of ${name}`, async () => {
        const { map } = await openMap(["marker: default,1,1", ...block], notes);
        assert.ok(latitudes({ map }).includes(1));
    });
}

test("`location` as text gives the right place or a hint", async () => {
    const { map } = await openMap("markerFile: [[Town]]", { "Town.md": note('location: "16.08, -52.8"') });
    if (map.markers.length) assert.deepEqual(shownMarkers(map), [[16.08, -52.8]]);
    else assert.match(obsidian.notices.join("\n"), /Could not parse location in Town/);
});

test("a location with a height is still read, one with decimal commas is not guessed", async () => {
    const notes = { "Places/A.md": note("location: [51, 11, 300]"), "Places/B.md": note('location: "51,5, 11,5"') };
    const { map } = await openMap("markerFolder: Places", notes);
    assert.deepEqual(shownMarkers(map), [[51, 11]]);
    assert.match(obsidian.notices.join("\n"), /Could not parse location in B/);
});

// --- changes while the map is open ---

test("a marker follows the location of its note", async () => {
    const { vault, map } = await openMap("markerFile: [[Town]]", { "Town.md": at(51, 11) });
    await vault.write("Town.md", at(52, 12));
    assert.deepEqual(shownMarkers(map), [[52, 12]]);
    assert.deepEqual((await vault.saved()).mapMarkers, []);
});

test("a marker follows the type of its note", async () => {
    const { vault, map } = await openMap("markerFile: [[Town]]", { "Town.md": at(51, 11, "mapmarker: city") });
    await vault.write("Town.md", at(51, 11, "mapmarker: port"));
    assert.equal(map.markers[0].type, "port");
});

test("a marker still opens its note after that was renamed", async () => {
    const { vault, map } = await openMap("markerFile: [[Town]]", { "Town.md": at(51, 11) });
    await vault.app.vault.rename(vault.file("Town.md"), "City.md");
    await settle();
    assert.equal(map.markers[0].link, "City");
});

test("the marker and circle of a deleted note disappear", async () => {
    const { vault, map } = await openMap("markerFolder: Places", {
        "Places/A.md": at(51, 11, "mapoverlay:", "  - [red, [51, 11], 5 km]"),
        "Places/B.md": at(52, 12)
    });
    assert.equal(shownCircles(map).length, 1);
    await vault.app.vault.delete(vault.file("Places/A.md"));
    await settle();
    assert.deepEqual(shownMarkers(map), [[52, 12]]);
    assert.deepEqual(shownCircles(map), []);
});

test("changes of other notes leave the markers alone", async () => {
    const { vault, map } = await openMap("markerFile: [[Town]]", { "Town.md": at(51, 11), "Other.md": at(1, 1) });
    await vault.write("Other.md", at(2, 2));
    await vault.app.vault.delete(vault.file("Other.md"));
    await settle();
    assert.deepEqual(shownMarkers(map), [[51, 11]]);
});

test("the circles in a list of `mapoverlay` follow their note", async () => {
    const wood = (lat) => note("mapoverlay:", `  - [red, [${lat}, 11], 5 km]`);
    const { vault, map } = await openMap("markerFile: [[Wood]]", { "Wood.md": wood(51) });
    await vault.write("Wood.md", wood(52));
    assert.deepEqual(shownCircles(map), [[52, 11, 5000]]);
});

test("a single marker in `mapmarkers` follows its note", async () => {
    const town = (lat, text) => note("mapmarkers:", `  - [city, [${lat}, 0], ${text}]`);
    const opened = await openMap("markerFile: [[Town]]", { "Town.md": town(1, "Market") });
    await opened.vault.write("Town.md", town(2, "Old market"));
    assert.deepEqual(latitudes(opened), [2]);
    assert.deepEqual(details(opened).map((m) => [m.type, m.link, m.description]), [["city", "Town", "Old market"]]);
});

const two = (...places) => note("mapmarkers:", ...places.map((lat) => `  - [city, [${lat}, 0]]`));
test("the markers in `mapmarkers` follow their note", async () => {
    const opened = await openMap("markerFile: [[Town]]", { "Town.md": two(1, 2) });
    await opened.vault.write("Town.md", two(3, 4));
    assert.deepEqual(latitudes(opened), [3, 4]);
});

test("the markers in `mapmarkers` of a deleted note disappear", async () => {
    const opened = await openMap("markerFile: [[Town]]", { "Town.md": two(1, 2) });
    await opened.vault.app.vault.delete(opened.vault.file("Town.md"));
    await settle();
    assert.deepEqual(latitudes(opened), []);
});

test("a location that is added to a note or taken away appears and disappears", async () => {
    const places = (...list) => note("location:", ...list.map((lat) => `  - [${lat}, 0]`));
    const opened = await openMap("markerFile: [[Town]]", { "Town.md": places(1, 2) });
    await opened.vault.write("Town.md", places(1, 2, 3));
    assert.deepEqual(latitudes(opened), [1, 2, 3]);
    await opened.vault.write("Town.md", places(1));
    assert.deepEqual(latitudes(opened), [1]);
});

test("a single `mapoverlay` stays when its note changes", async () => {
    const wood = (lat) => note(`mapoverlay: [red, [${lat}, 11], 5 km]`);
    const { vault, map } = await openMap("markerFile: [[Wood]]", { "Wood.md": wood(51) });
    await vault.write("Wood.md", wood(52));
    assert.deepEqual(shownCircles(map), [[52, 11, 5000]]);
});

test("markers and circles go away with the properties of the note, and stay away", async () => {
    const { vault, map } = await openMap(["markerFile: [[Town]]", "defaultZoom: 5"], {
        "Town.md": at(51, 11, "mapzoom: [4, 8]", "mapmarkers:", "  - [city, [52, 12], Market, 4, 8]", "mapoverlay: [red, [53, 13], 5 km]")
    });
    assert.deepEqual([shownMarkers(map), shownCircles(map)], [[[51, 11], [52, 12]], [[53, 13, 5000]]]);
    await vault.write("Town.md", "Text only\n");
    for (const zoom of [3, 5]) await setZoom(map, zoom);
    assert.deepEqual([shownMarkers(map), shownCircles(map)], [[], []]);
    await vault.write("Town.md", at(54, 14));
    assert.deepEqual(shownMarkers(map), [[54, 14]]);
});

test("all markers of a note still open it after it was renamed", async () => {
    const { vault, map } = await openMap("markerFile: [[Town]]", { "Town.md": two(1, 2) });
    await vault.app.vault.rename(vault.file("Town.md"), "City.md");
    await settle();
    assert.deepEqual(map.markers.map((m) => m.link), ["City", "City"]);
});
