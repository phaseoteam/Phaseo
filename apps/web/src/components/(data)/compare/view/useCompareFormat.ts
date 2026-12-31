import { formatUsd, formatUsdCost, formatUsdExact } from "@phaseo/app-kit/format";

/** A published price with every digit it was published with: "$1.2341", "$10", "$0.075". */
const exactPrice = (value: number): string => formatUsdExact(value) ?? "—";
import { useMemo } from "react";
import { useLocale, useTranslations } from "@/i18n/react";
import { useDisplayFormatters } from "@/components/providers/DisplayPreferencesProvider";
import { asUtc, CONDITION_FIELDS, describeCondition, parseLegacyCondition, type ConditionWords } from "./compareViewMath";
import type { CompareUsageWindow, CompareViewPriceRow } from "./types";

const MODALITY_KEYS: Record<string, string> = {
	text: "modalityText",
	image: "modalityImage",
	audio: "modalityAudio",
	speech: "modalitySpeech",
	video: "modalityVideo",
	music: "modalityMusic",
	embeddings: "modalityEmbeddings",
	embedding: "modalityEmbeddings",
	transcription: "modalityTranscription",
};

const STATUS_KEYS: Record<string, string> = {
	active: "statusAvailable",
	available: "statusAvailable",
	preview: "statusPreview",
	deprecated: "statusDeprecated",
	retired: "statusRetired",
	announced: "statusAnnounced",
	rumoured: "statusRumoured",
	limited_access: "statusLimitedAccess",
	withheld: "statusWithheld",
};

const UNITS = ["token", "request", "character", "image", "second", "minute", "hour", "page", "video"] as const;
type KnownUnit = (typeof UNITS)[number];
const KNOWN_UNITS = new Set<string>(UNITS);

function capitalise(value: string): string {
	const spaced = value.replace(/[_-]+/g, " ").trim();
	return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

/** Formatting shared by every compare section, so the same value always reads the same. */
export function useCompareFormat() {
	const tCompare = useTranslations("Catalogue.compare");
	const t = useTranslations("Catalogue.compareView");
	const format = useDisplayFormatters();
	const locale = useLocale();
	return useMemo(() => {
		const known = (key: string | undefined, fallback: string) => (key ? tCompare(key as never) : fallback);
		const numberLocale = locale.startsWith("en") ? "en-US" : locale;
		const compactFormats = new Map<number, Intl.NumberFormat>();
		const compactTokens = (value: number, digits = 3) => {
			let formatter = compactFormats.get(digits);
			if (!formatter) {
				formatter = new Intl.NumberFormat(numberLocale, { notation: "compact", maximumSignificantDigits: digits });
				compactFormats.set(digits, formatter);
			}
			return formatter.format(value);
		};
		const conditionWords: ConditionWords = {
			field: (field) => (CONDITION_FIELDS[field] ? t(`conditionFields.${CONDITION_FIELDS[field]}` as never) : capitalise(field)),
			is: (field, value) => t("conditionIs", { field, value }),
			isNot: (field, value) => t("conditionIsNot", { field, value }),
			on: t("conditionOn"),
			off: t("conditionOff"),
			tokens: (value) => compactTokens(value, 21),
			number: (value) => format.number(value, { maximumFractionDigits: 0 }),
			seconds: (value) => new Intl.NumberFormat(numberLocale, { style: "unit", unit: "second", unitDisplay: "short" }).format(value),
		};
		return {
			/** A published price, with every digit: "$1.25", "$10", "$0.0625". */
			usd: exactPrice,
			/** What one request costs: "$0.0042". */
			cost: (value: number) => formatUsdCost(value) ?? "—",
			/** An amount of money, such as a month's total: "$1,234.50". */
			amount: formatUsd,
			tokens: (value: number) => format.number(value, { maximumFractionDigits: 0 }),
			/** "400K", "1.05M": exact counts read slowly side by side. English uses the US capitals ("1.05M", not en-GB's "1.05m"). */
			compactTokens,
			/** "Resolution: 480p · Draft: off". Older API responses send only text, which is read back into conditions. */
			condition: (row: Pick<CompareViewPriceRow, "condition" | "conditions">) => {
				const conditions = row.conditions?.length ? row.conditions : parseLegacyCondition(row.condition);
				return conditions ? conditions.map((condition) => describeCondition(condition, conditionWords)).join(" · ") : row.condition ?? "";
			},
			latency: (ms: number) => format.latency(ms) ?? "-",
			throughput: (value: number) => format.tps(value) ?? "-",
			monthYear: (value: string) => format.dateParts(asUtc(value), { month: "short", year: "numeric", timeZone: "UTC" }),
			shortDate: (value: string) => format.dateParts(asUtc(value), { day: "numeric", month: "short", timeZone: "UTC" }),
			date: (value: string) => format.dateParts(asUtc(value), { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }),
			modality: (type: string) => known(MODALITY_KEYS[type.toLowerCase()], capitalise(type)),
			modalities: (types: string[]) => types.map((type) => known(MODALITY_KEYS[type.toLowerCase()], capitalise(type))).join(", "),
			status: (status: string | null) => (status ? known(STATUS_KEYS[status.toLowerCase()], capitalise(status)) : ""),
			tier: (tier: string) => capitalise(tier),
			meter: (row: Pick<CompareViewPriceRow, "label" | "meter">) => capitalise(row.label?.trim() || row.meter),
			window: (window: CompareUsageWindow | null | undefined) =>
				window ? t(`window${window}`) : t("window5d"),
			/** "$10.00" for token prices (the section states per 1M), "$0.10 per 1K characters" otherwise. */
			price: (row: Pick<CompareViewPriceRow, "price" | "per" | "unit">, { tokenUnit = false } = {}) => {
				if (row.unit === "token" && !tokenUnit) return exactPrice((row.price / row.per) * 1_000_000);
				const quantity = row.unit === "token" ? 1_000_000 : row.per;
				const value = exactPrice((row.price / row.per) * quantity);
				return t("pricePer", {
					price: value,
					quantity: quantity === 1 ? "" : quantity >= 1_000_000 ? "1M" : quantity >= 1000 ? `${quantity / 1000}K` : String(quantity),
					unit: KNOWN_UNITS.has(row.unit)
						? t(`unit.${row.unit as KnownUnit}`, { count: quantity })
						: row.unit.replace(/[_-]+/g, " "),
				}).replace(/\s+/g, " ");
			},
		};
	}, [format, locale, t, tCompare]);
}

export type CompareFormat = ReturnType<typeof useCompareFormat>;
