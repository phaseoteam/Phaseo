// Skip the per-minute public model announcement check while the catalogue is unchanged.
// Each check pages every model with its lab plus the announcement state (~1.4 MB), which is
// ~2 GB a day of billed Supabase egress at one run a minute. Model edits bump the catalogue
// revision, so a quiet check (nothing pending, no error) stays valid until the revision moves.
// A full check still runs hourly for time-based changes such as the announcement age window.
import { getCache, getSupabaseAdmin } from "@/runtime/env";

export const PUBLIC_ANNOUNCEMENT_GATE_KEY = "gateway:public-model-announcements:quiet:v1";
export const PUBLIC_ANNOUNCEMENT_FULL_CHECK_MS = 60 * 60_000;

type QuietCheck = { revision: string; checkedAt: number };

/** `revision` is the catalogue revision a check would run against; null when it could not be read. */
export type PublicAnnouncementGate = { skip: boolean; revision: string | null };

async function readCatalogueRevision(): Promise<string | null> {
	const { data, error } = await getSupabaseAdmin().rpc("gateway_catalogue_revision");
	if (error || data === null || data === undefined) return null;
	const revision = String(data).trim();
	return /^\d+$/.test(revision) ? revision : null;
}

function parseQuietCheck(raw: string | null): QuietCheck | null {
	if (!raw) return null;
	try {
		const value = JSON.parse(raw) as Partial<QuietCheck>;
		return typeof value.revision === "string" && typeof value.checkedAt === "number"
			? { revision: value.revision, checkedAt: value.checkedAt }
			: null;
	} catch {
		return null;
	}
}

/** Decides whether this tick can skip the check. Any failure runs the check. */
export async function readPublicAnnouncementGate(nowMs = Date.now()): Promise<PublicAnnouncementGate> {
	try {
		const revision = await readCatalogueRevision();
		if (!revision) return { skip: false, revision: null };
		const quiet = parseQuietCheck(await getCache().get(PUBLIC_ANNOUNCEMENT_GATE_KEY, "text"));
		const fresh = quiet !== null && nowMs - quiet.checkedAt >= 0 && nowMs - quiet.checkedAt < PUBLIC_ANNOUNCEMENT_FULL_CHECK_MS;
		if (fresh && quiet.revision === revision) return { skip: true, revision };
		return { skip: false, revision };
	} catch {
		return { skip: false, revision: null };
	}
}

/**
 * Records a quiet check against the revision read before it ran, so a catalogue edit made
 * during the check still triggers the next one. A check with pending work clears the record.
 */
export async function recordPublicAnnouncementCheck(
	revision: string | null,
	quiet: boolean,
	nowMs = Date.now(),
): Promise<void> {
	try {
		const cache = getCache();
		if (quiet && revision) {
			await cache.put(PUBLIC_ANNOUNCEMENT_GATE_KEY, JSON.stringify({ revision, checkedAt: nowMs } satisfies QuietCheck));
		} else if (!quiet) {
			await cache.delete(PUBLIC_ANNOUNCEMENT_GATE_KEY);
		}
	} catch {
		// Losing the record only costs one extra check.
	}
}
