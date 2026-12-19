import ts from "typescript";

export const registry = "apps/api/src/executors/index.ts";
export const aliases = "apps/api/src/lib/config/providerAliases.ts";

function parse(path, text, name) {
	const file = ts.createSourceFile(path, text, ts.ScriptTarget.Latest);
	if (file.parseDiagnostics.length) throw new Error("Invalid TypeScript in " + path);
	const declaration = file.statements.filter(ts.isVariableStatement)
		.flatMap(s => s.declarationList.declarations)
		.find(d => d.name.text === name);
	if (!declaration?.initializer) throw new Error("Missing " + name);
	return { file, value: declaration.initializer };
}

function entries(value) {
	if (!ts.isObjectLiteralExpression(value)) throw new Error("Expected a registry object");
	return value.properties.map(p => {
		if (!ts.isPropertyAssignment(p) || !(ts.isIdentifier(p.name) || ts.isStringLiteral(p.name))) {
			throw new Error("Unsupported executor mapping");
		}
		return [p.name.text, p.initializer];
	});
}

// Parse declarations only. Never import executor code or evaluate a PR expression.
export function extractGateway(read) {
	const { file, value } = parse(registry, read(registry), "EXECUTORS_BY_PROVIDER");
	const imports = new Map();
	for (const statement of file.statements.filter(ts.isImportDeclaration)) {
		const bindings = statement.importClause?.namedBindings;
		if (!bindings || !ts.isNamedImports(bindings)) continue;
		for (const item of bindings.elements) {
			const symbol = (item.propertyName ?? item.name).text;
			imports.set(item.name.text, statement.moduleSpecifier.text + "#" + symbol);
		}
	}
	const entities = [];
	const ids = new Set();
	function add(id, label, signature) {
		if (ids.has(id)) throw new Error("Duplicate mapping " + label);
		ids.add(id);
		entities.push({ id, kind: "function", label, data: { signature } });
	}
	for (const [provider, capabilities] of entries(value)) {
		for (const [capability, handler] of entries(capabilities)) {
			const target = ts.isIdentifier(handler) && imports.get(handler.text);
			if (!target) throw new Error("Unknown executor for " + provider + " " + capability);
			add("executor:" + provider + "/" + capability, provider + " / " + capability, target);
		}
	}
	const map = parse(aliases, read(aliases), "PROVIDER_ID_ALIASES").value;
	const pairs = ts.isNewExpression(map) && map.arguments?.[0];
	if (!pairs || !ts.isArrayLiteralExpression(pairs)) throw new Error("Expected provider aliases");
	for (const pair of pairs.elements) {
		if (!ts.isArrayLiteralExpression(pair) || pair.elements.length !== 2 || !pair.elements.every(ts.isStringLiteral)) {
			throw new Error("Unsupported provider alias");
		}
		const [from, to] = pair.elements;
		add("alias:" + from.text, "Alias / " + from.text, to.text);
	}
	return { schema: "api/v0", entities, relationships: [] };
}
