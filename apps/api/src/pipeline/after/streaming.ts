// src/lib/gateway/streaming.ts
// Purpose: After-stage logic for payload shaping, pricing, auditing, and streaming.
// Why: Keeps post-execution side-effects consistent.
// How: Parses SSE frames and accumulates usage.

import { isClaude56 } from "@core/claudeModelCapabilities";
import type { PipelineContext } from "../before/types";
import type { PriceCard } from "../pricing";
import {
	detectStreamProtocol,
	extractUnifiedStreamEvents,
	type UnifiedStreamEvent,
} from "./stream-events";
import type { StreamProtocol } from "@protocols/stream/encode";
import { dispatchBackground } from "@/runtime/env";
import { getProviderStreamCancellationPolicy } from "./stream-cancellation";
import { SseParser } from "@core/sse-parser";
import { accumulateStreamUsage } from "@core/usage-normalization";
import { stripGatewayStop } from "@core/finish-reason";
import { resolveFailoverMs } from "./timing";
import { createChatStreamTerminal } from "./chat-stream-terminal";
import { createStreamReencoder, encodeStreamInterruption, type StreamReencoder } from "./stream-reencode";
import { createResponsesStreamNormaliser, responsesRequestBody } from "./responses-stream-normaliser";

/** A bare Chat `{"error": {...}}` frame: how OpenAI-compatible providers fail mid-stream. */
function isBareErrorFrame(frame: any): boolean {
    return Boolean(
        frame?.error &&
        typeof frame.error === "object" &&
        frame.object === undefined &&
        frame.type === undefined &&
        !Array.isArray(frame.choices)
    );
}

/** Pure passthrough for non-stream fallbacks (keeps upstream headers where safe). */
export function passthrough(upstream: Response): Response {
    // We do not inject custom headers anymore; keep this as a minimal wrapper.
    return new Response(upstream.body, {
        status: upstream.status,
        headers: upstream.headers, // preserve upstream cache-control/content-type/etc
    });
}

type PassthroughWithPricingOpts = {
    upstream: Response;
    ctx: PipelineContext;
    provider: string;
    priceCard: PriceCard | null;
    /**
     * Mutate each parsed SSE JSON frame before sending downstream.
     * Return the same object or a new one.
     */
    rewriteFrame?: (frame: any) => any;
    /**
     * Called once at the end with the final usage object from the final snapshot frame.
     * You can compute pricing & persist inside (prefer fire-and-forget in caller).
     */
    onFinalUsage?: (usageRaw: any, info: { aborted: boolean; sawFinalUsage: boolean }) => Promise<void> | void;
    /**
     * Called once with the final snapshot frame (if detected).
     */
    onFinalSnapshot?: (snapshot: any) => void;
    /**
     * Called for each canonical stream event extracted from protocol frames.
     */
    onStreamEvent?: (event: UnifiedStreamEvent) => void | Promise<void>;
    /**
     * Called for each event in a frame actually written to the client, read in the client's
     * protocol: what the client received after re-encoding (an encoder can drop a part), not what
     * the provider sent. Billing decides "was there output" from these.
     */
    onClientEvent?: (event: UnifiedStreamEvent) => void;
    /**
     * Called with the client-protocol events of a frame about to be rewritten and written (its usage
     * is priced in the rewrite, so the frame's own output must already count), then with null once
     * that frame is written or dropped. Delivery itself is committed by onClientEvent.
     */
    onOutgoingFrame?: (events: UnifiedStreamEvent[] | null) => void;
    /**
     * Called at each DRAIN_CHECKPOINT_DELAYS_MS after the client disconnects while the
     * upstream is still draining, with the usage reported so far and the output streamed so
     * far, so what was generated can be charged before the runtime may stop the drain.
     */
    onDrainCheckpoint?: (progress: { usage: any; outputChars: number }) => void;
    /**
     * Optional Server-Timing value; if present we'll include it.
     */
    timingHeader?: string;
};

/**
 * Frames whose rewrite (see handleStreamResponse's rewriteFrame) can update
 * request accounting state: usage pricing, response plugins applied to a
 * terminal payload, and timing meta attached to terminal/usage frames.
 */
function frameMayCarryAccountingState(frame: any): boolean {
    if (!frame || typeof frame !== "object") return false;
    return Boolean(
        frame.usage ||
        frame.response?.usage ||
        frame.message?.usage ||
        frame.object === "response" ||
        frame.object === "chat.completion" ||
        frame.response?.object === "response" ||
        frame.response?.object === "chat.completion" ||
        frame.type === "message_delta" ||
        frame.type === "message_stop"
    );
}

/**
 * Cloudflare keeps waitUntil work alive for about 30 s after the client disconnects. A
 * drain still running at these points after the disconnect charges its progress, so a
 * drain cut off at 30 s loses at most the output after the last checkpoint. Drains that
 * finish sooner are charged once, from their final usage.
 */
export const DRAIN_CHECKPOINT_DELAYS_MS = [15_000, 25_000] as const;

/** Re-stream SSE while:
 *  - parsing each "data:" block as JSON
 *  - rewriting frames (e.g., inject gateway id/provider/nativeResponseId)
 *  - detecting the final snapshot frame with `usage` to trigger onFinalUsage
 */
export async function passthroughWithPricing(opts: PassthroughWithPricingOpts): Promise<Response> {
    const { upstream, rewriteFrame, onFinalUsage, onFinalSnapshot, onStreamEvent, onClientEvent, onOutgoingFrame, onDrainCheckpoint, timingHeader, ctx, provider } = opts;
    const cancellationPolicy = getProviderStreamCancellationPolicy(provider);
    const providerMetadata = ctx.providers?.find((candidate) => candidate.providerId === provider);
    ctx.meta.streamCancellationSupport =
        providerMetadata?.streamCancellationSupport ?? cancellationPolicy.support;
    ctx.meta.streamProviderBillingOnCancel =
        providerMetadata?.streamCancellationStopsProviderBilling === true
            ? "stops"
            : cancellationPolicy.providerBillingOnCancel;
    // Exact usage recovery is not wired into an adapter yet. Even if catalogue
    // metadata says it exists, keep draining until the resolver is executable.
    ctx.meta.streamDisconnectAction = "drain_upstream";

    const reader = upstream.body?.getReader();
    const enc = new TextEncoder();

    const ts = new TransformStream();
    const writer = ts.writable.getWriter();
    const tStart = performance.now();
    let firstOutputAt: number | null = null;
    let lastOutputFrameAt: number | null = null;
    let outputFrameIntervalTotalMs = 0;
    let outputFrameIntervalCount = 0;
    let downstreamClosed = false;
    let finalUsageSettled = false;
    // Progress for drain checkpoints: the usage reported so far and the output streamed so far.
    let progressUsage: any = null;
    let streamedOutputChars = 0;
    const drainCheckpointTimers: Array<ReturnType<typeof setTimeout>> = [];
    const clearDrainCheckpoints = () => {
        for (const timer of drainCheckpointTimers.splice(0)) clearTimeout(timer);
    };
    const noteDownstreamClosed = () => {
        if (downstreamClosed) return;
        downstreamClosed = true;
        ctx.meta.downstreamDisconnected = true;
        if (typeof ctx.meta.startedAtMs === "number") {
            ctx.meta.disconnectedMs = Math.max(0, Date.now() - ctx.meta.startedAtMs);
        }
        if (!onDrainCheckpoint || finalUsageSettled) return;
        for (const delayMs of DRAIN_CHECKPOINT_DELAYS_MS) {
            drainCheckpointTimers.push(setTimeout(() => {
                if (finalUsageSettled) return;
                try {
                    onDrainCheckpoint({ usage: progressUsage, outputChars: streamedOutputChars });
                } catch (err) {
                    console.error("passthroughWithPricing drain checkpoint error:", err, {
                        requestId: ctx.requestId,
                        workspaceId: ctx.workspaceId,
                    });
                }
            }, delayMs));
        }
    };
    void writer.closed.catch(noteDownstreamClosed);

    const resolveSelectedUpstreamStartMs = () => {
        if (typeof ctx.meta.selectedUpstreamFetchStartMs === "number") {
            return ctx.meta.selectedUpstreamFetchStartMs;
        }
        if (typeof ctx.meta.upstreamStartMs === "number") return ctx.meta.upstreamStartMs;
        return null;
    };

    let completionTimingRecorded = false;
    const recordCompletionTiming = () => {
        if (completionTimingRecorded) return;
        completionTimingRecorded = true;
        if (
            ctx.meta.preserve_stream_timing &&
            typeof ctx.meta.generation_ms === "number" &&
            typeof ctx.meta.end_to_end_ms === "number"
        ) {
            // Synthetic streams were timed when their provider rounds ended.
            const failoverMs = resolveFailoverMs(ctx);
            if (failoverMs !== null) ctx.meta.failover_ms = failoverMs;
            ctx.meta.phaseo_overhead_ms = Math.max(
                0,
                ctx.meta.end_to_end_ms - ctx.meta.generation_ms - (failoverMs ?? 0),
            );
            return;
        }
        const nowMs = Date.now();
        const nowPerf = performance.now();
        const gatewayStartMs = typeof ctx.meta.startedAtMs === "number"
            ? ctx.meta.startedAtMs
            : null;
        const upstreamStartMs = resolveSelectedUpstreamStartMs();
        ctx.meta.end_to_end_ms = gatewayStartMs !== null
            ? Math.max(0, Math.round(nowMs - gatewayStartMs))
            : Math.max(0, Math.round(nowPerf - tStart));
        ctx.meta.generation_ms = upstreamStartMs !== null
            ? Math.max(0, Math.round(nowMs - upstreamStartMs))
            : firstOutputAt !== null
                ? Math.max(0, Math.round(nowPerf - tStart))
                : 0;
        // Failed provider attempts before the selected one are provider time, not ours.
        const failoverMs = resolveFailoverMs(ctx);
        if (failoverMs !== null) ctx.meta.failover_ms = failoverMs;
        ctx.meta.phaseo_overhead_ms = Math.max(
            0,
            ctx.meta.end_to_end_ms - ctx.meta.generation_ms - (failoverMs ?? 0),
        );
    };

    // Write one SSE JSON object as "event: X\ndata: {...}\n\n" (event optional)
    const clientProtocol: StreamProtocol | null =
        ctx.protocol === "openai.chat.completions" || ctx.protocol === "openai.responses" || ctx.protocol === "anthropic.messages"
            ? ctx.protocol
            : null;
    // Successful writes include downstream backpressure, not client receipt.
    const noteWrite = () => {
        if (typeof ctx.meta.startedAtMs !== "number") return;
        const elapsed = Math.max(0, Date.now() - ctx.meta.startedAtMs);
        ctx.meta.firstStreamWriteMs ??= elapsed;
        ctx.meta.lastStreamWriteMs = elapsed;
    };
    const writeJson = async (obj: unknown, eventName?: string | null) => {
        if (downstreamClosed) return;
        const prefix = eventName ? `event: ${eventName}\n` : "";
        const line = `${prefix}data: ${JSON.stringify(obj)}\n\n`;
        try {
            await writer.write(enc.encode(line));
            noteWrite();
        } catch {
            noteDownstreamClosed();
            return;
        }
        if (onClientEvent && clientProtocol) {
            try {
                for (const event of extractUnifiedStreamEvents({ protocol: clientProtocol, eventName: eventName ?? undefined, frame: obj })) {
                    onClientEvent(event);
                }
            } catch {
                // Never let event consumer errors break stream forwarding.
            }
        }
    };

    const finalizeUsage = (
        usage: any,
        info: { aborted: boolean; sawFinalUsage: boolean },
    ) => {
        if (finalUsageSettled) return;
        finalUsageSettled = true;
        clearDrainCheckpoints();

        if (!onFinalUsage) return;

        if (info.aborted) {
            console.warn("[gateway] Streaming response ended before final usage", {
                requestId: ctx.requestId,
                workspaceId: ctx.workspaceId,
                endpoint: ctx.endpoint,
                provider,
            });
        } else if (!info.sawFinalUsage) {
            console.warn("[gateway] Streaming response completed without final usage", {
                requestId: ctx.requestId,
                workspaceId: ctx.workspaceId,
                endpoint: ctx.endpoint,
                provider,
            });
        }

        recordCompletionTiming();
        dispatchBackground(
            Promise.resolve(
                onFinalUsage(usage, info),
            ).catch((err) => {
                console.error("passthroughWithPricing onFinalUsage error:", err, {
                    requestId: ctx.requestId,
                    workspaceId: ctx.workspaceId,
                });
            }),
        );
    };

    const streamPump = (async () => {
        if (!reader) {
            finalizeUsage(null, { aborted: true, sawFinalUsage: false });
            try { await writer.close(); } catch { }
            return;
        }

        const parser = new SseParser();
        let sawTerminalSnapshot = false;
        // Protocol-level completion, which a stop reason alone is not: Chat `[DONE]` (or a full
        // chat.completion, or usage once every choice has finished), the final Responses snapshot,
        // Messages message_stop. A transport error after it is teardown; before it, a failure.
        let protocolCompleted = false;
        let messageStopSeen = false;
        let sawChatSnapshot = false;
        const observedChoices = new Set<number>();
        const finishedChoices = new Set<number>();
        let lastSeenUsage: any = null;
        // After a Chat Completions terminal, usage settles at the stream's end: its
        // [DONE], or the upstream closing (see the terminal handling below).
        let settleUsageAtStreamEnd = false;
        let lastUsageCandidate: any = null;
        const settleUsageAtEnd = () => {
            if (!settleUsageAtStreamEnd || finalUsageSettled) return;
            // The last usage the stream reported, 0 counts included.
            const finalUsage = lastUsageCandidate ?? lastSeenUsage;
            finalizeUsage(finalUsage, { aborted: false, sawFinalUsage: finalUsage != null });
        };
        const chatTerminal = ctx.protocol === "openai.chat.completions" ? createChatStreamTerminal() : null;
        // Responses clients get one event name per event (SSE line and data.type),
        // sequence numbers and the lifecycle events a source left out.
        const responsesNormaliser = ctx.protocol === "openai.responses"
            ? createResponsesStreamNormaliser({ request: responsesRequestBody(ctx), model: ctx.requestedModel ?? ctx.model })
            : null;
        let reencoder: StreamReencoder | null = null;
        let sawStreamError = false;
        const targetProtocol: StreamProtocol | null =
            ctx.protocol === "openai.chat.completions" ||
            ctx.protocol === "openai.responses" ||
            ctx.protocol === "anthropic.messages"
                ? ctx.protocol
                : null;
        const writeOutbound = async (outbound: { eventName?: string | null; frame: any }) => {
            if (onOutgoingFrame && clientProtocol) {
                try {
                    onOutgoingFrame(extractUnifiedStreamEvents({ protocol: clientProtocol, eventName: outbound.eventName ?? undefined, frame: outbound.frame }));
                } catch { }
            }
            try {
                await writeOutboundFrame(outbound);
            } finally {
                if (onOutgoingFrame) {
                    try { onOutgoingFrame(null); } catch { }
                }
            }
        };
        const writeOutboundFrame = async (outbound: { eventName?: string | null; frame: any }) => {
            let frameOut: any = outbound.frame;
            if (rewriteFrame) {
                try { frameOut = rewriteFrame(frameOut) ?? frameOut; } catch { }
            }
            // The internal stop carrier (core/finish-reason.ts) never reaches a client.
            frameOut = stripGatewayStop(frameOut);
            // Chat clients get chunks only: the terminal chat.completion snapshot, already
            // read above for events, usage, plugins and timing, becomes its finish and
            // usage chunks here. Internal consumers (the buffered materialiser) read the
            // executor stream directly and still see the snapshot.
            if (chatTerminal) {
                for (const chunk of chatTerminal.expand(frameOut)) {
                    await writeJson(chunk, outbound.eventName ?? null);
                }
                return;
            }
            if (responsesNormaliser) {
                for (const event of responsesNormaliser.normalise(outbound.eventName, frameOut)) {
                    await writeJson(event.frame, event.eventName);
                }
                return;
            }
            await writeJson(frameOut, outbound.eventName ?? null);
        };

        // Claude can defer all summary text until thinking ends. Keep the
        // connection alive without inventing output events or metered tokens.
        const keepAlive = isClaude56(ctx.model);
        const readChunk = async () => {
            if (!keepAlive || downstreamClosed) return reader.read();
            const timer = setInterval(() => {
                if (!downstreamClosed && (writer.desiredSize ?? 0) > 0) {
                    void writer.write(enc.encode(": keep-alive\n\n")).catch(noteDownstreamClosed);
                }
            }, 15000);
            try {
                return await reader.read();
            } finally {
                clearInterval(timer);
            }
        };

        // A body that errors (connection reset) ends the stream like an early EOF.
        let readError: unknown = null;
        try {
            while (true) {
                const { value, done } = await readChunk();
                if (done) break;
                const chunkReceivedAt = performance.now();

                for (const frame of parser.pushBytes(value)) {
                    const frameReceivedAt = chunkReceivedAt;
                    // SSE fields - capture event name and data payload ("id:" etc. ignored)
                    const dataStr = frame.data;
                    const eventName = frame.event;
                    if (!dataStr) continue;
                    if (dataStr.trim() === "[DONE]") {
                        protocolCompleted = true;
                        settleUsageAtEnd();
                    }
                    // Chat streams end with exactly one data: [DONE], written after the
                    // last chunk below; an upstream one is not forwarded mid-stream.
                    if (chatTerminal && dataStr.trim() === "[DONE]") continue;

                    let json: any;
                    try {
                        json = JSON.parse(dataStr);
                    } catch {
                        // not JSON - just forward raw block
                        if (!downstreamClosed) {
                            try {
                                await writer.write(enc.encode(frame.raw + "\n\n"));
                                noteWrite();
                            } catch {
                                noteDownstreamClosed();
                            }
                        }
                        continue;
                    }

                    const events = extractUnifiedStreamEvents({
                        protocol: ctx.protocol,
                        eventName,
                        frame: json,
                    });
                    const containsGeneratedOutput = events.some((event) =>
                        (event.type === "delta_text" && event.text.length > 0) ||
                        (event.type === "delta_tool" && Boolean(
                            event.argumentsDelta || event.arguments || event.toolName,
                        )) ||
                        event.type === "delta_content_part"
                    );
                    const detectedProtocol = detectStreamProtocol({
                        protocol: undefined,
                        eventName,
                        frame: json,
                    });
                    if (events.some((event) => event.type === "error") || isBareErrorFrame(json)) {
                        sawStreamError = true;
                    }
                    if (onStreamEvent && events.length > 0) {
                        for (const event of events) {
                            try {
                                const observed = onStreamEvent(event);
                                if (observed && typeof (observed as Promise<void>).then === "function") {
                                    await observed;
                                }
                            } catch {
                                // Never let event consumer errors break stream forwarding.
                            }
                        }
                    }

                    const frameProtocol = detectedProtocol ?? ctx.protocol;
                    const isChat = frameProtocol === "openai.chat.completions";
                    let allChoicesFinished = false;
                    if (isChat) {
                        sawChatSnapshot ||= json?.object === "chat.completion" || json?.response?.object === "chat.completion";
                        // Role-only and empty deltas also open a choice.
                        for (const choice of Array.isArray(json?.choices) ? json.choices : []) {
                            const index = typeof choice?.index === "number" ? choice.index : 0;
                            observedChoices.add(index);
                            if (choice?.finish_reason != null) finishedChoices.add(index);
                        }
                        allChoicesFinished = finishedChoices.size > 0 && finishedChoices.size === observedChoices.size;
                        // A later chunk may introduce another choice after an earlier stop.
                        if (sawTerminalSnapshot && !sawChatSnapshot && !allChoicesFinished) {
                            sawTerminalSnapshot = false;
                            settleUsageAtStreamEnd = false;
                            protocolCompleted = false;
                        }
                        if (json?.object === "chat.completion" || (allChoicesFinished && (json?.usage || events.some((event) => event.type === "usage")))) {
                            protocolCompleted = true;
                        }
                    } else if (frameProtocol === "anthropic.messages") {
                        if (eventName === "message_stop" || json?.type === "message_stop") {
                            protocolCompleted = true;
                            messageStopSeen = true;
                        }
                    } else if (events.some((event) => event.type === "snapshot" && event.isFinal)) {
                        protocolCompleted = true;
                    }

                    const usageFromEvents =
                        events
                            .slice()
                            .reverse()
                            .find((event) => event.type === "usage")?.usage ?? null;
                    if (usageFromEvents) {
                        // Usage accumulates by the protocol of the frame that carried it.
                        lastSeenUsage = accumulateStreamUsage(detectedProtocol ?? ctx.protocol, lastSeenUsage, usageFromEvents);
                        progressUsage = lastSeenUsage;
                    }
                    for (const event of events) {
                        if (event.type === "delta_text") streamedOutputChars += event.text.length;
                        else if (event.type === "delta_tool") streamedOutputChars += event.argumentsDelta?.length ?? 0;
                    }

                    const finalSnapshotFromEvents =
                        events.find((event) => event.type === "snapshot" && event.isFinal)
                            ?.payload ?? null;
                    const terminalByEvents = events.some(
                        (event) =>
                            (event.type === "stop" && (!isChat || allChoicesFinished)) ||
                            (event.type === "snapshot" && event.isFinal),
                    );
                    // A usage event settles with the stream's accumulated usage, not only its own:
                    // Messages input and cache counts arrive on message_start, before the terminal.
                    const usageCandidate = usageFromEvents ? lastSeenUsage : (json?.usage ?? json?.response?.usage ?? null);
                    if (usageCandidate) lastUsageCandidate = usageCandidate;

                    const fallbackTerminal =
                        !terminalByEvents &&
                        !sawTerminalSnapshot &&
                        (
                            json?.object === "chat.completion" ||
                            json?.response?.object === "chat.completion" ||
                            (json?.object === "response" && json?.status === "completed") ||
                            (json?.response?.object === "response" && json?.response?.status === "completed")
                        );

                    const isFinalSnapshot = !sawTerminalSnapshot && (terminalByEvents || fallbackTerminal);

                    if (isFinalSnapshot) {
                        sawTerminalSnapshot = true;
                        recordCompletionTiming();
                    }

                    const foreignFrame =
                        Boolean(targetProtocol) &&
                        Boolean(detectedProtocol) &&
                        targetProtocol !== detectedProtocol;
                    const shouldReencode = foreignFrame && events.length > 0;

                    // Client gone: the upstream is only drained for billing. Usage,
                    // terminal state and stream events were extracted above; skip
                    // re-encoding and rewriting frames that nobody will read, except
                    // frames whose rewrite has accounting side effects (usage
                    // pricing, response plugins, timing meta on terminal frames).
                    const skipOutbound =
                        downstreamClosed &&
                        !isFinalSnapshot &&
                        !usageCandidate &&
                        !frameMayCarryAccountingState(json) &&
                        !events.some((event) =>
                            event.type === "usage" ||
                            event.type === "stop" ||
                            event.type === "snapshot" ||
                            event.type === "error"
                        );

                    // A frame in another protocol is re-encoded with the client protocol's
                    // grammar; one that maps to no client event is not forwarded raw.
                    if (foreignFrame && !reencoder) {
                        reencoder = createStreamReencoder(targetProtocol as StreamProtocol, {
                            requestId: ctx.requestId,
                            model: ctx.model,
                        });
                    }
                    const outboundFrames: Array<{ eventName?: string | null; frame: any }> = skipOutbound
                        ? []
                        : foreignFrame
                            ? reencoder!.encode(events, { eventName, frame: json })
                            : [{ eventName, frame: json }];
                    // The foreign terminal snapshot is not sent, but its rewrite still
                    // applies response plugins and records their executions.
                    if (shouldReencode && rewriteFrame && !skipOutbound) {
                        const snapshot = events.find((event) => event.type === "snapshot" && event.isFinal);
                        if (snapshot) {
                            try { rewriteFrame(json); } catch { }
                        }
                    }

                    let finalUsageAfterWrite: any = null;
                    // Capture terminal state before rewriting the frame, but do not
                    // start persistence until the terminal frame is downstream.
                    if (isFinalSnapshot) {
                        if (onFinalSnapshot) {
                            try { onFinalSnapshot(finalSnapshotFromEvents ?? json); } catch { }
                        }
                        // A Chat Completions stream can report usage after its finish chunk:
                        // a usage-only chunk (`choices: []`, as with stream_options.include_usage),
                        // even when content chunks carried usage too, and other choices can still
                        // be writing. Its usage is the last one reported, so it settles when the
                        // stream ends, not with whatever usage the finish chunk had seen.
                        // A Messages stream's stop reason (message_delta) comes before message_stop:
                        // it settles at message_stop or the stream end, so a reset in between is
                        // seen as a broken stream.
                        if ((detectedProtocol ?? ctx.protocol) === "openai.chat.completions" ||
                            (detectedProtocol ?? ctx.protocol) === "anthropic.messages") {
                            settleUsageAtStreamEnd = true;
                        } else {
                            finalUsageAfterWrite = usageCandidate ?? lastSeenUsage;
                        }
                    } else if (sawTerminalSnapshot && usageCandidate && !settleUsageAtStreamEnd) {
                        finalUsageAfterWrite = usageCandidate;
                    }

                    if (containsGeneratedOutput && !ctx.meta.preserve_stream_timing) {
                        if (lastOutputFrameAt !== null) {
                            const intervalMs = frameReceivedAt - lastOutputFrameAt;
                            if (Number.isFinite(intervalMs) && intervalMs > 0) {
                                outputFrameIntervalTotalMs += intervalMs;
                                outputFrameIntervalCount += 1;
                                ctx.meta.itl_ms =
                                    outputFrameIntervalTotalMs / outputFrameIntervalCount;
                            }
                        }
                        lastOutputFrameAt = frameReceivedAt;
                        // Separate network reads that carried output. One means the whole
                        // answer arrived at once, so there is no streaming speed to measure.
                        ctx.meta.outputArrivals = outputFrameIntervalCount + 1;
                    }

                    if (firstOutputAt === null && containsGeneratedOutput) {
                        firstOutputAt = frameReceivedAt;
                        const firstOutputAtMs = Date.now();
                        if (!ctx.meta.preserve_stream_timing) {
                            // Streamed reasoning starts TTFT, so its tokens are output-speed tokens.
                            ctx.meta.reasoningStreamed = events.some((event) =>
                                event.type === "delta_text" &&
                                event.channel === "reasoning_text" &&
                                event.text.length > 0
                            );
                            const upstreamStartMs = resolveSelectedUpstreamStartMs();
                            const gatewayStartMs = typeof ctx.meta.startedAtMs === "number"
                                ? ctx.meta.startedAtMs
                                : null;
                            if (upstreamStartMs !== null) {
                                // Date.now() has millisecond precision. A content frame that
                                // lands in the same tick is still a real, positive observation.
                                const providerTtftMs = Math.max(
                                    1,
                                    Math.round(firstOutputAtMs - upstreamStartMs),
                                );
                                ctx.meta.provider_ttft_ms = providerTtftMs;
                                ctx.meta.latency_ms = providerTtftMs;
                            } else {
                                // A post-headers stream timestamp is not provider TTFT. Leave
                                // the metric absent unless the selected dispatch clock exists.
                                delete ctx.meta.provider_ttft_ms;
                                delete ctx.meta.latency_ms;
                            }
                            if (gatewayStartMs !== null) {
                                ctx.meta.gateway_ttft_ms = Math.max(
                                    1,
                                    Math.round(firstOutputAtMs - gatewayStartMs),
                                );
                            } else {
                                delete ctx.meta.gateway_ttft_ms;
                            }
                        }
                    }

                    // Capture arrival timing before response rewriting and downstream writes;
                    // neither transform work nor client backpressure belongs in provider TTFT.
                    for (const outbound of outboundFrames) {
                        await writeOutbound(outbound);
                    }

                    if (finalUsageAfterWrite) {
                        finalizeUsage(finalUsageAfterWrite, {
                            aborted: false,
                            sawFinalUsage: true,
                        });
                    }
                    // message_stop is downstream: the Messages stream settles with its usage.
                    if (messageStopSeen) settleUsageAtEnd();

                }
            }
        } catch (err) {
            readError = err;
            // Billing treats a broken upstream as a stream failure, even after the client left. A
            // transport error after protocol completion is only teardown: the output was complete.
            if (!protocolCompleted) ctx.meta.upstreamStreamBroken = true;
        } finally {
            // Only a real terminal event (a stop or the final snapshot) completes the
            // stream. Without one (a provider disconnect after partial output) the client
            // gets its surface's failure event, as for a mid-stream provider error,
            // rather than message_stop, response.completed or [DONE].
            const completed = sawTerminalSnapshot;
            // A re-encoded terminal that was waiting for trailing usage.
            for (const outbound of reencoder?.flush({ completed }) ?? []) {
                await writeOutbound(outbound);
            }
            if (!completed && !sawStreamError && targetProtocol) {
                const failure = encodeStreamInterruption(targetProtocol, {
                    requestId: ctx.requestId,
                    model: ctx.model,
                });
                const failureFrames = responsesNormaliser
                    ? responsesNormaliser.normalise(failure.eventName, failure.frame)
                    : [{ eventName: failure.eventName ?? null, frame: failure.frame }];
                for (const event of failureFrames) {
                    await writeJson(event.frame, event.eventName);
                }
            }
            if (chatTerminal && completed && !downstreamClosed) {
                try {
                    await writer.write(enc.encode("data: [DONE]\n\n"));
                    noteWrite();
                } catch {
                    downstreamClosed = true;
                }
            }
            settleUsageAtEnd();
            if (!finalUsageSettled) {
                finalizeUsage(lastSeenUsage, {
                    aborted: !sawTerminalSnapshot,
                    sawFinalUsage: false,
                });
            }
            if (!downstreamClosed) {
                try { await writer.close(); } catch { }
            }
        }
        if (readError) throw readError;
    })();
    dispatchBackground(streamPump.catch(err => {
        console.error("passthroughWithPricing stream error:", err, {
            requestId: ctx.requestId,
            workspaceId: ctx.workspaceId,
        });
    }));

    const headers = new Headers();
    headers.set("Content-Type", "text/event-stream");
    headers.set("Cache-Control", "no-store");
    if (timingHeader) {
        headers.set("Server-Timing", timingHeader);
        headers.set("Timing-Allow-Origin", "*");
    }

    // Do not add custom gateway headers; everything important is in-body now.
    return new Response(ts.readable, { status: upstream.status, headers });
}








