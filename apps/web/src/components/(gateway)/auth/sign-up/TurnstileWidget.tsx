import { forwardRef, useEffect, useImperativeHandle, useRef } from "react";

// Cloudflare Turnstile, rendered explicitly so it survives client navigation and dialog remounts.
// "interaction-only": most people never see it; it shows a checkbox only when Cloudflare wants one.
// The token lands in a hidden `cf-turnstile-response` field inside the enclosing form.

const SCRIPT_SRC = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";

type TurnstileApi = {
	render: (container: HTMLElement, options: Record<string, unknown>) => string;
	reset: (widgetId: string) => void;
	remove: (widgetId: string) => void;
};

declare global {
	interface Window {
		turnstile?: TurnstileApi;
	}
}

let scriptPromise: Promise<TurnstileApi> | null = null;

function loadTurnstile(): Promise<TurnstileApi> {
	if (window.turnstile) return Promise.resolve(window.turnstile);
	scriptPromise ??= new Promise<TurnstileApi>((resolve, reject) => {
		const script = document.createElement("script");
		script.src = SCRIPT_SRC;
		script.async = true;
		script.defer = true;
		script.onload = () => (window.turnstile ? resolve(window.turnstile) : reject(new Error("turnstile_unavailable")));
		script.onerror = () => {
			scriptPromise = null;
			reject(new Error("turnstile_script_failed"));
		};
		document.head.appendChild(script);
	});
	return scriptPromise;
}

export const TURNSTILE_SITE_KEY = process.env.PUBLIC_TURNSTILE_SITE_KEY ?? "";

export type TurnstileWidgetHandle = { reset: () => void };

type TurnstileWidgetProps = {
	siteKey: string;
	/** A fresh token, or null when it expired, errored or was reset. */
	onToken: (token: string | null) => void;
	/** The script couldn't load (blocked or offline) or the challenge errored. */
	onError?: () => void;
	language?: string;
	action?: string;
};

export const TurnstileWidget = forwardRef<TurnstileWidgetHandle, TurnstileWidgetProps>(function TurnstileWidget(
	{ siteKey, onToken, onError, language, action = "signup" },
	ref,
) {
	const containerRef = useRef<HTMLDivElement>(null);
	const widgetIdRef = useRef<string | null>(null);
	const onTokenRef = useRef(onToken);
	onTokenRef.current = onToken;
	const onErrorRef = useRef(onError);
	onErrorRef.current = onError;

	useImperativeHandle(ref, () => ({
		reset() {
			onTokenRef.current(null);
			if (widgetIdRef.current && window.turnstile) window.turnstile.reset(widgetIdRef.current);
		},
	}), []);

	useEffect(() => {
		let cancelled = false;
		const fail = () => {
			if (cancelled) return;
			onTokenRef.current(null);
			onErrorRef.current?.();
		};
		loadTurnstile()
			.then((api) => {
				if (cancelled || !containerRef.current) return;
				widgetIdRef.current = api.render(containerRef.current, {
					sitekey: siteKey,
					action,
					appearance: "interaction-only",
					size: "flexible",
					theme: "auto",
					...(language ? { language } : {}),
					callback: (token: string) => onTokenRef.current(token),
					"expired-callback": () => onTokenRef.current(null),
					"error-callback": fail,
				});
			})
			.catch(fail);
		return () => {
			cancelled = true;
			if (widgetIdRef.current && window.turnstile) window.turnstile.remove(widgetIdRef.current);
			widgetIdRef.current = null;
		};
	}, [siteKey, action, language]);

	return <div ref={containerRef} className="empty:hidden" />;
});
