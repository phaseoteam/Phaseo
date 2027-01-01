import { afterEach, describe, expect, it, vi } from "vitest";
import { currentUndo, deleteWithUndo, dismissUndo, offerUndo, runUndo, undoLabel } from "./threadUndo";

afterEach(() => { dismissUndo(); vi.useRealTimers(); });

describe("thread undo", () => {
	it("deletes only once the notice goes without Undo", async () => {
		vi.useFakeTimers();
		const remove = vi.fn(async () => {});
		deleteWithUndo("a", remove);
		expect(remove).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(5_000);
		expect(remove).toHaveBeenCalledTimes(1);
	});
	it("keeps the chat when undone, and groups deletions made together", async () => {
		vi.useFakeTimers();
		const remove = vi.fn(async () => {});
		deleteWithUndo("a", remove); deleteWithUndo("b", remove);
		expect(runUndo()).toBe(true);
		await vi.advanceTimersByTimeAsync(5_000);
		expect(remove).not.toHaveBeenCalled();
		deleteWithUndo("c", remove); deleteWithUndo("d", remove);
		dismissUndo();
		await vi.runAllTimersAsync();
		expect(remove).toHaveBeenCalledTimes(2);
	});
	it("lets a different action end a pending deletion", async () => {
		const remove = vi.fn(async () => {});
		deleteWithUndo("a", remove);
		offerUndo("Archived", async () => {});
		await Promise.resolve();
		expect(remove).toHaveBeenCalledTimes(1);
	});
});

describe("batch undo", () => {
	it("offers one notice for a batch, counting every chat, and one Undo reverses them all", async () => {
		const undo = vi.fn(async () => {});
		offerUndo("Settled", undo, undefined, 4);
		expect(undoLabel(currentUndo()!)).toBe("Settled 4 chats");
		expect(runUndo()).toBe(true);
		expect(undo).toHaveBeenCalledTimes(1);
		expect(currentUndo()).toBeUndefined();
	});
	it("adds a batch to a notice of the same kind made just before", async () => {
		const seen: number[] = [];
		offerUndo("Snoozed", async () => { seen.push(1); });
		offerUndo("Snoozed", async () => { seen.push(2); }, undefined, 3);
		expect(undoLabel(currentUndo()!)).toBe("Snoozed 4 chats");
		runUndo();
		await vi.waitFor(() => expect(seen).toEqual([1, 2]));
	});
});
