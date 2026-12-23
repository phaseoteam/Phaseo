import { z } from "zod";

const rate = z.number().finite().min(0).max(1e9);
const rates = z.object({ input: rate, output: rate, cache: rate.nullable() }).strict();
export const publishSchema = z.object({
	model: z.string().min(1).max(500), tier: z.string().min(1).max(64),
	version: z.string().datetime({ offset: true }), before: rates, after: rates,
}).strict();
export type PriceEdit = z.infer<typeof publishSchema>;

const instant = z.number().int().positive().safe();
export const scheduleSchema = z.union([
	z.object({ restore: z.string().uuid() }).strict(),
	z.object({ cancel: z.string().uuid() }).strict(),
	publishSchema.extend({ at: instant, until: instant.optional() }).strict(),
]);
export type Change = z.infer<typeof scheduleSchema>;
export type ScheduledPrice = Extract<Change, { at: number }>;
export type Scheduled = ScheduledPrice & {
	id: string;
	status: "scheduled" | "restoring" | "applied" | "pending" | "cancelled" | "failed" | "restoreFailed";
};
