// Add/remove pricing meters in this list only.
const CORE_PRICING_METER_VALUES = [
  "input_tokens",
  "input_characters",
  "input_text_bytes",
  "input_pages",
  "input_text_tokens",
  "input_text_messages",
  "input_image_tokens",
  "input_audio_minutes",
  "input_audio_seconds",
  "image_pixels",
  "video_pixels",
  "input_video_tokens",
  "input_audio_tokens",
  "output_tokens",
  "output_text_tokens",
  "output_reasoning_tokens",
  "implicit_cached_input_text_tokens",
  "cached_read_text_tokens",
  "output_image",
  "output_video",
  "output_video_tokens",
  "cached_read_image_tokens",
  "cached_read_video_tokens",
  "output_image_tokens",
  "cached_read_audio_tokens",
  "output_audio_tokens",
  "output_audio_minutes",
  "output_audio_seconds",
  "audio_minutes",
  "audio_seconds",
  "standby_audio_minutes",
  "cached_write_text_tokens",
  "cached_write_text_tokens_5m",
  "cached_write_text_tokens_1h",
  "cached_write_text_tokens_30m",
  "cached_write_text_tokens_12h",
  "output_video_seconds",
  "output_video_frames",
  "bfl_credits",
  "deepinfra_cost_usd",
  "total_tokens",
  "text_to_3d",
  "image_to_3d",
  "additional_views",
  "pbr_materials",
  "custom_face_count",
  "requests",
  "server_tool_web_search_requests",
  "server_tool_web_search_extra_results",
  "server_tool_web_fetch_requests",
  "server_tool_advisor_requests",
  "server_tool_image_generation_requests",
  "server_tool_apply_patch_requests",
  "native_web_search_requests",
  "native_web_fetch_requests",
  "input_image",
  "input_video_seconds",
] as const

const PRICING_METER_LABELS: Partial<Record<(typeof CORE_PRICING_METER_VALUES)[number], string>> = {
  text_to_3d: "Text to 3D",
  image_to_3d: "Image to 3D",
  additional_views: "Additional views",
  pbr_materials: "PBR materials",
  custom_face_count: "Custom face count",
  implicit_cached_input_text_tokens: "Implicit Cached Input Text Tokens",
  cached_read_text_tokens: "Cache Read Tokens",
  cached_write_text_tokens: "Cache Write Tokens",
  cached_write_text_tokens_5m: "Cache Write Tokens (5 Min TTL)",
  cached_write_text_tokens_1h: "Cache Write Tokens (1 Hour TTL)",
  cached_write_text_tokens_30m: "Cache Write Tokens (30 Min TTL)",
  cached_write_text_tokens_12h: "Cache Write Tokens (12 Hour TTL)",
  server_tool_web_search_requests: "Server Tool Web Search Requests",
  server_tool_web_search_extra_results: "Server Tool Web Search Extra Results",
  server_tool_web_fetch_requests: "Server Tool Web Fetch Requests",
  server_tool_advisor_requests: "Server Tool Advisor Requests",
  server_tool_image_generation_requests: "Server Tool Image Generation Requests",
  server_tool_apply_patch_requests: "Server Tool Apply Patch Requests",
  native_web_search_requests: "Native Web Search Requests",
  native_web_fetch_requests: "Native Web Fetch Requests",
}

const toTitleCase = (value: string) =>
  value
    .split("_")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ")

export const PRICING_METER_VALUES = [...CORE_PRICING_METER_VALUES]

export const PRICING_METER_OPTIONS = PRICING_METER_VALUES.map((value) => ({
  value,
  label: PRICING_METER_LABELS[value] ?? toTitleCase(value),
}))

export function isThreeDBaseMeter(meter?: string | null) {
  return meter === "text_to_3d" || meter === "image_to_3d"
}

export function isThreeDAddon(meter?: string | null) {
  return meter === "additional_views" || meter === "pbr_materials" || meter === "custom_face_count"
}
