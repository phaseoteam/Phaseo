export type FilterDimension =
	| "statuses"
	| "endpoints"
	| "inputModalities"
	| "outputModalities"
	| "features"
	| "tiers"
	| "contextMin"
	| "supportedParameters"
	| "providers"
	| "regions"
	| "creators"
	| "licenses"
	| "weights"
	| "years";

/** Inactive facets all count the same matches, in catalogue order. */
export function modelFacetSources<T>(
	models: readonly T[],
	matches: (model: T, options?: { exclude: FilterDimension }) => boolean,
	active: Record<Exclude<FilterDimension, "contextMin">, boolean>,
) {
	let shared: T[] | undefined;
	return (dimension: keyof typeof active) => {
		if (active[dimension]) {
			return models.filter((model) => matches(model, { exclude: dimension }));
		}
		return (shared ??= models.filter((model) => matches(model)));
	};
}
