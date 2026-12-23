import { z } from "zod";

const base = { model: z.string().min(1).max(500), revision: z.string().min(1).max(64) };
export const experimentSchema = z.discriminatedUnion("action", [
	z.object({ ...base, action: z.literal("start"), pct: z.union([z.literal(1), z.literal(5), z.literal(10), z.literal(25), z.literal(50)]) }).strict(),
	z.object({ ...base, action: z.literal("stop") }).strict(),
	z.object({ ...base, action: z.literal("promote") }).strict(),
]);
export type ExperimentEdit = z.infer<typeof experimentSchema>;
type Stats = { streams: number; cancelled: number; ttft: number | null; sessions: number; assigned: number; completed: number; successes: number; limited: number; speed: number | null; p95: number | null };
export type ExperimentReport = {
	control: string; challenger: string; revision: string; started: number | null; pct: number | null;
	status: "ready" | "running" | "stopped" | "promoted" | "safety" | "expired" | "repriced" | "reconfigured";
	a: Stats; b: Stats; interval?: { low: number; high: number } | null; canPromote: boolean;
};
