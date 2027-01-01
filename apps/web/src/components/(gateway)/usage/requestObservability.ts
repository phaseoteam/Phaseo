// Reads web search, web fetch, plugin and guardrail details out of a logged request for the request dialog.


export function extractGuardrailEnforcement(value: Record<string, unknown> | null): {
	source: string | null;
	action: string | null;
	guardrailIds: string[];
	detectionCount: number | null;
	redactionCount: number | null;
	detectors: Array<{
		detectorId: string | null;
		category: string | null;
		variant: string | null;
	}>;
} | null {
	const payload =
		value?.guardrail_enforcement &&
		typeof value.guardrail_enforcement === "object" &&
		!Array.isArray(value.guardrail_enforcement)
			? (value.guardrail_enforcement as Record<string, unknown>)
			: null;
	if (!payload) return null;

	const normalizeStringList = (input: unknown): string[] =>
		Array.isArray(input)
			? input
					.map((entry) => (typeof entry === "string" ? entry.trim() : ""))
					.filter(Boolean)
			: [];
	const normalizeCount = (input: unknown): number | null => {
		if (typeof input === "number" && Number.isFinite(input)) return input;
		if (typeof input === "string" && input.trim()) {
			const parsed = Number(input);
			return Number.isFinite(parsed) ? parsed : null;
		}
		return null;
	};

	return {
		source: typeof payload.source === "string" ? payload.source : null,
		action:
			typeof payload.action === "string"
				? payload.action
				: Array.isArray(payload.actions) && typeof payload.actions[0] === "string"
					? String(payload.actions[0])
					: null,
		guardrailIds: normalizeStringList(
			payload.guardrail_ids ?? payload.guardrailIds,
		),
		detectionCount: normalizeCount(
			payload.detection_count ?? payload.detectionCount,
		),
		redactionCount: normalizeCount(
			payload.redaction_count ?? payload.redactionCount,
		),
		detectors: Array.isArray(payload.detectors)
			? payload.detectors.map((entry) => {
					const record =
						entry && typeof entry === "object" && !Array.isArray(entry)
							? (entry as Record<string, unknown>)
							: {};
					return {
						detectorId:
							typeof record.detector_id === "string"
								? record.detector_id
								: typeof record.detectorId === "string"
									? record.detectorId
									: null,
						category:
							typeof record.category === "string" ? record.category : null,
						variant:
							typeof record.variant === "string" ? record.variant : null,
					};
			  })
			: [],
	};
}

export function extractPluginExecutions(
	value: Record<string, unknown> | null,
): Array<{
	id: string;
	stage: string | null;
	status: string | null;
	changed: boolean;
	attempted: boolean | null;
	healed: boolean | null;
	mode: string | null;
	failureReason: string | null;
	reason: string | null;
	errorMessage: string | null;
	transformsApplied: string[];
	validationErrors: string[];
}> {
	const input = value?.plugin_executions;
	if (!Array.isArray(input)) return [];

	return input
		.map((entry) => {
			const record =
				entry && typeof entry === "object" && !Array.isArray(entry)
					? (entry as Record<string, unknown>)
					: null;
			if (!record || typeof record.id !== "string" || !record.id.trim()) {
				return null;
			}

			const metadata =
				record.metadata &&
				typeof record.metadata === "object" &&
				!Array.isArray(record.metadata)
					? (record.metadata as Record<string, unknown>)
					: null;

			return {
				id: record.id.trim(),
				stage: typeof record.stage === "string" ? record.stage : null,
				status: typeof record.status === "string" ? record.status : null,
				changed: record.changed === true,
				attempted:
					typeof metadata?.attempted === "boolean"
						? metadata.attempted
						: null,
				healed:
					typeof metadata?.healed === "boolean" ? metadata.healed : null,
				mode: typeof metadata?.mode === "string" ? metadata.mode : null,
				failureReason:
					typeof metadata?.failure_reason === "string"
						? metadata.failure_reason
						: null,
				reason:
					typeof metadata?.reason === "string" ? metadata.reason : null,
				errorMessage:
					typeof metadata?.error === "string" ? metadata.error : null,
				transformsApplied: Array.isArray(metadata?.transforms_applied)
					? metadata.transforms_applied
							.map((item) => (typeof item === "string" ? item.trim() : ""))
							.filter(Boolean)
					: [],
				validationErrors: Array.isArray(metadata?.validation_errors)
					? metadata.validation_errors
							.map((item) => (typeof item === "string" ? item.trim() : ""))
							.filter(Boolean)
					: [],
			};
		})
		.filter(
			(
				entry,
			): entry is {
				id: string;
				stage: string | null;
				status: string | null;
				changed: boolean;
				attempted: boolean | null;
				healed: boolean | null;
				mode: string | null;
				failureReason: string | null;
				reason: string | null;
				errorMessage: string | null;
				transformsApplied: string[];
				validationErrors: string[];
			} => entry !== null,
		);
}

export function extractSearchObservability(
	value: Record<string, unknown> | null,
): {
	usedNativeWebSearch: boolean;
	usedManagedWebSearch: boolean;
	resultCount: number;
	citationCount: number;
	nativeSearches: Array<{
		type: string | null;
		query: string | null;
		status: string | null;
	}>;
	results: Array<{
		type: string | null;
		title: string | null;
		url: string | null;
		snippet: string | null;
	}>;
	citations: Array<{
		type: string | null;
		title: string | null;
		url: string | null;
		text: string | null;
	}>;
	managedSearches: Array<{
		provider: string | null;
		query: string | null;
		requestId: string | null;
		searchType: string | null;
		resultCount: number;
	}>;
} | null {
	const payload =
		value?.search_observability &&
		typeof value.search_observability === "object" &&
		!Array.isArray(value.search_observability)
			? (value.search_observability as Record<string, unknown>)
			: null;
	if (!payload) return null;

	const normalizeCount = (input: unknown): number =>
		typeof input === "number" && Number.isFinite(input)
			? input
			: typeof input === "string" && input.trim()
				? Number(input) || 0
				: 0;
	const normalizeString = (input: unknown): string | null =>
		typeof input === "string" && input.trim().length > 0 ? input.trim() : null;

	const results = Array.isArray(payload.results)
		? payload.results
				.map((entry) => {
					const record =
						entry && typeof entry === "object" && !Array.isArray(entry)
							? (entry as Record<string, unknown>)
							: null;
					if (!record) return null;
					return {
						type: normalizeString(record.type),
						title: normalizeString(record.title),
						url: normalizeString(record.url),
						snippet: normalizeString(record.snippet),
					};
				})
				.filter(
					(
						entry,
					): entry is {
						type: string | null;
						title: string | null;
						url: string | null;
						snippet: string | null;
					} => entry !== null,
				)
		: [];
	const citations = Array.isArray(payload.citations)
		? payload.citations
				.map((entry) => {
					const record =
						entry && typeof entry === "object" && !Array.isArray(entry)
							? (entry as Record<string, unknown>)
							: null;
					if (!record) return null;
					return {
						type: normalizeString(record.type),
						title: normalizeString(record.title),
						url: normalizeString(record.url),
						text: normalizeString(record.text),
					};
				})
				.filter(
					(
						entry,
					): entry is {
						type: string | null;
						title: string | null;
						url: string | null;
						text: string | null;
					} => entry !== null,
				)
		: [];
	const nativeSearches = Array.isArray(payload.nativeSearches)
		? payload.nativeSearches
				.map((entry) => {
					const record =
						entry && typeof entry === "object" && !Array.isArray(entry)
							? (entry as Record<string, unknown>)
							: null;
					if (!record) return null;
					return {
						type: normalizeString(record.type),
						query: normalizeString(record.query),
						status: normalizeString(record.status),
					};
				})
				.filter(
					(
						entry,
					): entry is {
						type: string | null;
						query: string | null;
						status: string | null;
					} => entry !== null,
				)
		: [];
	const managedSearches = Array.isArray(payload.managedSearches)
		? payload.managedSearches
				.map((entry) => {
					const record =
						entry && typeof entry === "object" && !Array.isArray(entry)
							? (entry as Record<string, unknown>)
							: null;
					if (!record) return null;
					return {
						provider: normalizeString(record.provider),
						query: normalizeString(record.query),
						requestId: normalizeString(record.requestId),
						searchType: normalizeString(record.searchType),
						resultCount: normalizeCount(record.resultCount),
					};
				})
				.filter(
					(
						entry,
					): entry is {
						provider: string | null;
						query: string | null;
						requestId: string | null;
						searchType: string | null;
						resultCount: number;
					} => entry !== null,
				)
		: [];

	return {
		usedNativeWebSearch: payload.usedNativeWebSearch === true,
		usedManagedWebSearch: payload.usedManagedWebSearch === true,
		resultCount: normalizeCount(payload.resultCount),
		citationCount: normalizeCount(payload.citationCount),
		nativeSearches,
		results,
		citations,
		managedSearches,
	};
}

export function extractWebFetchObservability(
	value: Record<string, unknown> | null,
): {
	requestCount: number;
	fetches: Array<{
		provider: string | null;
		url: string | null;
		finalUrl: string | null;
		title: string | null;
		status: number | null;
		contentType: string | null;
		returnedChars: number;
		truncated: boolean;
	}>;
} | null {
	const payload =
		value?.web_fetch_observability &&
		typeof value.web_fetch_observability === "object" &&
		!Array.isArray(value.web_fetch_observability)
			? (value.web_fetch_observability as Record<string, unknown>)
			: null;
	if (!payload) return null;

	const normalizeCount = (input: unknown): number =>
		typeof input === "number" && Number.isFinite(input)
			? input
			: typeof input === "string" && input.trim()
				? Number(input) || 0
				: 0;
	const normalizeString = (input: unknown): string | null =>
		typeof input === "string" && input.trim().length > 0 ? input.trim() : null;
	const normalizeMaybeNumber = (input: unknown): number | null => {
		if (typeof input === "number" && Number.isFinite(input)) return input;
		if (typeof input === "string" && input.trim()) {
			const value = Number(input);
			if (Number.isFinite(value)) return value;
		}
		return null;
	};

	const fetches = Array.isArray(payload.fetches)
		? payload.fetches
				.map((entry) => {
					const record =
						entry && typeof entry === "object" && !Array.isArray(entry)
							? (entry as Record<string, unknown>)
							: null;
					if (!record) return null;
					return {
						provider: normalizeString(record.provider),
						url: normalizeString(record.url),
						finalUrl: normalizeString(record.finalUrl ?? record.final_url),
						title: normalizeString(record.title),
						status: normalizeMaybeNumber(record.status),
						contentType: normalizeString(record.contentType ?? record.content_type),
						returnedChars: normalizeCount(record.returnedChars ?? record.returned_chars),
						truncated: record.truncated === true,
					};
				})
				.filter(
					(
						entry,
					): entry is {
						provider: string | null;
						url: string | null;
						finalUrl: string | null;
						title: string | null;
						status: number | null;
						contentType: string | null;
						returnedChars: number;
						truncated: boolean;
					} => entry !== null,
				)
		: [];

	if (fetches.length === 0) return null;

	return {
		requestCount: normalizeCount(payload.requestCount),
		fetches,
	};
}
