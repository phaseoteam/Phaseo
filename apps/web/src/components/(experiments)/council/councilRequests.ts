// Council model calls: plain and streamed Responses requests, and analysis with one JSON repair pass.
import { extractResponseText } from "@/components/(chat)/chatPayload";
import { fetchChatWebApi } from "@/lib/web-api/client";
import type { CouncilAnalysis } from "./councilTypes";
import { parseAnalysis, hasAnalysisContent } from "./councilAnalysis";

function extractOutputTokens(payload: any): number | null {
	const candidates = [
		payload?.usage?.output_tokens,
		payload?.response?.usage?.output_tokens,
		payload?.output_tokens,
		payload?.response?.output_tokens,
		payload?.usage?.completion_tokens,
		payload?.response?.usage?.completion_tokens,
	];
	for (const value of candidates) {
		if (typeof value === "number" && Number.isFinite(value)) {
			return Math.max(0, Math.round(value));
		}
	}
	return null;
}

export async function callResponsesText(model: string, input: string) {
	try {
		const response = await fetchChatWebApi("/api/chat/text", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				requestBody: { model, input },
			}),
		});
		if (!response.ok) {
			const payload = (await response.json().catch(() => null)) as
				| { message?: string; error?: string }
				| null;
			return {
				ok: false as const,
				error: payload?.message || payload?.error || `Request failed (${response.status}).`,
			};
		}
		const payload = await response.json().catch(() => null);
		if (!payload) return { ok: true as const, text: "", outputTokens: null };
		return {
			ok: true as const,
			text: extractResponseText(payload),
			outputTokens: extractOutputTokens(payload),
		};
	} catch {
		return { ok: false as const, error: "Request failed." };
	}
}

export async function callResponsesStream(
	model: string,
	input: string,
	onDelta: (delta: string) => void,
) {
	try {
		const response = await fetchChatWebApi("/api/chat/text", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				requestBody: { model, input, stream: true },
			}),
		});
		if (!response.ok) {
			const payload = (await response.json().catch(() => null)) as
				| { message?: string; error?: string }
				| null;
			return {
				ok: false as const,
				error: payload?.message || payload?.error || `Request failed (${response.status}).`,
			};
		}
		if (!response.body) {
			const payload = await response.json().catch(() => null);
			const text = payload ? extractResponseText(payload) : "";
			if (text) onDelta(text);
			return { ok: true as const, text };
		}
		const reader = response.body.getReader();
		const decoder = new TextDecoder();
		let buffer = "";
		let text = "";

		const append = (chunk: string) => {
			if (!chunk) return;
			text += chunk;
			onDelta(chunk);
		};

		const consumeFrame = (frame: string) => {
			const lines = frame.split(/\r?\n/);
			let frameEventType = "";
			const frameDataLines: string[] = [];
			for (const line of lines) {
				const trimmed = line.trim();
				if (!trimmed) continue;
				if (trimmed.startsWith("event:")) {
					frameEventType = trimmed.slice(6).trim();
					continue;
				}
				if (trimmed.startsWith("data:")) {
					frameDataLines.push(trimmed.slice(5).trimStart());
				}
			}
			const data = frameDataLines.join("").trim();
			if (!data || data === "[DONE]") return;
			try {
				const parsed = JSON.parse(data);
				const frameType = parsed?.type ?? frameEventType;
				if (frameType === "response.output_text.delta") {
					if (typeof parsed?.delta === "string") {
						append(parsed.delta);
					}
					return;
				}
				if (frameType === "response.output_text.done") {
					if (typeof parsed?.text === "string" && parsed.text.length > text.length) {
						append(parsed.text.slice(text.length));
					}
					return;
				}
				if (frameType === "response.completed") {
					const completed = extractResponseText(parsed?.response ?? parsed);
					if (completed && completed.length > text.length) {
						append(completed.slice(text.length));
					}
					return;
				}
				const fallbackDelta =
					parsed?.choices?.[0]?.delta?.content ??
					(typeof parsed?.delta === "string" ? parsed.delta : "");
				if (typeof fallbackDelta === "string") {
					append(fallbackDelta);
				}
			} catch {
				return;
			}
		};

		while (true) {
			const { value, done } = await reader.read();
			if (done) break;
			buffer += decoder.decode(value, { stream: true });
			const frames = buffer.split(/\r?\n\r?\n/);
			buffer = frames.pop() ?? "";
			for (const frame of frames) consumeFrame(frame);
		}
		if (buffer.trim()) consumeFrame(buffer);

		return { ok: true as const, text };
	} catch {
		return { ok: false as const, error: "Request failed." };
	}
}

export async function runAnalysisWithRepair(
	model: string,
	analysisPrompt: string,
	invalidAnalysisMessage = "Analysis returned non-JSON output.",
): Promise<{ ok: true; analysis: CouncilAnalysis } | { ok: false; error: string }> {
	const initial = await callResponsesText(model, analysisPrompt);
	if (!initial.ok) return initial;
	const parsed = parseAnalysis(initial.text, invalidAnalysisMessage);
	if (hasAnalysisContent(parsed)) {
		return { ok: true, analysis: parsed };
	}

	const repairPrompt = `You are repairing structured analysis JSON.

Task:
- Convert the following model output into valid JSON with exactly these top-level keys:
  agreement, key_differences, partial_coverage, unique_insights, blind_spots
- Keep only information present in the original output.
- Return JSON only.

Original output:
${initial.text}`;
	const repaired = await callResponsesText(model, repairPrompt);
	if (!repaired.ok) {
		return { ok: true, analysis: parsed };
	}
	const repairedParsed = parseAnalysis(repaired.text, invalidAnalysisMessage);
	return {
		ok: true,
		analysis: hasAnalysisContent(repairedParsed) ? repairedParsed : parsed,
	};
}
