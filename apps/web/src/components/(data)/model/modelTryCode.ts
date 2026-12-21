import { httpExamples } from "./httpExamples";
import { sdkCode, type SdkSample } from "@/lib/chat/sdkExport";
import { integrations } from "@/lib/chat/sdkIntegrations";
import { ANTHROPIC_SDK_BASE_URL, BASE_URL } from "./quickstart/config";
import { modelTryRequest } from "./modelTryRequest";

type Example = { group: string; title: string; id: string; sample?: SdkSample };
const webLanguages = ["TypeScript", "JavaScript", "Python"];
function examples(group: string, languages: string[]): Example[] {
	return languages.map((title) => ({ group, title, id: group + "-" + title }));
}

export const modelTryExamples: Example[] = [
	...examples("HTTP", ["cURL", ...webLanguages, ...httpExamples.map(({ label }) => label), "JSON"]),
	...integrations.filter(({ group }) => group !== "HTTP").flatMap(({ id, title, group, language }) => {
		const example = { id, title, group: "Phaseo " + group, sample: id };
		return language === "typescript"
			? [example, { ...example, id: id + "-js", title: "JavaScript" }]
			: [example];
	}),
	...examples("OpenAI SDK", webLanguages),
	...examples("Anthropic SDK", webLanguages),
	...examples("Vercel AI SDK", ["TypeScript", "JavaScript"]),
];

export function modelTryCode(example: Example, request: ReturnType<typeof modelTryRequest>) {
	const { group, title, sample } = example;
	const { model, input } = request;
	if (sample) {
		// Generic clients deserialize one JSON response. Only use SSE with streaming helpers.
		const body = sample === "sdk-typescript" || sample === "sdk-python"
			? request : { ...request, stream: false };
		return sdkCode({ endpoint: "/responses", body }, sample);
	}

	const python = title === "Python";
	const messages = JSON.stringify(input, null, 2);
	const modelLiteral = JSON.stringify(model);
	if (group === "Vercel AI SDK") return `import { streamText } from "ai";
import { phaseo } from "@phaseo/ai-sdk-provider";

const { textStream } = streamText({
  model: phaseo(${modelLiteral}),
  messages: ${messages.replace(/\n/g, "\n  ")},
});

for await (const chunk of textStream) {
  process.stdout.write(chunk);
}`;

	if (group === "OpenAI SDK" || group === "Anthropic SDK") {
		const anthropic = group === "Anthropic SDK";
		const client = anthropic ? "Anthropic" : "OpenAI";
		const url = anthropic ? ANTHROPIC_SDK_BASE_URL : BASE_URL;
		const method = anthropic ? "messages" : "responses";
		const field = anthropic ? "messages" : "input";
		if (python) return `import os
from ${client.toLowerCase()} import ${client}

client = ${client}(
    api_key=os.environ["PHASEO_API_KEY"],
    base_url="${url}",
)

for event in client.${method}.create(
    model=${modelLiteral},
    ${field}=${messages.replace(/\n/g, "\n    ")},${anthropic ? "\n    max_tokens=1024," : ""}
    stream=True,
):
    print(event)`;

		return `import ${client} from "${anthropic ? "@anthropic-ai/sdk" : "openai"}";

const client = new ${client}({
  apiKey: process.env.PHASEO_API_KEY,
  baseURL: "${url}",
});

const stream = await client.${method}.create({
  model: ${modelLiteral},
  ${field}: ${messages.replace(/\n/g, "\n  ")},${anthropic ? "\n  max_tokens: 1024," : ""}
  stream: true,
});

for await (const event of stream) {
  console.log(event);
}`;
	}

	const body = JSON.stringify(request, null, 2);
	const http = httpExamples.find(({ label }) => label === title);
	if (http) return http.code(BASE_URL + "/responses", body);
	if (title === "JSON") return body;
	if (title === "cURL") return sdkCode({ endpoint: "/responses", body: request }, "curl");
	if (python) return `import os
import requests

with requests.post(
    "${BASE_URL}/responses",
    headers={"Authorization": "Bearer " + os.environ["PHASEO_API_KEY"]},
    json={
        "model": ${modelLiteral},
        "input": ${messages.replace(/\n/g, "\n        ")},
        "stream": True,
        "meta": True,
    },
    stream=True,
) as response:
    response.raise_for_status()
    for line in response.iter_lines():
        if line:
            print(line.decode("utf-8"))`;

	return `const response = await fetch("${BASE_URL}/responses", {
  method: "POST",
  headers: {
    Authorization: "Bearer " + process.env.PHASEO_API_KEY,
    "Content-Type": "application/json",
  },
  body: JSON.stringify(${body.replace(/\n/g, "\n  ")}),
});
if (!response.ok || !response.body) throw new Error(await response.text());
for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
  process.stdout.write(chunk);
}`;
}
