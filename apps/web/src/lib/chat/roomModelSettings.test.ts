import { describe, it, expect, test } from "vitest";
import {
	buildAudioRequestOptions,
	buildEmbeddingsRequestOptions,
	buildImageRequestOptions,
	buildVideoRequestOptions,
	DEFAULT_SVG_AUTHOR_MODEL,
	filterImageCoreOptions,
	getAudioModeSupportForCapabilities,
	getAudioModelSchema,
	getDefaultAudioRoomParams,
	getDefaultEmbeddingsRoomParams,
	getDefaultImageRoomParams,
	getDefaultVideoRoomParams,
	getImageExtraFields,
	getImageModelSchema,
	getModerationThreshold,
	getVideoDurationOptions,
	getVideoModelSchema,
} from "@/lib/chat/roomModelSettings";

describe("roomModelSettings", () => {
	it("uses dalle3-specific image options", () => {
		const schema = getImageModelSchema("openai/dall-e-3");
		expect(schema.variant).toBe("dalle3");
		expect(schema.styleOptions).toEqual(["vivid", "natural"]);
		expect(schema.maxCount).toBe(1);
	});

	describe("Gemini image models", () => {
		it("offers aspect ratios and image sizes, not pixel sizes", () => {
			const schema = getImageModelSchema("google/gemini-nano-banana-3");
			expect(schema.variant).toBe("google-image");
			expect(schema.sizeOptions).toContain("16:9");
			expect(schema.sizeOptions).toContain("8:1");
			expect(schema.sizeOptions.some((size) => size.includes("x"))).toBe(false);
			expect(schema.qualityOptions).toEqual(["1K", "2K", "4K", "8K"]);
		});

		it("lists each model's own image sizes and aspect ratios", () => {
			expect(getImageModelSchema("google/nano-banana-3").qualityOptions).toEqual(["1K", "2K", "4K", "8K"]);
			// 512 is Gemini 3.1 Flash Image only; Google rejects it on Nano Banana 2.1 and 3.
			expect(getImageModelSchema("google/gemini-nano-banana-2.1").qualityOptions).toEqual(["1K", "2K", "4K"]);
			expect(getImageModelSchema("google/gemini-3.1-flash-image-preview").qualityOptions).toEqual(["512", "1K", "2K", "4K"]);
			expect(getImageModelSchema("google/gemini-3.1-flash-lite-image").qualityOptions).toEqual(["1K", "2K", "4K"]);
			const pro = getImageModelSchema("google/gemini-3-pro-image-preview");
			expect(pro.qualityOptions).toEqual(["1K", "2K", "4K"]);
			expect(pro.sizeOptions).toHaveLength(10);
			expect(pro.sizeOptions).not.toContain("1:8");
			const flash25 = getImageModelSchema("google/gemini-2.5-flash-image");
			expect(flash25.qualityOptions).toEqual([]);
			expect(flash25.sizeOptions).toHaveLength(10);
		});

		it("defaults to a square 1K image and sends the ratio and size", () => {
			const modelId = "google/gemini-nano-banana-2.1";
			const params = getDefaultImageRoomParams(modelId);
			expect(params.size).toBe("1:1");
			expect(params.quality).toBe("1K");
			expect(buildImageRequestOptions(modelId, { ...params, size: "16:9", quality: "4K", n: 2 })).toEqual({
				size: "16:9",
				quality: "4K",
				n: 2,
			});
			// A pixel size left over from another model is dropped, not sent.
			expect(buildImageRequestOptions(modelId, { ...params, size: "1024x1024" })).toEqual({ quality: "1K", n: 1 });
		});

		it("reads sizes, image sizes, backgrounds and output formats from the catalogue", () => {
			// As stored in v2_route_capabilities.params for google-ai-studio:google/gemini-nano-banana-3.
			const params = {
				"image.generate": {
					prompt: { type: "string", required: true, supported: true },
					size: { type: "string", values: ["1:1", "16:9"], supported: true, upstream_name: "generationConfig.imageConfig.aspectRatio" },
					quality: { type: "string", values: ["1K", "2K", "4K", "8K", "16K"], default: "2K", supported: true, upstream_name: "generationConfig.imageConfig.imageSize" },
					background: { type: "string", values: ["transparent", "opaque", "auto"], default: "auto", supported: true },
					output_format: { type: "string", values: ["png", "jpeg", "svg"], supported: true },
				},
			};
			const modelId = "google/gemini-nano-banana-3";
			const schema = getImageModelSchema(modelId, params);
			expect(schema.sizeOptions).toEqual(["1:1", "16:9"]);
			expect(schema.sizeKind).toBe("aspect_ratio");
			// A value added in the catalogue shows up without a code change.
			expect(schema.qualityOptions).toContain("16K");
			expect(schema.qualityKind).toBe("image_size");
			expect(schema.backgroundOptions).toEqual(["transparent", "opaque", "auto"]);
			expect(schema.outputFormatOptions).toEqual(["png", "jpeg", "svg"]);
			const defaults = getDefaultImageRoomParams(modelId, params);
			expect(defaults).toMatchObject({ size: "1:1", quality: "2K", background: "auto", outputFormat: "" });
			expect(buildImageRequestOptions(modelId, { ...defaults, background: "transparent", outputFormat: "svg" }, params)).toEqual({
				size: "1:1",
				quality: "2K",
				background: "transparent",
				output_format: "svg",
				n: 1,
			});
			// Values the catalogue doesn't list are not sent.
			expect(buildImageRequestOptions(modelId, { ...defaults, background: "blurred", outputFormat: "webp" }, params)).toEqual({
				size: "1:1",
				quality: "2K",
				n: 1,
			});
		});

		it("labels a generic model's stored aspect ratios as aspect ratios", () => {
			const schema = getImageModelSchema("acme/painter-1", {
				"image.generate": { size: { type: "string", values: ["1:1", "3:2"], supported: true } },
			});
			expect(schema.variant).toBe("generic");
			expect(schema.sizeKind).toBe("aspect_ratio");
			expect(schema.qualityKind).toBe("quality");
		});

		it("leaves other image models unchanged", () => {
			expect(getImageModelSchema("openai/gpt-image-2.6-flare").variant).toBe("gpt-image");
			expect(getImageModelSchema("google/imagen-4").variant).toBe("generic");
		});
	});

	describe("other image settings from the catalogue", () => {
		const modelId = "acme/painter-1";
		const params = {
			"image.generate": [
				"prompt",
				"seed",
				{ param_id: "size", type: "string", values: ["1:1", "16:9"] },
				{ param_id: "negative_prompt", type: "string", max_length: 10 },
				{ param_id: "steps", type: "integer", min: 1, max: 50, default: 28 },
				{ param_id: "guidance", type: "number", min: 0, max: 20, provider_default: 4 },
				{ param_id: "watermark", type: "boolean", provider_default: false },
				{ param_id: "prompt_optimizer", type: "boolean", values: [true] },
				{ param_id: "moderation", supported: false },
				{ param_id: "complexity", type: "string", values: ["low", "medium", "high"] },
				{ param_id: "output_format", type: "string", values: ["png", "jpeg"] },
				{ param_id: "background", type: "string", values: ["auto", "transparent", "opaque"], when: [{ if: { output_format: ["jpeg"] }, values: ["auto", "opaque"] }] },
				{ param_id: "output_compression", type: "integer", min: 0, max: 100, when: [{ if: { output_format: ["png"] }, supported: false }] },
				{ param_id: "response_format", type: "string", values: ["url", "b64_json"] },
			],
		};
		const base = () => getDefaultImageRoomParams(modelId, params);

		it("offers each stored setting with a control that fits it", () => {
			const fields = getImageExtraFields(modelId, base(), params);
			expect(fields.map((field) => [field.name, field.control])).toEqual([
				["seed", "seed"],
				["negative_prompt", "text"],
				["steps", "number"],
				["guidance", "number"],
				["watermark", "switch"],
				["complexity", "select"],
			]);
			expect(fields.find((field) => field.name === "steps")).toMatchObject({ integer: true, min: 1, max: 50, defaultValue: 28 });
		});

		it("offers a setting only when the rest of the selection allows it", () => {
			// Compression is off for PNG, and unknown while the provider picks the format.
			expect(getImageExtraFields(modelId, { ...base(), outputFormat: "jpeg" }, params).map((field) => field.name)).toContain("output_compression");
			expect(getImageExtraFields(modelId, { ...base(), outputFormat: "png" }, params).map((field) => field.name)).not.toContain("output_compression");
			expect(filterImageCoreOptions(modelId, "background", ["auto", "transparent", "opaque"], { ...base(), outputFormat: "jpeg" }, params))
				.toEqual(["auto", "opaque"]);
		});

		it("sends the values that are set and fit the catalogue", () => {
			const request = buildImageRequestOptions(modelId, {
				...base(),
				outputFormat: "jpeg",
				background: "transparent",
				extra: {
					seed: 42.7,
					negative_prompt: "  blurry, low quality  ",
					steps: 500,
					watermark: true,
					complexity: "extreme",
					output_compression: 80,
					prompt_optimizer: false,
					response_format: "url",
				},
			}, params);
			expect(request).toEqual({
				size: "1:1",
				output_format: "jpeg",
				seed: 42,
				negative_prompt: "blurry, lo",
				steps: 50,
				watermark: true,
				output_compression: 80,
				n: 1,
			});
		});

		it("leaves unset settings to the provider", () => {
			expect(buildImageRequestOptions(modelId, base(), params)).toEqual({ size: "1:1", background: "auto", n: 1 });
		});
	});

	it("sends the aspect ratio as aspect_ratio when the route stores it so, with resolution as its own setting", () => {
		// As stored for spacex-ai:spacex-ai/grok-imagine-image-2.0; xAI reads size as the 1k/2k resolution.
		const params = {
			"image.generate": {
				n: { max: 10, min: 1, type: "integer", default: 1, supported: true },
				quality: { type: "string", values: ["low", "medium", "auto"], default: "auto", supported: true },
				resolution: { type: "string", values: ["1k", "2k"], default: "1k", supported: true },
				aspect_ratio: { type: "string", values: ["1:1", "16:9", "19.5:9", "auto"], default: "auto", supported: true },
				response_format: { type: "string", values: ["url", "b64_json"], default: "url", supported: true },
			},
		};
		const modelId = "spacex-ai/grok-imagine-image-2.0";
		const schema = getImageModelSchema(modelId, params);
		expect(schema.sizeKind).toBe("aspect_ratio");
		const defaults = getDefaultImageRoomParams(modelId, params);
		expect(getImageExtraFields(modelId, defaults, params).map((field) => field.name)).toEqual(["resolution"]);
		expect(buildImageRequestOptions(modelId, { ...defaults, size: "16:9", extra: { resolution: "2k" } }, params)).toEqual({
			aspect_ratio: "16:9",
			quality: "auto",
			resolution: "2k",
			n: 1,
		});
	});

	describe("SVG written by a separate model (GPT Image 2.6)", () => {
		const modelId = "openai/gpt-image-2.6-flare";
		const params = {
			"image.generate": {
				output_format: { type: "string", values: ["png", "jpeg", "webp", "gif", "svg"] },
				svg: { type: "object", when: [{ if: { output_format: ["png", "jpeg", "webp", "gif"] }, supported: false }] },
			},
		};
		const defaults = () => getDefaultImageRoomParams(modelId, params);

		it("offers SVG and sends the writer model with it", () => {
			const schema = getImageModelSchema(modelId, params);
			expect(schema.outputFormatOptions).toContain("svg");
			expect(schema.svgAuthorRequired).toBe(true);
			expect(buildImageRequestOptions(modelId, { ...defaults(), outputFormat: "svg", svgModel: "openai/gpt-5-mini" }, params))
				.toMatchObject({ output_format: "svg", svg: { model: "openai/gpt-5-mini" } });
		});

		it("falls back to the default writer and sends none for other formats", () => {
			expect(buildImageRequestOptions(modelId, { ...defaults(), outputFormat: "svg" }, params))
				.toMatchObject({ svg: { model: DEFAULT_SVG_AUTHOR_MODEL } });
			expect(buildImageRequestOptions(modelId, { ...defaults(), outputFormat: "png", svgModel: "openai/gpt-5-mini" }, params))
				.not.toHaveProperty("svg");
		});

		it("needs no writer for Nano Banana 3, which writes SVG itself", () => {
			const nb3 = { "image.generate": { output_format: { type: "string", values: ["png", "jpeg", "svg"] } } };
			const id = "google/gemini-nano-banana-3";
			expect(getImageModelSchema(id, nb3).svgAuthorRequired).toBe(false);
			expect(buildImageRequestOptions(id, { ...getDefaultImageRoomParams(id, nb3), outputFormat: "svg" }, nb3))
				.not.toHaveProperty("svg");
		});
	});

	it("clamps image count to model max", () => {
		const params = getDefaultImageRoomParams("openai/dall-e-3");
		const request = buildImageRequestOptions("openai/dall-e-3", {
			...params,
			n: 99,
		});
		expect(request.n).toBe(1);
	});

	it("sends only supported Hy Image options from the image room", () => {
		const modelId = "tencent/hy-image-v3.5-preview:free";
		const schema = getImageModelSchema(modelId);
		expect(schema.sizeOptions).toContain("2048x2048");
		expect(schema.qualityOptions).toEqual([]);
		expect(buildImageRequestOptions(modelId, {
			...getDefaultImageRoomParams(modelId),
			quality: "standard",
			n: 4,
		})).toEqual({ size: "1024x1024", n: 1 });
	});

	it("uses Veo 3.1 duration constraints by resolution", () => {
		const schema = getVideoModelSchema("google/veo-3.1-preview");
		expect(schema.sizeOptions).toEqual(["720p", "1080p", "4k"]);
		expect(getVideoDurationOptions("google/veo-3.1-preview", "720p")).toEqual([4, 6, 8]);
		expect(getVideoDurationOptions("google/veo-3.1-preview", "1080p")).toEqual([8]);
		expect(getVideoDurationOptions("google/veo-3.1-preview", "4k")).toEqual([8]);
	});

	it("uses Veo 3 duration constraints by resolution", () => {
		const schema = getVideoModelSchema("google/veo-3-preview");
		expect(schema.sizeOptions).toEqual(["720p", "1080p", "4k"]);
		expect(getVideoDurationOptions("google/veo-3-preview", "720p")).toEqual([4, 6, 8]);
		expect(getVideoDurationOptions("google/veo-3-preview", "1080p")).toEqual([8]);
		expect(getVideoDurationOptions("google/veo-3-preview", "4k")).toEqual([8]);
	});

	it("normalizes invalid Veo 3.1 resolution and duration combinations", () => {
		const request = buildVideoRequestOptions("google/veo-3.1-fast-preview", {
			duration: 6,
			size: "4k",
			n: 3,
		});
		expect(request.size).toBe("4k");
		expect(request.duration).toBe(8);
		expect(request.n).toBe(1);
	});

	it("uses Veo 2 defaults and clamps unsupported settings", () => {
		const defaults = getDefaultVideoRoomParams("google/veo-2");
		expect(defaults.size).toBe("720p");
		expect(defaults.duration).toBe(5);
		expect(getVideoDurationOptions("google/veo-2", "720p")).toEqual([5, 6, 8]);

		const request = buildVideoRequestOptions("google/veo-2", {
			duration: 12,
			size: "1080p",
			n: 2,
		});
		expect(request.size).toBe("720p");
		expect(request.duration).toBe(5);
		expect(request.n).toBe(1);
	});

	it("uses Sora 2 allowed durations and clamps invalid selections", () => {
		const defaults = getDefaultVideoRoomParams("openai/sora-2");
		expect(defaults.size).toBe("720x1280");
		expect(defaults.duration).toBe(4);
		expect(getVideoDurationOptions("openai/sora-2", "720x1280")).toEqual([4, 8, 12]);

		const request = buildVideoRequestOptions("openai/sora-2", {
			duration: 5,
			size: "1920x1080",
			n: 4,
		});
		expect(request.size).toBe("720x1280");
		expect(request.duration).toBe(4);
		expect(request.n).toBe(1);
	});

	it("uses MiniMax Hailuo 2.3 resolution-duration constraints", () => {
		const request = buildVideoRequestOptions("minimax/hailuo-2.3", {
			duration: 10,
			size: "1080P",
			n: 2,
		});
		expect(request.size).toBe("1080P");
		expect(request.duration).toBe(6);
		expect(request.n).toBe(1);
	});

	it("exposes extended voices for gpt-4o mini tts", () => {
		const schema = getAudioModelSchema("openai/gpt-4o-mini-tts");
		expect(schema.voiceOptions[0]).toBe("marin");
		expect(schema.voiceOptions).toContain("cedar");
		expect(schema.voiceOptions).toContain("coral");
		expect(schema.voiceOptions).toContain("sage");
	});

	it("uses capability voice params ahead of fallback audio voices", () => {
		const schema = getAudioModelSchema("provider/example-tts", {
			"audio.speech": {
				voice: {
					default: "voice-b",
					values: [
						{ id: "voice-a", label: "Voice A" },
						{ id: "voice-b", label: "Voice B" },
					],
				},
			},
		});
		expect(schema.voiceOptions).toEqual(["voice-b", "voice-a"]);

		const request = buildAudioRequestOptions(
			"speech",
			"provider/example-tts",
			{
				...getDefaultAudioRoomParams("provider/example-tts"),
				speechVoice: "voice-a",
			},
			{
				"audio.speech": {
					voice: {
						default: "voice-b",
						values: ["voice-a", "voice-b"],
					},
				},
			},
		);
		expect(request.voice).toBe("voice-a");
	});

	it("uses Xiaomi-specific speech settings for mimo v2 tts", () => {
		const schema = getAudioModelSchema("xiaomi/mimo-v2-tts:free");
		expect(schema.voiceOptions).toEqual(["mimo_default", "default_zh", "default_en"]);
		expect(schema.formatOptions).toEqual(["wav"]);
		expect(schema.supportsSpeechSpeed).toBe(false);
	});

	it("builds speech requests with fixed mp3 response_format and omits unsupported speed", () => {
		const request = buildAudioRequestOptions(
			"speech",
			"mistral/voxtral-tts",
			{
				...getDefaultAudioRoomParams("mistral/voxtral-tts"),
				speechVoice: "gb_jane_neutral",
				speechFormat: "pcm",
				speechSpeed: 1.75,
			},
		);
		expect(request.voice).toBe("gb_jane_neutral");
		expect(request.response_format).toBe("mp3");
		expect(request).not.toHaveProperty("format");
		expect(request).not.toHaveProperty("speed");
	});

	it("gives Gemini voices only to Gemini TTS models", () => {
		expect(getAudioModelSchema("google/gemini-3.8-flash-tts").voiceOptions).toHaveLength(30);
		for (const modelId of [
			"stepfun/step-tts-2",
			"mistral/voxtral-tts-3",
			"qwen/qwen3-tts",
			"nvidia/riva-tts-en-us",
			"xiaomi/mimo-v2.5-tts:free",
		]) {
			expect(getAudioModelSchema(modelId).voiceOptions).not.toContain("Kore");
		}
		expect(getAudioModelSchema("nvidia/riva-tts-de-de").voiceOptions).toEqual(["German-DE-Male-1"]);
	});

	it("allows custom voice ids on Gemini 3.8 TTS only", () => {
		expect(getAudioModelSchema("google/gemini-3.8-flash-lite-tts").customVoice).toBe(true);
		expect(getAudioModelSchema("google/gemini-3.1-flash-tts-preview").customVoice).toBeUndefined();
	});

	it("uses MiMo v2.5 voices and sends no voice for VoiceDesign", () => {
		expect(getAudioModelSchema("xiaomi/mimo-v2.5-tts:free").voiceOptions).toEqual(
			["mimo_default", "冰糖", "茉莉", "苏打", "白桦", "Mia", "Chloe", "Milo", "Dean"],
		);
		const modelId = "xiaomi/mimo-v2.5-tts-voicedesign:free";
		expect(getAudioModelSchema(modelId).voiceOptions).toEqual([]);
		const request = buildAudioRequestOptions("speech", modelId, getDefaultAudioRoomParams(modelId));
		expect(request).not.toHaveProperty("voice");
		expect(request.response_format).toBe("wav");
	});

	it("lists every grok-tts voice, uses xAI's codec names and clamps speed to 0.7-1.5", () => {
		const schema = getAudioModelSchema("spacex-ai/grok-tts");
		expect(schema.voiceOptions).toHaveLength(28);
		expect(schema.voiceOptions).toEqual(expect.arrayContaining(["eve", "aurora", "liora"]));
		expect(schema.formatOptions).toEqual(["mp3", "wav", "pcm"]);
		const params = { ...getDefaultAudioRoomParams("spacex-ai/grok-tts"), speechSpeed: 3 };
		expect(buildAudioRequestOptions("speech", "spacex-ai/grok-tts", params).speed).toBe(1.5);
		expect(buildAudioRequestOptions("speech", "spacex-ai/grok-tts", { ...params, speechSpeed: 0.3 }).speed).toBe(0.7);
	});

	it("gives ElevenLabs, MiniMax and Kokoro their own voices", () => {
		expect(getAudioModelSchema("eleven-labs/eleven-v3").voiceOptions[0]).toBe("21m00Tcm4TlvDq8ikWAM");
		expect(getAudioModelSchema("eleven-labs/eleven-v4").supportsSpeechSpeed).toBe(false);
		expect(getAudioModelSchema("minimax/speech-2.8-hd").voiceOptions[0]).toBe("English_expressive_narrator");
		expect(getAudioModelSchema("hexgrad/kokoro-82m").voiceOptions[0]).toBe("af_heart");
		for (const modelId of ["eleven-labs/eleven-v3", "minimax/speech-2.8-hd", "hexgrad/kokoro-82m"]) {
			expect(getAudioModelSchema(modelId).voiceOptions).not.toContain("alloy");
		}
	});

	it("returns empty request options for music generation mode", () => {
		const request = buildAudioRequestOptions(
			"music",
			"suno/suno-v4",
			getDefaultAudioRoomParams("suno/suno-v4"),
		);
		expect(request).toEqual({});
	});

	it("maps audio capabilities into room mode support", () => {
		expect(
			getAudioModeSupportForCapabilities(["audio.speech"]),
		).toEqual({
			speech: true,
			transcription: false,
			translation: false,
			music: false,
		});
		expect(
			getAudioModeSupportForCapabilities(["audio.transcription"]),
		).toEqual({
			speech: false,
			transcription: true,
			translation: false,
			music: false,
		});
		expect(
			getAudioModeSupportForCapabilities(["music.generate"]),
		).toEqual({
			speech: false,
			transcription: false,
			translation: false,
			music: true,
		});
		expect(
			getAudioModeSupportForCapabilities(["audio"]),
		).toEqual({
			speech: true,
			transcription: true,
			translation: true,
			music: false,
		});
	});

	it("embeddings dimensions are clamped by model limits", () => {
		const request = buildEmbeddingsRequestOptions(
			"openai/text-embedding-3-small",
			{
				...getDefaultEmbeddingsRoomParams(),
				dimensions: 9999,
			},
		);
		expect(request.dimensions).toBe(1536);
	});

	it("moderation threshold is normalized", () => {
		expect(getModerationThreshold({ scoreThreshold: -1 })).toBe(0);
		expect(getModerationThreshold({ scoreThreshold: 5 })).toBe(1);
	});
});

describe("Video options stored in the catalogue", () => {
	// As stored in v2_route_capabilities.params for google-ai-studio:google/gemini-omni-flash.
	const omniParams = {
		"video.generate": {
			size: { enum: ["360p", "720p", "1080p", "4k"], type: "string", aliases: ["resolution"], default: "720p" },
			duration: { type: "enum", values: [3, 4, 5, 6, 7, 8, 9, 10], aliases: ["seconds", "duration_seconds"], default: 8 },
		},
	};

	test("reads sizes, durations and defaults from the stored params", () => {
		expect(getVideoModelSchema("google/gemini-omni-flash", omniParams)).toMatchObject({
			sizeOptions: ["360p", "720p", "1080p", "4k"],
			durationOptions: [3, 4, 5, 6, 7, 8, 9, 10],
			defaultSize: "720p",
			defaultDuration: 8,
		});
		expect(getDefaultVideoRoomParams("google/gemini-omni-flash", omniParams)).toEqual({ duration: 8, size: "720p", n: 1 });
		expect(buildVideoRequestOptions("google/gemini-omni-flash", { duration: 3, size: "360p", n: 1 }, omniParams))
			.toEqual({ duration: 3, size: "360p", n: 1 });
	});

	test("replaces values the stored params do not allow with the stored defaults", () => {
		expect(buildVideoRequestOptions("google/gemini-omni-flash", { duration: 5, size: "1280x720", n: 1 }, omniParams))
			.toEqual({ duration: 5, size: "720p", n: 1 });
		expect(buildVideoRequestOptions("google/gemini-omni-flash", { duration: 12, size: "4k", n: 1 }, omniParams))
			.toEqual({ duration: 8, size: "4k", n: 1 });
	});

	test("uses per-size durations and min/max/step ranges", () => {
		const params = {
			"video.generate": {
				size: { type: "enum", values: ["720p", "1080p", "4k"] },
				duration: { type: "number", min: 4, max: 8, step: 2, values_by_size: { "1080p": [8], "4k": [8] } },
			},
		};
		expect(getVideoDurationOptions("google/veo-3.1", "720p", params)).toEqual([4, 6, 8]);
		expect(getVideoDurationOptions("google/veo-3.1", "4k", params)).toEqual([8]);
	});

	test("keeps the base durations when a size rule has an invalid step", () => {
		const params = {
			"video.generate": {
				size: { enum: ["720p", "4k"] },
				duration: { min: 4, max: 8, step: 2, when: [{ if: { size: "4k" }, step: -1 }] },
			},
		};
		expect(getVideoDurationOptions("google/veo-3.1", "4k", params)).toEqual([4, 6, 8]);
	});

	test("offers a size listed in two cases once, and keeps the stored default", () => {
		// As stored for alibaba-cloud:qwen/wan3.0-video.
		const params = {
			"video.generate": {
				size: { type: "enum", values: ["480P", "480p", "720P", "720p", "1080P", "1080p"], default: "1080P" },
				duration: { type: "number", min: 2, max: 30 },
			},
		};
		const schema = getVideoModelSchema("qwen/wan3.0-video", params);
		expect(schema.sizeOptions).toEqual(["480P", "720P", "1080P"]);
		expect(schema.durationOptions).toHaveLength(29);
		expect(getDefaultVideoRoomParams("qwen/wan3.0-video", params)).toEqual({ duration: 2, size: "1080P", n: 1 });
	});

	test("ignores null and open-ended durations", () => {
		expect(getVideoModelSchema("ltx-2-5-pro", { "video.generate": { duration: { enum: [null, 6, 8, 10] } } }).durationOptions)
			.toEqual([6, 8, 10]);
		expect(getVideoModelSchema("spacex-ai/grok-imagine-video", { "video.generate": { duration: { min: 1, type: "number" } } }).durationOptions)
			.toEqual(getVideoModelSchema("spacex-ai/grok-imagine-video").durationOptions);
	});

	test("keeps the built-in options when nothing is stored", () => {
		expect(getVideoModelSchema("google/veo-3.1", { "video.generate": [] })).toEqual(getVideoModelSchema("google/veo-3.1"));
		expect(getDefaultVideoRoomParams("google/gemini-omni-flash")).toEqual({ duration: 5, size: "1280x720", n: 1 });
	});
});

describe("Voices stored in the catalogue", () => {
	test("reads voice lists in any stored spelling, default first", () => {
		const params = { "audio.speech": { voice: { values: [{ id: "alloy", label: "Alloy" }, "echo"], default: "echo" } } };
		expect(getAudioModelSchema("openai/gpt-4o-mini-tts", params).voiceOptions).toEqual(["echo", "alloy"]);
		const listed = { "audio.speech": [{ param_id: "voice", type: "enum", supported_values: ["kore", "puck"] }] };
		expect(getAudioModelSchema("google/gemini-2.5-flash-tts", listed).voiceOptions).toEqual(["kore", "puck"]);
	});

	test("keeps the built-in voices when the catalogue lists none", () => {
		const params = { "audio.speech": ["input", "voice"] };
		expect(getAudioModelSchema("openai/gpt-4o-mini-tts", params).voiceOptions)
			.toEqual(getAudioModelSchema("openai/gpt-4o-mini-tts").voiceOptions);
	});
});

describe("Open voice lists", () => {
	const eleven = {
		"audio.speech": {
			voice: { values: ["21m00Tcm4TlvDq8ikWAM", "pNInz6obpgDQGcFmaJgB"], options: [{ value: "21m00Tcm4TlvDq8ikWAM", label: "Rachel" }, { value: "pNInz6obpgDQGcFmaJgB", label: "Adam" }], open: true },
		},
	};

	test("labels voices and allows any voice id", () => {
		const schema = getAudioModelSchema("eleven-labs/eleven-v3", eleven);
		expect(schema.voiceLabels).toEqual({ "21m00Tcm4TlvDq8ikWAM": "Rachel", pNInz6obpgDQGcFmaJgB: "Adam" });
		expect(schema.customVoice).toBe(true);
		const params = { ...getDefaultAudioRoomParams("eleven-labs/eleven-v3", eleven), speechVoice: "NfUrCNRReUL9RXS9upG1" };
		expect(buildAudioRequestOptions("speech", "eleven-labs/eleven-v3", params, eleven).voice).toBe("NfUrCNRReUL9RXS9upG1");
	});

	test("drops a voice a closed list does not have", () => {
		const closed = { "audio.speech": { voice: { values: ["alloy", "echo"] } } };
		const params = { ...getDefaultAudioRoomParams("openai/gpt-4o-mini-tts", closed), speechVoice: "nova" };
		expect(buildAudioRequestOptions("speech", "openai/gpt-4o-mini-tts", params, closed).voice).toBeUndefined();
	});

	test("a stored closed list turns off the built-in custom voice field", () => {
		const closed = { "audio.speech": { voice: { values: ["Kore", "Puck"] } } };
		expect(getAudioModelSchema("google/gemini-3.8-flash-tts", closed).customVoice).toBe(false);
	});

	test("stored speed bounds replace the built-in range", () => {
		const params = { "audio.speech": { speed: { type: "number", min: 0.5, max: 2 } } };
		const room = { ...getDefaultAudioRoomParams("openai/gpt-4o-mini-tts", params), speechSpeed: 4 };
		expect(getAudioModelSchema("openai/gpt-4o-mini-tts", params).speedRange).toEqual({ min: 0.5, max: 2 });
		expect(buildAudioRequestOptions("speech", "openai/gpt-4o-mini-tts", room, params).speed).toBe(2);
	});
});
