import { execFileSync } from "node:child_process";
import {
	existsSync,
	mkdtempSync,
	readFileSync,
	readdirSync,
	realpathSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const platform = `${process.platform}-${process.arch}${process.platform === "linux" ? "-gnu" : ""}`;
const platformPackage = `@pettersen3008/flashpdf-${platform}`;

export async function withConsumer(run) {
	const work = mkdtempSync(join(tmpdir(), "flashpdf-bench-"));
	try {
		writeFileSync(join(work, "package.json"), '{"private":true,"type":"module"}');
		if (process.env.FLASHPDF_BENCH_INSTALL) {
			symlinkSync(
				resolve(process.env.FLASHPDF_BENCH_INSTALL, "node_modules"),
				join(work, "node_modules"),
				"junction",
			);
		} else {
			const pkg = fileURLToPath(new URL("../", import.meta.url));
			const native = join(pkg, "npm", platform);
			const packages = existsSync(join(native, "flashpdf.node")) ? [pkg, native] : [pkg];
			// --install-links packs local directories with the same files filter npm uses for release.
			execFileSync("npm", ["install", "--install-links", "--no-audit", "--no-fund", ...packages], {
				cwd: work,
			});
		}
		return await run(work);
	} finally {
		rmSync(work, { recursive: true, force: true });
	}
}

export function packageStats(name, fromManifest) {
	const root = resolveDependencyDir(name, fromManifest);
	const packageBytes = fileBytes(root);
	// The checkout adds optionalDependencies at release time. A local build installs its host addon directly.
	const extra = name === "@pettersen3008/flashpdf" ? [platformPackage] : [];
	const dependencyDirs = collectDependencyDirs(root, extra);
	return {
		version: JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version,
		packageBytes,
		installBytes: packageBytes + dependencyDirs.reduce((sum, dir) => sum + fileBytes(dir), 0),
		wasmBytes: fileBytes(root, ".wasm"),
	};
}

function collectDependencyDirs(root, extra) {
	const seen = new Set([realpathSync(root)]);
	const dependencyDirs = [];
	const queue = [root];
	while (queue.length) {
		const dir = queue.shift();
		const manifest = join(dir, "package.json");
		if (!existsSync(manifest)) continue;
		const { dependencies, optionalDependencies, peerDependencies, peerDependenciesMeta } =
			JSON.parse(readFileSync(manifest, "utf8"));
		const names = new Set([
			...Object.keys({ ...dependencies, ...optionalDependencies, ...peerDependencies }),
			...(dir === root ? extra : []),
		]);
		for (const name of names) {
			let depDir;
			try {
				depDir = resolveDependencyDir(name, manifest);
			} catch (error) {
				if (
					name in (optionalDependencies ?? {}) ||
					peerDependenciesMeta?.[name]?.optional ||
					(dir === root && extra.includes(name))
				)
					continue;
				throw error;
			}
			const real = realpathSync(depDir);
			if (seen.has(real)) continue;
			seen.add(real);
			dependencyDirs.push(depDir);
			queue.push(depDir);
		}
	}
	return dependencyDirs;
}

// Resolves a dependency's directory the way Node resolves modules: from the
// requiring package's own file, so each package sees its own nested/hoisted copy.
function resolveDependencyDir(name, fromManifest) {
	const require = createRequire(fromManifest);
	try {
		const manifest = require.resolve(`${name}/package.json`);
		if (existsSync(manifest)) return dirname(manifest);
	} catch {
		// Some packages hide package.json from their exports.
	}
	let dir = dirname(require.resolve(name));
	while (dir !== dirname(dir)) {
		const manifest = join(dir, "package.json");
		if (existsSync(manifest) && JSON.parse(readFileSync(manifest, "utf8")).name === name)
			return dir;
		dir = dirname(dir);
	}
	throw new Error(`cannot resolve package directory for ${name}`);
}

function fileBytes(dir, extension = "") {
	let bytes = 0;
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		if (entry.name === "node_modules" || entry.isSymbolicLink()) continue;
		const path = join(dir, entry.name);
		if (entry.isDirectory()) bytes += fileBytes(path, extension);
		else if (entry.isFile() && entry.name.endsWith(extension)) bytes += statSync(path).size;
	}
	return bytes;
}
