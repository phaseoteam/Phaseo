// src/lib/gateway/pricing/types.ts
// Purpose: Pricing rules, billing, and persistence helpers.
// Why: Centralizes all cost calculations.
// How: Defines types consumed by the pricing engine.

export type PriceBand = {
    meter: string;
    unit_size: number;
    price_usd_per_unit: number;
    bill_mode: "all" | "over" | "between";
    bill_from_exclusive: number | null;
    bill_to_inclusive: number | null;
    bill_source: string | null;
    priority: number;
    conditions: unknown[]; // your JSONB array
};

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
    price_per_unit?: string | null;
    priority?: number | null;
};

export type PricingDimensionKey =
    | "input_tokens"
    | "input_characters"
    | "input_text_bytes"
    | "input_pages"
    | "input_text_tokens"
    | "input_image_tokens"
    | "input_audio_minutes"
    | "input_audio_seconds"
    | "input_audio_tokens"
    | "input_image"
    | "input_video_seconds"
    | "input_video_tokens"
    | "output_tokens"
    | "output_text_tokens"
    | "output_reasoning_tokens"
    | "output_image_tokens"
    | "output_audio_minutes"
    | "output_audio_seconds"
    | "output_audio_tokens"
    | "output_video_tokens"
    | "audio_minutes"
    | "audio_seconds"
    | "standby_audio_minutes"
    | "input_text_messages"
    | "output_image"
    | "output_video"
    | "output_video_seconds"
    | "output_video_frames"
    | "implicit_cached_input_text_tokens"
    | "cached_write_text_tokens"
    | "cached_write_text_tokens_5m"
    | "cached_write_text_tokens_1h"
    | "cached_write_text_tokens_30m"
    | "cached_write_text_tokens_12h"
    | "cached_write_image_tokens"
    | "cached_write_audio_tokens"
    | "cached_write_video_tokens"
    | "cached_read_text_tokens"
    | "cached_read_image_tokens"
    | "cached_read_video_tokens"
    | "cached_read_audio_tokens"
    | "embedding_tokens"
    | "bfl_credits"
    | "deepinfra_cost_usd"
    | "server_tool_web_search_requests"
    | "server_tool_web_search_extra_results"
    | "server_tool_web_fetch_requests"
    | "server_tool_advisor_requests"
    | "server_tool_image_generation_requests"
    | "server_tool_apply_patch_requests"
    | "native_web_search_requests"
    | "native_web_fetch_requests"
    | "native_code_execution_requests"
    | "native_x_search_posts"
    | "native_x_search_users"
    | "text_to_3d"
    | "image_to_3d"
    | "additional_views"
    | "pbr_materials"
    | "custom_face_count"
    | "requests";

export type ConditionOp =
    | "eq" | "ne"
    | "lt" | "lte" | "gt" | "gte"
    | "in" | "not_in"
    | "exists" | "not_exists"
    | "starts_with" | "regex";

export type Condition = {
    path: string;
    op: ConditionOp;
    value?: any;
    or_group?: number;    // OR within the same group
    and_index?: number;   // kept for future ordering needs
};

export type PriceRule = {
    /** DB columns mapped */
    pricing_plan: string;         // standard | batch | flex | priority | ...
    meter: PricingDimensionKey;   // DB: meter
    unit: string;                 // token|image|second|minute|...
    unit_size: number;            // DB: unit_size
    price_per_unit: string;       // keep as string to preserve precision
    currency: string;             // USD
    match: Condition[];           // DB: match[]
    priority: number;             // higher wins
    /** Raw meter quantity included at no charge before unit-size conversion. */
    included_quantity?: number;
    billing_timestamp_basis?: PricingTimestampBasis;
    time_windows?: PricingTimeWindow[];

    /** Optional metadata from DB row (id) */
    id?: string;
};

export type PriceCard = {
    provider: string;
    model: string;
    endpoint: string;
    effective_from: string | null;
    effective_to: string | null;
    currency: "USD";
    version: string | null;
    rules: PriceRule[];
};

export type PricingBreakdownLine = {
    dimension: PricingDimensionKey;
    quantity: number;
    billable_units: number;
    unit_size: number;
    unit_price_usd: string;
    line_cost_usd: string;
    bill_mode: "all" | "over";
    included_quantity?: number;
    rule_priority: number;
    rule_id?: string;
    line_nanos?: number;
    billing_timestamp_basis?: PricingTimestampBasis;
    billing_timestamp_basis_configured?: PricingTimestampBasis;
    billing_timestamp_ms?: number | null;
    billing_timestamp_iso?: string | null;
    pricing_time_window?: {
        label: string;
        timezone: "UTC";
        days_of_week?: Array<"mon" | "tue" | "wed" | "thu" | "fri" | "sat" | "sun">;
        start_time: string;
        end_time: string;
    } | null;
    /**
     * `input_rate`: no rule existed for this cache meter and it was priced from the input rate.
     * `base_rate`: the meter's rules all had unmet conditions after the provider had charged,
     * so it was priced at the meter's base (lowest) rate.
     */
    pricing_fallback?: "input_rate" | "base_rate";
};

export type PricingResult = {
    cost_usd: number;
    cost_usd_str?: string;
    cost_cents: number;
    currency: "USD";
    lines: PricingBreakdownLine[];
    /** Cache meters billed from the input rate because the card has no row for them. */
    cache_pricing_fallback?: Array<{
        meter: string;
        quantity: number;
        input_meter: string;
        input_rule_id: string | null;
        multiplier: number;
    }>;
    /** Meters priced at their base rate because no rule's conditions matched (see `base_rate`). */
    base_rate_fallback?: Array<{
        meter: string;
        quantity: number;
        rule_id: string | null;
    }>;
};





