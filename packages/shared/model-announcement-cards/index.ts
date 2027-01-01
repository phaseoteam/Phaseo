const MAX_CARD_BYTES = 512 * 1024;
const PNG_SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];
const PNG_END = [0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130];

// Admin-supplied test embeds may contain arbitrary URLs. Only fetch our
// canonical public, non-redirecting OG endpoints from the Worker.
export function isPhaseoModelCardUrl(value: string): boolean {
	try {
		const url = new URL(value);
		return url.origin === "https://phaseo.app" && !url.username && !url.password
			&& url.pathname.startsWith("/og/models/") && url.pathname.length > "/og/models/".length
			&& !url.hash && (!url.search || url.search === "?v=3");
	} catch { return false; }
}

export function phaseoModelCardUrls(embeds: Array<Record<string, unknown>>): string[] {
	return [...new Set(embeds.flatMap(embed => {
		const image = embed.image;
		const url = image && typeof image === "object" && "url" in image ? image.url : null;
		return typeof url === "string" && isPhaseoModelCardUrl(url) ? [url] : [];
	}))];
}

export async function fetchModelCards(urls: string[]): Promise<Map<string, Blob>> {
	const images = new Map<string, Blob>();
	await Promise.all(urls.map(async (url) => {
		try {
			if (!isPhaseoModelCardUrl(url)) return;
			const response = await fetch(url, { signal: AbortSignal.timeout(8_000), redirect: "manual" });
			if (!response.ok || response.headers.get("content-type")?.split(";")[0] !== "image/png"
				|| Number(response.headers.get("content-length")) > MAX_CARD_BYTES) {
				await response.body?.cancel();
				return;
			}
			if (!response.body) return;
			const reader = response.body.getReader();
			const chunks: BlobPart[] = [];
			let size = 0;
			while (true) {
				const { value, done } = await reader.read();
				if (done) break;
				size += value.byteLength;
				if (size > MAX_CARD_BYTES) {
					await reader.cancel();
					return;
				}
				chunks.push(value.slice());
			}
			if (size < 45) return;
			const blob = new Blob(chunks, { type: "image/png" });
			const signature = new Uint8Array(await blob.slice(0, PNG_SIGNATURE.length).arrayBuffer());
			const end = new Uint8Array(await blob.slice(-PNG_END.length).arrayBuffer());
			// A truncated response can still start with a PNG signature.
			if (PNG_SIGNATURE.every((byte, index) => signature[index] === byte)
				&& PNG_END.every((byte, index) => end[index] === byte)) images.set(url, blob);
		} catch {
			// A later scheduled check (or manual retry) can fetch the card again.
		}
	}));
	return images;
}

// Only attach images referenced by the final embeds. Visibility filtering can
// remove models after their cards have already been fetched.
export function discordBody<T extends { embeds?: Array<Record<string, unknown>> }>(payload: T, images?: ReadonlyMap<string, Blob>): string | FormData {
	if (!images?.size) return JSON.stringify(payload);
	const form = new FormData();
	const attachments: Array<{ id: number; filename: string }> = [];
	const embeds = payload.embeds?.map((embed) => {
		const imageUrl = embed.image && typeof embed.image === "object" && "url" in embed.image ? embed.image.url : null;
		const image = typeof imageUrl === "string" ? images.get(imageUrl) : undefined;
		if (!image) return embed;
		const id = attachments.length;
		const filename = `model-${id}.png`;
		attachments.push({ id, filename });
		form.append(`files[${id}]`, image, filename);
		return { ...embed, image: { url: `attachment://${filename}` } };
	});
	if (!attachments.length) return JSON.stringify(payload);
	form.append("payload_json", JSON.stringify({ ...payload, embeds, attachments }));
	return form;
}

