// The optional locale prefix ("as-needed"). `/models` is the default locale
// (en-GB); `/fr-FR/models` is French. Unknown first segments fall
// through to the child routes, which 404 if nothing matches.
import { createFileRoute, notFound, Outlet } from "@tanstack/react-router";
import { defaultLocale, getLocaleDefinition, isPublicLocale, type FontProfile } from "@/i18n/locales";
import arabicFontsCss from "@/components/layout/script-fonts/arabic.css?url";
import devanagariFontsCss from "@/components/layout/script-fonts/devanagari.css?url";
import japaneseFontsCss from "@/components/layout/script-fonts/japanese.css?url";
import hanSimplifiedFontsCss from "@/components/layout/script-fonts/han-simplified.css?url";
import { buildLocalizedRootMetadata } from "@/lib/rootMetadata";
import { metadataToHead, withoutOverriddenOgImage } from "@/lib/start/metadataToHead";
import { createServerFn } from "@tanstack/react-start";
import { toSerializableMetadata } from "@/lib/start/metadata";

const getRootMetadata = createServerFn({ method: "GET" })
	.validator((locale: string) => locale)
	.handler(async ({ data: locale }) => toSerializableMetadata(await buildLocalizedRootMetadata(isPublicLocale(locale) ? locale : defaultLocale)));

// Each non-Latin locale links its own font stylesheet (see fonts.css).
const scriptFontsCss: Record<Exclude<FontProfile, "latin">, string> = {
	arabic: arabicFontsCss,
	devanagari: devanagariFontsCss,
	japanese: japaneseFontsCss,
	"han-simplified": hanSimplifiedFontsCss,
};

export const Route = createFileRoute("/{-$locale}")({
	beforeLoad: ({ params }) => {
		// An explicit default-locale prefix is canonicalised by the request
		// middleware; anything else that is not a public locale is not ours.
		if (params.locale !== undefined && !isPublicLocale(params.locale)) throw notFound();
	},
	loader: async ({ params }) => ({ metadata: await getRootMetadata({ data: params.locale ?? defaultLocale }) }),
	staleTime: Infinity,
	head: ({ loaderData, matches, match, params }) => {
		const head = withoutOverriddenOgImage(metadataToHead(loaderData?.metadata), matches, match.id);
		const locale = params.locale !== undefined && isPublicLocale(params.locale) ? params.locale : defaultLocale;
		const font = getLocaleDefinition(locale).font;
		return font === "latin" ? head : { ...head, links: [...(head.links ?? []), { rel: "stylesheet", href: scriptFontsCss[font] }] };
	},
	component: Outlet,
});
