const fs = require("node:fs/promises");
const path = require("node:path");
const { createRequire } = require("node:module");

// JavaScript dependencies are bundled by Vite. Copy the native PTY and its
// dependencies into a flat runtime tree instead of packaging pnpm symlinks.
async function copyRuntimePackage(name, from, destination, copied = new Set()) {
	if (copied.has(name)) return;
	copied.add(name);
	let source;
	for (const search of createRequire(path.join(from, "package.json")).resolve.paths(name) ?? []) {
		const candidate = path.join(search, name);
		try { if (JSON.parse(await fs.readFile(path.join(candidate, "package.json"), "utf8")).name === name) { source = await fs.realpath(candidate); break; } } catch { /* Continue searching installed packages. */ }
	}
	if (!source) throw new Error(`Cannot locate runtime package ${name}`);
	const manifest = JSON.parse(await fs.readFile(path.join(source, "package.json"), "utf8"));
	await fs.cp(source, path.join(destination, "node_modules", name), { recursive: true, dereference: true, filter: file => !path.relative(source, file).split(path.sep).includes("node_modules") });
	for (const dependency of Object.keys(manifest.dependencies ?? {})) await copyRuntimePackage(dependency, source, destination, copied);
}

const nightly = process.env.APP_VARIANT === "nightly";
const buildNumber = Number(process.env.GITHUB_RUN_NUMBER ?? 1);
const windowsVersion = `1.${Math.floor(buildNumber / 65536)}.${buildNumber % 65536}.0`;
const iconName = nightly ? "icon-development" : "icon-production";

/** @type {import('@electron-forge/shared-types').ForgeConfig} */
module.exports = {
	// node-pty ships N-API prebuilds for supported desktop platforms.
	rebuildConfig: { onlyModules: [] },
	hooks: {
		packageAfterCopy: async (_config, buildPath, _version, platform, arch) => {
			const copied = new Set();
			await copyRuntimePackage("node-pty", __dirname, buildPath, copied);
			await copyRuntimePackage("zod", __dirname, buildPath, copied);
			await copyRuntimePackage("@cursor/sdk", __dirname, buildPath, copied);
			const mcp = ["@modelcontextprotocol/client", "@modelcontextprotocol/server", "@modelcontextprotocol/core"];
			for (const name of mcp) await copyRuntimePackage(name, __dirname, buildPath, copied);
			await copyRuntimePackage(`@cursor/sdk-${platform}-${arch}`, path.dirname(require.resolve("@cursor/sdk")), buildPath, copied);
			await fs.access(path.join(buildPath, "node_modules/node-pty/prebuilds", `${platform}-${arch}`));
			const manifestPath = path.join(buildPath, "package.json");
			const manifest = JSON.parse(await fs.readFile(manifestPath, "utf8"));
			manifest.dependencies = { zod: manifest.dependencies.zod, "node-pty": manifest.dependencies["node-pty"], "@cursor/sdk": manifest.dependencies["@cursor/sdk"], ...Object.fromEntries(mcp.map(name => [name, manifest.dependencies[name]])) };
			delete manifest.devDependencies;
			await fs.writeFile(manifestPath, JSON.stringify(manifest, null, 2));
		},
	},
	packagerConfig: {
		// Windows executable resources require numeric components, unlike package.json.
		...(nightly && process.platform === "win32" && { appVersion: windowsVersion }),
		icon: path.join(__dirname, "assets", iconName),
		prune: false,
		asar: { unpack: "**/node_modules/{node-pty,@cursor/sdk-*}/**" },
		appBundleId: nightly ? "app.phaseo.desktop.nightly" : "app.phaseo.desktop",
		appCategoryType: "public.app-category.developer-tools",
		name: nightly ? "Phaseo Nightly" : "Phaseo",
		ignore: [
			/^\/node_modules(?:\/|$)/,
			/^\/(?:release|scripts|src)(?:\/|$)/,
			/^\/(?:eslint\.config\.js|tsconfig\.json|vite\..*\.config\.ts)$/,
		],
	},
	makers: [
		{
			name: "@electron-forge/maker-msix",
			platforms: ["win32"],
			config: {
				manifestVariables: {
					publisher: "CN=Phaseo",
					publisherDisplayName: "Phaseo",
					identityName: nightly ? "Phaseo.Desktop.Nightly" : "Phaseo.Desktop",
					...(nightly && {
						packageIdentity: "Phaseo.Desktop.Nightly",
						packageVersion: windowsVersion,
						appDisplayName: "Phaseo Nightly",
					}),
				},
			},
		},
		{ name: "@electron-forge/maker-zip", platforms: ["win32", "darwin"] },
		{ name: "@electron-forge/maker-dmg", platforms: ["darwin"] },
		{
			name: "@electron-forge/maker-deb",
			platforms: ["linux"],
			config: { options: { ...(nightly && { name: "phaseo-nightly", bin: "Phaseo Nightly" }), maintainer: "Phaseo", homepage: "https://phaseo.app", categories: ["Development"], icon: path.join(__dirname, "assets", iconName + ".png") } },
		},
	],
};
