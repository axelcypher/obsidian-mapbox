import convert from "convert";
import { Notice } from "obsidian";

import { BaseMapType, SavedOverlayData } from "../types";
import t from "src/l10n/locale";
import { popup } from "src/map/popup";
import { formatLatLng, formatNumber } from "src/utils";
import { DISTANCE_DECIMALS, MODIFIER_KEY } from "src/utils";
import { LeafletSymbol } from "src/utils/leaflet-import";
import { Layer } from "../layer/layer";

let L = window[LeafletSymbol];
export class Overlay extends Layer<L.Circle> {
    leafletInstance: L.Circle;

    popup = popup(this.map, this);

    /** Circles drawn on an image map are saved as they are on the image, without its scale. */
    private get isDrawnOnImage() {
        return this.map.type == "image" && this.mutable !== false;
    }
    /** In the unit of the map, as measured there. */
    private get length() {
        const { radius, unit = "m" } = this.data;
        if (this.isDrawnOnImage) return radius * this.map.scale;
        if (unit === this.map.unit) return radius;
        return convert(radius).from(unit).to(this.map.unit);
    }
    /** As it is drawn: in meters, or in pixels of an image map. */
    get radius() {
        if (this.map.type != "image") return this.radiusInMeters;
        return this.length / this.map.scale;
    }
    setRadius(radius: number) {
        this.data.radius = radius;
        this.leafletInstance.setRadius(this.radius);
    }

    get radiusInMeters() {
        return convert(this.data.radius)
            .from(this.data.unit ?? "m")
            .to("m");
    }

    get mutable() {
        return this.data.mutable;
    }
    set mutable(b: boolean) {
        this.data.mutable = b;
    }
    setMutable(mutable: boolean) {
        this.data.mutable = mutable;
    }
    get color() {
        return this.data.color;
    }
    setColor(color: string) {
        this.data.color = color;
    }

    get id() {
        return this.data.id;
    }

    get latlng() {
        return this.leafletInstance.getLatLng();
    }

    get loc(): [number, number] {
        return [this.latlng.lat, this.latlng.lng];
    }

    get type() {
        if (this.data.id) {
            const marker = this.map.markers.find(
                ({ id }) => id === this.data.id
            );
            if (marker) return marker.type;
        }
        return "none";
    }

    get description() {
        const radius = this.length;
        if (this.data.desc) {
            return (
                this.data.desc +
                ` (${formatNumber(radius, DISTANCE_DECIMALS)} ${this.map.unit})`
            );
        } else {
            return `${formatNumber(radius, DISTANCE_DECIMALS)} ${
                this.map.unit
            }`;
        }
    }

    get group() {
        return this.mapLayer?.overlays[this.type];
    }

    get marker() {
        return this.data.marker;
    }

    constructor(public map: BaseMapType, public data: SavedOverlayData) {
        super();
        this.leafletInstance = L.circle(L.latLng(this.data.loc), {
            radius: this.radius,
            color: this.color
        });

        this.layer = data.layer;

        this.checkAndAddToMap();

        this.bindEvents();
    }

    show() {
        if (this.group) {
            this.group.addLayer(this.leafletInstance);
        }
    }

    private bindEvents() {
        this.leafletInstance
            .on("contextmenu", (evt: L.LeafletMouseEvent) => {
                L.DomEvent.stopPropagation(evt);

                this.map.handleMapContext(evt, this);
            })
            .on("mouseover", (evt: L.LeafletMouseEvent) => {
                L.DomEvent.stopPropagation(evt);
                this.popup.open(createSpan({ text: this.description }));
            })
            .on("click", (evt: L.LeafletMouseEvent) => {
                if (evt.originalEvent.getModifierState(MODIFIER_KEY)) {
                    this.focus();
                    return;
                }
                this.popup.open(createSpan({ text: this.description }));
            });

        if (this.marker) {
            const markers = this.map.getMarkersById(this.marker);

            if (!markers || !markers.length) return;
            markers[0].leafletInstance.on(
                "drag",
                (evt: L.LeafletMouseEvent) => {
                    this.leafletInstance.setLatLng(
                        markers[0].leafletInstance.getLatLng()
                    );
                }
            );
        }
    }
    public isUnder(evt: L.LeafletMouseEvent) {
        const element = this.leafletInstance.getElement();
        if (!element) return false;
        const { clientX, clientY } = evt.originalEvent;
        const { x, y, width, height } = element.getBoundingClientRect();
        const radius = width / 2;
        const center = [x + width / 2, y + height / 2];

        return (
            this.mutable &&
            Math.pow(clientX - center[0], 2) +
                Math.pow(clientY - center[1], 2) <
                Math.pow(radius, 2)
        );
    }
    focus() {
        const { lat, lng } = formatLatLng(
            this.leafletInstance.getBounds().getCenter()
        );

        this.map.log(
            `Feature was Control clicked. Moving to bounds [${lat}, ${lng}]`
        );

        this.map.leafletInstance.fitBounds(this.leafletInstance.getBounds());
    }

    static from(map: BaseMapType, data: SavedOverlayData) {
        return new Overlay(map, data);
    }

    toProperties(): SavedOverlayData {
        return {
            radius: this.data.radius,
            loc: this.loc,
            color: this.color,
            layer: this.data.layer,
            id: this.data.id,
            unit: this.data.unit,
            desc: this.data.desc,
            mutable: this.mutable,
            tooltip: this.data.tooltip,
            marker: this.marker
        };
    }

    /** As JSON, which is YAML as well: a color like #ff8800 or a comma in the description would be misread otherwise. */
    toCodeBlock() {
        const { radius, unit, desc } = this.data;
        const length = this.isDrawnOnImage
            ? `${this.length} ${this.map.unit}`
            : `${radius} ${unit ?? "m"}`;
        const properties = [this.color, this.loc, length];
        if (desc) properties.push(desc);
        return JSON.stringify(properties);
    }
}
