import type { NavItem, RailHeadingKey, SettingsSection } from "@/components/(gateway)/settings/Sidebar.config";

export type SettingsSearchHit = { section: SettingsSection; item: NavItem };

export type SettingsSearchTranslate = {
	page: (item: NavItem) => string;
	section: (section: SettingsSection) => string;
	heading: (key: RailHeadingKey) => string;
};

const ENGLISH: SettingsSearchTranslate = { page: (item) => item.label, section: (section) => section.label, heading: (key) => key };

/**
 * Pages whose name, group, section or URL contain every search term. Matches both the English
 * label and the translated one, so people can search in either.
 */
export function searchSettingsPages(
	sections: SettingsSection[],
	query: string,
	translate: SettingsSearchTranslate = ENGLISH,
): SettingsSearchHit[] {
	const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
	if (!terms.length) return [];
	return sections.flatMap((section) =>
		section.groups.flatMap((group) =>
			group.items
				.filter((item) => {
					const text = [
						item.label, translate.page(item), item.href,
						section.label, translate.section(section),
						group.heading ?? "", group.headingKey ? translate.heading(group.headingKey) : "",
					].join(" ").toLowerCase();
					return terms.every((term) => text.includes(term));
				})
				.map((item) => ({ section, item })),
		),
	);
}
