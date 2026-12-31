import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { EXECUTORS_BY_PROVIDER } from "@executors/index";

const contractsRoot = path.resolve(import.meta.dirname, "../../../../packages/testing/provider-mock/contracts");

const inheritedContractByProvider: Record<string, string> = {
    ambient: "openai",
    empiriolabs: "openai", // OpenAI text wire; provider-specific Decisions tests cover its native contract.
    scaledown: "openai", // OpenAI chat wire for Summarize/Extract; executor tests cover Decisions.
    subquadratic: "openai", // OpenAI chat wire for Savant; executor tests cover Snap's System One Decisions.
    baidu: "openai",
    doubleword: "openai",
    primalabs: "openai",
    tinfoil: "openai",
    "prime-intellect": "openai",
    tenstorrent: "openai",
    kt: "openai",
    dekallm: "openai",
    river: "openai",
    "pareto-inference": "openai",
    "pearl-research": "openai",
    "ant-digital": "openai",
    nearai: "openai",
    digitalocean: "openai",
    inceptron: "openai",
    modal: "openai",
    verda: "openai",
    inworld: "openai",
    lg: "openai",
    modelscope: "openai",
    reflection: "openai", // Chat wire contract; Reflection-specific controls have executor tests.
    "mistral-eu": "mistral",
    "mistral-zdr": "mistral",
    "google-vertex-us": "google-vertex",
    "io-net": "openai",
    streamlake: "openai",
    switchpoint: "openai",
	"tencent-cloud": "openai",
	"particle-ai": "openai",
	"ionrouter-kimi": "ionrouter",
	"ionrouter-minimax": "ionrouter",
	"confidential-ai": "openai",
	"openinference": "openai",
	"decart": "openai",
	"nextbit": "openai",
	"celeris": "openai",
	"modelrun": "openai",
	"perceptron": "openai",
	"nscale": "openai",
	"requesty": "openai",
	"nano-gpt": "openai",
	"fastrouter": "openai",
	"kilo": "openai",
	"vercel": "openai",
	openrouter: "openai",
	tensorx: "tensorix",
    wafer: "openai",
    "wafer-us": "openai",
    "wafer-zdr": "openai",
};

const providersWithDedicatedNativeContractTests = new Set([
    "assemblyai", // audio only; executors/assemblyai tests cover the speech and Sync STT wire contracts.
    "elevenlabs",
    "fal",
    "fish-audio", // audio only; executors/fish-audio tests cover the TTS and /v1/asr wire contracts.
    "krea", // Native submission and job polling in executors/krea/image-generate.
    "recraft", // Native image contract in executors/recraft/image-generate.
    "mosi", // providers/mosi/audio.test.ts exercises speech, dialogue and transcription through the registry.
    "nace", // decisions only; executors/nace/decisions tests cover the System One wire contract.
    "parallel",
    "private-model",
    "respan",
    "heygen", // Native Turbo Free speech is covered by executors/heygen/audio-speech.
    "speechify", // audio only; executors/speechify tests cover its native speech contract.
    "typesafe",
]);

function operationCoversCapability(capability: string, serializedOperations: string): boolean {
    if (capability === "text.generate") return /(chat|response|message|text|gemini|anthropic)/i.test(serializedOperations);
    if (capability === "video.generate") return /video/i.test(serializedOperations);
    if (capability === "image.generate" || capability === "image.edit") return /image/i.test(serializedOperations);
    if (capability === "music.generate") return /music/i.test(serializedOperations);
    if (capability === "audio.speech") return /(audio|speech)/i.test(serializedOperations);
    if (capability === "embeddings") return /embed/i.test(serializedOperations);
    if (capability === "rerank") return /rerank/i.test(serializedOperations);
    if (capability === "moderations") return /moderat/i.test(serializedOperations);
    return false;
}

describe("provider contract capability coverage", () => {
    it("covers every explicitly registered provider and text executor", async () => {
        const contractIds = new Set(await readdir(contractsRoot));
        const missingProviders: string[] = [];
        const missingCapabilities: string[] = [];

        for (const [providerId, capabilities] of Object.entries(EXECUTORS_BY_PROVIDER)) {
            if (providersWithDedicatedNativeContractTests.has(providerId)) continue;
            const contractId = inheritedContractByProvider[providerId] ?? providerId;
            if (!contractIds.has(contractId)) {
                missingProviders.push(providerId);
                continue;
            }
            const manifest = JSON.parse(await readFile(path.join(contractsRoot, contractId, "manifest.json"), "utf8"));
            const serializedOperations = JSON.stringify(manifest.operations ?? []);
            if (
                Object.hasOwn(capabilities, "text.generate") &&
                !operationCoversCapability("text.generate", serializedOperations)
            ) {
                missingCapabilities.push(`${providerId}:text.generate`);
            }
        }

        expect(missingProviders).toEqual([]);
        expect(missingCapabilities).toEqual([]);
    });
});
