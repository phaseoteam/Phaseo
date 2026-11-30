// Searchable model picker used across the Council screen.
import { useId, useMemo, useState } from "react";
import { useTranslations } from "@/i18n/react";
import { Check, ChevronsUpDown, Star } from "lucide-react";
import { Logo } from "@/components/Logo";
import {
	getNextVirtualizedModelCatalogItemKey,
	keepSearchTextKeys,
	useVirtualizedModelCatalogInput,
	VirtualizedModelCatalog,
} from "@/components/(chat)/VirtualizedModelCatalog";
import { groupModelsByReleaseMonth } from "@/components/(chat)/playgroundConfig";
import { Button } from "@/components/ui/button";
import { Command, CommandInput } from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import { getLogoId } from "./councilHelpers";

export function ModelSearchSelect(props: {
	value: string;
	options: string[];
	onSelect: (value: string) => void;
	getLabel: (value: string) => string;
	getLogoIdForOption: (value: string) => string;
	placeholder?: string;
	showSelectedLogoInTrigger?: boolean;
	showChevron?: boolean;
	className?: string;
	isFavorite?: (value: string) => boolean;
	getReleaseDate?: (value: string) => string | null;
}) {
	const t = useTranslations("Product.experimentsCouncil");
	const newModelWindowMs = 14 * 24 * 60 * 60 * 1000;
	const {
		value,
		options,
		onSelect,
		getLabel,
		getLogoIdForOption,
		placeholder = t("selectModel"),
		showSelectedLogoInTrigger = false,
		showChevron = true,
		className,
		isFavorite = () => false,
		getReleaseDate = () => null,
	} = props;
	const [open, setOpen] = useState(false);
	const [searchValue, setSearchValue] = useState("");
	const [quickFilters, setQuickFilters] = useState({ free: false, new: false });
	const [nowMs] = useState(() => Date.now());
	const filteredOptions = useMemo(() => {
		const query = searchValue.trim().toLowerCase();
		return options.filter((option) => {
			if (quickFilters.free && !option.endsWith(":free")) return false;
			if (quickFilters.new) {
				const releaseDate = getReleaseDate(option);
				const releaseMs = releaseDate ? Date.parse(releaseDate) : Number.NaN;
				if (!Number.isFinite(releaseMs) || releaseMs < nowMs - newModelWindowMs) {
					return false;
				}
			}
			return !query || `${option} ${getLabel(option)}`.toLowerCase().includes(query);
		});
	}, [getLabel, getReleaseDate, newModelWindowMs, nowMs, options, quickFilters, searchValue]);
	const favoriteOptions = filteredOptions.filter(isFavorite);
	const otherOptions = filteredOptions.filter((option) => !isFavorite(option));
	const groupedOptions = useMemo(
		() => groupModelsByReleaseMonth(otherOptions.map((option) => ({
			option,
			releaseDate: getReleaseDate(option),
		}))).map(({ heading, items }) => ({
			key: `group-${heading.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`,
			heading,
			items: items.map(({ option }) => option),
			separatorBefore: true,
		})),
		[getReleaseDate, otherOptions],
	);
	const catalogSections = searchValue
		? [{ key: "results", heading: t("results"), items: filteredOptions }]
		: [
			{ key: "favorites", heading: t("favourites"), items: favoriteOptions },
			...groupedOptions,
		];
	const catalogKeys = catalogSections.flatMap((section) => section.items);
	// The highlighted option starts on the chosen model, or the first one, and follows the arrow keys and the mouse.
	const [highlightedOption, setHighlightedOption] = useState<string | null>(null);
	const activeOption = highlightedOption && catalogKeys.includes(highlightedOption)
		? highlightedOption
		: catalogKeys.includes(value)
			? value
			: catalogKeys[0] ?? null;
	const listboxId = useId();
	const setCatalogInput = useVirtualizedModelCatalogInput({
		enabled: open,
		activeItemKey: activeOption,
		listboxId,
	});
	const selectOption = (option: string) => {
		onSelect(option);
		setOpen(false);
		setSearchValue("");
		setHighlightedOption(null);
	};
	return (
		<Popover open={open} onOpenChange={setOpen}>
			<PopoverTrigger asChild>
				<Button
					type="button"
					variant="ghost"
					className={cn(
						"h-7 min-w-[220px] justify-between px-1 text-xs font-normal",
						!showChevron && "min-w-0 justify-start px-0",
						className,
					)}
				>
					<span className="flex min-w-0 items-center gap-2">
						{showSelectedLogoInTrigger && value ? (
							<span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-md border border-border bg-background">
								<Logo
									id={getLogoId(getLogoIdForOption(value))}
									alt={value}
									width={12}
									height={12}
								className="h-3 w-3 rounded-none object-contain"
								/>
							</span>
						) : null}
						<span className="truncate text-left">{value ? getLabel(value) : placeholder}</span>
					</span>
					{showChevron ? <ChevronsUpDown className="ml-2 h-3.5 w-3.5 shrink-0 opacity-60" /> : null}
				</Button>
			</PopoverTrigger>
			<PopoverContent align="start" className="w-[min(92vw,460px)] rounded-md p-0">
				<Command>
					<CommandInput
						ref={setCatalogInput}
						placeholder={t("searchModels")}
						value={searchValue}
						onValueChange={(nextValue) => {
							setSearchValue(nextValue);
							setHighlightedOption(null);
						}}
						onKeyDown={(event) => {
							// Enter and the arrow keys confirm and move between IME candidates (Japanese, Chinese); leave them to the IME.
							if (event.nativeEvent.isComposing || event.keyCode === 229) return;
							if (keepSearchTextKeys(event)) return;
							if (event.key === "Enter") {
								if (activeOption) {
									event.preventDefault();
									event.stopPropagation();
									selectOption(activeOption);
								}
								return;
							}
							const nextOption = getNextVirtualizedModelCatalogItemKey(
								catalogKeys,
								activeOption,
								event.key,
							);
							if (!nextOption) return;
							event.preventDefault();
							event.stopPropagation();
							setHighlightedOption(nextOption);
						}}
					/>
					<div className="flex items-center gap-1 border-b border-border px-3 py-2">
						{(["free", "new"] as const).map((filter) => (
							<Button
								key={filter}
								type="button"
								variant="outline"
								size="sm"
								aria-pressed={quickFilters[filter]}
								onClick={() => setQuickFilters((current) => ({
									...current,
									[filter]: !current[filter],
								}))}
								className={cn(
									"h-7 rounded-md px-2.5 text-xs font-medium transition-colors",
									quickFilters[filter]
										? "border-sky-600 bg-sky-600 text-white hover:border-sky-700 hover:bg-sky-700 hover:text-white dark:border-sky-300 dark:bg-sky-300 dark:text-slate-950 dark:hover:border-sky-200 dark:hover:bg-sky-200 dark:hover:text-slate-950"
										: "border-border bg-transparent text-foreground hover:bg-muted",
								)}
							>
							{filter === "free" ? t("free") : t("new")}
							</Button>
						))}
					</div>
					<VirtualizedModelCatalog
						sections={catalogSections}
						getItemKey={(option) => option}
						activeItemKey={activeOption}
						isItemDisabled={() => false}
						onActiveItemChange={setHighlightedOption}
						onSelectItem={selectOption}
						listboxId={listboxId}
						renderItem={(option) => (
							<>
									<span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-md border border-border bg-background">
										<Logo
											id={getLogoId(getLogoIdForOption(option))}
											alt={option}
											width={12}
											height={12}
											className="h-3 w-3 rounded-none object-contain"
										/>
									</span>
									<span className="min-w-0 flex-1 truncate text-sm">{getLabel(option)}</span>
									{isFavorite(option) ? <Star className="h-3.5 w-3.5 fill-current text-muted-foreground" /> : null}
									<Check className={cn("h-3.5 w-3.5", value === option ? "opacity-100" : "opacity-0")} />
							</>
						)}
						emptyContent={t("noModelsFound")}
						estimateItemSize={34}
						maxHeightPx={420}
					/>
				</Command>
			</PopoverContent>
		</Popover>
	);
}
