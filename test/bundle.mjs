// Bundles the plugin for the tests, like webpack.config.js does for Obsidian. Only `obsidian` is replaced
// (test/fakes/obsidian.mjs) and styles are left out; Leaflet and everything else is the real thing.
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import esbuild from "esbuild";
import inlineWorkerPlugin from "esbuild-plugin-inline-worker";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const asInWebpack = {
    name: "as-in-webpack",
    setup(build) {
        build.onResolve({ filter: /^obsidian$/ }, () => ({
            path: "../../test/fakes/obsidian.mjs",
            external: true
        }));
        build.onLoad({ filter: /\.css$/ }, () => ({ contents: "" }));
        build.onLoad({ filter: /leaflet-(hotline|fullscreen)[\\/].*\.js$/ }, async ({ path: file }) => {
            const code = await readFile(file, "utf8");
            const amd = `const define = Object.assign((_, plugin) => plugin(require("leaflet")), { amd: true });\n`;
            return { contents: amd + code.replace(/(\.|\s|\()L\./g, "$1window.OBSIDIAN_LEAFLET_PLUGIN.") };
        });
    }
};

await esbuild.build({
    absWorkingDir: root,
    stdin: {
        resolveDir: root,
        contents: `
            export { default as ObsidianLeaflet } from "src/main";
            export { LeafletMapView } from "src/map/view";
            export { default as GpxWorker } from "src/worker/gpx.worker";
            export * as utils from "src/utils";
        `
    },
    bundle: true,
    format: "esm",
    target: "es2020",
    outfile: "dist/test/plugin.mjs",
    loader: { ".png": "dataurl" },
    logLevel: "warning",
    plugins: [asInWebpack, inlineWorkerPlugin()]
});
