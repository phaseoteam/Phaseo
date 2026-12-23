import { describe, expect, it } from "vitest";
import { publicPrivacyEvidence, profileLinks, publicClaims, reportedDatacenters } from "./provider-trust";

const now = Date.parse("2026-12-20");
const record = { name: "ISO 27001", evidence: "provider", kind: "certification", scope: "Enterprise",
	source: "https://example.com/security", checked_at: "2026-12-01", expires_at: null };

describe("public provider evidence", () => {
	it("keeps dated provider disclosures separate and omits invalid reports", () => {
		const report = { countries: ["US", "CA"], source: "https://example.org/regions", scope: "Hosted inference", evidence: "provider" as const, checked_at: "2026-12-01" };
		expect(reportedDatacenters({ ...report, countries: ["US", "CA", "US"], internal: true }, now)).toEqual(report);
		const country_sources = { CA: "https://example.org/canada" };
		expect(reportedDatacenters({ ...report, country_sources }, now)?.country_sources).toEqual(country_sources);
		for (const patch of [
			{ country_sources: { CA: "javascript:void(0)" } }, { country_sources: { FR: report.source } },
			{ country_sources: [] }, { countries: ["global"] }, { countries: ["QQ"] }, { countries: ["US", "QQ"] }, { countries: [] }, { source: "javascript:void(0)" }, { evidence: "directory" }, { evidence: undefined }, { scope: "" },
			{ checked_at: "2026-12-21" }, { checked_at: "2025-12-20" }]) {
			expect(reportedDatacenters({ ...report, ...patch }, now)).toBeNull();
		}
	});
	it("only returns public fields", () => {
		expect(publicClaims([{ ...record, internal: "secret" }], now)).toEqual([record]);
		expect(profileLinks({ link: "javascript:alert(1)", docs_url: "https://secret@example.org" }))
			.toMatchObject({ website: null, documentation: null });
	});
	it.each([{ source: "http://unsafe.test" }, { checked_at: "2025-01-01" }, { expires_at: "2026-12-20" },
		{ checked_at: "2027-01-01" }, { checked_at: "2026-02-30" }, { scope: "" }, { evidence: "unknown" }])
	("withholds invalid or stale claims %j", patch => {
		expect(publicClaims([{ ...record, ...patch }], now)).toEqual([]);
	});
});

it("keeps scoped evidence separate from provider summaries and rejects unsafe or stale claims", () => {
	const item = { scope: "Partner credentials", source: "https://example.org", checked_at: "2026-12-01",
		training: "no_train", verification: "third_party", private_notes: "secret" };
	const claims = publicPrivacyEvidence([item, { ...item, summary: true }, { ...item, source: "javascript:alert(1)" },
		{ ...item, checked_at: "2026-01-01" }, { ...item, checked_at: "2027-01-01" },
		{ ...item, retention: "limited" }, { ...item, verification: "invalid" }], now);
	expect(claims).toHaveLength(1);
	expect(claims[0]).toMatchObject({ summary: false, source: "https://example.org/" });
	expect(claims[0]).not.toHaveProperty("private_notes");
	const summary = { ...item, summary: true, verification: "provider", retention: "limited", days: 7 };
	expect(publicPrivacyEvidence([summary], now)[0]?.days).toBe(7);
	expect(publicPrivacyEvidence([summary, summary], now)).toEqual([]);
});
