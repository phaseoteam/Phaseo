import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Account, AccountStatus, UsageWindow } from "../shared/workspace";
import { antigravityAppDirectory, antigravityEnvironment, antigravityVersionAtLeast, resolveAntigravityCommand } from "./antigravityLaunch";

const minimumUsageVersion = [1, 5, 22] as const;
const record = (value: unknown) => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
const name = (value: unknown) => typeof value === "string" ? value.trim() : "";
type Quota = NonNullable<AccountStatus["usage"]>[number];

function usageGroups(json: string): unknown[] | undefined {
	try {
		const reply = record(JSON.parse(json));
		const command = record(reply?.command);
		const groups = record(command?.data)?.groups;
		if (reply?.status === "SUCCESS" && command?.name === "usage" && Array.isArray(groups)) return groups;
	} catch { /* CLI diagnostics may precede the JSON. */ }
}

/** agy reports remaining fractions and ISO reset timestamps. The desktop meters use percent used and epoch seconds. */
export function parseAntigravityLimits(stdout: string): Quota[] {
	const groups = usageGroups(stdout) ?? stdout.split(/\r?\n/).map(usageGroups).find(Boolean);
	const quotas: Quota[] = [];
	const seen = new Set<string>();
	for (const group of groups ?? []) {
		const value = record(group);
		const groupName = name(value?.name);
		if (!groupName || !Array.isArray(value?.buckets)) continue;
		const windows: { id: string; label: string; window: UsageWindow }[] = [];
		for (const bucket of value.buckets) {
			const item = record(bucket), id = name(item?.id), remaining = item?.remaining_fraction;
			if (!id || seen.has(id) || item?.disabled === true || typeof remaining !== "number" || !Number.isFinite(remaining) || remaining < 0 || remaining > 1) continue;
			seen.add(id);
			const reset = typeof item?.reset_time === "string" ? Date.parse(item.reset_time) : NaN;
			const duration = item?.window === "5h" ? 300 : item?.window === "weekly" ? 10080 : null;
			windows.push({ id, label: name(item?.name), window: { usedPercent: (1 - remaining) * 100, windowDurationMins: duration, resetsAt: Number.isFinite(reset) && reset > 0 ? Math.floor(reset / 1000) : null } });
		}
		const short = windows.find(bucket => bucket.window.windowDurationMins === 300);
		const weekly = windows.find(bucket => bucket.window.windowDurationMins === 10080);
		if (short && weekly) quotas.push({ id: short.id, name: groupName, primary: short.window, secondary: weekly.window, spendControlReached: null });
		for (const bucket of windows) {
			if (short && weekly && (bucket === short || bucket === weekly)) continue;
			const label = bucket.window.windowDurationMins === null && bucket.label ? `${groupName} · ${bucket.label}` : groupName;
			quotas.push({ id: bucket.id, name: label, primary: bucket.window, secondary: null, spendControlReached: null });
		}
	}
	return quotas;
}

/**
 * The usage subcommand uses the CLI's default data path under the process home. Point that path at the selected ACP
 * profile for this child process. agy manages the sign-in and any token refresh itself.
 */
export async function readAntigravityLimits(account: Account, version: string | undefined, signal: AbortSignal, deadline?: AbortSignal): Promise<Pick<AccountStatus, "usage" | "usageError">> {
	if (signal.aborted) throw new Error("Account status check cancelled.");
	if (version && !antigravityVersionAtLeast(version, minimumUsageVersion)) {
		return { usageError: `Update agy to ${minimumUsageVersion.join(".")} or later to see Antigravity limits.` };
	}

	const quotaSignal = deadline ? AbortSignal.any([signal, deadline]) : signal;
	let home: string | undefined;
	try {
		quotaSignal.throwIfAborted();
		const environment = antigravityEnvironment(account);
		const command = await resolveAntigravityCommand();
		quotaSignal.throwIfAborted();
		home = await mkdtemp(path.join(tmpdir(), "phaseo-antigravity-usage-"));
		const gemini = path.join(home, ".gemini");
		await mkdir(gemini);
		await symlink(path.join(account.configDirectory!, antigravityAppDirectory), path.join(gemini, "antigravity-cli"), process.platform === "win32" ? "junction" : "dir");
		const stdout = await new Promise<string>((resolve, reject) => {
			const child = execFile(command.executable, [...command.prefix, "usage", "--json"], {
				cwd: home, windowsHide: true, shell: false, signal: quotaSignal, timeout: 20_000, maxBuffer: 512 * 1024, encoding: "utf8",
				env: { ...process.env, ...environment, GEMINI_HOME: gemini, HOME: home, USERPROFILE: home },
			}, (error, output) => error ? reject(error) : resolve(output));
			child.stdin?.end();
		});
		const usage = parseAntigravityLimits(stdout);
		return usage.length ? { usage } : { usageError: "Antigravity didn't report any quota windows." };
	} catch {
		if (signal.aborted) throw new Error("Account status check cancelled.");
		if (deadline?.aborted) return { usageError: "Timed out reading Antigravity limits." };
		return { usageError: "Couldn't read Antigravity limits. Check the CLI and try again." };
	} finally {
		if (home) await rm(home, { recursive: true, force: true }).catch(() => {});
	}
}
