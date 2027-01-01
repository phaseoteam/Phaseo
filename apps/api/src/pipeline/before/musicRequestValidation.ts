export type MusicRequestFeatureIssue = {
	field: "input_audio" | "format";
	message: string;
};

export function validateMusicRequestFeatures(
	model: string,
	body: { input_audio?: unknown; format?: unknown },
): MusicRequestFeatureIssue | null {
	const modelSlug = model.trim().toLowerCase().split(/[/:]/).pop();
	const isLyria4 = modelSlug === "lyria-4";

	if (body.input_audio != null && !isLyria4) {
		return {
			field: "input_audio",
			message: "input_audio is only supported by google/lyria-4",
		};
	}

	if (isLyria4 && body.format != null && body.format !== "mp3" && body.format !== "wav") {
		return {
			field: "format",
			message: "google/lyria-4 supports only mp3 and wav output formats",
		};
	}

	return null;
}
