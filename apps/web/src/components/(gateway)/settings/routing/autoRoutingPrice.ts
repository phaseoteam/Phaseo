import { MONEY_LOCALE } from "@phaseo/app-kit/format";

const priceFormat = new Intl.NumberFormat(MONEY_LOCALE, { maximumFractionDigits: 2 });

/** A per-million price on the Auto routing page: "$1,234.5", "$0.3", always US format whatever the UI language. */
export function formatAutoRoutingPrice(value: number | null): string {
	return value === null ? "—" : `$${priceFormat.format(value)}`;
}
