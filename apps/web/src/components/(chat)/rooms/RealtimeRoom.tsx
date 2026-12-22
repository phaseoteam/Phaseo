import { chatLocalStorage } from "@/lib/chat/userStorage";
import { useSearchParams } from "@/lib/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslations } from "@/i18n/react";
import type { PersonaState } from "@/components/ai-elements/persona";
import { ScrollArea } from "@/components/ui/scroll-area";
import type { GatewaySupportedModel } from "@/lib/fetchers/gateway/getGatewaySupportedModelIds";
import { DEFAULT_LIVE_SETTINGS, type LiveUsageView, type LiveSettingsValue } from "./LiveSettings";
import type {
	SessionStatus,
	RealtimeModel,
	RealtimeSessionResponse,
	TranscriptLine,
	RealtimeDisplaySettings,
	RealtimeDiagnosticLog,
	RealtimeVoiceOption,
} from "./realtime/realtimeTypes";
import {
	DEFAULT_REALTIME_DISPLAY_SETTINGS,
	REALTIME_DISPLAY_SETTINGS_STORAGE_KEY,
	readRealtimeDisplaySettings,
} from "./realtime/realtimeDisplaySettings";
import {
	isGptLiveModel,
	getDefaultRealtimeSystemPrompt,
	buildRealtimeModels,
	MUSE_MODEL,
} from "./realtime/realtimeCatalog";
import { XAI_AUDIO_PRICE_PER_MINUTE, XAI_TEXT_MESSAGE_PRICE } from "./realtime/realtimeBilling";
import { RealtimeSettingsDialog } from "./realtime/RealtimeSettingsDialog";
import { useRealtimeSessionRefs } from "./realtime/useRealtimeSessionRefs";
import { useRealtimeLedger } from "./realtime/useRealtimeLedger";
import { useRealtimeDiagnostics } from "./realtime/useRealtimeDiagnostics";
import { useRealtimeSessionLifecycle } from "./realtime/useRealtimeSessionLifecycle";
import { useRealtimeEventHandler } from "./realtime/useRealtimeEventHandler";
import { useRealtimeTransports } from "./realtime/useRealtimeTransports";
import { useRealtimeStartSession } from "./realtime/useRealtimeStartSession";
import { RealtimeRoomHeader } from "./realtime/RealtimeRoomHeader";
import { RealtimeLiveBackendBar } from "./realtime/RealtimeLiveBackendBar";
import { RealtimeSessionOverview } from "./realtime/RealtimeSessionOverview";
import { RealtimeModelSuggestions } from "./realtime/RealtimeModelSuggestions";
import { RealtimeSessionControls } from "./realtime/RealtimeSessionControls";
import { RealtimeTranscriptPanel } from "./realtime/RealtimeTranscriptPanel";
import {
	effectiveGoogleThinkingLevel,
	googleLiveThinkingRule,
	googleThinkingModelKey,
	isGoogleLiveTranslateModel,
	usesGoogleVoiceLibrary,
} from "./realtime/googleLiveModels";

// Re-exported for existing imports and tests.
export { RealtimeVoiceSelector } from "./realtime/RealtimeVoiceSelector";

type RealtimeRoomProps = {
	models?: GatewaySupportedModel[];
	pinnedModel?: string;
};

export function RealtimeRoom({ models = [], pinnedModel }: RealtimeRoomProps) {
	const tCopy = useTranslations("SettingsUI.chatGaps");
	const tMedia = useTranslations("Common.ui.media");
	const t = useTranslations("Product.chatRooms");
	const realtimeModels = useMemo(
		() => buildRealtimeModels(models, (key, values) => t(key as never, values as never))
			.filter(item => !pinnedModel || item.model === pinnedModel || item.provider + "/" + item.model === pinnedModel),
		[models, t, pinnedModel],
	);
	const suggestedModels = useMemo(() => {
		const ids = [
			"openai:gpt-live-1",
			`meta:${MUSE_MODEL}`,
			"openai:gpt-realtime-2.1",
			"xai:grok-voice-latest",
			"google:gemini-3.1-flash-live-preview",
		];
		return ids
			.map((id) => realtimeModels.find((model) => model.id === id))
			.filter((model): model is RealtimeModel => Boolean(model));
	}, [realtimeModels]);
	const requestedModel = useSearchParams().get("model");
	const [selectedModelId, setSelectedModelId] = useState<string | null>(() => {
		if (pinnedModel) return realtimeModels[0]?.id ?? null;
		return realtimeModels.find(item => item.model === requestedModel || item.provider + "/" + item.model === requestedModel)?.id ?? null;
	});
	const [selectedVoiceId, setSelectedVoiceId] = useState("");
	const [liveBackendModel, setLiveBackendModel] = useState("openai/gpt-5.6-luna");
	const [liveSettings, setLiveSettings] = useState<LiveSettingsValue>(DEFAULT_LIVE_SETTINGS);
	const [liveUsage, setLiveUsage] = useState<{ seconds: number; voice_nanos: number; backend_nanos: number; tool_nanos: number;
		response_count: number; pending_response_count: number; usage?: LiveUsageView } | null>(null);
	const [billingApi, setBillingApi] = useState("realtime");
	const [status, setStatus] = useState<SessionStatus>("idle");
	const [error, setError] = useState<string | null>(null);
	const [startedAt, setStartedAt] = useState<number | null>(null);
	const [elapsedMs, setElapsedMs] = useState(0);
	const [actualCostUsd, setActualCostUsd] = useState(0);
	const [xaiInputAudioMs, setXaiInputAudioMs] = useState(0);
	const [xaiOutputAudioMs, setXaiOutputAudioMs] = useState(0);
	const [xaiTextMessages, setXaiTextMessages] = useState(0);
	const [googleInputAudioMs, setGoogleInputAudioMs] = useState(0);
	const [googleOutputAudioMs, setGoogleOutputAudioMs] = useState(0);
	const [sessionBilling, setSessionBilling] = useState<
		RealtimeSessionResponse["billing"] | null
	>(null);
	const [budgetState, setBudgetState] = useState<
		"normal" | "extension_needed" | "graceful_stop"
	>("normal");
	const [billingSessionId, setBillingSessionId] = useState<string | null>(null);
	const [billingReadFailed, setBillingReadFailed] = useState(false);
	const refs = useRealtimeSessionRefs();
	const { remoteAudioRef } = refs;
	const [ledger, setLedger] = useState<{ status: string; reserved_nanos: number; captured_nanos: number; released_nanos: number; estimated_cost_nanos: number; final_cost_nanos: number | null; pricing_lines?: Array<{ component?: string; line_nanos?: number }>; usage?: LiveUsageView } | null>(null);
	useRealtimeLedger({
		setActualCostUsd,
		setBillingReadFailed,
		setLedger,
		refs,
		billingApi,
		billingSessionId,
		status,
		ledger,
	});
	const [transcript, setTranscript] = useState<TranscriptLine[]>([]);
	const [diagnosticLogs, setDiagnosticLogs] = useState<RealtimeDiagnosticLog[]>(
		[],
	);
	const [lastEventType, setLastEventType] = useState<string>("idle");
	const [personaState, setPersonaState] = useState<PersonaState>("asleep");
	const [isFinishing, setIsFinishing] = useState(false);
	const [settingsOpen, setSettingsOpen] = useState(false);
	const [displaySettings, setDisplaySettings] = useState<RealtimeDisplaySettings>(
		() => readRealtimeDisplaySettings(),
	);
	const [personaMountReady, setPersonaMountReady] = useState(false);

	const transcriptEndRef = useRef<HTMLDivElement | null>(null);
	const [liveStandby, setLiveStandby] = useState(false);

	useEffect(() => {
		try {
			chatLocalStorage.setItem(
				REALTIME_DISPLAY_SETTINGS_STORAGE_KEY,
				JSON.stringify(displaySettings),
			);
		} catch {
			// Non-critical: display settings can fall back to defaults.
		}
	}, [displaySettings]);

	useEffect(() => {
		transcriptEndRef.current?.scrollIntoView({
			block: "end",
			behavior: "smooth",
		});
	}, [transcript]);

	const { addDiagnosticLog, clearGoogleResponseTimeout, scheduleGoogleResponseTimeout } =
		useRealtimeDiagnostics({
			setDiagnosticLogs,
			setLastEventType,
			setPersonaState,
			refs,
			lastEventType,
		});

	useEffect(() => {
		if (!selectedModelId) return;
		if (realtimeModels.some((model) => model.id === selectedModelId)) return;
		setSelectedModelId(null);
		setSelectedVoiceId("");
	}, [realtimeModels, selectedModelId]);

	const selectedModel = useMemo(
		() =>
			selectedModelId
				? realtimeModels.find((model) => model.id === selectedModelId) ?? null
				: null,
		[realtimeModels, selectedModelId],
	);
	const selectedVoiceOptions =
		selectedModel && selectedModel.voices.length > 0
			? selectedModel.voices
			: selectedModel
				? [{ id: selectedModel.defaultVoice }]
				: [];
	const selectedGoogleModel = selectedModel?.provider === "google" ? selectedModel.model : null;
	const voiceLibrary = selectedModel?.model === MUSE_MODEL ? "muse"
		: usesGoogleVoiceLibrary(selectedGoogleModel) ? "google" : false;
	// Live Translate keeps the speaker's own voice unless a preset is picked.
	const googleTranslate = isGoogleLiveTranslateModel(selectedGoogleModel);
	const selectedVoice: RealtimeVoiceOption | null =
		selectedVoiceOptions.find((voice) => voice.id === selectedVoiceId) ??
		(voiceLibrary && selectedVoiceId ? { id: selectedVoiceId } : null) ??
		(googleTranslate ? null : selectedVoiceOptions[0] ?? null);
	const orbMode = displaySettings.orbMode;
	const showSimpleOrb = orbMode === "simple";
	const showRichPersonaOrb = orbMode === "persona";
	const showOrb = orbMode !== "off";
	const defaultSystemPrompt = useMemo(
		() => isGptLiveModel(selectedModel)
			? `You are a helpful voice assistant. Speak naturally and concisely. Backchannel policy: Use moderate listening acknowledgments. Interruption policy: Stop speaking and listen when interrupted. Delegation policy: Delegate requests requiring careful reasoning${liveSettings.web_search ? " or current information from web search" : ""} to the backend. Do not delegate greetings or simple clarifications. Wait for backend results before reporting them. The backend can reason${liveSettings.web_search ? " and search the web" : ", but has no external tools"}; it cannot perform external actions.`
			: getDefaultRealtimeSystemPrompt(selectedModel),
		[selectedModel, liveSettings.web_search],
	);
	// Live Translate only takes instructions that guide the translation, so the assistant default is not sent.
	const realtimeSystemPrompt =
		displaySettings.systemPrompt?.trim() || (googleTranslate ? "" : defaultSystemPrompt);
	const googleThinkingRule = googleLiveThinkingRule(selectedGoogleModel);
	const googleThinkingLevel = effectiveGoogleThinkingLevel(
		selectedGoogleModel,
		displaySettings.thinkingLevelByModel,
		displaySettings.thinkingLevel,
	);
	const googleTranslation = googleTranslate
		? {
				targetLanguage: displaySettings.targetLanguage ?? DEFAULT_REALTIME_DISPLAY_SETTINGS.targetLanguage ?? "es",
				echoTargetLanguage: displaySettings.echoTargetLanguage === true,
			}
		: null;

	useEffect(() => {
		setPersonaMountReady(false);
		if (!selectedModel || !showRichPersonaOrb) return;
		const timeout = window.setTimeout(() => {
			setPersonaMountReady(true);
		}, 700);
		return () => window.clearTimeout(timeout);
	}, [selectedModel?.id, showRichPersonaOrb]);

	// A library voice picked for this model survives re-renders; a voice carried over
	// from another model (for example OpenAI's "marin") is reset when the model changes.
	const voiceModelIdRef = useRef<string | null>(null);
	useEffect(() => {
		if (!selectedModel) return;
		const modelChanged = voiceModelIdRef.current !== selectedModel.id;
		voiceModelIdRef.current = selectedModel.id;
		if (voiceLibrary && selectedVoiceId && !modelChanged) return;
		const hasSelectedVoice = selectedModel.voices.some(
			(voice) => voice.id === selectedVoiceId,
		);
		if (!hasSelectedVoice) {
			setSelectedVoiceId(googleTranslate ? "" : selectedModel.defaultVoice);
		}
	}, [selectedModel, selectedVoiceId, voiceLibrary, googleTranslate]);

	const xaiEstimatedCostUsd =
		((xaiInputAudioMs + xaiOutputAudioMs) / 60_000) *
			XAI_AUDIO_PRICE_PER_MINUTE +
		xaiTextMessages * XAI_TEXT_MESSAGE_PRICE;
	const displayedCostUsd =
		ledger ? (ledger.final_cost_nanos ?? ledger.estimated_cost_nanos) / 1e9 : selectedModel?.provider === "xai"
			? xaiEstimatedCostUsd
			: actualCostUsd;
	const reservedBudgetUsd = ledger ? Math.max(0, ledger.reserved_nanos - ledger.captured_nanos - ledger.released_nanos) / 1e9 : sessionBilling?.reservationUsd ?? 0;
	const remainingBudgetUsd = Math.max(0, reservedBudgetUsd - displayedCostUsd);
	const budgetRatio =
		reservedBudgetUsd > 0 ? displayedCostUsd / reservedBudgetUsd : 0;
	const costLabel =
		ledger ? (ledger.final_cost_nanos != null ? tCopy("copyFinalCost") : tCopy("copyEstimatedCost")) : billingSessionId ? tCopy("copyEstimatedCost") : !selectedModel
			? "Cost"
			: selectedModel.provider === "xai"
			? tCopy("copyEstimatedCost")
			: selectedModel.provider === "google"
				? tCopy("usageCost")
				: tCopy("actualCost");

	const {
		markSessionConnected,
		ensureMicrophoneAccess,
		persistCurrentUsage,
		stopInputCapture,
		stopSession,
		completePendingStop,
		requestStopSession,
	} = useRealtimeSessionLifecycle({
		setStatus,
		setStartedAt,
		setElapsedMs,
		setSessionBilling,
		setBudgetState,
		setTranscript,
		setLastEventType,
		setPersonaState,
		setIsFinishing,
		setLiveStandby,
		refs,
		status,
		startedAt,
		sessionBilling,
		lastEventType,
		selectedModel,
		displayedCostUsd,
		budgetRatio,
		addDiagnosticLog,
		clearGoogleResponseTimeout,
	});

	const { handleRealtimeEvent } = useRealtimeEventHandler({
		setLiveUsage,
		setStatus,
		setError,
		setActualCostUsd,
		setXaiOutputAudioMs,
		setGoogleOutputAudioMs,
		setTranscript,
		setLastEventType,
		setPersonaState,
		setLiveStandby,
		refs,
		selectedModel,
		addDiagnosticLog,
		clearGoogleResponseTimeout,
		persistCurrentUsage,
		stopSession,
		completePendingStop,
	});

	const {
		createSession,
		startOpenAI,
		startLiveWebRTC,
		startPcmInputStream,
		startXAI,
		startGoogle,
		startRelay,
	} = useRealtimeTransports({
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
	});

	const startSession = useRealtimeStartSession({
		setLiveUsage,
		setBillingApi,
		setStatus,
		setError,
		setStartedAt,
		setElapsedMs,
		setActualCostUsd,
		setXaiInputAudioMs,
		setXaiOutputAudioMs,
		setXaiTextMessages,
		setGoogleInputAudioMs,
		setGoogleOutputAudioMs,
		setSessionBilling,
		setBudgetState,
		setBillingSessionId,
		setBillingReadFailed,
		setLedger,
		setTranscript,
		setDiagnosticLogs,
		setPersonaState,
		setIsFinishing,
		refs,
		status,
		selectedModel,
		addDiagnosticLog,
		ensureMicrophoneAccess,
		stopSession,
		createSession,
		startOpenAI,
		startLiveWebRTC,
		startPcmInputStream,
		startXAI,
		startGoogle,
		startRelay,
	});

	const personaLabel =
		personaState === "asleep"
			? t("personaAsleep")
			: liveStandby && personaState === "listening"
				? tCopy("personaStandby")
				: personaState === "listening"
				? t("personaListening")
				: personaState === "thinking"
					? t("personaThinking")
					: personaState === "speaking"
						? t("personaSpeaking")
						: t("personaIdle");
	const sessionActive =
		status === "connected" || status === "connecting" || isFinishing;
	const canStartSession = Boolean(selectedModel) && !sessionActive;

	if (pinnedModel && !realtimeModels.length) return <p role="alert" className="p-3 text-sm">{tMedia("realtimeUnavailable")}</p>;
	return (
		<div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background">
			<RealtimeRoomHeader
				embedded={Boolean(pinnedModel)}
				realtimeModels={realtimeModels}
				selectedModel={selectedModel}
				setSelectedModelId={setSelectedModelId}
				sessionActive={sessionActive}
				selectedVoiceOptions={selectedVoiceOptions}
				selectedVoice={selectedVoice}
				selectedVoiceId={selectedVoiceId}
				setSelectedVoiceId={setSelectedVoiceId}
				setSettingsOpen={setSettingsOpen}
				voiceLibrary={voiceLibrary}
				translation={googleTranslation}
				onTargetLanguageChange={(targetLanguage) =>
					setDisplaySettings((current) => ({ ...current, targetLanguage }))
				}
			/>

			{isGptLiveModel(selectedModel) && (
				<RealtimeLiveBackendBar
					sessionActive={sessionActive}
					liveBackendModel={liveBackendModel}
					setLiveBackendModel={setLiveBackendModel}
					setSettingsOpen={setSettingsOpen}
				/>
			)}

			<section className={pinnedModel
				? "grid min-h-0 flex-1 grid-cols-1 grid-rows-[minmax(0,min(390px,65%))_minmax(0,1fr)] overflow-hidden"
				: "grid min-h-0 flex-1 grid-cols-1 overflow-hidden lg:grid-cols-[minmax(0,1fr)_360px]"}>
				<div className="flex min-h-0 min-w-0 flex-col border-b border-border lg:border-b-0 lg:border-r">
					<ScrollArea className="min-h-0 flex-1" viewportClassName="overscroll-contain" viewportProps={{ role: "region", "aria-label": tCopy("sessionOverview"), tabIndex: 0 }}>
					<div className={pinnedModel ? "flex min-h-full flex-col items-center px-3 py-2" : "flex min-h-full flex-col items-center px-4 py-6"}>
						{selectedModel ? (
							<RealtimeSessionOverview
								compact={Boolean(pinnedModel)}
								selectedModel={selectedModel}
								selectedVoice={selectedVoice}
								elapsedMs={elapsedMs}
								error={error}
								persona={{
									personaState,
									personaMountReady,
									showOrb,
									showSimpleOrb,
									personaLabel,
								}}
								billing={{
									costLabel,
									displayedCostUsd,
									ledger,
									liveUsage,
									billingSessionId,
									billingReadFailed,
									status,
									sessionBilling,
									reservedBudgetUsd,
									remainingBudgetUsd,
									budgetState,
								}}
							/>
						) : (
							<RealtimeModelSuggestions
								suggestedModels={suggestedModels}
								setSelectedModelId={setSelectedModelId}
							/>
						)}
					</div>
					</ScrollArea>

					<RealtimeSessionControls
						sessionActive={sessionActive}
						isFinishing={isFinishing}
						canStartSession={canStartSession}
						selectedModel={selectedModel}
						requestStopSession={requestStopSession}
						startSession={startSession}
					/>
				</div>

				<RealtimeTranscriptPanel
					compact={Boolean(pinnedModel)}
					transcript={transcript}
					transcriptEndRef={transcriptEndRef}
					diagnosticLogs={diagnosticLogs}
				/>
			</section>

			<RealtimeSettingsDialog
				liveSettings={isGptLiveModel(selectedModel) ? liveSettings : undefined}
				onLiveSettingsChange={setLiveSettings}
				open={settingsOpen}
				onOpenChange={setSettingsOpen}
				orbMode={orbMode}
				onOrbModeChange={(orbMode) =>
					setDisplaySettings((current) => ({
						...current,
						orbMode,
					}))
				}
				systemPrompt={displaySettings.systemPrompt ?? ""}
				defaultSystemPrompt={googleTranslate ? "" : defaultSystemPrompt}
				onSystemPromptChange={(systemPrompt) =>
					setDisplaySettings((current) => ({
						...current,
						systemPrompt,
					}))
				}
				thinkingLevels={googleThinkingRule?.levels ?? null}
				thinkingLevel={googleThinkingLevel}
				onThinkingLevelChange={(thinkingLevel) =>
					setDisplaySettings((current) => ({
						...current,
						thinkingLevelByModel: {
							...current.thinkingLevelByModel,
							[googleThinkingModelKey(selectedGoogleModel)]: thinkingLevel,
						},
					}))
				}
				translation={googleTranslation}
				onTranslationChange={(translation) =>
					setDisplaySettings((current) => ({ ...current, ...translation }))
				}
			/>
			{/* Plays the live model voice; the room shows the conversation transcript as text. */}
			{/* oxlint-disable-next-line jsx-a11y/media-has-caption */}
			<audio ref={remoteAudioRef} autoPlay className="hidden" />
		</div>
	);
}
