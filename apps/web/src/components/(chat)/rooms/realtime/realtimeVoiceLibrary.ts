import { museVoices } from "./museVoices";

export type VoiceLibrary = "google" | "muse";

export type LibraryVoice = {
	id: string;
	name: string;
	language: string;
	gender?: "female" | "male" | "neutral" | string;
	style?: string;
	accent?: string;
	description?: string;
};

// https://dev.meta.ai/docs/muse-realtime-voice#voices (December 2026)
// The default is listed first in the picker.
export const MUSE_DEFAULT_VOICE = museVoices[0][0];
export const MUSE_VOICES = museVoices.map(([id, language, gender, ...traits]) => ({
	id, language, gender, traits, name: id.charAt(0).toUpperCase() + id.slice(1),
}));

// Google's larger library is loaded on demand.
const LIBRARY_URL = "/realtime/google-live-voices.json";
let libraryPromise: Promise<LibraryVoice[]> | null = null;

export function loadGoogleVoiceLibrary(): Promise<LibraryVoice[]> {
	libraryPromise ??= fetch(LIBRARY_URL)
		.then((response) => {
			if (!response.ok) throw new Error(`voice library ${response.status}`);
			return response.json() as Promise<{ voices?: LibraryVoice[] }>;
		})
		.then((body) => (Array.isArray(body.voices) ? body.voices.filter((voice) => voice && typeof voice.id === "string") : []))
		.catch((error) => {
			// Let a later open retry.
			libraryPromise = null;
			throw error;
		});
	return libraryPromise;
}

const GENDER_WORDS = new Set(["female", "male", "neutral"]);

/** Case-insensitive match on name, id, style, accent and description; every word must match. */
export function filterLibraryVoices(
	voices: readonly LibraryVoice[],
	{ query, language }: { query: string; language: string | null },
): LibraryVoice[] {
	const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
	return voices.filter((voice) => {
		if (language && voice.language !== language) return false;
		if (words.length === 0) return true;
		const haystack = `${voice.name} ${voice.id} ${voice.style ?? ""} ${voice.accent ?? ""} ${voice.description ?? ""}`.toLowerCase();
		// Gender words match the gender exactly ("male" would otherwise match "female").
		return words.every((word) => (GENDER_WORDS.has(word) ? voice.gender === word : haystack.includes(word)));
	});
}

export function libraryLanguages(voices: readonly LibraryVoice[]): string[] {
	return [...new Set(voices.map((voice) => voice.language))];
}
