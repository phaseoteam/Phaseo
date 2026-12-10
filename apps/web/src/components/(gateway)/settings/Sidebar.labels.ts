import type { SettingsMessages } from "@/i18n/settings";
import type { NavItem, RailHeadingKey, RailPageKey, RailSectionId, SettingsSection } from "./Sidebar.config";

/** Translated copy for the settings menu, read from the `sidebar.rail` catalogue block. */
export type SettingsMenuCopy = ReturnType<typeof getSettingsMenuCopy>;

export function getSettingsMenuCopy(settings: SettingsMessages) {
	const rail = settings.sidebar.rail;
	const titles: Partial<Record<RailSectionId, string>> = rail.titles;
	return {
		section: (id: RailSectionId) => rail.sections[id],
		/** The heading above a section's page list; a longer name where the rail label is short. */
		title: (section: SettingsSection) => titles[section.id] ?? rail.sections[section.id],
		heading: (key: RailHeadingKey) => rail.headings[key],
		page: (key: RailPageKey) => rail.pages[key],
		badge: (badge: NonNullable<NavItem["badge"]>) => badge === "Beta" ? settings.common.beta : settings.common.alpha,
		youHint: rail.hints.you,
		personalWorkspace: rail.hints.personalWorkspace,
		searchPlaceholder: rail.searchPlaceholder,
		noResults: rail.noResults,
		openMenu: rail.openMenu,
		menuDescription: rail.menuDescription,
		sectionsLabel: rail.sectionsLabel,
		settings: settings.sidebar.settings,
		becomeProvider: rail.pages.becomeProvider,
	};
}
