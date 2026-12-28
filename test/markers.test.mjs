// Markers that are set by hand: creating, clicking, editing in the dialog, zoom limits and marker types.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
    addMarker,
    clipboard,
    drawCircle,
    edit,
    fire,
    language,
    mapNote,
    marker,
    markerType,
    obsidian,
    pick,
    popupText,
    savedMap,
    setZoom,
    setting,
    settle,
    shownMarkers,
    start
} from "./helpers.mjs";

const TYPES = [markerType("city"), markerType("port")];
/** An open map with these saved markers. */
async function openMap(markers = [], { lines = [], notes = {}, data } = {}) {
    const vault = await start({
        notes: { "Map.md": mapNote("id: one", ...lines), "Note.md": "Text", ...notes },
        data: { markerIcons: TYPES, mapMarkers: [savedMap("one", { markers })], ...data }
    });
    const { map } = await vault.open("Map.md");
    return { vault, map, saved: async () => (await vault.savedMap("one"))?.markers ?? [] };
}

test("a right click sets the default marker when there are no other types", async () => {
    const { map, saved } = await openMap([], { data: { markerIcons: [] } });
    await fire(map, "contextmenu", [51, 11]);
    assert.equal(obsidian.menus.length, 0);
    assert.deepEqual((await saved()).map(({ type, loc, mutable }) => ({ type, loc, mutable })), [
        { type: "default", loc: [51, 11], mutable: true }
    ]);
});

test("with several types a right click asks for one", async () => {
    const { map, saved } = await openMap();
    await fire(map, "contextmenu", [51, 11]);
    assert.deepEqual(obsidian.menus.at(-1).items.map((i) => i.title), ["Default", "city", "port"]);
    assert.deepEqual(await saved(), []);
    await obsidian.menus.at(-1).pick("port");
    assert.deepEqual((await saved()).map((m) => m.type), ["port"]);
});

test("a new marker gets the tooltip behavior of the settings", async () => {
    const { map, saved } = await openMap([], { data: { markerIcons: [], displayMarkerTooltips: "never" } });
    await addMarker(map, [51, 11]);
    assert.equal((await saved())[0].tooltip, "never");
});

// --- dropping a note ---

const drop = async (map, path) => {
    const url = `obsidian://open?vault=Atlas&file=${encodeURIComponent(path)}`;
    map.contentEl.dispatchEvent({
        type: "drop",
        clientX: 256,
        clientY: 256,
        dataTransfer: { getData: () => url },
        preventDefault() {},
        stopPropagation() {}
    });
    await settle();
};
test("a note dropped on the map becomes a marker with a link to it", async () => {
    const { map, saved } = await openMap([], { notes: { "Places/Old town.md": "Text" } });
    await drop(map, "Places/Old town");
    await drop(map, "Places/Gone");
    assert.deepEqual((await saved()).map((m) => m.link), ["Old town"]);
});

test("a dropped note is linked even when another one has the same name", {
    todo: "BUG MB-46: the marker only gets the name of the note"
}, async () => {
    const { vault, map, saved } = await openMap([], { notes: { "A/Town.md": "Text", "B/Town.md": "Text" } });
    await drop(map, "B/Town");
    const [{ link }] = await saved();
    assert.equal(vault.app.metadataCache.getFirstLinkpathDest(link, "").path, "B/Town.md");
});

// --- clicking ---

test("a click opens the linked note, with Ctrl in a new tab", async () => {
    const { vault, map } = await openMap([marker("a", [51, 11], { link: "Note#Part|the note" })]);
    await fire(map.markers[0], "click");
    await fire(map.markers[0], "click", undefined, "Control", "Meta");
    assert.deepEqual(vault.app.workspace.opened, [
        { link: "Note#Part", sourcePath: "Map.md", newLeaf: false },
        { link: "Note#Part", sourcePath: "Map.md", newLeaf: true }
    ]);
});

test("a link that is only a heading belongs to the note of the map", async () => {
    const { vault, map, saved } = await openMap([marker("a", [51, 11], { link: "#Part" })]);
    await fire(map.markers[0], "click");
    const [{ link, sourcePath }] = vault.app.workspace.opened;
    assert.deepEqual({ link, sourcePath }, { link: "#Part", sourcePath: "Map.md" });
    await pick(map, "Default", [52, 12]);
    assert.equal((await saved())[0].link, "Map.md#Part");
});

test("a command marker runs its command and opens nothing", async () => {
    const { vault, map } = await openMap([marker("a", [51, 11], { link: "daily", command: true })]);
    vault.app.commandList.push({ id: "daily", name: "Daily note" });
    await fire(map.markers[0], "click");
    assert.deepEqual(vault.app.executed, ["daily"]);
    assert.deepEqual(vault.app.workspace.opened, []);
});

test("a marker without a link shows its description and opens nothing", async () => {
    const { vault, map } = await openMap([marker("a", [51, 11], { description: "Old <b>town</b>" })]);
    await fire(map.markers[0], "mouseover");
    assert.equal(popupText(map), "Old <b>town</b>");
    await fire(map.markers[0], "click");
    assert.deepEqual(vault.app.workspace.opened, []);
});

test("Alt and click shows the coordinates of a marker", async () => {
    const { vault, map } = await openMap([marker("a", [51.12345, -11.98765], { link: "Note" })]);
    await fire(map.markers[0], "click", undefined, "Alt");
    assert.equal(popupText(map).includes("[51.1235, -11.9877]"), true, popupText(map));
    assert.deepEqual(vault.app.workspace.opened, []);
});

test("Shift and click copies the coordinates of the map when this is switched on", async () => {
    const { vault, map } = await openMap([], { data: { copyOnClick: false } });
    await fire(map, "click", [51.12346, -11.98764], "Shift");
    assert.equal(clipboard.text, null);
    vault.plugin.data.copyOnClick = true;
    await fire(map, "click", [51.12346, -11.98764], "Shift");
    assert.equal(clipboard.text, "51.1235, -11.9876");
});

test("copied coordinates can be used in a note, whatever the language", {
    todo: "BUG MB-26: coordinates are copied with a decimal comma"
}, async () => {
    const { map } = await openMap([], { data: { copyOnClick: true } });
    language.value = "de";
    await fire(map, "click", [51.12346, -11.98764], "Shift");
    assert.deepEqual(JSON.parse(`[${clipboard.text}]`), [51.1235, -11.9876]);
});

test("a marker still opens its note after a circle was drawn", async () => {
    const { vault, map } = await openMap([marker("a", [51, 11], { link: "Note" })]);
    await drawCircle(map, [50, 10], [50, 12]);
    await fire(map.markers[0], "click");
    assert.equal(vault.app.workspace.opened.length, 1);
});

// --- markers in the code block ---

test("a marker of the code block has a type, a note, a description and zoom limits", async () => {
    const { vault, map } = await openMap([], {
        lines: ["defaultZoom: 5", "marker:", '  - city,51.5,-11.25,[[Note|the note]],Old town,2,9', "  - default,52,12,,,3,"]
    });
    const [town, plain] = map.markers;
    const { type, description, minZoom, maxZoom, latLng } = town;
    assert.deepEqual({ type, description, minZoom, maxZoom, loc: [latLng.lat, latLng.lng] }, {
        type: "city", description: "Old town", minZoom: 2, maxZoom: 9, loc: [51.5, -11.25]
    });
    await fire(town, "click");
    assert.deepEqual(vault.app.workspace.opened.map((o) => o.link), ["Note"]);
    assert.deepEqual([plain.minZoom, plain.maxZoom], [3, null]);
    assert.deepEqual(shownMarkers(map), [[51.5, -11.25], [52, 12]]);
});

test("a line without a usable place is left out with a hint", async () => {
    const { map } = await openMap([], { lines: ["marker:", "  - default, north, 11", "  - default, 51, east", "  - default, 52, 12"] });
    assert.deepEqual(shownMarkers(map), [[52, 12]]);
    assert.deepEqual(obsidian.notices.filter((n) => /Could not parse/.test(n)), ["Could not parse latitude", "Could not parse longitude"]);
});

// --- zoom limits ---

test("a marker is only shown within its zoom limits, and saved all the same", async () => {
    const { map, saved } = await openMap([marker("a", [51, 11], { minZoom: 4, maxZoom: 6 }), marker("b", [52, 12])], {
        lines: ["defaultZoom: 5", "minZoom: 1", "maxZoom: 9"]
    });
    const shown = [];
    for (const zoom of [5, 3, 4, 6, 7, 5]) {
        await setZoom(map, zoom);
        shown.push([zoom, shownMarkers(map).length]);
    }
    assert.deepEqual(shown, [[5, 2], [3, 1], [4, 2], [6, 2], [7, 1], [5, 2]]);
    await setZoom(map, 3);
    await pick(map, "city", [40, 0]);
    const { minZoom, maxZoom } = (await saved()).find((m) => m.id === "a");
    assert.deepEqual([minZoom, maxZoom], [4, 6]);
});

// --- the dialog ---

const advanced = (dialog) => setting(dialog, "Show Advanced Options")[0].enter(true);
test("everything entered in the dialog is saved", async () => {
    const { map, saved } = await openMap([marker("a", [51, 11]), marker("b", [52, 12])], { lines: ["defaultZoom: 5"] });
    await edit(map.markers[0], async (dialog) => {
        await setting(dialog, "Marker Type")[0].enter("city");
        await setting(dialog, "Note to Open")[0].enter("Note");
        await setting(dialog, "Description")[0].enter("Old town");
        await advanced(dialog);
        await setting(dialog, "Display Tooltip")[0].enter("always");
        await setting(dialog, "Min Zoom")[0].enter("3");
        await setting(dialog, "Max Zoom")[0].enter("8");
    });
    const [a, b] = await saved();
    const { type, link, description, tooltip, minZoom, maxZoom, loc } = a;
    assert.deepEqual({ type, link, description, tooltip, minZoom, maxZoom, loc }, {
        type: "city", link: "Note", description: "Old town", tooltip: "always", minZoom: 3, maxZoom: 8, loc: [51, 11]
    });
    assert.deepEqual([b.type, b.link ?? null], ["default", null]);
    assert.match(popupText(map), /Old town/);
});

test("closing the dialog without a change changes nothing", async () => {
    const full = marker("a", [51, 11], { type: "city", link: "Note", description: "Old town", minZoom: 2, maxZoom: 9 });
    const { map, saved } = await openMap([full], { lines: ["defaultZoom: 5"] });
    await edit(map.markers[0], advanced);
    const [after] = await saved();
    assert.deepEqual({ ...after, ...full }, after);
});

test("a command is chosen by its name and saved by its ID", async () => {
    const { vault, map, saved } = await openMap([marker("a", [51, 11], { link: "Note" })]);
    vault.app.commandList.push({ id: "daily", name: "Daily note" });
    await edit(map.markers[0], async (dialog) => {
        await advanced(dialog);
        await setting(dialog, "Execute Command")[0].enter(true);
        await setting(dialog, "Command to Execute")[0].enter("Daily note");
    });
    const [{ link, command }] = await saved();
    assert.deepEqual({ link, command }, { link: "daily", command: true });
    await fire(map.markers[0], "click");
    assert.deepEqual(vault.app.executed, ["daily"]);
});

test("the link of a marker can be removed", async () => {
    const { map, saved } = await openMap([marker("a", [51, 11], { link: "Note" })]);
    await edit(map.markers[0], (dialog) => setting(dialog, "Note to Open")[0].enter(""));
    assert.equal((await saved())[0].link || null, null);
});

test("a tooltip that is always shown goes away with the text of the marker", async () => {
    const { map, saved } = await openMap([marker("a", [51, 11], { link: "Note", tooltip: "always" })]);
    await edit(map.markers[0], (dialog) => setting(dialog, "Note to Open")[0].enter(""));
    assert.equal(popupText(map), "");
    assert.equal((await saved())[0].tooltip, "always");
});

test("the tooltip can always be shown before the marker has a text", async () => {
    const { map, saved } = await openMap([marker("a", [51, 11])]);
    await edit(map.markers[0], async (dialog) => {
        await advanced(dialog);
        await setting(dialog, "Display Tooltip")[0].enter("always");
    });
    assert.equal((await saved())[0].tooltip, "always");
});

test("a zoom limit can be removed", async () => {
    const { map, saved } = await openMap([marker("a", [51, 11], { minZoom: 1, maxZoom: 9 })], { lines: ["defaultZoom: 5"] });
    await edit(map.markers[0], async (dialog) => {
        await advanced(dialog);
        await setting(dialog, "Max Zoom")[0].enter("");
    });
    assert.equal((await saved())[0].maxZoom ?? null, null);
    assert.equal(shownMarkers(map).length, 1);
});

test("a marker whose type was changed can be deleted", async () => {
    const { map, saved } = await openMap([marker("a", [51, 11])]);
    await edit(map.markers[0], (dialog) => setting(dialog, "Marker Type")[0].enter("city"));
    await pick(map.markers[0], "Delete Marker");
    assert.deepEqual(await saved(), []);
    assert.deepEqual(shownMarkers(map), []);
});

// --- marker types ---

test("the types of a `markers.json` next to the note can be used as well", async () => {
    const vault = await start({
        notes: {
            "Atlas/Map.md": mapNote("id: one", "marker: camp,51,11"),
            "Atlas/markers.json": JSON.stringify([markerType("camp"), markerType("city", { iconName: "bed" })]),
            "Other.md": mapNote("id: two")
        },
        data: { markerIcons: TYPES, mapMarkers: [] }
    });
    const { map } = await vault.open("Atlas/Map.md");
    assert.equal(map.markers[0].type, "camp");
    assert.equal(map.markerIcons.get("city").markerIcon.iconName, "bed");
    assert.deepEqual((await vault.open("Other.md")).map.markerTypes, ["default", "city", "port"]);
});

test("an unreadable `markers.json` does not change the type of a saved marker", async () => {
    const vault = await start({
        notes: { "Atlas/Map.md": mapNote("id: one"), "Atlas/markers.json": "[{" },
        data: { markerIcons: TYPES, mapMarkers: [savedMap("one", { markers: [marker("a", [51, 11], { type: "camp" })] })] }
    });
    const page = await vault.open("Atlas/Map.md");
    assert.deepEqual(shownMarkers(page.map), [[51, 11]]);
    assert.match(obsidian.notices.join("\n"), /"camp" does not exist/);
    await page.close();
    assert.equal((await vault.savedMap("one")).markers[0].type, "camp");
});
