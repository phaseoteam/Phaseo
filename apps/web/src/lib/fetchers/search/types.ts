export interface SearchableModel {
	persistable?: boolean;
	id: string;
	title: string;
	subtitle: string | null;
	href: string;
	logoId: string;
	releaseGroupLabel: string | null;
}

export interface SearchableOrganisation {
	id: string;
	title: string;
	subtitle: string | null;
	href: string;
	logoId: string;
}

export interface SearchableBenchmark {
	id: string;
	title: string;
	subtitle: string | null;
	href: string;
	/** The board's publisher, or for a publisher's own row its name: either way, whose logo the row shows. */
	publisher?: string | null;
	/** How many models the board covers, for ordering equally good matches. */
	models?: number;
}

export interface SearchableAPIProvider {
	id: string;
	title: string;
	subtitle: string | null;
	href: string;
	logoId: string;
}

export interface SearchableSubscriptionPlan {
	id: string;
	title: string;
	subtitle: string | null;
	href: string;
	logoId: string | null;
}

export interface SearchableCountry {
	id: string;
	title: string;
	subtitle: string | null;
	href: string;
	flagIso: string;
}

export interface SearchData {
	models: SearchableModel[];
	organisations: SearchableOrganisation[];
	benchmarks: SearchableBenchmark[];
	apiProviders: SearchableAPIProvider[];
	subscriptionPlans: SearchableSubscriptionPlan[];
	countries: SearchableCountry[];
}

type SearchModelTuple = [string, string, string | null, string, string, string | null];
type SearchLogoTuple = [string, string, string | null, string, string];
type SearchBenchmarkTuple = [string, string, string | null, string, (string | null)?, number?];
type SearchNullableLogoTuple = [string, string, string | null, string, string | null];
type SearchCountryTuple = [string, string, string | null, string, string];

export interface CompactSearchData {
	m: SearchModelTuple[];
	o: SearchLogoTuple[];
	b: SearchBenchmarkTuple[];
	/** Benchmark publishers, each searchable as a row of its own. Older index payloads leave it out. */
	bp?: string[];
	p: SearchLogoTuple[];
	s: SearchNullableLogoTuple[];
	c: SearchCountryTuple[];
}
