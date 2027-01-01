// lib/gateway/providers/google-ai-studio/endpoints/images.ts
// Purpose: Provider endpoint adapter for google-ai-studio (images).
// Why: Encapsulates provider-specific request/response mapping.
// How: Defines provider-specific endpoint adapters and configuration helpers.

import type { ProviderExecuteArgs, AdapterResult } from "../../types";
import { ImagesGenerationSchema, type ImagesGenerationRequest } from "@core/schemas";
import { sanitizePayload } from "../../utils";
import { getBindings } from "@/runtime/env";
import { computeBillAfterProviderCharge } from "@pipeline/pricing/engine";
import { buildImagePricingRequestOptions } from "@core/image-request-options";
import { resolveProviderKey, type ResolvedKey } from "../../keys";
import { normalizeGoogleUsage } from "../usage";

const BASE_URL = "https://generativelanguage.googleapis.com";

async function resolveApiKey(args: ProviderExecuteArgs): Promise<ResolvedKey> {
    return resolveProviderKey(args, () => getBindings().GOOGLE_AI_STUDIO_API_KEY);
}

function baseHeaders() {
    return {
        "Content-Type": "application/json",
    };
}

function isGeminiImageModel(model: string): boolean {
    const normalized = String(model ?? "").trim().toLowerCase();
    return normalized.includes("gemini") || normalized.includes("nano-banana");
}

function gcd(a: number, b: number): number {
    let x = Math.abs(a);
    let y = Math.abs(b);
    while (y !== 0) {
        const r = x % y;
        x = y;
        y = r;
    }
    return x || 1;
}

// Gemini 3 Pro Image and 2.5 Flash Image take these 10 ratios; Gemini 3.1 Flash
// Image and Nano Banana 2.1 add 1:4, 4:1, 1:8 and 8:1.
// https://aistudio.google.com/docs/image-generation
const GOOGLE_IMAGE_STANDARD_ASPECT_RATIOS = [
    "1:1",
    "2:3",
    "3:2",
    "3:4",
    "4:3",
    "4:5",
    "5:4",
    "9:16",
    "16:9",
    "21:9",
] as const;

const GOOGLE_IMAGE_EXTENDED_ASPECT_RATIOS = [
    ...GOOGLE_IMAGE_STANDARD_ASPECT_RATIOS,
    "1:4",
    "1:8",
    "4:1",
    "8:1",
] as const;

/** The aspect ratios a Google image model accepts. */
export function googleImageAspectRatios(model: string): readonly string[] {
    return /gemini-3-pro-image|gemini-2[.-]5-flash-image/i.test(model)
        ? GOOGLE_IMAGE_STANDARD_ASPECT_RATIOS
        : GOOGLE_IMAGE_EXTENDED_ASPECT_RATIOS;
}

function parseRatio(value: string): { width: number; height: number } | null {
    const match = /^(\d+):(\d+)$/i.exec(value.trim());
    if (!match) return null;
    const width = Number(match[1]);
    const height = Number(match[2]);
    if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
        return null;
    }
    return { width, height };
}

function closestSupportedAspectRatio(width: number, height: number, allowed: readonly string[]): string | undefined {
    if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
        return undefined;
    }
    const target = width / height;
    let bestRatio: string | undefined;
    let bestDelta = Number.POSITIVE_INFINITY;
    for (const ratio of allowed) {
        const parsed = parseRatio(ratio);
        if (!parsed) continue;
        const candidate = parsed.width / parsed.height;
        const delta = Math.abs(target - candidate);
        if (delta < bestDelta) {
            bestDelta = delta;
            bestRatio = ratio;
        }
    }
    return bestRatio;
}

/** A size (ratio or WIDTHxHEIGHT) as the nearest ratio in `allowed`. */
export function toAspectRatio(size: string | undefined, allowed: readonly string[]): string | undefined {
    if (!size) return undefined;
    const ratioLike = parseRatio(size);
    if (ratioLike) {
        const ratioLabel = `${ratioLike.width}:${ratioLike.height}`;
        if (allowed.includes(ratioLabel)) {
            return ratioLabel;
        }
        return closestSupportedAspectRatio(ratioLike.width, ratioLike.height, allowed);
    }
    const dimensionLike = /^(\d+)x(\d+)$/i.exec(size.trim());
    if (!dimensionLike) return undefined;
    const width = Number(dimensionLike[1]);
    const height = Number(dimensionLike[2]);
    if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
        return undefined;
    }
    const divisor = gcd(width, height);
    const reducedWidth = Math.floor(width / divisor);
    const reducedHeight = Math.floor(height / divisor);
    const reducedRatio = `${reducedWidth}:${reducedHeight}`;
    if (allowed.includes(reducedRatio)) {
        return reducedRatio;
    }
    return closestSupportedAspectRatio(width, height, allowed);
}

// 8K is Nano Banana 3's top size (8192x8192, 11,340 output tokens), per Google's AI Studio card.
export function toGeminiImageSize(quality: string | undefined): "512" | "1K" | "2K" | "4K" | "8K" | undefined {
    if (!quality) return undefined;
    const normalized = quality.trim().toUpperCase();
    if (normalized === "512") return "512";
    if (normalized === "1K") return "1K";
    if (normalized === "2K") return "2K";
    if (normalized === "4K") return "4K";
    if (normalized === "8K") return "8K";
    return undefined;
}

function mapGatewayToGoogleImages(body: ImagesGenerationRequest) {
    const aspectRatio = toAspectRatio(body.size, googleImageAspectRatios(body.model));
    return {
        prompt: body.prompt,
        ...(typeof body.n === "number" ? { numberOfImages: body.n } : {}),
        ...(aspectRatio ? { aspectRatio } : {}),
    };
}

/**
 * `background` as Gemini's ImageConfig.background. Only Nano Banana 3 has native alpha
 * transparency (https://aistudio.google.com/docs/image-generation); other Gemini image models
 * don't take the field, so it is left out for them.
 */
export function toGeminiBackground(model: string, background: string | undefined): "AUTO" | "TRANSPARENT" | "OPAQUE" | undefined {
    if (!background || !/nano-banana-3/i.test(model)) return undefined;
    if (background === "transparent") return "TRANSPARENT";
    if (background === "opaque") return "OPAQUE";
    if (background === "auto") return "AUTO";
    return undefined;
}

/**
 * `output_format` on Nano Banana 3, checked against the Gemini API on 2026-12-08 with invalid-value
 * probes (no image generated): png and jpeg go in `generationConfig.responseFormat.image.mimeType`
 * (IMAGE_PNG / IMAGE_JPEG; IMAGE_WEBP is rejected), and svg is `imageConfig.task: SVG_LAYERING`,
 * which returns an `image/svg+xml` part plus a flattened PNG preview.
 */
export function toGeminiOutputFormat(
    model: string,
    outputFormat: string | undefined,
): { mimeType?: "IMAGE_PNG" | "IMAGE_JPEG"; task?: "SVG_LAYERING" } | undefined {
    if (!outputFormat || !/nano-banana-3/i.test(model)) return undefined;
    if (outputFormat === "png") return { mimeType: "IMAGE_PNG" };
    if (outputFormat === "jpeg") return { mimeType: "IMAGE_JPEG" };
    if (outputFormat === "svg") return { task: "SVG_LAYERING" };
    return undefined;
}

function mapGatewayToGeminiGenerateContent(body: ImagesGenerationRequest) {
    const imageConfig: Record<string, unknown> = {};
    const aspectRatio = toAspectRatio(body.size, googleImageAspectRatios(body.model));
    const imageSize = toGeminiImageSize(body.quality);
    const background = toGeminiBackground(body.model, body.background);
    const outputFormat = toGeminiOutputFormat(body.model, body.output_format);
    if (aspectRatio) imageConfig.aspectRatio = aspectRatio;
    if (imageSize) imageConfig.imageSize = imageSize;
    if (background) imageConfig.background = background;
    if (outputFormat?.task) imageConfig.task = outputFormat.task;

    const generationConfig: Record<string, unknown> = {
        responseModalities: ["IMAGE"],
    };
    if (outputFormat?.mimeType) {
        generationConfig.responseFormat = { image: { mimeType: outputFormat.mimeType } };
    }
    if (typeof body.n === "number" && Number.isFinite(body.n)) {
        generationConfig.candidateCount = Math.max(1, Math.min(4, Math.floor(body.n)));
    }
    if (Object.keys(imageConfig).length > 0) {
        generationConfig.imageConfig = imageConfig;
    }

    return {
        contents: [
            {
                role: "user",
                parts: [{ text: body.prompt }],
            },
        ],
        generationConfig,
    };
}

function mapGoogleGenerateImageToGatewayImages(json: any): any {
    const data: Array<Record<string, unknown>> = [];

    for (const item of json?.generatedImages ?? []) {
        const bytes = item?.image?.imageBytes ?? item?.imageBytes;
        if (typeof bytes === "string" && bytes.trim()) {
            data.push({ b64_json: bytes.trim() });
            continue;
        }
        const uri = item?.image?.uri ?? item?.uri;
        if (typeof uri === "string" && uri.trim()) {
            data.push({ url: uri.trim() });
        }
    }

    for (const candidate of json?.candidates ?? []) {
        const output = candidate?.output;
        if (typeof output === "string" && output.trim()) {
            data.push({ url: output.trim() });
        }
    }

    const usage = normalizeGoogleUsage(json?.usageMetadata);
    return {
        created: Math.floor(Date.now() / 1000),
        data,
        ...(usage ? { usage } : {}),
    };
}

const GEMINI_IMAGE_MIME_FORMATS: Record<string, "png" | "jpeg" | "webp" | "svg"> = {
    "image/png": "png",
    "image/jpeg": "jpeg",
    "image/webp": "webp",
    "image/svg+xml": "svg",
};

export function mapGeminiGenerateContentToGatewayImages(json: any, requestedFormat?: string): any {
    const images: Array<{ item: Record<string, unknown>; format?: string }> = [];

    for (const candidate of json?.candidates ?? []) {
        const parts = candidate?.content?.parts ?? [];
        for (const part of parts) {
            // Interim images from thinking are not outputs (Nano Banana 3 can return up to two).
            if (part?.thought === true) continue;
            const inline = part?.inline_data ?? part?.inlineData;
            const imageBytes = inline?.data;
            if (typeof imageBytes === "string" && imageBytes.trim()) {
                const mime = String(inline?.mime_type ?? inline?.mimeType ?? "").toLowerCase();
                images.push({ item: { b64_json: imageBytes.trim() }, format: GEMINI_IMAGE_MIME_FORMATS[mime] });
                continue;
            }
            const text = part?.text;
            if (typeof text === "string" && /^https?:\/\//i.test(text.trim())) {
                images.push({ item: { url: text.trim() } });
            }
        }
    }

    // SVG layering also returns a flattened PNG preview; an SVG request gets the SVG.
    const svgs = images.filter((image) => image.format === "svg");
    const kept = requestedFormat === "svg" && svgs.length > 0 ? svgs : images;
    const formats = new Set(kept.map((image) => image.format));
    const outputFormat = formats.size === 1 ? [...formats][0] : undefined;

    const usage = normalizeGoogleUsage(json?.usageMetadata);
    return {
        created: Math.floor(Date.now() / 1000),
        ...(outputFormat ? { output_format: outputFormat } : {}),
        data: kept.map((image) => image.item),
        ...(usage ? { usage } : {}),
    };
}

export async function exec(args: ProviderExecuteArgs): Promise<AdapterResult> {
    const keyInfo = await resolveApiKey(args);
    const key = keyInfo.key;
    const sanitizedBody = sanitizePayload(ImagesGenerationSchema, args.body);
    const modifiedBody: ImagesGenerationRequest = {
        ...sanitizedBody,
        model: args.providerModelSlug || args.model,
    };
    const modelForUrl = args.providerModelSlug || args.model;
    const useGeminiContentEndpoint = isGeminiImageModel(modelForUrl);
    const req = useGeminiContentEndpoint
        ? mapGatewayToGeminiGenerateContent(modifiedBody)
        : mapGatewayToGoogleImages(modifiedBody);
    const path = useGeminiContentEndpoint ? "generateContent" : "generateImage";
    const res = await (args.upstreamTiming?.fetch ?? fetch)(`${BASE_URL}/v1beta/models/${encodeURIComponent(modelForUrl)}:${path}?key=${encodeURIComponent(key)}`, {
        method: "POST",
        headers: baseHeaders(),
        body: JSON.stringify(req),
    });
    const bill = {
        cost_cents: 0,
        currency: "USD" as const,
        usage: undefined as any,
        upstream_id: res.headers.get("x-request-id"),
        finish_reason: null,
    };
    const json = await res.clone().json().catch(() => null);
    const normalized = json
        ? (useGeminiContentEndpoint
            ? mapGeminiGenerateContentToGatewayImages(json, modifiedBody.output_format)
            : mapGoogleGenerateImageToGatewayImages(json))
        : undefined;
    
    // Calculate pricing
    if (res.ok && args.pricingCard) {
        const usageMeters: Record<string, number> = normalized?.usage && typeof normalized.usage === "object"
            ? { ...(normalized.usage as Record<string, number>), requests: 1 }
            : { requests: 1, total_tokens: 0 };
        // Google has charged by now: price with the request's image size and never throw.
        const pricedUsage = computeBillAfterProviderCharge(
            usageMeters,
            args.pricingCard,
            buildImagePricingRequestOptions({ ...modifiedBody, model: modelForUrl }, usageMeters),
        );
        bill.cost_cents = pricedUsage.pricing.total_cents;
        bill.currency = pricedUsage.pricing.currency;
        bill.usage = pricedUsage;
    }
    
    return { kind: "completed", upstream: res, bill, normalized, keySource: keyInfo.source, byokKeyId: keyInfo.byokId };
}









