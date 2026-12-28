import { getBatchFileMeta } from "@core/batch-jobs";
import type { ExecutorResult } from "@executors/types";

// Managed Moonshot credentials are shared across workspaces. Validate the
// actual wire references, including provider blocks, before sending them.
export async function checkMoonshotMedia(
	payload: Record<string, any>,
	workspaceId: string,
): Promise<ExecutorResult | null> {
	const refs = new Map<string, string>();
	for (const message of payload.messages ?? []) {
		if (!Array.isArray(message.content)) continue;
		for (const part of message.content) {
			if (part?.type !== "image_url" && part?.type !== "video_url") continue;
			const media = part[part.type];
			const url = typeof media === "string" ? media : media?.url;
			if (typeof url !== "string" || !/^ms:/i.test(url.trim())) continue;
			const id = url.slice(5);
			const purpose = part.type === "image_url" ? "image" : "video";
			if (!url.startsWith("ms://") || !/^[a-zA-Z0-9_-]+$/.test(id) ||
				(refs.has(id) && refs.get(id) !== purpose)) return unavailable(404);
			refs.set(id, purpose);
		}
	}
	for (const [id, purpose] of refs) {
		try {
			const file = await getBatchFileMeta(workspaceId, id);
			if (file?.provider !== "moonshotai" || file.keySource !== "gateway" ||
				file.purpose !== purpose || file.status === "deleted") return unavailable(404);
		} catch {
			return unavailable(503);
		}
	}
	return null;
}

function unavailable(status: 404 | 503): ExecutorResult {
	const error = status === 404
		? { type: "file_not_found_or_not_owned", message: "The media file is unavailable in this workspace." }
		: { type: "file_ownership_unavailable", message: "Could not verify media file ownership." };
	return {
		kind: "completed", ir: undefined, keySource: "gateway",
		upstream: Response.json({ error }, { status }),
		bill: { cost_cents: 0, currency: "USD" },
	};
}
