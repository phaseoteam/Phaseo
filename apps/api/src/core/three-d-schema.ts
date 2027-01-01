import * as z from "zod";
import { validateWebhookEndpointUrl } from "./webhook-endpoints";

const maxBytes = 4 * 1024 * 1024;
const image = z.string().refine(value => {
	if (value.startsWith("data:")) {
		const comma = value.indexOf(",");
		if (!/^data:image\/(png|jpeg);base64$/.test(value.slice(0, comma))) return false;
		const data = value.slice(comma + 1);
		if (!data.length || data.length > Math.ceil(maxBytes / 3) * 4 || data.length % 4) return false;
		if (!/^[A-Za-z0-9+/]+={0,2}$/.test(data)) return false;
		return data.length * 3 / 4 - (data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0) <= maxBytes;
	}
	return value.length <= 8192 && validateWebhookEndpointUrl(value).ok &&
		!new URL(value).username && !new URL(value).password;
}, "Use a public HTTPS URL or a PNG/JPEG data URL up to 4 MiB.");

export const ThreeDGenerationSchema = z.object({
	model: z.string().trim().min(1),
	prompt: z.string().trim().min(1).max(1024).optional(),
	image_url: image.optional(),
	images: z.array(z.object({
		role: z.enum(["back_view", "left_view", "right_view"]),
		url: image,
	}).strict()).min(1).max(3).optional(),
	face_count: z.number().int().min(3000).max(1500000).optional(),
	enable_pbr: z.boolean().optional(),
	output_format: z.literal("glb").optional(),
}).strict().superRefine((body, ctx) => {
	if (Boolean(body.prompt) === Boolean(body.image_url)) {
		ctx.addIssue({ code: "custom", path: ["prompt"], message: "Supply exactly one of prompt or image_url." });
	}
	if (body.images && (!body.image_url || new Set(body.images.map(view => view.role)).size !== body.images.length)) {
		ctx.addIssue({ code: "custom", path: ["images"], message: "Additional views require image_url and distinct roles." });
	}
});

export type ThreeDRequest = z.infer<typeof ThreeDGenerationSchema>;
export type ThreeDJob = {
	usage?: never;
	id: string;
	model: string;
	status: "queued" | "in_progress" | "completed" | "failed" | "expired";
	expires_at?: string;
	error?: string;
};
