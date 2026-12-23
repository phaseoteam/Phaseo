// lib/gateway/before/utils.ts
// Purpose: Before-stage helpers for auth, validation, and context building.
// Why: Small helpers for model extraction and candidate construction.
// How: Provides focused utilities used during request preflight.

import * as z from "zod";
import { adapterFor } from "@providers/index";
import type { Endpoint } from "@core/types";
import { routeOutputTokenLimit } from "@core/route-token-limits";
import type { ProviderCandidate } from "./types";
import type { GatewayContextData } from "./types";
import type { ProviderCandidateBuildDiagnostics } from "./types";
import { resolveEffectiveDataPolicy } from "./dataPolicy";

export function formatZodErrors(error: z.ZodError) {
    return error.issues.map((issue) => ({
        message: issue.message,
        path: issue.path,
        keyword: issue.code,
        params: {},
    }));
}

export function extractModel(body: any): string | null {
    if (!body || typeof body !== "object") return null;
    const raw = (body as any).model;
    if (typeof raw !== "string") return null;
    const trimmed = raw.trim();
    if (!trimmed.length) return null;
    return trimmed;
}

export function buildProviderCandidatesWithDiagnostics(
    ctx: GatewayContextData,
): { candidates: ProviderCandidate[]; diagnostics: ProviderCandidateBuildDiagnostics } {
    const droppedUnsupportedEndpoint: string[] = [];
    const droppedMissingAdapter: Array<{ providerId: string; endpoint: Endpoint }> = [];
    const candidates: ProviderCandidate[] = [];
    const endpoint = ctx.endpoint as Endpoint;

    for (const provider of ctx.providers ?? []) {
        if (!provider.supportsEndpoint) {
            droppedUnsupportedEndpoint.push(provider.providerId);
            continue;
        }
        const adapter = adapterFor(provider.providerId, endpoint);
        if (!adapter) {
            droppedMissingAdapter.push({
                providerId: provider.providerId,
                endpoint,
            });
            continue;
        }
        const effectiveDataPolicy = resolveEffectiveDataPolicy({ endpoint, provider, model: ctx.resolvedModel ?? provider.apiModelId ?? provider.providerModelSlug });
        candidates.push({
            providerId: provider.providerId,
			credentialMode: provider.credentialMode ?? "managed_and_byok",
            providerFamilyId: provider.providerFamilyId ?? null,
            offerScope: provider.offerScope ?? null,
            offerLabel: provider.offerLabel ?? null,
			dataPolicyVariant: provider.dataPolicyVariant ?? "standard",
            apiModelId: provider.apiModelId ?? null,
            accessScope: provider.accessScope ?? "public",
            pricingKey: provider.pricingKey ?? provider.providerId,
            providerStatus: provider.providerStatus ?? "active",
            externalRoutingOverride: provider.externalRoutingOverride === true,
            providerRoutingStatus: provider.providerRoutingStatus ?? "active",
            modelRoutingStatus: provider.modelRoutingStatus ?? "active",
            capabilityStatus: provider.capabilityStatus ?? "active",
            residencyMode: provider.residencyMode ?? null,
            executionRegions: provider.executionRegions ?? null,
            dataRegions: provider.dataRegions ?? null,
            zeroDataRetention:
                effectiveDataPolicy.zdrEligibility === "eligible"
                    ? true
                    : false,
            trustedExecution: provider.trustedExecution === true,
            promptTrainingPolicy: provider.promptTrainingPolicy ?? null,
            dataPolicyTier: effectiveDataPolicy.tier,
            dataPolicyConfidence: effectiveDataPolicy.confidence,
            dataPolicyContractMode: provider.dataPolicyContractMode ?? null,
            streamCancellationSupport: provider.streamCancellationSupport ?? "unknown",
            streamCancellationStopsProviderBilling:
                provider.streamCancellationStopsProviderBilling ?? null,
            streamCancellationUsageRecovery:
                provider.streamCancellationUsageRecovery ?? "unknown",
            streamCancellationEvidenceKind:
                provider.streamCancellationEvidenceKind ?? "none",
            streamCancellationSourceUrl: provider.streamCancellationSourceUrl ?? null,
            availabilityPolicy: provider.availabilityPolicy ?? null,
            adapter,
            baseWeight: provider.baseWeight > 0 ? provider.baseWeight : 1,
            byokMeta: provider.byokMeta,
            pricingCard: ctx.pricing[provider.pricingKey ?? provider.providerId] ?? null,
            providerModelSlug: provider.providerModelSlug,
            privateEndpoint: provider.privateEndpoint ?? null,
            quantizationScheme: provider.quantizationScheme ?? null,
            inputModalities: provider.inputModalities ?? null,
            outputModalities: provider.outputModalities ?? null,
            capabilityParams: provider.capabilityParams ?? {},
            effectiveDataPolicy,
            maxInputTokens: provider.maxInputTokens ?? null,
            // A stored 0 means unknown; routing, clamping and executors see null.
            maxOutputTokens: routeOutputTokenLimit(provider.maxOutputTokens),
        });
    }

    const diagnostics: ProviderCandidateBuildDiagnostics = {
        totalProviders: Array.isArray(ctx.providers) ? ctx.providers.length : 0,
        supportsEndpointCount: (ctx.providers ?? []).filter((provider) => provider.supportsEndpoint).length,
        droppedUnsupportedEndpoint,
        droppedMissingAdapter,
        candidateCount: candidates.length,
    };

    return { candidates, diagnostics };
}

export function buildProviderCandidates(ctx: GatewayContextData): ProviderCandidate[] {
    return buildProviderCandidatesWithDiagnostics(ctx).candidates;
}
