import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { cpus, release } from "node:os";
import { basename, dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

import { chromium } from "playwright";
import { build, preview } from "vite";
import { unstable_startWorker } from "wrangler";

import { withConsumer } from "./consumer.mjs";

const count = Number(process.env.FLASHPDF_BENCH_COLD_RUNS ?? 3);
assert(
	Number.isSafeInteger(count) && count > 0,
	"FLASHPDF_BENCH_COLD_RUNS must be a positive integer",
);
const font = readFileSync(
	process.env.FLASHPDF_BENCH_FONT ?? new URL("../test/fixtures/Abel-Regular.ttf", import.meta.url),
);
const htmlFile = process.env.FLASHPDF_BENCH_HTML;
const html = htmlFile
	? readFileSync(htmlFile, "utf8")
	: `<main style="font-family: Invoice"><style>th, td { padding: 4pt } h1, th { font-weight: normal }</style>
<h1>Invoice 2026-042</h1><p>Services for the quarter, payable in 30 days.</p>
<table><thead><tr><th>Service</th><th>Quantity</th><th>Amount</th></tr></thead><tbody>
${Array.from({ length: 80 }, (_, i) => `<tr><td>Line ${i + 1}: service delivery and review</td><td>${(i % 4) + 1}</td><td>EUR ${(120 * ((i % 4) + 1)).toFixed(2)}</td></tr>`).join("")}
</tbody></table><p>Total due: EUR 24,000.00</p></main>`;

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
await withConsumer(async (work) => {
	const require = createRequire(join(work, "package.json"));
	writeFileSync(
		join(work, "invoice.mjs"),
		`import { render } from "@pettersen3008/flashpdf";
const font = Uint8Array.from(atob("${font.toString("base64")}"), c => c.charCodeAt(0));
export const invoice = () => render(${JSON.stringify(html)}, {
  margin: 36,
  fonts: [{ family: "Invoice", regular: font }],
});`,
	);
	const { invoice } = await import(pathToFileURL(join(work, "invoice.mjs")));
	const pdf = await invoice();
	const content = Buffer.from(pdf.buffer, pdf.byteOffset, pdf.byteLength).toString("latin1");
	const pages = (content.match(/\/Type \/Page\b/g) ?? []).length;
	assert(pages > 0, "Node reference PDF has no pages");
	if (!htmlFile) {
		assert(pages > 1, "synthetic invoice must paginate");
		assert.match(content, /\/FontFile[23]\b/, "synthetic invoice must embed its font");
	}
	const hash = sha256(pdf);
	writeFileSync(
		join(work, "index.html"),
		'<!doctype html><script type="module" src="/browser.js"></script>',
	);
	writeFileSync(
		join(work, "browser.js"),
		`window.result = (async () => {
  const start = performance.now();
  const { invoice } = await import("./invoice.mjs");
  const pdf = await invoice();
  const milliseconds = performance.now() - start;
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", pdf));
  return { milliseconds, sha256: Array.from(digest, x => x.toString(16).padStart(2, "0")).join("") };
})();`,
	);
	writeFileSync(
		join(work, "worker.mjs"),
		`import { invoice } from "./invoice.mjs";
export default { async fetch(req) {
  return new URL(req.url).pathname === "/ready" ? new Response("ready") : new Response(await invoice());
} };`,
	);
	const config = join(work, "wrangler.jsonc");
	writeFileSync(
		config,
		JSON.stringify({
			name: "flashpdf-bench",
			main: "worker.mjs",
			compatibility_date: "2026-09-18",
		}),
	);

	await build({ root: work, logLevel: "error" });
	const server = await preview({
		root: work,
		logLevel: "error",
		preview: { host: "127.0.0.1", port: 0 },
	});
	const browserTimes = [];
	const workerTimes = [];
	const workerStartup = [];
	let browserVersion;
	try {
		for (let i = 0; i < count; i++) {
			const browser = await chromium.launch();
			try {
				browserVersion = browser.version();
				const page = await browser.newPage();
				await page.goto(`http://127.0.0.1:${server.httpServer.address().port}`);
				const result = await page.evaluate(() => window.result);
				assert.equal(result.sha256, hash, "browser output differs from Node");
				browserTimes.push(result.milliseconds);
			} finally {
				await browser.close();
			}
			const startup = performance.now();
			const worker = await unstable_startWorker({
				config,
				dev: {
					server: { hostname: "127.0.0.1", port: 0 },
					inspector: false,
					watch: false,
					logLevel: "error",
				},
			});
			try {
				const ready = await worker.fetch("http://localhost/ready");
				assert.equal(await ready.text(), "ready");
				workerStartup.push(performance.now() - startup);
				const start = performance.now();
				const response = await worker.fetch("http://localhost/invoice");
				const bytes = await response.arrayBuffer();
				const milliseconds = performance.now() - start;
				assert.equal(response.status, 200);
				assert.equal(sha256(Buffer.from(bytes)), hash, "Worker output differs from Node");
				workerTimes.push(milliseconds);
			} finally {
				await worker.dispose();
			}
		}
	} finally {
		await server.close();
	}
	const timings = (samples) => {
		const sorted = samples.toSorted((a, b) => a - b);
		const mid = Math.floor(sorted.length / 2);
		return {
			medianMilliseconds: (sorted[mid] + sorted[sorted.length - 1 - mid]) / 2,
			samplesMilliseconds: samples,
		};
	};
	console.log(
		JSON.stringify(
			{
				measuredAt: new Date().toISOString(),
				environment: {
					cpu: cpus()[0]?.model,
					os: `${process.platform} ${release()}`,
					arch: process.arch,
					node: process.version,
					chromium: browserVersion,
					wrangler: createRequire(import.meta.url)("wrangler/package.json").version,
					flashpdf: require("@pettersen3008/flashpdf/package.json").version,
					wasmSha256: sha256(
						readFileSync(
							join(
								dirname(require.resolve("@pettersen3008/flashpdf/package.json")),
								"wasm/flashpdf_wasm_bg.wasm",
							),
						),
					),
				},
				fixture: {
					name: htmlFile ? basename(htmlFile) : "synthetic 80-line HTML invoice with a table",
					htmlSha256: sha256(html),
					fontSha256: sha256(font),
					pages,
					pdfBytes: pdf.length,
					pdfSha256: hash,
				},
				browser: {
					method:
						"First dynamic import through rendered PDF in fresh Chromium, including localhost asset transfer and WASM initialization; excludes navigation and hashing.",
					...timings(browserTimes),
				},
				workerStart: {
					method:
						"Local Wrangler start through its first readiness response, including dev-server startup, bundling and local runtime initialization.",
					...timings(workerStartup),
				},
				worker: {
					method:
						"First render request through response body on a ready local Wrangler Worker, including dispatch and WASM initialization; excludes dev-server startup, isolate module loading and hashing.",
					...timings(workerTimes),
				},
			},
			null,
			2,
		),
	);
});
