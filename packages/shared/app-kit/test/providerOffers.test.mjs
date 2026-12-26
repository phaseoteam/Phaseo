import assert from "node:assert/strict";
import test from "node:test";
import { inferProviderFamilyIdFromSiblings } from "../src/providerOffers.ts";

test("only known base providers group regional and priority offers", () => {
	const knownProviderIds = new Set(["lab", " other ", "lab-us"]);
	const family = (providerId) => inferProviderFamilyIdFromSiblings({ providerId, knownProviderIds });
	for (const suffix of ["-lightning", "-turbo", "-fast", "-eu", "-us"]) {
		assert.equal(family(` lab${suffix} `), "lab");
	}
	assert.equal(family("other-eu"), "other");
	assert.equal(family("lab-us-fast"), "lab-us");
	assert.equal(family("missing-us"), null);
	assert.equal(family("lab"), null);
	assert.equal(family("lab-preview"), null);
	assert.equal(family("-fast"), null);
});

test("provider grouping accepts arrays and map key iterators", () => {
	const providerId = "example-fast";
	const ids = ["unrelated", " example "];
	assert.equal(inferProviderFamilyIdFromSiblings({ providerId, knownProviderIds: ids }), "example");
	const providers = new Map(ids.map((id) => [id, {}]));
	assert.equal(inferProviderFamilyIdFromSiblings({ providerId, knownProviderIds: providers.keys() }), "example");
});
