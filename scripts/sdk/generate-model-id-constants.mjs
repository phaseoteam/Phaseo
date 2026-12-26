import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import yaml from "js-yaml";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, "../..");
const goOnly = process.argv.includes("--go-only");
const cppOnly = process.argv.includes("--cpp-only");
if (goOnly && cppOnly) throw new Error("Choose only one language-specific output flag.");
const specPath = path.join(repoRoot, "apps/docs/openapi/v1/openapi.yaml");
const websiteBase = "https://phaseo.app";
const goMod = await fs.readFile(path.join(repoRoot, "packages/sdk/sdk-go/go.mod"), "utf8");
const goModule = goMod.match(/^module\s+(\S+)/m)?.[1];
if (!goModule) throw new Error("Missing Go SDK module path");

const specRaw = await fs.readFile(specPath, "utf8");
const spec = yaml.load(specRaw);

const modelIds =
	spec?.components?.schemas?.KnownModelId?.enum ??
	spec?.components?.schemas?.ModelId?.enum;
if (!Array.isArray(modelIds) || modelIds.length === 0) {
	throw new Error("Could not find components.schemas.KnownModelId.enum in OpenAPI spec.");
}

const legacyModelAliases = [
	{
		fromId: "deepseek/deepseek-v4",
		toId: "deepseek/deepseek-v4-pro",
		deprecatedOn: "2026-04-24",
		removeIn: "the next major SDK release",
	},
];

const retiredCallableModelIds = new Set([
	"crofai/greg-1-mini",
	"crofai/greg-2-super",
	"crofai/greg-2-ultra",
	"crofai/greg-rp",
]);

/** @type {Array<{id: string; upper: string; pascal: string; url: string}>} */
const entries = [];
const usedUpper = new Map();
const usedPascal = new Map();

for (const rawId of modelIds) {
	if (typeof rawId !== "string") {
		continue;
	}
	const id = rawId.trim();
	if (!id) {
		continue;
	}
	const upper = uniqueName(toUpperSnake(id), usedUpper);
	const pascal = uniqueName(toPascal(id), usedPascal);
	entries.push({
		id,
		upper,
		pascal,
		url: modelPageUrl(id),
		retired: retiredCallableModelIds.has(id),
	});
}

const entryById = new Map(entries.map((entry) => [entry.id, entry]));
const aliases = legacyModelAliases.map((alias) => {
	const from = enrichAliasEntry(alias.fromId, usedUpper, usedPascal);
	const to = entryById.get(alias.toId);
	if (!to) {
		throw new Error(`Legacy alias target not found in OpenAPI spec: ${alias.toId}`);
	}
	return {
		...alias,
		from,
		to,
	};
});

await writeFile(
	"packages/sdk/sdk-ts/src/modelIds.ts",
	renderTs(entries, aliases)
);

await writeFile(
	"packages/sdk/sdk-py/src/phaseo/model_ids.py",
	renderPy(entries, aliases)
);

await writeFile(
	"packages/sdk/sdk-go/model_ids.go",
	renderGo(entries, aliases)
);

await writeFile(
	"packages/sdk/sdk-csharp/ModelIds.cs",
	renderCsharp(entries, aliases)
);

await writeFile(
	"packages/sdk/sdk-java/src/app/phaseo/sdk/ModelIds.java",
	renderJava(entries, aliases)
);

await writeFile(
	"packages/sdk/sdk-php/src/ModelIds.php",
	renderPhp(entries, aliases)
);

await writeFile(
	"packages/sdk/sdk-ruby/lib/phaseo_sdk/model_ids.rb",
	renderRuby(entries, aliases)
);

await writeFile(
	"packages/sdk/sdk-rust/src/model_ids.rs",
	renderRust(entries, aliases)
);

await writeFile(
	"packages/sdk/sdk-cpp/src/gen/model_ids.hpp",
	renderCpp(entries, aliases)
);

console.log(`Generated model-id constants for ${entries.length} models.`);

function modelPageUrl(modelId) {
	const slashIndex = modelId.indexOf("/");
	if (slashIndex === -1) {
		return `${websiteBase}/models/${encodeURIComponent(modelId)}`;
	}
	const org = modelId.slice(0, slashIndex);
	const slug = modelId.slice(slashIndex + 1);
	return `${websiteBase}/models/${encodeURIComponent(org)}/${encodeURIComponent(slug)}`;
}

function toUpperSnake(value) {
	const normalized = value
		.replace(/[^a-zA-Z0-9]+/g, "_")
		.replace(/^_+|_+$/g, "")
		.toUpperCase();
	const out = normalized || "MODEL";
	return /^[A-Z_]/.test(out) ? out : `MODEL_${out}`;
}

function toPascal(value) {
	const parts = value.split(/[^a-zA-Z0-9]+/g).filter(Boolean);
	const normalized = parts
		.map((part) => part.charAt(0).toUpperCase() + part.slice(1).toLowerCase())
		.join("");
	const out = normalized || "Model";
	return /^[A-Z]/.test(out) ? out : `M${out}`;
}

function uniqueName(base, registry) {
	const current = registry.get(base) ?? 0;
	registry.set(base, current + 1);
	if (current === 0) {
		return base;
	}
	return `${base}_${current + 1}`;
}

function enrichAliasEntry(id, usedUpperRegistry, usedPascalRegistry) {
	return {
		id,
		upper: uniqueName(toUpperSnake(id), usedUpperRegistry),
		pascal: uniqueName(toPascal(id), usedPascalRegistry),
		url: modelPageUrl(id),
	};
}

async function writeFile(relativePath, contents) {
	if (goOnly && relativePath !== "packages/sdk/sdk-go/model_ids.go") return;
	if (cppOnly && relativePath !== "packages/sdk/sdk-cpp/src/gen/model_ids.hpp") return;
	const outputRoot = cppOnly && process.argv[3] === "--output-root" ? path.resolve(process.argv[4]) : repoRoot;
	const fullPath = path.join(outputRoot, relativePath);
	await fs.mkdir(path.dirname(fullPath), { recursive: true });
	await fs.writeFile(fullPath, contents, "utf8");
}

function renderHeader(commentPrefix) {
	return [
		`${commentPrefix} This file is generated by scripts/sdk/generate-model-id-constants.mjs.`,
		`${commentPrefix} Do not edit manually.`,
		"",
	].join("\n");
}

function renderTs(items, aliases) {
	const lines = [renderHeader("//").trimEnd(), "", "/** Known callable model ID constants for editor autocomplete and hover docs. */", "export const ModelIds = {",];

	for (const item of items) {
		if (item.retired) {
			lines.push("  /** @deprecated CrofAI is retired; retained for compatibility only. */");
		}
		lines.push(
			`  /** Model ID: \`${item.id}\`. Model page: ${item.url} */`,
			`  ${item.upper}: "${item.id}",`
		);
	}
	for (const alias of aliases) {
		lines.push(
			`  /** @deprecated Deprecated alias for \`${alias.from.id}\`; use \`${alias.to.id}\`. Scheduled for removal in ${alias.removeIn}. */`,
			`  ${alias.from.upper}: "${alias.to.id}",`
		);
	}
	lines.push(
		"} as const;",
		"",
		"export const MODEL_IDS = Object.freeze(Object.values(ModelIds));",
		"export type KnownModelId = (typeof MODEL_IDS)[number];",
		"export const MODEL_ID_SET: ReadonlySet<KnownModelId> = new Set(MODEL_IDS);",
		""
	);
	return lines.join("\n");
}

function renderPy(items, aliases) {
	const lines = [renderHeader("#").trimEnd(), "", "from __future__ import annotations", "", "from typing import Final", "", '"""Known model ID constants for editor autocomplete and hover docs."""', "", "class ModelIds:", '    """Known model ID constants for editor autocomplete and hover docs."""', "",];

	for (const item of items) {
		if (item.retired) {
			lines.push("    # Deprecated: CrofAI is retired; retained for compatibility only.");
		}
		lines.push(
			`    # Model ID: ${item.id}`,
			`    # Model page: ${item.url}`,
			`    ${item.upper}: Final[str] = "${item.id}"`,
			""
		);
	}
	for (const alias of aliases) {
		lines.push(
			`    # Deprecated on ${alias.deprecatedOn}. Use ${alias.to.upper} instead.`,
			`    # Scheduled for removal in ${alias.removeIn}.`,
			`    ${alias.from.upper}: Final[str] = ${alias.to.upper}`,
			""
		);
	}

	lines.push(
		"MODEL_IDS: Final[tuple[str, ...]] = tuple(",
		"    (",
	);
	for (const item of items) {
		lines.push(`        ModelIds.${item.upper},`);
	}
	lines.push(
		"    )",
		")",
		"",
		"__all__ = [\"ModelIds\", \"MODEL_IDS\"]",
		""
	);
	return lines.join("\n");
}

function renderGo(items, aliases) {
	const lines = [renderHeader("//").trimEnd(), "", "package phaseo", "", `import gen "${goModule}/src/gen"`, "", "// ModelIds contains known model IDs for editor autocomplete and hover docs.", "const (",];
	for (const item of items) {
		if (item.retired) {
			lines.push("\t// Deprecated: CrofAI is retired; retained for compatibility only.");
		}
		lines.push(
			`	// Model ID: ${item.id}`,
			`	// Model page: ${item.url}`,
			`	ModelID${item.pascal} gen.ModelId = "${item.id}"`,
		);
	}
	for (const alias of aliases) {
		lines.push(
			`	// Deprecated alias for ${alias.from.id}; use ${alias.to.id}. Remove in ${alias.removeIn}.`,
			`	ModelID${alias.from.pascal} gen.ModelId = ModelID${alias.to.pascal}`,
		);
	}
	lines.push(")", "", "var KnownModelIDs = []gen.ModelId{");
	for (const item of items) {
		lines.push(`	ModelID${item.pascal},`);
	}
	lines.push("}", "");
	return lines.join("\n");
}

function renderCsharp(items, aliases) {
	const lines = [renderHeader("//").trimEnd(), "", "namespace PhaseoSdk", "{", "    /// <summary>Known model ID constants for editor autocomplete and hover docs.</summary>", "    public static class ModelIds", "    {",];
	for (const item of items) {
		if (item.retired) {
			lines.push(
				"        /// <summary>Deprecated: CrofAI is retired; retained for compatibility only.</summary>",
				"        [System.Obsolete(\"CrofAI is retired; retained for compatibility only.\")]",
			);
		}
		lines.push(
			`        /// <summary>Model ID: <c>${item.id}</c>. Model page: ${item.url}</summary>`,
			`        public const string ${item.pascal} = "${escapeCsharp(item.id)}";`,
		);
	}
	for (const alias of aliases) {
		lines.push(
			`        /// <summary>Deprecated alias for <c>${alias.from.id}</c>; use <c>${alias.to.id}</c>. Scheduled for removal in ${alias.removeIn}.</summary>`,
			`        [System.Obsolete("Use ${alias.to.pascal} instead. Scheduled for removal in ${alias.removeIn}.")]`,
			`        public const string ${alias.from.pascal} = ${alias.to.pascal};`,
		);
	}
	lines.push("    }", "}", "");
	return lines.join("\n");
}

function renderJava(items, aliases) {
	const lines = [renderHeader("//").trimEnd(), "", "package app.phaseo.sdk;", "", "/** Known model ID constants for editor autocomplete and hover docs. */", "public final class ModelIds {", "    private ModelIds() {}", "",];
	for (const item of items) {
		if (item.retired) {
			lines.push(
				"    /** @deprecated CrofAI is retired; retained for compatibility only. */",
				"    @Deprecated",
			);
		}
		lines.push(
			`    /** Model ID: <code>${item.id}</code>. Model page: ${item.url} */`,
			`    public static final String ${item.upper} = "${escapeJava(item.id)}";`,
			""
		);
	}
	for (const alias of aliases) {
		lines.push(
			`    /** Deprecated alias for <code>${alias.from.id}</code>; use <code>${alias.to.id}</code>. Scheduled for removal in ${alias.removeIn}. */`,
			"    @Deprecated",
			`    public static final String ${alias.from.upper} = ${alias.to.upper};`,
			""
		);
	}
	lines.push("}");
	return lines.join("\n");
}

function renderPhp(items, aliases) {
	const lines = ["<?php", "declare(strict_types=1);", "", "// This file is generated by scripts/sdk/generate-model-id-constants.mjs.", "// Do not edit manually.", "", "namespace Phaseo\\Sdk;", "", "final class ModelIds", "{",];
	for (const item of items) {
		if (item.retired) {
			lines.push(
				"    /**",
				"     * @deprecated CrofAI is retired; retained for compatibility only.",
				"     */",
			);
		}
		lines.push(
			`    /** Model ID: ${item.id}. Model page: ${item.url} */`,
			`    public const ${item.upper} = '${escapePhp(item.id)}';`,
			""
		);
	}
	for (const alias of aliases) {
		lines.push(
			"    /**",
			`     * @deprecated Use ${alias.to.upper} instead. Scheduled for removal in ${alias.removeIn}.`,
			"     */",
			`    public const ${alias.from.upper} = self::${alias.to.upper};`,
			""
		);
	}
	lines.push("}");
	return lines.join("\n");
}

function renderRuby(items, aliases) {
	const lines = [renderHeader("#").trimEnd(), "", "module PhaseoSdk", "  module ModelIds",];
	for (const item of items) {
		if (item.retired) {
			lines.push("    # Deprecated: CrofAI is retired; retained for compatibility only.");
		}
		lines.push(
			`    # Model ID: ${item.id}`,
			`    # Model page: ${item.url}`,
			`    ${item.upper} = "${item.id}"`,
		);
	}
	for (const alias of aliases) {
		lines.push(
			`    # Deprecated alias for ${alias.from.id}; use ${alias.to.upper}. Remove in ${alias.removeIn}.`,
			`    ${alias.from.upper} = ${alias.to.upper}`,
		);
	}
	lines.push("  end", "", "  MODEL_IDS = [");
	for (const item of items) {
		lines.push(`    ModelIds::${item.upper},`);
	}
	lines.push("  ].freeze", "end", "");
	return lines.join("\n");
}

function renderRust(items, aliases) {
	const lines = [renderHeader("//").trimEnd(), "", "/// Known model ID constants for editor autocomplete and hover docs.", "pub mod model_ids {",];
	for (const item of items) {
		if (item.retired) {
			lines.push(
				"    /// Deprecated: CrofAI is retired; retained for compatibility only.",
				"    #[deprecated(note = \"CrofAI is retired; retained for compatibility only.\")]",
			);
		}
		lines.push(
			`    /// Model ID: \`${item.id}\`.`,
			`    /// Model page: ${item.url}`,
			`    pub const ${item.upper}: &str = "${escapeRust(item.id)}";`,
		);
	}
	for (const alias of aliases) {
		lines.push(
			`    /// Deprecated alias for \`${alias.from.id}\`; use \`${alias.to.id}\`.`,
			`    #[deprecated(note = "Use ${alias.to.upper} instead. Scheduled for removal in ${alias.removeIn}.")]`,
			`    pub const ${alias.from.upper}: &str = ${alias.to.upper};`,
		);
	}
	lines.push("", "    #[allow(deprecated)]", "    pub const ALL: &[&str] = &[");
	for (const item of items) {
		lines.push(`        ${item.upper},`);
	}
	lines.push("    ];", "}", "");
	return lines.join("\n");
}

function renderCpp(items, aliases) {
	const lines = [renderHeader("//").trimEnd(), "#pragma once", "", "#include <array>", "#include <string_view>", "", "namespace phaseo::sdk::model_ids {",];
	for (const item of items) {
		if (item.retired) {
			lines.push("// Deprecated: CrofAI is retired; retained for compatibility only.");
		}
		lines.push(
			`// Model ID: ${item.id}`,
			`// Model page: ${item.url}`,
			`inline constexpr std::string_view ${item.upper} = "${escapeCpp(item.id)}";`,
		);
	}
	for (const alias of aliases) {
		lines.push(
			`// Deprecated alias for ${alias.from.id}; use ${alias.to.id}. Remove in ${alias.removeIn}.`,
			`inline constexpr std::string_view ${alias.from.upper} = ${alias.to.upper};`,
		);
	}
	lines.push("", `inline constexpr std::array<std::string_view, ${items.length}> ALL = {`);
	for (const item of items) {
		lines.push(`	${item.upper},`);
	}
	lines.push("};", "", "}  // namespace phaseo::sdk::model_ids", "");
	return lines.join("\n");
}

function escapeCsharp(value) {
	return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

function escapeJava(value) {
	return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

function escapePhp(value) {
	return value.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
}

function escapeRust(value) {
	return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

function escapeCpp(value) {
	return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}
