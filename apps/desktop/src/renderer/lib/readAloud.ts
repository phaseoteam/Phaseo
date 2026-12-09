import { useSyncExternalStore } from "react";
import { readAloudText, speechChunks, type SpeechChunk } from "./readAloudText";

/** Read aloud with the system's voices (the Web Speech API): no network, nothing leaves the computer. */

export const readAloudRates = [0.75, 1, 1.25, 1.5, 1.75, 2] as const;
export type ReadAloudSettings = { voice?: string; rate: number };
export const readAloudSettingsKey = "phaseo.desktop.readAloud";
export const defaultReadAloudSettings: ReadAloudSettings = { rate: 1 };

/** The parts of SpeechSynthesisUtterance the player uses, so it can be tested without a browser. */
export type SpeechUtteranceLike = {
	rate: number;
	voice: SpeechSynthesisVoice | null;
	onend: (() => void) | null;
	onerror: ((event: { error: string }) => void) | null;
	onboundary: ((event: { name: string; charIndex: number; charLength?: number }) => void) | null;
};
type Deps = {
	engine: { speak: (utterance: SpeechUtteranceLike) => void; cancel: () => void; getVoices: () => SpeechSynthesisVoice[] };
	utter: (text: string) => SpeechUtteranceLike;
	settings: () => ReadAloudSettings;
};

export type ReadAloudState = {
	status: "idle" | "playing" | "paused";
	taskId?: string;
	messageId?: string;
	/** What is read: the reply as plain prose. */
	text: string;
	chunks: SpeechChunk[];
	/** The sentence being read. */
	index: number;
	rate: number;
	/** The word being read, in `text`, when the voice reports words. */
	word?: { start: number; length: number };
	error?: string;
};
const idle: ReadAloudState = { status: "idle", text: "", chunks: [], index: 0, rate: 1 };
/** Errors a voice reports for its own cancel, which pausing, a speed change and stopping cause. */
const cancelErrors = new Set(["interrupted", "canceled"]);

export class ReadAloudPlayer {
	private state: ReadAloudState = idle;
	private readonly listeners = new Set<() => void>();
	/** Each utterance's handlers act only while it is the latest one. */
	private turn = 0;
	/** Held so the browser does not collect a speaking utterance and lose its end event. */
	private current?: SpeechUtteranceLike;

	constructor(private readonly deps: Deps) {}

	getState = () => this.state;
	subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
	private set(next: ReadAloudState) { this.state = next; for (const listener of this.listeners) listener(); }
	private silence() { this.turn++; this.current = undefined; this.deps.engine.cancel(); }

	play({ taskId, messageId, markdown }: { taskId: string; messageId: string; markdown: string }) {
		const text = readAloudText(markdown), chunks = speechChunks(text);
		if (this.state.status !== "idle") this.silence();
		if (!chunks.length) { this.set(idle); return; }
		this.set({ status: "playing", taskId, messageId, text, chunks, index: 0, rate: this.deps.settings().rate || 1 });
		this.speak();
	}

	pause() {
		if (this.state.status !== "playing") return;
		this.silence();
		this.set({ ...this.state, status: "paused", word: undefined });
	}

	resume() {
		if (this.state.status !== "paused") return;
		this.set({ ...this.state, status: "playing" });
		this.speak();
	}

	stop() {
		if (this.state.status === "idle" && !this.state.error) return;
		if (this.state.status !== "idle") this.silence();
		this.set(idle);
	}

	/** Stops unless it is reading this chat (switching chats stops it). */
	stopUnless(taskId: string | undefined) { if (this.state.status !== "idle" && this.state.taskId !== taskId) this.stop(); }

	/** A new speed starts the sentence being read again, as a voice cannot change speed mid-sentence. */
	setRate(rate: number) {
		if (this.state.status === "idle") return;
		const playing = this.state.status === "playing";
		if (playing) this.silence();
		this.set({ ...this.state, rate, word: undefined });
		if (playing) this.speak();
	}

	private speak() {
		const state = this.state, chunk = state.chunks[state.index];
		if (!chunk) { this.stop(); return; }
		const turn = ++this.turn, utterance = this.deps.utter(chunk.text), voice = this.deps.settings().voice;
		utterance.rate = state.rate;
		utterance.voice = voice ? this.deps.engine.getVoices().find(value => value.voiceURI === voice) ?? null : null;
		const live = () => turn === this.turn;
		utterance.onend = () => {
			if (!live()) return;
			if (this.state.index + 1 >= this.state.chunks.length) { this.current = undefined; this.set(idle); return; }
			this.set({ ...this.state, index: this.state.index + 1, word: undefined });
			this.speak();
		};
		utterance.onerror = event => {
			if (!live() || cancelErrors.has(event.error)) return;
			this.turn++; this.current = undefined;
			this.set({ ...idle, error: "The voice could not read this reply." });
		};
		utterance.onboundary = event => {
			if (!live() || event.name !== "word") return;
			const rest = chunk.text.slice(event.charIndex), length = event.charLength || (/^\S+/.exec(rest)?.[0].length ?? 0);
			if (length) this.set({ ...this.state, word: { start: chunk.start + event.charIndex, length } });
		};
		this.current = utterance;
		this.deps.engine.speak(utterance);
	}
}

function storedSettings(): ReadAloudSettings {
	try {
		const value = JSON.parse(window.localStorage.getItem(readAloudSettingsKey) ?? "null") as Partial<ReadAloudSettings> | null;
		const rate = readAloudRates.find(option => option === value?.rate) ?? 1;
		return { rate, ...typeof value?.voice === "string" && value.voice ? { voice: value.voice } : {} };
	} catch { return defaultReadAloudSettings; }
}

/** Whether this computer can read aloud. */
export const canReadAloud = () => typeof window !== "undefined" && "speechSynthesis" in window && typeof SpeechSynthesisUtterance !== "undefined";

let player: ReadAloudPlayer | undefined;
/** The app's one player: one reply is read at a time. */
export function readAloudPlayer() {
	return player ??= new ReadAloudPlayer({
		engine: {
			speak: utterance => window.speechSynthesis.speak(utterance as unknown as SpeechSynthesisUtterance),
			cancel: () => window.speechSynthesis.cancel(),
			getVoices: () => window.speechSynthesis.getVoices(),
		},
		utter: text => new SpeechSynthesisUtterance(text) as unknown as SpeechUtteranceLike,
		settings: storedSettings,
	});
}

const idleSubscribe = () => () => undefined;
/** The player's state, for the reply buttons and the mini player. */
export function useReadAloud() {
	const available = canReadAloud();
	return useSyncExternalStore(available ? readAloudPlayer().subscribe : idleSubscribe, available ? readAloudPlayer().getState : () => idle);
}

/** A short line for trying a voice in Settings. */
export function previewVoice(voiceURI: string | undefined, rate: number) {
	if (!canReadAloud()) return;
	readAloudPlayer().stop();
	window.speechSynthesis.cancel();
	const utterance = new SpeechSynthesisUtterance("This is how Phaseo reads replies aloud.");
	utterance.rate = rate;
	utterance.voice = voiceURI ? window.speechSynthesis.getVoices().find(value => value.voiceURI === voiceURI) ?? null : null;
	window.speechSynthesis.speak(utterance);
}

/** Whether this reply is the one being read; changes only when that does, not with each word. */
export function useReadingMessage(messageId: string) {
	const available = canReadAloud();
	return useSyncExternalStore(available ? readAloudPlayer().subscribe : idleSubscribe, () => { if (!available) return false; const state = readAloudPlayer().getState(); return state.status !== "idle" && state.messageId === messageId; });
}
