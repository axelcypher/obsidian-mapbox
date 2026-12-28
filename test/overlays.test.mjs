// Circles: drawing, editing in the dialog, units and scale, and measuring distances.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
    circle,
    consoleErrors,
    drag,
    drawCircle,
    edit,
    fire,
    language,
    mapNote,
    marker,
    obsidian,
    pick,
    popupText,
    savedMap,
    setting,
    settle,
    shownCircles,
    start
} from "./helpers.mjs";

const IMAGE = { lines: ["image: [[map.png]]", "bounds: [[0, 0], [100, 100]]"], layer: "%5B%5Bmap.png%5D%5D" };
/** An open map with these saved circles and markers. */
async function openMap(saved = {}, ...lines) {
    const vault = await start({
        notes: { "Map.md": mapNote("id: one", ...lines), "map.png": "" },
        data: { markerIcons: [], mapMarkers: [savedMap("one", saved)] }
    });
    const page = await vault.open("Map.md");
    return { vault, page, map: page.map, saved: async () => (await vault.savedMap("one"))?.overlays ?? [] };
}
/** The circle around this latitude; the others are far away from the pointer. */
function only(map, latitude) {
    const target = map.overlays.find((o) => o.loc[0] === latitude);
    for (const o of map.overlays) {
        const x = o === target ? 0 : 5000;
        o.leafletInstance.getElement().getBoundingClientRect = () => ({ x, y: 0, width: 512, height: 512 });
    }
    return target;
}
/** Radii in whole meters. */
const radii = (map) => shownCircles(map).map(([, , radius]) => Math.round(radius));

test("a drawn circle reaches from its centre to the second click and is saved like that", async () => {
    const { map, saved } = await openMap({}, "overlayColor: green", "unit: km");
    await drawCircle(map, [50, 10], [51, 10]);
    assert.deepEqual(radii(map), [111195]);
    const [{ loc, radius, unit, color, mutable }] = await saved();
    assert.deepEqual({ loc, radius: Math.round(radius * 1000), unit, color, mutable }, {
        loc: [50, 10], radius: 111195, unit: "km", color: "green", mutable: true
    });
});

test("Escape stops drawing without a circle", async () => {
    const { vault, map, saved } = await openMap();
    await fire(map, "contextmenu", [50, 10], "Shift");
    await fire(map, "mousemove", [51, 10]);
    vault.app.press("Escape");
    await fire(map, "click", [51, 10]);
    assert.deepEqual(await saved(), []);
    assert.deepEqual(shownCircles(map), []);
});

test("after Escape only one circle is drawn", async () => {
    const { vault, map, saved } = await openMap();
    await fire(map, "contextmenu", [40, 10], "Shift");
    vault.app.press("Escape");
    await settle();
    await drawCircle(map, [50, 10], [51, 10]);
    assert.equal((await saved()).length, 1);
});

test("a circle does not belong to the marker of a cancelled one", async () => {
    const { vault, map, saved } = await openMap({ markers: [marker("a", [40, 10])] });
    await fire(map.markers[0], "contextmenu", [40, 10], "Shift");
    vault.app.press("Escape");
    await settle();
    await drawCircle(map, [50, 10], [51, 10]);
    assert.deepEqual((await saved()).map((o) => [o.loc, o.marker]), [[[50, 10], null]]);
});

test("a circle drawn around a marker follows it, also after a restart", async () => {
    let { vault, page, map, saved } = await openMap({ markers: [marker("a", [50, 10])] });
    await fire(map.markers[0], "contextmenu", [50, 10], "Shift");
    await fire(map, "mousemove", [51, 10]);
    await fire(map, "click", [51, 10]);
    await drag(map.markers[0], [52, 12]);
    assert.deepEqual((await saved())[0].loc, [52, 12]);
    await page.close();
    vault = await vault.restart();
    ({ map } = await vault.open("Map.md"));
    await drag(map.markers[0], [53, 13]);
    assert.deepEqual((await vault.savedMap("one")).overlays[0].loc, [53, 13]);
});

test("the circle on the map shows its description and radius", async () => {
    const { map } = await openMap({ overlays: [circle([51, 11], { radius: 1500, unit: "m" })] }, "unit: km");
    await fire(map.overlays[0], "click", [51, 11]);
    assert.equal(popupText(map), "Forest (1.5 km)");
});

test("radii in the note can have any unit of length", async () => {
    const { map } = await openMap({}, "overlay:", "  - [red, [1, 1], 5 mi]", "  - [red, [2, 2], 300 ft]", "  - ['#00FF00', [3, 3], 2 kilometers, Camp]");
    assert.deepEqual(radii(map).sort((a, b) => a - b), [91, 2000, 8047]);
    assert.deepEqual(map.overlays.map(({ data }) => data.color).sort(), ["#00FF00", "red", "red"]);
});

test("a circle without a unit is in meters, as the README says", {
    todo: "BUG MB-27: a radius that is only a number is left out without a hint"
}, async () => {
    const { map } = await openMap({}, "overlay: [red, [1, 1], 500, Camp]");
    assert.deepEqual(radii(map), [500]);
});

test("the text of a circle is shown as text, not run as HTML", async () => {
    const { map } = await openMap({}, "overlay: [red, [51, 11], 5 km, '<img src=\"x\" onerror=\"alert(1)\">']");
    await fire(map.overlays[0], "mouseover", [51, 11]);
    const shown = map.overlays[0].popup.leafletInstance.getElement();
    assert.equal(shown.querySelectorAll("img").length, 0);
    assert.match(shown.textContent, /<img src="x"/);
});

// --- the dialog ---

test("radius, description and color entered in the dialog are saved", async () => {
    const { map, saved } = await openMap({ overlays: [circle([51, 11]), circle([20, 20])] });
    await edit(only(map, 51), async (dialog) => {
        await setting(dialog, "Overlay Radius")[0].enter("40");
        await setting(dialog, "Overlay Description")[0].enter("Old wood");
        const color = dialog.querySelectorAll("input").find((i) => i.getAttribute("type") === "color");
        color.oninput({ target: { value: "#ff0000" } });
    }, [51, 11]);
    const [other, changed] = (await saved()).sort((a, b) => a.loc[0] - b.loc[0]);
    assert.deepEqual([changed.radius, changed.unit, changed.desc, changed.color], [40, "km", "Old wood", "#ff0000"]);
    assert.deepEqual([other.radius, other.desc, other.color], [25, "Forest", "blue"]);
    assert.deepEqual(radii(map).sort((a, b) => a - b), [25000, 40000]);
    assert.deepEqual(consoleErrors(), []);
});

test("a circle is deleted in the menu or in the dialog, and only this one", async () => {
    const { map, saved } = await openMap({ overlays: [circle([51, 11]), circle([20, 20]), circle([0, 0])] });
    await pick(only(map, 51), "Delete Overlay", [51, 11]);
    assert.deepEqual((await saved()).map((o) => o.loc[0]).sort(), [0, 20]);
    await edit(only(map, 20), (dialog) => setting(dialog)[0].click(), [20, 20]);
    assert.deepEqual((await saved()).map((o) => o.loc[0]), [0]);
    assert.equal(shownCircles(map).length, 1);
});

/** Opens the dialog of a circle, enters this radius (or leaves what is there) and returns the radius that is saved. */
async function radiusAfterDialog(more, { lines = [], lang = "en", enter } = {}) {
    const { page, map, saved } = await openMap({ overlays: [circle([51, 11], more)] }, ...lines);
    language.value = lang;
    await edit(map.overlays[0], async (dialog) => {
        const [field] = setting(dialog, "Overlay Radius");
        await field.enter(enter ?? field.getValue());
    }, [51, 11]);
    await page.close();
    return (await saved())[0].radius;
}
test("leaving the field of the radius unchanged keeps it", async () => {
    assert.equal(await radiusAfterDialog({ radius: 1500, unit: "m" }), 1500);
});

test("leaving the field of the radius unchanged keeps it in German", async () => {
    assert.equal(await radiusAfterDialog({ radius: 2.5 }, { lang: "de" }), 2.5);
});

test("leaving the field of the radius unchanged keeps a small circle", async () => {
    assert.equal(await radiusAfterDialog({ radius: 0.03 }), 0.03);
});

test("leaving the field of the radius unchanged keeps it on a map with a scale", async () => {
    const circleOnImage = { radius: 10, unit: "m", layer: IMAGE.layer };
    assert.equal(await radiusAfterDialog(circleOnImage, { lines: [...IMAGE.lines, "unit: m", "scale: 2"] }), 10);
});

test("a radius that is not a number is refused", async () => {
    assert.equal(await radiusAfterDialog({ radius: 25 }, { enter: "wide" }), 25);
});

test("on a map with a scale the dialog and the text show the measured radius", async () => {
    const saved = { overlays: [circle([50, 50], { radius: 10, unit: "m", layer: IMAGE.layer })] };
    const { map } = await openMap(saved, ...IMAGE.lines, "unit: m", "scale: 2");
    await fire(map.overlays[0], "click", [50, 50]);
    assert.equal(popupText(map), "Forest (20 m)");
    await edit(map.overlays[0], (dialog) => setting(dialog, "Overlay Radius")[0].enter("30"), [50, 50]);
    assert.deepEqual(radii(map), [15]);
});

test("a circle of an image map has the same size after it was converted to the code block", async () => {
    const saved = { overlays: [circle([50, 50], { radius: 10, unit: "km", layer: IMAGE.layer })] };
    let { vault, page, map } = await openMap(saved, ...IMAGE.lines, "unit: km", "scale: 2");
    await pick(map.overlays[0], "Convert to Code Block", [50, 50]);
    await page.close();
    assert.match(vault.read("Map.md"), /"20 km"/);
    vault = await vault.restart();
    ({ map } = await vault.open("Map.md"));
    assert.deepEqual(radii(map), [10]);
});

// --- several circles at one place ---

test("where circles lie on each other, a menu offers the marker and every circle, the smallest first", async () => {
    const { map, saved } = await openMap({
        overlays: [circle([51, 11], { radius: 50, desc: "large" }), circle([51, 11], { radius: 5, desc: "small" })]
    });
    await fire(map.overlays[0], "contextmenu", [51, 11]);
    const menu = obsidian.menus.at(-1);
    assert.deepEqual(menu.items.map((i) => i.title), ["Create Marker", "Overlay 1", "Overlay 2"]);
    await menu.pick("Overlay 1");
    await obsidian.menus.at(-1).pick("Delete Overlay");
    assert.deepEqual((await saved()).map((o) => o.desc), ["large"]);
});

// --- image maps ---

for (const scale of [1, 2]) {
    test(`a circle drawn on an image map in meters with the scale ${scale} has the size it was drawn with`, async () => {
        let { vault, page, map } = await openMap({}, ...IMAGE.lines, "unit: meters", `scale: ${scale}`);
        await drawCircle(map, [50, 50], [60, 50]);
        assert.deepEqual(radii(map), [10]);
        await page.close();
        vault = await vault.restart();
        assert.deepEqual(radii((await vault.open("Map.md")).map), [10]);
    });
}

test("a new color does not change the size of a circle on a map with a scale", async () => {
    const saved = { overlays: [circle([50, 50], { radius: 10, unit: "m", layer: IMAGE.layer })] };
    const { map } = await openMap(saved, ...IMAGE.lines, "unit: m", "scale: 2");
    const before = radii(map);
    await edit(map.overlays[0], (dialog) => {
        dialog.querySelectorAll("input").find((i) => i.getAttribute("type") === "color").oninput({ target: { value: "#ff0000" } });
    }, [50, 50]);
    assert.deepEqual(radii(map), before);
});

test("a circle drawn on an image map without a unit has the size it was drawn with", async () => {
    const { map } = await openMap({}, ...IMAGE.lines);
    await drawCircle(map, [50, 50], [60, 50]);
    assert.deepEqual(radii(map), [10]);
});

test("a circle of the code block is shown on an image map", async () => {
    const { map } = await openMap({}, ...IMAGE.lines, "unit: meters", "overlay: [red, [50, 50], 10 m, Camp]");
    assert.equal(map.overlays.length, 1);
    assert.equal(shownCircles(map).length, 1);
});

// --- measuring ---

test("Shift and click measures distances, over several points, without changing the map", async () => {
    const { map, saved } = await openMap({}, "unit: km");
    await fire(map, "click", [0, 0], "Shift");
    await fire(map, "mousemove", [1, 0]);
    assert.equal(map.distanceDisplay.textEl.textContent, "111.2 km");
    await fire(map, "click", [1, 0], "Shift");
    await fire(map, "mousemove", [3, 0]);
    assert.equal(map.distanceDisplay.textEl.textContent, "333.6 km");
    await fire(map, "click", [3, 0]);
    assert.equal(map.isDrawing, false);
    assert.deepEqual(await saved(), []);
});

test("distances on an image map use its scale", async () => {
    const { map } = await openMap({}, ...IMAGE.lines, "unit: feet", "scale: 5");
    await fire(map, "click", [10, 10], "Shift");
    await fire(map, "mousemove", [20, 10]);
    assert.equal(map.distanceDisplay.textEl.textContent, "50 feet");
});

test("a second distance in brackets is multiplied by `distanceMultiplier`", async () => {
    const { map } = await openMap({}, ...IMAGE.lines, "unit: feet", "scale: 5", "distanceMultiplier: 3");
    await fire(map, "click", [10, 10], "Shift");
    await fire(map, "mousemove", [20, 10]);
    assert.equal(map.distanceDisplay.textEl.textContent, "50 (150) feet");
    await fire(map, "click", [20, 10], "Shift");
    await fire(map, "mousemove", [40, 10]);
    assert.equal(map.distanceDisplay.textEl.textContent, "150 (450) feet");
});
