import { load } from "cheerio";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import Quickstart from "./Quickstart";
import { buildExamplePayload } from "./quickstartPayloads";

vi.mock("@/i18n/react", () => ({ useLocale: () => "en-GB", useTranslations: () => (key: string) => key }));
vi.mock("@/components/providers/DisplayPreferencesProvider", () => ({
	useDisplayPreferences: () => ({ preferences: { codeLanguage: "curl" } }),
}));
vi.mock("@tanstack/react-router", async (original) => ({
	...(await original<typeof import("@tanstack/react-router")>()),
	useRouter: () => ({}),
}));

describe("model quickstart cURL request", () => {
	it.each(["chat.completions", "messages", "responses"])("keeps the configured key and quotes the %s tool prompt", (endpoint) => {
		const model = "scaledown/toolcall";
		const html = renderToStaticMarkup(<Quickstart modelId={model} endpoint={endpoint} />);
		const request = load(html)('pre code:contains("curl ")').text();
		expect(request).toContain("Bearer $PHASEO_API_KEY");
		expect(request).not.toContain("export PHASEO_API_KEY=");
		const body = request.match(/-d '([^']+)'/)?.[1];
		expect(JSON.parse(body ?? "null")).toEqual(buildExamplePayload(endpoint, model));
	});
});
