// Hook that creates realtime sessions and connects them over WebRTC, provider sockets or the gateway relay.
import { useCallback } from "react";
import { useTranslations } from "@/i18n/react";
import { fetchChatWebApi } from "@/lib/web-api/client";
import type { LiveSettingsValue } from "../LiveSettings";
import { createPcmCapture, ensureAudioRunning } from "../realtimeAudio";
import type {
	SessionStatus,
	RealtimeVoiceOption,
	RealtimeModel,
	RealtimeSessionResponse,
	GoogleThinkingLevel,
	PcmInputChunk,
} from "./realtimeTypes";
import { isGptLiveModel } from "./realtimeCatalog";
import { addDurationToAggregate } from "./realtimeBilling";
import {
	LIVE_WEBRTC_CONNECT_TIMEOUT_MS,
	waitForIceGathering,
	GOOGLE_SPEECH_RMS_THRESHOLD,
	GOOGLE_ACTIVITY_END_SILENCE_MS,
	getSessionErrorMessage,
	describeRealtimeMessage,
	parseRealtimeEvent,
} from "./realtimeSessionUtils";
import type { RealtimeSessionRefs } from "./useRealtimeSessionRefs";
import type { RealtimeDiagnostics } from "./useRealtimeDiagnostics";
import type { RealtimeSessionLifecycle } from "./useRealtimeSessionLifecycle";
import type { RealtimeEventHandler } from "./useRealtimeEventHandler";
import type { RealtimeRoomSetters } from "./realtimeRoomSetters";

type UseRealtimeTransportsOptions = Pick<RealtimeRoomSetters, "setStatus" | "setError" | "setStartedAt" | "setXaiInputAudioMs" | "setGoogleInputAudioMs" | "setLastEventType" | "setPersonaState" | "setIsFinishing"> & {
	refs: RealtimeSessionRefs;
	status: SessionStatus;
	selectedModel: RealtimeModel | null;
	selectedVoice: RealtimeVoiceOption | null;
	liveBackendModel: string;
	liveSettings: LiveSettingsValue;
	realtimeSystemPrompt: string;
	/** Google models with thinking levels only; null for the rest. */
	googleThinkingLevel: GoogleThinkingLevel | null;
	/** Google Live Translate only: the language to speak. */
	googleTranslation: { targetLanguage: string; echoTargetLanguage: boolean } | null;
	addDiagnosticLog: RealtimeDiagnostics["addDiagnosticLog"];
	scheduleGoogleResponseTimeout: RealtimeDiagnostics["scheduleGoogleResponseTimeout"];
	markSessionConnected: RealtimeSessionLifecycle["markSessionConnected"];
	ensureMicrophoneAccess: RealtimeSessionLifecycle["ensureMicrophoneAccess"];
	stopInputCapture: RealtimeSessionLifecycle["stopInputCapture"];
	stopSession: RealtimeSessionLifecycle["stopSession"];
	completePendingStop: RealtimeSessionLifecycle["completePendingStop"];
	handleRealtimeEvent: RealtimeEventHandler["handleRealtimeEvent"];
};

export function useRealtimeTransports({
	setStatus,
	setError,
	setStartedAt,
	setXaiInputAudioMs,
	setGoogleInputAudioMs,
	setLastEventType,
	setPersonaState,
	setIsFinishing,
	refs,
	status,
	selectedModel,
	selectedVoice,
	liveBackendModel,
	liveSettings,
	realtimeSystemPrompt,
	googleThinkingLevel,
	googleTranslation,
	addDiagnosticLog,
	scheduleGoogleResponseTimeout,
	markSessionConnected,
	ensureMicrophoneAccess,
	stopInputCapture,
	stopSession,
	completePendingStop,
	handleRealtimeEvent,
}: UseRealtimeTransportsOptions) {
	const t = useTranslations("Product.chatRooms");
	const tCopy = useTranslations("SettingsUI.chatGaps");
	const {
		peerConnectionRef,
		dataChannelRef,
		localStreamRef,
		webSocketRef,
		inputAudioContextRef,
		pcmCaptureRef,
		liveAudioSenderRef,
		remoteAudioRef,
		pendingStopStatusRef,
		usageAggregateRef,
		liveSessionRef,
		liveWebRTCUnavailableRef,
	} = refs;
	const createSession = useCallback(async (webrtcOffer?: string) => {
		if (!selectedModel) {
			throw new Error(t("chooseRealtimeModel"));
		}
		const live = isGptLiveModel(selectedModel);
		if (live && (!Number.isInteger(liveSettings.max_output_tokens) || liveSettings.max_output_tokens < 16 || liveSettings.max_output_tokens > 32768)) {
			throw new Error(tCopy("backendLimitError"));
		}
		const response = await fetchChatWebApi(`/api/chat/${live ? "live" : "realtime"}/session`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				provider: selectedModel.provider,
				model: selectedModel.model,
				// Live Translate keeps the speaker's own voice unless a preset is picked.
				voice: googleTranslation ? selectedVoice?.id || undefined : selectedVoice?.id ?? selectedModel.defaultVoice,
				instructions: realtimeSystemPrompt,
				...(live ? { backend_model: liveBackendModel, backend_settings: liveSettings } : {}),
				...(live && webrtcOffer ? { transport: "webrtc", sdp: webrtcOffer } : {}),
				...(googleThinkingLevel ? { thinkingLevel: googleThinkingLevel } : {}),
				...(googleTranslation
					? { targetLanguage: googleTranslation.targetLanguage, echoTargetLanguage: googleTranslation.echoTargetLanguage }
					: {}),
			}),
		});
		const payload = await response.json().catch(() => null);
		if (!response.ok) {
			throw new Error(getSessionErrorMessage(payload, response.status, (key, values) => t(key as never, values as never)));
		}
		return payload as RealtimeSessionResponse;
	}, [
		googleThinkingLevel,
		googleTranslation,
		liveBackendModel,
		liveSettings,
		realtimeSystemPrompt,
		selectedModel,
		selectedVoice,
		t,
	 tCopy]);

	const startOpenAI = useCallback(
		async (session: RealtimeSessionResponse) => {
			const stream = await ensureMicrophoneAccess();
			localStreamRef.current = stream;

			const pc = new RTCPeerConnection();
			peerConnectionRef.current = pc;
			stream.getTracks().forEach((track) => pc.addTrack(track, stream));
			pc.ontrack = (event) => {
				if (remoteAudioRef.current) {
					remoteAudioRef.current.srcObject = event.streams[0] ?? null;
					void remoteAudioRef.current.play().catch(() => undefined);
				}
			};

			const dc = pc.createDataChannel("oai-events");
			dataChannelRef.current = dc;
			dc.onopen = () => {
				setStatus("connected");
				setPersonaState("listening");
				setStartedAt(Date.now());
				void markSessionConnected(session);
				dc.send(
					JSON.stringify({
							type: "session.update",
							session: {
								instructions: realtimeSystemPrompt,
								audio: {
									input: { turn_detection: { type: "server_vad" } },
									output: { voice: session.voice },
							},
						},
					}),
				);
			};
			dc.onmessage = (event) => {
				void parseRealtimeEvent(event).then((parsed) => {
					if (parsed) handleRealtimeEvent(parsed, "openai");
				});
			};

			const offer = await pc.createOffer();
			await pc.setLocalDescription(offer);
			const answerResponse = await fetch(session.connect.url, {
				method: "POST",
				headers: {
					Authorization: `Bearer ${session.clientSecret}`,
					"Content-Type": "application/sdp",
				},
				body: offer.sdp ?? "",
			});
			if (!answerResponse.ok) {
				throw new Error(await answerResponse.text());
			}
			await pc.setRemoteDescription({
				type: "answer",
				sdp: await answerResponse.text(),
			});
		},
		[
			ensureMicrophoneAccess,
			handleRealtimeEvent,
			markSessionConnected,
			realtimeSystemPrompt,
			remoteAudioRef,
			localStreamRef,
			setStatus,
			setPersonaState,
			dataChannelRef,
			setStartedAt,
			peerConnectionRef,
		],
	);

	/**
	 * GPT Live over WebRTC with standby: the gateway creates the session with this offer and
	 * returns OpenAI's answer. Returns the session and whether the call connected; a relay
	 * session comes back instead when WebRTC isn't enabled for the user.
	 */
	const startLiveWebRTC = useCallback(async (): Promise<{ session: RealtimeSessionResponse; connected: boolean }> => {
		const stream = await ensureMicrophoneAccess();
		const pc = new RTCPeerConnection();
		peerConnectionRef.current = pc;
		stream.getAudioTracks().forEach((track) => pc.addTrack(track, stream));
		pc.ontrack = (event) => {
			if (remoteAudioRef.current) {
				remoteAudioRef.current.srcObject = event.streams[0] ?? null;
				void remoteAudioRef.current.play().catch(() => undefined);
			}
		};
		const dc = pc.createDataChannel("oai-events");
		dataChannelRef.current = dc;
		dc.onmessage = (message) => {
			void parseRealtimeEvent(message).then((event) => {
				if (event && dataChannelRef.current === dc) handleRealtimeEvent(event, "openai");
			});
		};
		const closePeer = () => {
			dc.close();
			pc.close();
			if (dataChannelRef.current === dc) dataChannelRef.current = null;
			if (peerConnectionRef.current === pc) peerConnectionRef.current = null;
		};
		await pc.setLocalDescription(await pc.createOffer());
		await waitForIceGathering(pc);
		let session: RealtimeSessionResponse;
		try {
			session = await createSession(pc.localDescription?.sdp ?? "");
		} catch (error) {
			closePeer();
			throw error;
		}
		if (session.connect.transport !== "webrtc" || !session.connect.sdp) {
			closePeer();
			if (session.webrtc_unavailable) liveWebRTCUnavailableRef.current = true;
			return { session, connected: false };
		}
		const connected = await pc.setRemoteDescription({ type: "answer", sdp: session.connect.sdp })
			.then(() => new Promise<boolean>((resolve) => {
				if (dc.readyState === "open") { resolve(true); return; }
				const timer = window.setTimeout(() => resolve(false), LIVE_WEBRTC_CONNECT_TIMEOUT_MS);
				dc.addEventListener("open", () => { window.clearTimeout(timer); resolve(true); }, { once: true });
				pc.addEventListener("connectionstatechange", () => {
					if (pc.connectionState === "failed") { window.clearTimeout(timer); resolve(false); }
				});
			}))
			.catch(() => false);
		if (!connected) {
			closePeer();
			liveWebRTCUnavailableRef.current = true;
			// End the gateway session at once so its hold is released.
			const sessionId = session.session_id ?? session.id;
			if (sessionId) void fetchChatWebApi(`/api/chat/live/session/${encodeURIComponent(sessionId)}/close`, { method: "POST" }).catch(() => undefined);
			return { session, connected: false };
		}
		pc.addEventListener("connectionstatechange", () => {
			// The gateway hears about a lost call from OpenAI and settles it; the room just ends.
			if (pc.connectionState === "failed" && peerConnectionRef.current === pc) stopSession(true, "cancelled");
		});
		return { session, connected: true };
	}, [createSession, ensureMicrophoneAccess, handleRealtimeEvent, stopSession, remoteAudioRef, liveWebRTCUnavailableRef, dataChannelRef, peerConnectionRef]);

	const startPcmInputStream = useCallback(
		async (
			sampleRate: number,
			sendAudio: (base64Audio: string, chunk: PcmInputChunk) => boolean | void,
			onAudioSent?: (durationMs: number) => void,
		) => {
			const stream = await ensureMicrophoneAccess();
			localStreamRef.current = stream;
			const audioContext = inputAudioContextRef.current ?? new AudioContext({ sampleRate });
			inputAudioContextRef.current = audioContext;
			await ensureAudioRunning(audioContext);
			const capture = createPcmCapture(audioContext, stream, (chunk) => {
				const sent = sendAudio(chunk.audio, chunk);
				if (sent !== false) onAudioSent?.(chunk.durationMs);
			}, (error) => {
				addDiagnosticLog("Microphone capture failed", { message: error.message }, "error");
				setError(error.message);
				stopSession();
				setStatus("error");
			});
			pcmCaptureRef.current = capture;
			await capture.ready;
		},
		[ensureMicrophoneAccess, addDiagnosticLog, stopSession, setError, pcmCaptureRef, localStreamRef, inputAudioContextRef, setStatus],
	);

	const startXAI = useCallback(
		async (session: RealtimeSessionResponse) => {
			const ws = new WebSocket(session.connect.url, [
				`xai-client-secret.${session.clientSecret}`,
			]);
			webSocketRef.current = ws;

			ws.onmessage = (message) => {
				void parseRealtimeEvent(message).then((event) => {
					if (event) handleRealtimeEvent(event, "xai");
				});
			};

			await new Promise<void>((resolve, reject) => {
				ws.onerror = () => reject(new Error(t("realtimeSocketFailed")));
				ws.onopen = () => resolve();
			});

			ws.send(
				JSON.stringify({
					type: "session.update",
					session: {
						voice: session.voice,
						instructions: realtimeSystemPrompt,
						turn_detection: { type: "server_vad" },
						input_audio_format: "pcm16",
						output_audio_format: "pcm16",
					},
				}),
			);

			await startPcmInputStream(
				24_000,
				(audio) => {
					if (pendingStopStatusRef.current) return false;
					if (ws.readyState !== WebSocket.OPEN) return;
					ws.send(
						JSON.stringify({
							type: "input_audio_buffer.append",
							audio,
						}),
					);
				},
				(durationMs) => {
					usageAggregateRef.current = addDurationToAggregate(
						usageAggregateRef.current,
						"input_audio_ms",
						durationMs,
					);
					setXaiInputAudioMs((value) => value + durationMs);
				},
			);

			setStatus("connected");
			setPersonaState("listening");
			setStartedAt(Date.now());
			void markSessionConnected(session);
		},
		[
			handleRealtimeEvent,
			markSessionConnected,
			realtimeSystemPrompt,
			startPcmInputStream,
			t,
			usageAggregateRef,
			setXaiInputAudioMs,
			setStatus,
			setPersonaState,
			pendingStopStatusRef,
			setStartedAt,
			webSocketRef,
		],
	);

	const startGoogle = useCallback(
		async (session: RealtimeSessionResponse) => {
			// Gateways before provider_model sent the provider's name in `model`.
			const googleModel = session.provider_model ?? session.model;
			const ws = new WebSocket(session.connect.url);
			webSocketRef.current = ws;
			let resolveSetupComplete: (() => void) | null = null;
			let rejectSetupComplete: ((error: Error) => void) | null = null;
			let setupCompleteTimer: number | null = null;
			const setupCompletePromise = new Promise<void>((resolve, reject) => {
				rejectSetupComplete = reject;
				resolveSetupComplete = () => {
					if (setupCompleteTimer != null) {
						window.clearTimeout(setupCompleteTimer);
						setupCompleteTimer = null;
					}
					resolve();
				};
			});

			ws.onmessage = (message) => {
				void parseRealtimeEvent(message).then((event) => {
					if (event) {
						if (event.setupComplete && resolveSetupComplete) {
							addDiagnosticLog("Google setup complete");
							resolveSetupComplete();
							resolveSetupComplete = null;
							rejectSetupComplete = null;
						}
						handleRealtimeEvent(event, "google");
					} else {
						addDiagnosticLog(
							"Google message could not be parsed",
							describeRealtimeMessage(message),
							"warning",
						);
					}
				});
			};

			ws.onclose = (event) => {
				console.info("[google-live:socket-close]", {
					code: event.code,
					reason: event.reason,
					wasClean: event.wasClean,
				});
				addDiagnosticLog(
					"Google socket closed",
					{
						code: event.code,
						reason: event.reason,
						wasClean: event.wasClean,
					},
					event.wasClean ? "info" : "warning",
				);
				if (rejectSetupComplete) {
					rejectSetupComplete(
						new Error(
							event.reason || t("realtimeSetupTimeout"),
						),
					);
					rejectSetupComplete = null;
					resolveSetupComplete = null;
				}
			};

			await new Promise<void>((resolve, reject) => {
				ws.onerror = (event) => {
					console.error("[google-live:socket-error]", event);
					addDiagnosticLog("Google socket error", event, "error");
					reject(new Error(t("realtimeSocketFailed")));
				};
				ws.onopen = () => {
					addDiagnosticLog("Google socket open");
					resolve();
				};
			});

			setupCompleteTimer = window.setTimeout(() => {
				rejectSetupComplete?.(
					new Error(t("realtimeSetupTimeout")),
				);
				rejectSetupComplete = null;
				resolveSetupComplete = null;
			}, 10_000);

			ws.send(
				JSON.stringify({
					setup: {
						model: `models/${googleModel}`,
						generationConfig: {
							responseModalities: ["AUDIO"],
							temperature: 0.7,
							...(googleThinkingLevel
								? { thinkingConfig: { thinkingLevel: googleThinkingLevel.toUpperCase() } }
								: {}),
							speechConfig: {
								voiceConfig: {
									prebuiltVoiceConfig: {
										voiceName: session.voice,
									},
								},
							},
						},
						systemInstruction: {
							parts: [{ text: realtimeSystemPrompt }],
						},
						inputAudioTranscription: {},
						outputAudioTranscription: {},
						realtimeInputConfig: {
							automaticActivityDetection: {
								disabled: false,
								silenceDurationMs: GOOGLE_ACTIVITY_END_SILENCE_MS,
								prefixPaddingMs: 300,
							},
							activityHandling: "START_OF_ACTIVITY_INTERRUPTS",
							turnCoverage: "TURN_INCLUDES_ONLY_ACTIVITY",
						},
					},
				}),
			);
			setLastEventType("google_setup_sent");
			addDiagnosticLog("Google setup sent", {
				model: session.model,
				voice: session.voice,
				activityDetection: "automatic",
				responseModalities: ["AUDIO"],
			});
			await setupCompletePromise;

			let audioStreamActive = false;
			let lastSpeechAt = 0;
			const sendRealtimeInput = (realtimeInput: Record<string, unknown>) => {
				if (ws.readyState !== WebSocket.OPEN) return false;
				ws.send(JSON.stringify({ realtimeInput }));
				return true;
			};
			await startPcmInputStream(
				16_000,
				(audio, chunk) => {
					if (pendingStopStatusRef.current) return false;
					if (ws.readyState !== WebSocket.OPEN) return;
					const now = performance.now();
					const speechDetected = chunk.rms >= GOOGLE_SPEECH_RMS_THRESHOLD;
					if (speechDetected) {
						lastSpeechAt = now;
						audioStreamActive = true;
						setPersonaState("listening");
					}
					if (!audioStreamActive) return false;

					const sent = sendRealtimeInput({
						audio: {
							mimeType: "audio/pcm;rate=16000",
							data: audio,
						},
					});
					if (!sent) return false;

					if (
						!speechDetected &&
						lastSpeechAt > 0 &&
						now - lastSpeechAt >= GOOGLE_ACTIVITY_END_SILENCE_MS
					) {
						sendRealtimeInput({ audioStreamEnd: true });
						console.info("[google-live:audio-stream-end]", {
							rms: chunk.rms,
							silenceMs: Math.round(now - lastSpeechAt),
						});
						addDiagnosticLog("Sent Google audioStreamEnd", {
							rms: chunk.rms,
							silenceMs: Math.round(now - lastSpeechAt),
							inputAudioMs: usageAggregateRef.current.input_audio_ms ?? 0,
						});
						scheduleGoogleResponseTimeout();
						audioStreamActive = false;
						lastSpeechAt = 0;
						setPersonaState("thinking");
					}
				},
				(durationMs) => {
					usageAggregateRef.current = addDurationToAggregate(
						usageAggregateRef.current,
						"input_audio_ms",
						durationMs,
					);
					setGoogleInputAudioMs((value) => value + durationMs);
				},
			);

			setStatus("connected");
			setPersonaState("listening");
			setStartedAt(Date.now());
			addDiagnosticLog("Google microphone stream started");
			void markSessionConnected(session);
		},
		[
			addDiagnosticLog,
			handleRealtimeEvent,
			markSessionConnected,
			realtimeSystemPrompt,
			googleThinkingLevel,
			scheduleGoogleResponseTimeout,
			startPcmInputStream,
			t,
			usageAggregateRef,
			setGoogleInputAudioMs,
			pendingStopStatusRef,
			webSocketRef,
			setStatus,
			setPersonaState,
			setLastEventType,
			setStartedAt,
		],
	);

	const startRelay = useCallback(
		async (session: RealtimeSessionResponse) => {
			const ws = new WebSocket(
				session.connect.url,
				session.connect.protocols?.length ? session.connect.protocols : undefined,
			);
			webSocketRef.current = ws;
			let ready: () => void = () => undefined;
			let failSetup: (error: Error) => void = () => undefined;
			const setup = new Promise<void>((resolve, reject) => { ready = resolve; failSetup = reject; });
			const setupTimer = window.setTimeout(() => failSetup(new Error(tCopy("providerSetupTimeout"))), 15_000);

			ws.onmessage = (message) => {
				void parseRealtimeEvent(message).then((event) => {
					if (event) {
						if (webSocketRef.current !== ws) return;
						if (event.type === "session.updated" || event.type === "session.started" || event.setupComplete) ready();
						if (event.error || event.type === "relay.upstream_error") failSetup(new Error(tCopy("providerSessionRejected")));
						handleRealtimeEvent(event, session.provider);
					}
				});
			};
			ws.onclose = (event) => {
				failSetup(new Error(tCopy("connectionClosedBeforeSetup")));
				if (webSocketRef.current !== ws) return;
				if (liveSessionRef.current) {
					stopInputCapture();
					setStartedAt(null);
					setIsFinishing(true);
					pendingStopStatusRef.current ??= "completed";
					completePendingStop();
					return;
				}
				addDiagnosticLog(
					"Realtime relay socket closed",
					{ code: event.code, reason: event.reason, wasClean: event.wasClean },
					event.wasClean ? "info" : "warning",
				);
				setStatus((current) => (current === "error" ? current : "ended"));
				setPersonaState("asleep");
				setIsFinishing(false);
			};

			ws.onerror = () => failSetup(new Error(t("realtimeSocketFailed")));
			try { await setup; } catch (error) { ws.close(); throw error; }
			finally { window.clearTimeout(setupTimer); }
			if (ws.readyState !== WebSocket.OPEN || pendingStopStatusRef.current) return;

			const sampleRate = session.provider === "google" ? 16_000 : 24_000;
			if (liveSessionRef.current) {
				let sentFrames = 0;
				let speechSeen = false;
				let firstFrameSent!: () => void;
				const firstFrame = new Promise<void>((resolve) => { firstFrameSent = resolve; });
				liveAudioSenderRef.current = (chunk) => {
					if (pendingStopStatusRef.current || ws.readyState !== WebSocket.OPEN) return;
					ws.send(JSON.stringify({ type: "client.audio", audio: chunk.audio, rms: chunk.rms }));
					sentFrames += 1;
					if (sentFrames === 1) {
						addDiagnosticLog("Microphone audio forwarding", { sampleRate, rms: chunk.rms });
						firstFrameSent();
					}
					if (!speechSeen && chunk.rms >= 0.01) {
						speechSeen = true;
						addDiagnosticLog("Microphone signal detected", { rms: chunk.rms });
					}
					if (sentFrames === 30 && !speechSeen) addDiagnosticLog("Microphone audio is quiet", { hint: "Check your selected microphone and speak into it." }, "warning");
				};
				let timer: ReturnType<typeof setTimeout> | undefined;
				try {
					await Promise.race([firstFrame, new Promise<never>((_, reject) => {
						timer = setTimeout(() => reject(new Error("Microphone audio could not reach the relay.")), 5_000);
					})]);
				} finally { clearTimeout(timer); }
				if (webSocketRef.current !== ws || pendingStopStatusRef.current) return;
			} else await startPcmInputStream(
				sampleRate,
				(audio, chunk) => {
					if (pendingStopStatusRef.current) return false;
					if (ws.readyState !== WebSocket.OPEN) return false;
					ws.send(
						JSON.stringify({
							type: "client.audio",
							audio,
							rms: chunk.rms,
						}),
					);
					return true;
				},
				(durationMs) => {
					usageAggregateRef.current = addDurationToAggregate(
						usageAggregateRef.current,
						"input_audio_ms",
						durationMs,
					);
					if (session.provider === "xai") {
						setXaiInputAudioMs((value) => value + durationMs);
					} else if (session.provider === "google") {
						setGoogleInputAudioMs((value) => value + durationMs);
					}
				},
			);

			setStatus("connected");
			setPersonaState("listening");
			setStartedAt(Date.now());
			addDiagnosticLog("Realtime relay connected", {
				provider: session.provider,
				model: session.model,
				voice: session.voice,
			});
		},
		[
			addDiagnosticLog,
			handleRealtimeEvent,
			startPcmInputStream,
			status,
			t,
			tCopy,
			stopInputCapture,
			completePendingStop,
			setIsFinishing,
			liveAudioSenderRef,
			usageAggregateRef,
			setGoogleInputAudioMs,
			pendingStopStatusRef,
			webSocketRef,
			liveSessionRef,
			setXaiInputAudioMs,
			setStatus,
			setPersonaState,
			setStartedAt,
		],
	);

	return {
		createSession,
		startOpenAI,
		startLiveWebRTC,
		startPcmInputStream,
		startXAI,
		startGoogle,
		startRelay,
	};
}

export type RealtimeTransports = ReturnType<typeof useRealtimeTransports>;
