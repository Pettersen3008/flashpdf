import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	cpSync,
	existsSync,
	mkdtempSync,
	readFileSync,
	readdirSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";

import { packageStats } from "../packages/flashpdf/bench/consumer.mjs";

const repo = dirname(dirname(fileURLToPath(import.meta.url)));
const work = mkdtempSync(join(tmpdir(), "flashpdf-e2e-"));
// Proves Node only, for jobs that check a runtime or platform that verify.sh does not.
const nodeOnly = process.argv.includes("--node-only");
const run = (command, args, options = {}) =>
	execFileSync(command, args, { cwd: work, encoding: "utf8", stdio: "pipe", ...options });
// verify.sh in CI installs every optional tool, so a missing one there fails instead of skipping its check.
const installed = (tool, skipped) => {
	if (spawnSync(tool, ["--version"]).error === undefined) return true;
	if (process.env.CI && !nodeOnly) throw new Error(`${tool} is required in CI`);
	console.warn(`${tool} not installed; ${skipped}`);
	return false;
};

try {
	const tarball = run("npm", ["pack", "--pack-destination", work, "--silent"], {
		cwd: join(repo, "packages/flashpdf"),
	})
		.trim()
		.split("\n")
		.at(-1);
	writeFileSync(
		join(work, "package.json"),
		JSON.stringify({ name: "flashpdf-consumer", private: true, type: "module" }),
	);
	// The addon build-native.sh made for this host, installed as its platform package.
	const platform = `${process.platform}-${process.arch}${process.platform === "linux" ? "-gnu" : ""}`;
	const native = join(repo, "packages/flashpdf/npm", platform);
	const nativeBuilt = existsSync(join(native, "flashpdf.node"));
	if (!nativeBuilt && process.env.CI) throw new Error(`run build-native.sh; ${native} is empty`);
	if (!nativeBuilt) console.warn(`no native addon for ${platform}; WASM renders everywhere`);
	const packages = [join(work, tarball)];
	let addonBytes;
	if (nativeBuilt) {
		const [packed] = JSON.parse(run("npm", ["pack", native, "--pack-destination", work, "--json"]));
		packages.push(join(work, packed.filename));
		addonBytes = packed.unpackedSize;
	}
	run("npm", ["install", "--silent", "--no-audit", "--no-fund", ...packages]);
	const quickstart = (readme) => {
		const source = readFileSync(readme, "utf8").match(
			/## Quickstart\n[\s\S]*?\n```js\n([\s\S]+?)\n```/,
		);
		if (!source) throw new Error(`Missing JavaScript quickstart in ${readme}`);
		return source[1];
	};
	const example = quickstart(join(work, "node_modules/@pettersen3008/flashpdf/README.md"));
	if (example !== quickstart(join(repo, "README.md")))
		throw new Error("Quickstart examples differ");
	writeFileSync(join(work, "invoice.mjs"), example);
	run(process.execPath, ["invoice.mjs"]);
	if (readFileSync(join(work, "invoice.pdf")).toString("ascii", 0, 5) !== "%PDF-")
		throw new Error("The README quickstart did not write a PDF");
	console.log("README quickstart: ok");
	// Every target renders this one module and must return the bytes Node returns. It reads no
	// file and imports no builtin, so assets travel as base64 and one source runs everywhere.
	// A 1x1 grey PNG built by hand, so the packed package proves image XObjects end to end.
	const crc32 = (bytes) => {
		let crc = 0xffffffff;
		for (const byte of bytes) {
			crc ^= byte;
			for (let bit = 0; bit < 8; bit++) crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
		}
		return (crc ^ 0xffffffff) >>> 0;
	};
	const chunk = (kind, data) => {
		const body = Buffer.concat([Buffer.from(kind), data]);
		const bytes = Buffer.alloc(body.length + 8);
		bytes.writeUInt32BE(data.length, 0);
		body.copy(bytes, 4);
		bytes.writeUInt32BE(crc32(body), body.length + 4);
		return bytes;
	};
	const logo = Buffer.concat([
		Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
		chunk("IHDR", Buffer.from([0, 0, 0, 1, 0, 0, 0, 1, 8, 0, 0, 0, 0])),
		chunk("IDAT", deflateSync(Buffer.from([0, 128]))),
		chunk("IEND", Buffer.alloc(0)),
	]);
	const font = readFileSync(join(repo, "packages/flashpdf/test/fixtures/Abel-Regular.ttf"));
	writeFileSync(
		join(work, "invoice.mjs"),
		`import { jsx, jsxs } from "@pettersen3008/flashpdf/jsx-runtime";
import { render, stylesheet } from "@pettersen3008/flashpdf";

const bytes = (base64) => Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
const logo = bytes("${logo.toString("base64")}");
const font = bytes("${font.toString("base64")}");
const Invoice = ({ total }) => jsxs("main", {
  style: { fontFamily: "Invoice" },
  children: [
    jsx("a", { href: "https://example.com/", children: jsx("img", { src: logo, alt: "Logo", style: { width: 24 } }) }),
    jsx("h1", { tw: "text-lg font-bold text-blue-700", children: "Invoice", style: { transform: "rotate(3deg) skewX(2deg) translate(1pt, 2pt)", transformOrigin: "left top", clipPath: "inset(0 round 2pt)", overflow: "hidden", borderRadius: 4, backgroundImage: "linear-gradient(30deg, #fff, #eee 40%, #ddd)", boxShadow: "2pt 3pt 0 1pt #888, inset 0 1pt #aaa" } }),
    jsx("div", { style: { height: 60 }, children: jsxs("section", {
      tw: "[display:grid]",
      style: { gridTemplateColumns: "100pt", gridTemplateRows: "20pt 20pt" },
      children: [jsx("div", { style: { gridRow: "2" }, children: "FIRST" }), jsx("div", { style: { gridRow: "1" }, children: "SECOND" })],
    }) }),
    jsx("p", { className: "total", tw: "px-4 p-2 rounded-full bg-gray-100 text-[min(9pt,12pt)]", style: { background: "radial-gradient(ellipse farthest-corner at 30% 20%, #fff, #cde)" }, children: total }),
    jsxs("section", {
      className: "geometry",
      tw: "[display:grid]",
      style: { width: 237.7, fontSize: 9.3, lineHeight: 1.17 },
      children: [
        jsx("div", { style: { gridRow: "span 2" }, children: "Fractional tracks wrap invoice details across lines" }),
        jsxs("div", {
          style: { display: "grid", gridColumn: "2 / span 2", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: 2.3 },
          children: [jsx("div", { children: "Nested grid" }), jsx("div", { children: "Percent tracks" })],
        }),
        jsx("div", { style: { gridColumn: "2 / span 2" }, children: "Grid span" }),
      ],
    }),
  ],
});
export const renderInvoice = async () => {
  try { await render(jsx("p", { tw: "not-a-utility", children: "invalid" })); throw new Error("unknown tw accepted"); }
  catch (error) { if (!String(error).includes("unknown tw utility: not-a-utility")) throw error; }
  const first = await render('<p tw="p-4 px-2 text-sm">Order</p>');
  const second = await render('<p tw="text-sm px-2 p-4">Order</p>');
  if (first.length !== second.length || first.some((byte, index) => byte !== second[index])) throw new Error("tw order mismatch");
  return render(jsx(Invoice, { total: "$100.00" }), {
  pdfua: true,
  metadata: { title: "Combined feature invoice", language: "en-US" },
  pageFormat: "A4",
  margin: 36,
  stylesheets: [stylesheet("@layer theme, utilities; @layer theme { .total { color:red } } @layer utilities { .total { @supports NOT (display:inline-grid) { color:color-mix(in oklab, red, blue) } text-align:right } } .geometry { display: grid; grid-template-columns: 23.5% repeat(2, minmax(0, 1fr)); gap: 3.3pt 4.7pt } .geometry > div { background: #eee }")],
  fonts: [{ family: "Invoice", regular: font, bold: font }],
});
};
`,
	);
	writeFileSync(
		join(work, "consumer.mjs"),
		`import { renderInvoice } from "./invoice.mjs";

const pdf = await renderInvoice();
if (!(pdf instanceof Uint8Array)) throw new Error("render must return a Uint8Array");
if ((Buffer.from(pdf).toString("latin1").match(/\\/Subtype \\/Type0/g) ?? []).length !== 2)
  throw new Error("embedded regular and bold fonts missing");
if (!/\\/Subtype \\/Image/.test(Buffer.from(pdf).toString("latin1")) || !/\\/URI/.test(Buffer.from(pdf).toString("latin1")))
  throw new Error("image XObject or link annotation missing");
process.stdout.write(Buffer.from(pdf).toString("base64"));
`,
	);

	// Counts addon loads, so a native run that silently fell back to WASM fails.
	const dlopen =
		"data:text/javascript,const o=process.dlopen;process.dlopen=(...a)=>{process.on('exit',()=>console.error('dlopen'));return o(...a)}";
	const nodeRun = spawnSync(process.execPath, ["--import", dlopen, "consumer.mjs"], {
		cwd: work,
		encoding: "utf8",
	});
	if (nodeRun.status !== 0) throw new Error(nodeRun.stderr);
	const nodePdf = nodeRun.stdout;
	if (!nodePdf.startsWith("JVBER")) throw new Error("Node did not render a PDF");
	if (nativeBuilt !== nodeRun.stderr.includes("dlopen"))
		throw new Error(`Node ${nativeBuilt ? "did not load" : "loaded"} the native addon`);
	console.log(`node (${nativeBuilt ? "native" : "wasm"}): ok`);

	const pdfPath = join(work, "consumer.pdf");
	writeFileSync(pdfPath, Buffer.from(nodePdf, "base64"));
	if (installed("qpdf", "PDF structure is unchecked")) {
		run("qpdf", ["--check", pdfPath]);
		console.log("qpdf --check: ok");
	}
	if (installed("mutool", "first page is not rasterised")) {
		// The Rust golden test pins the drawing; this proves an independent reader sees the page.
		const pgm = join(work, "page1.pgm");
		run("mutool", ["draw", "-q", "-r", "72", "-o", pgm, pdfPath, "1"]);
		const raster = readFileSync(pgm);
		const header = /^P5\s+(\d+)\s+(\d+)\s+255\s/.exec(raster.toString("latin1", 0, 32));
		if (header?.[1] !== "595" || header[2] !== "842")
			throw new Error("mutool did not rasterise an A4 page at 72 dpi");
		if (raster.subarray(header[0].length).every((pixel) => pixel === 255))
			throw new Error("mutool rasterised a blank page");
		const text = run("mutool", ["draw", "-q", "-F", "txt", "-o", "-", pdfPath, "1"]);
		if (!text.includes("Invoice") || !text.includes("$100.00"))
			throw new Error("mutool cannot extract the page text");
		console.log("mutool: raster and text ok");
	}

	writeFileSync(
		join(work, "lambda.mjs"),
		`import { renderInvoice } from "./invoice.mjs";
export async function handler() {
  const pdf = await renderInvoice();
  return { statusCode: 200, isBase64Encoded: true, body: Buffer.from(pdf).toString("base64") };
}
`,
	);
	const lambdaPdf = run(process.execPath, [
		"--input-type=module",
		"-e",
		`const { handler } = await import("./lambda.mjs"); const response = await handler(); process.stdout.write(response.body);`,
	]);
	if (lambdaPdf !== nodePdf) throw new Error("Lambda output differs from Node");
	console.log("aws-lambda: ok");

	if (!nodeOnly && installed("bun", "Bun support is unverified on this target")) {
		const bunPdf = run("bun", ["consumer.mjs"]);
		if (bunPdf !== nodePdf) throw new Error("Bun output differs from Node");
		console.log("bun: ok");
	}

	// Deno needs --allow-ffi only to load the addon; WASM needs only --allow-read.
	const deno = !nodeOnly && installed("deno", "Deno support is unverified on this target");
	if (deno) {
		if (run("deno", ["run", "--allow-read", "--allow-ffi", "consumer.mjs"]) !== nodePdf)
			throw new Error("Deno output differs from Node");
		console.log("deno: ok");
	}

	if (nativeBuilt) {
		const footprint = () =>
			packageStats("@pettersen3008/flashpdf", join(work, "package.json")).installBytes;
		const nativeBytes = footprint();
		// Without the platform package every runtime falls back to WASM, which must match byte for byte.
		rmSync(join(work, "node_modules/@pettersen3008", `flashpdf-${platform}`), { recursive: true });
		if (nativeBytes - footprint() !== addonBytes)
			throw new Error("benchmark must count the installed native package exactly once");
		if (run(process.execPath, ["consumer.mjs"]) !== nodePdf)
			throw new Error("Node WASM output differs from native");
		if (deno && run("deno", ["run", "--allow-read", "consumer.mjs"]) !== nodePdf)
			throw new Error("Deno WASM output differs from native");
		console.log("wasm fallback matches native: ok");
	}

	if (!nodeOnly) {
		writeFileSync(
			join(work, "worker.mjs"),
			`import { renderInvoice } from "./invoice.mjs";
export default {
  async fetch() {
    return new Response(await renderInvoice(), { headers: { "content-type": "application/pdf" } });
  },
};
`,
		);
		writeFileSync(
			join(work, "wrangler.jsonc"),
			JSON.stringify({
				name: "flashpdf-smoke",
				main: "worker.mjs",
				compatibility_date: "2026-09-18",
			}),
		);
		const { unstable_startWorker } = await import("wrangler");
		const worker = await unstable_startWorker({ config: join(work, "wrangler.jsonc") });
		try {
			const response = await worker.fetch("http://example.com");
			const workerPdf = Buffer.from(await response.arrayBuffer()).toString("base64");
			if (workerPdf !== nodePdf) throw new Error("Cloudflare Worker output differs from Node");
			console.log("cloudflare-worker: ok");
		} finally {
			await worker.dispose();
		}

		const resolved = [
			"@pettersen3008/flashpdf",
			"@pettersen3008/flashpdf/package.json",
			"@pettersen3008/flashpdf/jsx-runtime",
		];
		for (const entry of resolved)
			run(process.execPath, [
				"--input-type=module",
				"-e",
				`console.log(import.meta.resolve(${JSON.stringify(entry)}))`,
			]);

		const types = join(work, "types");
		cpSync(join(repo, "packages/flashpdf/examples"), types, { recursive: true });
		writeFileSync(
			join(types, "consumer.tsx"),
			`import { render, stylesheet, type EmbeddedFont, type RenderOptions } from "@pettersen3008/flashpdf";

const options: RenderOptions = { pageFormat: "A4", margin: 36 };
const font: EmbeddedFont = { family: "Invoice", regular: new Uint8Array(), bold: new Uint8Array() };
export function invoice(total: string) {
  return render(<main><h1>Invoice</h1><p className="total">{total}</p></main>, {
    ...options,
    stylesheets: [stylesheet(".total { text-align: right }")],
    fonts: [font],
  });
}
export const download = async () => new Blob([await invoice("EUR 1")], { type: "application/pdf" });
`,
		);
		writeFileSync(
			join(types, "tsconfig.json"),
			JSON.stringify({
				compilerOptions: {
					strict: true,
					outDir: "built",
					module: "esnext",
					target: "es2022",
					moduleResolution: "bundler",
					jsx: "react-jsx",
					jsxImportSource: "@pettersen3008/flashpdf",
				},
				include: ["consumer.tsx", "native-invoice.tsx"],
			}),
		);
		run("pnpm", ["exec", "tsc", "-p", join(types, "tsconfig.json")], { cwd: repo });
		run(process.execPath, [
			"--input-type=module",
			"-e",
			`import { nativeInvoice } from "./types/built/native-invoice.js";
const pdf = await nativeInvoice({
  number: "2026-0042", issued: "2026-09-01", due: "2026-09-30", currency: "EUR", taxRate: 0.25,
  seller: { name: "Acme Supply Co.", address: "1 Harbour Road, Oslo" },
  customer: { name: "Beta Industries", address: "9 Market Street, Bergen" },
  items: Array.from({ length: 60 }, (_, index) => ({ description: "Line item " + (index + 1), quantity: index + 1, unitPrice: 12.5 })),
});
if (Buffer.from(pdf.subarray(0, 5)).toString() !== "%PDF-") throw new Error("invoice example did not render");`,
		]);
		console.log("exports, JSX types, and invoice example: ok");

		writeFileSync(
			join(work, "index.html"),
			'<!doctype html><html><body><pre id="out">rendering</pre><script type="module" src="/src.js"></script></body></html>',
		);
		writeFileSync(
			join(work, "src.js"),
			`import { renderInvoice } from "./invoice.mjs";
const out = document.querySelector("#out");
try {
  const digest = await crypto.subtle.digest("SHA-256", await renderInvoice());
  out.textContent = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
} catch (error) {
  out.textContent = "error: " + error.message;
}
`,
		);
		const { chromium } = await import("playwright");
		const { build, preview } = await import("vite");
		await build({ root: work, logLevel: "warn" });
		const assets = join(work, "dist/assets");
		const names = readdirSync(assets);
		if (!names.some((name) => name.endsWith(".wasm")))
			throw new Error("Vite emitted no WASM asset");
		const bundle = names
			.filter((name) => name.endsWith(".js"))
			.map((name) => readFileSync(join(assets, name), "utf8"))
			.join("\n");
		if (bundle.includes("lightningcss")) throw new Error("browser bundle reaches Lightning CSS");
		if (bundle.includes("externalized for browser"))
			throw new Error("browser bundle uses Node builtins");

		const inline = await build({
			root: work,
			logLevel: "warn",
			build: { assetsInlineLimit: Infinity, write: false },
		});
		const wasmCopies = inline.output
			.filter((asset) => asset.type === "chunk")
			.flatMap((chunk) => chunk.code.match(/data:application\/wasm;base64,/g) ?? []);
		if (wasmCopies.length !== 1)
			throw new Error(`Expected one inline WASM asset, found ${wasmCopies.length}`);

		const server = await preview({
			root: work,
			logLevel: "error",
			preview: { host: "127.0.0.1", port: 0 },
		});
		const address = server.httpServer.address();
		const browser = await chromium.launch({ headless: true });
		try {
			const page = await browser.newPage();
			await page.goto(`http://127.0.0.1:${address.port}`, { waitUntil: "networkidle" });
			await page.waitForFunction(() => document.querySelector("#out")?.textContent !== "rendering");
			const browserSha = await page.locator("#out").textContent();
			const nodeSha = createHash("sha256").update(Buffer.from(nodePdf, "base64")).digest("hex");
			if (browserSha !== nodeSha)
				throw new Error(`Browser output differs from Node: ${browserSha}`);
			console.log("browser: ok");

			const playground = join(repo, "packages/playground");
			await build({ root: playground, logLevel: "error" });
			const playgroundServer = await preview({
				root: playground,
				logLevel: "error",
				preview: { host: "127.0.0.1", port: 0 },
			});
			try {
				const playgroundPage = await browser.newPage();
				await playgroundPage.goto(`http://127.0.0.1:${playgroundServer.httpServer.address().port}`);
				await playgroundPage.getByTitle("PDF preview").waitFor();
				const source = await playgroundPage.locator("#tsx").inputValue();
				await playgroundPage.locator("#tsx").fill("export default <div>");
				await playgroundPage.getByRole("alert").waitFor();
				await playgroundPage.locator("#tsx").fill(source);
				await playgroundPage.getByRole("alert").waitFor({ state: "hidden" });
				console.log("playground: render error recovers after editing");
				await playgroundPage.getByRole("button", { name: "Share", exact: true }).click();
				await playgroundPage.waitForFunction(() => location.hash.length > 1);
				await playgroundPage.reload();
				const runTemplate = playgroundPage.getByRole("button", { name: "Run template" });
				const download = playgroundPage.getByText("Download PDF", { exact: true });
				await runTemplate.waitFor();
				if (
					(await playgroundPage.locator("#tsx").inputValue()) !== source ||
					(await download.getAttribute("href"))
				)
					throw new Error("A shared template must open as source with no PDF.");
				// A pending template gives the test an active worker to inspect and cancel.
				await playgroundPage
					.locator("#tsx")
					.fill("await new Promise(() => {});\nexport default <p>Pending</p>;");
				const workerStarted = playgroundPage.waitForEvent("worker");
				await runTemplate.click();
				const templateWorker = await workerStarted;
				const sandbox = playgroundPage.frameLocator('iframe[title="Template sandbox"]');
				const csp = await sandbox
					.locator("meta[http-equiv='Content-Security-Policy']")
					.getAttribute("content");
				if (!csp?.split(";").some((directive) => directive.trim() === "connect-src 'none'"))
					throw new Error("A template worker needs a network-free policy.");
				const workerClosed = templateWorker.waitForEvent("close");
				await playgroundPage.locator("#tsx")
					.fill(`if (typeof window !== "undefined" || self.origin !== "null") throw new Error("Template needs an isolated worker.");
export default <p>Shared template</p>;`);
				await workerClosed;
				await runTemplate.click();
				await playgroundPage.getByTitle("PDF preview").waitFor();
				await playgroundPage.locator("#tsx").fill("export default <p>Second draft</p>;");
				await playgroundPage.getByTitle("PDF preview").waitFor({ state: "detached" });
				if (!(await runTemplate.isEnabled()) || (await download.getAttribute("href")))
					throw new Error("An edited shared template must wait for Run.");
				console.log(
					"given a shared template, when opened or edited, then it waits for Run in an isolated worker",
				);
			} finally {
				playgroundServer.httpServer.close();
			}
		} finally {
			await browser.close();
			server.httpServer.close();
		}
	}
} finally {
	rmSync(work, { recursive: true, force: true });
}
