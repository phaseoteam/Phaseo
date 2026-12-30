import type { ByokProvider, SettingsByokInitialData } from "@/lib/fetchers/internal/settingsTypes";

export function providerName(provider: ByokProvider) {
	const { id, name, label, regional } = provider;
	if (label && label !== "Standard" && (regional || id.endsWith("-aws") || id.endsWith("-global")) && !name.endsWith("(" + label + ")")) {
		return name + " (" + label + ")";
	}
	return name;
}

export function providerGroups(data: Pick<SettingsByokInitialData, "providers" | "keyEntries">, search: string, locale: string) {
	const providers = new Map(data.providers?.map(p => [p.id, p]));
	const keys = new Map<string, SettingsByokInitialData["keyEntries"]>();
	for (const entry of data.keyEntries) {
		const id = entry.providerId;
		if (!providers.has(id)) providers.set(id, { id, name: id, available: false, external: false });
		const entries = keys.get(id) ?? [];
		entries.push(entry);
		keys.set(id, entries);
	}
	const query = search.trim().toLowerCase();
	const rows = Array.from(providers.values(), p => ({ ...p, name: providerName(p) }));
	// Some inactive catalogue aliases still share the active provider's name.
	const activeNames = new Set(rows.filter(p => p.available).map(p => p.name));
	for (const row of rows) {
		if (!row.available && activeNames.has(row.name)) row.name += " (" + row.id + ")";
	}
	const matches = rows
		.filter(p => (p.name + " " + p.id).toLowerCase().includes(query))
		.sort((a, b) => a.name.localeCompare(b.name, locale) || a.id.localeCompare(b.id));
	return {
		keys,
		connected: matches.filter(p => keys.has(p.id)),
		available: matches.filter(p => p.available && !keys.has(p.id)),
		unavailable: matches.filter(p => !p.available && !keys.has(p.id)),
	};
}
