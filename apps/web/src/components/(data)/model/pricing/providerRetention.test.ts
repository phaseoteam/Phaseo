import { describe, expect, it } from "vitest";
import { resolveRetention } from "@/components/(data)/model/pricing/providerRetention";

describe("resolveRetention", () => {
	it("reads the provider's stated retention days", () => {
		expect(resolveRetention({ days: 0, status: "stated" }, [])).toEqual({ kind: "none" });
		expect(resolveRetention({ days: 30, status: "stated" }, [])).toEqual({ kind: "days", days: 30 });
		expect(resolveRetention({ days: 1 }, [])).toEqual({ kind: "days", days: 1 });
	});

	it("falls back to the provider's retention status when days are unknown", () => {
		expect(resolveRetention({ days: null, status: "not_stated" }, [])).toEqual({ kind: "notStated" });
		expect(resolveRetention({ days: null, status: "conditional" }, [])).toEqual({ kind: "conditional" });
		expect(resolveRetention({ days: null, status: "none" }, [])).toEqual({ kind: "none" });
		expect(resolveRetention({ days: null }, [])).toEqual({ kind: "unknown" });
		expect(resolveRetention({}, [null])).toEqual({ kind: "unknown" });
	});

	it("prefers a scoped route or tier policy over the provider default", () => {
		expect(resolveRetention({ days: 30 }, [{ retentionDays: 7 }, { retentionDays: 7 }])).toEqual({ kind: "days", days: 7 });
		expect(resolveRetention({ days: 30 }, [{ retentionMode: "none" }])).toEqual({ kind: "none" });
		expect(resolveRetention({ days: 30 }, [{ retentionDays: 7 }], { retentionDays: 0 })).toEqual({ kind: "none" });
		expect(resolveRetention({ days: 30 }, [null], { retentionMode: "unknown" })).toEqual({ kind: "days", days: 30 });
	});

	it("leaves retention unknown when routes in scope disagree", () => {
		expect(resolveRetention({ days: 30 }, [{ retentionDays: 7 }, null])).toEqual({ kind: "unknown" });
		expect(resolveRetention({ days: 30 }, [{ retentionDays: 30 }, null])).toEqual({ kind: "days", days: 30 });
	});

	it("honours until-deleted retention over provider and day defaults", () => {
		expect(resolveRetention({ days: 0 }, [null], { retentionMode: "until_deleted" })).toEqual({ kind: "untilDeleted" });
		expect(resolveRetention({ days: 0 }, [{ retentionMode: "until_deleted", retentionDays: 30 }])).toEqual({ kind: "untilDeleted" });
		expect(resolveRetention({ days: 0 }, [{ retentionMode: "until_deleted" }, null])).toEqual({ kind: "unknown" });
	});

	it("does not give a route rated differently from its provider the provider's retention", () => {
		expect(resolveRetention({ days: 0, tier: "private" }, [{ tier: "logs" }])).toEqual({ kind: "unknown" });
		expect(resolveRetention({ days: 0, tier: "private" }, [{ tier: "private" }])).toEqual({ kind: "none" });
		expect(resolveRetention({ days: 0, tier: "private" }, [{ tier: "logs", retentionDays: 30 }])).toEqual({ kind: "days", days: 30 });
	});
});
