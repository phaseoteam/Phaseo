import type * as React from "react";
import { afterEach, expect, it, vi } from "vitest";
import { emptyOverview, type WorkspaceOverview } from "../../shared/workspaceOverview";
import { useSettingsOverview } from "./useSettingsOverview";

const { context, update } = vi.hoisted(() => ({ context: vi.fn(), update: vi.fn() }));
let cleanup: ReturnType<React.EffectCallback>;
vi.mock("../app/workspace", () => ({ useOptionalWorkspace: context }));
vi.mock("react", async original => ({
	...await original<typeof React>(),
	useState: () => [emptyOverview(), update],
	useEffect: (effect: React.EffectCallback) => { cleanup = effect(); },
}));

function bridge() {
	const unsubscribe = vi.fn();
	const onOverviewChange = vi.fn<(listener: (next: WorkspaceOverview) => void) => typeof unsubscribe>(() => unsubscribe);
	const overview = vi.fn(async () => emptyOverview());
	vi.stubGlobal("window", { phaseoDesktop: { workspace: { overview, onOverviewChange } } });
	return { overview, onOverviewChange, unsubscribe };
}

afterEach(() => { vi.unstubAllGlobals(); vi.resetAllMocks(); });

it("uses the provider snapshot and publishes command results without adding IPC", () => {
	const api = bridge();
	const shared = { overview: emptyOverview(), setOverview: vi.fn() };
	context.mockReturnValue(shared);
	const state = useSettingsOverview(vi.fn());
	expect(state.overview).toBe(shared.overview);
	const result = emptyOverview();
	state.setOverview(result);
	expect(shared.setOverview.mock.calls[0][0]).toBe(result);
	expect(api.overview).not.toHaveBeenCalled();
	expect(api.onOverviewChange).not.toHaveBeenCalled();
});

it("subscribes once standalone and keeps a push ahead of the initial response", async () => {
	const api = bridge();
	const error = vi.fn();
	useSettingsOverview(error);
	expect(api.overview).toHaveBeenCalledTimes(1);
	expect(api.onOverviewChange).toHaveBeenCalledTimes(1);
	const next = emptyOverview();
	api.onOverviewChange.mock.calls[0][0](next);
	await Promise.resolve();
	expect(update).toHaveBeenCalledTimes(1);
	expect(update.mock.calls[0][0]).toBe(next);
	expect(error).not.toHaveBeenCalled();
	cleanup?.();
	expect(api.unsubscribe).toHaveBeenCalledTimes(1);
});

it("ignores an initial response after a standalone page closes", async () => {
	const api = bridge();
	useSettingsOverview(vi.fn());
	cleanup?.();
	await Promise.resolve();
	expect(update).not.toHaveBeenCalled();
	expect(api.unsubscribe).toHaveBeenCalledTimes(1);
});

it("reports a standalone read failure locally", async () => {
	const api = bridge();
	api.overview.mockRejectedValueOnce(new Error("Offline"));
	const error = vi.fn();
	useSettingsOverview(error);
	await Promise.resolve();
	expect(error).toHaveBeenCalledWith("Error: Offline");
	expect(update).not.toHaveBeenCalled();
});
