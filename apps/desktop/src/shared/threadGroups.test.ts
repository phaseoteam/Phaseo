import { describe, expect, it } from "vitest";
import { compareMigration, groupPlace, pinOnJoin, groupDestinations, groupName, groupRows, groupTraits, groupsIn, sortUnits, toggleCollapsed, validateGroup, type GroupMember, type TaskGroup } from "./threadGroups";

const member = (id: string, createdAt: string, patch: Partial<GroupMember> = {}): GroupMember => ({ id, createdAt, model: "m", harness: "codex", ...patch });
const g = (id: string, name = id): TaskGroup => ({ id, name });

describe("group names and stored groups", () => {
	it("trims names and refuses empty, long or control-character names", () => {
		expect(groupName("  Billing  ")).toBe("Billing");
		for (const bad of ["", "   ", "x".repeat(81), "a\nb", 3, undefined]) expect(() => groupName(bad)).toThrow();
		expect(validateGroup({ id: "a-1", name: "A", kind: "compare", since: "2026-12-01T00:00:00Z", extra: true })).toEqual({ id: "a-1", name: "A", kind: "compare", since: "2026-12-01T00:00:00Z" });
		expect(() => validateGroup({ id: "a b", name: "A" })).toThrow();
		expect(() => validateGroup({ id: "a", name: "A", since: "never" })).toThrow();
	});
});

describe("deriving groups", () => {
	it("lists each group's chats first created first, leaving out agents", () => {
		const tasks = [member("b", "2026-12-02", { group: g("x") }), member("a", "2026-12-01", { group: g("x") }), member("c", "2026-12-03"), member("agent", "2026-12-04", { group: g("x"), delegation: { parentTaskId: "a" } })];
		expect(groupsIn(tasks).map(entry => [entry.group.id, entry.members.map(task => task.id)])).toEqual([["x", ["a", "b"]]]);
	});

	it("puts each group's heading at its first chat's place, with its chats under it", () => {
		const list = [member("solo1", "1"), member("x-new", "5", { group: g("x") }), member("solo2", "2"), member("x-old", "3", { group: g("x") }), member("y", "4", { group: g("y") })];
		const rows = groupRows(list, task => task.group);
		expect(rows.map(row => row.kind === "task" ? row.task.id : `${row.group.id}:${row.members.map(task => task.id).join(",")}`)).toEqual(["solo1", "x:x-old,x-new", "solo2", "y:y"]);
	});

	it("sorts groups as one unit at the place their stand row takes", () => {
		const list = [member("new", "2026-12-09"), member("old", "2026-12-01"), member("g2", "2026-12-08", { group: { id: "g", name: "G", since: "2026-12-05" } }), member("g1", "2026-12-02", { group: { id: "g", name: "G", since: "2026-12-05" } })];
		const newest = (a: GroupMember, b: GroupMember) => b.createdAt.localeCompare(a.createdAt);
		const sorted = sortUnits(list, newest, task => task.group, (group, members) => ({ ...members[0], createdAt: group.since! }));
		expect(sorted.map(task => task.id)).toEqual(["new", "g1", "g2", "old"]);
		// The group stays put when its first chat leaves: its place is the group's own.
		const left = sortUnits(list.filter(task => task.id !== "g1"), newest, task => task.group, (group, members) => ({ ...members[0], createdAt: group.since! }));
		expect(left.map(task => task.id)).toEqual(["new", "g2", "old"]);
	});

	it("shows only the details that differ between a group's chats", () => {
		const same = [member("a", "1", { projectId: "p" }), member("b", "2", { projectId: "p" })];
		expect(groupTraits(same)).toEqual({ project: false, branch: false, model: false, pullRequests: false });
		const mixed = [member("a", "1", { projectId: "p", pullRequests: [{ repository: "o/r", number: 1 }] }), member("b", "2", { projectId: "q", model: "other" })];
		expect(groupTraits(mixed, task => task.id === "a" ? "feature" : undefined)).toEqual({ project: true, branch: true, model: true, pullRequests: true });
		expect(groupDestinations([member("a", "1", { projectId: "p" }), member("b", "2", { projectId: "q" }), member("c", "3", { projectId: "p" })])).toEqual(["p", "q"]);
	});

	it("caps the collapsed list, newest last", () => {
		let collapsed: string[] = [];
		for (let index = 0; index < 205; index++) collapsed = toggleCollapsed(collapsed, `g${index}`);
		expect(collapsed).toHaveLength(200); expect(collapsed[0]).toBe("g5");
		expect(toggleCollapsed(["a", "b"], "a")).toEqual(["b"]);
	});
});

describe("moving comparisons into chat groups", () => {
	it("moves each comparison's remaining, ungrouped chats once", () => {
		const stored = [
			{ id: "cmp-1", title: "Compare pricing", taskIds: ["a", "b", "gone"], createdAt: "2026-12-01" },
			{ id: "cmp-2", title: "", taskIds: ["c"], createdAt: "2026-12-02" },
			{ id: "cmp-3", title: "All gone", taskIds: ["gone"], createdAt: "2026-12-03" },
			{ id: "bad id", title: "Bad", taskIds: ["d"], createdAt: "2026-12-04" },
			"junk",
		];
		const tasks = [{ id: "a" }, { id: "b", group: g("other") }, { id: "c" }, { id: "d" }];
		expect(compareMigration(stored, tasks)).toEqual([
			{ ids: ["a"], group: { id: "cmp-1", name: "Compare pricing", kind: "compare" } },
			{ ids: ["c"], group: { id: "cmp-2", name: "Model comparison", kind: "compare" } },
		]);
		// Run again after it worked: nothing is left to move.
		expect(compareMigration(stored, [{ id: "a", group: g("cmp-1") }, { id: "b", group: g("other") }, { id: "c", group: g("cmp-2") }])).toEqual([]);
		expect(compareMigration("not a list", tasks)).toEqual([]);
	});
});

describe("a group's place in Chat mode", () => {
	it("is the group's own since, not its members' latest activity, so a chat running doesn't move it", () => {
		const members = [member("a", "2026-12-01T00:00:00Z"), member("b", "2026-12-03T00:00:00Z")];
		expect(groupPlace({ id: "x", name: "X", since: "2026-12-02T00:00:00Z" }, members)).toBe("2026-12-02T00:00:00Z");
	});
	it("falls back to its earliest chat's createdAt", () => {
		expect(groupPlace(g("x"), [member("b", "2026-12-03T00:00:00Z"), member("a", "2026-12-01T00:00:00Z")])).toBe("2026-12-01T00:00:00Z");
	});
});

describe("a chat dropped on a group's heading", () => {
	const pinnedMember = (id: string, pinned: boolean) => ({ ...member(id, "2026-12-01", { group: g("x") }), pinned });
	it("is unpinned when no other chat in the group is pinned, so the group doesn't jump to Pinned", () => {
		expect(pinOnJoin({ id: "m", pinned: true }, [pinnedMember("a", false), pinnedMember("b", false)])).toBe(false);
	});
	it("keeps its pin as it is when the group is pinned (the group's pin brings it along) or it isn't pinned", () => {
		expect(pinOnJoin({ id: "m", pinned: true }, [pinnedMember("a", true)])).toBeUndefined();
		expect(pinOnJoin({ id: "m", pinned: false }, [pinnedMember("a", false)])).toBeUndefined();
		expect(pinOnJoin({ id: "m", pinned: false }, [pinnedMember("a", true)])).toBeUndefined();
		// Its own pin doesn't count as the group's.
		expect(pinOnJoin({ id: "m", pinned: true }, [{ ...pinnedMember("m", true) }, pinnedMember("a", false)])).toBe(false);
	});
});
