// Files shown on a map: GeoJSON and recorded tracks (GPX).
import assert from "node:assert/strict";
import { test } from "node:test";
import { gzipSync } from "node:zlib";
import {
    L,
    fire,
    language,
    mapNote,
    markerType,
    obsidian,
    popupText,
    press,
    settle,
    shownMarkers,
    start
} from "./helpers.mjs";

/** A map with these lines in a vault with these files. */
async function openMap(files, ...lines) {
    const unit = lines.some((line) => line.startsWith("unit:")) ? [] : ["unit: km"];
    const vault = await start({
        notes: { "Map.md": mapNote("id: one", ...unit, ...lines), ...files },
        data: { markerIcons: [markerType("city")] }
    });
    const { map } = await vault.open("Map.md");
    await settle();
    return map;
}
const layerNames = (map) => map.contentEl.querySelectorAll("label").map((l) => l.textContent.trim()).filter((n) => n !== "Tile Server");
/** Number of points of every line on the map. */
function lines(map) {
    const found = [];
    map.leafletInstance.eachLayer((l) => l instanceof L.Polyline && found.push(l.getLatLngs().flat(2).length));
    return found;
}

/** The marker types of these Leaflet markers, told by their icon. */
const typesOf = (map, markers) =>
    markers.map((m) => [...map.markerIcons].find(([, { icon }]) => icon === m.options.icon)?.[0]);

// --- GeoJSON ---

const POINT = { type: "Point", coordinates: [10, 50] };
const LINE = { type: "LineString", coordinates: [[10, 50], [11, 51]] };
const feature = (geometry, properties = {}) => JSON.stringify({ type: "Feature", geometry, properties });
const layerOf = (map) => map.geojsonLayer.getLayers()[0].getLayers()[0];

test("a GeoJSON file shows its points and lines, under its name in the list of layers", async () => {
    const both = JSON.stringify({ type: "FeatureCollection", features: [JSON.parse(feature(POINT)), JSON.parse(feature(LINE))] });
    const map = await openMap({ "Geo/a.json": both, "b.json": feature(LINE) }, "geojson:", "  - [[a.json]]|Rivers", "  - [[b.json]]");
    assert.deepEqual([shownMarkers(map), lines(map)], [[[50, 10]], [2, 2]]);
    assert.deepEqual(layerNames(map).sort(), ["Rivers", "b.json"]);
});

for (const [folder, expected] of [["Geo", ["a", "b"]], ["Geo/", ["a", "b"]], ["[Geo/Sub, Other]", ["b", "c"]]]) {
    test(`\`geojsonFolder: ${folder}\` shows the files in it`, async () => {
        const files = Object.fromEntries(["Geo/a.json", "Geo/Sub/b.geojson", "Other/c.json"].map((path) => [path, feature(LINE)]));
        assert.deepEqual(layerNames(await openMap({ ...files, "Geo/note.md": "" }, `geojsonFolder: ${folder}`)).sort(), expected);
    });
}

test("pointing at a feature shows its title, a click its description, both as plain text", async () => {
    const map = await openMap({ "a.json": feature(LINE, { title: "<b>River</b>", description: "<img src=x>" }) }, "geojson: [[a.json]]");
    await fire(layerOf(map), "mouseover", [50, 10]);
    assert.equal(popupText(map), "<b>River</b>");
    await fire(layerOf(map), "click", [50, 10]);
    assert.equal(popupText(map), "<b>River</b><img src=x>");
});

test("color and marker type can be set in the file", async () => {
    const features = [
        feature(LINE, { stroke: "#ff0000", "stroke-width": 7 }),
        feature(LINE),
        feature(POINT, { "marker-symbol": "city" }),
        feature(POINT, { "marker-symbol": "no-such-type" }),
        feature(POINT)
    ];
    const file = `{"type": "FeatureCollection", "features": [${features}]}`;
    const map = await openMap({ "a.json": file }, "geojson: [[a.json]]", "geojsonColor: '#00FF00'");
    const layers = map.geojsonLayer.getLayers()[0].getLayers();
    const [red, plain] = layers.map((l) => l.options);
    assert.deepEqual([red.color, red.weight, plain.color], ["#ff0000", 7, "#00FF00"]);
    assert.deepEqual(typesOf(map, layers.slice(2)), ["city", "default", "default"]);
});

for (const [link, expected] of [["[[Rivers]]", "Rivers"], ["[[Rivers|All rivers]]", "Rivers"], ["[[Rivers^north]]", "Rivers#^north"]]) {
    test(`a click on a feature opens the note ${link} that belongs to the file`, async () => {
        const map = await openMap({ "a.json": feature(LINE), "Rivers.md": "" }, `geojson: [[a.json]]|Rivers|${link}`);
        await fire(layerOf(map), "click", [50, 10]);
        assert.deepEqual(map.plugin.app.workspace.opened.map((o) => o.link), [expected]);
    });
}

test("an unreadable GeoJSON file is reported, the others are shown", async () => {
    const files = { "a.json": "{", "b.json": feature(LINE), "c.json": '{"type": "Something"}', "d.json": feature(LINE) };
    const map = await openMap(files, "geojson:", ...Object.keys(files).map((name) => `  - [[${name}]]`));
    const hints = obsidian.notices.join("\n");
    assert.match(hints, /Could not parse GeoJSON file a\.json/);
    assert.match(hints, /error adding GeoJSON to map one\.\s+c\.json/);
    assert.deepEqual(layerNames(map).sort(), ["b.json", "d.json"]);
});

for (const [what, content] of [["without properties", JSON.stringify({ type: "Feature", geometry: LINE, properties: null })], ["that is only a geometry", JSON.stringify(LINE)]]) {
    test(`a GeoJSON file ${what} is shown`, async () => {
        assert.deepEqual(lines(await openMap({ "a.json": content }, "geojson: [[a.json]]")), [2]);
    });
}

test("a GeoJSON file that is only a point is shown, and lines without properties get the color of the block", async () => {
    const files = { "a.json": JSON.stringify(POINT), "b.json": JSON.stringify({ type: "Feature", geometry: LINE, properties: null }) };
    const map = await openMap(files, "geojson:", "  - [[a.json]]", "  - [[b.json]]", "geojsonColor: '#00FF00'");
    assert.deepEqual(shownMarkers(map), [[50, 10]]);
    const layers = map.geojsonLayer.getLayers().flatMap((l) => l.getLayers());
    assert.deepEqual(layers.flatMap((l) => (l instanceof L.Polyline ? l.options.color : [])), ["#00FF00"]);
    for (const layer of layers) await fire(layer, "mouseover", [50, 10]);
    assert.equal(popupText(map), "");
});

for (const [what, files, ...more] of [
    ["without a file", {}],
    ["with an empty file", { "a.json": '{"type": "FeatureCollection", "features": []}' }, "geojson: [[a.json]]"]
]) {
    test(`\`zoomFeatures\` ${what} leaves the view as it is`, async () => {
        const map = await openMap(files, "lat: 50", "long: 10", "zoomFeatures: true", ...more);
        map.rendered = true;
        map.resetZoom();
        const { lat, lng } = map.leafletInstance.getCenter();
        assert.deepEqual([Math.round(lat), Math.round(lng)], [50, 10]);
    });
}

test("a feature that only has a description shows it when pointed at", async () => {
    const map = await openMap({ "a.json": feature(LINE, { description: "Old road" }) }, "geojson: [[a.json]]");
    await fire(layerOf(map), "mouseover", [50, 10]);
    assert.equal(popupText(map), "Old road");
});

// --- GPX ---

/** A track to the north: a point every 10 seconds and 111 meters, so 40 km/h. */
function track({ heights = [1500, 1510, 1505], more = () => "" } = {}) {
    const points = heights.map(
        (height, i) => `<trkpt lat="${50 + i / 1000}" lon="10"><ele>${height}</ele><time>2026-03-01T12:00:${i}0Z</time>${more(i)}</trkpt>`
    );
    return `<?xml version="1.0"?>
<gpx xmlns="http://www.topografix.com/GPX/1/1" version="1.1" creator="test"><trk><name>Ride</name><trkseg>
${points.join("\n")}
</trkseg></trk></gpx>`;
}
/** What the box at the bottom left says after a click on the track. */
async function select(map) {
    await fire(map.gpxLayer.getLayers()[0], "click", [50, 10]);
    await press(map, "leaflet-control-gpx");
    return map.contentEl.querySelectorAll("div").filter((d) => d.className === "data-item").map((d) => d.textContent);
}
/** What the track shows when pointed at. */
async function pointAt(map, latlng) {
    await fire(map.gpxLayer.getLayers()[0], "mousemove", latlng);
    return popupText(map);
}

test("a recorded track is shown with its length and heights", async () => {
    const map = await openMap({ "ride.gpx": track() }, "gpx: [[ride.gpx|Tour]]");
    assert.deepEqual([layerNames(map), lines(map)], [["Tour"], [3]]);
    assert.deepEqual(await select(map), ["Distance: 0.22km", "Elevation:1,510m1,500m"]);
    assert.match(await pointAt(map, [50.0011, 10]), /^Lat: 50\.001, Lng: 10.*Elevation: 1,510 m \(10m\)/);
});

test("a packed track is shown like any other", async () => {
    assert.deepEqual(lines(await openMap({ "ride.gpx.gz": gzipSync(track()) }, "gpx: [[ride.gpx.gz]]")), [3]);
});

test("start and end get the markers set in the block", async () => {
    const map = await openMap({ "ride.gpx": track() }, "gpx: [[ride.gpx]]", "gpxMarkers:", "  start: city", "  end: no-such-type");
    assert.deepEqual(shownMarkers(map), [[50, 10], [50.002, 10]]);
    const markers = [];
    map.leafletInstance.eachLayer((l) => l instanceof L.Marker && markers.push(l));
    markers.sort((a, b) => a.getLatLng().lat - b.getLatLng().lat);
    assert.deepEqual(typesOf(map, markers), ["city", "default"]);
});

const ONLY_PLACES = '<gpx version="1.1" creator="test"><wpt lat="51" lon="11"><name>Hut</name></wpt></gpx>';
test("a file with places and without a track is shown next to the others", async () => {
    const map = await openMap({ "huts.gpx": ONLY_PLACES, "ride.gpx": track() }, "gpx:", "  - [[huts.gpx]]", "  - [[ride.gpx]]");
    assert.deepEqual([shownMarkers(map), lines(map)], [[[51, 11]], [3]]);
});

test("a file that cannot be shown does not keep the others and further layers away", async () => {
    const files = { "huts.gpx": ONLY_PLACES, "ride.gpx": track() };
    const block = ["gpx:", "  - [[huts.gpx]]", "  - [[ride.gpx]]", "gpxMarkers:", "  start: default"];
    const map = await openMap(files, ...block, "tileOverlay: https://tiles.example.test/{z}/{x}/{y}.png|Paths");
    assert.deepEqual(lines(map), [3]);
    assert.ok(layerNames(map).includes("Paths"));
});

test("a damaged packed file does not keep the map away", async () => {
    const files = { "a.gpx.gz": Buffer.from("not packed"), "ride.gpx": track() };
    assert.deepEqual(lines(await openMap(files, "gpx:", "  - [[a.gpx.gz]]", "  - [[ride.gpx]]")), [3]);
});

for (const folder of ["[Tracks]", "Tracks"]) {
    test(`\`gpxFolder: ${folder}\` shows the tracks in it`, async () => {
        const files = { "Tracks/a.gpx": track(), "Tracks/Old/b.gpx.gz": gzipSync(track()), "Tracks/note.md": "", "c.gpx": track() };
        assert.deepEqual(lines(await openMap(files, `gpxFolder: ${folder}`)), [3, 3]);
    });
}

test("the speed is worked out from place and time", async () => {
    const map = await openMap({ "ride.gpx": track() }, "gpx: [[ride.gpx]]");
    await select(map);
    assert.match(await pointAt(map, [50.001, 10]), /Speed: 40\.\d+ km\/h/);
});

for (const [unit, expected] of [["km", "Speed: 5.4 km/h"], ["mi", "Speed: 3.36 mph"]]) {
    test(`the recorded speed is shown in ${expected.split(" ").pop()}`, async () => {
        const map = await openMap({ "walk.gpx": track({ more: () => "<speed>1.5</speed>" }) }, "gpx: [[walk.gpx]]", `unit: ${unit}`);
        await select(map);
        assert.ok((await pointAt(map, [50.001, 10])).includes(expected), popupText(map));
    });
}

test("the average speed is right", async () => {
    const map = await openMap({ "walk.gpx": track({ more: () => "<speed>1.5</speed>" }) }, "gpx: [[walk.gpx]]");
    assert.equal((await select(map)).find((text) => text.startsWith("Speed")), "Speed: 5 km/h");
});

/** Colours the track by one of its values and returns the range of the colours. */
async function colourBy(map, value) {
    map.contentEl.querySelectorAll("input").find((i) => i.id === `leaflet-gpx-control-${value}`).click();
    await settle();
    const { min, max } = map.gpxControl.target.hotline.options;
    return [min, max];
}
const withPulse = track({ more: (i) => `<extensions><hr>${120 + 10 * i}</hr><cad>${80 + i}</cad></extensions>` });
test("heart rate and cadence are shown with their average", async () => {
    const map = await openMap({ "ride.gpx": withPulse }, "gpx: [[ride.gpx]]");
    assert.deepEqual((await select(map)).slice(2), ["Cadence: 81 spm", "Heart Rate: 130"]);
    assert.deepEqual(await colourBy(map, "cad"), [80, 82]);
});

test("the colours of the track follow the heart rate", async () => {
    const map = await openMap({ "ride.gpx": withPulse }, "gpx: [[ride.gpx]]");
    await select(map);
    assert.deepEqual(await colourBy(map, "hr"), [120, 140]);
});

test("differences in height are shown in a German Obsidian", async () => {
    const opening = openMap({ "ride.gpx": track({ heights: [1500, 1510.5, 1505] }) }, "gpx: [[ride.gpx]]");
    language.value = "de";
    const map = await opening;
    await select(map);
    assert.match(await pointAt(map, [50.001, 10]), /1\.510,5 m \(10,5m\)/);
});
