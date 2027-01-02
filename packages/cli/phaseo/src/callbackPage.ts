import { readFileSync } from "node:fs";
import { wordmarkPaths } from "./generated/wordmark.js";

const states = {
	success: {
		title: "Sign-in approved",
		description: "You can close this tab and return to your terminal.",
		icon: '<path d="m5 12 4 4L19 6"/>',
	},
	cancelled: {
		title: "Sign-in cancelled",
		description: "You can close this tab. To try again, run <code>phaseo login</code> in your terminal.",
		icon: '<path d="m6 6 12 12M18 6 6 18"/>',
	},
	error: {
		title: "Couldn&rsquo;t sign in",
		description: "Check your terminal for details, then run <code>phaseo login</code> to try again.",
		icon: '<path d="M12 7v6m0 4h.01"/><circle cx="12" cy="12" r="10"/>',
	},
	pending: {
		title: "Waiting for approval",
		description: "Review the permissions in Phaseo to finish signing in to the CLI.",
		icon: '<circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>',
	},
};

export function renderCallbackPage(state: keyof typeof states): string {
	const { title, description, icon } = states[state];
	// The loopback page must work offline and never send the callback URL to another origin.
	const font = readFileSync(new URL(import.meta.resolve("@fontsource-variable/montserrat/files/montserrat-latin-wght-normal.woff2"))).toString("base64");
	return `<!doctype html>
<html lang="en">
<head>
	<meta charset="utf-8">
	<meta name="viewport" content="width=device-width,initial-scale=1">
	<meta name="color-scheme" content="light dark">
	<title>${title} &middot; Phaseo CLI</title>
	<style>
		@font-face {
			font-family: Montserrat;
			font-weight: 100 900;
			src: url(data:font/woff2;base64,${font}) format("woff2");
		}
		:root {
			--background: #fff;
			--foreground: #0a0a0a;
			--muted: #696969;
			--success: #047857;
			--error: #be123c;
		}
		@media (prefers-color-scheme: dark) {
			:root {
				--background: #0a0a0a;
				--foreground: #fafafa;
				--muted: #a1a1a1;
				--success: #6ee7b7;
				--error: #fda4af;
			}
		}
		* { box-sizing: border-box }
		body {
			margin: 0;
			min-height: 100vh;
			min-height: 100svh;
			display: grid;
			place-items: center;
			padding: 2rem 1.25rem;
			background: var(--background);
			color: var(--foreground);
			font-family: Montserrat, system-ui, sans-serif;
			text-align: center;
		}
		main { width: min(100%, 24rem) }
		.wordmark { display: block; width: 8rem; margin: 0 auto 2rem; fill: currentColor }
		.status {
			display: inline-grid;
			place-items: center;
			width: 3rem;
			height: 3rem;
			border-radius: 50%;
			background: color-mix(in srgb, currentColor 10%, transparent);
			color: var(--muted);
		}
		.success { color: var(--success) }
		.error { color: var(--error) }
		h1 { margin: 1rem 0 .5rem; font-size: 1.5rem; line-height: 1.3; font-weight: 600; letter-spacing: -.025em }
		p { margin: 0 auto; max-width: 22rem; font-size: .875rem; line-height: 1.6; color: var(--muted); text-wrap: balance }
		code { white-space: nowrap; color: var(--foreground) }
	</style>
</head>
<body>
	<main>
		<svg class="wordmark" viewBox="0 0 1441 300" role="img" aria-label="Phaseo">
			${wordmarkPaths.map(d => `<path d="${d}"/>`).join("")}
		</svg>
		<div class="status ${state}" aria-hidden="true">
			<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${icon}</svg>
		</div>
		<h1>${title}</h1>
		<p>${description}</p>
	</main>
</body>
</html>`;
}
