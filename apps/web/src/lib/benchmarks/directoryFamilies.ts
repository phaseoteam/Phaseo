import type { BenchmarkCategory } from "./boardResults";

type FamilyEntry = { id: string; name: string; models: number; publisher?: string; sourceId?: string; updatedAt?: string; categoryKey: BenchmarkCategory };

/**
 * One row of the benchmarks directory. A family is a board and its variants from the same source in the same
 * category ("LMArena Text" with "LMArena Text: English" and the rest), or, when no board carries the shared name,
 * the variants alone under it ("AA-PersonalityBench: Warmth" and its siblings). A board with no variants is a family
 * of one.
 */
export type DirectoryFamily<T extends FamilyEntry> = {
	key: string;
	/** The board the variants belong to; null when only the variants exist. */
	head: T | null;
	label: string;
	/** The variants, most models first. Excludes the head. */
	members: T[];
	categoryKey: BenchmarkCategory;
	models: number;
	updatedAt?: string;
};

/** A variant's name continues its parent's after one of these: "LMArena Text: English", "HealthBench Hard". */
const isVariantOf = (name: string, parent: string) => name.length > parent.length && name.startsWith(parent) && /^[:\s(]/.test(name.slice(parent.length));

/**
 * Folds each source's variants under their board. Only boards with a known source group: curated rows come from
 * different labs, so "GPQA" and "GPQA Diamond" there are separate results rather than one suite.
 */
export function groupFamilies<T extends FamilyEntry>(entries: T[]): DirectoryFamily<T>[] {
	const buckets = new Map<string, T[]>();
	const families: DirectoryFamily<T>[] = [];
	for (const entry of entries) {
		const source = entry.publisher ?? entry.sourceId;
		if (!source) {
			families.push(family(entry, []));
			continue;
		}
		const key = `${source}\u0000${entry.categoryKey}`;
		buckets.set(key, [...(buckets.get(key) ?? []), entry]);
	}
	for (const bucket of buckets.values()) {
		// Shortest names first, so a parent is always placed before its variants.
		const sorted = [...bucket].sort((a, b) => a.name.length - b.name.length || a.name.localeCompare(b.name));
		const roots: Array<{ head: T; members: T[] }> = [];
		for (const entry of sorted) {
			const parent = roots.find((root) => isVariantOf(entry.name, root.head.name));
			if (parent) parent.members.push(entry);
			else roots.push({ head: entry, members: [] });
		}
		// Variants whose parent board doesn't exist share a "Name:" prefix; two or more of them make a family.
		const byPrefix = new Map<string, T[]>();
		for (const root of roots) {
			const prefix = root.members.length ? null : root.head.name.match(/^(.+?):\s/)?.[1];
			if (prefix) byPrefix.set(prefix, [...(byPrefix.get(prefix) ?? []), root.head]);
		}
		const grouped = new Set<T>();
		for (const [prefix, members] of byPrefix) {
			if (members.length < 2) continue;
			members.forEach((member) => grouped.add(member));
			families.push({ ...family(null, members), label: prefix, key: `${members[0].publisher ?? members[0].sourceId}:${prefix}` });
		}
		for (const root of roots) if (!grouped.has(root.head)) families.push(family(root.head, root.members));
	}
	return families;
}

function family<T extends FamilyEntry>(head: T | null, members: T[]): DirectoryFamily<T> {
	const sorted = [...members].sort((a, b) => b.models - a.models || a.name.localeCompare(b.name));
	const all = head ? [head, ...sorted] : sorted;
	return {
		key: head?.id ?? sorted[0].id,
		head,
		label: head?.name ?? sorted[0].name,
		members: sorted,
		categoryKey: all[0].categoryKey,
		models: Math.max(...all.map((entry) => entry.models)),
		updatedAt: all.map((entry) => entry.updatedAt).filter(Boolean).sort().at(-1),
	};
}
