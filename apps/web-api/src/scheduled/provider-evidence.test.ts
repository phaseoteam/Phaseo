import { afterEach, expect, it, vi } from "vitest";
import type { Env } from "@/env";
import { reviewProviderEvidence } from "./provider-evidence";

const rows = vi.hoisted(() => vi.fn());
vi.mock("@/data/supabase", () => ({ getDataClient: () => ({ from: () => ({ select: () => ({ or: rows }) }) }) }));
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it("flags expiring or unapproved sources and probes only fixed URLs once", async () => {
	const claim = { evidence: "provider", scope: "Platform", name: "ISO 27001", kind: "certification",
		source: "https://fireworks.ai/security", checked_at: "2026-12-01" };
	rows.mockResolvedValue({ data: [
		{ provider_slug: "one", claims: [claim, claim, { ...claim, source: "https://modal.com/docs/guide/security" }] },
		{ provider_slug: "two", claims: [{ ...claim, source: "https://unknown.example/" }] },
		{ provider_slug: "three", claims: [{ ...claim, expires_at: "2026-12-30" }] },
	] });
	const fetcher = vi.fn(async () => new Response(null));
	vi.stubGlobal("fetch", fetcher);
	vi.spyOn(console, "warn").mockImplementation(() => {});
	expect(await reviewProviderEvidence({} as Env, Date.parse("2026-12-20"))).toBe(2);
	expect(fetcher).toHaveBeenCalledTimes(2);
	expect(fetcher).toHaveBeenCalledWith("https://modal.com/docs/guide/security", expect.objectContaining({ method: "HEAD", redirect: "manual" }));
	expect(fetcher).toHaveBeenCalledWith(claim.source, expect.objectContaining({ method: "HEAD", redirect: "manual" }));
});

it("flags a future review date even when it falls inside the lookahead", async () => {
	rows.mockResolvedValue({ data: [{ provider_slug: "future", claims: [{
		name: "ISO 27001", kind: "certification", evidence: "provider", scope: "Platform",
		source: "https://fireworks.ai/security", checked_at: "2026-12-22",
	}] }] });
	const fetcher = vi.fn();
	vi.stubGlobal("fetch", fetcher);
	const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
	expect(await reviewProviderEvidence({} as Env, Date.parse("2026-12-21"))).toBe(1);
	expect(warn).toHaveBeenCalledWith("provider_evidence_review_due", ["future"]);
	expect(fetcher).not.toHaveBeenCalled();
});

it("reviews expiring country reports without requiring certification claims", async () => {
	const centers = { countries: ["US"], source: "https://example.org/regions", scope: "Hosted inference", evidence: "provider" as const, checked_at: "2026-12-01" };
	rows.mockResolvedValue({ data: [
		{ provider_slug: "fresh", centers },
		{ provider_slug: "due", centers: { ...centers, checked_at: "2026-07-15" } },
	] });
	const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
	expect(await reviewProviderEvidence({} as Env, Date.parse("2026-12-22"))).toBe(1);
	expect(warn).toHaveBeenCalledWith("provider_evidence_review_due", ["due"]);
});

it("checks bare origins and flags expiring policy evidence without fetching external reports", async () => {
	const claim = { name: "SOC 2", kind: "attestation", evidence: "provider", scope: "API",
		source: "https://smallest.ai", checked_at: "2026-12-01" };
	rows.mockResolvedValue({ data: [
		{ provider_slug: "smallest", claims: [claim] },
		{ provider_slug: "partner", privacy: [{ verification: "third_party", scope: "Partner only",
			retention: "zero", source: "https://example.org/report", checked_at: "2026-07-01" }] },
	] });
	const fetcher = vi.fn(async () => new Response(null));
	vi.stubGlobal("fetch", fetcher);
	vi.spyOn(console, "warn").mockImplementation(() => {});
	expect(await reviewProviderEvidence({} as Env, Date.parse("2026-12-20"))).toBe(1);
	expect(fetcher).toHaveBeenCalledTimes(1);
	expect(fetcher).toHaveBeenCalledWith("https://smallest.ai/", expect.objectContaining({ method: "HEAD" }));
});
