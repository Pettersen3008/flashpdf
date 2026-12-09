import * as flashpdf from "@pettersen3008/flashpdf";
import type { Element, EmbeddedFont, RenderOptions } from "@pettersen3008/flashpdf";
import * as jsxRuntime from "@pettersen3008/flashpdf/jsx-runtime";
import { transform } from "sucrase";

import { installWasm } from "./worker-wasm";

const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor as new (
	...args: string[]
) => (require: typeof requireLibrary, exports: object) => Promise<unknown>;

function requireLibrary(id: string) {
	if (id === "@pettersen3008/flashpdf") return flashpdf;
	if (
		id === "@pettersen3008/flashpdf/jsx-runtime" ||
		id === "@pettersen3008/flashpdf/jsx-dev-runtime"
	)
		return jsxRuntime;
	throw new Error('Only imports from "@pettersen3008/flashpdf" are available in the playground.');
}

function evaluateTemplate(source: string) {
	const { code } = transform(source, {
		transforms: ["typescript", "jsx", "imports"],
		jsxRuntime: "automatic",
		jsxImportSource: "@pettersen3008/flashpdf",
		production: true,
		filePath: "template.tsx",
	});
	return new AsyncFunction("require", "exports", code + "\nreturn exports.default;")(
		requireLibrary,
		{},
	);
}

self.addEventListener(
	"message",
	async ({ data, ports }: MessageEvent) => {
		const [port] = ports;
		if (!port) return;
		const { tsx, css, fonts }: { tsx: string; css: string; fonts: EmbeddedFont[] } = data;
		try {
			installWasm(data.wasm);
			let document = await evaluateTemplate(tsx);
			if (typeof document === "function") document = await document();
			let options: RenderOptions = {};
			if (document && typeof document === "object" && "document" in document) {
				const result = document as { document: unknown; options?: RenderOptions };
				document = result.document;
				options = result.options ?? {};
			}
			const start = performance.now();
			const pdf = await flashpdf.render(document as Element, {
				stylesheets: [css],
				fonts,
				...options,
			});

			const ms = performance.now() - start;
			port.postMessage({ pdf, ms }, [pdf.buffer]);
		} catch (cause) {
			port.postMessage({ error: cause instanceof Error ? cause.message : String(cause) });
		}
	},
	{ once: true },
);
