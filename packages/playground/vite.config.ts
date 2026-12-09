import { fileURLToPath } from "node:url";

import tailwindcss from "@tailwindcss/vite";
import { build, defineConfig } from "vite";

export default defineConfig({
	base: process.env.GITHUB_PAGES ? "/flashpdf/" : "/",
	plugins: [
		tailwindcss(),
		{
			name: "template-worker",
			resolveId(id) {
				if (id === "virtual:template-worker") return "\0" + id;
			},
			async load(id) {
				if (id !== "\0virtual:template-worker") return;
				const entry = fileURLToPath(new URL("./render.worker.ts", import.meta.url));
				this.addWatchFile(entry);
				const output = await build({
					configFile: false,
					root: fileURLToPath(new URL(".", import.meta.url)),
					logLevel: "warn",
					resolve: {
						conditions: ["workerd", "browser", "module", "production"],
						alias: {
							"../wasm/flashpdf_wasm_bg.wasm": fileURLToPath(
								new URL("./worker-wasm.ts", import.meta.url),
							),
						},
					},
					build: { write: false, lib: { entry, name: "TemplateWorker", formats: ["iife"] } },
				});
				const result = Array.isArray(output) ? output[0] : output;
				if (!result || !("output" in result) || result.output[0].type !== "chunk")
					throw new Error("Could not bundle the template worker.");
				return "export default " + JSON.stringify(result.output[0].code);
			},
		},
	],
	resolve: { alias: { "@": fileURLToPath(new URL(".", import.meta.url)) } },
});
