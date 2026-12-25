// "Convert to Code Block" takes a marker or an overlay out of data.json and writes it into the note. It has to arrive
// there complete, and it may only leave data.json once it is in the note.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
    circle,
    drag,
    fire,
    language,
    mapNote,
    marker,
    markerType,
    obsidian,
    pick,
    savedMap,
    settle,
    shownCircles,
    shownMarkers,
    start,
    utils
} from "./helpers.mjs";

const TO_CODE_BLOCK = "Convert to Code Block";
const vaultWith = (note, saved) =>
    start({
        notes: { "Map.md": note, "Note.md": "Text" },
        data: { markerIcons: [markerType("city")], mapMarkers: [savedMap("one", saved)] }
    });

const DAILY_NOTE = { id: "daily-notes", name: "Open today's note" };
/** Converts the marker "a" of a map with this block and opens the map again after a restart. */
async function convertMarker(more, ...block) {
    let vault = await vaultWith(mapNote("id: one", ...block), { markers: [marker("a", [51, 11], more)] });
    const page = await vault.open("Map.md");
    await pick(page.map.markers[0], TO_CODE_BLOCK);
    await page.close();
    vault = await vault.restart();
    vault.app.commandList.push(DAILY_NOTE);
    const { map } = await vault.open("Map.md");
    return { vault, map, markers: map.markers };
}

test("a converted marker is in the note with all its details and no longer in data.json", async () => {
    const details = { type: "city", link: "Note", description: "Old town", minZoom: 2, maxZoom: 9 };
    const { vault, markers } = await convertMarker(details, "defaultZoom: 5");
    assert.equal(vault.read("Map.md"), mapNote("id: one", "defaultZoom: 5", "marker: city,51,11,Note,Old town,2,9"));
    assert.equal(await vault.savedMap("one"), undefined);
    assert.equal(markers.length, 1);
    const [{ type, link, description, minZoom, maxZoom }] = markers;
    assert.deepEqual({ type, link, description, minZoom, maxZoom }, details);
    assert.deepEqual([markers[0].latLng.lat, markers[0].latLng.lng], [51, 11]);
});

test("a converted command marker still runs its command", async () => {
    const { vault, markers } = await convertMarker({ link: DAILY_NOTE.id, command: true });
    assert.match(vault.read("Map.md"), /^commandMarker: default,51,11,daily-notes,/m);
    await fire(markers[0], "click");
    assert.deepEqual(vault.app.executed, [DAILY_NOTE.id]);
});

test("a converted command marker is still shown", {
    todo: "BUG MB-12: the empty zoom limits are written as empty fields and read as 0"
}, async () => {
    assert.deepEqual(shownMarkers((await convertMarker({ link: DAILY_NOTE.id, command: true })).map), [[51, 11]]);
});

test("the rest of the note stays as it is", async () => {
    const block = mapNote("id: one", "lat: 50");
    const around = (map) => `---\ntitle: Atlas\n---\n\nBefore\n\n${map}\nAfter\n\n\`\`\`leaflet\nid: two\n\`\`\`\n`;
    const vault = await vaultWith(around(block), { markers: [marker("a", [51, 11])] });
    const page = await vault.open("Map.md");
    await pick(page.map.markers[0], TO_CODE_BLOCK);
    await page.close();
    assert.equal(vault.read("Map.md"), around(mapNote("id: one", "lat: 50", "marker: default,51,11,,,,")));
});

test("the note is written as soon as its view changes, not only when it is closed", async () => {
    const vault = await vaultWith(mapNote("id: one"), { markers: [marker("a", [51, 11])] });
    const page = await vault.open("Map.md");
    await pick(page.map.markers[0], TO_CODE_BLOCK);
    vault.app.workspace.trigger("layout-change");
    await settle();
    assert.equal(vault.read("Map.md"), mapNote("id: one", "marker: default,51,11,,,,"));
    await page.close();
    assert.equal(vault.read("Map.md"), mapNote("id: one", "marker: default,51,11,,,,"));
});

test("markers converted one after the other, with a change of the view in between, are in the note once", async () => {
    const vault = await vaultWith(mapNote("id: one"), { markers: [marker("a", [51, 11]), marker("b", [52, 12])] });
    const page = await vault.open("Map.md");
    for (const m of page.map.markers) {
        await pick(m, TO_CODE_BLOCK);
        vault.app.workspace.trigger("layout-change");
        await settle();
    }
    await page.close();
    assert.equal(vault.read("Map.md"), mapNote("id: one", "marker: default,51,11,,,,", "marker: default,52,12,,,,"));
});

test("a marker that was moved and then converted is at its new place", async () => {
    const vault = await vaultWith(mapNote("id: one"), { markers: [marker("a", [51, 11])] });
    const page = await vault.open("Map.md");
    await drag(page.map.markers[0], [52.5, 12.5]);
    await pick(page.map.markers[0], TO_CODE_BLOCK);
    await page.close();
    assert.equal(vault.read("Map.md"), mapNote("id: one", "marker: default,52.5,12.5,,,,"));
});

/** Converts the markers "a" and "b" and all circles; "c" stays as it is. Opens the map again after a restart. */
async function convertSeveral(overlays = []) {
    let vault = await vaultWith(mapNote("id: one"), {
        markers: [marker("a", [51, 11]), marker("b", [52, 12]), marker("c", [53, 13])],
        overlays
    });
    const page = await vault.open("Map.md");
    await pick(page.map.markers[0], TO_CODE_BLOCK);
    await pick(page.map.markers[1], TO_CODE_BLOCK);
    for (const o of page.map.overlays) await pick(o, TO_CODE_BLOCK, o.loc);
    await page.close();
    assert.deepEqual((await vault.savedMap("one")).markers.map((m) => m.id), ["c"]);
    vault = await vault.restart();
    return (await vault.open("Map.md")).map;
}
test("several markers converted in a row are all in the note", async () => {
    assert.deepEqual(shownMarkers(await convertSeveral()), [[51, 11], [52, 12], [53, 13]]);
});

test("a circle converted together with two markers is still there", {
    todo: "BUG MB-11: with two `marker:` lines everything else in the block is read as plain text"
}, async () => {
    assert.equal(shownCircles(await convertSeveral([circle([50, 10])])).length, 1);
});

test("a marker from the code block cannot be moved or edited on the map", async () => {
    const vault = await start({ notes: { "Map.md": mapNote("id: one", "marker: default,51,11") } });
    const page = await vault.open("Map.md");
    const [fixed] = page.map.markers;
    assert.equal(fixed.leafletInstance.dragging.enabled(), false);
    await fire(fixed, "contextmenu");
    assert.equal(obsidian.menus.length, 0);
    assert.match(obsidian.notices.at(-1), /cannot be edited because it was defined in the code block/);
});

test("a circle from the code block cannot be edited on the map", async () => {
    const vault = await start({ notes: { "Map.md": mapNote("id: one", "overlay: [red, [51, 11], 25 km, Camp]") } });
    const page = await vault.open("Map.md");
    await fire(page.map.overlays[0], "contextmenu", [51, 11]);
    assert.equal(obsidian.menus.length, 0);
    assert.match(obsidian.notices.at(-1), /cannot be edited because it was defined in the code block/);
});

test("objects of the code block and of notes are never written to data.json", async () => {
    const vault = await start({
        notes: {
            "Map.md": mapNote("id: one", "marker: default,51,11", "overlay: [red, [51, 11], 25 km]", "markerFile: [[Note]]"),
            "Note.md": "---\nlocation: [52, 12]\n---\n"
        }
    });
    const page = await vault.open("Map.md");
    assert.equal(page.map.markers.length, 2);
    await page.close();
    assert.deepEqual((await vault.saved()).mapMarkers, []);
});

// --- the note could not be written ---

/** Converts the only marker; `meanwhile` happens before the note is left. Returns where the marker is afterwards. */
async function whereIsIt(note, meanwhile = () => {}) {
    const vault = await vaultWith(note, { markers: [marker("a", [51, 11], { link: "Note" })] });
    const page = await vault.open("Map.md");
    await pick(page.map.markers[0], TO_CODE_BLOCK);
    await meanwhile(vault);
    await page.close();
    const again = await vault.restart();
    return shownMarkers((await again.open("Map.md")).map);
}
test("a marker of a map in a callout is not lost", async () => {
    const callout = ["> [!map]", "> ```leaflet", "> id: one", "> lat: 50", "> ```", ""].join("\n");
    assert.deepEqual(await whereIsIt(callout), [[51, 11]]);
});

test("a marker of a map with a single line in a callout is not lost", async () => {
    const callout = ["> [!map]", "> ```leaflet", "> id: one", "> ```", ""].join("\n");
    assert.deepEqual(await whereIsIt(callout), [[51, 11]]);
});

test("a marker is not lost when the block was changed in the meantime", async () => {
    const change = (vault) => vault.write("Map.md", vault.read("Map.md").replace("lat: 50", "lat: 48"));
    assert.deepEqual(await whereIsIt(mapNote("id: one", "lat: 50"), change), [[51, 11]]);
});

test("a marker is not lost when Obsidian ends before the note is left", async () => {
    const vault = await vaultWith(mapNote("id: one"), { markers: [marker("a", [51, 11])] });
    const page = await vault.open("Map.md");
    await pick(page.map.markers[0], TO_CODE_BLOCK);
    await vault.saved();
    const again = await vault.restart();
    assert.deepEqual(shownMarkers((await again.open("Map.md")).map), [[51, 11]]);
});

test("converted objects are in the note at once, also several at the same time", async () => {
    const vault = await vaultWith(mapNote("id: one"), {
        markers: [marker("a", [51, 11]), marker("b", [52, 12])],
        overlays: [circle([50, 10])]
    });
    const { map } = await vault.open("Map.md");
    for (const layer of [...map.markers, ...map.overlays]) map.trigger("create-immutable-layer", layer);
    await settle();
    const converted = ["marker: default,51,11,,,,", "marker: default,52,12,,,,", 'overlay: ["blue",[50,10],"25 km","Forest"]'];
    assert.equal(vault.read("Map.md"), mapNote("id: one", ...converted));
    assert.equal(await vault.savedMap("one"), undefined);
});

test("a marker converted in one of two open views does not come back from the other one", async () => {
    const vault = await start({
        notes: { "Map.md": mapNote("id: one"), "Other.md": mapNote("id: one", "lat: 50") },
        data: { mapMarkers: [savedMap("one", { markers: [marker("a", [51, 11])] })] }
    });
    const page = await vault.open("Map.md");
    const other = await vault.open("Other.md");
    await pick(page.map.markers[0], TO_CODE_BLOCK);
    assert.deepEqual(shownMarkers(other.map), []);
    await other.close();
    assert.equal(await vault.savedMap("one"), undefined);
});

/** A map with one marker and one circle that Obsidian cannot write to the note. */
async function withBrokenNote(change) {
    const vault = await vaultWith(mapNote("id: one"), { markers: [marker("a", [51, 11])], overlays: [circle([50, 10])] });
    const page = await vault.open("Map.md");
    change(vault);
    return { vault, page };
}
for (const [name, change] of Object.entries({
    "the block is gone": (vault) => vault.write("Map.md", "Text"),
    "the note cannot be written": (vault) => {
        vault.app.vault.modify = async () => {
            throw new Error("EACCES");
        };
    }
})) {
    test(`nothing is converted when ${name}, and there is a message`, async () => {
        const { vault, page } = await withBrokenNote(change);
        const before = vault.read("Map.md");
        await pick(page.map.markers[0], TO_CODE_BLOCK);
        await pick(page.map.overlays[0], TO_CODE_BLOCK, [50, 10]);
        assert.equal(obsidian.notices.filter((n) => /Nothing was converted/.test(n)).length, 2);
        assert.equal(vault.read("Map.md"), before);
        const { markers, overlays } = await vault.savedMap("one");
        assert.deepEqual([markers.length, overlays.length], [1, 1]);
        assert.deepEqual([page.map.markers[0].mutable, page.map.overlays[0].mutable], [true, true]);
    });
}

const SOURCE = "id: one\nlat: 50\n";
for (const [name, block, expected] of [
    ["in a callout", "> [!map]\n> ```leaflet\n> id: one\n> lat: 50\n> ```\n", "> lat: 50\n> marker\n> ```"],
    ["in a list", "- Map\n  ```leaflet\n  id: one\n  lat: 50\n  ```\n", "  lat: 50\n  marker\n  ```"],
    ["behind a bullet", "- ```leaflet\n  id: one\n  lat: 50\n  ```\n", "  lat: 50\n  marker\n  ```"],
    ["with Windows line breaks", "```leaflet\r\nid: one\r\nlat: 50\r\n```\r\n", "lat: 50\r\nmarker\n```"],
    ["with other fences", "~~~~leaflet\nid: one\nlat: 50\n~~~~\n", "lat: 50\nmarker\n~~~~"],
    ["behind another map", "```leaflet\nid: two\nlat: 50\n```\n```leaflet\nid: one\nlat: 50\n```\n", "id: one\nlat: 50\nmarker\n```"]
]) {
    test(`the block of a map is found ${name}`, () => {
        const note = utils.addToCodeBlock(block, SOURCE, "marker");
        assert.ok(note.includes(expected), note);
        assert.equal(note.length, block.length + expected.match(/^.*marker\n/m)[0].length);
    });
}

test("a block with another source is not touched", () => {
    assert.equal(utils.addToCodeBlock("```leaflet\nid: one\nlat: 48\n```\n", SOURCE, "marker"), null);
    assert.equal(utils.addToCodeBlock("```yaml\nid: one\nlat: 50\n```\n", SOURCE, "marker"), null);
    assert.equal(utils.addToCodeBlock("```leaflet\nid: one\nlat: 50\n", SOURCE, "marker"), null);
});

// --- characters with a meaning in the code block ---

for (const [name, details] of Object.entries({
    "a comma in the description": { link: "Note", description: "Inn, closed on Mondays" },
    "a line break in the description": { link: "Note", description: "Inn\nclosed on Mondays" },
    "a colon in the description": { link: "Note", description: "Inn: closed on Mondays" },
    "a hash in the description": { link: "Note", description: "Inn #1" },
    "a comma in the link": { link: "Towns, old", description: "Inn" },
    "dollar signs in the description": { link: "Note", description: "Costs $$ and $&" }
})) {
    test(`a converted marker keeps ${name}`, async () => {
        const [{ link, description }] = (await convertMarker(details)).markers;
        assert.deepEqual({ link, description }, details);
    });
}

test("a converted marker keeps quotes and umlauts", async () => {
    const details = { link: "Note#Part", description: 'Gasthof "Zum Löwen"' };
    const [{ link, description }] = (await convertMarker(details)).markers;
    assert.deepEqual({ link, description }, details);
});

test("a second converted marker with a colon does not break the map", async () => {
    const { markers } = await convertMarker({ link: "Note", description: "Inn: open" }, "marker: default,52,12");
    assert.equal(markers.length, 2);
});

// --- circles ---

/** Converts a circle and returns it as it is after a restart. */
async function convertCircle(more, lang = "en") {
    let vault = await vaultWith(mapNote("id: one", `unit: ${more.unit ?? "km"}`), { overlays: [circle([50, 10], more)] });
    language.value = lang;
    let page = await vault.open("Map.md");
    await pick(page.map.overlays[0], TO_CODE_BLOCK, [50, 10]);
    await page.close();
    assert.equal(await vault.savedMap("one"), undefined);
    vault = await vault.restart();
    language.value = lang;
    page = await vault.open("Map.md");
    return { shown: shownCircles(page.map), data: page.map.overlays[0]?.data };
}

test("a converted circle keeps its place, size and color", async () => {
    const { shown, data } = await convertCircle({ radius: 25, unit: "km", color: "orange" });
    assert.deepEqual(shown, [[50, 10, 25000]]);
    assert.equal(data.color, "orange");
});

test("a converted circle with a color from the color field is still there", async () => {
    assert.deepEqual((await convertCircle({ color: "#ff8800" })).shown, [[50, 10, 25000]]);
});

test("a converted circle of 1500 m is still there", async () => {
    assert.deepEqual((await convertCircle({ radius: 1500, unit: "m" })).shown, [[50, 10, 1500]]);
});

test("a converted circle of 2.5 km is still there in German", async () => {
    assert.deepEqual((await convertCircle({ radius: 2.5 }, "de")).shown, [[50, 10, 2500]]);
});

test("a converted circle keeps its description", async () => {
    assert.equal((await convertCircle({ desc: "Forest" })).data.desc, "Forest");
});

test("a converted circle keeps a comma in its description", async () => {
    assert.match((await convertCircle({ desc: "Forest, north" })).data.desc, /^Forest, north/);
});
