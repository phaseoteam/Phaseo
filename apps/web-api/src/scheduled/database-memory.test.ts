import { afterEach, expect, it, vi } from "vitest";
import { memorySample, sampleDatabaseMemory } from "./database-memory";

const env = {
	ENV: "production" as const, SUPABASE_URL: "https://abcdefghijklmnopqrst.supabase.co",
	SUPABASE_SERVICE_ROLE_KEY: "fake-service-key", PLATFORM_TELEMETRY_ENABLED: "true",
	GRAFANA_OTLP_ENDPOINT: "https://otlp-gateway-prod-eu.grafana.net/otlp",
	GRAFANA_OTLP_AUTHORIZATION: "Basic dGVzdA==",
};

afterEach(() => vi.unstubAllGlobals());

it("accepts only finite allowlisted values, including zero and scientific notation", () => {
	expect(memorySample('node_memory_MemAvailable_bytes{instance="private"} 4e+08\nnode_vmstat_oom_kill 0\nnode_time_seconds 1\nnode_boot_time_seconds NaN')).toEqual({
		ram_available_bytes: 400000000, oom_kills: 0,
	});
});

it("records metrics without forwarding the scrape body, labels, or Supabase credentials", async () => {
	const mock = vi.fn().mockResolvedValueOnce(new Response('node_memory_MemAvailable_bytes 12\nsecret_label 234')).mockResolvedValueOnce(new Response("{}"));
	vi.stubGlobal("fetch", mock);
	await sampleDatabaseMemory(env);
	expect(mock).toHaveBeenCalledTimes(2);
	expect(mock.mock.calls[0][1].redirect).toBe("error");
	const log = JSON.stringify(mock.mock.calls[1]);
	expect(log).toContain("database.memory");
	expect(log).toContain("ram_available_bytes");
	expect(log).not.toContain("secret_label");
	expect(log).not.toContain(mock.mock.calls[0][1].headers.Authorization);
});

it("skips untrusted origins and disabled exports", async () => {
	const mock = vi.fn();
	vi.stubGlobal("fetch", mock);
	await sampleDatabaseMemory({ ...env, SUPABASE_URL: env.SUPABASE_URL + ".example.com" });
	await sampleDatabaseMemory({ ...env, PLATFORM_TELEMETRY_ENABLED: "false" });
	expect(mock).not.toHaveBeenCalled();
});
