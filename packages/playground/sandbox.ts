import type { EmbeddedFont } from "@pettersen3008/flashpdf";

import wasmUrl from "../flashpdf/wasm/flashpdf_wasm_bg.wasm?url";
import sandbox from "./sandbox.html?raw";

type Template = { tsx: string; css: string; fonts: EmbeddedFont[] };
type Output = { pdf: Uint8Array<ArrayBuffer>; ms: number };

let wasmBytes: Promise<ArrayBuffer> | undefined;

function loadWasm() {
	// Only the editor fetches assets. A fresh worker receives the bytes for every run.
	return (wasmBytes ??= fetch(wasmUrl)
		.then((response) => {
			if (!response.ok) throw new Error("Could not load the PDF engine.");
			return response.arrayBuffer();
		})
		.catch((error: unknown) => {
			wasmBytes = undefined;
			throw error;
		}));
}

export async function renderTemplate(input: Template, cancel: AbortSignal): Promise<Output> {
	const [{ default: code }, wasm] = await Promise.all([
		import("virtual:template-worker"),
		loadWasm(),
	]);
	const signal = AbortSignal.any([cancel, AbortSignal.timeout(30_000)]);
	signal.throwIfAborted();
	const frame = document.createElement("iframe");
	frame.sandbox.add("allow-scripts");
	frame.hidden = true;
	frame.title = "Template sandbox";
	frame.srcdoc = sandbox;
	const result = new MessageChannel();
	const errors = new MessageChannel();
	const { promise, resolve, reject } = Promise.withResolvers<Output>();
	const abort = () => reject(signal.reason);
	try {
		signal.addEventListener("abort", abort, { once: true });
		result.port1.onmessage = ({ data }) => {
			if (data?.pdf instanceof Uint8Array && Number.isFinite(data.ms))
				resolve({ pdf: data.pdf, ms: data.ms });
			else
				reject(
					new Error(typeof data?.error === "string" ? data.error : "Invalid template result."),
				);
		};
		errors.port1.onmessage = ({ data }) => reject(new Error(String(data)));
		frame.onload = () =>
			frame.contentWindow!.postMessage({ code, input, wasm }, "*", [result.port2, errors.port2]);
		document.body.append(frame);
		return await promise;
	} finally {
		signal.removeEventListener("abort", abort);
		frame.remove();
		result.port1.close();
		errors.port1.close();
	}
}
