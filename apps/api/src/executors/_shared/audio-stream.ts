/** Errors a stream that ends before any audio byte, so the stream failure path suppresses billing. */
export function failIfEmpty(source: ReadableStream<Uint8Array>, provider: string): ReadableStream<Uint8Array> {
	const reader = source.getReader();
	let sawAudio = false;
	return new ReadableStream<Uint8Array>({
		async pull(controller) {
			const chunk = await reader.read();
			if (chunk.done) {
				if (sawAudio) controller.close();
				else controller.error(new Error(provider + " speech stream ended without audio"));
				return;
			}
			if (chunk.value?.byteLength) sawAudio = true;
			controller.enqueue(chunk.value);
		},
		async cancel(reason) {
			await reader.cancel(reason).catch(() => undefined);
		},
	});
}
