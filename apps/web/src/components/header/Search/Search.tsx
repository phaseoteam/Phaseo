import React, { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { usePathname, useRouter } from "@/i18n/navigation";
import { useLocale, useTranslations } from "@/i18n/react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { useTheme } from "@/components/theme/ThemeProvider";
import { useThemeChoice } from "@/components/theme/useThemeChoice";
import { toast } from "sonner";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import {
	InputGroup,
	InputGroupAddon,
	InputGroupInput,
} from "@/components/ui/input-group";
import { Kbd } from "@/components/ui/kbd";
import { KeyboardShortcut } from "@/components/ui/keyboard-shortcut";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Logo } from "@/components/Logo";
import { EpochLogo } from "@/components/EpochLogo";
import { isEpochSearchResult, benchmarkSearchAliases, isExactBenchmarkAlias, PUBLISHER_ROW_PREFIX, withPublisherRows } from "./Search.benchmarks";
import { ArtificialAnalysisLogo } from "@/components/ArtificialAnalysisLogo";
import { PublisherLogo } from "@/components/(data)/benchmark/PublisherLogo";
import { publisherLogo } from "@/lib/benchmarks/publisherLogos";
import { DisplayNumber } from "@/components/display/DisplayValue";
import { cn } from "@/lib/utils";
import {
	ArrowDown,
	ArrowUp,
	ArrowUpRight,
	BookOpen,
	Bolt,
	Building2,
	Compass,
	CornerDownLeft,
	ExternalLink,
	Pin,
	PinOff,
	Search as SearchIcon,
	MessageSquareText,
	Trophy,
} from "lucide-react";
import { DEFAULT_SEARCH_CAPABILITIES, getGlobalNavigationItems, isSearchDestinationEnabled, type SearchCapabilities } from "@/components/header/Search/Search.navigation";
import { loadDocumentationPages } from "./Search.documentation";
import {
	EXTERNAL_RESOURCE_ITEMS,
	getContextItems,
	GLOBAL_ACTION_ITEMS,
	parsePaletteQuery,
} from "./Search.commands";
import {
	addRecentItem,
	clearRecentItems,
	invalidateRecentItemsCache,
	invalidatePinnedItemsCache,
	PINNED_STORAGE_KEY,
	RECENT_STORAGE_KEY,
	readRecentItems,
	readPinnedItems,
	togglePinnedItem,
	writeRecentItems,
	writePinnedItems,
} from "./Search.storage";
import { getTypoMatchScore } from "./Search.matching";
import type { PaletteItem } from "./Search.types";
import { fetchWorkspaceSearchItems } from "./Search.workspaces";
import { SwapTeam } from "@/lib/workspace/actions";
import type {
	CompactSearchData,
	SearchData,
} from "@/lib/fetchers/search/types";
import { WEB_QUERY_POLICIES } from "@/lib/query/policies";
import { clearAccountQueryScope } from "@/lib/query/invalidation";
import {
	ANONYMOUS_ACCOUNT_QUERY_SCOPE,
	publicQueryPaths,
	webQueryKeys,
	type AccountQueryScope,
} from "@/lib/query/queryKeys";
import {
	canRefreshSearchIndex,
	wasAwayLongEnough,
} from "./Search.freshness";
import { compareSearchCategories, searchContextScore } from "@/components/header/Search/Search.ranking";
import { useSearchShortcutLabel } from "./SearchShortcut";
import { getLocalizedDocsHref } from "@/lib/docs";
import { fetchAdminStagedModels } from "@/lib/query/stagedModels";
import { mergeAdminSearchModels } from "./Search.adminModels";
import { writeClipboardText } from "@/lib/clipboard";

interface Props {
	isAdmin?: boolean;
	className?: string;
	initiallyOpen?: boolean;
	capabilities?: SearchCapabilities;
	accountQueryScope?: AccountQueryScope | null;
}

type SearchableItem = PaletteItem;

type SearchRowType =
	| "action"
	| "benchmark"
	| "comparison"
	| "context"
	| "default"
	| "navigation"
	| "resource"
	| "workspace";

type DefaultSearchCategory = {
	key: string;
	heading: string;
	items: SearchableItem[];
	type?: SearchRowType;
	showSubtitle?: boolean;
	clearable?: boolean;
};

type DefaultBrowseRow =
	| {
			type: "heading";
			key: string;
			heading: string;
			clearable?: boolean;
	}
	| {
			type: "item";
			key: string;
			item: SearchableItem;
			showSubtitle?: boolean;
			rowType?: SearchRowType;
	}
	| {
			type: "separator";
			key: string;
	};

type SearchResultCategory = {
	name:
		| "actions"
		| "apiProviders"
		| "benchmarks"
		| "countries"
		| "subscriptionPlans"
		| "context"
		| "documentation"
		| "models"
		| "navigation"
		| "organisations"
		| "resources"
		| "workspaces";
	items: SearchableItem[];
	score: number;
};

type SelectableSearchRow = {
	key: string;
	item: SearchableItem;
	listRowIndex?: number;
};

type IndexedSearchItem<T extends SearchableItem> = {
	item: T;
	idLower: string;
	titleLower: string;
	normalizedId: string;
	normalizedTitle: string;
	searchTokens: string[];
	keywordBlob: string;
};

type SearchIndex = {
	countries: IndexedSearchItem<SearchData["countries"][number]>[];
	subscriptionPlans: IndexedSearchItem<SearchData["subscriptionPlans"][number]>[];
	models: IndexedSearchItem<SearchData["models"][number]>[];
	apiProviders: IndexedSearchItem<SearchData["apiProviders"][number]>[];
	organisations: IndexedSearchItem<SearchData["organisations"][number]>[];
	benchmarks: IndexedSearchItem<SearchData["benchmarks"][number]>[];
};

function normalizeSearchTerm(value: string): string {
	return value
		.toLowerCase()
		.replace(/[\s._-]+/g, " ")
		.replace(/[^a-z0-9 ]/g, "")
		.trim();
	}

function buildSearchKeywords(item: SearchableItem): string[] {
	const keywords = new Set<string>();
	const terms = [
		item.id,
		item.title,
		item.subtitle,
		item.href,
		item.logoId,
		item.flagIso,
		...(item.keywords ?? []),
		...benchmarkSearchAliases(item.href ?? ""),
	];

	for (const term of terms) {
		if (!term) continue;

		keywords.add(term);

		const normalized = normalizeSearchTerm(term);
		if (normalized) keywords.add(normalized);

		const dotted = term.replace(/-/g, ".");
		const dashed = term.replace(/\./g, "-");
		const compact = term.replace(/[\s._-]+/g, "");

		keywords.add(dotted);
		keywords.add(dashed);
		keywords.add(compact);
		keywords.add(normalizeSearchTerm(dotted));
		keywords.add(normalizeSearchTerm(dashed));
		keywords.add(normalizeSearchTerm(compact));
	}

	return Array.from(keywords).filter(Boolean);
}

function createSearchIndex<T extends SearchableItem>(
	items: readonly T[],
): IndexedSearchItem<T>[] {
	return items.map((item) => ({
		item,
		idLower: item.id.toLowerCase(),
		titleLower: item.title.toLowerCase(),
		normalizedId: normalizeSearchTerm(item.id),
		normalizedTitle: normalizeSearchTerm(item.title),
		searchTokens: Array.from(new Set([
			...normalizeSearchTerm(item.title).split(" "),
			...item.id.split(/[\s/.:_-]+/).map(normalizeSearchTerm),
		].filter(Boolean))),
		keywordBlob: buildSearchKeywords(item)
			.map((keyword) => keyword.toLowerCase())
			.join(" "),
	}));
}

function isCompactSearchData(value: unknown): value is CompactSearchData {
	return Boolean(
		value &&
			typeof value === "object" &&
			Array.isArray((value as CompactSearchData).m) &&
			Array.isArray((value as CompactSearchData).o) &&
			Array.isArray((value as CompactSearchData).b) &&
			Array.isArray((value as CompactSearchData).p) &&
			Array.isArray((value as CompactSearchData).s) &&
			Array.isArray((value as CompactSearchData).c),
	);
}

function expandSearchData(value: SearchData | CompactSearchData): SearchData {
	if (!isCompactSearchData(value)) return value;

	return {
		models: value.m.map(([id, title, subtitle, href, logoId, releaseGroupLabel]) => ({
			id,
			title,
			subtitle,
			href,
			logoId,
			releaseGroupLabel,
		})),
		organisations: value.o.map(([id, title, subtitle, href, logoId]) => ({
			id,
			title,
			subtitle,
			href,
			logoId,
		})),
		benchmarks: withPublisherRows(value.b.map(([id, title, subtitle, href, publisher]) => ({
			id,
			title,
			subtitle,
			href,
			publisher: publisher ?? null,
		})), value.bp ?? []),
		apiProviders: value.p.map(([id, title, subtitle, href, logoId]) => ({
			id,
			title,
			subtitle,
			href,
			logoId,
		})),
		subscriptionPlans: value.s.map(([id, title, subtitle, href, logoId]) => ({
			id,
			title,
			subtitle,
			href,
			logoId,
		})),
		countries: value.c.map(([id, title, subtitle, href, flagIso]) => ({
			id,
			title,
			subtitle,
			href,
			flagIso,
		})),
	};
}

async function fetchSearchData(path: string, signal?: AbortSignal): Promise<SearchData> {
	const response = await fetch(path, {
		method: "GET",
		credentials: "omit",
		headers: { Accept: "application/json" },
		signal,
	});
	if (!response.ok) throw new Error("Failed to load search data");
	return expandSearchData(
		(await response.json()) as SearchData | CompactSearchData,
	);
}

let lastSearchRefreshAt = 0;
const EMPTY_WORKSPACE_ITEMS: PaletteItem[] = [];
const EMPTY_DOCUMENTATION_ITEMS: PaletteItem[] = [];

const RESOURCE_SEARCH_INDEX = createSearchIndex(EXTERNAL_RESOURCE_ITEMS);

function getIndexedMatchScore<T extends SearchableItem>(
	indexedItem: IndexedSearchItem<T>,
	term: string,
): number {
	const rawTerm = term.trim().toLowerCase();
	const normalizedTerm = normalizeSearchTerm(rawTerm);
	const hasNormalizedTerm = normalizedTerm.length > 0;
	if (isExactBenchmarkAlias(indexedItem.item.href ?? "", rawTerm)) return 1000;

	if (
		indexedItem.titleLower === rawTerm ||
		(hasNormalizedTerm && indexedItem.normalizedTitle === normalizedTerm)
	) {
		return 1000;
	}
	if (
		indexedItem.idLower === rawTerm ||
		(hasNormalizedTerm && indexedItem.normalizedId === normalizedTerm)
	) {
		return 900;
	}
	if (
		indexedItem.titleLower.startsWith(rawTerm) ||
		(hasNormalizedTerm && indexedItem.normalizedTitle.startsWith(normalizedTerm))
	) {
		return 800;
	}
	if (
		indexedItem.idLower.startsWith(rawTerm) ||
		(hasNormalizedTerm && indexedItem.normalizedId.startsWith(normalizedTerm))
	) {
		return 700;
	}
	if (
		indexedItem.titleLower.includes(rawTerm) ||
		(hasNormalizedTerm && indexedItem.normalizedTitle.includes(normalizedTerm))
	) {
		return 600;
	}
	if (
		indexedItem.idLower.includes(rawTerm) ||
		(hasNormalizedTerm && indexedItem.normalizedId.includes(normalizedTerm))
	) {
		return 500;
	}
	if (
		indexedItem.keywordBlob.includes(rawTerm) ||
		(hasNormalizedTerm && indexedItem.keywordBlob.includes(normalizedTerm))
	) {
		return 400;
	}

	return getTypoMatchScore(indexedItem, normalizedTerm);
}

function filterAndSortIndexed<T extends SearchableItem>(
	items: IndexedSearchItem<T>[],
	term: string,
	limit: number,
	showAllWhenEmpty = false,
	pathname = "/",
): T[] {
	if (!term) {
		return showAllWhenEmpty
			? items.map(({ item }) => item)
				.sort((left, right) => searchContextScore(pathname, right.href) - searchContextScore(pathname, left.href))
				.slice(0, limit)
			: [];
	}

	return items
		.map((indexedItem, sourceIndex) => ({
			item: indexedItem.item,
			score: getIndexedMatchScore(indexedItem, term),
			sourceIndex,
		}))
		.filter(({ score }) => score > 0)
		.sort((left, right) => {
			if (right.score !== left.score) {
				return right.score - left.score;
			}

			return searchContextScore(pathname, right.item.href) - searchContextScore(pathname, left.item.href) || left.sourceIndex - right.sourceIndex;
		})
		.map(({ item }) => item)
		.slice(0, limit);
}

function getFirstResultScore<T extends SearchableItem>(
	indexedItems: IndexedSearchItem<T>[],
	results: T[],
	term: string,
): number {
	const firstResult = results[0];
	if (!firstResult) return 0;

	const indexedItem = indexedItems.find((candidate) => candidate.item.id === firstResult.id);
	return indexedItem ? getIndexedMatchScore(indexedItem, term) : 0;
}

function SearchBrowseRow({
	item,
	showSubtitle = true,
	onSelect,
	active = false,
	rowKey,
	onActive,
	type = "default",
	isPinned = false,
	onTogglePin,
}: {
	item: SearchableItem;
	showSubtitle?: boolean;
	onSelect: (item: SearchableItem) => void;
	active?: boolean;
	rowKey: string;
	onActive: () => void;
	type?: SearchRowType;
	isPinned?: boolean;
	onTogglePin?: (item: SearchableItem) => void;
}) {
	const t = useTranslations("Common.search");
	let displayTitle = item.title;
	let displaySubtitle = item.subtitle;
	if (item.id.startsWith("action-") || item.id.startsWith("resource-")) {
		displayTitle = t(`palette.items.${item.id}.title` as never);
		displaySubtitle = item.subtitle
			? t(`palette.items.${item.id}.subtitle` as never)
			: item.subtitle;
	} else if (item.id.startsWith("nav-")) {
		displayTitle = t(`palette.navigationItems.${item.id}` as never);
		displaySubtitle = null;
	} else if (item.id === "context-internal-cache") {
		displayTitle = t("palette.context.cacheControlCentre" as never);
		displaySubtitle = t("palette.context.purgeCacheScopes" as never);
	} else if (item.id.startsWith("context-model-chat-")) {
		displayTitle = t("palette.context.chatWithModel" as never);
	} else if (item.id.startsWith("context-model-compare-")) {
		displayTitle = t("palette.context.compareThisModel" as never);
	} else if (item.id.startsWith("context-model-copy-")) {
		displayTitle = t("palette.context.copyModelId" as never);
	} else if (item.id.startsWith("context-cache-")) {
		const entity = item.id.split("-")[2] ?? "model";
		displayTitle = t("palette.context.openCacheControlsForEntity" as never, {
			entity: t(`palette.context.entities.${entity}` as never),
		} as never);
	} else {
		const entity = item.id.match(/^context-(provider|organisation|benchmark)-copy-/)?.[1];
		if (entity) {
			displayTitle = t("palette.context.copyEntityId" as never, {
				entity: t(`palette.context.entities.${entity}` as never),
			} as never);
		}
	}
	const displayItem = { ...item, title: displayTitle, subtitle: displaySubtitle };
	return (
		<div
			data-search-row-key={rowKey}
			onMouseEnter={onActive}
			className={cn(
				"group/search-row relative flex h-8 w-full items-center rounded-lg text-sm transition-colors hover:bg-accent hover:text-accent-foreground",
				active && "bg-accent text-accent-foreground",
			)}
		>
			<button
				type="button"
				onClick={() => onSelect(item)}
				onFocus={onActive}
				className="flex min-w-0 flex-1 items-center gap-2 px-2 py-1.5 text-left outline-hidden"
			>
				<SearchBrowseIcon item={displayItem} type={type} />
				<div className="min-w-0 flex flex-1 items-baseline gap-2 overflow-hidden">
					<span className="max-w-full shrink-0 truncate font-medium text-foreground" title={displayTitle}>
						{displayTitle}
					</span>
					{showSubtitle && displaySubtitle ? (
						<span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
							{displaySubtitle}
						</span>
					) : null}
				</div>
				{item.shortcut ? (
					<KeyboardShortcut
						keys={item.shortcut}
						type="sequence"
						label={t("pressShortcut", { first: item.shortcut[0], second: item.shortcut[1] })}
						className="hidden shrink-0 items-center gap-1 sm:flex"
						title={t("pressShortcut", { first: item.shortcut[0], second: item.shortcut[1] })}
					/>
				) : null}
				{onTogglePin ? <span aria-hidden="true" className="size-6 shrink-0" /> : null}
				{item.external ? (
					<ExternalLink className="size-3.5 shrink-0 text-muted-foreground" />
				) : (
					<ArrowUpRight className="size-3.5 shrink-0 text-muted-foreground" />
				)}
			</button>
			{onTogglePin ? (
				<button
					type="button"
					onClick={() => onTogglePin(item)}
				aria-label={isPinned ? t("unpin", { title: displayTitle }) : t("pin", { title: displayTitle })}
					className={cn(
						"absolute right-7 top-1/2 z-10 flex size-6 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground opacity-0 outline-hidden transition hover:bg-background hover:text-foreground focus-visible:opacity-100 group-hover/search-row:opacity-100",
						isPinned && "opacity-100 text-foreground",
					)}
				>
					{isPinned ? <PinOff className="size-3.5" /> : <Pin className="size-3.5" />}
				</button>
			) : null}
		</div>
	);
}

function SearchFooter({
	count,
	label,
}: {
	count: number;
	label: string;
}) {
	const t = useTranslations("Common.search");
	return (
		<div className="-mx-2 -mb-2 mt-1 flex h-8 items-center justify-between rounded-b-[1.35rem] border-t border-border/60 bg-popover px-3 text-[11px] text-muted-foreground">
			<div className="flex min-w-0 items-center gap-2">
				<span className="inline-flex items-center gap-1">
					<Kbd className="size-4 rounded p-0">
						<ArrowUp className="size-3" />
					</Kbd>
					<Kbd className="size-4 rounded p-0">
						<ArrowDown className="size-3" />
					</Kbd>
					<span>{t("move")}</span>
				</span>
				<span className="inline-flex items-center gap-1">
					<Kbd className="size-4 rounded p-0">
						<CornerDownLeft className="size-3" />
					</Kbd>
					<span>{t("select")}</span>
				</span>
			</div>
			<span className="shrink-0 tabular-nums">
				<DisplayNumber value={count} /> {label}
			</span>
		</div>
	);
}

function SearchBrowseIcon({
	item,
	type = "default",
}: {
	item: SearchableItem;
	type?: SearchRowType;
}) {
	const persistedType = item.id.startsWith("nav-")
		? "navigation"
		: item.id.startsWith("action-")
			? "action"
			: item.id.startsWith("context-")
				? "context"
				: item.id.startsWith("resource-")
					? "resource"
					: item.workspaceId
						? "workspace"
					: "default";
	const effectiveType = type === "default" ? persistedType : type;

	if (effectiveType === "action" || effectiveType === "context") {
		return (
			<div className="flex size-5 shrink-0 items-center justify-center rounded-md border border-border bg-background text-muted-foreground">
				{effectiveType === "context" ? <MessageSquareText className="size-3" /> : <Bolt className="size-3" />}
			</div>
		);
	}

	if (item.href?.startsWith("https://phaseo.app/docs/")) {
		return (
			<div className="flex size-5 shrink-0 items-center justify-center rounded-md border border-border bg-background text-muted-foreground">
				<BookOpen className="size-3" />
			</div>
		);
	}

	if (effectiveType === "resource") {
		return (
			<div className="flex size-5 shrink-0 items-center justify-center rounded-md border border-border bg-background text-muted-foreground">
				<ExternalLink className="size-3" />
			</div>
		);
	}

	if (effectiveType === "navigation") {
		return (
			<div className="flex size-5 shrink-0 items-center justify-center rounded-md border border-border bg-background text-muted-foreground">
				<Compass className="size-3" />
			</div>
		);
	}

	if (effectiveType === "workspace") {
		return (
			<div className="flex size-5 shrink-0 items-center justify-center rounded-md border border-border bg-background text-muted-foreground">
				<Building2 className="size-3" />
			</div>
		);
	}

	if (effectiveType === "benchmark") {
		if (isEpochSearchResult(item.href ?? "")) return <EpochLogo size={20} />;
		if (/\/benchmarks\/(?:artificial-analysis|aa-[^/?#]+)(?:[/?#]|$)/.test(item.href ?? "")) {
			return <ArtificialAnalysisLogo size={20} />;
		}
		// A publisher's own row always shows its mark (its initial without a logo); a board shows its publisher's logo when there is one.
		const isPublisherRow = item.id.startsWith(PUBLISHER_ROW_PREFIX);
		if (item.publisher && (isPublisherRow || publisherLogo(item.publisher))) {
			return <span className="flex size-5 shrink-0 items-center justify-center"><PublisherLogo publisher={item.publisher} size="sm" /></span>;
		}
		return (
			<div className="flex size-5 shrink-0 items-center justify-center rounded-md border border-border bg-background text-muted-foreground">
				<Trophy className="size-3" />
			</div>
		);
	}

	if (item.flagIso) {
		return (
			<div className="relative aspect-4/3 h-5 overflow-hidden rounded-md border border-border">
				<img
					src={`/flags/${item.flagIso}.svg`}
					alt={item.title}
					className="h-full w-full rounded-sm object-cover"
				/>
			</div>
		);
	}

	if (item.logoId) {
		return (
			<div className="relative flex size-5 items-center justify-center rounded-md border border-border bg-background">
				<div className="relative size-3.5">
					<Logo id={item.logoId} alt={item.title} className="object-contain" fill />
				</div>
			</div>
		);
	}

	return <div className="size-5 shrink-0 rounded-md bg-muted" />;
}

function SearchEmptyState({
	isLoading,
	error,
}: {
	isLoading: boolean;
	error: string | null;
}) {
	const t = useTranslations("Common.search");
	return (
		<div className="flex flex-col items-center gap-3 py-12">
			<div className="flex size-12 items-center justify-center rounded-lg bg-muted">
				<SearchIcon className="size-6 text-muted-foreground" />
			</div>
			<div className="text-center">
				{isLoading ? (
					<>
						<p className="text-sm font-medium text-foreground">
							{t("loadingIndex")}
						</p>
						<p className="mt-1 text-xs text-muted-foreground">
							{t("loadsOnce")}
						</p>
					</>
				) : error ? (
					<>
						<p className="text-sm font-medium text-foreground">
							{error}
						</p>
						<p className="mt-1 text-xs text-muted-foreground">
							{t("retry")}
						</p>
					</>
				) : (
					<>
						<p className="text-sm font-medium text-foreground">
							{t("noResults")}
						</p>
						<p className="mt-1 text-xs text-muted-foreground">
							{t("tryDifferent")}
						</p>
					</>
				)}
			</div>
		</div>
	);
}

export default function Search({
	className,
	initiallyOpen = false,
	isAdmin = false,
	capabilities = DEFAULT_SEARCH_CAPABILITIES,
	accountQueryScope = ANONYMOUS_ACCOUNT_QUERY_SCOPE,
}: Props) {
	const t = useTranslations("Common.search");
	const locale = useLocale();
	const router = useRouter();
	const shortcutLabel = useSearchShortcutLabel();
	const pathname = usePathname() ?? "/";
	const { resolvedTheme } = useTheme();
	// Through the pickers' own setter, so a base mode also turns a special theme off.
	const { choose: chooseTheme } = useThemeChoice();
	const navigationItems = useMemo(() => getGlobalNavigationItems(capabilities), [capabilities]);
	const navigationSearchIndex = useMemo(() => createSearchIndex(navigationItems), [navigationItems]);
	// Actions can open gated pages too, such as creating a classifier.
	const actionItems = useMemo(() => GLOBAL_ACTION_ITEMS.filter((item) => isSearchDestinationEnabled(item.href, capabilities)), [capabilities]);
	const actionSearchIndex = useMemo(() => createSearchIndex(actionItems), [actionItems]);
	const contextItems = useMemo(() => getContextItems(pathname), [pathname]);
	const keyboardShortcutItems = useMemo(() => [
		...navigationItems,
		...contextItems.filter((item) => item.shortcut),
		...actionItems,
		...EXTERNAL_RESOURCE_ITEMS,
	].filter((item) => item.shortcut), [actionItems, contextItems, navigationItems]);
	const listRef = useRef<HTMLDivElement>(null);
	const searchInputRef = useRef<HTMLInputElement>(null);
	const queryUpdateTimeoutRef = useRef<number | null>(null);
	const inputValueRef = useRef("");
	const awaySinceRef = useRef<number | null>(null);
	const hasLoadedSearchRef = useRef(false);
	const queryClient = useQueryClient();
	const scope = accountQueryScope ?? ANONYMOUS_ACCOUNT_QUERY_SCOPE;
	const [open, setOpen] = useState(initiallyOpen);
	const [query, setQuery] = useState("");
	const [activeRowIndex, setActiveRowIndex] = useState(0);
	const searchQuery = useQuery({
		queryKey: webQueryKeys.public.search(),
		queryFn: ({ signal }) => fetchSearchData(publicQueryPaths.search, signal),
		...WEB_QUERY_POLICIES.public,
		enabled: open,
		refetchOnWindowFocus: false,
		refetchOnReconnect: false,
	});
	const adminModelsQuery = useQuery({
		queryKey: webQueryKeys.account.adminModelSearch(scope),
		queryFn: ({ signal }) => fetchAdminStagedModels({ signal }),
		...WEB_QUERY_POLICIES.privateNoRetry,
		enabled: open && isAdmin && Boolean(scope.userId),
	});
	const searchData = useMemo(() => mergeAdminSearchModels(
		searchQuery.data, isAdmin && scope.userId ? adminModelsQuery.data ?? [] : [],
	), [searchQuery.data, adminModelsQuery.data, isAdmin, scope.userId]);
	const searchDataFetchError = searchQuery.error;
	const isLoadingSearchData = searchQuery.isLoading;
	const documentationQuery = useQuery({
		queryKey: webQueryKeys.public.documentationSearch(locale),
		queryFn: () => loadDocumentationPages(locale),
		staleTime: Infinity,
		enabled: open,
	});
	const documentationSearchIndex = useMemo(
		() => createSearchIndex(documentationQuery.data ?? EMPTY_DOCUMENTATION_ITEMS),
		[documentationQuery.data],
	);
	if (searchData) hasLoadedSearchRef.current = true;
	const workspaceQuery = useQuery({
		queryKey: webQueryKeys.account.workspaceSearch(scope),
		queryFn: ({ signal }) =>
			fetchWorkspaceSearchItems("/api/search/workspaces", { signal }),
		...WEB_QUERY_POLICIES.privateNoRetry,
		enabled: open && Boolean(scope.userId),
	});
	const workspaceItems = workspaceQuery.data ?? EMPTY_WORKSPACE_ITEMS;
	const searchDataError = searchDataFetchError || documentationQuery.error
		? t("searchDataUnavailable")
		: null;
	const [scrollViewport, setScrollViewport] = useState<HTMLDivElement | null>(null);
	const [pinnedItems, setPinnedItems] = useState<PaletteItem[]>([]);
	const [recentItems, setRecentItems] = useState<PaletteItem[]>([]);

	useEffect(() => {
		setPinnedItems(readPinnedItems());
		setRecentItems(readRecentItems());

		function onStorage(event: StorageEvent) {
			if (
				event.storageArea !== window.localStorage ||
				(event.key !== PINNED_STORAGE_KEY && event.key !== RECENT_STORAGE_KEY && event.key !== null)
			) return;
			if (event.key === PINNED_STORAGE_KEY || event.key === null) {
				invalidatePinnedItemsCache();
				setPinnedItems(readPinnedItems());
			}
			if (event.key === RECENT_STORAGE_KEY || event.key === null) {
				invalidateRecentItemsCache();
				setRecentItems(readRecentItems());
			}
		}

		window.addEventListener("storage", onStorage);
		return () => window.removeEventListener("storage", onStorage);
	}, []);

	useEffect(() => {
		function markAway() {
			awaySinceRef.current ??= Date.now();
		}

		function maybeRefreshAfterAway() {
			if (!hasLoadedSearchRef.current) return;
			const now = Date.now();
			const awaySince = awaySinceRef.current;
			awaySinceRef.current = null;
			if (!wasAwayLongEnough(awaySince, now)) return;
			if (!canRefreshSearchIndex(lastSearchRefreshAt, now)) return;
			lastSearchRefreshAt = now;

			void queryClient.fetchQuery({
				queryKey: webQueryKeys.public.search(),
				queryFn: ({ signal }) => fetchSearchData(publicQueryPaths.search, signal),
				staleTime: WEB_QUERY_POLICIES.public.staleTime,
			})
				.catch(() => {
					// The existing index remains usable; the next eligible focus can retry.
				});
		}

		function onVisibilityChange() {
			if (document.visibilityState === "hidden") markAway();
			else maybeRefreshAfterAway();
		}

		if (document.visibilityState === "hidden") markAway();
		document.addEventListener("visibilitychange", onVisibilityChange);
		window.addEventListener("blur", markAway);
		window.addEventListener("focus", maybeRefreshAfterAway);
		return () => {
			document.removeEventListener("visibilitychange", onVisibilityChange);
			window.removeEventListener("blur", markAway);
			window.removeEventListener("focus", maybeRefreshAfterAway);
		};
	}, [queryClient]);

	useEffect(() => {
		function onKeyDown(event: KeyboardEvent) {
			const hasModifier = event.metaKey || event.ctrlKey;
			if (!hasModifier || event.key.toLowerCase() !== "k") return;

			event.preventDefault();
			setOpen((value) => !value);
		}

		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, []);

	useEffect(() => {
		const viewport = listRef.current?.querySelector<HTMLElement>(
			"[data-slot='scroll-area-viewport']",
		);
		if (viewport) {
			viewport.scrollTop = 0;
		}
	}, [query]);

	useEffect(() => {
		if (!open) {
			if (queryUpdateTimeoutRef.current) {
				window.clearTimeout(queryUpdateTimeoutRef.current);
				queryUpdateTimeoutRef.current = null;
			}
			inputValueRef.current = "";
			setQuery("");
		}
	}, [open]);

	useEffect(() => {
		return () => {
			if (queryUpdateTimeoutRef.current) {
				window.clearTimeout(queryUpdateTimeoutRef.current);
			}
		};
	}, []);

	const handleSelect = useCallback((item: SearchableItem) => {
		if (item.action) {
				switch (item.action) {
				case "copy-current-url":
					void writeClipboardText(window.location.href);
					break;
				case "copy-text":
					if (item.actionValue) {
						const label = item.title.replace(/^Copy\s+/u, "");
						void writeClipboardText(item.actionValue).then((ok) =>
							ok
								? toast.success(`${label} copied`, { position: "bottom-right" })
								: toast.error(`Unable to copy ${label.toLowerCase()}`, { position: "bottom-right" }),
						);
					}
					break;
				case "theme-dark":
					chooseTheme("dark");
					break;
				case "theme-light":
					chooseTheme("light");
					break;
				case "theme-system":
					chooseTheme("system");
					break;
				case "theme-toggle":
					chooseTheme(resolvedTheme === "dark" ? "light" : "dark");
					break;
			}
			setOpen(false);
			return;
		}

		if (item.workspaceId) {
			setOpen(false);
			void SwapTeam({ data: item.workspaceId })
				.then((result) => {
					if (!result?.ok) {
						throw new Error(result?.error ?? "Failed to switch workspace");
					}
					setRecentItems((currentItems) =>
						writeRecentItems(addRecentItem(currentItems, item)),
					);
					clearAccountQueryScope(queryClient, scope);
					router.push("/settings/workspaces/settings");
					router.refresh();
						toast.success(t("switchedWorkspace", { workspace: item.title }), {
						position: "bottom-right",
					});
				})
				.catch(() => {
						toast.error(t("failedSwitchWorkspace", { workspace: item.title }), {
						position: "bottom-right",
					});
				});
			return;
		}

		if (!item.href) return;
		setOpen(false);
		if (item.external) {
			const href = item.href.startsWith("https://phaseo.app/docs/")
				? getLocalizedDocsHref(locale, item.href)
				: item.href;
			window.open(href, "_blank", "noopener,noreferrer");
			return;
		}
		setRecentItems((currentItems) =>
			writeRecentItems(addRecentItem(currentItems, item)),
		);
		router.push(item.href);
	}, [chooseTheme, locale, queryClient, resolvedTheme, router, scope, t]);

	const handleTogglePin = useCallback((item: SearchableItem) => {
		setPinnedItems((currentItems) => {
			const nextItems = togglePinnedItem(currentItems, item);
			return writePinnedItems(nextItems);
		});
	}, []);

	const handleClearRecentItems = useCallback(() => {
		setRecentItems(clearRecentItems());
		setActiveRowIndex(0);
		searchInputRef.current?.focus();
	}, []);

	useEffect(() => {
		if (open) return;
		let pendingKey = "";
		let resetTimer: number | null = null;

		function resetChord() {
			pendingKey = "";
			if (resetTimer) window.clearTimeout(resetTimer);
			resetTimer = null;
		}

		function onShortcut(event: KeyboardEvent) {
			if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
			const target = event.target;
			if (
				target instanceof HTMLElement &&
				(target.isContentEditable || target.matches("input, textarea, select"))
			) return;

			const key = event.key.toUpperCase();
			if (key.length !== 1) return;
			if (pendingKey) {
				const item = keyboardShortcutItems.find(
					(candidate) => candidate.shortcut?.[0] === pendingKey && candidate.shortcut[1] === key,
				);
				resetChord();
				if (!item) return;
				event.preventDefault();
				handleSelect(item);
				return;
			}

			if (!keyboardShortcutItems.some((item) => item.shortcut?.[0] === key)) return;
			event.preventDefault();
			pendingKey = key;
			resetTimer = window.setTimeout(resetChord, 900);
		}

		window.addEventListener("keydown", onShortcut);
		return () => {
			window.removeEventListener("keydown", onShortcut);
			if (resetTimer) window.clearTimeout(resetTimer);
		};
	}, [handleSelect, keyboardShortcutItems, open]);

	const handleQueryChange = (value: string) => {
		inputValueRef.current = value;

		if (queryUpdateTimeoutRef.current) {
			window.clearTimeout(queryUpdateTimeoutRef.current);
		}

		queryUpdateTimeoutRef.current = window.setTimeout(() => {
			setQuery(value);
			queryUpdateTimeoutRef.current = null;
		}, 80);
	};

	const hasQuery = query.trim().length > 0;
	const { scope: searchScope, term: searchTerm } = useMemo(
		() => parsePaletteQuery(query),
		[query],
	);

	const searchIndex = useMemo<SearchIndex | null>(() => {
		if (!searchData) return null;

		return {
			models: createSearchIndex(searchData.models),
			countries: createSearchIndex(searchData.countries),
			subscriptionPlans: createSearchIndex(searchData.subscriptionPlans),
			apiProviders: createSearchIndex(searchData.apiProviders),
			organisations: createSearchIndex(searchData.organisations),
			// The index payload has no words to translate, so publisher rows get their label here.
			benchmarks: createSearchIndex(searchData.benchmarks.map((item) => (item.id.startsWith(PUBLISHER_ROW_PREFIX) ? { ...item, subtitle: t("benchmarkPublisher"), keywords: [t("benchmarkPublisher")] } : item))),
		};
	}, [searchData, t]);
	const contextSearchIndex = useMemo(() => createSearchIndex(contextItems), [contextItems]);
	const workspaceSearchIndex = useMemo(
		() => createSearchIndex(workspaceItems),
		[workspaceItems],
	);

	const orderedCategories = useMemo<SearchResultCategory[]>(() => {
		if (!hasQuery) return [];

		const resultLimit = searchTerm.length <= 1
			? 8
			: searchTerm.length <= 2
				? 12
				: 24;
		const showAllWhenScoped = searchTerm.length === 0 && searchScope !== "all";
		const includesScope = (scope: typeof searchScope) =>
			searchScope === "all" || searchScope === scope;
		const navigation = includesScope("navigation")
			? filterAndSortIndexed(navigationSearchIndex, searchTerm, navigationItems.length, showAllWhenScoped, pathname)
			: [];
		const actions = includesScope("actions")
			? filterAndSortIndexed(actionSearchIndex, searchTerm, 12, showAllWhenScoped)
			: [];
		const context = includesScope("actions")
			? filterAndSortIndexed(contextSearchIndex, searchTerm, 8, showAllWhenScoped)
			: [];
		const resources = includesScope("resources")
			? filterAndSortIndexed(RESOURCE_SEARCH_INDEX, searchTerm, 12, showAllWhenScoped)
			: [];
		const documentation = includesScope("resources")
			? filterAndSortIndexed(documentationSearchIndex, searchTerm, resultLimit, showAllWhenScoped)
			: [];
		const models = includesScope("models") && searchIndex
			? filterAndSortIndexed(searchIndex.models, searchTerm, resultLimit, showAllWhenScoped)
			: [];
		const providers = searchScope === "all" && searchIndex
			? filterAndSortIndexed(searchIndex.apiProviders, searchTerm, resultLimit)
			: [];
		const organisations = searchScope === "all" && searchIndex
			? filterAndSortIndexed(searchIndex.organisations, searchTerm, resultLimit)
			: [];
		const benchmarks = searchScope === "all" && searchIndex
			? filterAndSortIndexed(searchIndex.benchmarks, searchTerm, resultLimit)
			: [];
		const countries = searchScope === "all" && searchIndex ? filterAndSortIndexed(searchIndex.countries, searchTerm, resultLimit) : [];
		const subscriptionPlans = searchScope === "all" && searchIndex ? filterAndSortIndexed(searchIndex.subscriptionPlans, searchTerm, resultLimit) : [];
		const workspaces = searchScope === "all"
			? filterAndSortIndexed(workspaceSearchIndex, searchTerm, 12)
			: [];

		return [
			{
				name: "context" as const,
				items: context,
				score: getFirstResultScore(contextSearchIndex, context, searchTerm),
			},
			{
				name: "actions" as const,
				items: actions,
				score: getFirstResultScore(actionSearchIndex, actions, searchTerm),
			},
			{
				name: "navigation" as const,
				items: navigation,
				score: getFirstResultScore(navigationSearchIndex, navigation, searchTerm),
			},
			{
				name: "resources" as const,
				items: resources,
				score: getFirstResultScore(RESOURCE_SEARCH_INDEX, resources, searchTerm),
			},
			{
				name: "documentation" as const,
				items: documentation,
				score: getFirstResultScore(documentationSearchIndex, documentation, searchTerm),
			},
			{
				name: "models" as const,
				items: models,
				score: searchIndex
					? getFirstResultScore(searchIndex.models, models, searchTerm)
					: 0,
			},
			{
				name: "apiProviders" as const,
				items: providers,
				score: searchIndex
					? getFirstResultScore(searchIndex.apiProviders, providers, searchTerm)
					: 0,
			},
			{
				name: "organisations" as const,
				items: organisations,
				score: searchIndex
					? getFirstResultScore(searchIndex.organisations, organisations, searchTerm)
					: 0,
			},
			{
				name: "benchmarks" as const,
				items: benchmarks,
				score: searchIndex
					? getFirstResultScore(searchIndex.benchmarks, benchmarks, searchTerm)
					: 0,
			},
			{
				name: "countries" as const,
				items: countries,
				score: searchIndex ? getFirstResultScore(searchIndex.countries, countries, searchTerm) : 0,
			},
			{
				name: "subscriptionPlans" as const,
				items: subscriptionPlans,
				score: searchIndex ? getFirstResultScore(searchIndex.subscriptionPlans, subscriptionPlans, searchTerm) : 0,
			},
			{
				name: "workspaces" as const,
				items: workspaces,
				score: getFirstResultScore(workspaceSearchIndex, workspaces, searchTerm),
			},
		]
			.filter((category) => category.items.length > 0)
			.sort((left, right) => compareSearchCategories(left, right) || searchContextScore(pathname, right.items[0]?.href) - searchContextScore(pathname, left.items[0]?.href));
	}, [
		actionSearchIndex,
		contextSearchIndex,
		documentationSearchIndex,
		navigationItems,
		navigationSearchIndex,
		pathname,
		hasQuery,
		searchIndex,
		searchScope,
		searchTerm,
		workspaceSearchIndex,
	]);

	const defaultCategories = useMemo<DefaultSearchCategory[]>(() => {
		if (hasQuery) return [];

		const nearbyPages = navigationItems
			.filter((item) => item.href !== pathname && searchContextScore(pathname, item.href) > 0)
			.sort((left, right) => searchContextScore(pathname, right.href) - searchContextScore(pathname, left.href))
			.slice(0, 8);
		return [
			{
				key: "recent",
				heading: t("recent"),
				items: recentItems.filter((item) =>
					item.workspaceId
						? workspaceItems.some((workspace) => workspace.workspaceId === item.workspaceId)
						: isSearchDestinationEnabled(item.href, capabilities),
				),
				showSubtitle: false,
				clearable: true,
			},
			{
				key: "nearby",
				heading: pathname.startsWith("/settings") ? t("settings") : t("inThisArea"),
				items: nearbyPages,
				type: "navigation" as const,
			},
			{
				key: "models",
				heading: t("models"),
				items: searchData?.models ?? [],
				showSubtitle: false,
			},
			{
				key: "pinned",
				heading: t("pinned"),
				items: pinnedItems.filter((item) => isSearchDestinationEnabled(item.href, capabilities)),
			},
			{
				key: "context",
				heading: t("onThisPage"),
				items: contextItems,
				type: "context" as const,
			},
			{
				key: "quick-actions",
				heading: t("quickActions"),
				items: actionItems.slice(0, 7),
				type: "action" as const,
			},
			{
				key: "workspaces",
				heading: t("workspaces"),
				items: workspaceItems,
				type: "workspace" as const,
				showSubtitle: false,
			},
			{
				key: "resources",
				heading: t("resources"),
				items: EXTERNAL_RESOURCE_ITEMS.slice(0, 4),
				type: "resource" as const,
			},
			{
				key: "apiProviders",
				heading: t("apiProviders"),
				items: searchData?.apiProviders ?? [],
			},
		].filter((category) => category.items.length > 0).sort((left, right) => {
			const order = ["recent", "models", "pinned", "context", "nearby", "quick-actions", "workspaces", "apiProviders", "resources"];
			return order.indexOf(left.key) - order.indexOf(right.key);
		});
	}, [actionItems, capabilities, navigationItems, pathname, contextItems, hasQuery, pinnedItems, recentItems, searchData, workspaceItems, t]);

	const defaultBrowseRows = useMemo<DefaultBrowseRow[]>(() => {
		if (hasQuery) return [];

		return defaultCategories.flatMap((category, index) => {
			const rows: DefaultBrowseRow[] = [
				{
					type: "heading",
					key: `${category.key}-heading`,
					heading: category.heading,
					clearable: category.clearable,
				},
				...category.items.map((item) => ({
					type: "item" as const,
					key: `${category.key}-${item.id}`,
					item,
					showSubtitle: category.showSubtitle,
					rowType: category.type,
				})),
			];

			if (index < defaultCategories.length - 1) {
				rows.push({ type: "separator", key: `${category.key}-separator` });
			}

			return rows;
		});
	}, [defaultCategories, hasQuery]);

	const selectableRows = useMemo<SelectableSearchRow[]>(() => {
		if (hasQuery) {
			return orderedCategories.flatMap((category) =>
				category.items.map((item) => ({
					key: `${category.name}-${item.id}`,
					item,
				})),
			);
		}

		return defaultBrowseRows.flatMap((row, listRowIndex) =>
			row.type === "item"
				? [
						{
							key: row.key,
							item: row.item,
							listRowIndex,
						},
					]
				: [],
		);
	}, [defaultBrowseRows, hasQuery, orderedCategories]);

	const activeRow = selectableRows[activeRowIndex] ?? selectableRows[0] ?? null;
	const pinnedItemIds = useMemo(
		() => new Set(pinnedItems.map((item) => item.id)),
		[pinnedItems],
	);

	const defaultBrowseVirtualizer = useVirtualizer({
		count: defaultBrowseRows.length,
		getScrollElement: () => scrollViewport,
		estimateSize: (index) => {
			const row = defaultBrowseRows[index];
			if (row?.type === "heading") return 30;
			if (row?.type === "separator") return 9;
			return 32;
		},
		overscan: 14,
	});

	const visibleSearchRowCount = orderedCategories.reduce(
		(total, category) => total + category.items.length,
		0,
	);
	const footerCount = hasQuery
		? visibleSearchRowCount
		: selectableRows.length;
	const footerLabel = hasQuery
		? footerCount === 1
			? t("result")
			: t("results")
		: t("items");

	useEffect(() => {
		setActiveRowIndex(0);
	}, [hasQuery, searchScope, searchTerm]);

	useEffect(() => {
		if (activeRowIndex < selectableRows.length) return;
		setActiveRowIndex(Math.max(0, selectableRows.length - 1));
	}, [activeRowIndex, selectableRows.length]);

	useEffect(() => {
		if (!open || !activeRow) return;

		if (!hasQuery && activeRow.listRowIndex != null) {
			defaultBrowseVirtualizer.scrollToIndex(activeRow.listRowIndex, {
				align: "auto",
			});
			return;
		}

		Array.from(
			listRef.current?.querySelectorAll<HTMLElement>("[data-search-row-key]") ??
				[],
		)
			.find((element) => element.dataset.searchRowKey === activeRow.key)
			?.scrollIntoView({ block: "nearest" });
	}, [activeRow, defaultBrowseVirtualizer, hasQuery, open]);

	const handleSearchKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
		if (event.key === "Escape") {
			event.preventDefault();
			setOpen(false);
			return;
		}

		if (event.key === "ArrowDown") {
			event.preventDefault();
			setActiveRowIndex((value) =>
				selectableRows.length === 0
					? 0
					: Math.min(value + 1, selectableRows.length - 1),
			);
			return;
		}

		if (event.key === "ArrowUp") {
			event.preventDefault();
			setActiveRowIndex((value) => Math.max(value - 1, 0));
			return;
		}

		if (event.key === "Enter" && activeRow) {
			event.preventDefault();

			const nextQuery = parsePaletteQuery(inputValueRef.current);
			if (nextQuery.term !== searchTerm || nextQuery.scope !== searchScope) {
				if (queryUpdateTimeoutRef.current) {
					window.clearTimeout(queryUpdateTimeoutRef.current);
					queryUpdateTimeoutRef.current = null;
				}
				setQuery(inputValueRef.current);
				setActiveRowIndex(0);
				return;
			}

			handleSelect(activeRow.item);
		}
	};

	const getSelectableRowIndex = (key: string) =>
		selectableRows.findIndex((row) => row.key === key);

	return (
		<div className={cn("flex items-center", className)}>
			<button
				type="button"
				onClick={() => setOpen(true)}
				className={cn(
					"relative flex h-9 w-full min-w-0 items-center justify-start rounded-lg border border-border bg-background pl-8 pr-2 text-left text-sm text-muted-foreground shadow-none transition-[border-color,color,background-color] hover:bg-accent hover:text-accent-foreground max-[25rem]:justify-center max-[25rem]:px-0 lg:pl-9 lg:pr-14",
				)}
				aria-keyshortcuts="Control+K Meta+K"
			>
				<SearchIcon className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground max-[25rem]:left-1/2 max-[25rem]:-translate-x-1/2 lg:left-3" />
				<span className="min-w-0 flex-1 truncate font-medium max-[25rem]:sr-only">
					<span className="xl:hidden">{t("search")}</span>
					<span className="hidden whitespace-nowrap xl:inline">{t("searchPhaseo")}</span>
				</span>
				<span aria-hidden="true" className="pointer-events-none absolute right-2.5 top-1/2 hidden -translate-y-1/2 rounded-md border border-border px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground lg:inline-flex">
					{shortcutLabel}
				</span>
			</button>

			<Dialog
				open={open}
				onOpenChange={setOpen}
			>
				<DialogContent
					showCloseButton={false}
					initialFocus={searchInputRef}
					className="top-1/2 flex w-[calc(100vw-1rem)] max-w-[calc(100vw-1rem)]! -translate-y-1/2 flex-col gap-0 overflow-hidden rounded-3xl! border-border bg-popover p-2 text-popover-foreground sm:top-1/2 sm:w-[34rem] sm:max-w-[34rem]!"
				>
					<DialogTitle className="sr-only">{t("dialogTitle")}</DialogTitle>
					<div className="mb-1">
						<InputGroup className="h-9! border-border bg-muted/50">
							<InputGroupAddon>
								<SearchIcon className="size-4 shrink-0 opacity-50" />
							</InputGroupAddon>
							<InputGroupInput
								ref={searchInputRef}
								key={open ? "global-search-open" : "global-search-closed"}
								onChange={(event) => handleQueryChange(event.currentTarget.value)}
								onKeyDown={handleSearchKeyDown}
								placeholder={t("placeholder")}
								aria-label={t("ariaLabel")}
								className="text-sm"
							/>
							<InputGroupAddon align="inline-end">
								<Kbd>esc</Kbd>
							</InputGroupAddon>
						</InputGroup>
					</div>
					<div
						className="mb-1 flex flex-wrap items-center gap-x-3 gap-y-1 px-2 py-1 text-[11px] text-muted-foreground"
						aria-label={t("prefixes")}
					>
						<span className="inline-flex items-center gap-1"><Kbd>&gt;</Kbd> {t("actions")}</span>
						<span className="inline-flex items-center gap-1"><Kbd>/</Kbd> {t("pages")}</span>
						<span className="inline-flex items-center gap-1"><Kbd>@</Kbd> {t("models")}</span>
						<span className="inline-flex items-center gap-1"><Kbd>?</Kbd> {t("resources")}</span>
					</div>
					<div ref={listRef} className="overflow-hidden outline-none">
						<ScrollArea
							className="h-[60vh] lg:h-[70vh]"
							viewportClassName="pr-2"
							viewportRef={setScrollViewport}
							keepScrollbarMounted
						>
							{hasQuery ? (
								visibleSearchRowCount === 0 ? (
									<SearchEmptyState
										isLoading={isLoadingSearchData}
										error={searchDataError}
									/>
								) : (
									orderedCategories.map((category, index) => {
										const categoryConfig = {
											countries: { heading: t("countries"), type: undefined, showSubtitle: true },
											subscriptionPlans: { heading: t("subscriptionPlans"), type: undefined, showSubtitle: true },
											actions: { heading: t("actions"), type: "action" as const, showSubtitle: true },
											context: { heading: t("onThisPage"), type: "context" as const, showSubtitle: true },
											navigation: { heading: t("navigation"), type: "navigation" as const, showSubtitle: true },
											resources: { heading: t("resources"), type: "resource" as const, showSubtitle: true },
											documentation: { heading: t("documentation"), type: "resource" as const, showSubtitle: true },
											workspaces: { heading: t("workspaces"), type: "workspace" as const, showSubtitle: true },
											models: { heading: t("models"), type: undefined, showSubtitle: false },
											apiProviders: { heading: t("apiProviders"), type: undefined, showSubtitle: true },
											organisations: { heading: t("labs"), type: undefined, showSubtitle: true },
											benchmarks: { heading: t("benchmarks"), type: "benchmark" as const, showSubtitle: true },
										}[category.name];

										const isLast = index === orderedCategories.length - 1;

										return (
											<Fragment key={category.name}>
												<div className="p-1">
													<div className="px-2 py-1.5 text-xs font-medium text-muted-foreground">
														{categoryConfig.heading}
													</div>
													{category.items.map((item) => (
														<SearchBrowseRow
															key={item.id}
															rowKey={`${category.name}-${item.id}`}
															item={item}
															showSubtitle={categoryConfig.showSubtitle}
															type={categoryConfig.type}
															active={activeRow?.key === `${category.name}-${item.id}`}
															onActive={() => {
																const nextIndex = getSelectableRowIndex(
																	`${category.name}-${item.id}`,
																);
																if (nextIndex >= 0) setActiveRowIndex(nextIndex);
															}}
															onSelect={handleSelect}
															isPinned={pinnedItemIds.has(item.id)}
													onTogglePin={item.persistable === false ? undefined : handleTogglePin}
														/>
													))}
												</div>
												{!isLast ? <div className="my-1 h-px bg-border/50" /> : null}
											</Fragment>
										);
									})
								)
							) : defaultBrowseRows.length === 0 ? (
								<SearchEmptyState
									isLoading={isLoadingSearchData}
									error={searchDataError}
								/>
							) : (
								<div
									className="relative w-full"
									style={{ height: `${defaultBrowseVirtualizer.getTotalSize()}px` }}
								>
									{defaultBrowseVirtualizer.getVirtualItems().map((virtualRow) => {
										const row = defaultBrowseRows[virtualRow.index];
										if (!row) return null;

										return (
											<div
												key={row.key}
												className="absolute left-0 top-0 w-full"
												style={{ transform: `translateY(${virtualRow.start}px)` }}
											>
												{row.type === "heading" ? (
													<div className="flex h-[30px] items-center justify-between px-2 text-xs font-medium text-muted-foreground">
														<span>{row.heading}</span>
														{row.clearable ? (
															<button
																type="button"
																aria-label={t("clearRecent")}
																onMouseDown={(event) => event.preventDefault()}
																onClick={handleClearRecentItems}
																className="rounded-sm text-[11px] font-normal text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
															>
																{t("clear")}
															</button>
														) : null}
													</div>
												) : row.type === "separator" ? (
													<div className="my-1 h-px bg-border/50" />
												) : (
													<SearchBrowseRow
														rowKey={row.key}
														item={row.item}
														showSubtitle={row.showSubtitle}
														type={row.rowType}
														active={activeRow?.key === row.key}
														onActive={() => {
															const nextIndex = getSelectableRowIndex(row.key);
															if (nextIndex >= 0) setActiveRowIndex(nextIndex);
														}}
														onSelect={handleSelect}
														isPinned={pinnedItemIds.has(row.item.id)}
													onTogglePin={row.item.persistable === false ? undefined : handleTogglePin}
													/>
												)}
											</div>
										);
									})}
								</div>
							)}
						</ScrollArea>
					</div>
					<SearchFooter count={footerCount} label={footerLabel} />
				</DialogContent>
			</Dialog>
		</div>
	);
}
