import { describe, expect, it } from "vitest";
import { formatAutoRoutingPrice } from "./autoRoutingPrice";

describe("formatAutoRoutingPrice", () => {
	it("shows dollars the US way with up to two decimals", () => {
		expect(formatAutoRoutingPrice(0.3)).toBe("$0.3");
		expect(formatAutoRoutingPrice(1.5)).toBe("$1.5");
		expect(formatAutoRoutingPrice(15)).toBe("$15");
		expect(formatAutoRoutingPrice(1234.5)).toBe("$1,234.5");
		expect(formatAutoRoutingPrice(0.125)).toBe("$0.13");
		expect(formatAutoRoutingPrice(0.035)).toBe("$0.035");
		expect(formatAutoRoutingPrice(0)).toBe("$0");
	});

	it("shows a dash when there is no price", () => {
		expect(formatAutoRoutingPrice(null)).toBe("—");
	});
});
