// The whole site renders with the locale's catalogue. The server reads all of it
// from the bundle; a browser gets only the chunks it reads (./messageStore):
// the ones the server rendered arrive in the HTML, and any others are fetched,
// so a page never waits for parts of the catalogue that it does not show.
import { createServerOnlyFn } from "@tanstack/react-start";
import { use, type ReactNode } from "react";
import type { AbstractIntlMessages } from "use-intl";
import { AppIntlProvider } from "@/i18n/react";
import type { PublicLocale } from "@/i18n/locales";
import { getClientMessages, registerServerMessages } from "@/i18n/messageStore";
import { getCurrentRequest } from "@/lib/start/request-context";

const loadServerMessages = createServerOnlyFn(async (locale: PublicLocale): Promise<AbstractIntlMessages> => {
	const { getPublicMessages } = await import("@/i18n/messages");
	const messages = (await getPublicMessages(locale)) as unknown as AbstractIntlMessages;
	registerServerMessages(messages);
	return messages;
});

// Each request gets its own promise (Workers must not await another request's
// I/O); the catalogue itself is cached settled by getPublicMessages.
const perRequest = new WeakMap<object, Map<string, Promise<AbstractIntlMessages>>>();

function getServerMessages(locale: PublicLocale): Promise<AbstractIntlMessages> {
	const request = getCurrentRequest() ?? perRequest;
	let cache = perRequest.get(request);
	if (!cache) perRequest.set(request, (cache = new Map()));
	let promise = cache.get(locale);
	if (!promise) {
		promise = loadServerMessages(locale);
		cache.set(locale, promise);
		const owner = cache;
		promise.catch(() => owner.delete(locale));
	}
	return promise;
}

export function RootIntlProvider({ locale, children }: { locale: PublicLocale; children: ReactNode }) {
	// The same component tree on both sides, so hydration (and useId) lines up.
	const messages = typeof window === "undefined" ? use(getServerMessages(locale)) : (getClientMessages(locale) as AbstractIntlMessages);
	return (
		<AppIntlProvider locale={locale} messages={messages} timeZone="UTC">
			{children}
		</AppIntlProvider>
	);
}
