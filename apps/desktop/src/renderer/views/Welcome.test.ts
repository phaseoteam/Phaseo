import { describe, expect, it } from "vitest";
import { agentStateText, installText } from "./Welcome";

describe("Welcome page wording", () => {
	it("says whether each agent is installed and signed in, and which Antigravity copy runs", () => {
		expect(agentStateText(undefined)).toBe("Checking…");
		expect(agentStateText({ harness: "codex", installed: false, signedIn: false })).toBe("Not installed");
		expect(agentStateText({ harness: "codex", installed: false, checkFailed: true, signedIn: false })).toBe("Installed, couldn't check its version");
		expect(agentStateText({ harness: "claude", installed: true, version: "2.1.0", signedIn: false })).toBe("Installed 2.1.0, not signed in");
		expect(agentStateText({ harness: "antigravity", installed: true, version: "1.5.30", source: "managed", signedIn: true })).toBe("Signed in, version 1.5.30, Phaseo's copy");
		expect(agentStateText({ harness: "claude", installed: true, signedIn: true })).toBe("Signed in, version unknown");
	});
	it("describes a running install's step, with download progress", () => {
		expect(installText(undefined, "codex")).toBe("Starting…");
		expect(installText({ harness: "codex", phase: "installing" }, "codex")).toBe("Running the Codex installer…");
		expect(installText({ harness: "antigravity", phase: "downloading", downloadedBytes: 5 * 1_048_576, totalBytes: 80 * 1_048_576 }, "antigravity")).toBe("Downloading 5.0 MB of 80.0 MB…");
		expect(installText({ harness: "antigravity", phase: "verifying" }, "antigravity")).toBe("Checking the installation…");
		expect(installText({ harness: "claude", phase: "installing" }, "codex")).toBe("Starting…");
	});
});
