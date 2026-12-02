/** @vitest-environment jsdom */
import { act, Suspense, useMemo, useState, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppIntlProvider, useTranslations } from "./react";
import { chunkContextFor, getClientMessages, isRendering } from "./messageStore";

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
	Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
});

afterEach(() => {
	act(() => root.unmount());
	container.remove();
	vi.unstubAllGlobals();
});

async function show(node: ReactNode) {
	await act(async () => root.render(node));
}

/** Lets fetches, promise callbacks and React's retry run. */
async function settle() {
	for (let i = 0; i < 5; i++) await act(async () => await new Promise((resolve) => setTimeout(resolve, 0)));
}

type T = (key: string) => string;

describe("isRendering", () => {
	it("is true only while React renders a component (guards against React internals changing)", async () => {
		let during: boolean | undefined;
		function Probe() {
			during = isRendering();
			return null;
		}
		await show(<Probe />);
		expect(during).toBe(true);
		expect(isRendering()).toBe(false);
	});
});

describe("chunk loading in the browser", () => {
	it("suspends a render until its chunk arrives, then renders the message", async () => {
		const requests: string[] = [];
		let resolve!: (value: unknown) => void;
		vi.stubGlobal("fetch", (url: string) => {
			requests.push(url);
			return new Promise((done) => (resolve = done)).then((body) => ({ ok: true, json: async () => body }));
		});
		function Title() {
			const t = useTranslations("Catalogue.models" as never) as unknown as T;
			return <h1>{t("title")}</h1>;
		}
		await show(
			<AppIntlProvider locale="en-GB" messages={getClientMessages("test-suspend") as never}>
				<Suspense fallback={<p>loading</p>}>
					<Title />
				</Suspense>
			</AppIntlProvider>,
		);
		expect(container.textContent).toBe("loading");
		expect(requests).toHaveLength(1);
		expect(requests[0]).toMatch(/^\/api\/i18n\/test-suspend\/Catalogue\.models\?v=/);
		resolve({ title: "Models" });
		await settle();
		expect(container.textContent).toBe("Models");
	});

	it("renders a chunk the page's HTML carried without fetching or waiting", async () => {
		const fetchSpy = vi.fn(async () => ({ ok: true, json: async () => ({}) }));
		vi.stubGlobal("fetch", fetchSpy);
		vi.stubGlobal("__phaseoMessages", {
			locale: "test-inline",
			values: { "Catalogue.models": { title: "Inline" } },
			need: () => Promise.reject(new Error("not carried")),
		});
		function Title() {
			const t = useTranslations("Catalogue.models" as never) as unknown as T;
			return <h1>{t("title")}</h1>;
		}
		await show(
			<AppIntlProvider locale="en-GB" messages={getClientMessages("test-inline") as never}>
				<Suspense fallback={<p>loading</p>}>
					<Title />
				</Suspense>
			</AppIntlProvider>,
		);
		expect(container.textContent).toBe("Inline");
		expect(fetchSpy).not.toHaveBeenCalled();
	});

	it("loads the chunk that a key read without a namespace names", async () => {
		vi.stubGlobal("fetch", async (url: string) => ({ ok: true, json: async () => (url.includes("/Common.nav?") ? { home: "Home" } : {}) }));
		function Nav() {
			const t = useTranslations() as unknown as T;
			return <span>{t("Common.nav.home")}</span>;
		}
		await show(
			<AppIntlProvider locale="en-GB" messages={getClientMessages("test-key") as never}>
				<Suspense fallback={null}>
					<Nav />
				</Suspense>
			</AppIntlProvider>,
		);
		await settle();
		expect(container.textContent).toBe("Home");
	});

	it("keeps the hooks after a translation working when React replays a quickly loaded chunk", async () => {
		vi.stubGlobal("fetch", async () => ({ ok: true, json: async () => ({ title: "Rankings" }) }));
		const errors: unknown[] = [];
		const onError = (event: ErrorEvent) => errors.push(event.error);
		window.addEventListener("error", onError);
		function Title() {
			const t = useTranslations("Catalogue.rankings" as never) as unknown as T;
			const [suffix] = useState("!");
			const label = useMemo(() => `${t("title")}${suffix}`, [t, suffix]);
			return <h1>{label}</h1>;
		}
		await show(
			<AppIntlProvider locale="en-GB" messages={getClientMessages("test-replay") as never}>
				<Suspense fallback={null}>
					<Title />
				</Suspense>
			</AppIntlProvider>,
		);
		await settle();
		window.removeEventListener("error", onError);
		expect(container.textContent).toBe("Rankings!");
		expect(errors).toEqual([]);
	});

	it("suspends a read inside useMemo without breaking the hooks around it", async () => {
		vi.stubGlobal("fetch", async (url: string) => ({
			ok: true,
			json: async () => (url.includes("/SettingsUI.guardrailsControls?") ? { title: "Controls" } : { title: "Assignments" }),
		}));
		const errors: unknown[] = [];
		const onError = (event: ErrorEvent) => errors.push(event.error);
		window.addEventListener("error", onError);
		function Panel() {
			const t = useTranslations() as unknown as T;
			const labels = useMemo(() => [t("SettingsUI.guardrailsControls.title"), t("SettingsUI.guardrailAssignments.title")], [t]);
			const [count] = useState(2);
			return <p>{`${labels.join(" / ")} (${count})`}</p>;
		}
		await show(
			<AppIntlProvider locale="en-GB" messages={getClientMessages("test-memo") as never}>
				<Suspense fallback={null}>
					<Panel />
				</Suspense>
			</AppIntlProvider>,
		);
		await settle();
		window.removeEventListener("error", onError);
		expect(errors).toEqual([]);
		expect(container.textContent).toBe("Controls / Assignments (2)");
	});

	it("leaves providers that bring their own messages alone", async () => {
		expect(chunkContextFor({ Catalogue: {} }, undefined)).toBeUndefined();
		const fetchSpy = vi.fn();
		vi.stubGlobal("fetch", fetchSpy);
		function Title() {
			const t = useTranslations("Catalogue.models" as never) as unknown as T;
			return <h1>{t("title")}</h1>;
		}
		await show(
			<AppIntlProvider locale="en-GB" messages={{ Catalogue: { models: { title: "Own" } } }}>
				<Title />
			</AppIntlProvider>,
		);
		expect(container.textContent).toBe("Own");
		expect(fetchSpy).not.toHaveBeenCalled();
	});
});
