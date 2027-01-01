#!/usr/bin/env node
// Refreshes the Gemini Live preset voice library the realtime room offers for
// Gemini 4 Live models (apps/web/public/realtime/google-live-voices.json).
// Usage: GOOGLE_AI_STUDIO_API_KEY=... node scripts/sync-google-live-voices.mjs
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const key = process.env.GOOGLE_AI_STUDIO_API_KEY;
if (!key) {
	console.error("GOOGLE_AI_STUDIO_API_KEY is required");
	process.exit(1);
}

const SOURCE = "https://generativelanguage.googleapis.com/v1beta/voices?type=prebuilt";
const voices = [];
let pageToken = "";
do {
	const url = `${SOURCE}&pageSize=1000${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ""}`;
	const response = await fetch(url, { headers: { "x-goog-api-key": key } });
	const body = await response.json();
	if (!response.ok) throw new Error(`voices request failed (${response.status}): ${JSON.stringify(body).slice(0, 300)}`);
	voices.push(...(body.voices ?? []));
	pageToken = body.nextPageToken ?? body.next_page_token ?? "";
} while (pageToken);

// "Customer Support Agent / Call Center Agent (Social Worker)" -> "Customer Support Agent"
const style = (persona) => String(persona ?? "").split("|")[0].split("/")[0].split("(")[0].trim() || undefined;

const out = voices
	.map((voice) => ({
		id: voice.id,
		name: voice.display_name ?? voice.id,
		language: voice.language_code,
		gender: voice.gender,
		style: style(voice.persona),
		accent: voice.accent || undefined,
		description: voice.description?.replaceAll("Tamil Nadu, India Nadu, India", "Tamil Nadu, India") || undefined,
	}))
	.sort((a, b) => a.language.localeCompare(b.language) || a.name.localeCompare(b.name, "en", { numeric: true }));

const target = fileURLToPath(new URL("../apps/web/public/realtime/google-live-voices.json", import.meta.url));
writeFileSync(target, `${JSON.stringify({ source: SOURCE, fetched_at: new Date().toISOString().slice(0, 10), voices: out })}\n`);
console.log(`wrote ${out.length} voices to ${target}`);
