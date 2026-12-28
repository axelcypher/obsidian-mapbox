import { ungzip } from "pako";
import {
    MarkdownRenderChild,
    TFile,
    Notice,
    CachedMetadata,
    resolveSubpath,
    TFolder,
    Vault,
    MarkdownView,
    TAbstractFile
} from "obsidian";
import type geojson from "geojson";

import { parse as parseCSV } from "papaparse";

import type {
    BlockParameters,
    LeafletMapOptions,
    MapMarkerData,
    SavedMarkerProperties,
    SavedOverlayData
} from "../../types";
import type ObsidianLeaflet from "src/main";
import type { BaseMapType, ImageLayerData } from "../../types/map";

import Watcher from "../utils/watcher";
import { RealMap, ImageMap } from "../map/map";
import Loader from "../worker/loader";

import { Length } from "convert/dist/types/units";
import {
    addToCodeBlock,
    decodeLink,
    getId,
    OVERLAY_TAG_REGEX,
    DEFAULT_BLOCK_PARAMETERS,
    parseLink,
    readZoom,
    getHeight,
    getHex,
    VIEW_TYPE,
    TILE_SUBDOMAINS_SPILT
} from "../utils";
import convert from "convert";
import t from "../l10n/locale";
import { LeafletMapView } from "src/map/view";
import { Marker, Overlay } from "src/layer";
import { promisify } from "util";

declare module "leaflet" {
    interface Map {
        isFullscreen(): boolean;
    }
}
type ImmutableMarker = [
    type: string,
    lat: number,
    long: number,
    link: string,
    layer: string,
    command: boolean,
    id: string,
    desc: string,
    minZoom: number,
    maxZoom: number,
    tag?: string
];
type ImmutableOverlay = [
    color: string,
    loc: [number, number],
    length: string,
    desc: string,
    id: string
];

/** The markers in `mapmarkers` of a note have an ID of their own, its circles belong to the one of `location`. */
const mapmarkersId = (id: string) => `${id}-mapmarkers`;

/** The places in a property: one or a list of them, as numbers or text. What is none has NaN in it. */
function readLocations(location: unknown): [number, number][] {
    const read = (value: unknown) =>
        typeof value === "number"
            ? value
            : typeof value === "string" && value.trim()
            ? Number(value.split("%").shift())
            : NaN;
    const list =
        location instanceof Array && location[0] instanceof Array
            ? location
            : [location];
    return list.map((place) => {
        if (typeof place === "string") {
            place = place.replace(/[\[\]]/g, "").split(",");
            // it may have decimal commas, which cannot be told from the one between the numbers
            if (place.length != 2) return [NaN, NaN];
        }
        if (!(place instanceof Array)) return [NaN, NaN];
        return [read(place[0]), read(place[1])];
    });
}

export class LeafletRenderer extends MarkdownRenderChild {
    watchers: WeakMap<TFile, Watcher> = new WeakMap();
    loader: Loader = new Loader(this.plugin.app);
    resize: ResizeObserver;
    map: BaseMapType;
    private mapBuilt: Promise<void>;
    verbose: boolean;
    parentEl: HTMLElement;
    options: LeafletMapOptions;
    file: TFile;
    preserveAspect: boolean;
    aspect: number;
    constructor(
        public plugin: ObsidianLeaflet,
        private sourcePath: string,
        containerEl: HTMLElement,
        public params: BlockParameters,
        public source: string
    ) {
        super(containerEl);

        this.params = {
            ...DEFAULT_BLOCK_PARAMETERS,
            ...params
        };

        this.parentEl = containerEl;

        let hasAdditional = this.params.imageOverlay?.length > 0 ?? false;

        if (this.params.image != "real") {
            hasAdditional = hasAdditional || this.params.layers.length > 1;
        } else {
            hasAdditional =
                hasAdditional ||
                [
                    this.params.osmLayer,
                    ...[this.params.tileServer].flat(),
                    ...[this.params.tileOverlay].flat()
                ].filter((v) => v).length > 1;
        }

        let file = this.app.vault.getAbstractFileByPath(this.sourcePath);
        if (file instanceof TFile) {
            this.file = file;
        }
        let tileLayer: string[] = [];
        if (this.params.tileServer && this.params.tileServer.length) {
            tileLayer = [this.params.tileServer].flat();
        }
        let tileOverlay: string[] = [];
        if (this.params.tileOverlay && this.params.tileOverlay.length) {
            tileOverlay = [this.params.tileOverlay].flat();
        }
        let tileSubdomains: string[] = [];

        if (this.params.tileSubdomains && this.params.tileSubdomains.length) {
            tileSubdomains = [this.params.tileSubdomains]
                .flat()
                .map((s) => s.split(TILE_SUBDOMAINS_SPILT))
                .flat();
        }

        this.options = {
            bounds: this.params.bounds,
            context: this.sourcePath,
            darkMode: `${this.params.darkMode}` === "true",
            defaultZoom: +this.params.defaultZoom,
            distanceMultiplier: this.params.distanceMultiplier,
            draw: this.params.draw ?? this.plugin.data.enableDraw,
            drawColor: getHex(this.params.drawColor),
            geojsonColor: getHex(this.params.geojsonColor),
            gpxColor: getHex(this.params.gpxColor),
            hasAdditional,
            height: this.getHeight(this.params.height),
            id: this.params.id,
            imageOverlays: [],
            isInitiativeView: this.params.isInitiativeView,
            isMapView: this.params.isMapView,
            layers: this.params.layers,
            lock: this.params.lock,
            maxZoom: +this.params.maxZoom,
            minZoom: +this.params.minZoom,
            noUI: this.params.noUI ?? false,
            osmLayer: this.params.osmLayer,
            overlayTag: this.params.overlayTag,
            overlayColor: this.params.overlayColor,
            recenter: this.params.recenter,
            scale: this.params.scale,
            noScrollZoom: this.params.noScrollZoom,
            tileLayer,
            tileOverlay,
            tileSubdomains: tileSubdomains,
            type: this.params.image != "real" ? "image" : "real",
            unit: this.params.unit ?? this.plugin.defaultUnit,
            verbose: this.params.verbose,
            zoomDelta: +this.params.zoomDelta,
            zoomFeatures: this.params.zoomFeatures,
            zoomMarkers: this.params.showAllMarkers
        };

        this.preserveAspect = this.params.preserveAspect ?? false;

        this.containerEl.style.height = this.options.height;
        this.containerEl.style.width = this.params.width ?? "100%";
        this.containerEl.style.backgroundColor = "var(--background-secondary)";

        this.resize = new ResizeObserver(() => {
            const bound = this.containerEl.getBoundingClientRect();
            if (this.preserveAspect && bound.width > 0 && bound.height > 0) {
                if (this.aspect == undefined) {
                    this.aspect = bound.width / bound.height;
                }
                const height = bound.width / this.aspect;
                this.map.contentEl.style.height = `${height}px`;
            }
            if (this.map && this.map.rendered) {
                this.map.leafletInstance.invalidateSize();
            }
        });
        this.mapBuilt = this.buildMap();

        this.resize.observe(this.containerEl);
    }
    /**
     * Moves a marker or an overlay from the saved data into the code block. It stays where it is if that fails, for
     * example in the map view, which belongs to no note.
     */
    async placeLayerInCodeBlock(layer: Marker | Overlay) {
        const type =
            layer instanceof Marker
                ? layer.command
                    ? "commandMarker"
                    : "marker"
                : "overlay";
        const line = `${type}: ${layer.toCodeBlock()}`;
        /** Puts the layer into the saved data or takes it out, for all views of this map. */
        const save = (mutable: boolean) => {
            layer.mutable = mutable;
            if (layer instanceof Marker) {
                this.map.trigger(
                    mutable ? "marker-added" : "marker-deleted",
                    layer
                );
            }
            this.plugin.mapChanged(this.map);
        };
        let source: string = null;
        try {
            await this.app.vault.process(this.file, (note) => {
                const changed = addToCodeBlock(note, this.source, line);
                if (changed == null) return note;

                source = this.source;
                this.source = `${source.trimEnd()}\n${line}\n`;
                /**
                 * Obsidian draws the map again as soon as the note is written.
                 * The saved data must be without the layer by then.
                 */
                save(false);
                return changed;
            });
            if (source != null) return;
        } catch (e) {
            console.error(e);
            if (source != null) {
                this.source = source;
                save(true);
            }
        }
        new Notice(
            t(
                "The code block of this map could not be changed. Nothing was converted."
            )
        );
    }

    setHeight(height: string) {
        this.containerEl.style.height = height;
        if (!this.map) return;
        this.map.contentEl.style.height = height;
        this.map.leafletInstance.invalidateSize();
    }

    /**
     * Use this to get the map instance instead of renderer.map when it might not be defined yet
     */
    async getMap(): Promise<BaseMapType> {
        await this.mapBuilt;
        return this.map;
    }

    async buildMap(): Promise<void> {
        this.options.localMarkerTypes = await this.plugin.getLocalFileMarkers(
            this.file
        );

        if (this.options.type === "real") {
            this.map = new RealMap(this, this.options);
        } else {
            this.map = new ImageMap(this, this.options);

            this.loader.on(
                `${this.map.id}-layer-data-ready`,
                (layer: ImageLayerData) => {
                    this.map.log(
                        `Data ready for layer ${decodeURIComponent(layer.id)}.`
                    );
                    if (this.map instanceof ImageMap) {
                        this.map.registerLayerToBuild(layer);
                    }
                }
            );

            this.map.log(`Loading layer data for ${this.map.id}.`);
            this.loader.loadImage(this.map.id, this.options.layers);
        }

        this.map.on("removed", () => this.resize.disconnect());
        this.map.on(
            "should-save",
            async () => this.plugin.mapChanged(this.map)
        );

        this.map.on(
            "create-immutable-layer",
            async (layer: Marker | Overlay) => {
                await this.placeLayerInCodeBlock(layer);
            }
        );

        this.loadSavedData();
        await this.loadImmutableData();
        await this.loadFeatureData();

        /** Get initial coordinates and zoom level */
        this.map.log("Getting initiatial coordinates.");
        const { coords, zoomDistance } = await this.getCoordinates(
            this.params.lat,
            this.params.long,
            this.params.coordinates,
            this.params.zoomTag,
            this.map
        );

        let imageOverlayData;
        if (this.params.imageOverlay?.length) {
            const images = await Promise.all(
                this.params.imageOverlay.map(async ([img, ...bounds]) => {
                    try {
                        const image = await this.loader.loadImageAsync(img);
                        return { ...image, bounds };
                    } catch (e) {
                        // the loader has shown a hint
                    }
                })
            );
            imageOverlayData = images.filter((image) => image);
        }

        this.map.render({
            coords,
            zoomDistance,
            imageOverlayData
        });
    }

    async onload() {
        await this.mapBuilt;
        this.map.log("MarkdownRenderChild loaded. Appending map.");
        this.containerEl.appendChild(this.map.contentEl);
        // added because bound's get somehow messed up in the render process and only normalize when calling this.
        // haven't found the cause of the issue, but that seems to work around it. see issue #412
        this.map.leafletInstance.invalidateSize();

        if (!this.parentEl.contains(this.containerEl)) {
            this.map.log(
                "Map element is off the page and not loaded into DOM. Will auto-detect and reset zoom."
            );
            const observer = new MutationObserver((mutationsList, observer) => {
                // Use traditional 'for loops' for IE 11
                for (const mutation of mutationsList) {
                    if (
                        mutation.type === "childList" &&
                        Array.from(this.parentEl.children).includes(
                            this.containerEl.parentElement
                        )
                    ) {
                        this.map.resetZoom();
                        observer.disconnect();
                    }
                }
            });
            observer.observe(this.parentEl, {
                attributes: false,
                childList: true,
                subtree: false
            });
        }
    }

    async onunload() {
        this.map.log("Unloading map.");

        super.onunload();

        this.loader?.unload();

        this.resize?.disconnect();

        /** In any case, the old state of a closed map would overwrite later changes. */
        this.plugin.maps = this.plugin.maps.filter((m) => m.map != this.map);

        try {
            this.map.remove();
        } catch (e) {}

        /** The note may have another name by now than when the map was drawn. */
        const mapFile = this.plugin.mapFiles.find(
            ({ file }) => file === this.file?.path
        );
        if (!mapFile) return;

        const fileContent = await this.plugin.app.vault.read(this.file);
        const id = `${this.map.id}`.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const block = new RegExp(
            `\`\`\`leaflet[\\s\\S]*?\\bid:\\s?${id}\\s*\\n[\\s\\S]*?\`\`\``
        );
        if (!block.test(fileContent)) {
            this.map.log("Map instance was removed from note.");
            //Block was deleted or id was changed
            mapFile.maps = mapFile.maps.filter((mapId) => mapId != this.map.id);
        }

        await this.plugin.saveSettings();
    }
    getHeight(height: string): string {
        try {
            if (!/\d+(px|%)/.test(height))
                throw new Error(t("Unparseable height provided."));
            if (/\d+%/.test(height)) {
                const view =
                    this.app.workspace.getActiveViewOfType(MarkdownView) ??
                    this.app.workspace.getActiveViewOfType(LeafletMapView);

                const element = view.contentEl;

                let [, perc] = height.match(/(\d+)%/);

                let computedStyle = getComputedStyle(element);

                let clHeight = element.clientHeight; // height with padding

                clHeight -=
                    parseFloat(computedStyle.paddingTop) +
                    parseFloat(computedStyle.paddingBottom);

                height = `${(clHeight * Number(perc)) / 100}px`;
            }
        } catch (e) {
            new Notice(
                t("There was a problem with the provided height. Using 500px.")
            );
            height = "500px";
        } finally {
            return height;
        }
    }
    async loadFeatureData() {
        /** Get Markers from Parameters */
        let geojson = this.params.geojson,
            geojsonData: {
                data: geojson.GeoJsonObject;
                alias: string;
                note: string;
            }[] = [];
        if (!(geojson instanceof Array)) {
            geojson = [geojson];
        }
        const geoSet: Map<
            string,
            { path: string; alias?: string; note?: string }
        > = new Map(
            geojson
                ?.flat(Infinity)
                .filter((g) => g)
                .map((g) => {
                    let [path, alias = path, note] = g
                        .replace(/(\[|\])/g, "")
                        .split("|");
                    if (!alias?.length) alias = path;
                    return [path, { path, alias, note }];
                })
        );

        function collectGeos(
            abstractFile: TAbstractFile,
            geoSet: Map<
                string,
                { path: string; alias?: string; note?: string }
            >,
            depth: number
        ) {
            depth = depth - 1;
            if (depth < 0 || !abstractFile) {
                return;
            }
            if (
                abstractFile instanceof TFile &&
                ["json", "geojson"].includes(abstractFile.extension)
            ) {
                let p = abstractFile.path;
                geoSet.set(p, {
                    path: p,
                    alias: p.substring(
                        1 + p.lastIndexOf("/"),
                        p.lastIndexOf(".")
                    )
                });
            } else if (abstractFile instanceof TFolder) {
                abstractFile.children.forEach((file) =>
                    collectGeos(file, geoSet, depth)
                );
            }
        }

        if (this.params.geojsonFolder && this.params.geojsonFolder.length) {
            const f = this.params.geojsonFolder;
            const sub = this.sourcePath.substring(
                0,
                this.sourcePath.lastIndexOf("/")
            );
            let arr = Array.isArray(f) ? f : [f];
            for (let path of arr) {
                let abstractFile, depth;
                ({ abstractFile, path, depth } = this.filePathAndDepth(
                    path,
                    sub
                ));
                collectGeos(abstractFile, geoSet, depth);
            }
        }

        if (geoSet.size) {
            this.map.log("Loading GeoJSON files.");
            for (let { path, alias, note } of [...geoSet.values()]) {
                const file = this.plugin.app.metadataCache.getFirstLinkpathDest(
                    parseLink(path),
                    this.sourcePath
                );
                if (file && file instanceof TFile) {
                    const raw = await this.plugin.app.vault.read(file);
                    let data: geojson.GeoJsonObject;
                    try {
                        data = JSON.parse(raw);
                    } catch (e) {
                        new Notice(
                            t("Could not parse GeoJSON file") +
                                ` ${path}` +
                                "\n\n" +
                                e.message
                        );
                        continue;
                    }
                    geojsonData.push({ data, alias, note });
                }
            }
        }
        geojsonData.reverse(); //deeper Elements are 'contained' in shallow Geometries and must be added last!
        //this does NOT help though for parallel, large-scale Structures like Subway-Networks.
        //These must be added manually to avoid Overlay!

        let gpx = this.params.gpx,
            gpxData: { data: string; alias?: string }[] = [];
        let gpxIcons: {
            start: string;
            end: string;
            waypoint: string;
        } = {
            ...{ start: null, end: null, waypoint: null },
            ...this.params.gpxMarkers
        };
        if (!(gpx instanceof Array)) {
            gpx = [gpx];
        }

        let gpxSet: Map<string, { path: string; alias?: string }> = new Map(
            gpx
                ?.flat(Infinity)
                .filter((g) => g)
                .map((g) => {
                    let [path, alias = path] = g
                        .replace(/(\[|\])/g, "")
                        .split("|");
                    if (!alias?.length) alias = path;
                    return [path, { path, alias }];
                })
        );
        if (this.params.gpxFolder && this.params.gpxFolder.length) {
            for (let path of [this.params.gpxFolder].flat()) {
                let abstractFile =
                    this.plugin.app.vault.getAbstractFileByPath(path);
                if (!abstractFile) continue;
                if (
                    abstractFile instanceof TFile &&
                    abstractFile.extension === "gpx"
                )
                    gpxSet.set(path, { path });
                if (abstractFile instanceof TFolder) {
                    Vault.recurseChildren(abstractFile, (file) => {
                        if (
                            file instanceof TFile &&
                            (file.extension === "gpx" ||
                                file.path.endsWith(".gpx.gz"))
                        )
                            gpxSet.set(file.path, { path: file.path });
                    });
                }
            }
        }
        if (gpxSet.size) {
            this.map.log("Loading GPX files.");
            for (let { path, alias } of [...gpxSet.values()]) {
                const file = this.plugin.app.metadataCache.getFirstLinkpathDest(
                    parseLink(path),
                    this.sourcePath
                );
                if (file && file instanceof TFile) {
                    try {
                        let data: string;
                        if (file.extension === "gz") {
                            let dataBuffer =
                                await this.plugin.app.vault.readBinary(file);
                            data = ungzip(dataBuffer, { to: "string" });
                        } else {
                            data = await this.plugin.app.vault.read(file);
                        }
                        gpxData.push({ data, alias });
                    } catch (e) {
                        console.error(e);
                        new Notice(t("The file %1 could not be read.", path));
                    }
                }
            }
        }

        this.map.loadFeatureData({ geojsonData, gpxData, gpxIcons });
    }

    loadSavedData() {
        let mapData = this.plugin.data.mapMarkers.find(
            ({ id: mapId }) => mapId == this.params.id
        );

        if (!mapData) return;

        this.showSavedData(mapData);
    }
    showSavedData(mapData: MapMarkerData) {
        this.map.updateLockState(!!this.params.lock || mapData.locked);

        this.map.addMarker(
            ...(mapData.markers?.map((m) => {
                const layer =
                    this.map.type == "image" &&
                    decodeLink(m.layer) === m.layer
                        ? encodeURIComponent(m.layer)
                        : m.layer;
                return { ...m, mutable: true, layer };
            }) ?? [])
        );

        this.map.addOverlay(
            ...(mapData.overlays?.map((o) => ({ ...o, mutable: true })) ?? [])
        );

        this.map.addShapes(...(mapData.shapes ?? []));
    }

    async loadImmutableData() {
        if (
            (this.params.marker ?? []).length ||
            (this.params.commandMarker ?? []).length ||
            (this.params.markerTag ?? []).length ||
            (this.params.markerFile ?? []).length ||
            (this.params.markerFolder ?? []).length ||
            (this.params.linksTo ?? []).length ||
            (this.params.linksFrom ?? []).length ||
            (this.params.overlayTag ?? []).length
        ) {
            this.map.log("Loading immutable items.");
        }

        let { markers: immutableMarkers, overlays: immutableOverlays } =
            await this.getImmutableItems();

        if (
            (immutableMarkers ?? []).length ||
            (immutableOverlays ?? []).length
        ) {
            this.map.log(
                `Found ${immutableMarkers.length} markers and ${immutableOverlays.length} overlays.`
            );
        }
        this.showImmutableItems(immutableMarkers, immutableOverlays);
    }
    private showImmutableItems(
        markers: ImmutableMarker[],
        overlays: ImmutableOverlay[]
    ) {
        /** Build arrays of markers and overlays to pass to map */
        let markerArray: SavedMarkerProperties[] = markers.map(
            ([
                type,
                lat,
                long,
                link,
                layer,
                command,
                id,
                desc,
                minZoom,
                maxZoom
            ]) => {
                return {
                    type,
                    loc: [Number(lat), Number(long)],
                    percent: undefined,
                    link: link?.trim(),
                    id,
                    layer: layer || this.map.mapLayers[0]?.id,
                    mutable: false,
                    command,
                    description: desc,
                    minZoom,
                    maxZoom,
                    tooltip: "hover",
                    zoom: undefined
                };
            }
        );

        const immutableOverlayArray: SavedOverlayData[] = [];
        for (const [color, loc, length, desc, id = getId()] of overlays) {
            const [, radius, unit] =
                `${length}`.trim().match(OVERLAY_TAG_REGEX) ?? [];
            if (!radius || !this.isLength(unit || "m")) {
                new Notice(
                    t(
                        "Could not parse overlay radius. Please make sure it is in the format `<length> <unit>`."
                    ) + `\n\n${desc ?? length}`
                );
                continue;
            }
            if (!loc?.every((value) => isFinite(value))) {
                new Notice(
                    t("Could not parse location in %1", `${desc ?? length}`)
                );
                continue;
            }
            immutableOverlayArray.push({
                radius: Number(radius),
                loc,
                color,
                unit: unit ? (unit as Length) : undefined,
                layer: this.map.mapLayers[0]?.id,
                desc,
                id,
                mutable: false
            });
        }

        this.map.addMarker(...markerArray);

        this.map.addOverlay(...immutableOverlayArray);
    }
    /** Whether circles with this unit can be drawn on the map. */
    private isLength(unit: string) {
        if (unit === this.map.unit && this.map.type == "image") return true;
        try {
            convert(1)
                .from(unit as Length)
                .to(this.map.type == "image" ? this.map.unit : "m");
            return true;
        } catch (e) {
            return false;
        }
    }
    get app() {
        return this.plugin.app;
    }
    getImmutableMarkers() {
        let markers: ImmutableMarker[] = [];
        for (let marker of this.params.marker ?? []) {
            /* type, lat, long, link, layer, */
            const { data } = parseCSV<string>(marker);
            if (!data.length) {
                new Notice("No data");
                continue;
            }

            let [type, lat, long, link, description, minZoom, maxZoom, layer] =
                data[0];

            if (!type || !type.length || type === "undefined") {
                type = "default";
            }
            if (!lat || !lat.length || isNaN(Number(lat))) {
                new Notice(t("Could not parse latitude"));
                continue;
            }
            if (!long || !long.length || isNaN(Number(long))) {
                new Notice(t("Could not parse longitude"));
                continue;
            }
            link = parseLink(link);

            if (
                !description ||
                !description.length ||
                description === "undefined"
            ) {
                description = undefined;
            }
            markers.push([
                type,
                Number(lat),
                Number(long),
                link,
                layer,
                false,
                null,
                description,
                readZoom(minZoom),
                readZoom(maxZoom)
            ]);
        }
        for (let marker of this.params.commandMarker ?? []) {
            /* type, lat, long, link, description, minZoom, maxZoom, layer */
            const { data } = parseCSV<string>(marker);
            if (!data.length) {
                new Notice(t("No data for marker %1.", marker));
                continue;
            }

            let [type, lat, long, link, description, minZoom, maxZoom, layer] =
                data[0];

            if (!type || !type.length || type === "undefined") {
                type = "default";
            }
            if (!lat || !lat.length || isNaN(Number(lat))) {
                new Notice("Could not parse latitude");
                continue;
            }
            if (!long || !long.length || isNaN(Number(long))) {
                new Notice("Could not parse longitude");
                continue;
            }
            if (!link || !link.length || link === "undefined") {
                link = undefined;
            } else if (/\[\[[\s\S]+\]\]/.test(link)) {
                //obsidian wiki-link
                link = parseLink(link);
            }

            //find command id
            const commands = this.app.commands.listCommands();
            const id =
                commands.find(({ name: n, id }) => n == link || id == link)
                    ?.id ?? link;

            if (!layer || !layer.length || layer === "undefined") {
                layer = undefined;
            }
            markers.push([
                type,
                Number(lat),
                Number(long),
                id,
                layer,
                true,
                null,
                description,
                readZoom(minZoom),
                readZoom(maxZoom)
            ]);
        }
        return markers;
    }

    async getImmutableItems(): Promise<{
        markers: ImmutableMarker[];
        overlays: ImmutableOverlay[];
    }> {
        return new Promise(async (resolve, reject) => {
            let markers: ImmutableMarker[] = this.getImmutableMarkers(),
                overlaysToReturn: ImmutableOverlay[] = [];

            const {
                markerTag = [],
                filterTag = [],
                markerFile = [],
                markerFolder = [],
                linksTo = [],
                linksFrom = []
            } = this.params;

            function collectFiles(
                abstractFile: TAbstractFile,
                geoSet: Set<string>,
                depth: number
            ) {
                depth = depth - 1;
                if (depth < 0 || !abstractFile) {
                    return;
                }
                if (abstractFile instanceof TFile) {
                    geoSet.add(abstractFile.path);
                } else if (abstractFile instanceof TFolder) {
                    abstractFile.children.forEach((file) =>
                        collectFiles(file, geoSet, depth)
                    );
                }
            }

            if (
                markerFile.length ||
                markerFolder.length ||
                markerTag.length ||
                filterTag.length ||
                linksTo.length ||
                linksFrom.length
            ) {
                let files = new Set(markerFile);

                const sub = this.sourcePath.substring(
                    0,
                    this.sourcePath.lastIndexOf("/")
                );
                for (let path of markerFolder) {
                    let abstractFile, depth;
                    ({ abstractFile, path, depth } = this.filePathAndDepth(
                        path,
                        sub
                    ));
                    collectFiles(abstractFile, files, depth);
                }
                //get cache
                //error is thrown here because plugins isn't exposed on Obsidian App
                //@ts-expect-error
                const dvCache = app.plugins.plugins.dataview?.index;
                if (dvCache) {
                    if (markerTag.length > 0) {
                        const tagSet: Set<string> = new Set();
                        for (let tags of markerTag) {
                            const filtered: Set<string>[] = tags
                                .filter((tag) => tag)
                                .map((tag) => {
                                    if (!tag.includes("#")) {
                                        tag = `#${tag}`;
                                    }
                                    return dvCache.tags.getInverse(tag.trim());
                                });

                            if (!filtered.length) continue;
                            filtered
                                .reduce(
                                    (a, b) =>
                                        new Set(
                                            [...b].filter(
                                                Set.prototype.has,
                                                new Set(a)
                                            )
                                        )
                                )
                                .forEach(tagSet.add, tagSet);
                        }

                        tagSet.forEach(files.add, files);
                    }

                    if (filterTag.length > 0 && files.size) {
                        const tagSet: Set<string> = new Set();
                        for (let tags of filterTag) {
                            const filtered: Set<string>[] = tags
                                .filter((tag) => tag)
                                .map((tag) => {
                                    if (!tag.includes("#")) {
                                        tag = `#${tag}`;
                                    }
                                    return dvCache.tags.getInverse(tag.trim());
                                });

                            if (!filtered.length) continue;
                            filtered
                                .reduce(
                                    (a, b) =>
                                        new Set(
                                            [...b].filter(
                                                Set.prototype.has,
                                                new Set(a)
                                            )
                                        )
                                )
                                .forEach(tagSet.add, tagSet);
                        }
                        files = new Set([...files].filter(tagSet.has, tagSet));
                    }
                    for (let link of linksTo) {
                        //invMap -> linksTo
                        const file =
                            this.app.metadataCache.getFirstLinkpathDest(
                                parseLink(link),
                                ""
                            );
                        if (!file) continue;

                        const links = dvCache.links.invMap.get(file.path);

                        if (!links) continue;

                        links.forEach(files.add, files);
                    }
                    for (let link of linksFrom) {
                        //map -> linksFrom
                        const file =
                            this.app.metadataCache.getFirstLinkpathDest(
                                parseLink(link),
                                ""
                            );
                        if (!file) continue;

                        const links = dvCache.links.map.get(file.path);

                        if (!links) continue;

                        links.forEach(files.add, files);
                    }
                } else {
                    const errors: string[] = [];
                    if (markerTag.length) {
                        errors.push("markerTags");
                    }
                    if (linksTo.length) {
                        errors.push("linksTo");
                    }
                    if (linksFrom.length) {
                        errors.push("linksFrom");
                    }
                    if (errors.length)
                        new Notice(
                            t(
                                "The `%1` field%2 can only be used with the Dataview plugin installed.",
                                errors.reduce((res, k, i) =>
                                    [res, k].join(
                                        i ===
                                            errors.reduce((res, k, i) =>
                                                [res, k].join(
                                                    i === errors.length - 1
                                                        ? " and "
                                                        : ", "
                                                )
                                            ).length -
                                                1
                                            ? " and "
                                            : ", "
                                    )
                                ),
                                errors.length > 2 ? "s" : ""
                            )
                        );
                }

                for (let link of files) {
                    const path = parseLink(link);

                    if (!path) {
                        this.map.log(`Could not parse link for ${link}`);
                        continue;
                    }
                    const file = this.app.metadataCache.getFirstLinkpathDest(
                        path,
                        this.sourcePath
                    );
                    if (!file) {
                        new Notice(t("The note %1 was not found.", path));
                        continue;
                    }
                    if (!(file instanceof TFile) || file.extension !== "md")
                        continue;

                    const id = getId();
                    const items = this.readNote(file, id);
                    if (!items) continue;
                    markers.push(...items.markers);
                    overlaysToReturn.push(...items.overlays);

                    /** Register File Watcher to Update Markers/Overlays */
                    this.registerWatcher(file, id);
                }
            }
            if (this.params.overlay.length) {
                const arr = Array.isArray(this.params.overlay[0])
                    ? this.params.overlay
                    : ([this.params.overlay] as any[]);
                for (const overlay of arr.filter((o) => o && o.length)) {
                    try {
                        let [color, latlng, length, desc, id = getId()] =
                            typeof overlay == "string"
                                ? overlay.split(/,(?![^\[]*\])/)
                                : (overlay as [
                                      string,
                                      [number, number],
                                      string,
                                      string,
                                      string
                                  ]);
                        latlng =
                            typeof latlng == "string"
                                ? (latlng
                                      .replace(/(\[|\])/g, "")
                                      .split(",") as unknown as [
                                      number,
                                      number
                                  ])
                                : latlng;
                        const loc = [Number(latlng[0]), Number(latlng[1])];

                        overlaysToReturn.push([
                            color,
                            loc as [number, number],
                            length,
                            desc,
                            id
                        ]);
                    } catch (e) {
                        new Notice(
                            t(
                                "The overlay %1 could not be read.",
                                JSON.stringify(overlay)
                            )
                        );
                    }
                }
            }

            resolve({
                markers: markers,
                overlays: overlaysToReturn
            });
        });
    }

    /**
     * The markers and circles in the properties of a note, or null when it has none of these properties. What cannot be
     * read is left out with a hint.
     */
    private readNote(
        file: TFile,
        id: string
    ): { markers: ImmutableMarker[]; overlays: ImmutableOverlay[] } | null {
        const { frontmatter } =
            this.app.metadataCache.getFileCache(file) ?? {};
        if (
            !frontmatter?.location &&
            !frontmatter?.mapoverlay &&
            !frontmatter?.mapmarkers
        )
            return null;

        const markers: ImmutableMarker[] = [];
        const overlays: ImmutableOverlay[] = [];
        const { overlayTag, overlayColor } = this.params;
        const linkText = this.app.metadataCache.fileToLinktext(
            file,
            this.sourcePath,
            true
        );
        //error is thrown here because plugins isn't exposed on Obsidian App
        //@ts-expect-error
        const dvCache = app.plugins.plugins.dataview?.index;
        const tags: Set<string> = dvCache?.tags?.get(file.path) ?? new Set();
        const defaultType = () => this.plugin.getIconForTag(tags) || "default";
        const readable = ([lat, long]: [number, number]) => {
            if (!isNaN(lat) && !isNaN(long)) return true;
            new Notice(t("Could not parse location in %1", file.basename));
            return false;
        };

        const locations = frontmatter.location
            ? readLocations(frontmatter.location).filter(readable)
            : [];
        const [minZoom, maxZoom] = [frontmatter.mapzoom].flat();
        for (const [lat, long] of locations) {
            markers.push([
                frontmatter.mapmarker || defaultType(),
                lat,
                long,
                linkText,
                undefined,
                false,
                id,
                null,
                readZoom(minZoom),
                readZoom(maxZoom)
            ]);
        }

        for (const marker of [frontmatter.mapmarkers ?? []].flat()) {
            const [type, location, description, minZoom, maxZoom] =
                marker instanceof Array ? marker : [];
            const [place] = readLocations(location);
            if (!readable(place)) continue;
            markers.push([
                type || defaultType(),
                ...place,
                linkText,
                undefined,
                false,
                mapmarkersId(id),
                description,
                readZoom(minZoom),
                readZoom(maxZoom)
            ]);
        }

        if (frontmatter.mapoverlay) {
            const arr =
                frontmatter.mapoverlay[0] instanceof Array
                    ? frontmatter.mapoverlay
                    : [frontmatter.mapoverlay];
            for (const overlay of arr) {
                const [
                    color = overlayColor ?? "blue",
                    location = [0, 0],
                    length = "1 m",
                    desc
                ] = overlay instanceof Array ? overlay : [null, null];
                const [place] = readLocations(location);
                if (!readable(place)) continue;
                overlays.push([
                    color,
                    place,
                    length,
                    desc ?? t(`%1 overlay`, file.basename),
                    id
                ]);
            }
        }

        if (overlayTag in frontmatter && locations.length) {
            overlays.push([
                overlayColor,
                locations[0],
                frontmatter[overlayTag],
                `${file.basename}: ${overlayTag}`,
                id
            ]);
        }
        return { markers, overlays };
    }
    /** Shows a note as it is now, in place of what was read from it before. */
    updateNote(file: TFile, id: string) {
        this.map.removeImmutable(id, mapmarkersId(id));
        const { markers = [], overlays = [] } = this.readNote(file, id) ?? {};
        this.showImmutableItems(markers, overlays);
    }
    removeNote(id: string) {
        this.map.removeImmutable(id, mapmarkersId(id));
    }
    /** All markers of a note open it, also when it has another name now. */
    renameNote(file: TFile, id: string) {
        const link = this.app.metadataCache.fileToLinktext(file, "", true);
        [id, mapmarkersId(id)]
            .flatMap((id) => this.map.getMarkersById(id))
            .forEach((marker) => (marker.link = link));
    }

    private filePathAndDepth(path: string, sub: string) {
        if (path[0] == ".") {
            path = sub + path.substring(1);
        }
        let depth = path.endsWith("/") ? 2 : Infinity;
        while (path.endsWith("/")) {
            path = path.substring(0, path.length - 1);
            ++depth;
        }
        let abstractFile = this.app.vault.getAbstractFileByPath(path);
        return { abstractFile, depth, path };
    }

    registerWatcher(file: TFile, id: string) {
        const watcher = new Watcher(this, file, id);
        this.watchers.set(file, watcher);
        watcher.on("remove", () => this.watchers.delete(file));
    }

    //TODO: Move to renderer
    async getCoordinates(
        lat: string,
        long: string,
        coordinates: [string, string] | string,
        zoomTag: string,
        map: BaseMapType
    ): Promise<{
        coords: [number, number];
        zoomDistance: number;
    }> {
        let latitude: string | number = lat;
        let longitude: string | number = long;
        const coords: [number, number] = [undefined, undefined];
        let zoomDistance, file;
        if (typeof coordinates == "string" && coordinates.length) {
            file = this.plugin.app.metadataCache.getFirstLinkpathDest(
                parseLink(coordinates),
                this.sourcePath
            );
            if (file && file instanceof TFile) {
                //internal, try to read note yaml for coords
                ({ latitude, longitude, zoomDistance } =
                    this._getCoordsFromCache(
                        file,
                        this.plugin.app.metadataCache.getFileCache(file),
                        zoomTag
                    ));

                map.log("Coordinates file found.");
            }
        } else if (coordinates && coordinates.length == 2) {
            latitude = coordinates[0];
            longitude = coordinates[1];

            map.log(`Using supplied coordinates [${latitude}, ${longitude}]`);
        }

        let convertedLatitude: number;
        let convertedLongitude: number;

        try {
            convertedLatitude = Number(`${latitude}`?.split("%", 1)[0]);
        } catch (error) {
            new Notice(
                t(
                    "There was an error with the provided latitude. Using default."
                )
            );
        }
        if (!isNaN(convertedLatitude)) {
            coords[0] = convertedLatitude;
        } else if (map.type === "real") {
            coords[0] = this.plugin.data.lat;
        } else {
            coords[0] = 50;
        }
        try {
            convertedLongitude = Number(`${longitude}`?.split("%", 1)[0]);
        } catch (error) {
            new Notice(
                t(
                    "There was an error with the provided longitude. Using default."
                )
            );
        }
        if (!isNaN(convertedLongitude)) {
            coords[1] = convertedLongitude;
        } else if (map.type === "real") {
            coords[1] = this.plugin.data.long;
        } else {
            coords[1] = 50;
        }

        return { coords, zoomDistance };
    }

    private _getCoordsFromCache(
        file: TFile,
        cache: CachedMetadata,
        zoomTag: string
    ): {
        latitude: string | number;
        longitude: string | number;
        zoomDistance: number;
    } {
        /* const cache = await this.app.metadataCache.getFileCache(file); */
        let latitude, longitude, zoomDistance;
        if (cache?.frontmatter?.location) {
            [[latitude, longitude]] = readLocations(cache.frontmatter.location);
        }

        if (zoomTag && cache?.frontmatter && zoomTag in cache.frontmatter) {
            const [, distance, unit] =
                `${cache.frontmatter[zoomTag]}`.match(OVERLAY_TAG_REGEX) ?? [];
            //try to scale default zoom
            try {
                zoomDistance = convert(Number(distance))
                    .from((unit || "m") as Length)
                    .to(this.map.type == "image" ? this.map.unit : "m");
                if (this.map.type == "image") {
                    zoomDistance = zoomDistance / this.map.scale;
                }
            } catch (e) {
                zoomDistance = NaN;
            }
            if (isNaN(zoomDistance)) {
                zoomDistance = undefined;
                new Notice(
                    t(
                        "Could not parse %1 in %2. Please ensure it is in the format: <distance> <unit>",
                        zoomTag,
                        file.name
                    )
                );
            }
        }
        return { latitude, longitude, zoomDistance };
    }
}
