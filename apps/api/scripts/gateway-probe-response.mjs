// Subscribe before yielding. Headers, data and END_STREAM can arrive together.
export async function readProbeResponse(stream) {
	const result = await new Promise((resolve, reject) => {
		let status;
		let body = "";
		// The request's AbortSignal can emit an error even during stream cleanup.
		stream.on("error", reject);
		stream.once("response", headers => {
			status = headers[":status"];
			if (status !== 200) resolve({ status });
		});
		stream.setEncoding("utf8");
		stream.on("data", chunk => {
			if (status !== 200) return;
			if (body.length + chunk.length > 8192) {
				reject(new Error("oversized response"));
				return;
			}
			body += chunk;
		});
		stream.once("end", () => {
			if (status === 200) resolve({ status, body });
			else if (!status) reject(new Error("missing response headers"));
		});
		stream.once("close", () => {
			if (!stream.readableEnded) reject(new Error("premature stream close"));
		});
	});
	return result.status === 200 ? { status: 200, data: JSON.parse(result.body) } : result;
}

// Leave headroom below the observed 10,000-response disconnect.
// The largest individual stage is 5,000 requests.
export function rotateBeforeStage(sent, count) {
	return sent + count > 9000;
}
