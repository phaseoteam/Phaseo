// Extractor for the "supabase-schema" projection.
//
// Reads the declarative schema the database is generated from
// (supabase/schemas/<schema>/tables/*.sql, the source of truth that
// `db:schema:check` and the generated migrations follow) and emits it as
// database/v0: tables, columns, keys, checks, indexes and foreign keys, plus
// what this codebase leans on for safety and fan-out: each table's row level
// security, its policies (by command and role), its triggers and its
// partitions.
//
// It parses the SQL text without a database or Docker, so it needs no install.
// Statements it doesn't model (grants, comments, functions, views) are ignored.
// ---------- SQL text helpers ----------

function closeQuote(s, i) {
	const q = s[i];
	for (let j = i + 1; j < s.length; j++) {
		if (s[j] === q) {
			if (s[j + 1] === q) j++;
			else return j;
		}
	}
	return s.length;
}

function stripComments(s) {
	let out = "";
	for (let i = 0; i < s.length; i++) {
		if (s[i] === "-" && s[i + 1] === "-") {
			const end = s.indexOf("\n", i);
			i = end < 0 ? s.length : end - 1;
			continue;
		}
		if (s[i] === "'" || s[i] === '"') {
			const j = closeQuote(s, i);
			out += s.slice(i, j + 1);
			i = j;
			continue;
		}
		out += s[i];
	}
	return out;
}

/** Split SQL into top-level statements, honouring quotes, dollar quotes and comments. */
function statements(sql) {
	const out = [];
	let start = 0;
	let depth = 0;
	for (let i = 0; i < sql.length; i++) {
		const c = sql[i];
		if (c === "-" && sql[i + 1] === "-") {
			const end = sql.indexOf("\n", i);
			i = end < 0 ? sql.length : end;
		} else if (c === "/" && sql[i + 1] === "*") {
			i = sql.indexOf("*/", i + 2) + 1;
		} else if (c === "'" || c === '"') {
			i = closeQuote(sql, i);
		} else if (c === "$") {
			const tag = /^\$[A-Za-z_]*\$/.exec(sql.slice(i));
			if (tag) {
				const end = sql.indexOf(tag[0], i + tag[0].length);
				i = end + tag[0].length - 1;
			}
		} else if (c === "(") depth++;
		else if (c === ")") depth--;
		else if (c === ";" && depth === 0) {
			out.push({ text: sql.slice(start, i), offset: start });
			start = i + 1;
		}
	}
	if (sql.slice(start).trim()) out.push({ text: sql.slice(start), offset: start });
	return out
		.map((s) => {
			const lead = s.text.length - s.text.trimStart().length;
			return { text: stripComments(s.text).trim(), offset: s.offset + lead };
		})
		.filter((s) => s.text);
}

/** Split on commas at parenthesis and bracket depth 0, outside quotes. */
function splitTop(s) {
	const parts = [];
	let depth = 0;
	let start = 0;
	for (let i = 0; i < s.length; i++) {
		const c = s[i];
		if (c === "'" || c === '"') i = closeQuote(s, i);
		else if (c === "(" || c === "[") depth++;
		else if (c === ")" || c === "]") depth--;
		else if (c === "," && depth === 0) {
			parts.push(s.slice(start, i).trim());
			start = i + 1;
		}
	}
	parts.push(s.slice(start).trim());
	return parts.filter(Boolean);
}

/** The text inside the parenthesis group that opens at or after `from`, and where it ends. */
function group(s, from) {
	const open = s.indexOf("(", from);
	let depth = 0;
	for (let i = open; i < s.length; i++) {
		if (s[i] === "'" || s[i] === '"') i = closeQuote(s, i);
		else if (s[i] === "(") depth++;
		else if (s[i] === ")" && --depth === 0) return { inner: s.slice(open + 1, i), end: i + 1 };
	}
	throw new Error(`unbalanced parentheses in: ${s.slice(0, 120)}`);
}

const unquote = (name) => name.replace(/"/g, "");
const NAME = String.raw`(?:"[^"]+"|[A-Za-z_][\w$]*)`;
const QUALIFIED = String.raw`(${NAME}(?:\s*\.\s*${NAME})?)`;

function qualify(raw) {
	const parts = raw.split(/\s*\.\s*/).map(unquote);
	return parts.length === 2 ? { schema: parts[0], name: parts[1] } : { schema: "public", name: parts[0] };
}
const tableKey = (t) => `${t.schema}.${t.name}`;
const tableLabel = (t) => (t.schema === "public" ? t.name : `${t.schema}.${t.name}`);
const columnList = (s) => splitTop(s).map((c) => unquote(c.trim()));
const squash = (s) => s.replace(/\s+/g, " ").trim();

// ---------- Model ----------


const lineOf = (text, offset) => text.slice(0, offset).split("\n").length;

export function extractSchema(files, read) {
	if (!files.length) throw new Error("No Supabase table files found");
	const tables = new Map();
	function table(ref, file, line) {
		const key = tableKey(ref);
		if (!tables.has(key)) {
			tables.set(key, {
				...ref,
				file,
				line,
				declared: false,
				rls: false,
				columns: new Map(),
				constraints: new Map(),
				policies: new Map(),
				triggers: new Map(),
			});
		}
		return tables.get(key);
	}

	const COLUMN_STOP = /^(NOT|NULL|DEFAULT|CONSTRAINT|PRIMARY|REFERENCES|UNIQUE|CHECK|GENERATED|COLLATE)$/i;

	function tokens(s) {
		const out = [];
		let i = 0;
		while (i < s.length) {
			while (/\s/.test(s[i])) i++;
			if (i >= s.length) break;
			let j = i;
			if (s[i] === '"' || s[i] === "'") j = closeQuote(s, i) + 1;
			else if (s[i] === "(") j = group(s, i).end;
			else while (j < s.length && !/[\s(]/.test(s[j])) j++;
			// Keep a type's arguments with it: numeric(10, 2), varchar(200).
			if (s[j] === "(" && !/^(CHECK|DEFAULT|REFERENCES|GENERATED|UNIQUE|KEY)$/i.test(s.slice(i, j))) j = group(s, j).end;
			out.push(s.slice(i, j));
			i = j;
		}
		return out;
	}

	function addColumn(t, def, file, line) {
		const toks = tokens(def);
		const name = unquote(toks[0]);
		let k = 1;
		const typeParts = [];
		while (k < toks.length && !COLUMN_STOP.test(toks[k])) typeParts.push(toks[k++]);
		const rest = toks.slice(k).join(" ");
		const type = squash(typeParts.join(" "));
		const dflt = /\bDEFAULT\s+(.+?)(?=\s+(?:NOT\s+NULL|NULL|CONSTRAINT|PRIMARY|REFERENCES|UNIQUE|CHECK|GENERATED|COLLATE)\b|$)/is.exec(rest);
		t.columns.set(name, {
			name,
			type,
			nullable: !/\bNOT\s+NULL\b/i.test(rest) && !/\bPRIMARY\s+KEY\b/i.test(rest),
			default: dflt ? squash(dflt[1]) : null,
			generated: /\bGENERATED\s+ALWAYS\s+AS\s*\(/i.test(rest),
			file,
			line,
		});
		if (/\bPRIMARY\s+KEY\b/i.test(rest)) addConstraint(t, `${t.name}_pkey`, `PRIMARY KEY (${name})`, file, line);
		const ref = new RegExp(String.raw`\bREFERENCES\s+${QUALIFIED}\s*(\(([^)]*)\))?(.*)$`, "is").exec(rest);
		if (ref) {
			addConstraint(t, `${t.name}_${name}_fkey`, `FOREIGN KEY (${name}) REFERENCES ${ref[1]}${ref[2] ?? ""}${ref[4] ?? ""}`, file, line);
		}
	}

	function addConstraint(t, name, body, file, line) {
		const b = squash(body);
		let m;
		if ((m = /^PRIMARY KEY\s*\((.*)\)/i.exec(b))) {
			t.constraints.set(name, { name, type: "primary-key", columns: columnList(m[1]), file, line });
		} else if ((m = /^UNIQUE(?:\s+NULLS\s+NOT\s+DISTINCT)?\s*\((.*?)\)/i.exec(b))) {
			t.constraints.set(name, { name, type: "unique", columns: columnList(m[1]), file, line });
		} else if ((m = new RegExp(String.raw`^FOREIGN KEY\s*\(([^)]*)\)\s*REFERENCES\s+${QUALIFIED}\s*(?:\(([^)]*)\))?(.*)$`, "i").exec(b))) {
			const onDelete = /ON DELETE (CASCADE|SET NULL|SET DEFAULT|RESTRICT|NO ACTION)/i.exec(m[4]);
			t.constraints.set(name, {
				name,
				type: "foreign-key",
				columns: columnList(m[1]),
				target: qualify(m[2]),
				references: m[3] ? columnList(m[3]) : null,
				onDelete: onDelete ? onDelete[1].toUpperCase() : null,
				deferrable: /\bDEFERRABLE\b/i.test(m[4]) && !/\bNOT DEFERRABLE\b/i.test(m[4]),
				file,
				line,
			});
		} else if (/^CHECK\b/i.test(b)) {
			t.constraints.set(name, { name, type: "check", expression: b.replace(/^CHECK\s*/i, ""), file, line });
		} else if (/^EXCLUDE\b/i.test(b)) {
			t.constraints.set(name, { name, type: "exclusion", expression: b, file, line });
		} else {
			t.constraints.set(name, { name, type: "other", expression: b, file, line });
		}
	}

	function tableItem(t, item, file, line) {
		const named = new RegExp(String.raw`^CONSTRAINT\s+(${NAME})\s+(.*)$`, "is").exec(item);
		if (named) addConstraint(t, unquote(named[1]), named[2], file, line);
		else if (/^(PRIMARY\s+KEY|UNIQUE|FOREIGN\s+KEY|CHECK|EXCLUDE)\b/i.test(item)) {
			addConstraint(t, `${t.name}_${t.constraints.size}`, item, file, line);
		} else if (!/^LIKE\b/i.test(item)) addColumn(t, item, file, line);
	}

	const CREATE_PARTITION = new RegExp(
		String.raw`^CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?${QUALIFIED}\s+PARTITION\s+OF\s+${QUALIFIED}\s*(.*)$`,
		"is",
	);
	const CREATE_TABLE = new RegExp(String.raw`^CREATE\s+(?:UNLOGGED\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?${QUALIFIED}\s*\(`, "i");
	const ALTER_TABLE = new RegExp(String.raw`^ALTER\s+TABLE\s+(?:ONLY\s+)?(?:IF\s+EXISTS\s+)?${QUALIFIED}\s+(.*)$`, "is");
	const CREATE_INDEX = new RegExp(
		String.raw`^CREATE\s+(UNIQUE\s+)?INDEX\s+(?:CONCURRENTLY\s+)?(?:IF\s+NOT\s+EXISTS\s+)?(${NAME})\s+ON\s+(?:ONLY\s+)?${QUALIFIED}\s*(?:USING\s+(\w+)\s*)?\(`,
		"i",
	);
	const CREATE_POLICY = new RegExp(String.raw`^CREATE\s+POLICY\s+(${NAME})\s+ON\s+${QUALIFIED}(.*)$`, "is");
	const CREATE_TRIGGER = new RegExp(
		String.raw`^CREATE\s+(?:OR\s+REPLACE\s+)?(?:CONSTRAINT\s+)?TRIGGER\s+(${NAME})\s+(.*?)\s+ON\s+${QUALIFIED}(.*)$`,
		"is",
	);

	for (const file of files) {
		const sql = read(file);
		for (const stmt of statements(sql)) {
			const s = stmt.text;
			const line = lineOf(sql, stmt.offset);
			let m;
			if ((m = CREATE_PARTITION.exec(s))) {
				const t = table(qualify(m[1]), file, line);
				Object.assign(t, { declared: true, file, line, partitionOf: qualify(m[2]), partitionBounds: squash(m[3]) });
			} else if ((m = CREATE_TABLE.exec(s))) {
				const t = table(qualify(m[1]), file, line);
				Object.assign(t, { declared: true, file, line });
				const { inner, end } = group(s, m.index + m[0].length - 1);
				for (const item of splitTop(inner)) tableItem(t, item, file, line);
				const partition = /PARTITION\s+BY\s+(\w+)\s*\(([^)]*)\)/i.exec(s.slice(end));
				t.partitionBy = partition ? `${partition[1].toUpperCase()} (${squash(partition[2])})` : null;
			} else if ((m = ALTER_TABLE.exec(s))) {
				const t = table(qualify(m[1]), file, line);
				for (const action of splitTop(m[2])) {
					let a;
					if (/^ENABLE\s+ROW\s+LEVEL\s+SECURITY/i.test(action)) t.rls = true;
					else if ((a = /^ADD\s+COLUMN\s+(?:IF\s+NOT\s+EXISTS\s+)?(.*)$/is.exec(action))) addColumn(t, a[1], file, line);
					else if ((a = new RegExp(String.raw`^ADD\s+CONSTRAINT\s+(${NAME})\s+(.*)$`, "is").exec(action))) {
						addConstraint(t, unquote(a[1]), a[2], file, line);
					}
				}
			} else if ((m = CREATE_INDEX.exec(s))) {
				const t = table(qualify(m[3]), file, line);
				const { inner, end } = group(s, m.index + m[0].length - 1);
				const where = /\bWHERE\s+(.*)$/is.exec(s.slice(end));
				const include = /\bINCLUDE\s*\(([^)]*)\)/i.exec(s.slice(end));
				const name = unquote(m[2]);
				t.constraints.set(name, {
					name,
					type: m[1] ? "unique-index" : "index",
					method: (m[4] ?? "btree").toLowerCase(),
					keys: squash(inner),
					include: include ? squash(include[1]) : null,
					where: where ? squash(where[1]) : null,
					file,
					line,
				});
			} else if ((m = CREATE_POLICY.exec(s))) {
				const t = table(qualify(m[2]), file, line);
				const rest = m[3];
				const roles = /\bTO\s+(.+?)(?=\s+(?:USING|WITH\s+CHECK)\b|$)/is.exec(rest);
				t.policies.set(unquote(m[1]), {
					name: unquote(m[1]),
					restrictive: /\bAS\s+RESTRICTIVE\b/i.test(rest),
					command: (/\bFOR\s+(ALL|SELECT|INSERT|UPDATE|DELETE)\b/i.exec(rest)?.[1] ?? "ALL").toUpperCase(),
					roles: roles ? columnList(roles[1]).sort() : ["public"],
				});
			} else if ((m = CREATE_TRIGGER.exec(s))) {
				const t = table(qualify(m[3]), file, line);
				const fn = /EXECUTE\s+(?:FUNCTION|PROCEDURE)\s+([\w."]+)\s*\(/i.exec(m[4]);
				t.triggers.set(unquote(m[1]), {
					name: unquote(m[1]),
					timing: squash(m[2]),
					level: /FOR\s+EACH\s+ROW/i.test(m[4]) ? "row" : "statement",
					function: fn ? unquote(fn[1]) : null,
				});
			}
		}
	}

	// Supabase owns this existing table on both sides of the comparison.
	table({ schema: "auth", name: "mfa_factors" }, null, 0);
	// ---------- Emit database/v0 ----------

	const entities = {};
	const relationships = [];
	const tableId = (key) => `table:${key}`;
	const columnId = (key, col) => `column:${key}/${col}`;
	const constraintId = (key, name) => `constraint:${key}/${name}`;
	const ev = (file, line) => [{ kind: "file", source: file, location: { line } }];

	// Tables declared elsewhere (auth.users, storage) that a foreign key or partition references.
	for (const t of [...tables.values()]) {
		for (const c of t.constraints.values()) if (c.type === "foreign-key") table(c.target, t.file, t.line);
		if (t.partitionOf) table(t.partitionOf, t.file, t.line);
	}

	for (const [key, t] of tables) {
		const pk = [...t.constraints.values()].find((c) => c.type === "primary-key");
		entities[tableId(key)] = {
			kind: "table",
			label: tableLabel(t),
			data: {
				namespace: t.schema,
				declared: t.declared,
				rowLevelSecurity: t.declared ? t.rls : null,
				partitionBy: t.partitionBy ?? null,
				partitionOf: t.partitionOf ? tableLabel(t.partitionOf) : null,
				partitionBounds: t.partitionBounds ?? null,
				policies: Object.fromEntries(
					[...t.policies.values()]
						.sort((a, b) => a.name.localeCompare(b.name))
						.map((p) => [p.name, `${p.restrictive ? "RESTRICTIVE " : ""}${p.command} TO ${p.roles.join(", ")}`]),
				),
				triggers: Object.fromEntries(
					[...t.triggers.values()]
						.sort((a, b) => a.name.localeCompare(b.name))
						.map((g) => [g.name, `${g.timing} (${g.level}) → ${g.function}`]),
				),
			},
			...(t.declared
				? { evidence: ev(t.file, t.line) }
				: {
						confidence: "inferred",
						evidence: [{ kind: "inferred", source: "declared outside supabase/schemas" }],
					}),
		};
		if (t.partitionOf) {
			relationships.push({ id: `partition-of:${key}`, kind: "partition-of", from: tableId(key), to: tableId(tableKey(t.partitionOf)) });
		}
		for (const col of t.columns.values()) {
			const id = columnId(key, col.name);
			entities[id] = {
				kind: "column",
				label: col.name,
				data: {
					type: col.type,
					databaseType: col.type,
					nullable: col.nullable,
					primaryKey: Boolean(pk?.columns.includes(col.name)),
					default: col.default,
					generated: col.generated,
				},
				evidence: ev(col.file, col.line),
			};
			relationships.push({ id: `contains:${key}/${col.name}`, kind: "contains", from: tableId(key), to: id });
		}
		for (const c of t.constraints.values()) {
			const id = constraintId(key, c.name);
			const data = { type: c.type, table: tableLabel(t) };
			if (c.columns) data.columns = c.columns;
			if (c.type === "foreign-key") {
				data.target = tableLabel(c.target);
				data.principalColumns = c.references;
				data.onDelete = c.onDelete;
				data.deferrable = c.deferrable;
			}
			for (const f of ["expression", "method", "keys", "include", "where"]) if (c[f] != null) data[f] = c[f];
			entities[id] = { kind: c.type === "primary-key" ? "primary-key" : "constraint", label: c.name, data, evidence: ev(c.file, c.line) };
			for (const col of c.columns ?? []) {
				if (t.columns.has(col)) {
					relationships.push({ id: `constrains:${key}/${c.name}/${col}`, kind: "constrains", from: id, to: columnId(key, col) });
				}
			}
			if (c.type === "foreign-key") {
				const targetKey = tableKey(c.target);
				const target = tables.get(targetKey);
				relationships.push({ id: `references:${key}/${c.name}`, kind: "references", from: id, to: tableId(targetKey) });
				const principal = c.references ?? [...(target?.constraints.values() ?? [])].find((x) => x.type === "primary-key")?.columns ?? [];
				c.columns.forEach((col, n) => {
					const to = principal[n];
					if (t.columns.has(col) && to && target?.columns.has(to)) {
						relationships.push({
							id: `foreign-key:${key}/${c.name}/${col}`,
							kind: "foreign-key",
							from: columnId(key, col),
							to: columnId(targetKey, to),
							data: { columns: [col], principalColumns: [to] },
						});
					}
				});
			}
		}
	}

	return {
		schema: "database/v0",
		entities,
		relationships,
		metadata: {
			authority: "Supabase declarative schema files, parsed as SQL text",
			framework: "supabase",
			limitations: [
				"The declared schema in supabase/schemas, not the live database or its migration history.",
				"Functions, views, grants and comments are not modelled; triggers name the function they call.",
				"Tables only referenced by a foreign key (auth.users and similar) appear without columns.",
			],
			sources: files,
		},
	};
}
