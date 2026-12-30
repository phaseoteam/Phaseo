import { expect, it, vi } from "vitest";
import { resolveProviderExecutor } from "../index";

const loaded = vi.hoisted(() => vi.fn());
vi.mock("../openai/text-generate", () => {
	loaded();
	return { executor: async (args: unknown) => args };
});

it("initializes a provider only on execution and reuses it", async () => {
	const execute = resolveProviderExecutor("openai", "text.generate");
	expect(loaded).not.toHaveBeenCalled();
	const args = { fixture: true } as never;
	expect(await execute!(args)).toBe(args);
	expect(await execute!(args)).toBe(args);
	expect(loaded).toHaveBeenCalledTimes(1);
});
