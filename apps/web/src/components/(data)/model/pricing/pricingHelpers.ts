import { isThreeDAddon, isThreeDBaseMeter } from "@/lib/pricing/meters";
import { formatUsdExact } from "@phaseo/app-kit/format";
import type { ProviderPricing } from "@/lib/fetchers/models/getModelPricing";
import { audienceLabel, withoutAudienceConditions } from "@/lib/pricing/promotionAudience";
import {
    formatProviderOfferDisplayName,
    resolveProviderLogoId,
} from "@/lib/providers/providerOffers";
import { getProviderPricingRulesForPlan } from "@/components/(data)/model/pricing/providerPlanRouting";

/* ---------- shared types ---------- */
export type Direction = "input" | "output" | "cached" | "cachewrite" | "other";
export type Modality = "text" | "image" | "audio" | "video" | "embeddings" | "decisions" | "multimodal" | "other";
export type UnitClass =
    | "token"
    | "pixel"
    | "image"
    | "video"
    | "minute"
    | "second"
    | "page"
    | "call"
    | "character"
    | "byte"
    | "frame"
    | "message"
    | "credit"
    | "usd"
    | "unknown";

export type Condition = { op: string; path: string; value: any; or_group?: number; and_index?: number };

export type PriceComparisonKind = "discount" | "vs-standard";
export type PriceComparisonDirection = "cheaper" | "pricier" | "same" | null;

export type TokenTier = {
    conditions?: Condition[];
    timeWindows?: ProviderPricing["pricing_rules"][number]["time_windows"];
    scheduledBasePer1M?: number | null;
    per1M: number;
    price: number;
    label: string; // range or condition label
    meter?: string | null;
    unitLabel?: string | null;
    unitSize?: number | null;
    basePer1M?: number | null;
    basePrice?: number | null;
    comparisonKind?: PriceComparisonKind | null;
    comparisonDirection?: PriceComparisonDirection;
    discountEndsAt?: string | null;
    endpoint?: string | null;
    effFrom?: string | null;
    effTo?: string | null;
    ruleId?: string | null;
    isCurrent: boolean;
};

export type TokenTriple = {
    in: TokenTier[];
    cached: TokenTier[];
    write: TokenTier[];
    out: TokenTier[];
};

export type QualityRow = {
    quality: string;
    items: {
        label: string;
        price: number;
        unitQuantity: number;
        basePrice?: number | null;
        comparisonKind?: PriceComparisonKind | null;
        comparisonDirection?: PriceComparisonDirection;
        discountEndsAt?: string | null;
    }[];
};
export type ResolutionRow = {
    resolution: string;
    unit: UnitClass;
    unitQuantity: number;
    unitLabel: string;
    price: number;
    audioMode?: "with-audio" | "without-audio" | null;
    basePrice?: number | null;
    comparisonKind?: PriceComparisonKind | null;
    comparisonDirection?: PriceComparisonDirection;
    discountEndsAt?: string | null;
};
export type UsageRow = {
    label: string;
    price: number;
    unit: UnitClass;
    unitQuantity: number;
    unitLabel: string;
    mod: "text" | "audio" | "image" | "video";
    basePrice?: number | null;
    comparisonKind?: PriceComparisonKind | null;
    comparisonDirection?: PriceComparisonDirection;
    discountEndsAt?: string | null;
    endpoint?: string | null;
    ruleId?: string | null;
    isCurrent: boolean;
};

export type PricingSectionKey =
    | "textTokens"
    | "requests"
    | "textInputs"
    | "audioInputs"
    | "imageInputs"
    | "videoInputs"
    | "imageTokens"
    | "imageGen"
    | "audioTokens"
    | "videoTokens"
    | "videoGen"
    | "embeddingTokens"
    | "decisionTokens"
    | "other";

export type UpcomingPricingChange = {
    sectionKey: PricingSectionKey;
    title: string;
    subtitle?: string | null;
    price: number;
    currentPrice?: number | null;
    unitLabel: string;
    effectiveFrom: string;
    endpoint?: string | null;
    trend?: "up" | "down" | "flat" | null;
};

export type ProviderSections = {
    providerName: string;
    providerId: string;
    logoProviderId: string;
    textTokens?: TokenTriple;
    imageTokens?: TokenTriple;
    audioTokens?: TokenTriple;
    videoTokens?: TokenTriple;
    embeddingTokens?: TokenTriple;
    decisionTokens?: TokenTriple;
    imageGen?: QualityRow[];
    videoGen?: ResolutionRow[];
    mediaInputs?: UsageRow[];                // NEW: input_image, input_video_seconds
    requests?: TokenTier[];                  // NEW: requests pricing
    upcomingChanges?: UpcomingPricingChange[];
    otherRules: {
        meter: string;
        displayLabel?: string | null;
        modality?: Modality;
        direction?: Direction;
        unit: UnitClass;
        unitQuantity: number;
        unitLabel: string;
        price: number;
        basePrice?: number | null;
        comparisonKind?: PriceComparisonKind | null;
        comparisonDirection?: PriceComparisonDirection;
        discountEndsAt?: string | null;
        endpoint?: string | null;
        ruleId?: string | null;
        conditions?: Condition[] | null;
    }[];
};

export type ProviderTablePriceCandidate = {
    key: string;
    label: string;
    modality: Modality;
    isPrimary: boolean;
    /** A time-billed price with no input/output split, shown in a "Usage" column. */
    isUsage?: boolean;
    price: number;
    formattedPrice: string;
    unitLabel: string;
    unitShortLabel: string;
    sortValue: number | null;
};

export type ProviderTablePriceSummary = {
    primary: ProviderTablePriceCandidate | null;
    secondary: ProviderTablePriceCandidate | null;
    extraCount: number;
    sortValue: number | null;
};

/* ---------- small utils ---------- */
export function fmtCompact(n: number) {
    if (n >= 1_000_000_000) return `${(n / 1_000_000_000).toFixed(1)}b`;
    if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}m`;
    if (n >= 1_000) return `${(n / 1_000).toFixed(0)}k`;
    return `${n}`;
}

function abbreviateUnitCount(value: string) {
    const numeric = Number(value);
    if (!Number.isFinite(numeric)) return value;
    if (numeric >= 1_000_000) return `${(numeric / 1_000_000).toFixed(numeric % 1_000_000 === 0 ? 0 : 1)}M`;
    if (numeric >= 1_000) return `${(numeric / 1_000).toFixed(numeric % 1_000 === 0 ? 0 : 1)}K`;
    return `${numeric}`;
}

export function formatTableUnitShortLabel(label: string) {
    const normalized = label.trim().toLowerCase();
    if (!normalized) return "";
    if (normalized === "provider-reported cost") return "";
    if (normalized === "per 1m tokens") return "/M";
    if (normalized === "per token") return "/token";
    if (normalized === "per pixel") return "/px";
    if (normalized === "per 1m pixels") return "/MP";
    if (normalized === "per image") return "/image";
    if (normalized === "per video") return "/video";
    if (normalized === "per second") return "/sec";
    if (normalized === "per minute") return "/min";
    if (normalized === "per call") return "/call";
    if (normalized === "per request") return "/request";
    if (normalized === "per character") return "/char";
    if (normalized === "per 1k characters") return "/1K Chars";
    if (normalized === "per 1m characters") return "/M Chars";
    if (normalized === "per 1m bytes") return "/M bytes";
    if (normalized === "per page") return "/page";
    if (normalized === "per frame") return "/frame";
    if (normalized === "per message") return "/message";
    if (normalized === "per credit") return "/credit";

    const match = normalized.match(/^per\s+([0-9.]+)\s+(.+)$/i);
    if (!match) return label.replace(/^Per\s+/i, "/");

    const [, rawCount, rawUnit] = match;
    const count = abbreviateUnitCount(rawCount);
    const unitAliases: Record<string, string> = {
        seconds: "sec",
        minutes: "min",
        pixels: "px",
        characters: "chars",
    };
    const unit = unitAliases[rawUnit] ?? rawUnit;
    return `/${count} ${unit}`;
}
export function unitLabel(unit: UnitClass, unitSize?: number | null) {
    const u = Number(unitSize ?? 1);
    switch (unit) {
        case "token": return "Per 1M tokens";
        case "pixel":
            if (u === 1_000_000) return "Per 1M pixels";
            return u === 1 ? "Per pixel" : `Per ${u} pixels`;
        case "image": return u === 1 ? "Per image" : `Per ${u} images`;
        case "video": return u === 1 ? "Per video" : `Per ${u} videos`;
        case "second": return u === 1 ? "Per second" : `Per ${u} seconds`;
        case "minute": return u === 1 ? "Per minute" : `Per ${u} minutes`;
        case "page": return u === 1 ? "Per page" : `Per ${u.toLocaleString("en-US")} pages`;
        case "call": return u === 1 ? "Per call" : `Per ${u} calls`;
        case "character": return u === 1 ? "Per character" : `Per ${u} characters`;
        case "byte": return u === 1 ? "Per byte" : `Per ${u} bytes`;
        case "frame": return u === 1 ? "Per frame" : `Per ${u} frames`;
        case "message": return u === 1 ? "Per message" : `Per ${u} messages`;
        case "credit": return u === 1 ? "Per credit" : `Per ${u} credits`;
        case "usd": return "Provider-reported cost";
        default: return u === 1 ? "Per unit" : `Per ${u} units`;
    }
}

export function normalizePricingHistoryPrice(
    pricePer1MUnits: number,
    unit: string,
): number {
    const normalizedUnit = unit.trim().toLowerCase();
    if (["token", "byte", "character", "pixel"].includes(normalizedUnit)) {
        return pricePer1MUnits;
    }
    if (normalizedUnit === "second") return (pricePer1MUnits / 1_000_000) * 60;
    if (normalizedUnit === "minute") return pricePer1MUnits / 1_000_000;
    if (normalizedUnit === "hour") return pricePer1MUnits / 60_000_000;
    return pricePer1MUnits / 1_000_000;
}

export function formatPricingHistoryUnitLabel(
    unit?: string | null,
    unitSize?: number | null,
): string {
    if (!unit) return "USD";
    const normalizedUnit = unit.trim().toLowerCase();
    const labels: Record<string, string> = {
        token: "USD per 1M tokens",
        byte: "USD per 1M bytes",
        character: "USD per 1M characters",
        pixel: "USD per 1M pixels",
        second: "USD per minute",
        minute: "USD per minute",
        hour: "USD per minute",
        image: "USD per image",
        video: "USD per video",
        page: "USD per page",
        frame: "USD per frame",
        message: "USD per message",
        credit: "USD per credit",
        call: "USD per request",
        request: "USD per request",
    };
    const quantity = Number(unitSize) > 0 ? Number(unitSize) : 1;
    return labels[normalizedUnit]
        ?? `USD per ${quantity.toLocaleString()} ${normalizedUnit}${quantity === 1 ? "" : "s"}`;
}

/**
 * Label for a request meter whose display unit names another unit ("1 search unit", "search units").
 * A billing quantity above one stays in the label, so a bulk price is never read as a single-unit rate.
 */
export function formatRequestMeterUnit(
    label: string | null | undefined,
    translate: (key: `${"unitsSingular" | "units"}.${"request" | "view" | "generation"}`) => string,
    locale: string,
): string {
    if (!label) return "/ " + translate("unitsSingular.request");
    const match = label.match(/^per\s+(?:([\d,]+)\s+)?(request|view|generation)s?$/i);
    if (!match) return label.replace(/^per\s+/i, "/ ");
    const unit = match[2]!.toLowerCase() as "request" | "view" | "generation";
    if (!match[1]) return "/ " + translate(`unitsSingular.${unit}`);
    const count = Number(match[1].replace(/,/g, ""));
    const quantity = count.toLocaleString(locale, { notation: "compact", maximumFractionDigits: 1 });
    return `/ ${quantity} ${translate(count === 1 ? `unitsSingular.${unit}` : `units.${unit}`)}`;
}

function namedRequestUnitLabel(displayUnit: string, unitSize?: number | null): string {
    const text = displayUnit.trim();
    if (/^per\s/i.test(text)) return text;
    const match = text.match(/^([0-9][0-9,.]*)\s+(.+)$/);
    const size = Number(unitSize ?? 1);
    const quantity = match ? Number(match[1]!.replace(/,/g, "")) : Number.isFinite(size) && size > 1 ? size : 1;
    const name = match ? match[2]! : text;
    return quantity > 1 ? `Per ${quantity.toLocaleString("en-US")} ${name}` : `Per ${name}`;
}

function requestUnitLabel(unitSize?: number | null) {
    const size = Number(unitSize ?? 1);
    if (!Number.isFinite(size) || size <= 1) return "Per request";
    return `Per ${size.toLocaleString("en-US")} requests`;
}
export function perMillionIfTokens(unit: UnitClass, usdPerUnit: number, unitSize?: number | null) {
    if (unit !== "token") return null;
    const perToken = Number(unitSize ?? 1) > 0 ? usdPerUnit / Number(unitSize) : usdPerUnit;
    return perToken * 1_000_000;
}
export function isCurrentWindow(effFrom?: string | null, effTo?: string | null) {
    const n = new Date();
    if (effFrom && new Date(effFrom) > n) return false;
    if (effTo && new Date(effTo) < n) return false;
    return true;
}

function normalizePricingPlan(plan?: string | null) {
    const normalized = String(plan ?? "").trim().toLowerCase();
    return normalized || "standard";
}

/* ---------- parsing & labels ---------- */
function parseUnitClass(explicitUnit: string, meter: string): UnitClass {
    const candidates = [explicitUnit, meter];
    for (const value of candidates) {
        if (value.includes("token")) return "token";
        if (value.includes("pixel")) return "pixel";
        if (value.includes("minute")) return "minute";
        if (value.includes("second")) return "second";
        if (value.includes("page")) return "page";
        if (value.includes("character")) return "character";
        if (value.includes("byte")) return "byte";
        if (value.includes("frame")) return "frame";
        if (value.includes("message")) return "message";
        if (value.includes("credit")) return "credit";
        if (value === "usd" || value.endsWith("_cost_usd")) return "usd";
        if (value.includes("call") || value.includes("request")) return "call";
        if (value.includes("image")) return "image";
        if (value.includes("video") || value.includes("clip")) return "video";
    }
    return "unknown";
}

export function parseMeter(meter?: string, explicitUnit?: string | null): { dir: Direction; mod: Modality; unit: UnitClass; raw: string } {
    const m = (meter || "").toLowerCase();
    const u = (explicitUnit || "").toLowerCase();
    if (isThreeDBaseMeter(m) || isThreeDAddon(m)) return { dir: "other", mod: "other", unit: "call", raw: m };
    let dir: Direction = "other";
    if (m.startsWith("input")) dir = "input";
    else if (m.startsWith("output")) dir = "output";
    else if (m.startsWith("cached_write")) dir = "cachewrite";
    else if (m.startsWith("cached")) dir = "cached";
    else if (
        m === "image_pixels" ||
        m === "video_pixels" ||
        m === "bfl_credits" ||
        m.endsWith("_cost_usd")
    ) dir = "output";

    const mod: Modality =
        m.includes("text") ? "text" :
            m.includes("embed") ? "embeddings" :
                m.includes("image") ? "image" :
                    m.includes("audio") ? "audio" :
                        m.includes("video") ? "video" :
                            m.includes("multimodal") ? "multimodal" : "other";

    const unit = parseUnitClass(u, m);

    return { dir, mod, unit, raw: m };
}

function endpointToModality(endpoint?: string | null): Modality | null {
    const normalized = String(endpoint ?? "").trim().toLowerCase();
    if (!normalized) return null;
	if (normalized.includes("embed")) return "embeddings";
    if (
        normalized === "decisions" ||
        normalized === "/decisions" ||
        normalized.startsWith("decisions.") ||
        normalized.startsWith("decisions/") ||
        normalized === "typed.decisions"
    ) {
        return "decisions";
    }
    if (normalized.startsWith("text.")) return "text";
    if (
        normalized.startsWith("chat.") ||
        normalized === "responses" ||
        normalized.startsWith("responses.")
    ) {
        return "text";
    }
    if (normalized.startsWith("image.")) return "image";
    if (normalized.startsWith("audio.")) return "audio";
	if (normalized.startsWith("video.")) return "video";
    return null;
}

function classifyMeterWithEndpoint(
    meter?: string,
    explicitUnit?: string | null,
    endpoint?: string | null,
    explicitModality?: string | null,
    explicitDirection?: string | null,
): { dir: Direction; mod: Modality; unit: UnitClass; raw: string } {
	const parsed = parseMeter(meter, explicitUnit);
	const declaredModality = String(explicitModality ?? "").trim().toLowerCase();
	const declaredDirection = String(explicitDirection ?? "").trim().toLowerCase();
	const mod = declaredModality === "embedding" ? "embeddings"
		: (["text", "image", "audio", "video", "embeddings", "decisions", "multimodal"].includes(declaredModality)
			? declaredModality as Modality : parsed.mod);
	const dir = parsed.dir === "cached" || parsed.dir === "cachewrite"
		? parsed.dir
		: declaredDirection === "input" || declaredDirection === "output"
			? declaredDirection : parsed.dir;
	const declared = { ...parsed, mod, dir };
	const endpointModality = endpointToModality(endpoint);
	// Decisions prices apply only to the Decisions API. Their token meters are
	// declared as text, but they must not stand in for the model's text prices.
	if (endpointModality === "decisions") return { ...declared, mod: "decisions" };
	if (declaredModality) return declared;
	if (endpointModality === "embeddings") return { ...declared, mod: endpointModality };
	if (declared.mod !== "other" || !["token", "character"].includes(declared.unit)) return declared;
	return endpointModality ? { ...declared, mod: endpointModality } : declared;
}

export type ConditionLabelPref = { prefer?: string[] }; // e.g. ['cache_ttl','quality','resolution']

export function conciseConditionLabel(conds?: Condition[] | null, pref: ConditionLabelPref = {}): string {
    const audience = audienceLabel(conds);
    if (audience) {
        const rest = withoutAudienceConditions(conds);
        return rest.length ? `${conciseConditionLabel(rest, pref)} · In ${audience}` : `In ${audience}`;
    }
    if (!conds?.length) return "All usage";
    // Requests that ask the provider to keep inference in one region (Anthropic's
    // inference_geo) can cost more; name the region instead of the raw condition.
    const geoIndex = conds.findIndex((x) => String(x.path ?? "").toLowerCase() === "inference_geo" && x.op === "eq");
    if (geoIndex !== -1) {
        const region = String(conds[geoIndex].value ?? "").trim();
        const geoLabel = region.toLowerCase() === "us" ? "US-only inference" : `${region.toUpperCase()}-only inference`;
        const rest = conds.filter((_, index) => index !== geoIndex);
        return rest.length ? `${conciseConditionLabel(rest, pref)} · ${geoLabel}` : geoLabel;
    }
    // Speech-to-text keyterm prompting (ElevenLabs Scribe) has its own, higher rate.
    const keytermIndex = conds.findIndex((x) => String(x.path ?? "").toLowerCase() === "keyterms" && x.op === "eq" && (x.value === true || x.value === "true"));
    if (keytermIndex !== -1) {
        const rest = conds.filter((_, index) => index !== keytermIndex);
        return rest.length ? `${conciseConditionLabel(rest, pref)} · With keyterms` : "With keyterms";
    }
    const picks = pref.prefer ?? ["cache_ttl", "quality", "resolution", "size"];
    for (const key of picks) {
        const c = conds.find(x => x.path?.toLowerCase().includes(key));
        if (c) {
            const val = Array.isArray(c.value) ? c.value.join(" | ") : String(c.value);
            if (key === "cache_ttl" && val.toLowerCase() === "nx") {
                return "No cache";
            }
            if (key === "cache_ttl") {
                return `${val} Cache TTL`;
            }
            return `${key} = ${val}`;
        }
    }
    // else fall back to first condition
    const c = conds[0];
    const val = Array.isArray(c.value) ? c.value.join(" | ") : String(c.value);
    return `${c.path} ${c.op} ${val}`;
}

export function tokenRangeFromConditions(conds?: Condition[] | null) {
    if (!conds?.length) return null;
    const relevant = conds.filter(c => typeof c?.path === "string" && c.path.toLowerCase().includes("token"));
    if (!relevant.length) return null;

    let lower: number | null = null, upper: number | null = null, incLower = false, incUpper = false;
    for (const c of relevant) {
        const v = Number(c.value);
        if (!Number.isFinite(v)) continue;
        switch (String(c.op).toLowerCase()) {
            case "gt": lower = Math.max(lower ?? -Infinity, v); incLower = false; break;
            case "gte": lower = Math.max(lower ?? -Infinity, v); incLower = true; break;
            case "lt": upper = Math.min(upper ?? Infinity, v); incUpper = false; break;
            case "lte": upper = Math.min(upper ?? Infinity, v); incUpper = true; break;
        }
    }
    if (lower != null && upper != null) {
        const lo = incLower ? fmtCompact(lower) : fmtCompact(lower + 1);
        const hi = incUpper ? fmtCompact(upper) : fmtCompact(upper - 1);
        return `${lo} - ${hi}`;
    }
    if (upper != null) return `${incUpper ? "≤" : "<"} ${fmtCompact(upper)}`;
    if (lower != null) return `${incLower ? "≥" : ">"} ${fmtCompact(lower)}`;
    return null;
}

/* image/video helpers */
function normaliseResolutionValues(val: any): string[] {
    if (Array.isArray(val)) return val.map(String);
    if (typeof val === "string") {
        const s = val.trim();
        if (s.startsWith("[") && s.endsWith("]")) {
            const jsonish = s.replace(/''/g, '"');
            try { const arr = JSON.parse(jsonish); if (Array.isArray(arr)) return arr.map(String); }
            catch { }
            return s.slice(1, -1).split(",").map((x) => x.replace(/['"]/g, "").trim());
        }
        return [s.replace(/['"]/g, "")];
    }
    if (typeof val === "number" || typeof val === "boolean") {
        return [String(val)];
    }
    return [];
}
export function extractResolutionLabels(conds?: Condition[] | null): string[] {
    if (!conds?.length) return [];
    const c = conds.find(x => String(x.path).toLowerCase().includes("resolution"));
    if (!c) return [];
    return normaliseResolutionValues(c.value);
}

function extractVideoDurationLabels(conds?: Condition[] | null): string[] {
    if (!conds?.length) return [];
    const c = conds.find((x) => {
        const path = String(x.path).toLowerCase();
        return path.includes("seconds") || path.includes("duration");
    });
    if (!c) return [];
    return normaliseResolutionValues(c.value)
        .map((value) => {
            const n = Number(value);
            if (!Number.isFinite(n)) return `${String(value).trim()}s`;
            return `${n}s`;
        })
        .filter(Boolean);
}

function extractVideoAudioMode(conds?: Condition[] | null): "with-audio" | "without-audio" | null {
    if (!conds?.length) return null;
    const parseBoolValues = (value: any): boolean[] => {
        const rawValues = Array.isArray(value) ? value : [value];
        return rawValues
            .map((v) => {
                if (typeof v === "boolean") return v;
                const s = String(v).trim().toLowerCase();
                if (s === "true" || s === "1" || s === "yes" || s === "enabled" || s === "t" || s === "on") return true;
                if (s === "false" || s === "0" || s === "no" || s === "disabled" || s === "f" || s === "off") return false;
                return null;
            })
            .filter((v): v is boolean => v !== null);
    };
    const resolveFromCondition = (c: Condition): "with-audio" | "without-audio" | null => {
        const boolValues = parseBoolValues(c.value);
        if (!boolValues.length) return null;
        const hasTrue = boolValues.includes(true);
        const hasFalse = boolValues.includes(false);
        const op = String(c.op ?? "").toLowerCase();
        const isNegation = op === "ne" || op === "neq" || op === "not_eq";

        if (isNegation) {
            if (hasTrue && !hasFalse) return "without-audio";
            if (hasFalse && !hasTrue) return "with-audio";
            return null;
        }
        if (hasTrue && !hasFalse) return "with-audio";
        if (hasFalse && !hasTrue) return "without-audio";
        return null;
    };
    const audioCandidates = conds.filter((x) =>
        String(x.path ?? "").trim().toLowerCase() === "video_params.audio"
    );
    const fallbackAudioCandidates =
        audioCandidates.length > 0
            ? []
            : conds.filter((x) => String(x.path ?? "").toLowerCase().includes("audio"));
    for (const candidate of [...audioCandidates, ...fallbackAudioCandidates]) {
        const resolved = resolveFromCondition(candidate);
        if (resolved) return resolved;
    }
    return null;
}

function videoAudioModeLabel(mode: "with-audio" | "without-audio" | null): string | null {
    if (mode === "with-audio") return "With audio";
    if (mode === "without-audio") return "No audio";
    return null;
}

export function qualityRank(q: string) {
    const s = q.toLowerCase();
    if (s.includes("low")) return 0;
    if (s.includes("medium") || s.includes("med")) return 1;
    if (s.includes("high")) return 2;
    return 99;
}

function directionLabel(dir: Direction): string | null {
    if (dir === "input") return "Input";
    if (dir === "output") return "Output";
    if (dir === "cached") return "Cache Reads";
    if (dir === "cachewrite") return "Cache Writes";
    return null;
}

function cacheWriteTtlLabelFromMeter(meter?: string | null): string | null {
    const normalized = String(meter ?? "").trim().toLowerCase();
    if (normalized === "cached_write_text_tokens_5m") return "5 min TTL";
    if (normalized === "cached_write_text_tokens_1h") return "1 hour TTL";
    if (normalized === "cached_write_text_tokens_30m") return "30 min TTL";
    if (normalized === "cached_write_text_tokens_12h") return "12 hour TTL";
    return null;
}

function cacheWriteScopeLabel(meter: string | null | undefined, conditions: Condition[]): string | null {
    const ttl = cacheWriteTtlLabelFromMeter(meter);
    if (!ttl) return null;
    const range = tokenRangeFromConditions(conditions);
    return range ? `${ttl} · ${range} input tokens` : ttl;
}

export function compareTokenTiers(a: TokenTier, b: TokenTier): number {
    const lifetimeMinutes = (tier: TokenTier): number | null => {
        const match = tier.meter?.match(/^cached_write_text_tokens_(\d+)(m|h)$/);
        return match ? Number(match[1]) * (match[2] === "h" ? 60 : 1) : null;
    };
    const aLifetime = lifetimeMinutes(a);
    const bLifetime = lifetimeMinutes(b);
    if (aLifetime != null && bLifetime != null) {
        const contextStart = (tier: TokenTier): number => Math.max(0, ...(tier.conditions ?? [])
            .filter((condition) => condition.path.toLowerCase().includes("token") && ["gt", "gte"].includes(condition.op))
            .map((condition) => Number(condition.value) + (condition.op === "gt" ? 1 : 0))
            .filter(Number.isFinite));
        const contextOrder = contextStart(a) - contextStart(b);
        if (contextOrder) return contextOrder;
        if (aLifetime !== bLifetime) return aLifetime - bLifetime;
    }
    if (a.isCurrent !== b.isCurrent) return a.isCurrent ? -1 : 1;
    return a.per1M - b.per1M;
}

function modalityLabel(mod: Modality): string | null {
    if (mod === "text") return "Text";
    if (mod === "image") return "Image";
    if (mod === "audio") return "Audio";
	if (mod === "video") return "Video";
	if (mod === "embeddings") return "Embeddings";
    if (mod === "decisions") return "Decisions";
    if (mod === "multimodal") return "Multimodal";
    return null;
}

function buildUpcomingChangeLabels(
    rule: any,
    endpoint?: string | null,
): {
    sectionKey: PricingSectionKey;
    title: string;
    subtitle?: string | null;
} {
    const { dir, mod, unit } = classifyMeterWithEndpoint(
        rule.meter || "",
        rule.unit || "",
        endpoint,
    );
    const conds: Condition[] = Array.isArray(rule.match)
        ? rule.match.map((m: any) => ({
            op: String(m.op ?? ""),
            path: String(m.path ?? ""),
            value: m.value,
            or_group: m.or_group,
            and_index: m.and_index,
        }))
        : [];

    if (unit === "token" && ["text", "image", "audio", "video", "embeddings", "decisions"].includes(mod)) {
        const modLabel = modalityLabel(mod) ?? "Token";
        const scope =
            cacheWriteScopeLabel(rule.meter, conds) ??
            tokenRangeFromConditions(conds) ??
            conciseConditionLabel(conds);
        return {
            sectionKey:
                mod === "text"
                    ? "textTokens"
                    : mod === "image"
                    ? "imageTokens"
                    : mod === "audio"
                    ? "audioTokens"
                    : mod === "video"
                    ? "videoTokens"
                    : mod === "embeddings"
                    ? "embeddingTokens"
                    : mod === "decisions"
                    ? "decisionTokens"
                    : "other",
            title: `${modLabel} Tokens${directionLabel(dir) ? ` · ${directionLabel(dir)}` : ""}`,
            subtitle: scope === "All usage" ? null : scope,
        };
    }

    if (mod === "image" && dir === "output" && unit === "image") {
        const qualityCondition = conds.find((c) => c.path.toLowerCase().includes("quality"));
        const resVals = extractResolutionLabels(conds);
        const quality = qualityCondition?.value ? String(qualityCondition.value) : null;
        const resolution = resVals.length ? resVals.join(" / ") : null;
        return {
            sectionKey: "imageGen",
            title: "Image Generation",
            subtitle: [quality, resolution].filter(Boolean).join(" · ") || null,
        };
    }

    if ((mod === "image" || mod === "video") && unit === "pixel") {
        const scope = conciseConditionLabel(conds);
        return {
            sectionKey: mod === "image" ? "imageInputs" : "videoInputs",
            title: mod === "image" ? "Image Pixels" : "Video Pixels",
            subtitle: scope === "All usage" ? null : scope,
        };
    }

    if (mod === "video" && dir === "output" && (unit === "second" || unit === "minute" || unit === "video")) {
        const resVals = extractResolutionLabels(conds);
        const durations = extractVideoDurationLabels(conds);
        const audioLabel = videoAudioModeLabel(extractVideoAudioMode(conds));
        let subtitle: string | null = null;
        const parts: string[] = [];
        if (resVals.length) parts.push(resVals.join(" / "));
        if (durations.length) parts.push(durations.join(" / "));
        if (audioLabel) parts.push(audioLabel);
        if (parts.length) subtitle = parts.join(" - ");
        return { sectionKey: "videoGen", title: "Video Generation", subtitle };
    }

    if (isThreeDBaseMeter(rule.meter) || isThreeDAddon(rule.meter)) {
        return { sectionKey: "requests", title: rule.display_label ?? formatMeterName(rule.meter ?? ""), subtitle: null };
    }

    if (unit === "call" && String(rule.meter || "").toLowerCase().includes("request")) {
        const scope = conciseConditionLabel(conds);
        return {
            sectionKey: "requests",
            title: "Requests",
            subtitle: scope === "All usage" ? null : scope,
        };
    }

    if (dir === "input" && mod === "audio" && unit === "character" && conds.length === 0) {
        return { sectionKey: "textInputs", title: "Text Input" };
    }

    if (
        dir === "input" &&
        ((mod === "image" && unit === "image") ||
            ((mod === "audio" || mod === "video") && (unit === "second" || unit === "minute")))
    ) {
        const scope = conciseConditionLabel(conds);
        return {
            sectionKey:
                mod === "audio"
                    ? "audioInputs"
                    : mod === "image"
                        ? "imageInputs"
                        : "videoInputs",
            title: `${modalityLabel(mod) ?? "Media"} Inputs`,
            subtitle: scope === "All usage" ? null : scope,
        };
    }

    const fallbackScope = conciseConditionLabel(conds);
    return {
        sectionKey: "other",
        title: formatMeterName(rule.meter || "Other"),
        subtitle: fallbackScope === "All usage" ? null : fallbackScope,
    };
}

function ruleConditions(rule: any): Condition[] {
    return Array.isArray(rule?.match)
        ? rule.match.map((m: any) => ({
            op: String(m.op ?? "").toLowerCase(),
            path: String(m.path ?? "").toLowerCase(),
            value: m.value,
            or_group: m.or_group,
            and_index: m.and_index,
        }))
        : [];
}

function normalizeConditionValues(value: any): string[] {
    if (Array.isArray(value)) return value.map((v) => String(v).toLowerCase());
    if (typeof value === "string") return normaliseResolutionValues(value).map((v) => String(v).toLowerCase());
    if (typeof value === "number" || typeof value === "boolean") return [String(value).toLowerCase()];
    return [];
}

function normalizeNumericConditionValues(value: any): number[] {
    const rawValues = Array.isArray(value) ? value : [value];
    return rawValues
        .map((entry) => {
            if (typeof entry === "number") return Number.isFinite(entry) ? entry : null;
            if (typeof entry === "string") {
                const trimmed = entry.trim();
                if (!trimmed) return null;
                const parsed = Number(trimmed);
                return Number.isFinite(parsed) ? parsed : null;
            }
            return null;
        })
        .filter((entry): entry is number => entry !== null);
}

function isLowerBoundOp(op: string): boolean {
    return op === "gt" || op === "gte";
}

function isUpperBoundOp(op: string): boolean {
    return op === "lt" || op === "lte";
}

function coversNumericValue(candidate: Condition, value: number): boolean {
    const op = String(candidate.op ?? "").toLowerCase();
    const numericValues = normalizeNumericConditionValues(candidate.value);
    if (!numericValues.length) return false;

    if (op === "eq") return numericValues[0] === value;
    if (op === "in") return numericValues.includes(value);
    if (op === "gt") return value > numericValues[0]!;
    if (op === "gte") return value >= numericValues[0]!;
    if (op === "lt") return value < numericValues[0]!;
    if (op === "lte") return value <= numericValues[0]!;
    return false;
}

function lowerBoundCovers(candidateOp: string, candidateValue: number, targetOp: string, targetValue: number): boolean {
    if (Number.isInteger(candidateValue) && Number.isInteger(targetValue)) {
        const candidateMin = candidateOp === "gt" ? candidateValue + 1 : candidateValue;
        const targetMin = targetOp === "gt" ? targetValue + 1 : targetValue;
        return candidateMin <= targetMin;
    }

    if (candidateValue < targetValue) return true;
    if (candidateValue > targetValue) return false;
    const candidateInclusive = candidateOp === "gte";
    const targetInclusive = targetOp === "gte";
    return candidateInclusive || !targetInclusive;
}

function upperBoundCovers(candidateOp: string, candidateValue: number, targetOp: string, targetValue: number): boolean {
    if (Number.isInteger(candidateValue) && Number.isInteger(targetValue)) {
        const candidateMax = candidateOp === "lt" ? candidateValue - 1 : candidateValue;
        const targetMax = targetOp === "lt" ? targetValue - 1 : targetValue;
        return candidateMax >= targetMax;
    }

    if (candidateValue > targetValue) return true;
    if (candidateValue < targetValue) return false;
    const candidateInclusive = candidateOp === "lte";
    const targetInclusive = targetOp === "lte";
    return candidateInclusive || !targetInclusive;
}

function numericConditionCovers(candidate: Condition, target: Condition): boolean {
    const cOp = String(candidate.op ?? "").toLowerCase();
    const tOp = String(target.op ?? "").toLowerCase();
    const cNums = normalizeNumericConditionValues(candidate.value);
    const tNums = normalizeNumericConditionValues(target.value);

    if (!cNums.length || !tNums.length) return false;

    if (tOp === "eq") {
        const targetValue = tNums[0];
        return targetValue == null ? false : coversNumericValue(candidate, targetValue);
    }

    if (tOp === "in") {
        return tNums.every((value) => coversNumericValue(candidate, value));
    }

    if (isLowerBoundOp(cOp) && isLowerBoundOp(tOp)) {
        const candidateValue = cNums[0];
        const targetValue = tNums[0];
        return candidateValue == null || targetValue == null
            ? false
            : lowerBoundCovers(cOp, candidateValue, tOp, targetValue);
    }

    if (isUpperBoundOp(cOp) && isUpperBoundOp(tOp)) {
        const candidateValue = cNums[0];
        const targetValue = tNums[0];
        return candidateValue == null || targetValue == null
            ? false
            : upperBoundCovers(cOp, candidateValue, tOp, targetValue);
    }

    return false;
}

function conditionCovers(candidate: Condition, target: Condition): boolean {
    if ((candidate.path ?? "").toLowerCase() !== (target.path ?? "").toLowerCase()) return false;
    const cOp = String(candidate.op ?? "").toLowerCase();
    const tOp = String(target.op ?? "").toLowerCase();
    const cVals = normalizeConditionValues(candidate.value);
    const tVals = normalizeConditionValues(target.value);

    if (tOp === "eq") {
        const wanted = tVals[0];
        if (!wanted) return false;
        if (cOp === "eq") return cVals[0] === wanted;
        if (cOp === "in") return cVals.includes(wanted);
        return false;
    }

    if (tOp === "in") {
        if (!tVals.length) return false;
        if (cOp === "in") return tVals.every((v) => cVals.includes(v));
        if (cOp === "eq") return tVals.length === 1 && cVals[0] === tVals[0];
        return numericConditionCovers(candidate, target);
    }

    return numericConditionCovers(candidate, target) || (
        cOp === tOp &&
        JSON.stringify(candidate.value) === JSON.stringify(target.value)
    );
}

export function ruleMatchCovers(candidateRule: any, targetRule: any): boolean {
    const targetConds = ruleConditions(targetRule);
    if (!targetConds.length) return true;
    const candidateConds = ruleConditions(candidateRule);
    if (!candidateConds.length) return false;
    return targetConds.every((targetCond) =>
        candidateConds.some((candidateCond) => conditionCovers(candidateCond, targetCond))
    );
}

export function ruleComparisonMatchSignature(rule: any): string {
	const conditions = ruleConditions(rule);
	const hasMultipleConditions = conditions.length > 1;
    return JSON.stringify(
        conditions
            .map((condition) => {
                const op = String(condition.op ?? "").toLowerCase();
                return {
                    path: String(condition.path ?? "").toLowerCase(),
                    op: isLowerBoundOp(op)
                        ? "lower-bound"
                        : isUpperBoundOp(op)
                            ? "upper-bound"
                            : op,
                    value: condition.value,
					// Group identifiers only describe boolean structure when a rule
					// contains multiple conditions. Database automation may still populate them
					// on single-condition rules, where they are semantically inert.
					or_group: hasMultipleConditions ? condition.or_group ?? null : null,
					and_index: hasMultipleConditions ? condition.and_index ?? null : null,
                };
            })
            .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
    );
}

/* ---------- section builder (uses fixes) ---------- */
function hasInferenceGeoCondition(rule: any): boolean {
    return ruleConditions(rule).some((condition) => condition.path === "inference_geo");
}

/**
 * Drops prices that only apply when a request asks to run in one region (Anthropic's
 * `inference_geo`) when the same meter also has a price without that condition. Those
 * region prices still bill; they are shown on the region's own provider row (for
 * example "Anthropic (US)") rather than repeated under the global provider.
 */
export function withoutRegionSurchargeRules<T>(rules: T[], nowMs: number = Date.now()): T[] {
    // Only a global price in effect now replaces the regional one; an expired or
    // scheduled global price would otherwise hide the only current price.
    const isCurrent = (rule: any): boolean => {
        const from = rule?.effective_from ? Date.parse(rule.effective_from) : Number.NaN;
        const to = rule?.effective_to ? Date.parse(rule.effective_to) : Number.NaN;
        return !(Number.isFinite(from) && from > nowMs) && !(Number.isFinite(to) && to <= nowMs);
    };
    const metersWithGlobalPrice = new Set(
        rules
            .filter((rule) => !hasInferenceGeoCondition(rule) && isCurrent(rule))
            .map((rule: any) => String(rule?.meter ?? "")),
    );
    return rules.filter(
        (rule: any) => !hasInferenceGeoCondition(rule) || !metersWithGlobalPrice.has(String(rule?.meter ?? "")),
    );
}

export function buildProviderSections(
    p: ProviderPricing,
    plan: string,
    pricingTime: Date | number = new Date(),
): ProviderSections {
    const now = pricingTime instanceof Date ? pricingTime : new Date(pricingTime);
    const nowMs = now.getTime();
    const pricingTimeUtc = formatUtcPricingMinute(now);
    const normalizedPlan = normalizePricingPlan(plan);
    const rules = withoutRegionSurchargeRules(getProviderPricingRulesForPlan(p, normalizedPlan), nowMs);
    const endpointByKey = new Map<string, string>();
    for (const pm of p.provider_models) {
        if (!pm.endpoint) continue;
        if (pm.id) endpointByKey.set(pm.id, pm.endpoint);
        if (pm.api_provider_id && pm.model_id) {
            endpointByKey.set(
                `${pm.api_provider_id}:${pm.model_id}:${pm.endpoint}`,
                pm.endpoint,
            );
        }
    }

    // The rule's own capability when its route entry is missing, so a Decisions
    // price is never read as an unknown (and then text) price.
    const endpointForRule = (rule: any): string | null =>
        endpointByKey.get(rule?.model_key) ??
        (typeof rule?.capability_id === "string" && rule.capability_id ? rule.capability_id : null);

    const out: ProviderSections = {
        providerName: formatProviderOfferDisplayName({
            providerId: p.provider.api_provider_id,
            providerName: p.provider.api_provider_name || p.provider.api_provider_id,
            offerLabel: p.provider.offer_label ?? null,
            offerScope: p.provider.offer_scope ?? null,
        }),
        providerId: p.provider.api_provider_id,
        logoProviderId: resolveProviderLogoId({
            providerId: p.provider.api_provider_id,
            providerFamilyId: p.provider.provider_family_id ?? null,
        }),
        otherRules: [],
    };

    type RuleEntry = {
        rule: any;
        base?: any;
        endpoint: string | null;
        groupKey: string;
        dedupeKey: string;
    };
    const grouped = new Map<string, any[]>();
    const toMs = (value?: string | null) => {
        if (!value) return null;
        const ms = new Date(value).getTime();
        return Number.isFinite(ms) ? ms : null;
    };
    const isCurrentRule = (r: any) => {
        const from = toMs(r.effective_from);
        if (from !== null && from > nowMs) return false;
        const to = toMs(r.effective_to);
        if (to !== null && to <= nowMs) return false;
        return true;
    };
    const sortByPriorityAndFromDesc = (a: any, b: any) => {
        if (a.priority !== b.priority) return b.priority - a.priority;
        const aFrom = toMs(a.effective_from);
        const bFrom = toMs(b.effective_from);
        return (bFrom ?? -Infinity) - (aFrom ?? -Infinity);
    };
    const ruleSignature = (r: any) => {
        const endpoint = endpointForRule(r) ?? "unknown";
        return `${endpoint}|${r.meter}|${r.unit}|${r.unit_size}`;
    };
    const currentRulesBySignature = new Map<string, any[]>();
    for (const r of rules as any[]) {
        if (!isCurrentRule(r)) continue;
        const sig = ruleSignature(r);
        const list = currentRulesBySignature.get(sig) ?? [];
        list.push(r);
        currentRulesBySignature.set(sig, list);
    }
    for (const r of rules as any[]) {
        const endpoint = endpointForRule(r);
        // A price limited to one calling app (`client_id`) is a promotion of the list
        // price with the same billing conditions, so it is grouped with that price.
        const matchKey = JSON.stringify(withoutAudienceConditions(r.match));
        const groupKey = `${endpoint ?? "unknown"}|${r.meter}|${r.unit}|${r.unit_size}|${matchKey}`;
        if (!grouped.has(groupKey)) grouped.set(groupKey, []);
        grouped.get(groupKey)!.push(r);
    }
    const entries: RuleEntry[] = [];
    const upcomingChanges: UpcomingPricingChange[] = [];
    const buildUpcomingChange = (
        upcomingRule: any,
        currentRules: any[],
    ): { change: UpcomingPricingChange; unchanged: boolean } | null => {
        if (!upcomingRule.effective_from) return null;
        const endpoint = endpointForRule(upcomingRule);
        const { sectionKey, title, subtitle } = buildUpcomingChangeLabels(upcomingRule, endpoint);
        const nextPriceRaw = resolvePricingMeterPrice(upcomingRule, pricingTimeUtc, now).pricePerUnit;
        if (!Number.isFinite(nextPriceRaw)) return null;
        const exactCurrentCandidate = [...currentRules].sort(sortByPriorityAndFromDesc)[0];
        const signatureCurrentPool = currentRulesBySignature.get(ruleSignature(upcomingRule)) ?? [];
        const coverageCurrentCandidate = signatureCurrentPool
            .filter((candidate) => ruleMatchCovers(candidate, upcomingRule))
            .sort(sortByPriorityAndFromDesc)[0];
        const currentCandidate = exactCurrentCandidate ?? coverageCurrentCandidate;
        const currentPriceRaw = currentCandidate
            ? resolvePricingMeterPrice(currentCandidate, pricingTimeUtc, now).pricePerUnit
            : Number.NaN;
        const currentPrice = Number.isFinite(currentPriceRaw) ? currentPriceRaw : null;
        let trend: UpcomingPricingChange["trend"] = null;
        if (currentPrice != null) {
            if (nextPriceRaw > currentPrice) trend = "up";
            else if (nextPriceRaw < currentPrice) trend = "down";
            else trend = "flat";
        }
        // A flat price now can still hide a change in another time window, so
        // only treat the rule as unchanged when the whole schedule matches.
        // Window prices may be stored as numbers or strings. A missing price
        // (window ignored) must stay different from 0 (window free).
        const scheduleKey = (rule: any) =>
            JSON.stringify(
                (Array.isArray(rule?.time_windows) ? rule.time_windows : []).map((window: any) => ({
                    ...window,
                    price_per_unit: window?.price_per_unit == null ? null : Number(window.price_per_unit),
                })),
            );
        const unchanged =
            trend === "flat" &&
            Number(upcomingRule.price_per_unit) === Number(currentCandidate?.price_per_unit) &&
            JSON.stringify(upcomingRule.match ?? []) === JSON.stringify(currentCandidate?.match ?? []) &&
            scheduleKey(upcomingRule) === scheduleKey(currentCandidate);
        const change: UpcomingPricingChange = {
            sectionKey,
            title,
            subtitle,
            price: nextPriceRaw,
            currentPrice,
            unitLabel: unitLabel(
                classifyMeterWithEndpoint(upcomingRule.meter || "", upcomingRule.unit || "", endpoint).unit,
                upcomingRule.unit_size ?? 1,
            ),
            effectiveFrom: upcomingRule.effective_from,
            endpoint,
            trend,
        };
        return { change, unchanged };
    };
    for (const [groupKey, group] of grouped) {
        const currentRules = group.filter(isCurrentRule);
        const upcomingRules = group
            .filter((r) => {
                const from = toMs(r.effective_from);
                return from !== null && from > nowMs;
            })
            .sort((a, b) => {
                const aFrom = toMs(a.effective_from) ?? Infinity;
                const bFrom = toMs(b.effective_from) ?? Infinity;
                if (aFrom !== bFrom) return aFrom - bFrom;
                if (a.priority !== b.priority) return b.priority - a.priority;
                return 0;
            });
        const nextUpcoming = upcomingRules[0];

        // Show the first scheduled rule that actually changes the price. A
        // later version that repeats today's price is not an upcoming change.
        // Rules are sorted by start time, then priority. Skip a rule that an
        // earlier scheduled rule still outranks when it starts, because it
        // never takes effect then.
        const checked: any[] = [];
        for (const upcomingRule of upcomingRules) {
            const startMs = toMs(upcomingRule.effective_from) ?? Infinity;
            const outranked = checked.some((earlier) => {
                const earlierStart = toMs(earlier.effective_from) ?? Infinity;
                const earlierEnd = toMs(earlier.effective_to) ?? Infinity;
                if (earlierEnd <= startMs) return false;
                return earlierStart === startMs
                    ? earlier.priority >= upcomingRule.priority
                    : earlier.priority > upcomingRule.priority;
            });
            checked.push(upcomingRule);
            if (outranked) continue;
            const result = buildUpcomingChange(upcomingRule, currentRules);
            if (!result || result.unchanged) continue;
            upcomingChanges.push(result.change);
            break;
        }

        if (!currentRules.length) continue;

        const sorted = [...currentRules].sort(sortByPriorityAndFromDesc);
        const current = sorted[0];
        const currentPrice = resolvePricingMeterPrice(
            current,
            pricingTimeUtc,
            now,
        ).pricePerUnit;
        const currentFrom = toMs(current.effective_from) ?? -Infinity;

        let baseCandidates = currentRules.filter((r) => r.priority < current.priority);
        if (!baseCandidates.length) {
            baseCandidates = currentRules.filter((r) => {
                if (r.priority !== current.priority) return false;
                const from = toMs(r.effective_from) ?? -Infinity;
                return from < currentFrom;
            });
        }

        const base = [...baseCandidates]
            .sort((a, b) => {
                if (a.priority !== b.priority) return b.priority - a.priority;
                const aFrom = toMs(a.effective_from);
                const bFrom = toMs(b.effective_from);
                return (bFrom ?? -Infinity) - (aFrom ?? -Infinity);
            })
            .find((candidate) => {
                const candidatePrice = resolvePricingMeterPrice(
                    candidate,
                    pricingTimeUtc,
                    now,
                ).pricePerUnit;
                if (!Number.isFinite(candidatePrice) || !Number.isFinite(currentPrice)) {
                    return false;
                }
                return candidatePrice > currentPrice;
            });
        const scheduledBase =
            !base && nextUpcoming
                ? (() => {
                      const nextPrice = resolvePricingMeterPrice(
                          nextUpcoming,
                          pricingTimeUtc,
                          now,
                      ).pricePerUnit;
                      if (!Number.isFinite(nextPrice) || !Number.isFinite(currentPrice)) {
                          return null;
                      }
                      return nextPrice > currentPrice ? nextUpcoming : null;
                  })()
                : null;
        const endpoint = endpointForRule(current);
        const matchKey = JSON.stringify(current.match ?? []);
        const dedupeKey = `${current.meter}|${current.unit}|${current.unit_size}|${matchKey}`;
        entries.push({
            rule: current,
            base: base ?? scheduledBase ?? null,
            endpoint,
            groupKey,
            dedupeKey,
        });
    }

    if (upcomingChanges.length) {
        const seenUpcoming = new Set<string>();
        out.upcomingChanges = upcomingChanges
            .sort((a, b) => {
                const aFrom = new Date(a.effectiveFrom).getTime();
                const bFrom = new Date(b.effectiveFrom).getTime();
                if (aFrom !== bFrom) return aFrom - bFrom;
                return a.title.localeCompare(b.title);
            })
            .filter((row) => {
                const key = `${row.title}|${row.subtitle ?? ""}|${row.price}|${row.effectiveFrom}|${row.unitLabel}`;
                if (seenUpcoming.has(key)) return false;
                seenUpcoming.add(key);
                return true;
            });
    }

    const seen = new Set<string>();
    const filteredEntries = entries.filter((e) => {
        if (seen.has(e.dedupeKey)) return false;
        seen.add(e.dedupeKey);
        return true;
    });

    for (const entry of filteredEntries) {
        const r = entry.rule;
        const base = entry.base;
		const parsedMeter = parseMeter(r.meter || "", r.unit || "");
        const { dir, mod, unit } = classifyMeterWithEndpoint(
            r.meter || "",
            r.unit || "",
            entry.endpoint,
            r.modality,
            r.direction,
        );
        const unitSize = r.unit_size ?? 1;
        const price = resolvePricingMeterPrice(r, pricingTimeUtc, now).pricePerUnit;
        const per1M = perMillionIfTokens(unit, price, unitSize);
        const current = isCurrentWindow(r.effective_from, r.effective_to);
        const conds: Condition[] = Array.isArray(r.match)
            ? r.match.map((m: any) => ({ op: String(m.op ?? ""), path: String(m.path ?? ""), value: m.value, or_group: m.or_group, and_index: m.and_index }))
            : [];

        const basePriceRaw = base
            ? resolvePricingMeterPrice(base, pricingTimeUtc, now).pricePerUnit
            : Number.NaN;
        const basePrice = Number.isFinite(basePriceRaw) ? basePriceRaw : null;
        const effectiveToMs = toMs(r.effective_to);
        const currentPriority = Number(r.priority ?? Number.NaN);
        const basePriority = Number(base?.priority ?? Number.NaN);
        const hasPriorityOverride =
            Number.isFinite(currentPriority) &&
            Number.isFinite(basePriority) &&
            currentPriority !== basePriority;
        const hasFutureEnd = effectiveToMs != null && effectiveToMs > nowMs;
        const hasActiveDiscount =
            basePrice != null &&
            basePrice > price &&
            (hasFutureEnd || hasPriorityOverride);
        const displayBasePrice = hasActiveDiscount ? basePrice : null;
        const comparisonBaseUnitSize = base?.unit_size ?? unitSize;
        const comparisonKind: PriceComparisonKind | null = hasActiveDiscount ? "discount" : null;
        const comparisonDirection: PriceComparisonDirection =
            hasActiveDiscount ? "cheaper" : null;
        const basePer1M =
            displayBasePrice != null && unit === "token"
                ? perMillionIfTokens(
                    unit,
                    displayBasePrice,
                    comparisonBaseUnitSize
                )
                : null;
        const discountEndsAt = hasActiveDiscount && hasFutureEnd ? r.effective_to ?? null : null;

        // 1) token tiles (text/image/audio/video/embeddings/decisions)
        if (unit === "token" && ["text", "image", "audio", "video", "embeddings", "decisions"].includes(mod)) {
            const range = tokenRangeFromConditions(conds);
			const embeddingSourceLabel =
				mod === "embeddings" ? modalityLabel(parsedMeter.mod) : null;
            const baseLabel =
				embeddingSourceLabel ??
                cacheWriteScopeLabel(r.meter, conds) ??
                range ??
                conciseConditionLabel(conds);  // <-- FIX: show cache_ttl etc. instead of "All usage"
            // A price limited to one app must say so, whichever label describes the rest.
            const audience = audienceLabel(conds);
            const label = audience && !baseLabel.includes(`In ${audience}`)
                ? `${baseLabel} · In ${audience}`
                : baseLabel;
            const tier: TokenTier = {
                conditions: conds,
                meter: r.meter,
                timeWindows: r.time_windows ?? [],
                scheduledBasePer1M: perMillionIfTokens(unit, Number(r.price_per_unit), unitSize),
                per1M: per1M ?? 0,
                price,
                label,
                basePer1M: basePer1M ?? null,
                basePrice: displayBasePrice,
                comparisonKind,
                comparisonDirection,
                discountEndsAt,
                endpoint: entry.endpoint,
                effFrom: r.effective_from ?? null,
                effTo: r.effective_to ?? null,
                ruleId: r.id ?? null,
                isCurrent: current,
            };
            const push = (triple: TokenTriple | undefined, which: "in" | "cached" | "write" | "out") => {
                const t = triple ?? { in: [], cached: [], write: [], out: [] };
                t[which].push(tier);
                return t;
            };

            if (mod === "text") {
                if (dir === "input") out.textTokens = push(out.textTokens, "in");
                else if (dir === "cached") out.textTokens = push(out.textTokens, "cached");
                else if (dir === "output") out.textTokens = push(out.textTokens, "out");
                else if (dir === "cachewrite") out.textTokens = push(out.textTokens, "write");
            } else if (mod === "image") {
                if (dir === "input") out.imageTokens = push(out.imageTokens, "in");
                else if (dir === "cached") out.imageTokens = push(out.imageTokens, "cached");
                else if (dir === "output") out.imageTokens = push(out.imageTokens, "out");
                else if (dir === "cachewrite") out.imageTokens = push(out.imageTokens, "write");
            } else if (mod === "audio") {
                if (dir === "input") out.audioTokens = push(out.audioTokens, "in");
                else if (dir === "cached") out.audioTokens = push(out.audioTokens, "cached");
                else if (dir === "output") out.audioTokens = push(out.audioTokens, "out");
                else if (dir === "cachewrite") out.audioTokens = push(out.audioTokens, "write");
            } else if (mod === "video") {
                if (dir === "input") out.videoTokens = push(out.videoTokens, "in");
                else if (dir === "cached") out.videoTokens = push(out.videoTokens, "cached");
                else if (dir === "output") out.videoTokens = push(out.videoTokens, "out");
                else if (dir === "cachewrite") out.videoTokens = push(out.videoTokens, "write");
            } else if (mod === "embeddings") {
                if (dir === "input") out.embeddingTokens = push(out.embeddingTokens, "in");
                else if (dir === "cached") out.embeddingTokens = push(out.embeddingTokens, "cached");
                else if (dir === "output") out.embeddingTokens = push(out.embeddingTokens, "out");
                else if (dir === "cachewrite") out.embeddingTokens = push(out.embeddingTokens, "write");
            } else if (mod === "decisions") {
                if (dir === "input") out.decisionTokens = push(out.decisionTokens, "in");
                else if (dir === "cached") out.decisionTokens = push(out.decisionTokens, "cached");
                else if (dir === "output") out.decisionTokens = push(out.decisionTokens, "out");
                else if (dir === "cachewrite") out.decisionTokens = push(out.decisionTokens, "write");
            }
            continue;
        }

        // 2) image generation (per image, output)
        if (mod === "image" && dir === "output" && unit === "image") {
            const qualityCondition = conds.find(c => c.path.toLowerCase().includes("quality"));
            const resVals = extractResolutionLabels(conds);
            const quality = (qualityCondition?.value ?? (resVals.length ? "Standard" : "Unspecified")) as string;
            const resolution = resVals.length ? resVals.join(" • ") : "Any resolution";
            (out.imageGen ??= []);
            let q = out.imageGen.find(x => x.quality.toLowerCase() === String(quality).toLowerCase());
            if (!q) { q = { quality: String(quality), items: [] }; out.imageGen.push(q); }
            q.items.push({
                label: String(resolution),
                price,
                unitQuantity: unitSize,
                basePrice: displayBasePrice,
                comparisonKind,
                comparisonDirection,
                discountEndsAt,
            });
            continue;
        }

        // 3) video generation per time
        if (mod === "video" && dir === "output" && (unit === "second" || unit === "minute" || unit === "video")) {
            const res = extractResolutionLabels(conds);
            const durations = extractVideoDurationLabels(conds);
            const audioMode = extractVideoAudioMode(conds);
            const audioHintCondition = conds.find((c) =>
                String(c.path ?? "").toLowerCase().includes("audio")
            );
            const audioHintLabel =
                audioMode == null && audioHintCondition
                    ? conciseConditionLabel([audioHintCondition], { prefer: ["audio"] })
                    : null;
            let labels: string[] = [];
            if (res.length > 0 && durations.length > 0) {
                labels = res.flatMap((resolution) =>
                    durations.map((duration) => `${resolution} - ${duration}`)
                );
            } else if (res.length > 0) {
                labels = res;
            } else if (durations.length > 0) {
                labels = durations;
            } else {
                labels = ["Any resolution"];
            }
            const normalizedDuration =
                unit === "second" || unit === "minute"
                    ? normalizeTablePriceRate(price, unitLabel(unit, unitSize), unit, unitSize)
                    : null;
            const normalizedBaseDuration =
                normalizedDuration && displayBasePrice != null
                    ? normalizeTablePriceRate(
                        displayBasePrice,
                        unitLabel(unit, comparisonBaseUnitSize),
                        unit,
                        comparisonBaseUnitSize,
                    )
                    : null;
            for (const label of labels) {
                const rowLabel = audioHintLabel ? `${label} - ${audioHintLabel}` : label;
                (out.videoGen ??= []).push({
                    resolution: rowLabel,
                    unit: normalizedDuration ? "minute" : unit,
                    unitQuantity: normalizedDuration ? 1 : unitSize,
                    unitLabel: normalizedDuration?.unitLabel ?? unitLabel(unit, unitSize),
                    price: normalizedDuration?.price ?? price,
                    audioMode,
                    basePrice: normalizedBaseDuration?.price ?? displayBasePrice,
                    comparisonKind,
                    comparisonDirection,
                    discountEndsAt,
                });
            }
            continue;
        }

        // 4) media inputs (per image / per second)
        if (
            (dir === "input" &&
                (((mod === "image" || mod === "video") && unit === "pixel") ||
                    (mod === "image" && unit === "image") ||
                    ((mod === "audio" || mod === "video") &&
                        (unit === "second" || unit === "minute")) ||
                    (mod === "audio" && unit === "character" && conds.length === 0)))
        ) {
            const label = conciseConditionLabel(conds);
            const normalizedDuration =
                unit === "second" || unit === "minute"
                    ? normalizeTablePriceRate(price, unitLabel(unit, unitSize), unit, unitSize)
                    : null;
            const normalizedBaseDuration =
                normalizedDuration && displayBasePrice != null
                    ? normalizeTablePriceRate(
                        displayBasePrice,
                        unitLabel(unit, comparisonBaseUnitSize),
                        unit,
                        comparisonBaseUnitSize,
                    )
                    : null;
            (out.mediaInputs ??= []).push({
                label,
                price: normalizedDuration?.price ?? price,
                unit: normalizedDuration ? "minute" : unit,
                unitQuantity: normalizedDuration ? 1 : unitSize,
                unitLabel: normalizedDuration?.unitLabel ?? unitLabel(unit, unitSize),
                mod:
                    unit === "character"
                        ? "text"
                        : mod === "audio"
                        ? "audio"
                        : mod === "image"
                            ? "image"
                            : "video",
                basePrice: normalizedBaseDuration?.price ?? displayBasePrice,
                comparisonKind,
                comparisonDirection,
                discountEndsAt,
                endpoint: entry.endpoint,
                ruleId: r.id ?? null,
                isCurrent: current,
            });
            continue;
        }

        // 5) requests (per call/request)
        if (isThreeDBaseMeter(r.meter) || isThreeDAddon(r.meter) || (unit === "call" && (r.meter || "").toLowerCase().includes("request"))) {
            const label = conciseConditionLabel(conds);
            const billingUnit = r.unit?.trim().toLowerCase();
            const displayUnit = r.display_unit?.trim() ||
                (billingUnit === "view" || billingUnit === "generation" ? billingUnit : null);
            const tier: TokenTier = {
                per1M: 0, // Not applicable for requests
                price,
                label,
                meter: r.meter ?? null,
                // Some request meters count another unit (Cohere rerank bills search units of up to
                // 100 documents); a display unit that names it wins over "per request".
                unitLabel: displayUnit && !/request/i.test(displayUnit)
                    ? namedRequestUnitLabel(displayUnit, unitSize)
                    : requestUnitLabel(unitSize),
                unitSize,
                basePer1M: null,
                basePrice: displayBasePrice,
                comparisonKind,
                comparisonDirection,
                discountEndsAt,
                endpoint: entry.endpoint,
                effFrom: r.effective_from ?? null,
                effTo: r.effective_to ?? null,
                ruleId: r.id ?? null,
                isCurrent: current,
            };
            (out.requests ??= []).push(tier);
            continue;
        }

        // 6) everything else → Advanced
        out.otherRules.push({
            meter: r.meter || "—",
            displayLabel: r.display_label ?? null,
            modality: mod,
            direction: dir,
            unit,
            unitQuantity: unitSize,
            unitLabel: unit === "unknown" && r.display_unit
                ? /^per\s/i.test(r.display_unit)
                    ? r.display_unit
                    : /^\d/.test(r.display_unit.trim()) || Number(unitSize) === 1
                        ? `Per ${r.display_unit}`
                        : `Per ${unitSize} ${r.display_unit}`
                : unitLabel(unit, unitSize),
            price,
            basePrice: displayBasePrice,
            comparisonKind,
            comparisonDirection,
            discountEndsAt,
            endpoint: entry.endpoint,
            ruleId: r.id ?? null,
            conditions: conds.length ? conds : null,
        });
    }

    // Sorts
    const sortTiers = (tt?: TokenTriple) => {
        if (!tt) return;
        const s = (arr: TokenTier[]) => arr.sort(compareTokenTiers);
        s(tt.in); s(tt.cached); s(tt.write); s(tt.out);
    };
    sortTiers(out.textTokens);
    sortTiers(out.imageTokens);
    sortTiers(out.audioTokens);
    sortTiers(out.videoTokens);
    sortTiers(out.embeddingTokens);
    sortTiers(out.decisionTokens);
    out.imageGen?.forEach((q) => q.items.sort((a, b) => a.label.localeCompare(b.label)));
    out.imageGen?.sort((a, b) => {
        const ra = qualityRank(a.quality), rb = qualityRank(b.quality);
        if (ra !== rb) return ra - rb;
        const mina = Math.min(...a.items.map((i) => i.price));
        const minb = Math.min(...b.items.map((i) => i.price));
        return mina - minb;
    });
    out.videoGen?.sort((a, b) => a.resolution.localeCompare(b.resolution));
    out.mediaInputs?.sort((a, b) => a.price - b.price);
    out.requests?.sort((a, b) => Number(isThreeDAddon(a.meter)) - Number(isThreeDAddon(b.meter)) || a.price - b.price);

    return out;
}

function createTablePriceCandidate(args: {
    key: string;
    label: string;
    modality: Modality;
    isPrimary?: boolean;
    isUsage?: boolean;
    price: number;
    unitLabel: string;
    unit?: UnitClass;
    unitQuantity?: number | null;
}): ProviderTablePriceCandidate {
    const normalizedRate = normalizeTablePriceRate(
        args.price,
        args.unitLabel,
        args.unit,
        args.unitQuantity,
    );
    return {
        key: args.key,
        label: args.label,
        modality: args.modality,
        isPrimary: args.isPrimary ?? true,
        ...(args.isUsage ? { isUsage: true } : {}),
        price: normalizedRate.price,
        formattedPrice:
            normalizedRate.formattedPrice ??
            (normalizedRate.price === 0 ? "Free" : formatUsdExact(normalizedRate.price) ?? "—"),
        unitLabel: normalizedRate.unitLabel,
        unitShortLabel: formatTableUnitShortLabel(normalizedRate.unitLabel),
        sortValue: normalizedRate.sortValue,
    };
}

function normalizeTablePriceRate(
    price: number,
    label: string,
    unit?: UnitClass,
    unitQuantity?: number | null,
) {
    if (unit === "usd") {
        return {
            price,
            unitLabel: "Provider-reported cost",
            formattedPrice: "Pass-through",
            sortValue: null,
        };
    }

    const durationMatch = label
        .trim()
        .toLowerCase()
        .match(/^per(?:\s+([0-9.,]+))?\s+(seconds?|minutes?|hours?)$/);
    if (durationMatch) {
        const quantity = Number((durationMatch[1] ?? "1").replace(/,/g, ""));
        if (Number.isFinite(quantity) && quantity > 0) {
            const durationUnit = durationMatch[2] ?? "seconds";
            const seconds = durationUnit.startsWith("hour")
                ? quantity * 3600
                : durationUnit.startsWith("minute")
                    ? quantity * 60
                    : quantity;
            const normalizedPrice = (price / seconds) * 60;
            return {
                price: normalizedPrice,
                unitLabel: "Per minute",
                sortValue: normalizedPrice,
            };
        }
    }

    const quantityMatch = label
        .trim()
        .toLowerCase()
        .match(/^per(?:\s+([0-9.,]+)\s*([km])?)?\s+(.+)$/);
    const labelQuantity = Number((quantityMatch?.[1] ?? "1").replace(/,/g, ""));
    const labelMultiplier = quantityMatch?.[2] === "m"
        ? 1_000_000
        : quantityMatch?.[2] === "k"
            ? 1_000
            : 1;
    const quantity = Number(unitQuantity) > 0
        ? Number(unitQuantity)
        : labelQuantity * labelMultiplier;
    if (!Number.isFinite(quantity) || quantity <= 0) {
        return { price, unitLabel: label, sortValue: price };
    }

    const millionScaleLabels: Partial<Record<UnitClass, string>> = {
        byte: "Per 1M bytes",
        character: "Per 1K characters",
        pixel: "Per 1M pixels",
    };
    const millionScaleLabel = unit ? millionScaleLabels[unit] : null;
    if (millionScaleLabel) {
        const normalizedPrice = (price / quantity) * (unit === "character" ? 1_000 : 1_000_000);
        return {
            price: normalizedPrice,
            unitLabel: millionScaleLabel,
            sortValue: normalizedPrice,
        };
    }

    const itemLabels: Partial<Record<UnitClass, string>> = {
        image: "Per image",
        video: "Per video",
        page: "Per page",
        call: "Per request",
        frame: "Per frame",
        message: "Per message",
        credit: "Per credit",
    };
    const itemLabel = unit ? itemLabels[unit] : null;
    if (itemLabel) {
        const normalizedPrice = price / quantity;
        return {
            price: normalizedPrice,
            unitLabel: itemLabel,
            sortValue: normalizedPrice,
        };
    }

    return {
        price,
        unitLabel: label,
        sortValue: price,
    };
}

function sortTablePriceCandidates(
    candidates: ProviderTablePriceCandidate[],
): ProviderTablePriceCandidate[] {
    return candidates.sort((a, b) => {
        if (a.sortValue == null && b.sortValue == null) return 0;
        if (a.sortValue == null) return 1;
        if (b.sortValue == null) return -1;
        return a.sortValue - b.sortValue;
    });
}

export type ProviderTablePriceDirection =
    | "input"
    | "output"
    | "cached"
    | "cachewrite";

export type ProviderTablePriceColumn = {
    groupedModalities?: Modality[];
    key: string;
    direction: ProviderTablePriceDirection;
    modality: Modality;
    /** A "Usage" column: time-billed session prices, or the per-unit price of a route with no other price. */
    usage?: boolean;
    label: string;
    unitLabel: string;
    headerUnitLabel: string;
};

const PROVIDER_TABLE_PRICE_DIRECTIONS: ProviderTablePriceDirection[] = [
    "input",
    "output",
    "cached",
    "cachewrite",
];

function getBaseTokenTier(tiers?: TokenTier[] | null): TokenTier | null {
	const activeTiers = (tiers ?? []).filter((tier) => tier.isCurrent);
	return activeTiers[0] ?? tiers?.[0] ?? null;
}

export function getProviderTablePriceCandidates(
    sections: ProviderSections,
    direction: ProviderTablePriceDirection,
    options: { skipRequestFallback?: boolean } = {},
): ProviderTablePriceCandidate[] {
    const candidates: ProviderTablePriceCandidate[] = [];
    const pushTokenCandidate = (
        modality: "text" | "audio" | "image" | "video" | "embeddings" | "decisions",
        tiers?: TokenTier[] | null,
        isPrimary = true,
    ) => {
		const tier = getBaseTokenTier(tiers);
		if (!tier) return;
		candidates.push(
			createTablePriceCandidate({
                key: `${direction}-${modality}-tokens`,
                label: modality,
                modality,
                isPrimary,
                price: tier.per1M,
				unitLabel: "Per 1M tokens",
			}),
		);
    };

    if (direction === "cached") {
        pushTokenCandidate("text", sections.textTokens?.cached);
        pushTokenCandidate("decisions", sections.decisionTokens?.cached);
        pushTokenCandidate("embeddings", sections.embeddingTokens?.cached);
        pushTokenCandidate("image", sections.imageTokens?.cached, false);
        pushTokenCandidate("audio", sections.audioTokens?.cached, false);
        pushTokenCandidate("video", sections.videoTokens?.cached, false);
    } else if (direction === "cachewrite") {
        pushTokenCandidate("text", sections.textTokens?.write);
        pushTokenCandidate("decisions", sections.decisionTokens?.write);
        pushTokenCandidate("embeddings", sections.embeddingTokens?.write);
        pushTokenCandidate("image", sections.imageTokens?.write, false);
        pushTokenCandidate("audio", sections.audioTokens?.write, false);
        pushTokenCandidate("video", sections.videoTokens?.write, false);
    } else if (direction === "input") {
        pushTokenCandidate("text", sections.textTokens?.in);
        pushTokenCandidate("decisions", sections.decisionTokens?.in);
        pushTokenCandidate("embeddings", sections.embeddingTokens?.in);

        const textInputs = sections.mediaInputs
            ?.filter((row) => row.mod === "text" && row.isCurrent)
            .map((row, index) =>
                createTablePriceCandidate({
                    key: `input-text-${index}`,
                    label: "audio",
                    modality: "audio",
                    price: row.price,
                    unitLabel: row.unitLabel,
                    unit: row.unit,
                    unitQuantity: row.unitQuantity,
                }),
            ) ?? [];
        sortTablePriceCandidates(textInputs);
        candidates.push(...textInputs);

        const imageInputs = sections.mediaInputs
            ?.filter((row) => row.mod === "image" && row.isCurrent)
            .map((row, index) =>
                createTablePriceCandidate({
                    key: `input-image-${index}`,
                    label: "image",
                    modality: "image",
                    price: row.price,
                    unitLabel: row.unitLabel,
                    unit: row.unit,
                    unitQuantity: row.unitQuantity,
                }),
            ) ?? [];
        sortTablePriceCandidates(imageInputs);
        candidates.push(...imageInputs);

        const videoInputs = sections.mediaInputs
            ?.filter((row) => row.mod === "video" && row.isCurrent)
            .map((row, index) =>
                createTablePriceCandidate({
                    key: `input-video-${index}`,
                    label: "video",
                    modality: "video",
                    price: row.price,
                    unitLabel: row.unitLabel,
                    unit: row.unit,
                    unitQuantity: row.unitQuantity,
                }),
            ) ?? [];
        sortTablePriceCandidates(videoInputs);
        candidates.push(...videoInputs);

        const audioInputs = sections.mediaInputs
            ?.filter((row) => row.mod === "audio" && row.isCurrent)
            .map((row, index) =>
                createTablePriceCandidate({
                    key: `input-audio-${index}`,
                    label: "audio",
                    modality: "audio",
                    price: row.price,
                    unitLabel: row.unitLabel,
                    unit: row.unit,
                    unitQuantity: row.unitQuantity,
                }),
            ) ?? [];
        sortTablePriceCandidates(audioInputs);
        candidates.push(...audioInputs);

        pushTokenCandidate("image", sections.imageTokens?.in);
        pushTokenCandidate("audio", sections.audioTokens?.in);
        pushTokenCandidate("video", sections.videoTokens?.in);
    } else {
        pushTokenCandidate("text", sections.textTokens?.out);
        pushTokenCandidate("decisions", sections.decisionTokens?.out);
        pushTokenCandidate("embeddings", sections.embeddingTokens?.out);

        const imageOutputs = sections.imageGen
            ?.flatMap((row) =>
                row.items.map((item, index) =>
                    createTablePriceCandidate({
                        key: `output-image-${row.quality}-${index}`,
                        label: "image",
                        modality: "image",
                        price: item.price,
                        unitLabel: "Per image",
                        unit: "image",
                        unitQuantity: item.unitQuantity,
                    }),
                ),
            ) ?? [];
        sortTablePriceCandidates(imageOutputs);
        candidates.push(...imageOutputs);

        const videoOutputs = sections.videoGen
            ?.map((row, index) =>
                createTablePriceCandidate({
                    key: `output-video-${index}`,
                    label: row.audioMode
                        ? `${row.resolution} · ${row.audioMode === "with-audio" ? "With audio" : "Without audio"}`
                        : row.resolution,
                    modality: "video",
                    price: row.price,
                    unitLabel: row.unitLabel,
                    unit: row.unit,
                    unitQuantity: row.unitQuantity,
                }),
            ) ?? [];
        sortTablePriceCandidates(videoOutputs);
        candidates.push(...videoOutputs);

        pushTokenCandidate("image", sections.imageTokens?.out);
        pushTokenCandidate("audio", sections.audioTokens?.out);
        pushTokenCandidate("video", sections.videoTokens?.out);
    }

    const fallbackRules = (sections.otherRules ?? [])
        // A discounted standby rate only applies while a session is paused, so it never stands for the model's price.
        .filter((row) => !row.meter.startsWith("standby_"))
        .map((row, index) => ({
            row,
            index,
            parsed: classifyMeterWithEndpoint(row.meter, row.unit, row.endpoint, row.modality, row.direction),
        }))
        .filter(({ parsed }) =>
            parsed.dir === direction ||
            (direction === "input" && parsed.dir === "other"),
        )
        .map(({ row, index, parsed }) => {
            // Time-billed prices with no input/output split (such as a voice session billed per
            // minute) are the model's headline price, so they get their own "Usage" column.
            const isUsage =
                direction === "input" &&
                parsed.dir === "other" &&
                parsed.mod !== "other" &&
                (parsed.unit === "minute" || parsed.unit === "second");
            return createTablePriceCandidate({
                key: `${direction}-usage-${index}`,
                label: parsed.mod === "other" ? "usage" : parsed.mod,
                modality: parsed.mod,
                isPrimary:
                    isUsage ||
                    (parsed.dir === direction &&
                        parsed.mod !== "other" &&
                        parsed.unit !== "call" &&
                        parsed.unit !== "usd"),
                isUsage,
                price: row.price,
                unitLabel: row.unitLabel,
                unit: row.unit,
                unitQuantity: row.unitQuantity,
            });
        });
    sortTablePriceCandidates(fallbackRules);
    candidates.push(...fallbackRules);

    if (direction === "input") {
        const currentRequests = (sections.requests ?? []).filter((tier) => tier.isCurrent && !isThreeDAddon(tier.meter));
        // A per-request price is the headline price only when the route has no other price to show
        // (rerankers, music clips, Decisions): it then fills the "Usage" column instead of nothing.
        const requestOnly =
            !options.skipRequestFallback &&
            currentRequests.length > 0 &&
            PROVIDER_TABLE_PRICE_DIRECTIONS.every((other) =>
                !getProviderTablePriceCandidates(sections, other, { skipRequestFallback: true })
                    .some((candidate) => candidate.isPrimary),
            );
        const requestCandidates = currentRequests
            .map((tier, index) =>
                createTablePriceCandidate({
                    key: `input-request-${index}`,
                    label: "request",
                    modality: "other",
                    isPrimary: requestOnly,
                    isUsage: requestOnly,
                    price: tier.price,
                    unitLabel: tier.unitLabel ?? "Per request",
                    // Only a true per-request label normalises to "Per request"; keep a named unit such as "search unit".
                    unit: /request/i.test(tier.unitLabel ?? "request") ? "call" : undefined,
                    unitQuantity: tier.unitSize,
                }),
            );
        sortTablePriceCandidates(requestCandidates);
        candidates.push(...requestCandidates);
    }

    return candidates;
}

const PROVIDER_TABLE_PRICE_DIRECTION_LABELS: Record<ProviderTablePriceDirection, string> = {
    input: "Input",
    output: "Output",
    cached: "Cache Read",
    cachewrite: "Cache Write",
};

const PROVIDER_TABLE_MODALITY_ORDER: Modality[] = [
    "text",
    "image",
    "audio",
    "video",
    "embeddings",
    "decisions",
    "multimodal",
    "other",
];

const PROVIDER_TABLE_UNIT_ORDER = [
    "Per 1M tokens",
    "Per 1K characters",
    "Per 1M bytes",
    "Per 1M pixels",
    "Per minute",
    "Per request",
    "Per page",
    "Per image",
    "Per video",
    "Per frame",
    "Per message",
    "Per credit",
    "Provider-reported cost",
];

export function formatProviderTableHeaderUnit(unitLabelValue: string): string {
    if (unitLabelValue === "Provider-reported cost") return "Pass-through";
    const match = unitLabelValue.trim().match(/^per\s+(?:(\d+(?:\.\d+)?[KM]|\d[\d,.]*)\s+)?(.+)$/i);
    if (!match) return unitLabelValue;
    const quantity = match[1] ?? "";
    const unit = match[2].toLowerCase();
    if (quantity === "1M" && unit === "tokens") return "$/1M";
    if (quantity === "1M" && unit === "pixels") return "$/MP";
    if (quantity === "1K" && unit === "characters") return "$/1K Chars";
    const shortUnit = unit === "minute" ? "min" : unit === "second" ? "sec" : unit;
    return `$/` + (quantity ? `${quantity} ${shortUnit}` : shortUnit);
}

export function buildProviderTablePriceColumns(
    sectionsByOffering: ProviderSections[],
): ProviderTablePriceColumn[] {
    const candidatesByDirection = new Map<
        ProviderTablePriceDirection,
        ProviderTablePriceCandidate[]
    >();
    for (const direction of PROVIDER_TABLE_PRICE_DIRECTIONS) {
        candidatesByDirection.set(
            direction,
            sectionsByOffering.flatMap((sections) =>
                getProviderTablePriceCandidates(sections, direction)
                    .filter((candidate) => candidate.isPrimary),
            ),
        );
    }
    const visibleModalities = new Set(
        Array.from(candidatesByDirection.values())
            .flat()
            .map((candidate) => candidate.modality)
            .filter((modality) => modality !== "other"),
    );
    const showModality = visibleModalities.size > 1;

    let columns: ProviderTablePriceColumn[] = PROVIDER_TABLE_PRICE_DIRECTIONS.flatMap((direction) => {
        const columnKeys = new Map<string, { modality: Modality; unitLabel: string; usageOnly: boolean }>();
        for (const candidate of candidatesByDirection.get(direction) ?? []) {
            const key = `${candidate.modality}:${candidate.unitLabel}`;
            const isUsage = candidate.isUsage === true;
            columnKeys.set(key, {
                modality: candidate.modality,
                unitLabel: candidate.unitLabel,
                usageOnly: (columnKeys.get(key)?.usageOnly ?? true) && isUsage,
            });
        }
        return Array.from(columnKeys.values())
            .sort((left, right) => {
                const leftModalityRank = PROVIDER_TABLE_MODALITY_ORDER.indexOf(left.modality);
                const rightModalityRank = PROVIDER_TABLE_MODALITY_ORDER.indexOf(right.modality);
                if (leftModalityRank !== rightModalityRank) {
                    return leftModalityRank - rightModalityRank;
                }
                const leftRank = PROVIDER_TABLE_UNIT_ORDER.indexOf(left.unitLabel);
                const rightRank = PROVIDER_TABLE_UNIT_ORDER.indexOf(right.unitLabel);
                if (leftRank !== rightRank) {
                    return (leftRank < 0 ? 999 : leftRank) - (rightRank < 0 ? 999 : rightRank);
                }
                return left.unitLabel.localeCompare(right.unitLabel);
            })
            .map(({ modality, unitLabel, usageOnly }) => ({
                key: `${direction}:${modality}:${unitLabel}`,
                direction,
                ...(usageOnly ? { usage: true } : {}),
                // The page replaces a usage column's label with the translated "Usage" message.
                label: usageOnly
                    ? "Usage"
                    : showModality
                    ? `${modalityLabel(modality) ?? "Usage"} ${PROVIDER_TABLE_PRICE_DIRECTION_LABELS[direction]}`
                    : PROVIDER_TABLE_PRICE_DIRECTION_LABELS[direction],
                unitLabel,
                headerUnitLabel: formatProviderTableHeaderUnit(unitLabel),
                modality,
            }));
    });

    const inputColumns = columns.filter((column) =>
        column.direction === "input" && column.unitLabel === "Per 1M tokens" &&
        ["text", "image", "audio", "video"].includes(column.modality),
    );
    const inputModalities = inputColumns.map((column) => column.modality);
    const canGroupInputs = inputColumns.length > 1 && !columns.some((column) =>
        column.direction === "input" && inputModalities.includes(column.modality) &&
        column.unitLabel !== "Per 1M tokens",
    ) && sectionsByOffering.every((sections) => {
        const profiles = inputModalities.map((modality) => {
            const triples = {
                text: sections.textTokens, image: sections.imageTokens,
                audio: sections.audioTokens, video: sections.videoTokens,
            };
            const tiers = triples[modality as keyof typeof triples]?.in;
            if (!tiers?.length) return null;
            if (tiers.some((tier) => !Number.isFinite(tier.per1M))) return undefined;
            // Compare complete profiles, not the cheapest displayed or rounded price.
            return JSON.stringify(tiers.map((tier) => ({
                per1M: tier.per1M, basePer1M: tier.basePer1M ?? null,
                label: tier.label, conditions: tier.conditions ?? [],
                timeWindows: tier.timeWindows ?? [],
                scheduledBasePer1M: tier.scheduledBasePer1M ?? tier.per1M,
                comparisonKind: tier.comparisonKind ?? null,
                comparisonDirection: tier.comparisonDirection ?? null,
                discountEndsAt: tier.discountEndsAt ?? null,
                effFrom: tier.effFrom ?? null, effTo: tier.effTo ?? null,
                isCurrent: tier.isCurrent,
            })).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))));
        });
        const knownProfiles = profiles.filter((profile) => profile !== null && profile !== undefined);
        return !profiles.includes(undefined) && knownProfiles.every((profile) => profile === knownProfiles[0]);
    });
    if (canGroupInputs) {
        const grouped: ProviderTablePriceColumn = {
            ...inputColumns[0]!, key: `input:${inputModalities.join("+")}:Per 1M tokens`,
            modality: "multimodal", label: "Input", groupedModalities: inputModalities,
        };
        columns = [grouped, ...columns.filter((column) => !inputColumns.includes(column))];
    }

    if (!showModality) return columns;
    const multimodalDirectionOrder: ProviderTablePriceDirection[] = [
        "input",
        "cached",
        "cachewrite",
        "output",
    ];
    return columns.sort((left, right) => {
        if (left.groupedModalities) return -1;
        if (right.groupedModalities) return 1;
        const modalityDelta =
            PROVIDER_TABLE_MODALITY_ORDER.indexOf(left.modality) -
            PROVIDER_TABLE_MODALITY_ORDER.indexOf(right.modality);
        if (modalityDelta !== 0) return modalityDelta;
        return (
            multimodalDirectionOrder.indexOf(left.direction) -
            multimodalDirectionOrder.indexOf(right.direction)
        );
    });
}

export function buildProviderTablePriceSummaryForColumn(
    sections: ProviderSections,
    column: ProviderTablePriceColumn,
): ProviderTablePriceSummary {
    const candidates = sortTablePriceCandidates(
        getProviderTablePriceCandidates(sections, column.direction)
            .filter((candidate) =>
                (column.groupedModalities?.includes(candidate.modality) ?? candidate.modality === column.modality) &&
                candidate.isPrimary &&
                candidate.unitLabel === column.unitLabel,
            ),
    );
    const primary = candidates[0]
        ? column.groupedModalities
            ? { ...candidates[0], modality: "multimodal" as const, label: [...new Set(candidates.map((candidate) => modalityLabel(candidate.modality)))].join(", ") }
            : candidates[0]
        : null;
    const highest = candidates.at(-1) ?? null;
    const secondary = primary && highest && primary.formattedPrice !== highest.formattedPrice
        ? highest
        : null;
    return {
        primary,
        secondary,
        extraCount: column.groupedModalities ? 0 : Math.max(candidates.length - (secondary ? 2 : primary ? 1 : 0), 0),
        sortValue: primary?.sortValue ?? null,
    };
}

export function buildProviderTablePriceSummary(
    sections: ProviderSections,
    direction: ProviderTablePriceDirection,
): ProviderTablePriceSummary {
    const candidates = getProviderTablePriceCandidates(sections, direction);
    const primary = candidates[0] ?? null;
    const secondary = candidates[1] ?? null;
    return {
        primary,
        secondary,
        extraCount: Math.max(candidates.length - (secondary ? 2 : primary ? 1 : 0), 0),
        sortValue: primary?.sortValue ?? null,
    };
}

export function getAvailableProviderTablePriceDirections(
    sectionsByOffering: ProviderSections[],
): ProviderTablePriceDirection[] {
    return PROVIDER_TABLE_PRICE_DIRECTIONS.filter((direction) =>
        sectionsByOffering.some(
            (sections) => buildProviderTablePriceSummary(sections, direction).primary !== null,
        ),
    );
}

/* ---------- pricing calculator helpers ---------- */

export interface PricingMeter {
    meter: string;
    unit: string;
    unit_size: number;
    price_per_unit: string;
    currency: string;
    conditions?: any[];
    billing_timestamp_basis?: PricingTimestampBasis;
    time_windows?: PricingTimeWindow[];
}

export type PricingTimestampBasis =
    | "request_start"
    | "provider_accept"
    | "completion"
    | "unknown";

export type PricingTimeWindow = {
    label: string;
    timezone: "UTC";
    days_of_week?: Array<"mon" | "tue" | "wed" | "thu" | "fri" | "sat" | "sun">;
    start_time: string;
    end_time: string;
    price_per_unit?: string | number | null;
    priority?: number | null;
};

export type ResolvedPricingMeterPrice = {
    pricePerUnit: number;
    pricePerUnitRaw: string;
    timeWindow: PricingTimeWindow | null;
};

function parseUtcMinute(value: unknown): number | null {
    if (typeof value !== "string") return null;
    const match = value.match(/^([01]\d|2[0-3]):([0-5]\d)$/);
    if (!match) return null;
    return Number(match[1]) * 60 + Number(match[2]);
}

function isMinuteInsideWindow(minute: number, startMinute: number, endMinute: number): boolean {
    if (startMinute === endMinute) return false;
    if (startMinute < endMinute) return minute >= startMinute && minute < endMinute;
    return minute >= startMinute || minute < endMinute;
}

const UTC_DAY_KEYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as const;

export function formatUtcPricingMinute(value: Date | number): string {
    const date = value instanceof Date ? value : new Date(value);
    if (!Number.isFinite(date.getTime())) return "00:00";
    return `${String(date.getUTCHours()).padStart(2, "0")}:${String(date.getUTCMinutes()).padStart(2, "0")}`;
}

export function resolvePricingMeterPrice(
    meter: Pick<PricingMeter, "price_per_unit" | "time_windows">,
    pricingTimeUtc?: string | null,
    pricingDate: Date | number = new Date(),
): ResolvedPricingMeterPrice {
    const basePrice = String(meter.price_per_unit ?? "0");
    const utcMinute = parseUtcMinute(pricingTimeUtc);
    const windows = Array.isArray(meter.time_windows) ? meter.time_windows : [];
    const date = pricingDate instanceof Date ? pricingDate : new Date(pricingDate);
    const utcDay = Number.isFinite(date.getTime()) ? UTC_DAY_KEYS[date.getUTCDay()] : null;

    if (utcMinute !== null && windows.length > 0) {
        const matched = windows
            .map((window, index) => ({ window, index }))
            .filter(({ window }) => {
                if (!window || window.timezone !== "UTC") return false;
                if (window.days_of_week?.length && (!utcDay || !window.days_of_week.includes(utcDay))) {
                    return false;
                }
                if (window.price_per_unit === undefined || window.price_per_unit === null) {
                    return false;
                }
                const startMinute = parseUtcMinute(window.start_time);
                const endMinute = parseUtcMinute(window.end_time);
                if (startMinute === null || endMinute === null) return false;
                return isMinuteInsideWindow(utcMinute, startMinute, endMinute);
            })
            .sort((a, b) =>
                Number(b.window.priority ?? 0) - Number(a.window.priority ?? 0) ||
                a.index - b.index
            )[0]?.window ?? null;

        if (matched) {
            const matchedPrice = String(matched.price_per_unit ?? basePrice);
            return {
                pricePerUnit: parseFloat(matchedPrice) || 0,
                pricePerUnitRaw: matchedPrice,
                timeWindow: matched,
            };
        }
    }

    return {
        pricePerUnit: parseFloat(basePrice) || 0,
        pricePerUnitRaw: basePrice,
        timeWindow: null,
    };
}

export function calculateDailyAveragePricingMeterPrice(
    meter: Pick<PricingMeter, "price_per_unit" | "time_windows">
): number {
    let total = 0;
    const referenceMonday = Date.parse("2026-01-05T00:00:00Z");
    const minutesPerWeek = 7 * 24 * 60;
    for (let minute = 0; minute < minutesPerWeek; minute += 1) {
        const minuteOfDay = minute % (24 * 60);
        const clock = `${String(Math.floor(minuteOfDay / 60)).padStart(2, "0")}:${String(minuteOfDay % 60).padStart(2, "0")}`;
        total += resolvePricingMeterPrice(meter, clock, referenceMonday + minute * 60_000).pricePerUnit;
    }
    return total / minutesPerWeek;
}

export function getUtcPricingScheduleTimes(
    windows: PricingTimeWindow[]
): string[] {
    return [...new Set([
        "00:00",
        ...windows.flatMap((window) => [window.start_time, window.end_time]),
    ])].filter((time) => parseUtcMinute(time) !== null).sort();
}

export function formatPricingTimeWindow(window: PricingTimeWindow): string {
    return `${window.label} ${window.start_time}-${window.end_time} UTC`;
}

/**
 * Calculate the cost for a given quantity of usage
 */
export function calculateCost(
    quantity: number,
    meter: Pick<PricingMeter, "unit_size" | "price_per_unit" | "time_windows">,
    pricingTimeUtc?: string | null
): number {
    const unitSize = Number(meter.unit_size) > 0 ? Number(meter.unit_size) : 1;
    const billableUnits = Math.max(0, quantity) / unitSize;
    const { pricePerUnit } = resolvePricingMeterPrice(meter, pricingTimeUtc);
    return billableUnits * pricePerUnit;
}

/**
 * Inverse calculation: given a budget, how many units can you get?
 */
export function calculateUnits(
    budget: number,
    meter: Pick<PricingMeter, "unit_size" | "price_per_unit" | "time_windows">,
    pricingTimeUtc?: string | null
): number {
    const { pricePerUnit } = resolvePricingMeterPrice(meter, pricingTimeUtc);
    const unitSize = meter.unit_size || 1;
	if (pricePerUnit === 0) return Number.POSITIVE_INFINITY;
    return (budget / pricePerUnit) * unitSize;
}

/**
 * Format numbers with K/M/B/T/Q suffixes
 */
export function formatQuantity(n: number, unlimitedLabel = "Unlimited"): string {
	if (n === Number.POSITIVE_INFINITY) return unlimitedLabel;
    if (n >= 1_000_000_000_000_000) return `${(n / 1_000_000_000_000_000).toFixed(1)}Q`;
    if (n >= 1_000_000_000_000) return `${(n / 1_000_000_000_000).toFixed(1)}T`;
    if (n >= 1_000_000_000) return `${(n / 1_000_000_000).toFixed(1)}B`;
    if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
    if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
    return `${n}`;
}

/**
 * Get example quantities for a meter based on its unit type
 */
export function getExamplesForMeter(meter: PricingMeter): number[] {
    const unit = meter.unit.toLowerCase();
    const meterName = meter.meter.toLowerCase();
    if (unit.includes("token")) {
        return [1000, 1_000_000, 1_000_000_000]; // 1K, 1M, 1B
    } else if (unit.includes("pixel") || meterName.includes("pixel")) {
        return [1_000_000, 2_000_000, 8_000_000];
    } else if (
        unit.includes("second") ||
        unit.includes("minute") ||
        unit.includes("hour") ||
        meterName.includes("second") ||
        meterName.includes("minute")
    ) {
        return [1, 10, 60]; // 1s, 10s, 1min
    } else if (unit.includes("request") || unit.includes("call")) {
        return [1, 10, 100]; // 1, 10, 100
    } else if (unit.includes("image") || meterName.includes("image")) {
        return [1, 5, 20];
    } else {
        return [1, 10, 100]; // default
    }
}

/**
 * Convert snake_case meter names to Title Case
 */
export function formatMeterName(meter: string): string {
    return meter
        .replace(/_/g, " ")
        .replace(/\b\w/g, (l) => l.toUpperCase());
}

/**
 * Get input configuration (type, step, placeholder) based on unit type
 */
export function getMeterInputConfig(
    unit: string,
    meterName?: string
): {
    type: string;
    step: string;
    placeholder: string;
} {
    const u = unit.toLowerCase();
    const m = (meterName || "").toLowerCase();

    if (u.includes("token")) {
        return { type: "number", step: "1000", placeholder: "10000" };
    }
    if (u.includes("pixel") || m.includes("pixel")) {
        return { type: "number", step: "1000", placeholder: "1048576" };
    }
    if (u.includes("second") || m.includes("second")) {
        return { type: "number", step: "1", placeholder: "60" };
    }
    if (u.includes("minute") || m.includes("minute")) {
        return { type: "number", step: "1", placeholder: "10" };
    }
    if (u.includes("request") || u.includes("call")) {
        return { type: "number", step: "1", placeholder: "100" };
    }
    if (u.includes("image") || m.includes("image")) {
        return { type: "number", step: "1", placeholder: "10" };
    }

    return { type: "number", step: "1", placeholder: "" };
}
