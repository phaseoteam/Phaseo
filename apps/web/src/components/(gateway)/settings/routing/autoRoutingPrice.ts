import { formatUsdPrice } from "@phaseo/app-kit/format";

/** A per-million price on the Auto routing page, as on /models: "$1,234.5", "$0.3", "$0.035". "—" when there is none. */
export function formatAutoRoutingPrice(value: number | null): string {
	return value === null ? "—" : formatUsdPrice(value, { allowZero: true }) ?? "—";
}
