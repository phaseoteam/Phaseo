// The realtime room's state setters, as the session hooks receive them.
import type { PersonaState } from "@/components/ai-elements/persona";
import type {
	SessionStatus,
	RealtimeSessionResponse,
	TranscriptLine,
	RealtimeDiagnosticLog,
	SetState,
	RealtimeBudgetState,
	RealtimeLiveUsage,
	RealtimeLedger,
} from "./realtimeTypes";

export type RealtimeRoomSetters = {
	setLiveUsage: SetState<RealtimeLiveUsage | null>;
	setBillingApi: SetState<string>;
	setStatus: SetState<SessionStatus>;
	setError: SetState<string | null>;
	setStartedAt: SetState<number | null>;
	setElapsedMs: SetState<number>;
	setActualCostUsd: SetState<number>;
	setXaiInputAudioMs: SetState<number>;
	setXaiOutputAudioMs: SetState<number>;
	setXaiTextMessages: SetState<number>;
	setGoogleInputAudioMs: SetState<number>;
	setGoogleOutputAudioMs: SetState<number>;
	setSessionBilling: SetState<RealtimeSessionResponse["billing"] | null>;
	setBudgetState: SetState<RealtimeBudgetState>;
	setBillingSessionId: SetState<string | null>;
	setBillingReadFailed: SetState<boolean>;
	setLedger: SetState<RealtimeLedger | null>;
	setTranscript: SetState<TranscriptLine[]>;
	setDiagnosticLogs: SetState<RealtimeDiagnosticLog[]>;
	setLastEventType: SetState<string>;
	setPersonaState: SetState<PersonaState>;
	setIsFinishing: SetState<boolean>;
	setLiveStandby: SetState<boolean>;
};
