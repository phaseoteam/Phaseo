import { describe, expect, it } from "vitest";
import { ReadAloudPlayer, type SpeechUtteranceLike } from "./readAloud";

class FakeUtterance implements SpeechUtteranceLike {
	rate = 1; voice: SpeechSynthesisVoice | null = null;
	onstart: (() => void) | null = null;
	onend: (() => void) | null = null;
	onerror: ((event: { error: string }) => void) | null = null;
	onboundary: ((event: { name: string; charIndex: number; charLength?: number }) => void) | null = null;
	constructor(readonly text: string) {}
}

function setup(settings: { voice?: string; rate: number } = { rate: 1 }) {
	const spoken: FakeUtterance[] = [];
	let cancelled = 0;
	const voices = [{ voiceURI: "a", name: "Voice A" }, { voiceURI: "b", name: "Voice B" }] as SpeechSynthesisVoice[];
	const player = new ReadAloudPlayer({
		engine: { speak: utterance => spoken.push(utterance as FakeUtterance), cancel: () => { cancelled++; for (const utterance of spoken) utterance.onerror?.({ error: "interrupted" }); }, getVoices: () => voices },
		utter: text => new FakeUtterance(text),
		settings: () => settings,
	});
	return { player, spoken, cancelled: () => cancelled };
}

describe("ReadAloudPlayer", () => {
	it("reads a reply sentence by sentence, then stops", () => {
		const { player, spoken } = setup({ rate: 1.25, voice: "b" });
		player.play({ taskId: "t", messageId: "m", markdown: "One. Two." });
		expect(player.getState()).toMatchObject({ status: "playing", taskId: "t", messageId: "m", index: 0, rate: 1.25 });
		expect(spoken.map(utterance => utterance.text)).toEqual(["One."]);
		expect(spoken[0].rate).toBe(1.25);
		expect(spoken[0].voice?.name).toBe("Voice B");
		spoken[0].onend!();
		expect(spoken.map(utterance => utterance.text)).toEqual(["One.", "Two."]);
		expect(player.getState().index).toBe(1);
		spoken[1].onend!();
		expect(player.getState().status).toBe("idle");
	});

	it("uses the system's default voice when the chosen one is gone", () => {
		const { player, spoken } = setup({ rate: 1, voice: "missing" });
		player.play({ taskId: "t", messageId: "m", markdown: "Hello." });
		expect(spoken[0].voice).toBeNull();
	});

	it("pauses and resumes at the sentence it was reading", () => {
		const { player, spoken } = setup();
		player.play({ taskId: "t", messageId: "m", markdown: "One. Two. Three." });
		spoken[0].onend!();
		player.pause();
		expect(player.getState().status).toBe("paused");
		// The cancelled sentence's own end must not move on.
		spoken[1].onend!();
		expect(player.getState().index).toBe(1);
		player.resume();
		expect(player.getState().status).toBe("playing");
		expect(spoken.at(-1)!.text).toBe("Two.");
	});

	it("restarts the current sentence at a new speed", () => {
		const { player, spoken } = setup();
		player.play({ taskId: "t", messageId: "m", markdown: "One. Two." });
		player.setRate(2);
		expect(spoken.at(-1)).toMatchObject({ text: "One.", rate: 2 });
		expect(player.getState().rate).toBe(2);
		player.pause(); player.setRate(0.75);
		expect(player.getState()).toMatchObject({ status: "paused", rate: 0.75 });
		player.resume();
		expect(spoken.at(-1)).toMatchObject({ text: "One.", rate: 0.75 });
	});

	it("follows the word being read when the voice reports it", () => {
		const { player, spoken } = setup();
		player.play({ taskId: "t", messageId: "m", markdown: "One. Two words." });
		spoken[0].onend!();
		spoken[1].onboundary!({ name: "word", charIndex: 4, charLength: 5 });
		expect(player.getState().word).toEqual({ start: 9, length: 5 });
		expect(player.getState().text.slice(9, 14)).toBe("words");
		// Without a length the word runs to the next space.
		spoken[1].onboundary!({ name: "word", charIndex: 0 });
		expect(player.getState().word).toEqual({ start: 5, length: 3 });
		spoken[1].onboundary!({ name: "sentence", charIndex: 0 });
		expect(player.getState().word).toEqual({ start: 5, length: 3 });
	});

	it("stops for another chat but not its own", () => {
		const { player } = setup();
		player.play({ taskId: "t", messageId: "m", markdown: "One." });
		player.stopUnless("t");
		expect(player.getState().status).toBe("playing");
		player.stopUnless("other");
		expect(player.getState().status).toBe("idle");
	});

	it("stops on an error the voice reports, but not on its own cancel", () => {
		const { player, spoken } = setup();
		player.play({ taskId: "t", messageId: "m", markdown: "One. Two." });
		spoken[0].onerror!({ error: "interrupted" });
		expect(player.getState().status).toBe("playing");
		spoken[0].onerror!({ error: "synthesis-failed" });
		expect(player.getState()).toMatchObject({ status: "idle", error: "The voice could not read this reply." });
	});

	it("replaces what it was reading with a new reply", () => {
		const { player, spoken } = setup();
		player.play({ taskId: "t", messageId: "m", markdown: "One. Two." });
		player.play({ taskId: "t", messageId: "n", markdown: "Other." });
		expect(player.getState()).toMatchObject({ messageId: "n", index: 0 });
		spoken[0].onend!();
		expect(player.getState().messageId).toBe("n");
		expect(spoken.at(-1)!.text).toBe("Other.");
	});

	it("does nothing for a reply with nothing to read", () => {
		const { player, spoken } = setup();
		player.play({ taskId: "t", messageId: "m", markdown: "   " });
		expect(player.getState().status).toBe("idle");
		expect(spoken).toEqual([]);
	});

	it("tells subscribers about each change", () => {
		const { player } = setup();
		let calls = 0;
		const stop = player.subscribe(() => calls++);
		player.play({ taskId: "t", messageId: "m", markdown: "One." });
		player.stop();
		stop();
		player.play({ taskId: "t", messageId: "m", markdown: "One." });
		expect(calls).toBe(2);
	});
});
