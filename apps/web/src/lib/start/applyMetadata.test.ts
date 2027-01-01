// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { applyMetadataToHead } from "./applyMetadata";
import type { SerializableMetadata } from "./metadata";

const modelMetadata = (indexable: boolean): SerializableMetadata => ({
	title: "GPT-6.3 Astra API Pricing - Compare 7 Providers",
	description: "Compare GPT-6.3 Astra pricing, providers and benchmarks on Phaseo.",
	metadataBase: "https://phaseo.app",
	robots: { index: indexable, follow: true },
	alternates: { canonical: "https://phaseo.app/models/openai/gpt-6.3-astra" },
	openGraph: {
		title: "GPT-6.3 Astra API Pricing - Compare 7 Providers",
		description: "Compare GPT-6.3 Astra pricing, providers and benchmarks on Phaseo.",
		url: "https://phaseo.app/models/openai/gpt-6.3-astra",
		siteName: "Phaseo",
		type: "website",
	},
});

function seedRootHead(robots = "noindex, follow") {
	document.head.innerHTML = `
		<title>Phaseo: The Open Gateway for Affordable AI</title>
		<meta name="description" content="Generic Phaseo description."/>
		<meta name="robots" content="${robots}"/>
		<meta property="og:title" content="Phaseo: The Open Gateway for Affordable AI"/>
	`;
}

function robots() {
	return Array.from(document.head.querySelectorAll('meta[name="robots"]')).map((el) => el.getAttribute("content"));
}

function canonical() {
	return document.head.querySelector('link[rel="canonical"]')?.getAttribute("href") ?? null;
}

describe("applyMetadataToHead", () => {
	it("replaces a layout noindex with the model page's indexable metadata", () => {
		seedRootHead();
		const revert = applyMetadataToHead(modelMetadata(true), document);

		expect(document.title).toBe("GPT-6.3 Astra API Pricing - Compare 7 Providers | Phaseo");
		expect(document.head.querySelector('meta[name="description"]')?.getAttribute("content")).toBe(
			"Compare GPT-6.3 Astra pricing, providers and benchmarks on Phaseo.",
		);
		expect(robots()).toEqual(["index, follow"]);
		expect(canonical()).toBe("https://phaseo.app/models/openai/gpt-6.3-astra");
		expect(document.head.querySelector('meta[property="og:title"]')?.getAttribute("content")).toBe(
			"GPT-6.3 Astra API Pricing - Compare 7 Providers",
		);

		revert();
		expect(document.title).toBe("Phaseo: The Open Gateway for Affordable AI");
		expect(document.head.querySelector('meta[name="description"]')?.getAttribute("content")).toBe("Generic Phaseo description.");
		expect(robots()).toEqual(["noindex, follow"]);
		expect(canonical()).toBeNull();
	});

	it("adds and removes robots metadata when the page has no robots tag", () => {
		seedRootHead("");
		document.head.querySelector('meta[name="robots"]')?.remove();

		const revert = applyMetadataToHead(modelMetadata(false), document);
		expect(robots()).toEqual(["noindex, follow"]);
		revert();
		expect(robots()).toEqual([]);

		const revertIndexable = applyMetadataToHead(modelMetadata(true), document);
		expect(robots()).toEqual(["index, follow"]);
		revertIndexable();
		expect(robots()).toEqual([]);
	});

	it("does not revert values that a newer render already replaced", () => {
		seedRootHead();
		const revert = applyMetadataToHead(modelMetadata(true), document);
		document.title = "A newer page";
		revert();
		expect(document.title).toBe("A newer page");
	});
});
