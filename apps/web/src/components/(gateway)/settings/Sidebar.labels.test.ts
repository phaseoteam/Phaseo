import { describe, it, expect, vi } from "vitest";
import { createTranslator } from "@/i18n/react";
import { getSettingsMessages } from "@/i18n/settings";
import { getPublicMessages } from "@/i18n/messages";
import { publicLocales } from "@/i18n/routing";
import { getSettingsSections, type SettingsNavigationOptions } from "./Sidebar.config";
import { getSettingsMenuCopy } from "./Sidebar.labels";

const ALL_ON: SettingsNavigationOptions = {
	showBroadcast: true, showWebhooks: true, showEnterprise: true, showAutoRouting: true, showClassifiers: true,
	showWorkloadIdentity: true, showSlackAgent: true, showAccountSessions: true, showInternal: true, showOAuthApps: true,
};

const nonEmpty = expect.stringMatching(/\S/);

describe("settings menu translations", () => {
	it.each(publicLocales)("names every section, heading and page in %s", (locale) => {
		const copy = getSettingsMenuCopy(getSettingsMessages(locale));
		for (const sections of [getSettingsSections(ALL_ON), getSettingsSections({ providerMode: true })]) {
			for (const section of sections) {
				expect(copy.section(section.id)).toEqual(nonEmpty);
				expect(copy.title(section)).toEqual(nonEmpty);
				for (const group of section.groups) {
					if (group.headingKey) expect(copy.heading(group.headingKey)).toEqual(nonEmpty);
					for (const item of group.items) {
						expect(copy.page(item.labelKey)).toEqual(nonEmpty);
						if (item.badge) expect(copy.badge(item.badge)).toEqual(nonEmpty);
					}
				}
			}
		}
		for (const text of [copy.youHint, copy.personalWorkspace, copy.searchPlaceholder, copy.noResults, copy.openMenu, copy.menuDescription, copy.sectionsLabel, copy.becomeProvider]) {
			expect(text).toEqual(nonEmpty);
		}
	});

	it("has the same rail keys in every locale as in English", () => {
		const keys = (value: unknown, prefix = ""): string[] => typeof value === "object" && value
			? Object.entries(value).flatMap(([key, child]) => keys(child, `${prefix}${key}.`))
			: [prefix];
		const english = keys(getSettingsMessages("en-GB").sidebar.rail).sort();
		for (const locale of publicLocales) expect(keys(getSettingsMessages(locale).sidebar.rail).sort()).toEqual(english);
	});

	it.each(publicLocales)("still covers settings dialog copy in %s", async (locale) => {
		const messages = await getPublicMessages(locale);
		const onError = vi.fn();
		const t = createTranslator({ locale, messages, onError } as never);
		for (const key of [
			"SettingsUI.credits.Key scope", "SettingsUI.credits.Create Management API Key",
			"SettingsUI.credits.Client Secret", "SettingsUI.credits.Regenerate Client Secret?",
			"SettingsUI.credits.Routing Preference", "SettingsUI.credits.System Prompt",
			"SettingsUI.guardrailEditorCopy.allowAllExceptSelectedModels",
			"SettingsUI.presetPage.fork", "SettingsUI.presetPage.copyReference",
			"SettingsUI.settingsPageCopy.backToDestinations", "SettingsUI.observability.unknownModel",
			"SettingsUI.observability.noApiKey", "SettingsUI.observability.noApp",
			"SettingsUI.strings.Add notifier", "SettingsUI.strings.phraseConnectOneOrMoreChannelsToWorkspaceAlerts",
		]) expect(t(key as never)).toEqual(expect.any(String));
		expect(onError).not.toHaveBeenCalled();
	});
});
