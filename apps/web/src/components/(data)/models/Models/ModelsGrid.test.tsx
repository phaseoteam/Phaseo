// @vitest-environment jsdom
import { act } from "react";
import { hydrateRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import { ModelsGrid } from "./ModelsGrid";

vi.mock("@/i18n/react", () => ({ useTranslations: () => (key: string) => key }));
vi.mock("./ModelCard", () => ({
	ModelCard: ({ model }: { model: { model_id: string } }) => <a href={"/models/" + model.model_id}>{model.model_id}</a>,
}));

const catalogue = Array.from({ length: 300 }, (_, index) => ({
	model_id: String(index), name: String(index), organisation_id: "org",
	organisation_name: null, organisation_colour: null, primary_date: null,
	primary_timestamp: null, primary_group_key: null,
}));

let root: Root | undefined;
afterEach(async () => {
	await act(() => root?.unmount());
	document.body.replaceChildren();
	vi.unstubAllGlobals();
});

it.each([390, 1024, 1600])("keeps the focused server link through hydration and catalogue expansion at %ipx", async (width) => {
	vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
	vi.stubGlobal("scrollTo", vi.fn());
	vi.stubGlobal("matchMedia", (query: string) => ({
		matches: width >= Number(query.match(/\d+/)?.[0]), addEventListener() {}, removeEventListener() {},
	}));
	vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
	const host = document.createElement("div");
	document.body.append(host);
	const preview = <ModelsGrid filteredModels={catalogue.slice(0, 48)} />;
	host.innerHTML = renderToString(preview);
	expect(host.querySelectorAll("a")).toHaveLength(18);
	const link = host.querySelector("a")!;
	link.focus();
	await act(() => { root = hydrateRoot(host, preview); });
	expect(document.activeElement).toBe(link);
	await act(() => root?.render(<ModelsGrid filteredModels={catalogue} />));
	expect(host.querySelector("a")).toBe(link);
	expect(document.activeElement).toBe(link);
	expect(host.querySelectorAll("a").length).toBeLessThan(catalogue.length);
});
