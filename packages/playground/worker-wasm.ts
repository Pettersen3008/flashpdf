// The workerd backend imports this module in place of an HTTP WASM asset.
let module: WebAssembly.Module;
export { module as default };
export function installWasm(bytes: ArrayBuffer) {
	module = new WebAssembly.Module(bytes);
}
