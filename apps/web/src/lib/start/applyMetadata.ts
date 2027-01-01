// Applies a page's resolved metadata to the live document head after streamed
// metadata arrives. Mirrors TanStack Router's head output (last value per
// name/property wins) and returns a cleanup that only reverts what it changed,
// so navigation cannot leave a previous page's robots or canonical behind.
import { metadataToHead } from "./metadataToHead";

type HeadMeta = { title?: string; name?: string; property?: string; content?: string; charSet?: string };
type HeadLink = { rel: string; href: string; hrefLang?: string; type?: string; sizes?: string; media?: string };

type Revert = () => void;

function metaKey(entry: HeadMeta): string | null {
	if (entry.name) return `name:${entry.name}`;
	if (entry.property) return `property:${entry.property}`;
	return null;
}

function linkKey(entry: HeadLink): string {
	return [entry.rel, entry.hrefLang ?? "", entry.type ?? ""].join(":");
}

function matchingMeta(doc: Document, entry: HeadMeta): HTMLMetaElement[] {
	return Array.from(doc.head.querySelectorAll("meta")).filter((el) => {
		if (entry.name) return el.getAttribute("name") === entry.name;
		if (entry.property) return el.getAttribute("property") === entry.property;
		return false;
	});
}

function matchingLink(doc: Document, entry: HeadLink): HTMLLinkElement[] {
	return Array.from(doc.head.querySelectorAll("link")).filter((el) =>
		el.getAttribute("rel") === entry.rel &&
		(el.getAttribute("hreflang") ?? "") === (entry.hrefLang ?? "") &&
		(el.getAttribute("type") ?? "") === (entry.type ?? ""),
	);
}

function setAttributeWithRevert(el: Element, name: string, value: string, reverts: Revert[]) {
	const previous = el.getAttribute(name);
	if (previous === value) return;
	el.setAttribute(name, value);
	reverts.push(() => {
		if (el.getAttribute(name) !== value) return;
		if (previous === null) el.removeAttribute(name);
		else el.setAttribute(name, previous);
	});
}

/**
 * Applies metadata to `doc` and returns a function that undoes it. Only values
 * still equal to what this call wrote are reverted, so a newer render's tags
 * are never overwritten by an old cleanup.
 */
export function applyMetadataToHead(metadata: Parameters<typeof metadataToHead>[0], doc: Document): Revert {
	const head = metadataToHead(metadata);
	const reverts: Revert[] = [];

	let title: string | undefined;
	const metaByKey = new Map<string, HeadMeta>();
	for (const entry of head.meta) {
		if (entry.title) {
			title = entry.title;
			continue;
		}
		const key = metaKey(entry);
		if (key && entry.content !== undefined) metaByKey.set(key, entry);
	}

	if (title !== undefined && doc.title !== title) {
		const previous = doc.title;
		doc.title = title;
		reverts.push(() => {
			if (doc.title === title) doc.title = previous;
		});
	}

	for (const entry of metaByKey.values()) {
		const existing = matchingMeta(doc, entry);
		if (existing.length > 0) {
			for (const el of existing) setAttributeWithRevert(el, "content", entry.content!, reverts);
			continue;
		}
		const el = doc.createElement("meta");
		if (entry.name) el.setAttribute("name", entry.name);
		if (entry.property) el.setAttribute("property", entry.property);
		el.setAttribute("content", entry.content!);
		el.setAttribute("data-phaseo-streamed-metadata", "");
		doc.head.appendChild(el);
		reverts.push(() => {
			if (el.getAttribute("content") === entry.content) el.remove();
		});
	}

	const linksByKey = new Map<string, HeadLink>();
	for (const entry of head.links) linksByKey.set(linkKey(entry), entry);
	for (const entry of linksByKey.values()) {
		const existing = matchingLink(doc, entry);
		if (existing.length > 0) {
			for (const el of existing) setAttributeWithRevert(el, "href", entry.href, reverts);
			continue;
		}
		const el = doc.createElement("link");
		el.setAttribute("rel", entry.rel);
		el.setAttribute("href", entry.href);
		if (entry.hrefLang) el.setAttribute("hreflang", entry.hrefLang);
		if (entry.type) el.setAttribute("type", entry.type);
		if (entry.sizes) el.setAttribute("sizes", entry.sizes);
		if (entry.media) el.setAttribute("media", entry.media);
		el.setAttribute("data-phaseo-streamed-metadata", "");
		doc.head.appendChild(el);
		reverts.push(() => {
			if (el.getAttribute("href") === entry.href) el.remove();
		});
	}

	return () => {
		for (let i = reverts.length - 1; i >= 0; i--) reverts[i]();
	};
}
