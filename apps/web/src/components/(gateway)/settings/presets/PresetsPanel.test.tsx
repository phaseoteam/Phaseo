/** @vitest-environment jsdom */
import { act, type ComponentProps } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { publishPresetVersionAction } from "@/features/settings/presets/actions";
import PresetsPanel from "./PresetsPanel";

vi.mock("@/i18n/react", () => ({ useTranslations: () => (key: string) => key }));
vi.mock("@/components/link", () => ({
	default: ({ href, children }: ComponentProps<"a">) => <a href={href}>{children}</a>,
}));
vi.mock("./DeletePresetItem", () => ({ default: () => null }));
vi.mock("@/features/settings/presets/actions", () => ({
	// Leave the request in flight so a successful publish cannot reload the page.
	publishPresetVersionAction: vi.fn(() => new Promise(() => {})),
}));

afterEach(() => {
	vi.restoreAllMocks();
	vi.clearAllMocks();
	vi.unstubAllGlobals();
});

async function publish(method: string, ...answers: (string | null)[]) {
	vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
	const prompt = vi.spyOn(window, "prompt").mockImplementation(() => answers.shift() ?? null);
	const preset = { id: "draft", name: "Draft", slug: "draft", canPublish: true, hasDraftChanges: true, versioning_method: method };
	const container = document.body.appendChild(document.createElement("div"));
	const root = createRoot(container);
	try {
		await act(async () => root.render(<PresetsPanel teamsWithPresets={[{ presets: [preset] }]} />));
		await act(async () => container.querySelector<HTMLButtonElement>("button")!.click());
		const item = Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]'))
			.find(entry => entry.textContent === "strings.Publish new version");
		if (!item) throw new Error("Missing publish action");
		await act(async () => item.click());
		return prompt;
	} finally {
		act(() => root.unmount());
		container.remove();
	}
}

it.each(["sequential", "date", "semver"])("cancels %s publication at the notes prompt", async method => {
	const prompt = await publish(method, null, "1.2.0");
	expect(publishPresetVersionAction).not.toHaveBeenCalled();
	expect(prompt).toHaveBeenCalledOnce();
});

it.each([null, ""])("does not publish without a semantic version (%s)", async label => {
	await publish("semver", "Changes", label);
	expect(publishPresetVersionAction).not.toHaveBeenCalled();
});

it.each([
	["sequential", "", undefined],
	["date", "Changes", undefined],
	["semver", "", "1.2.0"],
	["semver", "Changes", "2.0.0"],
] as const)("publishes %s with confirmed notes %j", async (method, releaseNotes, versionLabel) => {
	await publish(method, releaseNotes, versionLabel ?? null);
	expect(publishPresetVersionAction).toHaveBeenCalledExactlyOnceWith({ data: { id: "draft", releaseNotes, versionLabel } });
});
