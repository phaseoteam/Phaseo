/**
 * A JavaScript literal that is safe inside an inline <script>: JSON with the
 * characters that could end the element or a line escaped.
 */
export function scriptLiteral(value: unknown): string {
	return (JSON.stringify(value) ?? "null")
		.replace(/</g, "\\u003c")
		.replace(/>/g, "\\u003e")
		.replace(/&/g, "\\u0026")
		.replace(/\u2028/g, "\\u2028")
		.replace(/\u2029/g, "\\u2029");
}

/** The router's server-render hooks used to add scripts to the HTML stream (internal to TanStack Router). */
export type StreamingRouter = {
	serverSsr?: { hydrationScripts?: { pushSource?: (source: string) => boolean } };
};

/** Adds a script to the HTML stream of a server render; false when there is no stream. */
export function pushStreamScript(router: unknown, source: string): boolean {
	return (router as StreamingRouter | undefined)?.serverSsr?.hydrationScripts?.pushSource?.(source) ?? false;
}
