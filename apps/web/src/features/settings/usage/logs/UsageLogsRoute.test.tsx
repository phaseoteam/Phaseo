import { expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import Requests from "./requests/RequestLogsPage";
import Detail from "./requests/requestId/RequestLogPage";
import Sessions from "./sessions/SessionLogsPage";
import Upstream from "./upstream/UpstreamLogsPage";
import Videos from "./videos/VideoLogsPage";
import Batches from "./batches/BatchLogsPage";

vi.mock("@/components/ui/card", () => ({}));
vi.mock("@/i18n/server", () => ({}));
vi.mock("@/i18n/react", () => ({ useTranslations: () => (key: string) => key, useLocale: () => "en" }));
vi.mock("@tanstack/react-router", () => ({ useParams: () => ({ requestId: "req%201" }) }));
vi.mock("@tanstack/react-query", () => ({ useSuspenseQuery: () => ({ data: { userId: "u", workspaceId: "w" } }) }));
vi.mock("../usage.functions", () => ({ privateUsageScopeQuery: () => ({}) }));
vi.mock("@/lib/navigation", () => ({ useSearchParams: () => new URLSearchParams("view=invalid&job_kind=wrong&model=abc&page=2") }));
vi.mock("nuqs/adapters/tanstack-router", () => ({ NuqsAdapter: ({ children }: React.PropsWithChildren) => children }));
vi.mock("@/components/(gateway)/settings/SettingsPageHeader", () => ({ default: () => null }));
vi.mock("@/components/(gateway)/settings/SettingsSectionFallback", () => ({ default: () => null }));
vi.mock("@/components/(gateway)/usage/UsageViewFilters", () => ({ default: () => null }));
vi.mock("@/components/(gateway)/usage/UsageLogsToolbar", () => ({ default: () => null }));
vi.mock("@/components/(gateway)/usage/RequestLabelFilter", () => ({ default: () => null }));
vi.mock("@/components/(gateway)/usage/UsageHeader/InvestigateGeneration", () => ({ default: () => null }));
vi.mock("@/components/(gateway)/usage/RequestsSection", () => ({ default: () => "requests-panel" }));
vi.mock("@/components/(gateway)/usage/SessionsPanel", () => ({ default: () => "sessions-panel" }));
vi.mock("@/components/(gateway)/usage/UpstreamRequestsTable", () => ({ default: () => "upstream-panel" }));
vi.mock("@/components/(gateway)/usage/AsyncJobsPanel", () => ({ default: ({ kindFilter }: { kindFilter: string }) => kindFilter + "-panel" }));
vi.mock("@/components/(gateway)/usage/RouteRequestDetailDialog", () => ({
	default: ({ closeHref }: { closeHref: string }) => closeHref,
	RouteRequestDetailErrorDialog: () => "detail-error",
}));
vi.mock("@/components/(gateway)/usage/PrivateUsageQuery", () => ({
	usePrivateUsageQuery: (_scope: unknown, resource: string, params: Record<string, string>) =>
		resource === "logs" ? params : { data: { success: params.request === "req 1", data: {} } },
	PrivateUsageQuery: ({ query, children }: { query: { view: string }; children: (payload: unknown) => React.ReactNode }) => children({
		initialData: { workspaceId: "w", view: query.view, data: { appNameEntries: [], initialRequestsPage: { data: [] } } },
		timeRange: { from: "start", to: "end" },
	}),
}));

it.each([
	["requests", Requests], ["sessions", Sessions], ["upstream", Upstream], ["video", Videos], ["batch", Batches],
] as const)("renders the route's %s panel despite conflicting search parameters", (panel, Page) => {
	expect(renderToStaticMarkup(<Page />)).toContain(panel + "-panel");
});

it("decodes the selected request and preserves filters in the close link", () => {
	const html = renderToStaticMarkup(<Detail />);
	expect(html).toContain("requests-panel");
	expect(html).toContain("/settings/usage/logs/requests?view=logs&amp;job_kind=wrong&amp;model=abc");
	expect(html).not.toContain("page=2");
});
