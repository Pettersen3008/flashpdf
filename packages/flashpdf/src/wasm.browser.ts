import init, { PdfRenderer } from "../wasm/flashpdf_wasm.js";
import type { Backend } from "./binary.js";

let initialization: Promise<Backend> | undefined;
export function loadBackend(): Promise<Backend> {
	if (!initialization) {
		initialization = init().then(
			({ memory }) => ({ memory, create: () => new PdfRenderer() }),
			(error: unknown) => {
				// A failed fetch must not poison every later render.
				initialization = undefined;
				throw error;
			},
		);
	}
	return initialization;
}
