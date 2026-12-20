import { describe, expect, it } from "vitest";
import { profileLinks, publicClaims } from "./provider-trust";

const now = Date.parse("2026-12-20");
const record = { name: "ISO 27001", evidence: "provider", kind: "certification", scope: "Enterprise",
	source: "https://example.com/security", checked_at: "2026-12-01", expires_at: null };

describe("public provider evidence", () => {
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
