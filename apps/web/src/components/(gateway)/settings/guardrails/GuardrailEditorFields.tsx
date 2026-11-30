// Form fields for the guardrail editor: sections, toggle rows and the searchable multi-select with its chips.

import { Empty, EmptyDescription, EmptyHeader } from "@/components/ui/empty";
import { useMemo, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { useTranslations } from "@/i18n/react";
import { Button } from "@/components/ui/button";
import {
	Command,
	CommandEmpty,
	CommandGroup,
	CommandInput,
	CommandItem,
	CommandList,
} from "@/components/ui/command";
import { Label } from "@/components/ui/label";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Switch } from "@/components/ui/switch";
import {
	Popover,
	PopoverContent,
	PopoverDescription,
	PopoverHeader,
	PopoverTitle,
	PopoverTrigger,
} from "@/components/ui/popover";
import { Check, KeyRound, X } from "lucide-react";

export function uniqStrings(items: string[]): string[] {
	return Array.from(new Set(items.filter(Boolean)));
}

export type SelectionOption = { value: string; label: string; group?: string; variant?: string };

export function SelectionCombobox(props: {
	title: string;
	description?: string;
	options: SelectionOption[];
	selected: string[];
	onChange: (next: string[]) => void;
	renderLeading?: (opt: SelectionOption) => React.ReactNode;
	trigger: React.ReactNode;
	inlineGroups?: boolean;
	groupActions?: boolean;
}) {
	const t = useTranslations("SettingsUI");
	const g = useTranslations("SettingsUI.guardrailEditorCopy");
	const [open, setOpen] = useState(false);
	const [query, setQuery] = useState("");

	const filtered = useMemo(() => {
		const q = query.trim().toLowerCase();
		if (!q) return props.options;
		return props.options.filter(
			(opt) =>
				opt.label.toLowerCase().includes(q) ||
				opt.value.toLowerCase().includes(q),
		);
	}, [props.options, query]);

	const selectedSet = useMemo(() => new Set(props.selected), [props.selected]);
	const filteredValues = useMemo(() => filtered.map((opt) => opt.value), [filtered]);
	const allFilteredSelected =
		filteredValues.length > 0 && filteredValues.every((value) => selectedSet.has(value));
	const groupedOptions = useMemo(() => {
		const groups = new Map<string, SelectionOption[]>();
		for (const option of props.options) {
			const group = option.group?.trim() || "";
			groups.set(group, [...(groups.get(group) ?? []), option]);
		}
		return Array.from(groups.entries());
	}, [props.options]);
	const inlineFamilies = useMemo(() => {
		const families = new Map<string, SelectionOption[]>();
		for (const option of filtered) {
			const family = option.group?.trim() || option.label;
			families.set(family, [...(families.get(family) ?? []), option]);
		}
		return Array.from(families.entries());
	}, [filtered]);

	function toggleSelection(value: string) {
		if (props.selected.includes(value)) {
			props.onChange(props.selected.filter((v) => v !== value));
			return;
		}
		props.onChange([...props.selected, value]);
	}

	return (
		<Popover open={open} onOpenChange={(next) => {
			setOpen(next);
			if (!next) setQuery("");
		}}>
			<PopoverTrigger asChild>{props.trigger}</PopoverTrigger>
			<PopoverContent align="end" className="w-[min(420px,calc(100vw-2rem))] gap-0 overflow-hidden rounded-xl p-0">
				<PopoverHeader className="border-b px-3 py-2.5">
					<div className="flex items-center justify-between gap-3">
						<PopoverTitle className="text-sm font-medium">{props.title}</PopoverTitle>
						<span className="text-xs tabular-nums text-muted-foreground">
							{g("selectedCount", { count: props.selected.length })}
						</span>
					</div>
					{props.description ? <PopoverDescription className="sr-only">{props.description}</PopoverDescription> : null}
				</PopoverHeader>
				<Command className="rounded-none p-0" shouldFilter={!props.inlineGroups}>
					<CommandInput
						placeholder={t("guardrailsControls.search" as never)}
						value={query}
						onValueChange={setQuery}
						wrapperClassName="border-b p-2"
					/>
					<CommandList className="max-h-72 p-1">
						{props.inlineGroups ? (
							inlineFamilies.length ? (
								<div className="divide-y">
									{inlineFamilies.map(([family, options]) => (
										<div key={family} role="group" aria-label={family} className="flex min-h-10 items-center gap-2 px-2 py-1.5">
											{props.renderLeading && options[0] ? <span className="shrink-0">{props.renderLeading(options[0])}</span> : null}
											<span className="min-w-0 flex-1 truncate text-sm font-medium">{family}</span>
											<div className="flex shrink-0 flex-wrap justify-end gap-1">
												{options.map((option) => {
													const checked = selectedSet.has(option.value);
													return (
														<button
															key={option.value}
															type="button"
															aria-pressed={checked}
															onClick={() => toggleSelection(option.value)}
															className={`inline-flex h-6 items-center gap-1 rounded-md border px-2 text-xs transition-colors ${checked ? "border-foreground bg-foreground text-background" : "border-border bg-background text-muted-foreground hover:bg-muted hover:text-foreground"}`}
														>
															{checked ? <Check className="size-3" /> : null}
															{option.variant ?? option.label}
														</button>
													);
												})}
											</div>
										</div>
									))}
								</div>
							) : (
								<div className="py-6 text-center text-sm text-muted-foreground">{t("strings.phraseNoMatches" as never)}</div>
							)
						) : (
							<>
							<CommandEmpty>{t("strings.phraseNoMatches" as never)}</CommandEmpty>
							{groupedOptions.map(([group, options]) => {
								const groupValues = options.map((option) => option.value);
								const allGroupSelected = groupValues.every((value) => selectedSet.has(value));
								const anyGroupSelected = groupValues.some((value) => selectedSet.has(value));
								return (
							<CommandGroup
								key={group || "all"}
								heading={group ? (
									<div className="flex items-center justify-between gap-2">
										<span className="truncate">{group}</span>
										{props.groupActions ? (
											<span className="flex shrink-0 items-center gap-1">
												<Button
													type="button"
													variant="ghost"
													size="xs"
													disabled={allGroupSelected}
													onMouseDown={(event) => event.preventDefault()}
													onClick={() => props.onChange(uniqStrings([...props.selected, ...groupValues]))}
													className="h-5 px-1.5 text-[11px] text-foreground disabled:opacity-35"
												>
										{t("guardrailsControls.all" as never)}
												</Button>
												<Button
													type="button"
													variant="ghost"
													size="xs"
													disabled={!anyGroupSelected}
													onMouseDown={(event) => event.preventDefault()}
													onClick={() => props.onChange(props.selected.filter((value) => !groupValues.includes(value)))}
													className="h-5 px-1.5 text-[11px] text-foreground disabled:opacity-35"
												>
										{t("strings.Clear" as never)}
												</Button>
											</span>
										) : null}
									</div>
								) : undefined}
							>
								{options.map((opt) => {
									const checked = selectedSet.has(opt.value);
									return (
										<CommandItem
											key={opt.value}
											value={opt.value}
											keywords={[opt.label, opt.group ?? ""]}
											data-checked={checked}
											onSelect={() => toggleSelection(opt.value)}
											className="min-h-8 rounded-md px-2 py-1.5 [&>svg:last-child]:hidden"
										>
											<span className={`flex size-4 shrink-0 items-center justify-center rounded-sm border ${checked ? "border-foreground bg-foreground text-background" : "border-border text-transparent"}`}>
												<Check className="size-3" />
											</span>
											{props.renderLeading ? <span className="shrink-0">{props.renderLeading(opt)}</span> : null}
											<span className="min-w-0 flex-1 truncate">{opt.label}</span>
										</CommandItem>
									);
								})}
							</CommandGroup>
								);
							})}
							</>
						)}
					</CommandList>
				</Command>
				<div className="flex items-center justify-between gap-2 border-t px-2 py-1.5">
					<Button type="button" variant="ghost" size="sm" className="h-7 px-2 text-xs" disabled={!props.selected.length} onClick={() => props.onChange([])}>
						{t("strings.Clear" as never)}
					</Button>
					{filteredValues.length ? (
						<Button type="button" variant="ghost" size="sm" className="h-7 px-2 text-xs" onClick={() => props.onChange(allFilteredSelected ? props.selected.filter((value) => !filteredValues.includes(value)) : uniqStrings([...props.selected, ...filteredValues]))}>
											{allFilteredSelected
											? g("deselectMatches")
											: g("selectMatches")}
						</Button>
					) : null}
				</div>
			</PopoverContent>
		</Popover>
	);
}

export function ToggleRow(props: {
	label: string;
	description: string;
	checked: boolean;
	onCheckedChange: (checked: boolean) => void;
	flat?: boolean;
}) {
	if (props.flat) {
		return (
			<div className="flex items-center justify-between gap-4 py-4">
				<div className="min-w-0">
					<p className="text-sm font-medium">{props.label}</p>
					<p className="text-sm text-muted-foreground">{props.description}</p>
				</div>
				<Switch checked={props.checked} onCheckedChange={props.onCheckedChange} />
			</div>
		);
	}

	return (
		<div className="flex items-center justify-between gap-3 rounded-lg border bg-muted/10 px-3 py-2">
			<div className="min-w-0">
				<p className="text-sm font-medium">{props.label}</p>
				<p className="text-xs text-muted-foreground">{props.description}</p>
			</div>
			<Switch checked={props.checked} onCheckedChange={props.onCheckedChange} />
		</div>
	);
}

export function EditorSection(props: {
	title: string;
	description: string;
	children: React.ReactNode;
	compact?: boolean;
}) {
	if (props.compact) {
		return <section className="min-w-0 space-y-4">{props.children}</section>;
	}

	return (
		<section className="grid gap-4 lg:grid-cols-[220px_minmax(0,1fr)] lg:gap-8">
			<div className="space-y-1">
				<h3 className="text-sm font-semibold">{props.title}</h3>
				<p className="text-sm text-muted-foreground">{props.description}</p>
			</div>
			<div className="min-w-0 space-y-4">{props.children}</div>
		</section>
	);
}

export function BoundedSelectionList(props: {
	items: Array<{
		id: string;
		title: string;
		subtitle?: string;
		leading?: React.ReactNode;
		trailing?: React.ReactNode;
	}>;
	empty: string;
	heightClassName?: string;
	compact?: boolean;
}) {
	const viewportRef = useRef<HTMLDivElement>(null);
	// TanStack Virtual intentionally exposes imperative functions tied to the scroll viewport.
	// eslint-disable-next-line react-hooks/incompatible-library
	const rowVirtualizer = useVirtualizer({
		count: props.items.length,
		getScrollElement: () => viewportRef.current,
		estimateSize: () => (props.compact ? 49 : 57),
		overscan: 8,
	});

	if (!props.items.length) {
		return (
			<Empty size="compact" className="rounded-md border border-dashed border-border/80">
				<EmptyHeader>
					<EmptyDescription>{props.empty}</EmptyDescription>
				</EmptyHeader>
			</Empty>
		);
	}

	return (
		<ScrollArea
			className={`rounded-lg border bg-background ${props.heightClassName ?? "h-56"}`}
			viewportRef={viewportRef}
		>
			<ul className="relative" style={{ height: rowVirtualizer.getTotalSize() }}>
				{rowVirtualizer.getVirtualItems().map((virtualRow) => {
					const item = props.items[virtualRow.index];
					if (!item) return null;
					return (
					<li
						key={item.id}
						data-index={virtualRow.index}
						ref={rowVirtualizer.measureElement}
						className={`absolute left-0 top-0 flex w-full items-center justify-between border-b px-3 ${
							props.compact ? "gap-2.5 py-2" : "gap-3 py-2.5"
						}`}
						style={{ transform: `translateY(${virtualRow.start}px)` }}
					>
						<div className={`min-w-0 flex items-center ${props.compact ? "gap-2.5" : "gap-3"}`}>
							{item.leading ? <div className="shrink-0">{item.leading}</div> : null}
							<div className="min-w-0">
								<div className="truncate text-sm font-medium">{item.title}</div>
								{item.subtitle ? (
									<div className="truncate text-xs text-muted-foreground">
										{item.subtitle}
									</div>
								) : null}
							</div>
						</div>
						{item.trailing ? <div className="shrink-0">{item.trailing}</div> : null}
					</li>
					);
				})}
			</ul>
		</ScrollArea>
	);
}

export function SelectedItemBadges(props: {
	items: Array<{
		id: string;
		title: string;
		leading?: React.ReactNode;
	}>;
	onRemove: (id: string) => void;
	empty: string;
	compact?: boolean;
}) {
	if (!props.items.length) {
		if (props.compact) return <div className="text-xs text-muted-foreground">{props.empty}</div>;
		return (
			<Empty size="compact" className="rounded-md border border-dashed border-border/80">
				<EmptyHeader>
					<EmptyDescription>{props.empty}</EmptyDescription>
				</EmptyHeader>
			</Empty>
		);
	}

	return (
		<div className={`flex flex-wrap ${props.compact ? "gap-1.5" : "gap-2"}`}>
			{props.items.map((item) => (
				<button
					key={item.id}
					type="button"
					onClick={() => props.onRemove(item.id)}
					className={`group inline-flex items-center border bg-background transition-colors hover:border-rose-200 hover:bg-rose-50 ${props.compact ? "gap-1.5 rounded-md px-2 py-1 text-xs" : "gap-2 rounded-full px-3 py-1.5 text-sm"}`}
					aria-label={`Remove ${item.title}`}
				>
					<span className="relative flex h-4 w-4 items-center justify-center">
						<span className="absolute transition-opacity group-hover:opacity-0">
							{item.leading ?? (
								<KeyRound className="h-3.5 w-3.5 text-muted-foreground" />
							)}
						</span>
						<X className="absolute h-3.5 w-3.5 text-rose-600 opacity-0 transition-opacity group-hover:opacity-100" />
					</span>
					<span className="max-w-[240px] truncate">{item.title}</span>
				</button>
			))}
		</div>
	);
}

export function SelectionField(props: {
	label: string;
	description: string;
	pickerTitle: string;
	pickerDescription?: string;
	options: Array<{ value: string; label: string }>;
	selected: string[];
	onChange: (next: string[]) => void;
	selectedItems: Array<{
		id: string;
		title: string;
		leading?: React.ReactNode;
	}>;
	onRemove: (id: string) => void;
	empty: string;
	triggerLabel: string;
	renderLeading?: (opt: { value: string; label: string }) => React.ReactNode;
	disabled?: boolean;
	accessory?: React.ReactNode;
	inlineGroups?: boolean;
	groupActions?: boolean;
}) {
	return (
		<div className="space-y-2">
			<div className="flex flex-wrap items-center justify-between gap-3">
				<div className="space-y-1">
					<Label>{props.label}</Label>
					<p className="text-xs text-muted-foreground">{props.description}</p>
				</div>
				<SelectionCombobox
					title={props.pickerTitle}
					description={props.pickerDescription}
					options={props.options}
					selected={props.selected}
					onChange={props.onChange}
					renderLeading={props.renderLeading}
					inlineGroups={props.inlineGroups}
					groupActions={props.groupActions}
					trigger={
						<Button
							type="button"
							variant="outline"
							size="sm"
							disabled={props.disabled}
							className="h-8 min-w-[148px]"
						>
							{props.triggerLabel}
						</Button>
					}
				/>
			</div>
			{props.accessory}
			<SelectedItemBadges
				items={props.selectedItems}
				empty={props.empty}
				onRemove={props.onRemove}
				compact
			/>
		</div>
	);
}
