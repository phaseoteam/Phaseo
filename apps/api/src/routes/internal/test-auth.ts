import type { Env } from "@/runtime/types";

function timingSafeEqual(a: string, b: string): boolean {
	const length = Math.max(a.length, b.length);
	let difference = a.length === b.length ? 0 : 1;
	for (let index = 0; index < length; index += 1) {
		difference |= (a.charCodeAt(index) || 0) ^ (b.charCodeAt(index) || 0);
	}
	return difference === 0;
}

/** Bearer GATEWAY_INTERNAL_TEST_TOKEN (at least 32 characters), compared in constant time. */
export function authorized(c: { env: Env["Bindings"]; req: { header: (name: string) => string | undefined } }): boolean {
	const expected = String(c.env.GATEWAY_INTERNAL_TEST_TOKEN ?? "").trim();
	const provided = c.req.header("authorization")?.replace(/^Bearer\s+/i, "").trim() ?? "";
	return expected.length >= 32 && timingSafeEqual(provided, expected);
}
