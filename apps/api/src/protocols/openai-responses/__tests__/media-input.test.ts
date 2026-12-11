import { describe, expect, it } from "vitest";
import { decodeOpenAIResponsesRequest } from "../decode";
import { ResponsesSchema } from "@core/schemas";
import { irToOpenAIResponses } from "@executors/_shared/text-generate/openai-compat/transform";

function decode(input: any[]) {
	return decodeOpenAIResponsesRequest({ model: "openai/gpt-5.5", input } as any);
}

function userContent(input: any[]) {
	return decode(input).messages[0]?.content;
}

describe("Responses media input decoding", () => {
	it("preserves persistent deadline and clock history for stateless replay", () => {
		const items = [{ type: "reasoning_deadline", id: "rd_1", deadline: "2026-12-12T00:00:00Z", reason: "activated" }, { type: "current_time_reminder", id: "ctr_1", current_time: "2026-12-11T00:00:00Z" }, { type: "configuration_update", reasoning: { experimental: { persistent: { deadline: "24h" } } } }];
		const request = ResponsesSchema.parse({ model: "openai/gpt-6.3-astra", input: items, tools: [{ type: "clock" }], reasoning: { experimental: { persistent: { deadline: "24h" } } } });
		const ir = decodeOpenAIResponsesRequest(request);
		expect(ir.reasoning?.persistentDeadline).toBe("24h");
		expect(ir.messages.map((message) => message.role !== "tool" && message.content[0])).toEqual(items.map((item) => ({ type: "responses_item", item })));
	});

	it("rejects incompatible persistent reasoning settings", () => {
		const base = { model: "openai/gpt-6.3-astra", input: "hi", reasoning: { experimental: { persistent: { deadline: "24h" } } } };
		expect(ResponsesSchema.safeParse(base).success).toBe(false);
		expect(ResponsesSchema.safeParse({ ...base, tools: [{ type: "clock" }], reasoning: { ...base.reasoning, effort: "high" } }).success).toBe(false);
		expect(ResponsesSchema.safeParse({ ...base, tools: [{ type: "clock" }], reasoning: { ...base.reasoning, enabled: false } }).success).toBe(false);
		expect(ResponsesSchema.safeParse({ ...base, tools: [{ type: "clock" }], reasoning: { ...base.reasoning, max_tokens: 0 } }).success).toBe(false);
		expect(ResponsesSchema.safeParse({ ...base, tools: [{ type: "clock" }], reasoning_effort: "low" }).success).toBe(false);
		expect(ResponsesSchema.safeParse({ ...base, tools: [{ type: "clock" }], thinking: { type: "disabled" } }).success).toBe(false);
		expect(ResponsesSchema.safeParse({ ...base, tools: [{ type: "clock" }], truncation: "auto" }).success).toBe(false);
	});
	it("retains OpenAI audio and video reference fields", () => {
		const audio = { type: "input_audio", audio_url: "data:audio/pcm;base64,AQID", format: { type: "audio/pcm", sample_rate: 16000 } };
		const video = { type: "input_video_reference", execution: "server", file_id: "file-video" };
		expect(userContent([{ role: "user", content: [audio, video] }])).toEqual([
			{ type: "responses_media", modality: "audio", block: audio },
			{ type: "responses_media", modality: "video", block: video },
		]);
	});

	it("keeps inline audio portable while preserving OpenAI-specific fields", () => {
		const audio = { type: "input_audio", audio_url: "data:audio/wav;base64,AQID", prompt_cache_breakpoint: { mode: "explicit" } };
		const ir = decodeOpenAIResponsesRequest({ model: "openai/gpt-6.3-astra", input: [{ role: "user", content: [audio] }] } as any);
		expect(ir.messages[0].content[0].type).toBe("audio");
		expect(irToOpenAIResponses(ir, "gpt-6.3-astra", "openai").input[0].content).toEqual([audio]);
	});

	it("round trips a client video read and its media output", () => {
		const items = [
			{ role: "user", content: [{ type: "input_video_reference", execution: "client", video_id: "clip" }, { type: "input_text", text: "Summarize." }] },
			{ type: "video_read_call", id: "vrc_1", call_id: "call_1", execution: "client", video_id: "clip", start_seconds: 1, end_seconds: 3 },
			{ type: "video_read_call_output", call_id: "call_1", execution: "client", status: "completed", output: { frames: [{ timestamp_seconds: 1, image_url: "data:image/jpeg;base64,AQ==" }], audio: { start_seconds: 1, audio_url: "data:audio/wav;base64,AQ==" } } },
		];
		const input = ResponsesSchema.parse({ model: "openai/gpt-6.3-astra", input: items, tools: [{ type: "video_read", execution: "client" }] });
		const upstream = irToOpenAIResponses(decodeOpenAIResponsesRequest(input), "gpt-6.3-astra", "openai");
		expect(upstream.input[0].content).toEqual(items[0].content);
		expect(upstream.input.slice(1)).toEqual(items.slice(1));
		expect(upstream.tools).toEqual([{ type: "video_read", execution: "client" }]);
	});

	it("validates native media sources before provider execution", () => {
		const parse = (part: any) => ResponsesSchema.safeParse({ model: "openai/gpt-6.3-astra", input: [{ role: "user", content: [part] }], ...(part.type === "input_video_reference" ? { tools: [{ type: "video_read", execution: part.execution }] } : {}) });
		expect(parse({ type: "input_audio", audio_url: "data:audio/wav;base64,AQID" }).success).toBe(true);
		expect(parse({ type: "input_audio", file_id: "file-audio" }).success).toBe(true);
		expect(parse({ type: "input_audio", file_id: "file-audio", audio_url: "data:audio/wav;base64,AQID" }).success).toBe(false);
		expect(parse({ type: "input_audio", audio_url: "https://example.com/audio.wav" }).success).toBe(false);
		expect(parse({ type: "input_video_reference", execution: "server", file_id: "file-video" }).success).toBe(true);
		expect(parse({ type: "input_video_reference", execution: "client", video_id: "clip" }).success).toBe(true);
		expect(parse({ type: "input_video_reference", execution: "server", video_id: "clip" }).success).toBe(false);
		expect(ResponsesSchema.safeParse({ model: "openai/gpt-6.3-astra", input: [{ role: "user", content: [{ type: "input_video_reference", execution: "server", file_id: "file-video" }] }] }).success).toBe(false);
	});
	it("keeps input_image detail, which sits on the part next to a string image_url", () => {
		expect(userContent([{
			role: "user",
			content: [
				{ type: "input_image", image_url: "https://example.com/cat.png", detail: "low" },
				{ type: "input_image", image_url: "data:image/png;base64,aGVsbG8=", detail: "original" },
			],
		}])).toEqual([
			expect.objectContaining({ type: "image", source: "url", data: "https://example.com/cat.png", detail: "low" }),
			expect.objectContaining({ type: "image", source: "data", data: "aGVsbG8=", mimeType: "image/png", detail: "original" }),
		]);
	});

	it("decodes an input_image sent by file_id as an image file reference, not text", () => {
		const content = userContent([{
			role: "user",
			content: [{ type: "input_image", file_id: "file-img123", detail: "high" }],
		}]);
		expect(content).toEqual([expect.objectContaining({ type: "image", source: "id", data: "file-img123", detail: "high" })]);
		expect(JSON.stringify(content)).not.toContain("[object Object]");
	});

	it("keeps top-level input_image and input_file items", () => {
		expect(decode([
			{ type: "input_image", file_id: "file-img123" },
			{ type: "input_file", file_id: "file-doc456", filename: "report.pdf" },
		]).messages[0]?.content).toEqual([
			expect.objectContaining({ type: "image", source: "id", data: "file-img123" }),
			expect.objectContaining({ type: "file", source: "id", data: "file-doc456", filename: "report.pdf" }),
		]);
	});

	it("decodes Gemini-shaped parts into IR media instead of [object Object] text", () => {
		const content = userContent([{
			role: "user",
			content: [
				{ text: "What is in these?" },
				{ inlineData: { mimeType: "image/png", data: "aW1n" } },
				{ inline_data: { mime_type: "audio/mpeg", data: "YXVk" } },
				{ inlineData: { mimeType: "application/pdf", data: "JVBERi0x" } },
				{ fileData: { mimeType: "video/mp4", fileUri: "https://www.youtube.com/watch?v=abc" } },
				{ file_data: { mime_type: "application/pdf", file_uri: "files/doc123" } },
				{ fileData: { mimeType: "image/jpeg", fileUri: "https://example.com/photo.jpg" } },
			],
		}]);
		expect(content).toEqual([
			{ type: "text", text: "What is in these?" },
			{ type: "image", source: "data", data: "aW1n", mimeType: "image/png" },
			{ type: "audio", source: "data", data: "YXVk", format: "mp3" },
			{ type: "file", source: "data", data: "JVBERi0x", mimeType: "application/pdf" },
			{ type: "video", source: "url", url: "https://www.youtube.com/watch?v=abc" },
			{ type: "file", source: "id", data: "files/doc123", mimeType: "application/pdf" },
			{ type: "image", source: "url", data: "https://example.com/photo.jpg", mimeType: "image/jpeg" },
		]);
		expect(JSON.stringify(content)).not.toContain("[object Object]");
	});

	it("keeps Gemini Files API audio and video as provider-owned file references", () => {
		expect(userContent([{
			role: "user",
			content: [
				{ fileData: { mimeType: "audio/mpeg", fileUri: "files/abc" } },
				{ file_data: { mime_type: "audio/wav", file_uri: "https://generativelanguage.googleapis.com/v1beta/files/def" } },
				{ fileData: { mimeType: "video/mp4", fileUri: "files/ghi" } },
				{ fileData: { mimeType: "audio/mpeg", fileUri: "https://cdn.example/clip.mp3" } },
			],
		}])).toEqual([
			{ type: "file", source: "id", data: "files/abc", mimeType: "audio/mpeg" },
			{ type: "file", source: "id", data: "https://generativelanguage.googleapis.com/v1beta/files/def", mimeType: "audio/wav" },
			{ type: "file", source: "id", data: "files/ghi", mimeType: "video/mp4" },
			{ type: "audio", source: "url", data: "https://cdn.example/clip.mp3", format: "mp3" },
		]);
	});

	it("treats top-level Gemini parts as user content", () => {
		expect(decode([{ inlineData: { mimeType: "image/webp", data: "d2Vi" } }]).messages[0]).toEqual({
			role: "user",
			content: [{ type: "image", source: "data", data: "d2Vi", mimeType: "image/webp" }],
		});
	});
});
