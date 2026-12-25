import { createRequire } from "node:module";
import { expect, test, vi } from "vitest";
import { z } from "zod";
import { z as legacy } from "zod/v3";

const require = createRequire(import.meta.url);

// Mintlify and Sandbox use the legacy entry point. Both module formats must
// reject oversized collections before any per-element work starts.
for (const [name, api] of [
	["ESM", legacy],
	["CommonJS", require("zod/v3") as typeof legacy],
] as const) {
	test(`legacy Zod (${name}) checks bounds before parsing elements`, async () => {
		const visit = vi.fn((value: string) => value.toUpperCase());
		const item = api.string().transform(visit);
		for (const schema of [api.array(item).max(1), api.array(item).length(1)]) {
			expect(schema.safeParse(["a", "b"]).success).toBe(false);
			expect((await schema.safeParseAsync(["a", "b"])).success).toBe(false);
		}
		const set = api.set(item).max(1);
		expect(set.safeParse(new Set(["a", "b"])).success).toBe(false);
		expect((await set.safeParseAsync(new Set(["a", "b"]))).success).toBe(false);
		expect(visit).not.toHaveBeenCalled();
		expect(api.array(item).max(1).parse(["a"])).toEqual(["A"]);
		expect(await set.parseAsync(new Set(["b"]))).toEqual(new Set(["B"]));
	});
}

test("the default Zod entry point enforces bounds before parsing elements", () => {
	const visit = vi.fn((value: string) => value);
	const schema = z.array(z.string().transform(visit)).max(1);
	expect(schema.safeParse(["a", "b"]).success).toBe(false);
	expect(visit).not.toHaveBeenCalled();
});
