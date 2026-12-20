import { afterEach, expect, it, vi } from "vitest";
import type { Env } from "@/env";
import { reviewProviderEvidence } from "./provider-evidence";

const rows = vi.hoisted(() => vi.fn());
vi.mock("@/data/supabase", () => ({ getDataClient: () => ({ from: () => ({ select: () => ({ not: rows }) }) }) }));
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it("flags expiring or unapproved sources and probes only fixed URLs once", async () => {
	const claim = { evidence: "provider", scope: "Platform", name: "ISO 27001", kind: "certification",
		source: "https://fireworks.ai/security", checked_at: "2026-12-01" };
	rows.mockResolvedValue({ data: [
		{ provider_slug: "one", claims: [claim, claim] },
		{ provider_slug: "two", claims: [{ ...claim, source: "https://unknown.example/" }] },
		{ provider_slug: "three", claims: [{ ...claim, expires_at: "2026-12-30" }] },
	] });
	const fetcher = vi.fn(async () => new Response(null));
	vi.stubGlobal("fetch", fetcher);
	vi.spyOn(console, "warn").mockImplementation(() => {});
	expect(await reviewProviderEvidence({} as Env, Date.parse("2026-12-20"))).toBe(2);
	expect(fetcher).toHaveBeenCalledTimes(1);
	expect(fetcher).toHaveBeenCalledWith(claim.source, expect.objectContaining({ method: "HEAD", redirect: "manual" }));
});
