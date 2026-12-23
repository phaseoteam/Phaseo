export type Completion = {
	text: string;
	finish: string;
	input: number;
	output: number;
	chunks: number;
};

// Only the private simulator's OpenAI chat format is accepted. A closed
// connection alone is not proof of a successful generation.
export async function readFakeCompletion(response: Response, stream: boolean, progress: (text: string) => void) {
	const result: Completion = { text: "", finish: "", input: 0, output: 0, chunks: 0 };
	function accept(payload: string) {
		const frame = JSON.parse(payload);
		const choice = frame.choices[0];
		const message = stream ? choice?.delta : choice?.message;
		const part = message?.tool_calls?.[0]?.function.arguments ?? message?.content;
		if (part) {
			result.text += part;
			result.chunks++;
			progress(result.text);
		}
		if (choice?.finish_reason) result.finish = choice.finish_reason;
		if (frame.usage) {
			result.input = frame.usage.prompt_tokens;
			result.output = frame.usage.completion_tokens;
		}
	}
	if (!stream) {
		accept(await response.text());
	} else {
		await readFakeEvents(response, data => {
			if (data === "[DONE]") return true;
			accept(data);
			return false;
		});
	}
	if (!result.finish || !result.output || !result.chunks) throw Error("missing_result");
	return result;
}

export async function readFakeEvents(response: Response, accept: (data: string) => boolean) {
	if (!response.body || !response.headers.get("content-type")?.includes("text/event-stream")) throw Error("invalid_stream");
	const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
	let buffer = "";
	let complete = false;
	try {
		while (true) {
			const { value, done } = await reader.read();
			if (done) break;
			buffer += value;
			const events = buffer.split(/\r?\n\r?\n/);
			buffer = events.pop()!;
			for (const event of events) {
				const data = event.split(/\r?\n/).find(line => line.startsWith("data:"))?.slice(5).trim();
				if (!data || complete) throw Error("invalid_stream");
				complete = accept(data);
			}
		}
		if (!complete || buffer.trim()) throw Error("incomplete_stream");
	} finally {
		await reader.cancel().catch(() => {});
	}
}
