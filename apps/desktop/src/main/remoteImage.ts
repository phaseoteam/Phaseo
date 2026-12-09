import { attachmentLimitBytes } from "../shared/attachmentLimits";
import { publicHttpsGet } from "./linkTitle";

/** The image type of a response's content type, or undefined when it is not an image. */
export function remoteImageType(contentType: string | undefined) {
	const type = contentType?.split(";")[0]?.trim().toLowerCase();
	return type && /^image\/[a-z0-9.+-]+$/.test(type) ? type : undefined;
}

/**
 * A web image's bytes as a data URL, for Add to chat in the image viewer (the window's CSP keeps it from fetching most
 * hosts). Public https only, through the same checks as link titles; an image content type; at most the attachment
 * limit; 15 s in all. Undefined when any of that fails.
 */
export async function remoteImage(value: string): Promise<string | undefined> {
	if (value.length > 8192) return;
	try {
		const response = await publicHttpsGet(value, { Accept: "image/*", "User-Agent": "Phaseo-Desktop" });
		if (!response) return;
		const type = remoteImageType(response.headers["content-type"]);
		if (response.statusCode !== 200 || !type || Number(response.headers["content-length"] ?? 0) > attachmentLimitBytes) { response.destroy(); return; }
		return await new Promise<string | undefined>(resolve => {
			const chunks: Buffer[] = []; let bytes = 0;
			const timer = setTimeout(() => { response.destroy(); resolve(undefined); }, 15_000);
			const finish = (result: string | undefined) => { clearTimeout(timer); resolve(result); };
			response.on("data", (chunk: Buffer) => { bytes += chunk.length; if (bytes > attachmentLimitBytes) { response.destroy(); finish(undefined); } else chunks.push(chunk); });
			response.on("end", () => finish(`data:${type};base64,${Buffer.concat(chunks).toString("base64")}`));
			response.on("error", () => finish(undefined)); response.on("close", () => finish(undefined));
		});
	} catch { return; }
}
