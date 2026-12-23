import { describe, it, expect } from "vitest";
import { getActiveSettingsNav, getSettingsSections, getSettingsSidebar, type SettingsNavigationOptions } from "./Sidebar.config";

const ALL_ON: SettingsNavigationOptions = {
	showBroadcast: true, showWebhooks: true, showEnterprise: true, showAutoRouting: true, showClassifiers: true,
	showWorkloadIdentity: true, showSlackAgent: true, showAccountSessions: true, showInternal: true, showOAuthApps: true,
};
const hrefs = (options?: SettingsNavigationOptions) => getSettingsSidebar(options).flatMap((group) => group.items.map((item) => item.href));
const active = (pathname: string, options?: SettingsNavigationOptions) => getActiveSettingsNav(pathname, options);

describe("settings menu", () => {
	it("has seven sections in rail order", () => {
		expect(getSettingsSections().map((section) => section.id)).toEqual(["you", "workspace", "billing", "keys", "models", "connect", "observe"]);
	});

	it("keeps the You section to the account itself", () => {
		const you = getSettingsSections(ALL_ON)[0];
		expect(you.scope).toBe("personal");
		expect(you.groups.flatMap((group) => group.items.map((item) => item.label))).toEqual([
			"Profile", "Preferences", "Workspaces", "Feature preview",
			"Two-step verification", "Signed-in devices", "Connected apps", "Account details", "Delete account",
			"Provider review",
		]);
		for (const section of getSettingsSections(ALL_ON).slice(1)) expect(section.scope).toBe("workspace");
	});

	it("gives every page its own icon and a unique URL", () => {
		const items = getSettingsSidebar(ALL_ON).flatMap((group) => group.items);
		expect(items.every((item) => typeof item.icon === "object" || typeof item.icon === "function")).toBe(true);
		expect(new Set(items.map((item) => item.href)).size).toBe(items.length);
		// No two pages share an icon; API keys repeats only the Keys section's rail icon.
		expect(new Set(items.map((item) => item.icon)).size).toBe(items.length);
	});

	it("puts provider catalogues beside the account in provider mode", () => {
		const sections = getSettingsSections({ providerMode: true });
		expect(sections.map((section) => section.id)).toEqual(["you", "provider"]);
		expect(hrefs({ providerMode: true })).not.toContain("/settings/credits");
		expect(active("/settings/provider/hub", { providerMode: true })?.item.label).toBe("Provider Hub");
		expect(hrefs()).not.toContain("/settings/provider/hub");
		expect(active("/settings/provider/models", { providerMode: true })?.section.id).toBe("provider");
		expect(active("/settings/provider/review", { providerMode: true })?.item.label).toBe("Provider profile");
		expect(active("/settings/account/providers", { providerMode: true })?.item.label).toBe("Your models");
	});

	it("keeps only provider pages in the demo, including search results and the active page", () => {
		const demo = { providerMode: "fake" } as const;
		expect(getSettingsSections(demo).map((section) => section.id)).toEqual(["you", "provider"]);
		const normal = hrefs({ providerMode: true });
		expect(hrefs(demo)).toEqual(normal.map((href) => href.startsWith("/settings/provider/") ? href + "?demo=fake" : href));
		for (const page of ["hub", "models", "review", "integrations"]) {
			const path = "/settings/provider/" + page;
			expect(active(path, demo)?.item.href).toBe(path + "?demo=fake");
			expect(active(path, { providerMode: true })?.item.href).toBe(path);
		}
		expect(active("/settings/account/providers", demo)?.item.label).toBe("Your models");
	});

	it("opens the right page for nested and legacy URLs", () => {
		const cases: Array<[string, string]> = [
			["/settings/usage", "Overview"],
			["/settings/usage/overview", "Overview"],
			["/settings/usage/logs", "Requests"],
			["/settings/usage/logs/request-1", "Requests"],
			["/settings/usage/logs/videos", "Videos"],
			["/settings/usage/alerts", "Spend alerts"],
			["/settings/keys/prod-key", "API keys"],
			["/settings/security", "Key security"],
			["/settings/credits", "Credits"],
			["/settings/credits/onboarding", "Credits"],
			["/settings/credits/transactions", "Transactions"],
			["/settings/tiers", "Credits"],
			["/settings/account", "Account details"],
			["/settings/workspaces", "General"],
			["/settings/teams/members", "Members"],
			["/settings/teams/access", "Access"],
			["/settings/provisioning-keys", "Management keys"],
			["/settings/observability", "Broadcast"],
			["/settings/routing", "Defaults"],
			["/settings/routing/access", "Model access"],
			["/settings/routing/demo", "Dynamic routes"],
			["/settings/presets/experiments", "Preset feedback"],
			["/settings/presets/some-preset", "Presets"],
			["/settings/workspaces/private-models/new", "Private models"],
			["/settings/workspaces/activity", "Activity"],
			["/settings/workspaces/enterprise", "Enterprise"],
			["/settings/workspaces/enterprise/sso", "Single sign-on"],
		];
		for (const [pathname, label] of cases) expect([pathname, active(pathname)?.item.label]).toEqual([pathname, label]);
	});

	it("opens Classifiers for its list, new and edit pages", () => {
		for (const path of ["/settings/classifiers", "/settings/classifiers/new", "/settings/classifiers/00000000-0000-4000-8000-0000000000c1"]) {
			const resolved = active(path, { showClassifiers: true });
			expect(resolved?.item.label).toBe("Classifiers");
			expect(resolved?.section.id).toBe("keys");
			expect(resolved?.item.badge).toBe("Beta");
		}
		expect(hrefs()).not.toContain("/settings/classifiers");
	});

	it("shows Slack after Apps only behind the Slack agent flag", () => {
		expect(hrefs({ showSlackAgent: false })).not.toContain("/settings/slack");
		const shown = hrefs({ showSlackAgent: true });
		expect(shown.indexOf("/settings/slack")).toBe(shown.indexOf("/settings/apps") + 1);
		expect(active("/settings/slack", { showSlackAgent: true })?.item.badge).toBe("Alpha");
		expect(active("/settings/slack")?.item.label).not.toBe("Slack");
	});

	it("lists gated pages only while their gate is on", () => {
		const gated: Array<[keyof SettingsNavigationOptions, string]> = [
			["showAccountSessions", "/settings/account/sessions"],
			["showWorkloadIdentity", "/settings/trusted-workloads"],
			["showAutoRouting", "/settings/routing/auto"],
			["showOAuthApps", "/settings/oauth-apps"],
			["showInternal", "/settings/internal/provider-review"],
		];
		for (const [gate, href] of gated) {
			expect(hrefs({ [gate]: true })).toContain(href);
			expect(hrefs({ [gate]: false })).not.toContain(href);
			expect(active(href, { [gate]: false })?.item.href).not.toBe(href);
		}
	});

	it("shows Broadcast, Webhooks and Enterprise unless turned off", () => {
		const defaults = hrefs();
		for (const href of ["/settings/broadcast", "/settings/webhooks", "/settings/workspaces/enterprise/sso"]) expect(defaults).toContain(href);
		const hidden = hrefs({ showBroadcast: false, showWebhooks: false, showEnterprise: false });
		for (const href of ["/settings/broadcast", "/settings/webhooks", "/settings/workspaces/enterprise", "/settings/workspaces/enterprise/sso"]) {
			expect(hidden).not.toContain(href);
		}
	});

	it("lists the default Connect pages", () => {
		const connect = getSettingsSections().find((section) => section.id === "connect");
		expect(connect?.groups[0].items.map((item) => item.label)).toEqual(["Apps", "Broadcast", "Webhooks"]);
	});
});
