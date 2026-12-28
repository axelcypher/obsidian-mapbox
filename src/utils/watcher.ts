import type { MarkerIcon } from "../types";
import {
    Component,
    Events,
    FrontMatterCache,
    Notice,
    TAbstractFile,
    TFile
} from "obsidian";

import { getId } from ".";

import { LeafletSymbol } from "src/utils/leaflet-import";

import { LeafletRenderer } from "src/renderer/renderer";
import t from "src/l10n/locale";
import { Marker, Overlay } from "src/layer";
const L = window[LeafletSymbol];

export class Watcher extends Component {
    frontmatter: FrontMatterCache;
    type: MarkerIcon;
    ids: Map<string, string> = new Map();
    overlays: Overlay[];
    get plugin() {
        return this.renderer.plugin;
    }
    get app() {
        return this.plugin.app;
    }
    markers: Marker[] = [];
    constructor(public renderer: LeafletRenderer, public file: TFile) {
        super();

        this.loadMarkers();

        this.registerEvent(
            this.app.metadataCache.on("changed", (file) => this._onChange(file))
        );
        this.registerEvent(
            this.app.vault.on("rename", (file) => this._onRename(file))
        );
        this.registerEvent(
            this.app.vault.on("delete", (file) => this._onDelete(file))
        );

        this.load();
    }
    _onChange(file: TFile): any {
        if (file !== this.file) return;
    }
    _onRename(file: TAbstractFile): any {
        if (file !== this.file) return;
    }
    _onDelete(file: TAbstractFile): any {
        if (file !== this.file) return;
    }
    loadMarkers() {
        const cache = this.app.metadataCache.getFileCache(this.file);
        if (!("frontmatter" in cache)) return;

        this.frontmatter = cache.frontmatter;

        this.type = this.parseMarkerType(this.frontmatter);

        if ("location" in this.frontmatter) {
            let locations = this.frontmatter.location;
            if (
                locations instanceof Array &&
                !(locations[0] instanceof Array)
            ) {
                locations = [locations];
            }
            this.ids.set("location", getId());
            for (let index in locations) {
                const location = locations[index];
                if (
                    !(
                        location.length == 2 &&
                        location.every((v: any) => typeof v == "number")
                    )
                )
                    continue;
                this.markers.push(
                    new Marker(this.renderer.map, {
                        id: this.ids.get("location"),
                        type: this.type.type,
                        /* icon: this.type.icon, */
                        loc: L.latLng(location),
                        link: this.file.path,
                        layer: this.renderer.map.mapLayers[0].id,
                        mutable: false,
                        command: false,
                        zoom: null,
                        percent: null,
                        description: null
                    })
                );
            }
        }

        if (this.frontmatter.mapmarkers) {
            try {
                const { mapmarkers } = this.frontmatter;
                if (!Array.isArray(mapmarkers)) return;
                this.ids.set("mapmarkers", getId());
                mapmarkers.forEach(
                    ([type, location, description]: [
                        type: string,
                        location: [number, number],
                        description: string
                    ]) => {
                        this.markers.push(
                            new Marker(this.renderer.map, {
                                type: type,
                                loc: L.latLng(location),
                                percent: null,
                                id: this.ids.get("mapmarkers"),
                                link: this.plugin.app.metadataCache.fileToLinktext(
                                    this.file,
                                    "",
                                    true
                                ),
                                layer: this.renderer.map.currentGroup.id,
                                command: false,
                                mutable: false,
                                description: description,
                                zoom: null
                            })
                        );
                    }
                );
            } catch (e) {
                new Notice(
                    t(`There was an error updating the markers for %1.`)
                );
            }
        }

        if (
            this.frontmatter.mapoverlay &&
            this.frontmatter.mapoverlay instanceof Array
        ) {
            this.overlays.push(...this.frontmatter.mapoverlay);
        }

        /*if (this.fileIds.has("overlayTag")) {
            if (this.map.options.overlayTag in this.frontmatter) {
                this.map.overlays = this.map.overlays.filter(
                    ({ id, leafletInstance }) => {
                        if (id === this.fileIds.get("overlayTag")) {
                            leafletInstance.remove();
                        }
                        return id != this.fileIds.get("overlayTag");
                    }
                );
                let locations = this.frontmatter.location ?? [0, 0];
                if (
                    locations &&
                    locations instanceof Array &&
                    !(locations[0] instanceof Array)
                ) {
                    locations = [locations];
                }
                overlays.push([
                    this.map.options.overlayColor ?? "blue",
                    locations[0],
                    this.frontmatter[this.map.options.overlayTag],
                    `${file.basename}: ${this.map.options.overlayTag}`,
                    this.fileIds.get("overlayTag")
                ]);
            }
        } */
    }

    parseMarkerType(frontmatter: FrontMatterCache) {
        if (!("mapmarker" in frontmatter))
            return this.plugin.markerIcons.find((m) => m.type == "default");

        if (typeof frontmatter.mapmarker == "string") {
            const type = this.plugin.markerIcons.find(
                (m) => m.type == frontmatter.mapmarker
            );
            return (
                type ?? this.plugin.markerIcons.find((m) => m.type == "default")
            );
        }
        if (typeof frontmatter.mapmarker == "object") {
        }
        return this.plugin.markerIcons.find((m) => m.type == "default");
    }
}

/** Keeps what was read from the properties of a note in step with it. */
export default class OldWatcher extends Events {
    get plugin() {
        return this.renderer.plugin;
    }
    constructor(
        private renderer: LeafletRenderer,
        public file: TFile,
        /** ID of what was read from this note. */
        private id: string
    ) {
        super();

        this.renderer.registerEvent(
            this.plugin.app.metadataCache.on("changed", (file) =>
                this._onChange(file)
            )
        );
        this.renderer.registerEvent(
            this.plugin.app.vault.on("rename", (file) => this._onRename(file))
        );
        this.renderer.registerEvent(
            this.plugin.app.vault.on("delete", (file) => this._onDelete(file))
        );
    }

    private _onChange(file: TFile) {
        if (file !== this.file) return;
        this.renderer.updateNote(file, this.id);
    }
    private _onRename(file: TAbstractFile) {
        if (file !== this.file) return;
        this.renderer.renameNote(this.file, this.id);
    }
    private _onDelete(file: TAbstractFile) {
        if (file !== this.file) return;
        this.file = null;
        this.renderer.removeNote(this.id);
        this.trigger("remove");
    }
}
