import { formatDateParts } from "@phaseo/app-kit/format";
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { ChevronDown, CircleCheck, Hourglass, LoaderCircle, Plus, Rocket, RotateCw, SearchIcon, ShieldCheck, Star, Zap } from "lucide-react";
import { speedColour } from "./speedColour";
import { runnableHarnesses, type Harness, type ModelOption } from "../../shared/workspace";
import { usablePhaseoAccounts, useWorkspace } from "../app/workspace";
import { favouriteModelsKey, mirrorModelPreferences, type ModelSelection } from "../lib/modelPreferences";
import { refreshModels, useModelAccess, useModels } from "../lib/useModels";
import { useConnectedHarnesses } from "../lib/useConnectedHarnesses";
import { usePersistedState } from "../lib/persistedState";
import { rememberedSettings } from "../lib/modelSettings";
import { cn } from "../lib/utils";
import { ModelLogo } from "../components/ModelLogo";
import { Popover, PopoverContent, PopoverTrigger } from "../components/ui/popover";
import { Tooltip, TooltipContent, TooltipTrigger } from "../components/ui/tooltip";
import { ScrollArea } from "../components/ui/scroll-area";

import { harnessNames } from "../../shared/harnessNames";
import { grokBuildAccountId } from "./retiredHarness";
export { harnessNames };
export const MAX_COMPARE = 4;

/** A readable name from a model id, for before a catalog has named it: "claude-haiku-5-5" reads "Claude Haiku 5.5". */
export function modelLabel(id: string) {
	const base = id.includes("/") ? id.slice(id.indexOf("/") + 1) : id;
	// Single-digit pairs are versions ("5-5" → "5.5"); dates such as "2024-08-06" have multi-digit parts and stay apart.
	return base.replace(/(?<!\d)(\d)-(\d)(?!\d)/g, "$1.$2").replace(/[-_]/g, " ").replace(/\b([a-z])/g, letter => letter.toUpperCase()).replace(/\bGpt\b/g, "GPT");
}

export const sameSelection = (a: ModelSelection, b: ModelSelection) => a.harness === b.harness && a.model === b.model && (a.accountId ?? "") === (b.accountId ?? "");

/** Model names are resolved from whichever catalog last listed them. */
const knownModels = new Map<string, ModelOption>();
export function knownModel(id: string) { return knownModels.get(id); }

export function modelName(selection: Pick<ModelSelection, "harness" | "model">) {
	return knownModel(selection.model)?.name ?? (selection.model === "default" ? harnessNames[selection.harness] : modelLabel(selection.model));
}

/** Resolved when the tooltip opens, after the catalog has loaded. */
function ModelName({ value }: { value: Pick<ModelSelection, "harness" | "model"> }) { return modelName(value); }

/** Overlapping model logos; hovering one shows its model name. */
export function ModelStack({ models, size = "md", ringClassName = "bg-card ring-card" }: { models: Pick<ModelSelection, "harness" | "model">[]; size?: "sm" | "md"; ringClassName?: string }) {
	return <span className="flex -space-x-1">{models.map((value, index) => <Tooltip key={`${value.harness}:${value.model}:${index}`}>
		<TooltipTrigger delay={150} render={<span className={cn("relative flex items-center justify-center rounded-full hover:z-10", size === "sm" ? "size-4 ring-1 [&_img]:size-3.5 [&_.harness-logo]:size-3.5" : "size-5 ring-2 [&_img]:size-4 [&_.harness-logo]:size-4", ringClassName)} />}>
			<ModelLogo model={knownModel(value.model) ?? { id: value.model, name: value.model }} harness={value.harness} />
		</TooltipTrigger>
		<TooltipContent><ModelName value={value} /></TooltipContent>
	</Tooltip>)}</span>;
}

type Entry = { key: string; harness: Harness; accountId?: string; model: ModelOption };
type Source = "phaseo" | "local";
const sourceOf = (harness: Harness): Source => harness === "phaseo" ? "phaseo" : "local";
const sourceNames: Record<Source, string> = { phaseo: "Phaseo", local: "Local" };
const entryKey = (harness: Harness, id: string) => `${harness}:${id}`;
/** A picked model starts from the settings last chosen for it; unset settings follow the harness default. */
const selectionOf = (entry: Entry): ModelSelection => ({ harness: entry.harness, accountId: entry.accountId, model: entry.model.id, ...rememberedSettings(entry.harness, entry.model.id) });
const isMac = () => window.phaseoDesktop?.platform === "darwin";
const twoWeeks = 14 * 86_400_000;

/** Loads one harness catalog and reports it to the picker. */
function Catalog({ harness, accountId, onLoad }: { harness: Harness; accountId?: string; onLoad: (harness: Harness, state: { entries: Entry[]; loading: boolean; error: string }) => void }) {
	const { models, loading, error } = useModels(harness, accountId);
	useEffect(() => {
		for (const model of models) knownModels.set(model.id, model);
		onLoad(harness, { entries: models.map(model => ({ key: entryKey(harness, model.id), harness, accountId, model })), loading, error });
	}, [harness, accountId, models, loading, error, onLoad]);
	return null;
}

const normalize = (value: string) => value.toLowerCase().replace(/[\s._-]+/g, " ").replace(/[^a-z0-9 ]/g, "").trim();

/** Same ranking as the web chat picker: exact, then prefix, then substring matches on id, name and lab. */
function score(entry: Entry, query: string) {
	const id = normalize(entry.model.id), name = normalize(entry.model.name), lab = normalize(entry.model.organisationName ?? ""), harness = normalize(harnessNames[entry.harness]);
	const terms = query.split(" ").filter(Boolean);
	const haystack = `${id} ${name} ${lab} ${harness}`;
	if (!terms.every(term => haystack.includes(term))) return 0;
	let value = 0;
	if (id === query) value += 2200;
	if (name === query) value += 2000;
	if (id.startsWith(query)) value += 1400;
	if (name.startsWith(query)) value += 1300;
	if (lab.startsWith(query) || harness.startsWith(query)) value += 920;
	if (id.includes(query)) value += 760;
	if (name.includes(query)) value += 700;
	if (lab.includes(query)) value += 520;
	for (const term of terms) {
		if (id.startsWith(term)) value += 220;
		if (name.startsWith(term)) value += 190;
		if (id.includes(term)) value += 130;
		if (name.includes(term)) value += 120;
		if (lab.includes(term)) value += 100;
	}
	return value;
}

/** Where admins change the rules; everyone else sees which apply to them there. */
const GUARDRAILS_URL = "https://phaseo.app/settings/guardrails";
const plural = (count: number, one: string, many: string) => `${count.toLocaleString()} ${count === 1 ? one : many}`;

/** Says why models are missing: workspace rules (guardrails and Settings → Privacy on phaseo.app) hide them. Read-only; the rules are changed on the web. */
function AccessNotice({ children }: { children: ReactNode }) {
	return <p role="note" className="flex items-start gap-2 px-3 py-2 text-xs text-muted-foreground">
		<ShieldCheck aria-hidden className="mt-px size-3.5 shrink-0 text-info" />
		<span>{children} <button type="button" onClick={() => void window.phaseoDesktop?.openExternal(GUARDRAILS_URL)} className="font-semibold text-foreground/80 hover:text-foreground hover:underline">View rules</button></span>
	</p>;
}

const released = (entry: Entry) => { const time = Date.parse(entry.model.releaseDate ?? ""); return Number.isFinite(time) ? time : Number.NEGATIVE_INFINITY; };

function FilterButton({ active, onClick, children }: { active: boolean; onClick: () => void; children: string }) {
	return <button type="button" aria-pressed={active} onClick={onClick}
		className={cn("h-7 rounded-md border px-2.5 text-xs font-medium transition-colors", active ? "border-primary bg-primary text-primary-foreground hover:bg-primary/85" : "border-border text-foreground hover:bg-muted")}>{children}</button>;
}

type Section = { heading: string; entries: Entry[]; harness?: Harness; older?: number };
/** The list is flattened into rows and virtualised: the Phaseo catalog alone has hundreds of models. */
type Row = { type: "heading"; key: string; heading: string } | { type: "entry"; key: string; entry: Entry } | { type: "older"; key: string; harness: Harness; older: number };
const rowHeight = (row: Row) => row.type === "heading" ? 30 : 32;

export function ModelPicker({ selections, onChange, multiple, disabled, className, openEvent, settings, footer, hidden }: {
	selections: ModelSelection[];
	onChange: (selections: ModelSelection[]) => void;
	/** Ctrl/⌘-click adds models alongside the first, to compare their answers. */
	multiple?: boolean;
	disabled?: boolean;
	className?: string;
	/** A window event that opens this picker, sent by the composer's / menu. */
	openEvent?: string;
	/** The chosen model's effort and other settings: named after the model on the button, chosen in a column beside the list, with speed in the footer. */
	settings?: { label: string; fast: boolean; ultrafast?: boolean; flex?: boolean; column?: (modelName: string) => ReactNode; speed?: ReactNode };
	/** The rest of the footer, such as Permissions in Code. */
	footer?: ReactNode;
	/** Agents the chat's project turns off. */
	hidden?: readonly Harness[];
}) {
	const { overview, openSettings } = useWorkspace();
	const [open, setOpen] = useState(false);
	const [query, setQuery] = useState("");
	const [source, setSource] = useState<Source>("phaseo");
	const [showOlder, setShowOlder] = useState<Partial<Record<Harness, boolean>>>({});
	const [filters, setFilters] = usePersistedState("phaseo.desktop.modelFilters", { free: false, new: false });
	const [favourites, setFavourites] = usePersistedState<string[]>(favouriteModelsKey, []);
	const [catalogs, setCatalogs] = useState<Partial<Record<Harness, { entries: Entry[]; loading: boolean; error: string }>>>({});
	const keepOpen = useRef(false);
	const connected = useConnectedHarnesses();
	const phaseoAccount = usablePhaseoAccounts(overview)[0];
	// Phaseo and Grok Build list models per account: Phaseo's first usable one, and the chosen Grok Build account or the first usable one.
	const grokBuildAccount = grokBuildAccountId(overview.accounts, selections.find(value => value.harness === "cursor")?.accountId);
	const catalogAccount = (harness: Harness) => harness === "phaseo" ? phaseoAccount?.id : harness === "cursor" ? grokBuildAccount : undefined;
	const hiddenKey = hidden?.join() ?? "";
	const harnesses = useMemo(() => [...(phaseoAccount ? ["phaseo" as const] : []), ...[...connected].filter(harness => harness !== "phaseo" && harness !== "acp" && runnableHarnesses.includes(harness))].filter(harness => !hiddenKey.split(",").includes(harness)), [connected, phaseoAccount, hiddenKey]);
	const sources = (["phaseo", "local"] as const).filter(value => harnesses.some(harness => sourceOf(harness) === value));
	const active: Source = sources.includes(source) ? source : sources[0] ?? "phaseo";
	const onLoad = useCallback((harness: Harness, state: { entries: Entry[]; loading: boolean; error: string }) => setCatalogs(current => ({ ...current, [harness]: state })), []);

	const all = useMemo(() => harnesses.flatMap(harness => catalogs[harness]?.entries ?? []), [harnesses, catalogs]);
	const visible = useMemo(() => all.filter(entry => entry.harness !== "phaseo" || ((!filters.free || entry.model.id.endsWith(":free")) && (!filters.new || Date.now() - released(entry) <= twoWeeks))), [all, filters]);
	const favouriteSet = useMemo(() => new Set(favourites), [favourites]);
	const isSelected = (entry: Entry) => selections.some(value => sameSelection(value, { harness: entry.harness, accountId: entry.accountId, model: entry.model.id }));

	const normalized = normalize(query);
	const ranked = useMemo(() => normalized
		? visible.map(entry => ({ entry, score: score(entry, normalized) })).filter(value => value.score > 0)
			.sort((a, b) => b.score - a.score || Number(!!a.entry.model.legacy) - Number(!!b.entry.model.legacy) || released(b.entry) - released(a.entry)).map(value => value.entry)
		: [], [normalized, visible]);
	const rankedHere = useMemo(() => ranked.filter(entry => sourceOf(entry.harness) === active), [ranked, active]);
	// What the workspace's rules hide from Phaseo's list, so a missing model is explained rather than just absent.
	const access = useModelAccess(open ? phaseoAccount?.id : undefined);
	const restricted = active === "phaseo" && !!access?.restricted;
	const hiddenMatches = useMemo(() => {
		if (!restricted || !normalized || !access) return [];
		const terms = normalized.split(" ").filter(Boolean);
		return access.hiddenModels.filter(model => { const haystack = `${normalize(model.id)} ${normalize(model.name)}`; return terms.every(term => haystack.includes(term)); });
	}, [restricted, normalized, access]);
	const hiddenNotice = !restricted || !access ? undefined
		: normalized ? hiddenMatches.length === 1 ? <><span className="font-medium text-foreground/80">{hiddenMatches[0].name}</span> is hidden by your workspace's rules.</>
			: hiddenMatches.length ? <>{plural(hiddenMatches.length, "matching model is", "matching models are")} hidden by your workspace's rules.</> : undefined
		: access.hiddenModelCount ? <>{plural(access.hiddenModelCount, "model is", "models are")} hidden by your workspace's rules{access.limitedModelCount ? ", and some providers are turned off for others" : ""}.</>
		: access.limitedModelCount ? <>Your workspace's rules turn off some providers for {plural(access.limitedModelCount, "model", "models")}.</> : undefined;
	const elsewhere = ranked.length - rankedHere.length;
	const otherSource: Source = active === "phaseo" ? "local" : "phaseo";

	const sections = useMemo((): Section[] => {
		if (normalized) return [{ heading: rankedHere.length > 25 ? `Results (25 of ${rankedHere.length})` : `Results: ${rankedHere.length}`, entries: rankedHere.slice(0, 25) }];
		const here = visible.filter(entry => sourceOf(entry.harness) === active);
		const result: Section[] = [];
		const starred = here.filter(entry => favouriteSet.has(entry.key));
		if (starred.length) result.push({ heading: "Favourites", entries: starred });
		const rest = here.filter(entry => !favouriteSet.has(entry.key));
		if (active === "local") {
			for (const harness of harnesses.filter(value => value !== "phaseo")) {
				const entries = rest.filter(entry => entry.harness === harness);
				const older = entries.filter(entry => entry.model.legacy).length;
				if (entries.length) result.push({ heading: harnessNames[harness], harness, older, entries: showOlder[harness] ? entries : entries.filter(entry => !entry.model.legacy) });
			}
			return result;
		}
		const months = new Map<string, Entry[]>();
		for (const entry of [...rest].sort((a, b) => released(b) - released(a))) {
			const time = released(entry);
			const heading = Number.isFinite(time) ? formatDateParts(time, { month: "long", year: "numeric", timeZone: "UTC" }) : "Other";
			months.set(heading, [...months.get(heading) ?? [], entry]);
		}
		for (const [heading, entries] of months) result.push({ heading, entries });
		return result;
	}, [normalized, rankedHere, visible, active, favouriteSet, harnesses, showOlder]);

	const rows = useMemo(() => sections.flatMap((section): Row[] => [
		{ type: "heading", key: `heading:${section.heading}`, heading: section.heading },
		...section.entries.map(entry => ({ type: "entry" as const, key: `${section.heading}:${entry.key}`, entry })),
		...section.harness && section.older ? [{ type: "older" as const, key: `older:${section.harness}`, harness: section.harness, older: section.older }] : [],
	]), [sections]);
	// Only rendered rows exist in the DOM, so each option states its place in the whole list.
	const positions = useMemo(() => { let position = 0; return rows.map(row => row.type === "heading" ? 0 : ++position); }, [rows]);
	const optionCount = positions.reduce((highest, value) => Math.max(highest, value), 0);
	const [activeKey, setActiveKey] = useState<string>();
	const activeIndex = useMemo(() => { const index = rows.findIndex(row => row.key === activeKey); return index >= 0 ? index : rows.findIndex(row => row.type !== "heading"); }, [rows, activeKey]);
	const [viewport, setViewport] = useState<HTMLDivElement | null>(null);
	const virtualizer = useVirtualizer({ count: rows.length, getScrollElement: () => viewport, estimateSize: index => rowHeight(rows[index]), overscan: 12 });
	// A new search or tab starts from the top; the viewport mounting must not reset keyboard progress.
	const scrollViewport = useRef(viewport); scrollViewport.current = viewport;
	useEffect(() => { setActiveKey(undefined); scrollViewport.current?.scrollTo({ top: 0 }); }, [normalized, active]);

	const toggleFavourite = (event: MouseEvent, entry: Entry) => {
		event.preventDefault(); event.stopPropagation();
		setFavourites(current => current.includes(entry.key) ? current.filter(value => value !== entry.key) : [...current, entry.key]);
		mirrorModelPreferences();
	};
	/**
	 * A click keeps the picker open, so the model's reasoning and speed can be set next; Escape, clicking outside or the
	 * button closes it. Enter from the search box (`close`) picks and closes, for a quick keyboard choice.
	 */
	const choose = (entry: Entry, close = false) => {
		const selection = selectionOf(entry);
		if (!multiple || !keepOpen.current) { onChange([selection]); if (close) { setOpen(false); setQuery(""); } return; }
		keepOpen.current = false;
		if (isSelected(entry)) { if (selections.length > 1) onChange(selections.filter(value => !sameSelection(value, selection))); return; }
		if (selections.length < MAX_COMPARE) onChange([...selections, selection]);
	};
	const activate = (row: Row | undefined, compare: boolean) => {
		// Ctrl/⌘ adds to a comparison; where there's none to add to (an existing chat), Enter still picks and closes.
		if (row?.type === "entry") { keepOpen.current = compare; choose(row.entry, !compare || !multiple); }
		else if (row?.type === "older") setShowOlder(current => ({ ...current, [row.harness]: !current[row.harness] }));
	};
	const onSearchKey = (event: KeyboardEvent<HTMLInputElement>) => {
		if (event.nativeEvent.isComposing) return;
		if (event.key === "ArrowDown" || event.key === "ArrowUp") {
			event.preventDefault();
			const step = event.key === "ArrowDown" ? 1 : -1;
			for (let index = activeIndex + step; index >= 0 && index < rows.length; index += step) {
				if (rows[index].type === "heading") continue;
				setActiveKey(rows[index].key); virtualizer.scrollToIndex(index, { align: "auto" }); break;
			}
		} else if (event.key === "Enter") { event.preventDefault(); activate(rows[activeIndex], event.ctrlKey || event.metaKey); }
	};
	const shown = harnesses.filter(harness => sourceOf(harness) === active);
	const [refreshing, setRefreshing] = useState(false);
	const refresh = async () => { setRefreshing(true); try { await Promise.all(shown.map(harness => refreshModels(harness, catalogAccount(harness)))); } catch { /* Errors surface through each catalog. */ } finally { setRefreshing(false); } };
	const loading = shown.filter(harness => !catalogs[harness] || (catalogs[harness]!.loading && !catalogs[harness]!.entries.length));
	const errors = shown.map(harness => catalogs[harness]?.error ? `${harnessNames[harness]}: ${catalogs[harness]!.error}` : "").filter(Boolean);

	const label = (selection: ModelSelection) => knownModel(selection.model)?.name ?? (selection.model === "default" ? harnessNames[selection.harness] : modelLabel(selection.model));
	const first = selections[0];
	const openChange = (value: boolean) => { setOpen(value); setQuery(""); if (value) setSource(first ? sourceOf(first.harness) : "phaseo"); };
	const latestOpen = useRef(openChange); latestOpen.current = openChange;
	/** The model you want isn't listed: Settings → Accounts connects another agent, API key or sign-in. */
	const connectProvider = () => { openChange(false); openSettings("accounts"); };
	useEffect(() => {
		if (!openEvent || disabled) return;
		const show = () => latestOpen.current(true);
		window.addEventListener(openEvent, show);
		return () => window.removeEventListener(openEvent, show);
	}, [openEvent, disabled]);
	return <Popover open={open} onOpenChange={openChange}>
		{harnesses.filter(harness => open || harness === "phaseo").map(harness => <Catalog key={harness} harness={harness} accountId={catalogAccount(harness)} onLoad={onLoad} />)}
		<PopoverTrigger disabled={disabled} render={<button type="button" aria-label="Choose model" data-composer-model-trigger className={cn("group flex h-7 max-w-64 min-w-0 shrink items-center gap-1.5 rounded-md px-2 text-[13px] font-medium text-foreground/80 transition-colors hover:bg-muted hover:text-foreground disabled:opacity-50 data-popup-open:bg-muted data-popup-open:text-foreground", className)} />}>
			{selections.length > 1
				? <><ModelStack models={selections} /><span className="truncate">{selections.length} models</span></>
				: first ? <><span className="flex size-4 shrink-0 items-center justify-center [&_img]:size-4 [&_.harness-logo]:size-4"><ModelLogo model={knownModel(first.model) ?? { id: first.model, name: first.model }} harness={first.harness} /></span><span className="truncate">{label(first)}</span>
					{settings?.label && <span data-model-settings className="-ml-0.5 shrink-0 text-muted-foreground group-hover:text-foreground group-data-popup-open:text-foreground">{settings.label}</span>}
					{settings?.fast && settings.ultrafast && <Rocket aria-label="Ultrafast" className={cn("size-3.5 shrink-0", speedColour.ultrafast)} />}
					{settings?.fast && !settings.ultrafast && <Zap aria-label="Fast" className={cn("size-3.5 shrink-0 fill-current", first.harness === "claude" ? speedColour.claude : speedColour.fast)} />}
					{settings?.flex && <Hourglass aria-label="Flex" className={cn("size-3.5 shrink-0", speedColour.flex)} />}</>
				: <span className="text-muted-foreground">Choose a model</span>}
		</PopoverTrigger>
		{/* Stays above or below the button and shrinks to fit below the title bar, rather than sliding sideways over the composer. */}
			<PopoverContent align="end" side="top" sideOffset={8} collisionAvoidance={{ side: "flip", align: "shift", fallbackAxisSide: "none" }} collisionPadding={{ top: 52, right: 8, bottom: 8, left: 8 }} className={cn("max-h-(--available-height) gap-0 overflow-hidden rounded-md p-0", settings?.column ? "w-[min(94vw,712px)]" : "w-[min(92vw,520px)]")}>
			<div role={settings ? "group" : undefined} aria-label={settings ? "Model settings" : undefined} className="flex min-h-0 flex-col">
			<div className="flex min-h-0">
			<div className="flex min-w-0 flex-1 flex-col">
				<div className="p-2 pb-1">
				<div className="flex h-8 items-center gap-2 rounded-md border border-input bg-input/50 px-2.5">
					<SearchIcon className="size-4 shrink-0 opacity-50" />
					<input autoFocus role="combobox" aria-expanded aria-controls="model-picker-list" aria-autocomplete="list" aria-activedescendant={rows[activeIndex] ? `model-row-${activeIndex}` : undefined}
						aria-label="Search models" placeholder="Search models" value={query} onChange={event => setQuery(event.target.value)} onKeyDown={onSearchKey}
						className="w-full bg-transparent text-sm outline-hidden placeholder:text-muted-foreground" />
				</div>
			</div>
			<div className="flex h-10 items-center gap-1.5 border-b border-border px-3 pb-1">
				{sources.length > 1 && <div role="tablist" aria-label="Model source" className="mr-1 flex items-center gap-0.5 rounded-md bg-muted p-0.5">
					{sources.map(value => <button key={value} type="button" role="tab" aria-selected={active === value} onClick={() => setSource(value)}
						className={cn("h-6 rounded-[5px] px-2.5 text-xs font-semibold transition-colors", active === value ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground")}>{sourceNames[value]}</button>)}
				</div>}
				{active === "phaseo" && <>
					<FilterButton active={filters.free} onClick={() => setFilters(current => ({ ...current, free: !current.free }))}>Free</FilterButton>
					<FilterButton active={filters.new} onClick={() => setFilters(current => ({ ...current, new: !current.new }))}>New</FilterButton>
				</>}
				{multiple && <span className="ml-auto text-[11px] text-muted-foreground">{isMac() ? "⌘" : "Ctrl"}-click to compare up to {MAX_COMPARE}</span>}
				<button type="button" aria-label="Connect a provider" title="Connect a provider or account" onClick={connectProvider} className={cn("grid size-7 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground", !multiple && "ml-auto")}><Plus className="size-3.5" /></button>
				<button type="button" aria-label="Refresh models" title="Refresh models" disabled={refreshing} onClick={() => void refresh()} className="grid size-7 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-60"><RotateCw className={cn("size-3.5", refreshing && "animate-spin")} /></button>
			</div>
			{!normalized && hiddenNotice && <div className="border-b border-border/70"><AccessNotice>{hiddenNotice}</AccessNotice></div>}
			{optionCount > 0 && <ScrollArea style={{ height: `min(60vh, 440px, ${virtualizer.getTotalSize() + 12}px)` }} viewportRef={setViewport} viewportClassName="py-1.5 pr-3.5 pl-1.5">
				<div id="model-picker-list" role="listbox" aria-label="Models" className="relative w-full" style={{ height: virtualizer.getTotalSize() }}>
					{virtualizer.getVirtualItems().map(item => {
						const row = rows[item.index], highlighted = item.index === activeIndex;
						const place = { position: "absolute", top: 0, left: 0, width: "100%", height: item.size, transform: `translateY(${item.start}px)` } as const;
						if (row.type === "heading") return <div key={row.key} role="presentation" style={place} className="flex items-end px-2 pb-1.5 text-xs font-bold text-foreground/70">{row.heading}</div>;
						const common = { id: `model-row-${item.index}`, role: "option", "aria-selected": highlighted, "aria-setsize": optionCount, "aria-posinset": positions[item.index], style: place, onMouseMove: () => { if (!highlighted) setActiveKey(row.key); } } as const;
						if (row.type === "older") return <div key={row.key} {...common} onClick={() => activate(row, false)}
							className={cn("flex cursor-default items-center gap-2 rounded-md px-2 text-xs text-muted-foreground", highlighted && "bg-muted text-foreground")}>
							<ChevronDown className={cn("size-3.5 transition-transform", showOlder[row.harness] && "rotate-180")} />
							{showOlder[row.harness] ? "Hide older models" : `Show ${row.older} older ${row.older === 1 ? "model" : "models"}`}
						</div>;
						const { entry } = row, selected = isSelected(entry), starred = favouriteSet.has(entry.key);
						const variant = entry.model.id.includes(":") ? entry.model.id.split(":").at(-1) : undefined;
						return <div key={row.key} {...common} onMouseDown={event => { keepOpen.current = event.ctrlKey || event.metaKey; }} onClick={() => choose(entry)}
							className={cn("group/model flex cursor-default items-center gap-2 rounded-md px-2", selected && "bg-foreground/5", highlighted && "bg-muted")}>
							<span className="flex size-4 shrink-0 items-center justify-center [&_img]:size-4 [&_.harness-logo]:size-4"><ModelLogo model={entry.model} harness={entry.harness} /></span>
							<span className="min-w-0 truncate text-[13px] font-medium">{entry.harness === "phaseo" && entry.model.organisationName ? `${entry.model.organisationName}: ` : ""}{entry.model.name.split(":")[0]}</span>
							{variant && <span className="shrink-0 rounded-sm bg-success/15 px-1.5 text-[10px] font-semibold text-success">{variant === "free" ? "Free" : variant}</span>}
							{entry.harness !== "phaseo" && (normalized || starred) && <span className="shrink-0 text-[11px] text-muted-foreground">{harnessNames[entry.harness]}</span>}
							{selected && <CircleCheck className="size-4 shrink-0 text-foreground/70" />}
							<button type="button" aria-label={starred ? `Remove ${entry.model.name} from favourites` : `Add ${entry.model.name} to favourites`} title={starred ? "Remove from favourites" : "Add to favourites"}
								onMouseDown={event => { event.preventDefault(); event.stopPropagation(); }} onClick={event => toggleFavourite(event, entry)}
								className={cn("ml-auto grid size-6 shrink-0 place-items-center rounded-md transition-colors", starred ? "text-amber-500 hover:bg-amber-500/10" : "text-muted-foreground opacity-0 group-hover/model:opacity-100 hover:bg-muted hover:text-foreground", !starred && highlighted && "opacity-100")}>
								<Star className="size-4" fill={starred ? "currentColor" : "none"} />
							</button>
						</div>;
					})}
				</div>
			</ScrollArea>}
			{!optionCount && !loading.length && !(normalized && hiddenNotice && !elsewhere) && <p className="py-6 text-center text-sm text-muted-foreground">{!harnesses.length ? "Sign in to Phaseo to choose from hundreds of models."
				: elsewhere ? <button type="button" onClick={() => setSource(otherSource)} className="font-semibold text-primary hover:underline">{elsewhere} {elsewhere === 1 ? "match" : "matches"} in {sourceNames[otherSource]}</button>
				: <>No models found. <button type="button" onClick={connectProvider} className="font-semibold text-primary hover:underline">Connect a provider</button></>}</p>}
			{normalized && hiddenNotice && !loading.length && <div className={cn(optionCount ? "border-t border-border/70" : "py-3")}><AccessNotice>{hiddenNotice}</AccessNotice></div>}
			{loading.map(harness => <div key={harness} className="flex items-center gap-2 px-3 py-2 text-xs text-muted-foreground"><LoaderCircle className="size-3.5 animate-spin" />Loading {harnessNames[harness]} models…</div>)}
			{errors.map(error => <p key={error} className="px-3 py-2 text-xs text-destructive">{error}</p>)}
			</div>
			{settings?.column && first && <div data-model-picker-effort className="flex min-h-0 w-48 shrink-0 flex-col border-l border-border/70 bg-muted/40">{settings.column(label(first))}</div>}
			</div>
			{(settings?.speed || footer) && <div className="flex flex-wrap items-center gap-2 border-t border-border/70 bg-muted/40 px-3 py-2">{settings?.speed}{footer}</div>}
			</div>
	</PopoverContent>
	</Popover>;
}
