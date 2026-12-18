/** @vitest-environment jsdom */
// The voice list is a set of toggle buttons: the chosen voice must be exposed
// as pressed. aria-selected is not valid on a button, so screen readers ignored it.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

vi.mock("@/i18n/react", () => ({
	useTranslations: (namespace: string) => (key: string) => namespace === "Product.chatRooms.museVoiceTraits"
		? ({ high: "Aguda", relaxed: "Relajada" } as Record<string, string>)[key] ?? key
		: key,
	useLocale: () => "en-GB",
}));

import { buildRealtimeModels, MUSE_MODEL } from "./realtime/realtimeCatalog";
import type { GatewaySupportedModel } from "@/lib/fetchers/gateway/getGatewaySupportedModelIds";
import { RealtimeVoiceSelector } from "./RealtimeRoom";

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
});

describe("RealtimeVoiceSelector", () => {
	it("offers Muse with Jade selected and filters all 289 voices by locale", async () => {
		const models = buildRealtimeModels([{
			modelId: MUSE_MODEL, selectorModelId: MUSE_MODEL, providerId: "meta",
			modelName: "Muse Realtime Voice 1.0", capabilities: ["audio.realtime"],
		} as GatewaySupportedModel], (key) => key);
		const muse = models.find((model) => model.id === "meta:" + MUSE_MODEL)!;
		expect(muse.defaultVoice).toBe("jade");
		expect(new Set(muse.voices.map((voice) => voice.id)).size).toBe(289);
		const onSelectVoice = vi.fn();
		act(() => root.render(<RealtimeVoiceSelector voices={muse.voices} selectedVoiceId={muse.defaultVoice}
			onSelectVoice={onSelectVoice} disabled={false} library="muse" />));
		await act(async () => container.querySelector<HTMLButtonElement>("button[aria-label=selectRealtimeVoice]")!.click());
		expect(document.querySelectorAll("button[aria-pressed]")).toHaveLength(289);
		expect(document.querySelector("button[aria-pressed=true]")?.textContent).toContain("Jade");
		const search = document.querySelector<HTMLInputElement>("input[aria-label=searchVoices]")!;
		const setQuery = (query: string) => act(() => {
			Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(search, query);
			search.dispatchEvent(new Event("input", { bubbles: true }));
		});
		setQuery("jade female");
		expect(document.querySelectorAll("button[aria-pressed]")).toHaveLength(1);
		expect(document.querySelector("button[aria-pressed=true]")?.textContent).toContain("Jade");
		setQuery("");
		const language = document.querySelector<HTMLSelectElement>("select[aria-label=allLanguages]")!;
		act(() => {
			language.value = "es-ES";
			language.dispatchEvent(new Event("change", { bubbles: true }));
		});
		const buttons = [...document.querySelectorAll<HTMLButtonElement>("button[aria-pressed]")];
		expect(buttons.some((button) => button.textContent?.includes("Jade"))).toBe(false);
		const sunshine = buttons.find((button) => button.textContent?.includes("Sunshine"))!;
		expect(sunshine.textContent).toContain("Aguda");
		expect(sunshine.textContent).toContain("Relajada");
		act(() => sunshine.click());
		expect(onSelectVoice).toHaveBeenCalledWith("sunshine");
	});

	it("marks only the chosen voice as pressed", () => {
		act(() =>
			root.render(
				<RealtimeVoiceSelector
					voices={[
						{ id: "alloy", label: "Alloy" },
						{ id: "verse", label: "Verse" },
					]}
					selectedVoiceId="verse"
					onSelectVoice={() => undefined}
					disabled={false}
				/>,
			),
		);
		act(() => container.querySelector<HTMLButtonElement>("button[aria-label=selectRealtimeVoice]")!.click());

		const options = [...document.querySelectorAll<HTMLButtonElement>("button[aria-pressed]")];
		expect(options.map((option) => [option.textContent, option.getAttribute("aria-pressed")])).toEqual([
			["Alloy", "false"],
			["Verse", "true"],
		]);
		expect(document.querySelector("button[aria-selected]")).toBeNull();
	});

	it("loads the Google voice library on open, searches it and selects library voices", async () => {
		const library = {
			voices: [
				{ id: "kore", name: "Kore", language: "en-US", gender: "female" },
				{ id: "en-gb-advisor-1", name: "Authoritative Advisor 1", language: "en-GB", gender: "male", style: "High-Trust Advisor" },
				{ id: "ja-jp-tutor-2", name: "Tutor 2", language: "ja-JP", gender: "female", style: "Educational Tutor" },
			],
		};
		const fetchMock = vi.fn(async () => new Response(JSON.stringify(library), { status: 200 }));
		vi.stubGlobal("fetch", fetchMock);
		const onSelectVoice = vi.fn();
		act(() =>
			root.render(
				<RealtimeVoiceSelector
					voices={[{ id: "Kore", label: "Kore" }]}
					selectedVoiceId="Kore"
					onSelectVoice={onSelectVoice}
					disabled={false}
					library="google"
				/>,
			),
		);
		expect(fetchMock).not.toHaveBeenCalled();
		await act(async () => {
			container.querySelector<HTMLButtonElement>("button[aria-label=selectRealtimeVoice]")!.click();
		});
		await act(async () => { await Promise.resolve(); });
		expect(fetchMock).toHaveBeenCalledWith("/realtime/google-live-voices.json");
		const names = () => [...document.querySelectorAll<HTMLButtonElement>("button[aria-pressed]")].map((button) => button.querySelector("span span")?.textContent);
		// The classic Kore is listed once (its library duplicate is dropped).
		expect(names()).toEqual(["Kore", "Authoritative Advisor 1", "Tutor 2"]);
		const language = document.querySelector<HTMLSelectElement>("select[aria-label=allLanguages]")!;
		act(() => {
			language.value = "en-US";
			language.dispatchEvent(new Event("change", { bubbles: true }));
		});
		expect(names()).toEqual(["Kore"]);
		act(() => {
			language.value = "ja-JP";
			language.dispatchEvent(new Event("change", { bubbles: true }));
		});
		act(() => root.render(<RealtimeVoiceSelector voices={[{ id: "alloy", label: "Alloy" }]} selectedVoiceId="alloy" onSelectVoice={onSelectVoice} disabled={false} />));
		expect(names()).toEqual(["Alloy"]);
		act(() => root.render(<RealtimeVoiceSelector voices={[{ id: "Kore", label: "Kore" }]} selectedVoiceId="Kore" onSelectVoice={onSelectVoice} disabled={false} library="google" />));
		act(() => {
			const restoredLanguage = document.querySelector<HTMLSelectElement>("select[aria-label=allLanguages]")!;
			restoredLanguage.value = "__all__";
			restoredLanguage.dispatchEvent(new Event("change", { bubbles: true }));
		});

		const search = document.querySelector<HTMLInputElement>("input[aria-label=searchVoices]")!;
		await act(async () => {
			const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
			setter.call(search, "advisor");
			search.dispatchEvent(new Event("input", { bubbles: true }));
		});
		expect(names()).toEqual(["Authoritative Advisor 1"]);
		act(() => document.querySelectorAll<HTMLButtonElement>("button[aria-pressed]")[0]!.click());
		expect(onSelectVoice).toHaveBeenCalledWith("en-gb-advisor-1");
		vi.unstubAllGlobals();
	});

	it("offers the speaker's own voice for Live Translate", () => {
		const onSelectVoice = vi.fn();
		act(() =>
			root.render(
				<RealtimeVoiceSelector
					voices={[{ id: "Kore", label: "Kore" }]}
					selectedVoiceId=""
					onSelectVoice={onSelectVoice}
					disabled={false}
					allowSpeakerVoice
				/>,
			),
		);
		const trigger = container.querySelector<HTMLButtonElement>("button[aria-label=selectRealtimeVoice]")!;
		expect(trigger.textContent).toContain("speakerVoice");
		act(() => trigger.click());
		const first = document.querySelector<HTMLButtonElement>("button[aria-pressed]")!;
		expect(first.getAttribute("aria-pressed")).toBe("true");
		expect(first.textContent).toContain("speakerVoice");
	});
});
