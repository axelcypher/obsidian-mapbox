import { ItemView, MarkdownRenderChild, Menu, WorkspaceLeaf } from "obsidian";
import { BaseMapType,  } from "../types";
import t from "src/l10n/locale";
import { EditParametersModal } from "src/modals/mapview";
import { LeafletRenderer } from "src/renderer/renderer";
import { DEFAULT_BLOCK_PARAMETERS, VIEW_TYPE } from "src/utils";
import type ObsidianLeaflet from "src/main";

export class LeafletMapView extends ItemView {
    map: BaseMapType;
    mapEl: HTMLDivElement;
    innerContentEl: HTMLDivElement;
    context: MarkdownRenderChild;
    renderer: LeafletRenderer;
    get params() {
        return {
            ...DEFAULT_BLOCK_PARAMETERS,
            id: VIEW_TYPE,
            ...(this.plugin.data.mapViewParameters ?? {}),
            height: "100%",
            isMapView: true
        };
    }
    constructor(public leaf: WorkspaceLeaf, public plugin: ObsidianLeaflet) {
        super(leaf);
        this.innerContentEl = this.contentEl.createDiv({
            cls: "markdown-preview-view",
            attr: { style: "height: 100%;" }
        });
        this.mapEl = this.innerContentEl.createDiv("block-language-leaflet");

        this.context = new MarkdownRenderChild(this.mapEl);
        this.context.load();
    }
    async onOpen() {
        await this.draw();
    }
    async onClose() {
        this.context.unload();
    }
    update() {
        this.context.removeChild(this.renderer);
        this.draw();
    }
    private async draw() {
        this.renderer = new LeafletRenderer(
            this.plugin,
            "",
            this.mapEl,
            this.params,
            ""
        );
        const map = await this.renderer.getMap();
        this.context.addChild(this.renderer);
        this.plugin.addMap(map, "", this.mapEl);
    }

    getDisplayText() {
        return t("Leaflet Map");
    }
    getViewType() {
        return VIEW_TYPE;
    }
    onResize() {
        if (!this.renderer) return;
        this.renderer.setHeight(
            `${
                this.contentEl.firstElementChild.getBoundingClientRect().height
            }px`
        );
    }
    onMoreOptionsMenu(menu: Menu): void {
        menu.addItem((item) => {
            item.setIcon("pencil")
                .setTitle("Edit Map Parameters")
                .onClick(() => {
                    const modal = new EditParametersModal(this.plugin);
                    modal.onClose = () => {};
                    modal.open();
                });
        });
    }
}
