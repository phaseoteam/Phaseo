import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import ByokContent from "./ByokContent";

const data = vi.hoisted(() => ({
	workspaceId: "workspace",
	monthlyRequestCount: 0,
	nextMonthStartIso: "invalid",
	keyEntries: [],
	providers: [
		{ id: "regional-us", name: "Regional", regional: true, label: "US", available: true, external: true },
		{ id: "offline", name: "Offline", available: false },
	],
}));

vi.mock("@/components/(gateway)/settings/PrivateSettingsQuery", () => ({
	SettingsResourceQuery: ({ children }: { children: (value: typeof data) => React.ReactNode }) => children(data),
}));
vi.mock("@/i18n/react", () => ({
	useLocale: () => "en-GB",
	useTranslations: () => (key: string, values?: { count?: number | string }) => key + (values?.count ?? ""),
}));
vi.mock("@/i18n/navigation", () => ({ Link: "a", useRouter: () => ({}) }));
vi.mock("@/components/Logo", () => ({ Logo: () => null }));
vi.mock("@/lib/docs", () => ({ getLocalizedDocsHref: () => "/docs" }));
vi.mock("@/components/(gateway)/settings/byok/ResetWindowHover", () => ({ default: () => null }));

it.each([
	[0, "remaining250000"],
	[249999, "remaining1"],
	[250000, "remaining0"],
	[250001, "over1"],
] as const)("renders usage at %i requests and keeps unavailable providers collapsed", (used, expected) => {
	data.monthlyRequestCount = used;
	const html = renderToStaticMarkup(<ByokContent />);
	expect(html).toContain(expected);
	expect(html).toContain("unknownDate");
	expect(html).toContain('aria-valuemax="250000"');
	expect(html).toContain('type="search"');
	expect(html).toContain("Regional (US)");
	expect(html).toContain("/settings/byok/regional-us");
	expect(html).toContain('aria-label="external"');
	expect(html).toContain("unavailable");
	expect(html).not.toContain("/settings/byok/offline");
});
