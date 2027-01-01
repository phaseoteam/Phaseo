import type { SerializableMetadata } from "@/lib/start/metadata";
import type { MetadataLoaderData } from "@/lib/start/streamedMetadata";

/**
 * Chat room pages render meaningful public previews from the first HTML, so
 * their room-specific title and description are awaited for every client
 * instead of streamed after the shell. This keeps crawlers and no-JS readers
 * on the same metadata without changing the global streaming policy.
 */
export async function chatMetadataLoaderData(
	promise: Promise<SerializableMetadata | null>,
): Promise<MetadataLoaderData> {
	return { metadata: await promise.catch(() => null) };
}
