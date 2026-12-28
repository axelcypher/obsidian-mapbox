// The settings tab: marker types, import and export of all markers, the shared folder and what is taken over from
// older versions.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
    circle,
    downloads,
    mapNote,
    marker,
    markerType,
    obsidian,
    pick,
    savedMap,
    setting,
    settle,
    shownMarkers,
    start,
    wait
} from "./helpers.mjs";

const NOTES = { "Map.md": mapNote("id: one"), "Note.md": "Text" };
const vaultWith = (markers = [], more = {}) =>
    start({
        notes: NOTES,
        data: { layerMarkers: false, markerIcons: [markerType("city")], mapMarkers: [savedMap("one", { markers })], ...more }
    });
const byId = (markers) => Object.fromEntries(markers.map((m) => [m.id, m]));

// --- every setting ---

/** Changes one setting and returns what the next start finds in data.json. */
async function change(name, value, more) {
    const vault = await vaultWith([], more);
    const tab = await vault.settings();
    await wait(200);
    const component = setting(tab, name)[0];
    component.inputEl.dispatchEvent({ type: "focus" });
    await component.enter(value);
    component.inputEl.dispatchEvent({ type: "blur" });
    await wait(200);
    return (await vault.restart()).plugin.data;
}
for (const [name, value, key, stored = value] of [
    ["Enable Draw Mode by Default", false, "enableDraw"],
    ["Display Note Preview", true, "notePreview"],
    ["Display Overlay Tooltips", false, "displayOverlayTooltips"],
    ["Copy Coordinates on Shift-Click", true, "copyOnClick"],
    ["Default Units", "metric", "defaultUnitType"],
    ["Default Tile Server", "https://tiles.example.test/{z}/{x}/{y}.png", "defaultTile"],
    ["Default Tile Server Attribution", "Example maps", "defaultAttribution"],
    ["Default Latitude", "51.5", "lat", 51.5],
    ["Default Longitude", "11.25", "long", 11.25],
    ["Layer Base Marker", true, "layerMarkers"]
]) {
    test(`"${name}" is still set after a restart`, async () => {
        assert.equal((await change(name, value))[key], stored);
    });
}
for (const [name, key] of [["Default Latitude", "lat"], ["Default Longitude", "long"]]) {
    test(`"${name}" stays as it was when something else than a number is entered`, async () => {
        assert.equal((await change(name, "north", { [key]: 12.5 }))[key], 12.5);
    });
}

test('"Default Marker Tooltip Behavior" is still set after a restart', async () => {
    assert.equal((await change("Default Marker Tooltip Behavior", "never")).displayMarkerTooltips, "never");
});

// --- marker types ---

/** Opens the dialog of a type (without a name: of a new one). `save` returns when it is closed. */
async function typeDialog(vault, name) {
    const tab = await vault.settings();
    const rows = tab.querySelectorAll("div").flatMap((d) => d.setting ?? []);
    const button = name ? rows.find((s) => s.nameEl.textContent === name).components[0] : setting(tab, "Additional Map Markers")[0];
    const closed = button.click();
    await settle();
    const modal = obsidian.modals.at(-1);
    return {
        modal,
        rename: (to) => setting(modal.contentEl, "Marker Name")[0].enter(to),
        async icon(icon) {
            const { inputEl } = setting(modal.contentEl, "Icon Name")[0];
            inputEl.value = icon;
            await inputEl.onblur();
            await settle();
        },
        async save() {
            await setting(modal.contentEl)[0].click();
            await closed;
            await settle();
        },
        async cancel() {
            modal.close();
            await closed;
            await settle();
        }
    };
}
const typesOf = async (vault) => (await vault.saved()).markerIcons.map((t) => [t.type, t.iconName]);

test("a new marker type is saved and offered on the map", async () => {
    const vault = await vaultWith();
    const dialog = await typeDialog(vault);
    await dialog.rename("camp");
    await dialog.icon("bed");
    await dialog.save();
    assert.deepEqual(await typesOf(vault), [["city", "anchor"], ["camp", "bed"]]);
    const { map } = await vault.open("Map.md");
    await pick(map, "camp", [51, 11]);
    assert.deepEqual(shownMarkers(map), [[51, 11]]);
});

test("tags and zoom limits of a type are saved", async () => {
    const old = markerType("city", { minZoom: 1, maxZoom: 4, tags: undefined });
    const vault = await vaultWith([], { markerIcons: [old, markerType("port")] });
    const dialog = await typeDialog(vault, "city");
    const [field, add] = setting(dialog.modal.contentEl, "Associate Tags");
    await field.enter("town");
    add.click();
    await setting(dialog.modal.contentEl, "Min Zoom")[0].enter("2");
    await setting(dialog.modal.contentEl, "Max Zoom")[0].enter("9");
    await dialog.save();
    const [{ tags, minZoom, maxZoom }, port] = (await vault.saved()).markerIcons;
    assert.deepEqual({ tags, minZoom, maxZoom }, { tags: ["town"], minZoom: 2, maxZoom: 9 });
    assert.deepEqual(port, markerType("port"));
});

test("a new type that is not saved does not exist", async () => {
    const vault = await vaultWith();
    const dialog = await typeDialog(vault);
    await dialog.rename("camp");
    await dialog.icon("bed");
    await dialog.cancel();
    assert.deepEqual(await typesOf(vault), [["city", "anchor"]]);
});

test("a marker of a type that was added while the map is open is shown", {
    todo: "BUG MB-23: open maps get no group for new types, the marker only appears the next time"
}, async () => {
    const vault = await vaultWith();
    const { map } = await vault.open("Map.md");
    const dialog = await typeDialog(vault);
    await dialog.rename("camp");
    await dialog.icon("bed");
    await dialog.save();
    await pick(map, "camp", [51, 11]);
    assert.deepEqual(shownMarkers(map), [[51, 11]]);
});

test("renaming a type renames it in all saved maps", async () => {
    const vault = await vaultWith([], {
        mapMarkers: [
            savedMap("one", { markers: [marker("a", [1, 1], { type: "city" }), marker("b", [2, 2])] }),
            savedMap("two", { markers: [marker("c", [3, 3], { type: "city" })] })
        ]
    });
    const dialog = await typeDialog(vault, "city");
    await dialog.rename("town");
    await dialog.save();
    assert.deepEqual(await typesOf(vault), [["town", "anchor"]]);
    const { mapMarkers } = await vault.saved();
    assert.deepEqual(mapMarkers.map((m) => m.markers.map((x) => x.type)), [["town", "default"], ["town"]]);
});

test("renaming a type keeps the type of markers on an open map", async () => {
    const vault = await vaultWith([marker("a", [1, 1], { type: "city" })]);
    await vault.open("Map.md");
    const dialog = await typeDialog(vault, "city");
    await dialog.rename("town");
    await dialog.save();
    assert.equal((await vault.savedMap("one")).markers[0].type, "town");
});

test("a type cannot be saved with the name of another one, without a name or with an unknown icon", async () => {
    const vault = await vaultWith([], { markerIcons: [markerType("city"), markerType("port")] });
    for (const wrong of [(d) => d.rename("port"), (d) => (d.modal.tempMarker.type = ""), (d) => d.icon("no-such-icon")]) {
        const dialog = await typeDialog(vault, "city");
        await wrong(dialog);
        await setting(dialog.modal.contentEl)[0].click();
        assert.deepEqual(await typesOf(vault), [["city", "anchor"], ["port", "anchor"]]);
        await dialog.cancel();
        assert.deepEqual(await typesOf(vault), [["city", "anchor"], ["port", "anchor"]]);
    }
});

test("a tag added to a type is gone after cancelling", {
    todo: "BUG MB-42: the dialog changes the list of tags of the type itself"
}, async () => {
    const vault = await vaultWith();
    const dialog = await typeDialog(vault, "city");
    const [field, add] = setting(dialog.modal.contentEl, "Associate Tags");
    await field.enter("town");
    add.click();
    await dialog.cancel();
    assert.deepEqual((await vault.saved()).markerIcons[0].tags, []);
});

test("deleting a type keeps the markers, which are shown as default markers", async () => {
    const vault = await vaultWith([marker("a", [1, 1], { type: "city" })], { markerIcons: [markerType("city"), markerType("port")] });
    const tab = await vault.settings();
    const row = tab.querySelectorAll("div").flatMap((d) => d.setting ?? []).find((s) => s.nameEl.textContent === "city");
    await row.components[1].click();
    assert.deepEqual(await typesOf(vault), [["port", "anchor"]]);
    const { map } = await vault.open("Map.md");
    assert.deepEqual(shownMarkers(map), [[1, 1]]);
    assert.equal(map.markers[0].type, "default");
});

// --- import and export ---

async function exportCsv(vault) {
    setting(await vault.settings(), "Export Marker Data")[0].click();
    const { name, blob } = downloads.at(-1);
    assert.equal(name, "leaflet_marker_data.csv");
    return blob.text();
}
async function importCsv(vault, ...lines) {
    const tab = await vault.settings();
    // Opening the settings saves as well, this is over before the import begins.
    await wait(200);
    const input = tab.querySelectorAll("input").find((i) => i.getAttribute("accept") === ".csv");
    input.files = [{ name: "markers.csv", text: async () => lines.join("\r\n") }];
    await input.onchange();
    await settle();
}
const known = ({ id, type, loc, link }) => ({ id, type, loc, link: link ?? null });

test("exported markers can be imported into an empty vault", async () => {
    const markers = [
        marker("a", [51.5, 11.25], { type: "city", link: "Note" }),
        marker("b", [-1.5, 2]),
        marker("c", [3, 3], { link: "Towns, old" })
    ];
    const csv = await exportCsv(await vaultWith(markers));
    const empty = await start({ notes: NOTES, data: { markerIcons: [markerType("city")], mapMarkers: [] } });
    await importCsv(empty, csv);
    assert.deepEqual((await empty.savedMap("one")).markers.map(known), markers.map(known));
});

test("importing replaces markers with the same ID and keeps all others", async () => {
    const other = savedMap("two", { markers: [marker("x", [9, 9])] });
    const vault = await vaultWith([], {
        mapMarkers: [savedMap("one", { markers: [marker("a", [1, 1]), marker("b", [2, 2])] }), other]
    });
    await importCsv(vault, "one,default,10,10,,real,a", "three,default,30,30,[[Note]],real,c");
    const { mapMarkers } = await vault.saved();
    assert.deepEqual(byId(mapMarkers).one.markers.map((m) => [m.id, m.loc]), [["b", [2, 2]], ["a", [10, 10]]]);
    assert.deepEqual(byId(mapMarkers).three.markers.map(known), [{ id: "c", type: "default", loc: [30, 30], link: "Note" }]);
    assert.deepEqual(byId(mapMarkers).two, other);
});

test("unusable lines are left out with a hint, the others are imported", async () => {
    const vault = await vaultWith([], { mapMarkers: [] });
    await importCsv(vault, "one,default,north,10,,real,a", "one,default,10,east,,real,b", ",default,1,1,,real,c", "one,castle,3,3,,real,d");
    assert.deepEqual((await vault.savedMap("one")).markers.map(known), [{ id: "d", type: "default", loc: [3, 3], link: null }]);
    const hints = obsidian.notices.join("\n");
    assert.match(hints, /latitude for line 1/);
    assert.match(hints, /longitude for line 2/);
    assert.match(hints, /not specified for line 3/);
});

test("importing into a map that is open gives the same markers", async () => {
    const vault = await vaultWith([marker("a", [1, 1])]);
    const { map } = await vault.open("Map.md");
    await importCsv(vault, "one,default,10,10,Note,real,a");
    assert.deepEqual((await vault.savedMap("one")).markers.map(known), [{ id: "a", type: "default", loc: [10, 10], link: "Note" }]);
    assert.deepEqual(shownMarkers(map), [[10, 10]]);
});

test("export and import keep everything about a marker", async () => {
    const full = marker("a", [51, 11], { link: "Note", description: "Old town", minZoom: 2, maxZoom: 9, tooltip: "always", command: false });
    const vault = await vaultWith([full]);
    await importCsv(vault, await exportCsv(vault));
    const [{ percent, ...after }] = (await vault.savedMap("one")).markers;
    assert.deepEqual(after, full);
});

test("a file of an older version does not empty what it has no columns for", async () => {
    const vault = await vaultWith([marker("a", [1, 1], { link: "Note", description: "Old town", minZoom: 2, tooltip: "always" })]);
    await importCsv(vault, "one,default,10,10,Note,real,a");
    const [{ loc, description, minZoom, tooltip }] = (await vault.savedMap("one")).markers;
    assert.deepEqual({ loc, description, minZoom, tooltip }, { loc: [10, 10], description: "Old town", minZoom: 2, tooltip: "always" });
});

// --- shared folder ---

const shared = (vault) => `.shared/plugins/${vault.plugin.manifest.id}/data.json`;
async function sharedFolder(vault) {
    const tab = await vault.settings();
    return tab.querySelectorAll("div").flatMap((d) => d.setting ?? []).find((s) => /Current directory/.test(s.descEl.textContent));
}
async function shareIn(vault) {
    vault.app.vault.folders.add(".shared");
    await (await sharedFolder(vault)).components[0].enter(".shared");
    await wait(200);
}
test("with a shared folder the data is written to it and read from it", async () => {
    let vault = await vaultWith([marker("a", [1, 1])]);
    await shareIn(vault);
    assert.deepEqual(JSON.parse(vault.read(shared(vault))).mapMarkers[0].markers.map((m) => m.id), ["a"]);
    const fromOther = JSON.parse(vault.read(shared(vault)));
    fromOther.mapMarkers.push(savedMap("two", { markers: [marker("x", [9, 9])] }));
    vault.app.vault.disk.set(shared(vault), JSON.stringify(fromOther));
    vault = await vault.restart();
    assert.equal((await vault.savedMap("two")).markers.length, 1);
    assert.equal((await vault.savedMap("one")).markers.length, 1);
});

test("after a reset the shared folder is no longer used, and all maps are still there", async () => {
    let vault = await vaultWith([marker("a", [1, 1])]);
    await shareIn(vault);
    await (await sharedFolder(vault)).components[1].click();
    await wait(200);
    const inFolder = vault.read(shared(vault));
    vault = await vault.restart();
    await setting(await vault.settings(), "Display Note Preview")[0].enter(true);
    await wait(200);
    assert.equal((await vault.saved()).notePreview, true);
    assert.equal((await vault.savedMap("one")).markers.length, 1);
    assert.equal(vault.read(shared(vault)), inFolder);
});

test("choosing a shared folder keeps the maps that are already in it", async () => {
    const vault = await vaultWith([marker("a", [1, 1])]);
    vault.app.vault.disk.set(shared(vault), JSON.stringify({ mapMarkers: [savedMap("two", { markers: [marker("x", [9, 9])] })] }));
    await shareIn(vault);
    assert.ok(byId(JSON.parse(vault.read(shared(vault))).mapMarkers).two);
});

test("a map that is in both vaults keeps the markers of both, also while it is open", async () => {
    const vault = await vaultWith([marker("a", [1, 1]), marker("b", [2, 2])]);
    const { map } = await vault.open("Map.md");
    const inFolder = savedMap("one", { markers: [marker("b", [3, 3]), marker("c", [4, 4])], overlays: [circle([5, 5])] });
    vault.app.vault.disk.set(shared(vault), JSON.stringify({ markerIcons: [markerType("port")], mapMarkers: [inFolder] }));
    await shareIn(vault);
    assert.deepEqual(shownMarkers(map), [[1, 1], [2, 2], [3, 3], [4, 4]]);
    const { mapMarkers, markerIcons, configDirectory } = JSON.parse(vault.read(shared(vault)));
    const [{ markers, overlays }] = mapMarkers;
    assert.deepEqual(markers.map((m) => m.loc[0]), [1, 2, 3, 4]);
    assert.equal(new Set(markers.map((m) => m.id)).size, 4);
    assert.equal(overlays.length, 1);
    assert.deepEqual(markerIcons.map((i) => i.type), ["port", "city"]);
    assert.equal(configDirectory, ".shared");
});

test("data in the shared folder that cannot be read is not overwritten", async () => {
    const vault = await vaultWith([marker("a", [1, 1])]);
    vault.app.vault.disk.set(shared(vault), "{ damaged");
    await shareIn(vault);
    assert.equal(vault.read(shared(vault)), "{ damaged");
    assert.match(obsidian.notices.join("\n"), /folder could not be read/);
    assert.equal(vault.plugin.data.configDirectory ?? null, null);
    assert.equal((await vault.savedMap("one")).markers.length, 1);
});

// --- older versions ---

const STAMEN = "https://stamen-tiles-{s}.a.ssl.fastly.net/terrain/{z}/{x}/{y}.jpg";
const OWN = "https://tiles.example.test/{z}/{x}/{y}.png";
const tilesAfter = async (major, defaultTile, defaultTileDark) => {
    const { data } = (await start({ data: { version: { major, minor: 0, patch: 0 }, defaultTile, defaultTileDark } })).plugin;
    return [data.defaultTile, data.defaultTileDark];
};
test("a tile server that no longer exists is replaced, any other one is kept", async () => {
    const [light, dark] = await tilesAfter(4, STAMEN, OWN);
    assert.doesNotMatch(light, /stamen/);
    assert.equal(dark, OWN);
    assert.match(obsidian.notices.join("\n"), /removed its map tile servers/);
    assert.deepEqual(await tilesAfter(4, OWN, OWN), [OWN, OWN]);
    assert.deepEqual(obsidian.notices, []);
    const [own, replaced] = await tilesAfter(4, OWN, STAMEN);
    assert.equal(own, OWN);
    assert.doesNotMatch(replaced, /stamen/);
});

test("the tile server that no longer exists is also replaced after version 5", {
    todo: "BUG MB-41: only the hint appears, the server is not replaced"
}, async () => {
    assert.doesNotMatch((await tilesAfter(5, STAMEN, STAMEN)).join(), /stamen/);
});
