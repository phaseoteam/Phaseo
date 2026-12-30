// CORS needs these names before any policy or request processing modules load.
export const RATE_LIMIT_POLICY_HEADERS = [
	"x-ratelimit-limit-requests",
	"x-ratelimit-remaining-requests",
	"x-ratelimit-reset-requests",
	"x-ratelimit-limit-tokens",
	"x-ratelimit-remaining-tokens",
	"x-ratelimit-reset-tokens",
];
export const SPEND_WARNING_HEADER = "x-phaseo-spend-warning";
export const DROPPED_PARAMS_HEADER = "X-Phaseo-Dropped-Params";
