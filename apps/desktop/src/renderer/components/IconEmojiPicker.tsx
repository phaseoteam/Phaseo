import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactElement } from "react";
import { Check, Search } from "lucide-react";
import { DynamicIcon, iconNames, type IconName } from "lucide-react/dynamic";
import { useVirtualizer } from "@tanstack/react-virtual";
import { cn } from "../lib/utils";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover";
import { emojiEntries, emojiGroups, iconCategories, iconLabel, searchEmoji, searchIcons, withTone, type EmojiEntry } from "./pictureSearch";

export type PickedPicture = { kind: "icon"; icon: string } | { kind: "emoji"; emoji: string };
export type PictureColor = { value: string; label: string; css: string };

const columns = 9, cell = 36, headingHeight = 28;
const allIcons = iconNames as string[];
const windows = typeof navigator !== "undefined" && /Windows/.test(navigator.userAgent);
/** Windows' emoji font stops at Emoji 15 and has no flags; newer emoji would show as boxes. */
const emojiOptions = { maximumVersion: windows ? 15 : 16, flags: !windows };

// Loaded the first time a picker opens, then shared.
let tagsPromise: Promise<Record<string, string>> | undefined, emojiPromise: Promise<EmojiEntry[]> | undefined;
const loadTags = () => tagsPromise ??= import("./lucideTags.json").then(module => module.default as Record<string, string>);
const loadEmoji = () => emojiPromise ??= import("emojibase-data/en/data.json").then(module => emojiEntries(module.default as Parameters<typeof emojiEntries>[0], emojiOptions));

const storage = {
	read<T>(key: string, fallback: T): T { try { const value = localStorage.getItem(key); return value ? JSON.parse(value) as T : fallback; } catch { return fallback; } },
	write(key: string, value: unknown) { try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* Private storage: the picker still works. */ } },
};
const recentKey = (kind: PickedPicture["kind"]) => `phaseo.desktop.picturePicker.recent.${kind}`, toneKey = "phaseo.desktop.picturePicker.tone";
const tones = [{ tone: 0, swatch: "#ffc83d", label: "Default" }, { tone: 1, swatch: "#f7dece", label: "Light" }, { tone: 2, swatch: "#f3d2a2", label: "Medium-light" }, { tone: 3, swatch: "#d5ab88", label: "Medium" }, { tone: 4, swatch: "#af7e57", label: "Medium-dark" }, { tone: 5, swatch: "#7c533e", label: "Dark" }];

type Item = { kind: "icon"; name: string } | { kind: "emoji"; entry: EmojiEntry; emoji: string };
type Row = { type: "heading"; key: string; title: string } | { type: "items"; key: string; items: Item[]; first: number };
const itemLabel = (item: Item) => item.kind === "icon" ? iconLabel(item.name) : item.entry.label.charAt(0).toUpperCase() + item.entry.label.slice(1);
const itemValue = (item: Item): PickedPicture => item.kind === "icon" ? { kind: "icon", icon: item.name } : { kind: "emoji", emoji: item.emoji };

/**
 * Pick a picture: any Lucide icon (searched by name and tags, browsed by category) or any emoji (searched by name and
 * keyword, by group, with skin tones), with recently used ones first and an optional colour row. Arrow keys move through
 * the grid from the search box; Enter picks.
 */
export function IconEmojiPicker({ value, color, colors, onColor, onSelect, children, disabled }: {
	value?: PickedPicture; color: string; colors?: PictureColor[]; onColor?: (value: string) => void;
	onSelect: (value: PickedPicture) => void; children: ReactElement; disabled?: boolean;
}) {
	const [open, setOpen] = useState(false);
	return <Popover open={open} onOpenChange={setOpen}>
		<PopoverTrigger disabled={disabled} render={children} />
		<PopoverContent align="start" side="bottom" sideOffset={6} collisionAvoidance={{ side: "flip", align: "shift" }} collisionPadding={12} className="w-[352px] gap-0 overflow-hidden rounded-md p-0">
			{open && <PickerBody value={value} color={color} colors={colors} onColor={onColor} onSelect={next => { onSelect(next); setOpen(false); }} />}
		</PopoverContent>
	</Popover>;
}

function PickerBody({ value, color, colors, onColor, onSelect }: { value?: PickedPicture; color: string; colors?: PictureColor[]; onColor?: (value: string) => void; onSelect: (value: PickedPicture) => void }) {
	const [tab, setTab] = useState<PickedPicture["kind"]>(value?.kind ?? "icon");
	const [query, setQuery] = useState("");
	const [tags, setTags] = useState<Record<string, string>>({});
	const [emoji, setEmoji] = useState<EmojiEntry[]>();
	const [tone, setToneState] = useState(() => storage.read(toneKey, 0));
	const setTone = (next: number) => { setToneState(next); storage.write(toneKey, next); };
	const [recent, setRecent] = useState(() => storage.read<string[]>(recentKey(tab), []));
	useEffect(() => { setRecent(storage.read<string[]>(recentKey(tab), [])); }, [tab]);
	useEffect(() => { void loadTags().then(setTags, () => undefined); }, []);
	useEffect(() => { if (tab === "emoji" && !emoji) void loadEmoji().then(setEmoji, () => setEmoji([])); }, [tab, emoji]);
	const input = useRef<HTMLInputElement>(null);

	const sections = useMemo((): { title: string; items: Item[] }[] => {
		if (tab === "icon") {
			const known = new Set(allIcons), icon = (name: string): Item => ({ kind: "icon", name });
			if (query.trim()) return [{ title: "Results", items: searchIcons(query, allIcons, tags).map(icon) }];
			const recents = recent.filter(name => known.has(name));
			return [...recents.length ? [{ title: "Recently used", items: recents.map(icon) }] : [], ...iconCategories.map(category => ({ title: category.title, items: category.icons.filter(name => known.has(name)).map(icon) })), { title: "All icons", items: allIcons.map(icon) }];
		}
		if (!emoji) return [];
		const item = (entry: EmojiEntry): Item => ({ kind: "emoji", entry, emoji: withTone(entry, tone) });
		if (query.trim()) return [{ title: "Results", items: searchEmoji(query, emoji).map(item) }];
		const byEmoji = new Map(emoji.flatMap(entry => [[entry.emoji, entry], ...(entry.skins ?? []).map(skin => [skin.emoji, entry] as const)]));
		const recents = recent.flatMap(value => { const entry = byEmoji.get(value); return entry ? [{ kind: "emoji" as const, entry, emoji: value }] : []; });
		const groups = Object.keys(emojiGroups).map(Number).map(group => ({ title: emojiGroups[group], items: emoji.filter(entry => entry.group === group).map(item) })).filter(group => group.items.length);
		return [...recents.length ? [{ title: "Recently used", items: recents }] : [], ...groups];
	}, [tab, query, tags, emoji, tone, recent]);

	const { rows, items } = useMemo(() => {
		const rows: Row[] = [], items: Item[] = [];
		for (const section of sections) {
			if (!section.items.length) continue;
			rows.push({ type: "heading", key: `h:${section.title}`, title: section.title });
			for (let start = 0; start < section.items.length; start += columns) {
				rows.push({ type: "items", key: `r:${section.title}:${start}`, items: section.items.slice(start, start + columns), first: items.length });
				items.push(...section.items.slice(start, start + columns));
			}
		}
		return { rows, items };
	}, [sections]);
	const rowOf = useMemo(() => { const map: number[] = []; rows.forEach((row, index) => { if (row.type === "items") row.items.forEach((_, offset) => { map[row.first + offset] = index; }); }); return map; }, [rows]);

	const [active, setActive] = useState(0);
	const [hovered, setHovered] = useState<Item>();
	const viewport = useRef<HTMLDivElement>(null);
	const virtualizer = useVirtualizer({ count: rows.length, getScrollElement: () => viewport.current, estimateSize: index => rows[index].type === "heading" ? headingHeight : cell, overscan: 6 });
	useEffect(() => { setActive(0); viewport.current?.scrollTo({ top: 0 }); }, [tab, query]);
	const focusItem = (index: number) => { if (!items.length) return; const next = Math.max(0, Math.min(items.length - 1, index)); setActive(next); virtualizer.scrollToIndex(rowOf[next], { align: "auto" }); };

	const choose = (item: Item) => {
		const picked = itemValue(item), key = item.kind === "icon" ? item.name : item.emoji;
		storage.write(recentKey(item.kind), [key, ...storage.read<string[]>(recentKey(item.kind), []).filter(value => value !== key)].slice(0, columns * 2));
		onSelect(picked);
	};
	const onKey = (event: KeyboardEvent<HTMLInputElement>) => {
		if (event.nativeEvent.isComposing) return;
		const row = rows[rowOf[active]], column = row?.type === "items" ? active - row.first : 0;
		const rowStep = (direction: 1 | -1) => {
			for (let index = rowOf[active] + direction; index >= 0 && index < rows.length; index += direction) {
				const next = rows[index];
				if (next.type === "items") return focusItem(next.first + Math.min(column, next.items.length - 1));
			}
		};
		if (event.key === "ArrowRight") { event.preventDefault(); focusItem(active + 1); }
		else if (event.key === "ArrowLeft") { event.preventDefault(); focusItem(active - 1); }
		else if (event.key === "ArrowDown") { event.preventDefault(); rowStep(1); }
		else if (event.key === "ArrowUp") { event.preventDefault(); rowStep(-1); }
		else if (event.key === "Enter") { event.preventDefault(); if (items[active]) choose(items[active]); }
	};

	const shown = hovered ?? items[active];
	const selected = (item: Item) => value?.kind === item.kind && (item.kind === "icon" ? value.kind === "icon" && value.icon === item.name : value.kind === "emoji" && (value.emoji === item.emoji || value.emoji === item.entry.emoji));
	const tabButton = "h-6 rounded-[5px] px-2.5 text-xs font-medium text-muted-foreground hover:text-foreground";
	return <div className="flex flex-col">
		<div className="flex flex-col gap-2 border-b border-border p-2">
			<div className="flex items-center gap-2">
				<div role="tablist" aria-label="Picture type" className="flex gap-0.5 rounded-md bg-muted/70 p-0.5">
					{(["icon", "emoji"] as const).map(kind => <button key={kind} type="button" role="tab" aria-selected={tab === kind} onClick={() => { setTab(kind); setQuery(""); input.current?.focus(); }}
						className={cn(tabButton, tab === kind && "bg-background text-foreground shadow-sm")}>{kind === "icon" ? "Icons" : "Emoji"}</button>)}
				</div>
				{colors && onColor && <div role="radiogroup" aria-label="Colour" className="ml-auto flex items-center gap-1">
					{colors.map(option => <button key={option.value} type="button" role="radio" aria-checked={option.css === color} aria-label={option.label} title={option.label} onClick={() => onColor(option.value)} style={{ backgroundColor: option.css }}
						className={cn("grid size-4 place-items-center rounded-full text-white outline-none focus-visible:ring-2 focus-visible:ring-ring/60", option.css === color && "ring-2 ring-foreground/70 ring-offset-1 ring-offset-popover")}>{option.css === color && <Check className="size-2.5" />}</button>)}
				</div>}
			</div>
			<label className="flex h-8 items-center gap-2 rounded-md border border-input px-2 focus-within:border-ring">
				<Search aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
				<input ref={input} autoFocus type="search" value={query} onChange={event => setQuery(event.target.value)} onKeyDown={onKey}
					role="combobox" aria-expanded aria-controls="picture-picker-grid" aria-activedescendant={items[active] ? `picture-option-${active}` : undefined}
					aria-label={tab === "icon" ? "Search icons" : "Search emoji"} placeholder={tab === "icon" ? `Search ${allIcons.length.toLocaleString()} icons` : "Search emoji"}
					className="min-w-0 flex-1 bg-transparent text-[13px] outline-none placeholder:text-muted-foreground" />
			</label>
		</div>
		<div ref={viewport} id="picture-picker-grid" role="listbox" aria-label={tab === "icon" ? "Icons" : "Emoji"} className="h-72 overflow-y-auto px-2" onMouseLeave={() => setHovered(undefined)}>
			{tab === "emoji" && !emoji ? <p className="py-10 text-center text-xs text-muted-foreground">Loading emoji…</p>
				: !items.length ? <p className="py-10 text-center text-xs text-muted-foreground">Nothing matches "{query.trim()}".</p>
				: <div className="relative w-full" style={{ height: virtualizer.getTotalSize() }}>
					{virtualizer.getVirtualItems().map(virtual => {
						const row = rows[virtual.index];
						return <div key={row.key} className="absolute inset-x-0" style={{ top: virtual.start, height: virtual.size }}>
							{row.type === "heading" ? <div className="flex h-full items-end pb-1 text-2xs font-medium text-muted-foreground">{row.title}</div>
								: <div role="presentation" className="grid h-full" style={{ gridTemplateColumns: `repeat(${columns}, ${cell}px)` }}>
									{row.items.map((item, offset) => {
										const index = row.first + offset, on = selected(item);
										return <button key={index} id={`picture-option-${index}`} type="button" role="option" aria-selected={on} aria-label={itemLabel(item)} tabIndex={-1}
											onMouseEnter={() => setHovered(item)} onClick={() => choose(item)}
											className={cn("grid size-9 place-items-center rounded-md outline-none hover:bg-accent", index === active && "bg-accent ring-1 ring-ring/50", on && "bg-accent ring-1 ring-foreground/40")}>
											{item.kind === "icon" ? <DynamicIcon name={item.name as IconName} className="size-[18px]" style={{ color }} /> : <span className="text-[22px] leading-none">{item.emoji}</span>}
										</button>;
									})}
								</div>}
						</div>;
					})}
				</div>}
		</div>
		<div className="flex h-12 items-center gap-2.5 border-t border-border px-3">
			{shown ? <>
				<span className="grid size-8 shrink-0 place-items-center rounded-md" style={{ backgroundColor: `color-mix(in srgb, ${color} 15%, transparent)`, color }}>
					{shown.kind === "icon" ? <DynamicIcon name={shown.name as IconName} className="size-5" /> : <span className="text-xl leading-none">{shown.emoji}</span>}
				</span>
				<span className="min-w-0 flex-1 truncate text-xs">{itemLabel(shown)}{shown.kind === "icon" && <span className="block truncate font-mono text-2xs text-muted-foreground">{shown.name}</span>}</span>
			</> : <span className="flex-1" />}
			{tab === "emoji" && <div role="radiogroup" aria-label="Skin tone" className="flex shrink-0 items-center gap-1">
				{tones.map(option => <button key={option.tone} type="button" role="radio" aria-checked={tone === option.tone} aria-label={`${option.label} skin tone`} title={`${option.label} skin tone`} onClick={() => setTone(option.tone)} style={{ backgroundColor: option.swatch }}
					className={cn("size-3.5 rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring/60", tone === option.tone && "ring-2 ring-foreground/70 ring-offset-1 ring-offset-popover")} />)}
			</div>}
		</div>
	</div>;
}
