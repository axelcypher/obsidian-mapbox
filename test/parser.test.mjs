// Reading the code block. Everything can be written as YAML or in the older way with several lines of the same name.
import assert from "node:assert/strict";
import { test } from "node:test";
import { obsidian, utils } from "./helpers.mjs";

const read = (...lines) => utils.getParamsFromSource(lines.join("\n"));

test("single values keep their type", () => {
    const { id, lat, unit, noUI, bounds } = read("id: one", "lat: 50.5", "unit: km", "noUI: true", "bounds: [[0, 0], [100, 200]]");
    assert.deepEqual({ id, lat, unit, noUI, bounds }, { id: "one", lat: 50.5, unit: "km", noUI: true, bounds: [[0, 0], [100, 200]] });
});

test("an empty block is a real map without anything", () => {
    const { image, layers, ...rest } = read("");
    assert.deepEqual([image, layers], ["real", ["real"]]);
    assert.deepEqual(Object.values(rest).flat(), []);
});

for (const [name, first, second] of [
    ["marker", "default, 51, 11, [[Inn|The inn]], Old town", "city, 52, 12"],
    ["commandMarker", "default, 51, 11, daily-notes", "default, 52, 12, graph"],
    ["markerFile", "[[Inn]]", "[[Port]]"],
    ["markerFolder", "Places", "Towns/North"],
    ["linksTo", "[[Inn]]", "[[Port]]"],
    ["linksFrom", "[[Inn]]", "[[Port]]"],
    ["geojson", "[[a.json]]|Rivers|[[Rivers]]", "[[b.json]]"]
]) {
    test(`\`${name}\` can be a single value or a list`, () => {
        assert.deepEqual(read("id: one", `${name}: ${first}`)[name], [first]);
        assert.deepEqual(read("id: one", `${name}:`, `  - ${first}`, `  - ${second}`)[name], [first, second]);
    });
    test(`\`${name}\` can be written in several lines`, () => {
        assert.deepEqual(read("id: one", `${name}: ${first}`, `${name}: ${second}`)[name], [first, second]);
    });
}

test("circles are lists in a list, one line for each or a single one", () => {
    const [red, blue] = ["[red, [51, 11], 5 km, Old wood]", "[blue, [52, 12], 300 m]"];
    const expected = [["red", [51, 11], "5 km", "Old wood"], ["blue", [52, 12], "300 m"]];
    assert.deepEqual(read("overlay:", `  - ${red}`, `  - ${blue}`).overlay, expected);
    assert.deepEqual(read(`overlay: ${red}`, `overlay: ${blue}`).overlay, expected);
});

test("images are layers in the order of the block", () => {
    for (const lines of [["image:", "  - [[a.png|North]]", "  - [[b.png]]"], ["image: [[a.png|North]]", "image: [[b.png]]"]]) {
        const { image, layers } = read(...lines);
        assert.deepEqual([image, layers], ["[[a.png|North]]", ["[[a.png|North]]", "[[b.png]]"]]);
    }
    assert.deepEqual(read("image: https://pictures.example.test/a.png").layers, ["https://pictures.example.test/a.png"]);
});

test("many links, also the same one twice, end up where they were", () => {
    const names = [...Array.from({ length: 12 }, (_, i) => `[[Place ${i}|No. ${i}]]`), "[[Place 1|No. 1]]", "[Web](https://example.test)"];
    assert.deepEqual(read("markerFile:", ...names.map((name) => `  - ${name}`)).markerFile, names);
});

test("a height that cannot be read becomes 500px, with a hint", () => {
    obsidian.notices.length = 0;
    assert.equal(utils.getHeight(null, "300px"), "300px");
    assert.deepEqual(obsidian.notices, []);
    assert.equal(utils.getHeight(null, "tall"), "500px");
    assert.match(obsidian.notices.join(), /problem with the provided height/);
});

test("a line of the same name after a list is added to the list", () => {
    const lines = ["marker:", "  - default, 51, 11", "  - city, 52, 12", "lat: 50", 'marker: "default,53,13,,Inn: closed"'];
    const { marker, lat } = read(...lines);
    assert.deepEqual([marker, lat], [["default, 51, 11", "city, 52, 12", "default,53,13,,Inn: closed"], 50]);
});

test("tags in several lines can have a `#`, with and without quotes", () => {
    assert.deepEqual(read("markerTag: #city, #port", 'markerTag: "#harbour"').markerTag, [["#city", "#port"], ["#harbour"]]);
});

const TWO = ["marker: default, 51, 11", "marker: default, 52, 12"];
test("two `marker:` lines do not change the other values", () => {
    const { noUI, bounds, lat } = read(...TWO, "noUI: false", "bounds: [[0, 0], [100, 200]]", "lat: 50.5");
    assert.deepEqual({ noUI, bounds, lat }, { noUI: false, bounds: [[0, 0], [100, 200]], lat: 50.5 });
});
test("two `marker:` lines do not cut off an address", () => {
    const address = "https://tiles.example.test/{z}/{x}/{y}.png";
    assert.equal(read(...TWO, `tileServer: ${address}`).tileServer, address);
});
test("a circle next to two `marker:` lines is read", () => {
    const { overlay } = read(...TWO, "overlay: [red, [51, 11], 5 km]");
    assert.match(JSON.stringify(overlay), /\["red",\[51,11\],"5 km"\]/);
});
test("the description of a marker can contain a colon", () => {
    assert.deepEqual(read("marker: default, 51, 11,, Inn: closed").marker, ["default, 51, 11,, Inn: closed"]);
});

test("a link can contain quotes", () => {
    assert.deepEqual(read('markerFile: [[Inn|The "Lion"]]').markerFile, ['[[Inn|The "Lion"]]']);
});
test("a link can contain dollar signs", () => {
    assert.deepEqual(read("markerFile: [[Inn|Cheap ($$)]]").markerFile, ["[[Inn|Cheap ($$)]]"]);
});
