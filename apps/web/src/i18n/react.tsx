// Client i18n APIs: use-intl hooks plus AppIntlProvider. useTranslations and
// useMessageChunk make sure the message chunks they read are present (see
// ./messageStore); everything else is use-intl's.
import {
	IntlProvider,
	useLocale as useIntlLocale,
	useMessages as useIntlMessages,
	useTranslations as useIntlTranslations,
	type AbstractIntlMessages,
	type Locale,
} from "use-intl";
import { useRouter } from "@tanstack/react-router";
import { useMemo, type ComponentProps, type ReactNode } from "react";
import { defaultLocale, isPublicLocale } from "@/i18n/locales";
import { chunkOf, pickChunk } from "@/i18n/messageChunks";
import { chunkContextFor, chunkForKey, type ChunkContext } from "@/i18n/messageStore";

export {
	createTranslator,
	createFormatter,
	hasLocale,
	useFormatter,
	useLocale,
	useMessages,
	useNow,
	useTimeZone,
	IntlError,
	IntlErrorCode,
	type AbstractIntlMessages,
	type Locale,
	type Messages,
	type RichTranslationValues,
	type TranslationValues,
} from "use-intl";

function useOptionalParentLocale(): string | undefined {
	try {
		// eslint-disable-next-line react-hooks/rules-of-hooks -- returns the parent provider's locale when nested.
		return useIntlLocale();
	} catch {
		return undefined;
	}
}

function localeFromLocation(): string {
	if (typeof window === "undefined") return defaultLocale;
	const first = window.location.pathname.split("/")[1] ?? "";
	return isPublicLocale(first) ? first : defaultLocale;
}

type ProviderProps = Omit<ComponentProps<typeof IntlProvider>, "locale" | "messages"> & {
	locale?: string;
	messages?: AbstractIntlMessages | null;
	children?: ReactNode;
};

export function AppIntlProvider({ locale, messages, timeZone, children, ...rest }: ProviderProps) {
	const parentLocale = useOptionalParentLocale();
	return (
		<IntlProvider
			locale={(locale ?? parentLocale ?? localeFromLocation()) as Locale}
			messages={messages ?? undefined}
			timeZone={timeZone ?? "UTC"}
			{...rest}
		>
			{children}
		</IntlProvider>
	);
}

function useOptionalMessages(): unknown {
	try {
		// eslint-disable-next-line react-hooks/rules-of-hooks -- undefined outside a provider with messages.
		return useIntlMessages();
	} catch {
		return undefined;
	}
}

function useChunkContext(): { context: ChunkContext | undefined; messages: unknown } {
	const messages = useOptionalMessages();
	const router = useRouter({ warn: false });
	const context = useMemo(() => chunkContextFor(messages, router), [messages, router]);
	return { context, messages };
}

type AnyTranslator = ((key: string, ...rest: unknown[]) => unknown) & Record<string, unknown>;
const TRANSLATOR_METHODS = ["rich", "markup", "raw", "has"] as const;

/** A translator whose namespace does not pin one chunk: each read names its chunk. */
function chunkAwareTranslator(t: AnyTranslator, namespace: string | undefined, context: ChunkContext): AnyTranslator {
	const need = (key: unknown) => {
		if (typeof key !== "string") return;
		const chunk = chunkForKey(namespace, key);
		if (chunk) context.need(chunk);
	};
	const wrapped = ((key: string, ...rest: unknown[]) => {
		need(key);
		return t(key, ...rest);
	}) as AnyTranslator;
	for (const method of TRANSLATOR_METHODS) {
		const original = t[method] as (key: string, ...rest: unknown[]) => unknown;
		wrapped[method] = (key: string, ...rest: unknown[]) => {
			need(key);
			return original(key, ...rest);
		};
	}
	return wrapped;
}

/** use-intl's useTranslations, loading the chunks it reads first. */
export const useTranslations = ((namespace?: string) => {
	const { context } = useChunkContext();
	const chunk = namespace === undefined ? null : chunkOf(namespace);
	if (context && chunk) context.need(chunk);
	const t = (useIntlTranslations as unknown as (namespace?: string) => AnyTranslator)(namespace);
	return useMemo(() => (context && !chunk ? chunkAwareTranslator(t, namespace, context) : t), [t, namespace, context, chunk]);
}) as unknown as typeof useIntlTranslations;

/** One whole chunk's messages (e.g. "CookieConsent"), loaded first if needed. */
export function useMessageChunk<T>(chunk: string): T | undefined {
	const { context, messages } = useChunkContext();
	if (context) context.need(chunk);
	return (messages && typeof messages === "object" ? pickChunk(messages as Record<string, unknown>, chunk) : undefined) as T | undefined;
}
