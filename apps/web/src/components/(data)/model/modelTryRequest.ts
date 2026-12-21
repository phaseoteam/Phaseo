type Message = { role: "user" | "assistant"; content: string };

export function modelTryRequest(model: string, turns: Message[]) {
	const end = turns.at(-1)?.role === "assistant" ? -1 : turns.length;
	const input = turns.slice(0, end).map(({ role, content }) => ({ role, content }));
	if (!input.length) input.push({ role: "user", content: "Hello!" });
	return { model, input, stream: true, meta: true };
}
