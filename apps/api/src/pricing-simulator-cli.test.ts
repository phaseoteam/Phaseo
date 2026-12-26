import { describe, expect, it } from "vitest";
import { parseArgv } from "../scripts/pricing-simulator-cli";

describe("pricing simulator run counts", () => {
    it.each(["Infinity", "1e309", "9007199254740992", "1.5", "0", "-1", "abc"])(
        "rejects --runs %s before simulation",
        (value) => {
            expect(() => parseArgv(["--runs", value])).toThrow(/--runs/);
        },
    );

    it("rejects a missing count instead of consuming the default", () => {
        expect(() => parseArgv(["-r"])).toThrow(/--runs/);
    });

    it("keeps the run count independent of the unlimited model selection", () => {
        expect(parseArgv(["--all"])).toMatchObject({ limit: Infinity, runs: 1 });
        expect(parseArgv(["--all", "-r", "3"])).toMatchObject({ limit: Infinity, runs: 3 });
        expect(parseArgv(["--runs", "12"]).runs).toBe(12);
    });
});
